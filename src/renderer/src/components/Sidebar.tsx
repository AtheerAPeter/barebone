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
import { tidy, type MenuAt, type MenuEntries } from '../lib/menus'
import { Collapse } from './Collapse'
import { ProjectIcon } from './ProjectIcon'
import { Reach } from './Reach'
import { BotAvatar } from './BotAvatar'
import { botStatus } from '../lib/bots'
import { useTelegramStatus } from '../lib/telegram'
import {
  appName,
  startedChats,
  waitingOn,
  type AppState,
  type Chat,
  type Project
} from '../../../shared/types'
import { readPref, writePref } from '../lib/prefs'
import { shortcut } from '../lib/platform'
import { useUpdateInstall } from '../lib/update'
import { PHONE, useMedia } from '../lib/touch'
import { useRowPress } from '../lib/gestures'
import {
  BookIcon,
  ChevronIcon,
  CloseIcon,
  ComposeIcon,
  DotsIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ListIcon,
  MoonIcon,
  PhoneIcon,
  ProfileIcon,
  SearchIcon,
  SelectedIcon,
  SettingsIcon,
  SidebarIcon,
  SunIcon,
  TerminalIcon,
  TreeIcon,
  UploadIcon
} from './icons'
import { uploadFile } from '../remote/upload'
import { errorMessage } from '../lib/errors'
import { useProfile } from '../lib/profile'

/** Idle chats listed before "Show more", and how many each click adds. */
const IDLE_PAGE = 20
/** The same for a project's idle chats, when chats are grouped by project. */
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
  /** The chat is beside it, so its arm can hold the open row (Reach.tsx). */
  besideChat: boolean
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
  /** Open the project picker, to start a chat in the project picked there. */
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
 * under the bots, grouped one of two ways the user switches between. By
 * status, the pinned chats come first, then the others: those that need the
 * user, those working, those waiting between turns and the idle ones. Each
 * chat shows its project's icon, which is how chats of different projects are
 * told apart, in a ring that shows its status. By project, each project is a
 * folder that opens to its chats.
 */
export const Sidebar = memo(function Sidebar({
  navRef: externalNavRef,
  open,
  besideChat,
  peek,
  picked,
  state,
  selectedChatId,
  view,
  onSelectChat,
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
  /** How many idle chats each open folder lists, for those past the first page. */
  const [folderShown, setFolderShown] = useState<Map<string, number>>(new Map())
  useEffect(() => writePref('sidebarGrouping', grouping), [grouping])
  useEffect(() => writePref('openProjects', [...openProjects]), [openProjects])
  /** Lead chats whose chats the user opened; every lead starts closed. */
  const [openLeads, setOpenLeads] = useState<Set<string>>(new Set())
  /** The selected chat that was last brought into view. */
  const [revealedChatId, setRevealedChatId] = useState<string>()
  /** How many idle chats are listed, by status. */
  const [idleShown, setIdleShown] = useState(IDLE_PAGE)
  const internalNavRef = useRef<HTMLElement>(null)
  const navRef = externalNavRef ?? internalNavRef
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
  /** On a phone through the link the sidebar is a drawer on the left edge that follows the finger. */
  const isDrawer = useMedia(PHONE) && window.api.remote
  /** A chat's or bot's options, open on its row (its ID) from a right click or a held finger. */
  const [rowOptions, setRowOptions] = useState<{ id: string; at: MenuAt; entries: MenuEntries }>()
  const rowMenu = useLeaving(rowOptions)
  /** Shown over the chat, as a drawer or for a keyboard switch, it marks the open row with a tile. */
  const joined = besideChat && !isDrawer && (open || !peek)
  const rowPress = useRowPress()
  /** A newer release's version, once the app has found one. */
  const [update, setUpdate] = useState<string | null>(null)
  useEffect(() => {
    // Updating quits and reopens the app: something to do on the Mac.
    if (window.api.remote) return
    window.api.update.available().then(setUpdate)
    return window.api.update.onAvailable(setUpdate)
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
      // A waiting chat can also be listed in a closed section; scroll to the row that shows.
      const rows = nav.querySelectorAll<HTMLElement>(`[data-chat="${CSS.escape(revealedChatId)}"]`)
      const shown = [...rows].find((row) => row.offsetHeight > 0)
      shown?.scrollIntoView({ block: 'nearest' })
    })
    return () => {
      live = false
    }
  }, [revealedChatId, navRef])
  const q = query.trim().toLowerCase()
  const { started, byId, bots, chats, waiting, pinned, running, idle } = useMemo(() => {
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
    const pinnedList = filtered.filter((c) => c.pinned && !isOfBot(c))
    const waitingList = filtered.filter((c) => c.waiting && !pinnedList.includes(c))
    // Those working on a turn, then those waiting between turns.
    const runningList = filtered
      .filter((c) => !c.pinned && isWorking(c) && !c.waiting && !isLeadWorking(c) && !isOfBot(c))
      .sort((a, b) => Number(b.running) - Number(a.running))
    const idleList = filtered.filter(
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
      idle: idleList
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
  void leadWorking
  // Only measure/animate row motion when visible row order or section openness actually changes.
  const motionKey = useMemo(() => {
    const leads = [...openLeads].sort().join(',')
    if (byProject) {
      const folders = [...openProjects].sort().join(',')
      const ids = chats.map((c) => c.id).join(',')
      return `p:${folders}|${leads}|${q}|${ids}`
    }
    const order = [pinned, waiting, running, idle]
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

  function chatOptions(chat: Chat): MenuEntries {
    return tidy([
      // Pinned chats have their own list by status; grouped by project there is none.
      !byProject && {
        name: chat.pinned ? 'Unpin' : 'Pin',
        onSelect: () => window.api.pinChat(chat.id, !chat.pinned)
      },
      { name: 'Rename', onSelect: () => setRenaming(chat.id) },
      telegram?.state === 'ready' &&
        !chat.startedBy &&
        (telegram.linkedChatId === chat.id
          ? {
              name: 'Stop Telegram control',
              onSelect: () => void window.api.telegram.link(null)
            }
          : {
              name: 'Control from Telegram',
              onSelect: () => void window.api.telegram.link(chat.id)
            }),
      null,
      { name: 'Delete', danger: true, onSelect: () => window.api.deleteChat(chat.id) }
    ])
  }

  function botOptions(project: Project): MenuEntries {
    return [
      { name: 'Export…', onSelect: () => void window.api.bots.exportToFile(project.id) },
      null,
      { name: 'Delete…', danger: true, onSelect: () => void window.api.bots.remove(project.id) }
    ]
  }

  /**
   * One chat, on one line: by status, led by its project's icon in a ring that shows its
   * status; in a project's folder, its title and its status at the end.
   */
  function chatRow(chat: Chat): React.JSX.Element {
    const project = projects.get(chat.projectId)
    const led = q ? undefined : started.get(chat.id)
    const workingLed = led?.filter((c) => c.running).length ?? 0
    const isOpen = openLeads.has(chat.id)
    const waits = !chat.running ? waitingOn(chat, startedWorking(chat)) : undefined
    const latest = chat.waiting ? 'Waiting for approval' : waits || chat.preview
    const row = (
      <div
        key={chat.id}
        data-chat={chat.id}
        className={`chat-row${byProject ? '' : ' flat'}${led ? ' lead' : ''}${(picked !== undefined ? picked === `chat:${chat.id}` : view === 'chat' && chat.id === selectedChatId) ? ' selected' : ''}${rowOptions?.id === chat.id ? ' menu-open' : ''}`}
        title={[project?.name, latest].filter(Boolean).join(' · ')}
        {...rowPress(
          () => onSelectChat(chat.id),
          (at) => setRowOptions({ id: chat.id, at, entries: chatOptions(chat) })
        )}
      >
        {!byProject && project ? (
          <ChatRing
            project={project}
            status={statusOf(chat, working(chat))}
            size={isDrawer ? 16 : 12}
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
          {byProject && <ChatStatus chat={chat} working={working(chat)} />}
        </div>
      </div>
    )
    if (!led) return row
    return (
      <Fragment key={chat.id}>
        {row}
        <Collapse open={isOpen} className="chat-children">
          {led.map((c) => chatRow(c))}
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

  /** Idle chats up to `shown`, then "Show more", which asks for the next page past `limit`. */
  function pagedRows(
    list: Chat[],
    shown: number,
    onMore: (limit: number) => void
  ): React.JSX.Element {
    const limit = q ? list.length : shown
    const visible = list.slice(0, limit)
    const selected = list.find(holdsSelected)
    if (selected && !visible.includes(selected)) visible.push(selected)
    return (
      <>
        {visible.map((c) => chatRow(c))}
        {list.length > limit && (
          <div className="chat-more">
            <button onClick={() => onMore(limit)}>Show more ({list.length - limit})</button>
          </div>
        )}
      </>
    )
  }

  /** The chats by status: the pinned ones, then the others, a gap before the idle ones. */
  function statusLists(): React.JSX.Element {
    return (
      <>
        {pinned.length > 0 && (
          <>
            <div className="side-label">
              Pinned <b>{pinned.length}</b>
            </div>
            {pinned.map((c) => chatRow(c))}
          </>
        )}
        {waiting.length + running.length + idle.length > 0 && (
          <div className="side-label">Chats</div>
        )}
        {waiting.map((c) => chatRow(c))}
        {running.map((c) => chatRow(c))}
        {idle.length > 0 && (
          <div className="idle-chats">
            {pagedRows(idle, idleShown, (limit) => setIdleShown(limit + IDLE_PAGE))}
          </div>
        )}
      </>
    )
  }

  /**
   * A project's folder: its chats in the order of the status lists, waiting, then working, then
   * idle. A chat another chat started is under it, as in those lists, and one that waits is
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
        className={`chat-row bot-row${led ? ' lead' : ''}${selected ? ' selected' : ''}${rowOptions?.id === project.id ? ' menu-open' : ''}`}
        title={`${project.name}: ${project.bot?.job}`}
        {...rowPress(
          () => onOpenBot(project.id),
          (at) => {
            // The file is saved on the Mac, so not through the remote link.
            if (!window.api.remote) {
              setRowOptions({ id: project.id, at, entries: botOptions(project) })
            }
          }
        )}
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
      className={`sidebar${isDrawer ? '' : ' docked'}${joined ? ' joined' : ''}${open ? '' : ' closed'}${!open && peek ? ` peek ${peek}` : ''}${resizing ? ' resizing' : ''}`}
      inert={!open && peek !== 'in'}
      ref={navRef}
    >
      {joined && <Reach />}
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
      <div className="sidebar-body">
        {isDrawer ? (
          <div className="side-tools">
            {search}
            {/* The project picker, to start a chat in another project. */}
            <button className="icon-btn side-tool" title="Choose project" onClick={onPickProject}>
              <FolderPlusIcon width={17} height={17} />
            </button>
          </div>
        ) : (
          <>
            <div className="side-nav">
              <button
                className="side-nav-row"
                title={`New chat (${shortcut('N')})`}
                onClick={onPickProject}
              >
                <ComposeIcon />
                <span>New chat</span>
                <kbd>{shortcut('N')}</kbd>
              </button>
              <button
                className="side-nav-row"
                onClick={
                  window.api.remote ? onPickProject : () => window.api.addProject(shownProfile.id)
                }
              >
                <FolderPlusIcon />
                <span>Open project</span>
                {!window.api.remote && <kbd>{shortcut('O')}</kbd>}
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
      {rowMenu.shown && (
        <PopupMenu
          at={rowMenu.shown.at}
          entries={rowMenu.shown.entries}
          leaving={rowMenu.leaving}
          onClose={() => setRowOptions(undefined)}
        />
      )}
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
                    icon: profile.id === shownProfile.id ? <SelectedIcon /> : <ProfileIcon />,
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
            // The drawer puts Settings in the gear menu.
            ...(isDrawer
              ? [{ name: 'Settings', icon: <SettingsIcon />, onSelect: () => onShow('settings') }]
              : [])
          ]}
        />
      )}
      <div className="sidebar-footer">
        {update && <UpdateButton version={update} />}
        {!isDrawer ? (
          <div className="side-foot-docked">
            <button
              className={`side-nav-row${view === 'settings' ? ' on' : ''}`}
              aria-pressed={view === 'settings'}
              onClick={() => onShow('settings')}
            >
              <SettingsIcon />
              <span>Settings</span>
              {!window.api.remote && <kbd>{shortcut(',')}</kbd>}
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
        ) : (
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
            {/* A phone's New chat, at the foot's far end, where the thumb is. */}
            <button
              className="icon-btn side-tool side-compose foot"
              title="New chat"
              onClick={onPickProject}
            >
              <ComposeIcon width={17} height={17} />
            </button>
          </div>
        )}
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

/** What a chat is doing; an idle chat has no status. */
type Status = 'waiting' | 'running' | 'background'

const STATUS_NAMES: Record<Status, string> = {
  waiting: 'Needs you',
  running: 'Working',
  background: 'Waiting'
}

/**
 * Waiting for the user, working on a turn, or waiting between turns on what
 * will wake it (commands, a timer, the chats it started).
 */
function statusOf(chat: Chat, working: boolean): Status | undefined {
  if (chat.waiting) return 'waiting'
  if (chat.running) return 'running'
  return working ? 'background' : undefined
}

/** A chat's status at the end of its row, in a project's folder. */
function ChatStatus({ chat, working }: { chat: Chat; working: boolean }): React.JSX.Element | null {
  const status = statusOf(chat, working)
  return status ? <span className={`chat-status chat-dot ${status}`} /> : null
}

/** A chat's project icon in a ring that shows its status; an idle chat has the icon alone. */
function ChatRing({
  project,
  status,
  size
}: {
  project: Project
  status: Status | undefined
  size: number
}): React.JSX.Element {
  return (
    <span
      className={`chat-ring${status ? ` ${status}` : ''}`}
      role={status && 'img'}
      aria-label={status && STATUS_NAMES[status]}
    >
      <ProjectIcon project={project} size={size} />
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

/** The set with `id` added, or taken out when it is in it. */
function toggled(set: Set<string>, id: string): Set<string> {
  const next = new Set(set)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}
