import { useEffect, useRef, useState } from 'react'
import { useLeaving } from '../lib/leaving'
import type { AgentOption } from '../../../shared/types'
import { useOverlay } from '../lib/overlays'
import { menusAsSheets } from '../lib/touch'
import { useSheetSwipe } from '../lib/gestures'
import { menuPlacement, placementProps, type MenuPlacement } from '../lib/menuPlacement'
import { ChevronDownIcon, GaugeIcon } from './icons'
import { Switch } from './SettingsRow'

/** The value agents use for the model's own effort; opencode lists it last, the harness first. */
const DEFAULT = 'default'

/** Keys that move the slider, and where each takes it from stop `i` of `last`. */
const STEP_KEYS: Record<string, (i: number, last: number) => number> = {
  ArrowRight: (i) => i + 1,
  ArrowUp: (i) => i + 1,
  PageUp: (i) => i + 1,
  ArrowLeft: (i) => i - 1,
  ArrowDown: (i) => i - 1,
  PageDown: (i) => i - 1,
  Home: () => 0,
  End: (_, last) => last
}

/**
 * The thinking effort in a menu of its own, opened from a button with its
 * signal: on a phone, the settings sheet's Thinking row. In the composer the
 * levels are in the model picker's menu (see EffortLevels).
 */
export function EffortPicker({
  option,
  switches,
  onChange
}: {
  option?: AgentOption
  switches: AgentOption[]
  onChange: (optionId: string, value: string) => void
}): React.JSX.Element {
  const stops = effortStops(option)
  const currentIndex = stopOf(stops, option)
  const [placement, setPlacement] = useState<MenuPlacement>()
  /** Where the menu is, kept while it sinks away as a phone's sheet. */
  const menu = useLeaving(placement)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const open = placement !== undefined
  useOverlay(menuRef, open)
  const asSheet = menusAsSheets()
  useSheetSwipe(menuRef, { enabled: open && asSheet, onDismiss: () => setPlacement(undefined) })

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setPlacement(undefined)
    }
    document.addEventListener('pointerdown', onPointer)
    return () => document.removeEventListener('pointerdown', onPointer)
  }, [open])

  function toggle(): void {
    if (open || !rootRef.current) return setPlacement(undefined)
    setPlacement(menuPlacement(rootRef.current))
  }

  function onKeyDown(event: React.KeyboardEvent): void {
    if (event.key !== 'Escape' && event.key !== 'Enter') return
    // Handled: closing the menu must not also stop the agent.
    event.preventDefault()
    setPlacement(undefined)
  }

  const on = switches.filter((s) => s.currentValue === 'true').map((s) => s.name)
  const label = option
    ? (stops[currentIndex]?.name ?? option.currentValue)
    : switches.map((s) => s.name).join(', ')

  return (
    <div className="picker" ref={rootRef} onKeyDown={open ? onKeyDown : undefined}>
      <button
        type="button"
        className="picker-button"
        title={[
          ...(option
            ? [`Thinking effort: ${stops[currentIndex]?.name ?? option.currentValue}`]
            : []),
          ...on.map((name) => `${name}: on`)
        ].join('\n')}
        onClick={toggle}
      >
        <span className="picker-icon">
          {option ? <EffortLevel option={option} /> : <GaugeIcon width={15} height={15} />}
        </span>
        <span className="picker-label">{label}</span>
        <ChevronDownIcon width={12} height={12} className="picker-chevron" />
      </button>
      {menu.shown && (
        <div
          className={`picker-menu effort-menu${menu.leaving ? ' leaving' : ''}`}
          ref={menuRef}
          {...placementProps(menu.shown)}
        >
          {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
          <EffortControls option={option} switches={switches} onChange={onChange} autoFocus />
        </div>
      )}
    </div>
  )
}

/** Default first, then the levels in the agent's order, which is lowest first. */
function effortStops(option: AgentOption | undefined): AgentOption['values'] {
  if (!option) return []
  return [
    ...option.values.filter((v) => v.value === DEFAULT),
    ...option.values.filter((v) => v.value !== DEFAULT)
  ]
}

/** Which stop the option is set to. */
function stopOf(stops: AgentOption['values'], option: AgentOption | undefined): number {
  return Math.max(
    0,
    stops.findIndex((v) => v.value === option?.currentValue)
  )
}

/**
 * The thinking effort as ChatGPT's slider: the level's name over a track with
 * a stop per level. Default (the model's own effort) is the first stop.
 *
 * An invisible range input on top takes the pointer, keys and screen readers;
 * the track, fill and thumb under it are drawn, so they can glide between stops.
 *
 * The agent's on/off options for how the model works (Fast mode, Ultracode)
 * are switches under the slider. A switch moves once the agent has taken the
 * change, so one it refuses stays as it was.
 */
export function EffortControls({
  option,
  switches,
  onChange,
  autoFocus = false
}: {
  option?: AgentOption
  switches: AgentOption[]
  onChange: (optionId: string, value: string) => void
  /** Focus the slider: when it is all its menu holds. */
  autoFocus?: boolean
}): React.JSX.Element {
  const stops = effortStops(option)
  const last = stops.length - 1
  /** The stop shown; the agent's answer to a change comes later. */
  const [index, setIndex] = useState(() => stopOf(stops, option))
  /** Where the thumb is while it is dragged, between stops; it settles on the nearest at release. */
  const [drag, setDrag] = useState<number | null>(null)
  /** Whether the pointer is pressed on the slider: only then do its changes count as a drag. */
  const pressed = useRef(false)
  const releaseCleanup = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => releaseCleanup.current?.(), [])

  function choose(next: number): void {
    const clamped = Math.min(last, Math.max(0, next))
    if (!option || clamped === index) return
    setIndex(clamped)
    onChange(option.id, stops[clamped].value)
  }

  function press(): void {
    pressed.current = true
    releaseCleanup.current?.()
    // A drag can end anywhere in the window, not only over the slider.
    const release = (): void => {
      pressed.current = false
      setDrag(null)
      cleanup()
    }
    const cleanup = (): void => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      if (releaseCleanup.current === cleanup) releaseCleanup.current = undefined
    }
    releaseCleanup.current = cleanup
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
  }

  const position = drag ?? index

  return (
    <div className="effort-controls">
      {option && (
        <>
          <div className="effort-name">{stops[index]?.name}</div>
          <div
            className={`effort-slider${drag !== null ? ' dragging' : ''}`}
            style={{ '--effort': last > 0 ? position / last : 0 } as React.CSSProperties}
          >
            <span className="effort-fill" />
            {stops.map((stop, i) => (
              <span
                key={stop.value}
                className={`effort-stop${i <= position ? ' passed' : ''}`}
                style={{ '--at': last > 0 ? i / last : 0 } as React.CSSProperties}
              />
            ))}
            <span className="effort-thumb" />
            <input
              type="range"
              aria-label="Thinking effort"
              aria-valuetext={stops[index]?.name}
              autoFocus={autoFocus}
              min={0}
              max={last}
              step="any"
              value={position}
              onPointerDown={press}
              onChange={(e) => {
                const at = Number(e.target.value)
                if (pressed.current) setDrag(at)
                choose(Math.round(at))
              }}
              onKeyDown={(e) => {
                const step = STEP_KEYS[e.key]
                if (!step) return
                // One stop per key: a free range would move a hundredth of the track.
                e.preventDefault()
                choose(step(index, last))
              }}
            />
          </div>
        </>
      )}
      <EffortSwitches switches={switches} onChange={onChange} />
    </div>
  )
}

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
 * The thinking effort under the models: a button per level the model has, side
 * by side, and the same switches as the slider (EffortControls) has.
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
  const levels = stops.filter((v) => v.value !== DEFAULT)
  return (
    <>
      {option && (
        <div className="setup-row">
          <span>Thinking</span>
          <div className="segments" role="group" aria-label="Thinking effort">
            {stops.map((stop) => (
              <button
                key={stop.value}
                type="button"
                title={stop.description}
                aria-pressed={stop.value === value}
                onClick={() => {
                  setValue(stop.value)
                  if (stop.value !== value) onChange(option.id, stop.value)
                }}
              >
                <LevelBars lit={levels.indexOf(stop) + 1} of={levels.length} />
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

/** An effort option's current level as its signal, for a button that names something else (the model). */
export function EffortLevel({ option }: { option: AgentOption }): React.JSX.Element {
  const levels = option.values.filter((v) => v.value !== DEFAULT)
  const at = levels.findIndex((v) => v.value === option.currentValue)
  return <LevelBars lit={at + 1} of={levels.length} />
}

/**
 * The thinking level as a signal: a bar for each level, rising and rounded,
 * lit up to the current one. Default (the model's own effort) lights none.
 */
function LevelBars({ lit, of }: { lit: number; of: number }): React.JSX.Element {
  const width = 3
  const gap = 2
  const height = 14
  return (
    <svg
      className="level-bars"
      width={of * width + (of - 1) * gap}
      height={height}
      viewBox={`0 0 ${of * width + (of - 1) * gap} ${height}`}
      aria-hidden="true"
    >
      {Array.from({ length: of }, (_, i) => {
        const h = Math.round(height * ((i + 1) / of) * 0.75 + height * 0.25)
        return (
          <rect
            key={i}
            x={i * (width + gap)}
            y={height - h}
            width={width}
            height={h}
            rx={width / 2}
            fill="currentColor"
            opacity={i < lit ? 1 : 0.28}
          />
        )
      })}
    </svg>
  )
}
