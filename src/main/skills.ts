import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, isAbsolute } from 'node:path'
import browserTutorialSkill from '../../resources/skills/browser-tutorial/SKILL.md?asset&asarUnpack'
import remoteSkill from '../../resources/skills/remote/SKILL.md?asset&asarUnpack'
import customizeLookSkill from '../../resources/skills/customize-look/SKILL.md?asset&asarUnpack'
import type { AgentId, Skill, SkillScope } from '../shared/types'
import { HARNESS_AGENTS } from './harness/provider'
import { getState } from './store'

/**
 * Where each CLI discovers skills (https://opencode.ai/docs/skills,
 * https://docs.cline.bot/customization/skills, https://commandcode.ai/docs/skills,
 * https://learn.chatgpt.com/docs/build-skills, https://code.claude.com/docs/en/skills).
 * New project skills go to `.claude/skills`, which opencode, cline and Claude Code read. There
 * is no global folder they all read, so global skills go to `~/.claude/skills`
 * and get a symlink in `~/.cline/skills` and `~/.commandcode/skills`.
 */
const home = homedir()
// The app's own agents read every folder the Command Code CLI reads, plus .claude/skills.
const GLOBAL_DIRS: { dir: string; agents: AgentId[] }[] = [
  { dir: join(home, '.claude/skills'), agents: ['opencode', 'claude'] },
  { dir: join(home, '.config/opencode/skills'), agents: ['opencode'] },
  {
    dir: join(home, '.agents/skills'),
    agents: ['opencode', 'commandcode', 'codex', ...HARNESS_AGENTS]
  },
  { dir: join(home, '.cline/skills'), agents: ['cline'] },
  { dir: join(home, '.commandcode/skills'), agents: ['commandcode', ...HARNESS_AGENTS] }
]
const PROJECT_DIRS: { dir: string; agents: AgentId[] }[] = [
  { dir: '.claude/skills', agents: ['opencode', 'cline', 'claude', ...HARNESS_AGENTS] },
  { dir: '.opencode/skills', agents: ['opencode'] },
  { dir: '.agents/skills', agents: ['opencode', 'commandcode', 'codex', ...HARNESS_AGENTS] },
  { dir: '.cline/skills', agents: ['cline'] },
  { dir: '.clinerules/skills', agents: ['cline'] },
  { dir: '.commandcode/skills', agents: ['commandcode', ...HARNESS_AGENTS] }
]
/**
 * Skills that come with the app, each listed while its setting is on. The
 * CLIs do not look in the app, so only the app's own agents discover them;
 * the others are pointed to the file (see the browser tools' descriptions).
 */
export const BROWSER_TUTORIAL_SKILL = browserTutorialSkill
/** How to work for a user on their phone, for messages sent from Telegram (see agents.ts). */
export const REMOTE_SKILL = remoteSkill
/** How to change Barebone's own look and layout (main/look.ts), pointed to by the chat tools' guidance. */
export const CUSTOMIZE_LOOK_SKILL = customizeLookSkill
const BUILTIN: { path: string; on: () => boolean }[] = [
  { path: BROWSER_TUTORIAL_SKILL, on: () => getState().annotations === true }
]
const PRIMARY_GLOBAL = GLOBAL_DIRS[0].dir
/** Global folders that get a symlink to each global skill the app creates. */
const LINKED_GLOBALS = [GLOBAL_DIRS[3].dir, GLOBAL_DIRS[4].dir]
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/**
 * Extract `name` and `description` from SKILL.md YAML frontmatter without
 * pulling a full YAML parser into the main startup bundle. Supports plain
 * scalars, single/double-quoted values, and literal/folded block scalars (|, >).
 */
function parseFrontmatter(content: string): { name?: string; description?: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  const lines = match[1].split(/\r?\n/)
  const out: { name?: string; description?: string } = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const field = line.match(/^(name|description)\s*:\s*(.*)$/)
    if (!field) continue
    const key = field[1] as 'name' | 'description'
    const raw = field[2].trim()
    if (/^[|>][+-]?\d*$/.test(raw)) {
      const folded = raw.startsWith('>')
      const block: string[] = []
      let indent = -1
      while (i + 1 < lines.length) {
        const next = lines[i + 1]
        if (next.trim() === '') {
          block.push('')
          i++
          continue
        }
        const spaces = next.length - next.trimStart().length
        if (spaces === 0) break
        if (indent === -1) indent = spaces
        if (spaces < indent) break
        block.push(next.slice(indent))
        i++
      }
      const value = (folded ? block.join(' ').replace(/\s+/g, ' ') : block.join('\n')).trim()
      if (value) out[key] = value
    } else if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed === 'string') out[key] = key === 'description' ? parsed.trim() : parsed
      } catch {
        out[key] = raw.slice(1, -1).trim()
      }
    } else if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
      const unquoted = raw.slice(1, -1).replace(/''/g, "'")
      out[key] = key === 'description' ? unquoted.trim() : unquoted
    } else if (raw) {
      out[key] = key === 'description' ? raw.trim() : raw
    }
  }
  return out
}

async function scanAsync(
  dir: string,
  scope: SkillScope,
  agents: AgentId[],
  found: Map<string, Skill>
): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  await Promise.all(
    entries.map(async (entry) => {
      const skillFile = join(dir, entry, 'SKILL.md')
      const key = `${scope}:${entry}`
      const existing = found.get(key)
      if (existing) {
        try {
          await access(skillFile)
          existing.agents = [...new Set([...existing.agents, ...agents])]
        } catch {
          // Not a skill folder.
        }
        return
      }
      let raw: string
      try {
        raw = await readFile(skillFile, 'utf8')
      } catch {
        return
      }
      const again = found.get(key)
      if (again) {
        again.agents = [...new Set([...again.agents, ...agents])]
        return
      }
      const meta = parseFrontmatter(raw)
      found.set(key, {
        name: meta.name || entry,
        description: meta.description ?? '',
        path: skillFile,
        scope,
        agents: [...agents]
      })
    })
  )
}

export async function listSkillsAsync(projectPath?: string): Promise<Skill[]> {
  const found = new Map<string, Skill>()
  const scans: { dir: string; scope: SkillScope; agents: AgentId[] }[] = [
    ...(projectPath
      ? PROJECT_DIRS.map(({ dir, agents }) => ({
          dir: join(projectPath, dir),
          scope: 'project' as const,
          agents
        }))
      : []),
    ...GLOBAL_DIRS.map(({ dir, agents }) => ({ dir, scope: 'global' as const, agents }))
  ]
  for (const { dir, scope, agents } of scans) await scanAsync(dir, scope, agents, found)
  for (const { path, on } of BUILTIN) {
    if (!on()) continue
    const meta = parseFrontmatter(await readFile(path, 'utf8'))
    found.set(`builtin:${path}`, {
      name: meta.name || basename(dirname(path)),
      description: meta.description ?? '',
      path,
      scope: 'builtin',
      agents: [...HARNESS_AGENTS]
    })
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function scan(dir: string, scope: SkillScope, agents: AgentId[], found: Map<string, Skill>): void {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir)) {
    const skillFile = join(dir, entry, 'SKILL.md')
    if (!existsSync(skillFile)) continue
    // The same skill may be visible through several folders (e.g. a symlink); merge them.
    const key = `${scope}:${entry}`
    const existing = found.get(key)
    if (existing) {
      existing.agents = [...new Set([...existing.agents, ...agents])]
      continue
    }
    const meta = parseFrontmatter(readFileSync(skillFile, 'utf8'))
    found.set(key, {
      name: meta.name || entry,
      description: meta.description ?? '',
      path: skillFile,
      scope,
      agents: [...agents]
    })
  }
}

export function listSkills(projectPath?: string): Skill[] {
  const found = new Map<string, Skill>()
  if (projectPath) {
    for (const { dir, agents } of PROJECT_DIRS)
      scan(join(projectPath, dir), 'project', agents, found)
  }
  for (const { dir, agents } of GLOBAL_DIRS) scan(dir, 'global', agents, found)
  for (const { path, on } of BUILTIN) {
    if (!on()) continue
    const meta = parseFrontmatter(readFileSync(path, 'utf8'))
    found.set(`builtin:${path}`, {
      name: meta.name || basename(dirname(path)),
      description: meta.description ?? '',
      path,
      scope: 'builtin',
      agents: [...HARNESS_AGENTS]
    })
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function allowedRoots(projectPath?: string): string[] {
  const roots = GLOBAL_DIRS.map((d) => d.dir)
  if (projectPath) roots.push(...PROJECT_DIRS.map((d) => join(projectPath, d.dir)))
  return roots
}

/** Only touch files inside known skill folders. */
function assertSkillPath(path: string, projectPath?: string): void {
  const inside = allowedRoots(projectPath).some((root) => {
    const rel = relative(root, path)
    return rel && !rel.startsWith('..') && !isAbsolute(rel)
  })
  if (!inside || !path.endsWith('SKILL.md')) throw new Error(`Not a skill file: ${path}`)
}

export function readSkill(path: string, projectPath?: string): string {
  // Built-in skills can be read, not changed.
  if (!BUILTIN.some((skill) => skill.path === path)) assertSkillPath(path, projectPath)
  return readFileSync(path, 'utf8')
}

export function template(name: string): string {
  return `---\nname: ${name}\ndescription: Describe what this skill does and when the agent should use it.\n---\n\n# ${name}\n\nInstructions for the agent.\n`
}

export function createSkill(name: string, scope: SkillScope, projectPath?: string): string {
  if (!NAME_RE.test(name) || name.length > 64) {
    throw new Error(
      'Skill names use lowercase letters, digits and single hyphens (max 64 characters).'
    )
  }
  if (scope !== 'project' && scope !== 'global')
    throw new Error(`Skills cannot be created in ${scope}.`)
  if (scope === 'project' && !projectPath) throw new Error('Select a project first.')
  const root = scope === 'project' ? join(projectPath!, '.claude/skills') : PRIMARY_GLOBAL
  const dir = join(root, name)
  if (existsSync(dir)) throw new Error(`A skill named "${name}" already exists.`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'SKILL.md')
  writeFileSync(file, template(name))
  if (scope === 'global') {
    for (const linked of LINKED_GLOBALS) {
      mkdirSync(linked, { recursive: true })
      const link = join(linked, name)
      if (!existsSync(link)) symlinkSync(dir, link, 'dir')
    }
  }
  return file
}

export function saveSkill(path: string, content: string, projectPath?: string): void {
  assertSkillPath(path, projectPath)
  writeFileSync(path, content)
}

export function deleteSkill(path: string, projectPath?: string): void {
  assertSkillPath(path, projectPath)
  const dir = dirname(path)
  const name = dir.split('/').pop()!
  rmSync(dir, { recursive: true, force: true })
  // Remove the symlinks we created for global skills.
  if (!dir.startsWith(PRIMARY_GLOBAL)) return
  for (const linked of LINKED_GLOBALS) {
    const link = join(linked, name)
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(link)
  }
}
