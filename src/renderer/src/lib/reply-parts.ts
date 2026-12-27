import { marked } from 'marked'
import { previewTitle } from '../../../shared/chat-html'

/** A piece of a reply: Markdown, or HTML to draw (shared/chat-html.ts). */
export type ReplyPart =
  | { kind: 'markdown'; text: string }
  | { kind: 'preview'; title: string; html: string; done: boolean }

/** Told apart before anything is parsed, as most replies have none. */
const HAS_PREVIEW = /^ {0,3}(`{3,}|~{3,})[ \t]*preview\b/m
/** Closed by a fence like the one it opened with: a shorter one is part of the HTML. */
const CLOSED = /^ {0,3}(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n(?:[\s\S]*\n)? {0,3}\1[`~]*\s*$/

/** A reply in the order it reads; `live` while the agent may still be writing it. */
export function replyParts(text: string, live: boolean): ReplyPart[] {
  if (!HAS_PREVIEW.test(text)) return [{ kind: 'markdown', text }]
  const parts: ReplyPart[] = []
  let markdown = ''
  const flush = (): void => {
    if (markdown.trim()) parts.push({ kind: 'markdown', text: markdown })
    markdown = ''
  }
  for (const token of marked.lexer(text)) {
    const title = previewTitle(token)
    if (title === undefined || !('text' in token)) {
      markdown += token.raw
      continue
    }
    flush()
    const done = !live || CLOSED.test(token.raw)
    const html: string = token.text
    // Whole lines only while it is written: the last one may turn out to be the closing fence.
    const written = done ? html : html.slice(0, Math.max(0, html.lastIndexOf('\n')))
    parts.push({ kind: 'preview', title, html: written, done })
  }
  flush()
  return parts
}
