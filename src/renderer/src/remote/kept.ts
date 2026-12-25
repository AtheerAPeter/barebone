import { toChunks } from '../../../shared/chat-page'
import type { AppState, ChatPart } from '../../../shared/types'
import { getCachedItems, onItemsCached, setCachedItems } from '../lib/chat-cache'
import { DATABASE } from './forget'

/**
 * The chat list and the chats opened last, kept in this browser, so the app
 * shows them at once when it is opened and catches up once the link is there.
 * Dropped when the device is signed out (forget.ts). Where a browser keeps
 * nothing (a private window), the app starts empty as it would without this.
 */

const STORE = 'kept'
const STATE = 'state'
const CHAT = 'chat:'
/** Chats kept, the ones opened last. */
const MAX_CHATS = 12
/** Chunks kept of each, its newest: what was scrolled back to is not. */
const MAX_CHUNKS = 24
/** A browser that takes longer than this to give what was kept is not waited for. */
const RESTORE_MS = 1000
/** Changes are written together, this long after the first. */
const WRITE_MS = 3000

interface KeptChat extends ChatPart {
  at: number
}

let database: Promise<IDBDatabase | undefined> | undefined

function open(): Promise<IDBDatabase | undefined> {
  database ??= new Promise((resolve) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onerror = () => resolve(undefined)
    request.onsuccess = () => {
      const db = request.result
      // Signed out, here or in another tab: it is being deleted, and is not made again.
      db.onversionchange = () => {
        db.close()
        database = Promise.resolve(undefined)
      }
      resolve(db)
    }
  })
  return database
}

function done<T>(request: IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(undefined)
  })
}

/** When each kept chat was last written, to know which to drop. */
const chats = new Map<string, number>()
let state: AppState | undefined
const changed = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * What was kept: the state as it was last seen, with the chat that will show
 * already in the page's cache. The other chats follow once it is on screen.
 */
export function restore(shownChatId: string | undefined): Promise<AppState | undefined> {
  const late = new Promise<undefined>((resolve) => setTimeout(resolve, RESTORE_MS))
  return Promise.race([read(shownChatId), late])
}

async function read(shownChatId: string | undefined): Promise<AppState | undefined> {
  const db = await open()
  if (!db) return undefined
  const store = db.transaction(STORE).objectStore(STORE)
  const [kept, shown] = await Promise.all([
    done<AppState>(store.get(STATE)),
    shownChatId ? done<KeptChat>(store.get(CHAT + shownChatId)) : undefined
  ])
  if (shownChatId && shown) setCachedItems(shownChatId, shown.items, undefined, shown.earlier)
  return kept
}

/** Bring the other kept chats into the page's cache, and keep what changes from now on. */
export async function keepFromNowOn(): Promise<void> {
  const db = await open()
  if (!db) return
  const store = db.transaction(STORE).objectStore(STORE)
  const range = IDBKeyRange.bound(CHAT, `${CHAT}\uffff`)
  const [keys, values] = await Promise.all([
    done(store.getAllKeys(range)),
    done<KeptChat[]>(store.getAll(range))
  ])
  keys?.forEach((key, i) => {
    const id = String(key).slice(CHAT.length)
    const chat = values?.[i]
    if (!chat) return
    chats.set(id, chat.at)
    if (!getCachedItems(id)) setCachedItems(id, chat.items, undefined, chat.earlier)
  })
  onItemsCached((chatId) => {
    changed.add(chatId)
    writeSoon()
  })
  // A phone may end the page once it is out of sight.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void write()
  })
}

export function keepState(next: AppState): void {
  state = next
  writeSoon()
}

function writeSoon(): void {
  timer ??= setTimeout(() => void write(), WRITE_MS)
}

async function write(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  if (!state && changed.size === 0) return
  const db = await open()
  if (!db) return
  const store = db.transaction(STORE, 'readwrite').objectStore(STORE)
  if (state) store.put(state, STATE)
  for (const chatId of changed) {
    const cached = getCachedItems(chatId)
    if (!cached) continue
    const chunks = toChunks(cached.items)
    const at = Date.now()
    const kept: KeptChat = {
      items: chunks.slice(-MAX_CHUNKS).flat(),
      earlier: cached.earlier || chunks.length > MAX_CHUNKS,
      at
    }
    store.put(kept, CHAT + chatId)
    chats.set(chatId, at)
  }
  changed.clear()
  // Chats that were deleted go, and past the limit the ones not opened for longest.
  const existing = state && new Set(state.chats.map((chat) => chat.id))
  const newest = [...chats].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  const keep = new Set(newest.filter((id) => !existing || existing.has(id)).slice(0, MAX_CHATS))
  for (const id of newest) {
    if (keep.has(id)) continue
    store.delete(CHAT + id)
    chats.delete(id)
  }
  state = undefined
}
