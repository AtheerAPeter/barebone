import { useState } from 'react'
import './setting-scene.css'

/**
 * What each setting does, as a small moving picture. `--c` is the setting's
 * color; the classes are the ways a part moves (setting-scene.css).
 */
const SCENES = {
  voice: () => (
    <>
      <rect x="86" y="22" width="28" height="48" rx="14" fill="var(--c)" />
      <path
        d="M76 54a24 24 0 0 0 48 0M100 78v14M86 94h28"
        stroke="var(--scene-ink)"
        strokeWidth="6"
        fill="none"
        strokeLinecap="round"
      />
      <g stroke="var(--c)" strokeWidth="6" strokeLinecap="round" fill="none">
        <path className="bar" d="M58 40v14" />
        <path className="bar bar-2" d="M44 32v30" />
        <path className="bar bar-3" d="M30 40v14" />
        <path className="bar" d="M142 40v14" />
        <path className="bar bar-2" d="M156 32v30" />
        <path className="bar bar-3" d="M170 40v14" />
      </g>
    </>
  ),
  speech: () => (
    <>
      <g transform="translate(62 62) scale(1.6)">
        <circle r="17" fill="var(--c)" />
        <circle cx="-6" cy="-2" r="2.6" fill="#fff" />
        <circle cx="6" cy="-2" r="2.6" fill="#fff" />
        <path
          d="M-5 6q5 4 10 0"
          stroke="#fff"
          strokeWidth="2.6"
          fill="none"
          strokeLinecap="round"
        />
      </g>
      <g>
        <path
          d="M106 26h60a10 10 0 0 1 10 10v26a10 10 0 0 1-10 10h-42l-14 12v-12h-4a10 10 0 0 1-10-10V36a10 10 0 0 1 10-10z"
          fill="var(--scene-soft)"
        />
        <circle className="hop" cx="118" cy="49" r="5" fill="var(--c)" />
        <circle className="hop hop-2" cx="136" cy="49" r="5" fill="var(--c)" />
        <circle className="hop hop-3" cx="154" cy="49" r="5" fill="var(--c)" />
      </g>
    </>
  ),
  music: () => (
    <>
      <g className="spin" style={{ transformOrigin: '82px 60px' }}>
        <circle cx="82" cy="60" r="42" fill="var(--scene-ink)" />
        <path
          d="M82 28a32 32 0 0 1 32 32M82 38a22 22 0 0 1 22 22"
          stroke="var(--scene-soft)"
          strokeWidth="3"
          fill="none"
        />
        <circle cx="82" cy="60" r="14" fill="var(--c)" />
      </g>
      <circle cx="82" cy="60" r="3" fill="var(--scene-bg)" />
      <g className="note" fill="var(--c)">
        <circle cx="146" cy="56" r="7" />
        <path d="M150 56V30l16-5v8l-12 4v19z" />
      </g>
      <g className="note note-2" fill="var(--c)">
        <circle cx="164" cy="88" r="6" />
        <path d="M167 88V68h5v20z" />
      </g>
    </>
  ),
  search: () => (
    <>
      <circle cx="92" cy="58" r="38" fill="var(--scene-soft)" />
      <path
        d="M54 58h76M92 20c-24 22-24 54 0 76M92 20c24 22 24 54 0 76"
        stroke="var(--c)"
        strokeWidth="5"
        fill="none"
      />
      <circle cx="92" cy="58" r="38" stroke="var(--c)" strokeWidth="5" fill="none" />
      <g className="peer">
        <circle
          cx="118"
          cy="66"
          r="19"
          fill="var(--scene-bg)"
          stroke="var(--scene-ink)"
          strokeWidth="7"
        />
        <path d="M132 81l18 18" stroke="var(--scene-ink)" strokeWidth="9" strokeLinecap="round" />
      </g>
    </>
  ),
  annotations: () => (
    <>
      <rect x="26" y="16" width="148" height="88" rx="12" fill="var(--scene-soft)" />
      <circle cx="40" cy="29" r="4" fill="var(--scene-ink)" />
      <circle cx="53" cy="29" r="4" fill="var(--scene-ink)" />
      <rect x="112" y="62" width="46" height="24" rx="8" fill="var(--scene-ink)" />
      <rect
        className="blink"
        x="105"
        y="55"
        width="60"
        height="38"
        rx="12"
        fill="none"
        stroke="var(--c)"
        strokeWidth="5"
      />
      <g className="nudge">
        <path
          d="M46 50c14 24 28 28 46 26"
          stroke="var(--c)"
          strokeWidth="6"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M84 64l12 12-14 9"
          stroke="var(--c)"
          strokeWidth="6"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </>
  ),
  recording: () => (
    <>
      <rect x="36" y="40" width="88" height="58" rx="14" fill="var(--c)" />
      <path d="M130 62l30-17v48l-30-17z" fill="var(--c)" />
      <g className="spin" style={{ transformOrigin: '60px 28px' }}>
        <circle cx="60" cy="28" r="15" fill="var(--scene-ink)" />
        <circle cx="60" cy="19" r="3.4" fill="var(--scene-bg)" />
        <circle cx="60" cy="37" r="3.4" fill="var(--scene-bg)" />
      </g>
      <g className="spin" style={{ transformOrigin: '98px 28px' }}>
        <circle cx="98" cy="28" r="15" fill="var(--scene-ink)" />
        <circle cx="98" cy="19" r="3.4" fill="var(--scene-bg)" />
        <circle cx="98" cy="37" r="3.4" fill="var(--scene-bg)" />
      </g>
      <circle className="blink" cx="54" cy="58" r="6" fill="#fff" />
    </>
  ),
  codeTours: () => (
    <>
      <path
        d="M28 92C60 92 52 40 90 40s30 44 62 30 20-34 26-40"
        stroke="var(--scene-soft)"
        strokeWidth="12"
        fill="none"
        strokeLinecap="round"
      />
      <path
        className="route"
        pathLength="100"
        d="M28 92C60 92 52 40 90 40s30 44 62 30 20-34 26-40"
        stroke="var(--c)"
        strokeWidth="5"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="28" cy="92" r="9" fill="var(--scene-ink)" />
      <circle cx="90" cy="40" r="9" fill="var(--scene-ink)" />
      <g className="jump">
        <path
          d="M172 34c-14-16-14-30 0-32 14 2 14 16 0 32z"
          transform="translate(4 0)"
          fill="var(--c)"
        />
        <circle cx="176" cy="13" r="4" fill="#fff" />
      </g>
    </>
  ),
  mobile: () => (
    <>
      <rect x="68" y="8" width="58" height="104" rx="13" fill="var(--scene-ink)" />
      <rect x="74" y="16" width="46" height="88" rx="8" fill="var(--scene-soft)" />
      <rect x="80" y="24" width="14" height="14" rx="4" fill="var(--c)" />
      <rect x="100" y="24" width="14" height="14" rx="4" fill="var(--c)" />
      <rect x="80" y="66" width="34" height="16" rx="8" fill="var(--c)" />
      <circle
        className="ripple"
        cx="98"
        cy="74"
        r="12"
        fill="none"
        stroke="var(--c)"
        strokeWidth="4"
      />
      <path
        className="press"
        d="M98 74l34 12c8 3 10 12 6 20l-4 10h-26l-14-34c-2-6 1-9 4-8z"
        fill="#f2b58c"
      />
    </>
  ),
  remote: () => (
    <>
      <rect x="22" y="34" width="84" height="54" rx="8" fill="var(--scene-ink)" />
      <rect x="28" y="40" width="72" height="42" rx="4" fill="var(--scene-soft)" />
      <path d="M14 94h100" stroke="var(--scene-ink)" strokeWidth="7" strokeLinecap="round" />
      <rect x="146" y="28" width="36" height="66" rx="9" fill="var(--c)" />
      <rect x="151" y="35" width="26" height="50" rx="4" fill="#fff" opacity=".9" />
      <g>
        <circle className="hop" cx="114" cy="58" r="4" fill="var(--c)" />
        <circle className="hop hop-2" cx="126" cy="50" r="4" fill="var(--c)" />
        <circle className="hop hop-3" cx="138" cy="56" r="4" fill="var(--c)" />
      </g>
    </>
  ),
  telegram: () => (
    <>
      <path
        d="M20 86c30 8 54-2 76-22"
        stroke="var(--scene-soft)"
        strokeWidth="5"
        strokeDasharray="2 11"
        strokeLinecap="round"
        fill="none"
      />
      <g className="fly">
        <path d="M88 58l88-38-22 78-26-20-14 16-2-26z" fill="var(--c)" />
        <path d="M112 68l64-48-48 58z" fill="#fff" opacity=".55" />
      </g>
    </>
  ),
  name: (sign) => (
    <>
      <path d="M60 14l40 16 40-16" stroke="var(--scene-ink)" strokeWidth="5" fill="none" />
      <g className="sway" style={{ transformOrigin: '100px 26px' }}>
        <rect x="42" y="30" width="116" height="66" rx="14" fill="var(--c)" />
        <rect x="52" y="52" width="96" height="36" rx="8" fill="#fff" />
        <text x="100" y="46" textAnchor="middle" fontSize="12" fontWeight="800" fill="#fff">
          HELLO, I AM
        </text>
        <text x="100" y="77" textAnchor="middle" fontSize="18" fontWeight="800" fill="#222">
          {sign}
        </text>
      </g>
    </>
  ),
  providers: () => (
    <>
      <path
        d="M98 22c-10-12-30-6-32 8-16 2-20 22-8 32-6 16 8 30 22 26 6 8 18 6 18-2z"
        fill="var(--c)"
      />
      <path
        d="M102 22c10-12 30-6 32 8 16 2 20 22 8 32 6 16-8 30-22 26-6 8-18 6-18-2z"
        fill="var(--c)"
        opacity=".75"
      />
      <path
        d="M74 44c8 0 12 6 12 12M126 44c-8 0-12 6-12 12M78 70c3 6 10 7 14 2M122 70c-3 6-10 7-14 2"
        stroke="#fff"
        strokeWidth="4"
        fill="none"
        strokeLinecap="round"
      />
      <g fill="#ffc53d">
        <circle className="hop" cx="40" cy="26" r="5" />
        <circle className="hop hop-2" cx="164" cy="34" r="6" />
        <circle className="hop hop-3" cx="156" cy="88" r="4" />
      </g>
    </>
  ),
  instructions: () => (
    <>
      <rect
        x="50"
        y="16"
        width="84"
        height="88"
        rx="8"
        fill="#ffc53d"
        transform="rotate(-5 92 60)"
      />
      <g transform="rotate(-5 92 60)" stroke="#6b4e00" strokeWidth="5" strokeLinecap="round">
        <path className="write" pathLength="100" d="M64 42h54" />
        <path className="write write-2" pathLength="100" d="M64 60h46" />
        <path className="write write-3" pathLength="100" d="M64 78h30" />
      </g>
      <g className="pen">
        <path d="M150 26l14 10-34 50-18 8 4-20z" fill="var(--c)" />
      </g>
    </>
  ),
  profiles: () => (
    <>
      <g className="bob">
        <circle cx="66" cy="60" r="34" fill="#4f7cff" />
        <path d="M50 52h32v24H50zM58 52v-6h16v6" fill="#fff" />
      </g>
      <g className="bob bob-2">
        <circle cx="138" cy="60" r="34" fill="var(--c)" />
        <path d="M138 42l20 17h-6v17h-28V59h-6z" fill="#fff" />
      </g>
    </>
  ),
  look: () => (
    <>
      <path
        d="M76 18l-34 18 10 24 12-5v45h72V55l12 5 10-24-34-18c-6 14-42 14-48 0z"
        fill="var(--c)"
      />
      <circle className="hop" cx="84" cy="62" r="7" fill="#ffc53d" />
      <circle className="hop hop-2" cx="112" cy="54" r="7" fill="#4f7cff" />
      <circle className="hop hop-3" cx="102" cy="84" r="7" fill="#fff" />
    </>
  ),
  updates: () => (
    <>
      <rect x="58" y="50" width="84" height="54" rx="8" fill="var(--c)" />
      <path d="M52 40h96v18H52z" fill="var(--scene-ink)" />
      <rect x="93" y="40" width="14" height="64" fill="#ffc53d" />
      <g className="jump">
        <path
          d="M100 40c-22-4-30-26-14-28 10 0 14 16 14 28zM100 40c22-4 30-26 14-28-10 0-14 16-14 28z"
          fill="#ffc53d"
        />
      </g>
    </>
  )
} satisfies Record<string, (sign: string) => React.JSX.Element>

export type SceneId = keyof typeof SCENES

/** The longest name the picture of a name badge has room for. */
const SIGN_MAX = 10

/**
 * A setting's picture: in color and moving while it is on, grey and still
 * while it is off. Turned on or off, it bounces.
 */
export function SettingScene({
  id,
  on,
  sign = ''
}: {
  id: SceneId
  on: boolean
  /** The name on the badge, in the picture of a name. */
  sign?: string
}): React.JSX.Element {
  const [first] = useState(on)
  /** It was turned on or off here: only then it bounces, not as the page opens. */
  const [flipped, setFlipped] = useState(false)
  if (on !== first && !flipped) setFlipped(true)
  return (
    <svg
      viewBox="0 0 200 120"
      className={`scene ${on ? 'on' : 'off'}${flipped ? ' flipped' : ''}`}
      aria-hidden="true"
    >
      {SCENES[id](sign.length > SIGN_MAX ? `${sign.slice(0, SIGN_MAX - 1)}…` : sign)}
    </svg>
  )
}
