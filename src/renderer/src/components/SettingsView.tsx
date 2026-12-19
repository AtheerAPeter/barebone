import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { renderSVG } from 'uqr'
import {
  NAME_MAX,
  type DownloadId,
  type Profile,
  type Downloads,
  type DownloadStatus,
  type MobileToolCheck,
  type TelegramStatus,
  type VoiceModelId
} from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { isMac, TALK_KEY } from '../lib/platform'
import { useRemoteStatus } from '../lib/remote'
import { useTelegramStatus } from '../lib/telegram'
import { useLook } from '../lib/look'
import { useUpdateInstall } from '../lib/update'
import {
  ArrowLeftIcon,
  CloseIcon,
  DownloadIcon,
  GlobeIcon,
  MicIcon,
  MusicIcon,
  PaletteIcon,
  PencilIcon,
  PhoneIcon,
  PlayIcon,
  PlugIcon,
  ProfileIcon,
  RouteIcon,
  SearchIcon,
  ServerIcon,
  SlidersIcon,
  SparklesIcon,
  SpeakerIcon,
  TagIcon,
  TelegramIcon,
  TextIcon,
  VideoIcon,
  WaveformIcon,
  WrenchIcon
} from './icons'
import { ProfilesBody } from './ProfilesCard'
import { ProvidersBody } from './ProvidersCard'
import { RemoteLinkBody, SignedInBody } from './RemoteLinkCard'
import { Setting, SubSetting, Switch } from './SettingsRow'

/** The sections of Settings, in the order the side lists them. */
const GROUPS = ['General', 'Agents', 'Abilities', 'Voice', 'Connections'] as const
type Group = (typeof GROUPS)[number]

/** What the side and the page call each section. */
const SECTION_NAMES: Record<Group, string> = {
  General: 'General',
  Agents: 'Agent configuration',
  Abilities: 'Agent tools',
  Voice: 'Voice & audio',
  Connections: 'Connections'
}

const GROUP_ICONS: Record<Group, ReactNode> = {
  General: <SlidersIcon />,
  Agents: <SparklesIcon />,
  Abilities: <WrenchIcon />,
  Voice: <WaveformIcon />,
  Connections: <PlugIcon />
}

/** One setting, as the page needs it: what it is called, how the search finds it, and its controls. */
interface RowDef {
  id: string
  group: Group
  name: string
  /** What it does in a line, for the search. */
  summary: string
  /** Words the search finds it by, beyond its name and summary. */
  keywords: string
  icon: ReactNode
  /** At the end of its line: a switch, a field, a button, or what it is now in words. */
  control?: ReactNode
  /** Under its line: a list, a text box, the lines of what it needs. */
  detail?: ReactNode
}

/** The API keys main keeps, shown by their last four characters. */
interface KeyHints {
  exa?: string | null
  voice?: string | null
  telegram?: string | null
}

/**
 * Settings: every switch, key and link the app has, on one page, in sections
 * listed at the side. A line per setting, with its control at the end of the
 * line and anything longer under it. Voice & audio has a page of its own. The
 * search looks through every section at once.
 */
export function SettingsView({
  name,
  instructions,
  annotations,
  recording,
  codeTours,
  mobile,
  speech,
  voices,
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
  voices: Voices
  music: boolean
  profiles: Profile[]
  onProvidersChange: () => void
  /** On the Mac Settings takes the whole window; this goes back to where the user was. */
  onBack?: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [section, setSection] = useState<Group>('General')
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
  const pageRef = useRef<HTMLDivElement>(null)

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

  const onOff = (
    id: string,
    label: string,
    on: boolean,
    save: (on: boolean) => Promise<unknown>
  ): React.JSX.Element => (
    <Switch
      label={label}
      on={on}
      onChange={(value) => {
        void run(id, () => save(value))
      }}
    />
  )

  /** The button at the end of a list's line that opens the form for a new entry. */
  const addButton = (list: 'profiles' | 'providers', label: string): ReactNode =>
    !adding[list] && (
      <button
        type="button"
        className="btn"
        onClick={() => setAdding((open) => ({ ...open, [list]: true }))}
      >
        {label}
      </button>
    )
  const stopAdding = (list: 'profiles' | 'providers') => (): void =>
    setAdding((open) => ({ ...open, [list]: false }))

  const rows: RowDef[] = [
    {
      id: 'name',
      group: 'General',
      name: 'Instance name',
      summary: 'The name shown when you open Barebone from a remote link.',
      keywords: 'name rename profile title home screen instance server',
      icon: <TagIcon />,
      control: <NameForm saved={name ?? ''} />
    },
    {
      id: 'profiles',
      group: 'General',
      name: 'Profiles',
      summary: 'Keep work and personal projects, chats, and browser logins separate.',
      keywords: 'profile account switch work personal separate cookies logins sessions',
      icon: <ProfileIcon />,
      control: addButton('profiles', 'Add profile'),
      detail: (
        <ProfilesBody
          profiles={profiles}
          adding={adding.profiles === true}
          onAdded={stopAdding('profiles')}
        />
      )
    },
    {
      id: 'look',
      group: 'General',
      name: 'Custom appearance',
      summary: 'Ask a chat to customize the app’s colors, fonts, and layout.',
      keywords: 'look theme css style colors fonts layout appearance icons reset custom',
      icon: <PaletteIcon />,
      control: look?.files ? (
        onOff('look', 'Custom appearance', look.on, (on) => window.api.look.setOn(on))
      ) : (
        <span className="setting-status">Default</span>
      ),
      detail: look?.files && (
        <SubSetting name="Barebone’s own look" note="The custom look’s files go to the Trash">
          <button
            type="button"
            className="btn"
            onClick={() => void run('look', () => window.api.look.reset())}
          >
            Reset
          </button>
        </SubSetting>
      )
    },
    {
      id: 'updates',
      group: 'General',
      name: 'App updates',
      summary: CHECKS_UPDATES
        ? 'Barebone checks for new versions automatically.'
        : 'Barebone is updated by installing its new build.',
      keywords: 'version update release install newer',
      icon: <DownloadIcon />,
      control: <UpdatesBody version={version} />
    },
    {
      id: 'providers',
      group: 'Agents',
      name: 'Model providers',
      summary: 'The APIs chats can run on. Each one adds its models to the model picker.',
      keywords: 'custom api key base url openai anthropic ollama openrouter models server',
      icon: <ServerIcon />,
      control: addButton('providers', 'Add provider'),
      detail: (
        <ProvidersBody
          adding={adding.providers === true}
          onAdded={stopAdding('providers')}
          onChange={onProvidersChange}
        />
      )
    },
    {
      id: 'instructions',
      group: 'Agents',
      name: 'Custom instructions',
      summary: 'One block of text every new chat is told before it starts.',
      keywords: 'prompt system agents claude codex rules language german',
      icon: <TextIcon />,
      detail: <InstructionsForm saved={instructions ?? ''} />
    },
    {
      id: 'annotations',
      group: 'Abilities',
      name: 'Browser annotations',
      summary: 'Agents can box, point and caption in the browser, then wait for your click.',
      keywords: 'browser draw arrows labels pointer tutorial annotations',
      icon: <PencilIcon />,
      control: onOff('annotations', 'Browser annotations', annotations, window.api.setAnnotations)
    },
    {
      id: 'recording',
      group: 'Abilities',
      name: 'Browser recording',
      summary: 'Agents can record a browser tab as an MP4, with their voice.',
      keywords: 'video mp4 demo walkthrough record screen tab thumbnails ffmpeg',
      icon: <VideoIcon />,
      control: onOff('recording', 'Browser recording', recording, window.api.setRecording),
      detail: (
        <SubSetting name="Video thumbnails" note={sized('Made with ffmpeg', downloads?.ffmpeg)}>
          <DownloadBody id="ffmpeg" what="ffmpeg" status={downloads?.ffmpeg} />
        </SubSetting>
      )
    },
    {
      id: 'codeTours',
      group: 'Abilities',
      name: 'Code walkthroughs',
      summary: 'Agents can walk you through code, stop after stop, in the code panel.',
      keywords: 'code tour route stops explain source panel narration',
      icon: <RouteIcon />,
      control: onOff('codeTours', 'Code walkthroughs', codeTours, window.api.setCodeTours)
    },
    {
      id: 'mobile',
      group: 'Abilities',
      name: 'Mobile device control',
      summary: 'Agents can read and tap screens on simulators and emulators.',
      keywords: 'ios android simulator emulator device metro react native adb',
      icon: <PhoneIcon />,
      control: onOff('mobile', 'Mobile device control', mobile, window.api.setMobile),
      detail: mobile && <MobileChecks />
    },
    {
      id: 'voice',
      group: 'Voice',
      name: 'Dictation',
      summary: `Hold ${TALK_KEY} or the mic to dictate; Whisper on Groq writes it out.`,
      keywords: 'speech to text dictate microphone whisper groq language arabic',
      icon: <MicIcon />,
      control: (
        <KeyForm
          label="Groq API key"
          hint={hints.voice}
          save={window.api.voice.setKey}
          onSaved={(hint) => setHint('voice', hint)}
        />
      )
    },
    {
      id: 'speech',
      group: 'Voice',
      name: 'Spoken replies',
      summary: 'Agents can say things out loud in a natural voice on this Mac.',
      keywords:
        'voice speak out loud supertonic voxcpm audio language arabic german model download samples',
      icon: <SpeakerIcon />,
      control: onOff('speech', 'Spoken replies', speech, window.api.speech.set),
      detail: <VoicesBody on={speech} voices={voices} downloads={downloads} />
    },
    {
      id: 'music',
      group: 'Voice',
      name: 'Music generation',
      summary:
        'Agents can make music on this Mac: a drum roll when a task is done, tracks for videos.',
      keywords:
        'music soundtrack background track stable audio video demo drum roll fanfare jingle',
      icon: <MusicIcon />,
      control: onOff('music', 'Music generation', music, window.api.setMusic),
      detail: (
        <SubSetting name="Stable Audio 3 Small" note={sized('Runs on this Mac', downloads?.music)}>
          <DownloadBody id="music" what="the music model" status={downloads?.music} />
        </SubSetting>
      )
    },
    {
      id: 'search',
      group: 'Connections',
      name: 'Web search',
      summary: 'Chats look things up on the web through Exa.',
      keywords: 'web lookup exa search key internet',
      icon: <SearchIcon />,
      control: (
        <KeyForm
          label="Exa API key"
          hint={hints.exa}
          save={window.api.exa.setKey}
          onSaved={(hint) => setHint('exa', hint)}
        />
      )
    },
    {
      id: 'telegram',
      group: 'Connections',
      name: 'Telegram bot',
      summary: 'Guide a chat from your phone through your own bot.',
      keywords: 'telegram bot phone remote chat botfather pair qr',
      icon: <TelegramIcon />,
      control: (
        <KeyForm
          label="Telegram bot token"
          hint={hints.telegram}
          save={window.api.telegram.setKey}
          onSaved={(hint) => setHint('telegram', hint)}
        />
      ),
      detail: <TelegramStatusBlock status={telegram} />
    },
    {
      id: 'remote',
      group: 'Connections',
      name: 'Remote link',
      summary: 'Use chats from a browser on your phone or another computer.',
      keywords:
        'remote zrok cloudflare tunnel phone browser pair qr link devices Mac control screen sharing',
      icon: <GlobeIcon />,
      // Through the link, its line under the name is this browser's, with Sign out.
      control: remoteClient ? undefined : remote ? (
        onOff('remote', 'Remote link', remote.on, window.api.remoteLink.setOn)
      ) : (
        <span className="setting-status">Unavailable</span>
      ),
      // Through the link it signs the browser out; on a server, where the link is set
      // up from its paired devices (main/remote), the link's own body comes first.
      detail: (
        <>
          {remote && <RemoteLinkBody status={remote} />}
          {remoteClient && <SignedInBody managedHere={Boolean(remote)} />}
        </>
      )
    }
  ]

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const searching = words.length > 0
  const matches = (row: RowDef): boolean => {
    const text =
      `${row.name} ${row.summary} ${SECTION_NAMES[row.group]} ${row.keywords}`.toLowerCase()
    return words.every((word) => text.includes(word))
  }
  // A search looks through every section. Voice & audio is a page of its own; the rest share one.
  const groups: readonly Group[] = searching
    ? GROUPS
    : section === 'Voice'
      ? ['Voice']
      : GROUPS.filter((group) => group !== 'Voice')
  const found = searching && rows.some(matches)

  /** A section's tab: brings its heading to the top of the page (after a search is cleared). */
  function showSection(group: Group): void {
    setSection(group)
    setQuery('')
    requestAnimationFrame(() =>
      pageRef.current
        ?.querySelector<HTMLElement>(`[data-group="${group}"]`)
        ?.scrollIntoView({ block: 'start' })
    )
  }

  /** The tab of the section at the top of the page, as the page scrolls. */
  function followScroll(): void {
    const page = pageRef.current
    if (!page || searching || section === 'Voice') return
    const top =
      page.getBoundingClientRect().top + parseFloat(getComputedStyle(page).scrollPaddingTop) + 1
    const blocks = Array.from(page.querySelectorAll<HTMLElement>('.settings-block'))
    const current = blocks.filter((block) => block.getBoundingClientRect().top <= top).pop()
    setSection((current?.dataset.group ?? GROUPS[0]) as Group)
  }

  return (
    <div className="settings">
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings sections">
          {onBack && (
            <button type="button" className="settings-back" onClick={onBack}>
              <ArrowLeftIcon />
              Back to app
            </button>
          )}
          <label className="settings-search">
            <SearchIcon />
            <input
              type="text"
              aria-label="Search settings"
              placeholder="Search settings"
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
          <div className="settings-sections">
            {GROUPS.map((group) => (
              <button
                key={group}
                type="button"
                className="settings-section"
                aria-current={!searching && section === group ? 'page' : undefined}
                onClick={() => showSection(group)}
              >
                {GROUP_ICONS[group]}
                {SECTION_NAMES[group]}
              </button>
            ))}
          </div>
        </nav>
        <div className="settings-page" ref={pageRef} onScroll={followScroll}>
          {groups.map((group) => {
            const list = rows.filter((row) => row.group === group && matches(row))
            if (!list.length) return null
            return (
              <section className="settings-block" key={group} data-group={group}>
                <h1 className="settings-group">{SECTION_NAMES[group]}</h1>
                <div className="settings-list">
                  {list.map((row) => (
                    <Setting
                      key={row.id}
                      icon={row.icon}
                      name={row.name}
                      note={row.summary}
                      control={row.control}
                      detail={row.detail}
                      error={errors[row.id]}
                    />
                  ))}
                </div>
              </section>
            )
          })}
          {searching && !found && (
            <div className="settings-empty">
              <p>No setting matches &ldquo;{query.trim()}&rdquo;.</p>
              <button type="button" className="btn" onClick={() => setQuery('')}>
                Clear search
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * An API key the main process keeps, shown by its last four characters. Typing
 * one brings up the button that saves it; a saved one can be removed.
 */
function KeyForm({
  label,
  hint,
  save,
  onSaved
}: {
  label: string
  /** The saved key's last four characters; null when none is saved. */
  hint: string | null | undefined
  save: (key: string | null) => Promise<string | null>
  onSaved: (hint: string | null) => void
}): React.JSX.Element {
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  async function store(value: string | null): Promise<void> {
    setError(undefined)
    setSaving(true)
    try {
      onSaved(await save(value))
      setKey('')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <form
        className="settings-row setting-field"
        onSubmit={(e) => {
          e.preventDefault()
          if (key.trim()) void store(key)
        }}
      >
        <input
          type="password"
          aria-label={label}
          placeholder={hint ? `Saved, ends in ${hint}` : label}
          value={key}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setKey(e.target.value)}
        />
        {key.trim() ? (
          <button type="submit" className="btn primary" disabled={saving}>
            {hint ? 'Replace' : 'Save'}
          </button>
        ) : (
          hint && (
            <button
              type="button"
              className="label-btn danger"
              disabled={saving}
              onClick={() => void store(null)}
            >
              Remove
            </button>
          )
        )}
      </form>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** What this Barebone is called; empty goes back to "Barebone". Save shows once it is changed. */
function NameForm({ saved }: { saved: string }): React.JSX.Element {
  const [text, setText] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  async function save(): Promise<void> {
    setSaving(true)
    setError(undefined)
    try {
      await window.api.setName(text)
      setText(text.trim().replace(/\s+/g, ' '))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <form
        className="settings-row setting-field"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input
          aria-label="Instance name"
          placeholder="Barebone"
          value={text}
          maxLength={NAME_MAX}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
        />
        {text.trim() !== saved && (
          <button type="submit" className="btn primary" disabled={saving}>
            Save
          </button>
        )}
      </form>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** The user's own instructions, given to every agent's new chats. Save shows once they are changed. */
function InstructionsForm({ saved }: { saved: string }): React.JSX.Element {
  const [text, setText] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  async function save(): Promise<void> {
    setSaving(true)
    setError(undefined)
    try {
      await window.api.setInstructions(text)
      setText(text.trim())
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <form
        className="settings-instructions"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <textarea
          aria-label="Custom instructions"
          rows={4}
          value={text}
          placeholder="What every new chat should know. For example: answer in German."
          onChange={(e) => setText(e.target.value)}
        />
        {text.trim() !== saved && (
          <div className="new-skill-actions">
            <button type="button" className="btn" disabled={saving} onClick={() => setText(saved)}>
              Discard
            </button>
            <button type="submit" className="btn primary" disabled={saving}>
              Save
            </button>
          </div>
        )}
      </form>
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** What Settings has for the voices: the ones turned off, and which speaks what. */
export interface Voices {
  off: VoiceModelId[]
  voiceFor: { arabic?: VoiceModelId; other?: VoiceModelId }
  supertonicInChats: boolean
  description?: string
}

/** The voices, as Settings lists them. */
const VOICES: { id: VoiceModelId; name: string; about: string }[] = [
  { id: 'supertonic', name: 'Supertonic 3', about: 'Fast, one tone' },
  { id: 'voxcpm2', name: 'VoxCPM2', about: 'Natural, with moods' }
]

/** The voice VoxCPM2 speaks in until another is described (main/speech). */
const DEFAULT_VOICE = 'A warm, friendly man in his thirties with a clear, natural voice'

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

const megabytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`

/** A line about a download, with how big it is once that is known. */
const sized = (text: string, status: DownloadStatus | undefined): string =>
  status ? `${text} · ${megabytes(status.total)}` : text

/** Runs an action, keeping what went wrong to show under it. */
function useAction(): [string | undefined, (action: () => Promise<unknown>) => Promise<void>] {
  const [error, setError] = useState<string>()
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setError(undefined)
    try {
      await action()
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  return [error, run]
}

/**
 * Something the app downloads (a voice, the music model, ffmpeg), as the
 * controls of its line: the button that starts it, a bar with Cancel while it
 * comes, and Remove once it is here. `ready` is what shows before Remove then.
 */
function DownloadBody({
  id,
  what,
  status,
  ready
}: {
  id: DownloadId
  what: string
  status: DownloadStatus | undefined
  ready?: ReactNode
}): React.JSX.Element | null {
  const [error, run] = useAction()
  if (!status) return null
  const fetch = (): void => void run(() => window.api.downloads.fetch(id))
  return (
    <>
      {status.state === 'downloading' && (
        <>
          <div className="speech-progress">
            <div style={{ width: `${(100 * status.received) / status.total}%` }} />
          </div>
          <span className="setting-status">
            {megabytes(status.received)} of {megabytes(status.total)}
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => void run(() => window.api.downloads.cancel(id))}
          >
            Cancel
          </button>
        </>
      )}
      {status.state === 'missing' && (
        <button type="button" className="btn" aria-label={`Download ${what}`} onClick={fetch}>
          <DownloadIcon />
          Download
        </button>
      )}
      {status.state === 'failed' && (
        <button type="button" className="btn" onClick={fetch}>
          Try again
        </button>
      )}
      {status.state === 'ready' && (
        <>
          {ready}
          <button
            type="button"
            className="label-btn danger"
            aria-label={`Remove ${what}`}
            onClick={() => void run(() => window.api.downloads.remove(id))}
          >
            Remove
          </button>
        </>
      )}
      {status.state === 'failed' && <div className="msg-error">{status.message}</div>}
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/**
 * The voices under Spoken replies, a line each: its download, its samples and
 * its switch. Then which one speaks Arabic and which every other language,
 * and the voice VoxCPM2 speaks in, made from a description.
 */
function VoicesBody({
  on,
  voices,
  downloads
}: {
  on: boolean
  voices: Voices
  downloads: Downloads | undefined
}): React.JSX.Element | null {
  const [error, run] = useAction()
  if (!downloads) return null
  const usable = (id: VoiceModelId): boolean =>
    on && downloads[id].state === 'ready' && !voices.off.includes(id)
  const picked = (which: 'arabic' | 'other'): VoiceModelId => voices.voiceFor[which] ?? 'supertonic'

  return (
    <>
      {VOICES.map((voice) => (
        <SubSetting key={voice.id} name={voice.name} note={sized(voice.about, downloads[voice.id])}>
          <DownloadBody
            id={voice.id}
            what={voice.name}
            status={downloads[voice.id]}
            ready={
              usable(voice.id) &&
              SAMPLES.map((sample) => (
                <button
                  key={sample.language}
                  type="button"
                  className="label-btn"
                  aria-label={`Hear ${voice.name} in ${sample.name}`}
                  onClick={() =>
                    void run(() => window.api.speech.sample(sample.text, sample.language, voice.id))
                  }
                >
                  <PlayIcon />
                  {sample.name}
                </button>
              ))
            }
          />
          {downloads[voice.id].state === 'ready' && (
            <Switch
              label={voice.name}
              on={!voices.off.includes(voice.id)}
              onChange={(value) => void run(() => window.api.speech.setVoiceOn(voice.id, value))}
            />
          )}
        </SubSetting>
      ))}
      {usable('voxcpm2') && (
        // An agent can change the voice too (set_voice): the field starts anew then.
        <VoiceDescription
          key={voices.description ?? DEFAULT_VOICE}
          description={voices.description ?? DEFAULT_VOICE}
        />
      )}
      {(['arabic', 'other'] as const).map((which) => (
        <SubSetting
          key={which}
          name={which === 'arabic' ? 'Voice for Arabic' : 'Voice for other languages'}
        >
          <div className="segmented">
            {VOICES.map((voice) => (
              <button
                key={voice.id}
                type="button"
                className={picked(which) === voice.id ? 'on' : ''}
                disabled={!usable(voice.id)}
                onClick={() => void run(() => window.api.speech.setVoiceFor(which, voice.id))}
              >
                {voice.name}
              </button>
            ))}
          </div>
        </SubSetting>
      ))}
      {usable('supertonic') && usable('voxcpm2') && (
        <SubSetting name="Supertonic in chats" note="Starts at once. Videos keep the voices above">
          <Switch
            label="Supertonic in chats"
            on={voices.supertonicInChats}
            onChange={(value) => void run(() => window.api.speech.setSupertonicInChats(value))}
          />
        </SubSetting>
      )}
      {error && <div className="msg-error">{error}</div>}
    </>
  )
}

/** The voice VoxCPM2 speaks in: a description, made into a voice on this Mac. */
function VoiceDescription({ description }: { description: string }): React.JSX.Element {
  const [text, setText] = useState(description)
  const [making, setMaking] = useState(false)
  const [error, run] = useAction()

  return (
    <form
      className="setting-sub setting-sub-stack"
      onSubmit={(e) => {
        e.preventDefault()
        setMaking(true)
        void run(() => window.api.speech.makeVoice(text)).finally(() => setMaking(false))
      }}
    >
      <label className="setting-sub-name" htmlFor="voice-description">
        VoxCPM2’s voice
      </label>
      <div className="settings-row">
        <input
          id="voice-description"
          value={text}
          placeholder={DEFAULT_VOICE}
          onChange={(e) => setText(e.target.value)}
        />
        {text.trim() && text.trim() !== description && (
          <button type="submit" className="btn primary" disabled={making}>
            {making ? 'Making it…' : 'Make this voice'}
          </button>
        )}
      </div>
      {error && <div className="msg-error">{error}</div>}
    </form>
  )
}

/** Whether the tools the device tools need are on this Mac, under the Mobile device control row. */
function MobileChecks(): React.JSX.Element | null {
  const [checks, setChecks] = useState<MobileToolCheck[]>()

  useEffect(() => {
    window.api.devices.checks().then(setChecks)
  }, [])

  if (!checks) return null
  return (
    <>
      {checks.map((check) => (
        <SubSetting
          key={check.name}
          name={check.name}
          note={check.found ? `For ${check.use}` : <code>{check.install}</code>}
        >
          <span className={`setting-status ${check.found ? 'ok' : 'warn'}`}>
            {check.found ? 'Installed' : 'Missing'}
          </span>
        </SubSetting>
      ))}
    </>
  )
}

/**
 * Pairing with the bot: a QR code of its start link for the phone's camera,
 * and the same link for Telegram on this Mac. Opening it sends the bot the code.
 */
function TelegramPairing({ bot, code }: { bot: string; code: string }): React.JSX.Element {
  const link = `https://t.me/${bot}?start=${code}`
  const qr = useMemo(
    () => `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(link, { ecc: 'M', border: 2 }))}`,
    [link]
  )
  return (
    <div className="telegram-pair">
      <img src={qr} alt="QR code of the pairing link" width={132} height={132} />
      <p>
        Scan this with your phone&apos;s camera and press Start in @{bot}. With Telegram on this
        Mac,{' '}
        <a href={`tg://resolve?domain=${bot}&start=${code}`} target="_blank" rel="noreferrer">
          open it here
        </a>{' '}
        instead.
      </p>
    </div>
  )
}

/** Where the Telegram bot stands: pairing, paired, or what went wrong. */
function TelegramStatusBlock({
  status
}: {
  status: TelegramStatus | undefined
}): React.JSX.Element | null {
  if (!status) return null
  return (
    <>
      {status.state === 'pairing' && status.bot && status.code && (
        <TelegramPairing bot={status.bot} code={status.code} />
      )}
      {status.state === 'ready' && (
        <SubSetting
          name={status.bot ? `@${status.bot}` : 'Your bot'}
          note={status.linkedTitle ? `Controls ${status.linkedTitle}` : 'No chat is linked yet'}
        >
          <span className="setting-status ok">Paired</span>
        </SubSetting>
      )}
      {status.error && <div className="msg-error">{status.error}</div>}
    </>
  )
}

/**
 * Releases install on the Mac only (main/updates.ts): elsewhere, as in the
 * app's window on a Linux server, a new build is installed in its place.
 */
const CHECKS_UPDATES = isMac || window.api.remote

/** The app's version and a check for a newer release, which it can install from here. */
function UpdatesBody({ version }: { version: string | undefined }): React.JSX.Element {
  /** The newer release found; null once a check finds none; undefined before any. */
  const [newer, setNewer] = useState<string | null>()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string>()
  const update = useUpdateInstall()

  useEffect(() => {
    // The app checks on its own every few hours; a release it found shows at once.
    window.api.update.available().then((found) => found && setNewer(found))
    return window.api.update.onAvailable(setNewer)
  }, [])

  async function check(): Promise<void> {
    setChecking(true)
    setError(undefined)
    try {
      setNewer(await window.api.update.check())
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setChecking(false)
    }
  }

  const current = `v${version ?? '…'}`
  if (!CHECKS_UPDATES) return <span className="setting-status">{current}</span>

  return (
    <>
      <span className="setting-status">
        {newer ? `v${newer} is out` : newer === null ? `${current} is the latest` : current}
      </span>
      {newer ? (
        <button
          type="button"
          className="btn primary"
          title="Quits Barebone, installs the update and opens it again"
          disabled={update.installing}
          onClick={update.install}
        >
          {update.installing ? 'Updating…' : 'Update'}
        </button>
      ) : (
        <button type="button" className="btn" disabled={checking} onClick={() => void check()}>
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      )}
      {(error ?? update.error) && <div className="msg-error">{error ?? update.error}</div>}
    </>
  )
}
