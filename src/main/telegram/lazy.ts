import type { AgentOption, ChatItem, TelegramStatus } from '../../shared/types'
import type { TurnEnd } from '../agents'
import type { Recorded } from '../recording'
import type { BridgeHost, TelegramBridge } from './bridge'
import { telegramConfig, telegramTokenHint } from './config'

/**
 * Lazy wrapper around TelegramBridge so `marked`, HTML formatters, and the
 * 2,400-line bot bridge are never loaded into memory unless the user has a
 * Telegram bot token configured.
 */
export class LazyTelegramBridge {
  private instance?: TelegramBridge
  private loading?: Promise<TelegramBridge>

  constructor(private readonly host: BridgeHost) {}

  private load(): Promise<TelegramBridge> {
    if (this.instance) return Promise.resolve(this.instance)
    this.loading ??= import('./bridge').then(({ TelegramBridge }) => {
      this.instance = new TelegramBridge(this.host)
      return this.instance
    })
    return this.loading
  }

  start(): void {
    if (!telegramConfig().token) return
    void this.load().then((bridge) => bridge.start())
  }

  stop(): void {
    this.instance?.stop()
  }

  status(): TelegramStatus {
    if (this.instance) return this.instance.status()
    return telegramConfig().token ? { state: 'pairing' } : { state: 'off' }
  }

  tokenHint(): string | null {
    return telegramTokenHint()
  }

  async setToken(value: string | null): Promise<string | null> {
    if (!value && !this.instance && !telegramConfig().token) return null
    const bridge = await this.load()
    return bridge.setToken(value)
  }

  async link(chatId: string | null): Promise<void> {
    const bridge = await this.load()
    bridge.link(chatId)
  }

  item(chatId: string, item: ChatItem): void {
    this.instance?.item(chatId, item)
  }

  options(chatId: string, options: AgentOption[]): void {
    this.instance?.options(chatId, options)
  }

  stateChanged(): void {
    this.instance?.stateChanged()
  }

  turnEnded(chatId: string, end: TurnEnd | undefined): void {
    this.instance?.turnEnded(chatId, end)
  }

  video(chatId: string, recorded: Recorded): void {
    this.instance?.video(chatId, recorded)
  }

  sendsFiles(): boolean {
    return this.instance?.sendsFiles() ?? false
  }

  async sendFile(chatId: string, path: string, caption?: string): Promise<string> {
    if (!this.instance) throw new Error('Telegram is not configured.')
    return this.instance.sendFile(chatId, path, caption)
  }
}
