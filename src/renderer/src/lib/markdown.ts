import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { colorCode } from './highlight'

// Links open in the system browser (the main process denies in-app windows and calls openExternal).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})

/** Bounded LRU cache for rendered markdown HTML so revisiting chats and re-renders are O(1). */
const MAX_CACHE_ENTRIES = 400
const MAX_CACHE_CHARS = 4_000_000
const htmlCache = new Map<string, string>()
let cachedChars = 0

/** Reused detached container so renderMarkdown never allocates a fresh div per call. */
let scratchRoot: HTMLDivElement | undefined

function rememberHtml(source: string, output: string): void {
  const cost = source.length + output.length
  if (cost > MAX_CACHE_CHARS / 2) return
  if (htmlCache.has(source)) {
    const prev = htmlCache.get(source)!
    cachedChars -= source.length + prev.length
    htmlCache.delete(source)
  }
  htmlCache.set(source, output)
  cachedChars += cost
  while (htmlCache.size > MAX_CACHE_ENTRIES || cachedChars > MAX_CACHE_CHARS) {
    const oldest = htmlCache.entries().next().value
    if (!oldest) break
    htmlCache.delete(oldest[0])
    cachedChars -= oldest[0].length + oldest[1].length
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INSIGHT = /^`(★ .*?) ?─{3,}`\s*$/
const RULE = /^`─{3,}`\s*$/

/**
 * Claude Code's explanatory style sets its insights off with rules drawn in
 * code spans ("`★ Insight ─────`" … "`─────`"). They become quotes here, which
 * are made for that. Line by line, so a text still being written only grows.
 */
export function withInsights(source: string): string {
  if (!source.includes('`★ ')) return source
  let fenced = false
  let inside = false
  return source
    .split('\n')
    .map((line) => {
      if (FENCE.test(line)) fenced = !fenced
      const title = !fenced && !inside && INSIGHT.exec(line)?.[1]
      if (title) {
        inside = true
        return `\n> **${title}**\n>`
      }
      if (!inside) return line
      if (!fenced && RULE.test(line)) {
        inside = false
        return ''
      }
      return `> ${line}`
    })
    .join('\n')
}

/** Rendered Markdown made safe and ready for the page. */
export function toFragment(html: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })
  // Each paragraph, list, quote and table reads in its own language's direction:
  // Arabic right to left, English left to right. Only the outermost blocks get
  // dir="auto", since an auto element skips children that have a dir of their
  // own; a list item or a quote's paragraph takes its block's direction. Code stays LTR.
  for (const block of fragment.children) {
    if (block.tagName !== 'PRE') block.setAttribute('dir', 'auto')
  }
  for (const pre of fragment.querySelectorAll('pre')) {
    const frame = document.createElement('div')
    frame.className = 'code-block'
    const copy = document.createElement('button')
    copy.className = 'code-copy'
    copy.dataset.lang = codeLanguage(pre)
    copy.textContent = 'Copy'
    pre.replaceWith(frame)
    frame.append(pre, copy)
  }
  return fragment
}

const codeLanguage = (pre: Element): string =>
  /\blanguage-(\S+)/.exec(pre.querySelector('code')?.className ?? '')?.[1] ?? ''

/** Color the code blocks in rendered Markdown that have a language and no colors yet. */
export function colorCodeBlocks(root: ParentNode): void {
  for (const pre of root.querySelectorAll('.code-block > pre:not([data-colored])')) {
    const code = pre.querySelector('code')
    const lang = codeLanguage(pre)
    if (!code || !lang) continue
    pre.setAttribute('data-colored', '')
    void colorCode(code, lang)
  }
}

// One listener for every code block, as they are plain HTML and not React's.
document.addEventListener('click', (event) => {
  const copy = event.target instanceof Element && event.target.closest('button.code-copy')
  if (!copy) return
  void navigator.clipboard
    .writeText(copy.parentElement?.querySelector('pre')?.textContent?.trimEnd() ?? '')
    .then(() => {
      copy.textContent = 'Copied'
      setTimeout(() => (copy.textContent = 'Copy'), 1500)
    })
})

export function renderMarkdown(source: string): string {
  const cached = htmlCache.get(source)
  if (cached !== undefined) {
    htmlCache.delete(source)
    htmlCache.set(source, cached)
    return cached
  }
  const html = marked.parse(withInsights(source), { async: false, gfm: true, breaks: false })
  scratchRoot ??= document.createElement('div')
  scratchRoot.replaceChildren(toFragment(html))
  const output = scratchRoot.innerHTML
  scratchRoot.replaceChildren()
  rememberHtml(source, output)
  return output
}
