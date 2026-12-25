import { useEffect, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import { errorMessage } from '../lib/errors'
import { leave } from '../remote/forget'
import { CopyIcon } from './icons'
import { SubSetting, Switch } from './SettingsRow'
import type { RemotePairing, RemoteStatus } from '../../../shared/types'

/**
 * The remote link (main/remote): this app in a browser on the user's phone or
 * another computer, through a tunnel. These are the body and the status of its
 * Settings row: set up on the Mac only, while a browser through the link signs
 * that browser out.
 */
export function SignedInBody({
  managedHere
}: {
  /** Barebone runs on a server, whose paired devices are listed above. */
  managedHere: boolean
}): React.JSX.Element {
  return (
    <SubSetting
      name="This browser"
      note={managedHere ? undefined : 'The paired devices are listed in Settings on your Mac'}
    >
      <button
        type="button"
        className="btn"
        onClick={async () => {
          await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
          await leave()
        }}
      >
        Sign out
      </button>
    </SubSetting>
  )
}

/**
 * The Mac's side of the row: the tunnel, the pairing QR code and the paired devices.
 * Its switch is the row's, which saves through main and passes what went wrong.
 */
export function RemoteLinkBody({
  status,
  error
}: {
  status: RemoteStatus
  error?: string
}): React.JSX.Element {
  return (
    <>
      {status.tunnel === 'zrok' && !status.ready && <JoinZrok />}
      {status.on && status.link === 'online' && status.url && (
        <Pairing url={status.url} paired={status.sessions.length} zrok={status.tunnel === 'zrok'} />
      )}
      {status.link === 'error' && status.error && (
        <div className="msg-error">The link is down: {status.error} It is tried again.</div>
      )}
      {error && <div className="msg-error">{error}</div>}
      {status.ready && <BrowserAccess on={status.browser} />}
      <Sessions status={status} />
    </>
  )
}

/** Once: zrok joined to the user's account, which the tunnel runs on. */
function JoinZrok(): React.JSX.Element {
  const [token, setToken] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  return (
    <>
      <p>
        First, make a free account at <code>myzrok.io</code>. Its console shows your account token
        under &quot;Enable your environment&quot;. Paste it here.
      </p>
      <form
        className="settings-row"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError(undefined)
          try {
            await window.api.remoteLink.enableZrok(token)
            setToken('')
          } catch (err) {
            setError(errorMessage(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <input
          type="password"
          aria-label="zrok account token"
          placeholder="zrok account token"
          value={token}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setToken(e.target.value)}
        />
        <button type="submit" className="btn primary" disabled={!token.trim() || busy}>
          {busy ? 'Joining…' : 'Join'}
        </button>
      </form>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/**
 * Pairing a device: a one-time QR code that opens the link signed in. It
 * goes once used (a new device shows up) or expired.
 */
function Pairing({
  url,
  paired,
  zrok
}: {
  url: string
  paired: number
  /** The link goes through zrok, which shows a notice page first. */
  zrok: boolean
}): React.JSX.Element {
  const [pairing, setPairing] = useState<RemotePairing>()
  const [pairedBefore, setPairedBefore] = useState(paired)
  const [now, setNow] = useState(Date.now)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string>()
  const qr = useMemo(
    () =>
      pairing &&
      `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(pairing.url, { ecc: 'M', border: 2 }))}`,
    [pairing]
  )

  // Used: a device more is paired than when the code was shown.
  if (pairing && paired > pairedBefore) setPairing(undefined)
  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])

  /** The code is on screen: made, and not yet run out. */
  const showing = pairing && qr && left > 0

  async function show(): Promise<void> {
    setError(undefined)
    try {
      setPairedBefore(paired)
      setPairing(await window.api.remoteLink.pair())
      setNow(Date.now())
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <>
      <SubSetting name={<code className="remote-url">{url}</code>}>
        {!showing && (
          <button type="button" className="btn" onClick={() => void show()}>
            {pairing ? 'New QR code' : 'Pair a device'}
          </button>
        )}
      </SubSetting>
      {showing && (
        <div className="telegram-pair">
          <img src={qr} alt="QR code that pairs a device" width={148} height={148} />
          <div className="remote-pair-text">
            <p>
              Scan it with your phone&apos;s camera. It works once, for{' '}
              {left >= 60 ? `${Math.ceil(left / 60)} more minutes` : `${left} more seconds`}. On
              another computer, copy the pairing link and open it there.
              {zrok && ' zrok shows a notice page the first time: press Visit Share.'}
            </p>
            <div className="settings-row">
              <button
                type="button"
                className="btn remote-copy"
                onClick={async () => {
                  await navigator.clipboard.writeText(pairing.url)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }}
              >
                <CopyIcon />
                {copied ? 'Copied' : 'Copy pairing link'}
              </button>
              <button type="button" className="label-btn" onClick={() => setPairing(undefined)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

const when = (time: number): string =>
  new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/**
 * Whether paired devices may see and use the browser's tabs, which are signed
 * in to the user's accounts. Off until turned on here; the link cannot turn it on.
 */
function BrowserAccess({ on }: { on: boolean }): React.JSX.Element {
  const [error, setError] = useState<string>()
  return (
    <>
      <SubSetting name="Phones can use the browser" note="Its tabs are signed in to your accounts">
        <Switch
          label="Phones can use the browser"
          on={on}
          onChange={(next) => {
            setError(undefined)
            window.api.remoteLink.setBrowser(next).catch((e) => setError(errorMessage(e)))
          }}
        />
      </SubSetting>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** The paired devices, a line each. */
function Sessions({ status }: { status: RemoteStatus }): React.JSX.Element {
  const [error, setError] = useState<string>()
  const [access, setAccess] = useState<{ input: boolean; screen: boolean }>()
  const [checking, setChecking] = useState(false)
  const showMac = !!status.mac && status.on && status.sessions.length > 0
  function refreshPermissions(): void {
    window.api.mac.permissions().then(
      (next) => {
        setAccess(next)
        if (next.input && next.screen) setError(undefined)
      },
      (e) => setError(errorMessage(e))
    )
  }
  useEffect(() => {
    if (!showMac) return
    refreshPermissions()
    window.addEventListener('focus', refreshPermissions)
    return () => window.removeEventListener('focus', refreshPermissions)
  }, [showMac])

  async function allow(id: string | null): Promise<void> {
    setChecking(true)
    setError(undefined)
    try {
      await window.api.mac.allow(id)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      {showMac && (
        <p>
          Allow one device to share the main display with a chat, which then uses the mouse and
          keyboard without asking. Barebone blocks passwords, payments, terminals and System
          Settings. Control turns off when you lock your Mac or quit Barebone. Press ⌃ ⇧ ⌘ Esc to
          turn it off immediately.
        </p>
      )}
      {showMac && access && (
        <SubSetting
          name="Mac permissions"
          note={
            status.mac?.device
              ? 'Mac control enabled'
              : `Device control ${access.input ? 'ready' : 'unavailable'} · Screen recording ${access.screen ? 'ready' : 'not confirmed'}`
          }
        >
          <button type="button" className="btn" disabled={checking} onClick={refreshPermissions}>
            Check again
          </button>
        </SubSetting>
      )}
      {error && (
        <div className="msg-error" role="alert">
          {error}
        </div>
      )}
      {status.sessions.map((session) => (
        <SubSetting
          key={session.id}
          name={session.device}
          note={`Paired ${when(session.createdAt)} · last used ${when(session.lastSeenAt)}`}
        >
          {status.mac && status.on && (
            <button
              type="button"
              className="btn"
              aria-pressed={status.mac.device === session.id}
              disabled={checking && status.mac.device !== session.id}
              onClick={() => void allow(status.mac?.device === session.id ? null : session.id)}
            >
              {status.mac.device === session.id ? 'Turn off Mac control' : 'Allow Mac control'}
            </button>
          )}
          <button
            type="button"
            className="label-btn danger"
            onClick={() => void window.api.remoteLink.signOut(session.id)}
          >
            Sign out
          </button>
        </SubSetting>
      ))}
    </>
  )
}
