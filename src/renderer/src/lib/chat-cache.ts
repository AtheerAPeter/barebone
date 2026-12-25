import type {
  AgentCommand,
  AgentId,
  AgentOption,
  ChatItem,
  ChatWorkspace,
  Skill,
  UsageLimits
} from '../../../shared/types'

/**
 * Bounded renderer-side LRU caches so switching between chats renders
 * immediately with zero blank flash, zero "Starting agent…" flicker, and
 * minimal redundant IPC work while keeping memory strictly bounded.
 */

const MAX_ITEMS_CHATS = 16
const MAX_SESSION_CHATS = 16
const MAX_SKILLS_PROJECTS = 10
const MAX_HISTORY_PROJECTS = 10
const MAX_LIMITS_ACCOUNTS = 16
const MAX_WORKSPACES_CHATS = 16

function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key)
  if (value === undefined) return undefined
  map.delete(key)
  map.set(key, value)
  return value
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

export interface CachedItems {
  items: ChatItem[]
  /** Whether the chat has more before these (remote/history.ts). */
  earlier: boolean
  loaded: Set<string>
}

export interface CachedSession {
  options?: AgentOption[]
  commands: AgentCommand[]
  error?: string
}

const itemsCache = new Map<string, CachedItems>()
const sessionCache = new Map<string, CachedSession>()
const skillsCache = new Map<string, { skills: Skill[]; at: number }>()
const historyCache = new Map<string, string[]>()
const limitsCache = new Map<string, { limits: UsageLimits | null; at: number }>()
const workspacesCache = new Map<string, { workspaces: ChatWorkspace[]; at: number }>()

export function getCachedItems(chatId: string): CachedItems | undefined {
  return lruGet(itemsCache, chatId)
}

const itemsListeners = new Set<(chatId: string) => void>()

/** Be told when a chat's items change here. */
export function onItemsCached(listener: (chatId: string) => void): void {
  itemsListeners.add(listener)
}

export function setCachedItems(
  chatId: string,
  items: ChatItem[],
  loaded?: Set<string>,
  earlier?: boolean
): void {
  const existing = itemsCache.get(chatId)
  lruSet(
    itemsCache,
    chatId,
    {
      items,
      loaded: loaded ?? existing?.loaded ?? new Set(items.map((i) => i.id)),
      earlier: earlier ?? existing?.earlier ?? false
    },
    MAX_ITEMS_CHATS
  )
  for (const listener of itemsListeners) listener(chatId)
}

function sessionKey(chatId: string, agent: AgentId): string {
  return `${chatId}:${agent}`
}

export function getCachedSession(chatId: string, agent: AgentId): CachedSession | undefined {
  return lruGet(sessionCache, sessionKey(chatId, agent))
}

export function setCachedSession(chatId: string, agent: AgentId, session: CachedSession): void {
  lruSet(sessionCache, sessionKey(chatId, agent), session, MAX_SESSION_CHATS)
}

export function updateCachedSession(
  chatId: string,
  agent: AgentId,
  patch: Partial<CachedSession>
): void {
  const key = sessionKey(chatId, agent)
  const prev = sessionCache.get(key) ?? { commands: [] }
  lruSet(sessionCache, key, { ...prev, ...patch }, MAX_SESSION_CHATS)
}

export function getCachedSkills(projectPath: string): { skills: Skill[]; at: number } | undefined {
  return lruGet(skillsCache, projectPath)
}

export function setCachedSkills(projectPath: string, skills: Skill[]): void {
  lruSet(skillsCache, projectPath, { skills, at: Date.now() }, MAX_SKILLS_PROJECTS)
}

export function getCachedHistory(projectId: string): string[] | undefined {
  return lruGet(historyCache, projectId)
}

export function setCachedHistory(projectId: string, history: string[]): void {
  lruSet(historyCache, projectId, history, MAX_HISTORY_PROJECTS)
}

export function getCachedLimits(
  account: string
): { limits: UsageLimits | null; at: number } | undefined {
  return lruGet(limitsCache, account)
}

export function setCachedLimits(account: string, limits: UsageLimits | null): void {
  lruSet(limitsCache, account, { limits, at: Date.now() }, MAX_LIMITS_ACCOUNTS)
}

export function getCachedWorkspaces(
  chatId: string
): { workspaces: ChatWorkspace[]; at: number } | undefined {
  return lruGet(workspacesCache, chatId)
}

export function setCachedWorkspaces(chatId: string, workspaces: ChatWorkspace[]): void {
  lruSet(workspacesCache, chatId, { workspaces, at: Date.now() }, MAX_WORKSPACES_CHATS)
}

/** Fast structural comparison to skip redundant re-renders when background reconciliation matches cache. */
export function sameItems(a: ChatItem[], b: ChatItem[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = a.length - 1; i >= 0; i--) {
    const x = a[i]
    const y = b[i]
    if (x === y) continue
    if (x.id !== y.id || x.kind !== y.kind) return false
    switch (x.kind) {
      case 'text':
      case 'thought':
      case 'error':
      case 'notice':
        if (x.text !== (y as typeof x).text) return false
        break
      case 'user':
        if (x.text !== (y as typeof x).text || x.workedMs !== (y as typeof x).workedMs) return false
        break
      case 'tool': {
        const yt = y as typeof x
        if (
          x.status !== yt.status ||
          x.title !== yt.title ||
          x.output !== yt.output ||
          x.input !== yt.input
        ) {
          return false
        }
        break
      }
      case 'permission':
        if (x.resolved !== (y as typeof x).resolved) return false
        break
      case 'form':
        if (x.resolved !== (y as typeof x).resolved) return false
        break
      case 'plan':
        if (x.entries.length !== (y as typeof x).entries.length) return false
        for (let j = 0; j < x.entries.length; j++) {
          if (
            x.entries[j].status !== (y as typeof x).entries[j].status ||
            x.entries[j].content !== (y as typeof x).entries[j].content
          ) {
            return false
          }
        }
        break
    }
  }
  return true
}
