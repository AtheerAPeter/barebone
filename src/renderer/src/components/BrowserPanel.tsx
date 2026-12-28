import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { BROWSER_SIZES } from '../../../shared/types'
import type { BrowserSize, BrowserState, BrowserTab } from '../../../shared/types'
import { useLeaving } from '../lib/leaving'
import { onLookApplied } from '../lib/look'
import type { MenuAt } from '../lib/menus'
import { onOverlays, overlaysCover, useOverlay } from '../lib/overlays'
import { shortcut } from '../lib/platform'
import { dragDivider } from '../lib/side-panel'
import { Bridge } from './Bridge'
import { PopupMenu } from './PopupMenu'
import {
  BackIcon,
  ChevronDownIcon,
  CloseIcon,
  DesktopIcon,
  FitIcon,
  ForwardIcon,
  GlobeIcon,
  InfoIcon,
  LockIcon,
  MoreIcon,
  PhoneIcon,
  PlusIcon,
  ReloadIcon,
  SearchIcon
} from './icons'

interface BrowserPanelProps {
  /** The whole view rather than a panel beside a chat: the user's own browser (Browser in the sidebar). */
  full?: boolean
  /** Beside a chat: its width, which its divider sets. */
  width?: number
  onResize?: (width: number) => void
  onClose: () => void
  /** The chat pane left of the panel, whose width the divider sets. */
  chatRef?: React.RefObject<HTMLElement | null>
  /** Shown first in the toolbar, as the sidebar button where no top bar has it. */
  leading?: React.ReactNode
}

/**
 * The page itself is a native WebContentsView owned by the main process. This
 * component draws the tabs and the toolbar, and reports where the view should sit.
 * Beside a chat it is a sheet of its own, and the tabs stand in the gap between
 * the two; as a whole view, the tabs stand on the sheet.
 */
export function BrowserPanel({
  full = false,
  width,
  onResize,
  onClose,
  chatRef,
  leading
}: BrowserPanelProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<BrowserState>()
  /** The text being typed in the address bar; null shows the current page URL. */
  const [draft, setDraft] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  /** A picture of the page, shown in its place while a popup reaches into the panel. */
  const [still, setStill] = useState<string>()
  /** The picture is on screen, so the page can be parked without a gap. */
  const [stillShown, setStillShown] = useState(false)
  const covered = useSyncExternalStore(onOverlays, () =>
    viewportRef.current ? overlaysCover(viewportRef.current) : false
  )
  const addressRef = useRef<HTMLInputElement>(null)
  /** The find bar's words while it is open; undefined while it is closed. */
  const [findText, setFindText] = useState<string>()
  const findRef = useRef<HTMLInputElement>(null)
  /** What the find found: the match picked (from 1) and how many there are. */
  const [found, setFound] = useState<{ active: number; matches: number }>()

  // The Browser menu's keys that act in the window: the address bar and the find bar.
  useEffect(
    () =>
      window.api.onMenu((command) => {
        if (command === 'browser-address') {
          addressRef.current?.focus()
          addressRef.current?.select()
        } else if (command === 'browser-find') {
          setFindText((text) => text ?? '')
          // Once the bar is drawn.
          requestAnimationFrame(() => findRef.current?.select())
        } else if (command === 'browser-find-next' || command === 'browser-find-previous') {
          const text = findRef.current?.value
          if (text) window.api.browser.find(text, command === 'browser-find-next', true)
        }
      }),
    []
  )

  useEffect(() => window.api.browser.onFound(setFound), [])

  function closeFind(): void {
    setFindText(undefined)
    setFound(undefined)
    window.api.browser.stopFind()
  }

  useEffect(() => {
    window.api.browser.getState().then(setState)
    return window.api.browser.onState(setState)
  }, [])

  // Where the page sits, for as long as the panel is open.
  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const report = (): void => {
      const r = el.getBoundingClientRect()
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0
      window.api.browser.setBounds({
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        radius
      })
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    window.addEventListener('resize', report)
    // The user's look can move the panel without resizing it.
    const offLook = onLookApplied(report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
      offLook()
      window.api.browser.setBounds(null)
    }
  }, [])

  // The native page is drawn over all HTML, popups included. While one reaches
  // into the panel, a picture of the page takes its place and the page is parked.
  useEffect(() => {
    if (!covered) return
    let current = true
    window.api.browser.capture().then((image) => {
      if (!current) return
      if (image) setStill(image)
      // No page in the panel: nothing to picture, but one that opens meanwhile stays parked.
      else setStillShown(true)
    })
    return () => {
      current = false
      setStill(undefined)
      setStillShown(false)
    }
  }, [covered])

  // Park the page for a popup, and mid-drag, where the native view would swallow
  // pointer events. Parking is not closing: the page stays loaded.
  const parked = dragging || stillShown
  useLayoutEffect(() => {
    if (!parked) return
    window.api.browser.setHidden(true)
    return () => window.api.browser.setHidden(false)
  }, [parked])

  /** Drag the divider, which stops at the chat's narrowest. */
  function startDrag(event: React.PointerEvent): void {
    if (!chatRef || !onResize) return
    setDragging(true)
    dragDivider(event, chatRef.current, onResize, { onEnd: () => setDragging(false) })
  }

  return (
    <aside
      className={`side-panel browser-panel${full ? ' full' : ''}`}
      style={full ? undefined : { width }}
    >
      <div className="browser-rail">
        {!full && <Bridge />}
        <div className="rail-tabs" role="tablist" aria-orientation="vertical">
          {state?.tabs.map((tab) => (
            <RailTab key={tab.id} tab={tab} active={tab.id === state.activeTab} />
          ))}
        </div>
        <button
          className="icon-btn small"
          title="New tab"
          onClick={() => window.api.browser.newTab()}
        >
          <PlusIcon width={14} height={14} />
        </button>
      </div>
      {/* After the gap, which drags the window: where the two overlap, the later one has the pointer. */}
      {!full && <div className="panel-resize" onPointerDown={startDrag} />}
      <div className="browser-sheet">
        <div className="panel-toolbar">
          {leading}
          <button
            className="icon-btn"
            title="Back"
            disabled={!state?.canGoBack}
            onClick={() => window.api.browser.back()}
          >
            <BackIcon />
          </button>
          <button
            className="icon-btn"
            title="Forward"
            disabled={!state?.canGoForward}
            onClick={() => window.api.browser.forward()}
          >
            <ForwardIcon />
          </button>
          {state?.loading ? (
            <button
              className="icon-btn"
              title={`Stop (${shortcut('.')})`}
              onClick={() => window.api.browser.stop()}
            >
              <CloseIcon />
            </button>
          ) : (
            <button
              className="icon-btn"
              title={`Reload (${shortcut('R')})`}
              onClick={() => window.api.browser.reload()}
            >
              <ReloadIcon />
            </button>
          )}
          <form
            className="address"
            onSubmit={(e) => {
              e.preventDefault()
              if (draft) window.api.browser.navigate(draft)
              e.currentTarget.querySelector('input')?.blur()
            }}
          >
            {draft === null && state?.url && <SiteSecurity url={state.url} />}
            <input
              ref={addressRef}
              // The site's name until clicked, as Safari shows it; the whole address to edit.
              value={draft ?? siteName(state?.url ?? '')}
              spellCheck={false}
              onFocus={(e) => {
                const input = e.currentTarget
                setDraft(state?.url ?? '')
                // Once the whole address is in the field.
                requestAnimationFrame(() => input.select())
              }}
              onBlur={() => setDraft(null)}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Search or enter address"
            />
          </form>
          {state?.viewport && <ViewportChip viewport={state.viewport} size={state.size} />}
          {state?.size && <SizeButton size={state.size} />}
          <button
            className="icon-btn"
            title="More"
            aria-haspopup="menu"
            onClick={(e) => {
              // A native menu, opened under the button.
              const r = e.currentTarget.getBoundingClientRect()
              window.api.browser.showMenu(r.left, r.bottom + 4)
            }}
          >
            <MoreIcon />
          </button>
          {/* Browser in the sidebar is left from the sidebar, as any view is. */}
          {!full && (
            <button
              className="icon-btn"
              title={`Close browser (${shortcut('B', true)})`}
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          )}
        </div>
        {findText !== undefined && (
          // Under the toolbar, not over the page: the page is drawn above all HTML.
          <div className="find-bar">
            <SearchIcon width={14} height={14} />
            <input
              ref={findRef}
              autoFocus
              value={findText}
              placeholder="Find in page"
              spellCheck={false}
              onChange={(e) => {
                setFindText(e.target.value)
                if (e.target.value) window.api.browser.find(e.target.value, true, false)
                else {
                  setFound(undefined)
                  window.api.browser.stopFind()
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  closeFind()
                } else if (e.key === 'Enter' && findText) {
                  e.preventDefault()
                  window.api.browser.find(findText, !e.shiftKey, true)
                }
              }}
            />
            {findText && found && (
              <span className="find-count">
                {found.matches ? `${found.active} of ${found.matches}` : 'No matches'}
              </span>
            )}
            <button
              className="icon-btn small find-previous"
              title={`Previous (${shortcut('G', true)})`}
              disabled={!found?.matches}
              onClick={() => findText && window.api.browser.find(findText, false, true)}
            >
              <ChevronDownIcon width={14} height={14} />
            </button>
            <button
              className="icon-btn small"
              title={`Next (${shortcut('G')})`}
              disabled={!found?.matches}
              onClick={() => findText && window.api.browser.find(findText, true, true)}
            >
              <ChevronDownIcon width={14} height={14} />
            </button>
            <button className="label-btn" onClick={closeFind}>
              Done
            </button>
          </div>
        )}
        <div className="browser-viewport" ref={viewportRef}>
          {still && (
            <img
              // A new element per picture, so a load always belongs to the current one.
              key={still}
              className="browser-still"
              // The picture has the display's pixels; at this density it covers
              // just the page, also a page shown smaller than the panel.
              srcSet={`${still} ${devicePixelRatio}x`}
              alt=""
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget
                // Park the page once the picture has been painted under it.
                requestAnimationFrame(() => {
                  if (img.isConnected) setStillShown(true)
                })
              }}
            />
          )}
        </div>
      </div>
    </aside>
  )
}

/** A tab in the gap: its page's icon. Under the pointer, its name shows beside it and it can be closed. */
function RailTab({ tab, active }: { tab: BrowserTab; active: boolean }): React.JSX.Element {
  /** Where the tab is, while the pointer is on it. */
  const [at, setAt] = useState<DOMRect>()
  const ref = useRef<HTMLDivElement>(null)
  const close = (): void => void window.api.browser.closeTab(tab.id)
  // A tab opened or picked from elsewhere (an agent, a link, a key) comes into view.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <div
      ref={ref}
      role="tab"
      aria-selected={active}
      aria-label={tab.title || tab.url || 'New tab'}
      data-tab={tab.id}
      className={`rail-tab${active ? ' active' : ''}${tab.controlled ? ' controlled' : ''}`}
      onPointerEnter={(e) => setAt(e.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => setAt(undefined)}
      onClick={() => {
        window.api.browser.selectTab(tab.id)
        // Its name may lie over the page, which waits for it to go.
        setAt(undefined)
      }}
      // The middle button closes a tab, as in other browsers.
      onAuxClick={(e) => {
        if (e.button === 1) close()
      }}
    >
      <TabIcon tab={tab} />
      <button
        className="rail-tab-close"
        aria-label="Close tab"
        onClick={(e) => {
          e.stopPropagation()
          close()
        }}
      >
        <CloseIcon width={8} height={8} />
      </button>
      {at && <TabName tab={tab} at={at} />}
    </div>
  )
}

/** The room a tab's name needs beside it (.tab-name in styles.css). */
const NAME_WIDTH = 260

/**
 * A tab's name and address, left of it: the page on its right is drawn over
 * all HTML. With no room there it goes over the page, which steps aside.
 */
function TabName({ tab, at }: { tab: BrowserTab; at: DOMRect }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useOverlay(ref, true)
  const beside =
    at.left > NAME_WIDTH ? { right: window.innerWidth - at.left + 8 } : { left: at.right + 8 }
  return createPortal(
    <div ref={ref} className="tab-name" style={{ top: at.top + at.height / 2, ...beside }}>
      <b>{tab.title || 'New tab'}</b>
      {tab.url && <span>{siteName(tab.url)}</span>}
      {tab.controlled && <span className="tab-name-agent">The agent is working here</span>}
    </div>,
    document.body
  )
}

/**
 * An address as the address bar shows it until clicked: the site and the page,
 * without the scheme, "www." or a lone trailing slash ("github.com/anthropics").
 */
function siteName(url: string): string {
  if (!URL.canParse(url)) return url
  const { protocol, host, pathname, search } = new URL(url)
  if (protocol !== 'http:' && protocol !== 'https:') return url
  const path = pathname === '/' ? '' : pathname
  return `${host.replace(/^www\./, '')}${path}${search}`
}

/**
 * How safe the connection to the shown site is, at the start of the address
 * bar, as browsers show it: a lock for HTTPS, "Not secure" for plain HTTP to
 * another computer. Pages on this Mac (localhost) and the app's own show nothing.
 */
function SiteSecurity({ url }: { url: string }): React.JSX.Element | null {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  if (parsed.protocol === 'https:') {
    return (
      <span className="site-security" title="Connection is secure">
        <LockIcon width={13} height={13} />
      </span>
    )
  }
  if (parsed.protocol !== 'http:') return null
  if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    return (
      <span className="site-security" title="A page on this Mac">
        <InfoIcon width={13} height={13} />
      </span>
    )
  }
  return (
    <span className="site-security insecure" title="This connection is not encrypted">
      <InfoIcon width={13} height={13} />
      Not secure
    </span>
  )
}

const SIZE_NAMES: Record<BrowserSize, string> = {
  desktop: 'Desktop',
  phone: 'Phone',
  panel: 'Fit to panel'
}

const SIZE_ICONS: Record<BrowserSize, () => React.JSX.Element> = {
  panel: () => <FitIcon width={15} height={15} />,
  desktop: () => <DesktopIcon width={15} height={15} />,
  phone: () => <PhoneIcon width={15} height={15} />
}

/**
 * The size pages are laid out at, and the menu to pick another. The menu is
 * the app's own: while it is open, a picture of the page stands in for the
 * page (see covered above), so the page does not draw over it.
 */
function SizeButton({ size }: { size: BrowserSize }): React.JSX.Element {
  const [menuAt, setMenuAt] = useState<MenuAt>()
  const menu = useLeaving(menuAt)
  const Icon = SIZE_ICONS[size]
  const sizes: BrowserSize[] = ['panel', 'desktop', 'phone']
  return (
    <>
      <button
        className={`icon-btn page-size${menuAt ? ' on' : ''}`}
        title={`Page size: ${SIZE_NAMES[size]}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(menuAt)}
        onClick={(e) => setMenuAt(menuAt ? undefined : { below: e.currentTarget, align: 'right' })}
      >
        <Icon />
      </button>
      {menu.shown && (
        <PopupMenu
          at={menu.shown}
          leaving={menu.leaving}
          onClose={() => setMenuAt(undefined)}
          entries={sizes.map((option) => {
            const viewport = BROWSER_SIZES[option]
            return {
              name: SIZE_NAMES[option],
              icon: SIZE_ICONS[option](),
              detail: viewport && `${viewport.width} × ${viewport.height}`,
              checked: option === size,
              onSelect: () => window.api.browser.pickSize(option)
            }
          })}
        />
      )}
    </>
  )
}

/**
 * The size an agent laid the page out at (set_viewport), shown while it has
 * one; clicking it lays the page out at the user's size again.
 */
function ViewportChip({
  viewport,
  size
}: {
  viewport: NonNullable<BrowserState['viewport']>
  size?: BrowserSize
}): React.JSX.Element {
  const { width, height, mobile, scale, by } = viewport
  const percent = Math.round(scale * 100)
  // Laid out at the size of a device that shows the tab through the remote link.
  const why = by
    ? ` for ${by}, which shows it through the remote link`
    : mobile
      ? ' as on a phone'
      : ''
  return (
    <button
      className="viewport-chip"
      title={`The page is laid out at ${width} × ${height}${why}${scale < 1 ? `, shown at ${percent}%` : ''}. Click to go back to ${size ? SIZE_NAMES[size].toLowerCase() : 'filling the panel'}.`}
      onClick={() => window.api.browser.resetViewport()}
    >
      {by && <PhoneIcon width={11} height={11} />}
      {by && <span>On {by} ·</span>}
      {width} × {height}
      {scale < 1 && <span className="viewport-chip-scale">{percent}%</span>}
      <CloseIcon width={10} height={10} />
    </button>
  )
}

/**
 * A tab's icon: a spinner while it loads, then the page's own icon, or a globe
 * for a page without one. The tab the agent works in has a pulsing dot on it.
 */
export function TabIcon({ tab }: { tab: BrowserTab }): React.JSX.Element {
  /** The icon address that failed to load, so the globe shows instead. */
  const [failed, setFailed] = useState<string>()
  return (
    <span className="panel-tab-icon">
      {tab.loading ? (
        <span className="spinner" />
      ) : tab.favicon && tab.favicon !== failed ? (
        <img src={tab.favicon} alt="" draggable={false} onError={() => setFailed(tab.favicon)} />
      ) : (
        <GlobeIcon width={14} height={14} />
      )}
      {tab.controlled && <span className="panel-tab-agent" />}
    </span>
  )
}
