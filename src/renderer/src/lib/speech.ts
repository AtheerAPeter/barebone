import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechStop, SpokenAudio } from '../../../shared/types'

/** What is being said now: by which chat (none for a sample from Settings), and the words. */
export interface Speaking {
  chatId?: string
  text: string
}

/** What one chat says, as a stream to record (lib/recording.ts); silent between messages. */
export interface VoiceTap {
  stream: MediaStream
  close(): void
}

/** A piece of a message: a sentence or a few. */
interface Sound {
  id: string
  /** The message's first piece: the message begins when it does. */
  first: boolean
  /** Its last: the message ends when it does. */
  last: boolean
  buffer: AudioBuffer
  speaking: Speaking
  /** Music played with the message, before its words or under them. */
  music?: 'before' | 'under'
}

/** A piece scheduled to play at `startAt`. */
interface Piece extends Sound {
  source: AudioBufferSourceNode
  /** What it plays out of: its source, or music's volume. */
  out: AudioNode
  /** Music's volume, turned down under the voice and faded out after it. */
  gain?: GainNode
  /** Music under the words is turned down already, for its message's voice. */
  ducked?: boolean
  startAt: number
  /** A first piece's cue: main is told its message begins. */
  cue?: ReturnType<typeof setTimeout>
}

/** Between the pieces of a message, as the engine makes them, so playback has started before the next is done. */
const LEAD_S = 0.05
/** Silence between two messages, as a person pauses between things they say. */
const PAUSE_S = 0.8
/**
 * How long before a message's voice main is told it begins: what is shown with
 * it (a tutorial step) appears a moment before the voice talks about it.
 */
const CUE_S = 0.4
/** Music's volume, a little below the voice's. */
const MUSIC_GAIN = 0.7
/** Music under the words: its volume while the voice talks, and how long it takes to get there. */
const UNDER_GAIN = 0.2
const DUCK_S = 0.3
/** Music under the words plays this long, at most, before the voice comes in. */
const INTRO_S = 1.5
/** How long music under the words fades out once the voice has ended. */
const FADE_S = 0.8
/** The loudness range the level spans, as for the microphone (lib/voice.ts). */
const QUIET_DB = -50
const LOUD_DB = -10

/**
 * Plays what agents say (main/speech): each piece of a message right after the
 * one before, so a message plays as one, with a pause between messages. Tells
 * main when a message is about to begin and when it ended, for what is shown
 * with it. `speaking` is what plays now or next; `level` holds how loud it is,
 * 0 to 1, for visuals that redraw every frame. `tap` gives what a chat says as
 * a stream, for a video it records.
 */
export function useSpeechPlayer(): {
  speaking?: Speaking
  level: React.RefObject<number>
  tap: (chatId: string) => VoiceTap
} {
  const [speaking, setSpeaking] = useState<Speaking>()
  const level = useRef(0)
  const tapper = useRef<(chatId: string) => VoiceTap>(undefined)

  useEffect(() => {
    /** Made with the first piece, or tap: the analyser measures what plays on its way out. */
    let output:
      | { context: AudioContext; analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> }
      | undefined
    const ensureOutput = (): NonNullable<typeof output> => {
      if (!output) {
        const context = new AudioContext()
        const analyser = context.createAnalyser()
        analyser.connect(context.destination)
        output = { context, analyser, samples: new Float32Array(analyser.fftSize) }
      } else if (output.context.state === 'suspended') {
        void output.context.resume()
      }
      return output
    }
    // A phone's browser keeps audio silent until the user touches the page, and
    // the first piece of a message comes with no touch: start the output on the first one.
    const wake = (): void => void ensureOutput().context.resume()
    if (window.api.remote) window.addEventListener('pointerdown', wake, { once: true })
    /** Where each chat's voice is recorded too, by chat id. */
    const taps = new Map<string, Set<MediaStreamAudioDestinationNode>>()
    /** Pieces scheduled and not yet ended, in order; the first plays now or is about to. */
    let queue: Piece[] = []
    /** Messages with a piece here already, until their last piece. */
    const arrived = new Set<string>()
    /** When the last piece scheduled ends, on the context's clock; it may have ended already. */
    let lastEnd = -Infinity
    let frame = 0

    const measure = (): void => {
      if (!output) return
      const { analyser, samples } = output
      analyser.getFloatTimeDomainData(samples)
      let power = 0
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i]
        power += sample * sample
      }
      const db = 10 * Math.log10(power / samples.length || 1e-10)
      level.current = Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)))
      frame = requestAnimationFrame(measure)
    }

    /** A piece is at the head of the queue: it plays now, or after a pause. */
    const begin = (piece: Piece): void => setSpeaking(piece.speaking)

    const quiet = (): void => {
      setSpeaking(undefined)
      cancelAnimationFrame(frame)
      level.current = 0
      // Suspend the audio thread when idle (and no recording tap is active) to save CPU/power.
      if (output && taps.size === 0 && output.context.state === 'running') {
        void output.context.suspend()
      }
    }

    /** When a piece can start: right after the one before it, or a pause after it for a new message. */
    const startFor = (context: AudioContext, first: boolean): number =>
      first
        ? Math.max(context.currentTime + CUE_S, lastEnd + PAUSE_S)
        : Math.max(context.currentTime + LEAD_S, lastEnd)

    const schedule = (
      { context, analyser }: NonNullable<typeof output>,
      sound: Sound,
      at: number
    ): Piece => {
      const source = context.createBufferSource()
      source.buffer = sound.buffer
      let out: AudioNode = source
      let gain: GainNode | undefined
      if (sound.music) {
        gain = context.createGain()
        gain.gain.value = MUSIC_GAIN
        source.connect(gain)
        out = gain
      }
      out.connect(analyser)
      const chatId = sound.speaking.chatId
      if (chatId) for (const tap of taps.get(chatId) ?? []) out.connect(tap)
      const piece: Piece = { ...sound, source, out, gain, ducked: false, startAt: at }
      if (sound.first) {
        const notice = Math.max(0, (at - CUE_S - context.currentTime) * 1000)
        piece.cue = setTimeout(() => window.api.speech.begun(sound.id), notice)
      }
      const end = at + sound.buffer.duration
      // Music under the words plays a moment on its own, then the voice comes in over it.
      lastEnd = sound.music === 'under' ? Math.min(end, at + INTRO_S) : end
      if (!sound.music) underVoice(context, sound, at, end)
      source.onended = () => {
        if (piece.last) window.api.speech.ended(piece.id)
        const head = queue[0] === piece
        queue = queue.filter((p) => p !== piece)
        // The next piece starts as this one ends.
        if (!queue[0]) quiet()
        else if (head) begin(queue[0])
      }
      source.start(at)
      return piece
    }

    /**
     * A piece of a message's voice is scheduled: the music under it, if any,
     * turns down as the voice begins and fades out once its last piece ends.
     */
    const underVoice = (context: AudioContext, sound: Sound, at: number, end: number): void => {
      const music = queue.find((p) => p.id === sound.id && p.music === 'under')
      if (!music?.gain) return
      const volume = music.gain.gain
      if (!music.ducked) {
        music.ducked = true
        volume.setValueAtTime(MUSIC_GAIN, Math.max(context.currentTime, at - DUCK_S))
        volume.linearRampToValueAtTime(UNDER_GAIN, at)
      }
      if (sound.last) {
        // A voice moved up after a stop ends sooner: its earlier fade is replaced.
        volume.cancelScheduledValues(end)
        volume.setValueAtTime(UNDER_GAIN, end)
        volume.linearRampToValueAtTime(0, end + FADE_S)
        music.source.stop(end + FADE_S)
      }
    }

    /** Silence a piece without it counting as having played to its end. */
    const silence = (piece: Piece): void => {
      clearTimeout(piece.cue)
      piece.source.onended = null
      piece.source.stop()
    }

    tapper.current = (chatId) => {
      const { context } = ensureOutput()
      const tap = context.createMediaStreamDestination()
      // The stream carries sound only while something plays into it, and a
      // recorder puts what comes next right after it: the silence between
      // messages would be left out, and the voice run ahead of the video.
      // A source of silence that never ends keeps the stream going.
      const silent = context.createConstantSource()
      silent.offset.value = 0
      silent.connect(tap)
      silent.start()
      const chatTaps = taps.get(chatId) ?? new Set()
      taps.set(chatId, chatTaps.add(tap))
      // What the chat is saying already is in it from here on.
      for (const piece of queue) if (piece.speaking.chatId === chatId) piece.out.connect(tap)
      return {
        stream: tap.stream,
        close: () => {
          silent.stop()
          silent.disconnect()
          chatTaps.delete(tap)
          if (!chatTaps.size) taps.delete(chatId)
          for (const piece of queue) {
            if (piece.speaking.chatId === chatId) piece.out.disconnect(tap)
          }
          if (output && !queue.length && taps.size === 0 && output.context.state === 'running') {
            void output.context.suspend()
          }
        }
      }
    }

    const offAudio = window.api.speech.onAudio((audio: SpokenAudio) => {
      const playing = ensureOutput()
      const { context } = playing
      const buffer = context.createBuffer(1, audio.samples.length, audio.sampleRate)
      const samples =
        audio.samples instanceof Float32Array && audio.samples.buffer instanceof ArrayBuffer
          ? (audio.samples as Float32Array<ArrayBuffer>)
          : new Float32Array(audio.samples)
      buffer.copyToChannel(samples, 0)
      const sound = {
        id: audio.id,
        first: !arrived.has(audio.id),
        last: audio.last,
        buffer,
        speaking: { ...(audio.chatId ? { chatId: audio.chatId } : {}), text: audio.text },
        music: audio.music
      }
      if (audio.last) arrived.delete(audio.id)
      else arrived.add(audio.id)
      const piece = schedule(playing, sound, startFor(context, sound.first))
      queue.push(piece)
      if (queue.length === 1) {
        begin(piece)
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(measure)
      }
    })

    const offStop = window.api.speech.onStop((which: SpeechStop) => {
      if (!output) return
      const playing = output
      const { context } = playing
      const stops = (piece: Piece): boolean =>
        which.id !== undefined
          ? piece.id === which.id
          : which.chatId === undefined || piece.speaking.chatId === which.chatId
      const head = queue[0]
      const stopping = queue.filter(stops)
      if (which.id !== undefined) arrived.delete(which.id)
      for (const piece of stopping) arrived.delete(piece.id)
      if (!stopping.length) return
      for (const piece of stopping) silence(piece)
      const kept = queue.filter((piece) => !stops(piece))
      // What was to play after the stopped pieces moves up, to right after what plays now.
      queue = []
      lastEnd = context.currentTime
      for (const piece of kept) {
        const at = startFor(context, piece.first)
        if (piece.startAt <= at) {
          queue.push(piece)
          lastEnd = piece.startAt + piece.buffer.duration
        } else {
          silence(piece)
          queue.push(schedule(playing, piece, at))
        }
      }
      if (!queue[0]) quiet()
      else if (queue[0] !== head) begin(queue[0])
    })

    return () => {
      tapper.current = undefined
      window.removeEventListener('pointerdown', wake)
      offAudio()
      offStop()
      for (const piece of queue) clearTimeout(piece.cue)
      cancelAnimationFrame(frame)
      void output?.context.close()
    }
  }, [])

  const tap = useCallback((chatId: string) => {
    if (!tapper.current) throw new Error('The voice player is not running.')
    return tapper.current(chatId)
  }, [])

  return { speaking, level, tap }
}
