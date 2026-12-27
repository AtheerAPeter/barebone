import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useOverlay } from '../lib/overlays'
import { menusAsSheets } from '../lib/touch'
import { useLeaving } from '../lib/leaving'
import { useSheetSwipe } from '../lib/gestures'
import { MoreIcon } from './icons'

export interface RowMenuItem {
  name: string
  danger?: boolean
  /** A key that does the same elsewhere, shown at the item's end. */
  shortcut?: string
  onSelect: () => void
}

/**
 * A row's ⋮ button and its menu. The menu is fixed to the window, so the
 * scrolling sidebar cannot clip it; near the bottom it opens upward. It sits
 * on the body, not in the row: a row is a stacking context of its own, in which the menu would go under the rows
 * after it.
 */
export function RowMenu({
  label,
  items
}: {
  label: string
  items: RowMenuItem[]
}): React.JSX.Element {
  const [at, setAt] = useState<React.CSSProperties>()
  /** Where the menu is, kept while it goes away. */
  const menu = useLeaving(at)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const asSheet = menusAsSheets()
  useOverlay(menuRef, Boolean(menu.shown))
  useSheetSwipe(menuRef, { enabled: Boolean(at) && asSheet, onDismiss: () => setAt(undefined) })

  useEffect(() => {
    if (!at) return
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setAt(undefined)
      }
    }
    // Capture phase, and handled: closing the menu must not also stop the agent.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setAt(undefined)
    }
    document.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [at])

  function toggle(button: HTMLElement): void {
    if (at) return setAt(undefined)
    // On a phone it is a sheet along the bottom (remote/remote.css), not by the button.
    if (menusAsSheets()) return setAt({})
    const rect = button.getBoundingClientRect()
    const right = window.innerWidth - rect.right
    const roomBelow = window.innerHeight - rect.bottom
    setAt(
      roomBelow > MENU_ROOM
        ? {
            top: rect.bottom + 4,
            right,
            transformOrigin: `calc(100% - ${rect.width / 2}px) -${rect.height / 2}px`
          }
        : {
            bottom: window.innerHeight - rect.top + 4,
            right,
            transformOrigin: `calc(100% - ${rect.width / 2}px) calc(100% + ${rect.height / 2}px)`
          }
    )
  }

  return (
    <div
      className={`row-menu${at ? ' open' : ''}`}
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        className="icon-btn small"
        title={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(at)}
        onClick={(e) => toggle(e.currentTarget)}
      >
        <MoreIcon width={14} height={14} />
      </button>
      {menu.shown &&
        createPortal(
          <div
            className={`menu${asSheet ? ' sheet' : ''}${menu.leaving ? ' leaving' : ''}`}
            role="menu"
            inert={menu.leaving}
            style={menu.shown}
            ref={menuRef}
          >
            {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
            {items.map((item) => (
              <button
                key={item.name}
                role="menuitem"
                className={item.danger ? 'danger' : undefined}
                autoFocus={item === items[0] && !menusAsSheets()}
                onClick={() => {
                  // Closed before the item runs, which may open something of its own.
                  flushSync(() => setAt(undefined))
                  item.onSelect()
                }}
              >
                {item.name}
                {item.shortcut && !menusAsSheets() && <kbd>{item.shortcut}</kbd>}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}

/** Space a row menu needs below its button to open downward. */
const MENU_ROOM = 120
