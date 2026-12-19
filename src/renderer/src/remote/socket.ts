import type { AppState, Attachment } from '../../../shared/types'
import { uploadFile } from './upload'
import { makeApi, type Api } from '../../../shared/api'
import {
  applyPatch,
  decode,
  decodeFrame,
  encode,
  type ClientMessage,
  type ServerMessage
} from '../../../shared/wire'

/**
 * The window's API in a browser, through the remote link: the same requests
 * and events as in the app, over one WebSocket to the Mac
 * (main/remote/server.ts). The state comes as changes and is put back
 * together here. The socket reconnects on its own; when it comes back, the
 * open chat catches up on what it missed.
 */

export type Connection = 'connecting' | 'online' | 'offline'

/** Reconnecting waits this long, growing to the cap. */
const RETRY_MS = 1000
const RETRY_CAP_MS = 15_000
/** A socket that has not opened and sent its first state by then is given up. */
const OPEN_MS = 10_000
/** A socket silent for this long is asked whether it still reaches the Mac... */
const QUIET_MS = 20_000
/** ...and is given up when no answer comes within this. */
const PONG_MS = 4000
/** How long to wait to learn whether a refused socket means the session is over. */
const SESSION_MS = 5000
/**
 * Calls that can go twice without harm, so one cut off by a drop is sent again: a message
 * with an ID is taken once (AgentManager.sendOnce), and reading a chat changes nothing.
 */
const REPEATABLE = new Set(['chat:send', 'chat:messages'])
/** Close code for a session that was signed out (main/remote/server.ts). */
const SIGNED_OUT = 4401

type Listener = (...args: unknown[]) => void

export function remoteApi(): {
  api: Api
  onConnection(listener: (c: Connection) => void): () => void
} {
  let socket: WebSocket | undefined
  /** Gives up the socket of now without waiting for it to close. */
  let giveUp: (() => void) | undefined
  /** The last state put together. Kept while reconnecting, so the page stays as it was. */
  let state: AppState | undefined
  /** Whether the socket of now has sent its first state: every socket starts the state over. */
  let synced = false
  let startedAt = 0
  let lastHeard = 0
  let pongTimer: ReturnType<typeof setTimeout> | undefined
  let nextCall = 1
  let retry = RETRY_MS
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let connection: Connection = 'connecting'
  /** The chat the page shows last asked for: caught up on after a reconnect. */
  let watching: string | undefined
  const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  /** Sent while the socket was down: they go once it is back. */
  let waiting: ClientMessage[] = []
  const listeners = new Map<string, Set<Listener>>()
  const connectionListeners = new Set<(c: Connection) => void>()
  const stateWaiters: ((state: AppState) => void)[] = []

  const emit = (channel: string, ...args: unknown[]): void => {
    for (const listener of listeners.get(channel) ?? []) listener(...args)
  }
  const setConnection = (next: Connection): void => {
    if (next === connection) return
    connection = next
    for (const listener of connectionListeners) listener(next)
  }
  /** Calls sent on the socket that is open now; it closing loses their answers. */
  const inFlight = new Map<number, ClientMessage>()
  const post = (message: ClientMessage): void => {
    if (socket?.readyState !== WebSocket.OPEN) {
      // Sharing and approval belong to one socket. Never replay them after reconnecting.
      if ((message.t === 'send' || message.t === 'call') && message.ch.startsWith('mac:')) {
        if (message.t === 'call') {
          calls.get(message.id)?.reject(new Error('Reconnect to your Mac and start sharing again.'))
          calls.delete(message.id)
        }
        return
      }
      return void waiting.push(message)
    }
    socket.send(encode(message))
    if (message.t === 'call') inFlight.set(message.id, message)
  }

  const receive = (message: ServerMessage): void => {
    if (message.t === 'state') {
      const first = !state
      const base = synced && state ? state : { profiles: [], projects: [], chats: [] }
      state = applyPatch(base, message.patch)
      if (first) stateWaiters.splice(0).forEach((resolve) => resolve(state!))
      else emit('state:changed', state)
    } else if (message.t === 'ret') {
      const call = calls.get(message.id)
      calls.delete(message.id)
      inFlight.delete(message.id)
      if (message.error !== undefined) call?.reject(new Error(message.error))
      else call?.resolve(message.value)
    } else if (message.t === 'ev') {
      emit(message.ch, ...message.args)
    }
  }

  const connect = (): void => {
    clearTimeout(retryTimer)
    if (socket) return
    // A page that has shown the Mac's state is reconnecting, not starting.
    setConnection(state ? 'offline' : 'connecting')
    const url = new URL('/ws', location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(url)
    // Pictures of browser tabs come as bytes (shared/wire.ts encodeFrame).
    ws.binaryType = 'arraybuffer'
    socket = ws
    synced = false
    startedAt = Date.now()
    let opened = false

    const closed = async (code?: number): Promise<void> => {
      if (socket !== ws) return
      socket = undefined
      giveUp = undefined
      clearTimeout(deadline)
      clearTimeout(pongTimer)
      pongTimer = undefined
      for (const [id, message] of inFlight) {
        if (message.t === 'call' && REPEATABLE.has(message.ch)) {
          waiting.push(message)
          continue
        }
        calls.get(id)?.reject(new Error('The connection to your Mac dropped. Try again.'))
        calls.delete(id)
      }
      inFlight.clear()
      if (code === SIGNED_OUT) return location.replace('/pair')
      // Refused before it opened: the browser hides why, so ask whether the session is over.
      if (!opened) {
        const session = await fetch('/api/session', {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(SESSION_MS)
        }).catch(() => undefined)
        if (session?.status === 401) return location.replace('/pair')
        // Another try began while this one asked: the connection is its to report.
        if (socket) return
      }
      setConnection('offline')
      clearTimeout(retryTimer)
      retryTimer = setTimeout(connect, retry)
      retry = Math.min(retry * 2, RETRY_CAP_MS)
    }
    giveUp = () => {
      ws.onopen = ws.onmessage = ws.onclose = null
      ws.close()
      void closed()
    }
    const deadline = setTimeout(() => giveUp?.(), OPEN_MS)

    ws.onopen = () => {
      opened = true
      lastHeard = Date.now()
      const reconnected = state !== undefined
      const queued = waiting
      waiting = []
      for (const message of queued) post(message)
      // A browser tab shown here was closed with the old socket.
      if (reconnected) emit('remote:reconnected')
      // The open chat missed what came while the socket was down. A request for it that
      // waited for the socket has just gone, and brings the same.
      const asked = queued.some(
        (m) => m.t === 'call' && m.ch === 'chat:messages' && m.args[0] === watching
      )
      if (reconnected && watching && !asked) {
        const chatId = watching
        call<{ id: string }[]>('chat:messages', chatId).then(
          (items) => {
            for (const item of items) emit('chat:item', chatId, item)
          },
          // The socket dropped again: the next one asks anew.
          () => undefined
        )
      }
    }
    ws.onmessage = (event) => {
      if (socket !== ws) return
      lastHeard = Date.now()
      clearTimeout(pongTimer)
      pongTimer = undefined
      if (event.data instanceof ArrayBuffer) {
        const { header, jpeg } = decodeFrame(event.data)
        emit('remoteBrowser:frame', header, jpeg)
        return
      }
      const message = decode<ServerMessage>(String(event.data))
      receive(message)
      if (message.t === 'state' && !synced) {
        // Only now does the page show what the Mac has.
        synced = true
        clearTimeout(deadline)
        retry = RETRY_MS
        setConnection('online')
      }
    }
    ws.onclose = (event) => void closed(event.code)
  }

  /**
   * Finds out whether the Mac is still reached, and reconnects at once if not. A phone
   * that slept or changed networks keeps a socket that looks open and is not.
   */
  const check = (): void => {
    if (!socket) {
      retry = RETRY_MS
      return connect()
    }
    if (socket.readyState !== WebSocket.OPEN) {
      // Still opening since before the page slept: its deadline slept too.
      if (Date.now() - startedAt > OPEN_MS) {
        giveUp?.()
        retry = RETRY_MS
        connect()
      }
      return
    }
    if (pongTimer) return
    socket.send(encode({ t: 'ping' }))
    pongTimer = setTimeout(() => {
      pongTimer = undefined
      giveUp?.()
      retry = RETRY_MS
      connect()
    }, PONG_MS)
  }

  function call<T>(channel: string, ...args: unknown[]): Promise<T> {
    if (channel === 'chat:messages') watching = args[0] as string
    if (channel === 'state:get') {
      return new Promise((resolve) =>
        state ? resolve(state as T) : stateWaiters.push(resolve as (s: AppState) => void)
      )
    }
    const id = nextCall++
    return new Promise<T>((resolve, reject) => {
      calls.set(id, { resolve: resolve as (value: unknown) => void, reject })
      post({ t: 'call', id, ch: channel, args })
    })
  }

  // A page come back to (a phone unlocked, the app reopened, the network back) checks at once.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check()
  })
  window.addEventListener('pageshow', check)
  window.addEventListener('online', check)
  // The Mac's own pings never reach a page's code, so a quiet socket is asked.
  setInterval(() => {
    if (document.visibilityState !== 'visible') return
    if (socket?.readyState === WebSocket.OPEN && Date.now() - lastHeard > QUIET_MS) check()
  }, QUIET_MS / 4)

  connect()

  const api = makeApi({
    invoke: call,
    send: (channel, ...args) => post({ t: 'send', ch: channel, args }),
    on: (channel, listener) => {
      const set = listeners.get(channel) ?? new Set()
      listeners.set(channel, set)
      set.add(listener as Listener)
      return () => set.delete(listener as Listener)
    },
    // A browser gives no paths: files are uploaded (see attach below).
    pathForFile: () => '',
    remote: true
  })

  return {
    api: { ...api, pickFiles: () => pickAndUpload() },
    onConnection: (listener) => {
      connectionListeners.add(listener)
      listener(connection)
      return () => connectionListeners.delete(listener)
    }
  }
}

/** The device's own file picker, in place of the Mac's; the chosen files are uploaded. */
function pickAndUpload(): Promise<Attachment[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.onchange = () => {
      Promise.all(Array.from(input.files ?? []).map(uploadFile)).then(resolve, reject)
    }
    input.oncancel = () => resolve([])
    input.click()
  })
}
