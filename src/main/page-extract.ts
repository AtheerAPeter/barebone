import { BrowserWindow, session, type NativeImage, type Session } from 'electron'

/**
 * Chromium-backed page reading and visual contact sheets.
 *
 * One shared DOM extractor runs both in the open tab (live DOM + Shadow DOM)
 * and in a lazy, hidden, network-blocked helper window via Blink's HTML5 parser
 * (`Document.parseHTMLUnsafe` / `DOMParser`) for fetched pages. The same helper
 * window composes multi-image contact sheets on a real `<canvas>` with native
 * Unicode/RTL typography and full Chromium image decoding (JPEG, PNG, WebP,
 * AVIF, GIF, and SVG).
 */

export interface EncodedImage {
  data: string
  mimeType: 'image/png' | 'image/jpeg'
}

/** Images with at most this many pixels stay lossless PNG; larger ones encode as JPEG. */
const PNG_PIXEL_LIMIT = 300_000
const JPEG_QUALITY = 85

/** Encode an image: lossless PNG for small captures, faster/smaller JPEG for larger ones. */
export function encodeImage(
  img: NativeImage,
  { quality = JPEG_QUALITY, forceJpeg = false }: { quality?: number; forceJpeg?: boolean } = {}
): EncodedImage {
  const { width, height } = img.getSize()
  if (!forceJpeg && width * height <= PNG_PIXEL_LIMIT) {
    return { data: img.toPNG().toString('base64'), mimeType: 'image/png' }
  }
  return { data: img.toJPEG(quality).toString('base64'), mimeType: 'image/jpeg' }
}

/** Maximum URLs one fetch call reads. */
export const MAX_FETCH_URLS = 10
/** Maximum images one contact sheet fetches and packs into one picture. */
export const MAX_SHEET_IMAGES = 16
/** Default and maximum text characters returned per page. */
export const DEFAULT_SINGLE_CHARS = 14_000
export const DEFAULT_BATCH_CHARS = 3_500
export const MAX_PAGE_CHARS = 30_000

const FETCH_CONCURRENCY = 3
const SAME_HOST_STAGGER_MS = 80
const PAGE_TIMEOUT_MS = 12_000
const MAX_HTML_BYTES = 4_000_000
const IMAGE_CONCURRENCY = 6
const IMAGE_TIMEOUT_MS = 10_000
const MAX_IMAGE_BYTES = 15_000_000
const MAX_SINGLE_IMAGE_EDGE = 1280
const MAX_LINKS_PER_PAGE = 80
const MAX_IMAGES_PER_PAGE = 40
/** Close the idle helper window after this long so it uses zero RAM when unused. */
const HELPER_IDLE_MS = 60_000

/** What to take from a page. */
export interface ExtractOptions {
  /** All of its text, with the menus, footers and what is beside the main content. */
  whole?: boolean
  links?: boolean
  images?: boolean
}

export interface ExtractedLink {
  text: string
  url: string
}

export interface ExtractedImage {
  url: string
  alt: string
}

export interface ExtractedPage {
  title: string
  text: string
  links: ExtractedLink[]
  images: ExtractedImage[]
  /** How many links and images the page has; the lists stop at a limit. */
  linkCount: number
  imageCount: number
  /** Characters of menus, footers and text beside the main content that `text` leaves out. */
  leftOut: number
  /** Set when the response looks like a rate limit or bot/CAPTCHA gate. */
  blocked?: string
  /** Set when static HTML had very little text and likely needs JavaScript. */
  needsJs?: boolean
}

// ---------------------------------------------------------------------------
// Lazy, hidden, network-blocked Chromium helper (DOMParser + Canvas)
// ---------------------------------------------------------------------------

let helperWindow: BrowserWindow | undefined
let helperReady: Promise<BrowserWindow> | undefined
let helperIdleTimer: NodeJS.Timeout | undefined
let helperSessionReady = false

function resetHelperTimer(): void {
  clearTimeout(helperIdleTimer)
  helperIdleTimer = setTimeout(closeExtractHelper, HELPER_IDLE_MS)
}

/** Close the hidden DOMParser/Canvas helper window (called on idle and app quit). */
export function closeExtractHelper(): void {
  clearTimeout(helperIdleTimer)
  helperIdleTimer = undefined
  helperReady = undefined
  const win = helperWindow
  helperWindow = undefined
  if (win && !win.isDestroyed()) win.destroy()
}

async function getHelper(): Promise<BrowserWindow> {
  if (helperWindow && !helperWindow.isDestroyed()) {
    resetHelperTimer()
    return helperWindow
  }
  helperReady ??= (async () => {
    const helperSes = session.fromPartition('barebone-extract-helper', { cache: false })
    if (!helperSessionReady) {
      helperSessionReady = true
      // Defense in depth: the helper never makes network requests (only data:/blob:).
      helperSes.webRequest.onBeforeRequest((details, callback) => {
        const ok =
          details.url === 'about:blank' ||
          details.url.startsWith('data:') ||
          details.url.startsWith('blob:')
        callback({ cancel: !ok })
      })
    }
    const win = new BrowserWindow({
      show: false,
      width: 1,
      height: 1,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        session: helperSes,
        backgroundThrottling: false
      }
    })
    win.once('closed', () => {
      if (helperWindow === win) {
        helperWindow = undefined
        helperReady = undefined
      }
    })
    // A crashed helper answers nothing: the next use opens a new one.
    win.webContents.once('render-process-gone', () => win.destroy())
    await win.loadURL('data:text/html;charset=utf-8,<!doctype html>')
    helperWindow = win
    resetHelperTimer()
    return win
  })().catch((error) => {
    helperReady = undefined
    throw error
  })
  return helperReady
}

// ---------------------------------------------------------------------------
// Shared DOM extractor (used in BOTH the live open tab AND DOMParser helper)
// ---------------------------------------------------------------------------

/**
 * Shared JS function body: extracts clean text, links and content image URLs
 * from a Document (either a live tab's `document` or a `DOMParser` document).
 * Walks open Shadow DOM (`shadowRoot`) and `<slot>` assigned nodes, handles
 * multiple `<article>`s without dropping siblings, skips hidden subtrees and
 * raw-JSON leaf custom elements without touching wrapper tags like `<app-root>`.
 */
const EXTRACT_DOCUMENT_BODY = `
  const PUA = /[\\uE000-\\uF8FF]+/g;
  const BLOCK = new Set(['ADDRESS','ARTICLE','ASIDE','BLOCKQUOTE','DD','DETAILS','DIALOG','DIV','DL','DT',
    'FIELDSET','FIGCAPTION','FIGURE','FOOTER','FORM','H1','H2','H3','H4','H5','H6','HEADER','HR','LI',
    'MAIN','NAV','OL','P','PRE','SECTION','SUMMARY','TABLE','TBODY','TFOOT','THEAD','TR','UL']);
  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SVG','IFRAME','OBJECT','CANVAS']);
  // SVG elements keep their lower case in an HTML document.
  const tagOf = (el) => el.tagName.toUpperCase();
  const view = doc.defaultView;

  // Respect <base href> when present, otherwise resolve against baseUrl.
  let effectiveBase = baseUrl || '';
  const baseEl = doc.querySelector('base[href]');
  if (baseEl) {
    try { effectiveBase = new URL(baseEl.getAttribute('href') || '', effectiveBase).href; } catch {}
  }

  const resolveUrl = (raw) => {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|data|blob|mailto|tel):/i.test(trimmed)) return '';
    try {
      const u = new URL(trimmed, effectiveBase || undefined);
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    } catch {
      return '';
    }
  };

  const isVisible = (el) => {
    if (!el || el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const inline = el.getAttribute('style') || '';
    if (/(?:^|;)\\s*(?:display\\s*:\\s*none|visibility\\s*:\\s*hidden)\\b/i.test(inline)) return false;
    if (view) {
      const style = view.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  };

  const looksJsonBlob = (el) => {
    if (!el.tagName || !el.tagName.includes('-')) return false;
    // Never skip custom elements that hold child elements or shadow DOM (e.g. <app-root>).
    if (el.children.length > 0 || el.shadowRoot) return false;
    const t = (el.textContent || '').trim();
    if (t.length < 20) return false;
    if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) return false;
    if (!t.includes('":')) return false;
    try { JSON.parse(t); return true; } catch { return false; }
  };

  const childrenOf = (node) => {
    if (node.nodeType !== 1) return node.childNodes;
    if (node.tagName === 'SLOT' && typeof node.assignedNodes === 'function') {
      const assigned = node.assignedNodes({ flatten: true });
      return assigned.length ? assigned : node.childNodes;
    }
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    return node.childNodes;
  };

  const isBoilerplate = (el) => tagOf(el) === 'NAV' || tagOf(el) === 'FOOTER' ||
    el.getAttribute('role') === 'navigation' || el.getAttribute('role') === 'contentinfo';

  // Spaces and tabs the page shows as they are (code) pass tidy as \\x01 and \\x02.
  const walkText = (root, skipBoilerplate) => {
    const out = [];
    const visit = (node, preformatted) => {
      if (node.nodeType === 3) {
        const value = node.nodeValue || '';
        out.push(preformatted
          ? value.replace(/ /g, '\\x01').replace(/\\t/g, '\\x02')
          : value.replace(/\\s+/g, ' '));
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = tagOf(node);
      if (SKIP.has(tag) || !isVisible(node) || looksJsonBlob(node)) return;
      if (skipBoilerplate && isBoilerplate(node)) return;
      const pre = view
        ? /^(?:pre|break-spaces)/.test(view.getComputedStyle(node).whiteSpace)
        : preformatted || tag === 'PRE';
      if (tag === 'BR' || tag === 'HR') { out.push('\\n'); return; }
      const block = BLOCK.has(tag);
      if (block) {
        out.push('\\n');
        if (/^H[1-6]$/.test(tag)) out.push('#'.repeat(Number(tag[1])) + ' ');
        else if (tag === 'LI') out.push('- ');
      } else if (tag === 'TD' || tag === 'TH') {
        out.push(' | ');
      }
      for (const child of childrenOf(node)) visit(child, pre);
      if (block) out.push('\\n');
    };
    visit(root, false);
    return out.join('');
  };

  const tidy = (raw) => {
    const lines = raw.replace(PUA, '').replace(/\\r\\n?/g, '\\n').split('\\n')
      .map((l) => l.replace(/[ \\t\\f\\v]+/g, ' ').trim().replace(/[\\x01\\x02]+$/, ''));
    const res = [];
    let blank = 0;
    for (const l of lines) {
      if (!l) { if (res.length && blank === 0) res.push(''); blank++; continue; }
      if (/^[|•·\\-–—]+$/.test(l)) continue;
      blank = 0;
      res.push(l);
    }
    while (res.length && !res[res.length - 1]) res.pop();
    return res.join('\\n').replace(/\\x01/g, ' ').replace(/\\x02/g, '\\t');
  };

  // Search visible landmarks across light DOM and open shadow roots.
  const findAll = (root, match) => {
    const found = [];
    const scan = (node) => {
      if (node.nodeType !== 1) return;
      if (SKIP.has(tagOf(node)) || !isVisible(node)) return;
      if (match(node)) found.push(node);
      for (const child of childrenOf(node)) scan(child);
    };
    scan(root);
    return found;
  };

  const containsDeep = (outer, inner) => {
    for (let cur = inner; cur;) {
      if (outer.contains(cur)) return true;
      const root = cur.getRootNode && cur.getRootNode();
      cur = root && root.host ? root.host : null;
    }
    return false;
  };
  const outerOnly = (els) => els.filter((el) => !els.some((other) => other !== el && containsDeep(other, el)));

  const body = doc.body || doc.documentElement;
  let text = '';
  let leftOut = 0;
  let focus = null;
  if (body) {
    const mains = outerOnly(findAll(body, (el) => el.tagName === 'MAIN' || el.getAttribute('role') === 'main'));
    // Only focus on <article> when there is a SINGLE top-level article (e.g. a blog post),
    // never when a page lists multiple <article> cards/flats/posts without <main>.
    focus = mains.length === 1 ? mains[0] : null;
    if (!focus && mains.length === 0) {
      const articles = outerOnly(findAll(body, (el) => el.tagName === 'ARTICLE'));
      if (articles.length === 1) focus = articles[0];
    }
    const cleanText = tidy(walkText(body, true));
    const focusText = focus ? tidy(walkText(focus, true)) : '';
    const h1s = findAll(body, (el) => el.tagName === 'H1');
    const h1Text = h1s[0] ? tidy(walkText(h1s[0], false)).replace(/^#+\\s*/, '') : '';
    if (focusText.length >= 200 && focusText.length >= cleanText.length * 0.4) {
      text = h1Text && !focusText.toLowerCase().includes(h1Text.toLowerCase().slice(0, 40))
        ? '# ' + h1Text + '\\n\\n' + focusText
        : focusText;
    } else {
      focus = null;
      text = cleanText;
    }
    const wholeText = tidy(walkText(body, false));
    if (options.whole || text.length < 120) text = wholeText;
    leftOut = Math.max(0, wholeText.length - text.length);
  }

  const pickSrcset = (srcset) => {
    const candidates = [];
    for (const part of srcset.split(',')) {
      const tokens = part.trim().split(/\\s+/);
      const url = tokens[0];
      if (!url || url.startsWith('data:')) continue;
      const desc = tokens[1] || '';
      const w = desc.endsWith('w') ? parseInt(desc, 10) : desc.endsWith('x') ? parseFloat(desc) * 600 : 800;
      if (!Number.isFinite(w)) continue;
      const score = w >= 400 && w <= 1600 ? 10000 - Math.abs(w - 900) : w > 1600 ? 5000 - (w - 1600) : w;
      candidates.push({ url, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] ? candidates[0].url : '';
  };

  const links = [];
  const images = [];
  let linkCount = 0;
  let imageCount = 0;
  if (body && (options.links || options.images)) {
    const seenLinks = new Map();
    const seenImages = new Map();
    if (options.images) {
      const og = doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
      const ogUrl = og ? resolveUrl(og.getAttribute('content')) : '';
      if (ogUrl && !ogUrl.toLowerCase().endsWith('.svg')) seenImages.set(ogUrl, doc.title || '');
    }
    const baseNoHash = effectiveBase.split('#')[0];
    const collect = (node, skipBoilerplate) => {
      if (node.nodeType !== 1) return;
      const tag = tagOf(node);
      if (SKIP.has(tag) || !isVisible(node) || looksJsonBlob(node)) return;
      if (skipBoilerplate && isBoilerplate(node)) return;
      if (options.links && tag === 'A') {
        const href = resolveUrl(node.getAttribute('href'));
        if (href && href !== effectiveBase && !href.startsWith(baseNoHash + '#')) {
          const img = node.querySelector('img');
          const icon = node.querySelector('svg title');
          const pictured = (img && img.getAttribute('alt')) || (icon && icon.textContent);
          const label = (tidy(walkText(node, false)).replace(/\\n+/g, ' ') ||
            node.getAttribute('aria-label') || node.getAttribute('title') || pictured || '')
            .replace(PUA, '').replace(/\\s+/g, ' ').trim().slice(0, 160);
          if (label) {
            const prev = seenLinks.get(href);
            if (prev === undefined || label.length > prev.length) seenLinks.set(href, label);
          }
        }
      }
      if (options.images && tag === 'IMG') {
        const rawUrl = [
          node.getAttribute('data-srcset') ? pickSrcset(node.getAttribute('data-srcset')) : '',
          node.getAttribute('srcset') ? pickSrcset(node.getAttribute('srcset')) : '',
          node.getAttribute('data-src'),
          node.getAttribute('data-lazy-src'),
          node.getAttribute('data-original'),
          node.getAttribute('data-url'),
          view ? node.currentSrc : '',
          node.getAttribute('src')
        ].map((u) => resolveUrl(u)).find(Boolean);
        if (rawUrl) {
          const lower = rawUrl.toLowerCase();
          const skipIcon = lower.endsWith('.svg') || lower.includes('.svg?') || lower.endsWith('.ico') ||
            lower.includes('/1x1') || lower.includes('spacer.') || lower.includes('blank.gif') || lower.includes('pixel.gif');
          const attrW = parseInt(node.getAttribute('width') || '', 10);
          const attrH = parseInt(node.getAttribute('height') || '', 10);
          const rect = view ? node.getBoundingClientRect() : null;
          const w = (view && (node.naturalWidth || (rect && rect.width))) || (Number.isFinite(attrW) ? attrW : 0);
          const h = (view && (node.naturalHeight || (rect && rect.height))) || (Number.isFinite(attrH) ? attrH : 0);
          const minDim = view ? 80 : 60;
          if (!skipIcon && !(w > 0 && w < minDim) && !(h > 0 && h < minDim)) {
            const alt = (node.getAttribute('alt') || '').replace(PUA, '').replace(/\\s+/g, ' ').trim();
            if (!seenImages.has(rawUrl) || (alt && !seenImages.get(rawUrl))) seenImages.set(rawUrl, alt);
          }
        }
      }
      if (options.images && tag === 'SOURCE' && node.closest('picture')) {
        const type = (node.getAttribute('type') || '').toLowerCase();
        if (!type || type.startsWith('image/')) {
          const cand = resolveUrl(
            node.getAttribute('srcset') ? pickSrcset(node.getAttribute('srcset')) : node.getAttribute('src')
          );
          if (cand && !cand.toLowerCase().endsWith('.svg') && !seenImages.has(cand)) {
            seenImages.set(cand, '');
          }
        }
      }
      for (const child of childrenOf(node)) collect(child, skipBoilerplate);
    };
    // The main content's come first, so the limit cuts the menus' and not its own.
    collect(focus || body, true);
    collect(body, false);
    linkCount = seenLinks.size;
    imageCount = seenImages.size;
    for (const [url, label] of seenLinks) {
      links.push({ text: label, url });
      if (links.length >= ${MAX_LINKS_PER_PAGE}) break;
    }
    for (const [url, alt] of seenImages) {
      images.push({ url, alt });
      if (images.length >= ${MAX_IMAGES_PER_PAGE}) break;
    }
  }
  const hasScripts = Boolean(doc.querySelector('script'));
  const noscriptText = [...doc.querySelectorAll('noscript')].map((n) => n.textContent || '').join(' ');
  return { title: (doc.title || '').trim(), text, leftOut, links, linkCount, images, imageCount, hasScripts, noscriptText };
`

/** In-page isolated-world extractor for `read_page` on the active tab (live DOM + Shadow DOM). */
export const READ_PAGE_SCRIPT = `function (options) {
  const doc = document;
  const baseUrl = location.href;
  ${EXTRACT_DOCUMENT_BODY}
}`

const STRONG_BLOCK_MARKERS = [
  'just a moment...',
  'attention required! | cloudflare',
  'checking your browser',
  'verify you are human',
  'ich bin kein roboter',
  'please verify you are a human',
  'robot or human?',
  'are you a robot',
  'cf-challenge',
  'cf-turnstile',
  'px-captcha',
  'datadome'
]

function detectBlock(
  status: number,
  title: string,
  text: string,
  html: string
): string | undefined {
  if (status === 429) return 'HTTP 429 (rate limited)'
  const head = `${title}\n${text.slice(0, 1200)}`.toLowerCase()
  const htmlLower = html.length < 120_000 ? html.toLowerCase() : html.slice(0, 60_000).toLowerCase()
  if (status === 403 || status === 503) {
    if (
      STRONG_BLOCK_MARKERS.some((m) => head.includes(m) || htmlLower.includes(m)) ||
      head.includes('access denied') ||
      head.includes('captcha')
    ) {
      return `HTTP ${status} (blocked or bot check)`
    }
  }
  if (text.length < 1200) {
    const marker = STRONG_BLOCK_MARKERS.find((m) => head.includes(m))
    if (marker) return `bot check (${marker})`
  }
  return undefined
}

/** Decode HTML bytes honoring BOM, HTTP Content-Type charset, and `<meta charset>` (e.g. ISO-8859-1). */
export function decodeHtmlBytes(bytes: Buffer, contentType: string): string {
  // 1. Check UTF BOMs first.
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes)
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes)
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes)
  }
  // 2. Check Content-Type header charset.
  let charset = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType)?.[1]
  // 3. Sniff HTML <meta charset> or <meta http-equiv="Content-Type"> in the first 4 KB.
  if (!charset) {
    const head = bytes.subarray(0, Math.min(bytes.length, 4096)).toString('latin1')
    charset =
      /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i.exec(head)?.[1] ??
      /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i.exec(head)?.[1]
  }
  if (charset) {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      // Fall back to UTF-8 for unrecognized charset names.
    }
  }
  return new TextDecoder('utf-8').decode(bytes)
}

/** Parse HTML with Blink's real HTML5 parser inside the isolated helper window. */
export async function extractFromHtml(
  html: string,
  baseUrl: string,
  options: ExtractOptions = {},
  status = 200
): Promise<ExtractedPage> {
  const helper = await getHelper()
  const raw = (await helper.webContents.executeJavaScript(
    `((html, baseUrl, options) => {
      const doc = typeof Document.parseHTMLUnsafe === 'function'
        ? Document.parseHTMLUnsafe(html)
        : new DOMParser().parseFromString(html, 'text/html');
      ${EXTRACT_DOCUMENT_BODY}
    })(${JSON.stringify(html)}, ${JSON.stringify(baseUrl)}, ${JSON.stringify(options)})`
  )) as ExtractedPage & { hasScripts: boolean; noscriptText: string }

  const blocked = detectBlock(status, raw.title, raw.text, html)
  const noscriptSaysJs = /javascript/i.test(raw.noscriptText)
  const needsJs =
    !blocked &&
    status >= 200 &&
    status < 300 &&
    raw.hasScripts &&
    html.length > 1500 &&
    (raw.text.length < 150 ||
      (raw.text.length < 400 && (noscriptSaysJs || /enable javascript/i.test(raw.text))))

  return { ...raw, blocked, needsJs }
}

// ---------------------------------------------------------------------------
// Text filtering, formatting, and session-authenticated multi-URL fetching
// ---------------------------------------------------------------------------

/** Filter text to lines/paragraphs matching `find` (supports `|`-separated terms) with context. */
export function filterText(text: string, find: string): { matched: string; hits: number } {
  const terms = find
    .split('|')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  if (!terms.length) return { matched: text, hits: 0 }
  const lines = text.split('\n')
  const hitIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].toLowerCase()
    if (terms.some((term) => lower.includes(term))) hitIndices.push(i)
  }
  if (!hitIndices.length) return { matched: '', hits: 0 }
  const ranges: [number, number][] = []
  for (const idx of hitIndices) {
    const start = Math.max(0, idx - 1)
    const end = Math.min(lines.length - 1, idx + 1)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end)
    else ranges.push([start, end])
  }
  const blocks = ranges.map(([s, e]) =>
    lines
      .slice(s, e + 1)
      .filter(Boolean)
      .join('\n')
  )
  return { matched: blocks.join('\n…\n'), hits: hitIndices.length }
}

/** How many of a list are given, and of how many when it was cut. */
function counted(given: number, all: number): string {
  return all > given ? `${given} of ${all}, the main content's first` : String(given)
}

export interface FormatReadOptions {
  url: string
  status?: number
  find?: string
  links?: boolean
  images?: boolean
  maxChars: number
}

/** Format one extracted page cleanly and concisely for an agent. */
export function formatExtractedPage(page: ExtractedPage, options: FormatReadOptions): string {
  const lines: string[] = []
  const statusNote =
    options.status !== undefined && (options.status < 200 || options.status >= 300)
      ? ` [HTTP ${options.status}]`
      : ''
  lines.push(`URL: ${options.url}${statusNote}`)
  if (page.title) lines.push(`Title: ${page.title}`)
  if (page.blocked) {
    lines.push(
      `Note: Blocked or bot-checked (${page.blocked}). Open with navigate if user interaction is needed.`
    )
    return lines.join('\n')
  }
  if (page.needsJs) {
    lines.push(
      'Note: This page appears to be JavaScript-rendered (little static HTML text); open it with navigate to read it.'
    )
  }
  let body = page.text
  if (options.find) {
    const { matched, hits } = filterText(body, options.find)
    if (!hits) {
      lines.push(`No text matched ${JSON.stringify(options.find)}.`)
      body = ''
    } else {
      lines.push(`Matched ${hits} line(s) for ${JSON.stringify(options.find)}:`)
      body = matched
    }
  }
  if (body) {
    if (body.length > options.maxChars) {
      const cut = body.lastIndexOf('\n', options.maxChars)
      const at = cut > options.maxChars * 0.6 ? cut : options.maxChars
      body = `${body.slice(0, at)}\n[Cut at ${at} of ${body.length} chars; pass find or larger max_chars to read more.]`
    }
    lines.push('', body)
  }
  if (page.leftOut > 0) {
    lines.push(
      '',
      `[Left out: ${page.leftOut} characters of menus, footers or text beside the main content. find searches them too.]`
    )
  }
  if (options.links && page.links.length) {
    lines.push('', `Links (${counted(page.links.length, page.linkCount)}):`)
    for (const link of page.links) lines.push(`- ${link.text} → ${link.url}`)
  }
  if (options.images && page.images.length) {
    lines.push('', `Images (${counted(page.images.length, page.imageCount)}):`)
    for (const img of page.images) {
      lines.push(img.alt ? `- ${img.alt} → ${img.url}` : `- ${img.url}`)
    }
  }
  return lines.join('\n')
}

function resolveHttpUrl(raw: string | undefined, baseUrl: string): string | undefined {
  const trimmed = raw?.trim()
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    /^(?:javascript|data|blob|mailto|tel):/i.test(trimmed)
  ) {
    return undefined
  }
  try {
    const resolved = new URL(trimmed, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined
    return resolved.href
  } catch {
    return undefined
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function combineSignals(
  parent: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  const onAbort = (): void => controller.abort(parent?.reason)
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    }
  }
}

async function readLimitedBytes(
  response: Response,
  maxBytes: number,
  { truncate = false }: { truncate?: boolean } = {}
): Promise<Buffer | undefined> {
  const lenHeader = Number(response.headers.get('content-length') ?? 0)
  if (!truncate && lenHeader > maxBytes) return undefined
  const reader = response.body?.getReader()
  if (!reader) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength <= maxBytes) return buf
    return truncate ? buf.subarray(0, maxBytes) : undefined
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (total + value.byteLength > maxBytes) {
      if (truncate) {
        chunks.push(value.subarray(0, maxBytes - total))
        void reader.cancel().catch(() => undefined)
        break
      }
      void reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(value)
    total += value.byteLength
  }
  return Buffer.concat(chunks)
}

function sameSiteReferer(targetUrl: string, currentUrl: string): string | undefined {
  try {
    const a = new URL(targetUrl)
    const b = new URL(currentUrl)
    if (b.protocol !== 'http:' && b.protocol !== 'https:') return undefined
    return a.origin === b.origin ? b.href : `${b.origin}/`
  } catch {
    return undefined
  }
}

export interface FetchUrlsOptions {
  find?: string
  links?: boolean
  images?: boolean
  maxChars: number
}

/**
 * Fetch 1..MAX_FETCH_URLS URLs using the browser profile's Electron session
 * (signed-in cookies, cleaned user agent, no CORS restriction), parse with
 * Blink's HTML5 parser, and stop automatically per host on 429 or bot checks.
 */
export async function fetchUrls(
  browserSession: Session,
  urls: string[],
  baseUrl: string,
  options: FetchUrlsOptions,
  signal?: AbortSignal
): Promise<string> {
  const blockedHosts = new Map<string, string>()
  const lastHostStart = new Map<string, number>()
  const results = new Array<string>(urls.length)
  let nextIndex = 0

  const fetchOne = async (index: number): Promise<void> => {
    const raw = urls[index]
    const resolved = resolveHttpUrl(raw, baseUrl || 'https://invalid.local/')
    if (!resolved) {
      results[index] =
        `URL: ${raw}\nError: Only http:// and https:// URLs can be fetched (use navigate for file:// URLs).`
      return
    }
    const host = new URL(resolved).host
    const priorBlock = blockedHosts.get(host)
    if (priorBlock) {
      results[index] =
        `URL: ${resolved}\nSkipped: Stopped fetching ${host} after an earlier response was blocked (${priorBlock}).`
      return
    }
    if (signal?.aborted) {
      results[index] = `URL: ${resolved}\nCancelled.`
      return
    }
    const prev = lastHostStart.get(host) ?? 0
    const waitMs = prev + SAME_HOST_STAGGER_MS - Date.now()
    lastHostStart.set(host, Math.max(Date.now(), prev + SAME_HOST_STAGGER_MS))
    if (waitMs > 0) await sleep(waitMs)
    if (blockedHosts.has(host)) {
      results[index] =
        `URL: ${resolved}\nSkipped: Stopped fetching ${host} after an earlier response was blocked (${blockedHosts.get(host)}).`
      return
    }

    const headers: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    }
    const referer = baseUrl ? sameSiteReferer(resolved, baseUrl) : undefined
    if (referer) headers.Referer = referer

    const { signal: reqSignal, cleanup } = combineSignals(signal, PAGE_TIMEOUT_MS)
    try {
      const response = await browserSession.fetch(resolved, {
        method: 'GET',
        headers,
        cache: 'no-cache',
        redirect: 'follow',
        signal: reqSignal
      })
      const finalUrl = response.url || resolved
      const contentType = response.headers.get('content-type') ?? ''
      const ctLower = contentType.toLowerCase()
      const isHtml = ctLower.includes('html') || ctLower.includes('xhtml') || !ctLower
      const isPlainText =
        ctLower.includes('json') ||
        ctLower.includes('text/plain') ||
        ctLower.includes('text/markdown') ||
        ctLower.includes('text/csv') ||
        ctLower.includes('xml')

      if (!isHtml && !isPlainText) {
        void response.body?.cancel().catch(() => undefined)
        const size = response.headers.get('content-length')
        const sizeNote = size ? `, ${Math.round(Number(size) / 1024)} KB` : ''
        results[index] =
          `URL: ${finalUrl} [HTTP ${response.status}]\nBinary content (${contentType || 'unknown'}${sizeNote}). Use download or navigate.`
        return
      }

      const bytes = await readLimitedBytes(response, MAX_HTML_BYTES, { truncate: true })
      const rawText = decodeHtmlBytes(bytes ?? Buffer.alloc(0), contentType)
      if (!isHtml) {
        const page: ExtractedPage = {
          title: '',
          text: rawText.trim(),
          leftOut: 0,
          links: [],
          linkCount: 0,
          images: [],
          imageCount: 0,
          blocked: response.status === 429 ? 'HTTP 429 (rate limited)' : undefined
        }
        if (page.blocked) blockedHosts.set(host, page.blocked)
        results[index] = formatExtractedPage(page, {
          url: finalUrl,
          status: response.status,
          ...options
        })
        return
      }

      const page = await extractFromHtml(
        rawText,
        finalUrl,
        { whole: options.find !== undefined, links: options.links, images: options.images },
        response.status
      )
      if (page.blocked) blockedHosts.set(host, page.blocked)
      results[index] = formatExtractedPage(page, {
        url: finalUrl,
        status: response.status,
        ...options
      })
    } catch (error) {
      const message =
        reqSignal.aborted && !signal?.aborted
          ? `Timed out after ${PAGE_TIMEOUT_MS / 1000}s`
          : (error as Error).message
      results[index] = `URL: ${resolved}\nError: ${message}`
    } finally {
      cleanup()
    }
  }

  const workers = Array.from({ length: Math.min(FETCH_CONCURRENCY, urls.length) }, async () => {
    while (nextIndex < urls.length) {
      const idx = nextIndex++
      await fetchOne(idx)
    }
  })
  await Promise.all(workers)
  return urls.length === 1
    ? results[0]
    : results.map((r, i) => `=== [${i + 1}/${urls.length}] ===\n${r}`).join('\n\n')
}

// ---------------------------------------------------------------------------
// Chromium Canvas contact sheet composer (full Unicode/RTL + SVG/WebP/AVIF)
// ---------------------------------------------------------------------------

function gridLayout(count: number): { cols: number; rows: number; tileW: number; tileH: number } {
  if (count <= 2) return { cols: 2, rows: 1, tileW: 560, tileH: 420 }
  if (count <= 4) return { cols: 2, rows: 2, tileW: 540, tileH: 400 }
  if (count <= 6) return { cols: 3, rows: 2, tileW: 390, tileH: 300 }
  if (count <= 9) return { cols: 3, rows: 3, tileW: 380, tileH: 285 }
  if (count <= 12) return { cols: 4, rows: 3, tileW: 310, tileH: 235 }
  return { cols: 4, rows: 4, tileW: 295, tileH: 220 }
}

export interface SheetImageRequest {
  url: string
  label?: string
}

export interface ContactSheetResult {
  image?: EncodedImage
  summary: string
}

/**
 * Fetch 1..MAX_SHEET_IMAGES image URLs through the browser session and compose
 * either one resized image (for 1 URL) or one labeled contact-sheet grid (for
 * 2..16 URLs) via Chromium's `<canvas>` (supports JPEG, PNG, WebP, AVIF, GIF,
 * SVG and full Unicode/Arabic/CJK/emoji labels).
 */
export async function fetchContactSheet(
  browserSession: Session,
  items: SheetImageRequest[],
  baseUrl: string,
  signal?: AbortSignal
): Promise<ContactSheetResult> {
  interface FetchedTile {
    base64?: string
    mimeType?: string
    error?: string
    url: string
    label?: string
  }
  const fetched = new Array<FetchedTile>(items.length)
  let nextIndex = 0

  const fetchOne = async (index: number): Promise<void> => {
    const item = items[index]
    const resolved = resolveHttpUrl(item.url, baseUrl || 'https://invalid.local/')
    if (!resolved) {
      fetched[index] = { url: item.url, label: item.label, error: 'invalid or non-http(s) URL' }
      return
    }
    const headers: Record<string, string> = {
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/svg+xml,image/*;q=0.8'
    }
    const referer = baseUrl ? sameSiteReferer(resolved, baseUrl) : undefined
    if (referer) headers.Referer = referer

    const { signal: reqSignal, cleanup } = combineSignals(signal, IMAGE_TIMEOUT_MS)
    try {
      const response = await browserSession.fetch(resolved, {
        method: 'GET',
        headers,
        cache: 'no-cache',
        redirect: 'follow',
        signal: reqSignal
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined)
        fetched[index] = { url: resolved, label: item.label, error: `HTTP ${response.status}` }
        return
      }
      const bytes = await readLimitedBytes(response, MAX_IMAGE_BYTES)
      if (!bytes || !bytes.length) {
        fetched[index] = { url: resolved, label: item.label, error: 'empty or over 15 MB' }
        return
      }
      const rawMime = (response.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase()
      const looksSvg =
        rawMime.includes('svg') ||
        resolved.toLowerCase().endsWith('.svg') ||
        /^\s*(?:<\?xml[\s\S]*?)?<svg\b/i.test(bytes.subarray(0, 512).toString('utf8'))
      fetched[index] = {
        url: resolved,
        label: item.label,
        base64: bytes.toString('base64'),
        mimeType: looksSvg ? 'image/svg+xml' : rawMime || 'image/jpeg'
      }
    } catch (error) {
      fetched[index] = {
        url: resolved,
        label: item.label,
        error:
          reqSignal.aborted && !signal?.aborted
            ? `timed out after ${IMAGE_TIMEOUT_MS / 1000}s`
            : (error as Error).message
      }
    } finally {
      cleanup()
    }
  }

  const workers = Array.from({ length: Math.min(IMAGE_CONCURRENCY, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      await fetchOne(idx)
    }
  })
  await Promise.all(workers)

  const layout = gridLayout(items.length)
  const helper = await getHelper()
  const composed = (await helper.webContents.executeJavaScript(
    `(async (tiles, layout, maxSingleEdge, pngPixelLimit, jpegQuality) => {
      const decodeTile = async (tile) => {
        if (!tile.base64) return { error: tile.error || 'failed' };
        try {
          const bin = atob(tile.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          let blob;
          if ((tile.mimeType || '').includes('svg')) {
            // Ensure viewBox-only SVGs have explicit pixel dimensions so Image decodes cleanly.
            const svgText = new TextDecoder('utf-8').decode(bytes);
            const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml');
            const svg = parsed.documentElement;
            if (svg && svg.tagName.toLowerCase() === 'svg') {
              const hasW = /^[0-9.]+(?:px)?$/.test((svg.getAttribute('width') || '').trim());
              const hasH = /^[0-9.]+(?:px)?$/.test((svg.getAttribute('height') || '').trim());
              if (!hasW || !hasH) {
                const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\\s,]+/).map(Number);
                const vw = vb.length === 4 && vb[2] > 0 ? vb[2] : 400;
                const vh = vb.length === 4 && vb[3] > 0 ? vb[3] : 300;
                if (!hasW) svg.setAttribute('width', String(vw));
                if (!hasH) svg.setAttribute('height', String(vh));
              }
              blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
            } else {
              blob = new Blob([bytes], { type: 'image/svg+xml' });
            }
          } else {
            blob = new Blob([bytes], { type: tile.mimeType || 'image/jpeg' });
          }
          const url = URL.createObjectURL(blob);
          try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;
            if (!w || !h) return { error: 'empty image' };
            return { img, w, h, mayHaveAlpha: !(tile.mimeType || '').includes('jpeg') };
          } finally {
            URL.revokeObjectURL(url);
          }
        } catch (err) {
          return { error: 'unsupported or corrupt image (' + (tile.mimeType || 'unknown') + ')' };
        }
      };

      const decoded = await Promise.all(tiles.map(decodeTile));
      const meta = decoded.map((d, i) => ({
        ok: Boolean(d.img),
        w: d.w,
        h: d.h,
        error: d.error || tiles[i].error
      }));
      const okCount = meta.filter((m) => m.ok).length;
      if (okCount === 0) return { meta };

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Single image: render cleanly scaled without contact-sheet chrome.
      if (tiles.length === 1 && decoded[0].img) {
        const { img, w, h, mayHaveAlpha } = decoded[0];
        const fit = Math.min(1, maxSingleEdge / Math.max(w, h));
        const outW = Math.max(1, Math.round(w * fit));
        const outH = Math.max(1, Math.round(h * fit));
        canvas.width = outW;
        canvas.height = outH;
        const usePng = outW * outH <= pngPixelLimit;
        if (mayHaveAlpha && !usePng) {
          ctx.fillStyle = '#f0f2f5';
          ctx.fillRect(0, 0, outW, outH);
        }
        ctx.drawImage(img, 0, 0, outW, outH);
        const mimeType = usePng ? 'image/png' : 'image/jpeg';
        const dataUrl = usePng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', jpegQuality / 100);
        return { meta, image: { mimeType, data: dataUrl.split(',')[1] } };
      }

      // Multi-image contact sheet with native Unicode/RTL typography.
      const { cols, rows, tileW, tileH } = layout;
      const headerH = 28;
      const gap = 6;
      const cellH = tileH + headerH;
      canvas.width = gap + cols * (tileW + gap);
      canvas.height = gap + rows * (cellH + gap);
      ctx.fillStyle = '#111317';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (let i = 0; i < tiles.length; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = gap + col * (tileW + gap);
        const cy = gap + row * (cellH + gap);
        const d = decoded[i];

        ctx.fillStyle = d.img ? '#1d222b' : '#782024';
        ctx.fillRect(cx, cy, tileW, headerH);

        const labelText = tiles[i].label
          ? '#' + (i + 1) + ' ' + tiles[i].label
          : d.img ? '#' + (i + 1) : '#' + (i + 1) + ' FAILED';
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx + 8, cy, tileW - 16, headerH);
        ctx.clip();
        ctx.fillStyle = '#f5f7fa';
        ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, cx + 8, cy + headerH / 2);
        ctx.restore();

        const bodyY = cy + headerH;
        ctx.fillStyle = '#1a1d23';
        ctx.fillRect(cx, bodyY, tileW, tileH);

        if (!d.img) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cx + 10, bodyY, tileW - 20, tileH);
          ctx.clip();
          ctx.fillStyle = '#e68c8c';
          ctx.font = '500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
          ctx.textBaseline = 'middle';
          ctx.fillText(d.error || 'FAILED', cx + 10, bodyY + tileH / 2);
          ctx.restore();
          continue;
        }

        const fit = Math.min(tileW / d.w, tileH / d.h);
        const drawW = Math.max(1, Math.min(tileW, Math.round(d.w * fit)));
        const drawH = Math.max(1, Math.min(tileH, Math.round(d.h * fit)));
        const ox = cx + Math.floor((tileW - drawW) / 2);
        const oy = bodyY + Math.floor((tileH - drawH) / 2);
        if (d.mayHaveAlpha) {
          ctx.fillStyle = '#f0f2f5';
          ctx.fillRect(ox, oy, drawW, drawH);
        }
        ctx.drawImage(d.img, ox, oy, drawW, drawH);
      }

      const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality / 100);
      return { meta, image: { mimeType: 'image/jpeg', data: dataUrl.split(',')[1] } };
    })(${JSON.stringify(fetched)}, ${JSON.stringify(layout)}, ${MAX_SINGLE_IMAGE_EDGE}, ${PNG_PIXEL_LIMIT}, ${JPEG_QUALITY})`
  )) as {
    meta: { ok: boolean; w?: number; h?: number; error?: string }[]
    image?: EncodedImage
  }

  const okCount = composed.meta.filter((m) => m.ok).length
  const indexLines = fetched.map((entry, idx) => {
    const m = composed.meta[idx]
    const tag = entry.label ? `#${idx + 1} ${entry.label}` : `#${idx + 1}`
    return m.ok
      ? `${tag}: ${m.w}×${m.h} (${entry.url})`
      : `${tag}: FAILED (${m.error ?? 'failed'}) (${entry.url})`
  })

  if (okCount === 0 || !composed.image) {
    return {
      summary: `None of the ${items.length} image(s) could be loaded:\n${indexLines.join('\n')}`
    }
  }
  if (items.length === 1) {
    return { image: composed.image, summary: indexLines[0] }
  }
  return {
    image: composed.image,
    summary: `Contact sheet of ${okCount}/${items.length} image(s) (${layout.cols}×${layout.rows} grid):\n${indexLines.join('\n')}`
  }
}
