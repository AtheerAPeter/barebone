import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useOverlay } from '../lib/overlays'
import { menusAsSheets } from '../lib/touch'
import { useSheetSwipe } from '../lib/gestures'
import { CloseIcon } from './icons'

/**
 * One setting of Settings: a line with its icon, its name and what it does
 * under the name, and at the end its control (a switch, a field, a button, or
 * what it is now in words). What does not fit a line sits under it: a list, a
 * text box, the lines of what the setting needs.
 */
export function Setting({
  icon,
  name,
  note,
  control,
  detail,
  error
}: {
  icon: ReactNode
  name: string
  /** What it does, in a line under its name. */
  note?: string
  control?: ReactNode
  detail?: ReactNode
  /** What went wrong saving it. */
  error?: string
}): React.JSX.Element {
  return (
    <section className="setting">
      <div className="setting-head">
        <span className="setting-icon" aria-hidden="true">
          {icon}
        </span>
        <div className="setting-text">
          <h2 className="setting-name">{name}</h2>
          {note && <p className="setting-note">{note}</p>}
        </div>
        {control && <div className="setting-control">{control}</div>}
      </div>
      {detail && <div className="setting-detail">{detail}</div>}
      {error && (
        <div className="msg-error setting-error" role="alert">
          {error}
        </div>
      )}
    </section>
  )
}

/** A line under a setting: a part of it with a name and a control of its own. */
export function SubSetting({
  name,
  note,
  children
}: {
  name: ReactNode
  /** A few words under the name, for what the name cannot say. */
  note?: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className="setting-sub">
      <div className="setting-sub-text">
        <span className="setting-sub-name">{name}</span>
        {note && <span className="setting-sub-note">{note}</span>}
      </div>
      {children && <div className="setting-control">{children}</div>}
    </div>
  )
}

/** A setting's fields, in a dialog over Settings; a click outside it or Escape closes it. */
export function SettingsDialog({
  title,
  onClose,
  children
}: {
  title: string
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const backdropRef = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const asSheet = menusAsSheets()
  useOverlay(ref, true)
  useSheetSwipe(ref, { enabled: asSheet, onDismiss: onClose, scrimRef: backdropRef })

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return createPortal(
    <div
      ref={backdropRef}
      className="palette-backdrop settings-dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="settings-dialog" role="dialog" aria-label={title} ref={ref}>
        {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
        <div className="settings-dialog-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="settings-dialog-body">{children}</div>
      </div>
    </div>,
    document.body
  )
}

/** An on/off switch, as macOS draws one. */
export function Switch({
  label,
  on,
  onChange
}: {
  label: string
  on: boolean
  onChange: (on: boolean) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!on)}
    >
      <span />
    </button>
  )
}
