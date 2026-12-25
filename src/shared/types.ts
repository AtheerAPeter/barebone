export type AgentId =
  | 'opencode'
  | 'cline'
  | 'commandcode'
  | 'codex'
  | 'claude'
  | 'commandcode-api'
  | 'opencode-api'
  | 'cline-api'
  | 'custom-api'

export const AGENTS: { id: AgentId; label: string }[] = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'cline', label: 'Cline' },
  { id: 'commandcode', label: 'Command Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'commandcode-api', label: 'Command Code API' },
  { id: 'opencode-api', label: 'OpenCode API' },
  { id: 'cline-api', label: 'Cline API' },
  { id: 'custom-api', label: 'Custom providers' }
]

/** The agents the app runs itself, one per provider API; custom-api runs the providers added in Settings. */
export const HARNESS_AGENTS = [
  'commandcode-api',
  'opencode-api',
  'cline-api',
  'custom-api'
] as const
export type HarnessAgentId = (typeof HARNESS_AGENTS)[number]

export function isHarnessAgent(agent: string): agent is HarnessAgentId {
  return (HARNESS_AGENTS as readonly string[]).includes(agent)
}

/**
 * The wire format a custom provider speaks: OpenAI Chat Completions, OpenAI
 * Responses, or Anthropic Messages.
 */
export type ProviderApi = 'chat' | 'responses' | 'messages'

export type ProviderToolMode = 'standard' | 'minimal'

/** A provider the user added in Settings, as the window sees it: never its key. */
export interface CustomProvider {
  id: string
  name: string
  api: ProviderApi
  /** Where the API lives, e.g. https://api.openai.com/v1. */
  baseURL: string
  /** Sent with every request, after the key, so they can replace its header. */
  headers: Record<string, string>
  /** The model ids to offer; empty lists the ones the provider's /models returns. */
  models: string[]
  /** Omitted by providers saved before tool modes were available. */
  toolMode?: ProviderToolMode
  /** Manual token limit used only in Minimal mode. */
  contextLimit?: number
  /** The saved key's last four characters; null when it has none. */
  keyHint: string | null
}

/**
 * A provider to save. `apiKey` undefined keeps the saved key, null removes it.
 * Without an id, it is added.
 */
export interface CustomProviderInput {
  id?: string
  name: string
  api: ProviderApi
  baseURL: string
  headers: Record<string, string>
  models: string[]
  apiKey?: string | null
  toolMode?: ProviderToolMode
  /** Null clears the limit. Omitted keeps the saved value. */
  contextLimit?: number | null
}

/**
 * Well-known providers, to fill in the form with. `catalog` is the provider's
 * id on models.dev, where its models' output limits and image input are read
 * (for any provider at the same address).
 */
export const PROVIDER_PRESETS: {
  name: string
  api: ProviderApi
  baseURL: string
  catalog?: string
  /** Local servers take no key. */
  keyless?: boolean
}[] = [
  { name: 'OpenAI', api: 'responses', baseURL: 'https://api.openai.com/v1', catalog: 'openai' },
  {
    name: 'Anthropic',
    api: 'messages',
    baseURL: 'https://api.anthropic.com/v1',
    catalog: 'anthropic'
  },
  {
    name: 'OpenRouter',
    api: 'chat',
    baseURL: 'https://openrouter.ai/api/v1',
    catalog: 'openrouter'
  },
  {
    name: 'Google Gemini',
    api: 'chat',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    catalog: 'google'
  },
  { name: 'DeepSeek', api: 'chat', baseURL: 'https://api.deepseek.com', catalog: 'deepseek' },
  { name: 'xAI', api: 'chat', baseURL: 'https://api.x.ai/v1', catalog: 'xai' },
  { name: 'Groq', api: 'chat', baseURL: 'https://api.groq.com/openai/v1', catalog: 'groq' },
  { name: 'Mistral', api: 'chat', baseURL: 'https://api.mistral.ai/v1', catalog: 'mistral' },
  { name: 'Ollama', api: 'chat', baseURL: 'http://localhost:11434/v1', keyless: true },
  {
    name: 'LM Studio',
    api: 'chat',
    baseURL: 'http://localhost:1234/v1',
    catalog: 'lmstudio',
    keyless: true
  }
]

/** What a provider serves now: how many models, or why they could not be listed. */
export interface CustomProviderCheck {
  models?: number
  error?: string
}

export const PROJECT_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink'
] as const
export type ProjectColor = (typeof PROJECT_COLORS)[number]

export const PROJECT_ICONS = [
  'folder',
  'globe',
  'terminal',
  'book',
  'chat',
  'wrench',
  'shield',
  'gauge',
  'pencil',
  'lock'
] as const
export type ProjectIconName = (typeof PROJECT_ICONS)[number]

/** The characters a bot can look like (renderer/src/components/BotAvatar.tsx draws them). */
export const BOT_SHAPES = ['box', 'round', 'ghost', 'house', 'cat', 'cloud'] as const
export type BotShape = (typeof BOT_SHAPES)[number]

/**
 * What makes a project a bot (main/bots.ts): a chat made it, in a folder of its
 * own, with a character and a job. Its color is the project's color.
 */
export interface BotLook {
  shape: BotShape
  /** What it does, in a few words, shown under its name. */
  job: string
  /** Regular work the user asked for, which wakes its conversation (main/routines.ts). */
  routines?: BotRoutine[]
  /**
   * Set when the user told the bot in its conversation that it may send,
   * submit and pay in their name without asking first (main/approvals.ts).
   */
  sendsWithoutAsking?: true
}

/** The days a routine can run on, Monday first. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Weekday = (typeof WEEKDAYS)[number]

/**
 * Something a bot does on its own at set times: at a local time ("HH:MM") on
 * some days, or every few hours. Each run arrives in its conversation.
 */
export interface BotRoutine {
  id: string
  /** What to do, in the bot's words to itself. */
  note: string
  /** The local time it runs at, "HH:MM", on `days`. */
  time?: string
  /** The days it runs at `time`; every day when unset. */
  days?: Weekday[]
  /** Or every this many hours. */
  everyHours?: number
  /** When it runs next, in ms since the epoch. */
  nextAt: number
}

/**
 * A profile: its own projects (with their chats) and its own browser, with
 * its own cookies and logins. Everything else (settings, providers, keys) is
 * the app's, shared by every profile. A window shows one profile at a time,
 * which it picks for itself: the Mac's window and each phone on the remote link
 * can each show another.
 */
export interface Profile {
  id: string
  name: string
  createdAt: number
  /** The tabs of the user's own browser (Browser in the sidebar) in this profile, kept across restarts. */
  browserTabs?: SavedTabs
}

/** The profile every project made before profiles is in; its browser keeps the logins from then. */
export const DEFAULT_PROFILE = 'default'

/** The state as a window shows it: one profile's projects, and their chats. */
export interface ProfileView extends AppState {
  /** The profile the window shows. */
  profileId: string
}

/** The state in a profile; the first profile when that one is gone (or was never picked). */
export function profileView(state: AppState, picked: string | undefined): ProfileView {
  const profileId = state.profiles.some((p) => p.id === picked)
    ? picked!
    : (state.profiles[0]?.id ?? '')
  const projects = state.projects.filter((p) => p.profileId === profileId)
  const ids = new Set(projects.map((p) => p.id))
  return {
    ...state,
    profileId,
    projects,
    chats: state.chats.filter((c) => ids.has(c.projectId))
  }
}

export interface Project {
  id: string
  name: string
  path: string
  createdAt: number
  /** The profile it is in: its chats are listed there, and their browsers use that profile's logins. */
  profileId: string
  /** Marks the project's icon and its chats in the sidebar: a preset, or a custom #rrggbb. */
  color?: ProjectColor | `#${string}`
  /** Chosen by the user; unset shows the project's own icon (its favicon) if it has one. */
  icon?: ProjectIconName
  /** Set when the project is a bot. */
  bot?: BotLook
}

/** What a folder path typed in the project picker could mean (main/folders.ts). */
export interface FolderSuggestions {
  /** The folder the typed path names, when there is one. */
  folder?: string
  /** Folders in it, or, while a name is being typed, those next to it whose names start so. */
  folders: string[]
}

/** A file or folder in the file manager (main/file-manager.ts). */
export interface FileEntry {
  name: string
  folder: boolean
  /** In bytes; 0 for a folder. */
  size: number
  /** Last changed, in ms since 1970. */
  modified: number
}

/** A folder's contents, folders first, then files, each by name. */
export interface FolderListing {
  /** The folder's full path. */
  path: string
  /** The folder it is in; undefined at the top of the disk. */
  parent?: string
  entries: FileEntry[]
}

/** A file to look at: its text, a picture of it, or neither. */
export type FilePreview =
  | { kind: 'text'; text: string; /** Only its start: the file is longer. */ cut: boolean }
  | { kind: 'image'; url: string }
  | { kind: 'other'; size: number }

/** A terminal (main/terminals.ts): a shell that runs until it exits or is closed. */
export interface TerminalInfo {
  id: string
  /** The program running in front, like "zsh" or "vim". */
  title: string
}

/**
 * One of the user's messages sent while the chat works. `queued` ones follow
 * the turn, each as a turn of its own; the others steer it: `joins` says
 * whether the agent takes them into its turn at once ('now', Claude Code), or
 * when the step it is on ends ('step').
 */
export interface WaitingMessage {
  id: string
  text: string
  queued?: boolean
  joins: 'now' | 'step'
  /** Since when it waits to steer, or to follow the turn when queued, in ms since the epoch. */
  at: number
}

export interface Chat {
  id: string
  projectId: string
  title: string
  /** Set once the user renames the chat; automatic titles no longer replace it. */
  renamed?: boolean
  /** Listed in the sidebar's Pinned section, by status, until the user unpins it. */
  pinned?: boolean
  /**
   * When the user last sent a message in the chat, or started it: a message
   * after the chat was settled brings it back in front (inFront). Missing in
   * chats saved before it was recorded.
   */
  activeAt?: number
  /** When the user settled the chat from the sidebar; a message they send after brings it back. */
  settledAt?: number
  agent: AgentId
  /**
   * The agent the chat switched from after it had started. The new agent has
   * none of the conversation, so its next message tells it to read the saved one.
   */
  handoff?: AgentId
  /**
   * Set when a bot's conversation went on in a fresh session (see
   * AgentManager.renewIfFull), until a message has told it so.
   */
  renewed?: boolean
  /** ACP session id, set once the first prompt has been sent. */
  sessionId?: string
  /**
   * The user's instructions from Settings that the chat's ACP session was
   * created with as its system prompt, sent again whenever the session is
   * loaded so it keeps them. Unset when the session has none.
   */
  instructions?: string
  /** Selected values for the agent's session options, keyed by option id (model, mode, ...). */
  settings: Record<string, string>
  running: boolean
  /** True while a permission request in this chat waits for the user. */
  waiting?: boolean
  /**
   * While a turn runs, its newest call that has not ended, in the chat view's
   * words ("Running npm test"); unset between calls and once the turn ends.
   * A bot shows it as what it is doing (see main/activity.ts).
   */
  activity?: string
  /** Set when the chat's last turn failed, until another turn ends; a bot looks worried. */
  lastTurnFailed?: boolean
  /** The user's messages sent while the chat works, waiting to join its turn or follow it. */
  waitingMessages?: WaitingMessage[]
  /**
   * What the chat has going in the background, each of which wakes it when
   * it ends or goes off (see chats-mcp.ts), so a chat between turns is not
   * done. Only for this launch: quitting stops them.
   */
  background?: ChatBackground
  /** The first line of the chat's last message, shown under its title in the sidebar. */
  preview?: string
  /** What the user typed in the composer and has not sent yet. */
  draft?: string
  /** Approve every permission request automatically (allow once). */
  bypassPermissions?: boolean
  /** Refuse any tool request that touches a path outside the project folder. */
  projectOnly?: boolean
  /**
   * Claude Code chats: run in Claude Code's auto mode, where its classifier
   * approves or blocks each action and anything it asks goes to the user.
   * Never with bypassPermissions. See autoModeOn.
   */
  autoMode?: boolean
  /** The chat's browser tabs, reopened when its browser comes back. */
  browserTabs?: SavedTabs
  /** Whether the browser panel is open in this chat; every chat starts closed at launch. */
  browserOpen?: boolean
  /**
   * Whether the code panel (source control and walkthroughs) is open in this
   * chat, in the browser's place: opening one closes the other. Closed at launch.
   */
  codeOpen?: boolean
  /**
   * The chat whose agent started this one with start_chat (chats-mcp.ts), or
   * null when the user did. Absent only in chats saved before it was recorded,
   * until the next launch looks it up.
   */
  startedBy?: string | null
  /**
   * How much of the model's context window the conversation fills, in tokens,
   * as the agent last reported it (ACP usage_update). Cleared when the chat
   * starts a new session, whose context is empty.
   */
  context?: { used: number; size: number }
  createdAt: number
  updatedAt: number
}

/**
 * Whether the user keeps the chat in front of them in the sidebar, by status:
 * until they settle it, and again once they chat in it after. Chats saved
 * before activeAt was recorded count from their last update.
 */
export function inFront(chat: Pick<Chat, 'activeAt' | 'settledAt' | 'updatedAt'>): boolean {
  const active = chat.activeAt ?? chat.updatedAt
  return chat.settledAt === undefined || chat.settledAt < active
}

/** A chat's permission mode: set together, so it never applies half-changed. */
export type ChatPermissions = Pick<Chat, 'bypassPermissions' | 'projectOnly' | 'autoMode'>

/** Whether the chat runs in Claude Code's auto mode: only Claude Code has it. */
export function autoModeOn(chat: Pick<Chat, 'agent' | 'autoMode'>): boolean {
  return chat.agent === 'claude' && chat.autoMode === true
}

/** A chat's commands running with run_in_background, and its timer (see set_timer). */
export interface ChatBackground {
  /** Oldest first; `started` in ms since the epoch. */
  commands: { pid: number; command: string; started: number }[]
  /** `at`: when it goes off, in ms since the epoch. */
  timer?: { note: string; at: number }
}

/**
 * What a chat between turns waits to be woken by, for the header, the
 * sidebar and Telegram's list of chats: "Waiting on 1 command and a timer".
 * `chats` counts the chats it started that are working. Undefined when it
 * waits on nothing.
 */
export function waitingOn(chat: Chat, chats: number): string | undefined {
  const commands = chat.background?.commands.length ?? 0
  const parts = [
    ...(commands > 0 ? [commands === 1 ? '1 command' : `${commands} commands`] : []),
    ...(chats > 0 ? [chats === 1 ? '1 chat' : `${chats} chats`] : []),
    ...(chat.background?.timer ? ['a timer'] : [])
  ]
  if (parts.length === 0) return undefined
  const last = parts.pop()
  return `Waiting on ${parts.length > 0 ? `${parts.join(', ')} and ${last}` : last}`
}

/**
 * The chats each chat started (see Chat.startedBy), in the order it started
 * them. A chat whose starter was deleted is listed on its own again.
 */
export function startedChats(chats: Chat[]): Map<string, Chat[]> {
  const ids = new Set(chats.map((c) => c.id))
  const started = new Map<string, Chat[]>()
  for (const chat of [...chats].sort((a, b) => a.createdAt - b.createdAt)) {
    if (chat.startedBy && ids.has(chat.startedBy)) {
      const list = started.get(chat.startedBy)
      if (list) list.push(chat)
      else started.set(chat.startedBy, [chat])
    }
  }
  return started
}

/**
 * Control from Telegram (main/telegram): 'off' without a bot token; 'pairing'
 * until the user sends the bot `/start <code>` (the pairing link does);
 * 'ready' once paired; 'error' when the bot cannot be used, with why. In the
 * other states `error` is a passing trouble, such as Telegram out of reach
 * while it retries. `bot` is the bot's username, once known.
 */
export interface TelegramStatus {
  state: 'off' | 'pairing' | 'ready' | 'error'
  bot?: string
  code?: string
  /** The chat messages to the bot go to, while one is linked. */
  linkedChatId?: string
  linkedTitle?: string
  error?: string
}

/** A picture of the Mac's main display while it is shared, and when sharing ends. */
export interface MacPreview {
  jpeg: string
  until: number
}

/**
 * The remote link (main/remote): Barebone in a browser, through a tunnel:
 * zrok, or on a server a Cloudflare tunnel. `ready` says whether the tunnel
 * is set up (zrok joined to an account); `link` how it is doing while it is
 * on. Devices are paired by a QR code and listed newest first.
 */
export interface RemoteStatus {
  /** Only the Mac sees the grant. It is never stored on disk. */
  mac?: { device?: string; active: boolean }
  tunnel: 'zrok' | 'cloudflare'
  ready: boolean
  on: boolean
  link: 'off' | 'starting' | 'online' | 'error'
  url?: string
  error?: string
  sessions: RemoteSession[]
  /** Paired devices may see and use this Mac's browser tabs. */
  browser: boolean
}

export interface RemoteSession {
  id: string
  /** The browser and system, from its User-Agent: "iPhone · Safari". */
  device: string
  createdAt: number
  lastSeenAt: number
}

/** A one-time link that pairs a device, shown as a QR code until it is used or expires. */
export interface RemotePairing {
  url: string
  expiresAt: number
}

/** A file or image attached to a message: a path on disk, or pasted image data. */
export interface Attachment {
  name: string
  path?: string
  mimeType?: string
  /** Base64 contents, for pasted images that have no file. */
  data?: string
}

/** The scheme the window loads chat images with (see main/images.ts). */
export const IMAGE_SCHEME = 'chat-image'

/** Where the remote link's server serves chat images (main/remote/server.ts). */
export const REMOTE_IMAGES = '/images'

/**
 * Where the window loads one of a chat's saved images from: the app's own
 * scheme, or the remote link's server in a browser.
 */
export function imageUrl(chatId: string, file: string, remote = false): string {
  return remote ? `${REMOTE_IMAGES}/${chatId}/${file}` : `${IMAGE_SCHEME}://${chatId}/${file}`
}

/** The scheme the window loads a bot's dashboard and its files with (see main/bots.ts). */
export const BOT_SCHEME = 'bot'

/** What changed in a bot's folder: its dashboard's page, else its records in data/, else something else. */
export type BotChange = 'page' | 'records' | 'other'

/** Where the remote link's server serves bots' dashboards, under a key per page (main/remote/server.ts). */
export const REMOTE_BOTS = '/bot'

export type Theme = 'system' | 'light' | 'dark'

/**
 * The user's own look for Barebone (main/look.ts), as the window and the
 * remote link's pages draw it: a stylesheet put after the app's own.
 */
export interface Look {
  /** look.css; empty when there is none or the user turned the custom look off. */
  css: string
  /** look.json hides the Mac window's buttons, so the page leaves no room for them. */
  hideWindowButtons: boolean
  /** Whether look.css or look.json is there, so there is a look to turn off or reset. */
  files: boolean
  /** False while the user has it turned off (Settings, or View → Custom Look). */
  on: boolean
}

/** The longest name a Barebone takes (AppState.name); a Home Screen label shows far fewer. */
export const NAME_MAX = 40

/** What this Barebone is called: the user's name for it, or "Barebone". */
export function appName(state: Pick<AppState, 'name'>): string {
  return state.name ?? 'Barebone'
}

export interface AppState {
  /** At least one; projects made before profiles are in DEFAULT_PROFILE. */
  profiles: Profile[]
  projects: Project[]
  chats: Chat[]
  /**
   * What the user calls this Barebone, to tell several apart: on the remote link
   * the page's title and the Home Screen app's name (Settings → Name).
   * "Barebone" when missing.
   */
  name?: string
  /** Appearance; 'system' follows macOS. Missing in state saved by older versions. */
  theme?: Theme
  /** The user's own instructions, given to every agent's new chats (see Chat.instructions). */
  instructions?: string
  /** Whether agents get the browser tools that draw on pages, and the browser-tutorial skill. Off when missing. */
  annotations?: boolean
  /** Whether agents get the browser tools that record a tab as a video. Off when missing. */
  recording?: boolean
  /** Whether agents get the walkthrough tool, which walks the user through code in the code panel. Off when missing. */
  codeTours?: boolean
  /** False when the user turned off speech: the speak tool, which says a message out loud (main/speech). On when missing. */
  speech?: boolean
  /** Voice models the user turned off; a downloaded one stays on this Mac. */
  voicesOff?: VoiceModelId[]
  /** The voice model that speaks Arabic, and the one for every other language; Supertonic when missing. */
  voiceFor?: { arabic?: VoiceModelId; other?: VoiceModelId }
  /** Whether chats speak with Supertonic, which starts at once; videos keep voiceFor's voice. Off when missing. */
  supertonicInChats?: boolean
  /** How VoxCPM2's voice sounds, as it was made from; a default voice when missing. */
  voiceDescription?: string
  /** Whether agents make music (main/speech): make_music for videos, and speak's music. Off when missing. */
  music?: boolean
  /** Whether agents get the device tools, for mobile apps (main/devices.ts). Off when missing. */
  mobile?: boolean
  /** The size chats' browser pages are laid out at, picked in the panel's toolbar; 'panel' (filling it) when missing. */
  browserSize?: BrowserSize
  /**
   * Set once the chats that settled by themselves, a day after the user last
   * chatted in them, were marked settled: since then only the user settles chats.
   */
  settledByUser?: boolean
  /** True when the user turned their custom look off (View → Custom Look); on when missing. */
  customLookOff?: boolean
  /** The prompts above the composer, a click sends one; the defaults when missing (main/store). */
  prompts?: Prompt[]
}

/** A prompt kept above the composer, to send again with a click. */
export interface Prompt {
  id: string
  /** What its button says. */
  name: string
  text: string
}

/** Before a profile's id, the key of its user's own browser (chats' keys are their ids, UUIDs). */
const OWN_BROWSER_PREFIX = 'browser:'

/**
 * The user's own browser in a profile, Browser in the sidebar: tabs of its own,
 * kept by the built-in browser (main/browser.ts) under this key, where each
 * chat's are kept under the chat's id. Each profile has one, with the same
 * logins as that profile's chats.
 */
export function ownBrowser(profileId: string): string {
  return `${OWN_BROWSER_PREFIX}${profileId}`
}

/** The profile of a user's own browser, by its key; undefined for a chat's browser. */
export function ownBrowserProfile(key: string): string | undefined {
  return key.startsWith(OWN_BROWSER_PREFIX) ? key.slice(OWN_BROWSER_PREFIX.length) : undefined
}

export type DevicePlatform = 'ios' | 'android'

/** An iOS simulator, an Android emulator or a plugged-in Android phone (main/devices.ts). */
export interface MobileDevice {
  /** The simulator's UDID, the Android device's adb serial, or an emulator's AVD name while it is off. */
  id: string
  platform: DevicePlatform
  name: string
  /** Like "iOS 26.5" or "Android 16"; empty while not known. */
  os: string
  booted: boolean
  /** A real phone, not a simulator or emulator. */
  physical?: boolean
}

export type DeviceButton = 'home' | 'back' | 'app-switch' | 'lock' | 'volume-up' | 'volume-down'

/** A command-line tool the device tools use, and whether it is on this Mac. */
export interface MobileToolCheck {
  name: string
  found: boolean
  /** What it is needed for. */
  use: string
  /** How to get it, when it is missing. */
  install: string
}

/** Something the app downloads when the user asks (main/downloads.ts): on this Mac or not, and its download. */
export type DownloadStatus =
  | { state: 'missing'; total: number }
  | { state: 'downloading'; received: number; total: number }
  | { state: 'ready'; total: number }
  | { state: 'failed'; message: string; total: number }

/** The voice models agents speak with (main/speech). */
export const VOICE_MODELS = ['supertonic', 'voxcpm2'] as const
export type VoiceModelId = (typeof VOICE_MODELS)[number]

/** What can be downloaded: the voice models, the music model, and ffmpeg for videos' thumbnails. */
export type DownloadId = VoiceModelId | 'music' | 'ffmpeg'
export type Downloads = Record<DownloadId, DownloadStatus>

/** A piece of a spoken message, as the window plays it. */
export interface SpokenAudio {
  /** The message it belongs to; a message comes in pieces of whole sentences. */
  id: string
  /** The chat that spoke; none for the sample played from Settings. */
  chatId?: string
  text: string
  samples: Float32Array
  sampleRate: number
  /** The message's last piece. */
  last: boolean
  /**
   * Music played with the message: before its words, as a piece of its own, or
   * under them, starting first and quieter once the voice talks.
   */
  music?: 'before' | 'under'
}

/** What to stop playing: one message, what one chat said, or everything when empty. */
export interface SpeechStop {
  id?: string
  chatId?: string
}

/** A video of a browser tab the window is asked to record (main/recording.ts). */
export interface RecordingRequest {
  id: string
  /** The chat recording it: its voice is the video's sound. */
  chatId: string
  /** The tab's media source id, for getUserMedia; valid for 10 seconds. */
  sourceId: string
  /** The tab's size in points; the video keeps it to the end. */
  width: number
  height: number
  /** An audio file's bytes, played on a loop under the voice for the whole video. */
  music?: Uint8Array
}

/** A session option exposed by the agent (model, mode, reasoning effort, ...). */
export interface AgentOption {
  id: string
  name: string
  description?: string
  /** An on/off option, whose values are 'true' and 'false'; a list to pick from otherwise. */
  type?: 'boolean'
  category: string
  currentValue: string
  values: { value: string; name: string; description?: string }[]
}

/** A slash command the agent advertises (ACP available_commands_update). */
export interface AgentCommand {
  name: string
  description: string
}

export interface OpenChatResult {
  options: AgentOption[]
  commands: AgentCommand[]
  error?: string
}

/**
 * The options a model is picked from. Agents report them in the "model" category:
 * the model list last, and before it the option the list depends on, if any
 * (cline's provider).
 */
export function modelOptions(options: AgentOption[]): {
  model?: AgentOption
  source?: AgentOption
} {
  const listed = options.filter((o) => o.category === 'model')
  return { model: listed.at(-1), source: listed.length > 1 ? listed.at(-2) : undefined }
}

/** One list of models an agent offers: all of them, or those of one of its providers. */
export interface ModelSource {
  /** The source option's value this list comes with (cline's provider); unset when there is one list. */
  setting?: { optionId: string; value: string; name: string }
  /** The model option, as the agent reports it with that setting. */
  option: AgentOption
  /** Why the list is empty, when it could not be read. */
  error?: string
}

/** The models an agent offers, for picking one before a chat uses that agent. */
export interface AgentModels {
  sources: ModelSource[]
  error?: string
}

export interface AgentStatus {
  agent: AgentId
  available: boolean
  version?: string
  error?: string
}

/** One usage window of a plan: how much of it is used, and when it starts over. */
export interface LimitWindow {
  /** "5-hour", "Weekly", "Weekly Opus". */
  name: string
  /** 0 to 100. */
  usedPercent: number
  /** When the window starts over, in ms since the epoch. */
  resetsAt?: number
}

/**
 * What the account a chat runs on has used and has left, as its provider
 * reports it (main/limits.ts): a subscription's usage windows, a balance, or both.
 */
export interface UsageLimits {
  /** Whose limits these are: "Claude Max", "ChatGPT Pro", "OpenRouter key". */
  account: string
  windows: LimitWindow[]
  /** What is left to spend, worded for display: "$4.20 left", "61,799 credits". */
  balance?: string
}

/**
 * Who sent a message the user did not write (see chats-mcp.ts): another
 * chat's agent, with the title it had then (saved before senders had a kind,
 * so the kind may be missing); a command the chat ran in the background,
 * reporting that it ended; the timer the chat set; the app, reporting that
 * a chat this one started ended its turn without reporting back; or the agent
 * itself, which went on working between turns (Claude Code does when work it
 * left running in the background ends); or one of a bot's routines.
 */
export type ChatSender =
  | { kind?: 'chat'; chatId: string; title: string }
  | { kind: 'command'; command: string }
  | { kind: 'timer'; note: string }
  | { kind: 'routine'; note: string }
  | { kind: 'ended'; chatId: string; title: string }
  | { kind: 'self'; agent: AgentId }
  /** The user answered an approval card after its ask_approval call had ended. */
  | { kind: 'approval'; question: string }

/** The chat a message came from, when another chat sent it. */
export function senderChat(from: ChatSender | undefined): string | undefined {
  return from && (from.kind === undefined || from.kind === 'chat') ? from.chatId : undefined
}

/** Items of a chat that follow each other, up to its end or to the ones shown already. */
export interface ChatPart {
  items: ChatItem[]
  /** Whether the chat has more before them. */
  earlier: boolean
}

/** A file an edit changed, and how many lines it added and removed. */
export interface ToolChange {
  path: string
  added: number
  removed: number
}

/** 'interrupted': the turn ended before the agent finished the call. */
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'interrupted'

export type ChatItem =
  | {
      kind: 'user'
      id: string
      text: string
      /**
       * Names of files and images sent with the message, and for images the
       * copy the chat saved to show them (see main/images.ts).
       */
      attachments?: { name: string; image: boolean; file?: string }[]
      /** When it was sent, in ms since the epoch. */
      sentAt?: number
      /** How long the agent worked on it, once its turn has ended. */
      workedMs?: number
      /** Sent by another chat's agent or a background command (see chats-mcp.ts), not by the user. */
      from?: ChatSender
      /** The user sent it while the agent worked, and it steered that work. */
      steered?: boolean
    }
  | {
      kind: 'text'
      id: string
      text: string
      /** Images the agent sent after the text, as saved by the chat (see main/images.ts). */
      images?: string[]
    }
  | { kind: 'thought'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      title: string
      /** An ACP tool kind, or 'agent' for a subagent the app's own agent started. */
      toolKind?: string
      status: ToolStatus
      input?: string
      output?: string
      /** Images in the output, such as a screenshot, as saved by the chat (see main/images.ts). */
      images?: string[]
      /** The subagent call this call was made in, for calls shown under their subagent. */
      parentId?: string
      /** A subagent that can be stopped on its own while it works (Claude Code's). */
      cancellable?: boolean
      /**
       * Set by the remote link (shared/chat-page.ts) on a call whose title, arguments
       * or output were shortened: the whole call is asked for once it is opened.
       */
      cut?: boolean
      /** With `cut`, the files an edit changed, whose diffs are left out. */
      changes?: ToolChange[]
    }
  | { kind: 'plan'; id: string; entries: { content: string; status: string }[] }
  | {
      kind: 'permission'
      id: string
      title: string
      options: { optionId: string; name: string; kind: string }[]
      /** optionId chosen, or 'cancelled'. Undefined while waiting on the user. */
      resolved?: string
      /** Approved by bypass-permissions mode rather than by the user. */
      auto?: boolean
      /** Project-only mode: the path outside the project this request touches. */
      outside?: string
      /**
       * Set when the app asks the user something other than whether a tool may
       * run (signing in to an MCP server): shown in place of "Allow …?".
       */
      question?: string
    }
  | {
      /**
       * The agent asks the user to fill in a form (ACP elicitation), such as
       * Claude Code's AskUserQuestion; or, with `url`, to open a page, such as
       * an MCP server's sign-in.
       */
      kind: 'form'
      id: string
      message: string
      fields: FormField[]
      url?: string
      /**
       * What the user is asked to approve before it goes out (ask_approval),
       * as Markdown, such as a draft letter. A form with it is an approval
       * card, with APPROVAL_FIELDS.
       */
      details?: string
      /** Undefined while waiting on the user. */
      resolved?: 'accepted' | 'declined' | 'cancelled'
      /** What the user answered, field title and answer, to show afterwards. */
      answers?: { title: string; answer: string }[]
    }
  | { kind: 'error'; id: string; text: string }
  /** Something the app tells the user about the chat, such as a finished compaction. */
  | { kind: 'notice'; id: string; text: string }

/**
 * A field of a form an agent asks the user to fill in, read from the ACP
 * elicitation schema: a pick of one option, of several, free text, a number
 * or a yes/no.
 */
export type FormField = {
  key: string
  title: string
  description?: string
  required: boolean
} & (
  | {
      type: 'choice' | 'choices'
      options: { value: string; title: string; description?: string }[]
      default?: string[]
    }
  | { type: 'text'; default?: string }
  | { type: 'number' | 'integer'; default?: number }
  | { type: 'boolean'; default?: boolean }
)

/**
 * The fields of an approval card (ask_approval): Send, Change or Skip, and
 * what to change. The chat shows the picks as buttons; Telegram as a form.
 */
export const APPROVAL_FIELDS: FormField[] = [
  {
    key: 'decision',
    title: 'Answer',
    required: true,
    type: 'choice',
    options: [
      { value: 'send', title: 'Send' },
      { value: 'change', title: 'Change' },
      { value: 'skip', title: 'Skip' }
    ]
  },
  { key: 'change', title: 'What to change', required: false, type: 'text' }
]

/** A form's answers, by field key, as the agent reads them. */
export type FormAnswers = Record<string, string | number | boolean | string[]>

/** A form's starting answers: its defaults. */
export function formDefaults(fields: FormField[]): FormAnswers {
  const answers: FormAnswers = {}
  for (const field of fields) {
    if (field.type === 'choice' && field.default?.[0]) answers[field.key] = field.default[0]
    else if (field.type === 'choices' && field.default?.length) answers[field.key] = field.default
    else if (field.type !== 'choice' && field.type !== 'choices' && field.default !== undefined)
      answers[field.key] = field.default
  }
  return answers
}

/**
 * A subtitle next to the agent orb: something the agent said or thought, a
 * tool call (`verb` and what it acted on, `live` while it runs), a question
 * waiting for the user, or an error.
 */
export interface OrbLine {
  id: string
  kind: 'say' | 'thought' | 'call' | 'ask' | 'error'
  text: string
  verb?: string
  live?: boolean
}

/** What the agent orb shows for the selected chat while the chat is folded away. */
export interface OrbState {
  chatId: string
  status: 'working' | 'waiting' | 'idle'
  lines: OrbLine[]
  /** The user is dictating (push to talk), or what they said is being written out. */
  voice?: 'recording' | 'transcribing'
  /** The agent is speaking (the speak tool). */
  speaking?: boolean
}

/** The corner of the browser page the agent orb sits in. */
export type OrbCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right'

/** A chat's browser tabs as saved between launches: their pages and which one was active. */
export interface SavedTabs {
  urls: string[]
  active: number
}

export interface BrowserTab {
  /** Short id agents use: t1, t2, ... */
  id: string
  title: string
  url: string
  loading: boolean
  /** The page's icon, as the page declares it. */
  favicon?: string
  /** The tab the agent is working in: it acted on it last, in a turn still running. */
  controlled: boolean
}

/** The selected chat's browser: its tabs, and the active tab's page. */
export interface BrowserState {
  tabs: BrowserTab[]
  activeTab?: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /**
   * The size the user picked for the chat's pages; none in the user's own
   * browser (Browser in the sidebar), whose pages always fill it.
   */
  size?: BrowserSize
  /**
   * The size an agent set the shown tab's page to (set_viewport), and the
   * fraction of it the panel shows it at (1 when it fits). None while the page
   * has the user's size.
   */
  viewport?: PageViewport & {
    scale: number
    /** The device of the remote link that laid the page out at its own size, if one did. */
    by?: string
  }
}

/**
 * A chat's browser as a device of the remote link shows it
 * (main/remote/browser.ts): its tabs, and what the page in it waits on.
 */
export interface RemoteBrowserView extends BrowserState {
  chatId: string
  /** The page is no web page (a file on the Mac, say), which the link does not show. */
  local?: boolean
  /** Barebone's window is minimized on the Mac, which draws nothing until it is restored. */
  minimized?: boolean
  /** An alert() or confirm() the page waits on. */
  dialog?: {
    type: 'alert' | 'confirm'
    message: string
    site: string
    /** False for one only the Mac can answer (Electron shows it there itself). */
    answerable: boolean
  }
}

/** A page laid out at a set size, in CSS pixels, as on a phone (mobile) or another screen. */
export interface PageViewport {
  width: number
  height: number
  /** A phone: touch screen, phone user agent, and the page's own viewport tag. */
  mobile: boolean
}

/**
 * The size the user lays chats' browser pages out at: a laptop's screen, a
 * phone's, or the panel's own. A fixed size keeps screenshots the same shape
 * for agents however the panel is dragged; the panel shows it scaled to fit.
 */
export type BrowserSize = 'desktop' | 'phone' | 'panel'

export const BROWSER_SIZES: Record<BrowserSize, PageViewport | undefined> = {
  desktop: { width: 1280, height: 800, mobile: false },
  phone: { width: 390, height: 844, mobile: true },
  panel: undefined
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** 'builtin' skills come with the app and cannot be changed. */
export type SkillScope = 'project' | 'global' | 'builtin'

export interface Skill {
  name: string
  description: string
  /** Absolute path to SKILL.md. */
  path: string
  scope: SkillScope
  /** Agents that discover this skill from its location. */
  agents: AgentId[]
}

/** How a file changed, as git reports it (main/git.ts). */
export type GitChangeKind =
  'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted'

/** A changed file; paths are relative to the repository's top folder. */
export interface GitChange {
  path: string
  /** Where a renamed or copied file came from. */
  oldPath?: string
  kind: GitChangeKind
}

/** A merge request on GitLab, or a pull request on GitHub, for a branch. */
export interface CodeReview {
  kind: 'mr' | 'pr'
  /** Its number: !12 on GitLab, #12 on GitHub. */
  number: number
  title: string
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
}

/**
 * A git checkout a chat works in (main/workspaces.ts): its project's, or one
 * its tool calls went to, such as a worktree the agent made for a branch.
 */
export interface ChatWorkspace {
  root: string
  /** The branch checked out; none while HEAD is detached. */
  branch?: string
  /** The commit checked out, short. */
  head?: string
  /** The main checkout of the repository, when this is a linked worktree. */
  worktreeOf?: string
  /** Files changed, staged or not. */
  changes: number
  ahead: number
  behind: number
  upstream?: string
  review?: CodeReview
  /** The chat's latest tool call worked here. */
  current: boolean
}

/** A project's repository, as the code panel's source control shows it. */
export type GitStatus =
  | { repo: false }
  | {
      repo: true
      /** The repository's top folder, absolute; the project may be a folder inside it. */
      root: string
      /** The checked-out branch; none when HEAD is detached. */
      branch?: string
      /** The commit checked out, abbreviated; none before the first commit. */
      head?: string
      /** The branch it tracks, as origin/main; none when it tracks none. */
      upstream?: string
      /** Commits the branch has that its upstream lacks, and the other way round. */
      ahead: number
      behind: number
      /** Files with merge conflicts to resolve. */
      conflicts: GitChange[]
      staged: GitChange[]
      /** Changes in the working tree that are not staged, untracked files among them. */
      unstaged: GitChange[]
    }

export interface GitBranch {
  /** As git names it: main, or origin/main for a remote one. */
  name: string
  remote: boolean
  current: boolean
}

/** A branch or tag on a commit, as the code panel's graph labels it. */
export interface GitRef {
  /** As git names it in full: refs/heads/main, refs/remotes/origin/main, refs/tags/v1. */
  id: string
  /** As shown: main, origin/main, v1. */
  name: string
  kind: 'branch' | 'remote' | 'tag'
}

/** A commit in the code panel's graph. */
export interface GitCommit {
  hash: string
  /** The first parent is the one the commit was made on; a merge has more. */
  parents: string[]
  author: string
  /** When it was committed, in ms since the epoch. */
  date: number
  /** The whole message; its first line is the subject. */
  message: string
  refs: GitRef[]
}

/** The commits the graph shows: HEAD's and its upstream's, newest first. */
export interface GitLog {
  commits: GitCommit[]
  /** The commit checked out. */
  head?: string
  /** The checked-out branch and the branch it tracks, in full, as GitRef ids. */
  branch?: string
  upstream?: string
  /** More commits are left past the last one. */
  more: boolean
}

/** A line of a diff: its number in the old file, the new file, or both. */
export interface DiffLine {
  type: 'context' | 'add' | 'del'
  old?: number
  new?: number
  /** A deleted line: the new file's line it stands before, which it counts as in a spotlight. */
  before?: number
}

/** A run of changed lines with the unchanged lines around them. */
export interface DiffHunk {
  /** The lines before it that the diff leaves out. */
  skipped: number
  lines: DiffLine[]
}

/** What the code panel shows: a file, or a file's changes. Paths are absolute. */
export type CodeDoc =
  | {
      kind: 'file'
      path: string
      text: string
      /** The file is not text, so there are no lines to show. */
      binary?: boolean
    }
  | {
      kind: 'diff'
      path: string
      /** The file before and after; a diff line's text is the line of that number in one of them. */
      old: string
      new: string
      hunks: DiffHunk[]
      /** Git found binary contents, so there are no lines to show. */
      binary: boolean
    }

/**
 * An agent's code walkthrough (main/walkthrough.ts): a route through the code,
 * one stop after another, played in the code panel with the voice. The code
 * it passes through shows as cards, one per stretch of a file, linked where
 * the code goes from one stop to the next.
 */
export interface Walkthrough {
  /** Grows with each walkthrough, so the panel can tell a new one. */
  id: number
  title: string
  files: WalkFile[]
  cards: WalkCard[]
  stops: WalkStop[]
}

/** A file the walk passes through, or its changes; a card's lines are lines of it. */
export interface WalkFile {
  /** Absolute. */
  path: string
  /** As the user knows it: relative to the project when it is in it. */
  name: string
  text: string
  /** With changes: the file before them, the text of deleted lines. */
  old?: string
  changes?: 'unstaged' | 'staged'
}

/** A stretch of a file the walk passes through, shown as one card. */
export interface WalkCard {
  file: number
  /** The new file's lines it shows, inclusive. */
  from: number
  to: number
  /** Its lines in order; with changes, deleted ones among them, before the line they stood before. */
  rows: DiffLine[]
}

export interface WalkStop {
  card: number
  /** For the route: the function or part it is at, like "checkout()". */
  name: string
  /** The lines it is about, in the card's file. */
  from: number
  to: number
  /** One short sentence: what the voice says, and the subtitle shows. */
  say: string
  /** Short tags at the end of lines. */
  notes: WalkNote[]
  /** Where the code goes from here to the next stop. */
  link?: WalkLink
}

export interface WalkNote {
  line: number
  text: string
}

/** How one stop leads to the next: drawn from a line of this stop to a line of the next. */
export interface WalkLink {
  line: number
  /** The code on that line it goes through, like "total(items)", marked. */
  text?: string
  /** Like "calls total()" or "returns net". */
  label: string
  /** Back to code shown before, as a return: drawn dashed. */
  back: boolean
  /** The line it arrives at, in the next stop's file. */
  to: number
}

/** Where a walkthrough is: the stop it shows, and whether it plays on by itself. */
export interface WalkAt {
  index: number
  playing: boolean
}

export type WalkControl = 'play' | 'pause' | 'next' | 'prev' | 'goto'
