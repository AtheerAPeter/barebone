import { Fragment, useEffect, useRef, useState } from 'react'
import type { FolderSuggestions, Project } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { useOverlay } from '../lib/overlays'
import { useProfile } from '../lib/profile'
import { shortcut, shortcutHeld } from '../lib/platform'
import { menusAsSheets, touchScreen } from '../lib/touch'
import { useSheetSwipe } from '../lib/gestures'
import { ProjectIcon, ProjectStyle } from './ProjectIcon'
import {
  BackIcon,
  CheckIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilIcon,
  SearchIcon,
  TrashIcon
} from './icons'

/** A query that is a folder's path, on the computer Barebone runs on: "/srv/app", "~/projects/". */
const isPath = (query: string): boolean => /^[~/]/.test(query.trim())

/** The folder a path is in: "/srv/app" is in "/srv", "/srv" in "/". */
const parentOf = (path: string): string => path.replace(/\/[^/]+\/?$/, '') || '/'

/** The last part of a path: its folder's name. */
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path

/**
 * A row of the folder list: the folder the path names, to open as a project;
 * the one it is in, to go up to; and the folders in it, to go into or open.
 */
interface FolderRow {
  path: string
  kind: 'open' | 'up' | 'folder'
}

/**
 * Where a new chat starts: pick its project, by search, arrows and Enter, or
 * ⌘1–9 (Ctrl+1–9 off the Mac). The last entry opens a folder as a new project and starts the chat there.
 * Each project's row also sets its icon and color, or removes it.
 *
 * Typing a path (starting with / or ~), or Browse folders through the remote
 * link, lists folders instead: a click goes into one, its Open button opens it
 * as a project. No folder dialog is needed, so it works from a phone too.
 */
export function ProjectPicker({
  projects,
  currentProjectId,
  onPick,
  onClose,
  dropdown = false,
  leaving = false
}: {
  projects: Project[]
  currentProjectId?: string
  onPick: (projectId: string) => void
  onClose: () => void
  dropdown?: boolean
  /** Closed, and sinking away as a phone's sheet (lib/leaving.ts). */
  leaving?: boolean
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  /** The project whose icon and color are being chosen. */
  const [styling, setStyling] = useState<string>()
  /** The folders the typed path could mean, for the query they were listed for. */
  const [suggested, setSuggested] = useState<{ query: string } & FolderSuggestions>()
  const [error, setError] = useState<string>()
  const backdropRef = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const asSheet = !dropdown && menusAsSheets()
  /** A folder opened here is a project in the profile this window shows. */
  const profile = useProfile()
  // The backdrop covers the whole window, so the browser's page always steps
  // aside for the picker, wherever the two meet, and dims with the rest.
  useOverlay(backdropRef, true)
  useSheetSwipe(ref, { enabled: asSheet && !leaving, onDismiss: onClose, scrimRef: backdropRef })

  const pathMode = isPath(query)
  useEffect(() => {
    if (!isPath(query)) return
    let current = true
    window.api.folders(query).then((found) => current && setSuggested({ query, ...found }))
    return () => {
      current = false
    }
  }, [query])
  const listed = pathMode && suggested?.query === query ? suggested : undefined
  const folders: FolderRow[] = listed
    ? [
        ...(listed.folder ? [{ path: listed.folder, kind: 'open' as const }] : []),
        ...(listed.folder && listed.folder !== '/'
          ? [{ path: parentOf(listed.folder), kind: 'up' as const }]
          : []),
        ...listed.folders.map((path) => ({ path, kind: 'folder' as const }))
      ]
    : []

  const q = query.trim().toLowerCase()
  const shown = projects.filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
  )
  // One more entry after the projects: the Mac's folder dialog, or browsing folders through the link.
  const canOpen = !window.api.remote
  const entries = pathMode ? folders.length : shown.length + 1
  const index = Math.min(active, entries - 1)

  /** Open a folder as a project (or its project, if it has one) and start the chat there. */
  async function openFolder(path: string): Promise<void> {
    setError(undefined)
    try {
      onPick((await window.api.addProjectAt(path, profile.id)).id)
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  /** List what is in a folder. */
  function goInto(path: string): void {
    setQuery(path === '/' ? '/' : `${path}/`)
    setActive(0)
    setError(undefined)
  }

  /** Enter: open the folder as a project; going up stays a move. */
  async function choose(i: number): Promise<void> {
    if (pathMode) {
      const row = folders[i]
      if (!row) return openFolder(query)
      return row.kind === 'up' ? goInto(row.path) : openFolder(row.path)
    }
    if (i < 0) return
    if (i < shown.length) return onPick(shown[i].id)
    if (!canOpen) return goInto('~')
    const added = await window.api.addProject(profile.id)
    if (added) onPick(added.id)
  }

  function onKeyDown(e: React.KeyboardEvent): void {
    if (e.defaultPrevented) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (entries === 0) return
      const step = e.key === 'ArrowDown' ? 1 : entries - 1
      setActive((index + step) % entries)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(index)
    } else if (e.key === 'Tab' && pathMode && folders[index]) {
      // Into the folder: what is in it is listed next.
      e.preventDefault()
      goInto(folders[index].path)
    } else if (e.key === 'Escape') {
      // Handled: closing the picker must not also stop the agent.
      e.preventDefault()
      onClose()
    } else if (shortcutHeld(e) && /^[1-9]$/.test(e.key) && Number(e.key) <= shown.length) {
      e.preventDefault()
      choose(Number(e.key) - 1)
    }
  }

  return (
    <div
      ref={backdropRef}
      className={`palette-backdrop${dropdown ? ' project-dropdown' : ''}${leaving ? ' leaving' : ''}`}
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="palette" role="dialog" aria-label="New chat in" ref={ref}>
        {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
        <label className="palette-search">
          <SearchIcon width={15} height={15} />
          <input
            autoFocus={!touchScreen}
            placeholder="New chat in… or a folder's path"
            value={query}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
              setError(undefined)
            }}
            onKeyDown={onKeyDown}
          />
        </label>
        {pathMode ? (
          <div className="palette-list">
            <div className="palette-label">Folders</div>
            {folders.map((row, i) => (
              <div
                key={`${row.kind}:${row.path}`}
                className={`palette-row${i === index ? ' active' : ''}`}
                onMouseMove={() => setActive(i)}
                onClick={() => (row.kind === 'open' ? openFolder(row.path) : goInto(row.path))}
              >
                {row.kind === 'open' ? (
                  <FolderPlusIcon
                    width={28}
                    height={28}
                    strokeWidth={2.2}
                    className="project-icon"
                  />
                ) : row.kind === 'up' ? (
                  <BackIcon width={28} height={28} className="project-icon" />
                ) : (
                  <FolderIcon width={28} height={28} className="project-icon" />
                )}
                <div className="palette-text">
                  <span className="palette-name">
                    {row.kind === 'open'
                      ? 'Open this folder'
                      : row.kind === 'up'
                        ? 'Up'
                        : nameOf(row.path)}
                  </span>
                  {row.kind !== 'folder' && <span className="palette-path">{row.path}</span>}
                </div>
                {row.kind === 'folder' && (
                  <button
                    type="button"
                    className="btn palette-open"
                    title={`Open ${row.path} as a project`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void openFolder(row.path)
                    }}
                  >
                    Open
                  </button>
                )}
              </div>
            ))}
            {error && <div className="msg-error">{error}</div>}
          </div>
        ) : (
          <div className="palette-list">
            <div className="palette-label">Projects</div>
            {shown.map((project, i) => (
              <Fragment key={project.id}>
                <div
                  className={`palette-row${i === index ? ' active' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(i)}
                >
                  <ProjectIcon project={project} size={28} />
                  <div className="palette-text">
                    <span className="palette-name">
                      {project.name}
                      {project.id === currentProjectId && (
                        <CheckIcon width={14} height={14} className="palette-current-check" />
                      )}
                    </span>
                    <span className="palette-path">{project.path}</span>
                  </div>
                  <span className="palette-actions">
                    <button
                      className="label-btn"
                      title="Icon and color"
                      onClick={(e) => {
                        e.stopPropagation()
                        setStyling(styling === project.id ? undefined : project.id)
                      }}
                    >
                      <PencilIcon width={12} height={12} />
                      <span className="label-btn-text">Edit</span>
                    </button>
                    <button
                      className="label-btn danger"
                      title="Remove project"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (
                          confirm(
                            `Remove "${project.name}" and its chats from Barebone? Files on disk are not touched.`
                          )
                        ) {
                          window.api.removeProject(project.id)
                        }
                      }}
                    >
                      <TrashIcon width={12} height={12} />
                      <span className="label-btn-text">Remove</span>
                    </button>
                  </span>
                  {i < 9 && <kbd>{shortcut(String(i + 1))}</kbd>}
                </div>
                {styling === project.id && (
                  <ProjectStyle project={project} onClose={() => setStyling(undefined)} />
                )}
              </Fragment>
            ))}
            <div
              className={`palette-row${index === shown.length ? ' active' : ''}`}
              onMouseMove={() => setActive(shown.length)}
              onClick={() => choose(shown.length)}
            >
              <FolderPlusIcon width={28} height={28} strokeWidth={2.2} className="project-icon" />
              <div className="palette-text">
                <span className="palette-name">
                  {canOpen ? 'Open a folder…' : 'Browse folders…'}
                </span>
              </div>
            </div>
          </div>
        )}
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>Enter</kbd> Select
          </span>
          {pathMode ? (
            <span>
              <kbd>Tab</kbd> Into folder
            </span>
          ) : (
            <span>
              <kbd>{shortcut('1–9')}</kbd> Jump
            </span>
          )}
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  )
}
