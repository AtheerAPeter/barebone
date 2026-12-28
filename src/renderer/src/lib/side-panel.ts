/** The narrowest the chat gets by dragging a side panel's divider (.main in styles.css). */
export const CHAT_MIN_WIDTH = 420
/** A side panel's own narrowest. */
export const PANEL_MIN_WIDTH = 320

/**
 * Drag the divider left of a side panel (the browser, the code panel): the
 * panel takes the width the chat gives up, down to the chat's narrowest.
 */
export function dragDivider(
  event: React.PointerEvent,
  chat: HTMLElement | null,
  onResize: (width: number) => void,
  { onEnd }: { onEnd?: () => void } = {}
): void {
  event.preventDefault()
  const chatLeft = chat?.getBoundingClientRect().left ?? 0
  const stop = (): void => {
    onEnd?.()
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    window.removeEventListener('blur', stop)
  }
  const onMove = (e: PointerEvent): void => {
    const next = window.innerWidth - Math.max(e.clientX, chatLeft + CHAT_MIN_WIDTH)
    onResize(Math.max(next, PANEL_MIN_WIDTH))
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
  window.addEventListener('blur', stop)
}
