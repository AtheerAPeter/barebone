import { memo, useEffect, useMemo, useState } from 'react'
import type { ChatItem } from '../../../shared/types'
import { renderMarkdown } from '../lib/markdown'
import {
  isRunning,
  lineClass,
  notable,
  outputLines,
  plainSummary,
  plainWords,
  sceneOf,
  workOf,
  type ToolItem
} from '../lib/tool-scenes'
import { CallIcon, WorkMark } from './CallIcon'
import { Collapse } from './Collapse'
import { Thumbnails } from './Thumbnails'
import { ToolScene } from './ToolScene'
import { ChevronIcon, StopIcon } from './icons'

/** Marks of the kinds of work shown in front of a run's line, at most. */
const MAX_MARKS = 4

/** Output lines shown under an open call before the rest folds away. */
const OUTPUT_PREVIEW = 12

/** The last call before `index` with a picture of its own of the page or phone the call is on. */
function pictureBefore(tools: ToolItem[], index: number): ToolItem | undefined {
  const { kind } = sceneOf(tools[index])
  return tools.slice(0, index).findLast((tool) => {
    const scene = sceneOf(tool)
    if (scene.kind !== kind) return false
    return scene.kind === 'browser' ? scene.view : scene.kind === 'device' && scene.image
  })
}

/**
 * A finished run of tool calls as one quiet line, the marks of what it did: the
 * stage showed it as it happened. It opens to a line per call, and a call's
 * line to its picture. A single call is its own line straight away.
 */
export const ToolRun = memo(function ToolRun({
  tools,
  chatId
}: {
  tools: ToolItem[]
  chatId: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  // Pictures a call made or was given stay in sight; the page's and the phone's open with their call.
  const images = tools.flatMap((tool) =>
    ['browser', 'device'].includes(sceneOf(tool).kind) ? [] : (tool.images ?? [])
  )
  const active = tools.findLast(isRunning)
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      {tools.length === 1 ? (
        <CallLine tools={tools} index={0} chatId={chatId} />
      ) : (
        <>
          <button className="act-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span className="work-marks">
              {[...new Set(notable(tools).map(workOf))].slice(0, MAX_MARKS).map((work) => (
                <WorkMark key={work} work={work} />
              ))}
            </span>
            <span className={`act-lead${active ? ' shimmer' : ''}`}>
              {active ? plainWords(active, true) : plainSummary(notable(tools))}
            </span>
            <ChevronIcon width={10} height={10} className="chevron" />
          </button>
          <Collapse open={open} className="call-lines">
            <CallLines tools={tools} chatId={chatId} />
          </Collapse>
        </>
      )}
      {images.length > 0 && <Thumbnails chatId={chatId} files={images} />}
    </div>
  )
})

function CallLines({ tools, chatId }: { tools: ToolItem[]; chatId: string }): React.JSX.Element {
  return (
    <>
      {tools.map((tool, index) => (
        <CallLine key={tool.id} tools={tools} index={index} chatId={chatId} />
      ))}
    </>
  )
}

/** One call of a run, in words; a click opens its picture under it, with what it gave back. */
function CallLine({
  tools,
  index,
  chatId
}: {
  tools: ToolItem[]
  index: number
  chatId: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const tool = tools[index]
  const running = isRunning(tool)
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button className="act-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <CallIcon tool={tool} />
        <span className={`act-lead${running ? ' shimmer' : ''}`}>{plainWords(tool, running)}</span>
        {tool.status === 'failed' && <span className="scene-end failed">Didn’t work</span>}
        {tool.status === 'interrupted' && <span className="scene-end">Stopped</span>}
        <ChevronIcon width={10} height={10} className="chevron" />
      </button>
      <Collapse open={open} className="call-open">
        <ToolScene tool={tool} before={pictureBefore(tools, index)} chatId={chatId} />
        <CallDetails tool={tool} chatId={chatId} />
      </Collapse>
    </div>
  )
}

/** What an opened call was really given and gave back, for whoever wants to read it. */
function CallDetails({
  tool,
  chatId
}: {
  tool: ToolItem
  chatId: string
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const scene = sceneOf(tool)
  const files =
    scene.kind === 'browser' && scene.view
      ? [...new Set([...(tool.images ?? []), scene.view.image])]
      : (tool.images ?? [])
  const lines = [...(scene.kind === 'task' ? [`$ ${scene.command}`] : []), ...outputLines(tool)]
  const hidden = lines.length - OUTPUT_PREVIEW
  // Only an edit's output is a diff; a "- " in other output is a list item.
  const diffClass = (line: string): string | undefined =>
    tool.toolKind === 'edit' ? lineClass(line) : undefined
  return (
    <>
      {files.length > 0 && <Thumbnails chatId={chatId} files={files} />}
      {lines.length > 0 && (
        <>
          <button className="details-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide details' : 'Show details'}
          </button>
          <Collapse open={open} className="step-output">
            {(all ? lines : lines.slice(0, OUTPUT_PREVIEW)).map((line, index) => (
              <div key={index} className={diffClass(line)}>
                {line || ' '}
              </div>
            ))}
            {hidden > 0 && (
              <button className="step-more" onClick={() => setAll((a) => !a)}>
                {all ? 'Show less' : `Show ${hidden} more line${hidden === 1 ? '' : 's'}`}
              </button>
            )}
          </Collapse>
        </>
      )}
    </>
  )
}

/** A subagent's type and task, from its line's title: "Explore: what it does". */
function agentTitle(item: ToolItem): { type: string; what: string } {
  const split = item.title.indexOf(': ')
  return split > 0
    ? { type: item.title.slice(0, split), what: item.title.slice(split + 2) }
    : { type: '', what: item.title }
}

/**
 * A subagent as one line: what it works on and how many steps it took. Its
 * calls and its report open underneath on click.
 */
export const AgentRow = memo(function AgentRow({
  item,
  steps,
  chatId
}: {
  item: ToolItem
  steps: ToolItem[]
  chatId: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const running = isRunning(item)
  const { what } = agentTitle(item)
  // Its markdown is read only once the report is opened.
  const report = useMemo(
    () => (open && item.status === 'completed' && item.output ? renderMarkdown(item.output) : ''),
    [open, item.status, item.output]
  )
  const opens = steps.length > 0 || (Boolean(item.output) && !running)
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <div className="act-row">
        <button
          className="act-line"
          disabled={!opens}
          aria-expanded={opens ? open : undefined}
          onClick={() => setOpen((o) => !o)}
        >
          <WorkMark work="message" />
          <span className={`act-lead${running ? ' shimmer' : ''}`}>
            {running ? 'A helper is working on' : 'A helper did'}
          </span>
          <span className="act-detail agent-task">{what}</span>
          {steps.length > 0 && (
            <span className="call-result">
              {steps.length} {steps.length === 1 ? 'step' : 'steps'}
            </span>
          )}
          {item.status === 'interrupted' && <span className="call-result">interrupted</span>}
          {opens && <ChevronIcon width={10} height={10} className="chevron" />}
        </button>
        {/* Claude Code's subagents stop on their own; the chat's turn goes on. */}
        {running && item.cancellable && (
          <button
            type="button"
            className="label-btn danger"
            title="Stop this helper; the chat goes on"
            onClick={() => void window.api.stopSubagent(chatId, item.id)}
          >
            <StopIcon width={11} height={11} />
            Stop
          </button>
        )}
      </div>
      <Collapse open={open} className="call-lines">
        <CallLines tools={steps} chatId={chatId} />
        {report ? (
          <div className="markdown agent-report" dangerouslySetInnerHTML={{ __html: report }} />
        ) : (
          !running && item.output && <div className="agent-report">{item.output}</div>
        )}
      </Collapse>
    </div>
  )
})

/** Subagents shown side by side on the stage at most; the others are in the chat above. */
const MAX_LANES = 4
/** How long the last call stays on the stage once the agent writes: it often goes on to another. */
const STAGE_REST_MS = 2500

/**
 * What the agent is doing right now, at the end of the chat while it works: its
 * latest call, drawn as it happens. While subagents work, each has a smaller
 * stage of its own. One place for the whole turn, so the chat does not jump
 * from call to call.
 */
export function LiveStage({
  items,
  chatId
}: {
  /** The current turn's. */
  items: ChatItem[]
  chatId: string
}): React.JSX.Element {
  const lanes = useMemo(() => {
    const tools = items.filter((item) => item.kind === 'tool')
    const agents = tools.filter((tool) => tool.toolKind === 'agent' && isRunning(tool))
    if (agents.length > 0) {
      return agents.slice(-MAX_LANES).flatMap((agent) => {
        const steps = tools.filter((tool) => tool.parentId === agent.id)
        return steps.length > 0
          ? [{ id: agent.id, title: agentTitle(agent).what as string | undefined, tools: steps }]
          : []
      })
    }
    const own = tools.filter((tool) => !tool.parentId && tool.toolKind !== 'agent')
    return own.length > 0 ? [{ id: 'own', title: undefined, tools: own }] : []
  }, [items])

  // The agent writes and no call runs: it may be answering, so the stage makes room.
  const writing =
    items.at(-1)?.kind === 'text' && !items.some((item) => item.kind === 'tool' && isRunning(item))
  const [rested, setRested] = useState(false)
  if (!writing && rested) setRested(false)
  useEffect(() => {
    if (!writing) return
    const timer = setTimeout(() => setRested(true), STAGE_REST_MS)
    return () => clearTimeout(timer)
  }, [writing])

  return (
    <Collapse open={lanes.length > 0 && !rested}>
      <div className={`stage${lanes.length > 1 ? ' lanes' : ''}`}>
        {lanes.map(({ id, title, tools }) => {
          // Of calls made side by side, one still going.
          const running = tools.findLastIndex(isRunning)
          const index = running >= 0 ? running : tools.length - 1
          return (
            <ToolScene
              key={id}
              tool={tools[index]}
              before={pictureBefore(tools, index)}
              chatId={chatId}
              title={title}
              live
            />
          )
        })}
      </div>
    </Collapse>
  )
}
