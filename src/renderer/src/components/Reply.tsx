import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { colorCodeBlocks, renderMarkdown } from '../lib/markdown'
import { replyParts } from '../lib/reply-parts'
import { ReplyStream } from '../lib/reply-stream'
import { HtmlPreview } from './HtmlPreview'

/** What the agent says, with the HTML in it drawn where it stands. */
export function Reply({
  id,
  text,
  live,
  fresh
}: {
  id: string
  text: string
  /** The agent may still be writing it. */
  live: boolean
  /** It came while the chat was open: it is written in rather than just there. */
  fresh: boolean
}): React.JSX.Element {
  const parts = useMemo(() => replyParts(text, live), [text, live])
  const [flows] = useState(
    () => fresh && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  return (
    <>
      {parts.map((part, index) => {
        if (part.kind === 'preview') {
          return <HtmlPreview key={index} title={part.title} html={part.html} done={part.done} />
        }
        return flows ? (
          <Flowing
            key={index}
            id={`${id}:${index}`}
            text={part.text}
            live={live && index === parts.length - 1}
          />
        ) : (
          <Said key={index} text={part.text} />
        )
      })}
    </>
  )
}

/** Markdown that is there as a whole. */
function Said({ text }: { text: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdown(text), [text])
  useLayoutEffect(() => {
    if (ref.current) colorCodeBlocks(ref.current)
  }, [html])
  return <div ref={ref} className="say markdown" dangerouslySetInnerHTML={{ __html: html }} />
}

/** Markdown written in as it arrives (lib/reply-stream.ts), which looks after what is in the element. */
function Flowing({
  id,
  text,
  live
}: {
  id: string
  text: string
  live: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const stream = useRef<ReplyStream>(undefined)
  useLayoutEffect(() => {
    const el = ref.current!
    const made = new ReplyStream(el, id)
    stream.current = made
    return () => {
      made.stop()
      el.replaceChildren()
    }
  }, [id])
  useLayoutEffect(() => stream.current?.update(text, live), [id, text, live])
  return <div ref={ref} className="say markdown" />
}
