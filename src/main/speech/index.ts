import { utilityProcess, type UtilityProcess } from 'electron'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Downloads, DownloadStatus, SpokenAudio, SpeechStop } from '../../shared/types'
import { Package } from '../downloads'
import { AudioCpp, readWav, type ServerModel } from './audiocpp'
import type { Language } from './supertonic'
import type { FromWorker, ToWorker } from './worker'

/**
 * The voice agents speak with (the speak tool, chats-mcp.ts), and the music
 * they make for videos, both made on this Mac:
 *
 * - Supertonic 3 with its M3 voice: fast, in 31 languages, the same tone
 *   whatever is said. It runs in a process of its own (worker.ts).
 * - Stable Audio 3 Small Music, which makes music from a description: for
 *   videos, and played with a message, like a drum roll before the news. It
 *   runs on audio.cpp (audiocpp.ts).
 *
 * The user downloads each in Settings. Every file comes from one pinned
 * revision and is checked against its SHA-256 (downloads.ts).
 */

/** Supertonic 3 at the revision the supertonic Python package 1.3.1 pins. */
const SUPERTONIC =
  'https://huggingface.co/Supertone/supertonic-3/resolve/724fb5abbf5502583fb520898d45929e62f02c0b'
const SUPERTONIC_VOICE = 'M3'
const SUPERTONIC_FILES = [
  { path: 'onnx/tts.json', size: 8253, sha256: '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09' },
  { path: 'onnx/unicode_indexer.json', size: 277676, sha256: '9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f' },
  { path: `voice_styles/${SUPERTONIC_VOICE}.json`, size: 290198, sha256: 'ea1ac35ccb91b0d7ecad533a2fbd0eec10c91513d8951e3b25fbba99954e159b' },
  { path: 'onnx/duration_predictor.onnx', size: 3700147, sha256: 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db' },
  { path: 'onnx/text_encoder.onnx', size: 36416150, sha256: 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff' },
  { path: 'onnx/vocoder.onnx', size: 101424195, sha256: '085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba' },
  { path: 'onnx/vector_estimator.onnx', size: 256534781, sha256: '883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c' }
].map((file) => ({ ...file, url: `${SUPERTONIC}/${file.path}` })) // prettier-ignore

/**
 * audio.cpp 0.9.4: on the Mac its build for Apple Silicon with Metal; on Linux
 * its portable x64 build for the CPU, which picks the kernels the processor
 * has when it starts (a server's GPU is rare).
 */
const AUDIOCPP =
  process.platform === 'linux'
    ? {
        url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.4/audio-v0.9.4-bin-ubuntu-x64-cpu-portable.tar.gz',
        path: 'audiocpp.tar.gz',
        size: 70154506,
        sha256: '02756c556d78ccca8040cab6fbc6c7bf57d4f6ed70fe534e8a9e846bab464687',
        archive: { kind: 'tar' as const, unpacked: 'audiocpp_server' }
      }
    : {
        url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.4/audio-v0.9.4-bin-macos-arm64-metal.tar.gz',
        path: 'audiocpp.tar.gz',
        size: 36947118,
        sha256: '5722c4f33e56114345965c0dee472a9239218f7499ace6393bba6a951a41b86a',
        archive: { kind: 'tar' as const, unpacked: 'audiocpp_server' }
      }

/** audio.cpp's own GGUF conversion of the music model, at one revision. */
const GGUF =
  'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/73ce4162f6cce370dd533c6782b772135c1b2a8e'
const MUSIC = {
  url: `${GGUF}/Stable-Audio-3-Small-Music-GGUF/stable-audio-3-small-music-q8_0.gguf`,
  path: 'stable-audio-3-small-music-q8_0.gguf',
  size: 1683576608,
  sha256: 'a6d9176e11b857409b28cf5a69f4fefd8f3e61907b3b10d867f1f4c0a7eb9418'
}

/** Music agents make is at most this long, in seconds. */
export const MAX_MUSIC_SECONDS = 120

/** Supertonic's engine process ends after this long without speaking. */
const IDLE_MS = 5 * 60_000

/** What the speech module downloads: the voice and the music model. */
export type SpeechDownload = 'supertonic' | 'music'

/** VoxCPM2, a second voice until 1.4.55: its 3 GB, and the voice it made, still on disk. */
const RETIRED = ['downloads/voxcpm2', 'speech/voxcpm2-voice']

/** How a message is said, beyond its words. */
export interface Delivery {
  /** How fast, 0.7 to 1.5; 1 when missing. */
  pace?: number
  /** Music made for it and played with it, out loud only. */
  music?: MessageMusic
}

/** Music a message plays with, like a drum roll before the news. */
export interface MessageMusic {
  /** What it sounds like, in English. */
  description: string
  seconds: number
  /** Under the words, quieter while the voice talks; else before them. */
  under: boolean
}

/** A message on its way out. */
export interface Spoken {
  /**
   * True as it is about to begin (a moment before, for what is shown with it);
   * false when it never will (it failed or was stopped).
   */
  started: Promise<boolean>
  /** Once it has been heard to its end, or will not be: it failed or was stopped. */
  ended: Promise<void>
  /** Stop it, made or playing. */
  stop(): void
}

/** A message to make: played, or saved to a file. */
interface Job {
  id: string
  chatId?: string
  text: string
  lang: Language
  delivery: Delivery
  /** For a file: the pieces so far, and what to tell when it is whole or failed. */
  file?: {
    pieces: Float32Array[]
    done: (audio: { samples: Float32Array; sampleRate: number }) => void
    fail: (error: Error) => void
  }
  /** Music to play under the words, kept until the voice's first piece is made. */
  under?: { samples: Float32Array; sampleRate: number }
}

export class Speech {
  private readonly emit = (): void => this.events.downloads()
  private readonly engine = new Package(
    'downloads/audiocpp-0.9.4',
    [AUDIOCPP],
    'The audio engine',
    this.emit
  )
  private readonly packages = {
    // Where the first version kept it, so a voice downloaded then is still there.
    supertonic: new Package('speech/supertonic-3', SUPERTONIC_FILES, 'The voice', this.emit),
    music: new Package('downloads/stable-audio-3-small-music', [MUSIC], 'The music model', this.emit, [this.engine])
  } // prettier-ignore
  private readonly audiocpp = new AudioCpp(this.engine, () => this.serverModels())

  private worker?: UtilityProcess
  private workerFailure?: string
  private idleTimer?: ReturnType<typeof setTimeout>

  /** Messages waiting to be made, in order; one is made at a time. */
  private readonly queue: Job[] = []
  /** The one being made, how to stop making it, and Supertonic's process making it. */
  private current?: {
    job: Job
    done: () => void
    abort: AbortController
    worker?: UtilityProcess
  }
  /** Messages being made or playing, with the chat that spoke them. */
  private readonly messages = new Map<string, Job>()
  /** Messages not heard to their end yet, with what to tell when they begin and end. */
  private readonly unsaid = new Map<
    string,
    { chatId?: string; begin: (begun: boolean) => void; end: () => void; ended: Promise<void> }
  >()

  constructor(
    private readonly userData: string,
    /** Speech is on in Settings. */
    private readonly on: () => boolean,
    private readonly events: {
      /** What is downloaded changed, or a download moved on. */
      downloads(): void
      /** Play a piece of a message; false when there is nowhere to play it. */
      audio(audio: SpokenAudio): boolean
      /** Stop playing a message, or what a chat said, or everything. */
      stop(which: SpeechStop): void
    }
  ) {}

  /** Delete what earlier versions downloaded and this one does not use. */
  async removeRetired(): Promise<void> {
    for (const folder of RETIRED) {
      await rm(join(this.userData, folder), { recursive: true, force: true })
    }
    // The engine came with that voice too: without the music model, nothing needs it.
    if (!this.packages.music.own() && this.packages.music.status().state !== 'downloading') {
      await this.engine.remove()
    }
  }

  downloads(): Omit<Downloads, 'ffmpeg'> {
    const status = (id: SpeechDownload): DownloadStatus => {
      const s = this.packages[id].status()
      // A voice that would not load is as good as not there.
      return id === 'supertonic' && s.state === 'ready' && this.workerFailure
        ? { state: 'failed' as const, message: this.workerFailure, total: s.total }
        : s
    }
    return { supertonic: status('supertonic'), music: status('music') }
  }

  /** Download one of the models; resolves when done, failed or cancelled. */
  async fetch(id: SpeechDownload): Promise<void> {
    if (id === 'supertonic') this.workerFailure = undefined
    await this.packages[id].fetch()
  }

  cancel(id: SpeechDownload): void {
    this.packages[id].cancel()
  }

  /**
   * Delete a model, to free its space; the audio engine goes with the music
   * model, which alone needs it.
   */
  async remove(id: SpeechDownload): Promise<void> {
    if (id === 'supertonic') {
      this.stopWorker()
      this.workerFailure = undefined
    }
    await this.packages[id].remove()
    if (id === 'music') {
      this.audiocpp.stop()
      await this.engine.remove()
    }
  }

  /** Whether agents can speak now: speech is on and the voice is on this Mac. */
  offered(): boolean {
    return this.on() && this.packages.supertonic.ready() && !this.workerFailure
  }

  /** Whether agents can make music now. */
  musicReady(): boolean {
    return this.packages.music.ready()
  }

  /** Throws why a text cannot be said, if it cannot. */
  private check(text: string): void {
    if (!text.trim()) throw new Error('There is nothing to say: the text is empty.')
    if (!this.offered()) {
      throw new Error('No voice is on. The user can download one and turn it on in Settings.')
    }
  }

  /**
   * Say a message out loud, after what is playing already. Throws why it
   * cannot be said.
   */
  speak(chatId: string | undefined, text: string, lang: Language, delivery: Delivery = {}): Spoken {
    this.check(text)
    if (delivery.music && !this.packages.music.ready()) {
      throw new Error('The music model is not on this Mac. The user can download it in Settings.')
    }
    const job: Job = {
      id: crypto.randomUUID(),
      chatId,
      text,
      lang,
      delivery
    }
    let begin: (begun: boolean) => void = () => undefined
    let end: () => void = () => undefined
    const started = new Promise<boolean>((resolve) => (begin = resolve))
    const ended = new Promise<void>((resolve) => (end = resolve))
    this.unsaid.set(job.id, { chatId, begin, end, ended })
    this.enqueue(job)
    return { started, ended, stop: () => this.stopMessage(job.id) }
  }

  /**
   * Say a message into a new WAV file instead of out loud; resolves with how
   * long it is, in seconds, once the file is written. Throws why it cannot be.
   */
  async save(
    path: string,
    text: string,
    lang: Language,
    delivery: Omit<Delivery, 'music'> = {}
  ): Promise<number> {
    this.check(text)
    const { samples, sampleRate } = await new Promise<{
      samples: Float32Array
      sampleRate: number
    }>((done, fail) =>
      this.enqueue({
        id: crypto.randomUUID(),
        text,
        lang,
        delivery,
        file: { pieces: [], done, fail }
      })
    )
    await writeNew(path, wav(samples, sampleRate))
    return samples.length / sampleRate
  }

  /**
   * Make music from a description into a new WAV file; resolves with its
   * length in seconds once written. Throws why it cannot be.
   */
  async makeMusic(path: string, description: string, seconds: number): Promise<number> {
    if (!this.packages.music.ready()) {
      throw new Error('The music model is not on this Mac. The user can download it in Settings.')
    }
    const { bytes, samples, sampleRate } = await this.music(description, seconds)
    await writeNew(path, bytes)
    return samples.length / sampleRate
  }

  /** Music made from a description: its WAV file, and its samples. */
  private async music(
    description: string,
    seconds: number,
    signal?: AbortSignal
  ): Promise<{ bytes: Buffer; samples: Float32Array; sampleRate: number }> {
    const response = await this.audiocpp.request(
      '/v1/tasks/run',
      { model: 'music', request: { text: description, duration_seconds: seconds } },
      signal
    )
    const result = (await response.json()) as { result?: { audio?: string }; audio?: string }
    const audio = result.result?.audio ?? result.audio
    if (!audio) throw new Error('The music model returned no audio.')
    const bytes = Buffer.from(audio.replace(/^data:[^,]*,/, ''), 'base64')
    return { bytes, ...readWav(bytes) }
  }

  /** Once everything a chat has said so far has been heard, or will not be. */
  async said(chatId: string): Promise<void> {
    const waiting = [...this.unsaid.values()].filter((message) => message.chatId === chatId)
    await Promise.all(waiting.map((message) => message.ended))
  }

  /** The player is about to play a message (lib/speech.ts). */
  begun(id: string): void {
    this.unsaid.get(id)?.begin(true)
  }

  /** The player played a message to its end. */
  ended(id: string): void {
    this.finish(id)
  }

  /** Stop what a chat is saying, and what it was going to say; every chat's when undefined. */
  stop(chatId?: string): void {
    for (const job of [...this.messages.values()]) {
      // Speech saved to a file is no one's to hear, so it goes on.
      if (job.file || (chatId !== undefined && job.chatId !== chatId)) continue
      this.cancelJob(job.id)
    }
    for (const [id, message] of this.unsaid) {
      if (chatId === undefined || message.chatId === chatId) this.finish(id)
    }
    this.events.stop(chatId === undefined ? {} : { chatId })
  }

  /** Quit: the engines' processes end with the app. */
  dispose(): void {
    for (const p of Object.values(this.packages)) p.cancel()
    this.stopWorker()
    this.audiocpp.stop()
  }

  private enqueue(job: Job): void {
    this.messages.set(job.id, job)
    this.queue.push(job)
    void this.next()
  }

  /** Make the next message, once the one before is made. */
  private async next(): Promise<void> {
    if (this.current) return
    const job = this.queue.shift()
    if (!job) return
    const abort = new AbortController()
    let done!: () => void
    const made = new Promise<void>((resolve) => (done = resolve))
    const current: NonNullable<Speech['current']> = { job, done, abort }
    this.current = current
    try {
      if (job.delivery.music && !job.file)
        await this.playMusic(job, job.delivery.music, abort.signal)
      if (abort.signal.aborted) return
      this.send({
        type: 'speak',
        id: job.id,
        text: job.text,
        lang: job.lang,
        pace: job.delivery.pace ?? 1
      })
      current.worker = this.worker
      await made
    } catch (error) {
      if (!abort.signal.aborted) this.failJob(job, error as Error)
    } finally {
      this.current = undefined
      void this.next()
    }
  }

  /**
   * Make a message's music. Music before the words goes to the player now, and
   * plays while the voice is made; music under them waits for the voice's first
   * piece, so the voice comes in after the music's short intro, not seconds
   * later. Music that cannot be made is left out: the words are what the
   * message is for.
   */
  private async playMusic(job: Job, music: MessageMusic, signal: AbortSignal): Promise<void> {
    try {
      const { samples, sampleRate } = await this.music(music.description, music.seconds, signal)
      if (signal.aborted) return
      if (music.under) job.under = { samples, sampleRate }
      else this.deliver(job, samples, sampleRate, false, 'before')
    } catch (error) {
      if (!signal.aborted)
        console.error('[speech] no music for the message:', (error as Error).message)
    }
  }

  /** A piece of a message is made: to the player, or to its file. */
  private deliver(
    job: Job,
    samples: Float32Array,
    sampleRate: number,
    last: boolean,
    music?: SpokenAudio['music']
  ): void {
    if (!this.messages.has(job.id)) return
    if (job.file) {
      job.file.pieces.push(samples)
      if (!last) return
      this.messages.delete(job.id)
      // The pieces back to back, as the player plays them.
      const whole = new Float32Array(job.file.pieces.reduce((sum, piece) => sum + piece.length, 0))
      let at = 0
      for (const piece of job.file.pieces) {
        whole.set(piece, at)
        at += piece.length
      }
      job.file.done({ samples: whole, sampleRate })
      return
    }
    if (job.under) {
      const under = job.under
      job.under = undefined
      this.deliver(job, under.samples, under.sampleRate, false, 'under')
      if (!this.messages.has(job.id)) return
    }
    const played = this.events.audio({
      id: job.id,
      ...(job.chatId ? { chatId: job.chatId } : {}),
      text: job.text,
      samples,
      sampleRate,
      last,
      ...(music ? { music } : {})
    })
    if (!played) this.stopMessage(job.id)
    else if (last) this.messages.delete(job.id)
  }

  private failJob(job: Job, error: Error): void {
    console.error('[speech] could not speak:', error.message)
    if (job.file) {
      this.messages.delete(job.id)
      job.file.fail(new Error(`The voice could not say it: ${error.message}`))
      return
    }
    // The rest will not come, so what came of it stops too: a message ends whole or not at all.
    this.stopMessage(job.id)
  }

  /** Stop one message, made or playing. */
  private stopMessage(id: string): void {
    this.cancelJob(id)
    this.finish(id)
    this.events.stop({ id })
  }

  /** Stop making a message, or drop it from the queue. */
  private cancelJob(id: string): void {
    const job = this.messages.get(id)
    this.messages.delete(id)
    const queued = this.queue.findIndex((j) => j.id === id)
    if (queued >= 0) this.queue.splice(queued, 1)
    if (this.current?.job.id === id) {
      this.current.abort.abort()
      this.worker?.postMessage({ type: 'cancel', id } satisfies ToWorker)
      this.current.done()
    }
    job?.file?.fail(new Error('The voice was stopped before it was done.'))
  }

  /** A message is over: heard to its end, or never to be (a message stopped before it began never began). */
  private finish(id: string): void {
    const message = this.unsaid.get(id)
    this.unsaid.delete(id)
    message?.begin(false)
    message?.end()
  }

  /** The models audio.cpp runs, of the ones on this Mac. */
  private serverModels(): ServerModel[] {
    if (!this.packages.music.own()) return []
    return [
      {
        id: 'music',
        family: 'stable_audio',
        path: join(this.packages.music.dir, MUSIC.path),
        task: 'gen'
      }
    ]
  }

  private send(message: ToWorker): void {
    if (!this.worker) this.startWorker()
    this.worker!.postMessage(message)
    this.keepAlive()
  }

  private startWorker(): void {
    const worker = utilityProcess.fork(join(import.meta.dirname, 'speech-worker.js'), [], {
      serviceName: 'Barebone speech'
    })
    worker.on('message', (message: FromWorker) => this.onWorker(message))
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = undefined
      // What it was making will not come; a message sent to a newer process goes on.
      const current = this.current
      if (current?.worker === worker) {
        this.failJob(current.job, new Error('the voice stopped'))
        current.done()
      }
    })
    worker.postMessage({
      type: 'load',
      dir: this.packages.supertonic.dir,
      voice: SUPERTONIC_VOICE
    } satisfies ToWorker)
    this.worker = worker
  }

  private onWorker(message: FromWorker): void {
    this.keepAlive()
    const current = this.current
    if (message.type === 'audio') {
      if (current?.job.id !== message.id) return
      this.deliver(current.job, message.samples, message.sampleRate, message.last)
      if (message.last) current.done()
    } else if (message.type === 'failed') {
      if (current?.job.id !== message.id) return
      this.failJob(current.job, new Error(message.message))
      current.done()
    } else if (message.type === 'error') {
      console.error('[speech] the engine did not start:', message.message)
      this.workerFailure = `The voice could not be loaded: ${message.message}`
      this.emit()
      if (current) {
        this.failJob(current.job, new Error(message.message))
        current.done()
      }
      this.stopWorker()
    }
  }

  private keepAlive(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.current) this.keepAlive()
      else this.stopWorker()
    }, IDLE_MS)
  }

  private stopWorker(): void {
    clearTimeout(this.idleTimer)
    const worker = this.worker
    this.worker = undefined
    worker?.kill()
  }
}

/** Write a new file only, as videos are (main/recording.ts). */
async function writeNew(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? new Error(`${path} exists already. Save to a new file.`) : error
  })
}

/** Mono samples as a 16-bit PCM WAV file, which every player and editor opens. */
function wav(samples: Float32Array, sampleRate: number): Buffer {
  const data = samples.length * 2
  const out = Buffer.alloc(44 + data)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + data, 4)
  out.write('WAVE', 8)
  out.write('fmt ', 12)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20) // PCM
  out.writeUInt16LE(1, 22) // mono
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(data, 40)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    out.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2)
  }
  return out
}
