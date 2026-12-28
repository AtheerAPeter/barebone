import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Prompt } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { claimGesture, hapticTick } from '../lib/gestures'
import { useLeaving } from '../lib/leaving'
import { useOverlay } from '../lib/overlays'
import { SettingsDialog } from './SettingsRow'
import { BookmarkIcon, CloseIcon, PencilIcon, PlusIcon } from './icons'

/** A press that moved less than this is a click, not a slide. */
const SLIDE_FROM = 8
/** The menu is no taller, and stays clear of the top bar. */
const MENU_MAX = 440
const TOP_BAR = 56
/** Sliding this close to the list's top or bottom scrolls it, this much a frame. */
const EDGE = 26
const EDGE_STEP = 6

interface Press {
  fromX: number
  fromY: number
  /** Where it is now. */
  x: number
  y: number
  wasOpen: boolean
  slid: boolean
  /** Scrolls the list while held at its edge. */
  frame: number
}

/**
 * The user's prompts, behind the bookmark in the composer. A click opens them,
 * and one picked goes into the text, to be sent from there. Pressing the
 * bookmark and sliding to one sends it as it is let go of; let go of anywhere
 * else, nothing happens. So no single click sends anything.
 */
export const PromptsMenu = memo(function PromptsMenu({
  prompts,
  onPick,
  onSend
}: {
  prompts: Prompt[]
  onPick: (text: string) => void
  onSend: (text: string) => void
}): React.JSX.Element {
  /** The room the open menu has. */
  const [open, setOpen] = useState<number>()
  const menu = useLeaving(open)
  const [editing, setEditing] = useState(false)
  /** What the dialog is open on: a prompt, or none for a new one. */
  const [dialogFor, setDialogFor] = useState<{ prompt?: Prompt }>()
  const dialog = useLeaving(dialogFor)
  const [error, setError] = useState<string>()
  /** The row under the slide. */
  const [over, setOver] = useState<string>()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Opened with the keyboard, which goes on in the menu. */
  const byKeyboard = useRef(false)
  /** The press on the bookmark, until it is let go of. */
  const press = useRef<Press>(undefined)
  useOverlay(menuRef, menu.shown !== undefined)

  function show(): void {
    if (open !== undefined) return
    setEditing(false)
    setError(undefined)
    setOpen(Math.min(MENU_MAX, rootRef.current!.getBoundingClientRect().top - TOP_BAR))
  }

  function close(): void {
    setOpen(undefined)
    setOver(undefined)
  }

  useEffect(() => {
    if (open === undefined) return
    const onPointer = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    // Capture phase, and handled: closing the menu must not also stop the agent.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (menuRef.current?.contains(document.activeElement)) buttonRef.current?.focus()
      close()
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  useLayoutEffect(() => {
    if (open === undefined || !byKeyboard.current) return
    byKeyboard.current = false
    menuRef.current?.querySelector('button')?.focus()
  }, [open])

  useEffect(() => () => cancelAnimationFrame(press.current?.frame ?? 0), [])

  /** The menu's row at a point, if any. */
  const rowAt = (x: number, y: number): HTMLElement | null | undefined => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-row]')
    return row && menuRef.current?.contains(row) ? row : undefined
  }

  /** Mark what the slide is over, and scroll a long list while it is held at an edge. */
  function slide(): void {
    const at = press.current
    if (!at) return
    const id = rowAt(at.x, at.y)?.dataset.row
    if (id !== over) {
      if (id) hapticTick(5)
      setOver(id)
    }
    cancelAnimationFrame(at.frame)
    const list = listRef.current
    const box = list?.getBoundingClientRect()
    if (!list || !box || at.x < box.left || at.x > box.right) return
    const step =
      Math.abs(at.y - box.top) < EDGE
        ? -EDGE_STEP
        : Math.abs(at.y - box.bottom) < EDGE
          ? EDGE_STEP
          : 0
    const before = list.scrollTop
    if (step) list.scrollTop += step
    if (list.scrollTop !== before) at.frame = requestAnimationFrame(() => slideRef.current())
  }
  const slideRef = useRef(slide)
  useLayoutEffect(() => {
    slideRef.current = slide
  })

  function letGo(event: React.PointerEvent): void {
    const at = press.current
    press.current = undefined
    if (!at) return
    cancelAnimationFrame(at.frame)
    setOver(undefined)
    if (!at.slid) {
      if (at.wasOpen) close()
      return
    }
    const id = rowAt(event.clientX, event.clientY)?.dataset.row
    const prompt = prompts.find((p) => p.id === id)
    if (prompt) onSend(prompt.text)
    if (id === 'new') setDialogFor({})
    if (id === 'edit') setEditing(true)
    else close()
  }

  function remove(id: string): void {
    setError(undefined)
    window.api.prompts.remove(id).catch((e) => setError(errorMessage(e)))
  }

  function onMenuKey(event: React.KeyboardEvent): void {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const rows = [...menuRef.current!.querySelectorAll('button')]
    const at = rows.indexOf(document.activeElement as HTMLButtonElement)
    rows[(at + step + rows.length) % rows.length]?.focus()
  }

  const row = (id: string): { 'data-row': string; className: string } => ({
    'data-row': id,
    className: `prompt-row${over === id ? ' over' : ''}`
  })

  return (
    <>
      {/* Keeps the focus where it is, in the text, whatever is pressed here. */}
      <div className="prompts" ref={rootRef} onMouseDown={(e) => e.preventDefault()}>
        <button
          ref={buttonRef}
          type="button"
          className={`prompts-button${open !== undefined ? ' on' : ''}`}
          title="Prompts: click to pick one, or press and slide to one to send it"
          aria-label="Prompts"
          aria-haspopup="true"
          aria-expanded={open !== undefined}
          // The slide is not also a swipe that opens the sidebar.
          onTouchStart={(e) => claimGesture(e.nativeEvent)}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            const wasOpen = open !== undefined
            const [x, y] = [e.clientX, e.clientY]
            press.current = { fromX: x, fromY: y, x, y, wasOpen, slid: false, frame: 0 }
            show()
          }}
          onPointerMove={(e) => {
            const at = press.current
            if (!at) return
            at.x = e.clientX
            at.y = e.clientY
            at.slid ||= Math.hypot(at.x - at.fromX, at.y - at.fromY) > SLIDE_FROM
            if (at.slid) slide()
          }}
          onPointerUp={letGo}
          onPointerCancel={() => {
            cancelAnimationFrame(press.current?.frame ?? 0)
            press.current = undefined
            close()
          }}
          onContextMenu={(e) => e.preventDefault()}
          // Enter or Space on it: a click with no pointer.
          onClick={(e) => {
            if (e.detail !== 0) return
            if (open !== undefined) return close()
            byKeyboard.current = true
            show()
          }}
        >
          <BookmarkIcon width={18} height={18} />
        </button>
        {menu.shown !== undefined && (
          <div
            ref={menuRef}
            className={`prompts-menu${menu.leaving ? ' leaving' : ''}`}
            inert={menu.leaving}
            role="group"
            aria-label="Prompts"
            style={{ maxHeight: menu.shown }}
            onKeyDown={onMenuKey}
          >
            <div className="prompts-list" ref={listRef}>
              {prompts.map((prompt) =>
                editing ? (
                  <div key={prompt.id} className="prompt-row editing">
                    <button
                      type="button"
                      title="Edit"
                      onClick={() => {
                        setDialogFor({ prompt })
                        close()
                      }}
                    >
                      {prompt.name}
                    </button>
                    <button
                      type="button"
                      className="prompt-remove"
                      aria-label={`Delete ${prompt.name}`}
                      onClick={() => remove(prompt.id)}
                    >
                      <CloseIcon width={12} height={12} />
                    </button>
                  </div>
                ) : (
                  <button
                    key={prompt.id}
                    type="button"
                    {...row(prompt.id)}
                    title={prompt.text}
                    onClick={() => {
                      onPick(prompt.text)
                      close()
                    }}
                  >
                    {prompt.name}
                  </button>
                )
              )}
            </div>
            {error && <span className="composer-error">{error}</span>}
            <div className="prompts-foot">
              <button
                type="button"
                {...row('new')}
                onClick={() => {
                  setDialogFor({})
                  close()
                }}
              >
                <PlusIcon width={14} height={14} />
                New
              </button>
              {prompts.length > 0 && (
                <button
                  type="button"
                  {...row('edit')}
                  aria-pressed={editing}
                  onClick={() => setEditing(!editing)}
                >
                  <PencilIcon width={14} height={14} />
                  {editing ? 'Done' : 'Edit'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {dialog.shown && (
        <PromptDialog
          prompt={dialog.shown.prompt}
          leaving={dialog.leaving}
          onClose={() => setDialogFor(undefined)}
        />
      )}
    </>
  )
})

function PromptDialog({
  prompt,
  onClose,
  leaving
}: {
  prompt?: Prompt
  onClose: () => void
  leaving: boolean
}): React.JSX.Element {
  const [name, setName] = useState(prompt?.name ?? '')
  const [text, setText] = useState(prompt?.text ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  async function save(): Promise<void> {
    setSaving(true)
    setError(undefined)
    try {
      await window.api.prompts.save({ id: prompt?.id, name, text })
      onClose()
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }

  return (
    <SettingsDialog
      title={prompt ? 'Edit prompt' : 'New prompt'}
      onClose={onClose}
      leaving={leaving}
    >
      <form
        className="settings-instructions prompt-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input
          aria-label="Name"
          placeholder="Name"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <textarea
          aria-label="Prompt"
          placeholder="Prompt"
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="new-skill-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={saving || !name.trim() || !text.trim()}
          >
            Save
          </button>
        </div>
      </form>
      {error && <div className="msg-error">{error}</div>}
    </SettingsDialog>
  )
}
