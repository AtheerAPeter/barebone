import { useEffect, useRef, useState } from 'react'
import { CheckIcon } from '../components/icons'
import type { Connection } from './socket'

/** How long "Connected" stays once the link is back. */
const BACK_MS = 1200
/** The app opens with what it kept (kept.ts): only a link slower than this is worth saying. */
const SLOW_MS = 1500
/** How long the pill takes to leave (remote.css). */
const LEAVE_MS = 250

type Shown = 'connecting' | 'offline' | 'back' | 'leaving'

/**
 * Says so while the page has lost the computer it reaches; the UI stays as it
 * was. A pill drops in from the top, says the link is back when it is, and
 * leaves. A first connection that comes at once shows nothing.
 */
export function ConnectionBar({
  onConnection
}: {
  onConnection: (listener: (connection: Connection) => void) => () => void
}): React.JSX.Element | null {
  const [shown, setShown] = useState<Shown>()
  /** Whether the link was lost after it was up: only then is its return worth saying. */
  const lost = useRef(false)
  useEffect(() => {
    let timers: ReturnType<typeof setTimeout>[] = []
    const stop = onConnection((connection) => {
      for (const timer of timers) clearTimeout(timer)
      timers = []
      if (connection !== 'online') {
        if (connection === 'offline') {
          lost.current = true
          return setShown(connection)
        }
        timers = [setTimeout(() => setShown(connection), SLOW_MS)]
        return
      }
      if (!lost.current) return setShown(undefined)
      lost.current = false
      setShown('back')
      timers = [
        setTimeout(() => setShown('leaving'), BACK_MS),
        setTimeout(() => setShown(undefined), BACK_MS + LEAVE_MS)
      ]
    })
    return () => {
      stop()
      for (const timer of timers) clearTimeout(timer)
    }
  }, [onConnection])
  if (!shown) return null
  const back = shown === 'back' || shown === 'leaving'
  return (
    <div className={`connection-bar${shown === 'leaving' ? ' leaving' : ''}`} role="status">
      {back ? <CheckIcon width={14} height={14} /> : <span className="spinner" />}
      {back ? 'Connected' : shown === 'connecting' ? 'Connecting' : 'Reconnecting'}
    </div>
  )
}
