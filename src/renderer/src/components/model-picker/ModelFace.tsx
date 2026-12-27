import type { AgentOption } from '../../../../shared/types'
import { effortLevel } from '../../lib/effort'
import { AgentLogo } from './AgentLogo'
import { servedElsewhere, type LogoModel } from './makers'
import { ModelLogo } from './ModelLogo'

/** The space between the ring's parts, in hundredths of the circle. */
const GAP = 6

/**
 * The thinking level as an arc around the logo: a part for each level the
 * model has, lit up to the current one. It goes three quarters of the way
 * round, so the corner stays free for who serves the model.
 */
function Ring({ lit, of }: { lit: number; of: number }): React.JSX.Element {
  const part = 75 / of
  return (
    <svg className="model-ring" viewBox="0 0 40 40" aria-hidden="true">
      {Array.from({ length: of }, (_, i) => (
        <circle
          key={i}
          cx="20"
          cy="20"
          r="18"
          pathLength="100"
          strokeDasharray={`${part - GAP} ${100 - part + GAP}`}
          strokeDashoffset={-(i * part + GAP / 2)}
          opacity={i < lit ? 1 : 0.2}
        />
      ))}
    </svg>
  )
}

/**
 * The chat's model as a round face: its logo, the thinking level as a ring
 * around it, and on the corner who serves it. A new logo pops into its place
 * (the keys make it a new element).
 */
export function ModelFace({
  model,
  effort
}: {
  model: LogoModel
  effort?: AgentOption
}): React.JSX.Element {
  const level = effort && effortLevel(effort)
  return (
    <span className="model-face">
      {level && level.of > 0 && <Ring lit={level.lit} of={level.of} />}
      <span className="model-face-logo" key={`${model.agent}:${model.value}`}>
        <ModelLogo model={model} size={18} />
      </span>
      {servedElsewhere(model) && (
        <span className="model-served" key={model.agent}>
          <AgentLogo agent={model.agent} size={14} />
        </span>
      )}
    </span>
  )
}

/** Over the round button while it is pointed at: the model, who serves it and how hard it thinks. */
export function ModelCard({
  model,
  name,
  servedBy,
  effort
}: {
  model: LogoModel
  name: string
  servedBy: string
  effort?: AgentOption
}): React.JSX.Element {
  const level = effort && effortLevel(effort)
  return (
    <span className="model-card" aria-hidden="true">
      <span className="model-card-model">
        <span className="model-tile">
          <ModelLogo model={model} size={26} />
        </span>
        <span className="model-card-names">
          <b>{name}</b>
          <span>
            <AgentLogo agent={model.agent} size={14} />
            {servedBy}
          </span>
        </span>
      </span>
      {level && level.of > 0 && (
        <span className="model-card-thinking">
          <span>Thinking</span>
          <b>{level.name}</b>
          <span className="model-card-bars">
            {Array.from({ length: level.of }, (_, i) => (
              <i
                key={i}
                className={i < level.lit ? 'lit' : undefined}
                style={{ '--i': i } as React.CSSProperties}
              />
            ))}
          </span>
        </span>
      )}
    </span>
  )
}
