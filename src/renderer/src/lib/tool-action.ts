import {
  callKind,
  commandSteps,
  commandText,
  harnessTool,
  isWebSearch,
  LISTERS,
  looksAround,
  pageSteps,
  READERS,
  SEARCHERS,
  spokenText,
  toolInput,
  type Harness
} from '../../../shared/tool-calls'
import type { ToolItem } from '../../../shared/tool-output'

/** What a call does, as its icon shows it (ToolIcon.tsx). */
export type ToolAction =
  | 'agent'
  | 'ask'
  | 'back'
  | 'background'
  | 'bot'
  | 'bug'
  | 'build'
  | 'click'
  | 'code'
  | 'command'
  | 'delete'
  | 'download'
  | 'drag'
  | 'edit'
  | 'git'
  | 'install'
  | 'key'
  | 'list'
  | 'look'
  | 'mark'
  | 'message'
  | 'move'
  | 'music'
  | 'network'
  | 'new-chat'
  | 'open'
  | 'page'
  | 'phone'
  | 'plan'
  | 'plug'
  | 'point'
  | 'read'
  | 'record'
  | 'reload'
  | 'resize'
  | 'screenshot'
  | 'scroll'
  | 'search'
  | 'server'
  | 'skill'
  | 'speak'
  | 'stop'
  | 'tabs'
  | 'test'
  | 'timer'
  | 'todo'
  | 'tools'
  | 'type'
  | 'upload'
  | 'wait'
  | 'web-search'
  | 'write'

/** The app's own tools; one not listed gets its server's icon. */
const HARNESS_ACTIONS: Record<Harness, Record<string, ToolAction>> = {
  browser: {
    snapshot: 'look',
    read_page: 'look',
    click: 'click',
    click_at: 'click',
    wait_for_click: 'click',
    hover: 'point',
    move_mouse: 'point',
    point: 'point',
    show_step: 'point',
    walkthrough: 'point',
    type: 'type',
    type_text: 'type',
    caption: 'type',
    press_key: 'key',
    select_option: 'list',
    handle_dialog: 'ask',
    paste_image: 'upload',
    upload: 'upload',
    scroll: 'scroll',
    drag: 'drag',
    back: 'back',
    reload: 'reload',
    wait_for: 'wait',
    tabs: 'tabs',
    new_tab: 'tabs',
    select_tab: 'tabs',
    close_tab: 'tabs',
    download: 'download',
    downloads: 'download',
    pdf: 'download',
    screenshot: 'screenshot',
    mark_thumbnail: 'screenshot',
    set_viewport: 'resize',
    evaluate: 'code',
    console: 'bug',
    network: 'network',
    annotate: 'mark',
    clear_annotations: 'mark',
    start_recording: 'record',
    stop_recording: 'record',
    play: 'record'
  },
  devices: {
    screen: 'look',
    swipe: 'scroll',
    type: 'type',
    press: 'key',
    wait_for: 'wait',
    logs: 'bug'
  },
  chats: {
    start_chat: 'new-chat',
    delete_chat: 'delete',
    run_in_background: 'background',
    list_background: 'background',
    read_background: 'background',
    stop_background: 'stop',
    set_timer: 'timer',
    cancel_timer: 'timer',
    set_routine: 'timer',
    list_routines: 'timer',
    cancel_routine: 'timer',
    create_bot: 'bot',
    see_app: 'look',
    mac_control: 'point',
    rename_chat: 'edit',
    change_look: 'skill',
    ask_approval: 'ask',
    send_file: 'upload',
    make_music: 'music',
    speak: 'speak'
  }
}
/** The steps of the browser's act tool. */
const STEP_ACTIONS: Record<string, ToolAction> = {
  click: 'click',
  type: 'type',
  select: 'list',
  press: 'key',
  wait: 'wait',
  hover: 'point',
  scroll: 'scroll',
  drag: 'drag',
  upload: 'upload',
  dialog: 'ask'
}
const SERVER_ACTIONS: Record<Harness, ToolAction> = {
  browser: 'open',
  devices: 'phone',
  chats: 'message'
}

/** Claude Code's own tools that are not about files or commands. */
const CLAUDE_ACTIONS: Record<string, ToolAction> = {
  ToolSearch: 'tools',
  TodoWrite: 'todo',
  SendMessage: 'message',
  ListAgents: 'agent',
  TaskStop: 'stop',
  TaskOutput: 'background',
  Monitor: 'background',
  ScheduleWakeup: 'timer',
  EnterPlanMode: 'plan',
  ExitPlanMode: 'plan',
  Skill: 'skill'
}

const programs = (action: ToolAction, names: string): [string, ToolAction][] =>
  names.split(' ').map((name) => [name, action])

/** Programs that do one kind of thing, whatever they are asked. */
const PROGRAMS = new Map<string, ToolAction>([
  ...programs('git', 'git gh glab'),
  ...programs('test', 'tsc eslint prettier vitest jest pytest ruff mypy biome playwright'),
  ...programs('build', 'make cmake xcodebuild gradle gradlew vite webpack esbuild electron-vite'),
  ...programs('install', 'brew pip pip3 apt apt-get gem pod'),
  ...programs('server', 'ssh scp rsync sftp docker docker-compose kubectl systemctl'),
  ...programs('code', 'node python python3 deno ruby perl tsx php osascript'),
  ...programs('page', 'curl wget'),
  ...programs('delete', 'rm rmdir trash'),
  ...programs('move', 'mv cp ln'),
  ...programs('write', 'tee touch'),
  ...programs('stop', 'kill pkill killall'),
  ...programs('screenshot', 'screencapture'),
  ...programs('record', 'ffmpeg'),
  ...programs('speak', 'say'),
  ...programs('open', 'open'),
  ...programs('wait', 'sleep')
])
/** Programs that run what the project or the package calls it: "npm run lint", "cargo test". */
const RUNNERS = new Set('npm pnpm yarn bun npx bunx pnpx uv uvx cargo go swift flutter'.split(' '))
/** What comes before the program itself: "timeout 60 npm test", "do cat $f". */
const PREFIXES = new Set(
  'do then else if while until ! ( { sudo time nohup env exec command'.split(' ')
)

function stepAction(step: string[]): ToolAction | undefined {
  let words = step
  while (words.length > 1 && (PREFIXES.has(words[0]) || words[0] === 'timeout'))
    words = words.slice(words[0] === 'timeout' ? 2 : 1)
  const program = words[0]?.split('/').at(-1) ?? ''
  const args = words.slice(1)
  if (program === 'cat' && args.some((arg) => /^>/.test(arg))) return 'write'
  if (program === 'sed' && args.some((arg) => arg.startsWith('-i'))) return 'edit'
  if (READERS.has(program)) return 'read'
  if (LISTERS.has(program)) return 'list'
  if (SEARCHERS.has(program)) return 'search'
  if (RUNNERS.has(program)) {
    const task = args
      .filter((arg) => !arg.startsWith('-'))
      .slice(0, 3)
      .join(' ')
    if (/^(i|install|add|ci|remove|uninstall|update|sync|get|pub)\b/.test(task)) return 'install'
    if (/test|check|lint|tsc|prettier|jest|playwright|clippy|vet/.test(task)) return 'test'
    if (/build|compile|package|bundle/.test(task)) return 'build'
    return 'command'
  }
  return PROGRAMS.get(program)
}

/** A command by the first of its steps that says something; a wait only counts when it is all there is. */
function commandAction(command: string): ToolAction {
  const actions = commandSteps(command).flatMap((step) => stepAction(step) ?? [])
  return actions.find((action) => action !== 'wait') ?? actions[0] ?? 'command'
}

export function toolAction(tool: ToolItem): ToolAction {
  if (spokenText(tool) !== undefined) return 'speak'
  const harness = harnessTool(tool)
  if (harness) {
    const { server, name } = harness
    if (server === 'devices' && toolInput(tool)?.action === 'restart') return 'reload'
    if (server === 'browser' && name === 'act') {
      // By what it does first; waiting only counts when it is all it does.
      const steps = pageSteps(tool).map((step) => String(step.action))
      return STEP_ACTIONS[steps.find((step) => step !== 'wait') ?? steps[0]] ?? 'click'
    }
    return HARNESS_ACTIONS[server][name] ?? SERVER_ACTIONS[server]
  }
  const claude = CLAUDE_ACTIONS[tool.title.split(/[\s:]/)[0]]
  if (claude) return claude
  if (isWebSearch(tool)) return 'web-search'
  if (tool.toolKind === 'delete' || tool.toolKind === 'move') return tool.toolKind
  switch (callKind(tool)) {
    case 'read':
    case 'search':
      return callKind(tool) as 'read' | 'search'
    case 'edit':
      return /^(write|create)\b/i.test(tool.title) ? 'write' : 'edit'
    case 'fetch':
      return /^(web ?)?search/i.test(tool.title) ? 'web-search' : 'page'
    case 'run':
      return looksAround(tool) ?? commandAction(commandText(tool))
    default:
      return 'plug'
  }
}
