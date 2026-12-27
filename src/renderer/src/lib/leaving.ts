import { useEffect, useState } from 'react'
import { menusAsSheets } from './touch'

/** How long a phone's sheet takes to sink away: --sheet-time in remote/remote.css. */
const SHEET_EXIT_MS = 420
/** How long a popover or dialog takes to shrink away: --exit in styles.css. */
const EXIT_MS = 170

/** How long what closes stays on screen to go away; no time when less motion is asked for. */
function exitTime(): number {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
  return menusAsSheets() ? SHEET_EXIT_MS : EXIT_MS
}

/** Resolves once a menu that just closed is off the screen, for what would hold it there: a dialog that stops the page. */
export const menuGone = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, exitTime()))

/**
 * What a popover, dialog or sheet shows, kept for it to go away once it is
 * closed: the last value it had (true, a position, a menu's entries), marked
 * as leaving while it shrinks away, or sinks as a phone's sheet, and let go
 * after. What is leaving is to be `inert`: it takes no more clicks or keys.
 */
export function useLeaving<T>(value: T | null | undefined | false): {
  shown: T | undefined
  leaving: boolean
} {
  const current = value === null || value === false ? undefined : value
  const [kept, setKept] = useState<T>()
  // The latest value, remembered as it renders, for when it is gone.
  if (current !== undefined && current !== kept) setKept(current)

  useEffect(() => {
    if (current !== undefined || kept === undefined) return
    const timer = setTimeout(() => setKept(undefined), exitTime())
    return () => clearTimeout(timer)
  }, [current, kept])

  const leaving = current === undefined && kept !== undefined && exitTime() > 0
  return { shown: current ?? (leaving ? kept : undefined), leaving }
}
