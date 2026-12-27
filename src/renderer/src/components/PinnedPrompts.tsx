import { memo, useLayoutEffect, useRef, useState } from 'react'
import type { Prompt } from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { useLeaving } from '../lib/leaving'
import { SettingsDialog } from './SettingsRow'
import { BookmarkPlusIcon, CheckIcon, CloseIcon, PencilIcon } from './icons'

/**
 * The user's prompts over the composer: a click sends one. The + adds one, and
 * the pencil turns on editing, where a click opens a prompt and × deletes it.
 */
export const PinnedPrompts = memo(function PinnedPrompts({
  prompts,
  onSend
}: {
  prompts: Prompt[]
  onSend: (text: string) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  /** What the dialog is open on: a prompt, or none for a new one. */
  const [open, setOpen] = useState<{ prompt?: Prompt }>()
  const dialog = useLeaving(open)
  const [error, setError] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)
  /** Whether there are prompts past the list's start or end, scrolled out of sight: that edge fades. */
  const [more, setMore] = useState({ start: false, end: false })

  // Measured on scroll, when the row's width changes, and when the prompts in it change.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = (): void => {
      const start = list.scrollLeft > 1
      const end = list.scrollLeft < list.scrollWidth - list.clientWidth - 1
      setMore((was) => (was.start === start && was.end === end ? was : { start, end }))
    }
    measure()
    list.addEventListener('scroll', measure, { passive: true })
    const resized = new ResizeObserver(measure)
    resized.observe(list)
    return () => {
      list.removeEventListener('scroll', measure)
      resized.disconnect()
    }
  }, [prompts, editing])

  function remove(id: string): void {
    setError(undefined)
    window.api.prompts.remove(id).catch((e) => setError(errorMessage(e)))
  }

  return (
    <div className="pinned-prompts">
      {/* Scrolls on its own, so the + and the pencil after it stay in sight. */}
      <div
        ref={listRef}
        className={`pinned-prompts-list${more.start ? ' more-start' : ''}${more.end ? ' more-end' : ''}`}
      >
        {prompts.map((prompt) =>
          editing ? (
            <span key={prompt.id} className="btn pinned-prompt editing">
              <button type="button" title="Edit" onClick={() => setOpen({ prompt })}>
                {prompt.name}
              </button>
              <button
                type="button"
                className="pinned-prompt-remove"
                aria-label={`Delete ${prompt.name}`}
                onClick={() => remove(prompt.id)}
              >
                <CloseIcon width={12} height={12} />
              </button>
            </span>
          ) : (
            <button
              key={prompt.id}
              type="button"
              className="btn pinned-prompt"
              title={prompt.text}
              onClick={() => onSend(prompt.text)}
            >
              {prompt.name}
            </button>
          )
        )}
      </div>
      <button
        type="button"
        className="btn prompt-circle"
        title="New prompt"
        onClick={() => setOpen({})}
      >
        <BookmarkPlusIcon width={16} height={16} />
      </button>
      {prompts.length > 0 && (
        <button
          type="button"
          className={`btn prompt-circle${editing ? ' on' : ''}`}
          title={editing ? 'Done' : 'Edit prompts'}
          aria-pressed={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? <CheckIcon width={14} height={14} /> : <PencilIcon width={14} height={14} />}
        </button>
      )}
      {error && <span className="composer-error">{error}</span>}
      {dialog.shown && (
        <PromptDialog
          prompt={dialog.shown.prompt}
          leaving={dialog.leaving}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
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
