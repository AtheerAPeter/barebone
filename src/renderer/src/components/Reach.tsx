import { useLayoutEffect, useRef } from 'react'

/** The chat's rounded corners (--main-radius in styles.css), which the arm leaves clear. */
const CORNER = 28
/** The curve where the arm leaves the chat. */
const FILLET = 16
/** How long the arm keeps watching its row after the last change: longer than any list animation. */
const WATCH_MS = 600

/** How quickly an arm comes out, and goes back in: most of the way there in twice this. */
const OUT_MS = 60
const IN_MS = 38
/** How far the last arm is still out when the next one starts to come. */
const HANDOVER = 0.35

interface Row {
  id: string
  left: number
  middle: number
  half: number
  /** Whole in its list; one scrolled out of it is let go of. */
  seen: boolean
}

/** The open chat's or view's row, measured within the sidebar. */
function openRow(nav: HTMLElement): Row | undefined {
  const box = nav.getBoundingClientRect()
  const rows = [
    // While a keyboard switch goes over the chats from another view, the highlighted chat.
    ...nav.querySelectorAll<HTMLElement>('.chat-row.selected'),
    ...nav.querySelectorAll<HTMLElement>('.side-nav-row.on')
  ]
  for (const row of rows) {
    // In a closed folder, or under a closed lead: there is nothing to see to hold.
    if (row.closest('.collapse:not(.open)')) continue
    const rect = row.getBoundingClientRect()
    const list = row.closest('.sidebar-scroll')?.getBoundingClientRect()
    return {
      id: row.dataset.chat ?? row.dataset.bot ?? row.innerText,
      left: rect.left - box.left,
      middle: rect.top - box.top + rect.height / 2,
      half: rect.height / 2,
      seen: !list || (rect.top >= list.top - 2 && rect.bottom <= list.bottom + 2)
    }
  }
  return undefined
}

/** One arm: the row it holds, and how far it is out, from 0, all in the chat, to 1, at the row. */
interface Arm {
  row: Row
  out: number
}

/**
 * The chat's arms: the one at the open row, and any still going back in from
 * the row before. They move for a while after each `watch`, then rest.
 */
class Arms {
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)')
  private arms: Arm[] = []
  private frame = 0
  private last = 0
  private until = 0

  constructor(
    private readonly nav: HTMLElement,
    private readonly path: SVGPathElement
  ) {
    // There with the first paint, already at its row.
    const row = openRow(nav)
    if (row) this.arms = [{ row, out: row.seen ? 1 : 0 }]
    this.draw()
  }

  /** Follow the row for as long as what just changed may still move it. */
  watch = (): void => {
    const now = performance.now()
    this.until = now + WATCH_MS
    if (this.frame) return
    this.last = now
    this.frame = requestAnimationFrame(this.step)
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private step = (now: number): void => {
    const passed = Math.min(40, Math.max(0, now - this.last))
    this.last = now
    const row = openRow(this.nav)
    let held = this.arms.find((arm) => arm.row.id === row?.id)
    if (row && held) held.row = row
    else if (row) this.arms.push((held = { row, out: 0 }))

    let moving = false
    for (const arm of this.arms) {
      const target = arm === held && arm.row.seen ? 1 : 0
      // The last one goes in first, so the arm is never at two rows.
      const waits = target === 1 && this.arms.some((other) => other !== arm && other.out > HANDOVER)
      if (this.still.matches) arm.out = target
      else if (!waits) arm.out = eased(arm.out, target, passed / (target ? OUT_MS : IN_MS))
      moving ||= arm.out !== target
    }
    this.arms = this.arms.filter((arm) => arm === held || arm.out > 0)
    this.draw()
    this.frame = moving || now < this.until ? requestAnimationFrame(this.step) : 0
  }

  private draw(): void {
    const { width, height } = this.nav.getBoundingClientRect()
    this.path.setAttribute('d', this.arms.map((arm) => outline(arm, width, height)).join(''))
  }
}

/** Closer to the target, quickly at first and then slower, never past it. */
function eased(from: number, to: number, time: number): number {
  const value = to + (from - to) * Math.exp(-time)
  return Math.abs(value - to) < 0.002 ? to : value
}

/** An arm's outline: from the chat's edge along its top to the row, around its end, and back below. */
function outline({ row, out }: Arm, width: number, height: number): string {
  const length = (width - row.left) * out
  if (length < 1) return ''
  // Short, as it comes out or goes in, it is slim too.
  const grown = Math.min(1, length / 48)
  const half = row.half * grown
  const fillet = FILLET * grown
  // It leaves the chat beside its row, but clear of the chat's round corners.
  const clear = CORNER + half + fillet
  const from = Math.max(clear, Math.min(height - clear, row.middle))
  const to = row.middle
  const tip = width - length + half
  const neck = Math.max(tip, width - fillet)
  const mid = (tip + neck) / 2
  // A pixel under the chat, so no line shows between the two.
  const under = width + 1
  return (
    `M${under} ${from - half - fillet}H${width}` +
    `Q${width} ${from - half} ${neck} ${from - half}` +
    `C${mid} ${from - half} ${mid} ${to - half} ${tip} ${to - half}` +
    `A${half} ${half} 0 0 0 ${tip} ${to + half}` +
    `C${mid} ${to + half} ${mid} ${from + half} ${neck} ${from + half}` +
    `Q${width} ${from + half} ${width} ${from + half + fillet}H${under}z`
  )
}

/**
 * The arm the chat reaches over the sidebar with to hold the open row, in the
 * chat's own color, so the two read as one shape. When another row is opened
 * it goes back into the chat and comes out there, never across the list. It
 * stays on its row as the list moves, and lets go of one scrolled away. Drawn
 * under the sidebar's rows, and only while it moves.
 */
export function Reach(): React.JSX.Element {
  const path = useRef<SVGPathElement>(null)
  const arms = useRef<Arms>(null)

  useLayoutEffect(() => {
    const nav = path.current?.closest('nav')
    if (!nav || !path.current) return
    const made = new Arms(nav, path.current)
    arms.current = made
    const resized = new ResizeObserver(made.watch)
    resized.observe(nav)
    nav.addEventListener('scroll', made.watch, { passive: true, capture: true })
    nav.addEventListener('transitionrun', made.watch)
    return () => {
      resized.disconnect()
      nav.removeEventListener('scroll', made.watch, true)
      nav.removeEventListener('transitionrun', made.watch)
      made.stop()
      arms.current = null
    }
  }, [])

  // The sidebar drew again: another row may be open, or the open one elsewhere.
  useLayoutEffect(() => arms.current?.watch())

  return (
    <svg className="reach" aria-hidden="true">
      <path ref={path} />
    </svg>
  )
}
