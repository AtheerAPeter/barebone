import type { AgentOption } from '../../../shared/types'

/** The value agents use for the model's own effort; opencode lists it last, the harness first. */
export const DEFAULT_EFFORT = 'default'

/** Where an effort option stands: how many of its levels are lit, and the current one's name. Default lights none. */
export function effortLevel(option: AgentOption): { lit: number; of: number; name: string } {
  const levels = option.values.filter((v) => v.value !== DEFAULT_EFFORT)
  const at = levels.findIndex((v) => v.value === option.currentValue)
  const name = option.values.find((v) => v.value === option.currentValue)?.name
  return { lit: at + 1, of: levels.length, name: name ?? option.currentValue }
}
