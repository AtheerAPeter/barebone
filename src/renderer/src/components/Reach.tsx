import { useLayoutEffect, useRef } from 'react'

/** The chat's rounded corners (--main-radius in styles.css), which the arm leaves clear. */
const CORNER = 28
/** The curve where the arm leaves the chat. */
const FILLET = 16
/** How long the arm keeps watching its row after the last change: longer than any list animation. */
const WATCH_MS = 600

/** One springing number: the hand is quick, the shoulder follows a little behind. */
class Spring {
  value = 0
  private speed = 0
  constructor(
    private readonly stiffness: number,
    private readonly damping: number
  ) {}

  set(value: number): void {
    this.value = value
    this.speed = 0
  }

  /** One step toward the target; whether it has arrived. */
  step(target: number, seconds: number): boolean {
    this.speed += ((target - this.value) * this.stiffness - this.speed * this.damping) * seconds
    this.value += this.speed * seconds
    if (Math.abs(target - this.value) > 0.004 || Math.abs(this.speed) > 0.05) return false
    this.set(target)
    return true
  }
}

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

/** The arm itself: it follows the open row for a while after each `watch`, then rests. */
class Arm {
  private readonly hand = new Spring(170, 17)
  private readonly shoulder = new Spring(70, 14)
  private readonly half = new Spring(170, 26)
  private readonly left = new Spring(170, 26)
  /** From 0, let go, to 1, stretched out to the row. */
  private readonly out = new Spring(210, 29)
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)')
  private row?: Row
  private frame = 0
  private last = 0
  private until = 0

  constructor(
    private readonly nav: HTMLElement,
    private readonly path: SVGPathElement
  ) {
    // There with the first paint, already holding its row.
    const row = openRow(nav)
    if (row) this.hold(row)
    this.out.set(row?.seen ? 1 : 0)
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

  /** At the row at once, without a spring. */
  private hold(row: Row): void {
    this.row = row
    this.hand.set(row.middle)
    this.shoulder.set(row.middle)
    this.half.set(row.half)
    this.left.set(row.left)
  }

  private step = (now: number): void => {
    const row = openRow(this.nav)
    const out = row?.seen ? 1 : 0
    if (this.still.matches) this.out.set(out)
    if (row) {
      // With nothing held, the arm grows straight out to the row.
      if (this.still.matches || this.out.value === 0) this.hold(row)
      // The list moved under it: the hand stays on its row.
      else if (this.row?.id === row.id) this.hand.value += row.middle - this.row.middle
      this.row = row
    }

    const seconds = Math.min(0.033, Math.max(0, now - this.last) / 1000)
    this.last = now
    const arrived = [this.out.step(out, seconds)]
    if (this.row) {
      arrived.push(
        this.hand.step(this.row.middle, seconds),
        this.shoulder.step(this.row.middle, seconds),
        this.half.step(this.row.half, seconds),
        this.left.step(this.row.left, seconds)
      )
    }
    this.draw()
    this.frame = arrived.includes(false) || now < this.until ? requestAnimationFrame(this.step) : 0
  }

  /** Its outline: from the chat's edge along its top to the hand, around it, and back below. */
  private draw(): void {
    const { width, height } = this.nav.getBoundingClientRect()
    const bend = Math.min(60, Math.abs(this.hand.value - this.shoulder.value))
    // Stretched, it gets thinner, and rounder where it leaves the chat.
    const length = (width - this.left.value - bend * 0.35) * Math.min(1, this.out.value)
    if (length < 1) {
      this.path.setAttribute('d', '')
      return
    }
    const grown = Math.min(1, length / 60)
    const half = (this.half.value - bend * 0.09) * grown
    const fillet = (FILLET + bend * 0.4) * grown
    const clear = CORNER + half + fillet
    const from = Math.max(clear, Math.min(height - clear, this.shoulder.value))
    const to = this.hand.value
    const tip = width - length + half
    const neck = Math.max(tip, width - fillet)
    const turn = Math.max(tip, Math.min(neck, (tip + width) / 2 + 20))
    const wrist = Math.max(tip, turn - 20)
    // A pixel under the chat, so no line shows between the two.
    const under = width + 1
    this.path.setAttribute(
      'd',
      `M${under} ${from - half - fillet}H${width}` +
        `Q${width} ${from - half} ${neck} ${from - half}` +
        `C${turn} ${from - half} ${wrist} ${to - half} ${tip} ${to - half}` +
        `A${half} ${half} 0 0 0 ${tip} ${to + half}` +
        `C${wrist} ${to + half} ${turn} ${from + half} ${neck} ${from + half}` +
        `Q${width} ${from + half} ${width} ${from + half + fillet}H${under}z`
    )
  }
}

/**
 * The arm the chat stretches out over the sidebar to hold the open row, in
 * the chat's own color, so the two read as one shape. It springs to a newly
 * opened row, stays on its row as the list moves, and lets go of one that is
 * scrolled away. Drawn under the sidebar's rows, and only while it moves.
 */
export function Reach(): React.JSX.Element {
  const path = useRef<SVGPathElement>(null)
  const arm = useRef<Arm>(null)

  useLayoutEffect(() => {
    const nav = path.current?.closest('nav')
    if (!nav || !path.current) return
    const made = new Arm(nav, path.current)
    arm.current = made
    const resized = new ResizeObserver(made.watch)
    resized.observe(nav)
    nav.addEventListener('scroll', made.watch, { passive: true, capture: true })
    nav.addEventListener('transitionrun', made.watch)
    return () => {
      resized.disconnect()
      nav.removeEventListener('scroll', made.watch, true)
      nav.removeEventListener('transitionrun', made.watch)
      made.stop()
      arm.current = null
    }
  }, [])

  // The sidebar drew again: another row may be open, or the open one elsewhere.
  useLayoutEffect(() => arm.current?.watch())

  return (
    <svg className="reach" aria-hidden="true">
      <path ref={path} />
    </svg>
  )
}
