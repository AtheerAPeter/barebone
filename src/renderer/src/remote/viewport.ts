/**
 * While the phone's keyboard is up, the page ends where the keys begin, and
 * stays in view.
 *
 * Without the keyboard, CSS has the page's height (remote.css). With it, only
 * the visual viewport knows where the keys start: its height becomes the
 * page's (--above-keyboard), so the composer sits on the keys. The page itself
 * never scrolls (the chat scrolls inside it): iOS scrolls it up to show the
 * field being typed into, which would push the header behind the notch.
 */
export function followViewport(): void {
  // Older iOS Home Screen icons keep the translucent status bar they were
  // installed with. Let iOS reserve that area instead of drawing the chat
  // under its blur. The matching CSS safe-area inset then becomes zero.
  if ('standalone' in navigator && navigator.standalone) {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    if (meta) meta.content = meta.content.replace('viewport-fit=cover', 'viewport-fit=contain')
  }

  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement

  const update = (): void => {
    // The keyboard is up when it covers a good part of the layout viewport (the
    // root's clientHeight, which it does not shrink).
    const keyboard = root.clientHeight - viewport.height > 120
    root.classList.toggle('keyboard-open', keyboard)
    if (keyboard) root.style.setProperty('--above-keyboard', `${viewport.height}px`)
    else root.style.removeProperty('--above-keyboard')
    if (window.scrollY !== 0 || viewport.offsetTop !== 0) window.scrollTo(0, 0)
  }

  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  update()
}
