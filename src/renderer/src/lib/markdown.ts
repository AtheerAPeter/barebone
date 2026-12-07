import { marked } from 'marked'
import DOMPurify from 'dompurify'

// Links open in the system browser (the main process denies in-app windows and calls openExternal).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})

export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true, breaks: false })
  const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })
  // Each paragraph, list, quote and table reads in its own language's direction:
  // Arabic right to left, English left to right. Only the outermost blocks get
  // dir="auto", since an auto element skips children that have a dir of their
  // own; a list item or a quote's paragraph takes its block's direction. Code stays LTR.
  for (const block of fragment.children) {
    if (block.tagName !== 'PRE') block.setAttribute('dir', 'auto')
  }
  const root = document.createElement('div')
  root.append(fragment)
  return root.innerHTML
}
