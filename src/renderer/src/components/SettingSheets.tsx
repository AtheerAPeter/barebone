import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { renderSVG } from 'uqr'
import {
  NAME_MAX,
  type DownloadId,
  type DownloadStatus,
  type MobileToolCheck,
  type TelegramStatus
} from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { useUpdateInstall, type NewerRelease } from '../lib/update'
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon, PlayIcon, SyncIcon } from './icons'
import { SettingCard, Step, Steps } from './SettingsRow'

/** What the settings' sheets hold, each made of cards, steps and big buttons (SettingsRow.tsx). */

/** Runs an action, keeping what went wrong to show under it. */
function useAction(): {
  busy: boolean
  error: string | undefined
  run: (action: () => Promise<unknown>) => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setError(undefined)
    setBusy(true)
    try {
      await action()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

const Problem = ({ children }: { children: string | undefined }): React.JSX.Element | null =>
  children ? (
    <div className="msg-error" role="alert">
      {children}
    </div>
  ) : null

/**
 * A key the main process keeps, in two steps: where to get one, and the field
 * to paste it in. Once saved it is a card with its last four characters.
 */
export function KeySetup({
  label,
  hint,
  get,
  from,
  how,
  save,
  onSaved
}: {
  label: string
  /** The saved key's last four characters; null when none is saved. */
  hint: string | null | undefined
  /** The first step, and the page it opens. */
  get: string
  from: { name: string; url: string }
  how?: ReactNode
  save: (key: string | null) => Promise<string | null>
  onSaved: (hint: string | null) => void
}): React.JSX.Element {
  const [key, setKey] = useState('')
  const [swapping, setSwapping] = useState(false)
  const { busy, error, run } = useAction()

  const store = (value: string | null): Promise<void> =>
    run(async () => {
      onSaved(await save(value))
      setKey('')
      setSwapping(false)
    })

  if (hint && !swapping) {
    return (
      <>
        <SettingCard mark={<CheckIcon />} tone="ok" name="Your key is in" note={`Ends in ${hint}`}>
          <button type="button" className="setting-btn" onClick={() => setSwapping(true)}>
            Swap
          </button>
          <button
            type="button"
            className="setting-btn danger"
            aria-label={`Remove the ${label}`}
            disabled={busy}
            onClick={() => void store(null)}
          >
            Remove
          </button>
        </SettingCard>
        <Problem>{error}</Problem>
      </>
    )
  }

  return (
    <>
      <Steps>
        <Step title={get} note={how}>
          <a className="setting-btn" href={from.url} target="_blank" rel="noreferrer">
            Open {from.name}
          </a>
        </Step>
        <Step title="Paste it here">
          <form
            className="setting-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (key.trim()) void store(key)
            }}
          >
            <input
              type="password"
              aria-label={label}
              placeholder={label}
              value={key}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="setting-btn go" disabled={!key.trim() || busy}>
              Save
            </button>
          </form>
        </Step>
      </Steps>
      {swapping && (
        <button type="button" className="setting-btn" onClick={() => setSwapping(false)}>
          Keep the old key
        </button>
      )}
      <Problem>{error}</Problem>
    </>
  )
}

/**
 * What this Barebone is called; empty goes back to "Barebone". The badge over
 * it shows it as it is typed, and leaving the field saves it.
 */
export function NameForm({
  saved,
  save,
  onDraft
}: {
  saved: string
  save: (name: string) => void
  onDraft: (name: string) => void
}): React.JSX.Element {
  const [text, setText] = useState(saved)
  const field = useRef<HTMLInputElement>(null)
  return (
    <form
      className="setting-form"
      onSubmit={(e) => {
        e.preventDefault()
        field.current?.blur()
      }}
    >
      <input
        ref={field}
        aria-label="Its name"
        placeholder="Barebone"
        value={text}
        maxLength={NAME_MAX}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setText(e.target.value)
          onDraft(e.target.value)
        }}
        onBlur={() => text.trim() !== saved && save(text)}
      />
    </form>
  )
}

/** Things worth telling it once, a tap each. */
const REMINDERS = ['Answer in German.', 'Explain it simply.', 'Keep answers short.']

/** What every new chat is told before it starts, on a sticky note. Leaving the note saves it. */
export function InstructionsForm({
  saved,
  save
}: {
  saved: string
  save: (text: string) => void
}): React.JSX.Element {
  const [text, setText] = useState(saved)
  const ideas = REMINDERS.filter((idea) => !text.includes(idea))

  function add(idea: string): void {
    const next = text.trim() ? `${text.trimEnd()}\n${idea}` : idea
    setText(next)
    save(next)
  }

  return (
    <div className="setting-note-form">
      <textarea
        aria-label="What it always remembers"
        rows={5}
        value={text}
        placeholder="Write what every new chat should know."
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== saved && save(text)}
      />
      {ideas.length > 0 && (
        <div className="setting-ideas">
          {ideas.map((idea) => (
            <button key={idea} type="button" className="setting-btn" onClick={() => add(idea)}>
              + {idea}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const megabytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`

/**
 * Something the app downloads (a voice, the music model, ffmpeg), as a card:
 * the button that starts it, the card filling up while it comes, and Remove
 * once it is here.
 */
export function DownloadCard({
  id,
  name,
  made,
  status
}: {
  id: DownloadId
  name: string
  /** What it is, for who wants to know. */
  made: string
  status: DownloadStatus | undefined
}): React.JSX.Element | null {
  const { error, run } = useAction()
  if (!status) return null
  const { state } = status
  const part = state === 'downloading' ? status.received / status.total : 0
  return (
    <>
      <SettingCard
        mark={
          state === 'ready' ? (
            <CheckIcon />
          ) : state === 'downloading' ? (
            <b>{Math.floor(100 * part)}</b>
          ) : (
            <DownloadIcon />
          )
        }
        tone={state === 'ready' ? 'ok' : undefined}
        name={name}
        note={
          state === 'downloading'
            ? `${megabytes(status.received)} of ${megabytes(status.total)}`
            : `${made} · ${megabytes(status.total)}`
        }
        filled={state === 'downloading' ? part : undefined}
      >
        {state === 'downloading' && (
          <button
            type="button"
            className="setting-btn"
            onClick={() => void run(() => window.api.downloads.cancel(id))}
          >
            Stop
          </button>
        )}
        {(state === 'missing' || state === 'failed') && (
          <button
            type="button"
            className="setting-btn go"
            aria-label={`Download ${name}`}
            onClick={() => void run(() => window.api.downloads.fetch(id))}
          >
            {state === 'failed' ? 'Try again' : 'Download'}
          </button>
        )}
        {state === 'ready' && (
          <button
            type="button"
            className="setting-btn danger"
            aria-label={`Remove ${name}`}
            onClick={() => void run(() => window.api.downloads.remove(id))}
          >
            Remove
          </button>
        )}
      </SettingCard>
      <Problem>{error ?? (state === 'failed' ? status.message : undefined)}</Problem>
    </>
  )
}

/** What the samples say. */
const SAMPLES = [
  {
    language: 'en',
    name: 'English',
    text: "Hi, I'm the voice your agents speak with. I'll tell you when something needs you."
  },
  {
    language: 'de',
    name: 'German',
    text: 'Hallo, ich bin die Stimme deiner Agenten. Ich sage dir Bescheid, wenn etwas dich braucht.'
  }
]

/** The voice: its download, and its samples once it can speak. */
export function VoiceBody({
  on,
  status
}: {
  on: boolean
  status: DownloadStatus | undefined
}): React.JSX.Element {
  const { error, run } = useAction()
  return (
    <>
      {on && status?.state === 'ready' && (
        <div className="setting-samples">
          {SAMPLES.map((sample) => (
            <button
              key={sample.language}
              type="button"
              className="setting-sample"
              onClick={() => void run(() => window.api.speech.sample(sample.text, sample.language))}
            >
              <PlayIcon />
              Hear {sample.name}
            </button>
          ))}
        </div>
      )}
      <Problem>{error}</Problem>
      <DownloadCard
        id="supertonic"
        name="The voice"
        made="Supertonic 3, runs on this Mac"
        status={status}
      />
    </>
  )
}

/** Whether what it needs to use phones is on this Mac, a card each. */
export function MobileChecks(): React.JSX.Element | null {
  const [checks, setChecks] = useState<MobileToolCheck[]>()

  useEffect(() => {
    window.api.devices.checks().then(setChecks)
  }, [])

  if (!checks) return null
  return (
    <>
      {checks.map((check) => (
        <SettingCard
          key={check.name}
          mark={check.found ? <CheckIcon /> : <CloseIcon />}
          tone={check.found ? 'ok' : 'missing'}
          name={check.name}
          note={check.found ? `Here, for ${check.use}` : `For ${check.use}. ${check.install}`}
        />
      ))}
    </>
  )
}

/** A QR code to point a phone's camera at, with what to do under it. */
export function QrCode({
  link,
  label,
  children
}: {
  link: string
  label: string
  children: ReactNode
}): React.JSX.Element {
  const qr = useMemo(
    () => `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(link, { ecc: 'M', border: 2 }))}`,
    [link]
  )
  return (
    <div className="setting-qr">
      <img src={qr} alt={label} width={208} height={208} />
      <b>Point your phone&apos;s camera here</b>
      {children}
    </div>
  )
}

/**
 * Where the Telegram bot stands: the code that pairs it, the chat it guides,
 * or what went wrong. Opening the code's link sends the bot the secret in it.
 */
export function TelegramBody({
  status
}: {
  status: TelegramStatus | undefined
}): React.JSX.Element | null {
  if (!status) return null
  const { bot, code } = status
  return (
    <>
      {status.state === 'pairing' && bot && code && (
        <QrCode link={`https://t.me/${bot}?start=${code}`} label="QR code of the pairing link">
          <p>
            Then press Start in @{bot}. Telegram on this Mac?{' '}
            <a href={`tg://resolve?domain=${bot}&start=${code}`} target="_blank" rel="noreferrer">
              Open it here
            </a>
          </p>
        </QrCode>
      )}
      {status.state === 'ready' && (
        <SettingCard
          mark={<CheckIcon />}
          tone="ok"
          name={bot ? `Connected to @${bot}` : 'Connected'}
          note={
            status.linkedTitle ? `You are in “${status.linkedTitle}”` : 'Send /chats to pick a chat'
          }
        />
      )}
      <Problem>{status.error}</Problem>
    </>
  )
}

/** Things to say to a chat for a new look. */
const LOOKS = ['Make yourself blue and round.', 'Look like an old computer.', 'Use bigger text.']

/** A look a chat made, which can be taken off for good; without one, how to ask for it. */
export function LookBody({
  made,
  onReset
}: {
  made: boolean
  onReset: () => void
}): React.JSX.Element {
  const [copied, setCopied] = useState<string>()
  if (made) {
    return (
      <SettingCard
        mark={<SyncIcon />}
        name="Back to the first clothes"
        note="The look made for you goes to the Trash"
      >
        <button type="button" className="setting-btn danger" onClick={onReset}>
          Reset
        </button>
      </SettingCard>
    )
  }
  return (
    <Steps>
      <Step title="Copy one, or think of your own">
        <div className="setting-ideas">
          {LOOKS.map((look) => (
            <button
              key={look}
              type="button"
              className="setting-btn"
              onClick={async () => {
                await navigator.clipboard.writeText(look)
                setCopied(look)
              }}
            >
              {copied === look ? <CheckIcon /> : <CopyIcon />}
              {look}
            </button>
          ))}
        </div>
      </Step>
      <Step title="Say it to any chat" note="It changes clothes while you watch." />
    </Steps>
  )
}

/** The app's version and a check for a newer release, which it can install from here. */
export function UpdatesBody({
  version = '…',
  newer
}: {
  version: string | undefined
  newer: NewerRelease
}): React.JSX.Element {
  const { busy, error, run } = useAction()
  const update = useUpdateInstall()
  return (
    <>
      {newer.version ? (
        <SettingCard
          mark={<DownloadIcon />}
          name={`Version ${newer.version}`}
          note={`You have ${version}. Barebone closes and opens again.`}
        >
          <button
            type="button"
            className="setting-btn go"
            disabled={update.installing}
            onClick={update.install}
          >
            {update.installing ? 'Updating…' : 'Update'}
          </button>
        </SettingCard>
      ) : (
        <SettingCard
          mark={<CheckIcon />}
          tone="ok"
          name={`Version ${version}`}
          note={
            newer.version === null
              ? 'You have the newest one'
              : 'Barebone looks for new ones by itself'
          }
        >
          <button
            type="button"
            className="setting-btn"
            disabled={busy}
            onClick={() => void run(newer.check)}
          >
            {busy ? 'Looking…' : 'Look now'}
          </button>
        </SettingCard>
      )}
      <Problem>{error ?? update.error}</Problem>
    </>
  )
}
