import {
  desktopCapturer,
  globalShortcut,
  nativeImage,
  powerMonitor,
  screen,
  systemPreferences
} from 'electron'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import type { MacPreview } from '../../shared/types'
import { handle, handleRemote, listenRemote, MAC_ONLY, onCallerGone, type Caller } from './registry'

interface MacInput {
  context(x: number, y: number): string
  front(): number
  capturePermission(): boolean
  checkDisplays(done: (code: number) => void): void
  perform(
    pid: number,
    x: number,
    y: number,
    clicks: number,
    scroll: number,
    key: number,
    flags: number,
    text: string
  ): void
}

export interface MacAction {
  action: 'screen' | 'click' | 'double_click' | 'scroll' | 'type' | 'key'
  frame?: string
  x?: number
  y?: number
  pixels?: number
  text?: string
  key?: string
  modifiers?: ('cmd' | 'shift' | 'ctrl' | 'alt')[]
}

interface Frame {
  id: string
  pid: number
  width: number
  height: number
  scaleX: number
  scaleY: number
  jpeg: string
}

/** What an action would reach (mac-input.m context). */
interface Target {
  pid: number
  app: string
  role: string
  sub: string
  label: string
  secure: boolean
}

interface Session {
  caller: Caller
  chatId: string
  until: number
  display: string
  seen: number
  timer: NodeJS.Timeout
  reading?: Promise<Frame>
  last?: Frame
  busy?: boolean
}

interface Host {
  paired(caller: Caller): string | undefined
  valid(id: string): boolean
  running(chatId: string): boolean | undefined
  cancel(chatId: string): void
  changed(): void
}

const keys = new Map(
  Object.entries({
    a: 0,
    s: 1,
    d: 2,
    f: 3,
    h: 4,
    g: 5,
    z: 6,
    x: 7,
    c: 8,
    v: 9,
    b: 11,
    q: 12,
    w: 13,
    e: 14,
    r: 15,
    y: 16,
    t: 17,
    '1': 18,
    '2': 19,
    '3': 20,
    '4': 21,
    '6': 22,
    '5': 23,
    '=': 24,
    '9': 25,
    '7': 26,
    '-': 27,
    '8': 28,
    '0': 29,
    ']': 30,
    o: 31,
    u: 32,
    '[': 33,
    i: 34,
    p: 35,
    enter: 36,
    l: 37,
    j: 38,
    "'": 39,
    k: 40,
    ';': 41,
    ',': 43,
    '/': 44,
    n: 45,
    m: 46,
    '.': 47,
    tab: 48,
    space: 49,
    backspace: 51,
    escape: 53,
    home: 115,
    pageup: 116,
    delete: 117,
    end: 119,
    pagedown: 121,
    left: 123,
    right: 124,
    down: 125,
    up: 126
  })
)
const flags = { shift: 1 << 17, ctrl: 1 << 18, alt: 1 << 19, cmd: 1 << 20 }
const shortcut = 'Command+Control+Shift+Escape'
const SECOND = 1000

/**
 * Apps the agent never gets input into: shells, script runners and code
 * editors with a terminal of their own (commands outside the agent's own
 * permissions), passwords and keychains, system settings, and the system's
 * authentication, permission and Gatekeeper prompts. Barebone's own windows
 * are refused by process (see blocked). A list cannot name every such app:
 * the user watching the screen, Stop and the time limit are the rest.
 */
const BLOCKED_APPS = new Map([
  ['com.apple.Terminal', 'Terminal'],
  ['com.googlecode.iterm2', 'iTerm'],
  ['dev.warp.Warp-Stable', 'Warp'],
  ['com.mitchellh.ghostty', 'Ghostty'],
  ['org.alacritty', 'Alacritty'],
  ['net.kovidgoyal.kitty', 'kitty'],
  ['com.github.wez.wezterm', 'WezTerm'],
  ['co.zeit.hyper', 'Hyper'],
  ['org.tabby', 'Tabby'],
  ['com.microsoft.VSCode', 'Visual Studio Code'],
  ['com.microsoft.VSCodeInsiders', 'Visual Studio Code'],
  ['com.vscodium', 'VSCodium'],
  ['com.todesktop.230313mzl4w4u92', 'Cursor'],
  ['com.exafunction.windsurf', 'Windsurf'],
  ['dev.zed.Zed', 'Zed'],
  ['com.apple.dt.Xcode', 'Xcode'],
  ['com.sublimetext.4', 'Sublime Text'],
  ['com.panic.Nova', 'Nova'],
  ['com.apple.ActivityMonitor', 'Activity Monitor'],
  ['com.apple.ScriptEditor2', 'Script Editor'],
  ['com.apple.Automator', 'Automator'],
  ['com.apple.shortcuts', 'Shortcuts'],
  ['com.apple.keychainaccess', 'Keychain Access'],
  ['com.apple.Passwords', 'Passwords'],
  ['com.apple.systempreferences', 'System Settings'],
  ['com.apple.SecurityAgent', 'a password prompt'],
  ['com.apple.LocalAuthentication.UIAgent', 'a Touch ID prompt'],
  ['com.apple.UserNotificationCenter', 'a system prompt'],
  ['com.apple.coreservices.uiagent', 'a system prompt']
])

/** Files that run when opened: scripts, apps, installers and workflows. */
const RUNS =
  /\.(app|command|tool|sh|bash|zsh|py|rb|pl|js|scpt|scptd|applescript|workflow|shortcut|pkg|mpkg|terminal)$/i

/** A double click, or the keys that open what Finder has selected: Return, ⌘O and ⌘↓. */
function opens(action: MacAction): boolean {
  if (action.action === 'double_click') return true
  if (action.action !== 'key') return false
  const key = action.key!.toLowerCase()
  const cmd = action.modifiers?.includes('cmd') ?? false
  return key === 'enter' || (cmd && (key === 'o' || key === 'down'))
}

/** Buttons and links that spend money, as they are labelled (English and German). */
const PAYMENT =
  /\b(pay|buy|purchase|place order|checkout|check out|transfer money|bezahlen|kaufen|bestellen|zahlungspflichtig|jetzt kaufen|überweisen)\b/i

/** Shortcuts that end the user's session, force quit apps or delete files. */
function dangerousKey(
  key: string,
  modifiers: NonNullable<MacAction['modifiers']>,
  app: string
): string | undefined {
  const has = (...names: typeof modifiers): boolean =>
    names.length === modifiers.length && names.every((n) => modifiers.includes(n))
  if (key === 'q' && (has('ctrl', 'cmd') || has('shift', 'cmd') || has('alt', 'shift', 'cmd')))
    return 'locking the Mac or logging out'
  if (key === 'escape' && has('alt', 'cmd')) return 'Force Quit'
  if ((key === 'backspace' || key === 'delete') && modifiers.includes('cmd')) {
    if (modifiers.includes('shift')) return 'emptying the Trash'
    if (app === 'com.apple.finder') return 'moving files to the Trash'
  }
  return undefined
}

/**
 * Why an action may not run, or undefined. Everything else runs without asking:
 * the agent is told to ask in chat before sending, posting or deleting.
 */
function blocked(action: MacAction, target: Target): string | undefined {
  if (target.pid === process.pid) return 'Barebone itself cannot be controlled'
  const app = BLOCKED_APPS.get(target.app)
  if (app) return `${app} is off limits`
  // JetBrains' IDEs each have their own ID, and a terminal of their own.
  if (target.app.startsWith('com.jetbrains.')) return 'JetBrains IDEs are off limits'
  // Opening a script or an app from Finder runs it, outside the agent's permissions.
  if (target.app === 'com.apple.finder' && opens(action) && RUNS.test(target.label))
    return `opening "${target.label}" runs it, which is off limits`
  if (target.secure || target.sub === 'AXSecureTextField') return 'password fields are off limits'
  if (action.action === 'key') {
    const reason = dangerousKey(action.key!.toLowerCase(), action.modifiers ?? [], target.app)
    if (reason) return reason + ' is off limits'
  }
  if ((action.action === 'click' || action.action === 'double_click') && PAYMENT.test(target.label))
    return `"${target.label}" looks like a payment, which only you can make`
  return undefined
}

// One local grant, one paired socket watching, one chat acting at a time.
// The socket only starts, watches and stops sharing. It never supplies input.
export class MacControl {
  private host!: Host
  private driver!: MacInput
  private session?: Session
  private closed?: { caller: Caller; chatId: string; reason: string }
  private device?: string
  private generation = 0
  private askedForInput = false
  private displayCheck?: Promise<number>
  private displayDenied = false

  get allowed(): string | undefined {
    return this.device
  }
  get active(): boolean {
    return Boolean(this.session)
  }

  register(host: Host): void {
    this.host = host
    handle('mac:permissions', () => this.permissions(), MAC_ONLY)
    handle('mac:allow', (id: string | null) => this.allow(id), MAC_ONLY)
    handle('mac:revoke', () => this.revoke(true), MAC_ONLY)
    handleRemote('mac:available', (caller) => this.available(caller))
    handleRemote('mac:start', (caller, chatId: string) => this.start(caller, chatId))
    // A slow frame should not be mistaken for the phone leaving the chat.
    listenRemote('mac:heartbeat', (caller, chatId: string) => {
      const session = this.session
      if (session?.caller === caller && session.chatId === chatId && this.live(session))
        session.seen = Date.now()
    })
    handleRemote('mac:preview', (caller, chatId: string, compact?: boolean) =>
      this.preview(this.owner(caller, chatId), compact === true)
    )
    handleRemote('mac:stop', (caller, chatId: string, explicit?: boolean) => {
      if (this.session?.caller !== caller || this.session.chatId !== chatId) return
      this.end()
      if (explicit === true) this.host.cancel(chatId)
    })
    onCallerGone((caller) => {
      if (this.session?.caller === caller) this.end()
    })
    powerMonitor.on('lock-screen', () => this.revoke())
    powerMonitor.on('suspend', () => this.revoke())
    powerMonitor.on('user-did-resign-active', () => this.revoke())
    const changed = (): void => {
      if (this.session && this.session.display !== this.displayKey())
        this.end('Main display changed. Start sharing again.')
    }
    screen.on('display-metrics-changed', (_event, display, metrics) => {
      // The Dock and menu bar can change the work area when apps enter full screen.
      if (display.id === screen.getPrimaryDisplay().id && metrics.some((m) => m !== 'workArea'))
        changed()
    })
    screen.on('display-added', changed)
    screen.on('display-removed', changed)
  }

  // Safe on mount and focus. Never request a permission as a side effect of reading it.
  private permissions(): { input: boolean; screen: boolean } {
    this.driver ??= createRequire(import.meta.url)('./mac-input.node') as MacInput
    if (typeof this.driver.perform !== 'function')
      throw new Error('Mac input driver is incomplete. Reinstall Barebone before sharing.')
    return {
      input: systemPreferences.isTrustedAccessibilityClient(false),
      screen: this.driver.capturePermission()
    }
  }

  private async allow(id: string | null): Promise<void> {
    if (id === null) return this.revoke(true)
    if (!this.host.valid(id)) throw new Error('Pair this device first.')
    const generation = ++this.generation
    const permission = this.permissions()
    if (!permission.input) {
      if (!this.askedForInput) {
        this.askedForInput = true
        systemPreferences.isTrustedAccessibilityClient(true)
      }
      throw new Error(
        'In Privacy & Security, allow Barebone under Device Control and Data Access or Accessibility. Then return here.'
      )
    }
    if (!permission.screen) {
      // CoreGraphics may still have the pre-grant result. Check with the system capture
      // API before reporting a denial. Never trigger a second request after a refusal.
      if (!this.displayDenied) {
        const code = await (this.displayCheck ??= new Promise<number>((resolve) =>
          this.driver.checkDisplays(resolve)
        ).finally(() => {
          this.displayCheck = undefined
        }))
        if (generation !== this.generation) return
        if (code === -3801) this.displayDenied = true
        else if (code !== 0)
          throw new Error(
            `ScreenCaptureKit could not list displays (${code}). Check that the display is awake and try again.`
          )
      }
      if (this.displayDenied && !this.driver.capturePermission()) {
        throw new Error(
          'Screen Recording is unavailable to this running copy. If Barebone is already on in System Settings, quit with ⌘Q and reopen it from Applications.'
        )
      }
    }
    // A revoke, lock or sign-out while macOS was showing a prompt must win.
    if (generation !== this.generation || !this.host.valid(id)) return
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      throw new Error('Mac input access changed. Check permissions again.')
    this.revoke()
    if (!globalShortcut.register(shortcut, () => this.revoke(true))) {
      throw new Error('The emergency stop shortcut is unavailable. Free it and try again.')
    }
    this.device = id
    this.host.changed()
  }

  revoke(explicit = false): void {
    this.generation++
    if (!this.device) return
    this.device = undefined
    globalShortcut.unregister(shortcut)
    const chatId = this.session?.chatId
    this.end()
    if (explicit && chatId) this.host.cancel(chatId)
  }

  private end(reason = 'Mac sharing stopped. Start sharing again.'): void {
    const current = this.session
    this.session = undefined
    if (current) {
      this.closed = { caller: current.caller, chatId: current.chatId, reason }
      clearInterval(current.timer)
      // End only the screen session, not the chat's turn.
    }
    this.host.changed()
  }

  private displayKey(): string {
    const { id, bounds, scaleFactor, rotation } = screen.getPrimaryDisplay()
    return JSON.stringify([
      id,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      scaleFactor,
      rotation
    ])
  }

  private available(caller: Caller): boolean {
    return !!this.device && this.host.paired(caller) === this.device && this.host.valid(this.device)
  }

  private start(caller: Caller, chatId: string): void {
    if (!this.available(caller))
      throw new Error('Allow this device in Remote link settings on your Mac.')
    if (this.session) throw new Error('A Mac session is already open.')
    if (this.host.running(chatId) !== false) throw new Error('Open an idle chat first.')
    const session: Session = {
      caller,
      chatId,
      display: this.displayKey(),
      until: Date.now() + 10 * 60 * SECOND,
      seen: Date.now(),
      timer: setInterval(() => {
        if (session !== this.session) return
        const reason = this.endedReason(session)
        if (reason) this.end(reason)
      }, SECOND)
    }
    this.closed = undefined
    this.session = session
    this.host.changed()
  }

  private closedReason(caller: Caller, chatId: string): string {
    return this.closed?.caller === caller && this.closed.chatId === chatId
      ? this.closed.reason
      : 'Mac sharing stopped. Start sharing again.'
  }

  private endedReason(session: Session): string | undefined {
    if (session !== this.session) return this.closedReason(session.caller, session.chatId)
    if (session.display !== this.displayKey()) return 'Main display changed. Start sharing again.'
    if (Date.now() >= session.until) return 'The 10-minute session ended. Start sharing again.'
    if (Date.now() - session.seen >= 10 * SECOND)
      return 'Lost contact with this device for 10 seconds. Check your connection and start sharing again.'
    if (!this.available(session.caller)) return 'Mac access ended. Check Remote link on your Mac.'
    return undefined
  }

  private live(session: Session): boolean {
    return !this.endedReason(session)
  }

  private check(session: Session): void {
    const reason = this.endedReason(session)
    if (reason) throw new Error(reason)
  }

  private owner(caller: Caller, chatId: string): Session {
    const session = this.session
    if (!session || session.caller !== caller || session.chatId !== chatId)
      throw new Error(this.closedReason(caller, chatId))
    this.check(session)
    return session
  }

  /** A turn that ended acts on a fresh screen next time. */
  endTurn(chatId: string): void {
    if (this.session?.chatId === chatId) this.session.last = undefined
  }

  controls(chatId: string): boolean {
    return this.session?.chatId === chatId && this.live(this.session)
  }

  private async capture(session: Session, compact = false): Promise<Frame> {
    this.check(session)
    const display = screen.getPrimaryDisplay()
    const { width, height } = display.bounds
    const scale = Math.min(1, (compact ? 200 : 1440) / width, (compact ? 150 : 1050) / height)
    const pid = this.driver.front()
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) }
    })
    this.check(session)
    const image = sources.find((source) => source.display_id === String(display.id))?.thumbnail
    if (!image || image.isEmpty())
      throw new Error('Cannot see the main display. Check Screen Recording on your Mac.')
    const jpeg = image.toJPEG(72)
    // NativeImage sizes can be in Retina points. Use the actual JPEG pixel dimensions.
    const size = nativeImage.createFromBuffer(jpeg).getSize()
    if (!size.width || !size.height) throw new Error('Empty Mac screen image.')
    return {
      id: randomUUID(),
      pid: pid === this.driver.front() ? pid : 0,
      ...size,
      scaleX: width / size.width,
      scaleY: height / size.height,
      jpeg: jpeg.toString('base64')
    }
  }

  private async preview(session: Session, compact: boolean): Promise<MacPreview> {
    session.seen = Date.now()
    const frame = await (session.reading ??= this.capture(session, compact).finally(() => {
      session.reading = undefined
    }))
    this.check(session)
    return { jpeg: frame.jpeg, until: session.until }
  }

  async run(chatId: string, action: MacAction, signal: AbortSignal): Promise<Frame> {
    const session = this.session
    if (!session || !this.controls(chatId) || !this.host.running(chatId))
      throw new Error(
        'No Mac session for this chat. Ask the user to start one on the paired device. Do not use another tool to access the Mac.'
      )
    if (session.busy) throw new Error('Wait for the previous Mac step.')
    session.busy = true
    try {
      signal.throwIfAborted()
      if (action.action !== 'screen') {
        const last = session.last
        if (!last || !last.pid || last.id !== action.frame)
          throw new Error('Read the screen again before acting.')
        session.last = undefined
        const { point, perform } = this.prepare(action, last)
        if (this.driver.front() !== last.pid)
          throw new Error('The active app changed. Read the screen again.')
        const target = JSON.parse(
          this.driver.context(point ? point.x : -1, point ? point.y : -1)
        ) as Target
        const reason = blocked(action, target)
        if (reason)
          throw new Error(
            `Blocked: ${reason}. Tell the user what you were about to do. Do not work around it with other tools.`
          )
        perform()
        await sleep(350, undefined, { signal })
      }
      const frame = await this.capture(session)
      signal.throwIfAborted()
      this.check(session)
      session.last = frame
      return frame
    } finally {
      session.busy = false
    }
  }

  /** Check an action's arguments; `point` is where it lands, in display points. */
  private prepare(
    action: MacAction,
    frame: Frame
  ): { point?: { x: number; y: number }; perform: () => void } {
    let point: { x: number; y: number } | undefined
    let x = 0,
      y = 0,
      clicks = 0,
      scroll = 0,
      key = -1,
      mask = 0,
      text = ''
    switch (action.action) {
      case 'click':
      case 'double_click':
      case 'scroll': {
        x = action.x ?? -1
        y = action.y ?? -1
        if (x < 0 || x >= frame.width || y < 0 || y >= frame.height)
          throw new Error('Use an on-screen point.')
        point = { x: Math.floor(x * frame.scaleX), y: Math.floor(y * frame.scaleY) }
        if (action.action === 'scroll') {
          scroll = action.pixels ?? 0
          if (!scroll) throw new Error('Specify scroll pixels.')
        } else clicks = action.action === 'click' ? 1 : 2
        break
      }
      case 'type':
        text = action.text ?? ''
        if (!text || /[\p{Cc}]/u.test(text))
          throw new Error('Type one line at a time. Use key for Enter or Tab.')
        break
      case 'key': {
        const name = action.key?.toLowerCase() ?? ''
        key = keys.get(name) ?? -1
        if (key < 0) throw new Error('Unknown Mac key.')
        const modifiers = action.modifiers ?? []
        for (const modifier of modifiers) mask |= flags[modifier]
        break
      }
      default:
        throw new Error('Unknown Mac action.')
    }
    return {
      point,
      perform: () =>
        this.driver.perform(
          frame.pid,
          point?.x ?? 0,
          point?.y ?? 0,
          clicks,
          scroll,
          key,
          mask,
          text
        )
    }
  }
}

export const mac = new MacControl()
