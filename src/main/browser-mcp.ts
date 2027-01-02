import { once } from 'node:events'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import type { WebContents } from 'electron'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { sendGate } from './approvals'
import { normalizeUrl, type BuiltinBrowser, type ChatPage } from './browser'
import { languageArg, paceArg } from './chats-mcp'
import {
  BROWSER_GUIDANCE,
  BROWSER_SERVER as SERVER_NAME,
  formatDuration,
  offeredSpeech,
  speechOffered,
  VERIFY_GUIDANCE,
  type BrowserRouting
} from './mcp-hub'
import { MAX_EVALUATE_SECONDS, type PageRequest } from './page-driver'
import {
  DEFAULT_BATCH_CHARS,
  DEFAULT_SINGLE_CHARS,
  fetchContactSheet,
  fetchUrls,
  formatExtractedPage,
  MAX_FETCH_URLS,
  MAX_PAGE_CHARS,
  MAX_SHEET_IMAGES
} from './page-extract'
import { COLORS, type Shape, type ShapeStyle, type Target } from './page-overlay'
import {
  after,
  before,
  dialogNote,
  image,
  noPictures,
  shown,
  snapshot,
  text,
  untilDialog,
  type ToolResult
} from './page-results'
import { ACT_DESCRIPTION, onlyWaits, runSteps, stepsArg } from './page-steps'
import type { PageRecorder } from './recording'
import { BROWSER_TUTORIAL_SKILL } from './skills'
import { getState } from './store'
import { buildWalkthrough, type WalkthroughApi } from './walkthrough'

/**
 * Tool definitions for the built-in browser MCP server, loaded on demand when
 * an agent sends its first browser MCP request (see mcp-hub.ts).
 */

/** How long navigate waits for a page to load before reading what has loaded. */
const NAVIGATION_TIMEOUT = 15_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** What a promise comes to, or undefined when the signal aborts first. */
async function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return undefined
  const stop = new AbortController()
  const aborted = once(signal, 'abort', { signal: stop.signal }).then(() => undefined)
  try {
    return await Promise.race([work, aborted])
  } finally {
    stop.abort()
  }
}

/** Chromium's ERR_ABORTED. */
const ABORTED = -3

/** What navigate takes in place of a URL: the browser's own buttons. */
const BUTTONS: Record<string, (contents: WebContents) => void> = {
  back: (contents) => contents.navigationHistory.goBack(),
  forward: (contents) => contents.navigationHistory.goForward(),
  reload: (contents) => contents.reload(),
  'hard reload': (contents) => contents.reloadIgnoringCache()
}

/** Press one of the browser's buttons and return the page it leads to. */
async function press(
  page: ChatPage,
  button: string,
  picture: BuiltinBrowser | undefined
): Promise<ToolResult> {
  const history = page.contents.navigationHistory
  if (button === 'back' && !history.canGoBack()) return text('There is no page to go back to.')
  if (button === 'forward' && !history.canGoForward()) {
    return text('There is no page to go forward to.')
  }
  await page.driver.attach()
  const start = before(page)
  BUTTONS[button](page.contents)
  return after(
    page,
    button === 'back' || button === 'forward' ? `Went ${button}.` : 'Reloaded.',
    start,
    {
      picture
    }
  )
}

/**
 * Open a URL in a tab and return its snapshot, as soon as the page can be
 * read: its images may still be loading. A slow, redirected or file URL is not
 * an error.
 */
async function load(
  page: ChatPage,
  url: string,
  picture: BuiltinBrowser | undefined
): Promise<ToolResult> {
  const button = url.trim().toLowerCase()
  if (Object.hasOwn(BUTTONS, button)) return press(page, button, picture)
  const from = page.contents.getURL()
  const target = normalizeUrl(url)
  // Connected before the page loads, so the network tool has its requests from the first.
  await page.driver.attach()
  await page.driver.stopLoading()
  const start = before(page)
  const loading = page.contents.loadURL(target)
  let note = ''
  try {
    const result = await untilDialog(page, () =>
      Promise.race([loading, page.driver.nextDocument(NAVIGATION_TIMEOUT)])
    )
    // Whatever becomes of the rest of the page (an image, a redirect), it is there.
    loading.catch(() => undefined)
    if ('dialog' in result) return text(dialogNote(result.dialog))
    if (page.driver.documents === start.document && page.contents.isLoadingMainFrame()) {
      note = `${target} has not answered after ${NAVIGATION_TIMEOUT / 1000}s; this is the page as it was.`
    }
  } catch (error) {
    // Another navigation took over (a redirect or the page's script), or the
    // URL turned out to be a file, which downloads instead.
    if ((error as { errno?: number }).errno !== ABORTED) throw error
    await untilDialog(page, () => page.driver.settle(start.at))
    if (page.contents.getURL() === from && page.driver.documents === start.document) {
      note = `The page did not change. If ${target} is a file, it was downloaded (see download).`
    }
  }
  return after(page, note, start, { watch: false, picture })
}

/** Every tool takes this: which chat's browser to use, for agents that share one tool address. */
const browserArg = {
  browser: z
    .string()
    .optional()
    .describe('Your browser ID, if the conversation gave you one. Omit it otherwise.')
}

/** Page tools take this: which tab to act in. */
const pageArgs = {
  ...browserArg,
  tab: z
    .string()
    .optional()
    .describe('Tab to act in, like t2 (see tabs). The active tab when omitted.')
}

const refArg = z.string().describe('Element ref from the latest snapshot, like e12 or f1e3')

/** Tools that change what the page shows take this: a picture of it with their answer. */
const pictureArg = {
  screenshot: z
    .boolean()
    .optional()
    .describe('Add a screenshot of the page afterwards, when how it looks matters')
}

/**
 * For the main tools, which an agent has before it from the start. Claude Code
 * otherwise lists MCP tools by name only and searches for one before its first
 * call, as it does for the rest of these.
 */
const ALWAYS = { _meta: { 'anthropic/alwaysLoad': true } }

/** A point of the latest screenshot, in its pixels (the page's CSS pixels). */
const pointArg = {
  x: z.number().describe('Pixels from the left edge of the latest screenshot'),
  y: z.number().describe('Pixels from the top edge of the latest screenshot')
}

/** What a drawing marks: an element, or a point of the latest screenshot. */
const markArgs = {
  ref: z
    .string()
    .optional()
    .describe(
      'Element ref from the latest snapshot, like e12. Drawings on elements follow them as the page scrolls.'
    ),
  x: pointArg.x
    .optional()
    .describe('Without ref: pixels from the left edge of the latest screenshot'),
  y: pointArg.y
    .optional()
    .describe('Without ref: pixels from the top edge of the latest screenshot')
}

const colorArg = z
  .union([z.enum(COLORS), z.string().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)])
  .optional()
  .describe('A color name, or any hex color like #1e90ff; red if left out')

/**
 * The longest one wait for the user's click lasts. MCP clients give up on a
 * tool call after 60 s by default (the MCP SDK, Cline), so a longer wait is
 * made of several calls.
 */
const CLICK_WAIT_SECONDS = 50

/** Requests the network tool lists unasked: the page's documents and its calls to servers. */
const CALLS = new Set(['Document', 'Fetch', 'XHR', 'EventSource'])
/** Requests the network tool lists at most, the latest ones. */
const MAX_LISTED_REQUESTS = 50
/** Longest address in the network tool's list, in characters (data: URLs run long). */
const MAX_LISTED_URL = 200

/** How a request ended, for the network tool: its status, why it failed, or that it has not. */
function outcome(request: PageRequest): string {
  if (request.error) return `failed (${request.error})`
  if (request.status === undefined) return 'pending'
  return request.ms === undefined ? `${request.status} (loading)` : String(request.status)
}

/** One line of the network tool's list. */
function requestLine(request: PageRequest): string {
  const url =
    request.url.length > MAX_LISTED_URL ? `${request.url.slice(0, MAX_LISTED_URL)}…` : request.url
  const took = request.ms === undefined ? '' : `${request.ms}ms`
  return [request.id, outcome(request), request.method, url, request.type, took].join('\t')
}

function headerLines(headers: Record<string, string> = {}): string {
  return Object.entries(headers)
    .map(([name, value]) => `  ${name}: ${value}`)
    .join('\n')
}

/** A drawing's target from its ref, or its x and y (and size); `what` names it in errors. */
function markTarget(
  mark: { ref?: string; x?: number; y?: number; width?: number; height?: number },
  what: string
): Target {
  if (mark.ref) {
    if (mark.x !== undefined || mark.y !== undefined) {
      throw new Error(`${what}: pass either ref or x and y, not both.`)
    }
    return { ref: mark.ref }
  }
  if (mark.x === undefined || mark.y === undefined) {
    throw new Error(`${what}: pass a ref, or x and y.`)
  }
  return { x: mark.x, y: mark.y, width: mark.width, height: mark.height }
}

/** How a drawing's target reads in a tool result. */
function described(target: Target): string {
  return 'ref' in target ? target.ref : `(${target.x}, ${target.y})`
}

/**
 * What each chat's latest tutorial step says (show_step's say), until it has
 * been said. The chat's next change to what the user sees waits for it, so the
 * page never moves on while the voice still talks about it.
 */
const narrations = new Map<string, Promise<void>>()
/** How long the page stays as it is after a step has been told, before the chat changes it. */
const AFTER_TELLING_MS = 800

/** What the voice says with a step, as show_step takes it. */
const sayArg = z
  .object({
    text: z
      .string()
      .describe(
        'One to three plain spoken sentences, in the language you write to the user in; never code, paths or URLs'
      ),
    language: languageArg,
    pace: paceArg
  })
  .optional()
  .describe('What the voice says as the step shows')

/** Music under a video is read whole, so a file larger than this is turned away. */
const MAX_MUSIC_BYTES = 50_000_000
/** play lets a page play for at most this long. */
const MAX_PLAY_SECONDS = 120

/** A box or an arrow to draw, as annotate and show_step take it. */
const shapeArg = z.object({
  type: z
    .enum(['box', 'circle', 'highlight', 'underline', 'arrow', 'note', 'svg'])
    .describe(
      "box: a frame around it. circle: an ellipse around it. highlight: a marker's tint over it. underline: a line under it. arrow: points at ref or x,y (tip) from from_ref or from_x,from_y (tail). note: just its text, at the spot. svg: your own drawing, anything you can draw in SVG."
    ),
  ...markArgs,
  width: z.number().optional().describe('A shape at x and y: its width in pixels'),
  height: z.number().optional().describe('A shape at x and y: its height in pixels'),
  text: z
    .string()
    .optional()
    .describe(
      'Label text (use text, not label): above a shape, at the tail of an arrow, or a note body'
    ),
  from_ref: z
    .string()
    .optional()
    .describe(
      'Arrow tail: the element it starts from (tip is ref or x,y). Omitted, it starts up and to the side of what it points at.'
    ),
  from_x: z
    .number()
    .optional()
    .describe('Arrow tail: where it starts, in screenshot pixels (tip is x,y or ref)'),
  from_y: z
    .number()
    .optional()
    .describe('Arrow tail: where it starts, in screenshot pixels (tip is x,y or ref)'),
  color: colorArg,
  // Every style is optional: left out, the shape has its usual look.
  stroke: z.number().min(1).max(16).optional().describe('Line width in pixels; 3 if left out'),
  dashed: z.boolean().optional().describe('A dashed line'),
  fill: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('How strongly the inside is tinted, 0 to 1; light if left out'),
  padding: z.number().min(-20).max(80).optional().describe('Room around the target, in pixels'),
  radius: z.number().min(0).max(200).optional().describe("A box's corner radius, in pixels"),
  label_side: z
    .enum(['top', 'bottom', 'left', 'right', 'inside'])
    .optional()
    .describe('Where a label goes by its shape; top if left out (bottom when no room)'),
  head: z.boolean().optional().describe('Arrow: false for a plain line without a head'),
  svg: z
    .string()
    .max(20_000)
    .optional()
    .describe(
      "svg: the drawing's markup, an <svg> element with any shapes, paths, gradients, text and styles. With a viewBox it stretches over the element or the area; at a point it keeps its own width and height. Scripts, event attributes and outside links are taken out."
    ),
  label_style: z
    .string()
    .max(1_000)
    .optional()
    .describe('CSS for the label, like "font-size: 18px; border-radius: 0; background: #111"')
})

/** Shapes as the overlay draws them; throws what is wrong with one. */
function toShapes(shapes: z.infer<typeof shapeArg>[]): Shape[] {
  return shapes.map((shape, n): Shape => {
    const what = `Shape ${n + 1} (${shape.type})`
    const target = markTarget(shape, what)
    const style: ShapeStyle = {
      color: shape.color ?? 'red',
      stroke: shape.stroke,
      dashed: shape.dashed,
      fill: shape.fill,
      padding: shape.padding,
      radius: shape.radius,
      labelSide: shape.label_side,
      labelStyle: shape.label_style
    }
    if (shape.type === 'arrow') {
      const from =
        shape.from_ref || shape.from_x !== undefined || shape.from_y !== undefined
          ? markTarget({ ref: shape.from_ref, x: shape.from_x, y: shape.from_y }, `${what} start`)
          : undefined
      return { ...style, kind: 'arrow', target, from, label: shape.text, head: shape.head }
    }
    if (shape.type === 'svg') {
      if (!shape.svg?.trim()) throw new Error(`${what}: an svg shape needs its svg markup.`)
      return { ...style, kind: 'svg', target, markup: shape.svg, label: shape.text }
    }
    if (shape.type === 'note') {
      if (!shape.text?.trim()) throw new Error(`${what}: a note needs its text.`)
    } else if (!('ref' in target) && !(target.width && target.height)) {
      throw new Error(`${what}: a ${shape.type} at x and y needs a width and height.`)
    }
    return { ...style, kind: shape.type, target, label: shape.text }
  })
}

/** After a drawing: what is in the way, which the overlay checked, so no screenshot is needed. */
function layoutNote(problems: string[]): string {
  return problems.length
    ? ` Fix this: ${problems.join('; ')}.`
    : ' Nothing covers what they mark, and all of it is in view.'
}

/**
 * Tools for one request. The chat comes from the `browser` argument (every chat
 * is told its ID in each prompt), or from `pathChat` when a per-chat address is
 * used, or falls back to the only running chat.
 */
export async function buildServer(
  browser: BuiltinBrowser,
  routing: BrowserRouting,
  recorder: PageRecorder,
  walkthroughs: WalkthroughApi,
  pathChat: string | undefined
): Promise<McpServer> {
  // The MCP SDK takes ~150 ms to load; it loads with the first request, not at launch.
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const server = new McpServer(
    { name: SERVER_NAME, version: '1.0.0' },
    { instructions: `${BROWSER_GUIDANCE} ${VERIFY_GUIDANCE}` }
  )

  const chatFor = (id: string | undefined): string => {
    const chatId =
      pathChat ?? (id ? routing.chatForBrowserId(id) : undefined) ?? routing.fallbackChat()
    if (!chatId) {
      throw new Error(
        'Could not tell which chat\'s browser to use. Pass your browser ID (given in the conversation) as "browser".'
      )
    }
    return chatId
  }

  /**
   * Until the page may change: the step the voice is telling has been told,
   * and while the chat records a video, all it said (speak too), so what the
   * video shows matches what it says.
   */
  const told = async (chatId: string): Promise<void> => {
    await narrations.get(chatId)
    if (recorder.recording(chatId)) await offeredSpeech()?.said(chatId)
  }

  /**
   * Run a tool on a chat's page. While a dialog holds the page nothing else can
   * run there, so only act's dialog step gets past one. A tool that changes what
   * the user sees waits until the voice has told what it shows (told); one
   * that only reads the page (`afterVoice: false`) goes ahead. What changes the
   * page is in the chat's video (`recorded`), which skips the rest.
   */
  const act = async (
    id: string | undefined,
    tab: string | undefined,
    work: (page: ChatPage) => Promise<ToolResult>,
    { duringDialog = false, afterVoice = true, recorded = afterVoice } = {}
  ): Promise<ToolResult> => {
    const chatId = chatFor(id)
    if (afterVoice) await told(chatId)
    const page = await browser.ensureReady(chatId, tab)
    if (page.dialog && !duringDialog) return text(`Nothing was done. ${dialogNote(page.dialog)}`)
    const before = new Set(browser.tabs(chatId).tabs)
    const release = recorded ? recorder.hold(chatId) : undefined
    // A video shows only what the agent puts on the page itself (point, show_step).
    page.driver.cursor = !recorder.recording(chatId)
    try {
      const result = await page.automate(() => work(page))
      return withOpenedTabs(chatId, before, result)
    } finally {
      release?.()
    }
  }

  /** Say which tabs an action opened (links to a new tab, window.open, popups). */
  const withOpenedTabs = (
    chatId: string,
    before: Set<ChatPage>,
    result: ToolResult
  ): ToolResult => {
    const { tabs, active } = browser.tabs(chatId)
    const opened = tabs.filter((tab) => !before.has(tab))
    const first = result.content[0]
    if (!opened.length || first?.type !== 'text') return result
    const notes = opened.map(
      (tab) =>
        `It opened tab ${tab.id} (${tab.contents.getURL() || 'loading'})${tab === active ? ', now the active tab' : ' in the background'}.`
    )
    return {
      ...result,
      content: [{ ...first, text: `${notes.join(' ')}\n${first.text}` }, ...result.content.slice(1)]
    }
  }

  server.registerTool(
    'navigate',
    {
      ...ALWAYS,
      description:
        "Open a URL in the user's Barebone browser, signed in to their accounts, and return the page: its text and its elements with refs. Any site, local dev server or file:// URL.",
      inputSchema: {
        url: z.string().describe('URL to open, or "back", "forward", "reload" or "hard reload"'),
        ...pictureArg,
        ...pageArgs
      }
    },
    ({ url, screenshot, browser: id, tab }) =>
      act(id, tab, (page) => load(page, url, screenshot ? browser : undefined))
  )

  server.registerTool(
    'snapshot',
    {
      ...ALWAYS,
      annotations: { readOnlyHint: true },
      description:
        'Read the page as it is now: roles, names, states and text, with the refs that act takes (e12, or f1e3 inside an iframe). navigate and act already answer with the page or what changed on it. On a big page, read a part: find gives only the lines that show a text, each under the elements that hold it; ref only that element and what is in it; both search inside it.',
      inputSchema: {
        ref: refArg.optional().describe('Read only this element and what is in it'),
        find: z
          .string()
          .min(1)
          .optional()
          .describe('Read only the lines that show this text; letter case does not matter'),
        ...pageArgs
      }
    },
    ({ ref, find, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          if (ref) await page.driver.checkRef(ref)
          const result = await untilDialog(page, () => page.driver.snapshot({ ref, find }))
          if ('dialog' in result) return text(dialogNote(result.dialog))
          const where = ref ? `in ${ref}` : 'on the page'
          if (find && !result.value) return text(`Nothing ${where} shows ${JSON.stringify(find)}.`)
          const note = find
            ? `Only the lines ${where} that show ${JSON.stringify(find)}, each under the elements that hold it. Pass one of their refs as ref to read that element whole.`
            : ref
              ? `Only ${ref} and what is in it.`
              : ''
          return shown(page, result.value, note)
        },
        { afterVoice: false }
      )
  )

  // Not "read": the app's own agent lists these tools without a prefix, beside its file tool read.
  server.registerTool(
    'read_page',
    {
      ...ALWAYS,
      annotations: { readOnlyHint: true },
      description:
        "Read clean text, links and content image URLs from the open tab's live DOM (including Shadow DOM and SPAs) without ARIA boilerplate or network requests. For fetching other URLs with the browser session, use fetch.",
      inputSchema: {
        find: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Keep only lines matching this text (use | for multiple terms, e.g. "price|terms|shipping"), with surrounding context'
          ),
        links: z.boolean().optional().describe('Include deduplicated links on the page'),
        images: z
          .boolean()
          .optional()
          .describe(
            'Include content image URLs on the page (pass them to fetch contact_sheet to inspect visually)'
          ),
        max_chars: z
          .number()
          .int()
          .min(500)
          .max(MAX_PAGE_CHARS)
          .optional()
          .describe(`Max text characters (default ${DEFAULT_SINGLE_CHARS})`),
        ...pageArgs
      }
    },
    ({ find, links, images, max_chars, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          const result = await untilDialog(page, () =>
            page.driver.readPage({ whole: find !== undefined, links, images })
          )
          if ('dialog' in result) return text(dialogNote(result.dialog))
          return text(
            formatExtractedPage(result.value, {
              url: page.contents.getURL(),
              find,
              links,
              images,
              maxChars: max_chars ?? DEFAULT_SINGLE_CHARS
            })
          )
        },
        { afterVoice: false }
      )
  )

  server.registerTool(
    'fetch',
    {
      ...ALWAYS,
      description: `Fetch URLs with the browser's signed-in session (real cookies and user agent, works cross-origin, no tab needed). Pass either urls (1–${MAX_FETCH_URLS} web pages -> clean extracted text, optional links and image URLs; stops automatically if a host rate-limits or bot-checks, and flags JS-only pages) OR contact_sheet (1–${MAX_SHEET_IMAGES} image URLs -> one labeled grid image, supporting JPEG, PNG, WebP, AVIF, GIF and SVG).`,
      inputSchema: {
        urls: z
          .array(z.string())
          .min(1)
          .max(MAX_FETCH_URLS)
          .optional()
          .describe(
            `Up to ${MAX_FETCH_URLS} page URLs to fetch (absolute, or relative to the open tab). Mutually exclusive with contact_sheet.`
          ),
        find: z
          .string()
          .min(1)
          .optional()
          .describe(
            'With urls: keep only lines matching this text (use | for multiple terms, e.g. "price|terms|shipping"), with surrounding context'
          ),
        links: z.boolean().optional().describe('With urls: include deduplicated links'),
        images: z
          .boolean()
          .optional()
          .describe(
            'With urls: include content image URLs (pass them to fetch contact_sheet to inspect visually)'
          ),
        max_chars: z
          .number()
          .int()
          .min(500)
          .max(MAX_PAGE_CHARS)
          .optional()
          .describe(
            `With urls: max text characters per page (default ${DEFAULT_SINGLE_CHARS} for 1 page, ${DEFAULT_BATCH_CHARS} per page for multiple)`
          ),
        contact_sheet: z
          .array(
            z.object({
              url: z.string().describe('Image URL (absolute, or relative to the open tab)'),
              label: z
                .string()
                .optional()
                .describe('Short label drawn on the tile, like "Option A"')
            })
          )
          .min(1)
          .max(MAX_SHEET_IMAGES)
          .optional()
          .describe(
            `Up to ${MAX_SHEET_IMAGES} image URLs to fetch and pack into one labeled contact-sheet image (or one image when given 1). Mutually exclusive with urls.`
          ),
        ...pageArgs
      }
    },
    async (
      { urls, find, links, images, max_chars, contact_sheet, browser: id, tab },
      { signal }
    ) => {
      if (Boolean(urls?.length) === Boolean(contact_sheet?.length)) {
        throw new Error(
          'Pass either urls (to read pages) or contact_sheet (to inspect images), not both.'
        )
      }
      const chatId = chatFor(id)
      const basePage = tab
        ? browser.tabs(chatId).tabs.find((t) => t.id === tab)
        : browser.activePage(chatId)
      const baseUrl = basePage?.contents.getURL() || basePage?.url || ''
      if (contact_sheet?.length) {
        const sheet = await fetchContactSheet(
          browser.sessionOf(chatId),
          contact_sheet,
          baseUrl,
          signal
        )
        return {
          content: [
            { type: 'text', text: sheet.summary },
            ...(sheet.image ? [image(sheet.image)] : [])
          ]
        }
      }
      const output = await fetchUrls(
        browser.sessionOf(chatId),
        urls!,
        baseUrl,
        {
          find,
          links,
          images,
          maxChars: max_chars ?? (urls!.length > 1 ? DEFAULT_BATCH_CHARS : DEFAULT_SINGLE_CHARS)
        },
        signal
      )
      return text(output)
    }
  )

  server.registerTool(
    'act',
    {
      ...ALWAYS,
      description: ACT_DESCRIPTION,
      inputSchema: { steps: stepsArg, ...pictureArg, ...pageArgs }
    },
    ({ steps, screenshot, browser: id, tab }) => {
      const watches = onlyWaits(steps)
      return act(
        id,
        tab,
        (page) =>
          runSteps(page, steps, {
            gate: (control) => sendGate(chatFor(id), control),
            tabs: () => browser.tabs(chatFor(id)).tabs.length,
            picture: screenshot ? browser : undefined
          }),
        // Waiting changes nothing the user sees, and is not in the chat's video.
        {
          duringDialog: true,
          afterVoice: !watches && steps[0].action !== 'dialog',
          recorded: !watches
        }
      )
    }
  )

  server.registerTool(
    'tabs',
    {
      description:
        "The tabs of this chat's browser. list: each tab's id, title and URL, and which is active, the one tools act on by default. new: open a tab, with a URL in it or not (pass background to keep the current tab active). select: make a tab the active one and return its page. close: close a tab, the active one without tab.",
      inputSchema: {
        action: z.enum(['list', 'new', 'select', 'close']),
        url: z.string().optional().describe('new: URL to open in the tab'),
        background: z
          .boolean()
          .optional()
          .describe('new: open in the background without switching the active tab'),
        tab: z.string().optional().describe('select, close: tab id, like t2'),
        ...browserArg
      }
    },
    async ({ action, url, background, tab, browser: id }) => {
      const chatId = chatFor(id)
      if (action !== 'list') await told(chatId)
      switch (action) {
        case 'list': {
          const { tabs, active } = browser.tabs(chatId)
          const lines = tabs.map(
            (t) =>
              `${t.id}${t === active ? ' (active)' : ''}\t${t.contents.getTitle() || 'Untitled'}\t${t.contents.getURL() || t.url || 'about:blank'}`
          )
          return text(lines.join('\n'))
        }
        case 'new': {
          await browser.ensureReady(chatId)
          const page = browser.newTab(chatId, !background)
          if (!url) {
            return text(
              `Opened tab ${page.id}${background ? ' in the background' : ', now the active tab'}.`
            )
          }
          return page.automate(() => load(page, url, undefined))
        }
        case 'select':
          if (!tab) throw new Error('Pass the tab to select, like t2.')
          browser.selectTab(chatId, tab)
          return act(id, tab, (page) => snapshot(page))
        case 'close': {
          const closing = tab ?? browser.tabs(chatId).active.id
          browser.closeTab(chatId, closing)
          const { tabs, active } = browser.tabs(chatId)
          return text(
            `Closed tab ${closing}. Open tabs: ${tabs.map((t) => t.id).join(', ')}; ${active.id} is active.`
          )
        }
      }
    }
  )

  server.registerTool(
    'download',
    {
      description:
        "Download a file from a URL with the browser's logins. It is saved to ~/Downloads, and its path is returned. Without url, lists the recent downloads, newest first, those a click started too.",
      inputSchema: { url: z.string().optional().describe('URL of the file'), ...browserArg }
    },
    async ({ url, browser: id }) => {
      if (url === undefined) {
        if (browser.downloads.length === 0) return text('No downloads yet.')
        return text(browser.downloads.map((d) => `${d.state}\t${d.path}\t${d.url}`).join('\n'))
      }
      const chatId = chatFor(id)
      await browser.ensureReady(chatId)
      const download = await browser.download(chatId, url)
      if (download.state !== 'completed') throw new Error(`Download ${download.state}: ${url}`)
      return text(`Saved to ${download.path}`)
    }
  )

  server.registerTool(
    'screenshot',
    {
      ...ALWAYS,
      annotations: { readOnlyHint: true },
      description:
        'See how the open tab looks: the part in view, or with ref one element, or with full_page the whole page from its top, a screen to a picture. navigate, act, evaluate and set_viewport can add one to their answer, which saves this call. Pixels of a picture of the part in view are the x and y act takes; those of the other two are not. To inspect image URLs in a grid, use fetch with contact_sheet.',
      inputSchema: {
        ref: refArg.optional().describe('Capture only this element'),
        full_page: z
          .boolean()
          .optional()
          .describe('Capture the whole page, not only what is in view'),
        ...pageArgs
      }
    },
    ({ ref, full_page, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          const hidden = noPictures(browser)
          if (hidden) throw new Error(hidden)
          if (ref && full_page) throw new Error('Pass either ref or full_page, not both.')
          if (full_page) {
            const result = await untilDialog(page, () => page.driver.pageScreenshots())
            if ('dialog' in result) return text(dialogNote(result.dialog))
            const { screens, height } = result.value
            const { height: screen } = await page.driver.viewport()
            const whole = screens.length * screen >= height
            const note = whole
              ? `The whole page, ${height}px tall, from its top in ${screens.length} picture(s).`
              : `The top ${screens.length * screen}px of the page, which is ${height}px tall, in ${screens.length} pictures. Scroll down and take a screenshot to see the rest.`
            return { content: [{ type: 'text', text: note }, ...screens.map(image)] }
          }
          if (ref) await page.driver.checkRef(ref)
          const result = await untilDialog(page, () =>
            ref ? page.driver.elementScreenshot(ref) : page.driver.screenshot()
          )
          if ('dialog' in result) return text(dialogNote(result.dialog))
          return { content: [image(result.value)] }
        },
        { afterVoice: false }
      )
  )

  server.registerTool(
    'set_viewport',
    {
      description:
        "Lay the page out at a size in CSS pixels, to see it as on another screen or to record it at that size: 390×844 with mobile for a phone, 820×1180 with mobile for a tablet, 1280×720 or 1920×1080 for a desktop or a video (before start_recording). mobile also makes it a phone's browser (touch, user agent, viewport tag) and reloads the page. It stays until the next call; without width and height, the page gets the user's size back. The panel shows a bigger page scaled down.",
      inputSchema: {
        width: z
          .number()
          .int()
          .min(100)
          .max(10000)
          .optional()
          .describe("Width in CSS pixels; leave out with height to go back to the user's size"),
        height: z
          .number()
          .int()
          .min(100)
          .max(10000)
          .optional()
          .describe("Height in CSS pixels; leave out with width to go back to the user's size"),
        mobile: z.boolean().optional().describe('A phone or tablet; false if left out'),
        ...pictureArg,
        ...pageArgs
      }
    },
    ({ width, height, mobile, screenshot, browser: id, tab }) =>
      act(id, tab, async (page) => {
        if ((width === undefined) !== (height === undefined)) {
          throw new Error("Pass both width and height, or neither to go back to the user's size.")
        }
        const viewport =
          width !== undefined && height !== undefined
            ? { width, height, mobile: mobile ?? false }
            : undefined
        await page.driver.attach()
        const start = before(page)
        const seen = { watch: false, picture: screenshot ? browser : undefined }
        await browser.setViewport(chatFor(id), page, viewport)
        if (!viewport) return after(page, "The page has the user's size again.", start, seen)
        const shown =
          page.scale < 1
            ? ` The panel shows it at ${Math.round(page.scale * 100)}%, as it is bigger; a video of it has the pixels it shows at, so a bigger panel records it sharper.`
            : ''
        return after(
          page,
          `The page is laid out at ${width}×${height}${viewport.mobile ? ' as on a phone' : ''}.${shown}`,
          start,
          seen
        )
      })
  )

  server.registerTool(
    'pdf',
    {
      description:
        'Save the page as a PDF file, as printing it would, with its backgrounds. For a local HTML file, navigate to its file:// URL first.',
      inputSchema: {
        path: z.string().describe('Absolute path of the PDF file to write'),
        pageSize: z
          .enum(['A4', 'Letter', 'Legal', 'A3', 'A5'])
          .optional()
          .describe('Paper size; A4 if left out'),
        landscape: z.boolean().optional().describe('Landscape instead of portrait'),
        ...pageArgs
      }
    },
    ({ path, pageSize, landscape, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          if (!isAbsolute(path)) throw new Error(`"path" must be absolute: ${path}`)
          await page.driver.attach()
          const result = await untilDialog(page, async () => {
            await page.driver.beforePicture()
            return page.contents.printToPDF({
              pageSize: pageSize ?? 'A4',
              landscape: landscape ?? false,
              printBackground: true
            })
          })
          if ('dialog' in result) return text(dialogNote(result.dialog))
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, result.value)
          return text(`Saved ${page.contents.getURL()} as a PDF to ${path}.`)
        },
        { afterVoice: false }
      )
  )

  server.registerTool(
    'evaluate',
    {
      ...ALWAYS,
      description:
        'Run a JavaScript expression in the page, or in one of its iframes, and return its result as JSON. A promise is awaited, for 10 seconds unless timeout says longer. For what the page itself knows: a value, a style, a size, its state. To click, type and wait, use act, which makes real input and answers with what changed; to read text, snapshot with find or ref.',
      inputSchema: {
        expression: z.string(),
        timeout: z
          .number()
          .int()
          .min(1)
          .max(MAX_EVALUATE_SECONDS)
          .optional()
          .describe(
            `Seconds it may run, waits included; 10 if left out, at most ${MAX_EVALUATE_SECONDS}`
          ),
        iframe: z
          .string()
          .optional()
          .describe(
            'Run in this iframe of the latest snapshot: the start of its refs, like f1 for f1e3. The page when left out.'
          ),
        ...pictureArg,
        ...pageArgs
      }
    },
    ({ expression, iframe, timeout, screenshot, browser: id, tab }) =>
      act(id, tab, async (page) => {
        await page.driver.attach()
        const start = before(page)
        const picture = screenshot ? browser : undefined
        let result: Awaited<ReturnType<typeof untilDialog<unknown>>>
        try {
          result = await untilDialog(page, () =>
            page.driver.evaluate(expression, iframe, timeout && timeout * 1000)
          )
        } catch (error) {
          await untilDialog(page, () => page.driver.settle(start.at))
          if (page.driver.documents === start.document) throw error
          return after(
            page,
            'The script sent the page to another document before it returned anything.',
            start,
            { picture }
          )
        }
        if ('dialog' in result) return text(dialogNote(result.dialog))
        const value = JSON.stringify(result.value, null, 2) ?? 'undefined'
        return picture ? after(page, value, start, { watch: false, picture }) : text(value)
      })
  )

  server.registerTool(
    'console',
    {
      annotations: { readOnlyHint: true },
      description:
        'What went wrong on the page, oldest first: console errors and warnings, uncaught exceptions and failed requests. navigate and act already answer with the new errors. With level all, also what it printed with console.log, to follow a log line you added.',
      inputSchema: {
        level: z
          .enum(['errors', 'all'])
          .optional()
          .describe('errors if left out: errors, warnings and failed requests. all: every message'),
        new_only: z
          .boolean()
          .optional()
          .describe('Only what came since your last console call, to see what one action caused'),
        ...pageArgs
      }
    },
    ({ level, new_only, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          const log = page.driver
            .logs(new_only)
            .filter((entry) => level === 'all' || entry.level !== 'log')
          if (!log.length) {
            const what = level === 'all' ? 'Nothing logged' : 'No console errors or failed requests'
            return text(`${what} ${new_only ? 'since your last console call' : 'yet'}.`)
          }
          return text(log.map((entry) => `${entry.level}\t${entry.text}`).join('\n'))
        },
        { afterVoice: false }
      )
  )

  server.registerTool(
    'network',
    {
      annotations: { readOnlyHint: true },
      description:
        'The requests the page made, as the Network tab of DevTools shows them: the recent ones, oldest first, with id, status, method, address, kind and time. With id, that one whole: its headers and the bodies it sent and got, while the page that asked for it is open. Use it to see what an action sent and what came back.',
      inputSchema: {
        id: z.string().optional().describe('A request to show whole, like r12'),
        filter: z
          .string()
          .optional()
          .describe('List only requests whose address contains this, like /api/'),
        all: z
          .boolean()
          .optional()
          .describe(
            'List scripts, styles, images, fonts and the like too; without it only documents, fetch and XHR calls, and whatever failed'
          ),
        ...pageArgs
      }
    },
    ({ id: requestId, filter, all, browser: id, tab }) =>
      act(
        id,
        tab,
        async (page) => {
          await page.driver.attach()
          if (requestId) {
            const { request, sent, received } = await page.driver.request(requestId)
            const took = request.ms === undefined ? '' : `, ${request.ms}ms`
            return text(
              [
                `${request.id}\t${request.method} ${request.url}`,
                `${outcome(request)}, ${request.type}${request.mimeType ? `, ${request.mimeType}` : ''}${took}`,
                `Request headers:\n${headerLines(request.headers)}`,
                ...(sent ? [`Sent:\n${sent}`] : []),
                ...(request.responseHeaders
                  ? [`Response headers:\n${headerLines(request.responseHeaders)}`]
                  : []),
                `Received:\n${received}`
              ].join('\n\n')
            )
          }
          const listed = page.driver
            .network()
            .filter((request) => !filter || request.url.includes(filter))
            .filter(
              (request) =>
                all ||
                CALLS.has(request.type) ||
                (request.status ?? 0) >= 400 ||
                (request.error !== undefined && request.error !== 'canceled')
            )
          if (!listed.length) {
            return text(
              `No ${filter || !all ? 'such ' : ''}requests yet.${all ? '' : ' Pass all to list scripts, styles, images and the like too.'}`
            )
          }
          const latest = listed.slice(-MAX_LISTED_REQUESTS)
          const earlier = listed.length - latest.length
          return text(
            `${earlier ? `${earlier} earlier request(s) left out; narrow them with filter.\n` : ''}${latest.map(requestLine).join('\n')}`
          )
        },
        { afterVoice: false }
      )
  )

  // Drawing on pages, for teaching and explaining; only listed when Settings turns it on.
  if (getState().annotations) {
    server.registerTool(
      'annotate',
      {
        description: `Draw on the page for the user to see, to teach or explain: boxes, circles, highlights and underlines on elements or areas, arrows pointing at them, and notes, each with an optional label. For anything else, draw it yourself as an svg shape. Colors, line widths, dashes, fills, padding, where labels go and how they look are all yours to pick; left out, each shape has its usual look. Drawings take no clicks, are not in snapshots, and stay until clear_annotations or the page navigates. The result says whether anything is in the way (a hidden target, the caption or a label covering one), so there is no need to check with a screenshot. For a tutorial step, show_step does the caption, the pointer and the shapes in one call. Before a tutorial, walkthrough or explanation of a page, read the browser-tutorial skill: ${BROWSER_TUTORIAL_SKILL}`,
        inputSchema: {
          shapes: z.array(shapeArg).min(1).max(30),
          clear: z.boolean().optional().describe('Remove the shapes drawn before first'),
          ...pageArgs
        }
      },
      ({ shapes, clear, browser: id, tab }) =>
        act(id, tab, async (page) => {
          const drawn = toShapes(shapes)
          const result = await untilDialog(page, () =>
            page.driver.overlay({ type: 'draw', shapes: drawn, clear: clear ?? false })
          )
          if ('dialog' in result) return text(dialogNote(result.dialog))
          const { revealed, shapes: total, problems } = result.value
          return text(
            `Drew ${drawn.length} shape${drawn.length === 1 ? '' : 's'}; ${total} on the page now.${revealed ? ` Scrolled ${revealed} into view.` : ''}${layoutNote(problems)}`
          )
        })
    )

    server.registerTool(
      'show_step',
      {
        description: `Show one step of a tutorial in one call: the caption says what the step is about, the pointer moves to what it is about (with a short instruction beside it), and the shapes mark what matters. The shapes of the step before are removed. The result says whether anything is in the way (a hidden target, the caption or a label covering one); the caption moves to the top by itself when at the bottom it would cover a target, so there is no need to check with a screenshot.${speechOffered() ? ' With say, the voice tells the user the step: the step shows as the voice begins, after what it was saying before, and this returns then. What changes the page next (another step, a click, clearing) waits until the voice has said it; wait_for_click and snapshots go ahead at once.' : ''}`,
        inputSchema: {
          caption: z
            .string()
            .optional()
            .describe(
              'What this step is about, a sentence or two, like "Step 2 of 4: pick a plan"; none when left out'
            ),
          position: z
            .enum(['auto', 'bottom', 'top'])
            .optional()
            .describe('Where the caption goes; auto if left out'),
          point: z
            .object({
              ...markArgs,
              text: z
                .string()
                .optional()
                .describe('A short instruction beside it, like "Click Upgrade"'),
              color: colorArg
            })
            .optional()
            .describe('Where the pointer goes; without it, the pointer goes away'),
          shapes: z
            .array(shapeArg)
            .max(20)
            .optional()
            .describe(
              'What matters on the page: usually a few, such as a box around an area or an arrow to something small'
            ),
          // Only while the voice is offered, as the speak tool is.
          ...(speechOffered() ? { say: sayArg } : {}),
          ...pageArgs
        }
      },
      ({ caption, position, point, shapes, say, browser: id, tab }, { signal }) =>
        act(
          id,
          tab,
          async (page) => {
            const drawn = toShapes(shapes ?? [])
            const chatId = chatFor(id)
            const voice = say ? offeredSpeech() : undefined
            // The step shows as its voice begins, so what the user sees matches what they hear.
            // Its voice comes after what is being said already, as a step without one does.
            const spoken =
              say && voice
                ? voice.speak(chatId, say.text, say.language, { pace: say.pace })
                : undefined
            let heard: boolean | undefined
            if (spoken) {
              const told = spoken.ended.then(() => sleep(AFTER_TELLING_MS))
              narrations.set(chatId, told)
              void told.then(() => {
                if (narrations.get(chatId) === told) narrations.delete(chatId)
              })
              heard = await untilAbort(spoken.started, signal)
            } else {
              await untilAbort(told(chatId), signal)
            }
            if (signal.aborted) {
              spoken?.stop()
              return text('Stopped before the step was shown.')
            }
            // In the chat's video, with its voice when it has one.
            const release = recorder.hold(chatId)
            const result = await untilDialog(page, () =>
              page.driver.overlay({
                type: 'step',
                caption: (caption ?? '').trim(),
                position: position ?? 'auto',
                point: point
                  ? {
                      target: markTarget(point, 'The pointer'),
                      text: point.text,
                      color: point.color ?? 'red'
                    }
                  : undefined,
                shapes: drawn
              })
            )
              .catch((error: unknown) => {
                // Not a word about a step the user cannot see.
                spoken?.stop()
                throw error
              })
              .finally(release)
            if ('dialog' in result) {
              spoken?.stop()
              return text(dialogNote(result.dialog))
            }
            const { revealed, problems } = result.value
            const parts = [
              `Showing the step: ${caption?.trim() ? 'the caption' : 'no caption'}`,
              ...(point ? [`the pointer on ${described(markTarget(point, 'The pointer'))}`] : []),
              ...(drawn.length ? [`${drawn.length} shape${drawn.length === 1 ? '' : 's'}`] : []),
              ...(heard ? ['and the voice saying it'] : [])
            ]
            const unsaid = !say
              ? ''
              : !voice
                ? ' The voice is off, so nothing was said.'
                : !heard
                  ? ' The voice could not say it.'
                  : ''
            return text(
              `${parts.join(', ')}.${unsaid}${revealed ? ` Scrolled ${revealed} into view.` : ''}${layoutNote(problems)}`
            )
          },
          { afterVoice: false }
        )
    )

    server.registerTool(
      'point',
      {
        description:
          'Show a pointer on the page and glide it to an element or point, with an optional message beside it, to show the user where to look or what to click. It does not click. With neither ref nor x and y, the pointer goes away.',
        inputSchema: {
          ...markArgs,
          text: z.string().optional().describe('A short message beside the pointer'),
          color: colorArg,
          ...pageArgs
        }
      },
      ({ ref, x, y, text: message, color, browser: id, tab }) =>
        act(id, tab, async (page) => {
          const hide = !ref && x === undefined && y === undefined
          const target = hide ? undefined : markTarget({ ref, x, y }, 'The pointer')
          const result = await untilDialog(page, () =>
            page.driver.overlay({ type: 'point', target, text: message, color: color ?? 'red' })
          )
          if ('dialog' in result) return text(dialogNote(result.dialog))
          if (!target) return text('The pointer is gone.')
          const { revealed, problems } = result.value
          return text(
            `The pointer is on ${described(target)}.${revealed ? ` Scrolled ${revealed} into view.` : ''}${layoutNote(problems)}`
          )
        })
    )

    server.registerTool(
      'caption',
      {
        description:
          'Show a message on the page, on a card at the bottom (or top) of the browser panel: what a step of a tutorial is about, or what the user is looking at. It replaces the caption shown before; empty text removes it.',
        inputSchema: {
          text: z.string().describe('The message, a sentence or two'),
          position: z
            .enum(['auto', 'bottom', 'top'])
            .optional()
            .describe(
              'auto if left out: at the bottom, or at the top when there it would cover what the drawings mark'
            ),
          ...pageArgs
        }
      },
      ({ text: message, position, browser: id, tab }) =>
        act(id, tab, async (page) => {
          const result = await untilDialog(page, () =>
            page.driver.overlay({
              type: 'caption',
              text: message.trim(),
              position: position ?? 'auto'
            })
          )
          if ('dialog' in result) return text(dialogNote(result.dialog))
          if (!message.trim()) return text('Removed the caption.')
          return text(`Showing the caption.${layoutNote(result.value.problems)}`)
        })
    )

    server.registerTool(
      'wait_for_click',
      {
        description: `Wait for the user to click on the page, for feedback in a tutorial: show them what to click (show_step), then call this. It returns their first click: what they clicked and, with ref, whether it was that element. One wait lasts at most ${CLICK_WAIT_SECONDS}s; when it ends without a click, call it again to keep waiting, or ask in the chat. It watches the page, or the iframe that holds ref.`,
        inputSchema: {
          ref: z
            .string()
            .optional()
            .describe('The element the user should click, from the latest snapshot'),
          seconds: z
            .number()
            .int()
            .min(5)
            .max(CLICK_WAIT_SECONDS)
            .optional()
            .describe(`How long to wait; ${CLICK_WAIT_SECONDS} if left out`),
          ...pageArgs
        }
      },
      ({ ref, seconds, browser: id, tab }, { signal }) =>
        act(
          id,
          tab,
          async (page) => {
            await page.driver.attach()
            const start = before(page)
            const wait = seconds ?? CLICK_WAIT_SECONDS
            const result = await untilDialog(page, () =>
              page.awaitUser(() => page.driver.waitForClick(ref, wait * 1000, signal))
            )
            if ('dialog' in result) return text(dialogNote(result.dialog))
            const click = result.value
            if ('ended' in click) {
              if (click.ended === 'navigated') {
                return after(page, 'The page changed before the user clicked.', start)
              }
              if (click.ended === 'cancelled') return text('Stopped waiting.')
              return text(
                `The user did not click within ${wait}s. Call wait_for_click again to keep waiting, or ask them in the chat.`
              )
            }
            const done =
              ref === undefined
                ? `The user clicked ${click.clicked}.`
                : click.onTarget
                  ? `The user clicked ${ref} (${click.clicked}), as asked.`
                  : `The user clicked ${click.clicked}, not ${ref}.`
            return after(page, done, start)
          },
          // What the user does is in the video.
          { afterVoice: false, recorded: true }
        )
    )

    server.registerTool(
      'clear_annotations',
      {
        description: 'Remove every drawing from the page: shapes, the pointer and the caption.',
        inputSchema: { ...pageArgs }
      },
      ({ browser: id, tab }) =>
        act(id, tab, async (page) => {
          const result = await untilDialog(page, () => page.driver.overlay({ type: 'clear' }))
          if ('dialog' in result) return text(dialogNote(result.dialog))
          return text('Removed the drawings, the pointer and the caption.')
        })
    )
  }

  // Walkthroughs of code in the code panel; only listed when Settings turns them on.
  if (getState().codeTours) {
    const voice = speechOffered()
    server.registerTool(
      'walkthrough',
      {
        description: `Walk the user through code in the code panel beside the chat: how a feature works, how data flows, what happens when the user does something, or a review of uncommitted changes. Plan the whole route first, then send it in one call; the app plays it stop after stop${voice ? ', the voice saying each stop' : ''}, and the user can pause it and step back and forth. Follow the code where it really goes, across files: where it starts, each function it calls, what comes back, where it ends. Every stop is one function or a few lines, with a name for the route (like "checkout()"), one short sentence to say${voice ? ' (spoken, so plain words, no code)' : ''}, and at most a few notes: tags of two to six words pinned at the end of a line, like "empty cart → stops". Link each stop to the next where the code goes on: the line and the call on it (text "total(items)", label "calls total()"), or back to code shown before (back, label "returns net"). Stops in the same stretch of a file share one card, so the user sees the code they came from. For a review, give stops changes. Each stop's code is read now, so read the files first and give exact line numbers. Three to twelve stops; after starting it, keep your written reply to a sentence.`,
        inputSchema: {
          title: z.string().describe('What the walkthrough shows, like "How checkout works"'),
          stops: z
            .array(
              z.object({
                path: z.string().describe('The file: absolute, or relative to the project folder'),
                lines: z
                  .object({
                    from: z.number().int().describe('First line, from 1'),
                    to: z.number().int().describe('Last line, included')
                  })
                  .describe(
                    "The lines this stop is about; with changes, the new file's line numbers"
                  ),
                name: z
                  .string()
                  .describe('Its name in the route: the function or part, like "checkout()"'),
                say: z
                  .string()
                  .describe(
                    'One short sentence on what happens here, under twenty words, in the language you write to the user in'
                  ),
                notes: z
                  .array(
                    z.object({
                      line: z.number().int().describe('The line it sits at the end of'),
                      text: z.string().describe('Two to six words, like "free from 50"')
                    })
                  )
                  .max(4)
                  .optional(),
                changes: z
                  .enum(['unstaged', 'staged'])
                  .optional()
                  .describe(
                    'Show the file with its uncommitted changes, added and deleted lines marked: unstaged (the working tree against the index) or staged (the index against the last commit)'
                  ),
                link: z
                  .object({
                    line: z.number().int().describe('The line of this stop the code goes on from'),
                    text: z
                      .string()
                      .optional()
                      .describe(
                        'The code on that line it goes through, exactly as written, like "total(items)"'
                      ),
                    label: z
                      .string()
                      .describe('A few words, like "calls total()" or "returns net"'),
                    back: z
                      .boolean()
                      .optional()
                      .describe('True when it goes back to code shown before, as a return'),
                    to_line: z
                      .number()
                      .int()
                      .optional()
                      .describe(
                        "The line it arrives at in the next stop's file; the next stop's first line when left out"
                      )
                  })
                  .optional()
                  .describe('Where the code goes from here to the next stop; none on the last stop')
              })
            )
            .min(1)
            .max(20),
          // Only while the voice is offered, as the speak tool is.
          ...(voice ? { language: languageArg, pace: paceArg } : {}),
          ...browserArg
        }
      },
      async ({ title, stops, language, pace, browser: id }) => {
        const chatId = chatFor(id)
        const project = walkthroughs.projectPath(chatId)
        if (!project) throw new Error('Could not find the project of this chat.')
        const walk = await buildWalkthrough(project, title, stops)
        walkthroughs.start(chatId, walk, language, pace)
        const files = [...new Set(walk.files.map((f) => f.name))]
        return text(
          `Playing "${walk.title}" in the code panel: ${walk.stops.length} stop${walk.stops.length === 1 ? '' : 's'} through ${files.join(', ')}${voice ? ', the voice saying each' : ''}. The user can pause it and step through it. Keep your reply to a sentence; the walkthrough says the rest.`
        )
      }
    )
  }

  // Videos of a tab; only listed when Settings turns them on.
  if (getState().recording) {
    const drawing = getState().annotations === true
    const voice = speechOffered()
    server.registerTool(
      'start_recording',
      {
        description: `Record the tab as a video, an MP4 file with sound, when the user asks for a video: a demo, a walkthrough, a bug report. The page is in it as the user sees it${drawing ? ', with the drawings, the pointer and the caption' : ''}${voice ? `, and what you say with speak${drawing ? " or show_step's say" : ''} is its sound` : ''}. It records this tab, at the size it has now (set a phone's or a video's size with set_viewport first), until stop_recording; tabs opened meanwhile are not in it. A chat records one tab at a time. While you work out your next step it pauses, so the video has no waits however long you take.${voice ? ' Narrate it with this voice only, never another text-to-speech or sound added afterwards; music goes in with music.' : ''}${drawing && voice ? ` For a narrated walkthrough, read the Video section of the browser-tutorial skill first: ${BROWSER_TUTORIAL_SKILL}` : ''} The browser is signed in to the user's accounts, so what the page shows is in the video. For a launch video, a demo or an animated video, read the Video section of the browser-tutorial skill first: ${BROWSER_TUTORIAL_SKILL}`,
        inputSchema: {
          path: z.string().describe('Absolute path of the .mp4 file to write'),
          music: z
            .string()
            .optional()
            .describe(
              `Absolute path of an audio file (WAV, MP3, M4A) to play on a loop under the voice for the whole video, quieter while the voice talks${offeredSpeech()?.music() ? '; make one with make_music' : ''}. Only for demos and launch videos, not for walkthroughs or bug reports`
            ),
          ...pageArgs
        }
      },
      ({ path, music, browser: id, tab }) =>
        act(id, tab, async (page) => {
          if (!isAbsolute(path)) throw new Error(`"path" must be absolute: ${path}`)
          let bytes: Uint8Array | undefined
          if (music !== undefined) {
            if (!isAbsolute(music)) throw new Error(`"music" must be absolute: ${music}`)
            const size = (await stat(music)).size
            if (size > MAX_MUSIC_BYTES) {
              throw new Error(`The music is ${Math.round(size / 1e6)} MB; give a file under 50 MB.`)
            }
            bytes = new Uint8Array(await readFile(music))
          }
          await recorder.start(chatFor(id), page, path, bytes)
          return text(
            `Recording tab ${page.id} to ${path}${bytes ? ', with the music under it' : ''}. Call stop_recording to save it.`
          )
        })
    )

    server.registerTool(
      'play',
      {
        description:
          'Let the page play for some seconds while you record: an animation, a video on the page, a page that changes by itself. Recording pauses while you work, so without this a page that moves by itself is not in the video. With run, a script starts it the moment the recording goes on (like "start()"), so nothing is missed. What the voice says meanwhile (speak, called just before) plays over it.',
        inputSchema: {
          seconds: z.number().min(0.5).max(MAX_PLAY_SECONDS).describe('How long it plays'),
          run: z
            .string()
            .optional()
            .describe(
              'A JavaScript expression run in the page as it starts playing, like "start()"'
            ),
          ...pageArgs
        }
      },
      ({ seconds, run, browser: id, tab }) =>
        act(
          id,
          tab,
          async (page) => {
            if (run) {
              const result = await untilDialog(page, () => page.driver.evaluate(run))
              if ('dialog' in result) return text(dialogNote(result.dialog))
            }
            await sleep(seconds * 1000)
            return text(`Played the page for ${seconds}s${run ? `, started with ${run}` : ''}.`)
          },
          { afterVoice: false, recorded: true }
        )
    )

    if (recorder.thumbnails()) {
      server.registerTool(
        'mark_thumbnail',
        {
          description:
            "Mark what the video shows now as its thumbnail, the still every player and site shows before it plays: pick the strongest settled moment, with the product's name or its result fully on screen, not mid-change. Without it, the thumbnail is the video's last moment.",
          inputSchema: { ...browserArg }
        },
        ({ browser: id }) => {
          const at = recorder.markThumbnail(chatFor(id))
          return text(`Marked ${formatDuration(at)} into the video as its thumbnail.`)
        }
      )
    }

    server.registerTool(
      'stop_recording',
      {
        description:
          'Stop recording and save the video. It waits until the voice has said what this chat gave it, so the video ends after the last words. Returns where it was saved, how long it is and its size.',
        inputSchema: { ...browserArg }
      },
      async ({ browser: id }) => {
        const chatId = chatFor(id)
        await offeredSpeech()?.said(chatId)
        // The video ends a moment after the last word, not on it.
        const release = recorder.hold(chatId)
        await sleep(AFTER_TELLING_MS)
        release()
        const video = await recorder.stop(chatId)
        const early = video.endedBy ? ` It ended before you stopped it: ${video.endedBy}.` : ''
        const thumbnail = video.thumbnail
          ? ` Its thumbnail is ${video.thumbnail}, and the video's first frame.`
          : video.thumbnailError
            ? ` It has no thumbnail: ${video.thumbnailError}.`
            : ''
        return text(
          `Saved a ${formatDuration(video.duration)} video of tab ${video.tab} to ${video.path} (${(video.bytes / 1e6).toFixed(1)} MB).${early}${thumbnail}`
        )
      }
    )
  }

  return server
}
