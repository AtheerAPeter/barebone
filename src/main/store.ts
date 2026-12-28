import { app, dialog, type BrowserWindow } from 'electron'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_PROFILE,
  NAME_MAX,
  senderChat,
  type AppState,
  type BrowserSize,
  type Chat,
  type ChatItem,
  type ChatPermissions,
  type Profile,
  type Project,
  type Prompt,
  type SavedTabs,
  type Theme
} from '../shared/types'
import { cleanStoredOutput } from './tool-output'
import { chatPreview } from './preview'
import { removeChatImages } from './images'
import { addPrompt, historyPrompt, PROMPT_HISTORY_LIMIT } from '../shared/prompt-history'

const dataDir = join(app.getPath('userData'), 'data')
const chatsDir = join(dataDir, 'chats')
const statePath = join(dataDir, 'state.json')

/** Maximum number of chat transcripts kept resident in main-process memory. */
const MAX_CACHED_CHATS = 30
/** Maximum number of chat files read concurrently when building prompt history. */
const HISTORY_READ_CONCURRENCY = 8

/** A file's JSON, or `damaged` when it exists but cannot be parsed. */
type Read<T> = { value: T } | { damaged: string }

function readJson<T>(path: string, fallback: T): Read<T> {
  if (!existsSync(path)) return { value: fallback }
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) as T }
  } catch (error) {
    return { damaged: (error as Error).message }
  }
}

async function readJsonAsync<T>(path: string, fallback: T): Promise<Read<T>> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { value: fallback }
    return { damaged: (error as Error).message }
  }
  try {
    return { value: JSON.parse(raw) as T }
  } catch (error) {
    return { damaged: (error as Error).message }
  }
}

/**
 * Move a file that cannot be read out of the way, next to where it was, so it
 * is not overwritten and can still be recovered by hand. Returns where it went.
 */
function keepDamaged(path: string, reason: string): string {
  const kept = `${path}.damaged-${Date.now()}`
  renameSync(path, kept)
  console.error(`${path} could not be read (${reason}); it was moved to ${kept}.`)
  return kept
}

/**
 * Per-path generation counter and serialized write queue so scheduled async
 * writes never race on temp files and a final sync flush on quit always wins.
 */
const writeGen = new Map<string, number>()
const writeQueue = new Map<string, Promise<void>>()
const inflightPaths = new Set<string>()
let tmpSeq = 0

function nextGen(path: string): number {
  const gen = (writeGen.get(path) ?? 0) + 1
  writeGen.set(path, gen)
  return gen
}

/**
 * Synchronous atomic write: used during startup migration and before-quit.
 */
function writeJsonSync(path: string, value: unknown): void {
  nextGen(path)
  const tmp = `${path}.tmp.sync`
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, JSON.stringify(value))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

/**
 * Asynchronous atomic write serialized per path so streaming saves never block
 * the Electron main thread with synchronous fsyncs. The parts are written one
 * after another.
 */
function enqueueWriteAsync(path: string, parts: (string | Buffer)[]): void {
  const gen = nextGen(path)
  inflightPaths.add(path)
  const prev = writeQueue.get(path) ?? Promise.resolve()
  const run = prev
    .catch(() => undefined)
    .then(async () => {
      if (writeGen.get(path) !== gen) return
      const tmp = `${path}.tmp.${++tmpSeq}`
      let fh: Awaited<ReturnType<typeof open>> | undefined
      try {
        fh = await open(tmp, 'w')
        for (const part of parts) await fh.writeFile(part)
        await fh.sync()
      } finally {
        await fh?.close().catch(() => undefined)
      }
      if (writeGen.get(path) !== gen) {
        await rm(tmp, { force: true }).catch(() => undefined)
        return
      }
      await rename(tmp, path)
    })
    .catch((error) => {
      console.error(`Could not save ${path}:`, error)
    })
    .finally(() => {
      if (writeQueue.get(path) === run) {
        writeQueue.delete(path)
        inflightPaths.delete(path)
      }
    })
  writeQueue.set(path, run)
}

/** Where a damaged state file was moved at launch, for telling the user once the window is up. */
let damagedState: string | undefined
let cachedState: AppState | undefined

/**
 * Initialize and return the saved app state lazily on first access, so a
 * second instance that exits immediately on single-instance lock never touches
 * state.json or cleans up empty chats.
 */
function ensureState(): AppState {
  if (cachedState) return cachedState
  mkdirSync(chatsDir, { recursive: true })
  const loaded = loadState()
  for (const chat of loaded.chats) {
    // Nothing can be running or waiting right after launch.
    chat.running = false
    chat.waiting = false
    delete chat.activity
    delete chat.waitingMessages
    delete chat.background
    // The browser and code panels start closed; an agent or the header buttons open them.
    chat.browserOpen = false
    chat.codeOpen = false
    // Chats from before sidebar previews, or before the chat that started a chat was recorded,
    // get them once from their messages; they are saved from then on.
    if (chat.preview === undefined || chat.startedBy === undefined) {
      const read = readJson<ChatItem[]>(join(chatsDir, `${chat.id}.json`), [])
      const items = 'value' in read ? read.value : []
      chat.preview ??= chatPreview(items)
      // Only a chat's first message can come from the chat that started it (see startChat).
      const first = items.find((i) => i.kind === 'user')
      chat.startedBy ??= (first?.kind === 'user' && senderChat(first.from)) || null
    }
    // Before tabs, a chat's browser kept one page.
    const legacy = chat as Chat & { browserUrl?: string }
    if (legacy.browserUrl) {
      chat.browserTabs ??= { urls: [legacy.browserUrl], active: 0 }
      delete legacy.browserUrl
    }
  }

  let migrated = false
  // A chat left without a message or a draft is of no use; those left from earlier launches go.
  const emptyChats = loaded.chats.filter((chat) => {
    if (chat.preview || chat.draft) return false
    const read = readJson<ChatItem[]>(join(chatsDir, `${chat.id}.json`), [])
    return 'value' in read && read.value.length === 0
  })
  if (emptyChats.length > 0) {
    const emptySet = new Set(emptyChats)
    loaded.chats = loaded.chats.filter((c) => !emptySet.has(c))
    for (const chat of emptyChats) rmSync(join(chatsDir, `${chat.id}.json`), { force: true })
    migrated = true
  }

  // The prompts in the composer start with Resume. Seeded once: deleting it leaves the list empty.
  loaded.prompts ??= [{ id: 'resume', name: 'Resume', text: 'Continue where you left off.' }]

  if (migrated) writeJsonSync(statePath, loaded)
  cachedState = loaded
  return loaded
}

/** The saved state; without it the app would not start, so a damaged file is set aside. */
function loadState(): AppState {
  const read = readJson<Partial<AppState>>(statePath, {})
  if ('value' in read) return withProfiles(read.value)
  damagedState = keepDamaged(statePath, read.damaged)
  return withProfiles({})
}

/**
 * The state with its profiles. State saved before profiles has none: its
 * projects, and the tabs of the user's own browser, go in the default profile,
 * whose browser keeps the logins from then (see partitionFor in browser.ts).
 */
function withProfiles(
  saved: Partial<AppState> & { browserTabs?: SavedTabs; profileId?: string }
): AppState {
  const { browserTabs, ...rest } = saved
  // The profile every window showed, saved before each window picked its own.
  delete rest.profileId
  // Which of two voices spoke, saved while there were two (main/speech, RETIRED).
  for (const key of ['voicesOff', 'voiceFor', 'supertonicInChats', 'voiceDescription']) {
    delete (rest as Record<string, unknown>)[key]
  }
  const profiles: Profile[] = saved.profiles?.length
    ? saved.profiles
    : [{ id: DEFAULT_PROFILE, name: 'Default', createdAt: Date.now(), browserTabs }]
  const projects = (saved.projects ?? []).map((p) => ({
    ...p,
    profileId: p.profileId ?? DEFAULT_PROFILE
  }))
  return { ...rest, profiles, projects, chats: saved.chats ?? [] }
}

/** Say that the saved projects and chats could not be read, if so (see loadState). */
export function reportDamagedState(window: BrowserWindow): void {
  if (!damagedState) return
  void dialog.showMessageBox(window, {
    type: 'warning',
    message: 'Barebone could not read its saved projects and chats',
    detail: `The file was damaged, so the app started without them. The damaged file was kept at:\n\n${damagedState}\n\nEach chat's messages are stored separately and were not touched.`
  })
  damagedState = undefined
}

const messages = new Map<string, ChatItem[]>()
const loadingMessages = new Map<string, Promise<ChatItem[]>>()
/**
 * Each project's prompt history (see shared/prompt-history.ts), built on the
 * first ask and kept up to date as messages are sent. A pending build is kept
 * too, so asks during it share one read of the chats.
 */
const promptHistories = new Map<string, Promise<string[]>>()
let stateDirty = false
const dirtyChats = new Set<string>()
let flushTimer: NodeJS.Timeout | undefined

function scheduleFlush(): void {
  flushTimer ??= setTimeout(flushAsync, 500)
}

function markStateDirty(): void {
  stateDirty = true
  scheduleFlush()
}

function markChatDirty(chatId: string): void {
  dirtyChats.add(chatId)
  scheduleFlush()
}

function flushAsync(): void {
  flushTimer = undefined
  if (stateDirty && cachedState) {
    stateDirty = false
    enqueueWriteAsync(statePath, [JSON.stringify(cachedState)])
  }
  if (dirtyChats.size > 0) {
    const now = Date.now()
    const running = runningChats()
    for (const chatId of [...dirtyChats]) {
      if (running.has(chatId) && now < (nextSave.get(chatId) ?? 0)) continue
      dirtyChats.delete(chatId)
      const items = messages.get(chatId)
      if (!items) continue
      const parts = chatJson(chatId, items)
      enqueueWriteAsync(chatFile(chatId), parts)
      const size = parts.reduce((sum, part) => sum + part.length, 0)
      nextSave.set(chatId, now + Math.min(SAVE_PAUSE_MAX_MS, size / SAVE_BYTES_PER_MS))
    }
    if (dirtyChats.size > 0) scheduleFlush()
    evictColdMessages()
  }
}

/** Items to a part of a chat's file (chatJson). */
const PART_ITEMS = 100
/** A chat's file is written whole, so a long one is saved less often during a turn: this much of it a millisecond, */
const SAVE_BYTES_PER_MS = 5000
/** and at least this often. */
const SAVE_PAUSE_MAX_MS = 10_000
const nextSave = new Map<string, number>()

/** The parts a chat's file was last made of, for the ones still the same to be written again as they are. */
const savedParts = new Map<string, { items: ChatItem[]; json: Buffer }[]>()

/**
 * A chat as its file has it, in parts. Making the JSON of a long chat holds up
 * the whole app, typing included, and nearly all of it is as it was at the last
 * save. An item is never changed, only replaced (upsertItem), so a part with
 * the same items is the same.
 */
function chatJson(chatId: string, items: ChatItem[]): Buffer[] {
  const before = savedParts.get(chatId)
  const parts: { items: ChatItem[]; json: Buffer }[] = []
  for (let start = 0; start < items.length; start += PART_ITEMS) {
    const part = items.slice(start, start + PART_ITEMS)
    const known = before?.[parts.length]
    if (known?.items.length === part.length && part.every((item, i) => item === known.items[i])) {
      parts.push(known)
      continue
    }
    const json = JSON.stringify(part).slice(1, -1)
    parts.push({ items: part, json: Buffer.from(start === 0 ? json : `,${json}`) })
  }
  savedParts.set(chatId, parts)
  return [Buffer.from('['), ...parts.map((part) => part.json), Buffer.from(']')]
}

/** Let go of a chat's messages; they are read from its file when next asked for. */
function dropMessages(chatId: string): void {
  messages.delete(chatId)
  savedParts.delete(chatId)
  nextSave.delete(chatId)
}

/** Synchronous flush called on before-quit: ensures all pending and in-flight writes land on disk. */
export function flush(): void {
  clearTimeout(flushTimer)
  flushTimer = undefined
  if (!cachedState) return
  if (stateDirty || inflightPaths.has(statePath)) {
    stateDirty = false
    writeJsonSync(statePath, cachedState)
  }
  const toWrite = new Set(dirtyChats)
  for (const path of inflightPaths) {
    if (path.startsWith(chatsDir) && path.endsWith('.json')) {
      const chatId = path.slice(chatsDir.length + 1, -5)
      if (chatId) toWrite.add(chatId)
    }
  }
  dirtyChats.clear()
  // What turns still ending add after this is saved as soon as it comes.
  nextSave.clear()
  for (const chatId of toWrite) {
    const items = messages.get(chatId)
    if (items) writeJsonSync(join(chatsDir, `${chatId}.json`), items)
  }
}

function touchMessages(chatId: string, items: ChatItem[]): void {
  messages.delete(chatId)
  messages.set(chatId, items)
  evictColdMessages()
}

function runningChats(): Set<string> {
  return new Set(cachedState?.chats.filter((c) => c.running).map((c) => c.id) ?? [])
}

function evictColdMessages(): void {
  if (messages.size <= MAX_CACHED_CHATS) return
  const running = runningChats()
  for (const chatId of messages.keys()) {
    if (messages.size <= MAX_CACHED_CHATS) break
    if (dirtyChats.has(chatId) || running.has(chatId)) continue
    if (inflightPaths.has(chatFile(chatId))) continue
    dropMessages(chatId)
  }
}

/** The file a chat's messages are saved in. */
export function chatFile(chatId: string): string {
  return join(chatsDir, `${chatId}.json`)
}

/**
 * Where the app saves the user's chats, for agents: when the user refers to an
 * earlier chat, or a chat switches agent (see AgentManager.changeAgent), the
 * agent reads what happened there.
 */
export function savedChatsNote(chatId: string): string {
  return `Barebone saves every chat of the user's. ${statePath} lists them (id, projectId, title, agent, createdAt), and each chat's messages are in ${chatsDir}/<chat id>.json, as the user saw them: their messages, the agent's answers, and its tool calls with their output. This chat's own are in ${chatFile(chatId)}. When the user refers to an earlier chat or asks you to continue a topic, find the chat by its title and read its messages to see what was done or what went wrong. The files can be long, so search them before reading them whole. Only read them, never change them.${profileNote(chatId)}`
}

/** The chats the user keeps apart, in other profiles, are left out of what savedChatsNote points to. */
function profileNote(chatId: string): string {
  const state = ensureState()
  const chat = state.chats.find((c) => c.id === chatId)
  const profileId = chat && state.projects.find((p) => p.id === chat.projectId)?.profileId
  if (!profileId) return ''
  return ` The user keeps their chats in profiles, apart from each other: look only at chats whose project (in "projects", by projectId) has profileId "${profileId}", this chat's profile.`
}

export function getState(): AppState {
  return ensureState()
}

export function setTheme(theme: Theme): void {
  ensureState().theme = theme
  markStateDirty()
}

/** Name this Barebone; empty goes back to "Barebone". */
export function setName(name: string): void {
  const trimmed = name.trim().replace(/\s+/g, ' ')
  if (trimmed.length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters.`)
  ensureState().name = trimmed || undefined
  markStateDirty()
}

/** Save the user's instructions; empty removes them. */
export function setInstructions(text: string): void {
  ensureState().instructions = text.trim() || undefined
  markStateDirty()
}

/** Add a prompt to the composer's, or change the one with its id. Returns its id. */
export function savePrompt(prompt: Omit<Prompt, 'id'> & { id?: string }): string {
  const state = ensureState()
  const name = prompt.name.trim()
  const text = prompt.text.trim()
  if (!name || !text) throw new Error('A prompt needs a name and a text.')
  const saved: Prompt = { id: prompt.id ?? crypto.randomUUID(), name, text }
  const prompts = state.prompts ?? []
  const index = prompts.findIndex((p) => p.id === saved.id)
  state.prompts = index < 0 ? [...prompts, saved] : prompts.with(index, saved)
  markStateDirty()
  return saved.id
}

export function removePrompt(id: string): void {
  const state = ensureState()
  state.prompts = (state.prompts ?? []).filter((p) => p.id !== id)
  markStateDirty()
}

/** Turn the browser tools that draw on pages, and their skill, on or off. */
export function setAnnotations(on: boolean): void {
  ensureState().annotations = on || undefined
  markStateDirty()
}

/** Turn the walkthrough tool, which walks the user through code in the code panel, on or off. */
export function setCodeTours(on: boolean): void {
  ensureState().codeTours = on || undefined
  markStateDirty()
}

/** Turn the browser tools that record a tab as a video on or off. */
export function setRecording(on: boolean): void {
  ensureState().recording = on || undefined
  markStateDirty()
}

/** The profile a chat is in: its project's. */
export function profileOf(chatId: string): string {
  return getProject(getChat(chatId).projectId).profileId
}

function profileName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ')
  if (!trimmed) throw new Error('Give the profile a name.')
  if (trimmed.length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters.`)
  return trimmed
}

/** Add a profile, with no projects and a browser signed in nowhere. */
export function addProfile(name: string): Profile {
  const profile: Profile = {
    id: crypto.randomUUID(),
    name: profileName(name),
    createdAt: Date.now()
  }
  ensureState().profiles.push(profile)
  markStateDirty()
  return profile
}

export function renameProfile(profileId: string, name: string): void {
  getProfile(profileId).name = profileName(name)
  markStateDirty()
}

/**
 * Remove a profile and its projects with their chats; stop the chats first
 * (see deleteChat in index.ts). The last profile stays.
 */
export function removeProfile(profileId: string): void {
  const state = ensureState()
  getProfile(profileId)
  if (state.profiles.length === 1) throw new Error('The last profile cannot be removed.')
  for (const project of state.projects.filter((p) => p.profileId === profileId)) {
    removeProject(project.id)
  }
  state.profiles = state.profiles.filter((p) => p.id !== profileId)
  markStateDirty()
}

export function getProfile(profileId: string): Profile {
  const profile = ensureState().profiles.find((p) => p.id === profileId)
  if (!profile) throw new Error(`Unknown profile ${profileId}`)
  return profile
}

/** Keep the tabs of a profile's user's own browser (ownBrowser in shared/types). */
export function setBrowserTabs(profileId: string, tabs: SavedTabs): void {
  const profile = ensureState().profiles.find((p) => p.id === profileId)
  // A removed profile's browser may still be closing its pages.
  if (!profile) return
  profile.browserTabs = tabs
  markStateDirty()
}

/** Keep the size chats' browser pages are laid out at; filling the panel is the default. */
export function setBrowserSize(size: BrowserSize): void {
  ensureState().browserSize = size === 'panel' ? undefined : size
  markStateDirty()
}

/** Turn the device tools, for mobile apps, on or off. */
export function setMobile(on: boolean): void {
  ensureState().mobile = on || undefined
  markStateDirty()
}

/** Turn the user's custom look (main/look.ts) on or off; the files stay as they are. */
export function setCustomLook(on: boolean): void {
  ensureState().customLookOff = on ? undefined : true
  markStateDirty()
}

/** Speech is on unless the user turned it off. */
export function setSpeech(on: boolean): void {
  ensureState().speech = on ? undefined : false
  markStateDirty()
}

export function speechOn(): boolean {
  return ensureState().speech !== false
}

/** Turn music on or off: make_music, and the music speak plays with a message. */
export function setMusic(on: boolean): void {
  ensureState().music = on || undefined
  markStateDirty()
}

export function addProject(project: Project): void {
  ensureState().projects.push(project)
  markStateDirty()
}

export function removeProject(projectId: string): void {
  const state = ensureState()
  for (const chat of state.chats.filter((c) => c.projectId === projectId)) removeChat(chat.id)
  state.projects = state.projects.filter((p) => p.id !== projectId)
  markStateDirty()
}

export function updateProject(
  projectId: string,
  patch: Partial<Pick<Project, 'name' | 'color' | 'icon' | 'bot'>>
): void {
  Object.assign(getProject(projectId), patch)
  markStateDirty()
}

export function getProject(projectId: string): Project {
  const project = ensureState().projects.find((p) => p.id === projectId)
  if (!project) throw new Error(`Unknown project ${projectId}`)
  return project
}

/** Add a new, empty chat. */
export function createChat({
  projectId,
  agent,
  settings,
  bypassPermissions,
  projectOnly,
  autoMode,
  startedBy = null
}: Pick<Chat, 'projectId' | 'agent' | 'settings'> &
  ChatPermissions &
  Pick<Partial<Chat>, 'startedBy'>): Chat {
  const state = ensureState()
  const chat: Chat = {
    id: crypto.randomUUID(),
    projectId,
    title: 'New chat',
    agent,
    settings,
    bypassPermissions,
    projectOnly,
    autoMode,
    startedBy,
    running: false,
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  state.chats.push(chat)
  touchMessages(chat.id, [])
  markChatDirty(chat.id)
  markStateDirty()
  return chat
}

export function getChat(chatId: string): Chat {
  const chat = ensureState().chats.find((c) => c.id === chatId)
  if (!chat) throw new Error(`Unknown chat ${chatId}`)
  return chat
}

export function updateChat(chatId: string, patch: Partial<Chat>): Chat {
  const chat = getChat(chatId)
  Object.assign(chat, patch)
  markStateDirty()
  return chat
}

export function removeChat(chatId: string): void {
  const state = ensureState()
  const chat = state.chats.find((c) => c.id === chatId)
  // Its prompts go with it: the history is built again when next asked for.
  if (chat) promptHistories.delete(chat.projectId)
  state.chats = state.chats.filter((c) => c.id !== chatId)
  dropMessages(chatId)
  loadingMessages.delete(chatId)
  dirtyChats.delete(chatId)
  const file = join(chatsDir, `${chatId}.json`)
  nextGen(file)
  rmSync(file, { force: true })
  removeChatImages(chatId)
  markStateDirty()
}

function normalizeLoadedMessages(chatId: string, path: string, read: Read<ChatItem[]>): ChatItem[] {
  let items: ChatItem[]
  if ('value' in read) {
    items = read.value
  } else {
    // The chat stays usable; what it showed before is kept aside, and the chat says so.
    const kept = keepDamaged(path, read.damaged)
    items = [
      {
        kind: 'error',
        id: crypto.randomUUID(),
        text: `This chat's earlier messages could not be read, so they are not shown. The damaged file was kept at ${kept}.`
      }
    ]
    markChatDirty(chatId)
  }
  for (const item of items) {
    // A permission prompt or form cannot survive a restart: the agent process that asked is gone.
    if (item.kind === 'permission' && !item.resolved) item.resolved = 'cancelled'
    if (item.kind === 'form' && !item.resolved) item.resolved = 'cancelled'
    // Nor a tool call that was still running when the app quit.
    if (item.kind === 'tool' && (item.status === 'pending' || item.status === 'in_progress')) {
      item.status = 'interrupted'
    }
    // Earlier versions kept tool output whole, screenshots included; slim it once.
    if (item.kind === 'tool' && item.output) {
      const output = cleanStoredOutput(item.output)
      if (output !== item.output) {
        item.output = output
        markChatDirty(chatId)
      }
    }
  }
  return items
}

export function getMessages(chatId: string): ChatItem[] {
  ensureState()
  const cached = messages.get(chatId)
  if (cached) {
    touchMessages(chatId, cached)
    return cached
  }
  const path = join(chatsDir, `${chatId}.json`)
  const items = normalizeLoadedMessages(chatId, path, readJson<ChatItem[]>(path, []))
  touchMessages(chatId, items)
  return items
}

/** Async variant for IPC handlers so opening a large chat never blocks the main thread. */
export async function getMessagesAsync(chatId: string): Promise<ChatItem[]> {
  ensureState()
  const cached = messages.get(chatId)
  if (cached) {
    touchMessages(chatId, cached)
    return cached
  }
  let pending = loadingMessages.get(chatId)
  if (!pending) {
    const path = join(chatsDir, `${chatId}.json`)
    pending = readJsonAsync<ChatItem[]>(path, [])
      .then((read) => {
        const already = messages.get(chatId)
        if (already) return already
        const items = normalizeLoadedMessages(chatId, path, read)
        touchMessages(chatId, items)
        return items
      })
      .finally(() => {
        if (loadingMessages.get(chatId) === pending) loadingMessages.delete(chatId)
      })
    loadingMessages.set(chatId, pending)
  }
  return pending
}

/** Insert or replace an item by id. Returns the stored item, which is not to be changed (chatJson). */
export function upsertItem(chatId: string, item: ChatItem): ChatItem {
  const items = getMessages(chatId)
  let index = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].id === item.id) {
      index = i
      break
    }
  }
  if (index === -1) {
    items.push(item)
    rememberPrompt(chatId, item)
  } else {
    items[index] = item
  }
  markChatDirty(chatId)
  return item
}

export function findItem(chatId: string, itemId: string): ChatItem | undefined {
  const items = getMessages(chatId)
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].id === itemId) return items[i]
  }
  return undefined
}

export function lastItem(chatId: string): ChatItem | undefined {
  const items = getMessages(chatId)
  return items[items.length - 1]
}

/** What the user sent in the project's chats, newest first, for the composer to complete from. */
export function promptHistory(projectId: string): Promise<string[]> {
  let history = promptHistories.get(projectId)
  if (!history) {
    history = buildPromptHistory(projectId)
    promptHistories.set(projectId, history)
  }
  return history
}

/** A message the user typed: not one another chat's agent or a command sent. */
function typedPrompt(item: ChatItem): string | undefined {
  return item.kind === 'user' && !item.from ? historyPrompt(item.text) : undefined
}

/**
 * Read the prompts from every chat of the project in bounded concurrent batches.
 * Chats not open are read from disk and not kept in the transcript cache.
 */
async function buildPromptHistory(projectId: string): Promise<string[]> {
  const chats = ensureState().chats.filter((c) => c.projectId === projectId)
  const sent: { prompt: string; at: number; order: number }[] = []
  for (let i = 0; i < chats.length; i += HISTORY_READ_CONCURRENCY) {
    const batch = chats.slice(i, i + HISTORY_READ_CONCURRENCY)
    const loaded = await Promise.all(
      batch.map((chat) => messages.get(chat.id) ?? readStoredMessages(chat.id))
    )
    for (let j = 0; j < batch.length; j++) {
      const chat = batch[j]
      for (const item of loaded[j]) {
        const prompt = typedPrompt(item)
        if (!prompt) continue
        // Messages from before sentAt was saved count from their chat's start, in order.
        const at = (item.kind === 'user' && item.sentAt) || chat.createdAt
        sent.push({ prompt, at, order: sent.length })
      }
    }
  }
  sent.sort((a, b) => b.at - a.at || b.order - a.order)
  const history = new Set<string>()
  for (const { prompt } of sent) {
    history.add(prompt)
    if (history.size === PROMPT_HISTORY_LIMIT) break
  }
  return [...history]
}

/** A chat's saved messages without loading them into the store; none when unreadable. */
async function readStoredMessages(chatId: string): Promise<ChatItem[]> {
  try {
    return JSON.parse(await readFile(join(chatsDir, `${chatId}.json`), 'utf8')) as ChatItem[]
  } catch {
    // Missing, or damaged: getMessages sets a damaged file aside when the chat is opened.
    return []
  }
}

/** Put a newly sent message first in its project's history, if that history was built. */
function rememberPrompt(chatId: string, item: ChatItem): void {
  const prompt = typedPrompt(item)
  const chat = prompt && ensureState().chats.find((c) => c.id === chatId)
  const history = chat && promptHistories.get(chat.projectId)
  if (!chat || !history) return
  promptHistories.set(
    chat.projectId,
    history.then((prompts) => addPrompt(prompts, prompt))
  )
}
