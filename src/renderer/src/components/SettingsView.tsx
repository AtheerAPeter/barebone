import { useEffect, useState, type ReactNode } from 'react'
import type { Downloads, DownloadStatus, Profile } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { useLeaving } from '../lib/leaving'
import { useLook } from '../lib/look'
import { isMac, TALK_KEY } from '../lib/platform'
import { useRemoteStatus } from '../lib/remote'
import { useTelegramStatus } from '../lib/telegram'
import { touchScreen } from '../lib/touch'
import { useNewerRelease } from '../lib/update'
import { BackIcon, CloseIcon, MicIcon, PlusIcon, SearchIcon } from './icons'
import { ProfilesBody } from './ProfilesCard'
import { ProvidersBody } from './ProvidersCard'
import { RemoteLinkBody, SignedInBody } from './RemoteLinkCard'
import { SettingScene, type SceneId } from './SettingScene'
import {
  DownloadCard,
  InstructionsForm,
  KeySetup,
  LookBody,
  MobileChecks,
  NameForm,
  TelegramBody,
  UpdatesBody,
  VoiceBody
} from './SettingSheets'
import {
  SettingCard,
  SettingsDialog,
  SettingSwitch,
  SettingTile,
  type SettingColor
} from './SettingsRow'

/** The settings' colors, bright on white and on black. */
const COLORS = {
  red: { fill: '#e8505b' },
  blue: { fill: '#4f7cff' },
  violet: { fill: '#8f62f5' },
  teal: { fill: '#0f9a92' },
  orange: { fill: '#ec6f1c' },
  pink: { fill: '#e5559a' },
  green: { fill: '#1fa05f' },
  yellow: { fill: '#ffc53d', text: '#2e2200' }
}

/**
 * Releases install on the Mac only (main/updates.ts): elsewhere, as in the
 * app's window on a Linux server, a new build is installed in its place.
 */
const CHECKS_UPDATES = isMac || window.api.remote

/** The questions the page answers, in order, each with its settings' pictures under it. */
const GROUPS = {
  can: 'What can it do?',
  reach: 'Where can you talk to it?',
  is: 'Who is it?'
} as const
type Group = keyof typeof GROUPS

/** One setting, as the page needs it: its picture, its words, and what a click does. */
interface SettingDef {
  id: SceneId
  group: Group
  color: SettingColor
  name: string
  /** What it does, or how it stands, in plain words. */
  line: string
  /** Words the search finds it by, beyond its name and line. */
  keywords: string
  /** Its picture is in color and moves. */
  on: boolean
  /** Turns it on or off; left out for what is not a switch. */
  toggle?: (on: boolean) => Promise<unknown>
  /** What the button that opens its sheet says, for what is not a switch. */
  action?: string
  /** What its sheet holds: a field, a list, a download. Without one it has no sheet. */
  detail?: ReactNode
  /** Turning it on opens its sheet: there is more to do there first. */
  needsMore?: boolean
}

/** The API keys main keeps, shown by their last four characters. */
interface KeyHints {
  exa?: string | null
  voice?: string | null
  telegram?: string | null
}

/**
 * Settings: every switch, key and link the app has, each a tile with a picture
 * of what it does, in color and moving while it is on. A click on the picture
 * turns it on or off; what takes more than a click is in the tile's sheet. The
 * search looks through them all.
 */
export function SettingsView({
  name,
  instructions,
  annotations,
  recording,
  codeTours,
  mobile,
  speech,
  music,
  profiles,
  onProvidersChange,
  onBack
}: {
  name: string | undefined
  instructions: string | undefined
  annotations: boolean
  recording: boolean
  codeTours: boolean
  mobile: boolean
  speech: boolean
  music: boolean
  profiles: Profile[]
  onProvidersChange: () => void
  /** On the Mac Settings takes the whole window; this goes back to where the user was. */
  onBack?: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  /** The setting whose sheet is open. */
  const [open, setOpen] = useState<SceneId>()
  const sheet = useLeaving(open)
  /** The lists a new entry's form is open under. */
  const [adding, setAdding] = useState<{ profiles?: boolean; providers?: boolean }>({})
  const [hints, setHints] = useState<KeyHints>({})
  const [version, setVersion] = useState<string>()
  const [downloads, setDownloads] = useState<Downloads>()
  /** What went wrong saving a switch, per setting. */
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const telegram = useTelegramStatus()
  const remote = useRemoteStatus()
  const look = useLook()
  /** A browser through the remote link: it signs itself out, it cannot link this Mac. */
  const remoteClient = Boolean(window.api.remote)
  const newer = useNewerRelease()
  /** The name being typed in its sheet, which the badge over it shows. */
  const [draftName, setDraftName] = useState<string>()

  useEffect(() => {
    window.api.exa.keyHint().then((hint) => setHints((h) => ({ ...h, exa: hint })))
    window.api.voice.keyHint().then((hint) => setHints((h) => ({ ...h, voice: hint })))
    window.api.telegram.keyHint().then((hint) => setHints((h) => ({ ...h, telegram: hint })))
    window.api.appVersion().then(setVersion)
    window.api.downloads.status().then(setDownloads)
    return window.api.downloads.onStatus(setDownloads)
  }, [])

  function setHint(name: keyof KeyHints, hint: string | null): void {
    setHints((h) => ({ ...h, [name]: hint }))
  }

  /** Saves a switch, and shows what went wrong under its row if it did. */
  async function run(id: string, action: () => Promise<unknown>): Promise<void> {
    setErrors((e) => ({ ...e, [id]: undefined }))
    try {
      await action()
    } catch (e) {
      setErrors((err) => ({ ...err, [id]: errorMessage(e) }))
    }
  }

  /** The button under a list that opens the form for a new entry. */
  const addButton = (list: 'profiles' | 'providers', label: string): ReactNode =>
    !adding[list] && (
      <button
        type="button"
        className="setting-add"
        onClick={() => setAdding((open) => ({ ...open, [list]: true }))}
      >
        <PlusIcon />
        {label}
      </button>
    )
  const stopAdding = (list: 'profiles' | 'providers') => (): void =>
    setAdding((open) => ({ ...open, [list]: false }))

  const settings: SettingDef[] = [
    {
      id: 'voice',
      group: 'can',
      color: COLORS.red,
      name: 'Listens to you',
      line: 'Talk instead of typing.',
      keywords: 'dictation speech to text dictate microphone whisper groq key language arabic',
      on: Boolean(hints.voice),
      action: hints.voice ? 'Change' : 'Set up',
      detail: (
        <>
          <KeySetup
            label="Groq API key"
            hint={hints.voice}
            get="Get a free key"
            from={{ name: 'groq.com', url: 'https://console.groq.com/keys' }}
            how="Groq is who writes down what you say."
            save={window.api.voice.setKey}
            onSaved={(hint) => setHint('voice', hint)}
          />
          {hints.voice && (
            <SettingCard
              mark={<MicIcon />}
              name={touchScreen ? 'Tap the mic and talk' : `Hold ${TALK_KEY} and talk`}
              note={
                touchScreen ? 'Tap again when you are done' : 'Or click the mic by the send button'
              }
            />
          )}
        </>
      )
    },
    {
      id: 'speech',
      group: 'can',
      color: COLORS.blue,
      name: 'Talks to you',
      line: downloadLine(speech, downloads?.supertonic) ?? 'Says it out loud when it needs you.',
      keywords:
        'spoken replies voice speak supertonic audio language arabic german model download samples',
      on: speech,
      toggle: window.api.speech.set,
      needsMore: downloads?.supertonic.state !== 'ready',
      detail: <VoiceBody on={speech} status={downloads?.supertonic} />
    },
    {
      id: 'music',
      group: 'can',
      color: COLORS.violet,
      name: 'Makes music',
      line:
        downloadLine(music, downloads?.music) ??
        'A drum roll when a job is done, songs for videos.',
      keywords:
        'music generation soundtrack background track stable audio demo fanfare jingle download',
      on: music,
      toggle: window.api.setMusic,
      needsMore: downloads?.music.state !== 'ready',
      detail: (
        <DownloadCard
          id="music"
          name="The music maker"
          made="Stable Audio 3 Small, runs on this Mac"
          status={downloads?.music}
        />
      )
    },
    {
      id: 'search',
      group: 'can',
      color: COLORS.teal,
      name: 'Looks things up',
      line: 'Searches the web for you.',
      keywords: 'web search lookup exa key internet',
      on: Boolean(hints.exa),
      action: hints.exa ? 'Change' : 'Set up',
      detail: (
        <KeySetup
          label="Exa API key"
          hint={hints.exa}
          get="Get a key"
          from={{ name: 'exa.ai', url: 'https://dashboard.exa.ai/api-keys' }}
          how="Exa is who it asks to search."
          save={window.api.exa.setKey}
          onSaved={(hint) => setHint('exa', hint)}
        />
      )
    },
    {
      id: 'annotations',
      group: 'can',
      color: COLORS.orange,
      name: 'Points at things',
      line: 'Draws arrows in the browser to show you where to click.',
      keywords: 'browser annotations draw drawing on pages labels pointer tutorial box caption',
      on: annotations,
      toggle: window.api.setAnnotations
    },
    {
      id: 'recording',
      group: 'can',
      color: COLORS.pink,
      name: 'Films the browser',
      line: 'Makes a video of what it does there.',
      keywords: 'browser recording video mp4 demo record screen tab thumbnails ffmpeg download',
      on: recording,
      toggle: window.api.setRecording,
      detail: (
        <DownloadCard
          id="ffmpeg"
          name="Covers for the videos"
          made="Made with ffmpeg"
          status={downloads?.ffmpeg}
        />
      )
    },
    {
      id: 'codeTours',
      group: 'can',
      color: COLORS.green,
      name: 'Shows you around code',
      line: 'Walks you through it, stop by stop.',
      keywords: 'code walkthroughs tour route stops explain source panel narration',
      on: codeTours,
      toggle: window.api.setCodeTours
    },
    {
      id: 'mobile',
      group: 'can',
      color: COLORS.yellow,
      name: 'Taps phone apps',
      line: 'Tries your apps on a phone, like a finger would.',
      keywords:
        'mobile device control ios android simulator emulator metro react native adb installed',
      on: mobile,
      toggle: window.api.setMobile,
      detail: <MobileChecks />
    },
    {
      id: 'remote',
      group: 'reach',
      color: COLORS.blue,
      name: 'From your phone',
      line:
        remote || remoteClient
          ? 'Open your chats anywhere. Scan once.'
          : 'Not available on this computer.',
      keywords:
        'remote link zrok cloudflare tunnel browser pair qr devices Mac control screen sharing sign out',
      on: remoteClient || remote?.on === true,
      // Through the link it cannot be turned off, only signed out of.
      toggle: remoteClient || !remote ? undefined : window.api.remoteLink.setOn,
      action: remoteClient ? 'Open' : undefined,
      needsMore: !remote?.sessions.length,
      // On a server, where the link is set up from its paired devices (main/remote), the
      // link's own body comes before this browser's Sign out.
      detail: (remote || remoteClient) && (
        <>
          {remote && <RemoteLinkBody status={remote} />}
          {remoteClient && <SignedInBody managedHere={Boolean(remote)} />}
        </>
      )
    },
    {
      id: 'telegram',
      group: 'reach',
      color: COLORS.teal,
      name: 'From Telegram',
      line:
        telegram?.state === 'pairing' ? 'One step left: scan the code.' : 'Text it like a friend.',
      keywords: 'telegram bot phone remote chat botfather token pair qr control',
      on: Boolean(hints.telegram),
      action: hints.telegram ? 'Change' : 'Set up',
      detail: (
        <>
          <TelegramBody status={telegram} />
          <KeySetup
            label="Telegram bot token"
            hint={hints.telegram}
            get="Make your bot"
            from={{ name: 'BotFather', url: 'https://t.me/BotFather' }}
            how={
              <>
                Send it <code>/newbot</code>. It gives you a long token.
              </>
            }
            save={window.api.telegram.setKey}
            onSaved={(hint) => setHint('telegram', hint)}
          />
        </>
      )
    },
    {
      id: 'name',
      group: 'is',
      color: COLORS.orange,
      name: 'Its name',
      line: 'What your phone calls it.',
      keywords: 'instance name rename title home screen server',
      on: true,
      action: 'Change',
      detail: (
        <NameForm
          saved={name ?? ''}
          save={(next) => void run('name', () => window.api.setName(next))}
          onDraft={setDraftName}
        />
      )
    },
    {
      id: 'providers',
      group: 'is',
      color: COLORS.pink,
      name: 'Its brains',
      line: 'Add more AI services it can think with.',
      keywords:
        'model providers custom api key base url openai anthropic ollama openrouter models server',
      on: true,
      action: 'Change',
      detail: (
        <>
          <ProvidersBody
            adding={adding.providers === true}
            onAdded={stopAdding('providers')}
            onChange={onProvidersChange}
          />
          {addButton('providers', 'Add a brain')}
        </>
      )
    },
    {
      id: 'instructions',
      group: 'is',
      color: COLORS.violet,
      name: 'What it always remembers',
      line: instructions ? `“${instructions}”` : 'Nothing yet. Tell it once, it always knows.',
      keywords: 'custom instructions prompt system agents claude codex rules language german',
      on: Boolean(instructions),
      action: 'Change',
      detail: (
        <InstructionsForm
          saved={instructions ?? ''}
          save={(next) => void run('instructions', () => window.api.setInstructions(next))}
        />
      )
    },
    {
      id: 'profiles',
      group: 'is',
      color: COLORS.green,
      name: 'Separate worlds',
      line: 'Each has its own projects, chats and browser logins.',
      keywords: 'profiles account switch personal separate cookies logins sessions',
      on: true,
      action: 'Change',
      detail: (
        <>
          <ProfilesBody
            profiles={profiles}
            adding={adding.profiles === true}
            onAdded={stopAdding('profiles')}
          />
          {addButton('profiles', 'Add a world')}
        </>
      )
    },
    {
      id: 'look',
      group: 'is',
      color: COLORS.red,
      name: 'Its clothes',
      line: look?.files
        ? 'The look a chat made for you.'
        : 'Ask any chat: “Give yourself a new look.”',
      keywords: 'custom look appearance theme css style colors fonts layout icons reset default',
      on: look?.files === true && look.on,
      action: look?.files ? undefined : 'How',
      toggle: look?.files ? (on) => window.api.look.setOn(on) : undefined,
      detail: look && (
        <LookBody
          made={look.files}
          onReset={() => void run('look', () => window.api.look.reset())}
        />
      )
    },
    {
      id: 'updates',
      group: 'is',
      color: COLORS.blue,
      name: newer.version
        ? 'A new version is here'
        : newer.version === null
          ? 'Up to date'
          : 'Its version',
      line: newer.version ? `Version ${newer.version} is ready.` : `Version ${version ?? '…'}`,
      keywords: 'app updates update release install newer check',
      on: true,
      action: !CHECKS_UPDATES ? undefined : newer.version ? 'Get it' : 'Check',
      detail: CHECKS_UPDATES && <UpdatesBody version={version} newer={newer} />
    }
  ]

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = settings.filter((setting) => {
    const text = `${setting.name} ${setting.line} ${setting.keywords}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  const opened = settings.find((setting) => setting.id === sheet.shown)

  /** Turns a setting on or off, and opens its sheet when there is more to do once it is on. */
  function flip(setting: SettingDef): void {
    const { id, on, toggle, needsMore } = setting
    if (!toggle) return
    void run(id, () => toggle(!on))
    if (!on && needsMore) setOpen(id)
  }

  function closeSheet(): void {
    // Leaving a field saves it, and closing its sheet leaves it.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setOpen(undefined)
    setAdding({})
    setDraftName(undefined)
  }

  return (
    <div className="settings">
      <header className="settings-bar">
        {onBack && (
          <button type="button" className="settings-back" onClick={onBack}>
            <BackIcon />
            Back
          </button>
        )}
        <label className="settings-search">
          <SearchIcon />
          <input
            type="text"
            aria-label="Search settings"
            placeholder="Find something"
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // A search being cleared keeps Settings open; an empty one leaves it.
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                setQuery('')
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="settings-search-clear"
              aria-label="Clear the search"
              onClick={() => setQuery('')}
            >
              <CloseIcon />
            </button>
          )}
        </label>
      </header>
      <div className="settings-page">
        {(Object.keys(GROUPS) as Group[]).map((group) => {
          const list = found.filter((setting) => setting.group === group)
          if (!list.length) return null
          return (
            <section className="settings-block" key={group}>
              <h1 className="settings-group">{GROUPS[group]}</h1>
              <div className="setting-tiles">
                {list.map((setting) => (
                  <SettingTile
                    key={setting.id}
                    {...setting}
                    sign={name || 'Barebone'}
                    error={errors[setting.id]}
                    onFlip={setting.toggle && (() => flip(setting))}
                    onOpen={setting.detail ? () => setOpen(setting.id) : undefined}
                  />
                ))}
              </div>
            </section>
          )
        })}
        {!found.length && (
          <div className="settings-empty">
            <p>Nothing here is called &ldquo;{query.trim()}&rdquo;.</p>
            <button type="button" className="setting-btn" onClick={() => setQuery('')}>
              Show everything
            </button>
          </div>
        )}
      </div>
      {opened && (
        <SettingsDialog
          title={opened.name}
          onClose={closeSheet}
          leaving={sheet.leaving}
          picture={
            <SettingScene
              id={opened.id}
              on={opened.on}
              sign={(draftName ?? name)?.trim() || 'Barebone'}
            />
          }
          color={opened.color}
        >
          <h2 className="setting-sheet-name">{opened.name}</h2>
          <p className="setting-sheet-line">{opened.line}</p>
          {opened.toggle && (
            <SettingSwitch large label={opened.name} on={opened.on} onChange={() => flip(opened)} />
          )}
          {errors[opened.id] && (
            <div className="msg-error" role="alert">
              {errors[opened.id]}
            </div>
          )}
          <div className="setting-detail">{opened.detail}</div>
        </SettingsDialog>
      )}
    </div>
  )
}

/** What a tile says while the download its setting needs is not here; undefined once it is, or while off. */
function downloadLine(on: boolean, status: DownloadStatus | undefined): string | undefined {
  if (!on || !status || status.state === 'ready') return undefined
  return status.state === 'downloading'
    ? `Downloading, ${Math.floor((100 * status.received) / status.total)}%`
    : 'Needs a download first.'
}
