import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useOverlay } from '../lib/overlays'
import { menusAsSheets } from '../lib/touch'
import { useSheetSwipe } from '../lib/gestures'
import { CloseIcon } from './icons'
import { SettingScene, type SceneId } from './SettingScene'
import './settings.css'

export interface SettingColor {
  fill: string
  /** The words on it; white if left out. */
  text?: string
}

/**
 * One setting of Settings, as a tile: a picture of what it does, its name and
 * a line about it, and its switch, or the button that opens its sheet. The
 * picture does the same as the switch or button under it.
 */
export function SettingTile({
  id,
  color,
  name,
  line,
  on,
  sign,
  action,
  error,
  onFlip,
  onOpen
}: {
  id: SceneId
  color: SettingColor
  name: string
  /** What it does, in a line under its name. */
  line: string
  on: boolean
  /** The name on the badge, in the picture of a name. */
  sign: string
  /** What the button that opens its sheet says; a switch's says More. */
  action?: string
  /** What went wrong saving it. */
  error?: string
  /** Turns it on or off; left out for what is not a switch. */
  onFlip?: () => void
  /** Opens its sheet, for one that has more to it. */
  onOpen?: () => void
}): React.JSX.Element {
  return (
    <section className={`setting-tile${on ? ' on' : ''}`} style={settingColor(color)}>
      <button
        type="button"
        className="setting-picture"
        // The switch or the button under it is the one for the keyboard and a screen reader.
        tabIndex={-1}
        aria-hidden="true"
        disabled={!onFlip && !onOpen}
        onClick={onFlip ?? onOpen}
      >
        <SettingScene id={id} on={on} sign={sign} />
      </button>
      <h2 className="setting-name">{name}</h2>
      <p className="setting-line">{line}</p>
      {error && (
        <div className="msg-error" role="alert">
          {error}
        </div>
      )}
      {(onFlip || onOpen) && (
        <div className="setting-actions">
          {onFlip && <SettingSwitch label={name} on={on} onChange={onFlip} />}
          {onOpen && (
            <button
              type="button"
              className={onFlip ? 'setting-more' : 'setting-action'}
              aria-label={`${onFlip ? 'More' : action}: ${name}`}
              onClick={onOpen}
            >
              {onFlip ? 'More' : action}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** A setting's color, and the color of words on it. */
const settingColor = ({ fill, text = '#fff' }: SettingColor): React.CSSProperties =>
  ({ '--c': fill, '--on-c': text }) as React.CSSProperties

/** A setting's switch: a pill that says On in the setting's color, or Off. */
export function SettingSwitch({
  label,
  on,
  large,
  onChange
}: {
  label: string
  on: boolean
  /** In the setting's sheet. */
  large?: boolean
  onChange: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`setting-switch${large ? ' large' : ''}`}
      onClick={onChange}
    >
      <span className="setting-knob" />
      <span className="setting-state">{on ? 'On' : 'Off'}</span>
    </button>
  )
}

/** A part of a setting in its sheet: a round mark, what it is, and what can be done with it. */
export function SettingCard({
  mark,
  tone,
  name,
  note,
  filled,
  children
}: {
  /** An icon, a logo or a letter. */
  mark: ReactNode
  /** Its mark is green for what is there, red for what is missing; the setting's color otherwise. */
  tone?: 'ok' | 'missing'
  name: ReactNode
  note?: ReactNode
  /** How far along it is, 0 to 1: the card fills up with the setting's color. */
  filled?: number
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className="setting-card">
      {filled !== undefined && (
        <span className="setting-card-fill" style={{ width: `${100 * filled}%` }} />
      )}
      <span className={`setting-mark${tone ? ` ${tone}` : ''}`} aria-hidden="true">
        {mark}
      </span>
      <div className="setting-card-text">
        <span className="setting-card-name">{name}</span>
        {note && <span className="setting-card-note">{note}</span>}
      </div>
      {children && <div className="setting-card-actions">{children}</div>}
    </div>
  )
}

/** What to do, one numbered step after the other. */
export const Steps = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <ol className="setting-steps">{children}</ol>
)

export function Step({
  title,
  note,
  children
}: {
  title: string
  note?: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  return (
    <li className="setting-step">
      <b>{title}</b>
      {note && <p>{note}</p>}
      {children}
    </li>
  )
}

/**
 * A few fields in a dialog, on a phone in a sheet; a click outside it or
 * Escape closes it. A setting's leads with its picture and ends with Done.
 */
export function SettingsDialog({
  title,
  onClose,
  leaving,
  picture,
  color,
  children
}: {
  title: string
  onClose: () => void
  /** Closed, and going away (lib/leaving.ts). */
  leaving: boolean
  picture?: ReactNode
  /** The setting's color, behind its picture and on its switch. */
  color?: SettingColor
  children: ReactNode
}): React.JSX.Element {
  const backdropRef = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const asSheet = menusAsSheets()
  useOverlay(ref, true)
  useSheetSwipe(ref, { enabled: asSheet && !leaving, onDismiss: onClose, scrimRef: backdropRef })

  useEffect(() => {
    if (leaving) return
    const onKey = (event: KeyboardEvent): void => {
      // A form or a menu in it closes first, and says so.
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Handled: closing it must not also stop the agent or leave Settings.
      event.preventDefault()
      onClose()
    }
    // On the document: after the dialog's own parts, before the window's Escape.
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, leaving])

  /** Done with what is typed too: a form that can be saved is, and shows how that went. */
  function done(): void {
    const save = ref.current?.querySelector<HTMLButtonElement>(
      'form button[type="submit"]:not(:disabled)'
    )
    if (save) save.form?.requestSubmit(save)
    else onClose()
  }

  return createPortal(
    <div
      ref={backdropRef}
      className={`palette-backdrop settings-dialog-backdrop${leaving ? ' leaving' : ''}`}
      inert={leaving}
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={`settings-dialog${picture ? ' setting-sheet' : ''}`}
        role="dialog"
        aria-label={title}
        ref={ref}
        style={color ? settingColor(color) : undefined}
      >
        {asSheet && <div className="sheet-grabber" aria-hidden="true" />}
        {!picture && (
          <div className="settings-dialog-head">
            <h3>{title}</h3>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
        )}
        <div className="settings-dialog-body">
          {picture && <div className="setting-sheet-picture">{picture}</div>}
          {children}
        </div>
        {picture && (
          <div className="setting-sheet-foot">
            <button type="button" className="setting-done" onClick={done}>
              Done
            </button>
          </div>
        )}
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
