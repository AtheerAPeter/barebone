import { commandText, toolLabel } from './tool-calls'
import { fileDiffs, isRunning, outputLines, type ToolItem } from './tool-output'
import type { ChatItem } from './types'

/**
 * How a chat goes over the remote link (main/remote/server.ts and
 * renderer/src/remote/history.ts): its newest part first and earlier parts as
 * the user scrolls up, tool calls without what shows only once they are
 * opened, and nothing the page already has.
 *
 * A chat is cut into chunks, the same way on both sides. The page sends a hash
 * of each chunk it holds, and a chunk that is still the same comes back as its
 * ID alone. So neither side keeps track of the other, and a page that was away,
 * or a server that restarted, is caught up on by the same request.
 */

/** Items at most in a chunk; a message of the user's always starts one. */
const CHUNK_ITEMS = 50
/** A page holds this many chunks, or fewer once its items reach PAGE_CHARS as JSON. */
const PAGE_CHUNKS = 12
const PAGE_CHARS = 120_000

/** Titles and arguments longer than this are shortened: more than a call's row shows. */
const TEXT_MAX = 300
/** A command says in words what it did (shared/tool-calls.ts), which takes more of it. */
const COMMAND_MAX = 1500
/** Of a list in a call's arguments, the entries kept. */
const LIST_MAX = 8
/** Output longer than this is left out but for its start, there while the rest loads. */
const OUTPUT_MAX = 800
const OUTPUT_START = 400

/** Chunks a page holds, oldest first: each one's first item's ID, and its hash. */
export type HeldChunk = [id: string, hash: string]

export interface PageRequest {
  /** What the page holds, for the chat's end; it is told what differs. */
  held?: HeldChunk[]
  /** For the part before what the page holds: its first item's ID. */
  before?: string
}

/** What the server answers: the chunks in order, without the items of those the page holds. */
export interface PageAnswer {
  chunks: { id: string; items?: ChatItem[] }[]
  /** Whether the chat has more before these. */
  earlier: boolean
}

/** Where each chunk starts. */
function chunkStarts(items: ChatItem[]): number[] {
  const starts: number[] = []
  for (let i = 0; i < items.length; i++) {
    if (i === 0 || items[i].kind === 'user' || i - starts.at(-1)! >= CHUNK_ITEMS) starts.push(i)
  }
  return starts
}

/** A list of items that starts where a chunk does, as its chunks. */
export function toChunks(items: ChatItem[]): ChatItem[][] {
  const starts = chunkStarts(items)
  return starts.map((start, i) => items.slice(start, starts[i + 1]))
}

/** cyrb53, a fast hash of 53 bits: enough to tell two versions of one chunk apart. */
export function hashText(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

/**
 * The first item the page must have to be of use: a question still waiting for
 * the user, however old, and in the turn at the end its plan and what still runs.
 */
function firstNeeded(items: ChatItem[]): number {
  const turn = items.findLastIndex((item) => item.kind === 'user')
  const index = items.findIndex(
    (item, i) =>
      ((item.kind === 'permission' || item.kind === 'form') && !item.resolved) ||
      (i > turn && (item.kind === 'plan' || (item.kind === 'tool' && isRunning(item))))
  )
  return index === -1 ? items.length : index
}

/** The part of a chat a page asks for. */
export function chatPage(items: ChatItem[], { held = [], before }: PageRequest): PageAnswer {
  const end = before === undefined ? items.length : items.findIndex((item) => item.id === before)
  // Nothing is before an item that is gone.
  if (end === -1) return { chunks: [], earlier: false }
  const starts = chunkStarts(items).filter((start) => start < end)
  const hashes = new Map(held)
  const oldestHeld = held.length ? items.findIndex((item) => item.id === held[0][0]) : -1
  const needed = before === undefined ? firstNeeded(items) : end
  const chunks: PageAnswer['chunks'] = []
  let chars = 0
  let at = starts.length
  while (at > 0) {
    // As far back as the page goes already: what it holds costs little to keep.
    const reached = oldestHeld === -1 ? chunks.length >= PAGE_CHUNKS : starts[at] <= oldestHeld
    const full = chars >= PAGE_CHARS || reached
    if (full && starts[at] <= needed) break
    at--
    const chunk = items.slice(starts[at], starts[at + 1] ?? end).map(slimItem)
    const { id } = chunk[0]
    const json = JSON.stringify(chunk)
    if (hashes.get(id) === hashText(json)) {
      chunks.unshift({ id })
      continue
    }
    chars += json.length
    chunks.unshift({ id, items: chunk })
  }
  return { chunks, earlier: at > 0 }
}

/** An item without what the chat shows only once it is opened. */
export function slimItem(item: ChatItem): ChatItem {
  // Answered, a request shows only the tool's name.
  if (item.kind === 'permission') {
    if (!item.resolved || item.title.length <= TEXT_MAX) return item
    return { ...item, title: toolLabel(item.title) }
  }
  if (item.kind !== 'tool') return item
  const long =
    item.title.length > TEXT_MAX ||
    (item.input?.length ?? 0) > TEXT_MAX ||
    (item.output?.length ?? 0) > OUTPUT_MAX
  if (!long) return item
  const slim: ToolItem = { ...item, title: slimTitle(item), input: slimInput(item), cut: true }
  if (item.output && item.output.length > OUTPUT_MAX) {
    slim.output = outputLines(item).join('\n').slice(0, OUTPUT_START)
    if (item.toolKind === 'edit') {
      slim.changes = fileDiffs(item).map(({ path, added, removed }) => ({ path, added, removed }))
    }
  }
  return slim
}

/** A command without its shell around it, which could not be told apart once its end is gone. */
function slimTitle(tool: ToolItem): string {
  if (tool.title.length <= TEXT_MAX) return tool.title
  if (tool.toolKind !== 'execute') return tool.title.slice(0, TEXT_MAX)
  return commandText({ ...tool, input: undefined }).slice(0, COMMAND_MAX)
}

/** The arguments with long texts and lists shortened; ones that are no JSON are not shown at all. */
function slimInput(tool: ToolItem): string | undefined {
  if (!tool.input || tool.input.length <= TEXT_MAX) return tool.input
  let input: unknown
  try {
    input = JSON.parse(tool.input)
  } catch {
    return undefined
  }
  if (!input || typeof input !== 'object') return undefined
  const { command } = input as { command?: unknown }
  if (typeof command === 'string' || Array.isArray(command)) {
    input = { ...input, command: commandText(tool) }
  }
  return JSON.stringify(input, (key, value: unknown) => {
    if (typeof value === 'string') return value.slice(0, key === 'command' ? COMMAND_MAX : TEXT_MAX)
    if (Array.isArray(value)) return value.slice(0, LIST_MAX)
    return value
  })
}
