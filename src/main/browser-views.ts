import { harnessTool, toolInput } from '../shared/tool-calls'
import type { ChatItem } from '../shared/types'
import type { ChatPage } from './browser'
import { saveImage } from './images'
import * as store from './store'

/**
 * Pictures of what agents do in the browser: once a browser call ends, the
 * page as it left it is saved with the call, and the chat shows it. Agents
 * mostly read pages as text, so without this there would be nothing to show.
 */

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/** Calls whose picture is being taken: agents may report a call's end more than once. */
const taking = new Set<string>()

/** Whether a call ended in the browser and has no picture of the page yet. */
function wantsView(item: ChatItem): item is ToolItem {
  return (
    item.kind === 'tool' &&
    item.status === 'completed' &&
    !item.view &&
    // A screenshot is its own picture.
    !item.images?.length &&
    harnessTool(item)?.server === 'browser'
  )
}

/** Take the picture of a browser call that just ended, and hand the call with it to `show`. */
export async function addPageView(
  chatId: string,
  item: ChatItem,
  page: ChatPage | undefined,
  show: (item: ToolItem) => void
): Promise<void> {
  if (!wantsView(item) || taking.has(item.id)) return
  if (!page || page.unloaded || page.contents.isDestroyed()) return
  if (page.contents.getURL() === 'about:blank') return
  taking.add(item.id)
  try {
    const ref = toolInput(item)?.ref
    const { jpeg, at } = await page.driver.glimpse(typeof ref === 'string' ? ref : undefined)
    const image = saveImage(chatId, 'image/jpeg', jpeg)
    // The chat may be gone, or the call changed, by the time the picture is there.
    const now = store.getState().chats.some((c) => c.id === chatId)
      ? store.findItem(chatId, item.id)
      : undefined
    if (image && now?.kind === 'tool') show({ ...now, view: { image, ...(at ? { at } : {}) } })
  } catch {
    // A page that closed, crashed or cannot be drawn now: the call shows without a picture.
  } finally {
    taking.delete(item.id)
  }
}
