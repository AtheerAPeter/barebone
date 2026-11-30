import type { AgentId } from '../../../../shared/types'
import opencodeLogo from '../../assets/agents/opencode.svg'
import clineLogo from '../../assets/agents/cline.png'
import commandcodeLogo from '../../assets/agents/commandcode.png'
import codexLogo from '../../assets/agents/codex.svg'
import claudeLogo from '../../assets/agents/claude.svg'
import customLogo from '../../assets/agents/custom.svg'

const LOGOS: Record<AgentId, string> = {
  opencode: opencodeLogo,
  cline: clineLogo,
  commandcode: commandcodeLogo,
  codex: codexLogo,
  claude: claudeLogo,
  'commandcode-api': commandcodeLogo,
  'opencode-api': opencodeLogo,
  'cline-api': clineLogo,
  'custom-api': customLogo
}

/** Logos drawn as a bare mark, without a tile of their own, so they get no tile's edge either. */
const BARE: AgentId[] = ['claude', 'codex']

export function AgentLogo({
  agent,
  size = 16
}: {
  agent: AgentId
  size?: number
}): React.JSX.Element {
  return (
    <img
      className={`agent-logo${BARE.includes(agent) ? ' bare' : ''}`}
      src={LOGOS[agent]}
      width={size}
      height={size}
      alt=""
    />
  )
}
