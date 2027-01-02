import { randomUUID } from 'node:crypto'
import { nativeImage, type WebContents } from 'electron'
import type { PageViewport } from '../shared/types'
import { cursorFunction, removeCursor, type CursorMove } from './page-cursor'
import {
  encodeImage,
  READ_PAGE_SCRIPT,
  type EncodedImage,
  type ExtractedPage,
  type ExtractOptions
} from './page-extract'
import {
  overlayFunction,
  type OverlayCommand,
  type OverlayResult,
  type Shape,
  type Target
} from './page-overlay'

/**
 * Agent automation for one browser page over the DevTools protocol, built the
 * way ZCode's browser is, on Playwright's in-page runtime (both Apache-2.0):
 *
 * - Snapshots are Playwright's ARIA snapshot for AI: roles, accessible names
 *   and states, shadow DOM, and iframes, with refs (e5, or f1e5 in frame 1).
 * - Before a click or hover, the element must be visible, enabled, still and
 *   the topmost element at its centre. Overlays and animations make the action
 *   fail with the reason, instead of clicking something else.
 * - Mouse and keyboard input are real input events, and every command has a
 *   time limit, so a busy page cannot hang an agent.
 *
 * Playwright's script runs in an isolated world: the page cannot see it, and
 * page scripts that replace built-ins cannot break it.
 */

const WORLD = 'barebone'
const INJECTED = '__bareboneInjected'
/** DevTools commands answer in milliseconds; a page that takes this long is stuck. */
const COMMAND_TIMEOUT = 10_000
/** The longest an agent's script may run in the page, waits included (see evaluate). */
export const MAX_EVALUATE_SECONDS = 50
/** JPEG quality of screencast pictures, which go over the remote link: smaller over sharper. */
const SCREENCAST_QUALITY = 70
/** Chromium's own screencast frames, of which only when they come is used, are this small. */
const SIGNAL_SIZE = 64
/** A picture that could not be taken is tried again this much later. */
const CAST_RETRY_MS = 1000
/** How long an element may take to become ready for an action. */
const ACTION_TIMEOUT = 5_000
/** How long an element named for an action may take to show up, and how often it is looked for. */
const NAMED_TIMEOUT = 3_000
const NAMED_RETRY_MS = 200
/** A page that has not changed for this long is done with what an action did to it. */
const QUIET_MS = 100
/** One that never stops changing (an animation, a clock) is not waited for longer than this. */
const RESTLESS_MS = 500
/** How long the requests an action made may take before the page is read without their answers. */
const ANSWERS_TIMEOUT = 1_500
/** How long a page may take to load before it is read as it is. */
const LOAD_TIMEOUT = 10_000
/** Requests that change what a page says; images, fonts and pings do not. */
const CONTENT_REQUESTS = new Set(['Document', 'Script', 'Stylesheet', 'Fetch', 'XHR'])
/** How long a picture of the page waits for its images and fonts. */
const PICTURE_WAIT_MS = 1_500
/** How long a snapshot may spend reading iframes. */
const FRAMES_TIMEOUT = 2_000
/** Longest snapshot returned, in characters, so one page cannot flood the model. */
const MAX_SNAPSHOT = 35_000
/** Most characters of elements never shown that one answer about changes writes out. */
const MAX_UNSEEN = 5_000
/** Max long edge (px) for multi-screen full-page screenshots to keep vision cost low. */
const MAX_FULL_PAGE_EDGE = 1280
/** Elements a stale ref could mean that an error lists. */
const MAX_CANDIDATES = 10
/** Longest console or network message kept, in characters. */
const MAX_LOG_TEXT = 2_000
/** Console messages and failed requests kept per page, oldest first. */
const MAX_LOG = 200
/** Requests kept per page for the network tool, oldest first. */
const MAX_REQUESTS = 300
/** Longest request or response body the network tool returns, in characters. */
const MAX_BODY = 20_000
/** Headers that sign the user in, which the network tool leaves out. */
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'proxy-authorization'])
/** Screens of a page a full-page screenshot takes at most, top to bottom. */
const MAX_SCREENS = 6
/** Ways to scroll an element into view, tried in turn to get it out from under sticky bars. */
const ALIGNMENTS = ['center', 'end', 'start', 'nearest']
/** Mouse moves a drag makes on its way, for apps that follow the pointer. */
const DRAG_STEPS = 10

/** Mouse buttons, and their bit in the protocol's `buttons` (the buttons held down). */
const BUTTONS = { left: 1, right: 2, middle: 4 } as const
export type MouseButton = keyof typeof BUTTONS

interface KeyDescription {
  key: string
  code: string
  keyCode: number
  text: string
  /** Typed with Shift held, as capitals and most symbols are. */
  shift?: boolean
  /** The key's character with Shift held: A for a, ! for 1. */
  shifted?: KeyDescription
}

/** Modifier keys, held around a key as on a real keyboard, and their protocol bits. */
const MODIFIER_KEYS = {
  alt: { key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, location: 1, bit: 1 },
  ctrl: { key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, location: 1, bit: 2 },
  cmd: { key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, location: 1, bit: 4 },
  shift: { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, location: 1, bit: 8 }
}
export type Modifier = keyof typeof MODIFIER_KEYS

/**
 * The key that types each character on a US keyboard, as Playwright's
 * keyboard.type finds it: Enter for line breaks, shifted keys for capitals and
 * symbols. Loaded on first key press so startup does not parse the layout table.
 */
interface KeyMaps {
  keys: Map<string, KeyDescription>
  named: Map<string, KeyDescription>
}
let keyMapsPromise: Promise<KeyMaps> | undefined
function loadKeyMaps(): Promise<KeyMaps> {
  keyMapsPromise ??= import('playwright-keyboard-layout').then(({ USKeyboardLayout }) => {
    const keys = new Map<string, KeyDescription>()
    const named = new Map<string, KeyDescription>()
    for (const [code, key] of Object.entries(USKeyboardLayout)) {
      const description: KeyDescription = {
        key: key.key,
        code,
        keyCode: key.keyCode,
        text: key.text ?? (key.key.length === 1 ? key.key : '')
      }
      if (key.shiftKey) {
        const keyCode = key.shiftKeyCode ?? key.keyCode
        description.shifted = { key: key.shiftKey, code, keyCode, text: key.shiftKey, shift: true }
      }
      named.set(code, description)
      // Keypad keys type the same characters as the main keys.
      if (key.location) continue
      if (key.key.length === 1) keys.set(key.key, description)
      else named.set(key.key, description)
      if (description.shifted) keys.set(key.shiftKey!, description.shifted)
      if (code === 'Enter') {
        keys.set('\n', description)
        keys.set('\r', description)
      }
    }
    return { keys, named }
  })
  return keyMapsPromise
}

/** Playwright's ~300 KB in-page runtime, loaded on demand when a page is first automated. */
let injectScriptPromise: Promise<string> | undefined
function loadInjectScript(): Promise<string> {
  injectScriptPromise ??= import('playwright-injected-script').then(
    ({ source: playwrightSource }) => `(() => {
  const module = {};
  ${playwrightSource}
  globalThis.${INJECTED} = new (module.exports.InjectedScript())(globalThis, ${JSON.stringify({
    browserName: 'chromium',
    customEngines: [],
    isUnderTest: false,
    sdkLanguage: 'javascript',
    stableRafCount: 1,
    testIdAttributeName: 'data-testid'
  })});
})()`
  )
  return injectScriptPromise
}

// Functions run in a frame's isolated world. They are strings so the bundler
// leaves them exactly as written.

const FIND = `const injected = globalThis.${INJECTED};
  const element = injected.querySelectorAll(injected.parseSelector('aria-ref=' + ref), document)[0];`

/**
 * Wait until the document has not changed for `quiet` milliseconds, or at most
 * `limit`; without `quiet`, until it changes at all.
 */
const WATCH = `function (quiet, limit) {
  return new Promise((resolve) => {
    let timer;
    const done = () => {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(end);
      resolve();
    };
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(done, quiet);
    };
    const observer = new MutationObserver(quiet ? wait : done);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const end = setTimeout(done, limit);
    if (quiet) wait();
  });
}`

/**
 * Before a picture of the page: the agent's cursor goes, and the fonts and the
 * images in view get up to `limit` milliseconds to arrive. What changed is
 * drawn when it returns.
 */
const BEFORE_PICTURE = `async function (limit) {
  ${removeCursor(INJECTED)}
  const inView = (image) => {
    const rect = image.getBoundingClientRect();
    return rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
  };
  const late = [...document.images].filter((image) => !image.complete && inView(image));
  const fonts = document.fonts.status === 'loading';
  if (late.length || fonts) {
    const arrived = late.map((image) => new Promise((resolve) => {
      image.addEventListener('load', resolve, { once: true });
      image.addEventListener('error', resolve, { once: true });
    }));
    await Promise.race([
      Promise.all([document.fonts.ready, ...arrived]),
      new Promise((resolve) => setTimeout(resolve, limit))
    ]);
  }
  if (!cursor && !late.length && !fonts) return;
  // Two frames: the first draws the change, the second comes once it is shown.
  for (let i = 0; i < 2; i++) {
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
      setTimeout(resolve, 100);
    });
  }
}`

/** Checks Playwright element states, in order; returns the first that fails. */
const FAILED_STATE = `const failedState = (states) => {
    for (const state of states) {
      const result = injected.elementState(element, state);
      if (result.received === 'error:notconnected') return 'missing';
      if (!result.matches) return state;
    }
  };`

/**
 * Keeps the role and name of every ref a tree has given out in this document,
 * so a ref whose element the page replaced can be found again (see LOCATE).
 * Kept in the isolated world, so a new document starts without them.
 */
const REMEMBER_REFS = `const known = (globalThis.${INJECTED}Refs ??= new Map());
  for (const [ref, element] of injected._lastAriaSnapshotForQuery.elements) {
    if (element._ariaRef) known.set(ref, { role: element._ariaRef.role, name: element._ariaRef.name });
  }`

/**
 * The frame's ARIA tree. `track` also gives what changed since the last
 * tracked tree, as Playwright renders it (unchanged elements as
 * `ref=e5 [unchanged]`), and makes this tree the one the next compares with.
 */
const SNAPSHOT = `function (refPrefix, track) {
  const injected = globalThis.${INJECTED};
  const root = document.body || document.documentElement;
  if (!root) return { full: '', iframeRefs: [] };
  const snapshot = injected.incrementalAriaSnapshot(root, { mode: 'ai', refPrefix, track: track ? 'agent' : undefined });
  ${REMEMBER_REFS}
  const se = document.scrollingElement || document.documentElement;
  return {
    full: snapshot.full,
    incremental: snapshot.incremental,
    iframeRefs: snapshot.iframeRefs.filter((ref) => ref in snapshot.iframeDepths),
    scroll: refPrefix ? undefined : {
      y: Math.round(scrollY),
      height: Math.round(se ? se.scrollHeight : innerHeight),
      viewW: Math.round(innerWidth),
      viewH: Math.round(innerHeight)
    }
  };
}`

/**
 * The element a ref names now, together with its role/name/value when present.
 * Combines ref validation and control description into one roundtrip; when the
 * element was replaced by a re-render, collects matching candidates as LOCATE does.
 */
const LOCATE = `function (ref) {
  const injected = globalThis.${INJECTED};
  const last = injected._lastAriaSnapshotForQuery;
  const current = last && last.elements.get(ref);
  if (current && current.isConnected) {
    const named = current._ariaRef;
    const button = current.matches('button, input[type=submit], input[type=button], input[type=image]');
    return {
      ref,
      role: (named && named.role) || '',
      name: (named && named.name) || '',
      value: button && typeof current.value === 'string' ? current.value : ''
    };
  }
  const was = globalThis.${INJECTED}Refs && globalThis.${INJECTED}Refs.get(ref);
  const root = document.body || document.documentElement;
  if (!was || !root) return {};
  injected.incrementalAriaSnapshot(root, { mode: 'ai', refPrefix: ref.replace(/e\\d+$/, '') });
  ${REMEMBER_REFS}
  const matches = [];
  for (const [other, element] of injected._lastAriaSnapshotForQuery.elements) {
    const named = element._ariaRef;
    if (named && named.role === was.role && named.name === was.name) matches.push(other);
  }
  return { was, matches };
}`

/**
 * The elements a name means, for an action of a kind: those the snapshot gives
 * exactly that name, else those whose text is exactly that (a clickable div
 * has no name), whatever the letter case. What the action is for comes before
 * what only shows the name, and the element inside before the one around it.
 * With none, `near` is what has the name in a longer one.
 */
const NAMED = `function (name, role, action, refPrefix) {
  const injected = globalThis.${INJECTED};
  const root = document.body || document.documentElement;
  if (!root) return { found: [], near: [], iframes: 0 };
  const { iframeRefs } = injected.incrementalAriaSnapshot(root, { mode: 'ai', refPrefix });
  ${REMEMBER_REFS}
  const tidy = (text) => (text || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const wanted = tidy(name);
  const FIELDS = ['textbox', 'searchbox', 'combobox', 'spinbutton'];
  const CONTROLS = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'treeitem', 'slider', 'listbox', ...FIELDS];
  const fits = ([, element]) => {
    const role = element._ariaRef.role;
    if (action === 'type') return FIELDS.includes(role) || element.isContentEditable;
    if (action === 'select') return role === 'combobox' || role === 'listbox';
    return CONTROLS.includes(role) || getComputedStyle(element).cursor === 'pointer';
  };
  const all = [...injected._lastAriaSnapshotForQuery.elements].filter(
    ([, element]) => element._ariaRef && (!role || element._ariaRef.role === role)
  );
  const named = all.filter(([, element]) => tidy(element._ariaRef.name) === wanted);
  const shows = () => all.filter(([, element]) =>
    element.textContent.length < wanted.length + 200 && tidy(element.innerText) === wanted);
  const innermost = (list) => list.filter(
    ([, element]) => !list.some(([, other]) => other !== element && element.contains(other))
  );
  let found = named.filter(fits);
  if (!found.length) {
    const showing = shows();
    found = showing.filter(fits);
    // Only an action that works on any element falls back to what merely shows the name.
    if (!found.length && action !== 'type' && action !== 'select') found = named.length ? named : showing;
  }
  const described = ([ref, element]) => ({ ref, role: element._ariaRef.role, name: element._ariaRef.name });
  return {
    found: innermost(found).map(described),
    near: found.length ? [] : all.filter((entry) => fits(entry) && tidy(entry[1]._ariaRef.name).includes(wanted)).map(described),
    iframes: iframeRefs.length
  };
}`

const ELEMENT = `function (ref) {
  ${FIND}
  return element || null;
}`

/** Where an element is in its frame's viewport; null when it is gone. */
const RECT = `function (ref) {
  ${FIND}
  if (!element) return null;
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}`

/**
 * What a control says: its role and name as the snapshot gave them, and the
 * value of a button or button input. Null when it is gone.
 */
const NAME_AND_VALUE = `function (ref) {
  ${FIND}
  if (!element) return null;
  const named = element._ariaRef;
  const button = element.matches('button, input[type=submit], input[type=button], input[type=image]');
  return {
    role: (named && named.role) || '',
    name: (named && named.name) || '',
    value: button && typeof element.value === 'string' ? element.value : ''
  };
}`

let cachedOverlay: string | undefined
function getOverlay(): string {
  return (cachedOverlay ??= overlayFunction(INJECTED))
}

const CURSOR = cursorFunction(INJECTED)

/**
 * Called by the page's isolated world when the user clicks while a tool waits
 * for it (see waitForClick). Only that world has it, so pages cannot call it.
 */
const CLICKED = `${INJECTED}Clicked`

/**
 * Watch for the next click in the frame, reported through CLICKED with its id:
 * what was clicked, and whether it was the ref's element. Replaces the watch
 * before it. False when the ref is gone.
 */
const WATCH_CLICK = `function (ref, id) {
  const injected = globalThis.${INJECTED};
  const element = ref ? injected.querySelectorAll(injected.parseSelector('aria-ref=' + ref), document)[0] : null;
  if (ref && !element) return false;
  globalThis.${INJECTED}StopWatch?.();
  // The control the click was on, as the user would name it: its role or tag and its
  // label or text. Never a field's value, which can be a password.
  const describe = (node) => {
    const at = node instanceof Element ? node : node && node.parentElement;
    const control = at && (at.closest('a, button, input, select, textarea, summary, label, [role]') || at);
    if (!control) return 'the page';
    const role = control.getAttribute('role') || control.tagName.toLowerCase();
    const label = control.labels && control.labels[0];
    const name = (control.getAttribute('aria-label') || (label && label.innerText) || control.getAttribute('placeholder') ||
      control.innerText || control.getAttribute('title') || control.getAttribute('alt') || '')
      .trim().replace(/\\s+/g, ' ').slice(0, 80);
    return name ? role + ' "' + name + '"' : role;
  };
  const onClick = (event) => {
    // A click the page made itself, with element.click() or dispatchEvent, is not the user's.
    if (!event.isTrusted) return;
    stop();
    const path = event.composedPath();
    globalThis.${CLICKED}(JSON.stringify({
      id,
      what: describe(path[0]),
      onTarget: element ? path.includes(element) : undefined
    }));
  };
  const stop = () => {
    removeEventListener('click', onClick, true);
    globalThis.${INJECTED}StopWatch = undefined;
  };
  addEventListener('click', onClick, true);
  globalThis.${INJECTED}StopWatch = stop;
  return true;
}`

const STOP_WATCH = `function () {
  globalThis.${INJECTED}StopWatch?.();
}`

/** How a wait for the user's click ended. */
export type ClickWait =
  { clicked: string; onTarget?: boolean } | { ended: 'timeout' | 'navigated' | 'cancelled' }

/** Actionability checks before an action; returns the element's centre in its frame. */
const PROBE = `async function (ref, options) {
  ${FIND}
  if (!element) return { problem: 'missing' };
  ${FAILED_STATE}
  let problem = failedState(options.states);
  if (problem) return { problem };
  let drawn = false;
  element.scrollIntoView({ block: options.align, inline: options.align, behavior: 'instant' });
  let rect = element.getBoundingClientRect();
  if (options.stable) {
    // Still for two animation frames in a row, like Playwright. A page that
    // draws none, out of sight, is looked at again after a moment instead.
    const frame = () => new Promise((resolve) => {
      requestAnimationFrame(() => resolve(drawn = true));
      setTimeout(resolve, drawn || options.drawing ? 100 : 30);
    });
    let still = 0;
    for (let i = 0; i < 10 && still < 2; i++) {
      await frame();
      const next = element.getBoundingClientRect();
      const same = next.x === rect.x && next.y === rect.y &&
        next.width === rect.width && next.height === rect.height;
      still = same ? still + 1 : 0;
      rect = next;
    }
    if (still < 2) return { problem: 'moving' };
  }
  problem = failedState(options.states);
  if (problem) return { problem };
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const { width, height } = rect;
  if (!options.onTop) return { x, y, width, height, drawn };
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { problem: 'outside' };
  const hit = injected.expectHitTarget({ x, y }, element);
  return hit === 'done' ? { x, y, width, height, drawn } : { problem: 'covered', by: hit.hitTargetDescription };
}`

/** Playwright's fill: sets values like dates directly, or selects the text to be replaced. */
const FILL = `function (ref, value) {
  ${FIND}
  if (!element) return { problem: 'missing' };
  ${FAILED_STATE}
  const problem = failedState(['visible', 'enabled', 'editable']);
  if (problem) return { problem };
  return { filled: injected.fill(element, value) };
}`

const SELECT = `function (ref, values) {
  ${FIND}
  if (!element) return { problem: 'missing' };
  ${FAILED_STATE}
  const problem = failedState(['visible', 'enabled']);
  if (problem) return { problem };
  const result = injected.selectOptions(element, values.map((value) => ({ valueOrLabel: value })));
  if (Array.isArray(result)) return { selected: result };
  if (result === 'error:notconnected') return { problem: 'missing' };
  const select = injected.retarget(element, 'follow-label');
  return { problem: result.slice('error:'.length), options: [...select.options].map((o) => o.label) };
}`

/** Called on an <iframe>: a point in its content, in its parent frame, and what covers it. */
const FRAME_POINT = `function (x, y, onTop) {
  const rect = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const point = {
    x: rect.left + this.clientLeft + parseFloat(style.paddingLeft) + x,
    y: rect.top + this.clientTop + parseFloat(style.paddingTop) + y
  };
  if (!onTop) return point;
  const hit = globalThis.${INJECTED}.expectHitTarget(point, this);
  return hit === 'done' ? point : { ...point, coveredBy: hit.hitTargetDescription };
}`

/** The file field for an upload ref: the ref itself, one inside or labelled by it, or the only one. */
const FILE_INPUT = `function (ref) {
  ${FIND}
  const isFileInput = (node) => node instanceof HTMLInputElement && node.type === 'file';
  if (element && isFileInput(element)) return element;
  const near = element && (element.querySelector('input[type=file]') ||
    (element.closest('label') && element.closest('label').control));
  if (near && isFileInput(near)) return near;
  const all = document.querySelectorAll('input[type=file]');
  return all.length === 1 ? all[0] : null;
}`

/**
 * Scroll the area that contains an element (or the middle of the page) the
 * way a wheel would: the nearest container that can still move that way,
 * else the page. Wheel events only scroll pages that are on screen.
 */
const SCROLL = `function (ref, pixels) {
  const injected = globalThis.${INJECTED};
  const start = ref
    ? injected.querySelectorAll(injected.parseSelector('aria-ref=' + ref), document)[0]
    : document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  if (ref && !start) return { problem: 'missing' };
  const page = document.scrollingElement || document.documentElement;
  const canMove = (node) => {
    if (!/auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) return false;
    return pixels > 0
      ? node.scrollTop + node.clientHeight < node.scrollHeight - 1
      : node.scrollTop > 0;
  };
  let scroller = page;
  for (let node = start; node && node !== document.body && node !== document.documentElement;
    node = node.parentElement || (node.getRootNode() && node.getRootNode().host)) {
    if (canMove(node)) {
      scroller = node;
      break;
    }
  }
  const before = scroller.scrollTop;
  scroller.scrollBy({ top: pixels, behavior: 'instant' });
  return {
    done: {
      moved: Math.round(scroller.scrollTop - before),
      area: scroller === page ? 'the page' : injected.previewNode(scroller)
    }
  };
}`

/**
 * A click made inside the page, for pages that are not on screen: the events
 * a real click fires, at the same point, ending in the click itself.
 */
const CLICK_IN_PAGE = `function (ref, x, y) {
  ${FIND}
  if (!element) return false;
  const target = element.getRootNode().elementFromPoint(x, y) || element;
  const mouse = { bubbles: true, cancelable: true, composed: true, view: window,
    clientX: x, clientY: y, button: 0, detail: 1 };
  const pointer = { ...mouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
  if (target.dispatchEvent(new MouseEvent('mousedown', { ...mouse, buttons: 1 }))) {
    const focusable = target.closest('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]');
    if (focusable) focusable.focus({ preventScroll: true });
  }
  target.dispatchEvent(new PointerEvent('pointerup', pointer));
  target.dispatchEvent(new MouseEvent('mouseup', mouse));
  target.dispatchEvent(new MouseEvent('click', mouse));
  return true;
}`

/**
 * A key press made inside the page, for pages that are not on screen, on the
 * focused element. Enter in a form field submits its form, as browsers do.
 * Returns whether the page let the key through (did not prevent it).
 */
const KEY_IN_PAGE = `function (key, modifiers) {
  let target = document.activeElement || document.body;
  for (;;) {
    const inner = (target.shadowRoot && target.shadowRoot.activeElement) ||
      (target.contentDocument && target.contentDocument.activeElement);
    if (!inner) break;
    target = inner;
  }
  const code = /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase()
    : /^[0-9]$/.test(key) ? 'Digit' + key : key.length > 1 ? key : '';
  const init = { key, code, bubbles: true, cancelable: true, composed: true,
    metaKey: modifiers.includes('cmd'), shiftKey: modifiers.includes('shift'),
    altKey: modifiers.includes('alt'), ctrlKey: modifiers.includes('ctrl') };
  const allowed = target.dispatchEvent(new KeyboardEvent('keydown', init));
  if (allowed && key === 'Enter' && target.form && target.matches('input')) {
    target.form.requestSubmit();
  }
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return allowed;
}`

/**
 * Listen for the next press of a pointer or key in a document, to tell whether
 * real input reached it. Returns false where it cannot tell: a key press goes
 * to a focused iframe, whose events this document never sees.
 */
const WATCH_INPUT = `function (type) {
  const seen = { input: false };
  globalThis.${INJECTED}Seen = seen;
  addEventListener(type, () => { seen.input = true }, { capture: true, once: true });
  return type !== 'keydown' || !(document.activeElement instanceof HTMLIFrameElement);
}`

const INPUT_SEEN = `function () {
  return Boolean(globalThis.${INJECTED}Seen && globalThis.${INJECTED}Seen.input);
}`

/** Whether the page draws: an animation frame comes within 200 ms (60 a second when it does). */
const DRAWS = `function () {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve(true));
    setTimeout(() => resolve(false), 200);
  });
}`

/** Hide small fixed/sticky chrome (navbars, floating bars) for lower full-page slices. */
const HIDE_STICKY = `function () {
  const saved = (globalThis.${INJECTED}Sticky ??= []);
  const maxH = innerHeight * 0.35;
  for (const el of document.querySelectorAll('*')) {
    const pos = getComputedStyle(el).position;
    if (pos !== 'fixed' && pos !== 'sticky') continue;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.height >= maxH) continue;
    saved.push([el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]);
    el.style.setProperty('visibility', 'hidden', 'important');
  }
}`

const RESTORE_STICKY = `function () {
  const saved = globalThis.${INJECTED}Sticky;
  if (!saved) return;
  for (const [el, val, prio] of saved) {
    if (val) el.style.setProperty('visibility', val, prio);
    else el.style.removeProperty('visibility');
  }
  saved.length = 0;
}`

/** Scroll the window instantly to `y` and wait one frame so the compositor paints it. */
const SCROLL_TO = `async function (y) {
  window.scrollTo({ top: y, behavior: 'instant' });
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
    setTimeout(resolve, 60);
  });
  return {
    y: Math.round(window.scrollY),
    height: Math.round((document.scrollingElement || document.documentElement).scrollHeight),
    viewW: Math.round(innerWidth),
    viewH: Math.round(innerHeight)
  };
}`

/** The viewport's size in CSS pixels, scrollbars included: the area screenshots show. */
const VIEWPORT = `function () {
  return { width: innerWidth, height: innerHeight };
}`

/**
 * The field that has keyboard focus, by its label: '' for one with none, or
 * one inside an iframe, which this frame cannot read; null when what has focus
 * takes no text.
 */
const FOCUSED_FIELD = `function () {
  const field = document.activeElement;
  if (!field || field === document.body) return null;
  if (field.tagName === 'IFRAME') return '';
  const takesText =
    field.isContentEditable ||
    field.matches('textarea, select, input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=image], [type=hidden])');
  if (!takesText) return null;
  const label =
    field.getAttribute('aria-label') ||
    (field.labels && field.labels[0] && field.labels[0].innerText) ||
    field.getAttribute('placeholder') ||
    field.getAttribute('name') ||
    '';
  return label.replace(/\\s+/g, ' ').trim().slice(0, 60);
}`

/** A frame of the page, and the DevTools session its document lives in. */
interface FrameTarget {
  frameId: string
  /** Out-of-process iframes have their own session; the page's process has none. */
  sessionId?: string
  /** The frame holding this frame's <iframe>; none for the page itself. */
  parent?: FrameTarget
}

interface Point {
  x: number
  y: number
}

interface Size {
  width: number
  height: number
}

/** An element ready to be pointed at: its centre in its frame and in the page, and its size. */
interface PointedAt {
  frame: FrameTarget
  local: Point
  page: Point
  size: Size
  /** Whether the page draws: covered or minimized, it does not. */
  drawn: boolean
}

/** The size a page is laid out at (see emulate), and the scale its view draws it at. */
type Emulation = PageViewport & { scale: number }

/**
 * Chrome's user agent on an Android phone, from the desktop one: the reduced
 * form Chrome sends there, with the same Chrome version.
 */
function mobileUserAgent(desktop: string): string {
  return desktop
    .replace(/\([^)]*\)/, '(Linux; Android 10; K)')
    .replace(/ Safari\//, ' Mobile Safari/')
}

/**
 * What pages read from navigator.userAgentData and the Sec-CH-UA headers on
 * that phone. A user agent set without it reports no browser and no phone.
 */
function mobileClientHints(): object {
  const version = process.versions.chrome
  return {
    brands: [{ brand: 'Chromium', version: version.split('.')[0] }],
    fullVersionList: [{ brand: 'Chromium', version }],
    platform: 'Android',
    platformVersion: '10.0.0',
    architecture: '',
    model: 'K',
    mobile: true
  }
}

/** What an action by name is for, which tells what it may act on (see NAMED). */
export type NamedFor = 'click' | 'type' | 'select'

/** An element the snapshot names. */
interface Named {
  ref: string
  role: string
  name: string
}

/** How an element reads in an error: button “Save” (e12). */
function namedText({ ref, role, name }: Named): string {
  return `${role}${name ? ` “${name}”` : ''} (${ref})`
}

/** A frame's ARIA tree, and what changed in it (undefined when it has nothing to compare with). */
interface FrameTree {
  full: string
  changes?: string
}

/** A page function's answer: the result, or why the element is not ready yet. */
type Attempt<T> = { done: T } | { problem: string; by?: string }

/** A server's answer to a request, as the protocol reports it. */
interface ResponseInfo {
  status: number
  statusText: string
  mimeType: string
  headers: Record<string, string>
}

interface RemoteResult {
  result: { value?: unknown; objectId?: string }
  exceptionDetails?: { text?: string; exception?: { description?: string } }
}

const PROBLEMS: Record<string, (by?: string) => string> = {
  visible: () => 'is not visible',
  enabled: () => 'is disabled',
  editable: () => 'is read-only',
  moving: () => 'keeps moving (it is still animating)',
  outside: () => 'is outside the visible part of the page',
  covered: (by) => `is covered by ${by}, which would get the click instead`
}

/** Errors that mean the document or frame went away mid-command. */
const PAGE_CHANGED =
  /context was destroyed|cannot find context|no frame for given id|frame with the given id was not found|inspected target navigated or closed/i

/** The document or frame went away; `started` is false when what was asked of it never ran. */
class PageChangedError extends Error {
  constructor(readonly started: boolean) {
    super(
      'The page changed while it was being read (it navigated or a frame went away). Take a new snapshot.'
    )
  }
}

function staleRef(ref: string): string {
  return `No element with ref ${ref}. Refs change when the page does; take a new snapshot.`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** A DevTools command the page did not answer in time. */
class PageTimeoutError extends Error {}

export function withTimeout<T>(promise: Promise<T>, ms: number, error: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(error()), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function valueOf(response: RemoteResult): unknown {
  const details = response.exceptionDetails
  if (details) {
    const message = details.exception?.description ?? details.text ?? 'The script failed'
    // Keep the message, not the stack of Playwright's bundled script.
    throw new Error(message.replace(/\n\s+at [\s\S]*$/, ''))
  }
  return response.result.value
}

/** One argument a page passed to console, as the console would show it. */
interface ConsoleArg {
  type: string
  subtype?: string
  value?: unknown
  description?: string
  /** An object's first properties, as the console shows them beside it. */
  preview?: { overflow: boolean; properties: { name: string; type: string; value?: string }[] }
}

function consoleArg(arg: ConsoleArg): string {
  if (arg.type === 'string') return arg.value as string
  // An error's description is its message and stack.
  if (arg.preview && arg.subtype !== 'error') {
    const list = arg.subtype === 'array'
    const shown = arg.preview.properties.map((property) => {
      const value = property.type === 'string' ? JSON.stringify(property.value) : property.value
      return list ? value : `${property.name}: ${value}`
    })
    if (arg.preview.overflow) shown.push('…')
    return list ? `[${shown.join(', ')}]` : `{${shown.join(', ')}}`
  }
  try {
    return JSON.stringify(arg.value) ?? arg.description ?? arg.type
  } catch {
    return arg.description ?? '…'
  }
}

/** A picture of the page from its screencast (Page.screencastFrame). */
export interface ScreencastFrame {
  /** JPEG. */
  jpeg: Buffer
  /** The page's viewport in CSS pixels, which the picture shows all of. */
  width: number
  height: number
}

/** What a screencast was started with, to start it again after the page reconnects. */
interface Screencast {
  maxWidth: number
  maxHeight: number
  onFrame: (frame: ScreencastFrame, ack: () => void) => void
  /** Takes a picture again after one could not be taken. */
  retry?: NodeJS.Timeout
}

/** One console message or failed request, kept for the console tool. */
export interface PageLogEntry {
  /** Its place among all the page logged, to tell the ones not read yet. */
  n: number
  /** When it happened, as Date.now(). */
  at: number
  /** 'log' is everything the page printed that is neither an error nor a warning. */
  level: 'error' | 'warning' | 'log'
  text: string
}

/** One request the page made, kept for the network tool. */
export interface PageRequest {
  /** Its name for the agent, like r12. */
  id: string
  /** The protocol's name for it, which its body is asked by. */
  requestId: string
  method: string
  url: string
  /** What it is for, as DevTools names it: Document, Fetch, XHR, Script, Image and so on. */
  type: string
  /** When it was sent, as Date.now(). */
  at: number
  headers: Record<string, string>
  /** The body it sent, when it is small enough to come with the request. */
  postData?: string
  hasPostData: boolean
  /** Unset until the server answers. */
  status?: number
  mimeType?: string
  responseHeaders?: Record<string, string>
  /** How long it took, in milliseconds; unset while it is in flight. */
  ms?: number
  /** Why it failed, when no answer came. */
  error?: string
}

/** A request with the bodies it sent and got, or why one is not there. */
export interface PageRequestDetails {
  request: PageRequest
  sent?: string
  received: string
}

function clippedBody(body: string): string {
  if (body.length <= MAX_BODY) return body
  return `${body.slice(0, MAX_BODY)}\n[Cut at ${MAX_BODY} of ${body.length} characters.]`
}

function withoutSecrets(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !SECRET_HEADERS.has(name.toLowerCase()))
  )
}

function clipped(text: string): string {
  return text.length <= MAX_LOG_TEXT ? text : `${text.slice(0, MAX_LOG_TEXT)}…`
}

export class PageDriver {
  private readonly cdp: Electron.Debugger
  private attaching?: Promise<void>
  /** DevTools sessions of out-of-process iframes, by frame id. */
  private readonly frameSessions = new Map<string, string>()
  /** Cached main frame id (cleared on reset), avoiding repeated Page.getFrameTree calls. */
  private mainFrameId?: string
  /** Cached isolated world context ids with Playwright injected, keyed by `${sessionId}:${frameId}`. */
  private readonly isolatedContexts = new Map<string, number>()
  /** Monotonic generation bumped on any navigation/context loss so in-flight creates never poison the cache. */
  private contextGen = 0
  /** Refs actually returned to the agent in this document, so truncated diffs expand unseen nodes. */
  private readonly seenRefs = new Set<string>()
  /** Whether the last full snapshot of this document was truncated at MAX_SNAPSHOT. */
  private wasTruncated = false
  /** Latest scroll/viewport dimensions from the main frame snapshot. */
  private lastScroll?: { y: number; height: number; viewW: number; viewH: number }
  /** Numbers that name iframes in refs (f1e5), stable while the page lives. */
  private readonly frameNumbers = new Map<string, number>()
  /** Iframes in the latest snapshot, by number. */
  private frames = new Map<number, FrameTarget>()
  /**
   * The page's own script context of each frame, by frame id, for evaluate.
   * Context ids are only unique within their session.
   */
  private readonly pageContexts = new Map<string, { id: number; sessionId?: string }>()
  /** The drag Chromium handed over while a drag was intercepted (see drag). */
  private interceptedDrag?: unknown
  /** Console messages and failed requests, oldest first, for the console tool. */
  private readonly log: PageLogEntry[] = []
  /** How many messages the page has logged, and how many of them the agent has read. */
  private logged = 0
  private logRead = 0
  /** The last tree read, without focus, to tell a focus move from a change (see changes). */
  private lastTree?: string
  /** The page's recent requests, oldest first, for the network tool. */
  private readonly requests: PageRequest[] = []
  /** The ones in flight, by the protocol's id. */
  private readonly inFlight = new Map<string, PageRequest>()
  /** How many requests the page has made, which numbers them (r1, r2…). */
  private requested = 0
  private readonly eventListeners = new Set<
    (method: string, params: unknown, sessionId?: string) => void
  >()
  /** The size the page is to be laid out at, while it is not its view's (see emulate). */
  private emulation?: Emulation
  /** What the page has of it now; the protocol drops all of it when it detaches. */
  private emulated?: Emulation
  /** Settles once the latest emulate is applied, and rejects if that failed. */
  emulating: Promise<void> = Promise.resolve()
  /** The screencast running, if one is (see screencast). */
  private casting?: Screencast
  /** How many documents the page has had: a ref is only good in the one it was read in. */
  documents = 0
  /** The page's document has been read whole; its images may still be loading. */
  private documentRead = false
  /** It is Chromium's own page for an address that could not be loaded. */
  private unreachable = false
  /** Whether the agent's cursor shows what it does (see page-cursor.ts). */
  cursor = true
  private cursorAt?: Point
  /** The cursor's last move, while it is on its way to the page. */
  private cursorMoving: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly contents: WebContents,
    /**
     * Electron opened its own dialog (one the page preload did not catch), or
     * it closed (undefined). Only the user can answer it.
     */
    private readonly onNativeDialog: (
      dialog: { type: 'alert' | 'confirm'; message: string } | undefined
    ) => void,
    /**
     * Whether the page is in the panel. Chromium drops clicks and key presses
     * for a page that is not on screen, so pages parked out of sight (other
     * tabs, background chats) get those events made inside the page instead.
     * Pages in the panel get real input, made inside the page too when it does
     * not arrive (the app window is minimized or covered).
     */
    private readonly onScreen: () => boolean
  ) {
    this.cdp = contents.debugger
  }

  /**
   * Connect to the page, if not yet. Its requests are kept from then on, so a
   * page is connected to before it is sent somewhere (see the network tool).
   */
  attach(): Promise<void> {
    this.attaching ??= this.connect().catch((error) => {
      this.detach()
      throw error
    })
    return this.attaching
  }

  private async connect(): Promise<void> {
    // Commands sent before a page commits its first document never answer.
    if (!this.contents.getURL()) await this.firstDocument()
    this.cdp.attach('1.3')
    this.cdp.on('message', this.onMessage)
    this.cdp.on('detach', this.reset)
    this.documentRead = !this.contents.isLoadingMainFrame()
    this.contents.on('did-start-navigation', this.onNavigation)
    await this.send('Page.enable')
    // For the console and network tools: what the page prints and throws, and its requests.
    await this.send('Runtime.enable')
    await this.send('Log.enable')
    await this.send('Network.enable')
    await this.followIframes()
    // Connected again after the page's renderer crashed: it keeps its size, and its screencast.
    await this.applyEmulation()
    if (this.casting) await this.startCasting()
  }

  /**
   * Send pictures of the page, one now and one each time it changes, each no
   * bigger than the size given (in the display's pixels), until
   * stopScreencast. The next comes only once the last is acknowledged, so a
   * slow receiver gets fewer, not late ones. A page out of sight is made to
   * draw first (see ensureDrawing); it keeps drawing from then on.
   *
   * Chromium's screencast tells when the page changed, but its own pictures
   * are of the whole view: a parked view keeps the size it last had on screen,
   * with a page laid out at a set size drawn in its corner (see screenshot).
   * So each picture is taken as a screenshot is, of the page's area only.
   */
  async screencast(
    maxWidth: number,
    maxHeight: number,
    onFrame: Screencast['onFrame']
  ): Promise<void> {
    const casting: Screencast = { maxWidth, maxHeight, onFrame }
    this.casting = casting
    await this.attach()
    await this.ensureDrawing()
    // Stopped while it attached.
    if (this.casting !== casting) return
    await this.startCasting()
    await this.castPicture(casting, () => undefined)
  }

  private startCasting(): Promise<unknown> {
    // Only when its frames come matters: they are kept small.
    return this.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 10,
      maxWidth: SIGNAL_SIZE,
      maxHeight: SIGNAL_SIZE
    })
  }

  /**
   * A picture of the page now, while it is cast: for a page that finished
   * loading out of sight, which tells the screencast of no change until it is
   * drawn again.
   */
  castNow(): void {
    if (this.casting) void this.castPicture(this.casting, () => undefined)
  }

  /** Take a picture of the page and hand it on, with what lets the next one come. */
  private async castPicture(casting: Screencast, ack: () => void): Promise<void> {
    try {
      const { image, width, height } = await this.picture()
      if (this.casting !== casting) return
      if (image.isEmpty()) throw new Error('The page has not drawn anything yet.')
      clearTimeout(casting.retry)
      casting.retry = undefined
      const size = image.getSize()
      const fit = Math.min(1, casting.maxWidth / size.width, casting.maxHeight / size.height)
      const scaled =
        fit < 1
          ? image.resize({
              width: Math.round(size.width * fit),
              height: Math.round(size.height * fit),
              quality: 'good'
            })
          : image
      casting.onFrame({ jpeg: scaled.toJPEG(SCREENCAST_QUALITY), width, height }, ack)
    } catch {
      ack()
      // A page changing as it was taken, or one with nothing drawn yet (a view that has never
      // been on screen draws once something changes on it): the page may not change again.
      if (this.casting === casting) {
        casting.retry ??= setTimeout(() => {
          casting.retry = undefined
          if (this.casting === casting) void this.castPicture(casting, () => undefined)
        }, CAST_RETRY_MS)
      }
    }
  }

  stopScreencast(): void {
    if (!this.casting) return
    clearTimeout(this.casting.retry)
    this.casting = undefined
    if (this.cdp.isAttached()) this.send('Page.stopScreencast').catch(() => undefined)
  }

  /**
   * Lay the page out at a size in CSS pixels, whatever its view's size, drawn
   * at `scale` (its view being that size times the scale); or at its view's
   * size again (undefined). A mobile page also gets a phone's touch screen,
   * user agent and viewport handling; pages read the first two as they load,
   * so they show once it reloads. Applied in order; see `emulating`.
   */
  emulate(viewport: PageViewport | undefined, scale = 1): void {
    this.emulation = viewport && { ...viewport, scale }
    const next = this.emulating
      .catch(() => undefined)
      .then(async () => {
        // A page that was never set to a size needs nothing undone.
        if (!this.emulation && !this.emulated) return
        await this.attach()
        await this.applyEmulation()
      })
    // Failures surface where someone waits for them (set_viewport), not as unhandled.
    next.catch(() => undefined)
    this.emulating = next
  }

  /** Bring the page's emulation in line with what was asked, sending only what differs. */
  private async applyEmulation(): Promise<void> {
    const want = this.emulation
    const had = this.emulated
    if (
      want?.width !== had?.width ||
      want?.height !== had?.height ||
      want?.mobile !== had?.mobile ||
      want?.scale !== had?.scale
    ) {
      await (want
        ? this.send('Emulation.setDeviceMetricsOverride', {
            width: want.width,
            height: want.height,
            // The display's own.
            deviceScaleFactor: 0,
            mobile: want.mobile,
            scale: want.scale,
            // The view keeps the size the app gives it; the page is scaled into it.
            dontSetVisibleSize: true
          })
        : this.send('Emulation.clearDeviceMetricsOverride'))
    }
    if ((want?.mobile ?? false) !== (had?.mobile ?? false)) {
      const mobile = want?.mobile ?? false
      await this.send('Emulation.setTouchEmulationEnabled', {
        enabled: mobile,
        ...(mobile ? { maxTouchPoints: 5 } : {})
      })
      // An empty user agent puts the browser's own back.
      await this.send(
        'Emulation.setUserAgentOverride',
        mobile
          ? {
              userAgent: mobileUserAgent(this.contents.getUserAgent()),
              platform: 'Linux armv8l',
              userAgentMetadata: mobileClientHints()
            }
          : { userAgent: '' }
      )
    }
    this.emulated = want
  }

  private firstDocument(): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.contents.off('did-navigate', done)
        this.contents.off('did-fail-load', done)
        resolve()
      }
      const timer = setTimeout(done, COMMAND_TIMEOUT)
      this.contents.on('did-navigate', done)
      this.contents.on('did-fail-load', done)
    })
  }

  /** Cross-site iframes run in their own process and need their own sessions. */
  private followIframes(sessionId?: string): Promise<unknown> {
    return this.send(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: 'iframe' }]
      },
      sessionId
    )
  }

  /**
   * Disconnect from the page. Called before it closes and when its renderer
   * crashes: Electron can crash the whole app if a page is destroyed while the
   * debugger is still attached.
   */
  detach(): void {
    if (!this.attaching) return
    try {
      if (!this.contents.isDestroyed() && this.cdp.isAttached()) this.cdp.detach()
    } catch {
      // The page is already gone.
    }
    this.reset()
  }

  private readonly reset = (): void => {
    this.cdp.off('message', this.onMessage)
    this.cdp.off('detach', this.reset)
    this.contents.off('did-start-navigation', this.onNavigation)
    this.attaching = undefined
    this.emulated = undefined
    this.mainFrameId = undefined
    this.isolatedContexts.clear()
    this.contextGen++
    this.seenRefs.clear()
    this.wasTruncated = false
    this.lastScroll = undefined
    this.frameSessions.clear()
    this.frames.clear()
    this.pageContexts.clear()
    this.log.length = 0
    this.requests.length = 0
    this.inFlight.clear()
    this.onNativeDialog(undefined)
  }

  /** The page is on its way to another document. */
  private readonly onNavigation = (details: {
    isMainFrame: boolean
    isSameDocument: boolean
  }): void => {
    if (details.isMainFrame && !details.isSameDocument) this.documentRead = false
  }

  private readonly onMessage = (
    _event: Electron.Event,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): void => {
    if (method === 'Target.attachedToTarget') {
      const childSession = params.sessionId as string
      const target = params.targetInfo as { targetId: string }
      // An iframe target's id is its frame id.
      this.frameSessions.set(target.targetId, childSession)
      this.send('Page.enable', {}, childSession).catch(() => undefined)
      // For evaluate in the iframe: its frames' script contexts.
      this.send('Runtime.enable', {}, childSession).catch(() => undefined)
      this.send('Log.enable', {}, childSession).catch(() => undefined)
      this.followIframes(childSession).catch(() => undefined)
    } else if (method === 'Target.detachedFromTarget') {
      const detached = params.sessionId as string
      this.contextGen++
      for (const [frameId, id] of this.frameSessions) {
        if (id === detached) this.frameSessions.delete(frameId)
      }
      for (const key of this.isolatedContexts.keys()) {
        if (key.startsWith(`${detached}:`)) this.isolatedContexts.delete(key)
      }
    } else if (method === 'Runtime.executionContextCreated') {
      const context = params.context as {
        id: number
        auxData?: { frameId?: string; isDefault?: boolean }
      }
      if (context.auxData?.isDefault && context.auxData.frameId) {
        this.pageContexts.set(context.auxData.frameId, { id: context.id, sessionId })
      }
    } else if (
      method === 'Runtime.executionContextDestroyed' ||
      method === 'Runtime.executionContextsCleared'
    ) {
      this.contextGen++
      const prefix = `${sessionId ?? ''}:`
      for (const [key, id] of this.isolatedContexts) {
        if (
          key.startsWith(prefix) &&
          (method === 'Runtime.executionContextsCleared' || id === params.executionContextId)
        ) {
          this.isolatedContexts.delete(key)
        }
      }
      for (const [frameId, context] of this.pageContexts) {
        if (
          context.sessionId === sessionId &&
          (method === 'Runtime.executionContextsCleared' ||
            context.id === params.executionContextId)
        ) {
          this.pageContexts.delete(frameId)
        }
      }
    } else if (method === 'Page.frameNavigated') {
      const { frame } = params as {
        frame: { id: string; parentId?: string; unreachableUrl?: string }
      }
      this.contextGen++
      this.isolatedContexts.delete(`${sessionId ?? ''}:${frame.id}`)
      if (!sessionId && !frame.parentId) {
        for (const key of this.isolatedContexts.keys()) {
          if (key.startsWith(':')) this.isolatedContexts.delete(key)
        }
        this.mainFrameId = frame.id
        this.documents++
        this.unreachable = frame.unreachableUrl !== undefined
        this.seenRefs.clear()
        this.wasTruncated = false
        this.lastScroll = undefined
      }
    } else if (!sessionId && method === 'Page.domContentEventFired') {
      this.documentRead = true
    } else if (!sessionId && method === 'Page.screencastFrame') {
      // The page changed: a picture of it, and Chromium's next frame once it is shown.
      const frame = params as { sessionId: number }
      const casting = this.casting
      if (casting) {
        void this.castPicture(casting, () => {
          // A frame of a screencast since stopped needs no answer.
          if (this.casting !== casting) return
          this.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(
            () => undefined
          )
        })
      }
    } else if (method === 'Input.dragIntercepted') {
      this.interceptedDrag = params.data
    } else if (!sessionId && method === 'Page.javascriptDialogOpening') {
      // prompt() and beforeunload are answered by Electron at once, never shown.
      if (params.type === 'alert' || params.type === 'confirm') {
        this.onNativeDialog({ type: params.type, message: params.message as string })
      }
    } else if (!sessionId && method === 'Page.javascriptDialogClosed') {
      this.onNativeDialog(undefined)
    } else if (!sessionId && method === 'Runtime.consoleAPICalled') {
      const type = params.type as string
      const message = (params.args as ConsoleArg[]).map(consoleArg).join(' ')
      // Calls that print nothing, such as the end of a group, say nothing.
      if (message) this.addLog(type === 'error' || type === 'warning' ? type : 'log', message)
    } else if (!sessionId && method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails as RemoteResult['exceptionDetails']
      this.addLog(
        'error',
        details?.exception?.description ?? details?.text ?? 'An error was thrown'
      )
    } else if (method === 'Log.entryAdded') {
      const entry = params.entry as { source: string; level: string; text: string; url?: string }
      // Exceptions come through Runtime, failed requests through Network.
      if (entry.source !== 'javascript' && entry.source !== 'network') {
        if (entry.level === 'error' || entry.level === 'warning') {
          this.addLog(entry.level, entry.url ? `${entry.text} (${entry.url})` : entry.text)
        }
      }
    } else if (!sessionId && method === 'Network.requestWillBeSent') {
      const { requestId, request, type, redirectResponse } = params as {
        requestId: string
        request: {
          method: string
          url: string
          headers: Record<string, string>
          postData?: string
          hasPostData?: boolean
        }
        type?: string
        redirectResponse?: ResponseInfo
      }
      // A redirect sends the request again under the same id: the first one ends here.
      const redirected = this.inFlight.get(requestId)
      if (redirected && redirectResponse) {
        this.answered(redirected, redirectResponse)
        redirected.ms = Date.now() - redirected.at
      }
      const sent: PageRequest = {
        id: `r${++this.requested}`,
        requestId,
        method: request.method,
        url: request.url,
        type: type ?? 'Other',
        at: Date.now(),
        headers: withoutSecrets(request.headers),
        postData: request.postData,
        hasPostData: request.hasPostData ?? false
      }
      this.requests.push(sent)
      this.inFlight.set(requestId, sent)
      for (const dropped of this.requests.splice(0, this.requests.length - MAX_REQUESTS)) {
        if (this.inFlight.get(dropped.requestId) === dropped)
          this.inFlight.delete(dropped.requestId)
      }
    } else if (!sessionId && method === 'Network.responseReceived') {
      const { requestId, response } = params as { requestId: string; response: ResponseInfo }
      const request = this.inFlight.get(requestId)
      if (request) this.answered(request, response)
    } else if (!sessionId && method === 'Network.loadingFinished') {
      const { requestId } = params as { requestId: string }
      const request = this.inFlight.get(requestId)
      if (request) request.ms = Date.now() - request.at
      this.inFlight.delete(requestId)
    } else if (!sessionId && method === 'Network.loadingFailed') {
      const { requestId, errorText, canceled } = params as {
        requestId: string
        errorText: string
        canceled?: boolean
      }
      const request = this.inFlight.get(requestId)
      this.inFlight.delete(requestId)
      if (request) {
        request.ms = Date.now() - request.at
        request.error = canceled ? 'canceled' : errorText
      }
      // A canceled request is an aborted navigation, which says nothing.
      if (!canceled) {
        const name = request ? `${request.method} ${request.url}` : 'A request'
        this.addLog('error', `${name} failed (${errorText})`)
      }
    }
    for (const listener of this.eventListeners) listener(method, params, sessionId || undefined)
  }

  /** The next event of this kind from a session, or undefined after `timeout`. */
  private nextEvent<T>(
    method: string,
    sessionId: string | undefined,
    timeout: number
  ): Promise<T | undefined> {
    return new Promise((resolve) => {
      const listener = (name: string, params: unknown, from?: string): void => {
        if (name === method && from === sessionId) finish(params as T)
      }
      const finish = (value: T | undefined): void => {
        clearTimeout(timer)
        this.eventListeners.delete(listener)
        resolve(value)
      }
      const timer = setTimeout(() => finish(undefined), timeout)
      this.eventListeners.add(listener)
    })
  }

  private async send<T = unknown>(
    method: string,
    params: object = {},
    sessionId?: string,
    timeout = COMMAND_TIMEOUT
  ): Promise<T> {
    try {
      return await withTimeout(
        this.cdp.sendCommand(method, params, sessionId) as Promise<T>,
        timeout,
        () =>
          new PageTimeoutError(
            `The page did not respond within ${timeout / 1000}s (${method}). It may be busy or frozen.`
          )
      )
    } catch (error) {
      if (PAGE_CHANGED.test((error as Error).message)) {
        throw new PageChangedError(!/cannot find context/i.test((error as Error).message))
      }
      throw error
    }
  }

  /** Whether the page can be read: its document is there whole, or nothing is loading. */
  private get readable(): boolean {
    return this.documentRead || !this.contents.isLoadingMainFrame()
  }

  /** What the page asked for since a time that its content waits on, still in flight. */
  awaited(since: number): PageRequest[] {
    return this.pending().filter(
      (request) => request.at >= since && CONTENT_REQUESTS.has(request.type)
    )
  }

  /** Wait until `done()` becomes true (re-checked on CDP events) or `timeout` elapses. */
  private waitUntil(done: () => boolean, timeout: number): Promise<void> {
    if (done() || timeout <= 0) return Promise.resolve()
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        this.eventListeners.delete(check)
        this.contents.off('did-stop-loading', check)
        resolve()
      }
      const check = (): void => {
        if (done()) finish()
      }
      const timer = setTimeout(finish, timeout)
      this.eventListeners.add(check)
      this.contents.on('did-stop-loading', check)
      if (done()) finish()
    })
  }

  /**
   * Wait until the page is done with what was done to it at `since`: it has
   * the document it was sent to, the answers to the requests it made from then
   * on, and it stopped changing. Event-driven so fast responses wake immediately
   * without extra polling rounds; images are not waited for (see beforePicture).
   */
  async settle(since: number): Promise<void> {
    await this.attach()
    const deadline = Date.now() + LOAD_TIMEOUT
    let document: number | undefined
    let answersBy = 0
    while (Date.now() < deadline) {
      if (!this.readable) {
        await this.waitUntil(() => this.readable, deadline - Date.now())
        continue
      }
      // A new document makes requests of its own.
      if (document !== this.documents) {
        document = this.documents
        answersBy = Date.now() + ANSWERS_TIMEOUT
      }
      if (this.awaited(since).length > 0 && Date.now() < answersBy) {
        const waitMs = Math.min(answersBy, deadline) - Date.now()
        await this.waitUntil(
          () => !this.readable || document !== this.documents || this.awaited(since).length === 0,
          waitMs
        )
        if (!this.readable || document !== this.documents) continue
      }
      await this.watch(QUIET_MS, RESTLESS_MS)
      if (!this.readable || document !== this.documents) continue
      // Only loop again if the DOM update started new content requests within answersBy.
      if (Date.now() >= answersBy || !this.awaited(since).length) return
    }
  }

  /**
   * Stop what the page is still loading, such as the images of a page that is
   * about to be left: its end would otherwise pass for the next load's.
   */
  async stopLoading(): Promise<void> {
    if (!this.contents.isLoading()) return
    this.contents.stop()
    await this.waitUntil(() => !this.contents.isLoading(), 1000)
  }

  /**
   * Wait until the page has another document that can be read, for at most
   * `limit` milliseconds. An error page is none: the load itself fails then.
   */
  async nextDocument(limit: number): Promise<void> {
    const document = this.documents
    await this.waitUntil(
      () => document !== this.documents && this.documentRead && !this.unreachable,
      limit
    )
  }

  /** Wait until the page changes, for at most `limit` milliseconds. */
  nextChange(limit: number): Promise<void> {
    return this.watch(undefined, limit)
  }

  /** See WATCH. A page that goes away meanwhile has changed. */
  private async watch(quiet: number | undefined, limit: number): Promise<void> {
    try {
      const frame = await this.mainFrame()
      await this.call(frame, { contextId: await this.context(frame) }, WATCH, [quiet, limit])
    } catch (error) {
      if (error instanceof PageTimeoutError) throw error
      await sleep(20)
    }
  }

  private frameKey(frame: FrameTarget): string {
    return `${frame.sessionId ?? ''}:${frame.frameId}`
  }

  private async mainFrame(): Promise<FrameTarget> {
    if (this.mainFrameId) return { frameId: this.mainFrameId }
    const { frameTree } = await this.send<{ frameTree: { frame: { id: string } } }>(
      'Page.getFrameTree'
    )
    this.mainFrameId = frameTree.frame.id
    return { frameId: this.mainFrameId }
  }

  /** The frame's isolated world, cached per document with Playwright's script loaded once. */
  private async context(frame: FrameTarget): Promise<number> {
    const key = this.frameKey(frame)
    const cached = this.isolatedContexts.get(key)
    if (cached !== undefined) return cached
    const gen = this.contextGen
    let executionContextId: number
    try {
      const created = await this.send<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        // Sic: the protocol spells it this way.
        { frameId: frame.frameId, worldName: WORLD, grantUniveralAccess: false },
        frame.sessionId
      )
      executionContextId = created.executionContextId
    } catch (error) {
      if (!frame.sessionId && frame.frameId === this.mainFrameId) this.mainFrameId = undefined
      throw error
    }
    const evaluate = (expression: string): Promise<RemoteResult> =>
      this.send<RemoteResult>(
        'Runtime.evaluate',
        { expression, contextId: executionContextId, returnByValue: true },
        frame.sessionId
      )
    if (!valueOf(await evaluate(`Boolean(globalThis.${INJECTED})`))) {
      valueOf(await evaluate(await loadInjectScript()))
    }
    // Only cache if no navigation/context destruction occurred while setting up.
    if (this.contextGen === gen) this.isolatedContexts.set(key, executionContextId)
    return executionContextId
  }

  /** Run a page function in a frame's world, or on an object in it, and return its result. */
  private async call<T>(
    frame: FrameTarget,
    target: { contextId: number } | { objectId: string },
    fn: string,
    args: unknown[],
    /** Run as if the user had just interacted, so the page may open popups and pickers. */
    userGesture = false
  ): Promise<T> {
    const invoke = async (on: { executionContextId: number } | { objectId: string }): Promise<T> =>
      valueOf(
        await this.send<RemoteResult>(
          'Runtime.callFunctionOn',
          {
            functionDeclaration: fn,
            ...on,
            arguments: args.map((value) => ({ value })),
            returnByValue: true,
            awaitPromise: true,
            userGesture
          },
          frame.sessionId
        )
      ) as T
    if ('objectId' in target) return invoke({ objectId: target.objectId })
    return this.inContext(frame, target.contextId, (executionContextId) =>
      invoke({ executionContextId })
    )
  }

  /** Like `call`, for functions that return an element; gives its object id. */
  private element(
    frame: FrameTarget,
    contextId: number,
    fn: string,
    args: unknown[]
  ): Promise<string | undefined> {
    return this.inContext(frame, contextId, async (executionContextId) => {
      const response = await this.send<RemoteResult>(
        'Runtime.callFunctionOn',
        {
          functionDeclaration: fn,
          executionContextId,
          arguments: args.map((value) => ({ value })),
          returnByValue: false
        },
        frame.sessionId
      )
      valueOf(response)
      return response.result.objectId
    })
  }

  /**
   * Run something in a frame's isolated world. A world kept from before may be
   * gone though the page is the same: then it runs in a new one, but only when
   * it never started, since a click must not happen twice.
   */
  private async inContext<T>(
    frame: FrameTarget,
    contextId: number,
    run: (contextId: number) => Promise<T>
  ): Promise<T> {
    const document = this.documents
    try {
      return await run(contextId)
    } catch (error) {
      if (!(error instanceof PageChangedError)) throw error
      this.isolatedContexts.delete(this.frameKey(frame))
      const main = !frame.sessionId && frame.frameId === this.mainFrameId
      if (main) this.mainFrameId = undefined
      if (error.started || document !== this.documents) throw error
      return run(await this.context(main ? await this.mainFrame() : frame))
    }
  }

  private release(frame: FrameTarget, objectId: string): void {
    this.send('Runtime.releaseObject', { objectId }, frame.sessionId).catch(() => undefined)
  }

  /** Record refs actually returned to the agent, so truncated diffs expand unseen elements. */
  private recordSeen(text: string, replace: boolean): void {
    if (replace) this.seenRefs.clear()
    for (const ref of refsIn(text)) this.seenRefs.add(ref)
  }

  /** Concise scroll position note for scrollable pages, zero extra roundtrips. */
  scrollSummary(): string {
    const s = this.lastScroll
    if (!s || s.viewH <= 0 || s.height <= s.viewH + 50) return ''
    const maxScroll = Math.max(1, s.height - s.viewH)
    const pct = Math.min(100, Math.max(0, Math.round((s.y / maxScroll) * 100)))
    const screens = Math.max(1, Math.ceil(s.height / s.viewH))
    const current = Math.min(screens, Math.floor(s.y / s.viewH) + 1)
    return `Scroll: ${pct}% (screen ${current}/${screens}, ${s.viewW}×${s.viewH})`
  }

  /**
   * The page as an ARIA tree with refs, iframes included. `changes` compares
   * with it next. A page too big to show whole is read in parts: only the
   * element `ref` names and what is in it, or only the lines that show `find`
   * (see showing), which says where on the page something is.
   */
  async snapshot(part: { ref?: string; find?: string } = {}): Promise<string> {
    let tree = (await this.read()).full
    if (part.ref) {
      const under = subtree(tree, part.ref)
      if (under === undefined) throw new Error(staleRef(part.ref))
      tree = under
    }
    tree = compact(tree)
    const out = capped(part.find ? showing(tree, part.find) : tree)
    if (!part.ref && !part.find) {
      this.wasTruncated = out.truncated
      this.recordSeen(out.text, true)
    } else {
      this.recordSeen(out.text, false)
    }
    return out.text
  }

  /**
   * What changed on the page since the last snapshot or changes: the parts of
   * the tree that differ, empty when nothing did. Focus moving is not a change
   * here: every click moves it, and an update the click started (a request)
   * would otherwise look like it already came. Undefined when there is nothing
   * to compare with (a new document); `full` is the whole tree.
   */
  async changes(): Promise<{ changes?: string; full: string }> {
    const before = this.lastTree
    const { full, changes } = await this.read()
    const fullCompact = compact(full)
    const fullCapped = capped(fullCompact)
    if (changes === undefined) {
      this.wasTruncated = fullCapped.truncated
      this.recordSeen(fullCapped.text, true)
      return { full: fullCapped.text }
    }
    if (this.lastTree === before) return { full: fullCapped.text, changes: '' }
    let diff = compact(changes)
    // If a prior full snapshot was truncated, filtering or collapsing can reveal
    // elements that Playwright marks [unchanged] even though the agent never saw them.
    if (this.wasTruncated) {
      diff = expandUnseenChanges(diff, full, this.seenRefs)
    }
    const diffCapped = capped(shortened(diff))
    // What the cut left out was not seen either.
    if (diffCapped.truncated) this.wasTruncated = true
    this.recordSeen(diffCapped.text, false)
    return { full: fullCapped.text, changes: diffCapped.text }
  }

  /**
   * The page as a snapshot would show it now, read without becoming the tree
   * `changes` compares with next: for a wait that watches the page, which
   * still reports what changed since the agent last saw it. All of it, however
   * long: nobody reads it, it is searched.
   */
  async peek(): Promise<string> {
    return compact((await this.read(false)).full)
  }

  /** Extract clean readable text, links and content image URLs directly from the live DOM. */
  async readPage(options: ExtractOptions = {}): Promise<ExtractedPage> {
    await this.attach()
    const frame = await this.mainFrame()
    return this.call<ExtractedPage>(
      frame,
      { contextId: await this.context(frame) },
      READ_PAGE_SCRIPT,
      [options]
    )
  }

  private async read(track = true): Promise<FrameTree> {
    await this.attach()
    this.frames = new Map()
    const tree = await this.frameSnapshot(
      await this.mainFrame(),
      '',
      Date.now() + FRAMES_TIMEOUT,
      track
    )
    if (track) this.lastTree = tree.full.replaceAll(' [active]', '')
    return tree
  }

  /**
   * Validate a ref and return its role, name and value in a single roundtrip.
   * When the ref is gone, fails with matching replacement candidates so the
   * agent decides instead of guessing.
   */
  async inspectRef(ref: string): Promise<{ role: string; name: string; value: string }> {
    const frame = await this.frameOf(ref)
    const found = await this.call<{
      ref?: string
      role?: string
      name?: string
      value?: string
      was?: { role: string; name: string }
      matches?: string[]
    }>(frame, { contextId: await this.context(frame) }, LOCATE, [ref])
    if (found.ref) {
      return { role: found.role ?? '', name: found.name ?? '', value: found.value ?? '' }
    }
    if (!found.was || !found.matches) throw new Error(staleRef(ref))
    const was = found.was.name
      ? `${found.was.role} ${JSON.stringify(found.was.name)}`
      : found.was.role
    const nothing = `Nothing was done: ${ref} (${was}) is no longer on the page`
    const [only, ...others] = found.matches
    if (!only) throw new Error(`${nothing}. Take a new snapshot.`)
    if (!others.length) {
      throw new Error(
        `${nothing}, as the page replaced it. The page has one ${was} now, ${only}: act on it if it is the one you mean.`
      )
    }
    const listed = found.matches.slice(0, MAX_CANDIDATES).join(', ')
    const more = found.matches.length > MAX_CANDIDATES ? ' and more' : ''
    throw new Error(
      `${nothing}, as the page replaced it. The page has ${found.matches.length} like it now: ${listed}${more}. Act on the one you mean, or take a new snapshot to tell them apart.`
    )
  }

  /** Fail before an action when its ref names nothing on the page (see inspectRef). */
  async checkRef(ref: string): Promise<void> {
    await this.inspectRef(ref)
  }

  /** Keep a console or network message for the console tool. */
  private addLog(level: PageLogEntry['level'], text: string): void {
    this.log.push({ n: ++this.logged, at: Date.now(), level, text: clipped(text) })
    if (this.log.length <= MAX_LOG) return
    // A page that prints a lot does not push its errors out: plain messages go first.
    const plain = this.log.findIndex((entry) => entry.level === 'log')
    this.log.splice(Math.max(plain, 0), 1)
  }

  /** What a server answered a request with; an error status is logged as a failed request. */
  private answered(request: PageRequest, response: ResponseInfo): void {
    request.status = response.status
    request.mimeType = response.mimeType
    request.responseHeaders = withoutSecrets(response.headers)
    if (response.status >= 400) {
      const status = [response.status, response.statusText].filter(Boolean).join(' ')
      this.addLog('error', `${request.method} ${request.url} failed (${status})`)
    }
  }

  /**
   * The page's recent console messages and failed requests, oldest first; with
   * `unread`, only the ones not returned before. Either way they count as read.
   */
  logs(unread = false): PageLogEntry[] {
    const entries = this.log.filter((entry) => !unread || entry.n > this.logRead)
    this.logRead = this.logged
    return entries
  }

  /** How many messages the page has logged, to ask for the errors after them (errorsSince). */
  get logCount(): number {
    return this.logged
  }

  /** The errors logged after the first `count` messages. They stay unread for the console tool. */
  errorsSince(count: number): string[] {
    return this.log
      .filter((entry) => entry.n > count && entry.level === 'error')
      .map((entry) => entry.text)
  }

  /** The page's recent requests, oldest first. */
  network(): PageRequest[] {
    return [...this.requests]
  }

  /** The requests in flight that end by themselves: an event stream stays open for good. */
  pending(): PageRequest[] {
    return [...this.inFlight.values()].filter((request) => request.type !== 'EventSource')
  }

  /** One request by its id (r12), with the body it sent and the one it got. */
  async request(id: string): Promise<PageRequestDetails> {
    const request = this.requests.find((kept) => kept.id === id)
    if (!request) {
      throw new Error(`No request ${id}. The network tool lists the page's recent requests.`)
    }
    const sent =
      request.postData ??
      (request.hasPostData
        ? await this.send<{ postData: string }>('Network.getRequestPostData', {
            requestId: request.requestId
          }).then(
            (body) => body.postData,
            () => undefined
          )
        : undefined)
    return { request, sent: sent && clippedBody(sent), received: await this.received(request) }
  }

  /** The body a request got, or why there is none to show. */
  private async received(request: PageRequest): Promise<string> {
    if (request.error) return `[No answer came: ${request.error}.]`
    if (request.ms === undefined) return '[It is still in flight.]'
    try {
      const { body, base64Encoded } = await this.send<{ body: string; base64Encoded: boolean }>(
        'Network.getResponseBody',
        { requestId: request.requestId }
      )
      // Base64 is four characters for three bytes.
      if (base64Encoded) return `[Not text: about ${Math.round((body.length * 3) / 4)} bytes.]`
      return body ? clippedBody(body) : '[Empty.]'
    } catch {
      // Chromium keeps bodies for the document that asked for them, and redirects have none.
      return '[The page no longer keeps this body: it navigated since, or the request was redirected.]'
    }
  }

  private async frameSnapshot(
    frame: FrameTarget,
    refPrefix: string,
    deadline: number,
    track: boolean
  ): Promise<FrameTree> {
    const contextId = await this.context(frame)
    const { full, incremental, iframeRefs, scroll } = await this.call<{
      full: string
      incremental?: string
      iframeRefs: string[]
      scroll?: { y: number; height: number; viewW: number; viewH: number }
    }>(frame, { contextId }, SNAPSHOT, [refPrefix, track])
    if (!refPrefix && scroll) this.lastScroll = scroll
    if (!iframeRefs.length) return { full, changes: incremental }
    const children = new Map(
      await Promise.all(
        iframeRefs.map(
          async (ref) =>
            [ref, await this.iframeSnapshot(frame, contextId, ref, deadline, track)] as const
        )
      )
    )
    const under = (line: string, child: string): string[] => {
      const indent = `${/^\s*/.exec(line)![0]}  `
      return child.split('\n').map((childLine) => indent + childLine)
    }
    // Each iframe's content goes under its line, as in Playwright.
    const tree = full
      .split('\n')
      .flatMap((line) => {
        const ref = /^\s*- iframe (?:\[active\] )?\[ref=([^\]]+)\]/.exec(line)?.[1]
        const child = ref && children.get(ref)
        if (!child) return [line]
        return [`${line}:`, ...under(line, child.full)]
      })
      .join('\n')
    if (incremental === undefined) return { full: tree }
    // An iframe's changes follow the frame's own; a new document in it is all new.
    const changes = [...children].flatMap(([ref, child]) => {
      const changed = child && (child.changes ?? child.full)
      if (!changed) return []
      const line = `- <changed> iframe [ref=${ref}]`
      return [`${line}:`, ...under(line, changed)]
    })
    return { full: tree, changes: [incremental, ...changes].filter(Boolean).join('\n') }
  }

  /** An iframe's content, or a note when it cannot be read in the time left. */
  private async iframeSnapshot(
    parent: FrameTarget,
    parentContext: number,
    ref: string,
    deadline: number,
    track: boolean
  ): Promise<FrameTree | undefined> {
    const read = async (): Promise<FrameTree | undefined> => {
      const objectId = await this.element(parent, parentContext, ELEMENT, [ref])
      if (!objectId) return undefined
      const { node } = await this.send<{ node: { frameId?: string } }>(
        'DOM.describeNode',
        { objectId },
        parent.sessionId
      ).finally(() => this.release(parent, objectId))
      if (!node.frameId) return undefined
      const frame: FrameTarget = {
        frameId: node.frameId,
        sessionId: this.frameSessions.get(node.frameId) ?? parent.sessionId,
        parent
      }
      let number = this.frameNumbers.get(frame.frameId)
      if (!number) {
        number = this.frameNumbers.size + 1
        this.frameNumbers.set(frame.frameId, number)
      }
      this.frames.set(number, frame)
      return this.frameSnapshot(frame, `f${number}`, deadline, track)
    }
    // Said, so that an iframe that is slow to answer does not look empty.
    const unread =
      '[This iframe could not be read in time. Take a new snapshot, or a screenshot to see it.]'
    // Not a change: an iframe that answers next time is compared with its last tree.
    const late: FrameTree = { full: unread, changes: '' }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return late
    return withTimeout(read(), remaining, () => new Error('iframe took too long')).catch(() => late)
  }

  /** The frame a ref is in: the page itself, or the iframe numbered n for fn refs. */
  private async frameOf(ref: string): Promise<FrameTarget> {
    const match = /^(?:f(\d+))?e\d+$/.exec(ref)
    if (!match) {
      throw new Error(
        `"${ref}" is not a ref. Refs come from the snapshot and look like e12 or f1e3.`
      )
    }
    await this.attach()
    if (!match[1]) return this.mainFrame()
    const frame = this.frames.get(Number(match[1]))
    if (!frame) throw new Error(staleRef(ref))
    return frame
  }

  /**
   * Try an action on an element until it is ready (Playwright's actionability
   * checks), or fail with the reason it never was.
   */
  private async retry<T>(
    ref: string,
    action: string,
    attempt: (frame: FrameTarget, contextId: number, n: number) => Promise<Attempt<T>>
  ): Promise<T> {
    const frame = await this.frameOf(ref)
    const deadline = Date.now() + ACTION_TIMEOUT
    for (let n = 0; ; n++) {
      const result = await attempt(frame, await this.context(frame), n)
      if ('done' in result) return result.done
      if (result.problem === 'missing') throw new Error(staleRef(ref))
      if (Date.now() >= deadline) {
        const reason = PROBLEMS[result.problem]?.(result.by) ?? result.problem
        throw new Error(`Could not ${action} ${ref}: it ${reason}.`)
      }
      await sleep(100)
    }
  }

  /**
   * Where to point at an element, once it is ready for the action and on top:
   * in its frame's viewport, and in the page's (where input events go).
   */
  private target(ref: string, action: 'click' | 'hover'): Promise<PointedAt> {
    return this.retry<PointedAt>(ref, action, async (frame, contextId, n) => {
      const probe = await this.call<
        Point & Size & { drawn: boolean; problem?: string; by?: string }
      >(frame, { contextId }, PROBE, [
        ref,
        {
          states: action === 'click' ? ['visible', 'enabled'] : ['visible'],
          stable: true,
          onTop: true,
          drawing: this.onScreen(),
          align: ALIGNMENTS[n % ALIGNMENTS.length]
        }
      ])
      if (probe.problem) return { problem: probe.problem, by: probe.by }
      const page = await this.inPage(frame, probe, true)
      if (page.coveredBy) return { problem: 'covered', by: page.coveredBy }
      const size = { width: probe.width, height: probe.height }
      return {
        done: { frame, local: { x: probe.x, y: probe.y }, page, size, drawn: probe.drawn }
      }
    })
  }

  /**
   * A point in a frame's viewport, in the page's viewport, where input events
   * go. With `onTop`, also checks that nothing covers the iframes on the way.
   */
  private async inPage(
    frame: FrameTarget,
    point: Point,
    onTop: boolean
  ): Promise<Point & { coveredBy?: string }> {
    let { x, y } = point
    for (let child = frame; child.parent; child = child.parent) {
      const parent = child.parent
      const { backendNodeId } = await this.send<{ backendNodeId: number }>(
        'DOM.getFrameOwner',
        { frameId: child.frameId },
        parent.sessionId
      )
      const { object } = await this.send<{ object: { objectId: string } }>(
        'DOM.resolveNode',
        { backendNodeId, executionContextId: await this.context(parent) },
        parent.sessionId
      )
      try {
        const mapped = await this.call<Point & { coveredBy?: string }>(
          parent,
          { objectId: object.objectId },
          FRAME_POINT,
          [x, y, onTop]
        )
        if (mapped.coveredBy) return mapped
        ;({ x, y } = mapped)
      } finally {
        this.release(parent, object.objectId)
      }
    }
    return { x, y }
  }

  /**
   * Input goes to points of the page's view: a page drawn scaled into it (see
   * emulate) has its CSS pixels scaled with it. Wheel deltas stay CSS pixels.
   */
  private inView({ x, y }: Point): Point {
    const scale = this.emulation?.scale ?? 1
    return { x: x * scale, y: y * scale }
  }

  private mouse(type: string, point: Point, extra: object = {}): Promise<unknown> {
    return this.send('Input.dispatchMouseEvent', { type, ...this.inView(point), ...extra })
  }

  /**
   * The ref of the element a name means for an action, once the page has it
   * (see NAMED). Several are an error that lists them: which one is meant is
   * the agent's to say, never guessed.
   */
  async named(name: string, role: string | undefined, action: NamedFor): Promise<string> {
    await this.attach()
    const what = `${role ? `${role} ` : ''}“${name}”`
    const look = async (
      frame: FrameTarget,
      refPrefix: string
    ): Promise<{ found: Named[]; near: Named[]; iframes: number }> =>
      this.call(frame, { contextId: await this.context(frame) }, NAMED, [
        name,
        role ?? null,
        action,
        refPrefix
      ])
    const deadline = Date.now() + NAMED_TIMEOUT
    for (;;) {
      const main = await look(await this.mainFrame(), '')
      const { found, near } = main
      if (!found.length && main.iframes) {
        // Reading the page finds its iframes.
        await this.read(false)
        for (const [number, frame] of this.frames) {
          const inside = await look(frame, `f${number}`).catch(() => undefined)
          if (inside) {
            found.push(...inside.found)
            near.push(...inside.near)
          }
        }
      }
      const [only, ...others] = found
      if (only && !others.length) return only.ref
      const list = (elements: Named[]): string =>
        elements.slice(0, MAX_CANDIDATES).map(namedText).join(', ') +
        (elements.length > MAX_CANDIDATES ? ' and more' : '')
      if (only) {
        throw new Error(
          `${found.length} elements are named ${what}: ${list(found)}. Use the ref of the one you mean.`
        )
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Nothing to ${action === 'type' ? 'type into' : action === 'select' ? 'select in' : 'act on'} is named ${what}.${near.length ? ` Close to it: ${list(near)}.` : ''}`
        )
      }
      await sleep(NAMED_RETRY_MS)
    }
  }

  /** A control's role, name and value (see NAME_AND_VALUE), to tell what acting on it would do. */
  async nameAndValue(ref: string): Promise<{ role: string; name: string; value: string }> {
    const frame = await this.frameOf(ref)
    const found = await this.call<{ role: string; name: string; value: string } | null>(
      frame,
      { contextId: await this.context(frame) },
      NAME_AND_VALUE,
      [ref]
    )
    if (!found) throw new Error(staleRef(ref))
    return found
  }

  /**
   * Show the agent's cursor going somewhere, beside the action: nothing waits
   * for it, and a page that cannot show it loses nothing. Only for pages
   * someone can see.
   */
  private showCursor(to: Point, size?: Size, press = false): void {
    if (!this.cursor || !(this.onScreen() || this.casting)) return
    const move: CursorMove = { from: this.cursorAt, to: { x: to.x, y: to.y }, size, press }
    this.cursorAt = move.to
    this.cursorMoving = this.mainFrame()
      .then(async (frame) =>
        this.call(frame, { contextId: await this.context(frame) }, CURSOR, [move])
      )
      .catch(() => undefined)
  }

  /** The same for the element an action has just acted on. */
  private showCursorOn(ref: string): void {
    if (!this.cursor || !(this.onScreen() || this.casting)) return
    void this.box(ref)
      .then(({ x, y, width, height }) =>
        this.showCursor({ x: x + width / 2, y: y + height / 2 }, { width, height })
      )
      .catch(() => undefined)
  }

  /** Get the page ready for a picture or a PDF of it (see BEFORE_PICTURE). */
  async beforePicture(): Promise<void> {
    await this.cursorMoving
    const frame = await this.mainFrame()
    await this.call(frame, { contextId: await this.context(frame) }, BEFORE_PICTURE, [
      PICTURE_WAIT_MS
    ])
  }

  async click(ref: string): Promise<void> {
    const { frame, local, page, size, drawn } = await this.target(ref, 'click')
    this.showCursor(page, size, true)
    const contextId = await this.context(frame)
    // Chromium holds mouse input for a page that draws nothing for up to 5 s.
    if (this.onScreen() && drawn) {
      await this.call(frame, { contextId }, WATCH_INPUT, ['pointerdown'])
      await this.mouse('mouseMoved', page)
      await this.mouse('mousePressed', page, { button: 'left', clickCount: 1 })
      await this.mouse('mouseReleased', page, { button: 'left', clickCount: 1 })
      // A page that went away (the click navigated) got the click.
      const arrived = await this.call<boolean>(frame, { contextId }, INPUT_SEEN, []).catch(
        () => true
      )
      if (arrived) return
    }
    const clicked = await this.call<boolean>(
      frame,
      { contextId },
      CLICK_IN_PAGE,
      [ref, local.x, local.y],
      true
    )
    if (!clicked) throw new Error(staleRef(ref))
  }

  async hover(ref: string): Promise<void> {
    // Mouse moves reach pages that are not on screen too.
    const { page, size } = await this.target(ref, 'hover')
    this.showCursor(page, size)
    await this.mouse('mouseMoved', page)
  }

  /** The label of the field that has keyboard focus; see FOCUSED_FIELD. */
  async focusedField(): Promise<string | null> {
    await this.attach()
    const frame = await this.mainFrame()
    return this.call(frame, { contextId: await this.context(frame) }, FOCUSED_FIELD, [])
  }

  /** The viewport's size in CSS pixels, the unit of screenshots and of input at a point. */
  async viewport(): Promise<{ width: number; height: number }> {
    await this.attach()
    const frame = await this.mainFrame()
    return this.call(frame, { contextId: await this.context(frame) }, VIEWPORT, [])
  }

  /**
   * Make sure the page draws. A page that has never been on screen, such as a
   * background chat's, reports itself visible but draws no frames until asked
   * for one. Until then Chromium holds mouse moves and wheel turns for the next
   * frame (about 5 s each, measured) and key presses never arrive. A capture
   * asks for a frame (invalidate does not); the page keeps drawing from then on.
   */
  private async ensureDrawing(): Promise<void> {
    if (this.onScreen()) return
    const frame = await this.mainFrame()
    const drawing = await this.call<boolean>(
      frame,
      { contextId: await this.context(frame) },
      DRAWS,
      []
    )
    if (!drawing) await this.capture()
  }

  /** Fail unless the points are in the viewport, where input at a point goes. */
  private async inViewport(...points: Point[]): Promise<void> {
    await this.ensureDrawing()
    const { width, height } = await this.viewport()
    for (const { x, y } of points) {
      if (x < 0 || y < 0 || x >= width || y >= height) {
        throw new Error(
          `(${x}, ${y}) is outside the page, which is ${width}×${height}: use a point of the latest screenshot.`
        )
      }
    }
  }

  /**
   * Click at a point of the viewport, in the screenshot's pixels: for what has
   * no ref, such as a canvas (remote desktops, VMs, emulators, games, maps).
   * Chromium sends the input to whatever is at the point, iframes included.
   */
  async clickAt(point: Point, button: MouseButton, clicks: number): Promise<void> {
    await this.inViewport(point)
    this.showCursor(point, undefined, true)
    await this.tapAt(point, button, clicks)
  }

  /**
   * Click at a point taken from a picture of the page, so in its viewport:
   * the remote link's taps. Unlike clickAt, the page is not asked its size
   * first, which a busy page answers late (see wheelAt).
   */
  async tapAt(point: Point, button: MouseButton = 'left', clicks = 1): Promise<void> {
    await this.attach()
    await this.ensureDrawing()
    await this.mouse('mouseMoved', point)
    for (let count = 1; count <= clicks; count++) {
      const held = { button, clickCount: count }
      await this.mouse('mousePressed', point, { ...held, buttons: BUTTONS[button] })
      await this.mouse('mouseReleased', point, { ...held, buttons: 0 })
    }
  }

  /** Move the mouse to a point of the viewport without pressing a button. */
  async moveTo(point: Point): Promise<void> {
    await this.inViewport(point)
    this.showCursor(point)
    await this.mouse('mouseMoved', point)
  }

  /**
   * Press the left button at one point, move to another in steps, and let go.
   * Dragging an element the page made draggable (and links and images, which
   * are by default) starts a drag and drop, which would otherwise be handed to
   * macOS and follow the user's own pointer; it is intercepted and finished
   * here, as Playwright does.
   */
  async drag(from: Point, to: Point): Promise<void> {
    await this.inViewport(from, to)
    this.showCursor(from, undefined, true)
    const held = { button: 'left', buttons: BUTTONS.left }
    this.interceptedDrag = undefined
    await this.send('Input.setInterceptDrags', { enabled: true })
    try {
      await this.mouse('mouseMoved', from)
      await this.mouse('mousePressed', from, { ...held, clickCount: 1 })
      let dragging = false
      for (let step = 1; step <= DRAG_STEPS; step++) {
        const point = {
          x: from.x + ((to.x - from.x) * step) / DRAG_STEPS,
          y: from.y + ((to.y - from.y) * step) / DRAG_STEPS
        }
        if (dragging) {
          await this.dragEvent('dragOver', point)
          continue
        }
        await this.mouse('mouseMoved', point, held)
        // Chromium reports a drag before it answers the move that started it.
        if (this.interceptedDrag) {
          dragging = true
          await this.dragEvent('dragEnter', point)
        }
      }
      this.showCursor(to)
      if (dragging) await this.dragEvent('drop', to)
      else await this.mouse('mouseReleased', to, { ...held, buttons: 0, clickCount: 1 })
    } finally {
      this.interceptedDrag = undefined
      await this.send('Input.setInterceptDrags', { enabled: false }).catch(() => undefined)
    }
  }

  private dragEvent(type: string, point: Point): Promise<unknown> {
    return this.send('Input.dispatchDragEvent', {
      type,
      ...this.inView(point),
      data: this.interceptedDrag
    })
  }

  /**
   * Turn the mouse wheel at a point of the viewport; positive pixels scroll
   * down, and positive `sideways` pixels right.
   */
  async wheel(point: Point, pixels: number, sideways = 0): Promise<void> {
    await this.inViewport(point)
    await this.wheelAt(point, pixels, sideways)
  }

  /**
   * Turn the wheel at a point taken from a picture of the page, so in its
   * viewport: the remote link's scrolls. Unlike wheel, the page is not asked
   * its size first: a busy page (a feed loading as it scrolls) answers late,
   * and each scroll waited for it.
   */
  async wheelAt(point: Point, pixels: number, sideways = 0): Promise<void> {
    await this.attach()
    await this.ensureDrawing()
    await this.mouse('mouseWheel', point, { deltaX: sideways, deltaY: pixels })
  }

  /**
   * Type text as key presses into whatever has keyboard focus, like
   * Playwright's keyboard.type: each character is a key down and up on a US
   * keyboard. Apps drawn on a canvas, such as remote desktops and emulators,
   * read keys, not text, so capitals and symbols are typed with Shift held, as
   * on a real keyboard, and a character no US key types (é, emoji) is a key
   * press of that character, where Playwright would insert it as text.
   */
  async typeText(text: string): Promise<void> {
    const { keys } = await loadKeyMaps()
    await this.attach()
    await this.ensureDrawing()
    for (const char of text) {
      const key = keys.get(char) ?? { key: char, code: '', keyCode: 0, text: char }
      await this.keyPress(key, key.shift ? ['shift'] : [])
    }
  }

  /**
   * Press a key as real key events, with modifiers held around it: their key
   * downs, the key's down and up, and their key ups.
   */
  private async keyPress(key: KeyDescription, modifiers: Modifier[]): Promise<void> {
    let bits = 0
    for (const name of modifiers) {
      const { bit, ...modifier } = MODIFIER_KEYS[name]
      bits |= bit
      await this.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        ...modifier,
        modifiers: bits
      })
    }
    // A modifier other than Shift makes the key a shortcut, which types nothing.
    const text = bits & ~MODIFIER_KEYS.shift.bit ? '' : key.text
    const event = {
      key: key.key,
      code: key.code,
      windowsVirtualKeyCode: key.keyCode,
      modifiers: bits
    }
    await this.send('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown',
      ...event,
      text,
      unmodifiedText: text
    })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    for (const name of [...modifiers].reverse()) {
      const { bit, ...modifier } = MODIFIER_KEYS[name]
      bits &= ~bit
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...modifier, modifiers: bits })
    }
  }

  /**
   * Press a key, by Playwright's name for it (Enter, ArrowDown, F5) or its
   * character, with modifiers held, on the focused element. Real key events,
   * which reach pages out of sight too once they draw. When they do not
   * arrive, the key is pressed inside the page, and characters typed.
   */
  async press(name: string, modifiers: Modifier[]): Promise<void> {
    const { keys, named } = await loadKeyMaps()
    let key = keys.get(name) ?? named.get(name)
    if (!key) {
      throw new Error(
        `Unknown key "${name}". Use a key name such as Enter, Escape, Tab, Backspace, Delete, ArrowDown, PageDown, Home, F5 or Space, or one character.`
      )
    }
    // "cmd" is the shortcut key: ⌘ on the Mac, Ctrl elsewhere, where pages expect Ctrl.
    const shortcutKey: Modifier = process.platform === 'darwin' ? 'cmd' : 'ctrl'
    const held = new Set(modifiers.map((m) => (m === 'cmd' ? shortcutKey : m)))
    if (key.shift) held.add('shift')
    else if (held.has('shift') && key.shifted) key = key.shifted
    await this.attach()
    await this.ensureDrawing()
    const frame = await this.mainFrame()
    const contextId = await this.context(frame)
    const watched = await this.call<boolean>(frame, { contextId }, WATCH_INPUT, ['keydown'])
    await this.keyPress(key, [...held])
    if (!watched) return
    // Key events are delivered asynchronously.
    for (const deadline = Date.now() + 300; Date.now() < deadline;) {
      const arrived = await this.call<boolean>(frame, { contextId }, INPUT_SEEN, []).catch(
        () => true
      )
      if (arrived) return
      await sleep(25)
    }
    const allowed = await this.call<boolean>(
      frame,
      { contextId },
      KEY_IN_PAGE,
      [name, [...held]],
      true
    )
    if (allowed && name.length === 1 && modifiers.every((m) => m === 'shift')) {
      await this.send('Input.insertText', { text: name })
    }
  }

  /** Replace a field's content with text, like Playwright's fill. */
  async fill(ref: string, text: string): Promise<void> {
    const filled = await this.retry(ref, 'type into', async (frame, contextId) => {
      const result = await this.call<{ filled?: string; problem?: string }>(
        frame,
        { contextId },
        FILL,
        [ref, text]
      )
      return result.problem ? { problem: result.problem } : { done: result.filled }
    })
    if (filled === 'error:notconnected') throw new Error(staleRef(ref))
    this.showCursorOn(ref)
    if (filled !== 'needsinput') return
    // The field's text is selected; typing replaces it.
    if (text) {
      await this.send('Input.insertText', { text })
    } else {
      const del = { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...del })
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...del })
    }
  }

  /** Choose options of a <select> by value or label; returns the selected values. */
  select(ref: string, values: string[]): Promise<string[]> {
    return this.retry<string[]>(ref, 'select in', async (frame, contextId) => {
      const result = await this.call<{ selected?: string[]; problem?: string; options?: string[] }>(
        frame,
        { contextId },
        SELECT,
        [ref, values]
      )
      if (result.options) {
        const options = result.options.map((o) => JSON.stringify(o)).join(', ')
        throw new Error(
          result.problem === 'optionnotenabled'
            ? `That option is disabled. Options: ${options}`
            : `No option matches ${JSON.stringify(values)}. Options: ${options}`
        )
      }
      if (result.problem) return { problem: result.problem }
      this.showCursorOn(ref)
      return { done: result.selected! }
    })
  }

  /**
   * Scroll the area containing an element, or the middle of the page, by
   * pixels: inner panes too, not only the page. Returns what moved and how far.
   */
  async scroll(pixels: number, ref?: string): Promise<{ moved: number; area: string }> {
    type Scrolled = Attempt<{ moved: number; area: string }>
    if (ref) {
      return this.retry(ref, 'scroll at', (frame, contextId) =>
        this.call<Scrolled>(frame, { contextId }, SCROLL, [ref, pixels])
      )
    }
    await this.attach()
    const frame = await this.mainFrame()
    const result = await this.call<Scrolled>(
      frame,
      { contextId: await this.context(frame) },
      SCROLL,
      [null, pixels]
    )
    if (!('done' in result)) throw new Error('Nothing to scroll on this page.')
    return result.done
  }

  /**
   * PNG of the page's viewport, as base64. Electron renders a page for the
   * capture, so this works for pages of background chats too, which draw
   * nothing while parked off-screen.
   *
   * The capture has the display's pixels (twice the page's size on Retina); it
   * is scaled to the page's width in CSS pixels, which keeps text legible with
   * a quarter of the pixels, and makes its pixels the points that input at a
   * point takes, at any zoom. Model APIs resend every image with each request
   * and refuse images over 2000 pixels once a chat has many. A page set to a
   * size bigger than the panel (see emulate) is drawn smaller than that, so it
   * is drawn again at full size for the capture (see fullSizeScreenshot).
   */
  async screenshot(): Promise<EncodedImage> {
    await this.attach()
    await this.beforePicture()
    // Drawn smaller than its size, the page's picture would be blurred stretched back to it.
    const scale = this.emulated?.scale
    if (scale !== undefined && scale < 1) return this.fullSizeScreenshot()
    const { image, width, height } = await this.picture()
    if (image.isEmpty()) throw new Error('The page has not drawn anything yet.')
    const size = image.getSize()
    // Both sides: a scaled page's view is rounded to whole points, unevenly.
    const scaled =
      width > 0 && height > 0 && (size.width !== width || size.height !== height)
        ? image.resize({ width, height, quality: 'best' })
        : image
    return encodeImage(scaled)
  }

  /**
   * A screenshot of a page laid out at a size bigger than the panel shows: the
   * panel draws it scaled down, so Chromium draws its viewport again at full
   * size for the capture, as sharp as the page is. Asked on the driver's own
   * session, Chromium puts the page's emulated size back after; another
   * session's capture would leave it laid out at its view's size.
   */
  private async fullSizeScreenshot(): Promise<EncodedImage> {
    const { view } = await this.layout()
    return this.areaShot({
      x: view.pageX,
      y: view.pageY,
      width: view.clientWidth,
      height: view.clientHeight
    })
  }

  /** The page's whole size and the part of it in view, in CSS pixels; the page draws from here on. */
  private async layout(): Promise<{
    content: { width: number; height: number }
    view: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
  }> {
    await this.attach()
    await this.ensureDrawing()
    const { cssContentSize: content, cssVisualViewport: view } = await this.send<{
      cssContentSize: { width: number; height: number }
      cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
    }>('Page.getLayoutMetrics')
    return { content, view }
  }

  /**
   * Picture of an area of the page, in its document's CSS pixels.
   * `beyond` draws what lies outside the viewport too, without scrolling.
   */
  private async areaShot(
    area: { x: number; y: number; width: number; height: number },
    beyond = false,
    options: { maxEdge?: number; forceJpeg?: boolean; quality?: number } = {}
  ): Promise<EncodedImage> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      clip: { ...area, scale: 1 },
      captureBeyondViewport: beyond
    })
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    if (image.isEmpty()) throw new Error('The page has not drawn anything yet.')
    // At the page's CSS pixels, which are the points input at a point takes (see screenshot).
    const size = image.getSize()
    let width = Math.max(1, Math.round(area.width))
    let height = Math.max(1, Math.round(area.height))
    if (options.maxEdge && Math.max(width, height) > options.maxEdge) {
      const fit = options.maxEdge / Math.max(width, height)
      width = Math.max(1, Math.round(width * fit))
      height = Math.max(1, Math.round(height * fit))
    }
    const fitted =
      size.width !== width || size.height !== height
        ? image.resize({ width, height, quality: 'best' })
        : image
    return encodeImage(fitted, { forceJpeg: options.forceJpeg, quality: options.quality })
  }

  /**
   * Pictures of the whole page from its top, a viewport's height each, up to
   * MAX_SCREENS. Scrolls through the page with `capturePage()` and restores the
   * original scroll position afterwards: avoids Electron's `captureBeyondViewport`
   * compositor hangs and lets lazy-loaded images paint before capture.
   */
  async pageScreenshots(): Promise<{ screens: EncodedImage[]; height: number }> {
    await this.attach()
    await this.beforePicture()
    const frame = await this.mainFrame()
    const ctx = await this.context(frame)
    const initial = await this.call<{ y: number; height: number; viewW: number; viewH: number }>(
      frame,
      { contextId: ctx },
      `function () {
        const se = document.scrollingElement || document.documentElement;
        return {
          y: Math.round(window.scrollY),
          height: Math.round(se ? se.scrollHeight : innerHeight),
          viewW: Math.round(innerWidth),
          viewH: Math.round(innerHeight)
        };
      }`,
      []
    )
    const screens: EncodedImage[] = []
    // Capture up to the initial height (and at most MAX_SCREENS) so endless feeds don't keep growing.
    const totalHeight = initial.height
    const viewH = Math.max(1, initial.viewH)
    const scale = this.emulated?.scale
    let stickyHidden = false
    try {
      for (
        let targetY = 0;
        targetY < totalHeight && screens.length < MAX_SCREENS;
        targetY += viewH
      ) {
        if (targetY > 0 && !stickyHidden) {
          await this.call(frame, { contextId: ctx }, HIDE_STICKY, [])
          stickyHidden = true
        }
        const pos = await this.call<{ y: number; height: number; viewW: number; viewH: number }>(
          frame,
          { contextId: ctx },
          SCROLL_TO,
          [targetY]
        )
        await this.beforePicture()
        const remaining = totalHeight - targetY
        const sliceH = Math.min(viewH, remaining)
        // If scrollTo clamped at the bottom, crop only the newly exposed lower strip.
        const overlap = Math.max(0, targetY - pos.y)
        if (scale !== undefined && scale < 1) {
          screens.push(
            await this.areaShot(
              { x: 0, y: pos.y + overlap, width: pos.viewW, height: sliceH },
              false,
              { maxEdge: MAX_FULL_PAGE_EDGE, forceJpeg: true, quality: 82 }
            )
          )
        } else {
          const { image, height } = await this.picture()
          if (image.isEmpty()) throw new Error('The page has not drawn anything yet.')
          const size = image.getSize()
          let out = image
          if (overlap > 0 && height > 0) {
            const sy = size.height / height
            const cropY = Math.min(size.height - 1, Math.max(0, Math.floor(overlap * sy)))
            const cropH = Math.max(1, Math.min(size.height - cropY, Math.ceil(sliceH * sy)))
            out = image.crop({ x: 0, y: cropY, width: size.width, height: cropH })
          }
          let outW = Math.max(1, pos.viewW)
          let outH = Math.max(1, Math.round(sliceH))
          if (Math.max(outW, outH) > MAX_FULL_PAGE_EDGE) {
            const fit = MAX_FULL_PAGE_EDGE / Math.max(outW, outH)
            outW = Math.max(1, Math.round(outW * fit))
            outH = Math.max(1, Math.round(outH * fit))
          }
          const osize = out.getSize()
          const fitted =
            osize.width !== outW || osize.height !== outH
              ? out.resize({ width: outW, height: outH, quality: 'best' })
              : out
          screens.push(encodeImage(fitted, { forceJpeg: true, quality: 82 }))
        }
      }
    } finally {
      if (stickyHidden) {
        await this.call(frame, { contextId: ctx }, RESTORE_STICKY, []).catch(() => undefined)
      }
      await this.call(frame, { contextId: ctx }, SCROLL_TO, [initial.y]).catch(() => undefined)
    }
    return { screens, height: Math.round(totalHeight) }
  }

  /** Picture of one element, all of it even where it reaches out of the viewport. */
  async elementScreenshot(ref: string): Promise<EncodedImage> {
    await this.attach()
    await this.beforePicture()
    const box = await this.box(ref)
    if (box.width < 1 || box.height < 1) {
      throw new Error(`${ref} has no size on the page, so there is nothing to capture.`)
    }
    const { view } = await this.layout()
    const inViewport =
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= view.clientWidth &&
      box.y + box.height <= view.clientHeight
    // Fast path: when the element fits inside the viewport at full scale, crop
    // from capturePage() to avoid Chromium's expensive captureBeyondViewport resize.
    const scale = this.emulated?.scale
    if (inViewport && (scale === undefined || scale >= 1)) {
      const { image, width, height } = await this.picture()
      if (!image.isEmpty() && width > 0 && height > 0) {
        const size = image.getSize()
        const sx = size.width / width
        const sy = size.height / height
        const cropped = image.crop({
          x: Math.max(0, Math.floor(box.x * sx)),
          y: Math.max(0, Math.floor(box.y * sy)),
          width: Math.max(1, Math.min(size.width, Math.ceil(box.width * sx))),
          height: Math.max(1, Math.min(size.height, Math.ceil(box.height * sy)))
        })
        const targetW = Math.max(1, Math.round(box.width))
        const targetH = Math.max(1, Math.round(box.height))
        const csize = cropped.getSize()
        const fitted =
          csize.width !== targetW || csize.height !== targetH
            ? cropped.resize({ width: targetW, height: targetH, quality: 'best' })
            : cropped
        return encodeImage(fitted)
      }
    }
    return this.areaShot(
      {
        x: box.x + view.pageX,
        y: box.y + view.pageY,
        width: box.width,
        // An element taller than a few screens is cut, as a full-page screenshot is.
        height: Math.min(box.height, view.clientHeight * MAX_SCREENS)
      },
      !inViewport
    )
  }

  /**
   * The page's viewport as an image at the display's pixels, and its size in
   * CSS pixels. A page at a set size is drawn at its scale in the top left of
   * its view, and only that part is taken: a parked view (another tab, a
   * background chat's) keeps the size it last had on screen, so the rest of it
   * is empty, and taking all of it would stretch the page out of shape.
   */
  private async picture(): Promise<{
    image: Electron.NativeImage
    width: number
    height: number
  }> {
    const { width, height } = await this.viewport()
    const scale = this.emulated?.scale
    const image = await this.capture(
      scale && width > 0 && height > 0
        ? { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) }
        : undefined
    )
    return { image, width, height }
  }

  /**
   * The page's viewport as an image, or the part of it in `area` (in points),
   * at the display's pixels; the page draws for it.
   */
  private async capture(area?: Electron.Rectangle): Promise<Electron.NativeImage> {
    // Chromium fails a capture with UnknownVizError until the page's surface
    // exists; the same capture works moments later (as ZCode found).
    const deadline = Date.now() + 2000
    let drawn = false
    for (;;) {
      try {
        return await withTimeout(
          this.contents.capturePage(area),
          COMMAND_TIMEOUT,
          () => new Error(`The page did not render within ${COMMAND_TIMEOUT / 1000}s.`)
        )
      } catch (error) {
        const message = (error as Error).message
        // A view that has never been on screen has no surface at all, and Electron gives up
        // before asking the page to draw (WebContents::CapturePage). DevTools' own screenshot
        // does ask; once the page has drawn, the surface comes as above.
        const noSurface = /display surface not available/.test(message)
        if (noSurface && !drawn) {
          drawn = true
          await this.attach()
          await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 1 })
          continue
        }
        if (!(noSurface || /UnknownVizError/.test(message)) || Date.now() > deadline) throw error
        await sleep(100)
      }
    }
  }

  /**
   * Run an expression in the page's own context, or in an iframe's (named by
   * the f number its refs carry, like f1), and return its JSON value. It has
   * `timeout` milliseconds, its promise's wait included.
   */
  async evaluate(expression: string, iframe?: string, timeout = COMMAND_TIMEOUT): Promise<unknown> {
    await this.attach()
    const { sessionId, contextId } = iframe ? this.iframeContext(iframe) : {}
    let response: RemoteResult
    try {
      response = await this.send<RemoteResult>(
        'Runtime.evaluate',
        {
          expression,
          contextId,
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
          timeout
        },
        sessionId,
        timeout + 1000
      )
    } catch (error) {
      // No answer at all: the script may still be running, such as an endless
      // loop. Only then is it stopped: terminateExecution stops the current
      // script or, when none runs, the next one, which would be the page's own.
      if (error instanceof PageTimeoutError) {
        this.send('Runtime.terminateExecution', {}, sessionId).catch(() => undefined)
        // Most often the script itself waits too long, polling or sleeping, not a frozen page.
        throw new Error(
          `The script did not finish within ${timeout / 1000}s. If it waits for something on purpose, give it a longer timeout (up to ${MAX_EVALUATE_SECONDS}s); otherwise the page may be busy or frozen.`
        )
      }
      throw error
    }
    return valueOf(response)
  }

  /** Where an iframe's own scripts run: its page context, in its session. */
  private iframeContext(iframe: string): { sessionId?: string; contextId?: number } {
    const number = /^f(\d+)$/.exec(iframe)?.[1]
    if (!number) {
      throw new Error(`"${iframe}" is not an iframe. Iframes are named like f1, as in ref f1e3.`)
    }
    const frame = this.frames.get(Number(number))
    if (!frame) {
      throw new Error(`No iframe ${iframe} in the latest snapshot. Take a new snapshot.`)
    }
    const context = this.pageContexts.get(frame.frameId)
    if (!context) throw new Error(`Iframe ${iframe} has no page loaded. Take a new snapshot.`)
    return { sessionId: context.sessionId, contextId: context.id }
  }

  /**
   * Put files into a page's upload control without the macOS file picker, which
   * an agent cannot operate. The picker the agent's click opens is intercepted
   * and answered with the files; interception is switched off right after, so
   * the user's own clicks open the normal picker.
   */
  async upload(ref: string, files: string[]): Promise<void> {
    const frame = await this.frameOf(ref)
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true }, frame.sessionId)
    try {
      const opened = this.nextEvent<{ backendNodeId?: number }>(
        'Page.fileChooserOpened',
        frame.sessionId,
        3000
      )
      const clicked = await this.click(ref).then(
        () => true,
        () => false
      )
      const chooser = clicked ? await opened : undefined
      if (chooser?.backendNodeId) {
        await this.send(
          'DOM.setFileInputFiles',
          { files, backendNodeId: chooser.backendNodeId },
          frame.sessionId
        )
        return
      }
      // No picker opened: the ref is the file field itself, or sits next to one.
      const input = await this.element(frame, await this.context(frame), FILE_INPUT, [ref])
      if (!input)
        throw new Error(`No file upload field found at ${ref}. Pass the ref of the upload button.`)
      try {
        await this.send('DOM.setFileInputFiles', { files, objectId: input }, frame.sessionId)
      } finally {
        this.release(frame, input)
      }
    } finally {
      await this.send(
        'Page.setInterceptFileChooserDialog',
        { enabled: false },
        frame.sessionId
      ).catch(() => undefined)
    }
  }

  /**
   * Draw on the page for the user to see (page-overlay.ts). The drawings live
   * in the page's own document, over its iframes; an element in an iframe is
   * marked where it is now, as an area of the page.
   */
  async overlay(command: OverlayCommand): Promise<OverlayResult> {
    await this.attach()
    const inPage = (target: Target): Promise<Target> => this.inPageTarget(target)
    const shapesInPage = (shapes: Shape[]): Promise<Shape[]> =>
      Promise.all(
        shapes.map(async (shape) => ({
          ...shape,
          target: await inPage(shape.target),
          ...('from' in shape && shape.from ? { from: await inPage(shape.from) } : {})
        }))
      )
    const placed: OverlayCommand =
      command.type === 'draw'
        ? { ...command, shapes: await shapesInPage(command.shapes) }
        : command.type === 'step'
          ? {
              ...command,
              shapes: await shapesInPage(command.shapes),
              ...(command.point
                ? { point: { ...command.point, target: await inPage(command.point.target) } }
                : {})
            }
          : command.type === 'point' && command.target
            ? { ...command, target: await inPage(command.target) }
            : command
    const frame = await this.mainFrame()
    const result = await this.call<OverlayResult>(
      frame,
      { contextId: await this.context(frame) },
      getOverlay(),
      [placed]
    )
    if (result.missing) throw new Error(staleRef(result.missing))
    return result
  }

  /**
   * Wait for the user's next click in the frame that holds the ref (the page
   * without one): what they clicked, and whether it was the ref's element.
   * Ends without a click when the time is up, the frame navigates, or the
   * signal aborts.
   */
  async waitForClick(
    ref: string | undefined,
    timeout: number,
    signal: AbortSignal
  ): Promise<ClickWait> {
    await this.attach()
    const frame = ref ? await this.frameOf(ref) : await this.mainFrame()
    await this.send(
      'Runtime.addBinding',
      { name: CLICKED, executionContextName: WORLD },
      frame.sessionId
    )
    const contextId = await this.context(frame)
    const id = randomUUID()
    let done: (result: ClickWait) => void = () => undefined
    const ended = new Promise<ClickWait>((resolve) => (done = resolve))
    const listener = (method: string, params: unknown, sessionId?: string): void => {
      if (sessionId !== frame.sessionId) return
      if (method === 'Runtime.bindingCalled') {
        const call = params as { name: string; payload: string }
        if (call.name !== CLICKED) return
        const click = JSON.parse(call.payload) as { id: string; what: string; onTarget?: boolean }
        if (click.id === id) done({ clicked: click.what, onTarget: click.onTarget })
      } else if (method === 'Page.frameNavigated') {
        if ((params as { frame: { id: string } }).frame.id === frame.frameId) {
          done({ ended: 'navigated' })
        }
      }
    }
    const abort = (): void => done({ ended: 'cancelled' })
    this.eventListeners.add(listener)
    signal.addEventListener('abort', abort)
    const timer = setTimeout(() => done({ ended: 'timeout' }), timeout)
    try {
      if (!(await this.call<boolean>(frame, { contextId }, WATCH_CLICK, [ref ?? null, id]))) {
        throw new Error(staleRef(ref!))
      }
      if (signal.aborted) abort()
      return await ended
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      this.eventListeners.delete(listener)
      // Gone with the document when the page navigated.
      this.call(frame, { contextId }, STOP_WATCH, []).catch(() => undefined)
    }
  }

  /** A target the page's document can draw on: refs in iframes become the area they cover now. */
  private async inPageTarget(target: Target): Promise<Target> {
    if (!('ref' in target)) return target
    const frame = await this.frameOf(target.ref)
    return frame.parent ? this.box(target.ref) : target
  }

  /** The area an element covers in the page's viewport, whichever frame it is in. */
  private async box(ref: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const frame = await this.frameOf(ref)
    const rect = await this.call<{ left: number; top: number; width: number; height: number }>(
      frame,
      { contextId: await this.context(frame) },
      RECT,
      [ref]
    )
    if (!rect) throw new Error(staleRef(ref))
    const from = await this.inPage(frame, { x: rect.left, y: rect.top }, false)
    const to = await this.inPage(
      frame,
      { x: rect.left + rect.width, y: rect.top + rect.height },
      false
    )
    return { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y }
  }
}

/** Roles that are natively clickable, where `[cursor=pointer]` adds no information. */
const INTERACTIVE_ROLES = new Set([
  'link',
  'button',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'option',
  'searchbox',
  'textbox',
  'slider',
  'spinbutton',
  'treeitem'
])

/** Container roles whose accessible name often repeats their descendants verbatim. */
const CONTAINER_ROLES = new Set([
  'row',
  'cell',
  'gridcell',
  'listitem',
  'link',
  'article',
  'region'
])

/** Non-interactive leaf roles dropped when their entire text duplicates their parent's name. */
const DUPLICATE_LEAF_ROLES = new Set(['generic', 'text', 'img', 'paragraph'])

const STATE_ATTR_RE = /\[(?:disabled|checked|pressed|expanded|selected|active|cursor=pointer)\b/

const PUA_GLYPHS = /[\uE000-\uF8FF]+/g

interface AriaNode {
  indent: number
  item: string
  children: AriaNode[]
}

function normLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

function parseAriaItem(item: string): { role?: string; name?: string } {
  const quoted = /^- (?:'|")?([a-z]+) "((?:\\.|[^"])*)"/.exec(item)
  if (quoted) return { role: quoted[1], name: quoted[2] }
  const inline = /^- ([a-z]+)(?: \[[^\]]+\])*: (.+)$/.exec(item)
  if (inline) return { role: inline[1], name: inline[2].trim().replace(/^"(.*)"$/, '$1') }
  return {}
}

function childTextOf(node: AriaNode): string {
  const parts: string[] = []
  for (const child of node.children) {
    if (child.item.startsWith('- /url:')) continue
    const { name } = parseAriaItem(child.item)
    if (name) parts.push(name)
    else if (child.children.length) parts.push(childTextOf(child))
  }
  return parts.filter(Boolean).join(' ')
}

function stripQuotedName(item: string, role: string): string {
  // Handle single-quoted YAML lines like: - 'link "A: B" [ref=e1]':
  const singleWrapped = new RegExp(`^- '${role} "(?:\\\\.|[^"])*"([^']*)'(:?)$`)
  const m = singleWrapped.exec(item)
  if (m) {
    const rest = m[1]
    const colon = m[2]
    return rest.includes(':') ? `- '${role}${rest}'${colon}` : `- ${role}${rest}${colon}`
  }
  return item.replace(new RegExp(`^(- ${role}) "(?:\\\\.|[^"])*"`), '$1')
}

/**
 * Lossless compaction of an ARIA snapshot: drops unnamed wrappers, unnamed
 * images, icon-font Private Use Area glyphs, redundant `[cursor=pointer]` on
 * natively interactive roles, giant `data:` URLs, and verbatim parent/child
 * name duplicates, while keeping every ref and interactive control intact.
 */
function compact(snapshot: string): string {
  const cleaned: { indent: number; item: string }[] = []
  /** Indents of enclosing lines, and whether each wrapper was dropped. */
  const open: { indent: number; dropped: boolean }[] = []
  for (const line of snapshot.split('\n')) {
    let item = line.trimStart()
    const indent = line.length - item.length
    while (open.length && open[open.length - 1].indent >= indent) open.pop()
    if (item.startsWith('- /url: data:') && item.length > 80) {
      item = '- /url: data:...'
    }
    item = item.replace(PUA_GLYPHS, '').replace(/: +$/, ':')
    const roleMatch = /^- (?:'|")?([a-z]+)\b/.exec(item)
    if (roleMatch && INTERACTIVE_ROLES.has(roleMatch[1])) {
      item = item.replace(' [cursor=pointer]', '')
    }
    const dropped =
      /^- (?:generic|group|listitem)(?: \[ref=[^\]]+\])?:?$/.test(item) ||
      /^- img(?: \[ref=[^\]]+\])?$/.test(item) ||
      /^- (?:text|generic)(?: \[ref=[^\]]+\])?:\s*$/.test(item)
    const droppedAbove = open.filter((o) => o.dropped).length
    open.push({ indent, dropped })
    if (!dropped) {
      cleaned.push({ indent: Math.max(0, indent - 2 * droppedAbove), item })
    }
  }

  // Build tree to prune verbatim parent/child text duplicates.
  const root: AriaNode = { indent: -1, item: '', children: [] }
  const stack: AriaNode[] = [root]
  for (const entry of cleaned) {
    const node: AriaNode = { indent: entry.indent, item: entry.item, children: [] }
    while (stack.length > 1 && stack[stack.length - 1].indent >= entry.indent) stack.pop()
    stack[stack.length - 1].children.push(node)
    stack.push(node)
  }

  const prune = (node: AriaNode): void => {
    for (const child of node.children) prune(child)
    const { role, name } = parseAriaItem(node.item)
    if (!role || !name) return
    const pnorm = normLabel(name)
    if (!pnorm) return
    // Drop redundant non-interactive leaf children repeating parent's exact name.
    if (node.children.length) {
      node.children = node.children.filter((child) => {
        if (child.children.length) return true
        if (STATE_ATTR_RE.test(child.item)) return true
        const { role: cr, name: cn } = parseAriaItem(child.item)
        return !(cr && cn && DUPLICATE_LEAF_ROLES.has(cr) && normLabel(cn) === pnorm)
      })
      // If stripping children emptied the parent, drop its trailing ':'.
      if (!node.children.length && node.item.endsWith(':')) {
        node.item = node.item.slice(0, -1)
      }
    }
    // Strip duplicated container accessible name ONLY when descendants match it verbatim
    // (never by substring, so region "Pro" containing "for professionals" keeps its name).
    if (CONTAINER_ROLES.has(role) && node.children.length) {
      const desc = normLabel(childTextOf(node))
      if (
        desc &&
        (pnorm === desc ||
          (pnorm.length > 25 && desc.replaceAll(' ', '') === pnorm.replaceAll(' ', '')))
      ) {
        node.item = stripQuotedName(node.item, role)
      }
    }
  }
  for (const child of root.children) prune(child)

  const lines: string[] = []
  const emit = (node: AriaNode, depth: number): void => {
    if (depth >= 0) lines.push(`${'  '.repeat(depth)}${node.item}`)
    for (const child of node.children) emit(child, depth + 1)
  }
  emit(root, -1)
  return lines.join('\n')
}

/**
 * Changes with the elements the agent was never shown written out, where they
 * are only named as unchanged: a big snapshot was cut before them, and now they
 * show (rows left by a filter). One of which a part was shown stays as it is.
 * Past MAX_UNSEEN they are counted, so one change cannot bring a long page again.
 */
function expandUnseenChanges(diff: string, rawFull: string, seenRefs: Set<string>): string {
  const rawLines = rawFull.split('\n')
  const indexByRef = new Map<string, number>()
  rawLines.forEach((line, index) => {
    const ref = /\[ref=([^\]\s]+)\]/.exec(line)?.[1]
    if (ref && !indexByRef.has(ref)) indexByRef.set(ref, index)
  })
  const out: string[] = []
  let written = 0
  let left = 0
  for (const line of diff.split('\n')) {
    const [, pad, ref] = /^(\s*)- ref=(\S+) \[unchanged\]$/.exec(line) ?? []
    const start = ref === undefined || seenRefs.has(ref) ? undefined : indexByRef.get(ref)
    if (start === undefined) {
      out.push(line)
      continue
    }
    const element = compact(subtreeAt(rawLines, start))
    // The diff also names wrappers, which are never shown: what is in them tells.
    if (!element || refsIn(element).some((inside) => seenRefs.has(inside))) {
      out.push(line)
    } else if (written + element.length > MAX_UNSEEN) {
      left++
    } else {
      written += element.length
      out.push(...element.split('\n').map((inner) => pad + inner))
    }
  }
  if (left) {
    out.push(`[${left} more elements were not shown yet: call snapshot with find or ref.]`)
  }
  return out.join('\n')
}

/** The refs of the elements a tree shows. */
function refsIn(tree: string): string[] {
  return [...tree.matchAll(/\[ref=([^\]\s]+)\]/g)].map((match) => match[1])
}

/**
 * Changes without the long runs of elements that did not change: three or more
 * in a row are counted instead.
 */
function shortened(changes: string): string {
  return changes.replace(/(?:^ *- ref=\S+ \[unchanged\](?:\n|$)){3,}/gm, (run) => {
    const lines = run.trimEnd().split('\n')
    const end = run.endsWith('\n') ? '\n' : ''
    return `${' '.repeat(indentOf(lines[0]))}- (${lines.length} unchanged)${end}`
  })
}

/** A tree an agent is shown, cut where it would flood the model, with how to read the rest. */
function capped(tree: string): { text: string; truncated: boolean } {
  if (tree.length <= MAX_SNAPSHOT) return { text: tree, truncated: false }
  const cut = tree.lastIndexOf('\n', MAX_SNAPSHOT)
  const at = cut > 0 ? cut : MAX_SNAPSHOT
  return {
    truncated: true,
    text: `${tree.slice(0, at)}\n[Snapshot cut at ${at} of ${tree.length} characters. Use snapshot with find or ref to inspect parts, or read_page for clean text and links.]`
  }
}

/** How far a line of a tree is indented. */
function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

/**
 * The part of a tree under the element `ref` names: its line and the lines
 * within it, moved to the left edge. Undefined when the tree has no such line.
 */
function subtree(tree: string, ref: string): string | undefined {
  const lines = tree.split('\n')
  const start = lines.findIndex((line) => line.includes(`[ref=${ref}]`))
  if (start === -1) return undefined
  return subtreeAt(lines, start)
}

/** A line of a tree and the lines within it, moved to the left edge. */
function subtreeAt(lines: string[], start: number): string {
  const indent = indentOf(lines[start])
  let end = start + 1
  while (end < lines.length && indentOf(lines[end]) > indent) end++
  return lines
    .slice(start, end)
    .map((line) => line.slice(indent))
    .join('\n')
}

/**
 * Only the lines of a tree that show `text`, whatever its letter case, each
 * under the lines of the elements that hold it, so it reads as where on the
 * page each one is. Empty when no line shows it.
 */
function showing(tree: string, text: string): string {
  const wanted = text.toLowerCase()
  const lines = tree.split('\n')
  const kept = new Set<number>()
  /** The lines of the elements that hold the line being read. */
  const holders: number[] = []
  lines.forEach((line, index) => {
    const indent = indentOf(line)
    while (holders.length && indentOf(lines[holders[holders.length - 1]]) >= indent) holders.pop()
    if (line.toLowerCase().includes(wanted)) {
      for (const holder of holders) kept.add(holder)
      kept.add(index)
    }
    holders.push(index)
  })
  return lines.filter((_, index) => kept.has(index)).join('\n')
}
