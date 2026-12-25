import {
  hashText,
  toChunks,
  type HeldChunk,
  type PageAnswer,
  type PageRequest
} from '../../../shared/chat-page'
import type { ChatPart } from '../../../shared/types'
import { getCachedItems } from '../lib/chat-cache'

/**
 * A chat's messages through the remote link, a part at a time
 * (shared/chat-page.ts). What the page holds of a chat (lib/chat-cache.ts) is
 * named by its hashes, and what is still the same is taken from there.
 */

type Ask = (chatId: string, request: PageRequest) => Promise<PageAnswer>

export async function newestPart(ask: Ask, chatId: string): Promise<ChatPart> {
  const chunks = toChunks(getCachedItems(chatId)?.items ?? [])
  const held = chunks.map((c): HeldChunk => [c[0].id, hashText(JSON.stringify(c))])
  const answer = await ask(chatId, { held })
  const byId = new Map(chunks.map((c) => [c[0].id, c]))
  return {
    items: answer.chunks.flatMap(({ id, items }) => items ?? byId.get(id) ?? []),
    earlier: answer.earlier
  }
}

export async function partBefore(ask: Ask, chatId: string, before: string): Promise<ChatPart> {
  const answer = await ask(chatId, { before })
  return { items: answer.chunks.flatMap(({ items }) => items ?? []), earlier: answer.earlier }
}
