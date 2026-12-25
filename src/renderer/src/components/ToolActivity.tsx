import { memo, useEffect, useMemo, useState } from 'react'
import {
  callKind,
  callVerb,
  callWords,
  category,
  commandText,
  groupCategories,
  groupSummary,
  harnessTool,
  isWebSearch,
  looksAround,
  toolKindAndTarget,
  type Category
} from '../../../shared/tool-calls'
import { renderMarkdown } from '../lib/markdown'
import {
  fileDiffs,
  isRunning,
  lineClass,
  outputLines,
  printedLines,
  type ToolItem
} from '../../../shared/tool-output'
import { useWholeTool } from '../lib/whole-tool'
import { Collapse } from './Collapse'
import { Thumbnails } from './Thumbnails'
import {
  BookIcon,
  ChatIcon,
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  FolderIcon,
  GlobeIcon,
  PencilIcon,
  PhoneIcon,
  SearchIcon,
  StopIcon,
  TerminalIcon,
  WrenchIcon
} from './icons'

/** Output lines shown under an open call before the rest folds away. */
const OUTPUT_PREVIEW = 12

export function DiffCount({
  added,
  removed
}: {
  added: number
  removed: number
}): React.JSX.Element {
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
export const ToolGroup = memo(function ToolGroup({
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
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button
        className="act-line tool-line"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {active ? (
          <>
            <CallIcon tool={active} />
            <span className="act-lead shimmer">{callWords(active, true)}</span>
          </>
        ) : (
          <>
            <Icon width={15} height={15} className="call-icon" />
            <span className="act-lead">{groupSummary(tools)}</span>
          </>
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
  const [everOpened, setEverOpened] = useState(false)
  const running = isRunning(item)
  const { output } = useWholeTool(chatId, item, open)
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
      (open || everOpened) && item.status === 'completed' && output
        ? renderMarkdown(output)
        : undefined,
    [open, everOpened, item.status, output]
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
            <span className="call-result">
              {steps.length} {steps.length === 1 ? 'step' : 'steps'}
            </span>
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
          item.status === 'failed' && output && <div className="agent-report">{output}</div>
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
  // Closed until clicked, as in Codex; the turn's edit card has the diffs too.
  const [open, setOpen] = useState(false)
  const whole = useWholeTool(chatId, tool, open)
  const lines = outputLines(whole)
  // Only an edit's output is a diff; a "- " in other output is a list item, not a removed line.
  const diffClass = (line: string): string | undefined =>
    tool.toolKind === 'edit' ? lineClass(line) : undefined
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
  return (
    <div className={`call${nested ? '' : ' alone'}${open ? ' open' : ''}`}>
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
        <CallResult tool={tool} />
        {expandable && <ChevronIcon width={10} height={10} className="chevron" />}
      </button>
      {tool.images && (
        <div className="call-images">
          <Thumbnails chatId={chatId} files={tool.images} />
        </div>
      )}
      {shell ? (
        <Collapse open={open} className="shell-card">
          <ShellCard tool={whole} lines={lines} />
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
function CallResult({ tool }: { tool: ToolItem }): React.JSX.Element | null {
  if (isRunning(tool)) return null
  if (tool.status === 'interrupted') return <span className="call-result">interrupted</span>
  if (tool.toolKind === 'edit') {
    const changes = tool.changes ?? fileDiffs(tool)
    const added = changes.reduce((n, change) => n + change.added, 0)
    const removed = changes.reduce((n, change) => n + change.removed, 0)
    if (added || removed) return <DiffCount added={added} removed={removed} />
  }
  return null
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
  const lines = printedLines(all)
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
