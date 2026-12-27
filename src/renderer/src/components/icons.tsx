import type { ReactNode, SVGProps } from 'react'

/*
 * Barebone's own icons, on a 24-unit grid. Each has a lit part that says what
 * it is and a dim one behind it; pressed, the two trade places (styles.css).
 */

type IconProps = SVGProps<SVGSVGElement>
type Icon = (props: IconProps) => React.JSX.Element

function icon(name: string, drawing: ReactNode): Icon {
  const Drawn = ({ className, ...props }: IconProps): React.JSX.Element => (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      {...props}
      className={`bb-icon bb-icon-${name}${className ? ` ${className}` : ''}`}
    >
      {drawing}
    </svg>
  )
  return Drawn
}

/** How a part is drawn: the dim one shows at less than half. */
const part = (dim: boolean): { className: string; opacity?: number } =>
  dim ? { className: 'icon-dim', opacity: 0.4 } : { className: 'icon-lit' }

const line = (d: string, width: number, dim = false): React.JSX.Element => (
  <path
    {...part(dim)}
    d={d}
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
  />
)
const shape = (d: string, dim = false): React.JSX.Element => (
  <path {...part(dim)} d={d} fill="currentColor" />
)
const dot = (cx: number, cy: number, r: number, dim = false): React.JSX.Element => (
  <circle {...part(dim)} cx={cx} cy={cy} r={r} fill="currentColor" />
)
const box = (
  x: number,
  y: number,
  width: number,
  height: number,
  rx: number,
  dim = false
): React.JSX.Element => (
  <rect {...part(dim)} x={x} y={y} width={width} height={height} rx={rx} fill="currentColor" />
)

export const PlusIcon = icon(
  'plus',
  <>
    {' '}
    {line('M4.5 12h3.5M16 12h3.5', 2.8, true)}
    {line('M12 4.5v15', 2.8)}
  </>
)
/** Attach files. */
export const PaperclipIcon = icon(
  'paperclip',
  <>
    {line('M15.6 7.7 8.9 14.5a2.3 2.3 0 0 0 3.3 3.3l7.2-7.3', 2.4, true)}
    {line('M19.4 10.5a4.9 4.9 0 0 0-6.9-6.9L5.3 10.9a7 7 0 0 0 9.9 9.9l1.9-1.9', 2.4)}
  </>
)
export const CodeIcon = icon(
  'code',
  <>
    {line('M13.8 5.5l-3.6 13', 2.4, true)}
    {line('M7 7.5 2.8 12 7 16.5M17 7.5l4.2 4.5-4.2 4.5', 2.6)}
  </>
)
/** Drawn at 10px on tabs, so all of it is lit. */
export const CloseIcon = icon('close', line('M6 6l12 12M18 6 6 18', 2.8))
/** Done, and ticks in boxes. */
export const CheckIcon = icon('check', line('M4.8 12.6l4.7 4.7L19.2 7', 3))
/** The chosen row of a list. */
export const SelectedIcon = icon(
  'selected',
  <>
    {' '}
    {dot(12, 12, 10, true)}
    {line('M7.4 12.4l3.2 3.2 6-6.6', 2.8)}
  </>
)
export const MinusIcon = icon('minus', line('M5 12h14', 2.8))
export const ChevronIcon = icon('chevron-right', line('M9 5.5l6.5 6.5L9 18.5', 2.8))
/** After a picker's value. */
export const ChevronDownIcon = icon('chevron-down', line('M5.5 9l6.5 6.5L18.5 9', 2.8))
export const BackIcon = icon(
  'back',
  <>
    {' '}
    {line('M12.4 12h7.6', 2.9, true)}
    {line('M11 5.5 4.5 12l6.5 6.5', 2.9)}
  </>
)
export const ForwardIcon = icon(
  'forward',
  <>
    {line('M4 12h7.6', 2.9, true)}
    {line('M13 5.5l6.5 6.5-6.5 6.5', 2.9)}
  </>
)
export const SendIcon = icon(
  'send',
  <>
    {' '}
    {line('M12 11.6v8', 2.9, true)}
    {line('M5.5 10.9 12 4.4l6.5 6.5', 2.9)}
  </>
)
export const PullIcon = icon(
  'pull',
  <>
    {line('M12 4.4v8', 2.9, true)}
    {line('M5.5 13.1l6.5 6.5 6.5-6.5', 2.9)}
  </>
)
export const StopIcon = icon(
  'stop',
  <>
    {' '}
    {box(2.8, 2.8, 18.4, 18.4, 6, true)}
    {box(7.2, 7.2, 9.6, 9.6, 2.8)}
  </>
)
export const MicIcon = icon(
  'mic',
  <>
    {' '}
    {line('M4.7 11.5a7.3 7.3 0 0 0 14.6 0M12 19.2v1.8', 2.5, true)}
    {box(8.2, 2.4, 7.6, 12, 3.8)}
  </>
)
export const SearchIcon = icon(
  'search',
  <>
    {' '}
    {dot(10.2, 10.2, 7.6, true)}
    {line('M6.7 10.2a3.5 3.5 0 0 1 3.5-3.5M17.7 17.7l3 3', 2.8)}
  </>
)
export const ChatIcon = icon(
  'chat',
  <>
    {shape(
      'M6.5 3.5h11a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-5.6l-4.2 3.3a1 1 0 0 1-1.6-.8v-2.5a4 4 0 0 1-3.6-4v-6a4 4 0 0 1 4-4z',
      true
    )}
    {line('M7.5 8.5h9M7.5 12.7h5', 2.4)}
  </>
)
/** The chats, opened from under the composer on a phone. */
export const ChatsIcon = icon(
  'chats',
  <>
    {' '}
    {shape(
      'M11.5 3h6A4 4 0 0 1 21.5 7v3.5a4 4 0 0 1-3 3.87V11A5.5 5.5 0 0 0 13 5.5H7.8A4 4 0 0 1 11.5 3z',
      true
    )}
    {shape(
      'M6.3 7.5H13A3.6 3.6 0 0 1 16.6 11.1v3.6A3.6 3.6 0 0 1 13 18.3H9.8l-3.2 2.5a.8.8 0 0 1-1.3-.63V18.2A3.6 3.6 0 0 1 2.7 14.7v-3.6A3.6 3.6 0 0 1 6.3 7.5z'
    )}
  </>
)
/** Start a new chat. */
export const ComposeIcon = icon(
  'compose',
  <>
    {' '}
    {shape(
      'M7.8 5.5h5.7L9.8 9.2A4 4 0 0 0 8.6 12v3.4h3.4A4 4 0 0 0 14.8 14.2l3.7-3.7v5.7a4.3 4.3 0 0 1-4.3 4.3H7.8a4.3 4.3 0 0 1-4.3-4.3V9.8a4.3 4.3 0 0 1 4.3-4.3z',
      true
    )}
    {line('M19.2 4.8l-7 7', 3.4)}
  </>
)
export const PencilIcon = icon(
  'pencil',
  <>
    {line('M14 20h6', 2.7, true)}
    {shape(
      'M3.5 19.2l.9-4.1a2 2 0 0 1 .5-1L14.9 4.1a2.8 2.8 0 0 1 4 0l.5.5a2.8 2.8 0 0 1 0 4L9.4 18.6a2 2 0 0 1-1 .5l-4.1.9a.7.7 0 0 1-.8-.8z'
    )}
  </>
)
export const CopyIcon = icon(
  'copy',
  <>
    {' '}
    {shape(
      'M6 2.8h6.7a3.2 3.2 0 0 1 3.2 3.2v.7h-5.4a3.8 3.8 0 0 0-3.8 3.8v5.4H6a3.2 3.2 0 0 1-3.2-3.2V6A3.2 3.2 0 0 1 6 2.8z',
      true
    )}
    {box(8.5, 8.5, 12.7, 12.7, 3.6)}
  </>
)
export const TrashIcon = icon(
  'trash',
  <>
    {shape('M5.2 9.3h13.6l-.8 9.2a3.3 3.3 0 0 1-3.3 3H9.3a3.3 3.3 0 0 1-3.3-3z', true)}
    {line('M4.2 6.2h15.6M9.8 3.2h4.4', 2.6)}
  </>
)
export const FolderIcon = icon(
  'folder',
  <>
    {' '}
    {shape('M2.5 8.4V6.5a3 3 0 0 1 3-3h3.6a2 2 0 0 1 1.5.7l1.3 1.5h6.6a3 3 0 0 1 3 2.7z', true)}
    {box(2.5, 10, 19, 10.8, 3.2)}
  </>
)
export const FolderPlusIcon = icon(
  'folder-plus',
  <>
    {shape(
      'M5.5 3.5h3.6a2 2 0 0 1 1.5.7l1.3 1.5h6.6a3 3 0 0 1 3 3v9.1a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V6.5a3 3 0 0 1 3-3z',
      true
    )}
    {line('M12 10v7M8.5 13.5h7', 2.5)}
  </>
)
export const FileIcon = icon(
  'file',
  <>
    {shape('M7.5 2.5h6L20 9v9.5a3 3 0 0 1-3 3H7.5a3 3 0 0 1-3-3v-13a3 3 0 0 1 3-3z', true)}
    {line('M8.5 12.5h7M8.5 16.7h4', 2.4)}
  </>
)
export const OpenFileIcon = icon(
  'open-file',
  <>
    {shape('M7.5 2.5h6L20 9v9.5a3 3 0 0 1-3 3H7.5a3 3 0 0 1-3-3v-13a3 3 0 0 1 3-3z', true)}
    {line('M8 14.5h7.5M12.5 11.2l3.3 3.3-3.3 3.3', 2.4)}
  </>
)
export const DiffIcon = icon(
  'diff',
  <>
    {shape('M7.5 2.5h6L20 9v9.5a3 3 0 0 1-3 3H7.5a3 3 0 0 1-3-3v-13a3 3 0 0 1 3-3z', true)}
    {line('M12.2 8.3v5.4M9.5 11h5.4M9.5 17.3h5.4', 2.3)}
  </>
)
export const BookIcon = icon(
  'book',
  <>
    {shape(
      'M12.9 6.2C14.8 4.8 17.2 4.2 20 4.3a1.5 1.5 0 0 1 1.5 1.5v11.4a1.5 1.5 0 0 1-1.5 1.5c-2.8 0-5.2.6-7.1 2z',
      true
    )}
    {shape(
      'M11.1 6.2C9.2 4.8 6.8 4.2 4 4.3a1.5 1.5 0 0 0-1.5 1.5v11.4a1.5 1.5 0 0 0 1.5 1.5c2.8 0 5.2.6 7.1 2z'
    )}
  </>
)
export const BookmarkPlusIcon = icon(
  'bookmark-plus',
  <>
    {shape(
      'M8 2.5h8a3.2 3.2 0 0 1 3.2 3.2v14.4a1.3 1.3 0 0 1-2 1.1L12 17.9l-5.2 3.3a1.3 1.3 0 0 1-2-1.1V5.7A3.2 3.2 0 0 1 8 2.5z',
      true
    )}
    {line('M12 6.6v7M8.5 10.1h7', 2.5)}
  </>
)
export const TerminalIcon = icon(
  'terminal',
  <>
    {box(2.5, 3.5, 19, 17, 4.5, true)}
    {line('M7 8.8l3.2 3.2L7 15.2M13.2 15.2h3.8', 2.4)}
  </>
)
export const GlobeIcon = icon(
  'globe',
  <>
    {' '}
    {dot(12, 12, 10, true)}
    {line('M12 3.4c-4.8 5-4.8 12.2 0 17.2 4.8-5 4.8-12.2 0-17.2zM3.5 12h17', 2.1)}
  </>
)
export const WrenchIcon = icon(
  'wrench',
  <>
    {line('M12.8 11.2 5.5 18.5', 4.2, true)}
    {line('M19.4 7.4a3.8 3.8 0 1 1-2.8-2.8', 4)}
  </>
)
export const GaugeIcon = icon(
  'gauge',
  <>
    {shape('M2.5 16a9.5 9.5 0 1 1 19 0 2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 16z', true)}
    {line('M12 14.8l3.8-5.3', 2.8)}
  </>
)
export const ShieldIcon = icon(
  'shield',
  <>
    {' '}
    {shape('M12.7 2.7v18.8c5.2-2 7.8-5.5 7.8-10V6.4c0-.7-.4-1.2-1-1.4z', true)}
    {shape('M11.3 2.7v18.8c-5.2-2-7.8-5.5-7.8-10V6.4c0-.7.4-1.2 1-1.4z')}
  </>
)
/** An open hand: wait, and ask. */
export const HandIcon = icon(
  'hand',
  <>
    {line('M8.2 10V5.6M12 10V4M15.8 10V5.6M19.4 11.5V8.8', 2.9, true)}
    {shape(
      'M6.8 11.6h14v3.2a6.9 6.9 0 0 1-6.9 6.9h-1.5a6.9 6.9 0 0 1-5.6-2.9l-3.7-5.1a1.6 1.6 0 0 1 2.4-2.1l1.3 1.2z'
    )}
  </>
)
export const LockIcon = icon(
  'lock',
  <>
    {line('M7.6 11V7.8a4.4 4.4 0 0 1 8.8 0V11', 2.7, true)}
    {box(4, 10.2, 16, 11.3, 3.6)}
  </>
)
/** What a setting does, behind its name. */
export const InfoIcon = icon(
  'info',
  <>
    {dot(12, 12, 10, true)}
    {line('M12 11.7v5', 2.7)}
    {dot(12, 7.4, 1.6)}
  </>
)
export const ClockIcon = icon(
  'clock',
  <>
    {dot(12, 12, 10, true)}
    {line('M12 6.5V12l3.6 2.4', 2.6)}
  </>
)
export const StarIcon = icon(
  'star',
  shape(
    'M11.1 3.2a1 1 0 0 1 1.8 0l2.4 5 5.5.7a1 1 0 0 1 .5 1.7l-4 3.8 1 5.5a1 1 0 0 1-1.5 1.1L12 18.3 7.200 21a1 1 0 0 1-1.5-1.1l1-5.5-4-3.8a1 1 0 0 1 .5-1.7l5.5-.7z'
  )
)
export const ReloadIcon = icon(
  'reload',
  <>
    {line('M19.7 13.5a8 8 0 0 1-14 3.7L4 15.3M3.9 20v-4.7h4.7', 2.6, true)}
    {line('M4.3 10.5a8 8 0 0 1 14-3.7L20 8.7M20.1 4v4.7h-4.7', 2.6)}
  </>
)
export const SyncIcon = icon(
  'sync',
  <>
    {line('M20 16.7H4.5M8.2 13l-3.7 3.7 3.7 3.7', 2.5, true)}
    {line('M4 7.3h15.5M15.8 3.6l3.7 3.7-3.7 3.7', 2.5)}
  </>
)
export const DiscardIcon = icon(
  'discard',
  <>
    {line('M8.5 9h6a5.2 5.2 0 0 1 0 10.4H9', 2.8, true)}
    {line('M8.5 4.5 4 9l4.5 4.5', 2.8)}
  </>
)
/** Git's branch: source control and the branch picker. */
export const BranchIcon = icon(
  'branch',
  <>
    {' '}
    {line('M6 4v16', 2.9, true)}
    {line('M6 16c7 0 12-1.5 12-6.5', 2.7)}
    {dot(18, 6, 3.3)}
  </>
)
export const TagIcon = icon(
  'tag',
  <>
    {shape(
      'M5 2.8h5.8a3 3 0 0 1 2.1.9l7.7 7.7a3 3 0 0 1 0 4.2l-5 5a3 3 0 0 1-4.2 0l-7.7-7.7a3 3 0 0 1-.9-2.1V5A2.2 2.2 0 0 1 5 2.8z',
      true
    )}
    {dot(8.3, 8.3, 2.4)}
  </>
)
export const CloudDownIcon = icon(
  'cloud-down',
  <>
    {shape('M7 17.5a5 5 0 0 1-.8-9.9 6.3 6.3 0 0 1 12-.6 5.3 5.3 0 0 1-.7 10.5z', true)}
    {line('M12 10v10.5M8.5 17.3l3.5 3.5 3.5-3.5', 2.5)}
  </>
)
export const DownloadIcon = icon(
  'download',
  <>
    {line('M4 17v1a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-1', 2.7, true)}
    {line('M12 3.5v11M7.5 10.5l4.5 4.5 4.5-4.5', 2.7)}
  </>
)
export const UploadIcon = icon(
  'upload',
  <>
    {line('M4 17v1a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-1', 2.7, true)}
    {line('M12 15V4M7.5 8l4.5-4.5L16.5 8', 2.7)}
  </>
)
export const TreeIcon = icon(
  'tree',
  <>
    {line('M10 12h10M10 19h10', 2.8, true)}
    {line('M4 5h11', 2.8)}
  </>
)
export const ListIcon = icon(
  'list',
  <>
    {line('M10 5.5h10M10 12h10M10 18.5h10', 2.7, true)}
    {dot(4.6, 5.5, 1.9)}
    {dot(4.6, 12, 1.9)}
    {dot(4.6, 18.5, 1.9)}
  </>
)
export const GridIcon = icon(
  'grid',
  <>
    {box(13.2, 3, 7.8, 7.8, 2.6, true)}
    {box(3, 13.2, 7.8, 7.8, 2.6, true)}
    {box(3, 3, 7.8, 7.8, 2.6)}
    {box(13.2, 13.2, 7.8, 7.8, 2.6)}
  </>
)
export const DotsIcon = icon(
  'dots',
  <>
    {dot(5, 12, 2.1, true)}
    {dot(19, 12, 2.1, true)}
    {dot(12, 12, 2.1)}
  </>
)
/** A row's options menu. */
export const MoreIcon = icon(
  'more',
  <>
    {dot(12, 5, 2.1, true)}
    {dot(12, 19, 2.1, true)}
    {dot(12, 12, 2.1)}
  </>
)
export const SidebarIcon = icon(
  'sidebar',
  <>
    {box(10.5, 4, 11, 16, 3.6, true)}
    {box(2.5, 4, 6.2, 16, 2.8)}
  </>
)
/** The chat folded into the agent orb over the browser. */
export const OrbIcon = icon(
  'orb',
  <>
    {box(2.5, 3.5, 19, 17, 4.5, true)}
    {dot(8.2, 14.8, 3)}
  </>
)
export const SettingsIcon = icon(
  'settings',
  <>
    {' '}
    {line('M3 7h8.5M20 7h1M3 17h1M12.5 17H21', 2.8, true)}
    {dot(15.8, 7, 3.5)}
    {dot(8.2, 17, 3.5)}
  </>
)
export const SparklesIcon = icon(
  'sparkles',
  <>
    {' '}
    {shape(
      'M19 2.5l.9 2.6 2.6.9-2.6.9L19 9.5l-.9-2.6L15.5 6l2.6-.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
      true
    )}
    {shape(
      'M9.5 4.2c.4 0 .7.2.8.6l1.3 4a2 2 0 0 0 1.3 1.3l4 1.3a.8.8 0 0 1 0 1.6l-4 1.3a2 2 0 0 0-1.3 1.3l-1.3 4a.8.8 0 0 1-1.6 0l-1.3-4a2 2 0 0 0-1.3-1.3l-4-1.3a.8.8 0 0 1 0-1.6l4-1.3a2 2 0 0 0 1.3-1.3l1.3-4c.1-.4.4-.6.8-.6z'
    )}
  </>
)
export const SunIcon = icon(
  'sun',
  <>
    {line(
      'M12 2.5v1.2M12 20.3v1.2M2.5 12h1.2M20.3 12h1.2M5.3 5.3l.9.9M17.8 17.8l.9.9M5.3 18.7l.9-.9M17.8 6.2l.9-.9',
      2.5,
      true
    )}
    {dot(12, 12, 4.8)}
  </>
)
export const MoonIcon = icon(
  'moon',
  <>
    {shape('M17.5 2.8l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z', true)}
    {shape('M20.3 14.9A8.9 8.9 0 1 1 9.1 3.7a.8.8 0 0 1 1 1 7.3 7.3 0 0 0 9.2 9.2.8.8 0 0 1 1 1z')}
  </>
)
export const KeyboardIcon = icon(
  'keyboard',
  <>
    {box(2, 5, 20, 14, 4.2, true)}
    {line('M7 9.8h.01M12 9.8h.01M17 9.8h.01M8.5 14.5h7', 2.5)}
  </>
)
export const PhoneIcon = icon(
  'phone',
  <>
    {box(5.5, 1.8, 13, 20.4, 4, true)}
    {box(8, 4.4, 8, 12.4, 1.8)}
  </>
)
export const DesktopIcon = icon(
  'desktop',
  <>
    {line('M12 17v3M8 20.5h8', 2.6, true)}
    {box(2.5, 3.2, 19, 12.6, 3.6)}
  </>
)
/** Show something over the whole window. */
export const ExpandIcon = icon(
  'expand',
  <>
    {line('M10 14l-6 6M14 10l6-6', 2.4, true)}
    {line('M4 14.5V20h5.5M14.5 4H20v5.5', 2.6)}
  </>
)
/** Pages fill the browser panel, at whatever size it has: they fit any device. */
export const FitIcon = icon(
  'fit',
  <>
    {shape(
      'M5.5 4h12a3 3 0 0 1 3 3v.5h-5a3.5 3.5 0 0 0-3.5 3.5v6H5.5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z',
      true
    )}
    {box(13.7, 9.2, 7.8, 12, 2.6)}
  </>
)
export const PlayIcon = icon(
  'play',
  <>
    {dot(12, 12, 10, true)}
    {shape('M9.3 8.3a1 1 0 0 1 1.5-.9l6 3.7a1 1 0 0 1 0 1.8l-6 3.7a1 1 0 0 1-1.5-.9z')}
  </>
)
export const PauseIcon = icon(
  'pause',
  <>
    {dot(12, 12, 10, true)}
    {line('M9.5 8.8v6.4M14.5 8.8v6.4', 2.7)}
  </>
)
/** Music agents make for their videos. */
export const MusicIcon = icon(
  'music',
  <>
    {line('M8.7 17.5V6.7l10.8-2.5v11.3', 2.5, true)}
    {dot(6.4, 17.8, 3.4)}
    {dot(17.2, 15.8, 3.4)}
  </>
)
/** A profile: its own projects, chats and browser logins (Settings → Separate worlds). */
export const ProfileIcon = icon(
  'profile',
  <>
    {dot(12, 12, 10, true)}
    {dot(12, 9.4, 3.2)}
    {shape('M6.3 17.2a5.9 5.9 0 0 1 11.4 0 8 8 0 0 1-11.4 0z')}
  </>
)
/** The persona the agent's main conversation runs as (Claude Code's custom agents). */
export const PersonaIcon = icon(
  'persona',
  <>
    {' '}
    {box(3.8, 14, 16.4, 7.6, 3.8, true)}
    {dot(12, 7.2, 4.6)}
  </>
)
/** The home folder, and the folders in it (the file manager). */
export const HomeIcon = icon(
  'home',
  <>
    {shape('M4.8 11.3 12 5.4l7.2 5.9v6.9a3 3 0 0 1-3 3H7.8a3 3 0 0 1-3-3z', true)}
    {line('M3.5 11 12 4l8.5 7', 2.8)}
  </>
)
export const PhotoIcon = icon(
  'photo',
  <>
    {box(2.5, 3.5, 19, 17, 4.5, true)}
    {line('M6 16.5l3.8-4.5 3 3.3 1.7-1.7 3.5 2.9', 2.4)}
    {dot(15.8, 8.6, 1.7)}
  </>
)
export const MovieIcon = icon(
  'movie',
  <>
    {box(2.5, 3.5, 19, 17, 4.5, true)}
    {shape('M9.3 8.3a1 1 0 0 1 1.5-.9l6 3.7a1 1 0 0 1 0 1.8l-6 3.7a1 1 0 0 1-1.5-.9z')}
  </>
)
export const UsersIcon = icon(
  'users',
  <>
    {dot(16.8, 8, 3.4, true)}
    {shape('M15.9 13.5a5.2 5.2 0 0 1 6.1 5.1 1.9 1.9 0 0 1-1.9 1.9h-2.3v-1a8 8 0 0 0-1.9-6z', true)}
    {dot(8.6, 7.4, 4)}
    {shape(
      'M2 18a5.5 5.5 0 0 1 5.5-5h2.2a5.5 5.5 0 0 1 5.5 5v.4a2.3 2.3 0 0 1-2.3 2.3H4.3A2.3 2.3 0 0 1 2 18.4z'
    )}
  </>
)
