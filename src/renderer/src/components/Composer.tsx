import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  AGENTS,
  autoModeOn,
  modelOptions,
  type AgentCommand,
  type AgentId,
  type AgentOption,
  type AgentStatus,
  type Chat,
  type ChatPermissions,
  type Skill,
  type Attachment
} from '../../../shared/types'
import { Picker } from './Picker'
import { EffortLevel, EffortLevels, EffortPicker } from './EffortPicker'
import { ModelPicker } from './model-picker/ModelPicker'
import { AgentLogo } from './model-picker/AgentLogo'
import { CompletionMenu, type CompletionItem } from './CompletionMenu'
import { uploadFile } from '../remote/upload'
import { touchScreen } from '../lib/touch'
import { useLeaving } from '../lib/leaving'
import { useSheetSwipe } from '../lib/gestures'
import { addPrompt } from '../../../shared/prompt-history'
import { getCachedHistory, setCachedHistory } from '../lib/chat-cache'
import { LevelMeter } from './LevelMeter'
import { LimitsMeter, LimitsSetup, LimitsWarning } from './LimitsMeter'
import { sendKept, useUnsent } from '../lib/outbox'
import { writePref } from '../lib/prefs'
import { TALK_KEY } from '../lib/platform'
import { useVoiceInput, type VoiceState } from '../lib/voice'
import {
  ChevronDownIcon,
  CloseIcon,
  FileIcon,
  MicIcon,
  PersonaIcon,
  PlusIcon,
  SendIcon,
  ShieldIcon,
  StopIcon
} from './icons'
import { WaitingStrip } from './WaitingStrip'

interface ComposerProps {
  chat: Chat
  statuses: Partial<Record<AgentId, AgentStatus>>
  /** Undefined while the agent session is starting. */
  options?: AgentOption[]
  optionsError?: string
  commands: AgentCommand[]
  skills: Skill[]
  projectPath: string
  /** Switch agents, starting with the given settings (e.g. the model picked with it). */
  onAgentChange: (agent: AgentId, settings: Record<string, string>) => void
  onOptionChange: (optionId: string, value: string) => Promise<void>
  /** The chat is folded into the agent orb: dictation goes to the orb's input. */
  folded: boolean
  /** Voice input started, ended or is being written out, for the orb to show. */
  onVoiceChange: (state: VoiceState) => void
  /**
   * Controls at the two ends of the settings row: on a phone through the
   * remote link, the top bar's buttons move here, within the thumb's reach.
   */
  leading?: React.ReactNode
  trailing?: React.ReactNode
  /**
   * The chat's settings (model, thinking, agent, permissions, usage) behind
   * one button in the settings row, in a sheet from the bottom: a phone's.
   */
  settingsSheet?: boolean
  ref?: React.Ref<ComposerHandle>
}

/** A file being uploaded to the Mac. */
interface Upload {
  id: string
  name: string
  stopper: AbortController
}

/** What the composer lets ChatView do to it. */
export interface ComposerHandle {
  /** Send one of the prompts above the composer as Enter would; what is typed stays. */
  send: (prompt: string) => void
}

/** How much the agent may do without asking, per chat. */
const PERMISSION_MODES = [
  { value: 'ask', name: 'Ask', description: 'Every tool request asks you first' },
  {
    value: 'project',
    name: 'Auto in project',
    description: 'Runs inside the project; asks before touching anything outside'
  },
  { value: 'full', name: 'Full access', description: 'Runs every request without asking' }
]

/** Claude Code's own auto mode, offered in Claude Code chats only. */
const AUTO_MODE = {
  value: 'auto',
  name: 'Auto mode',
  description:
    'Claude Code checks each action and blocks risky ones; asks you when it keeps blocking'
}

const CLAUDE_PERMISSION_MODES = [PERMISSION_MODES[0], AUTO_MODE, ...PERMISSION_MODES.slice(1)]

function permissionModes(agent: AgentId): typeof PERMISSION_MODES {
  return agent === 'claude' ? CLAUDE_PERMISSION_MODES : PERMISSION_MODES
}

function permissionMode(chat: Chat): string {
  if (autoModeOn(chat)) return 'auto'
  if (!chat.bypassPermissions) return 'ask'
  return chat.projectOnly ? 'project' : 'full'
}

/**
 * @-tags. `@browser` tells the agent to work in the built-in browser panel;
 * `@chats` to split the work into new chats that report back.
 */
const TAGS: CompletionItem[] = [
  { name: 'browser', description: 'Use the built-in browser (keeps your logins)', kind: 'tag' },
  { name: 'chats', description: 'Split the work into new chats that report back', kind: 'tag' }
]

/** Text shorter than this gets no suggestion: too little to tell which prompt is meant. */
const SUGGEST_FROM = 3

/**
 * The rest of the line of the newest earlier prompt that starts with the
 * text, case aside. Only to the line's end, so a long prompt is taken a line
 * at a time instead of filling the composer.
 */
function promptSuggestion(history: string[], text: string): string {
  if (text.trim().length < SUGGEST_FROM) return ''
  const typed = text.toLowerCase()
  for (const prompt of history) {
    if (prompt.length <= text.length) continue
    // The prompt's start is cut before lowering, as some letters change length when lowered.
    if (prompt.slice(0, text.length).toLowerCase() !== typed) continue
    const line = prompt.slice(text.length).split('\n', 1)[0]
    if (line) return line
  }
  return ''
}

export const Composer = memo(function Composer({
  chat,
  statuses,
  options,
  optionsError,
  commands,
  skills,
  projectPath,
  onAgentChange,
  onOptionChange,
  folded,
  onVoiceChange,
  leading,
  trailing,
  settingsSheet = false,
  ref
}: ComposerProps): React.JSX.Element {
  // ChatView is keyed by chat, so each chat's composer starts from its saved draft.
  const [text, setText] = useState(chat.draft ?? '')
  const [caret, setCaret] = useState(text.length)
  // Until something is typed here, the draft follows the chat's: the one a phone kept from
  // last time (remote/kept.ts) can be an old one.
  const draft = chat.draft ?? ''
  const [followed, setFollowed] = useState<string | undefined>(draft)
  if (followed !== undefined && text !== followed) setFollowed(undefined)
  else if (followed !== undefined && draft !== followed) {
    setFollowed(draft)
    setText(draft)
    setCaret(draft.length)
  }
  const [menuActive, setMenuActive] = useState(0)
  /** Set when the user closes the menu with Escape, for the text and caret at that moment. */
  const [menuDismissed, setMenuDismissed] = useState<string>()
  /** The settings sheet is open (settingsSheet). */
  const [sheetOpen, setSheetOpen] = useState(false)
  /** It stays while it sinks away. */
  const sheet = useLeaving(sheetOpen)
  const sheetRef = useRef<HTMLDivElement>(null)
  const sheetScrimRef = useRef<HTMLDivElement>(null)
  useSheetSwipe(sheetRef, {
    enabled: settingsSheet && sheetOpen,
    onDismiss: () => setSheetOpen(false),
    scrimRef: sheetScrimRef
  })
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const status = statuses[chat.agent]

  // What is being completed: `/name` at the very start, or `@tag` anywhere before the caret.
  const trigger = useMemo(() => {
    const before = text.slice(0, caret)
    const slash = before.match(/^\/(\S*)$/)
    if (slash) return { kind: 'slash' as const, query: slash[1], start: 0 }
    const mention = before.match(/(?:^|\s)@([^\s@]*)$/)
    if (mention)
      return { kind: 'mention' as const, query: mention[1], start: caret - mention[1].length - 1 }
    return undefined
  }, [text, caret])

  // Project files for @, re-read each time the @ menu opens so new files show up.
  const [files, setFiles] = useState<string[]>([])
  const mentioning = trigger?.kind === 'mention'
  useEffect(() => {
    if (!mentioning) return
    let cancelled = false
    window.api.listFiles(projectPath).then((list) => {
      if (!cancelled) setFiles(list)
    })
    return () => {
      cancelled = true
    }
  }, [mentioning, projectPath])

  const menuItems = useMemo((): CompletionItem[] => {
    if (!trigger) return []
    let all: CompletionItem[]
    if (trigger.kind === 'mention') {
      const q = trigger.query.toLowerCase()
      const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase()
      const matches = files
        .filter((path) => path.toLowerCase().includes(q))
        // File names that start with the query first, then shorter paths.
        .sort(
          (a, b) =>
            Number(!baseName(a).startsWith(q)) - Number(!baseName(b).startsWith(q)) ||
            a.length - b.length
        )
        .slice(0, 50)
        .map((path) => ({ name: path, description: '', kind: 'file' as const }))
      return [...TAGS.filter((t) => t.name.includes(q)), ...matches]
    } else {
      const commandNames = new Set(commands.map((c) => c.name))
      all = [
        ...commands.map((c) => ({ ...c, kind: 'command' as const })),
        ...skills
          // Codex lists each skill it found as a `$name` command.
          .filter((s) => !commandNames.has(s.name) && !commandNames.has(`$${s.name}`))
          .map((s) => ({ name: s.name, description: s.description, kind: 'skill' as const }))
      ]
    }
    const q = trigger.query.toLowerCase()
    return all
      .filter((item) => item.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
  }, [trigger, files, commands, skills])

  const menuOpen = trigger !== undefined && menuDismissed !== `${caret}:${text}`

  // What the user sent in this project's chats, for completing what they type.
  const [history, setHistory] = useState<string[]>(() => getCachedHistory(chat.projectId) ?? [])
  useEffect(() => {
    let cancelled = false
    window.api.promptHistory(chat.projectId).then((saved) => {
      if (cancelled) return
      setHistory((sent) => {
        const merged = sent.reduceRight(addPrompt, saved)
        setCachedHistory(chat.projectId, merged)
        return merged
      })
    })
    return () => {
      cancelled = true
    }
  }, [chat.projectId])
  /** Set when the user closes the suggestion with Escape, for the text at that moment. */
  const [suggestionDismissed, setSuggestionDismissed] = useState<string>()

  function choose(item: CompletionItem): void {
    if (!trigger) return
    const inserted = `${item.kind === 'tag' || item.kind === 'file' ? '@' : '/'}${item.name} `
    const next = text.slice(0, trigger.start) + inserted + text.slice(caret)
    const position = trigger.start + inserted.length
    setText(next)
    setCaret(position)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(position, position)
    })
  }

  useEffect(() => {
    // On a touch screen focus would open the keyboard over the chat just opened: it waits for a tap.
    if (touchScreen) return
    const el = textareaRef.current
    el?.focus()
    // After a restored draft, to go on typing.
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [chat.id])

  // The draft is saved shortly after typing stops, and at once when the chat is
  // left. That save goes out before App asks to delete the chat left if empty
  // (unmount effects run before App's effect), so a chat with a draft stays.
  const chatId = chat.id
  const savedDraft = useRef(text)
  const typedText = useRef(text)
  useEffect(() => {
    typedText.current = text
    if (text === savedDraft.current) return
    const timer = setTimeout(() => {
      savedDraft.current = text
      window.api.setDraft(chatId, text)
    }, 400)
    return () => clearTimeout(timer)
  }, [chatId, text])
  useEffect(
    () => () => {
      if (typedText.current !== savedDraft.current) window.api.setDraft(chatId, typedText.current)
    },
    [chatId]
  )

  /** The rest of an earlier prompt, shown after the caret for Tab to take. */
  const suggestion = useMemo(
    () =>
      !menuOpen && caret === text.length && suggestionDismissed !== text
        ? promptSuggestion(history, text)
        : '',
    [history, text, caret, menuOpen, suggestionDismissed]
  )
  /** Draws the suggestion behind the textarea, wrapped as the text is. */
  const suggestionRef = useRef<HTMLDivElement>(null)

  function acceptSuggestion(): void {
    const next = text + suggestion
    setText(next)
    setCaret(next.length)
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(next.length, next.length))
  }

  const [attachments, setAttachments] = useState<Attachment[]>([])
  /** This chat's messages that the Mac has been slow to take, through the remote link. */
  const unsent = useUnsent()
  const sending = useMemo(
    () => unsent.filter((m) => m.chatId === chat.id && m.slow),
    [unsent, chat.id]
  )
  /** Files on their way to the Mac, through the remote link: shown at once, attached when there. */
  const [uploads, setUploads] = useState<Upload[]>([])
  /**
   * The device's own file picker, through the remote link. In the page, as Safari can
   * drop one that is not while it is open, and what was picked with it.
   */
  const fileInputRef = useRef<HTMLInputElement>(null)
  /** Why files could not be sent to the Mac, through the remote link. */
  const [uploadError, setUploadError] = useState<string>()
  const [dragging, setDragging] = useState(false)

  // While the agent works, a message steers it (see AgentManager.wait).
  const hasMessage = text.trim().length > 0 || attachments.length > 0 || uploads.length > 0
  const canSend = hasMessage && uploads.length === 0 && status?.available !== false

  const addAttachments = (added: Attachment[]): void =>
    setAttachments((current) => [
      ...current,
      ...added.filter((a) => !a.path || !current.some((c) => c.path === a.path))
    ])

  /** Files from a paste or drop. Pasted screenshots have no path, so their data is read. */
  async function attachFiles(files: FileList): Promise<void> {
    // A browser through the remote link has no paths: the files go to the Mac first.
    if (window.api.remote) {
      setUploadError(undefined)
      await Promise.all(Array.from(files).map(upload))
      return
    }
    const added: Attachment[] = []
    for (const file of Array.from(files)) {
      const path = window.api.pathForFile(file)
      if (path) {
        added.push({ name: file.name, path, mimeType: file.type || undefined })
      } else if (file.type.startsWith('image/')) {
        const data = await new Promise<string>((done) => {
          const reader = new FileReader()
          reader.onload = () => done(String(reader.result).split(',')[1] ?? '')
          reader.readAsDataURL(file)
        })
        added.push({ name: file.name || 'Pasted image', mimeType: file.type, data })
      }
    }
    addAttachments(added)
  }

  /** Each file on its own: one that fails does not take the others with it. */
  async function upload(file: File): Promise<void> {
    const stopper = new AbortController()
    const entry: Upload = { id: crypto.randomUUID(), name: file.name || 'File', stopper }
    setUploads((current) => [...current, entry])
    try {
      addAttachments([await uploadFile(file, stopper.signal)])
    } catch (error) {
      if (!stopper.signal.aborted) setUploadError((error as Error).message)
    } finally {
      setUploads((current) => current.filter((u) => u !== entry))
    }
  }

  /** Send what is written. `queued`: to a working chat, it follows the turn instead of steering it. */
  function submit(queued = false): void {
    if (!canSend) return
    // Through the remote link the connection can be gone without a sign: the message is kept
    // until the Mac has it.
    if (window.api.remote) sendKept(chat.id, text.trim(), attachments, queued)
    else window.api.send(chat.id, text.trim(), attachments, queued)
    setHistory((current) => {
      const next = addPrompt(current, text)
      setCachedHistory(chat.projectId, next)
      return next
    })
    setText('')
    setAttachments([])
    setCaret(0)
  }

  /**
   * Put dictated text at the caret, as if typed there, with a space on each
   * side it needs one. With the chat folded away, it goes to the orb's input.
   * On a touch screen it does not open the keyboard: the text is ready to send.
   */
  function insertSpoken(spoken: string): void {
    if (folded) return window.api.orb.draft(spoken)
    const before = text.slice(0, caret)
    const after = text.slice(caret)
    const inserted =
      (before && !/\s$/.test(before) ? ' ' : '') + spoken + (after && !/^\s/.test(after) ? ' ' : '')
    const position = before.length + inserted.length
    setText(before + inserted + after)
    setCaret(position)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el || (touchScreen && document.activeElement !== el)) return
      el.focus()
      el.setSelectionRange(position, position)
    })
  }
  const voice = useVoiceInput(insertSpoken)
  useEffect(() => onVoiceChange(voice.state), [onVoiceChange, voice.state])

  /**
   * Set once the text wraps, until it is emptied: in a narrow chat it then
   * takes a row of its own over the buttons, which stay where they are.
   */
  const [wrapped, setWrapped] = useState(false)
  if (wrapped && text === '') setWrapped(false)
  const attaching = attachments.length > 0 || uploads.length > 0
  const tall = wrapped || attaching

  const composerRef = useRef<HTMLDivElement>(null)
  /** Make the field as tall as the text, and as the suggestion after it. */
  const resize = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    const shown = suggestionRef.current
    el.style.height = 'auto'
    if (shown) shown.style.height = 'auto'
    // At its automatic height the textarea is one line tall (rows).
    if (el.scrollHeight > el.offsetHeight) setWrapped(true)
    const content = Math.max(el.scrollHeight, shown?.scrollHeight ?? 0)
    el.style.height = ''
    if (shown) shown.style.height = ''
    composerRef.current?.style.setProperty('--text-height', `${Math.min(content, 240)}px`)
    if (shown) shown.scrollTop = el.scrollTop
  }, [])

  useLayoutEffect(() => {
    resize()
  }, [text, tall, suggestion, resize])

  // The text wraps anew when the textarea's width or its type (the phone breakpoint) changes.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      resize()
    })
    observer.observe(el)
    const media = window.matchMedia('(max-width: 700px)')
    media.addEventListener('change', resize)
    return () => {
      observer.disconnect()
      media.removeEventListener('change', resize)
    }
  }, [resize])

  // Talking over an agent that speaks: it stops, and does not end up in the recording.
  useEffect(() => {
    if (voice.state === 'recording') void window.api.speech.stop()
  }, [voice.state])
  // The orb shows how loud the microphone is while the chat is folded.
  const { level } = voice
  useEffect(() => {
    if (!folded || voice.state !== 'recording') return
    const timer = setInterval(() => window.api.orb.level(level.current), LEVEL_MS)
    return () => clearInterval(timer)
  }, [folded, voice.state, level])

  useImperativeHandle(ref, () => ({
    send(prompt) {
      if (status?.available === false) return
      window.api.send(chat.id, prompt, [], false)
      setHistory((current) => {
        const next = addPrompt(current, prompt)
        setCachedHistory(chat.projectId, next)
        return next
      })
    }
  }))

  /** Take a waiting message back into the composer, before what is typed there, to edit it. */
  async function editWaiting(id: string): Promise<void> {
    const message = await window.api.takeWaiting(chat.id, id)
    if (!message) return
    const next = text.trim() ? `${message.text}\n\n${text}` : message.text
    setText(next)
    setCaret(next.length)
    addAttachments(message.attachments)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(next.length, next.length)
    })
  }

  /**
   * The options shown besides the model picker (which also covers cline's
   * provider): the thinking effort, with the on/off options (Fast mode,
   * Ultracode) in its menu, and the persona the agent's main conversation
   * runs as (Claude Code's custom agents, offered once the user has some).
   * Anything else the agent offers is ignored, including mode: chats always
   * run in build mode.
   */
  const effort = useMemo(() => options?.find((o) => o.category === 'thought_level'), [options])
  const switches = useMemo(() => options?.filter((o) => o.type === 'boolean') ?? [], [options])
  const persona = useMemo(
    () => options?.find((o) => o.category === 'agent' && o.type !== 'boolean'),
    [options]
  )
  const personaValues = useMemo(
    () =>
      persona?.values.map((v) =>
        v.value === 'default' ? { ...v, name: `Default ${persona.name.toLowerCase()}` } : v
      ),
    [persona]
  )
  /** Who the message goes to: the agent, or for the custom providers the chat's provider. */
  const { source, model: modelOption } = useMemo(() => modelOptions(options ?? []), [options])
  const addressee =
    (chat.agent === 'custom-api' &&
      source?.values.find((v) => v.value === source.currentValue)?.name) ||
    AGENTS.find((a) => a.id === chat.agent)?.label

  /** Apply a model picked in the model picker, with its provider when it has one. */
  const pickModel = useCallback(
    async (agent: AgentId, settings: [string, string][]): Promise<void> => {
      if (agent !== chat.agent) return onAgentChange(agent, Object.fromEntries(settings))
      // In order: the model list depends on the provider set before it.
      for (const [optionId, value] of settings) {
        if (options?.find((o) => o.id === optionId)?.currentValue !== value) {
          await onOptionChange(optionId, value)
        }
      }
    },
    [chat.agent, onAgentChange, onOptionChange, options]
  )
  const error = status?.error ?? optionsError

  const access = permissionMode(chat)
  const setAccess = useCallback(
    (mode: string): void => {
      // Per-chat settings underneath: bypass approves requests,
      // project-only still asks for anything outside the project,
      // auto mode leaves approving to Claude Code's classifier.
      const permissions: ChatPermissions = {
        bypassPermissions: mode === 'project' || mode === 'full',
        projectOnly: mode === 'project',
        autoMode: mode === 'auto'
      }
      void window.api.setPermissions(chat.id, permissions)
      // Remembered for new chats.
      writePref('permissions', permissions)
    },
    [chat.id]
  )
  const limitsSource = options?.find((o) => o.id === 'source')?.currentValue

  /**
   * The chat's settings are all in the model's menu, or each on its row in a
   * phone's settings sheet. What must not go unseen is on the model's button
   * too: full access, and a plan that is running out.
   */
  const starting = !options && !error
  const modelBadge = useMemo(
    () =>
      settingsSheet ? undefined : (
        <>
          {starting
            ? 'Starting…'
            : effort && (
                <span
                  className="effort-signal"
                  title={`Thinking: ${effort.values.find((v) => v.value === effort.currentValue)?.name}`}
                >
                  <EffortLevel option={effort} />
                </span>
              )}
          {access === 'full' && (
            <span className="full-access" title="Full access: runs every request without asking">
              <ShieldIcon width={16} height={16} />
            </span>
          )}
          <LimitsWarning chatId={chat.id} agent={chat.agent} source={limitsSource} />
        </>
      ),
    [settingsSheet, starting, effort, access, chat.id, chat.agent, limitsSource]
  )
  const modelFooter = useMemo(
    () =>
      settingsSheet ? undefined : (
        <>
          <EffortLevels option={effort} switches={switches} onChange={onOptionChange} />
          <div className="setup-row">
            <span>Access</span>
            <div className="segments" role="group" aria-label="Permissions">
              {permissionModes(chat.agent).map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  title={mode.description}
                  aria-pressed={mode.value === access}
                  data-mode={mode.value}
                  onClick={() => setAccess(mode.value)}
                >
                  {mode.name}
                </button>
              ))}
            </div>
          </div>
          {persona && personaValues && (
            <label className="setup-row">
              <span>{persona.name}</span>
              <span className="setup-select">
                <select
                  value={persona.currentValue}
                  onChange={(e) => void onOptionChange(persona.id, e.target.value)}
                >
                  {personaValues.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <ChevronDownIcon width={14} height={14} />
              </span>
            </label>
          )}
          <LimitsSetup chatId={chat.id} agent={chat.agent} source={limitsSource} />
        </>
      ),
    [
      settingsSheet,
      effort,
      switches,
      onOptionChange,
      access,
      setAccess,
      persona,
      personaValues,
      chat.id,
      chat.agent,
      limitsSource
    ]
  )
  const modelPicker = (
    <ModelPicker
      agent={chat.agent}
      projectId={chat.projectId}
      statuses={statuses}
      options={options}
      agentFixed={chat.running}
      onChange={pickModel}
      badge={modelBadge}
      footer={modelFooter}
    />
  )
  const effortPicker = (effort || switches.length > 0) && (
    <EffortPicker option={effort} switches={switches} onChange={onOptionChange} />
  )
  const personaPicker = persona && personaValues && (
    <Picker
      title={persona.name}
      icon={<PersonaIcon width={15} height={15} />}
      value={persona.currentValue}
      // Claude Code's "Default" says nothing on its own beside the other pickers.
      values={personaValues}
      onChange={(value) => void onOptionChange(persona.id, value)}
    />
  )
  const permissionPicker = (
    <div className="permission-mode" data-mode={access}>
      <Picker
        title="Permissions"
        icon={<ShieldIcon width={15} height={15} />}
        value={access}
        values={permissionModes(chat.agent)}
        onChange={setAccess}
      />
    </div>
  )
  const limitsMeter = <LimitsMeter chatId={chat.id} agent={chat.agent} source={limitsSource} />
  /** The model's name on the settings button, else the agent's. */
  const modelName =
    modelOption?.values.find((v) => v.value === modelOption.currentValue)?.name ??
    AGENTS.find((a) => a.id === chat.agent)?.label ??
    chat.agent

  return (
    <>
      {(chat.waitingMessages || sending.length > 0) && (
        <WaitingStrip
          chat={chat}
          messages={chat.waitingMessages ?? []}
          sending={sending}
          onEdit={editWaiting}
        />
      )}
      <div
        ref={composerRef}
        className={`composer${tall ? ' tall' : ''}${dragging ? ' dragging' : ''}${voice.state !== 'idle' ? ' listening' : ''}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          setDragging(false)
          attachFiles(e.dataTransfer.files)
        }}
      >
        {menuOpen && (
          <CompletionMenu
            items={menuItems}
            active={menuActive}
            onHover={setMenuActive}
            onChoose={choose}
          />
        )}
        <div className="composer-leading">
          <button
            type="button"
            className="icon-btn round"
            title="Attach files"
            onClick={async () => {
              const input = fileInputRef.current
              if (!input) return addAttachments(await window.api.pickFiles())
              // Emptied, so the same photo can be picked again.
              input.value = ''
              input.click()
            }}
          >
            <PlusIcon width={20} height={20} />
          </button>
          {window.api.remote && (
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.currentTarget.files) void attachFiles(e.currentTarget.files)
              }}
            />
          )}
        </div>
        <div className="composer-field">
          {attaching && (
            <div className="composer-header">
              <div className="attachments">
                {attachments.map((a, index) => (
                  <span className="attachment" key={`${a.path ?? a.name}-${index}`} title={a.path}>
                    <AttachmentPicture attachment={a} />
                    <span className="attachment-name">{a.name}</span>
                    <button
                      type="button"
                      title="Remove"
                      onClick={() =>
                        setAttachments((current) => current.filter((_, i) => i !== index))
                      }
                    >
                      <CloseIcon width={11} height={11} />
                    </button>
                  </span>
                ))}
                {uploads.map((u) => (
                  <span className="attachment" key={u.id} role="status">
                    <span className="spinner" aria-label="Uploading" />
                    <span className="attachment-name">{u.name}</span>
                    <button type="button" title="Remove" onClick={() => u.stopper.abort()}>
                      <CloseIcon width={11} height={11} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
          {voice.state !== 'idle' && (
            <div className="voice-live" aria-live="polite">
              {voice.state === 'recording' ? (
                <>
                  <span className="voice-dot" />
                  <span className="voice-word">Listening</span>
                </>
              ) : (
                <span className="voice-word shimmer">Writing out…</span>
              )}
            </div>
          )}
          {suggestion && (
            <div className="composer-suggestion" ref={suggestionRef} aria-hidden="true">
              <span className="composer-suggestion-typed">{text}</span>
              {suggestion}
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={text}
            rows={1}
            aria-description={suggestion ? `Suggestion: ${suggestion}. Tab to accept.` : undefined}
            onScroll={(e) => {
              if (suggestionRef.current) suggestionRef.current.scrollTop = e.currentTarget.scrollTop
            }}
            placeholder={
              chat.waiting
                ? settingsSheet
                  ? 'Reply above'
                  : 'Waiting for your answer above'
                : chat.running
                  ? touchScreen
                    ? 'Steer the agent…'
                    : 'Steer, or Tab to queue'
                  : `Ask ${addressee}…`
            }
            onChange={(e) => {
              setText(e.target.value)
              setCaret(e.target.selectionStart)
              setMenuActive(0)
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              // Files and images on the clipboard become attachments; text pastes normally.
              if (e.clipboardData.files.length === 0) return
              e.preventDefault()
              attachFiles(e.clipboardData.files)
            }}
            onKeyDown={(e) => {
              if (menuOpen && menuItems.length > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const step = e.key === 'ArrowDown' ? 1 : -1
                  setMenuActive((i) => (i + step + menuItems.length) % menuItems.length)
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  choose(menuItems[Math.min(menuActive, menuItems.length - 1)])
                  return
                }
              }
              if (menuOpen && e.key === 'Escape') {
                // Handled: closing the menu must not also stop the agent.
                e.preventDefault()
                setMenuDismissed(`${caret}:${text}`)
                return
              }
              if (suggestion && !e.nativeEvent.isComposing) {
                const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey
                if (plain && (e.key === 'Tab' || e.key === 'ArrowRight')) {
                  e.preventDefault()
                  acceptSuggestion()
                  return
                }
                if (e.key === 'Escape') {
                  // As with the menu: hiding the suggestion must not also stop the agent.
                  e.preventDefault()
                  setSuggestionDismissed(text)
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
                return
              }
              const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey
              // While the agent works, Tab queues the message for after its turn.
              if (plain && e.key === 'Tab' && chat.running && canSend) {
                e.preventDefault()
                submit(true)
                return
              }
              // ↑ in an empty composer takes the last waiting message back to edit it.
              const lastWaiting = chat.waitingMessages?.at(-1)
              if (plain && e.key === 'ArrowUp' && !text && lastWaiting) {
                e.preventDefault()
                void editWaiting(lastWaiting.id)
              }
            }}
          />
        </div>
        <div className="composer-trailing">
          {!settingsSheet && modelPicker}
          <button
            type="button"
            className={`icon-btn round voice-button${voice.state === 'recording' ? ' recording' : ''}`}
            title={
              voice.state === 'recording'
                ? touchScreen
                  ? 'Recording: tap to finish'
                  : 'Recording: let go, or click, to finish'
                : voice.state === 'transcribing'
                  ? 'Writing out…'
                  : touchScreen
                    ? 'Tap to talk'
                    : `Hold to talk (or hold ${TALK_KEY}), or click to start and stop`
            }
            disabled={voice.state === 'transcribing'}
            onPointerDown={(e) => {
              // A finger only taps (onClick): one tap starts, the next ends.
              if (touchScreen || e.button !== 0) return
              // The release comes here even when the pointer has left the button.
              e.currentTarget.setPointerCapture(e.pointerId)
              voice.press()
            }}
            onPointerUp={voice.release}
            // A tap, or Enter or Space on the focused button: a click with no pointer.
            onClick={(e) => (touchScreen || e.detail === 0) && voice.press()}
          >
            {voice.state === 'transcribing' ? (
              <span className="spinner" />
            ) : voice.state === 'recording' ? (
              <LevelMeter level={voice.level} />
            ) : (
              <MicIcon width={18} height={18} />
            )}
          </button>
        </div>
        {chat.running && !hasMessage ? (
          <button
            className="send-button stop"
            title="Stop (Esc)"
            onClick={() => window.api.cancel(chat.id)}
          >
            <StopIcon width={16} height={16} />
          </button>
        ) : (
          <button
            className="send-button"
            title={uploads.length > 0 ? 'Uploading…' : 'Send (Enter)'}
            disabled={!canSend}
            onClick={() => submit()}
          >
            <SendIcon width={18} height={18} />
          </button>
        )}
      </div>
      {/* Under the composer: a phone's buttons, and what went wrong; otherwise nothing. */}
      <div className="composer-settings">
        {leading}
        {settingsSheet && (
          <button
            type="button"
            className="settings-summary"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            onClick={() => setSheetOpen(true)}
          >
            <AgentLogo agent={chat.agent} size={18} />
            <span className="settings-summary-text">{modelName}</span>
            {effort && <EffortLevel option={effort} />}
            <ChevronDownIcon width={14} height={14} />
          </button>
        )}
        {voice.error && (
          <span className="composer-error" title={voice.error}>
            {voice.error}
          </span>
        )}
        {uploadError && (
          <span className="composer-error" title={uploadError}>
            {uploadError}
          </span>
        )}
        {settingsSheet && starting && <span className="composer-hint">Starting agent…</span>}
        {error && (
          <span className="composer-error" title={error}>
            {error}
          </span>
        )}
        {trailing && <span className="composer-trailing-end">{trailing}</span>}
      </div>
      {settingsSheet && sheet.shown && (
        <>
          <div
            ref={sheetScrimRef}
            className={`drawer-scrim open${sheet.leaving ? ' leaving' : ''}`}
            onClick={() => setSheetOpen(false)}
          />
          <div
            ref={sheetRef}
            className={`settings-sheet${sheet.leaving ? ' leaving' : ''}`}
            role="dialog"
            aria-label="Chat settings"
          >
            <div className="sheet-grabber" aria-hidden="true" />
            <div className="settings-sheet-head">
              <span>Chat settings</span>
              <button
                type="button"
                className="icon-btn"
                title="Close"
                onClick={() => setSheetOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="settings-sheet-body">
              <SheetRow name="Model">{modelPicker}</SheetRow>
              {effortPicker && <SheetRow name="Thinking">{effortPicker}</SheetRow>}
              {personaPicker && <SheetRow name="Agent">{personaPicker}</SheetRow>}
              <SheetRow name="Permissions">{permissionPicker}</SheetRow>
              <SheetRow name="Usage">{limitsMeter}</SheetRow>
            </div>
          </div>
        </>
      )}
    </>
  )
})

/** One of the settings sheet's rows: its name, and the setting's own picker. Tapping anywhere on the row opens it. */
function SheetRow({
  name,
  children
}: {
  name: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="settings-sheet-row"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, .picker-menu')) return
        e.currentTarget.querySelector<HTMLButtonElement>('.picker-button')?.click()
      }}
    >
      <span className="settings-sheet-name">{name}</span>
      {children}
    </div>
  )
}

/** How often the orb is told the microphone's level while dictating. */
const LEVEL_MS = 50
/** Image files the composer shows a thumbnail of; the types agents accept as images. */
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i

/** An attachment's picture: a pasted image itself, an image file's thumbnail, else a file icon. */
function AttachmentPicture({ attachment }: { attachment: Attachment }): React.JSX.Element {
  const { data, mimeType, path } = attachment
  const [thumbnail, setThumbnail] = useState<string | null>(null)
  useEffect(() => {
    if (data || !path || !IMAGE_FILE.test(path)) return
    let cancelled = false
    window.api.thumbnail(path).then((url) => {
      if (!cancelled) setThumbnail(url)
    })
    return () => {
      cancelled = true
    }
  }, [data, path])
  const src = data ? `data:${mimeType};base64,${data}` : thumbnail
  return src ? <img src={src} alt="" /> : <FileIcon width={13} height={13} />
}
