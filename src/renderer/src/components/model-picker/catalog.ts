import {
  AGENTS,
  modelOptions,
  type AgentId,
  type AgentOption,
  type Chat,
  type ModelSource
} from '../../../../shared/types'

/** Where a list of models comes from: an agent, or one of its providers when it has several (cline). */
export interface Source extends Partial<ModelSource> {
  key: string
  agent: AgentId
  error?: string
}

export interface ModelRow {
  source: Source
  option: AgentOption
  value: string
  name: string
  /** Who serves or makes the model, from its name or id; empty when neither says. */
  provider: string
  /** Who the model runs on, for people: the provider it is named with, else its source. */
  servedBy: string
  description?: string
}

/** The models of one provider within a source. */
export interface ProviderGroup {
  provider: string
  rows: ModelRow[]
}

export const sourceKey = (agent: AgentId, settingValue?: string): string =>
  `${agent}:${settingValue ?? ''}`

/** The source setting a chat is on, from its live source option. */
export function settingOf(option: AgentOption | undefined): ModelSource['setting'] {
  if (!option) return undefined
  const value = option.values.find((v) => v.value === option.currentValue)
  return {
    optionId: option.id,
    value: option.currentValue,
    name: value?.name ?? option.currentValue
  }
}

/**
 * Opencode names its models "provider/model" (sometimes "provider/provider/model");
 * cline keeps the name plain and puts the provider in the id ("openai/gpt-6.1-sol").
 * Each row shows the model's own name and keeps the provider apart.
 */
function rowOf(source: Source, option: AgentOption, v: AgentOption['values'][number]): ModelRow {
  const named = v.name.split('/')
  const provider = named.length > 1 ? named[0] : v.value.includes('/') ? v.value.split('/')[0] : ''
  return {
    source,
    option,
    value: v.value,
    name: named[named.length - 1],
    provider,
    servedBy: named.length > 1 ? provider : sourceName(source),
    description: v.description
  }
}

/** The single model row matching `currentValue` in `source`, without grouping/sorting every model. */
export function currentRowOf(
  source: Source | undefined,
  currentValue: string | undefined
): ModelRow | undefined {
  const option = source?.option
  if (!source || !option || currentValue === undefined) return undefined
  const found = option.values.find((v) => v.value === currentValue)
  return found ? rowOf(source, option, found) : undefined
}

/** The model a chat is set to, by its agent's options. */
export function chatModelOf(agent: AgentId, options: AgentOption[] = []): ModelRow | undefined {
  const { source, model } = modelOptions(options)
  return currentRowOf(
    { key: '', agent, option: model, setting: settingOf(source) },
    model?.currentValue
  )
}

/** A source's models by provider, providers in alphabetical order. */
export function groupsOf(source: Source): ProviderGroup[] {
  const { option } = source
  if (!option) return []
  const groups = new Map<string, ModelRow[]>()
  for (const v of option.values) {
    const row = rowOf(source, option, v)
    const list = groups.get(row.provider)
    if (list) list.push(row)
    else groups.set(row.provider, [row])
  }
  return [...groups]
    .map(([provider, rows]) => ({ provider, rows }))
    .sort((a, b) => a.provider.localeCompare(b.provider))
}

/** The agent's name, with its provider's when it has several. */
export function sourceName(source: Source): string {
  const agent = AGENTS.find((a) => a.id === source.agent)?.label ?? source.agent
  // The user's own providers go by the names the user gave them.
  if (source.agent === 'custom-api') return source.setting?.name ?? agent
  return [agent, source.setting?.name].filter(Boolean).join(' ')
}

/** Whether every word of the search is in the model's name, its id or where it comes from. */
export function matches(row: ModelRow, words: string[]): boolean {
  const text = [row.name, row.value, row.provider, sourceName(row.source)].join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

/** Whether the chat's model comes from the source. */
export function isFrom(chat: Chat, { agent, setting }: Source): boolean {
  return chat.agent === agent && (!setting || chat.settings[setting.optionId] === setting.value)
}

/** The models the chats are on, the one with the most chats first. */
export function usedRows(sources: Source[], chats: Chat[]): ModelRow[] {
  const used = new Map<string, { row: ModelRow; chats: number }>()
  for (const chat of chats) {
    const source = sources.find((s) => s.option && isFrom(chat, s))
    const row = currentRowOf(source, source?.option && chat.settings[source.option.id])
    if (!row) continue
    const key = `${row.source.key}:${row.value}`
    const entry = used.get(key)
    if (entry) entry.chats++
    else used.set(key, { row, chats: 1 })
  }
  return [...used.values()].sort((a, b) => b.chats - a.chats).map((entry) => entry.row)
}
