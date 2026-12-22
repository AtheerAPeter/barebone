import type { ChatItem, PageView } from '../../../shared/types'
import {
  callKind,
  callWords,
  commandText,
  harnessTool,
  isWebSearch,
  looksAround,
  spokenText,
  toolDetail,
  toolInput
} from '../../../shared/tool-calls'

/**
 * What a tool call looks like to someone who does not code
 * (components/ToolScene.tsx): a picture of what is happening and a few plain
 * words. The commands, paths and output themselves are its details.
 */

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>

export const isRunning = (tool: ToolItem): boolean =>
  tool.status === 'pending' || tool.status === 'in_progress'

/** A line of a file: written, taken out, or only looked at. */
export interface SceneLine {
  type: 'add' | 'del' | 'same'
  text: string
}

export type Scene =
  | { kind: 'browser'; site?: string; view?: PageView; act: BrowserAct; words?: string }
  | { kind: 'task'; command: string; label?: string }
  | { kind: 'file'; name: string; writes: boolean; created: boolean; lines: SceneLine[] }
  | { kind: 'search'; query: string; web: boolean }
  | { kind: 'timer'; seconds: number; note: string }
  | { kind: 'message'; helper: boolean; text: string }
  | { kind: 'voice'; text: string }
  | { kind: 'device'; image?: string }
  | { kind: 'other' }

/** What a browser call does to the page, for how it is drawn: a press, keys, a read, or none of these. */
export type BrowserAct = 'press' | 'keys' | 'read' | 'none'

const BROWSER_ACTS: Record<string, BrowserAct> = {
  click: 'press',
  click_at: 'press',
  select_option: 'press',
  type: 'keys',
  type_text: 'keys',
  press_key: 'keys',
  snapshot: 'read',
  screenshot: 'read',
  evaluate: 'read',
  console: 'read',
  network: 'read'
}

/**
 * The output's text. Cline answers batched tools (run_commands, read_files,
 * search_codebase) with a JSON list of {query, result}, and Codex wraps what an
 * MCP tool gave back in {result: {content}}; those become their text.
 */
function outputResults(output: string): string[] {
  // Fast path: only JSON that starts as one of the two needs parsing.
  if (output[0] !== '[' && !/^\{\s*"result"/.test(output)) return [output]
  try {
    const parsed: unknown = JSON.parse(output)
    if (Array.isArray(parsed)) {
      if (parsed.length > 0 && parsed.every((entry) => typeof entry?.result === 'string'))
        return parsed.map((entry: { result: string }) => entry.result.replace(/\s+$/, ''))
      return [output]
    }
    const { result, error } = parsed as { result?: { content?: unknown }; error?: unknown }
    if (Array.isArray(result?.content)) {
      const texts = result.content.flatMap((part: { text?: unknown }) =>
        typeof part?.text === 'string' ? [part.text] : []
      )
      return typeof error === 'string' ? [...texts, error] : texts
    }
  } catch {
    // Plain text output.
  }
  return [output]
}

/** The call's output as lines, or none. */
export function outputLines(tool: ToolItem): string[] {
  const output = tool.output?.replace(/\s+$/, '')
  return output ? outputResults(output).join('\n').split('\n') : []
}

/** Diff lines get red and green rows. */
export function lineClass(line: string): string | undefined {
  if (line.startsWith('--- ')) return 'diff-file'
  if (line.startsWith('+ ')) return 'diff-add'
  if (line.startsWith('- ')) return 'diff-del'
  return undefined
}

/**
 * Output as it was printed. Claude Code fences it as markdown (```) and puts
 * "Exit code 1" first, which the terminal's end says.
 */
export function printedLines(lines: string[]): string[] {
  let from = 0
  let to = lines.length
  if (/^```\w*$/.test(lines[from]?.trim() ?? '')) from++
  if (to > from && lines[to - 1].trim() === '```') to--
  if (/^exit code \d+$/i.test(lines[from]?.trim() ?? '')) from++
  return lines.slice(from, to)
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

/** A site by its name, "wikipedia.org"; a page on this computer is the user's own app. */
function siteName(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol === 'file:') return 'your page'
  if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return 'your app'
  return parsed.hostname.replace(/^www\./, '') || undefined
}

/** The site the page is on, from the call's own address or what it answered ("URL: …", "Now at …"). */
function pageSite(tool: ToolItem, lines: string[]): string | undefined {
  const head = lines.slice(0, 4).join('\n')
  const url =
    head.match(/^URL: (\S+)/m)?.[1] ??
    head.match(/\bNow at (\S+?)\.(?:\s|$)/)?.[1] ??
    str(toolInput(tool)?.url)
  return url ? siteName(url) : undefined
}

/** What an edit changed, from its diff; while it is being made, from the text it was given. */
function editLines(tool: ToolItem, lines: string[]): SceneLine[] {
  const diff = lines.flatMap((line): SceneLine[] => {
    const kind = lineClass(line)
    if (kind === 'diff-add') return [{ type: 'add', text: line.slice(2) }]
    if (kind === 'diff-del') return [{ type: 'del', text: line.slice(2) }]
    return []
  })
  if (diff.length > 0) return diff
  const input = toolInput(tool) ?? {}
  const before = str(input.old_string) ?? str(input.oldString)
  const after = str(input.new_string) ?? str(input.newString) ?? str(input.content)
  return [
    ...(before?.split('\n').map((text): SceneLine => ({ type: 'del', text })) ?? []),
    ...(after?.split('\n').map((text): SceneLine => ({ type: 'add', text })) ?? [])
  ]
}

const scenes = new WeakMap<ToolItem, Scene>()

/** A call's picture. Kept per call: items are never changed in place. */
export function sceneOf(tool: ToolItem): Scene {
  let scene = scenes.get(tool)
  if (!scene) scenes.set(tool, (scene = makeScene(tool)))
  return scene
}

function makeScene(tool: ToolItem): Scene {
  const said = spokenText(tool)
  if (said !== undefined) return { kind: 'voice', text: said }
  const input = toolInput(tool) ?? {}
  const lines = printedLines(outputLines(tool))
  const harness = harnessTool(tool)
  if (harness?.server === 'browser') {
    const act = BROWSER_ACTS[harness.name] ?? 'none'
    const [image] = tool.images ?? []
    return {
      kind: 'browser',
      site: pageSite(tool, lines),
      view: tool.view ?? (image ? { image } : undefined),
      act,
      words: act === 'keys' ? (str(input.text) ?? str(input.key)) : undefined
    }
  }
  if (harness?.server === 'devices') return { kind: 'device', image: tool.images?.[0] }
  if (harness?.server === 'chats') {
    switch (harness.name) {
      case 'set_timer':
        return { kind: 'timer', seconds: Number(input.seconds) || 0, note: str(input.note) ?? '' }
      case 'run_in_background':
        return { kind: 'task', command: str(input.command) ?? '' }
      case 'start_chat':
        return { kind: 'message', helper: true, text: str(input.prompt) ?? '' }
      case 'send_message':
        return { kind: 'message', helper: false, text: str(input.message) ?? '' }
    }
    return { kind: 'other' }
  }
  if (tool.title.split(/[\s:]/)[0] === 'SendMessage') {
    return { kind: 'message', helper: false, text: str(input.message) ?? '' }
  }
  const kind = callKind(tool)
  if (isWebSearch(tool) || kind === 'fetch') {
    const query = str(input.query) ?? siteName(str(input.url) ?? '') ?? ''
    return { kind: 'search', query, web: true }
  }
  if (kind === 'search' || looksAround(tool)) {
    return { kind: 'search', query: '', web: false }
  }
  if (kind === 'run') {
    const label = str(input.description)?.trim().replace(/\.$/, '')
    return { kind: 'task', command: commandText(tool), label }
  }
  if (kind === 'edit' || kind === 'read') {
    const path =
      str(input.file_path) ??
      str(input.filePath) ??
      str(input.path) ??
      lines.find((line) => lineClass(line) === 'diff-file')?.slice(4) ??
      toolDetail(tool) ??
      ''
    const writes = kind === 'edit'
    return {
      kind: 'file',
      name: path.split('/').filter(Boolean).at(-1) ?? '',
      writes,
      created: str(input.content) !== undefined,
      lines: writes
        ? editLines(tool, lines)
        : lines.map((text) => ({ type: 'same', text: text.replace(/^\s*\d+(\t|→|: )/, '') }))
    }
  }
  return { kind: 'other' }
}

/** "45s", "1:30", "15m", "2.5h": a timer's length. */
export function shortTime(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60) return `${s}s`
  if (s < 600 && s % 60 > 0) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  if (s < 3600) return `${Math.round(s / 60)}m`
  return `${Math.round(s / 360) / 10}h`
}

/** One call in words anyone follows, as it happens (`live`) or once done. */
export function plainWords(tool: ToolItem, live = false): string {
  const scene = sceneOf(tool)
  const say = (done: string, doing: string): string => (live ? doing : done)
  switch (scene.kind) {
    case 'browser': {
      const name = harnessTool(tool)?.name
      if (name === 'navigate' || name === 'new_tab') {
        return `${say('Opened', 'Opening')} ${scene.site ?? 'a page'}`
      }
      if (name === 'evaluate' || name === 'console' || name === 'network') {
        return say('Checked the page', 'Checking the page')
      }
      return callWords(tool, live)
    }
    case 'task':
      return scene.label ?? say('Ran a task on your computer', 'Working on your computer')
    case 'file': {
      // Its name arrives a moment after the call starts.
      const name = scene.name || 'a file'
      if (!scene.writes) return `${say('Looked at', 'Looking at')} ${name}`
      return scene.created
        ? `${say('Wrote', 'Writing')} ${name}`
        : `${say('Updated', 'Updating')} ${name}`
    }
    case 'search':
      if (!scene.web) return say('Looked through your files', 'Looking through your files')
      return `${say('Looked up', 'Looking up')} ${scene.query || 'something on the web'}`
    case 'timer': {
      if (!scene.seconds) return say('Set a reminder', 'Setting a reminder')
      return `${say('Will check back', 'Setting a reminder to check back')} in ${shortTime(scene.seconds)}`
    }
    case 'message':
      return scene.helper
        ? say('Asked a helper', 'Asking a helper')
        : say('Sent a message', 'Sending a message')
    case 'voice':
      return say('Spoke to you', 'Speaking')
    case 'device':
      return callWords(tool, live)
    case 'other':
      if (tool.title === 'ToolSearch') return say('Got ready', 'Getting ready')
      return callWords(tool, live)
  }
}

/** The kinds of work a run of calls can hold, each with its own mark (components/CallIcon.tsx). */
export type Work =
  'web' | 'write' | 'read' | 'task' | 'search' | 'timer' | 'message' | 'voice' | 'phone' | 'other'

export function workOf(tool: ToolItem): Work {
  const scene = sceneOf(tool)
  switch (scene.kind) {
    case 'browser':
      return 'web'
    case 'file':
      return scene.writes ? 'write' : 'read'
    case 'search':
      return scene.web ? 'web' : 'search'
    case 'device':
      return 'phone'
    default:
      return scene.kind
  }
}

/** The calls worth naming for a run: not the agent loading its tools, unless that is all it did. */
export function notable(tools: ToolItem[]): ToolItem[] {
  const named = tools.filter((tool) => tool.title !== 'ToolSearch')
  return named.length > 0 ? named : tools
}

/** What a run of calls did, by kind: "Used a website, changed 2 files and ran a task". */
export function plainSummary(tools: ToolItem[]): string {
  const files = (work: Work): number =>
    new Set(
      tools
        .filter((tool) => workOf(tool) === work)
        .map((tool) => {
          const scene = sceneOf(tool)
          return scene.kind === 'file' ? scene.name : tool.id
        })
    ).size
  const count = (n: number, one: string, many: string): string =>
    n === 1 ? one : many.replace('#', String(n))
  const words: Record<Work, (n: number) => string> = {
    web: () => 'used the web',
    write: (n) => count(n, 'changed a file', 'changed # files'),
    read: (n) => count(n, 'looked at a file', 'looked at # files'),
    task: (n) => count(n, 'ran a task', 'ran # tasks'),
    search: () => 'looked through your files',
    timer: () => 'set a reminder',
    message: (n) => count(n, 'sent a message', 'sent # messages'),
    voice: () => 'spoke to you',
    phone: () => 'used the phone',
    other: () => 'used its tools'
  }
  const parts = [...new Set(tools.map(workOf))].map((work) => words[work](files(work)))
  const last = parts.pop() ?? ''
  const text = parts.length > 0 ? `${parts.join(', ')} and ${last}` : last
  return text.charAt(0).toUpperCase() + text.slice(1)
}
