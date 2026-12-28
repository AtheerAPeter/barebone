import { marked, type Token } from 'marked'
import { colorCodeBlocks, renderMarkdown, toFragment, withInsights } from './markdown'

/**
 * Writes a reply into the page as it arrives. Models send text in bursts; here
 * it flows: a point moves through the text at an even pace, whole words come
 * in at it, and a second point follows, up to which the text is solid. Between
 * the two it fades in, through CSS highlights, which color text without adding
 * elements to it.
 */

/** How long a word takes to become solid, about: the second point's lag, in seconds. */
const FADE = 0.18
/** How far behind what has arrived the text may run, in seconds: while it is written, and after. */
const LAG = 0.45
const LAG_AFTER = 0.15
/** How gently the pace changes, in seconds. */
const EASE = 0.25
/** The slowest it goes while there is something to write, in characters a second. */
const MIN_PACE = 30
/** A word still being written is held back, but not when nothing has come for this long (ms). */
const WORD_WAIT = 180
/** Most of the text that is seen fading at once. */
const MAX_FADING = 240

/** Steps of the fade, one CSS highlight each: ::highlight(fresh-1) is the faintest (styles.css). */
const STEPS = 8
const steps =
  'highlights' in CSS
    ? Array.from({ length: STEPS }, (_, i) => {
        const highlight = new Highlight()
        CSS.highlights.set(`fresh-${i + 1}`, highlight)
        return highlight
      })
    : []

/**
 * How far each reply got, by its ID: it is moved in the page when the agent
 * goes on to a tool call, and goes on from there.
 */
const reached = new Map<string, { head: number; solid: number }>()

/** A reply's blocks as far as it is written, without what would flash by. */
function lexUnfinished(source: string): Token[] {
  const { text, fence } = tidy(source)
  const tokens: Token[] = marked.lexer(text, { gfm: true })
  if (fence) return tokens
  // Only the last block can still get the other half of a mark.
  const last = tokens.findLastIndex((token) => token.type !== 'space')
  if (last === -1) return tokens
  const before = tokens.slice(0, last)
  const block = text.slice(before.reduce((length, token) => length + token.raw.length, 0))
  const start = Math.max(
    block.lastIndexOf('\n\n'),
    block.search(/\n\s*(?:[-*+]|\d+[.)])\s[^\n]*$/),
    0
  )
  const closed = block.slice(0, start) + closeMarks(block.slice(start))
  return closed === block ? tokens : [...before, ...marked.lexer(closed, { gfm: true })]
}

/** The text without last lines that are only a mark so far, and whether it ends inside a code block. */
function tidy(source: string): { text: string; fence: boolean } {
  let lines = source.split('\n')
  let fence = false
  for (const line of lines.slice(0, -1)) if (/^\s*(`{3,}|~{3,})/.test(line)) fence = !fence
  const last = lines.at(-1)!
  if (fence) {
    return { text: /^\s*[`~]+$/.test(last) ? lines.slice(0, -1).join('\n') : source, fence }
  }
  // A bullet, number, heading, quote or fence with nothing after it yet.
  if (
    /^\s*(?:[-*+>#=|:~_─]+|\d{1,3}[.)]|[-*+]\s+\[[ xX]?\]?|`{1,2}|(?:`{3,}|~{3,}).*|`★.*|`─.*)\s*$/.test(
      last
    )
  ) {
    lines = lines.slice(0, -1)
  }
  // A table is a paragraph full of bars until its second line is there, whole.
  const end = lines.at(-1) === '' ? lines.length - 1 : lines.length
  let table = end
  while (table > 0 && /^\s*\|/.test(lines[table - 1])) table--
  const ruled = table + 1 < lines.length - 1 && /^[\s:|-]+$/.test(lines[table + 1])
  if (table < end && !ruled) lines = lines.slice(0, table)
  return { text: lines.join('\n'), fence }
}

/** Close what is open at the end of a paragraph, so it is bold or code from its first word. */
function closeMarks(text: string): string {
  const close = (value: string, mark: string): string =>
    value.endsWith(mark) ? value.slice(0, -mark.length) : value.trimEnd() + mark
  const bare = text.replace(/`[^`]+`/g, (code) => '.'.repeat(code.length))
  if (bare.includes('`')) return close(text, '`')
  const link = /!?\[([^[\]]*)(?:\](?:\([^)]*)?)?$/.exec(bare)
  if (link) {
    const label = text.slice(link.index).replace(/^!?\[/, '').slice(0, link[1].length)
    return closeMarks(text.slice(0, link.index) + (link[0].startsWith('!') ? '' : label))
  }
  if ((bare.match(/\*\*/g)?.length ?? 0) % 2) return close(text, '**')
  const single = bare.replace(/\*\*/g, '..').replace(/^\s*\*\s/gm, '...')
  if ((single.match(/\*(?=\S)|(?<=\S)\*/g)?.length ?? 0) % 2) return close(text, '*')
  return text
}

export class ReplyStream {
  private text = ''
  private live = true
  private updated = 0
  private head: number
  private solid: number
  private pace = 0
  private frame = 0
  private last = 0
  /** How much of the text is in the page to stay, and how many nodes that is. */
  private kept = 0
  private keptNodes = 0
  private shown = -1
  private ranges: { step: Highlight; range: Range }[] = []

  constructor(
    private readonly el: HTMLElement,
    private readonly id: string
  ) {
    const at = reached.get(id)
    this.head = at?.head ?? 0
    this.solid = at?.solid ?? 0
  }

  update(source: string, live: boolean): void {
    const text = withInsights(source.replace(/\r\n?/g, '\n'))
    if (text === this.text && live === this.live) return
    // Not a continuation: start its page over, as far as it got.
    if (!text.startsWith(this.text.slice(0, this.kept))) {
      this.kept = this.keptNodes = 0
      this.el.replaceChildren()
    }
    this.text = text
    this.live = live
    this.updated = performance.now()
    this.shown = -1
    this.head = Math.min(this.head, text.length)
    this.solid = Math.min(this.solid, this.head)
    // Nobody sees it flow, and no frames come: it is all there when they look.
    if (document.hidden) {
      this.stop()
      this.head = this.solid = text.length
      reached.set(this.id, { head: this.head, solid: this.solid })
      if (live) this.paint(this.updated)
      else this.finish()
      return
    }
    if (this.frame) return
    // What it had reached is there at once, not a frame later.
    if (this.head > 0) this.paint(this.updated)
    this.last = this.updated
    this.frame = requestAnimationFrame(this.step)
    this.markWriting(true)
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.markWriting(false)
    this.clearFade()
  }

  private readonly step = (now: number): void => {
    // A window that was hidden goes on from where it was, not with a leap.
    const time = Math.min(Math.max(now - this.last, 0), 64) / 1000
    this.last = now
    const left = this.text.length - this.head
    const wanted = left > 0 ? Math.max(MIN_PACE, left / (this.live ? LAG : LAG_AFTER)) : 0
    this.pace += (wanted - this.pace) * (1 - Math.exp(-time / EASE))
    this.head = Math.min(
      this.text.length,
      this.head + Math.max(this.pace, left > 0 ? MIN_PACE : 0) * time
    )
    this.solid += (this.head - this.solid) * (1 - Math.exp(-time / FADE))
    if (this.head - this.solid < 0.5) this.solid = this.head
    reached.set(this.id, { head: this.head, solid: this.solid })

    const waiting = this.paint(now)
    this.fade()
    if (this.head < this.text.length || this.solid < this.head || waiting) {
      this.frame = requestAnimationFrame(this.step)
      return
    }
    this.frame = 0
    if (!this.live) this.finish()
    // Once this frame is laid out, with the whole text in it.
    requestAnimationFrame(() => {
      if (!this.frame) this.markWriting(false)
    })
  }

  /** What is being written is laid out also out of sight, as it still grows (styles.css). */
  private markWriting(writing: boolean): void {
    for (const part of ['.block', '.turn']) {
      this.el.closest(part)?.toggleAttribute('data-writing', writing)
    }
  }

  /** Put the text in the page as far as it goes now; true while a last word is held back. */
  private paint(now: number): boolean {
    const complete = this.head >= this.text.length
    let end = Math.floor(this.head)
    let waiting = false
    if (!complete || (this.live && now - this.updated < WORD_WAIT)) {
      // Whole words: one that grows letter by letter would jump to the next line halfway.
      const space = Math.max(
        this.text.lastIndexOf(' ', end - 1),
        this.text.lastIndexOf('\n', end - 1)
      )
      waiting = complete && space + 1 < end
      if (end - space < 48) end = space + 1
    }
    if (end === this.shown) return waiting
    this.shown = end
    const source = this.text.slice(this.kept, end)
    const tokens =
      this.live || !complete ? lexUnfinished(source) : marked.lexer(source, { gfm: true })
    while (this.el.childNodes.length > this.keptNodes) this.el.lastChild!.remove()
    const final = tokens.findLastIndex((token) => token.type !== 'space')
    const wasKept = this.keptNodes
    tokens.forEach((token, index) => {
      if (index <= final) this.el.append(this.render(token))
      // Only the last block can still change: the ones before it stay as they are.
      if (index < final) {
        this.kept += token.raw.length
        this.keptNodes = this.el.childNodes.length
      }
    })
    // Code is colored once its block is whole.
    for (let i = wasKept; i < this.keptNodes; i++) {
      const child = this.el.childNodes[i]
      if (child instanceof HTMLElement) colorCodeBlocks(child)
    }
    return waiting
  }

  private render(token: Token): DocumentFragment {
    return toFragment(marked.parser([token]))
  }

  /** Color the text after the solid part by how new it is. */
  private fade(): void {
    this.clearFade()
    const length = Math.min(this.head - this.solid, MAX_FADING)
    if (length <= 0 || steps.length === 0) return
    /** Characters from the end of what is shown to the point the text comes in at. */
    let behind = this.head - this.shown
    const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT)
    for (let node = walker.lastChild(); node && behind < length; node = walker.previousNode()) {
      const size = node.textContent!.length
      if (node.parentElement?.closest('.code-copy')) continue
      for (let step = 0; step < STEPS; step++) {
        const from = Math.max(0, Math.ceil(size - ((step + 1) / STEPS) * length + behind))
        const to = Math.min(size, Math.ceil(size - (step / STEPS) * length + behind))
        if (from >= to) continue
        const range = new Range()
        range.setStart(node, from)
        range.setEnd(node, to)
        steps[step].add(range)
        this.ranges.push({ step: steps[step], range })
      }
      behind += size
    }
  }

  private clearFade(): void {
    for (const { step, range } of this.ranges) step.delete(range)
    this.ranges = []
  }

  /** All there: what only reads right as a whole (link definitions, HTML over several blocks) is set again. */
  private finish(): void {
    this.shown = -1
    this.paint(performance.now())
    if (/^ {0,3}(?:\[[^\]]+\]:|<\w)/m.test(this.text)) this.el.innerHTML = renderMarkdown(this.text)
    colorCodeBlocks(this.el)
  }
}
