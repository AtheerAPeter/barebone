import { AGENTS, type AgentId } from '../../../../shared/types'
import { StarIcon } from '../icons'
import { AgentLogo } from './AgentLogo'
import type { Source } from './catalog'

interface SourceStripProps {
  sources: Source[]
  /** The source whose models are listed; none while the list is of several. */
  shown?: Source
  /** The source of the chat's model. */
  currentKey: string
  /** The models the user's chats are on can be listed. */
  hasUsed: boolean
  usedShown: boolean
  disabledReason: (agent: AgentId) => string | undefined
  onShow: (source: Source) => void
  onShowUsed: () => void
}

/**
 * The rail (SourceRail) on a phone: a row of thumb-sized logos over the
 * models, and under it the providers of an agent that has several.
 */
export function SourceStrip({
  sources,
  shown,
  currentKey,
  hasUsed,
  usedShown,
  disabledReason,
  onShow,
  onShowUsed
}: SourceStripProps): React.JSX.Element {
  // `sources` comes in the order to list them in, so the agents follow it.
  const agents = [...new Set(sources.map((s) => s.agent))]
  const shownAgentSources = sources.filter((s) => s.agent === shown?.agent)
  return (
    <>
      <div className="model-provider-strip" role="tablist" aria-label="Providers" data-no-swipe="x">
        {hasUsed && (
          <button
            type="button"
            role="tab"
            aria-selected={usedShown}
            aria-label="You use"
            className={`model-provider-tile${usedShown ? ' selected' : ''}`}
            onClick={onShowUsed}
          >
            <StarIcon width={26} height={26} />
          </button>
        )}
        {agents.map((id) => {
          const reason = disabledReason(id)
          const label = AGENTS.find((a) => a.id === id)?.label
          const own = sources.filter((s) => s.agent === id)
          const selected = shown?.agent === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={label}
              title={reason ?? label}
              disabled={Boolean(reason)}
              className={`model-provider-tile${selected ? ' selected' : ''}`}
              onClick={() => onShow(own.find((s) => s.key === currentKey) ?? own[0])}
            >
              <AgentLogo agent={id} size={30} />
            </button>
          )
        })}
      </div>
      {shownAgentSources.length > 1 && (
        <div
          className="model-subsource-strip"
          role="tablist"
          aria-label="Its providers"
          data-no-swipe="x"
        >
          {shownAgentSources.map((source) => (
            <button
              key={source.key}
              type="button"
              role="tab"
              aria-selected={source.key === shown?.key}
              className={`model-subsource-pill${source.key === shown?.key ? ' selected' : ''}`}
              onClick={() => onShow(source)}
            >
              {source.setting?.name}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
