import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  AgentCommand,
  AgentId,
  AgentOption,
  AgentStatus,
  Chat,
  ChatBackground,
  ChatItem,
  FormAnswers,
  FormField,
  OrbLine,
  OrbState,
  Prompt,
  Skill
} from '../../../shared/types'
import { AGENTS, formDefaults } from '../../../shared/types'
import {
  callKind,
  callVerb,
  category,
  commandText,
  callWords,
  groupCategories,
  groupSteps,
  harnessTool,
  isWebSearch,
  looksAround,
  spokenText,
  toolKindAndTarget,
  toolLabel,
  type Category,
  type Harness
} from '../../../shared/tool-calls'
import { renderMarkdown } from '../lib/markdown'
import {
  getCachedItems,
  getCachedSession,
  getCachedSkills,
  sameItems,
  setCachedItems,
  setCachedSession,
  setCachedSkills,
  updateCachedSession
} from '../lib/chat-cache'
import { BotCard } from './BotPane'
import { BotAvatar } from './BotAvatar'
import { BotsContext } from '../lib/bots'
import { ChatImages } from '../lib/chat-images'
import { elapsed } from '../lib/time'
import type { VoiceState } from '../lib/voice'
import { Composer, type ComposerHandle } from './Composer'
import { PinnedPrompts } from './PinnedPrompts'
import { Collapse } from './Collapse'
import { Thumbnails } from './Thumbnails'
import { touchScreen } from '../lib/touch'
import {
  BookIcon,
  ChatIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  DiffIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  LockIcon,
  PencilIcon,
  PhoneIcon,
  PullIcon,
  SearchIcon,
  ShieldIcon,
  StopIcon,
  TerminalIcon,
  WrenchIcon
} from './icons'

interface ChatViewProps {
  chat: Chat
  statuses: Partial<Record<AgentId, AgentStatus>>
  projectPath: string
  onAgentChange: (agent: AgentId, settings: Record<string, string>) => void
  onOptionChange: (optionId: string, value: string) => Promise<void>
  /** The chat is folded away; the agent orb over the browser shows what it does. */
  folded: boolean
  /** The chat's agent is speaking (the speak tool). */
  speaking: boolean
  /** Show the chat's browser tab, through the remote link; none where it cannot. */
  onOpenBrowser?: () => void
  /** Out of sight while a bot's other pane shows, kept with its place and live output. */
  hidden?: boolean
  /** Controls at the ends of the composer's settings row (Composer). */
  composerLeading?: React.ReactNode
  composerTrailing?: React.ReactNode
  /** The chat's settings behind one button, in a sheet (Composer). */
  composerSettingsSheet?: boolean
  /** The user's prompts, above the composer. */
  prompts: Prompt[]
}

export function ChatView({
  chat,
  statuses,
  projectPath,
  onAgentChange,
  onOptionChange,
  folded,
  speaking,
  onOpenBrowser,
  hidden = false,
  composerLeading,
  composerTrailing,
  composerSettingsSheet,
  prompts
}: ChatViewProps): React.JSX.Element {
  const composerRef = useRef<ComposerHandle>(null)
  const initialItems = getCachedItems(chat.id)
  const initialSession = getCachedSession(chat.id, chat.agent)
  const initialSkills = getCachedSkills(projectPath)
  const [viewData, setViewData] = useState(() => buildChatViewData(initialItems?.items ?? []))
  const { items, turns, images } = viewData
  const [options, setOptions] = useState<AgentOption[] | undefined>(() => initialSession?.options)
  const [optionsError, setOptionsError] = useState<string | undefined>(() => initialSession?.error)
  const [commands, setCommands] = useState<AgentCommand[]>(() => initialSession?.commands ?? [])
  const [skills, setSkills] = useState<Skill[]>(() => initialSkills?.skills ?? [])
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  /** The scroll view's height when last seen: a scroll that comes with a new one is the layout's, not the user's. */
  const viewHeight = useRef(0)
  const [scrolledUp, setScrolledUp] = useState(false)
  const dragStartY = useRef<number | null>(null)

  const plan = useMemo(() => items.findLast((i) => i.kind === 'plan'), [items])
  // The agent waits for the user to click in the browser (wait_for_click).
  const waitsForClick = useMemo(
    () =>
      items.some(
        (i) =>
          i.kind === 'tool' &&
          isRunning(i) &&
          harnessTool(i)?.server === 'browser' &&
          harnessTool(i)?.name === 'wait_for_click'
      ),
    [items]
  )
  const sendPinnedPrompt = useCallback((text: string) => composerRef.current?.send(text), [])
  const bot = useContext(BotsContext).projects.find(
    (p) => p.id === chat.projectId && p.bot && !chat.startedBy
  )
  // Messages sent while the agent works (steering) start a part of the turn
  // it is working on: the parts at the end, which the turn's end has not
  // timed yet, are all its own, and stay open until it ends.
  const workingFrom = useMemo(() => {
    let from = turns.length
    while (from > 0 && turns[from - 1].user?.workedMs === undefined) from--
    return from
  }, [turns])
  /** Items there when the chat opened; only ones that arrive after animate in. */
  const [loaded, setLoaded] = useState<Set<string> | undefined>(() => initialItems?.loaded)

  useEffect(() => {
    let cancelled = false
    stickToBottom.current = true
    const arrivedBeforeLoad = new Map<string, ChatItem>()
    let initialLoaded = false
    window.api.getMessages(chat.id).then((fetched) => {
      if (cancelled) return
      initialLoaded = true
      let merged = fetched
      if (arrivedBeforeLoad.size > 0) {
        merged = fetched.slice()
        const index = new Map(merged.map((item, i) => [item.id, i]))
        for (const item of arrivedBeforeLoad.values()) {
          const at = index.get(item.id)
          if (at === undefined) {
            index.set(item.id, merged.length)
            merged.push(item)
          } else merged[at] = item
        }
        arrivedBeforeLoad.clear()
      }
      const ids = new Set(merged.map((item) => item.id))
      setCachedItems(chat.id, merged, ids)
      setViewData((current) =>
        sameItems(current.items, merged) ? current : buildChatViewData(merged, current)
      )
      setLoaded((prev) => prev ?? ids)
    })
    // Streaming sends an update per chunk, often faster than the screen redraws,
    // so updates are collected and applied once per frame.
    let queued = new Map<string, ChatItem>()
    let frame = 0
    const apply = (): void => {
      frame = 0
      const updates = queued
      queued = new Map()
      setViewData((current) => {
        const next = current.items.slice()
        const index = new Map(next.map((item, i) => [item.id, i]))
        for (const item of updates.values()) {
          const at = index.get(item.id)
          if (at === undefined) {
            index.set(item.id, next.length)
            next.push(item)
          } else next[at] = item
        }
        setCachedItems(chat.id, next)
        return buildChatViewData(next, current)
      })
    }
    const off = window.api.onItem((chatId, item) => {
      if (chatId !== chat.id) return
      if (!initialLoaded) arrivedBeforeLoad.set(item.id, item)
      queued.set(item.id, item)
      frame ||= requestAnimationFrame(apply)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      off()
    }
  }, [chat.id])

  // Opening the chat starts its agent session, whose options (model, mode, ...) fill the pickers.
  useEffect(() => {
    let cancelled = false
    window.api.openChat(chat.id).then((result) => {
      if (cancelled) return
      setCachedSession(chat.id, chat.agent, {
        options: result.options,
        commands: result.commands,
        error: result.error
      })
      setOptions(result.options)
      setCommands(result.commands)
      setOptionsError(result.error)
    })
    const offOptions = window.api.onOptions((chatId, next) => {
      if (chatId !== chat.id) return
      updateCachedSession(chat.id, chat.agent, { options: next })
      setOptions(next)
    })
    const offCommands = window.api.onCommands((chatId, next) => {
      if (chatId !== chat.id) return
      updateCachedSession(chat.id, chat.agent, { commands: next })
      setCommands(next)
    })
    return () => {
      cancelled = true
      offOptions()
      offCommands()
    }
  }, [chat.id, chat.agent])

  // Skills for the / menu. Re-read on focus so skills edited elsewhere show up.
  useEffect(() => {
    let cancelled = false
    const load = (minAgeMs: number): void => {
      const cached = getCachedSkills(projectPath)
      if (cached && Date.now() - cached.at < minAgeMs) return
      window.api.skills.list(projectPath).then((next) => {
        setCachedSkills(projectPath, next)
        if (!cancelled) setSkills(next)
      })
    }
    load(10_000)
    const onFocus = (): void => load(5_000)
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
    }
  }, [projectPath])

  // Escape stops the agent, unless something else used the key first (a menu, a rename field).
  useEffect(() => {
    if (!chat.running) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) window.api.cancel(chat.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [chat.id, chat.running])

  // While folded, the orb shows what the agent says and does, as it happens,
  // and that the user's voice is being heard.
  const [voice, setVoice] = useState<VoiceState>('idle')
  const orb = useMemo(
    (): OrbState | null =>
      folded
        ? {
            chatId: chat.id,
            status: chat.waiting ? 'waiting' : chat.running ? 'working' : 'idle',
            lines: orbLines(items),
            ...(voice === 'idle' ? {} : { voice }),
            ...(speaking ? { speaking } : {})
          }
        : null,
    [folded, chat.id, chat.running, chat.waiting, items, voice, speaking]
  )
  useEffect(() => window.api.orb.update(orb), [orb])
  useEffect(() => () => window.api.orb.update(null), [])

  // Follow new output unless the user has scrolled up to read.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [items, chat.running])
  // Likewise when the view gets shorter, as a strip docks on the composer or a
  // phone's keyboard opens: the end stays in sight.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const follow = new ResizeObserver(() => {
      viewHeight.current = el.clientHeight
      if (stickToBottom.current) el.scrollTop = el.scrollHeight
    })
    follow.observe(el)
    return () => follow.disconnect()
  }, [])

  return (
    // An empty chat centers its greeting and the composer, as ChatGPT does.
    <div className={`chat${loaded && items.length === 0 ? ' empty' : ''}`} hidden={hidden}>
      <div
        className="chat-scroll"
        ref={scrollRef}
        onTouchStart={(e) => {
          if (touchScreen && e.touches.length === 1) dragStartY.current = e.touches[0].clientY
        }}
        onTouchMove={(e) => {
          // Pulling the chat thread while the keyboard is up dismisses it, as in iOS Messages.
          if (dragStartY.current === null || e.touches.length !== 1) return
          if (Math.abs(e.touches[0].clientY - dragStartY.current) > 22) {
            dragStartY.current = null
            const active = document.activeElement
            if (active instanceof HTMLTextAreaElement && active.closest('.composer')) {
              active.blur()
            }
          }
        }}
        onTouchEnd={() => {
          dragStartY.current = null
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          // Safari scrolls a view it shrinks before ResizeObserver hears of it: that
          // is no reading up, so the end is kept in sight as above.
          if (el.clientHeight !== viewHeight.current) {
            viewHeight.current = el.clientHeight
            if (stickToBottom.current) el.scrollTop = el.scrollHeight
            return
          }
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight
          stickToBottom.current = gap < 80
          setScrolledUp(gap > 220)
        }}
      >
        <ChatImages.Provider value={images}>
          <div className="chat-items">
            {!loaded && (
              // The chat's place is held while its messages come, so the screen is never bare.
              <div className="chat-loading" aria-hidden>
                <span className="mine" />
                <span style={{ width: '82%' }} />
                <span style={{ width: '64%' }} />
                <span style={{ width: '90%' }} />
                <span style={{ width: '48%' }} />
              </div>
            )}
            {loaded && items.length === 0 && (
              // A bot's conversation starts with who it is, as a contact's profile.
              <div className={`chat-empty${bot ? ' bot-profile' : ''}`}>
                {bot && <BotAvatar project={bot} size={72} chat={chat} />}
                <h2>
                  {bot
                    ? bot.name
                    : chat.title === 'New chat'
                      ? 'What should we build?'
                      : chat.title}
                </h2>
                {bot && <p>{bot.bot?.job}</p>}
              </div>
            )}
            {turns.map((turn, index) => (
              <TurnView
                key={turn.id}
                turn={turn}
                chatId={chat.id}
                projectPath={projectPath}
                live={chat.running && index === turns.length - 1}
                working={chat.running && index >= Math.min(workingFrom, turns.length - 1)}
                loaded={loaded}
              />
            ))}
            {chat.running && !chat.waiting && <Working label={workingLabel(items)} />}
          </div>
        </ChatImages.Provider>
      </div>
      <div className="composer-wrap">
        {scrolledUp && (
          <button
            type="button"
            className="scroll-bottom-btn"
            aria-label="Scroll to latest"
            title="Scroll to latest"
            onClick={() => {
              const el = scrollRef.current
              if (!el) return
              stickToBottom.current = true
              setScrolledUp(false)
              el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
            }}
          >
            <PullIcon width={18} height={18} />
          </button>
        )}
        <PinnedPrompts prompts={prompts} onSend={sendPinnedPrompt} />
        {chat.background && <BackgroundStrip chatId={chat.id} background={chat.background} />}
        {chat.running && waitsForClick && onOpenBrowser && (
          <div className="background-strip">
            <div className="background-row">
              <GlobeIcon width={12} height={12} />
              <span className="background-what">Waiting for you in the browser</span>
              <button type="button" className="label-btn" onClick={onOpenBrowser}>
                Open the browser
              </button>
            </div>
          </div>
        )}
        {plan?.entries.some((e) => e.status !== 'completed') && (
          <TodoStrip entries={plan.entries} />
        )}
        <Composer
          ref={composerRef}
          chat={chat}
          statuses={statuses}
          options={options}
          optionsError={optionsError}
          commands={commands}
          skills={skills}
          projectPath={projectPath}
          onAgentChange={onAgentChange}
          onOptionChange={onOptionChange}
          folded={folded}
          onVoiceChange={setVoice}
          leading={composerLeading}
          trailing={composerTrailing}
          settingsSheet={composerSettingsSheet}
        />
      </div>
    </div>
  )
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type PlanEntry = Extract<ChatItem, { kind: 'plan' }>['entries'][number]

/**
 * What a turn's work shows: single items, runs of tool calls grouped into one
 * line, and subagents, each one line with the calls it made underneath.
 */
type Block =
  | { kind: 'item'; item: Exclude<ChatItem, ToolItem> }
  | { kind: 'tools'; id: string; tools: ToolItem[] }
  | { kind: 'agent'; item: ToolItem; steps: ToolItem[] }

function toBlocks(items: ChatItem[]): Block[] {
  const steps = new Map<string, ToolItem[]>()
  for (const item of items) {
    if (item.kind !== 'tool' || !item.parentId) continue
    const list = steps.get(item.parentId)
    if (list) list.push(item)
    else steps.set(item.parentId, [item])
  }
  const blocks: Block[] = []
  for (const item of items) {
    // Requests bypass mode approved are not shown, so they do not split a group. Neither
    // are answered questions (signing in to a server): a notice says how they went.
    if (item.kind === 'permission' && (item.auto || (item.question && item.resolved))) continue
    // Neither are forms the turn's end cancelled: they were never answered.
    if (item.kind === 'form' && item.resolved === 'cancelled') continue
    // A subagent's calls are shown under it.
    if (item.kind === 'tool' && item.parentId) continue
    const last = blocks.at(-1)
    if (item.kind === 'tool' && item.toolKind === 'agent') {
      blocks.push({ kind: 'agent', item, steps: steps.get(item.id) ?? [] })
    } else if (item.kind !== 'tool') blocks.push({ kind: 'item', item })
    else if (last?.kind === 'tools') last.tools.push(item)
    // The group is keyed by its first call, which stays first while the group grows.
    else blocks.push({ kind: 'tools', id: item.id, tools: [item] })
  }
  return blocks
}

type UserItem = Extract<ChatItem, { kind: 'user' }>

/**
 * A message and what the agent did with it, as Codex shows a turn: the work
 * (its commentary on the way and its tool calls) and the final answer after
 * it. The work ends with the last tool call, thought or permission request;
 * the text after that is the answer. Text still streaming at the end counts as
 * the answer until a tool call follows it.
 */
interface Turn {
  id: string
  user?: UserItem
  work: ChatItem[]
  answer: ChatItem[]
}

const WORK_KINDS = new Set<ChatItem['kind']>(['tool', 'thought', 'plan', 'permission', 'form'])

/**
 * An approval card still waiting for the user. It outlives the turn (see
 * ask_approval), so it shows after the answer rather than folded into the work.
 */
const openApproval = (item: ChatItem): boolean =>
  item.kind === 'form' && item.details !== undefined && !item.resolved

interface ChatViewData {
  items: ChatItem[]
  turns: Turn[]
  images: string[]
}

function buildChatViewData(items: ChatItem[], previous?: ChatViewData): ChatViewData {
  const turns = toTurns(items, previous?.turns)
  const nextImages = chatImages(items)
  const prevImages = previous?.images
  const images =
    prevImages &&
    prevImages.length === nextImages.length &&
    prevImages.every((file, i) => file === nextImages[i])
      ? prevImages
      : nextImages
  return { items, turns, images }
}

function sameItemRefs(a: ChatItem[], b: ChatItem[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function toTurns(items: ChatItem[], previous: Turn[] = []): Turn[] {
  const groups: { user?: UserItem; items: ChatItem[] }[] = []
  for (const item of items) {
    if (item.kind === 'user') groups.push({ user: item, items: [] })
    else if (groups.length > 0) groups.at(-1)!.items.push(item)
    else groups.push({ items: [item] })
  }
  const prevById = previous.length > 0 ? new Map(previous.map((t) => [t.id, t])) : undefined
  return groups.map(({ user, items: all }) => {
    const turnItems = all.filter((item) => !openApproval(item))
    const end = turnItems.findLastIndex((item) => WORK_KINDS.has(item.kind)) + 1
    const id = user?.id ?? all[0].id
    const work = turnItems.slice(0, end)
    const answer = [...turnItems.slice(end), ...all.filter(openApproval)]
    const prev = prevById?.get(id)
    // Structural sharing: unchanged historical turns keep exact object identity so memo(TurnView) skips them.
    if (
      prev &&
      prev.user === user &&
      sameItemRefs(prev.work, work) &&
      sameItemRefs(prev.answer, answer)
    ) {
      return prev
    }
    return { id, user, work, answer }
  })
}

/** One turn: the message, the work folded under "Worked for …", the answer, and the files edited. */
const TurnView = memo(function TurnView({
  turn,
  chatId,
  projectPath,
  live,
  working,
  loaded
}: {
  turn: Turn
  chatId: string
  projectPath: string
  /** The agent is working on this part of the turn: the last one. */
  live: boolean
  /** The agent is working on the turn this is part of: this or a later part. */
  working: boolean
  /** Items there when the chat opened; only ones that arrive after animate in. */
  loaded?: Set<string>
}): React.JSX.Element {
  const work = useMemo(() => toBlocks(turn.work), [turn.work])
  const answer = useMemo(() => toBlocks(turn.answer), [turn.answer])
  const edits = useMemo(() => editedFiles(turn.work, projectPath), [turn.work, projectPath])
  const bots = useMemo(() => madeBots(turn.work), [turn.work])
  const answerText = useMemo(
    () =>
      turn.answer
        .flatMap((item) => (item.kind === 'text' && item.text ? [item.text] : []))
        .join('\n\n'),
    [turn.answer]
  )
  return (
    <>
      {turn.user && (
        <BlockFrame id={turn.user.id} loaded={loaded}>
          <Item item={turn.user} chatId={chatId} live={false} />
        </BlockFrame>
      )}
      {work.map((block, index) => (
        <BlockView
          key={blockId(block)}
          block={block}
          chatId={chatId}
          live={live && answer.length === 0 && index === work.length - 1}
          loaded={loaded}
        />
      ))}
      {work.length > 0 && !working && turn.user?.workedMs !== undefined && (
        <BlockFrame id={`${turn.id}:worked`} loaded={loaded}>
          <WorkedFor ms={turn.user.workedMs} />
        </BlockFrame>
      )}
      {answer.map((block, index) => (
        <BlockView
          key={blockId(block)}
          block={block}
          chatId={chatId}
          live={live && index === answer.length - 1}
          loaded={loaded}
        />
      ))}
      {!live && edits.length > 0 && (
        <BlockFrame id={`${turn.id}:edits`} loaded={loaded}>
          <EditsCard files={edits} />
        </BlockFrame>
      )}
      {bots.map((projectId) => (
        <BlockFrame key={projectId} id={`${turn.id}:bot:${projectId}`} loaded={loaded}>
          <BotCard projectId={projectId} />
        </BlockFrame>
      ))}
      {!live && answerText && (
        <BlockFrame id={`${turn.id}:actions`} loaded={loaded}>
          <AnswerActions text={answerText} />
        </BlockFrame>
      )}
    </>
  )
})

/** The bots the turn's calls made (create_bot), by their project IDs, which the call's result names. */
function madeBots(work: ChatItem[]): string[] {
  return work.flatMap((item) => {
    if (item.kind !== 'tool' || item.status !== 'completed') return []
    if (harnessTool(item)?.name !== 'create_bot') return []
    const id = item.output?.match(/project ID ([0-9a-f-]{36})/)?.[1]
    return id ? [id] : []
  })
}

/** Under a finished answer, as in ChatGPT: copy its text as markdown. */
const AnswerActions = memo(function AnswerActions({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="answer-actions">
      <button
        className="icon-btn"
        title={copied ? 'Copied' : 'Copy'}
        aria-label={copied ? 'Copied' : 'Copy answer'}
        onClick={async () => {
          await navigator.clipboard.writeText(text)
          setCopied(true)
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
    </div>
  )
})

const blockId = (block: Block): string => (block.kind === 'tools' ? block.id : block.item.id)

/** A block of the chat; ones that arrive while it is open rise in. */
function BlockFrame({
  id,
  loaded,
  children
}: {
  id: string
  loaded?: Set<string>
  children: React.ReactNode
}): React.JSX.Element {
  return <div className={loaded && !loaded.has(id) ? 'block enter' : 'block'}>{children}</div>
}

const BlockView = memo(function BlockView({
  block,
  chatId,
  live,
  loaded
}: {
  block: Block
  chatId: string
  live: boolean
  loaded?: Set<string>
}): React.JSX.Element {
  return (
    <BlockFrame id={blockId(block)} loaded={loaded}>
      {block.kind === 'tools' ? (
        <ToolGroup tools={block.tools} chatId={chatId} />
      ) : block.kind === 'agent' ? (
        <AgentRow item={block.item} steps={block.steps} chatId={chatId} />
      ) : (
        <Item item={block.item} chatId={chatId} live={live} />
      )}
    </BlockFrame>
  )
})

/**
 * Where a finished turn's work ends and its answer starts, as Codex marks it:
 * "Worked for 1m 4s" on a rule. The work stays in sight above it; only its
 * runs of tool calls are folded, each into one line.
 */
const WorkedFor = memo(function WorkedFor({ ms }: { ms: number }): React.JSX.Element {
  return <div className="worked-for">Worked for {workedFor(ms)}</div>
})

/** The images in chat items, in the order they show: photos sent, and what agents and their calls made. */
function chatImages(items: ChatItem[]): string[] {
  const files = items.flatMap((item) => {
    if (item.kind === 'user')
      return item.attachments?.flatMap((a) => (a.file ? [a.file] : [])) ?? []
    if (item.kind === 'text' || item.kind === 'tool') return item.images ?? []
    return []
  })
  // A file shown twice is one stop in the viewer.
  return [...new Set(files)]
}

/** "45s", "1m 4s", "1h 2m": how long a turn took, as Codex writes it. */
function workedFor(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

const Item = memo(function Item({
  item,
  chatId,
  live
}: {
  item: Exclude<ChatItem, ToolItem>
  chatId: string
  /** The last thing in the chat while the agent works on it. */
  live: boolean
}): React.JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        // Photos and files above the words, each on its own, as a phone's messages show them.
        <div className="user-msg">
          {item.attachments?.some((a) => a.file) && (
            <Thumbnails
              chatId={chatId}
              files={item.attachments.flatMap((a) => (a.file ? [a.file] : []))}
            />
          )}
          {item.attachments?.some((a) => !a.file) && (
            <div className="msg-attachments">
              {item.attachments
                .filter((a) => !a.file)
                .map((a, index) => (
                  <span className="attachment" key={index}>
                    <FileIcon width={12} height={12} />
                    <span className="attachment-name">{a.name}</span>
                  </span>
                ))}
            </div>
          )}
          {item.steered && <div className="user-steered">Steered mid-turn</div>}
          {(item.text || item.from) && (
            <div className="bubble">
              {item.from && (
                <div className="bubble-from">
                  {item.from.kind === 'command'
                    ? 'Background command ended'
                    : item.from.kind === 'timer'
                      ? 'Timer went off'
                      : item.from.kind === 'routine'
                        ? `Routine: ${item.from.note}`
                        : item.from.kind === 'ended'
                          ? `${item.from.title} ended its turn`
                          : item.from.kind === 'self'
                            ? `${agentLabel(item.from.agent)} went on by itself`
                            : item.from.kind === 'approval'
                              ? 'Your answer to an approval'
                              : `From ${item.from.title}`}
                </div>
              )}
              {item.text}
            </div>
          )}
        </div>
      )
    case 'text':
      return (
        <>
          {item.text && (
            <div
              className="say markdown"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(item.text) }}
            />
          )}
          {item.images && <Thumbnails chatId={chatId} files={item.images} />}
        </>
      )
    case 'thought':
      // Short one-line thoughts are progress notes between tool calls and stay
      // visible; longer ones are the model's raw reasoning and fold away.
      if (item.text.length <= THOUGHT_INLINE_MAX && !item.text.trim().includes('\n')) {
        return <div className="note">{thoughtHeading(item.text) ?? item.text}</div>
      }
      return <Thinking text={item.text} live={live} />
    case 'plan':
      return <PlanStep entries={item.entries} />
    case 'permission': {
      return <PermissionCard item={item} chatId={chatId} />
    }
    case 'form':
      return <FormCard item={item} chatId={chatId} />
    case 'error':
      return <div className="chat-error">{item.text}</div>
    case 'notice':
      return <div className="chat-notice">{item.text}</div>
  }
})

const agentLabel = (agent: AgentId): string => AGENTS.find((a) => a.id === agent)?.label ?? agent

type PermissionItem = Extract<ChatItem, { kind: 'permission' }>

/**
 * A tool the agent asks to run. The two answers for this once are the keys,
 * refusing on the left; the answers that hold from now on sit under them,
 * quieter. The answer picked stays lit until the agent has it, so a tap on a
 * slow connection shows.
 */
function PermissionCard({
  item,
  chatId
}: {
  item: PermissionItem
  chatId: string
}): React.JSX.Element {
  const [answer, setAnswer] = useState<string>()
  /** Asked while it was on screen: its answer settles in, where an old one is just there. */
  const [asked] = useState(!item.resolved)
  if (item.resolved) {
    const choice = item.options.find((o) => o.optionId === item.resolved)
    const allowed = choice?.kind.startsWith('allow')
    return (
      <div className={`resolved${asked ? ' settling' : ''}`}>
        {item.resolved === 'cancelled' ? 'Cancelled' : allowed ? 'Allowed' : 'Denied'}{' '}
        <span className="resolved-tool">{toolLabel(item.title)}</span>
      </div>
    )
  }
  const args = item.title.includes(':') ? item.title.slice(item.title.indexOf(':') + 1) : ''
  const options = [...item.options].sort((a, b) => OPTION_ORDER[a.kind] - OPTION_ORDER[b.kind])
  const once = options.filter((o) => o.kind.endsWith('_once'))
  // A question with answers of its own kind has only keys.
  const keys = once.length > 0 ? once : options
  const lasting = once.length > 0 ? options.filter((o) => !o.kind.endsWith('_once')) : []
  const choose = (optionId: string): void => {
    setAnswer(optionId)
    window.api.resolvePermission(chatId, item.id, optionId).catch(() => setAnswer(undefined))
  }
  const key = (option: PermissionItem['options'][number], className: string): React.JSX.Element => (
    <button
      key={option.optionId}
      className={`${className}${answer === option.optionId ? ' answering' : ''}`}
      disabled={answer !== undefined}
      onClick={() => choose(option.optionId)}
    >
      {option.name}
    </button>
  )
  return (
    <div className="ask-card">
      <div className="ask-head">
        <span className="ask-icon">
          <ShieldIcon width={15} height={15} />
        </span>
        <div className="ask-question">
          {item.question ?? (
            <>
              Allow <span className="ask-tool">{toolLabel(item.title)}</span>?
            </>
          )}
        </div>
      </div>
      {!item.question && args.trim() && <div className="ask-args">{args.trim()}</div>}
      {item.outside && (
        <div className="permission-note">
          <LockIcon width={12} height={12} /> Outside the project: {item.outside}
        </div>
      )}
      <div className="ask-actions ask-keys">
        {keys.map((option, index) =>
          key(option, index === keys.length - 1 ? 'btn primary' : 'btn')
        )}
      </div>
      {lasting.length > 0 && (
        <div className="ask-lasting">{lasting.map((option) => key(option, 'ask-quiet'))}</div>
      )}
    </div>
  )
}

type FormItem = Extract<ChatItem, { kind: 'form' }>

/**
 * A form the agent asks the user to fill in, such as Claude Code's questions
 * (AskUserQuestion) or an MCP server's; or a page to open, such as a sign-in.
 * Once answered, one line says how.
 */
function FormCard({ item, chatId }: { item: FormItem; chatId: string }): React.JSX.Element {
  const [answers, setAnswers] = useState<FormAnswers>(() => formDefaults(item.fields))
  if (item.resolved) {
    const how =
      item.resolved === 'accepted'
        ? item.url
          ? 'Opened'
          : 'Answered'
        : item.resolved === 'declined'
          ? 'Skipped'
          : 'Cancelled'
    return (
      <div className="resolved form-resolved">
        <div>
          {how} <span className="form-resolved-message">{item.message}</span>
        </div>
        {item.answers?.map((a) => (
          <div className="form-answer" key={a.title}>
            <span className="form-answer-title">{a.title}</span> {a.answer}
          </div>
        ))}
      </div>
    )
  }
  if (item.details !== undefined) return <ApprovalCard item={item} chatId={chatId} />
  const pages = questionPages(item)
  if (pages) return <QuestionsCard item={item} chatId={chatId} pages={pages} />
  const missing = item.fields.some((f) => f.required && blank(answers[f.key]))
  const set = (key: string, value: FormAnswers[string] | undefined): void =>
    setAnswers((current) => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
  return (
    <div className="ask-card form-card">
      <div className="ask-head">
        <span className="ask-icon">
          <ChatIcon width={15} height={15} />
        </span>
        <div className="ask-question">{item.message}</div>
      </div>
      {item.url && <div className="ask-args">{item.url}</div>}
      {item.fields.map((field) => (
        <FormFieldView
          key={field.key}
          field={field}
          value={answers[field.key]}
          onChange={(value) => set(field.key, value)}
        />
      ))}
      <div className="ask-actions">
        <button className="btn" onClick={() => window.api.answerForm(chatId, item.id, null)}>
          {item.url ? 'Cancel' : 'Skip'}
        </button>
        <button
          className="btn primary"
          disabled={missing}
          onClick={() => window.api.answerForm(chatId, item.id, item.url ? {} : answers)}
        >
          {item.url ? 'Open' : 'Send'}
        </button>
      </div>
    </div>
  )
}

/**
 * An approval card (ask_approval): the agent's question, what will go out as
 * it will go out, and Send, Change (once the box says what) or Skip.
 */
function ApprovalCard({ item, chatId }: { item: FormItem; chatId: string }): React.JSX.Element {
  const [change, setChange] = useState('')
  const details = useMemo(() => renderMarkdown(item.details ?? ''), [item.details])
  return (
    <div className="ask-card form-card approval-card">
      <div className="ask-head">
        <span className="ask-icon">
          <ChatIcon width={15} height={15} />
        </span>
        <div className="ask-question">{item.message}</div>
      </div>
      <div className="approval-details markdown" dangerouslySetInnerHTML={{ __html: details }} />
      <textarea
        className="form-input approval-change"
        rows={2}
        aria-label="What to change"
        placeholder="What to change"
        value={change}
        onChange={(e) => setChange(e.target.value)}
      />
      <div className="ask-actions">
        <button className="btn" onClick={() => window.api.answerForm(chatId, item.id, null)}>
          Skip
        </button>
        <button
          className="btn"
          disabled={!change.trim()}
          onClick={() =>
            window.api.answerForm(chatId, item.id, { decision: 'change', change: change.trim() })
          }
        >
          Change
        </button>
        <button
          className="btn primary"
          onClick={() => window.api.answerForm(chatId, item.id, { decision: 'send' })}
        >
          Send
        </button>
      </div>
    </div>
  )
}

type ChoiceField = Extract<FormField, { type: 'choice' | 'choices' }>
type TextField = Extract<FormField, { type: 'text' }>

/** One question of a form of questions: its pick, and its own "Other" box if it has one. */
interface QuestionPage {
  question: string
  label: string
  field: ChoiceField
  other?: TextField
}

/**
 * The form as questions to page through, when it is one: every field a pick,
 * each but followed by its own free-text field (`<key>_custom`). That is how
 * Claude Code's AskUserQuestion arrives; other forms are shown whole.
 */
function questionPages(item: FormItem): QuestionPage[] | undefined {
  if (item.url) return undefined
  const choices = item.fields.filter(
    (f): f is ChoiceField => f.type === 'choice' || f.type === 'choices'
  )
  if (choices.length === 0) return undefined
  const pages: QuestionPage[] = []
  for (const field of item.fields) {
    if (field.type === 'choice' || field.type === 'choices') {
      const other = item.fields.find((f) => f.key === `${field.key}_custom`)
      pages.push({
        // One question comes in the form's message; several, each in its field's description.
        question: field.description ?? (choices.length === 1 ? item.message : field.title),
        // The field's title is the question's short header, or its key when it has none.
        label: field.title !== field.key ? field.title : `Question ${pages.length + 1}`,
        field,
        ...(other?.type === 'text' ? { other } : {})
      })
    } else if (!pages.some((page) => page.other === field)) {
      return undefined
    }
  }
  return pages
}

/**
 * Questions one at a time, as Claude Code asks them: the question large, its
 * options as one list, and last its own "Other" row to type in. Picking an
 * option only selects it; Next (or Enter) goes on, so a stray click never
 * skips past a question. Number keys pick, in the order shown.
 */
function QuestionsCard({
  item,
  chatId,
  pages
}: {
  item: FormItem
  chatId: string
  pages: QuestionPage[]
}): React.JSX.Element {
  const [answers, setAnswers] = useState<FormAnswers>(() => formDefaults(item.fields))
  const [at, setAt] = useState(0)
  const cardRef = useRef<HTMLDivElement>(null)
  const otherRef = useRef<HTMLInputElement>(null)
  const page = pages[at]
  const last = at === pages.length - 1
  const missing = item.fields.some((f) => f.required && blank(answers[f.key]))
  const set = (key: string, value: FormAnswers[string] | undefined): void =>
    setAnswers((current) => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
  const send = (): void => {
    void window.api.answerForm(chatId, item.id, answers)
  }
  const go = (index: number): void => {
    // The control that had focus goes with its page; the card keeps the keys working.
    const inside = cardRef.current?.contains(document.activeElement)
    setAt(index)
    if (inside) requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }))
  }
  const next = (): void => {
    if (!last) go(at + 1)
    else if (!missing) send()
  }
  const picked = (): string[] => {
    const value = answers[page.field.key]
    return Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  }
  const toggle = (option: string): void => {
    const current = picked()
    if (page.field.type === 'choice') {
      set(page.field.key, current[0] !== option ? option : undefined)
    } else {
      const chosen = current.includes(option)
        ? current.filter((v) => v !== option)
        : [...current, option]
      set(page.field.key, chosen.length > 0 ? chosen : undefined)
    }
  }
  const options = page.field.options
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    const typing = event.target instanceof HTMLInputElement
    if (event.key === 'Enter') {
      event.preventDefault()
      next()
    } else if (!typing && /^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1
      if (index < options.length) {
        event.preventDefault()
        toggle(options[index].value)
      } else if (index === options.length && page.other) {
        event.preventDefault()
        otherRef.current?.focus()
      }
    }
  }
  const chosen = picked()
  // A lone question without a header needs no line above it.
  const eyebrow = pages.length > 1 || page.field.title !== page.field.key
  return (
    <div className="ask-card form-card questions" ref={cardRef} tabIndex={-1} onKeyDown={onKeyDown}>
      {eyebrow && (
        <div className="question-meta">
          {pages.length > 1 && (
            <span className="question-count">
              {at + 1} of {pages.length}
            </span>
          )}
          <span>{page.label}</span>
        </div>
      )}
      <div className="question-page" key={page.field.key}>
        <div className="question-text">{page.question}</div>
        {page.field.type === 'choices' && <div className="question-hint">Pick any that fit</div>}
        <div
          className="question-list"
          role={page.field.type === 'choice' ? 'radiogroup' : 'group'}
          aria-label={page.question}
        >
          {options.map((option) => {
            const on = chosen.includes(option.value)
            return (
              <button
                key={option.value}
                type="button"
                className={`question-option${on ? ' on' : ''}`}
                role={page.field.type === 'choice' ? 'radio' : 'checkbox'}
                aria-checked={on}
                onClick={() => toggle(option.value)}
              >
                <span
                  className={`question-mark ${page.field.type === 'choice' ? 'radio' : 'check'}`}
                >
                  {on && page.field.type === 'choices' && <CheckIcon width={11} height={11} />}
                </span>
                <span className="question-option-text">
                  <span className="question-option-title">{option.title}</span>
                  {option.description && (
                    <span className="question-option-description">{option.description}</span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
        {page.other && (
          <input
            ref={otherRef}
            className="form-input question-other"
            aria-label={`${page.other.title}: ${page.question}`}
            placeholder={
              page.field.type === 'choice'
                ? 'Something else, or a note on your pick'
                : 'Something else to add'
            }
            value={
              typeof answers[page.other.key] === 'string' ? String(answers[page.other.key]) : ''
            }
            onChange={(e) => set(page.other!.key, e.target.value || undefined)}
          />
        )}
      </div>
      <div className="ask-actions">
        <button
          className="btn question-skip"
          onClick={() => window.api.answerForm(chatId, item.id, null)}
        >
          Skip
        </button>
        {at > 0 && (
          <button className="btn" onClick={() => go(at - 1)}>
            Back
          </button>
        )}
        <button className="btn primary" disabled={last && missing} onClick={next}>
          {last ? 'Send' : 'Next'}
        </button>
      </div>
    </div>
  )
}

function blank(value: FormAnswers[string] | undefined): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && value.length === 0)
  )
}

function FormFieldView({
  field,
  value,
  onChange
}: {
  field: FormField
  value: FormAnswers[string] | undefined
  onChange: (value: FormAnswers[string] | undefined) => void
}): React.JSX.Element {
  if (field.type === 'choice' || field.type === 'choices') {
    const picked = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
    const toggle = (option: string): void => {
      if (field.type === 'choice') onChange(picked[0] === option ? undefined : option)
      else {
        const next = picked.includes(option)
          ? picked.filter((v) => v !== option)
          : [...picked, option]
        onChange(next.length > 0 ? next : undefined)
      }
    }
    return (
      <fieldset className="form-field">
        <legend className="form-label">
          {field.description ?? field.title}
          {field.type === 'choices' && <span className="form-hint"> · pick any</span>}
        </legend>
        <div className="form-options">
          {field.options.map((option) => {
            const on = picked.includes(option.value)
            return (
              <button
                key={option.value}
                type="button"
                className={`form-option${on ? ' on' : ''}`}
                role={field.type === 'choice' ? 'radio' : 'checkbox'}
                aria-checked={on}
                onClick={() => toggle(option.value)}
              >
                <span className={`form-mark ${field.type === 'choice' ? 'radio' : 'check'}`}>
                  {on && <CheckIcon width={11} height={11} />}
                </span>
                <span className="form-option-text">
                  <span className="form-option-title">{option.title}</span>
                  {option.description && (
                    <span className="form-option-description">{option.description}</span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      </fieldset>
    )
  }
  if (field.type === 'boolean') {
    return (
      <label className="form-field form-check">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{field.title}</span>
      </label>
    )
  }
  return (
    <label className="form-field">
      <span className="form-label">{field.title}</span>
      <input
        className="form-input"
        type={field.type === 'text' ? 'text' : 'number'}
        step={field.type === 'integer' ? 1 : 'any'}
        placeholder={field.description}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => {
          const raw = e.target.value
          if (field.type === 'text') onChange(raw || undefined)
          else onChange(raw === '' || Number.isNaN(Number(raw)) ? undefined : Number(raw))
        }}
      />
    </label>
  )
}

/** Where each kind of permission answer sits in the row of buttons. */
const OPTION_ORDER: Record<string, number> = {
  reject_always: 0,
  reject_once: 1,
  allow_always: 2,
  allow_once: 3
}

/** Thoughts up to this length on one line are shown inline instead of folded. */
const THOUGHT_INLINE_MAX = 300

/**
 * The last heading of a thought, which Codex's reasoning summaries start each
 * step with ("**Reading the config**" or "# Reading the config"), without its marks.
 */
function thoughtHeading(text: string): string | undefined {
  const lines = text.trim().split('\n').reverse()
  for (const line of lines) {
    const heading = line.trim().match(/^(?:\*\*(.+)\*\*|#{1,6}\s+(.+))$/)
    if (heading) return (heading[1] ?? heading[2]).trim()
  }
  return undefined
}

/** Output lines shown under an open step before the rest folds away. */
const OUTPUT_PREVIEW = 12

/** The classes that give a call to one of the app's own servers its color. */
const harnessClass = (server: Harness): string => `harness harness-${server}`

/**
 * The output's text. Cline answers batched tools (run_commands, read_files,
 * search_codebase) with a JSON list of {query, result}; those become their results.
 */
function outputResults(output: string): string[] {
  // Fast path: only JSON arrays starting with '[' can be batched Cline results.
  if (output.charCodeAt(0) !== 91) return [output]
  try {
    const parsed: unknown = JSON.parse(output)
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((entry) => typeof entry?.result === 'string')
    )
      return parsed.map((entry: { result: string }) => entry.result.replace(/\s+$/, ''))
  } catch {
    // Plain text output.
  }
  return [output]
}

/** The call's output as lines, or none. */
function outputLines(tool: ToolItem): string[] {
  const output = tool.output?.replace(/\s+$/, '')
  return output ? outputResults(output).join('\n').split('\n') : []
}

/** Diff lines get red and green rows. */
function lineClass(line: string): string | undefined {
  if (line.startsWith('--- ')) return 'diff-file'
  if (line.startsWith('+ ')) return 'diff-add'
  if (line.startsWith('- ')) return 'diff-del'
  return undefined
}

const isRunning = (tool: ToolItem): boolean =>
  tool.status === 'pending' || tool.status === 'in_progress'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

function DiffCount({ added, removed }: { added: number; removed: number }): React.JSX.Element {
  return (
    <span className="diff-count">
      {added > 0 && <span className="result-add">+{added}</span>}
      {removed > 0 && <span className="result-del">−{removed}</span>}
    </span>
  )
}

const CATEGORY_ICONS: Record<Category, (p: React.SVGProps<SVGSVGElement>) => React.JSX.Element> = {
  tool: WrenchIcon,
  read: BookIcon,
  edit: PencilIcon,
  run: TerminalIcon,
  fetch: GlobeIcon,
  browser: GlobeIcon,
  device: PhoneIcon,
  chats: ChatIcon
}

/** The icon of one call, by what it did. */
function CallIcon({ tool }: { tool: ToolItem }): React.JSX.Element {
  const looks = looksAround(tool)
  const Icon =
    callKind(tool) === 'search' || isWebSearch(tool) || looks === 'search'
      ? SearchIcon
      : looks === 'list'
        ? FolderIcon
        : CATEGORY_ICONS[category(tool)]
  return <Icon width={15} height={15} className="call-icon" />
}

/**
 * A run of tool calls as one line, as Codex shows it: the kinds of calls it
 * made, behind the icon of the first. While a call runs, the line says what is
 * happening and shimmers. One row per call opens underneath on click; a single
 * call is shown as its own row straight away.
 */
const ToolGroup = memo(function ToolGroup({
  tools,
  chatId
}: {
  tools: ToolItem[]
  chatId: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  if (tools.length === 1) return <CallRow tool={tools[0]} chatId={chatId} />
  // Images stay in sight while the group is folded; open, each is under its call.
  const images = tools.flatMap((t) => t.images ?? [])
  const active = tools.findLast(isRunning)
  const Icon = CATEGORY_ICONS[groupCategories(tools)[0]]
  // Calls all to one of the app's own servers take its color.
  const servers = new Set(tools.map((t) => harnessTool(t)?.server))
  const [server] = servers
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button
        className={`act-line tool-line${servers.size === 1 && server ? ` ${harnessClass(server)}` : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon width={15} height={15} className="call-icon" />
        {active ? (
          <span className="act-lead shimmer">{callWords(active, true)}</span>
        ) : (
          <span className="act-lead">{groupSteps(tools)}</span>
        )}
        <ChevronIcon width={10} height={10} className="chevron" />
      </button>
      {!open && images.length > 0 && (
        <div className="call-images">
          <Thumbnails chatId={chatId} files={images} />
        </div>
      )}
      <Collapse open={open} className="tool-rows">
        {tools.map((tool) => (
          <CallRow key={tool.id} tool={tool} chatId={chatId} nested />
        ))}
      </Collapse>
    </div>
  )
})

/**
 * A subagent as one line: what it works on, shimmering while it runs, and how
 * many steps it took. Its calls and its report open underneath on click.
 */
const AgentRow = memo(function AgentRow({
  item,
  steps,
  chatId
}: {
  item: ToolItem
  steps: ToolItem[]
  chatId: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [everOpened, setEverOpened] = useState(false)
  const running = isRunning(item)
  // The title is "Explore: what it does" or "Implement: what it does", or for
  // Claude Code's subagents their type ("general-purpose", "Plan", the user's own).
  const split = item.title.indexOf(': ')
  const type = split > 0 ? item.title.slice(0, split) : ''
  const what = split > 0 ? item.title.slice(split + 2) : item.title
  const implement = type === 'Implement'
  const explore = type === 'Explore' || type === ''
  const verb = implement
    ? running
      ? 'Implementing'
      : 'Implemented'
    : explore
      ? running
        ? 'Exploring'
        : 'Explored'
      : running
        ? 'Delegating'
        : 'Delegated'
  const Icon = implement ? PencilIcon : explore ? BookIcon : WrenchIcon
  // Defer markdown parsing until the subagent row is actually expanded.
  const report = useMemo(
    () =>
      (open || everOpened) && item.status === 'completed' && item.output
        ? renderMarkdown(item.output)
        : undefined,
    [open, everOpened, item.status, item.output]
  )
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <div className="act-row">
        <button
          className="act-line tool-line"
          aria-expanded={open}
          onClick={() => {
            setEverOpened(true)
            setOpen((o) => !o)
          }}
        >
          <Icon width={15} height={15} className="call-icon" />
          <span className={`act-lead${running ? ' shimmer' : ''}`}>{verb}</span>
          <span className="act-detail agent-task">{what}</span>
          {!implement && !explore && <span className="call-result">{type}</span>}
          {steps.length > 0 && (
            <span className="call-result">{plural(steps.length, 'step', 'steps')}</span>
          )}
          {item.status === 'interrupted' && <span className="call-result">interrupted</span>}
          <ChevronIcon width={10} height={10} className="chevron" />
        </button>
        {/* Claude Code's subagents stop on their own; the chat's turn goes on. */}
        {running && item.cancellable && (
          <button
            type="button"
            className="label-btn danger"
            title="Stop this subagent; the chat goes on"
            onClick={() => void window.api.stopSubagent(chatId, item.id)}
          >
            <StopIcon width={11} height={11} />
            Stop
          </button>
        )}
      </div>
      <Collapse open={open} className="tool-rows">
        {steps.map((tool) => (
          <CallRow key={tool.id} tool={tool} chatId={chatId} nested />
        ))}
        {report ? (
          <div className="markdown agent-report" dangerouslySetInnerHTML={{ __html: report }} />
        ) : (
          item.status === 'failed' &&
          item.output && <div className="agent-report">{item.output}</div>
        )}
      </Collapse>
    </div>
  )
})

/**
 * One call, as a Codex row: its icon, verb and what it acted on (a file in a
 * muted, underlined style), and what came of it. Edits open on their diff;
 * other output opens on click.
 */
const CallRow = memo(function CallRow({
  tool,
  chatId,
  nested
}: {
  tool: ToolItem
  chatId: string
  /** Inside an open group, under its summary line. */
  nested?: boolean
}): React.JSX.Element {
  const lines = outputLines(tool)
  // Only an edit's output is a diff; a "- " in other output is a list item, not a removed line.
  const diffClass = (line: string): string | undefined =>
    tool.toolKind === 'edit' ? lineClass(line) : undefined
  // Closed until clicked, as in Codex; the turn's edit card has the diffs too.
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const running = isRunning(tool)
  const [done, doing] = callVerb(tool)
  const target = toolKindAndTarget(tool)[1]
  const file = callKind(tool) === 'read' || callKind(tool) === 'edit'
  // A command opens on its shell card, as in Codex, even before it has output.
  const shell = callKind(tool) === 'run' && !harnessTool(tool)
  // A read's output is the file itself: nothing to open.
  // A failure is told only inside the call, so a failed one opens even without output.
  const failed = tool.status === 'failed'
  const expandable = shell || failed || (lines.length > 0 && tool.toolKind !== 'read')
  const hidden = lines.length - OUTPUT_PREVIEW
  const shown = all || hidden <= 0 ? lines : lines.slice(0, OUTPUT_PREVIEW)
  const server = harnessTool(tool)?.server
  return (
    <div
      className={`call${nested ? '' : ' alone'}${open ? ' open' : ''}${server ? ` ${harnessClass(server)}` : ''}`}
    >
      <button
        className="call-line"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <CallIcon tool={tool} />
        {/* A command reads as words here; its card shows the command itself. */}
        <span className={`call-verb${running ? ' shimmer' : ''}`}>{running ? doing : done}</span>
        {target && <span className={`call-target${file ? ' file' : ''}`}>{target}</span>}
        <CallResult tool={tool} lines={lines} />
        {expandable && <ChevronIcon width={10} height={10} className="chevron" />}
      </button>
      {tool.images && (
        <div className="call-images">
          <Thumbnails chatId={chatId} files={tool.images} />
        </div>
      )}
      {shell ? (
        <Collapse open={open} className="shell-card">
          <ShellCard tool={tool} lines={lines} />
        </Collapse>
      ) : (
        expandable && (
          <Collapse open={open} className="step-output">
            {shown.map((line, index) => (
              <div key={index} className={diffClass(line)}>
                {line || ' '}
              </div>
            ))}
            {hidden > 0 && (
              <button className="step-more" onClick={() => setAll((a) => !a)}>
                {all ? 'Show less' : `Show ${hidden} more line${hidden === 1 ? '' : 's'}`}
              </button>
            )}
            {failed && <div className="step-failed">Failed</div>}
          </Collapse>
        )
      )}
    </div>
  )
})

/**
 * What came of a call, after its target: an edit's line counts. Failures are
 * not marked, as in Codex: the agent deals with them and says so if it matters.
 */
function CallResult({
  tool,
  lines
}: {
  tool: ToolItem
  lines: string[]
}): React.JSX.Element | null {
  if (isRunning(tool)) return null
  if (tool.status === 'interrupted') return <span className="call-result">interrupted</span>
  if (tool.toolKind === 'edit') {
    const added = lines.filter((l) => lineClass(l) === 'diff-add').length
    const removed = lines.filter((l) => lineClass(l) === 'diff-del').length
    if (added || removed) return <DiffCount added={added} removed={removed} />
  }
  return null
}

/**
 * A command's output as the terminal printed it. Claude Code fences it as
 * markdown (```) and puts "Exit code 1" first, which the card's end says.
 */
function shellOutput(lines: string[]): string[] {
  let from = 0
  let to = lines.length
  if (/^```\w*$/.test(lines[from]?.trim() ?? '')) from++
  if (to > from && lines[to - 1].trim() === '```') to--
  if (/^exit code \d+$/i.test(lines[from]?.trim() ?? '')) from++
  return lines.slice(from, to)
}

/** How a finished command ended, as Codex's shell card says it; nothing while it runs. */
function commandEnd(tool: ToolItem, lines: string[]): React.ReactNode {
  if (isRunning(tool)) return null
  if (tool.status === 'interrupted') return 'Stopped'
  if (tool.status === 'failed') {
    const code = lines.join('\n').match(/exit (?:code|status)[:\s]+(\d+)/i)?.[1]
    return code ? `Exit code ${code}` : 'Failed'
  }
  return (
    <>
      <CheckIcon width={12} height={12} /> Success
    </>
  )
}

/**
 * A command opened, as Codex's shell card: the command after a "$", its
 * output in a box that scrolls and keeps its end in sight, and how it ended.
 */
function ShellCard({ tool, lines: all }: { tool: ToolItem; lines: string[] }): React.JSX.Element {
  const command = commandText(tool)
  const [whole, setWhole] = useState(false)
  const lines = shellOutput(all)
  return (
    <div className="shell">
      <div className="shell-command">
        <span className="shell-prompt">$</span>
        <button
          type="button"
          className={`shell-command-text${whole ? ' whole' : ''}`}
          onClick={() => setWhole((w) => !w)}
        >
          {command}
        </button>
        <CopyButton text={command} label="Copy command" />
      </div>
      {lines.length > 0 ? (
        <div className="shell-output">
          <CopyButton text={lines.join('\n')} label="Copy output" />
          {/* Reversed, so the box starts scrolled to the output's end. */}
          <div className="shell-lines">
            <div>{lines.join('\n')}</div>
          </div>
        </div>
      ) : (
        !isRunning(tool) && <div className="shell-empty">No output</div>
      )}
      <div className="shell-end">{commandEnd(tool, lines)}</div>
    </div>
  )
}

function CopyButton({ text, label }: { text: string; label: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      className="icon-btn shell-copy"
      title={copied ? 'Copied' : label}
      aria-label={label}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
      }}
    >
      {copied ? <CheckIcon width={13} height={13} /> : <CopyIcon width={13} height={13} />}
    </button>
  )
}

/** A file a turn edited, with its diff lines and how many were added and removed. */
interface FileEdit {
  path: string
  added: number
  removed: number
  lines: string[]
}

/**
 * The files a turn's edits touched, in the order first edited, from the edits'
 * diffs ("--- path", then "+ " and "- " lines); subagents' edits included.
 * Paths inside the project are shown relative to it.
 */
function editedFiles(items: ChatItem[], projectPath: string): FileEdit[] {
  const files = new Map<string, FileEdit>()
  for (const item of items) {
    if (item.kind !== 'tool' || item.toolKind !== 'edit' || item.status !== 'completed') continue
    let file: FileEdit | undefined
    for (const line of outputLines(item)) {
      const kind = lineClass(line)
      if (kind === 'diff-file') {
        const absolute = line.slice(4).trim()
        const path = absolute.startsWith(`${projectPath}/`)
          ? absolute.slice(projectPath.length + 1)
          : absolute
        file = files.get(path)
        if (!file) files.set(path, (file = { path, added: 0, removed: 0, lines: [] }))
        continue
      }
      if (!file) continue
      file.lines.push(line)
      if (kind === 'diff-add') file.added++
      else if (kind === 'diff-del') file.removed++
    }
  }
  return [...files.values()].filter((f) => f.added > 0 || f.removed > 0)
}

/**
 * The files a finished turn edited, as Codex's card: the totals, then a row per
 * file with its folder dimmed. A row opens on its diff; "View changes" opens all.
 */
const EditsCard = memo(function EditsCard({ files }: { files: FileEdit[] }): React.JSX.Element {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)
  const allOpen = files.every((f) => open.has(f.path))
  const toggle = (path: string): void =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  return (
    <div className="edits-card">
      <div className="edits-head">
        <span className="edits-icon">
          <DiffIcon width={18} height={18} />
        </span>
        <span className="edits-summary">
          <span className="edits-title">Edited {plural(files.length, 'file', 'files')}</span>
          <DiffCount added={added} removed={removed} />
        </span>
        <button
          className="btn edits-view"
          onClick={() => setOpen(allOpen ? new Set() : new Set(files.map((f) => f.path)))}
        >
          {allOpen ? 'Hide changes' : 'View changes'}
        </button>
      </div>
      {files.map((file) => {
        const slash = file.path.lastIndexOf('/')
        return (
          <div key={file.path} className={`edits-file${open.has(file.path) ? ' open' : ''}`}>
            <button
              className="edits-row"
              aria-expanded={open.has(file.path)}
              onClick={() => toggle(file.path)}
            >
              <span className="edits-path">
                {slash > 0 && <span className="edits-dir">{file.path.slice(0, slash + 1)}</span>}
                {file.path.slice(slash + 1)}
              </span>
              <DiffCount added={file.added} removed={file.removed} />
            </button>
            <Collapse open={open.has(file.path)} className="step-output edits-diff">
              {file.lines.map((line, index) => (
                <div key={index} className={lineClass(line)}>
                  {line || ' '}
                </div>
              ))}
            </Collapse>
          </div>
        )
      })}
    </div>
  )
})

/** Reasoning: "Thinking" shimmers while it streams, then folds to "Thought". */
const Thinking = memo(function Thinking({
  text,
  live
}: {
  text: string
  live: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [everOpened, setEverOpened] = useState(false)
  const firstLine = useMemo(() => {
    const nl = text.indexOf('\n')
    return nl === -1 ? text : text.slice(0, nl)
  }, [text])
  // Defer markdown parsing & sanitization until the user actually expands the thought block.
  const html = useMemo(
    () => (open || everOpened ? renderMarkdown(text) : ''),
    [open, everOpened, text]
  )
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button
        className="act-line"
        aria-expanded={open}
        onClick={() => {
          setEverOpened(true)
          setOpen((o) => !o)
        }}
      >
        <span className={`act-lead${live ? ' shimmer' : ''}`}>{live ? 'Thinking' : 'Thought'}</span>
        <span className="act-detail">{firstLine}</span>
        <ChevronIcon width={10} height={10} className="chevron" />
      </button>
      <Collapse open={open} className="act-body thinking-body">
        {html && <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />}
      </Collapse>
    </div>
  )
})

/** The todos as Codex lists them: an empty circle, a spinner, or a circle with a check. */
function TodoList({ entries }: { entries: PlanEntry[] }): React.JSX.Element {
  return (
    <div className="todo-list">
      {entries.map((entry, index) => (
        <div key={index} className={`todo ${entry.status}`}>
          <span className="todo-mark">
            {entry.status === 'completed' && <CheckIcon width={9} height={9} />}
          </span>
          {entry.content}
        </div>
      ))}
    </div>
  )
}

/** How far the todos are, as Codex's ring: the done part filled in. */
function TodoRing({ done, total }: { done: number; total: number }): React.JSX.Element {
  const length = 2 * Math.PI * 5
  return (
    <svg className="todo-ring" width={12} height={12} viewBox="0 0 12 12" aria-hidden>
      <circle cx={6} cy={6} r={5} />
      <circle
        cx={6}
        cy={6}
        r={5}
        strokeDasharray={length}
        strokeDashoffset={length * (1 - done / Math.max(1, total))}
      />
    </svg>
  )
}

/** The step the agent is on: the one in progress, else the first not done, else the last. */
function currentStep(entries: PlanEntry[]): number {
  const at = entries.findIndex((e) => e.status === 'in_progress')
  if (at >= 0) return at
  const next = entries.findIndex((e) => e.status !== 'completed')
  return next >= 0 ? next : entries.length - 1
}

/**
 * The todos in the chat, where the agent set them: Codex's ring and "Step 2 / 5"
 * with the step it is on; the whole list on click.
 */
const PlanStep = memo(function PlanStep({ entries }: { entries: PlanEntry[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const done = entries.filter((e) => e.status === 'completed').length
  const step = currentStep(entries)
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button className="act-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <TodoRing done={done} total={entries.length} />
        <span className="act-lead todo-step">
          Step {step + 1} / {entries.length}
        </span>
        <span className="act-detail">{entries[step]?.content}</span>
        <ChevronIcon width={10} height={10} className="chevron" />
      </button>
      <Collapse open={open} className="act-body">
        <TodoList entries={entries} />
      </Collapse>
    </div>
  )
})

/**
 * The chat's open todos, pinned above the composer while the agent works
 * through them, as Codex's pill: the ring, "Step 2 / 5" and the step it is on.
 * A click or tap opens the list.
 */
function TodoStrip({ entries }: { entries: PlanEntry[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const done = entries.filter((e) => e.status === 'completed').length
  const step = currentStep(entries)
  return (
    <div className={`todo-strip${open ? ' open' : ''}`}>
      <Collapse open={open} className="todo-strip-list">
        <TodoList entries={entries} />
      </Collapse>
      <button className="todo-bar" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <TodoRing done={done} total={entries.length} />
        <span className="todo-step">
          Step {step + 1} / {entries.length}
        </span>
        <span className="todo-next">{entries[step]?.content}</span>
      </button>
    </div>
  )
}

/**
 * The chat's commands running in the background and its timer, one row each,
 * with how long each has run or is left. Each wakes the chat when it ends or
 * goes off; stopping one here does not.
 */
function BackgroundStrip({
  chatId,
  background
}: {
  chatId: string
  background: ChatBackground
}): React.JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const { commands, timer } = background
  return (
    <div className="background-strip">
      {commands.map((command) => (
        <div className="background-row" key={command.pid}>
          <TerminalIcon width={12} height={12} />
          <span className="background-what mono" title={command.command}>
            {command.command}
          </span>
          <span className="background-time">
            {elapsed(Math.max(0, Math.floor((now - command.started) / 1000)))}
          </span>
          <button
            type="button"
            className="label-btn danger"
            onClick={() => void window.api.stopCommand(chatId, command.pid)}
          >
            <StopIcon width={11} height={11} />
            Stop
          </button>
        </div>
      ))}
      {timer && (
        <div className="background-row">
          <ClockIcon width={12} height={12} />
          <span className="background-what" title={timer.note}>
            {timer.note}
          </span>
          <span className="background-time">
            in {elapsed(Math.max(0, Math.ceil((timer.at - now) / 1000)))}
          </span>
          <button
            type="button"
            className="label-btn danger"
            onClick={() => void window.api.clearTimer(chatId)}
          >
            <CloseIcon width={11} height={11} />
            Clear
          </button>
        </div>
      )}
    </div>
  )
}

/** The agent orb's subtitles at most. */
const ORB_LINES = 3
/** Longer messages and thoughts show their end, as subtitles do: what the agent says now. */
const ORB_TEXT = 140

/**
 * The orb's subtitles: what the agent said, thought and did in the current
 * turn, newest last. A subagent's own calls stay with its line in the chat.
 */
function orbLines(items: ChatItem[]): OrbLine[] {
  const lines: OrbLine[] = []
  for (const item of items.slice(items.findLastIndex((i) => i.kind === 'user') + 1)) {
    if (item.kind === 'text' || item.kind === 'thought' || item.kind === 'error') {
      const text = spoken(item.text)
      if (text) lines.push({ id: item.id, kind: item.kind === 'text' ? 'say' : item.kind, text })
    } else if (item.kind === 'tool' && !item.parentId && spokenText(item) !== undefined) {
      lines.push({ id: item.id, kind: 'say', text: spoken(spokenText(item)!) })
    } else if (item.kind === 'tool' && !item.parentId) {
      const live = isRunning(item)
      const [done, doing] = callVerb(item)
      lines.push({
        id: item.id,
        kind: 'call',
        verb: live ? doing : done,
        text: toolKindAndTarget(item)[1],
        live
      })
    } else if (item.kind === 'permission' && item.resolved === undefined) {
      lines.push({ id: item.id, kind: 'ask', text: item.question ?? item.title })
    } else if (item.kind === 'form' && item.resolved === undefined) {
      lines.push({ id: item.id, kind: 'ask', text: item.message })
    }
  }
  return lines.slice(-ORB_LINES)
}

/** A message as one line of plain text, its end when it is long. */
function spoken(text: string): string {
  const plain = text
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= ORB_TEXT) return plain
  const end = plain.slice(-ORB_TEXT)
  return `…${end.slice(end.indexOf(' ') + 1)}`
}

/**
 * What the agent does now, as Codex's status says it: the heading of what it
 * is thinking ("Reading the config"), else "Thinking" while it thinks, else "Working".
 */
function workingLabel(items: ChatItem[]): string {
  const last = items.at(-1)
  if (last?.kind !== 'thought') return 'Working'
  return thoughtHeading(last.text) ?? 'Thinking'
}

function Working({ label }: { label: string }): React.JSX.Element {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="working">
      <span className="shimmer working-label">{label}</span>
      <span className="working-time">
        {elapsed(seconds)}
        {/* A key to press, so not on a touch screen (remote.css). */}
        <span className="working-hint"> · Esc to stop</span>
      </span>
    </div>
  )
}
