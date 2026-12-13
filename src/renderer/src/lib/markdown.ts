import { marked } from 'marked'
import DOMPurify from 'dompurify'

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

export function renderMarkdown(source: string): string {
  const cached = htmlCache.get(source)
  if (cached !== undefined) {
    htmlCache.delete(source)
    htmlCache.set(source, cached)
    return cached
  }
  const html = marked.parse(source, { async: false, gfm: true, breaks: false })
  const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })
  // Each paragraph, list, quote and table reads in its own language's direction:
  // Arabic right to left, English left to right. Only the outermost blocks get
  // dir="auto", since an auto element skips children that have a dir of their
  // own; a list item or a quote's paragraph takes its block's direction. Code stays LTR.
  for (const block of fragment.children) {
    if (block.tagName !== 'PRE') block.setAttribute('dir', 'auto')
  }
  scratchRoot ??= document.createElement('div')
  scratchRoot.replaceChildren(fragment)
  const output = scratchRoot.innerHTML
  scratchRoot.replaceChildren()
  rememberHtml(source, output)
  return output
}
