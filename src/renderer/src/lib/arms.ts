import { useLayoutEffect, useRef, type RefObject } from 'react'

/** How long the arms keep watching after the last change: longer than any list animation. */
const WATCH_MS = 600

/** How quickly an arm comes out, and goes back in: most of the way there in twice this. */
const OUT_MS = 60
const IN_MS = 38
/** How far the last arm is still out when the next one starts to come. */
const HANDOVER = 0.35

/** What an arm holds, the open one of a list, measured within the element the arms are drawn in. */
export interface Held {
  id: string
  left: number
  middle: number
  half: number
  /** Whole in its list; one scrolled out of it is let go of. */
  seen: boolean
}

/** How a kind of arm finds what to hold, and its outline when it is `out`, from 0 to 1, of its way there. */
export interface ArmKind {
  open: (box: HTMLElement) => Held | undefined
  outline: (held: Held, out: number, width: number, height: number) => string
}

/** Measure an element within the box, seen while it is whole in its scrolling list. */
export function measure(box: HTMLElement, el: HTMLElement, id: string, list: Element | null): Held {
  const outer = box.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  const area = list?.getBoundingClientRect()
  return {
    id,
    left: rect.left - outer.left,
    middle: rect.top - outer.top + rect.height / 2,
    half: rect.height / 2,
    seen: !area || (rect.top >= area.top - 2 && rect.bottom <= area.bottom + 2)
  }
}

interface Arm {
  held: Held
  out: number
}

/**
 * The arm at the open one of a list, and any still going back in from the one
 * before. They move for a while after each `watch`, then rest.
 */
class Arms {
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)')
  private arms: Arm[] = []
  private frame = 0
  private last = 0
  private until = 0
  private drawn = ''

  constructor(
    private readonly box: HTMLElement,
    private readonly path: SVGPathElement,
    private readonly kind: ArmKind
  ) {
    // There with the first paint, already in place.
    const held = kind.open(box)
    if (held) this.arms = [{ held, out: held.seen ? 1 : 0 }]
    this.draw()
  }

  /** Follow what is open for as long as what just changed may still move it. */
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
    const open = this.kind.open(this.box)
    let current = this.arms.find((arm) => arm.held.id === open?.id)
    if (open && current) current.held = open
    else if (open) this.arms.push((current = { held: open, out: 0 }))

    let moving = false
    for (const arm of this.arms) {
      const target = arm === current && arm.held.seen ? 1 : 0
      // The last one goes in first, so there are never two.
      const waits = target === 1 && this.arms.some((other) => other !== arm && other.out > HANDOVER)
      if (this.still.matches) arm.out = target
      else if (!waits) arm.out = eased(arm.out, target, passed / (target ? OUT_MS : IN_MS))
      moving ||= arm.out !== target
    }
    this.arms = this.arms.filter((arm) => arm === current || arm.out > 0)
    this.draw()
    this.frame = moving || now < this.until ? requestAnimationFrame(this.step) : 0
  }

  private draw(): void {
    const { width, height } = this.box.getBoundingClientRect()
    const outline = this.arms
      .map(({ held, out }) => this.kind.outline(held, out, width, height))
      .join('')
    // Setting even the same outline has the window drawn again.
    if (outline === this.drawn) return
    this.drawn = outline
    this.path.setAttribute('d', outline)
  }
}

/** Closer to the target, quickly at first and then slower, never past it. */
function eased(from: number, to: number, time: number): number {
  const value = to + (from - to) * Math.exp(-time)
  return Math.abs(value - to) < 0.002 ? to : value
}

/** Draw arms of a kind into a path, over the whole element its <svg> is in. */
export function useArms(kind: ArmKind): RefObject<SVGPathElement | null> {
  const path = useRef<SVGPathElement>(null)
  const arms = useRef<Arms>(null)

  useLayoutEffect(() => {
    const box = path.current?.ownerSVGElement?.parentElement
    if (!box || !path.current) return
    const made = new Arms(box, path.current, kind)
    arms.current = made
    const resized = new ResizeObserver(made.watch)
    resized.observe(box)
    box.addEventListener('scroll', made.watch, { passive: true, capture: true })
    box.addEventListener('transitionrun', made.watch)
    return () => {
      resized.disconnect()
      box.removeEventListener('scroll', made.watch, true)
      box.removeEventListener('transitionrun', made.watch)
      made.stop()
      arms.current = null
    }
  }, [kind])

  // The list drew again: another may be open, or the open one elsewhere.
  useLayoutEffect(() => arms.current?.watch())

  return path
}
