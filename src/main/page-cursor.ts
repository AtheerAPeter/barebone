/**
 * The agent's cursor: it glides to what an action acts on, marks it for a
 * moment, and rings where it clicked, so the user can follow the agent's work.
 * PageDriver shows it beside the action, which never waits for it, and takes
 * it away before a screenshot. It leaves by itself once the agent is idle.
 *
 * Like the drawings (page-overlay.ts), it sits in the page's top layer, takes
 * no clicks and is left out of snapshots. Its motion is all Web Animations,
 * which run off the page's main thread.
 */

import { TOP_LAYER } from './page-overlay'

/** What the cursor goes to, in the page's viewport. */
export interface CursorMove {
  /** Where it was last, in this document or the one before; it appears at the target without. */
  from?: { x: number; y: number }
  to: { x: number; y: number }
  /** The size of the element there, centered on the point, to mark it. */
  size?: { width: number; height: number }
  /** The mouse was pressed there. */
  press: boolean
}

/** How long the cursor takes to its target, in milliseconds. */
const GLIDE_MS = 180
/** How long it stays once the agent does nothing more. */
const IDLE_MS = 2500

/** `function (move)`, run in the page's isolated world; `injected` names its globals. */
export function cursorFunction(injected: string): string {
  return `function (move) {
  ${TOP_LAYER}
  // A tutorial's own pointer is on the page: two would confuse.
  if (globalThis.${injected}Overlay?.pointer) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cursor = (globalThis.${injected}Cursor ??= setup());

  function setup() {
    const { host, root } = makeLayer(\`
      .arrow { position: absolute; left: 0; top: 0; width: 22px; height: 26px; overflow: visible; }
      .arrow path { fill: #000; stroke: #fff; stroke-width: 2; stroke-linejoin: round; }
      .mark { position: absolute; border-radius: 8px; border: 2px solid #000; outline: 2px solid #fff; opacity: 0; }
      .ring { position: absolute; width: 44px; height: 44px; border-radius: 50%; border: 3px solid #000; outline: 2px solid #fff; opacity: 0; }
    \`);
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrow.setAttribute('class', 'arrow');
    arrow.setAttribute('viewBox', '0 0 22 26');
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    shape.setAttribute('d', 'M2 2 L2 20 L7 15.5 L10.5 23 L13.8 21.5 L10.4 14.2 L17 14.2 Z');
    arrow.append(shape);
    const mark = document.createElement('div');
    mark.className = 'mark';
    const ring = document.createElement('div');
    ring.className = 'ring';
    root.append(mark, ring, arrow);
    return { host, arrow, mark, ring, leave: 0 };
  }

  // The arrow's tip is at (2, 2) of its box.
  const at = (point) => 'translate(' + (point.x - 2) + 'px, ' + (point.y - 2) + 'px)';
  raiseLayer(cursor.host);
  const glide = still || !move.from ? 0 : ${GLIDE_MS};
  cursor.arrow.animate(
    [{ transform: at(move.from || move.to) }, { transform: at(move.to) }],
    { duration: glide, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' }
  );
  if (move.size) {
    const { width, height } = move.size;
    const box = { left: move.to.x - width / 2 - 4, top: move.to.y - height / 2 - 4, width: width + 8, height: height + 8 };
    for (const [side, value] of Object.entries(box)) cursor.mark.style[side] = value + 'px';
    cursor.mark.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], 650);
  }
  if (move.press && !still) {
    cursor.ring.style.left = move.to.x - 22 + 'px';
    cursor.ring.style.top = move.to.y - 22 + 'px';
    cursor.ring.animate(
      [{ opacity: 1, transform: 'scale(0.2)' }, { opacity: 0, transform: 'scale(1)' }],
      { delay: glide * 0.6, duration: 380, easing: 'ease-out' }
    );
  }
  clearTimeout(cursor.leave);
  cursor.leave = setTimeout(() => {
    cursor.host.remove();
    globalThis.${injected}Cursor = undefined;
  }, ${IDLE_MS});
}`
}

/** In-page statements that take the cursor off the page; `cursor` is unset when it was not there. */
export function removeCursor(injected: string): string {
  return `const cursor = globalThis.${injected}Cursor;
  if (cursor) {
    clearTimeout(cursor.leave);
    cursor.host.remove();
    globalThis.${injected}Cursor = undefined;
  }`
}
