import { useEffect, useState } from 'react'
import type { RemoteStatus } from '../../../shared/types'
import { DesktopIcon } from '../components/icons'
import { MacPanel } from './MacPanel'
import './mac.css'

/**
 * Mac control for a chat: on the paired phone a button in the top bar and the
 * panel it opens; on the Mac a bar while a device may control it.
 */
export function useMacControl(chatId: string | undefined): {
  button: React.JSX.Element | null
  panel: React.JSX.Element | null
} {
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null)
  const [available, setAvailable] = useState(false)
  const [open, setOpen] = useState<string>()
  const [grant, setGrant] = useState<RemoteStatus['mac']>()
  const remote = window.api.remote
  useEffect(() => {
    if (!remote) {
      const update = (status: RemoteStatus): void => setGrant(status.mac)
      window.api.remoteLink.status().then(update, () => undefined)
      return window.api.remoteLink.onStatus(update)
    }
    const check = (): void => {
      window.api.mac.available().then(setAvailable, () => setAvailable(false))
    }
    check()
    const off = window.api.mac.onChanged(check)
    const reset = window.api.remoteBrowser.onReconnected(() => {
      setOpen(undefined)
      check()
    })
    return () => {
      off()
      reset()
    }
  }, [remote])

  if (!remote)
    return {
      button: null,
      panel: grant?.device ? (
        <div className="mac-bar mac-local">
          <DesktopIcon />
          <strong>{grant.active ? 'Your Mac is being shared' : 'Mac control enabled'}</strong>
          <kbd>⌃ ⇧ ⌘ Esc</kbd>
          <button className="mac-stop" onClick={() => void window.api.mac.revoke()}>
            Turn off
          </button>
        </div>
      ) : null
    }

  const visible = available && chatId && open === chatId
  if (open && !visible) setOpen(undefined)
  return {
    button: visible ? (
      <span className="mac-slot" ref={setSlot} />
    ) : available && chatId ? (
      <button
        className="icon-btn"
        title="Mac control"
        aria-label="Mac control"
        onClick={() => setOpen(chatId)}
      >
        <DesktopIcon />
      </button>
    ) : null,
    panel:
      visible && slot ? (
        <MacPanel slot={slot} key={chatId} chatId={chatId} close={() => setOpen(undefined)} />
      ) : null
  }
}
