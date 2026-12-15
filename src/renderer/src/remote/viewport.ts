/**
 * Keeps the page the size of what the phone shows, and in view.
 *
 * CSS alone gets this wrong on iOS: installed on the home screen, 100lvh can be
 * taller than the screen shows, which hides the controls under the composer,
 * and when the keyboard opens iOS scrolls the whole page up to show the field,
 * which pushes the header behind the notch. The visual viewport is what is
 * actually on screen, so the page takes its height (--viewport-height) and
 * the page itself never scrolls: the chat scrolls inside it.
 */
export function followViewport(): void {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement

  const update = (): void => {
    root.style.setProperty('--viewport-height', `${viewport.height}px`)
    // The keyboard is open when it covers a good part of the layout viewport (the
    // root's clientHeight, which it does not shrink); the composer then sits on it.
    root.classList.toggle('keyboard-open', root.clientHeight - viewport.height > 120)
    if (window.scrollY !== 0 || viewport.offsetTop !== 0) window.scrollTo(0, 0)
  }

  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  update()
}
