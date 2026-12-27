import { protocol, type CustomScheme } from 'electron'
import { readFileSync } from 'node:fs'
import { PREVIEW_SCHEME } from '../shared/chat-html'
import arabic from '@fontsource-variable/alexandria/files/alexandria-arabic-wght-normal.woff2?asset'
import latin from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?asset'

/**
 * The page that the HTML in agents' replies is drawn in (shared/chat-html.ts).
 * It is the same page for every preview: the window sends it the HTML.
 */

/** What agents are told about it, once per chat. */
export const PREVIEW_GUIDANCE =
  'You can show live HTML inside your reply: a fenced code block with the language "preview" and a short title after it (```preview Two login layouts) is drawn in the chat as you write it, scripts included, on the Mac and on the phone. Use it, without being asked, when seeing beats reading: a layout or component idea, options side by side, a chart, a diagram, an animation, a small interactive demo. It saves the user a file and a trip to the browser panel, which stays the place for real pages, dev servers and anything you must test yourself, as you cannot see a preview. ' +
  "Write only what goes in the body, styles first, then markup, then scripts, since it shows as it streams; a whole document works too. It is part of the reply, not a box in it: it has the chat's font, text size, width and background and no frame, so do not add a page background, an outer card, padding around it or a heading that repeats the title. It follows the app's light or dark theme when you color with var(--text), var(--text-muted), var(--surface), var(--border), var(--accent), var(--on-accent), var(--ok), var(--warn) and var(--danger). It is as tall as its content (so no 100vh), about 740px wide in the app and 360px on a phone, so let it wrap. " +
  'It runs alone in a sandbox: scripts, styles and fonts may come from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com, cdn.tailwindcss.com and Google Fonts, and images from https or data: URLs, but not from local files, and there is no fetch, storage or alert. Never put secrets in it. To show HTML as code, use ```html.'

const CDNS =
  'https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.tailwindcss.com'

/**
 * The HTML is an agent's, so it may have come from anywhere: it gets no origin
 * of its own, no network but these files, and no way to another page.
 */
export const PREVIEW_HEADERS = {
  'Content-Security-Policy': [
    'sandbox allow-scripts allow-forms',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${CDNS}`,
    `style-src 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
    `font-src data: ${CDNS} https://fonts.gstatic.com`,
    'img-src data: blob: https:',
    'media-src data: blob: https:',
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; '),
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
}

/**
 * The HTML goes to the browser's own parser as it arrives, so what is on the
 * page stays as the rest streams in, and each script runs once. Opening the
 * document drops its listeners, so they are added again each time.
 */
const page = (fonts: string): string => `<!doctype html>
<meta charset="utf-8">
<script>
(() => {
  const FONTS = ${JSON.stringify(fonts)}
  const BASE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<style>' + FONTS +
    'body{margin:4px}body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}body{font:var(--weight) var(--size)/var(--line) var(--sans);color:var(--text);overflow-wrap:break-word;-webkit-font-smoothing:antialiased}' +
    'a{color:var(--accent-text)}button,input,select,textarea{font:inherit}' +
    '</style>'
  let written
  let theme = ''
  let height = 0
  const send = (message) => window.parent.postMessage(message, '*')

  const measure = () => {
    const root = document.documentElement
    if (!root) return
    const own = root.getBoundingClientRect().height
    const next = Math.ceil(root.scrollHeight > window.innerHeight ? Math.max(own, root.scrollHeight) : own)
    if (next === height) return
    height = next
    send({ preview: 'height', height })
  }
  const observer = new ResizeObserver(measure)

  const applyTheme = () => {
    if (document.documentElement) document.documentElement.style.cssText += ';' + theme
  }

  const onMessage = ({ source, data }) => {
    if (source !== window.parent) return
    if (data.theme !== undefined) {
      theme = data.theme
      applyTheme()
    }
    if (data.html !== undefined) write(data.html, data.done)
  }
  const onClick = (event) => {
    const link = event.target.closest?.('a[href]')
    if (!link || event.defaultPrevented || link.getAttribute('href').startsWith('#')) return
    event.preventDefault()
    send({ preview: 'link', url: link.href })
  }
  const onKey = (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) send({ preview: 'escape' })
  }
  // A finger has no hover to show the buttons with.
  const onPointer = (event) => {
    if (event.pointerType === 'touch') send({ preview: 'touch' })
  }
  const listen = () => {
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('message', onMessage)
    window.addEventListener('click', onClick)
    window.addEventListener('keydown', onKey)
    window.addEventListener('load', measure)
  }

  const open = () => {
    document.open()
    listen()
    document.write(BASE)
    applyTheme()
    observer.disconnect()
    observer.observe(document.documentElement)
    written = ''
  }
  const write = (html, done) => {
    if (written === undefined || !html.startsWith(written)) open()
    document.write(html.slice(written.length))
    written = html
    if (document.body) observer.observe(document.body)
    if (done) document.close()
    measure()
  }

  listen()
  send({ preview: 'ready' })
})()
</script>
`

const fontFace = (family: string, path: string, range: string): string =>
  `@font-face{font-family:'${family}';font-weight:100 900;unicode-range:${range};src:url(data:font/woff2;base64,${readFileSync(path, 'base64')}) format('woff2')}`

let made: string | undefined

/** The page, with the chat's two typefaces in it (renderer styles.css): it has no origin to load them from. */
export function previewPage(): string {
  made ??= page(
    fontFace(
      'Geist',
      latin,
      'U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC,U+2122,U+2190-2193,U+2212'
    ) +
      fontFace(
        'Alexandria Arabic',
        arabic,
        'U+0600-06FF,U+0750-077F,U+08A0-08FF,U+200C-200E,U+FB50-FDFF,U+FE70-FEFF'
      )
  )
  return made
}

/** Must be registered before the app is ready, with the app's other schemes. */
export const previewScheme: CustomScheme = {
  scheme: PREVIEW_SCHEME,
  privileges: { standard: true, secure: true }
}

/** Serve the page to the window. Only its session has the scheme; the browser panel's pages do not. */
export function handlePreviewRequests(): void {
  protocol.handle(PREVIEW_SCHEME, () => new Response(previewPage(), { headers: PREVIEW_HEADERS }))
}
