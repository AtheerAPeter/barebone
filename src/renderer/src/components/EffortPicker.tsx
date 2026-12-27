import { useState } from 'react'
import type { AgentOption } from '../../../shared/types'
import { DEFAULT_EFFORT } from '../lib/effort'
import { Switch } from './SettingsRow'

/** Default first, then the levels in the agent's order, which is lowest first. */
function effortStops(option: AgentOption | undefined): AgentOption['values'] {
  if (!option) return []
  return [
    ...option.values.filter((v) => v.value === DEFAULT_EFFORT),
    ...option.values.filter((v) => v.value !== DEFAULT_EFFORT)
  ]
}

/** The agent's on/off options for how the model works (Fast mode, Ultracode). A switch moves once the agent has taken the change. */
function EffortSwitches({
  switches,
  onChange
}: {
  switches: AgentOption[]
  onChange: (optionId: string, value: string) => void
}): React.JSX.Element {
  return (
    <>
      {switches.map((s) => (
        <div className="effort-switch" key={s.id}>
          <span className="effort-switch-text">
            <span>{s.name}</span>
            {s.description && <span className="effort-switch-note">{s.description}</span>}
          </span>
          <Switch
            label={s.name}
            on={s.currentValue === 'true'}
            onChange={(next) => onChange(s.id, String(next))}
          />
        </div>
      ))}
    </>
  )
}

/**
 * The thinking effort: a button per level the model has, side by side, and the
 * agent's switches under them.
 */
export function EffortLevels({
  option,
  switches,
  onChange
}: {
  option?: AgentOption
  switches: AgentOption[]
  onChange: (optionId: string, value: string) => void
}): React.JSX.Element {
  const stops = effortStops(option)
  /** The level shown; the agent's answer to a change comes later. */
  const [value, setValue] = useState(option?.currentValue)
  const [answered, setAnswered] = useState(option?.currentValue)
  if (answered !== option?.currentValue) {
    setAnswered(option?.currentValue)
    setValue(option?.currentValue)
  }
  const at = stops.findIndex((v) => v.value === value)
  return (
    <>
      {option && (
        <div className="setup-row">
          <span>Thinking</span>
          <div className="levels" role="group" aria-label="Thinking effort">
            {stops.map((stop, i) => (
              <button
                key={stop.value}
                type="button"
                title={stop.description}
                aria-pressed={stop.value === value}
                className={i <= at ? 'lit' : undefined}
                style={{ '--i': i } as React.CSSProperties}
                onClick={() => {
                  setValue(stop.value)
                  if (stop.value !== value) onChange(option.id, stop.value)
                }}
              >
                <span>{stop.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <EffortSwitches switches={switches} onChange={onChange} />
    </>
  )
}
