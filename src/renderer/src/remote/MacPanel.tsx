import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MacPreview } from '../../../shared/types'
import { DesktopIcon } from '../components/icons'
import { errorMessage } from '../lib/errors'

/** Seconds until a sharing session ends, as m:ss. */
function clockOf(until: number): string {
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  return Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
}

/**
 * A chat's Mac control on the paired phone: Start sharing, then a live
 * picture of the main display in the top bar (`slot`), full screen on a tap.
 */
export function MacPanel({
  slot,
  chatId,
  close
}: {
  slot: HTMLSpanElement
  chatId: string
  close: () => void
}): React.JSX.Element {
  const [preview, setPreview] = useState<MacPreview>()
  const [clock, setClock] = useState('')
  const [started, setStarted] = useState(false)
  const [large, setLarge] = useState(false)
  const [error, setError] = useState<string>()
  const active = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const expanded = useRef(false)
  useEffect(() => {
    expanded.current = large
  }, [large])

  useEffect(() => {
    const api = window.api.mac
    let timer: ReturnType<typeof setTimeout>
    let pulse: ReturnType<typeof setInterval>
    let disposed = false
    const stop = (reason: string): void => {
      clearInterval(pulse)
      clearTimeout(timer)
      if (active.current) void api.stop(chatId).catch(() => undefined)
      active.current = false
      setStarted(false)
      setPreview(undefined)
      setLarge(false)
      setError(reason)
    }
    const hide = (): void => {
      if (document.hidden && active.current) stop('Sharing stopped when you left this page.')
    }
    document.addEventListener('visibilitychange', hide)
    if (started) {
      // Sent apart from the pictures, which can be slow, while the page still gets them.
      let lastFrame = performance.now()
      pulse = setInterval(() => {
        if (document.hidden || !active.current) return
        if (performance.now() - lastFrame > 30000) {
          stop('No picture for 30 seconds. Check your connection and start sharing again.')
          return
        }
        api.heartbeat(chatId)
      }, 2000)
      const refresh = async (): Promise<void> => {
        try {
          const next = await api.preview(chatId, !expanded.current)
          if (disposed || !active.current) return
          lastFrame = performance.now()
          setPreview(next)
          setClock(clockOf(next.until))
          timer = setTimeout(refresh, expanded.current ? 550 : 950)
        } catch (e) {
          if (!disposed && active.current) stop(errorMessage(e))
        }
      }
      void refresh()
    }
    return () => {
      disposed = true
      clearInterval(pulse)
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [chatId, started])

  // Leaving the chat ends sharing, without stopping the chat's turn.
  useEffect(
    () => () => {
      if (active.current) void window.api.mac.stop(chatId).catch(() => undefined)
      active.current = false
    },
    [chatId]
  )

  useEffect(() => {
    if (!large) return
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [large])

  /** Stop sharing and the chat's turn. */
  function stopAll(): void {
    if (active.current) void window.api.mac.stop(chatId, true).catch(() => undefined)
    active.current = false
    close()
  }

  async function start(): Promise<void> {
    if (active.current) return
    active.current = true
    setError(undefined)
    try {
      await window.api.mac.start(chatId)
      if (active.current) setStarted(true)
    } catch (e) {
      active.current = false
      setError(errorMessage(e))
    }
  }

  const src = preview ? 'data:image/jpeg;base64,' + preview.jpeg : ''
  const alert = error && (
    <div role="alert" className="msg-error">
      {error}
    </div>
  )
  return (
    <>
      {createPortal(
        preview ? (
          <>
            <button
              className="mac-bubble"
              aria-label={'Show your Mac full screen, ' + clock + ' left'}
              title={'Show Mac · ' + clock}
              onClick={() => setLarge(true)}
            >
              <img src={src} alt="" draggable={false} />
            </button>
            <button
              className="mac-end"
              aria-label="Stop sharing and the task"
              title="Stop sharing and the task"
              onClick={stopAll}
            >
              <span />
            </button>
          </>
        ) : (
          <button className="icon-btn on" aria-label="Close Mac control" onClick={stopAll}>
            <DesktopIcon />
          </button>
        ),
        slot
      )}
      {!preview ? (
        <section aria-label="Mac control" className="mac-console">
          <div className="mac-bar">
            <DesktopIcon />
            <strong>Mac control</strong>
            <button className="mac-stop" onClick={stopAll}>
              {started ? 'Stop' : 'Close'}
            </button>
          </div>
          {alert}
          {started ? (
            <p>Connecting to your Mac…</p>
          ) : (
            <div className="mac-intro">
              <p>
                The model sees your main display and uses the mouse and keyboard for 10 minutes,
                without asking. Barebone blocks passwords, payments, terminals and System Settings.
                Screenshots may stay in the chat history.
              </p>
              <button className="btn primary" onClick={() => void start()}>
                Start sharing
              </button>
            </div>
          )}
        </section>
      ) : large ? (
        <dialog
          ref={dialog}
          className="mac-view"
          aria-label="Main display"
          onCancel={() => setLarge(false)}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <div className="mac-bar">
            <button className="btn" onClick={() => setLarge(false)}>
              Back to chat
            </button>
            <time>{clock}</time>
            <button className="mac-stop" onClick={stopAll}>
              Stop
            </button>
          </div>
          <ZoomScreen src={src} />
          {alert}
          <p className="mac-hint">Pinch to zoom · Drag to pan</p>
        </dialog>
      ) : (
        error && <section className="mac-console">{alert}</section>
      )}
    </>
  )
}

type Point = { x: number; y: number }

/** The display's picture, to pinch, drag and double-tap to zoom. */
function ZoomScreen({ src }: { src: string }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLDivElement>(null)
  const touches = useRef(new Map<number, Point>())
  const transform = useRef({ x: 0, y: 0, scale: 1 })
  const [percent, setPercent] = useState(100)
  function apply(x: number, y: number, scale: number): void {
    const view = box.current
    const content = image.current
    if (!view || !content) return
    const limit = (v: number, extent: number): number =>
      Math.sign(v) * Math.min(Math.abs(v), Math.max(0, extent / 2))
    const next = {
      x: limit(x, content.offsetWidth * scale - view.clientWidth),
      y: limit(y, content.offsetHeight * scale - view.clientHeight),
      scale
    }
    transform.current = next
    content.style.transform = `translate3d(${next.x}px,${next.y}px,0) scale(${scale})`
    setPercent(Math.round(scale * 100))
  }
  function zoom(factor: number, from: Point = { x: 0, y: 0 }, to: Point = from): void {
    const now = transform.current
    const scale = Math.max(1, Math.min(8, now.scale * factor))
    const ratio = scale / now.scale
    apply(to.x + (now.x - from.x) * ratio, to.y + (now.y - from.y) * ratio, scale)
  }
  function move(e: React.PointerEvent<HTMLDivElement>): void {
    const points = touches.current
    if (!points.has(e.pointerId)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const sample = (): Point & { distance: number } => {
      const [a, b = a] = Array.from(points.values())
      return {
        x: (a.x + b.x - rect.left - rect.right) / 2,
        y: (a.y + b.y - rect.top - rect.bottom) / 2,
        distance: Math.hypot(a.x - b.x, a.y - b.y)
      }
    }
    const before = sample()
    points.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const after = sample()
    zoom(before.distance ? after.distance / before.distance : 1, before, after)
  }
  // A new size (the phone turned) fits the whole display again.
  useEffect(() => {
    const view = box.current
    if (!view) return
    const observer = new ResizeObserver(() => {
      touches.current.clear()
      apply(0, 0, 1)
    })
    observer.observe(view)
    return () => observer.disconnect()
  }, [])
  return (
    <>
      <div
        className="mac-stage"
        ref={box}
        onPointerDown={(e) => {
          if (touches.current.size >= 2) return
          e.currentTarget.setPointerCapture(e.pointerId)
          touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        }}
        onPointerMove={move}
        onLostPointerCapture={(e) => touches.current.delete(e.pointerId)}
        onDoubleClick={() => zoom(transform.current.scale === 1 ? 2 : 1 / transform.current.scale)}
      >
        <div className="mac-glass" ref={image}>
          <img src={src} alt="Your Mac’s main display" draggable={false} />
        </div>
      </div>
      <div className="mac-zoom">
        <button aria-label="Zoom out" onClick={() => zoom(1 / 1.5)}>
          −
        </button>
        <button aria-label="Fit screen" onClick={() => apply(0, 0, 1)}>
          {percent}%
        </button>
        <button aria-label="Zoom in" onClick={() => zoom(1.5)}>
          +
        </button>
      </div>
    </>
  )
}
