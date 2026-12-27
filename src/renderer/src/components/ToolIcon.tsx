import { Children, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import type { ToolAction } from '../lib/tool-action'

/*
 * One icon per thing a tool call can do, each with the motion of doing it: a
 * page is turned, a key pressed, a branch travelled. A part that moves is in a
 * `move` group; styles.css says how ("Tool icons"), and every motion starts and
 * ends at rest, where the icon stays once its call is over.
 *
 * An icon is a stack of layers, a moving part each its own: the browser moves
 * an HTML element without the page's help, so it stays smooth while an answer
 * streams in, but not a part inside an SVG.
 */

/**
 * The four tones of an icon: the row's text color for what acts, the icon's
 * own color (TINTS), and that color darker and lighter for depth.
 */
type Tone = 'ink' | 'tint' | 'deep' | 'glow'

const area = (tone: Tone, d: string): React.JSX.Element => (
  <path className={'tone-' + tone} d={d} fill="currentColor" />
)
const disc = (tone: Tone, cx: number, cy: number, r: number): React.JSX.Element => (
  <circle className={'tone-' + tone} cx={cx} cy={cy} r={r} fill="currentColor" />
)
const block = (
  tone: Tone,
  x: number,
  y: number,
  width: number,
  height: number,
  rx: number
): React.JSX.Element => (
  <rect className={'tone-' + tone} {...{ x, y, width, height, rx }} fill="currentColor" />
)
const stroke = (tone: Tone, d: string, width = 1.6): React.JSX.Element => (
  <path
    className={'tone-' + tone}
    d={d}
    pathLength={58}
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
  />
)
/** One layer of an icon, on a 24-unit grid. */
const Layer = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <svg width="24" height="24" viewBox="0 0 24 24">
    {children}
  </svg>
)
const Moving = ({
  motion,
  children
}: {
  motion: string
  children: ReactNode
}): React.JSX.Element => (
  <span className={'move move-' + motion}>
    <Layer>{children}</Layer>
  </span>
)
const move = (motion: string, ...parts: ReactNode[]): React.JSX.Element => (
  <Moving motion={motion}>{...parts}</Moving>
)

/** A window with its title bar and three buttons, for what happens in one. */
const WINDOW = (
  <>
    {block('deep', 1.5, 2.8, 21, 18.4, 3.8)}
    {area('tint', 'M5.3 2.8h13.4a3.8 3.8 0 0 1 3.8 3.8v1.6h-21V6.6a3.8 3.8 0 0 1 3.8-3.8z')}
    {disc('ink', 5, 5.6, 0.95)}
    {disc('ink', 8, 5.6, 0.95)}
    {disc('ink', 11, 5.6, 0.95)}
  </>
)
/** A sheet of paper with its corner folded. */
const PAPER = (
  <>
    {area('tint', 'M7 1.8h7.2L20 7.6v11.6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V4.8a3 3 0 0 1 3-3z')}
    {area('glow', 'M14.2 1.8 20 7.6h-3.8a2 2 0 0 1-2-2z')}
  </>
)
const BUBBLE = (
  <>
    {area(
      'deep',
      'M6 4.4h12a3.8 3.8 0 0 1 3.8 3.8v6.6a3.8 3.8 0 0 1-3.8 3.8h-6l-4.4 3.5a.9.9 0 0 1-1.4-.7v-2.8A3.8 3.8 0 0 1 2.2 14.8V8.2A3.8 3.8 0 0 1 6 4.4z'
    )}
    {area(
      'tint',
      'M6 2h12a3.8 3.8 0 0 1 3.8 3.8v6.6a3.8 3.8 0 0 1-3.8 3.8h-6l-4.4 3.5a.9.9 0 0 1-1.4-.7v-2.8a3.8 3.8 0 0 1-4-3.8V5.8A3.8 3.8 0 0 1 6 2z'
    )}
  </>
)
const POINTER = 'M0 0l10.4 3.9a.9.9 0 0 1 0 1.7L6.6 7l-1.4 3.8a.9.9 0 0 1-1.7 0z'
const pointer = (x: number, y: number): React.JSX.Element => (
  <g transform={'translate(' + x + ' ' + y + ')'}>
    <path
      className="tone-deep"
      d={POINTER}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinejoin="round"
    />
    {area('ink', POINTER)}
  </g>
)

const DRAWINGS: Record<ToolAction, ReactNode> = {
  // The browser.
  open: (
    <>
      {disc('tint', 12, 12, 10.2)}
      {area(
        'deep',
        'M12 22.2A10.2 10.2 0 0 0 18.6 4.2 12.4 12.4 0 0 1 6.4 20.5a10.2 10.2 0 0 0 5.6 1.7z'
      )}
      {move(
        'turn',
        area(
          'ink',
          'M6.4 6.6c1.7-2 4.6-2.4 5.4-1.1.8 1.4-1 2-1.2 3.3-.2 1.4-1.7 1-2.3 2-.6 1.1-2 .9-2.6-.3-.6-1.2-.3-2.8.700-3.9z'
        ),
        area(
          'ink',
          'M13.4 10.6c1.9-.9 5-.1 5.1 1.9.1 2.3-1.9 5.4-3.6 5.4-1.5 0-1-2.2-1.7-3.5-.7-1.3-1.2-3.1.2-3.8z'
        ),
        area('ink', 'M6.2 14.3c1.2-.1 2.3.9 2.1 2.1-.2 1.1-1.2 1.3-1.9.6-.7-.8-1.2-2.6-.2-2.7z')
      )}
      {stroke('glow', 'M5.2 7.4A8.3 8.3 0 0 1 8.6 4.4', 1.3)}
    </>
  ),
  look: (
    <>
      {area(
        'ink',
        'M12 5.2C6.4 5.2 2.8 9.3 1.4 12.6 2.8 15.9 6.4 20 12 20s9.2-4.1 10.6-7.4C21.2 9.3 17.6 5.2 12 5.2z'
      )}
      {move(
        'glance',
        disc('tint', 12, 12.6, 5),
        disc('deep', 12, 12.6, 2.6),
        disc('glow', 13.7, 10.9, 1.2)
      )}
      {stroke('tint', 'M5.2 5.4 4 3.6M9.4 3.5l-.6-2M14.6 3.5l.6-2M18.8 5.4 20 3.6', 1.6)}
    </>
  ),
  screenshot: (
    <>
      {block('ink', 4.3, 3.6, 4.4, 3, 1.2)}
      {area(
        'tint',
        'M9.3 3.6h5.4L16.4 6H18.5A3.7 3.7 0 0 1 22.2 9.7v7a3.7 3.7 0 0 1-3.7 3.7h-13a3.7 3.7 0 0 1-3.7-3.7v-7A3.7 3.7 0 0 1 5.5 6h2.1z'
      )}
      {area('deep', 'M1.8 13h20.4v3.7a3.7 3.7 0 0 1-3.7 3.7h-13a3.7 3.7 0 0 1-3.7-3.7z')}
      {block('glow', 17, 8.3, 3, 1.9, 0.8)}
      {disc('ink', 12, 13, 5.4)}
      {move(
        'shutter',
        disc('deep', 12, 13, 3.8),
        disc('tint', 12, 13, 2.3),
        disc('ink', 13.2, 11.8, 0.9)
      )}
    </>
  ),
  click: (
    <>
      {block('deep', 1.5, 5.7, 17.5, 9, 3.4)}
      {move('press', block('tint', 1.5, 3.5, 17.5, 9, 3.4), stroke('glow', 'M5.5 8h6', 1.9))}
      {move('tap', pointer(11, 10))}
      {move('burst', stroke('ink', 'M20.6 8.6l1.8-1M21 5l1.2-1.9', 1.6))}
    </>
  ),
  point: (
    <>
      {disc('deep', 16, 16, 6.4)}
      {disc('tint', 16, 16, 4.4)}
      {disc('glow', 16, 16, 1.7)}
      {move('reach', pointer(2.5, 2.5))}
    </>
  ),
  type: (
    <>
      {block('tint', 1.5, 5, 21, 14, 3.8)}
      {block('deep', 3.2, 6.7, 17.6, 10.6, 2.4)}
      {move(
        'grow',
        stroke('ink', 'M5.4 14.8l2.2-5.8 2.2 5.8M6.2 12.9h2.8', 1.5),
        stroke('ink', 'M12 8.9v5.9M12 12.7a1.5 1.5 0 1 1 0 .8', 1.5)
      )}
      {move('caret', stroke('glow', 'M18 9v6', 1.8))}
    </>
  ),
  key: (
    <>
      {block('deep', 1.3, 5, 21.4, 14.5, 3.4)}
      {block('tint', 3.6, 7.3, 3.4, 2.9, 0.9)}
      {block('tint', 8.1, 7.3, 3.4, 2.9, 0.9)}
      {block('tint', 12.6, 7.3, 3.4, 2.9, 0.9)}
      {block('tint', 17.1, 7.3, 3.4, 2.9, 0.9)}
      {block('tint', 3.6, 11.3, 5, 2.9, 0.9)}
      {block('tint', 15.5, 11.3, 5, 2.9, 0.9)}
      {block('tint', 6.5, 15.1, 11, 2.3, 0.9)}
      {move('press', block('ink', 9.7, 10.6, 4.7, 3.6, 1.1))}
    </>
  ),
  scroll: (
    <>
      {block('tint', 5.3, 1.8, 13.4, 20.4, 6.6)}
      {area('deep', 'M5.3 11.2h13.4v4.4a6.6 6.6 0 0 1-6.6 6.6h-.2a6.6 6.6 0 0 1-6.6-6.6z')}
      {stroke('deep', 'M12 2.5v8', 1.3)}
      {move('wheel', block('ink', 10.6, 5, 2.8, 5, 1.4))}
      {stroke('glow', 'M7.7 8.5A4.3 4.3 0 0 1 9 4.9', 1.2)}
    </>
  ),
  drag: (
    <>
      <rect
        className="tone-tint"
        x={2.3}
        y={2.3}
        width={11}
        height={11}
        rx={3}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeDasharray="2.6 2"
      />
      {move(
        'drag',
        block('deep', 8, 9, 13.5, 12.5, 3.4),
        block('tint', 8, 7.5, 13.5, 12.5, 3.4),
        disc('glow', 11.4, 11, 1),
        disc('glow', 14.7, 11, 1),
        pointer(13.5, 12.5)
      )}
    </>
  ),
  back: (
    <>
      {disc('deep', 12, 13, 9.7)}
      {disc('tint', 12, 11.5, 9.7)}
      {move('left', stroke('ink', 'M17 11.5H7.4M11.3 7.4 7.2 11.5l4.1 4.1', 2.2))}
    </>
  ),
  reload: (
    <>
      {disc('deep', 12, 13, 9.7)}
      {disc('tint', 12, 11.5, 9.7)}
      {move(
        'whirl',
        stroke('ink', 'M16.9 11.5a4.9 4.9 0 1 1-1.5-3.5l1.6 1.5M17.1 6.3v3.3h-3.3', 2)
      )}
    </>
  ),
  wait: move(
    'flip',
    area(
      'deep',
      'M6 3h12v3.2c0 2.7-2.7 4.3-4.1 5.8 1.4 1.5 4.1 3.1 4.1 5.8V21H6v-3.2c0-2.7 2.7-4.3 4.1-5.8C8.7 10.5 6 8.9 6 6.2z'
    ),
    area('tint', 'M7.9 6.7h8.2c-.6 1.7-2.7 2.9-4.1 4.5-1.4-1.6-3.5-2.8-4.1-4.5z'),
    stroke('tint', 'M12 11v6', 1.2),
    area('tint', 'M7.7 19.5c.2-2.2 2.6-3.2 4.3-4 1.7.8 4.1 1.8 4.3 4z'),
    block('ink', 4, 1.5, 16, 2.9, 1.4),
    block('ink', 4, 19.6, 16, 2.9, 1.4),
    stroke('glow', 'M7.8 5.7c.1.8.4 1.4.9 2', 1.1)
  ),
  tabs: (
    <>
      {block('deep', 9.5, 2.8, 6.6, 7, 2)}
      {block('deep', 15.7, 2.8, 6.6, 7, 2)}
      {area(
        'tint',
        'M4 2.8h3.2a2 2 0 0 1 2 2v2h10.1a3.2 3.2 0 0 1 3.2 3.2v8a3.2 3.2 0 0 1-3.2 3.2H4.7A3.2 3.2 0 0 1 1.5 18V5.3A2.5 2.5 0 0 1 4 2.8z'
      )}
      {block('deep', 4, 9.4, 16, 2.5, 1.2)}
      {stroke('glow', 'M5 14.9h9M5 17.9h5.5', 1.4)}
      {move('slide', block('ink', 3.2, 4.5, 4.3, 1.8, 0.9))}
    </>
  ),
  upload: (
    <>
      {area(
        'deep',
        'M6.8 19.5a5.3 5.3 0 0 1-.7-10.5A6.6 6.6 0 0 1 18.6 9.5a5.05 5.05 0 0 1-.8 10z'
      )}
      {area(
        'tint',
        'M6.8 17.3a5.3 5.3 0 0 1-.7-10.5A6.6 6.6 0 0 1 18.6 7.3a5.05 5.05 0 0 1-.8 10z'
      )}
      {stroke('glow', 'M8.2 7.2a4.4 4.4 0 0 1 3-2.6', 1.2)}
      {move('up', stroke('ink', 'M12 20.8V11.2M8.4 14.4 12 10.8l3.6 3.6', 2.2))}
    </>
  ),
  download: (
    <>
      {area('deep', 'M4.6 9.5h14.8l2.8 6v3a3.4 3.4 0 0 1-3.4 3.4H5.2a3.4 3.4 0 0 1-3.4-3.4v-3z')}
      {area(
        'tint',
        'M1.8 14.9h5.4l1.5 2.4h6.6l1.5-2.4h5.4v3.7a3.4 3.4 0 0 1-3.4 3.4H5.2a3.4 3.4 0 0 1-3.4-3.4z'
      )}
      {disc('glow', 18.9, 19.4, 1)}
      {move('down', stroke('ink', 'M12 2v10.6M8.2 9l3.8 3.8L15.8 9', 2.2))}
    </>
  ),
  resize: (
    <>
      {block('deep', 5, 5.2, 14, 13.6, 2.8)}
      {area('tint', 'M7.8 5.2h8.4A2.8 2.8 0 0 1 19 8v1.2H5V8a2.8 2.8 0 0 1 2.8-2.8z')}
      {stroke('glow', 'M8 12.5h8M8 15.4h4.5', 1.4)}
      {move('grow-out', stroke('ink', 'M17.2 2h4.9v4.9', 2))}
      {move('grow-in', stroke('ink', 'M6.8 22H1.9v-4.9', 2))}
    </>
  ),
  code: (
    <>
      {WINDOW}
      {stroke('glow', 'M13.2 11l-2.4 7.4', 1.5)}
      {move('left', stroke('ink', 'M8 11.7 5 14.7l3 3', 1.8))}
      {move('right', stroke('ink', 'M16 11.7l3 3-3 3', 1.8))}
    </>
  ),
  bug: move(
    'wiggle',
    stroke(
      'ink',
      'M9.6 5.4 7.8 2.6M14.4 5.4l1.8-2.8M6.4 11.2 2.7 9M17.6 11.2 21.3 9M6 14.7H2M18 14.7h4M6.7 18l-3.2 2.5M17.3 18l3.2 2.5',
      1.5
    ),
    area('ink', 'M7.6 8.2a4.4 4.4 0 0 1 8.8 0z'),
    area('tint', 'M6.2 9.3h11.6v6.4a5.8 5.8 0 0 1-11.6 0z'),
    stroke('deep', 'M12 9.3v11.9', 1.3),
    disc('deep', 9.2, 12.8, 1.2),
    disc('deep', 14.8, 12.8, 1.2),
    disc('deep', 9.5, 16.8, 1),
    disc('deep', 14.5, 16.8, 1)
  ),
  network: (
    <>
      {block('deep', 2.5, 1.8, 8.5, 20.4, 4.2)}
      {block('deep', 13, 1.8, 8.5, 20.4, 4.2)}
      {move('fall', stroke('tint', 'M17.25 5.5v12.5M14.9 15.7l2.35 2.4 2.35-2.4', 2))}
      {move('rise', stroke('ink', 'M6.75 18.5V6M4.4 8.3l2.35-2.4 2.35 2.4', 2))}
    </>
  ),
  mark: (
    <>
      {block('deep', 1.5, 3.3, 21, 17.4, 3.4)}
      {area(
        'tint',
        'M1.5 17.3l5.3-6a1.5 1.5 0 0 1 2.3.1l3.2 4.1 1.8-1.9a1.5 1.5 0 0 1 2.2.1l5.4 6.1a3.4 3.4 0 0 1-2.6 1H4.9a3.4 3.4 0 0 1-3.4-3.4z'
      )}
      {disc('glow', 16.5, 8.8, 1.9)}
      {move('trace', stroke('ink', 'M16.5 4.3a4.5 4.5 0 1 1-.01 0', 1.8))}
    </>
  ),
  record: (
    <>
      {disc('deep', 6.3, 5.7, 3.6)}
      {disc('deep', 13.2, 5.2, 4.1)}
      {disc('ink', 6.3, 5.7, 1.2)}
      {disc('ink', 13.2, 5.2, 1.4)}
      {area('deep', 'M17 13.2l4.3-2.7a.9.9 0 0 1 1.4.8v7.4a.9.9 0 0 1-1.4.8L17 16.8z')}
      {block('tint', 1.5, 9, 16.5, 12, 3.3)}
      {stroke('glow', 'M10.5 13h4.2M10.5 16.3h4.2', 1.4)}
      {move('blink', disc('ink', 6.2, 15, 2.2))}
    </>
  ),
  // The phone.
  phone: (
    <>
      {block('tint', 4.8, 1.3, 14.4, 21.4, 3.8)}
      {block('deep', 6.4, 3.9, 11.2, 15.2, 1.6)}
      {stroke('ink', 'M10.7 2.6h2.6M10.3 20.9h3.4', 1)}
      {block('tint', 7.9, 5.5, 3.5, 3.5, 1.1)}
      {block('tint', 12.6, 5.5, 3.5, 3.5, 1.1)}
      {block('tint', 7.9, 10.1, 3.5, 3.5, 1.1)}
      {move('shutter', block('ink', 12.4, 9.9, 3.9, 3.9, 1.2))}
      {block('glow', 7.9, 15, 8.2, 2.3, 1.1)}
    </>
  ),
  // Files.
  read: (
    <>
      {area(
        'deep',
        'M1.2 6.6a1.6 1.6 0 0 1 1.6-1.6h18.4a1.6 1.6 0 0 1 1.6 1.6v12.6a1.6 1.6 0 0 1-1.6 1.6h-6.6c-.9 0-1.3 1-2.6 1s-1.7-1-2.6-1H2.8a1.6 1.6 0 0 1-1.6-1.6z'
      )}
      {area(
        'glow',
        'M12.5 5.3C14.5 3.5 17 2.8 20 2.9a1.2 1.2 0 0 1 1.2 1.2v12.7A1.2 1.2 0 0 1 20 18c-3-.1-5.5.6-7.5 2.3z'
      )}
      {area(
        'ink',
        'M11.5 5.3C9.5 3.5 7 2.8 4 2.9a1.2 1.2 0 0 0-1.2 1.2v12.7A1.2 1.2 0 0 0 4 18c3-.1 5.5.6 7.5 2.3z'
      )}
      {stroke(
        'tint',
        'M14.7 8.4c1.3-.8 2.7-1.2 4.2-1.3M14.7 11.7c1.3-.8 2.7-1.2 4.2-1.3M14.7 15c1.3-.8 2.7-1.2 4.2-1.3',
        1.2
      )}
      {stroke(
        'tint',
        'M9.3 8.4C8 7.6 6.6 7.2 5.1 7.1M9.3 11.7c-1.3-.8-2.7-1.2-4.2-1.3M9.3 15c-1.3-.8-2.7-1.2-4.2-1.3',
        1.2
      )}
      {move(
        'page',
        area(
          'ink',
          'M11.5 5.3C9.5 3.5 7 2.8 4 2.9a1.2 1.2 0 0 0-1.2 1.2v12.7A1.2 1.2 0 0 0 4 18c3-.1 5.5.6 7.5 2.3z'
        ),
        stroke(
          'tint',
          'M9.3 8.4C8 7.6 6.6 7.2 5.1 7.1M9.3 11.7c-1.3-.8-2.7-1.2-4.2-1.3M9.3 15c-1.3-.8-2.7-1.2-4.2-1.3',
          1.2
        )
      )}
    </>
  ),
  edit: (
    <>
      {block('deep', 2, 2.5, 16, 19.5, 3.2)}
      {stroke('tint', 'M5.5 7h9M5.5 10.5h6', 1.6)}
      {move('grow', stroke('glow', 'M5.5 18.3h4.2', 1.6))}
      {move(
        'scribble',
        area('tint', 'M19.3 5.3a2 2 0 0 1 2.8 2.8l-1.1 1.2-2.9-2.9z'),
        area('ink', 'M17.4 7.1l2.9 2.9-7.2 7.2-2.9-2.9z'),
        area('glow', 'M9.6 15l2.8 2.8-3.5 1a.5.5 0 0 1-.6-.6z')
      )}
    </>
  ),
  write: (
    <>
      {PAPER}
      {stroke('deep', 'M7.5 10h6M7.5 13.3h3.5', 1.6)}
      {disc('deep', 17, 17, 6.2)}
      {move('pop', disc('ink', 17, 17, 4.9), stroke('tint', 'M17 14.7v4.6M14.7 17h4.6', 1.8))}
    </>
  ),
  search: (
    <>
      {block('deep', 2, 2, 15, 19.5, 3.2)}
      {stroke('tint', 'M5.3 6.3h8.4M5.3 9.7h5M5.3 13.1h4M5.3 16.5h6', 1.6)}
      {move(
        'roam',
        stroke('ink', 'M18.6 18.3l3.2 3.3', 2.8),
        disc('ink', 15.3, 14.8, 5.4),
        disc('tint', 15.3, 14.8, 3.6),
        stroke('glow', 'M13.5 14.4a2 2 0 0 1 1.5-1.5', 1.2)
      )}
    </>
  ),
  list: (
    <>
      {area(
        'deep',
        'M1.8 6a3 3 0 0 1 3-3h4a2.4 2.4 0 0 1 1.8.8L12 5.4h7.2a3 3 0 0 1 3 3V17a3 3 0 0 1-3 3H4.8a3 3 0 0 1-3-3z'
      )}
      {block('ink', 4.5, 7, 15, 9, 1.4)}
      {stroke('deep', 'M7 9.3h7', 1.2)}
      {move(
        'flap',
        area(
          'tint',
          'M1.8 13.4a2.4 2.4 0 0 1 2.4-2.4h15.6a2.4 2.4 0 0 1 2.4 2.4v4.4a3.2 3.2 0 0 1-3.2 3.2H5a3.2 3.2 0 0 1-3.2-3.2z'
        ),
        stroke('glow', 'M5 13.6h5.5', 1.3)
      )}
    </>
  ),
  delete: (
    <>
      {area('tint', 'M4.8 8h14.4l-1 11.4a3.2 3.2 0 0 1-3.2 2.9H9a3.2 3.2 0 0 1-3.2-2.9z')}
      {area('deep', 'M4.8 8h14.4l-.2 2.5H5z')}
      {stroke('deep', 'M9 13l.4 6M12 13v6M15 13l-.4 6', 1.5)}
      {move(
        'lid',
        block('ink', 2.8, 4.5, 18.4, 2.8, 1.4),
        stroke('ink', 'M9.3 4.3V3.5a1.3 1.3 0 0 1 1.3-1.3h2.8a1.3 1.3 0 0 1 1.3 1.3v.8', 1.6)
      )}
    </>
  ),
  move: (
    <>
      {block('deep', 1.5, 4, 9.5, 16, 2.6)}
      {stroke('tint', 'M4 8h4.5M4 11.2h3M4 14.4h4.5', 1.4)}
      <rect
        className="tone-tint"
        x={15}
        y={4.8}
        width={7.5}
        height={14.4}
        rx={2.2}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeDasharray="2.6 2"
      />
      {move('right', stroke('ink', 'M9.5 12h8.7M15 8.6l3.4 3.4-3.4 3.4', 2.2))}
    </>
  ),
  // Commands.
  command: (
    <>
      {WINDOW}
      {stroke('ink', 'M5 11.3l2.9 2.7L5 16.7', 1.9)}
      {stroke('glow', 'M12 11.8h6.5', 1.4)}
      {move('caret', stroke('ink', 'M10.8 17h4.2', 1.9))}
    </>
  ),
  git: (
    <>
      {stroke('tint', 'M6.3 5.5v13M6.3 15.5c0-4.6 11.4-2.4 11.4-7', 2.2)}
      {stroke('deep', 'M17.7 8.5v10', 2.2)}
      {move('swell-1', disc('ink', 6.3, 18.8, 3.4), disc('deep', 6.3, 18.8, 1.4))}
      {move('swell-2', disc('ink', 6.3, 5.2, 3.4), disc('deep', 6.3, 5.2, 1.4))}
      {move('swell-3', disc('ink', 17.7, 7, 3.4), disc('tint', 17.7, 7, 1.5))}
      {disc('tint', 17.7, 19, 2.6)}
    </>
  ),
  test: (
    <>
      {area('deep', 'M8.7 3h6.6v6.3l5.3 8.3a3 3 0 0 1-2.5 4.7H5.9a3 3 0 0 1-2.5-4.7l5.3-8.3z')}
      {area(
        'tint',
        'M6.6 12.7c1.8-1 3.6.9 5.4.2 1.8-.7 3.6-.9 5.4-.2l3.2 4.9a3 3 0 0 1-2.5 4.7H5.9a3 3 0 0 1-2.5-4.7z'
      )}
      {block('ink', 7.3, 1.5, 9.4, 2.5, 1.2)}
      {stroke('glow', 'M10.6 5.7v3.9', 1.2)}
      {move('step-1', disc('ink', 8.6, 18.3, 1.6))}
      {move('step-2', disc('ink', 14.3, 18.9, 1.3))}
      {move('step-3', disc('glow', 12.3, 15.5, 1.3))}
    </>
  ),
  install: (
    <>
      {area('tint', 'M2.5 11.2 12 14.8v7.7l-8.3-3.3a1.9 1.9 0 0 1-1.2-1.7z')}
      {area('deep', 'M21.5 11.2 12 14.8v7.7l8.3-3.3a1.9 1.9 0 0 0 1.2-1.7z')}
      {area('glow', 'M2.5 11.2 12 7.7l9.5 3.5L12 14.8z')}
      {area('tint', 'M1 13.7l1.5-2.5L12 14.8l-2 2.6zM23 13.7l-1.5-2.5L12 14.8l2 2.6z')}
      {move('down', stroke('ink', 'M12 1.5v8.3M8.8 6.9 12 10.1l3.2-3.2', 2.2))}
    </>
  ),
  build: (
    <>
      {block('tint', 1.5, 16.8, 10, 5.2, 1.3)}
      {block('deep', 12.5, 16.8, 10, 5.2, 1.3)}
      {block('deep', 1.5, 10.6, 4.6, 5.2, 1.3)}
      {block('tint', 7.1, 10.6, 10, 5.2, 1.3)}
      {block('deep', 18.1, 10.6, 4.4, 5.2, 1.3)}
      {stroke('glow', 'M4 18.7h3.5M9.6 12.5h3.5', 1.1)}
      {move('land', block('ink', 4, 4.4, 10, 5.2, 1.3), stroke('tint', 'M6.5 6.3H10', 1.1))}
    </>
  ),
  server: (
    <>
      {block('tint', 1.8, 2, 20.4, 9.3, 2.8)}
      {block('tint', 1.8, 12.7, 20.4, 9.3, 2.8)}
      {block('deep', 3.7, 4, 8.6, 5.3, 1.5)}
      {block('deep', 3.7, 14.7, 8.6, 5.3, 1.5)}
      {stroke('deep', 'M15 5v3.3M17.4 5v3.3M19.8 5v3.3M15 15.7V19M17.4 15.7V19M19.8 15.7V19', 1.2)}
      {move('caret', disc('ink', 6.1, 6.65, 1.2))}
      {disc('glow', 9.6, 6.65, 1.2)}
      {disc('glow', 6.1, 17.35, 1.2)}
      {move('blink', disc('ink', 9.6, 17.35, 1.2))}
    </>
  ),
  background: (
    <>
      {block('deep', 6.3, 7, 11.4, 10, 2.2)}
      {area('tint', 'M8.5 7h7a2.2 2.2 0 0 1 2.2 2.2v.6H6.3v-.6A2.2 2.2 0 0 1 8.5 7z')}
      {stroke('glow', 'M8.7 12l1.5 1.4-1.5 1.4M12.2 14.8h2.6', 1.3)}
      {move('spin', stroke('ink', 'M12 2a10 10 0 0 1 10 10M12 22A10 10 0 0 1 2 12', 2.1))}
    </>
  ),
  stop: (
    <>
      {area(
        'deep',
        'M8 3.2h8a2 2 0 0 1 1.4.6l3.9 3.9a2 2 0 0 1 .6 1.4v8a2 2 0 0 1-.6 1.4L17.4 22a2 2 0 0 1-1.4.6H8a2 2 0 0 1-1.4-.6l-3.9-3.5a2 2 0 0 1-.6-1.4v-8a2 2 0 0 1 .6-1.4l3.9-3.9A2 2 0 0 1 8 3.2z'
      )}
      {area(
        'tint',
        'M8 1.5h8a2 2 0 0 1 1.4.6L21.3 6a2 2 0 0 1 .6 1.4v8a2 2 0 0 1-.6 1.4l-3.9 3.9a2 2 0 0 1-1.4.6H8a2 2 0 0 1-1.4-.6l-3.9-3.9a2 2 0 0 1-.6-1.4v-8A2 2 0 0 1 2.7 6l3.9-3.9A2 2 0 0 1 8 1.5z'
      )}
      {stroke('glow', 'M4.6 8.5 8.7 4.4', 1.2)}
      {move('shutter-up', block('ink', 8, 7.4, 8, 8, 1.8))}
    </>
  ),
  // The web.
  page: (
    <>
      {PAPER}
      {block('deep', 6.7, 5.2, 5.5, 4.8, 1.2)}
      {area('glow', 'M6.9 9.6l1.7-2 1.2 1.2.7-.6 1.5 1.5z')}
      {move('line-1', stroke('ink', 'M7.3 12.9h9.4', 1.6))}
      {move('line-2', stroke('ink', 'M7.3 15.9h9.4', 1.6))}
      {move('line-3', stroke('ink', 'M7.3 18.9h5', 1.6))}
    </>
  ),
  'web-search': (
    <>
      {stroke('deep', 'M17 17l4.3 4.3', 4)}
      {stroke('ink', 'M17.5 17.5l3.8 3.8', 2.6)}
      {disc('ink', 10.3, 10.3, 9)}
      {disc('tint', 10.3, 10.3, 7)}
      {stroke('glow', 'M3.9 10.3h12.8', 1.3)}
      {move(
        'turn-small',
        stroke('glow', 'M10.3 3.7c-3.7 4-3.7 9.2 0 13.2 3.7-4 3.7-9.2 0-13.2z', 1.3)
      )}
      {stroke('deep', 'M5.1 6.9h10.4M5.1 13.7h10.4', 1)}
    </>
  ),
  // The chats, and the agent's own.
  message: (
    <>
      {BUBBLE}
      {stroke('glow', 'M5.2 5.7c.2-.4.6-.700 1-.700h3', 1.2)}
      {move('step-1', disc('ink', 7.5, 9.2, 1.6))}
      {move('step-2', disc('ink', 12, 9.2, 1.6))}
      {move('step-3', disc('ink', 16.5, 9.2, 1.6))}
    </>
  ),
  'new-chat': (
    <>
      {BUBBLE}
      {stroke('deep', 'M6 6.4h6.5M6 9.4h4M6 12.2h5.5', 1.4)}
      {disc('deep', 17.5, 16.5, 6)}
      {move(
        'pop',
        disc('ink', 17.5, 16.5, 4.7),
        stroke('tint', 'M17.5 14.3v4.4M15.3 16.5h4.4', 1.8)
      )}
    </>
  ),
  speak: (
    <>
      {block('deep', 1.5, 8, 6, 8, 2)}
      {area('ink', 'M6 8.2l5.2-4.3a1 1 0 0 1 1.6.8v14.6a1 1 0 0 1-1.6.8L6 15.8z')}
      {stroke('tint', 'M4 10.7v2.6', 1.3)}
      {move('bar-1', stroke('tint', 'M15.5 9.3v5.4', 1.9))}
      {move('bar-2', stroke('tint', 'M18.5 6.8v10.4', 1.9))}
      {move('bar-3', stroke('glow', 'M21.5 9.8v4.4', 1.9))}
    </>
  ),
  timer: (
    <>
      {stroke('deep', 'M6.3 19.5 4.3 22M17.7 19.5l2 2.5', 2.2)}
      {area('ink', 'M2.3 7.8a4.1 4.1 0 0 1 6.2-5zM21.7 7.8a4.1 4.1 0 0 0-6.2-5z')}
      {disc('tint', 12, 12.8, 9)}
      {disc('deep', 12, 12.8, 6.8)}
      {stroke('glow', 'M12 7.4v.6M17.4 12.8h-.6M12 18.2v-.6M6.6 12.8h.6', 1.2)}
      {stroke('ink', 'M12 12.8h2.8', 1.7)}
      {move('clock', stroke('ink', 'M12 12.8V9.2', 1.7))}
      {disc('ink', 12, 12.8, 1.1)}
    </>
  ),
  bot: (
    <>
      {stroke('deep', 'M12 3v3.5', 1.8)}
      {disc('ink', 12, 2.5, 1.7)}
      {block('deep', 0.8, 10.5, 4, 6, 1.7)}
      {block('deep', 19.2, 10.5, 4, 6, 1.7)}
      {block('tint', 3, 5.8, 18, 16, 4.6)}
      {block('deep', 5.5, 9, 13, 6.8, 3.3)}
      {move('eyes', disc('ink', 9, 12.4, 1.5), disc('ink', 15, 12.4, 1.5))}
      {stroke('glow', 'M9.8 18.7h4.4', 1.4)}
    </>
  ),
  music: (
    <>
      {disc('deep', 11, 13, 9.5)}
      {stroke('tint', 'M11 6.3a6.7 6.7 0 0 1 6.7 6.7M11 19.7A6.7 6.7 0 0 1 4.3 13', 1.2)}
      {disc('tint', 11, 13, 3.6)}
      {disc('ink', 11, 13, 1.1)}
      {move(
        'wiggle',
        area('ink', 'M16.2 3.2l5.6-1.5a.8.8 0 0 1 1 .8v2.3l-5 1.4v6.3a2.7 2.7 0 1 1-1.6-2.4z')
      )}
    </>
  ),
  agent: (
    <>
      {move(
        'step-2',
        disc('deep', 17.5, 8, 3.4),
        area('deep', 'M13 20v-2.6c0-3 2-4.8 4.7-4.8s5.1 1.9 5.1 5.2c0 1.3-.8 2.2-2.2 2.2z')
      )}
      {move(
        'step-1',
        area(
          'tint',
          'M1.2 19.4c0-4 3.2-6.4 7.3-6.4s7.3 2.4 7.3 6.4c0 1.5-1 2.5-2.5 2.5H3.7c-1.5 0-2.5-1-2.5-2.5z'
        ),
        area('glow', 'M6 13.3h5l-2.5 3.7z'),
        disc('ink', 8.5, 7, 4.6),
        disc('tint', 7, 7.2, 0.8),
        disc('tint', 10, 7.2, 0.8)
      )}
    </>
  ),
  tools: (
    <>
      {move(
        'wiggle',
        stroke('ink', 'M12 12 8.5 4.8', 2.8),
        stroke('ink', 'M9.9 2.3a2.7 2.7 0 1 1-3.6 1.9', 1.9),
        stroke('glow', 'M15 11l1.2-8', 2.4)
      )}
      {block('deep', 1.5, 8.7, 21, 5.5, 2.2)}
      {area('tint', 'M1.5 13h21v6a3 3 0 0 1-3 3h-15a3 3 0 0 1-3-3z')}
      {block('ink', 9.8, 11.7, 4.4, 4, 1.2)}
      {stroke('glow', 'M4.7 18.7h3.5', 1.2)}
    </>
  ),
  todo: (
    <>
      {block('tint', 3, 2.8, 18, 19.4, 3.4)}
      {block('deep', 5.2, 5.6, 13.6, 14.4, 1.8)}
      {block('ink', 8.2, 1.3, 7.6, 3.9, 1.5)}
      {stroke('glow', 'M12.3 9.3h4M12.3 12.9h4M12.3 16.5h3', 1.3)}
      {move('step-1', stroke('ink', 'M7.3 9.3l1 1 1.7-2', 1.4))}
      {move('step-2', stroke('ink', 'M7.3 12.9l1 1 1.7-2', 1.4))}
      {move('step-3', stroke('ink', 'M7.3 16.5l1 1 1.7-2', 1.4))}
    </>
  ),
  skill: (
    <>
      {stroke('deep', 'M3.7 20.3 13 11', 3.8)}
      {stroke('ink', 'M11.3 12.7 13 11', 3.8)}
      {move(
        'twinkle',
        area(
          'tint',
          'M16 1.2l1.7 4.2a1.8 1.8 0 0 0 1 1L22.9 8.1l-4.2 1.7a1.8 1.8 0 0 0-1 1L16 15l-1.7-4.2a1.8 1.8 0 0 0-1-1L9.1 8.1l4.2-1.7a1.8 1.8 0 0 0 1-1z'
        )
      )}
      {move('step-2', area('glow', 'M6.5 3.3l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z'))}
      {move('step-3', area('glow', 'M18.5 16.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z'))}
    </>
  ),
  plan: (
    <>
      {area('tint', 'M1.5 6.2A1.5 1.5 0 0 1 2.5 4.8L8.3 3v16l-5.3 2a1.1 1.1 0 0 1-1.5-1z')}
      {area('deep', 'M8.3 3l7.4 2.2v16L8.3 19z')}
      {area('tint', 'M15.7 5.2 21 3.3a1.1 1.1 0 0 1 1.5 1V18a1.5 1.5 0 0 1-1 1.4l-5.8 1.8z')}
      <path
        className="tone-ink"
        d="M5 16.5c2.5-4 6 1.5 8.5-2 1-1.5 2.3-2.5 3.8-3"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeDasharray="1.8 2.2"
      />
      {move(
        'swell-3',
        area(
          'ink',
          'M17.5 1.8a4 4 0 0 1 4 4c0 2.7-2.7 4.5-4 6.2-1.3-1.7-4-3.5-4-6.2a4 4 0 0 1 4-4z'
        ),
        disc('tint', 17.5, 5.8, 1.5)
      )}
    </>
  ),
  ask: (
    <>
      {BUBBLE}
      {move(
        'wiggle-up',
        stroke('ink', 'M9.7 7.2a2.4 2.4 0 1 1 3.6 2.1c-.8.5-1.3.9-1.3 1.6', 1.9),
        disc('ink', 12, 13.4, 1.2)
      )}
    </>
  ),
  plug: (
    <>
      {stroke('tint', 'M22.5 12h-2.8', 2)}
      {area('deep', 'M12.7 6.8h2.6a5.2 5.2 0 0 1 0 10.4h-2.6a1 1 0 0 1-1-1V7.8a1 1 0 0 1 1-1z')}
      {stroke('glow', 'M16.3 9.5c.8.6 1.2 1.5 1.2 2.5', 1.2)}
      {move(
        'plug',
        stroke('tint', 'M1.3 12h3', 2),
        stroke('glow', 'M9.5 9.5h3.3M9.5 14.5h3.3', 1.9),
        area('ink', 'M9.3 6.8H8.2a5.2 5.2 0 0 0 0 10.4h1.1a1 1 0 0 0 1-1V7.8a1 1 0 0 0-1-1z')
      )}
    </>
  )
}

type Tint = 'blue' | 'violet' | 'green' | 'amber' | 'red' | 'gray'

const actionsOf = (tint: Tint, actions: ToolAction[]): [ToolAction, Tint][] =>
  actions.map((action) => [action, tint])

/** The color of an icon: blue the web, violet the agent's own, amber changes, green checks, red ends. */
const TINTS = Object.fromEntries([
  ...actionsOf('blue', [
    'open',
    'look',
    'click',
    'point',
    'tabs',
    'resize',
    'network',
    'page',
    'web-search',
    'list',
    'read',
    'search',
    'phone',
    'scroll',
    'download'
  ]),
  ...actionsOf('violet', [
    'message',
    'new-chat',
    'speak',
    'bot',
    'music',
    'agent',
    'tools',
    'skill',
    'plan',
    'ask',
    'code',
    'screenshot',
    'plug'
  ]),
  ...actionsOf('amber', [
    'edit',
    'write',
    'type',
    'mark',
    'drag',
    'move',
    'git',
    'install',
    'build',
    'wait',
    'timer',
    'upload'
  ]),
  ...actionsOf('green', ['test', 'server', 'todo', 'background']),
  ...actionsOf('red', ['delete', 'stop', 'bug', 'record']),
  ...actionsOf('gray', ['command', 'key', 'back', 'reload'])
]) as Record<ToolAction, Tint>

/** A drawing's layers, from the back: each moving part, and what stands still between them together. */
function layersOf(drawing: ReactNode): ReactNode[] {
  const isMoving = (part: ReactNode): boolean => isValidElement(part) && part.type === Moving
  if (isMoving(drawing)) return Children.toArray(drawing)
  const layers: ReactNode[] = []
  let still: ReactNode[] = []
  const endStill = (): void => {
    if (still.length > 0) layers.push(<Layer key={'still-' + layers.length}>{still}</Layer>)
    still = []
  }
  for (const part of Children.toArray(
    (drawing as ReactElement<{ children: ReactNode }>).props.children
  )) {
    if (isMoving(part)) {
      endStill()
      layers.push(part)
    } else still.push(part)
  }
  endStill()
  return layers
}

const LAYERS = Object.fromEntries(
  Object.entries(DRAWINGS).map(([action, drawing]) => [action, layersOf(drawing)])
) as Record<ToolAction, ReactNode[]>

/**
 * What a call does, in motion while it runs. A call that ends keeps its icon
 * going to the end of the pass, so even a quick one is seen doing its thing.
 */
export function ToolIcon({
  action,
  running = false,
  size = 24
}: {
  action: ToolAction
  running?: boolean
  size?: number
}): React.JSX.Element {
  const [playing, setPlaying] = useState(running)
  if (running && !playing) setPlaying(true)
  return (
    <span
      aria-hidden="true"
      className={`call-icon tool-icon tool-icon-${action} tint-${TINTS[action]}${playing ? ' playing' : ''}`}
      style={{ zoom: size / 24 }}
      onAnimationIteration={() => {
        if (!running) setPlaying(false)
      }}
    >
      {LAYERS[action]}
    </span>
  )
}
