import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLeaving } from '../../lib/leaving'
import {
  AGENTS,
  modelOptions,
  type AgentId,
  type AgentModels,
  type AgentOption,
  type AgentStatus,
  type Chat,
  type ModelSource
} from '../../../../shared/types'
import { useOverlay } from '../../lib/overlays'
import { menusAsSheets, touchScreen } from '../../lib/touch'
import { useSheetSwipe } from '../../lib/gestures'
import {
  largeMenuPlacement,
  menuPlacement,
  placementProps,
  type MenuPlacement
} from '../../lib/menuPlacement'
import { BackIcon, SearchIcon } from '../icons'
import {
  currentRowOf,
  groupsOf,
  isFrom,
  matches,
  settingOf,
  sourceKey,
  sourceName,
  usedRows,
  type ModelRow,
  type Source
} from './catalog'
import { ModelCard, ModelFace } from './ModelFace'
import { ModelList, type ModelSection } from './ModelList'
import { QuickModels } from './QuickModels'
import { SourceRail } from './SourceRail'
import { SourceStrip } from './SourceStrip'

/** Shown instead of a source's models: the ones the user's chats are on, of every source. */
const USED = 'used'

/** The menu's heights in the composer, in px, where the window has the room: the chat's setup, and all the models. */
const SETUP_HEIGHT = 680
const HEIGHT = 740

/** How many of the user's models are a tap away: a phone's row scrolls, the menu's fits. */
const QUICK_PHONE = 8
const QUICK = 7

interface ModelPickerProps {
  agent: AgentId
  projectId: string
  statuses: Partial<Record<AgentId, AgentStatus>>
  /** The chat's live session options; undefined while its session starts. */
  options?: AgentOption[]
  /** While the chat works, only its own agent's models can be picked. */
  agentFixed: boolean
  /** The settings that pick the model, in the order to apply them (provider first). */
  onChange: (agent: AgentId, settings: [optionId: string, value: string][]) => void
  /** The chat's thinking level, as the ring around the model's logo. */
  effort?: AgentOption
  /** On the button's corner: what must not go unseen. */
  warning?: React.ReactNode
  /** On a phone's settings sheet: the model large with its name, and the ones the user uses under it. */
  large?: boolean
  /** Under the model in the menu: the rest of the chat's setup. A phone's sheet has it itself. */
  setup?: React.ReactNode
}

/**
 * The chat's model as a round button (ModelFace), whose menu is the chat's
 * setup: the model large, the ones the user uses, and the rest under them.
 * From there, or by typing, the menu goes on to all the models: where they come
 * from (an agent, or one of its providers) beside the models of the open one.
 * It opens on the models the user's chats are on. The search looks through
 * every source.
 */
export const ModelPicker = memo(function ModelPicker({
  agent,
  projectId,
  statuses,
  options,
  agentFixed,
  onChange,
  effort,
  warning,
  large = false,
  setup
}: ModelPickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  /** The menu is on all the models. On a phone's sheet that is all the menu has. */
  const [browse, setBrowse] = useState(false)
  const browsing = large || browse
  /** The menu stays while it goes away. */
  const menu = useLeaving(open)
  const [placement, setPlacement] = useState<MenuPlacement>()
  const [query, setQuery] = useState('')
  /** The row the keys or the pointer are on; the chat's model until one moves. */
  const [active, setActive] = useState<number>()
  const [shownKey, setShownKey] = useState(USED)
  /** Every agent's model lists, read when the picker opens. */
  const [lists, setLists] = useState<Partial<Record<AgentId, AgentModels>>>({})
  /** The profile's chats, read when the picker opens: the models they are on are the ones the user uses. */
  const [chats, setChats] = useState<Chat[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const live = useMemo(() => modelOptions(options ?? []), [options])
  const label = (id: AgentId): string => AGENTS.find((a) => a.id === id)?.label ?? id
  const disabledReason = useCallback(
    (id: AgentId): string | undefined => {
      if (statuses[id]?.available === false) {
        return (
          statuses[id]?.error ?? `${AGENTS.find((a) => a.id === id)?.label ?? id} is not installed`
        )
      }
      if (agentFixed && id !== agent) return 'Stop the chat to switch agents'
      return undefined
    },
    [statuses, agentFixed, agent]
  )
  const currentKey = sourceKey(agent, live.source?.currentValue)

  const sources = useMemo((): Source[] => {
    const sourcesOf = (id: AgentId): Source[] => {
      const listed = lists[id]
      const found: ModelSource[] = listed?.sources.length
        ? listed.sources
        : id === agent && live.model
          ? [{ option: live.model, setting: settingOf(live.source) }]
          : []
      if (found.length === 0) return [{ key: sourceKey(id), agent: id, error: listed?.error }]
      return found.map((source) => {
        const key = sourceKey(id, source.setting?.value)
        // The chat's own list is the live one: it knows the current model.
        const option = key === currentKey && live.model ? live.model : source.option
        return { ...source, option, key, agent: id }
      })
    }
    return AGENTS.flatMap((a) => sourcesOf(a.id))
  }, [lists, agent, live.model, live.source, currentKey])

  const currentSource = useMemo(
    () => sources.find((s) => s.key === currentKey),
    [sources, currentKey]
  )
  const current = useMemo(
    () => currentRowOf(currentSource, live.model?.currentValue),
    [currentSource, live.model?.currentValue]
  )

  const q = query.trim().toLowerCase()

  // Skip expensive provider grouping, sorting, and filtering completely while the menu is closed.
  const menuData = useMemo(() => {
    if (!menu.shown && !large) return { listed: [] as Source[], used: [] as ModelRow[] }
    const usable = (s: Source): boolean => !disabledReason(s.agent)
    const uses = new Map(sources.map((s) => [s, chats.filter((c) => isFrom(c, s)).length]))
    // What can be picked first, and of that the most used.
    const listed = [...sources].sort(
      (a, b) => Number(usable(b)) - Number(usable(a)) || uses.get(b)! - uses.get(a)!
    )
    return { listed, used: usedRows(listed.filter(usable), chats) }
  }, [menu.shown, large, disabledReason, sources, chats])
  const { listed, used } = menuData

  const usedShown = !q && shownKey === USED && used.length > 0
  /** The source whose models are listed; none while the list is of several. */
  const shown =
    q || usedShown ? undefined : (listed.find((s) => s.key === shownKey) ?? currentSource)

  const sections = useMemo((): ModelSection[] => {
    if (q) {
      const words = q.split(/\s+/)
      return listed
        .filter((s) => !disabledReason(s.agent))
        .map((s) => ({
          key: s.key,
          title: sourceName(s),
          rows: groupsOf(s).flatMap((g) => g.rows.filter((r) => matches(r, words)))
        }))
        .filter((section) => section.rows.length > 0)
    }
    if (usedShown) return [{ key: USED, rows: used }]
    if (!shown) return []
    const groups = groupsOf(shown)
    return groups.map((g) => ({
      key: g.provider,
      // One unnamed group needs no heading.
      title: g.provider || (groups.length > 1 ? 'Other' : undefined),
      rows: g.rows
    }))
  }, [q, listed, disabledReason, usedShown, used, shown])
  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections])

  const isCurrent = (row: ModelRow): boolean =>
    row.source.key === currentKey && row.value === live.model?.currentValue

  const activeRow = active ?? Math.max(0, rows.findIndex(isCurrent))

  useOverlay(menuRef, Boolean(menu.shown))
  const asSheet = menusAsSheets()
  useSheetSwipe(menuRef, { enabled: open && asSheet, onDismiss: () => setOpen(false) })

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    return () => document.removeEventListener('pointerdown', onPointer)
  }, [open])

  // A different list starts at its top, not where the previous one was scrolled to.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [shownKey, q])

  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector(`[data-index="${activeRow}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, activeRow])

  /** Read what can be picked, and what the user's chats are on. */
  const load = useCallback((): void => {
    void window.api.getState().then((state) => {
      const profileOf = (id: string): string | undefined =>
        state.projects.find((p) => p.id === id)?.profileId
      setChats(state.chats.filter((c) => profileOf(c.projectId) === profileOf(projectId)))
    })
    // Agents cache their lists, so asking on every open is cheap after the first.
    for (const { id } of AGENTS) {
      if (disabledReason(id)) continue
      window.api.agentModels(id, projectId).then((models) => {
        setLists((loaded) => ({ ...loaded, [id]: models }))
      })
    }
  }, [disabledReason, projectId])
  // The large one shows the user's models at once, not only in its menu.
  useEffect(() => {
    if (large) load()
  }, [large, load])

  function place(height: number): void {
    const composer = rootRef.current?.closest<HTMLElement>('.composer')
    if (composer) setPlacement(largeMenuPlacement(composer, height))
    else if (rootRef.current) setPlacement(menuPlacement(rootRef.current))
  }

  function toggle(): void {
    if (open) {
      setOpen(false)
      return
    }
    place(SETUP_HEIGHT)
    setBrowse(false)
    setOpen(true)
    load()
  }

  /** On to all the models, searching for what was typed. */
  function browseAll(typed = ''): void {
    place(HEIGHT)
    setQuery(typed)
    setShownKey(USED)
    setActive(typed ? 0 : undefined)
    setBrowse(true)
    setOpen(true)
    if (large) load()
  }

  /** Back from all the models to the chat's setup. */
  function goBack(): void {
    if (large) {
      setOpen(false)
      return
    }
    place(SETUP_HEIGHT)
    setBrowse(false)
    // What had the focus goes away: without it, Escape and typing would miss the menu.
    if (!touchScreen) triggerRef.current?.focus()
  }

  function show(key: string): void {
    setShownKey(key)
    setQuery('')
    setActive(undefined)
    if (!touchScreen) searchRef.current?.focus()
  }

  function choose(row: ModelRow | undefined): void {
    if (!row) return
    const { setting } = row.source
    onChange(row.source.agent, [
      ...(setting ? [[setting.optionId, setting.value] as [string, string]] : []),
      [row.option.id, row.value]
    ])
    if (browsing) goBack()
  }

  function onKeyDown(event: React.KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Handled: closing the list must not also stop the agent.
      event.preventDefault()
      setOpen(false)
    } else if (!browsing) {
      // Typing is looking for a model.
      const letter = /^[\p{L}\p{N}]$/u.test(event.key)
      if (letter && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        browseAll(event.key)
      }
    } else if (event.target !== searchRef.current) {
      // The providers take their own keys.
      return
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive(Math.min(rows.length - 1, activeRow + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(Math.max(0, activeRow - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(rows[activeRow])
    }
  }

  function emptyText(): string {
    if (q) return 'No model by that name'
    const from = shown?.agent ?? agent
    if (shown?.error) return shown.error
    if (!shown?.option && !lists[from]) {
      return from === agent && !options ? 'Starting agent…' : 'Loading models…'
    }
    return `${label(from)} offers no model choice`
  }

  /** Who serves a row's model, where the list does not say. */
  const noteOf = (row: ModelRow): string => (q ? row.provider : row.servedBy)

  const model = { agent, value: current?.value, name: current?.name }
  const name = current?.name ?? label(agent)
  const servedBy = current?.servedBy ?? label(agent)
  /** The models a tap away: the chat's own is always among them. */
  const quickCount = large ? QUICK_PHONE : QUICK
  const mostUsed = used.slice(0, quickCount)
  const quick =
    current && !mostUsed.some(isCurrent)
      ? [current, ...mostUsed.slice(0, quickCount - 1)]
      : mostUsed

  const sourcePicks = {
    sources: listed,
    shown,
    hasUsed: used.length > 0,
    usedShown,
    disabledReason,
    onShow: (source: Source) => show(source.key),
    onShowUsed: () => show(USED)
  }

  /** The chat's model large, and the ones the user uses. */
  const home = (
    <>
      <button
        type="button"
        className="model-hero"
        aria-label={`Model: ${name}, ${servedBy}`}
        onClick={() => browseAll()}
      >
        <ModelFace model={model} effort={effort} />
        <span className="model-hero-names" key={`${agent}:${current?.value}`}>
          <b>{name}</b>
          <span>{servedBy}</span>
        </span>
      </button>
      <QuickModels rows={quick} isCurrent={isCurrent} onChoose={choose} onAll={() => browseAll()} />
    </>
  )

  return (
    <div className="picker model-picker" ref={rootRef} onKeyDown={open ? onKeyDown : undefined}>
      {large ? (
        home
      ) : (
        <span className="model-trigger">
          <button
            ref={triggerRef}
            type="button"
            className="picker-button"
            aria-label={`Model: ${name}, ${servedBy}`}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={toggle}
          >
            <ModelFace model={model} effort={effort} />
            {warning}
          </button>
          {!open && <ModelCard model={model} name={name} servedBy={servedBy} effort={effort} />}
        </span>
      )}
      {menu.shown && (
        <div
          className={`picker-menu model-menu${browsing ? ' browsing' : ''}${asSheet ? ' model-sheet' : ''}${menu.leaving ? ' leaving' : ''}`}
          role="dialog"
          inert={menu.leaving}
          aria-label="Model"
          ref={menuRef}
          {...(placement && placementProps(placement))}
        >
          {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
          {browsing ? (
            <div className="model-browse">
              {asSheet ? (
                <SourceStrip {...sourcePicks} currentKey={currentKey} />
              ) : (
                <SourceRail {...sourcePicks} />
              )}
              <div className="model-pane">
                <div className="model-find">
                  <button type="button" className="icon-btn" title="Back" onClick={goBack}>
                    <BackIcon width={22} height={22} />
                  </button>
                  <label className="model-search">
                    <SearchIcon width={18} height={18} />
                    <input
                      ref={searchRef}
                      autoFocus={!touchScreen}
                      placeholder="Find a model"
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value)
                        setActive(0)
                      }}
                    />
                  </label>
                </div>
                <ModelList
                  sections={sections}
                  active={activeRow}
                  emptyText={emptyText()}
                  listRef={listRef}
                  isCurrent={isCurrent}
                  noteOf={shown ? undefined : noteOf}
                  onHover={setActive}
                  onChoose={choose}
                />
              </div>
            </div>
          ) : (
            <div className="chat-setup">
              <div>{home}</div>
              {setup}
            </div>
          )}
        </div>
      )}
    </div>
  )
})
