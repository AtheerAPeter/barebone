import type { ChatItem, ToolChange } from './types'

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>

export const isRunning = (tool: ToolItem): boolean =>
  tool.status === 'pending' || tool.status === 'in_progress'

/**
 * The output's text. Cline answers batched tools (run_commands, read_files,
 * search_codebase) with a JSON list of {query, result}, and Codex wraps what an
 * MCP tool gave back in {result: {content}}; those become their text.
 */
function outputResults(output: string): string[] {
  // Fast path: only JSON that starts as one of the two needs parsing.
  if (output[0] !== '[' && !/^\{\s*"result"/.test(output)) return [output]
  try {
    const parsed: unknown = JSON.parse(output)
    if (Array.isArray(parsed)) {
      if (parsed.length > 0 && parsed.every((entry) => typeof entry?.result === 'string'))
        return parsed.map((entry: { result: string }) => entry.result.replace(/\s+$/, ''))
      return [output]
    }
    const { result, error } = parsed as { result?: { content?: unknown }; error?: unknown }
    if (Array.isArray(result?.content)) {
      const texts = result.content.flatMap((part: { text?: unknown }) =>
        typeof part?.text === 'string' ? [part.text] : []
      )
      return typeof error === 'string' ? [...texts, error] : texts
    }
  } catch {
    // Plain text output.
  }
  return [output]
}

/** The call's output as lines, or none. */
export function outputLines(tool: ToolItem): string[] {
  const output = tool.output?.replace(/\s+$/, '')
  return output ? outputResults(output).join('\n').split('\n') : []
}

/** Diff lines get red and green rows. */
export function lineClass(line: string): string | undefined {
  if (line.startsWith('--- ')) return 'diff-file'
  if (line.startsWith('+ ')) return 'diff-add'
  if (line.startsWith('- ')) return 'diff-del'
  return undefined
}

/**
 * Output as it was printed. Claude Code fences it as markdown (```) and puts
 * "Exit code 1" first, which the terminal's end says.
 */
export function printedLines(lines: string[]): string[] {
  let from = 0
  let to = lines.length
  if (/^```\w*$/.test(lines[from]?.trim() ?? '')) from++
  if (to > from && lines[to - 1].trim() === '```') to--
  if (/^exit code \d+$/i.test(lines[from]?.trim() ?? '')) from++
  return lines.slice(from, to)
}

/** A file one edit changed, with its diff's lines and how many were added and removed. */
export interface FileDiff extends ToolChange {
  lines: string[]
}

/** The files a call changed, from its diffs: "--- path", then "+ " and "- " lines. */
export function fileDiffs(tool: ToolItem): FileDiff[] {
  const files: FileDiff[] = []
  for (const line of outputLines(tool)) {
    const kind = lineClass(line)
    if (kind === 'diff-file') {
      files.push({ path: line.slice(4).trim(), added: 0, removed: 0, lines: [] })
      continue
    }
    const file = files.at(-1)
    if (!file) continue
    file.lines.push(line)
    if (kind === 'diff-add') file.added++
    else if (kind === 'diff-del') file.removed++
  }
  return files
}
