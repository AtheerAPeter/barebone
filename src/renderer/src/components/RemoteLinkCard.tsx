import { useEffect, useState } from 'react'
import { errorMessage } from '../lib/errors'
import { leave } from '../remote/forget'
import { CheckIcon, CopyIcon, DesktopIcon, GlobeIcon, PhoneIcon, SyncIcon } from './icons'
import { SettingCard, SettingSwitch, Step, Steps } from './SettingsRow'
import { QrCode } from './SettingSheets'
import type { RemotePairing, RemoteStatus } from '../../../shared/types'

/**
 * The remote link (main/remote): this app in a browser on the user's phone or
 * another computer, through a tunnel. These are what its sheet in Settings
 * holds: set up on the Mac only, while a browser through the link signs
 * that browser out.
 */
export function SignedInBody({
  managedHere
}: {
  /** Barebone runs on a server, whose paired devices are listed above. */
  managedHere: boolean
}): React.JSX.Element {
  return (
    <SettingCard
      mark={<PhoneIcon />}
      name="You are on it now"
      note={managedHere ? undefined : 'Your other devices are in Settings on your Mac'}
    >
      <button
        type="button"
        className="setting-btn danger"
        onClick={async () => {
          await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
          await leave()
        }}
      >
        Sign out
      </button>
    </SettingCard>
  )
}

/**
 * The Mac's side: the tunnel, the pairing QR code and the paired devices. Its
 * switch is the setting's, over it in the sheet.
 */
export function RemoteLinkBody({ status }: { status: RemoteStatus }): React.JSX.Element {
  return (
    <>
      {status.tunnel === 'zrok' && !status.ready && <JoinZrok />}
      {status.on && status.link === 'starting' && (
        <SettingCard mark={<SyncIcon />} name="Opening the way in…" note="This takes a moment" />
      )}
      {status.on && status.link === 'online' && status.url && (
        <Pairing url={status.url} paired={status.sessions.length} zrok={status.tunnel === 'zrok'} />
      )}
      {status.link === 'error' && status.error && (
        <div className="msg-error">The link is down: {status.error} It is tried again.</div>
      )}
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
      <Steps>
        <Step
          title="Make a free account"
          note="zrok is the road between your phone and this computer."
        >
          <a className="setting-btn" href="https://myzrok.io" target="_blank" rel="noreferrer">
            Open myzrok.io
          </a>
        </Step>
        <Step
          title="Copy your account token"
          note={<>It is under &ldquo;Enable your environment&rdquo;.</>}
        />
        <Step title="Paste it here">
          <form
            className="setting-form"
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
            <button type="submit" className="setting-btn go" disabled={!token.trim() || busy}>
              {busy ? 'Joining…' : 'Join'}
            </button>
          </form>
        </Step>
      </Steps>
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

  // Used: a device more is paired than when the code was shown.
  if (pairing && paired > pairedBefore) setPairing(undefined)
  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])

  /** The code is on screen: made, and not yet run out. */
  const showing = pairing && left > 0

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
      {showing ? (
        <QrCode link={pairing.url} label="QR code that pairs a device">
          <p>
            It works once, for{' '}
            {left >= 60 ? `${Math.ceil(left / 60)} more minutes` : `${left} more seconds`}.
            {zrok && ' zrok shows a notice page the first time: press Visit Share.'}
          </p>
          <div className="setting-ideas">
            <button
              type="button"
              className="setting-btn"
              onClick={async () => {
                await navigator.clipboard.writeText(pairing.url)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? 'Copied' : 'Copy it for another computer'}
            </button>
            <button type="button" className="setting-btn" onClick={() => setPairing(undefined)}>
              Hide
            </button>
          </div>
        </QrCode>
      ) : (
        <SettingCard
          mark={<PhoneIcon />}
          name="Add a phone or a computer"
          note={<code>{url.replace(/^https?:\/\//, '')}</code>}
        >
          <button type="button" className="setting-btn go" onClick={() => void show()}>
            {pairing ? 'New code' : 'Show the code'}
          </button>
        </SettingCard>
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
      <SettingCard
        mark={<GlobeIcon />}
        name="Phones can use the browser"
        note="Its tabs are signed in to your accounts"
      >
        <SettingSwitch
          label="Phones can use the browser"
          on={on}
          onChange={() => {
            setError(undefined)
            window.api.remoteLink.setBrowser(!on).catch((e) => setError(errorMessage(e)))
          }}
        />
      </SettingCard>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** The paired devices, a card each. */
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
        <SettingCard
          mark={<DesktopIcon />}
          name="Mac permissions"
          note={
            status.mac?.device
              ? 'Mac control enabled'
              : `Device control ${access.input ? 'ready' : 'unavailable'} · Screen recording ${access.screen ? 'ready' : 'not confirmed'}`
          }
        >
          <button
            type="button"
            className="setting-btn"
            disabled={checking}
            onClick={refreshPermissions}
          >
            Check again
          </button>
        </SettingCard>
      )}
      {error && (
        <div className="msg-error" role="alert">
          {error}
        </div>
      )}
      {status.sessions.map((session) => (
        <SettingCard
          key={session.id}
          mark={/iPhone|iPad|Android/.test(session.device) ? <PhoneIcon /> : <DesktopIcon />}
          name={session.device}
          note={`Last here ${when(session.lastSeenAt)}, added ${when(session.createdAt)}`}
        >
          {status.mac && status.on && (
            <button
              type="button"
              className="setting-btn"
              aria-pressed={status.mac.device === session.id}
              disabled={checking && status.mac.device !== session.id}
              onClick={() => void allow(status.mac?.device === session.id ? null : session.id)}
            >
              {status.mac.device === session.id ? 'Turn off Mac control' : 'Allow Mac control'}
            </button>
          )}
          <button
            type="button"
            className="setting-btn danger"
            onClick={() => void window.api.remoteLink.signOut(session.id)}
          >
            Sign out
          </button>
        </SettingCard>
      ))}
    </>
  )
}
