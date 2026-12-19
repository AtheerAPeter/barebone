import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AGENTS,
  appName,
  ownBrowser,
  profileView,
  waitingOn,
  type AgentStatus,
  type AgentId,
  type AppState,
  type Project,
  type Prompt
} from '../../shared/types'
import { Sidebar, type View } from './components/Sidebar'
import { useMacControl } from './remote/MacControl'
import { ChatView } from './components/ChatView'
import { WorkspaceChip } from './components/Workspaces'
import { BotAvatar } from './components/BotAvatar'
import { BotDashboard, BotMemory, BotTabs, type BotPaneName } from './components/BotPane'
import { botColor, botStatus, BotsContext, nextRoutine } from './lib/bots'

// Heavy panels and secondary views are code-split so startup loads only the sidebar + chat.
const SkillsView = lazy(() =>
  import('./components/SkillsView').then((m) => ({ default: m.SkillsView }))
)
const FilesView = lazy(() =>
  import('./components/FilesView').then((m) => ({ default: m.FilesView }))
)
const TerminalView = lazy(() =>
  import('./components/TerminalView').then((m) => ({ default: m.TerminalView }))
)
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
)
const BrowserPanel = lazy(() =>
  import('./components/BrowserPanel').then((m) => ({ default: m.BrowserPanel }))
)
const CodePanel = lazy(() =>
  import('./components/CodePanel').then((m) => ({ default: m.CodePanel }))
)
const BrowserSheet = lazy(() =>
  import('./remote/BrowserSheet').then((m) => ({ default: m.BrowserSheet }))
)
const ProjectPicker = lazy(() =>
  import('./components/ProjectPicker').then((m) => ({ default: m.ProjectPicker }))
)
import { ProfileContext } from './lib/profile'
import {
  BranchIcon,
  ChatIcon,
  ChatsIcon,
  ComposeIcon,
  GlobeIcon,
  OrbIcon,
  SidebarIcon
} from './components/icons'
import { ProjectIcon } from './components/ProjectIcon'
import { readPref, writePref } from './lib/prefs'
import { shortcut } from './lib/platform'
import { usePageRecorder } from './lib/recording'
import { useSpeechPlayer } from './lib/speech'
import { LevelMeter } from './components/LevelMeter'
import { PHONE, useMedia, useNarrower } from './lib/touch'
import { useLeaving } from './lib/leaving'
import { useChatWorkspaces } from './lib/workspaces'
import { useChatSwitch } from './lib/chat-switch'
import { useDrawerSwipe, useLongPress } from './lib/gestures'

/** How often the orb is told the agent's voice level while it speaks. */
const ORB_LEVEL_MS = 50

/** How long the sidebar takes to slide back after a keyboard switch: .sidebar.peek.out in styles.css. */
const PEEK_OUT_MS = 140

/** In a browser through the remote link (main/remote); the browser panel is the Mac's own. */
const REMOTE = window.api.remote

/** The same empty list each render, so the chat does not redraw for a new one. */
const NO_PROMPTS: Prompt[] = []

/** The narrowest top bar that fits a bot's switch beside its name; below it the switch gets a row of its own. */
const BOT_TABS_BESIDE = 600

/** The top bar's title for each view the sidebar opens. */
const VIEW_TITLES: Record<Exclude<View, 'chat'>, string> = {
  skills: 'Skills',
  files: 'Files',
  terminal: 'Terminal',
  browser: 'Browser',
  settings: 'Settings'
}

/** Light the point of contact once per press, without tracking pointer movement. */
function lightPress(event: React.PointerEvent): void {
  if (event.button !== 0 || !(event.target instanceof Element)) return
  const control = event.target.closest<HTMLElement>(
    'button, .composer, .chat-row, .palette-row, .model-row'
  )
  if (!control) return
  const rect = control.getBoundingClientRect()
  control.style.setProperty(
    '--press-at',
    `${event.clientX - rect.left}px ${event.clientY - rect.top}px`
  )
}

export default function App(): React.JSX.Element {
  const [fullState, setState] = useState<AppState>({
    profiles: [],
    projects: [],
    chats: []
  })
  /** The profile this window picked; other windows and phones on the link pick their own. */
  const [pickedProfile, setPickedProfile] = useState<string | undefined>(() =>
    readPref('profile', undefined)
  )
  // The window shows one profile: its projects and their chats.
  const state = useMemo(() => profileView(fullState, pickedProfile), [fullState, pickedProfile])
  const profile = useMemo(
    () => ({ id: state.profileId, pick: setPickedProfile }),
    [state.profileId]
  )
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])
  const [selectedChatId, setSelectedChatId] = useState<string | undefined>(() =>
    readPref('selectedChat', undefined)
  )
  const [view, setView] = useState<View>('chat')
  const [sidebarOpen, setSidebarOpen] = useState(() => readPref('sidebarOpen', true))
  /** The sidebar is a drawer: picking something in it closes it. */
  const drawer = useMedia(PHONE) && REMOTE
  const [browserWidth, setBrowserWidth] = useState(() => readPref('browserWidth', 520))
  /** The chat is folded into the agent orb over the browser, while the browser is open. */
  const [chatFolded, setChatFolded] = useState(() => readPref('chatFolded', false))
  const mainRef = useRef<HTMLElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const drawerScrimRef = useRef<HTMLDivElement>(null)
  const browserPeekRef = useRef<HTMLDivElement>(null)
  /** The top bar has no room for a bot's switch beside its name: a phone, or the chat next to the browser. */
  const narrowBar = useNarrower(mainRef, BOT_TABS_BESIDE)
  /** The header opens a dropdown. Other entry points keep the full project picker. */
  const [picking, setPicking] = useState<'header' | 'palette'>()
  const projectButton = useRef<HTMLButtonElement>(null)
  /** New chat's projects stay while they sink away as a phone's sheet. */
  const picker = useLeaving(picking === 'palette')
  /** Last non-bot project used, so New chat starts there immediately even from a bot or view. */
  const [lastProjectId, setLastProjectId] = useState<string | undefined>(() =>
    readPref('lastProject', undefined)
  )
  const [statuses, setStatuses] = useState<Partial<Record<AgentId, AgentStatus>>>({})
  const readStatus = (id: AgentId): void => {
    window.api.agentStatus(id).then((status) => setStatuses((c) => ({ ...c, [id]: status })))
  }

  useEffect(() => {
    window.api.getState().then(setState)
    const offState = window.api.onState(setState)
    for (const { id } of AGENTS) readStatus(id)
    return offState
  }, [])

  // Through the link the page is named after this Barebone, as its tab and, when the
  // page is added to a Home Screen, the app it becomes (iOS takes the page's title).
  const name = appName(state)
  useEffect(() => {
    if (REMOTE) document.title = name
  }, [name])

  useEffect(() => writePref('selectedChat', selectedChatId), [selectedChatId])
  useEffect(() => writePref('profile', pickedProfile), [pickedProfile])
  // Escape leaves a view for the chat, unless something there used the key. Not the
  // terminal, where Escape is the shell's (vim, less), nor the browser, where it is the page's.
  useEffect(() => {
    if (view === 'chat' || view === 'terminal' || view === 'browser') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) setView('chat')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view])
  // A chat left empty is deleted once the user moves on to another.
  const leftChatId = useRef(selectedChatId)
  useEffect(() => {
    if (leftChatId.current && leftChatId.current !== selectedChatId) {
      window.api.leaveChat(leftChatId.current)
    }
    leftChatId.current = selectedChatId
  }, [selectedChatId])
  useEffect(() => writePref('sidebarOpen', sidebarOpen), [sidebarOpen])
  useEffect(() => writePref('browserWidth', browserWidth), [browserWidth])
  useEffect(() => writePref('chatFolded', chatFolded), [chatFolded])
  // What agents say out loud (the speak tool), played here.
  const speech = useSpeechPlayer()
  // Videos agents record of browser tabs, made here, with what the chat says as the sound.
  usePageRecorder(speech.tap)
  // Clicking the orb, or one of its subtitles, brings the chat back.
  useEffect(() => window.api.orb.onUnfold(() => setChatFolded(false)), [])

  const chat = state.chats.find((c) => c.id === selectedChatId)
  // Between turns, what will wake the chat, so it does not look done.
  const waitingFor =
    chat && !chat.running
      ? waitingOn(chat, state.chats.filter((c) => c.startedBy === chat.id && c.running).length)
      : undefined
  // The browser panel belongs to the chat: each chat opens and closes its own.
  // It is a view on the Mac, which a page of the remote link cannot show.
  // The chat's browser panel steps aside for the user's own browser (Browser in the sidebar).
  const browserOpen = !REMOTE && Boolean(chat?.browserOpen) && view !== 'browser'
  const toggleBrowser = useCallback((chatId: string | undefined, open?: boolean) => {
    if (!chatId) return
    const current = stateRef.current.chats.find((c) => c.id === chatId)
    window.api.browser.setOpen(chatId, open ?? !current?.browserOpen)
  }, [])
  // The code panel takes the browser's place in the chat: opening one closes the other.
  // A page of the remote link keeps it to itself, so it leaves the Mac's panels as they are.
  // On a phone it covers everything, so it belongs to the chat it was opened over.
  const [pageCodeOpen, setPageCodeOpen] = useState<string>()
  const codeOpen = REMOTE
    ? Boolean(chat) && pageCodeOpen === chat?.id && view === 'chat'
    : Boolean(chat?.codeOpen)
  // Through the remote link, the Mac's browser tab shows live while the Mac allows it
  // (remote/BrowserSheet.tsx), in the code panel's place, as the browser panel is on the Mac.
  const [remoteBrowserAllowed, setRemoteBrowserAllowed] = useState(false)
  const [pageBrowserOpen, setPageBrowserOpen] = useState<string>()
  useEffect(() => {
    if (!REMOTE) return
    window.api.remoteBrowser.allowed().then(setRemoteBrowserAllowed, () => undefined)
    return window.api.remoteBrowser.onAllowed((on) => {
      setRemoteBrowserAllowed(on)
      // Turned off on the Mac: turned on again, the browser starts closed.
      if (!on) setPageBrowserOpen(undefined)
    })
  }, [])
  const remoteBrowserOpen =
    remoteBrowserAllowed && Boolean(chat) && pageBrowserOpen === chat?.id && view === 'chat'
  const toggleRemoteBrowser = useCallback((chatId: string | undefined, open?: boolean): void => {
    if (!chatId) return
    setPageBrowserOpen((prev) => {
      const opening = open ?? prev !== chatId
      if (opening) setPageCodeOpen(undefined)
      return opening ? chatId : undefined
    })
  }, [])
  const toggleCode = useCallback((chatId: string | undefined, open?: boolean): void => {
    if (!chatId) return
    if (REMOTE) {
      setPageCodeOpen((prev) => {
        const opening = open ?? prev !== chatId
        if (opening) setPageBrowserOpen(undefined)
        return opening ? chatId : undefined
      })
      return
    }
    const current = stateRef.current.chats.find((c) => c.id === chatId)
    window.api.code.setOpen(chatId, open ?? !current?.codeOpen)
  }, [])

  // Folding needs the browser beside the chat; Skills and Settings always show whole.
  const folded = chatFolded && browserOpen && view === 'chat' && Boolean(chat)
  // The orb's ring follows the agent's voice while it speaks with the chat folded.
  const speakingHere = folded && speech.speaking?.chatId === chat?.id
  const speechLevel = speech.level
  useEffect(() => {
    if (!speakingHere) return
    const timer = setInterval(() => window.api.orb.level(speechLevel.current), ORB_LEVEL_MS)
    return () => clearInterval(timer)
  }, [speakingHere, speechLevel])

  // Each chat has its own browser page; the panel shows the selected chat's, and the
  // Browser view the user's own, the profile's (ownBrowser).
  const chatId = chat?.id
  const ownBrowserKey = ownBrowser(state.profileId)
  const browserKey = view === 'browser' ? ownBrowserKey : chatId
  useEffect(() => {
    if (!REMOTE) window.api.browser.setChat(browserKey ?? null)
  }, [browserKey])
  // The Mac knows which chat the window shows, so a bot notifies only when the user looks elsewhere.
  useEffect(() => {
    if (!REMOTE) window.api.showingChat(view === 'chat' ? (chatId ?? null) : null)
  }, [chatId, view])
  const project = state.projects.find((p) => p.id === chat?.projectId) ?? state.projects[0]
  /** The open chat's bot, when it is a bot's one conversation; a chat a bot started is a chat like any other. */
  const bot = chat && project?.bot && !chat.startedBy ? project : undefined
  const nonBotProjects = useMemo(() => state.projects.filter((p) => !p.bot), [state.projects])
  /** The project an immediate New chat starts in: the open chat's project, else the last used. */
  const activeProject = useMemo(
    () =>
      (chat && project && !project.bot ? project : undefined) ??
      nonBotProjects.find((p) => p.id === lastProjectId) ??
      nonBotProjects[0],
    [chat, project, nonBotProjects, lastProjectId]
  )
  const currentNonBotProjectId = chat && project && !project.bot ? project.id : undefined
  const rememberedProjectId = currentNonBotProjectId ?? lastProjectId
  useEffect(() => writePref('lastProject', rememberedProjectId), [rememberedProjectId])
  // Where the chat works: its branch, worktree, and merge or pull request (top bar and code panel).
  const workspaces = useChatWorkspaces(
    view === 'chat' && !bot ? chat?.id : undefined,
    chat?.running === true
  )
  // A bot's chat shows its dashboard or memory in its place until the user goes back to it.
  const [botPane, setBotPane] = useState<{ chatId: string; pane: BotPaneName }>()
  const pane: BotPaneName = bot && botPane && botPane.chatId === chat?.id ? botPane.pane : 'chat'
  const macControl = useMacControl(
    view === 'chat' && pane === 'chat' && !codeOpen && !remoteBrowserOpen ? chat?.id : undefined
  )
  /**
   * A chat on a phone through the link: Chats and New chat sit under the
   * composer, where the thumb reaches, instead of in the top bar.
   */
  const thumbBar = drawer && view === 'chat' && Boolean(chat && project) && pane === 'chat'
  const botTabs = bot && chat && view === 'chat' && (
    <BotTabs pane={pane} onPane={(next) => setBotPane({ chatId: chat.id, pane: next })} />
  )
  const selectedChatRef = useRef(chat?.id)
  useEffect(() => {
    selectedChatRef.current = chat?.id
  }, [chat?.id])

  const newChat = useCallback(
    async (projectId: string) => {
      // Keep the currently selected chat's provider, model, thinking effort, and permissions
      // until the user explicitly changes them.
      const current = stateRef.current.chats.find((c) => c.id === selectedChatRef.current)
      const agent = current?.agent ?? readPref<AgentId>('lastAgent', 'opencode')
      const settings: Record<string, string> = {
        ...readPref<Record<string, string>>(`settings:${agent}`, {}),
        ...(current && current.agent === agent ? current.settings : {})
      }
      const permissions = current
        ? {
            bypassPermissions: current.bypassPermissions,
            projectOnly: current.projectOnly,
            autoMode: current.autoMode
          }
        : readPref('permissions', {})
      writePref('lastAgent', agent)
      writePref(`settings:${agent}`, settings)
      const created = await window.api.createChat(projectId, agent, settings, permissions)
      const targetProject = stateRef.current.projects.find((p) => p.id === projectId)
      if (targetProject && !targetProject.bot) setLastProjectId(projectId)
      setSelectedChatId(created.id)
      setView('chat')
      if (drawer) setSidebarOpen(false)
    },
    [drawer]
  )

  /** Start a new chat immediately in the current project; opens the project picker only if none exist. */
  const quickNewChat = useCallback(() => {
    if (activeProject) {
      void newChat(activeProject.id)
      return
    }
    setPicking('palette')
    if (drawer) setSidebarOpen(false)
  }, [activeProject, newChat, drawer])

  const openProjectPicker = useCallback(() => {
    setPicking('palette')
    if (drawer) setSidebarOpen(false)
  }, [drawer])

  /** Tap starts a new chat immediately in the current project; hold or right-click picks another project. */
  const newChatPress = useLongPress(quickNewChat, openProjectPicker)

  // Interactive left-drawer swipe across the whole mobile app, plus swipe-left to open Browser.
  useDrawerSwipe({
    enabled: drawer,
    open: sidebarOpen,
    blocked: !!picking || codeOpen || remoteBrowserOpen,
    edgeOnly: view === 'terminal' || view === 'browser',
    sidebarRef,
    scrimRef: drawerScrimRef,
    peekRef: browserPeekRef,
    onOpen: () => setSidebarOpen(true),
    onClose: () => setSidebarOpen(false),
    onSwipeLeft:
      view === 'chat' && chat && remoteBrowserAllowed
        ? () => toggleRemoteBrowser(chat.id, true)
        : undefined
  })

  /**
   * Open a bot: its one conversation, the first chat of its own (not one it
   * started), which goes on for good; started the first time.
   */
  const openBot = useCallback(
    (projectId: string) => {
      const conversation = stateRef.current.chats
        .filter((c) => c.projectId === projectId && !c.startedBy)
        .sort((a, b) => a.createdAt - b.createdAt)[0]
      if (!conversation) return void newChat(projectId)
      setSelectedChatId(conversation.id)
      setView('chat')
      if (drawer) setSidebarOpen(false)
    },
    [newChat, drawer]
  )
  const bots = useMemo(() => ({ projects: state.projects, openBot }), [state.projects, openBot])
  // Switching chats from the keyboard, in the sidebar (lib/chat-switch.ts). A hidden sidebar
  // springs out over the chat while Ctrl is held, and back once it is let go.
  const { picked } = useChatSwitch({
    current: bot ? `bot:${bot.id}` : view === 'chat' && chat ? `chat:${chat.id}` : undefined,
    onPick: (key) => {
      const [kind, id] = key.split(':')
      if (kind === 'bot') return openBot(id)
      setSelectedChatId(id)
      setView('chat')
    }
  })
  const switching = picked !== undefined
  const [peekOut, setPeekOut] = useState(false)
  const [wasSwitching, setWasSwitching] = useState(switching)
  if (wasSwitching !== switching) {
    setWasSwitching(switching)
    setPeekOut(!switching)
  }
  useEffect(() => {
    if (!peekOut) return
    const timer = setTimeout(() => setPeekOut(false), PEEK_OUT_MS)
    return () => clearTimeout(timer)
  }, [peekOut])

  // A walkthrough an agent starts in a chat the user is not looking at waits, paused, for them.
  useEffect(
    () =>
      window.api.walk.onStart((chatId) => {
        if (chatId !== selectedChatRef.current) void window.api.walk.control(chatId, 'pause')
      }),
    []
  )
  // A bot's notification was clicked: its conversation opens.
  useEffect(
    () =>
      window.api.onOpenChat((id) => {
        setSelectedChatId(id)
        setView('chat')
        setBotPane(undefined)
      }),
    []
  )
  useEffect(
    () =>
      window.api.onMenu((command) => {
        if (command === 'toggle-sidebar') setSidebarOpen((o) => !o)
        else if (command === 'toggle-browser') toggleBrowser(selectedChatRef.current)
        else if (command === 'open-project') window.api.addProject(stateRef.current.profileId)
        else if (command === 'open-settings') setView('settings')
        else if (command === 'new-chat') quickNewChat()
        else if (command === 'import-bot') {
          void window.api.bots
            .importFromFile(stateRef.current.profileId)
            .then((made) => made && openBot(made.id))
        }
      }),
    [quickNewChat, toggleBrowser, openBot]
  )

  const changeAgent = useCallback(
    async (agent: AgentId, chosen: Record<string, string>): Promise<void> => {
      const id = selectedChatRef.current
      if (!id) return
      writePref('lastAgent', agent)
      // What was picked along with the agent (its model) is remembered like any other choice.
      const settings = { ...readPref(`settings:${agent}`, {}), ...chosen }
      writePref(`settings:${agent}`, settings)
      await window.api.setAgent(id, agent, settings)
    },
    []
  )

  const changeOption = useCallback(async (optionId: string, value: string): Promise<void> => {
    const current = stateRef.current.chats.find((c) => c.id === selectedChatRef.current)
    if (!current) return
    // Remember the agent and choice so the next chat starts with the exact same provider, model, and thinking.
    writePref('lastAgent', current.agent)
    writePref(`settings:${current.agent}`, {
      ...readPref<Record<string, string>>(`settings:${current.agent}`, {}),
      ...current.settings,
      [optionId]: value
    })
    await window.api.setOption(current.id, optionId, value)
  }, [])

  const selectChat = useCallback(
    (id: string) => {
      const targetChat = stateRef.current.chats.find((c) => c.id === id)
      const targetProject = targetChat
        ? stateRef.current.projects.find((p) => p.id === targetChat.projectId)
        : undefined
      if (targetProject && !targetProject.bot) setLastProjectId(targetProject.id)
      setSelectedChatId(id)
      setView('chat')
      if (drawer) setSidebarOpen(false)
    },
    [drawer]
  )

  const showView = useCallback(
    (shown: Exclude<View, 'chat'>) => {
      setView((v) => (v === shown ? 'chat' : shown))
      if (drawer) setSidebarOpen(false)
    },
    [drawer]
  )

  const hideSidebar = useCallback(() => setSidebarOpen(false), [])

  const openChatBrowser = useMemo(
    () => (remoteBrowserAllowed && chatId ? () => toggleRemoteBrowser(chatId, true) : undefined),
    [remoteBrowserAllowed, chatId, toggleRemoteBrowser]
  )

  return (
    <ProfileContext.Provider value={profile}>
      <div
        onPointerDownCapture={lightPress}
        className={`app${sidebarOpen ? '' : ' sidebar-hidden'}${folded ? ' chat-folded' : ''}${view === 'settings' && !REMOTE ? ' settings-open' : ''}`}
      >
        {/* Stays mounted so hiding it can slide instead of cut. */}
        <Sidebar
          navRef={sidebarRef}
          open={sidebarOpen}
          peek={switching ? 'in' : peekOut ? 'out' : undefined}
          picked={picked}
          state={state}
          selectedChatId={chat?.id}
          view={view}
          onSelectChat={selectChat}
          onNewChat={quickNewChat}
          onPickProject={openProjectPicker}
          onNewChatIn={newChat}
          onOpenBot={openBot}
          onShow={showView}
          onHide={hideSidebar}
        />
        {drawer && (
          <div
            ref={drawerScrimRef}
            className={`drawer-scrim${sidebarOpen ? ' open' : ''}`}
            aria-hidden={!sidebarOpen}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        {drawer && remoteBrowserAllowed && (
          <div ref={browserPeekRef} className="browser-swipe-peek" aria-hidden="true">
            <GlobeIcon width={18} height={18} />
            <span>Browser</span>
          </div>
        )}
        {/* Hidden, not unmounted, while folded: the chat keeps its place and its live output. */}
        {/* A bot's chat takes its color: the wash at the top, the user's messages and the accent. */}
        <main
          className={`main${bot && view === 'chat' ? ' bot-chat' : ''}`}
          style={
            bot && view === 'chat' ? ({ '--bot': botColor(bot) } as React.CSSProperties) : undefined
          }
          ref={mainRef}
        >
          {/*
           * Browser in the sidebar is a whole browser, its tab row the top of the
           * window; Settings takes the whole window, with its own side.
           */}
          {!((view === 'browser' || view === 'settings') && !REMOTE) && (
            <header className="topbar">
              {/*
               * With the sidebar hidden, its toggle and New chat move here, as in
               * ChatGPT; in a chat on a phone, under the composer instead.
               */}
              {!sidebarOpen && !thumbBar && (
                <>
                  <button
                    className="icon-btn"
                    title={`Show sidebar (${shortcut('B')})`}
                    onClick={() => setSidebarOpen(true)}
                  >
                    <SidebarIcon />
                  </button>
                  <button
                    className="icon-btn"
                    title={
                      activeProject
                        ? `New chat in ${activeProject.name} (${shortcut('N')}) — hold or right-click to pick project`
                        : `New chat (${shortcut('N')})`
                    }
                    {...newChatPress}
                  >
                    <ComposeIcon />
                  </button>
                </>
              )}
              <div className="topbar-title">
                {project && (view === 'skills' || (view === 'chat' && chat)) && (
                  <button
                    ref={projectButton}
                    type="button"
                    className="topbar-project"
                    title={`Switch project (${project.name})`}
                    aria-label={`Switch project, current project ${project.name}`}
                    aria-haspopup="dialog"
                    aria-expanded={picking === 'header'}
                    onClick={() => setPicking('header')}
                  >
                    {bot && view === 'chat' ? (
                      <BotAvatar project={bot} size={24} chat={chat} />
                    ) : (
                      <ProjectIcon project={project} size={18} />
                    )}
                  </button>
                )}
                <TopbarName
                  id={view === 'chat' ? chat?.id : view}
                  text={
                    view !== 'chat'
                      ? VIEW_TITLES[view]
                      : bot
                        ? bot.name
                        : chat
                          ? chat.title
                          : 'Barebone'
                  }
                />
              </div>
              {/* While the bot works or waits for the user, it says so in its job's place. */}
              {bot && view === 'chat' && (
                <span className="bot-job">{botStatus(chat) ?? bot.bot?.job}</span>
              )}
              {bot && view === 'chat' && <NextRoutine project={bot} />}
              {/* A narrow top bar shows only their marks; the titles say the rest. */}
              {view === 'chat' && chat?.waiting && (
                <span className="status-chip waiting" title="Needs you">
                  <span className="status-chip-label">Needs you</span>
                </span>
              )}
              {view === 'chat' && chat?.running && !chat.waiting && (
                <span className="status-chip running" title="Working">
                  <span className="spinner" />
                  <span className="status-chip-label">Working</span>
                </span>
              )}
              {view === 'chat' && chat && speech.speaking?.chatId === chat.id && (
                <button
                  className="status-chip speaking"
                  title="Stop speaking"
                  onClick={() => window.api.speech.stop(chat.id)}
                >
                  <LevelMeter level={speech.level} />
                  <span className="status-chip-label">Speaking</span>
                </button>
              )}
              {view === 'chat' && waitingFor && (
                <span
                  className="status-chip running"
                  title={`${waitingFor}. It is woken when they end.`}
                >
                  <span className="spinner background" />
                  <span className="status-chip-label">{waitingFor}</span>
                </span>
              )}
              <span className="spacer" />
              {/* Tells this page from the Mac's own window; a phone hides it (remote.css). */}
              {REMOTE && (
                <span className="remote-chip" title="Opened through the remote link">
                  Remote
                </span>
              )}
              {botTabs && !narrowBar && botTabs}
              {browserOpen && view === 'chat' && chat && (
                <button
                  className="icon-btn"
                  title="Fold the chat into an orb over the browser"
                  onClick={() => setChatFolded(true)}
                >
                  <OrbIcon />
                </button>
              )}
              {view === 'chat' && chat && !bot && (
                <WorkspaceChip workspaces={workspaces} onOpen={() => toggleCode(chat.id, true)} />
              )}
              {/* On a phone the code panel covers the screen, so only a chat opens it. */}
              {!(drawer && view !== 'chat') && (
                <div className="topbar-actions">
                  {macControl.button}
                  <button
                    className={`icon-btn${codeOpen ? ' on' : ''}`}
                    title="Source control and walkthroughs"
                    disabled={!chat}
                    onClick={() => toggleCode(chat?.id)}
                  >
                    <BranchIcon />
                  </button>
                  {!REMOTE && (
                    <button
                      className={`icon-btn${browserOpen ? ' on' : ''}`}
                      title={`Toggle browser (${shortcut('B', true)})`}
                      disabled={!chat}
                      onClick={() => toggleBrowser(chat?.id)}
                    >
                      <GlobeIcon />
                    </button>
                  )}
                  {REMOTE && remoteBrowserAllowed && (
                    <button
                      className={`icon-btn${remoteBrowserOpen ? ' on' : ''}`}
                      title={
                        chat?.running && chat.browserOpen
                          ? 'Browser: the agent is using it'
                          : 'Browser'
                      }
                      disabled={!chat}
                      onClick={() => toggleRemoteBrowser(chat?.id)}
                    >
                      <GlobeIcon />
                      {/* The agent works in the browser: its panel opens on the Mac as it starts. */}
                      {chat?.running && chat.browserOpen && <span className="agent-dot" />}
                    </button>
                  )}
                </div>
              )}
            </header>
          )}
          {macControl.panel}
          {botTabs && narrowBar && <div className="bot-tabs-row">{botTabs}</div>}
          {view === 'skills' ? (
            <Suspense fallback={null}>
              <SkillsView key={project?.id} project={project} />
            </Suspense>
          ) : view === 'files' ? (
            <Suspense fallback={null}>
              <FilesView
                onOpenProject={async (path) =>
                  newChat((await window.api.addProjectAt(path, state.profileId)).id)
                }
              />
            </Suspense>
          ) : view === 'terminal' ? (
            <Suspense fallback={null}>
              <TerminalView />
            </Suspense>
          ) : view === 'browser' ? (
            // The user's own browser: the built-in one, with tabs of its own.
            <Suspense fallback={null}>
              {REMOTE ? (
                <BrowserSheet
                  key={ownBrowserKey}
                  chatId={ownBrowserKey}
                  full
                  onClose={() => setView('chat')}
                />
              ) : (
                <BrowserPanel
                  full
                  onClose={() => setView('chat')}
                  leading={
                    // With no top bar over it, the sidebar's button sits first in the tab row.
                    !sidebarOpen && (
                      <button
                        className="icon-btn"
                        title={`Show sidebar (${shortcut('B')})`}
                        onClick={() => setSidebarOpen(true)}
                      >
                        <SidebarIcon />
                      </button>
                    )
                  }
                />
              )}
            </Suspense>
          ) : view === 'settings' ? (
            <Suspense fallback={null}>
              <SettingsView
                name={state.name}
                instructions={state.instructions}
                annotations={state.annotations === true}
                recording={state.recording === true}
                codeTours={state.codeTours === true}
                mobile={state.mobile === true}
                speech={state.speech !== false}
                voices={{
                  off: state.voicesOff ?? [],
                  voiceFor: state.voiceFor ?? {},
                  supertonicInChats: state.supertonicInChats === true,
                  description: state.voiceDescription
                }}
                music={state.music === true}
                profiles={state.profiles}
                onProvidersChange={() => readStatus('custom-api')}
                onBack={REMOTE ? undefined : () => setView('chat')}
              />
            </Suspense>
          ) : chat && project ? (
            // The card a chat shows when it has made a bot opens it.
            <BotsContext.Provider value={bots}>
              <ChatView
                key={`${chat.id}:${chat.agent}`}
                chat={chat}
                statuses={statuses}
                projectPath={project.path}
                onAgentChange={changeAgent}
                onOptionChange={changeOption}
                folded={folded}
                speaking={speech.speaking?.chatId === chat.id}
                onOpenBrowser={openChatBrowser}
                hidden={pane !== 'chat'}
                composerLeading={
                  thumbBar && (
                    <button className="icon-btn" title="Chats" onClick={() => setSidebarOpen(true)}>
                      <ChatsIcon />
                    </button>
                  )
                }
                composerSettingsSheet={thumbBar}
                prompts={state.prompts ?? NO_PROMPTS}
                composerTrailing={
                  thumbBar && (
                    <button
                      className="icon-btn"
                      title={
                        activeProject
                          ? `New chat in ${activeProject.name} (hold to pick another project)`
                          : 'New chat'
                      }
                      {...newChatPress}
                    >
                      <ComposeIcon />
                    </button>
                  )
                }
              />
            </BotsContext.Provider>
          ) : null}
          {view === 'chat' && chat && bot && pane === 'dashboard' && (
            <BotDashboard
              key={bot.id}
              project={bot}
              onAsk={() => {
                setBotPane(undefined)
                void window.api.send(chat.id, 'Make your dashboard.')
              }}
            />
          )}
          {view === 'chat' && chat && bot && pane === 'memory' && (
            <BotMemory key={bot.id} project={bot} />
          )}
          {view === 'chat' && !(chat && project) && (
            <div className="welcome">
              <ChatIcon width={28} height={28} />
              {!project ? (
                <>
                  <h2>Open a project to start</h2>
                  <p>Chats run OpenCode, Cline or Command Code inside a project folder.</p>
                  {REMOTE ? (
                    // No folder dialog here: the picker opens a folder by its path.
                    <button className="btn primary" onClick={() => setPicking('palette')}>
                      Open folder
                    </button>
                  ) : (
                    <button
                      className="btn primary"
                      onClick={() => window.api.addProject(state.profileId)}
                    >
                      Open folder
                    </button>
                  )}
                </>
              ) : (
                <>
                  <h2>Start a chat</h2>
                  <button className="btn primary" onClick={quickNewChat}>
                    New chat
                  </button>
                </>
              )}
            </div>
          )}
        </main>
        {(picker.shown || picking === 'header') && (
          <Suspense fallback={null}>
            <ProjectPicker
              dropdown={picking === 'header'}
              leaving={picker.leaving && !picking}
              currentProjectId={activeProject?.id}
              // A bot has its one conversation, opened from Bots in the sidebar.
              projects={nonBotProjects}
              onPick={(projectId) => {
                setPicking(undefined)
                newChat(projectId)
              }}
              onClose={() => {
                if (picking === 'header') projectButton.current?.focus({ preventScroll: true })
                setPicking(undefined)
              }}
            />
          </Suspense>
        )}
        {codeOpen && chat && project && (
          <Suspense fallback={null}>
            <CodePanel
              key={project.id}
              chatId={chat.id}
              project={project}
              workspaces={workspaces}
              width={browserWidth}
              onResize={setBrowserWidth}
              onClose={() => toggleCode(chat.id, false)}
              chatRef={mainRef}
            />
          </Suspense>
        )}
        {remoteBrowserOpen && chat && (
          <Suspense fallback={null}>
            <BrowserSheet
              key={chat.id}
              chatId={chat.id}
              width={browserWidth}
              onResize={setBrowserWidth}
              chatRef={mainRef}
              onClose={() => toggleRemoteBrowser(chat.id, false)}
            />
          </Suspense>
        )}
        {browserOpen && (
          <Suspense fallback={null}>
            <BrowserPanel
              width={browserWidth}
              onResize={setBrowserWidth}
              onClose={() => toggleBrowser(chat?.id, false)}
              chatRef={mainRef}
              chatFolded={folded}
              onFoldChat={() => setChatFolded(true)}
              leading={
                // The chat's top bar is folded away with it, and its sidebar button too.
                folded &&
                !sidebarOpen && (
                  <button
                    className="icon-btn"
                    title={`Show sidebar (${shortcut('B')})`}
                    onClick={() => setSidebarOpen(true)}
                  >
                    <SidebarIcon />
                  </button>
                )
              }
            />
          </Suspense>
        )}
      </div>
    </ProfileContext.Provider>
  )
}

/**
 * When a bot's next routine runs, after its job; nothing when it has none.
 * The clock moves on each minute, so "tomorrow" turns into "today" at midnight.
 */
function NextRoutine({ project }: { project: Project }): React.JSX.Element | null {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const next = nextRoutine(project, now)
  if (!next) return null
  return (
    <span className="bot-next" title="When its next routine runs">
      Next: {next}
    </span>
  )
}

/**
 * The title in the top bar. When the open chat's title changes (the agent
 * names a new chat), the new one fades in; switching chats swaps it at once.
 */
function TopbarName({ id, text }: { id?: string; text: string }): React.JSX.Element {
  const [last, setLast] = useState({ id, text, changed: false })
  if (last.id !== id || last.text !== text) setLast({ id, text, changed: last.id === id })
  return (
    <span
      key={`${id}:${text}`}
      title={text}
      className={`topbar-name${last.changed ? ' changed' : ''}`}
    >
      {text}
    </span>
  )
}
