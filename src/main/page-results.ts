import { once } from 'node:events'
import type { BuiltinBrowser, ChatPage, PageDialog } from './browser'
import type { EncodedImage } from './page-extract'

/**
 * What the browser tools answer: the page as a snapshot, and after an action,
 * what it changed, the errors it caused and, when asked for, a picture. So one
 * call tells an agent what it did, without another to look.
 */

export type ToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError?: boolean
}

export const text = (value: string): ToolResult => ({
  content: [{ type: 'text', text: value }]
})

export const image = (encoded: EncodedImage): ToolResult['content'][number] => ({
  type: 'image',
  data: encoded.data,
  mimeType: encoded.mimeType
})

/** How long an action that changed nothing yet is watched for an update it started (a timer, an animation). */
const CHANGE_WAIT_MS = 1000
/** How often it is read meanwhile: changes in shadow roots and iframes tell no one. */
const CHANGE_POLL_MS = 250
/** Errors an action's result shows at most, and how much of each; the console tool has the rest. */
const MAX_ERRORS = 5
const MAX_ERROR_TEXT = 300

export function dialogNote(dialog: PageDialog): string {
  const kind = dialog.type === 'alert' ? 'an alert' : 'a confirm dialog'
  const opened = `The page opened ${kind} from ${dialog.site}: ${JSON.stringify(dialog.message)}.`
  return dialog.answer
    ? `${opened} The page is paused until it is answered: use act with a dialog step (accept true or false) before anything else on this page.`
    : `${opened} Only the user can answer this one, in Barebone; ask them to, then continue.`
}

/**
 * Run a page operation unless the page opens a dialog. A page stops while a
 * dialog is open, so the operation would wait for its answer; the dialog is
 * returned instead, and the operation finishes once the dialog is answered.
 */
export async function untilDialog<T>(
  page: ChatPage,
  work: () => Promise<T>
): Promise<{ value: T } | { dialog: PageDialog }> {
  if (page.dialog) return { dialog: page.dialog }
  const stop = new AbortController()
  const opened = once(page, 'dialog', { signal: stop.signal }).then(() => ({
    dialog: page.dialog!
  }))
  try {
    return await Promise.race([work().then((value) => ({ value })), opened])
  } finally {
    stop.abort()
  }
}

/** The page as an ARIA snapshot, with its address and title on top. */
export async function snapshot(page: ChatPage, note = ''): Promise<ToolResult> {
  const result = await untilDialog(page, () => page.driver.snapshot())
  if ('dialog' in result) return text(dialogNote(result.dialog))
  return shown(page, result.value, note)
}

export function shown(page: ChatPage, tree: string, note: string): ToolResult {
  const scroll = page.driver.scrollSummary()
  const header = `Tab: ${page.id}\nURL: ${page.contents.getURL()}\nTitle: ${page.contents.getTitle()}${scroll ? `\n${scroll}` : ''}`
  return text(`${header}${note ? `\n${note}` : ''}\n\n${tree}`)
}

/** Where a page was before an action, to tell what the action did to it. */
export interface Before {
  at: number
  /** The page's document, by count (PageDriver.documents). */
  document: number
  /** How many messages it had logged. */
  logged: number
}

export function before(page: ChatPage): Before {
  return { at: Date.now(), document: page.driver.documents, logged: page.driver.logCount }
}

/** What an action's result adds to what it did. */
export interface Outcome {
  /**
   * What shows its effect: a snapshot, or only a screenshot for input at a
   * point or to a canvas, whose effect a snapshot may not have.
   */
  see?: 'snapshot' | 'screenshot'
  /** Watch a page that shows no change yet for one that is on its way. */
  watch?: boolean
  /** Add a picture of the page. */
  picture?: BuiltinBrowser
}

/**
 * After an action, once the page is done with it: the whole page when it went
 * to another, else what changed on it since the agent last saw it, so it need
 * not take a snapshot to find out.
 */
export async function after(
  page: ChatPage,
  done: string,
  since: Before,
  { see = 'snapshot', watch = see === 'snapshot', picture }: Outcome = {}
): Promise<ToolResult> {
  const settled = await untilDialog(page, () => page.driver.settle(since.at))
  if ('dialog' in settled) return text(`${done} ${dialogNote(settled.dialog)}`)
  const result =
    page.driver.documents !== since.document
      ? await snapshot(page, done && `${done} The page changed.`)
      : await changed(page, done, since, see, watch, picture !== undefined)
  const notes = `${loadingNote(page, since)}${errorNote(page, since)}`
  const first = result.content[0]
  if (notes && first.type === 'text') first.text += notes
  if (picture) result.content.push(await photo(picture, page))
  return result
}

/** What changed on a page that stayed where it was. */
async function changed(
  page: ChatPage,
  done: string,
  since: Before,
  see: 'snapshot' | 'screenshot',
  watch: boolean,
  pictured: boolean
): Promise<ToolResult> {
  const deadline = since.at + (watch ? CHANGE_WAIT_MS : 0)
  for (;;) {
    const result = await untilDialog(page, () => page.driver.changes())
    if ('dialog' in result) return text(`${done} ${dialogNote(result.dialog)}`)
    const { changes, full } = result.value
    // A document the agent has not seen: all of it is new.
    if (changes === undefined) return shown(page, full, done)
    const at = `${done}\nNow at ${page.contents.getURL()}.`.trimStart()
    if (changes) {
      return text(`${at} What changed on the page since you last saw it:\n\n${changes}`)
    }
    const left = deadline - Date.now()
    // An error tells why nothing changed.
    if (left <= 0 || page.driver.errorsSince(since.logged).length) {
      return text(
        see === 'snapshot'
          ? `${at} ${watch ? 'Nothing on the page changed.' : 'Nothing else changed.'}`
          : `${at} Nothing changed that a snapshot shows${pictured ? '' : '; take a screenshot to see the result'}.`
      )
    }
    const waited = await untilDialog(page, async () => {
      await page.driver.nextChange(Math.min(left, CHANGE_POLL_MS))
      await page.driver.settle(since.at)
    })
    if ('dialog' in waited) return text(`${done} ${dialogNote(waited.dialog)}`)
  }
}

/** The requests an action made that have no answer yet, which the page may still show. */
function loadingNote(page: ChatPage, since: Before): string {
  const waiting = page.driver.awaited(since.at)
  if (!waiting.length) return ''
  const listed = waiting.slice(0, 3).map((request) => `${request.method} ${shortUrl(request.url)}`)
  return `\n\nStill loading: ${listed.join(', ')}${waiting.length > 3 ? ` and ${waiting.length - 3} more` : ''}. To see what comes of it, use act with a wait step.`
}

/** The errors an action caused: what the page printed and threw, and its failed requests. */
function errorNote(page: ChatPage, since: Before): string {
  const errors = [...new Set(page.driver.errorsSince(since.logged))]
  if (!errors.length) return ''
  const listed = errors
    .slice(0, MAX_ERRORS)
    .map(
      (error) => `- ${error.length > MAX_ERROR_TEXT ? `${error.slice(0, MAX_ERROR_TEXT)}…` : error}`
    )
  const more = errors.length - listed.length
  return `\n\nNew errors on the page:\n${listed.join('\n')}${more > 0 ? `\n- ${more} more; the console tool has them.` : ''}`
}

const shortUrl = (url: string): string => (url.length > 120 ? `${url.slice(0, 120)}…` : url)

/** Why pages cannot be captured now, if they cannot. */
export const noPictures = (browser: BuiltinBrowser): string | undefined =>
  browser.windowHidden
    ? "Barebone's window is closed or minimized, so pages cannot be captured now. Use snapshot to read the page."
    : undefined

/** A picture of the page for an action's result, or why there is none: the action itself is done. */
async function photo(
  browser: BuiltinBrowser,
  page: ChatPage
): Promise<ToolResult['content'][number]> {
  const none = (why: string): ToolResult['content'][number] => ({
    type: 'text',
    text: `No screenshot: ${why}`
  })
  const hidden = noPictures(browser)
  if (hidden) return none(hidden)
  try {
    const result = await untilDialog(page, () => page.driver.screenshot())
    return 'dialog' in result ? none(dialogNote(result.dialog)) : image(result.value)
  } catch (error) {
    return none((error as Error).message)
  }
}
