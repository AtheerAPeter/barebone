import type { Token, Tokens } from 'marked'

/**
 * HTML an agent shows in its reply: a fenced code block named "preview", drawn
 * in the chat instead of shown as code (renderer components/HtmlPreview.tsx).
 */

/** The scheme the window loads the page a preview is drawn in with (see main/chat-html.ts). */
export const PREVIEW_SCHEME = 'chat-preview'

/** Where the remote link's server serves that page (main/remote/server.ts). */
export const REMOTE_PREVIEW = '/preview'

export const previewUrl = (remote = false): string =>
  remote ? REMOTE_PREVIEW : `${PREVIEW_SCHEME}://page/`

/** What the window sends the page of a preview. */
export type ToPreview =
  /** The HTML so far, all of it each time, and whether that is the whole of it. */
  | { html: string; done: boolean }
  /** The app's colors and fonts now, as CSS declarations. */
  | { theme: string }

/** What the page of a preview sends back. */
export type FromPreview =
  | { preview: 'ready' }
  | { preview: 'height'; height: number }
  | { preview: 'link'; url: string }
  | { preview: 'escape' }
  /** A finger is on it, which has no hover. */
  | { preview: 'touch' }

/** The title of a preview ("" for none), or undefined for any other piece of Markdown. */
export function previewTitle(token: Token): string | undefined {
  if (token.type !== 'code') return undefined
  const named = /^preview(?:\s+(.*))?$/.exec((token as Tokens.Code).lang ?? '')
  return named ? (named[1] ?? '') : undefined
}
