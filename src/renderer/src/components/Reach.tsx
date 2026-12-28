import { measure, useArms, type ArmKind, type Held } from '../lib/arms'

/** The chat's rounded corners (--main-radius in styles.css), which the arm leaves clear. */
const CORNER = 28
/** The curve where the arm leaves the chat. */
const FILLET = 16

/** The open chat's or view's row in the sidebar. */
function openRow(nav: HTMLElement): Held | undefined {
  const rows = [
    // While a keyboard switch goes over the chats from another view, the highlighted chat.
    ...nav.querySelectorAll<HTMLElement>('.chat-row.selected'),
    ...nav.querySelectorAll<HTMLElement>('.side-nav-row.on')
  ]
  // In a closed folder, or under a closed lead, there is nothing to see to hold.
  const row = rows.find((el) => !el.closest('.collapse:not(.open)'))
  if (!row) return undefined
  const id = row.dataset.chat ?? row.dataset.bot ?? row.innerText
  return measure(nav, row, id, row.closest('.sidebar-scroll'))
}

/** An arm's outline: from the chat's edge along its top to the row, around its end, and back below. */
function outline(row: Held, out: number, width: number, height: number): string {
  const length = (width - row.left) * out
  if (length < 1) return ''
  // Short, as it comes out or goes in, it is slim too.
  const grown = Math.min(1, length / 48)
  const half = row.half * grown
  const fillet = FILLET * grown
  // It leaves the chat beside its row, but clear of the chat's round corners.
  const clear = CORNER + half + fillet
  const from = Math.max(clear, Math.min(height - clear, row.middle))
  const to = row.middle
  const tip = width - length + half
  const neck = Math.max(tip, width - fillet)
  const mid = (tip + neck) / 2
  // A pixel under the chat, so no line shows between the two.
  const under = width + 1
  return (
    `M${under} ${from - half - fillet}H${width}` +
    `Q${width} ${from - half} ${neck} ${from - half}` +
    `C${mid} ${from - half} ${mid} ${to - half} ${tip} ${to - half}` +
    `A${half} ${half} 0 0 0 ${tip} ${to + half}` +
    `C${mid} ${to + half} ${mid} ${from + half} ${neck} ${from + half}` +
    `Q${width} ${from + half} ${width} ${from + half + fillet}H${under}z`
  )
}

const REACH: ArmKind = { open: openRow, outline }

/**
 * The arm the chat reaches over the sidebar with to hold the open row, in the
 * chat's own color, so the two read as one shape. When another row is opened
 * it goes back into the chat and comes out there, never across the list. It
 * stays on its row as the list moves, and lets go of one scrolled away. Drawn
 * under the sidebar's rows, and only while it moves.
 */
export function Reach(): React.JSX.Element {
  const path = useArms(REACH)
  return (
    <svg className="reach" aria-hidden="true">
      <path ref={path} />
    </svg>
  )
}
