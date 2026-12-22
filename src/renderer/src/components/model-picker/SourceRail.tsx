import type { AgentId } from '../../../../shared/types'
import { StarIcon } from '../icons'
import { AgentLogo } from './AgentLogo'
import { sourceName, type Source } from './catalog'

interface SourceRailProps {
  sources: Source[]
  /** The source whose models are listed; none while the list is of several. */
  shown?: Source
  /** The models the user's chats are on can be listed. */
  hasUsed: boolean
  usedShown: boolean
  disabledReason: (agent: AgentId) => string | undefined
  onShow: (source: Source) => void
  onShowUsed: () => void
}

/** Where models come from, beside the models: the ones the user uses, then every agent and provider. */
export function SourceRail({
  sources,
  shown,
  hasUsed,
  usedShown,
  disabledReason,
  onShow,
  onShowUsed
}: SourceRailProps): React.JSX.Element {
  return (
    <nav className="model-rail" aria-label="Providers">
      {hasUsed && (
        <button type="button" title="You use" aria-pressed={usedShown} onClick={onShowUsed}>
          <StarIcon width={22} height={22} />
          <span>You use</span>
        </button>
      )}
      {sources.map((source) => {
        const reason = disabledReason(source.agent)
        const name = sourceName(source)
        return (
          <button
            key={source.key}
            type="button"
            title={reason ?? name}
            aria-pressed={source.key === shown?.key}
            disabled={Boolean(reason)}
            onClick={() => onShow(source)}
          >
            <AgentLogo agent={source.agent} size={22} />
            <span>{name}</span>
          </button>
        )
      })}
    </nav>
  )
}
