import { memo, useEffect, useRef, useState } from 'react'
import { useLeaving } from '../lib/leaving'
import type { AgentId, LimitWindow, UsageLimits } from '../../../shared/types'
import { getCachedLimits, setCachedLimits } from '../lib/chat-cache'
import { useOverlay } from '../lib/overlays'
import { menusAsSheets, touchScreen } from '../lib/touch'
import { useSheetSwipe } from '../lib/gestures'
import { BackIcon } from './icons'

/** From this share of a window on, the meter shows the plan is running out. */
const NEARLY_USED = 80
/** How often limits are read again while the chat is open, for windows that start over. */
const REFRESH_MS = 5 * 60_000
/** Windows that start over sooner than this say how long is left rather than when. */
const SOON_MS = 24 * 60 * 60_000

/** Skip immediate IPC re-fetch on chat switch when limits were read within this window. */
const CACHE_TTL_MS = 60_000

interface LimitsProps {
  chatId: string
  agent: AgentId
  /** The harness source that bills the chat, when the agent has several. */
  source: string | undefined
}

/** What the account the chat runs on has used and has left (main/limits.ts), kept up to date. */
function useLimits({ chatId, agent, source }: LimitsProps): UsageLimits | null {
  // Kept with the account it was read for, so another agent's limits never show while the new ones load.
  const account = `${agent}:${source ?? ''}`
  const cached = getCachedLimits(account)
  const [read, setRead] = useState<{ account: string; limits: UsageLimits | null } | undefined>(
    () => (cached ? { account, limits: cached.limits } : undefined)
  )

  useEffect(() => {
    let current = true
    const load = (): void => {
      window.api
        .limits(chatId)
        .then((limits) => {
          setCachedLimits(account, limits)
          if (current) setRead({ account, limits })
        })
        .catch(() => {})
    }
    const existing = getCachedLimits(account)
    if (!existing || Date.now() - existing.at >= CACHE_TTL_MS) load()
    const off = window.api.onLimitsChanged(load)
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      current = false
      off()
      clearInterval(timer)
    }
  }, [chatId, account])

  return read?.account === account ? read.limits : (cached?.limits ?? null)
}

/** The window with the largest share used. */
const fullestOf = (limits: UsageLimits): LimitWindow | undefined =>
  limits.windows.reduce<LimitWindow | undefined>(
    (most, w) => (!most || w.usedPercent > most.usedPercent ? w : most),
    undefined
  )

/** How many windows the button has room for: the fullest ones, in the plan's order. */
const SHOWN_WINDOWS = 2

/**
 * The account's limits as a card of the chat's setup: a ring with
 * the share used for each of its plan's windows, or its balance. Pressed, it
 * lists every window with when it starts over. Nothing for an agent or
 * provider that reports no limits.
 */
export const LimitsMeter = memo(function LimitsMeter(props: LimitsProps): React.JSX.Element | null {
  const limits = useLimits(props)
  const [open, setOpen] = useState(false)
  /** The list stays while it goes away. */
  const menu = useLeaving(open)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const meterRef = useRef<HTMLButtonElement>(null)
  /** Closed from inside the list: the focus goes back to the meter, which the list hid. */
  const refocus = useRef(false)
  useOverlay(menuRef, Boolean(menu.shown))
  const asSheet = menusAsSheets()
  useSheetSwipe(menuRef, { enabled: open && asSheet, onDismiss: () => setOpen(false) })

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    return () => document.removeEventListener('pointerdown', onPointer)
  }, [open])

  useEffect(() => {
    if (open || !refocus.current) return
    refocus.current = false
    if (!touchScreen) meterRef.current?.focus()
  }, [open])

  function goBack(): void {
    refocus.current = true
    setOpen(false)
  }

  if (!limits) return null
  const fullest = [...limits.windows]
    .sort((a, b) => b.usedPercent - a.usedPercent)
    .slice(0, SHOWN_WINDOWS)

  return (
    <div
      className="limits"
      ref={rootRef}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          // Handled: closing the list must not also close the model's menu or stop the agent.
          event.preventDefault()
          event.stopPropagation()
          goBack()
        }
      }}
    >
      <button
        ref={meterRef}
        type="button"
        className="picker-button limits-meter"
        aria-expanded={open}
        title={`${limits.account}: usage`}
        onClick={() => setOpen(true)}
      >
        {fullest.length > 0
          ? limits.windows
              .filter((w) => fullest.includes(w))
              .map((w) => (
                <span key={w.name}>
                  <Ring window={w} />
                  <b>{Math.round(w.usedPercent)}%</b>
                  <small>{w.name}</small>
                </span>
              ))
          : limits.balance}
      </button>
      {menu.shown && (
        <div
          className={`picker-menu limits-menu${menu.leaving ? ' leaving' : ''}`}
          role="dialog"
          inert={menu.leaving}
          aria-label={`${limits.account} usage`}
          ref={menuRef}
        >
          {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
          <div className="limits-account">
            <button
              type="button"
              className="icon-btn"
              title="Back"
              autoFocus={!touchScreen}
              onClick={goBack}
            >
              <BackIcon width={22} height={22} />
            </button>
            {limits.account}
          </div>
          <LimitsWindows limits={limits} />
          {limits.balance && <div className="limits-balance">{limits.balance}</div>}
        </div>
      )}
    </div>
  )
})

/** Every window of the plan: its share as a bar, and when it starts over. */
function LimitsWindows({ limits }: { limits: UsageLimits }): React.JSX.Element {
  return (
    <>
      {limits.windows.map((w) => (
        <div key={w.name} className={`limits-window${nearlyUsed(w) ? ' full' : ''}`}>
          <div className="limits-row">
            <span>{w.name}</span>
            <span className="limits-used">{Math.round(w.usedPercent)}% used</span>
          </div>
          <div className="limits-bar">
            <span style={{ width: `${clamped(w.usedPercent)}%` }} />
          </div>
          {w.resetsAt && <small>Resets {resetTime(w.resetsAt)}</small>}
        </div>
      ))}
    </>
  )
}

/** A ring on the model's button once the plan is running out; until then the menu tells. */
export function LimitsWarning(props: LimitsProps): React.JSX.Element | null {
  const limits = useLimits(props)
  const fullest = limits && fullestOf(limits)
  if (!fullest || !nearlyUsed(fullest)) return null
  return (
    <span
      className="limits-warning"
      title={`${fullest.name}: ${Math.round(fullest.usedPercent)}% used`}
    >
      <Ring window={fullest} />
    </span>
  )
}

/** One window's share, as a ring. */
function Ring({ window: w }: { window: LimitWindow }): React.JSX.Element {
  const radius = 6
  const round = 2 * Math.PI * radius
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={nearlyUsed(w) ? 'full' : undefined}
    >
      <circle cx="8" cy="8" r={radius} className="limits-track" />
      <circle
        cx="8"
        cy="8"
        r={radius}
        className="limits-fill"
        strokeDasharray={`${(clamped(w.usedPercent) / 100) * round} ${round}`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  )
}

const nearlyUsed = (w: LimitWindow): boolean => w.usedPercent >= NEARLY_USED

const clamped = (percent: number): number => Math.min(100, Math.max(0, percent))

/** "in 3 h 20 min" within a day, else "Nov 20, 2:00 AM". */
function resetTime(ms: number): string {
  const left = ms - Date.now()
  if (left <= 0) return 'now'
  if (left < SOON_MS) {
    const minutes = Math.ceil(left / 60_000)
    const hours = Math.floor(minutes / 60)
    return hours > 0 ? `in ${hours} h ${minutes % 60} min` : `in ${minutes} min`
  }
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}
