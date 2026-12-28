import { measure, useArms, type ArmKind, type Held } from '../lib/arms'

/** The curves where the bridge leaves the chat and the browser. */
const FILLET = 10

function openTab(rail: HTMLElement): Held | undefined {
  const tab = rail.querySelector<HTMLElement>('.rail-tab.active')
  return tab ? measure(rail, tab, tab.dataset.tab!, tab.parentElement) : undefined
}

/** Two arms, from the chat on the left and the browser on the right, which meet behind the tab. */
function outline({ middle, half }: Held, out: number, width: number): string {
  const length = (width / 2) * out
  if (length < 1) return ''
  const fillet = Math.min(FILLET, length / 2)
  const top = middle - half
  const bottom = middle + half
  // Met, they are one shape, so no seam shows between them.
  if (out === 1) {
    return (
      `M-1 ${top - fillet}H0Q0 ${top} ${fillet} ${top}H${width - fillet}` +
      `Q${width} ${top} ${width} ${top - fillet}H${width + 1}V${bottom + fillet}H${width}` +
      `Q${width} ${bottom} ${width - fillet} ${bottom}H${fillet}Q0 ${bottom} 0 ${bottom + fillet}H-1z`
    )
  }
  // Round at the end on the way, flatter as the two come close.
  const round = (length - fillet) * Math.min(1, (1 - out) * 2)
  /** One arm, from an edge (`x`) inwards (`dir`); it starts a pixel under the edge, so no line shows. */
  const arm = (x: number, dir: 1 | -1): string => {
    const neck = x + dir * fillet
    const end = x + dir * (length - round)
    return (
      `M${x - dir} ${top - fillet}H${x}Q${x} ${top} ${neck} ${top}H${end}` +
      `A${round} ${half} 0 0 ${dir === 1 ? 1 : 0} ${end} ${bottom}` +
      `H${neck}Q${x} ${bottom} ${x} ${bottom + fillet}H${x - dir}z`
    )
  }
  return arm(0, 1) + arm(width, -1)
}

const BRIDGE: ArmKind = { open: openTab, outline }

/**
 * What joins the chat and the browser beside it: both reach over the gap
 * between them to the open tab, as the chat reaches for its row in the
 * sidebar (Reach.tsx). Drawn under the tabs.
 */
export function Bridge(): React.JSX.Element {
  const path = useArms(BRIDGE)
  return (
    <svg className="reach" aria-hidden="true">
      <path ref={path} />
    </svg>
  )
}
