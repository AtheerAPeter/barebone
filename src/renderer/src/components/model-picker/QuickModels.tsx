import { useEffect, useRef } from 'react'
import type { ModelRow } from './catalog'
import { ModelTile } from './ModelLogo'

/** The models the user uses, each a tap away, and the way to all of them. */
export function QuickModels({
  rows,
  isCurrent,
  onChoose,
  onAll
}: {
  rows: ModelRow[]
  isCurrent: (row: ModelRow) => boolean
  onChoose: (row: ModelRow) => void
  onAll: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const current = rows.findIndex(isCurrent)
  useEffect(() => {
    ref.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
  }, [current])
  return (
    <div className="model-quick" ref={ref} data-no-swipe="x">
      {rows.map((row, i) => (
        <button
          key={`${row.source.key}:${row.value}`}
          type="button"
          aria-label={`${row.name}, ${row.servedBy}`}
          title={`${row.name}, ${row.servedBy}`}
          aria-pressed={i === current}
          onClick={() => onChoose(row)}
        >
          <ModelTile
            model={{ agent: row.source.agent, value: row.value, name: row.name }}
            size={26}
          />
        </button>
      ))}
      <button type="button" aria-label="All models" onClick={onAll}>
        <span className="model-tile">All</span>
      </button>
    </div>
  )
}
