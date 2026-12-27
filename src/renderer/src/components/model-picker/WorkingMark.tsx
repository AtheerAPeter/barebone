import { makerOf, type LogoModel, type Maker } from './makers'
import { ModelLogo } from './ModelLogo'
import './working-mark.css'

/** How each maker's logo moves, after what it shows. */
const MOTIONS: Partial<Record<Maker, string>> = {
  claude: 'flare', // a burst of rays
  openai: 'turn', // a knot, the same from six sides
  qwen: 'turn',
  gemini: 'twinkle', // a star
  gemma: 'twinkle',
  deepseek: 'swim', // a whale
  minimax: 'swim', // a sound wave
  meta: 'roll', // a loop on its side
  mistral: 'step', // blocks
  longcat: 'stretch', // a very long cat
  nvidia: 'blink', // an eye
  grok: 'whip', // a slash through a ring
  zai: 'whip',
  kimi: 'hop',
  mimo: 'hop'
}

/** The model at work: its maker's logo, moving in a way of its own. */
export function WorkingMark({ model }: { model: LogoModel }): React.JSX.Element {
  const maker = makerOf(model)
  return (
    <span className={`working-mark mark-${(maker && MOTIONS[maker]) ?? 'breathe'}`}>
      <ModelLogo model={model} size={20} />
    </span>
  )
}
