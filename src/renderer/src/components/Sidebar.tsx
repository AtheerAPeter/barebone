import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { PopupMenu } from './PopupMenu'
import { useThemeSwitch } from '../lib/theme-switch'
import { useLeaving } from '../lib/leaving'
import type { MenuAt } from '../lib/menus'
import { Collapse } from './Collapse'
import { ProjectIcon } from './ProjectIcon'
import { BotAvatar } from './BotAvatar'
import { botStatus } from '../lib/bots'
import { RowMenu } from './RowMenu'
import { useTelegramStatus } from '../lib/telegram'
import { AgentLogo } from './model-picker/AgentLogo'
import {
  appName,
  inFront,
  startedChats,
  waitingOn,
  type AppState,
  type Chat,
  type Project
} from '../../../shared/types'
import { readPref, writePref } from '../lib/prefs'
import { shortcut } from '../lib/platform'
import { useUpdateInstall } from '../lib/update'
import { PHONE, touchScreen, useMedia } from '../lib/touch'
import { hapticTick, useLongPress, useSheetSwipe } from '../lib/gestures'
import {
  BookIcon,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  ComposeIcon,
  DotsIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ListIcon,
  MoonIcon,
  SearchIcon,
  SunIcon,
  PhoneIcon,
  ProfileIcon,
  SettingsIcon,
  SidebarIcon,
  TerminalIcon,
  TreeIcon,
  UploadIcon
} from './icons'
import { uploadFile } from '../remote/upload'
import { errorMessage } from '../lib/errors'
import { useProfile } from '../lib/profile'

/** Settled chats listed before "Show more", and how many each click adds. */
const SETTLED_PAGE = 20
/** The same for a project's settled chats, when chats are grouped by project. */
const FOLDER_PAGE = 5
/** The sidebar's width until the user drags its edge, and how narrow or wide it may get. */
const SIDEBAR_WIDTH = 260
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 440

/** What the main area shows: a chat, or one of the views the sidebar opens. */
export type View = 'chat' | 'skills' | 'files' | 'terminal' | 'browser' | 'settings'

interface SidebarProps {
  /** Ref to the sidebar element for interactive mobile drawer gestures. */
  navRef?: RefObject<HTMLElement | null>
  /** Hidden, it slides out but stays mounted, keeping its scroll and search. */
  open: boolean
  /**
   * Shown for a keyboard switch (lib/chat-switch.ts) while it is hidden: over
   * the chat, springing out ('in') and back ('out'), without taking room.
   */
  peek?: 'in' | 'out'
  /** The row a keyboard switch has highlighted, in place of the open chat's. */
  picked?: string
  state: AppState
  selectedChatId?: string
  view: View
  onSelectChat: (chatId: string) => void
  /** Start a chat immediately in the current project. */
  onNewChat: () => void
  /** Open the project picker to start a chat in another project. */
  onPickProject: () => void
  /** Start a chat in this project, from its folder. */
  onNewChatIn: (projectId: string) => void
  /** Open a bot's one conversation, starting it the first time. */
  onOpenBot: (projectId: string) => void
  /** Open one of the views, or go back to the chat from it. */
  onShow: (view: Exclude<View, 'chat'>) => void
  onHide: () => void
}

/**
 * Laid out like ChatGPT's: actions on top, then one scrolling list of chats,
 * grouped one of two ways the user switches between. By status, chats that
 * need the user or are working come first, then the idle ones the user has not
 * settled (inFront); every other chat is settled, in a sheet that rises from
 * the bottom. Each chat shows its project's icon, which is how chats of
 * different projects are told apart. By project, each project is a folder that
 * opens to its chats.
 */
export const Sidebar = memo(function Sidebar({
  navRef: externalNavRef,
  open,
  peek,
  picked,
  state,
  selectedChatId,
  view,
  onSelectChat,
  onNewChat,
  onPickProject,
  onNewChatIn,
  onOpenBot,
  onShow,
  onHide
}: SidebarProps): React.JSX.Element {
  const [grouping, setGrouping] = useState(() =>
    readPref<'status' | 'project'>('sidebarGrouping', 'status')
  )
  const byProject = grouping === 'project'
  /** Projects whose folders the user opened. */
  const [openProjects, setOpenProjects] = useState(
    () => new Set(readPref<string[]>('openProjects', []))
  )
  /** How many settled chats each open folder lists, for those past the first page. */
  const [folderShown, setFolderShown] = useState<Map<string, number>>(new Map())
  useEffect(() => writePref('sidebarGrouping', grouping), [grouping])
  useEffect(() => writePref('openProjects', [...openProjects]), [openProjects])
  /** Lead chats whose chats the user opened; every lead starts closed. */
  const [openLeads, setOpenLeads] = useState<Set<string>>(new Set())
  /** The selected chat that was last brought into view. */
  const [revealedChatId, setRevealedChatId] = useState<string>()
  /** Whether the Settled sheet is raised over the list, by status. */
  const [sheetOpen, setSheetOpen] = useState(false)
  const settledBarRef = useRef<HTMLButtonElement>(null)
  const sheetHeadRef = useRef<HTMLButtonElement>(null)
  // Raised, the sheet takes the keyboard's focus from the bar it covers, so Escape lowers it.
  useEffect(() => {
    if (sheetOpen) sheetHeadRef.current?.focus()
  }, [sheetOpen])
  const [settledShown, setSettledShown] = useState(SETTLED_PAGE)
  const internalNavRef = useRef<HTMLElement>(null)
  const navRef = externalNavRef ?? internalNavRef
  const settledSheetRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(() => readPref('sidebarWidth', SIDEBAR_WIDTH))
  const [resizing, setResizing] = useState(false)
  useLayoutEffect(() => {
    // The window's layout and the sidebar's slide both use this width.
    document.documentElement.style.setProperty('--sidebar-width', `${width}px`)
  }, [width])
  useEffect(() => writePref('sidebarWidth', width), [width])
  /** The chat whose title is being edited in place. */
  const [renaming, setRenaming] = useState<string>()
  /** Once paired, a chat the user started can be linked to the Telegram bot. */
  const telegram = useTelegramStatus()
  /** The search text; the field is always there, under the toolbar. */
  const [query, setQuery] = useState('')
  /** Where the More menu (Skills, Files, Terminal, Browser…) is open, while it is. */
  const [more, setMore] = useState<MenuAt>()
  const moreMenu = useLeaving(more)
  /** The profile this window shows; picking another changes only this window's. */
  const shownProfile = useProfile()
  /** Through the link there is no file dialog: the phone picks the bot file here and sends it. */
  const botFileRef = useRef<HTMLInputElement>(null)
  const theme = useThemeSwitch()
  /** On a phone through the link the sidebar is an interactive Liquid Glass left drawer. */
  const isDrawer = useMedia(PHONE) && window.api.remote
  const newChatPress = useLongPress(onNewChat, onPickProject)
  useSheetSwipe(settledSheetRef, {
    enabled: sheetOpen,
    onDismiss: () => setSheetOpen(false)
  })
  /** Touch long-press on a chat row opens its native bottom-sheet options menu. */
  const rowPressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const rowPressOrigin = useRef<{ x: number; y: number }>(undefined)
  const rowLongPressed = useRef(false)
  useEffect(() => () => clearTimeout(rowPressTimer.current), [])
  /** A newer release's version, once the app has found one. */
  const [update, setUpdate] = useState<string | null>(null)
  useEffect(() => {
    // Updating quits and reopens the app: something to do on the Mac.
    if (window.api.remote) return
    window.api.update.available().then(setUpdate)
    return window.api.update.onAvailable(setUpdate)
  }, [])
  // The time the rows' ages are counted from, moved on each minute so "5m" does not go stale.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const projects = useMemo(() => new Map(state.projects.map((p) => [p.id, p])), [state.projects])
  const selectedChat = useMemo(
    () => state.chats.find((c) => c.id === selectedChatId),
    [state.chats, selectedChatId]
  )
  // Open the project's folder and the chat that leads a newly selected chat, so a new or picked
  // chat stays in view in either grouping. Done once per selection; the user can close them after.
  if (selectedChat && selectedChatId !== revealedChatId) {
    setRevealedChatId(selectedChatId)
    if (!openProjects.has(selectedChat.projectId)) {
      setOpenProjects(new Set(openProjects).add(selectedChat.projectId))
    }
    if (selectedChat.startedBy && !openLeads.has(selectedChat.startedBy)) {
      setOpenLeads(new Set(openLeads).add(selectedChat.startedBy))
    }
  }
  // Then scroll it into view, once the sections opened for it have finished opening: until
  // then they clip the list, so a row near its end could not be reached.
  useEffect(() => {
    const nav = navRef.current
    if (!nav || !revealedChatId) return
    let live = true
    const opening = nav.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition)
    Promise.all(opening.map((a) => a.finished.catch(() => undefined))).then(() => {
      if (!live) return
      // A waiting chat can also be listed in a closed section, and a settled one in the lowered
      // sheet; scroll to the row that shows.
      const rows = nav.querySelectorAll<HTMLElement>(`[data-chat="${CSS.escape(revealedChatId)}"]`)
      const shown = [...rows].find(
        (row) => !row.closest('.settled-sheet:not(.open)') && row.offsetHeight > 0
      )
      shown?.scrollIntoView({ block: 'nearest' })
    })
    return () => {
      live = false
    }
  }, [revealedChatId, navRef])
  const q = query.trim().toLowerCase()
  const { started, byId, bots, chats, waiting, pinned, running, idle, settled } = useMemo(() => {
    const startedMap = startedChats(state.chats)
    const byIdMap = new Map(state.chats.map((c) => [c.id, c]))
    const matches = (chat: Chat): boolean =>
      !q ||
      chat.title.toLowerCase().includes(q) ||
      Boolean(projects.get(chat.projectId)?.name.toLowerCase().includes(q))
    const filtered = state.chats.filter(matches).sort((a, b) => b.updatedAt - a.updatedAt)
    const isNested = (chat: Chat): boolean =>
      !q && chat.startedBy != null && !!startedMap.get(chat.startedBy)
    const isWorking = (chat: Chat): boolean =>
      chat.running ||
      Boolean(chat.background) ||
      (startedMap.get(chat.id)?.some((c) => c.running) ?? false)
    const isLeadWorking = (chat: Chat): boolean => {
      const lead = isNested(chat) ? byIdMap.get(chat.startedBy!) : undefined
      return Boolean(lead && isWorking(lead) && !lead.waiting)
    }
    const isOfBot = (chat: Chat): boolean => Boolean(projects.get(chat.projectId)?.bot)
    const waitingList = filtered.filter((c) => c.waiting)
    const pinnedList = filtered.filter((c) => c.pinned && !c.waiting && !isOfBot(c))
    const runningList = filtered.filter(
      (c) => !c.pinned && isWorking(c) && !c.waiting && !isLeadWorking(c) && !isOfBot(c)
    )
    const restList = filtered.filter(
      (c) => !c.pinned && !isWorking(c) && !c.waiting && !isNested(c) && !isOfBot(c)
    )
    return {
      started: startedMap,
      byId: byIdMap,
      bots: state.projects.filter((p) => p.bot),
      chats: filtered,
      waiting: waitingList,
      pinned: pinnedList,
      running: runningList,
      idle: restList.filter((c) => inFront(c)),
      settled: restList.filter((c) => !inFront(c))
    }
  }, [state.chats, state.projects, projects, q])
  const startedWorking = (chat: Chat): number =>
    started.get(chat.id)?.filter((c) => c.running).length ?? 0
  const working = (chat: Chat): boolean =>
    chat.running || Boolean(chat.background) || startedWorking(chat) > 0
  const nested = (chat: Chat): boolean =>
    !q && chat.startedBy != null && !!started.get(chat.startedBy)
  const leadWorking = (chat: Chat): boolean => {
    const lead = nested(chat) ? byId.get(chat.startedBy!) : undefined
    return Boolean(lead && working(lead) && !lead.waiting)
  }
  const ofBot = (chat: Chat): boolean => Boolean(projects.get(chat.projectId)?.bot)
  void leadWorking
  void ofBot
  // While searching, settled matches are listed with the others rather than in the sheet.
  const sheet = !byProject && !q && settled.length > 0
  // A sheet that went away (a search, the last settled chat brought back) comes back lowered.
  if (!sheet && sheetOpen) setSheetOpen(false)
  // Only measure/animate row motion when visible row order or section openness actually changes.
  const motionKey = useMemo(() => {
    const leads = [...openLeads].sort().join(',')
    if (byProject) {
      const folders = [...openProjects].sort().join(',')
      const ids = chats.map((c) => c.id).join(',')
      return `p:${folders}|${leads}|${q}|${ids}`
    }
    const order = [waiting, pinned, running, idle]
      .map((list) => list.map((c) => c.id).join(','))
      .join('|')
    return `s:${order}|${leads}|${q}`
  }, [byProject, openProjects, openLeads, q, chats, waiting, pinned, running, idle])
  useRowMotion(navRef, resizing, motionKey)
  /** Whether the open chat is this one or one it leads, to keep it in view past "Show more". */
  const holdsSelected = (chat: Chat): boolean =>
    chat.id === selectedChatId ||
    Boolean(started.get(chat.id)?.some((c) => c.id === selectedChatId))

  function toggleLead(chatId: string): void {
    setOpenLeads((current) => toggled(current, chatId))
  }

  function toggleProject(projectId: string): void {
    setOpenProjects((current) => toggled(current, projectId))
  }

  /** The Mac asks for the file in its own dialog (and says itself when the file is not a bot). */
  function importBot(): void {
    if (window.api.remote) botFileRef.current?.click()
    else {
      void window.api.bots
        .importFromFile(shownProfile.id)
        .then((made) => made && onOpenBot(made.id))
    }
  }

  async function importBotFile(file: File): Promise<void> {
    try {
      const { path } = await uploadFile(file)
      onOpenBot((await window.api.bots.importUploaded(path, shownProfile.id)).id)
    } catch (e) {
      alert(`The bot could not be imported: ${errorMessage(e)}`)
    }
  }

  /**
   * One chat, on one line: by status, led by its project's icon and ending in its age; in a
   * project's folder, its title alone.
   * Picked in the Settled sheet, it lowers the sheet.
   */
  function chatRow(chat: Chat, inSheet = false): React.JSX.Element {
    const project = projects.get(chat.projectId)
    const led = q ? undefined : started.get(chat.id)
    const workingLed = led?.filter((c) => c.running).length ?? 0
    const isOpen = openLeads.has(chat.id)
    const waits = !chat.running ? waitingOn(chat, startedWorking(chat)) : undefined
    const latest = chat.waiting ? 'Waiting for approval' : waits || chat.preview
    // By status, each chat is one line led by its project's icon, with its agent on the icon's
    // corner. Chats that need the user or are working stand out as glass; the rest stay quiet.
    const busy = chat.waiting || working(chat)
    const focus = !byProject && busy
    const row = (
      <div
        key={chat.id}
        data-chat={chat.id}
        className={`chat-row${byProject ? '' : ' flat'}${focus ? ' focus' : ''}${led ? ' lead' : ''}${(picked !== undefined ? picked === `chat:${chat.id}` : view === 'chat' && chat.id === selectedChatId) ? ' selected' : ''}`}
        title={[project?.name, latest].filter(Boolean).join(' · ')}
        onPointerDown={(e) => {
          if (!touchScreen || e.pointerType !== 'touch') return
          if ((e.target as HTMLElement).closest('button, input')) return
          const rowEl = e.currentTarget
          rowLongPressed.current = false
          rowPressOrigin.current = { x: e.clientX, y: e.clientY }
          clearTimeout(rowPressTimer.current)
          rowPressTimer.current = setTimeout(() => {
            rowLongPressed.current = true
            hapticTick(14)
            rowEl.querySelector<HTMLButtonElement>('.row-menu > button')?.click()
          }, 450)
        }}
        onPointerMove={(e) => {
          if (!rowPressTimer.current || !rowPressOrigin.current) return
          if (
            Math.hypot(e.clientX - rowPressOrigin.current.x, e.clientY - rowPressOrigin.current.y) >
            8
          ) {
            clearTimeout(rowPressTimer.current)
            rowPressTimer.current = undefined
          }
        }}
        onPointerUp={() => {
          clearTimeout(rowPressTimer.current)
          rowPressTimer.current = undefined
        }}
        onPointerCancel={() => {
          clearTimeout(rowPressTimer.current)
          rowPressTimer.current = undefined
        }}
        onClick={() => {
          if (rowLongPressed.current) {
            rowLongPressed.current = false
            return
          }
          onSelectChat(chat.id)
          if (inSheet) setSheetOpen(false)
        }}
      >
        {!byProject && project ? (
          <ChatAvatar
            project={project}
            agent={chat.agent}
            // On the Mac every row is one height; the phone's busy chats keep a larger icon.
            size={window.api.remote ? (focus ? 24 : 20) : 18}
          />
        ) : (
          <span />
        )}
        <div className="chat-line">
          {renaming === chat.id ? (
            <RenameField
              title={chat.title}
              onDone={(title) => {
                setRenaming(undefined)
                if (title !== undefined && title.trim() && title !== chat.title) {
                  window.api.renameChat(chat.id, title)
                }
              }}
            />
          ) : (
            <span className="chat-title" onDoubleClick={() => setRenaming(chat.id)}>
              {chat.title}
            </span>
          )}
          {telegram?.state === 'ready' && telegram.linkedChatId === chat.id && (
            <span className="chat-remote" title="Controlled from Telegram">
              <PhoneIcon width={14} height={14} aria-label="Controlled from Telegram" />
            </span>
          )}
          {led && (
            <button
              className={`lead-toggle${isOpen ? ' open' : ''}`}
              title={`Started ${led.length} ${led.length === 1 ? 'chat' : 'chats'}, ${workingLed} working. ${isOpen ? 'Hide' : 'Show'} them.`}
              aria-expanded={isOpen}
              onClick={(e) => {
                e.stopPropagation()
                toggleLead(chat.id)
              }}
            >
              <span className={`lead-count${workingLed > 0 ? ' active' : ''}`}>
                {workingLed}/{led.length}
              </span>
              <ChevronIcon width={10} height={10} className="chevron" />
            </button>
          )}
          <ChatStatus chat={chat} working={working(chat)} />
          {!byProject && !busy && <span className="chat-age">{age(chat.updatedAt, now)}</span>}
          <RowMenu
            label="Chat options"
            items={[
              // Pinned chats have their own list by status; grouped by project there is none.
              ...(!byProject
                ? [
                    {
                      name: chat.pinned ? 'Unpin' : 'Pin',
                      onSelect: () => window.api.pinChat(chat.id, !chat.pinned)
                    }
                  ]
                : []),
              // By status, a chat in front of the user stays there until the user settles it.
              ...(!byProject && !chat.pinned && !ofBot(chat) && inFront(chat)
                ? [{ name: 'Settle', onSelect: () => window.api.settleChat(chat.id) }]
                : []),
              { name: 'Rename', onSelect: () => setRenaming(chat.id) },
              ...(telegram?.state === 'ready' && !chat.startedBy
                ? [
                    telegram.linkedChatId === chat.id
                      ? {
                          name: 'Stop Telegram control',
                          onSelect: () => void window.api.telegram.link(null)
                        }
                      : {
                          name: 'Control from Telegram',
                          onSelect: () => void window.api.telegram.link(chat.id)
                        }
                  ]
                : []),
              {
                name: 'Delete',
                danger: true,
                onSelect: () => window.api.deleteChat(chat.id)
              }
            ]}
          />
        </div>
      </div>
    )
    if (!led) return row
    return (
      <Fragment key={chat.id}>
        {row}
        <Collapse open={isOpen} className="chat-children">
          {led.map((c) => chatRow(c, inSheet))}
        </Collapse>
      </Fragment>
    )
  }

  /** Dragging the sidebar's right edge resizes it. */
  function dragWidth(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    const edge = event.currentTarget
    const startX = event.clientX
    const startWidth = width
    const onMove = (e: PointerEvent): void => {
      const next = startWidth + e.clientX - startX
      setWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(next))))
    }
    const onUp = (): void => {
      edge.removeEventListener('pointermove', onMove)
      edge.removeEventListener('pointerup', onUp)
      edge.removeEventListener('pointercancel', onUp)
      setResizing(false)
    }
    setResizing(true)
    edge.setPointerCapture(event.pointerId)
    edge.addEventListener('pointermove', onMove)
    edge.addEventListener('pointerup', onUp)
    edge.addEventListener('pointercancel', onUp)
  }

  /** Settled chats up to `shown`, then "Show more", which asks for the next page past `limit`. */
  function pagedRows(
    list: Chat[],
    shown: number,
    onMore: (limit: number) => void,
    inSheet = false
  ): React.JSX.Element {
    const limit = q ? list.length : shown
    const visible = list.slice(0, limit)
    const selected = list.find(holdsSelected)
    if (selected && !visible.includes(selected)) visible.push(selected)
    return (
      <>
        {visible.map((c) => chatRow(c, inSheet))}
        {list.length > limit && (
          <div className="chat-more">
            <button onClick={() => onMore(limit)}>Show more ({list.length - limit})</button>
          </div>
        )}
      </>
    )
  }

  /**
   * The chats grouped by status: Needs you, Pinned, Working, then Idle. Settled chats are in
   * their sheet (settledSheet), or listed last while searching.
   */
  function statusLists(): React.JSX.Element {
    return (
      <>
        {waiting.length > 0 && (
          <>
            <div className="side-label waiting">
              Needs you <b>{waiting.length}</b>
            </div>
            {waiting.map((c) => chatRow(c))}
          </>
        )}
        {pinned.length > 0 && (
          <>
            <div className="side-label">
              Pinned <b>{pinned.length}</b>
            </div>
            {pinned.map((c) => chatRow(c))}
          </>
        )}
        {running.length > 0 && (
          <>
            <div className="side-label">
              Working <b>{running.length}</b>
            </div>
            {running.map((c) => chatRow(c))}
          </>
        )}
        {idle.length > 0 && (
          <>
            <div className="side-label">
              Idle <b>{idle.length}</b>
            </div>
            {idle.map((c) => chatRow(c))}
          </>
        )}
        {q && settled.length > 0 && (
          <>
            <div className="side-label">
              Settled <b>{settled.length}</b>
            </div>
            {settled.map((c) => chatRow(c))}
          </>
        )}
      </>
    )
  }

  /**
   * The settled chats, by status: a bar at the bottom of the list that raises
   * them as a sheet over it, as a phone's bottom sheet. Escape, the bar or
   * picking a chat lowers it.
   */
  function settledSheet(): React.JSX.Element {
    /** Lowered from the keyboard or its bar, the focus goes back to the bar that raised it. */
    const lower = (): void => {
      setSheetOpen(false)
      settledBarRef.current?.focus()
    }
    return (
      <>
        <button
          ref={settledBarRef}
          className="settled-bar"
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
        >
          Settled <b>{settled.length}</b>
          <ChevronIcon width={10} height={10} className="chevron" />
        </button>
        <div
          ref={settledSheetRef}
          className={`settled-sheet${sheetOpen ? ' open' : ''}`}
          role="dialog"
          aria-label="Settled chats"
          inert={!sheetOpen}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            // Handled: lowering the sheet must not also stop the agent.
            e.preventDefault()
            lower()
          }}
        >
          {isDrawer && <div className="sheet-grabber" aria-hidden="true" />}
          <button ref={sheetHeadRef} className="settled-bar sheet-head" onClick={lower}>
            Settled <b>{settled.length}</b>
            <ChevronIcon width={10} height={10} className="chevron" />
          </button>
          <div className="sheet-scroll">
            {pagedRows(
              settled,
              settledShown,
              (limit) => setSettledShown(limit + SETTLED_PAGE),
              true
            )}
          </div>
        </div>
      </>
    )
  }

  /**
   * A project's folder: its chats in the order of the status lists, waiting, then working, then
   * settled. A chat another chat started is under it, as in those lists, and one that waits is
   * also listed first. While searching, only folders with matches are listed, all of them open.
   */
  function projectFolder(project: Project): React.JSX.Element | null {
    const own = chats.filter((c) => c.projectId === project.id)
    if (q && own.length === 0) return null
    const listed = own.filter((c) => c.waiting || !nested(c))
    const active = [
      ...listed.filter((c) => c.waiting),
      ...listed.filter((c) => working(c) && !c.waiting)
    ]
    const rest = listed.filter((c) => !working(c) && !c.waiting)
    const isOpen = Boolean(q) || openProjects.has(project.id)
    return (
      <Fragment key={project.id}>
        <div
          className={`chat-row project-row${isOpen ? ' open' : ''}`}
          title={project.path}
          aria-expanded={isOpen}
          onClick={() => toggleProject(project.id)}
        >
          <ProjectIcon project={project} size={24} />
          <div className="chat-line">
            <span className="chat-title">{project.name}</span>
            {/* Open, its chats show their own. */}
            {!isOpen && <FolderStatus chats={own} working={working} />}
            <button
              className="icon-btn small project-new"
              title={`New chat in ${project.name}`}
              onClick={(e) => {
                e.stopPropagation()
                onNewChatIn(project.id)
              }}
            >
              <ComposeIcon width={14} height={14} />
            </button>
            <ChevronIcon width={10} height={10} className="chevron" />
          </div>
        </div>
        <Collapse open={isOpen}>
          {active.map((c) => chatRow(c))}
          {pagedRows(rest, folderShown.get(project.id) ?? FOLDER_PAGE, (limit) =>
            setFolderShown((current) => new Map(current).set(project.id, limit + FOLDER_PAGE))
          )}
          {own.length === 0 && <div className="project-empty">No chats</div>}
        </Collapse>
      </Fragment>
    )
  }

  /**
   * A bot: one row, as a contact in a messenger, for its one conversation:
   * its character, its name and the last thing said, and what its chats are doing.
   * The chats it started, in any project, are under it, as under a lead chat.
   */
  function botRow(project: Project): React.JSX.Element | null {
    const own = state.chats.filter((c) => c.projectId === project.id)
    if (q && !project.name.toLowerCase().includes(q)) return null
    const conversation = own.find((c) => !c.startedBy)
    // The bot speaks for whichever of its chats needs the user or works, else its conversation.
    const live = own.find((c) => c.waiting) ?? own.find((c) => c.running) ?? conversation
    const selected =
      picked !== undefined
        ? picked === `bot:${project.id}`
        : view === 'chat' && conversation?.id === selectedChatId
    const led = conversation && !q ? started.get(conversation.id) : undefined
    const workingLed = led?.filter((c) => c.running).length ?? 0
    const isOpen = Boolean(conversation && openLeads.has(conversation.id))
    const row = (
      <div
        key={project.id}
        data-bot={project.id}
        className={`chat-row bot-row${led ? ' lead' : ''}${selected ? ' selected' : ''}`}
        title={`${project.name}: ${project.bot?.job}`}
        onClick={() => onOpenBot(project.id)}
      >
        <BotAvatar project={project} size={30} chat={live} />
        <div className="bot-row-text">
          <div className="chat-line">
            <span className="chat-title">{project.name}</span>
            {led && conversation && (
              <button
                className={`lead-toggle${isOpen ? ' open' : ''}`}
                title={`Started ${led.length} ${led.length === 1 ? 'chat' : 'chats'}, ${workingLed} working. ${isOpen ? 'Hide' : 'Show'} them.`}
                aria-expanded={isOpen}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleLead(conversation.id)
                }}
              >
                <span className={`lead-count${workingLed > 0 ? ' active' : ''}`}>
                  {workingLed}/{led.length}
                </span>
                <ChevronIcon width={10} height={10} className="chevron" />
              </button>
            )}
            <FolderStatus chats={own} working={working} />
            {/* The file is saved on the Mac, so not through the remote link. */}
            {!window.api.remote && (
              <RowMenu
                label="Bot options"
                items={[
                  {
                    name: 'Export…',
                    onSelect: () => void window.api.bots.exportToFile(project.id)
                  },
                  {
                    name: 'Delete…',
                    danger: true,
                    onSelect: () => void window.api.bots.remove(project.id)
                  }
                ]}
              />
            )}
          </div>
          <span className="bot-row-latest">
            {botStatus(live) ?? conversation?.preview ?? project.bot?.job}
          </span>
        </div>
      </div>
    )
    if (!led) return row
    return (
      <Fragment key={project.id}>
        {row}
        <Collapse open={isOpen} className="chat-children">
          {led.map((c) => chatRow(c))}
        </Collapse>
      </Fragment>
    )
  }

  /** The search over the chats' titles. */
  const search = (
    <label className={`sidebar-search${q ? ' on' : ''}`}>
      <SearchIcon width={15} height={15} />
      <input
        aria-label="Search chats"
        placeholder="Search chats"
        value={query}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          // Handled: clearing the search must not also stop the agent.
          e.preventDefault()
          setQuery('')
          e.currentTarget.blur()
        }}
      />
      {q && (
        <button className="search-clear" title="Clear the search" onClick={() => setQuery('')}>
          <CloseIcon width={12} height={12} />
        </button>
      )}
    </label>
  )

  return (
    <nav
      className={`sidebar${open ? '' : ' closed'}${!open && peek ? ` peek ${peek}` : ''}${resizing ? ' resizing' : ''}`}
      inert={!open && peek !== 'in'}
      ref={navRef}
    >
      <div
        className="sidebar-edge"
        title="Drag to resize, double-click to reset"
        onPointerDown={dragWidth}
        onDoubleClick={() => setWidth(SIDEBAR_WIDTH)}
      />
      {/* The window buttons sit at its left; it drags the window. */}
      <div className="sidebar-top">
        {isDrawer && <span className="sidebar-brand">{appName(state)}</span>}
        <button
          className="icon-btn"
          title={isDrawer ? 'Close sidebar' : `Hide sidebar (${shortcut('B')})`}
          onClick={onHide}
        >
          <SidebarIcon />
        </button>
      </div>
      {/* The Settled sheet rises over everything between the top bar and the footer. */}
      <div className="sidebar-body">
        {window.api.remote ? (
          /* On a phone: the search, and beside it Choose project and New chat. */
          <div className="side-tools">
            {search}
            {/* The project picker, to start a chat in another project. */}
            <button className="icon-btn side-tool" title="Choose project" onClick={onPickProject}>
              <FolderPlusIcon width={17} height={17} />
            </button>
            {/* Beside the search on a wide screen; in the drawer it moves to the bottom right. */}
            <button
              className="icon-btn side-tool side-compose top"
              title={`New chat (${shortcut('N')}) — hold or right-click to pick project`}
              {...newChatPress}
            >
              <ComposeIcon width={17} height={17} />
            </button>
          </div>
        ) : (
          /*
           * On the Mac: what to do and where to go, each named, with its key;
           * then the search over the chats.
           */
          <>
            <div className="side-nav">
              <button
                className="side-nav-row"
                title="New chat — hold or right-click to pick project"
                {...newChatPress}
              >
                <ComposeIcon />
                <span>New chat</span>
                <kbd>{shortcut('N')}</kbd>
              </button>
              <button
                className="side-nav-row"
                onClick={() => window.api.addProject(shownProfile.id)}
              >
                <FolderPlusIcon />
                <span>Open project</span>
                <kbd>{shortcut('O')}</kbd>
              </button>
              {PLACES.map((place) => (
                <button
                  key={place.view}
                  className={`side-nav-row${view === place.view ? ' on' : ''}`}
                  aria-pressed={view === place.view}
                  onClick={() => onShow(place.view)}
                >
                  {place.icon}
                  <span>{place.name}</span>
                </button>
              ))}
            </div>
            {search}
          </>
        )}
        <div className="sidebar-scroll">
          {bots.length > 0 && (
            <>
              <div className="side-label">Bots</div>
              {bots.map(botRow)}
            </>
          )}
          {byProject ? (
            <>
              <div className="side-label">Projects</div>
              {state.projects.filter((p) => !p.bot).map(projectFolder)}
            </>
          ) : (
            statusLists()
          )}
          {q && chats.length === 0 && <div className="side-empty">No matching chats</div>}
        </div>
        {sheet && settledSheet()}
      </div>
      {/* No accept filter: iOS greys out files of an extension it does not know. The Mac checks the file. */}
      <input
        ref={botFileRef}
        type="file"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void importBotFile(file)
        }}
      />
      {moreMenu.shown && (
        <PopupMenu
          at={moreMenu.shown}
          leaving={moreMenu.leaving}
          onClose={() => setMore(undefined)}
          entries={[
            // With more than one profile, the profiles come first: picking one switches to it.
            ...(state.profiles.length > 1
              ? [
                  ...state.profiles.map((profile) => ({
                    name: profile.name,
                    icon: profile.id === shownProfile.id ? <CheckIcon /> : <ProfileIcon />,
                    onSelect: () => shownProfile.pick(profile.id)
                  })),
                  null
                ]
              : []),
            { name: 'Skills', icon: <BookIcon />, onSelect: () => onShow('skills') },
            { name: 'Import bot…', icon: <UploadIcon />, onSelect: importBot },
            null,
            {
              name: byProject ? 'Group by status' : 'Group by project',
              icon: byProject ? <ListIcon /> : <TreeIcon />,
              onSelect: () => setGrouping(byProject ? 'status' : 'project')
            },
            {
              name: theme.dark ? 'Light mode' : 'Dark mode',
              icon: theme.dark ? <SunIcon /> : <MoonIcon />,
              onSelect: theme.toggle
            },
            // On the Mac, Settings has its own row beside the ⋯.
            ...(window.api.remote
              ? [{ name: 'Settings', icon: <SettingsIcon />, onSelect: () => onShow('settings') }]
              : [])
          ]}
        />
      )}
      {/*
       * The foot of the sidebar, as T3 Code's: the settings gear and the views
       * used most, as glyphs, and above them the settled chats a newer release.
       */}
      <div className="sidebar-footer">
        {update && <UpdateButton version={update} />}
        {!window.api.remote && (
          <div className="side-foot-mac">
            <button
              className={`side-nav-row${view === 'settings' ? ' on' : ''}`}
              aria-pressed={view === 'settings'}
              onClick={() => onShow('settings')}
            >
              <SettingsIcon />
              <span>Settings</span>
              <kbd>{shortcut(',')}</kbd>
            </button>
            <button
              className={`icon-btn side-more${more ? ' on' : ''}`}
              title="More"
              aria-haspopup="menu"
              aria-expanded={Boolean(more)}
              onClick={(e) => setMore(more ? undefined : { below: e.currentTarget, align: 'left' })}
            >
              <DotsIcon width={16} height={16} />
            </button>
          </div>
        )}
        <div className="side-foot">
          <button
            className={`icon-btn side-tool${more || MORE_VIEWS.includes(view) ? ' on' : ''}`}
            title="Settings and more"
            aria-haspopup="menu"
            aria-expanded={Boolean(more)}
            onClick={(e) => setMore(more ? undefined : { below: e.currentTarget, align: 'left' })}
          >
            <SettingsIcon width={17} height={17} />
          </button>
          {PLACES.map((place) => (
            <button
              key={place.view}
              className={`icon-btn side-tool${view === place.view ? ' on' : ''}`}
              title={place.name}
              aria-pressed={view === place.view}
              onClick={() => onShow(place.view)}
            >
              {place.icon}
            </button>
          ))}
          {/* A phone's New chat, at the foot's far end, where the thumb is. Tap for current project, hold to pick another. */}
          <button
            className="icon-btn side-tool side-compose foot"
            title={`New chat (${shortcut('N')}) — hold to pick project`}
            {...newChatPress}
          >
            <ComposeIcon width={17} height={17} />
          </button>
        </div>
      </div>
    </nav>
  )
})

/** The views the gear's menu opens; its button shows as on while one of them is open. */
const MORE_VIEWS: View[] = ['skills', 'settings']

/** The views used most often, as glyphs at the sidebar's foot, as in T3 Code. */
const PLACES: { view: Exclude<View, 'chat'>; name: string; icon: React.JSX.Element }[] = [
  { view: 'files', name: 'Files', icon: <FolderIcon width={17} height={17} /> },
  { view: 'terminal', name: 'Terminal', icon: <TerminalIcon width={17} height={17} /> },
  { view: 'browser', name: 'Browser', icon: <GlobeIcon width={17} height={17} /> }
]

/** Above the footer once a newer release is out. Installing it quits and reopens the app. */
function UpdateButton({ version }: { version: string }): React.JSX.Element {
  const { installing, error, install } = useUpdateInstall()

  return (
    <button
      className="app-update"
      disabled={installing}
      title={error ?? `Quit, install v${version} and open it again`}
      onClick={install}
    >
      <span className={`dot${error ? ' failed' : ''}`} />
      {installing ? 'Updating…' : error ? 'Update failed · Retry' : `Update to v${version}`}
    </button>
  )
}

/**
 * Chats that change place slide there from where they were, and chats that
 * appear fade in. Places are kept after every render and on every scroll or
 * resize, so only a change in the lists reads as a move; nothing moves while
 * the user drags (paused).
 */
function useRowMotion(
  root: RefObject<HTMLElement | null>,
  paused: boolean,
  motionKey: string
): void {
  const places = useRef<Map<string, number>>(undefined)

  /** Each row's place without the slide it may be in the middle of, and that slide's offset. */
  const measure = (): Map<string, { el: HTMLElement; top: number; offset: number }> => {
    const rows = new Map<string, { el: HTMLElement; top: number; offset: number }>()
    for (const el of root.current?.querySelectorAll<HTMLElement>('[data-chat]') ?? []) {
      // The Settled sheet's rows move with the sheet as it rises and lowers, not on their own.
      if (el.closest('.settled-sheet')) continue
      const rect = el.getBoundingClientRect()
      // Rows in a closed section have no place.
      if (rect.height === 0 || rows.has(el.dataset.chat!)) continue
      const transform = getComputedStyle(el).transform
      const offset = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m42 : 0
      rows.set(el.dataset.chat!, { el, top: rect.top - offset, offset })
    }
    return rows
  }

  useLayoutEffect(() => {
    const before = places.current
    const rows = measure()
    places.current = new Map([...rows].map(([id, row]) => [id, row.top]))
    if (!before || paused || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const [id, { el, top, offset }] of rows) {
      const from = before.get(id)
      if (from === undefined) {
        el.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1 }], ROW_IN)
      } else if (Math.abs(from + offset - top) > 1) {
        el.getAnimations().forEach((a) => a.cancel())
        el.animate(
          [{ transform: `translateY(${from + offset - top}px)` }, { transform: 'none' }],
          ROW_MOVE
        )
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motionKey, paused])

  useEffect(() => {
    let raf = 0
    const keep = (): void => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        places.current = new Map([...measure()].map(([id, row]) => [id, row.top]))
      })
    }
    const el = root.current
    el?.addEventListener('scroll', keep, { passive: true, capture: true })
    window.addEventListener('resize', keep, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      el?.removeEventListener('scroll', keep, true)
      window.removeEventListener('resize', keep)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])
}

/** The motion curve and durations of styles.css (--ease, --move). */
const ROW_IN: KeyframeAnimationOptions = { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }
const ROW_MOVE: KeyframeAnimationOptions = {
  duration: 320,
  easing: 'cubic-bezier(0.32, 0.72, 0, 1)'
}

/** Inline title editor. Enter or leaving the field saves; Escape cancels (undefined). */
function RenameField({
  title,
  onDone
}: {
  title: string
  onDone: (title: string | undefined) => void
}): React.JSX.Element {
  const [value, setValue] = useState(title)
  const done = useRef(false)
  const finish = (result: string | undefined): void => {
    if (done.current) return
    done.current = true
    onDone(result)
  }
  return (
    <input
      className="rename-field"
      autoFocus
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(value)
        else if (e.key === 'Escape') {
          // Handled: cancelling the rename must not also stop the agent.
          e.preventDefault()
          finish(undefined)
        }
      }}
    />
  )
}

/**
 * Waiting for the user, working on a turn, or waiting between turns on what
 * will wake it (commands, a timer, the chats it started). A settled chat shows
 * only its title, as in ChatGPT.
 */
function ChatStatus({ chat, working }: { chat: Chat; working: boolean }): React.JSX.Element | null {
  if (chat.waiting) return <span className="chat-status chat-dot waiting" />
  if (chat.running) return <span className="chat-status chat-dot running" />
  if (working) return <span className="chat-status chat-dot background" />
  return null
}

/** A chat's project icon, with the logo of the agent it runs on, on the icon's corner. */
function ChatAvatar({
  project,
  agent,
  size
}: {
  project: Project
  agent: Chat['agent']
  size: number
}): React.JSX.Element {
  const badge = Math.round(size * 0.5)
  return (
    <span className="chat-avatar" style={{ '--badge': `${badge}px` } as React.CSSProperties}>
      <ProjectIcon project={project} size={size} />
      <span className="agent-badge">
        <AgentLogo agent={agent} size={badge} />
      </span>
    </span>
  )
}

/** A closed folder's status: the most urgent of its chats', so a closed folder hides none. */
function FolderStatus({
  chats,
  working
}: {
  chats: Chat[]
  working: (chat: Chat) => boolean
}): React.JSX.Element | null {
  const busiest =
    chats.find((c) => c.waiting) ?? chats.find((c) => c.running) ?? chats.find(working)
  return busiest ? <ChatStatus chat={busiest} working /> : null
}

/** How long ago `time` was, short: "now", "5m", "3h", "2d", then the date. */
function age(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** The set with `id` added, or taken out when it is in it. */
function toggled(set: Set<string>, id: string): Set<string> {
  const next = new Set(set)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}
