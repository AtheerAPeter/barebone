import { SelectedIcon } from '../icons'
import { ModelTile } from './ModelLogo'
import type { ModelRow } from './catalog'

/** Models under one heading; a section without a title shows its rows alone. */
export interface ModelSection {
  key: string
  title?: string
  rows: ModelRow[]
}

interface ModelListProps {
  sections: ModelSection[]
  /** Index of the highlighted row, counted across every section. */
  active: number
  emptyText: string
  listRef: React.RefObject<HTMLDivElement | null>
  isCurrent: (row: ModelRow) => boolean
  /** Who serves a row's model, for a list of several sources' models: its logo on the tile, and this beside it. */
  noteOf?: (row: ModelRow) => string
  onHover: (index: number) => void
  onChoose: (row: ModelRow) => void
}

export function ModelList({
  sections,
  active,
  emptyText,
  listRef,
  isCurrent,
  noteOf,
  onHover,
  onChoose
}: ModelListProps): React.JSX.Element {
  let index = 0
  return (
    <div className="model-list" role="listbox" aria-label="Models" ref={listRef}>
      {sections.length === 0 && <div className="picker-empty">{emptyText}</div>}
      {sections.map((section) => (
        <div key={section.key} role="group" aria-label={section.title}>
          {section.title && <div className="model-section-title">{section.title}</div>}
          {section.rows.map((row) => {
            const i = index++
            const note = noteOf?.(row)
            return (
              <button
                key={`${row.source.key}:${row.value}`}
                type="button"
                data-index={i}
                role="option"
                aria-selected={isCurrent(row)}
                className={`model-row${i === active ? ' active' : ''}`}
                onMouseEnter={() => onHover(i)}
                onClick={() => onChoose(row)}
              >
                <ModelTile
                  model={{ agent: row.source.agent, value: row.value, name: row.name }}
                  size={20}
                  served={Boolean(noteOf)}
                />
                <span className="model-row-text">
                  <span>{row.name}</span>
                  {row.description && <small>{row.description}</small>}
                </span>
                {note && <span className="model-row-note">{note}</span>}
                {isCurrent(row) && <SelectedIcon width={18} height={18} />}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}
