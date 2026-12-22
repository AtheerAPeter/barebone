import { useState } from 'react'
import { imageUrl } from '../../../shared/types'
import {
  isRunning,
  plainWords,
  sceneOf,
  shortTime,
  type Scene,
  type SceneLine,
  type ToolItem
} from '../lib/tool-scenes'
import { CallIcon } from './CallIcon'
import { ChatIcon, CheckIcon, GlobeIcon, SearchIcon, SettingsIcon, WrenchIcon } from './icons'

type SceneKind<K extends Scene['kind']> = Extract<Scene, { kind: K }>

/**
 * A tool call as a picture anyone follows: the page with the agent's pointer on
 * it, a sheet being written, gears turning. `live` draws the call as it
 * happens; otherwise it is opened to look at.
 */
export function ToolScene({
  tool,
  before,
  chatId,
  live = false,
  title
}: {
  tool: ToolItem
  /** The last page picture before this call, shown until it has its own. */
  before?: ToolItem
  chatId: string
  live?: boolean
  /** Said in the frame instead of what the call does: whose call it is, a helper's. */
  title?: string
}): React.JSX.Element {
  const scene = sceneOf(tool)
  const running = isRunning(tool)
  return (
    <div className={`scene scene-${scene.kind}${live ? ' live' : ''}`}>
      <div className="scene-head">
        <CallIcon tool={tool} />
        <span className={`scene-what${running ? ' shimmer' : ''}`}>
          {title ?? plainWords(tool, running)}
        </span>
        <SceneEnd tool={tool} />
      </div>
      <div className="scene-body">
        <SceneBody tool={tool} scene={scene} before={before} chatId={chatId} />
      </div>
    </div>
  )
}

/** How the call went, at the end of its frame. */
function SceneEnd({ tool }: { tool: ToolItem }): React.JSX.Element {
  if (isRunning(tool)) return <span className="scene-dot" />
  if (tool.status === 'interrupted') return <span className="scene-end">Stopped</span>
  if (tool.status === 'failed') return <span className="scene-end failed">Didn’t work</span>
  return <CheckIcon className="scene-end done" width={16} height={16} />
}

function SceneBody({
  tool,
  scene,
  before,
  chatId
}: {
  tool: ToolItem
  scene: Scene
  before?: ToolItem
  chatId: string
}): React.JSX.Element {
  const running = isRunning(tool)
  switch (scene.kind) {
    case 'browser':
      return <BrowserScene tool={tool} scene={scene} before={before} chatId={chatId} />
    case 'file':
      return <FileArt key={tool.id} scene={scene} running={running} />
    case 'task':
      return (
        <div className={`art art-task${running ? ' on' : ''}`}>
          <SettingsIcon width={64} height={64} className="gear" />
          <SettingsIcon width={38} height={38} className="gear back" />
        </div>
      )
    case 'search':
      return (
        <div className={`art art-search${running ? ' on' : ''}`}>
          <span className="sheet-small" />
          <span className="sheet-small" />
          <span className="sheet-small" />
          <span className="glass">
            {scene.web ? (
              <GlobeIcon width={34} height={34} />
            ) : (
              <SearchIcon width={34} height={34} />
            )}
          </span>
        </div>
      )
    case 'timer':
      return (
        <div className="art art-words">
          <TimerDial left={1} label={scene.seconds ? shortTime(scene.seconds) : undefined} />
          <p>{scene.note}</p>
        </div>
      )
    case 'message':
      return (
        <div className={`art art-message${running ? ' on' : ''}`} key={tool.id}>
          <span className="face you">
            <WrenchIcon width={22} height={22} />
          </span>
          <span className="flying">
            <i />
            <i />
            <i />
          </span>
          <span className="face helper">
            <ChatIcon width={22} height={22} />
          </span>
        </div>
      )
    case 'voice':
      return (
        <div className={`art art-words${running ? ' on' : ''}`}>
          <VoiceBars />
          <p>{scene.text}</p>
        </div>
      )
    case 'device': {
      const image = scene.image ?? (before && deviceImage(before))
      return (
        <div className="scene-phone">
          {image && <img src={imageUrl(chatId, image, window.api.remote)} alt="" />}
        </div>
      )
    }
    case 'other':
      return (
        <div className={`art art-other${running ? ' on' : ''}`}>
          <span className="face">
            <WrenchIcon width={30} height={30} />
          </span>
        </div>
      )
  }
}

const deviceImage = (tool: ToolItem): string | undefined => {
  const scene = sceneOf(tool)
  return scene.kind === 'device' ? scene.image : undefined
}

/** Lines of the sheet that stands for a file. */
const SHEET_LINES = 11

/**
 * A file as a sheet of paper: its lines as strokes of their own lengths, so it
 * shows where it changed without showing what a programmer reads. New strokes
 * are written one after another, taken out ones are struck through.
 */
function FileArt({
  scene,
  running
}: {
  scene: SceneKind<'file'>
  running: boolean
}): React.JSX.Element {
  const lines: SceneLine[] = scene.lines.filter((line) => line.text.trim()).slice(0, SHEET_LINES)
  const sheet = lines.length > 0 ? lines : PLACEHOLDER
  return (
    <div className={`art art-file${running ? ' on' : ''}${scene.writes ? ' writes' : ''}`}>
      <div className="sheet">
        {sheet.map((line, index) => (
          <i
            key={index}
            className={line.type}
            style={{
              width: `${Math.max(18, Math.min(100, line.text.trim().length * 2))}%`,
              animationDelay: `${index * 110}ms`
            }}
          />
        ))}
        {!scene.writes && <span className="lens" />}
      </div>
    </div>
  )
}

/** What a sheet shows before the file's lines are known. */
const PLACEHOLDER: SceneLine[] = [60, 85, 40, 70, 90, 55].map((length) => ({
  type: 'same',
  text: 'x'.repeat(length / 2)
}))

/**
 * The page, as wide as the frame and moved so the place the agent acted on is
 * in sight, with its pointer there. A new picture fades in over the last.
 */
function BrowserScene({
  tool,
  scene,
  before,
  chatId
}: {
  tool: ToolItem
  scene: SceneKind<'browser'>
  before?: ToolItem
  chatId: string
}): React.JSX.Element {
  const last = before && sceneOf(before)
  const lastScene = last?.kind === 'browser' ? last : undefined
  const view = scene.view ?? lastScene?.view
  const site = scene.site ?? lastScene?.site
  /** The picture's height for its width, once it has loaded. */
  const [shape, setShape] = useState(0.625)
  const at = view?.at
  const running = isRunning(tool)
  const under = scene.view && lastScene?.view ? lastScene.view.image : undefined
  return (
    <>
      <div className="scene-address">
        <GlobeIcon width={12} height={12} />
        <span>{site ?? 'New page'}</span>
        {running && <i />}
      </div>
      <div className="scene-page">
        {view ? (
          <div
            className="scene-camera"
            style={{ '--shape': shape, '--at-y': at?.y ?? 0 } as React.CSSProperties}
          >
            {under && <img src={imageUrl(chatId, under, window.api.remote)} alt="" />}
            <img
              key={view.image}
              className="new"
              src={imageUrl(chatId, view.image, window.api.remote)}
              alt=""
              onLoad={(e) => setShape(e.currentTarget.naturalHeight / e.currentTarget.naturalWidth)}
            />
            {at && (
              <span
                className="scene-pointer"
                style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}
              >
                {scene.act === 'press' && <i key={tool.id} />}
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                  <path d="M3 2l5.2 15 2.3-6.2L17 8.6z" />
                </svg>
              </span>
            )}
          </div>
        ) : (
          <div className="art">
            <GlobeIcon width={40} height={40} />
          </div>
        )}
        {running && scene.act === 'read' && <span className="scene-scan" />}
        {scene.words && (
          <span className="scene-keys" key={tool.id}>
            {scene.words}
          </span>
        )}
      </div>
    </>
  )
}

/** A timer as a ring that empties as its time runs out; `left` from 1 to 0. */
export function TimerDial({ left, label }: { left: number; label?: string }): React.JSX.Element {
  return (
    <span className={`timer-dial${label ? '' : ' small'}`}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="16" pathLength="100" />
        <circle
          cx="18"
          cy="18"
          r="16"
          pathLength="100"
          strokeDasharray={`${Math.max(0, Math.min(1, left)) * 100} 100`}
        />
      </svg>
      {label && <b>{label}</b>}
    </span>
  )
}

function VoiceBars(): React.JSX.Element {
  return (
    <span className="voice-bars" aria-hidden="true">
      {[5, 9, 14, 8, 16, 11, 6, 12, 7].map((height, index) => (
        <i key={index} style={{ height: height * 2, animationDelay: `${index * -130}ms` }} />
      ))}
    </span>
  )
}
