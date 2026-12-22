/** Gap between a picker's button and its menu, plus the space kept from the window's edge. */
const MARGIN = 10 + 12

export interface MenuPlacement {
  side: 'above' | 'below'
  /** The height the menu may take on that side, in px. */
  room: number
  /** How far down over its button the menu reaches, in px, when the room above is too little for it. */
  drop?: number
}

/**
 * Where a picker's menu opens: on the side of its button with more room, and
 * no taller than that, so the window never cuts it off. The pickers sit under
 * the composer, which is at the window's bottom in a chat and mid-window in an
 * empty one.
 */
export function menuPlacement(anchor: HTMLElement): MenuPlacement {
  const rect = anchor.getBoundingClientRect()
  const above = rect.top - MARGIN
  const below = window.innerHeight - rect.bottom - MARGIN
  return below > above ? { side: 'below', room: below } : { side: 'above', room: above }
}

/** The top bar's height and a gap: how near the window's top a large menu comes. */
const TOP = 56

/** From this height on a large menu shows enough, so it keeps to the room above the composer. */
const ENOUGH = 560

/**
 * Where a large menu opens: over the composer. In a new chat, whose composer
 * is mid-window, and in a low window it reaches down over the composer rather
 * than be cut to the little room above it.
 */
export function largeMenuPlacement(composer: HTMLElement, height: number): MenuPlacement {
  const above = composer.getBoundingClientRect().top - 10 - TOP
  const room = Math.min(height, above >= ENOUGH ? above : window.innerHeight - TOP - 12)
  return { side: 'above', room, drop: Math.max(0, room - above) }
}

/** The menu element's props for a placement (see .picker-menu in styles.css). */
export function placementProps(placement: MenuPlacement): {
  'data-side': MenuPlacement['side']
  style: React.CSSProperties
} {
  return {
    'data-side': placement.side,
    style: {
      '--menu-room': `${placement.room}px`,
      '--menu-drop': `${placement.drop ?? 0}px`
    } as React.CSSProperties
  }
}
