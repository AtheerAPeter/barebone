import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { clipboard, ClipboardItem, nativeImage, type WebContents } from 'electron'
import { z } from 'zod'
import type { BuiltinBrowser, ChatPage } from './browser'
import type { Modifier, NamedFor } from './page-driver'
import {
  after,
  before,
  dialogNote,
  text,
  untilDialog,
  type Before,
  type ToolResult
} from './page-results'

/**
 * The act tool: a list of steps on a page, done one after the other in one
 * call. Every step is checked as if it came alone, and the first that fails,
 * or that leaves the page somewhere the rest was not meant for, ends the list.
 */

/** Steps one call takes at most. */
const MAX_STEPS = 25
/**
 * How long one call may take. MCP clients give up on a tool call after 60 s
 * by default (the MCP SDK, Cline), so a longer wait is made of several calls.
 */
const MAX_SECONDS = 50
const WAIT_SECONDS = 15
/** A page with nothing loading and no request in flight for this long has gone quiet. */
const IDLE_MS = 500
/** A wait looks again this often, or when the page changes. */
const WAIT_POLL_MS = 250

const point = z.number().optional()

export const stepsArg = z
  .array(
    z.object({
      action: z.enum([
        'click',
        'type',
        'select',
        'press',
        'wait',
        'hover',
        'scroll',
        'drag',
        'upload',
        'dialog'
      ]),
      ref: z.string().optional().describe('Element ref from the latest snapshot, like e12 or f1e3'),
      name: z
        .string()
        .optional()
        .describe(
          'Instead of ref: the element\'s exact name or text, like "Save changes". For elements an earlier step brings up, which have no ref yet.'
        ),
      role: z
        .string()
        .optional()
        .describe('With name, when several share it: button, link, textbox'),
      x: point.describe('Pixels from the left of the latest screenshot'),
      y: point.describe('Pixels from the top of the latest screenshot'),
      text: z
        .string()
        .optional()
        .describe('type: what to enter. wait: text that should show, whole or in part'),
      submit: z.boolean().optional().describe('type: press Enter afterwards'),
      key: z
        .string()
        .optional()
        .describe('press: Enter, Escape, Tab, ArrowDown, a, or with modifiers cmd+a, shift+Tab'),
      values: z.array(z.string()).optional().describe('select: option labels or values'),
      pixels: z.number().optional().describe('scroll: how far down; negative is up'),
      to_x: point.describe('drag: where to, from x and y'),
      to_y: point,
      paths: z.array(z.string()).optional().describe('upload: absolute file paths'),
      accept: z.boolean().optional().describe('dialog: true for OK, false for Cancel'),
      button: z.enum(['left', 'right', 'middle']).optional().describe('click at x and y'),
      clicks: z.number().int().min(1).max(3).optional().describe('click at x and y: 2 for double'),
      gone: z.boolean().optional().describe('wait: for the text to go instead'),
      url: z.string().optional().describe('wait: part of the address to get to, like /dashboard'),
      seconds: z
        .number()
        .min(1)
        .max(MAX_SECONDS)
        .optional()
        .describe(`wait: ${WAIT_SECONDS} if left out`)
    })
  )
  .min(1)
  .max(MAX_STEPS)

export type Step = z.infer<typeof stepsArg>[number]

export const ACT_DESCRIPTION = `Act on the page: one step, or several in order in one call. Put all you already know you will do in one call (fill a form, send it, wait for the result): it is much faster than a call for each.

- click, hover: an element by ref, or by name. At x and y only what has no ref, such as a canvas, a map or a remote desktop.
- type: replaces what a field has. Without ref or name, types key by key into what has focus.
- select: picks options of a <select>. Other dropdowns are clicked open.
- press: a key, to what has focus.
- scroll: the page, the pane around ref, or the wheel at x and y.
- drag: from x and y to to_x and to_y.
- upload: files to an upload button or field. Without one, pastes an image into what has focus.
- wait: until text shows (or is gone), until the address has url, or with neither until the page goes quiet. Never sleep or poll in a script. Steps already wait for their element, and for what the step before them loads.
- dialog: answers the page's alert or confirm.

It stops at the first step that fails and when a step opens a tab or a dialog, and says what was done and what was not. The answer has what changed on the page and any new errors, so no snapshot or console call is needed after it.`

const ACTING: Record<Step['action'], string> = {
  click: 'Clicked',
  hover: 'Pointed at',
  type: 'Typed into',
  select: 'Selected',
  press: 'Pressed',
  wait: 'Waited',
  scroll: 'Scrolled',
  drag: 'Dragged',
  upload: 'Attached',
  dialog: 'Answered'
}

/** A path as an agent gives it, with ~ for the home folder. */
function filePath(path: string): string {
  return resolve(path.replace(/^~(?=\/|$)/, homedir()))
}

/**
 * Paste an image into the focused element, the way a user would with ⌘V. The
 * user's clipboard is put back afterwards.
 */
async function pasteImage(page: WebContents, file: string): Promise<void> {
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) {
    throw new Error(`Only an image can be pasted: pass the ref of an upload button for ${file}.`)
  }
  // Copy the user's clipboard out; Electron only writes newly built items.
  const previous = await Promise.all(
    (await clipboard.read()).map(
      async (item) =>
        new ClipboardItem(
          Object.fromEntries(
            await Promise.all(item.types.map(async (type) => [type, await item.getType(type)]))
          )
        )
    )
  )
  const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': png })])
  page.paste()
  // Let the page read the clipboard before restoring it.
  await new Promise((done) => setTimeout(done, 1000))
  await clipboard.write(previous)
}

/** The names agents use for the modifier keys. */
const MODIFIERS: Record<string, Modifier> = {
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift'
}

/** A key as an agent writes it, like "cmd+shift+a", in parts. "+" itself is a key too. */
function parseKey(written: string): { key: string; modifiers: Modifier[] } {
  const parts = written.split(/\+(?=.)/)
  const key = parts.pop()!
  const modifiers = parts.map((part) => {
    const modifier = MODIFIERS[part.trim().toLowerCase()]
    if (!modifier)
      throw new Error(`Unknown modifier "${part}" in "${written}": use cmd, ctrl, alt or shift.`)
    return modifier
  })
  return { key, modifiers }
}

async function pressKey(page: ChatPage, written: string): Promise<void> {
  const { key, modifiers } = parseKey(written)
  // Editing shortcuts are menu commands on macOS; synthetic key events never reach
  // the menu, so run the command itself.
  if (modifiers.length === 1 && modifiers[0] === 'cmd') {
    const commands = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' } as const
    const command = commands[key.toLowerCase() as keyof typeof commands]
    if (command) return page.contents[command]()
  }
  await page.driver.press(key, modifiers)
}

/** A step's value it cannot do without. */
function need<K extends keyof Step>(step: Step, key: K): NonNullable<Step[K]> {
  const value = step[key]
  if (value === undefined || value === null) throw new Error(`A ${step.action} step needs ${key}.`)
  return value
}

/** The point a step is at, when it has one instead of an element. */
function pointOf(step: Step): { x: number; y: number } | undefined {
  if (step.x === undefined && step.y === undefined) return undefined
  if (step.ref !== undefined || step.name !== undefined) {
    throw new Error('Pass either ref or name, or x and y, not both.')
  }
  return { x: need(step, 'x'), y: need(step, 'y') }
}

/** The element a step is on: its ref, and how the step's line calls it. */
interface StepTarget {
  ref: string
  label: string
}

const USES: Partial<Record<Step['action'], NamedFor>> = { type: 'type', select: 'select' }

async function targetOf(
  page: ChatPage,
  step: Step,
  gate: (control: { name: string; value: string }) => string | undefined
): Promise<StepTarget | undefined> {
  let ref: string
  let control: { role: string; name: string; value: string }
  if (step.ref !== undefined) {
    ref = step.ref
    control = await page.driver.inspectRef(ref)
  } else if (step.name !== undefined) {
    ref = await page.driver.named(step.name, step.role, USES[step.action] ?? 'click')
    control = await page.driver.nameAndValue(ref)
  } else {
    return undefined
  }
  // A bot sends nothing in the user's name before they approve it (see approvals.ts).
  const refused = step.action === 'click' ? gate(control) : undefined
  if (refused) throw new Error(refused)
  const name = (control.name || control.value || step.name || '').replace(/\s+/g, ' ').trim()
  const short = name.length > 60 ? `${name.slice(0, 59)}…` : name
  return { ref, label: short ? `“${short}” (${ref})` : `${control.role} ${ref}` }
}

/** What a wait is for, in words. */
function waitedFor({ text: wanted, gone, url }: Step): string {
  const parts = [
    wanted !== undefined && `“${wanted}” to ${gone ? 'go' : 'show'}`,
    url !== undefined && `the address to have ${url}`
  ].filter(Boolean)
  return parts.join(' and ') || 'the page to go quiet'
}

/** Wait for what a wait step asks; throws when it does not come before `deadline`. */
async function wait(page: ChatPage, step: Step, deadline: number): Promise<string> {
  const { text: wanted, gone = false, url } = step
  if (gone && wanted === undefined) throw new Error('gone needs the text that should go.')
  await page.driver.attach()
  const what = waitedFor(step)
  const started = Date.now()
  const until = Math.min(deadline, started + (step.seconds ?? WAIT_SECONDS) * 1000)
  let quietSince: number | undefined
  const met = async (): Promise<boolean> => {
    if (url !== undefined && !page.contents.getURL().includes(url)) return false
    if (wanted !== undefined) {
      const tree = (await page.driver.peek()).toLowerCase()
      return tree.includes(wanted.toLowerCase()) !== gone
    }
    if (url !== undefined) return true
    const busy = page.contents.isLoadingMainFrame() || page.driver.pending().length > 0
    quietSince = busy ? undefined : (quietSince ?? Date.now())
    return quietSince !== undefined && Date.now() - quietSince >= IDLE_MS
  }
  const seconds = (): string => ((Date.now() - started) / 1000).toFixed(1)
  let problem = ''
  for (;;) {
    try {
      problem = ''
      if (await met()) return `Waited ${seconds()}s for ${what}.`
    } catch (error) {
      // A page on its way somewhere cannot be read; the next look may find it there.
      problem = ` The last look at it failed: ${(error as Error).message}`
    }
    const left = until - Date.now()
    if (left <= 0) break
    await page.driver.nextChange(Math.min(left, WAIT_POLL_MS))
  }
  const inFlight = wanted === undefined && url === undefined ? page.driver.pending() : []
  const busy = inFlight.length
    ? ` Still in flight: ${inFlight
        .slice(0, 5)
        .map((request) => `${request.method} ${request.url}`)
        .join(', ')}.`
    : ''
  throw new Error(`Waited ${seconds()}s for ${what}, which it did not.${busy}${problem}`)
}

/** Do one step; returns its line. */
async function perform(
  page: ChatPage,
  step: Step,
  target: StepTarget | undefined,
  deadline: number
): Promise<string> {
  const { driver } = page
  const at = pointOf(step)
  const where = target?.label ?? (at && `(${at.x}, ${at.y})`)
  switch (step.action) {
    case 'click':
      if (target) {
        await driver.click(target.ref)
      } else if (at) {
        await driver.clickAt(at, step.button ?? 'left', step.clicks ?? 1)
      } else {
        throw new Error('A click step needs ref or name, or x and y.')
      }
      return `Clicked ${where}.`
    case 'hover':
      if (target) await driver.hover(target.ref)
      else if (at) await driver.moveTo(at)
      else throw new Error('A hover step needs ref or name, or x and y.')
      return `Pointed at ${where}.`
    case 'type': {
      const value = need(step, 'text')
      if (target) await driver.fill(target.ref, value)
      else await driver.typeText(value)
      if (step.submit) await pressKey(page, 'Enter')
      return `Typed into ${target ? target.label : 'what has focus'}${step.submit ? ' and pressed Enter' : ''}.`
    }
    case 'select': {
      if (!target) throw new Error('A select step needs ref or name.')
      const selected = await driver.select(target.ref, need(step, 'values'))
      return `Selected ${selected.map((value) => `“${value}”`).join(', ')} in ${target.label}.`
    }
    case 'press':
      await pressKey(page, need(step, 'key'))
      return `Pressed ${step.key}.`
    case 'wait':
      return wait(page, step, deadline)
    case 'scroll': {
      const pixels = need(step, 'pixels')
      if (at) {
        await driver.wheel(at, pixels)
        return `Turned the wheel ${pixels}px at ${where}.`
      }
      const { moved, area } = await driver.scroll(pixels, target?.ref)
      return moved
        ? `Scrolled ${area} by ${moved}px.`
        : `Nothing scrolled: ${area} is already at the ${pixels > 0 ? 'bottom' : 'top'}.`
    }
    case 'drag': {
      if (!at) throw new Error('A drag step needs x and y, and to_x and to_y.')
      const to = { x: need(step, 'to_x'), y: need(step, 'to_y') }
      await driver.drag(at, to)
      return `Dragged from ${where} to (${to.x}, ${to.y}).`
    }
    case 'upload': {
      const files = need(step, 'paths').map(filePath)
      const missing = files.filter((file) => !existsSync(file))
      if (missing.length || !files.length) {
        throw new Error(files.length ? `File not found: ${missing.join(', ')}` : 'No files given.')
      }
      if (target) {
        await driver.upload(target.ref, files)
        return `Attached ${files.length} file(s) to ${target.label}.`
      }
      for (const file of files) await pasteImage(page.contents, file)
      return `Pasted ${files.length} image(s) into what has focus.`
    }
    case 'dialog': {
      const accept = need(step, 'accept')
      const { dialog } = page
      if (!dialog) throw new Error('No dialog is open.')
      if (!dialog.answer) throw new Error(dialogNote(dialog))
      dialog.answer(accept)
      return `${accept ? 'Accepted' : 'Dismissed'} the dialog.`
    }
  }
}

/** Whether a step acts on what a snapshot may not show: a canvas, or whatever has focus. */
const unseen = (step: Step): boolean =>
  step.x !== undefined ||
  (step.action === 'type' && step.ref === undefined && step.name === undefined)

/** Whether the steps only watch the page, and do nothing to it. */
export const onlyWaits = (steps: Step[]): boolean => steps.every((step) => step.action === 'wait')

/** Why the steps after one do not go on, if they do not. */
function interrupted(
  page: ChatPage,
  next: Step,
  start: Before,
  tabs: () => number,
  had: number
): string {
  // What it says comes with the page (see after).
  if (page.dialog && next.action !== 'dialog') return 'The page opened a dialog.'
  if (tabs() > had) return 'A new tab opened.'
  // A ref of the document before could name another element in this one.
  if (next.ref !== undefined && page.driver.documents !== start.document) {
    return `The page went to another one, where ${next.ref} means nothing: use name, or the refs below.`
  }
  return ''
}

export async function runSteps(
  page: ChatPage,
  steps: Step[],
  options: {
    gate: (control: { name: string; value: string }) => string | undefined
    /** How many tabs the chat's browser has. */
    tabs: () => number
    picture?: BuiltinBrowser
  }
): Promise<ToolResult> {
  const several = steps.length > 1
  if (page.dialog && steps[0].action !== 'dialog') {
    return text(`Nothing was done. ${dialogNote(page.dialog)}`)
  }
  await page.driver.attach()
  const start = before(page)
  const tabs = options.tabs()
  const deadline = start.at + MAX_SECONDS * 1000
  const lines: string[] = []
  let problem = ''
  let failed = false
  for (const [index, step] of steps.entries()) {
    const at = Date.now()
    try {
      if (index > 0) problem = interrupted(page, step, start, options.tabs, tabs)
      if (!problem && at >= deadline) problem = `The ${MAX_SECONDS}s one call may take are over.`
      if (problem) break
      let target: StepTarget | undefined
      const work = async (): Promise<string> => {
        target = await targetOf(page, step, options.gate)
        return perform(page, step, target, deadline)
      }
      // A dialog step acts on the dialog that is open; any other ends with one it opens.
      const result =
        step.action === 'dialog' ? { value: await work() } : await untilDialog(page, work)
      lines.push(
        'dialog' in result ? `${ACTING[step.action]} ${target?.label ?? 'the page'}.` : result.value
      )
      // What the next step is for may come with what this one loads. Typing loads nothing.
      const typed = step.action === 'type' && !step.submit
      if (index < steps.length - 1 && !typed) {
        await untilDialog(page, () => page.driver.settle(at))
      }
    } catch (error) {
      failed = true
      problem = (error as Error).message
      break
    }
  }
  const said = lines.map((line, index) => (several ? `${index + 1}. ${line}` : line)).join('\n')
  if (!problem) {
    const last = steps.at(-1)!
    return after(page, said, start, {
      see: unseen(last) ? 'screenshot' : 'snapshot',
      // What a wait waited for is there.
      watch: !unseen(last) && last.action !== 'wait' && last.action !== 'scroll',
      picture: options.picture
    })
  }
  const left = steps.length - lines.length - (failed ? 1 : 0)
  const stopped = [
    said,
    failed && several
      ? `Step ${lines.length + 1} (${steps[lines.length].action}) failed: ${problem}`
      : problem,
    left > 0 && `${left === 1 ? 'The last step was' : `The last ${left} steps were`} not done.`
  ]
    .filter(Boolean)
    .join('\n')
  // Model APIs refuse images in a failed call's result.
  const picture = failed ? undefined : options.picture
  const result = await after(page, stopped, start, { watch: false, picture })
  return { ...result, isError: failed }
}
