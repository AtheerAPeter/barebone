import {
  memo,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { previewUrl, type FromPreview, type ToPreview } from '../../../shared/chat-html'
import { useOverlay } from '../lib/overlays'
import { ChatColorContext } from '../lib/project-images'
import { useThemeSwitch } from '../lib/theme-switch'
import { CloseIcon, CodeIcon, ExpandIcon } from './icons'

/** What the HTML may use of the app's look: named to agents in main/chat-html.ts. */
const TOKENS = [
  '--text',
  '--text-soft',
  '--text-muted',
  '--surface',
  '--border',
  '--border-strong',
  '--accent',
  '--accent-text',
  '--on-accent',
  '--ok',
  '--warn',
  '--danger',
  '--radius',
  '--radius-lg',
  '--sans',
  '--mono',
  '--weight'
]

/** The look around a preview, for it to read as part of the reply. */
function themeAt(el: HTMLElement): string {
  const style = getComputedStyle(el)
  return [
    `color-scheme:${style.colorScheme}`,
    `--size:${style.fontSize}`,
    `--line:${style.lineHeight}`,
    ...TOKENS.map((name) => `${name}:${style.getPropertyValue(name)}`)
  ].join(';')
}

/** Before a preview says how tall it is. */
const FIRST_HEIGHT = 160
/** How tall previews were, so a chat opened again does not move as they load. */
const heights = new Map<string, number>()
const MAX_HEIGHTS = 200

function rememberHeight(html: string, height: number): void {
  heights.delete(html)
  heights.set(html, height)
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value!)
}

/**
 * HTML in an agent's reply, drawn as it is written. It runs in a page of its
 * own that cannot reach the app (main/chat-html.ts), as tall as what is in it.
 */
export const HtmlPreview = memo(function HtmlPreview({
  title,
  html,
  done
}: {
  title: string
  html: string
  done: boolean
}): React.JSX.Element {
  const card = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const { dark } = useThemeSwitch()
  const chatColor = useContext(ChatColorContext)
  /** How often the page has loaded: it needs everything again after each. */
  const [loads, setLoads] = useState(0)
  const [height, setHeight] = useState(() => heights.get(html))
  const [code, setCode] = useState(false)
  const [full, setFull] = useState(false)
  /** Tapped, on a touch screen: its buttons show until the next tap elsewhere. */
  const [touched, setTouched] = useState(false)
  /** The address of a link pressed in it, for the user to open. */
  const [link, setLink] = useState<URL>()
  useOverlay(card, full)

  const post = (message: ToPreview): void =>
    // The page has no origin to name.
    frame.current?.contentWindow?.postMessage(message, '*')

  const onMessage = useEffectEvent(({ source, data }: MessageEvent<FromPreview>) => {
    if (!source || source !== frame.current?.contentWindow) return
    if (data.preview === 'ready') setLoads((n) => n + 1)
    else if (data.preview === 'height' && !full && !code) {
      setHeight(data.height)
      if (done) rememberHeight(html, data.height)
    } else if (data.preview === 'touch') setTouched(true)
    else if (data.preview === 'escape') setFull(false)
    else if (data.preview === 'link') {
      // Its scripts can say this without a click, so the app asks: only the user opens pages.
      const url = URL.parse(data.url)
      if (url && /^https?:$/.test(url.protocol)) setLink(url)
    }
  })
  useEffect(() => {
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    if (loads && card.current) post({ theme: themeAt(card.current) })
  }, [loads, dark, chatColor])
  useEffect(() => {
    if (loads) post({ html, done })
  }, [loads, html, done])

  // Over the whole window without leaving its place in the chat, where moving it would load it anew.
  useLayoutEffect(() => {
    const el = card.current
    if (!el || !full) return
    el.popover = 'manual'
    el.showPopover()
    return () => {
      el.hidePopover()
      el.popover = null
    }
  }, [full])

  useEffect(() => {
    if (!touched) return
    const onPointer = (event: PointerEvent): void => {
      if (!card.current?.contains(event.target as Node)) setTouched(false)
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [touched])

  useEffect(() => {
    if (!link) return
    const onPointer = (event: PointerEvent): void => {
      if (!card.current?.contains(event.target as Node)) setLink(undefined)
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [link])

  // Capture phase, and handled: closing it must not also stop the agent.
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setFull(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [full])

  return (
    <div ref={card} className={`html-preview${full ? ' full' : ''}${touched ? ' touched' : ''}`}>
      <div className="html-preview-bar">
        {full && (
          <span className="html-preview-title" dir="auto">
            {title || 'Preview'}
          </span>
        )}
        <button
          className={`icon-btn${code ? ' on' : ''}`}
          title={code ? 'Show the preview' : 'Show the code'}
          aria-pressed={code}
          onClick={() => setCode(!code)}
        >
          <CodeIcon />
        </button>
        <button
          className="icon-btn"
          title={full ? 'Close' : 'Full size'}
          onClick={() => setFull(!full)}
        >
          {full ? <CloseIcon /> : <ExpandIcon />}
        </button>
      </div>
      {code && <pre className="html-preview-code">{html}</pre>}
      <iframe
        ref={frame}
        className={height === undefined ? 'loading' : undefined}
        title={title || 'Preview'}
        src={previewUrl(window.api.remote)}
        sandbox="allow-scripts allow-forms"
        loading="lazy"
        hidden={code}
        style={{ height: height ?? FIRST_HEIGHT }}
      />
      {link && (
        <button
          type="button"
          className="html-preview-link"
          title={link.href}
          onClick={() => {
            window.open(link.href, '_blank', 'noreferrer')
            setLink(undefined)
          }}
        >
          Open {link.host}
        </button>
      )}
    </div>
  )
})
