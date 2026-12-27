/** How long the view takes to catch up with the end, about, in seconds. */
const EASE = 0.09

/**
 * Keeps a scroll view at its end as what is in it grows, gliding there rather
 * than hopping a line at a time. A jump of more than a screen (a chat that just
 * opened) is made at once.
 */
export class Follow {
  private frame = 0
  private last = 0
  /** Where it last scrolled to: anywhere above is the user's doing. */
  private at = 0

  toEnd(el: HTMLElement): void {
    const left = el.scrollHeight - el.clientHeight - el.scrollTop
    if (
      left > el.clientHeight ||
      document.hidden ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      this.stop()
      el.scrollTop = el.scrollHeight
      return
    }
    if (this.frame || left < 1) return
    this.at = el.scrollTop
    this.last = performance.now()
    const step = (now: number): void => {
      if (el.scrollTop < this.at - 2) return this.stop()
      const end = el.scrollHeight - el.clientHeight
      const time = Math.min(Math.max(now - this.last, 0), 64) / 1000
      this.last = now
      // From its own place, not scrollTop, which drops fractions of a pixel.
      this.at += (end - this.at) * (1 - Math.exp(-time / EASE))
      if (end - this.at < 0.5) this.at = end
      el.scrollTop = this.at
      this.frame = this.at === end ? 0 : requestAnimationFrame(step)
    }
    this.frame = requestAnimationFrame(step)
  }

  /** Whether the view is where this put it, on its way to the end. */
  owns(el: HTMLElement): boolean {
    return this.frame !== 0 && el.scrollTop >= this.at - 2
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}
