import type { AgentId } from '../../../../shared/types'
// The makers' logos: @lobehub/icons-static-svg 1.107.0 (MIT), in color where the maker has one.
import claude from '../../assets/models/claude.svg?raw'
import cohere from '../../assets/models/cohere.svg?raw'
import deepseek from '../../assets/models/deepseek.svg?raw'
import gemini from '../../assets/models/gemini.svg?raw'
import gemma from '../../assets/models/gemma.svg?raw'
import grok from '../../assets/models/grok.svg?raw'
import kimi from '../../assets/models/kimi.svg?raw'
import ling from '../../assets/models/ling.svg?raw'
import longcat from '../../assets/models/longcat.svg?raw'
import meta from '../../assets/models/meta.svg?raw'
import mimo from '../../assets/models/xiaomimimo.svg?raw'
import minimax from '../../assets/models/minimax.svg?raw'
import mistral from '../../assets/models/mistral.svg?raw'
import nvidia from '../../assets/models/nvidia.svg?raw'
import openai from '../../assets/models/openai.svg?raw'
import qwen from '../../assets/models/qwen.svg?raw'
import zai from '../../assets/models/zai.svg?raw'

const LOGOS = {
  claude,
  cohere,
  deepseek,
  gemini,
  gemma,
  grok,
  kimi,
  ling,
  longcat,
  meta,
  mimo,
  minimax,
  mistral,
  nvidia,
  openai,
  qwen,
  zai
}

export type Maker = keyof typeof LOGOS

/** A model as the logos need it: its agent, its id and its name. */
export interface LogoModel {
  agent: AgentId
  value?: string
  name?: string
}

/** Agents that only run their own maker's models: one logo says both. */
const OWN_MODELS: Partial<Record<AgentId, Maker>> = { claude: 'claude', codex: 'openai' }

/** What names a maker's models, looked for in the model's id and name. */
const MAKERS: [RegExp, Maker][] = [
  [/\b(claude|opus|sonnet|haiku|fable)/, 'claude'],
  [/\bdeepseek/, 'deepseek'],
  [/\b(qwen|qwq)/, 'qwen'],
  [/\b(kimi|moonshot)/, 'kimi'],
  [/\b(glm|z-?ai\b)/, 'zai'],
  [/\b(muse|llama)/, 'meta'],
  [/\blongcat/, 'longcat'],
  [/\bling\b/, 'ling'],
  [/\bmimo/, 'mimo'],
  [/\bgemma/, 'gemma'],
  [/\bgemini/, 'gemini'],
  [/\bgrok/, 'grok'],
  [/\b(mistral|ministral|magistral|devstral|codestral)/, 'mistral'],
  [/\bminimax/, 'minimax'],
  [/\b(nvidia|nemotron)/, 'nvidia'],
  [/\b(cohere|command-(a|r))\b/, 'cohere'],
  [/\b(gpt|openai|codex|o[1-9]\b)/, 'openai']
]

/** Who made the model, when its id or name says so. */
export function makerOf({ agent, value = '', name = '' }: LogoModel): Maker | undefined {
  const own = OWN_MODELS[agent]
  if (own) return own
  // The id's last part is the model; what is before it can name another company that serves it.
  const text = `${value.slice(value.lastIndexOf('/') + 1)} ${name}`.toLowerCase()
  return MAKERS.find(([names]) => names.test(text))?.[1]
}

export function makerLogo(model: LogoModel): string | undefined {
  const maker = makerOf(model)
  return maker && LOGOS[maker]
}

/** Providers named after their company, not their models. */
const COMPANIES: [RegExp, Maker][] = [
  [/\banthropic\b/, 'claude'],
  [/\bxai\b/, 'grok']
]

/** The logo of a provider the user added, by its name. */
export function providerLogo(name: string): string | undefined {
  const text = name.toLowerCase()
  const maker = [...COMPANIES, ...MAKERS].find(([names]) => names.test(text))?.[1]
  return maker && LOGOS[maker]
}

/** Whether who serves the model is worth a logo of its own beside the model's. */
export const servedElsewhere = (model: LogoModel): boolean =>
  !OWN_MODELS[model.agent] && makerLogo(model) !== undefined
