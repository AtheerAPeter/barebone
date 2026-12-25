import { useSyncExternalStore } from 'react'
import type { Attachment } from '../../../shared/types'
import { UNSENT_KEY } from '../remote/forget'

/**
 * The user's messages on their way to the Mac through the remote link. A phone
 * loses its connection often, and without saying so: a message is kept here,
 * and in the browser's storage, until the Mac has answered that it took it, so
 * one sent into a dead socket or just before the page was thrown away still
 * arrives. Each has an ID the Mac takes once (AgentManager.sendOnce), so
 * sending one again is safe.
 */

export interface Unsent {
  id: string
  chatId: string
  text: string
  attachments: Attachment[]
  queued: boolean
  /** Still on its way after a moment: worth showing. Most go at once. */
  slow?: boolean
}

/** A message the Mac has not taken by then shows as sending. */
const SLOW_MS = 400

let unsent: Unsent[] = stored()
const listeners = new Set<() => void>()

function stored(): Unsent[] {
  try {
    const saved = JSON.parse(localStorage.getItem(UNSENT_KEY) ?? '[]') as Unsent[]
    // Left from before the page was reloaded: they have waited long enough.
    return saved.map((message) => ({ ...message, slow: true }))
  } catch {
    return []
  }
}

function set(next: Unsent[]): void {
  unsent = next
  try {
    localStorage.setItem(UNSENT_KEY, JSON.stringify(next.map((m) => ({ ...m, slow: undefined }))))
  } catch {
    // Storage is full or off: the messages still go, but would not outlive the page.
  }
  for (const listener of listeners) listener()
}

function deliver(message: Unsent): void {
  // The socket holds the call while it is down and sends it again after a drop, so this
  // settles only once the Mac answered: it took the message, or it cannot (the chat is gone).
  const done = (): void => set(unsent.filter((m) => m.id !== message.id))
  window.api
    .send(message.chatId, message.text, message.attachments, message.queued, message.id)
    .then(done, done)
}

/** Send a message to a chat, keeping it until the Mac has it. */
export function sendKept(
  chatId: string,
  text: string,
  attachments: Attachment[],
  queued: boolean
): void {
  const message: Unsent = { id: crypto.randomUUID(), chatId, text, attachments, queued }
  set([...unsent, message])
  setTimeout(() => {
    if (!unsent.includes(message)) return
    set(unsent.map((m) => (m === message ? { ...m, slow: true } : m)))
  }, SLOW_MS)
  deliver(message)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The messages still on their way, of every chat. */
export function useUnsent(): Unsent[] {
  return useSyncExternalStore(subscribe, () => unsent)
}

// The ones a page before this left behind go now.
for (const message of unsent) deliver(message)
