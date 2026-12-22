import { CheckIcon } from '../icons'
import { AgentLogo } from './AgentLogo'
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
  /** Where a row's model comes from, for a list of several sources' models: its logo, and this beside it. */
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
                {noteOf && <AgentLogo agent={row.source.agent} size={22} />}
                <span className="model-row-text">
                  <span>{row.name}</span>
                  {row.description && <small>{row.description}</small>}
                </span>
                {note && <span className="model-row-note">{note}</span>}
                {isCurrent(row) && <CheckIcon width={16} height={16} />}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}
