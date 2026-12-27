import { useEffect, useState } from 'react'
import type { HighlighterCore, LanguageInput } from 'shiki/core'
import type { DiffLine } from '../../../shared/types'

/**
 * Syntax colors for the code panel, from VS Code's own grammars and its
 * Light+ and Dark+ themes, through Shiki's fine-grained core and JavaScript
 * regex engine (no WebAssembly, which CSP blocks). Both Shiki core and each
 * language grammar are loaded on demand so the initial app bundle pays 0 KB
 * for syntax highlighting.
 */

const THEMES = { light: 'light-plus', dark: 'dark-plus' } as const

/** Above this many characters a file shows uncolored: coloring it would hold up the window. */
const MAX_CHARS = 500_000
/** Maximum highlighted documents kept in memory (shared by diffs and walkthrough cards). */
const MAX_CACHE = 32

/** A run of text in one color: both themes' colors, as CSS variables styles.css picks from. */
export interface Token {
  content: string
  style?: React.CSSProperties
}

/** Curated developer language loaders; keeps build output lean while covering real projects. */
const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageInput }>> = {
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  json: () => import('@shikijs/langs/json'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  less: () => import('@shikijs/langs/less'),
  html: () => import('@shikijs/langs/html'),
  xml: () => import('@shikijs/langs/xml'),
  vue: () => import('@shikijs/langs/vue'),
  svelte: () => import('@shikijs/langs/svelte'),
  astro: () => import('@shikijs/langs/astro'),
  markdown: () => import('@shikijs/langs/markdown'),
  mdx: () => import('@shikijs/langs/mdx'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  ini: () => import('@shikijs/langs/ini'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  bat: () => import('@shikijs/langs/bat'),
  dockerfile: () => import('@shikijs/langs/dockerfile'),
  makefile: () => import('@shikijs/langs/makefile'),
  python: () => import('@shikijs/langs/python'),
  ruby: () => import('@shikijs/langs/ruby'),
  rust: () => import('@shikijs/langs/rust'),
  go: () => import('@shikijs/langs/go'),
  java: () => import('@shikijs/langs/java'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  scala: () => import('@shikijs/langs/scala'),
  swift: () => import('@shikijs/langs/swift'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  csharp: () => import('@shikijs/langs/csharp'),
  'objective-c': () => import('@shikijs/langs/objective-c'),
  php: () => import('@shikijs/langs/php'),
  dart: () => import('@shikijs/langs/dart'),
  elixir: () => import('@shikijs/langs/elixir'),
  erlang: () => import('@shikijs/langs/erlang'),
  haskell: () => import('@shikijs/langs/haskell'),
  lua: () => import('@shikijs/langs/lua'),
  perl: () => import('@shikijs/langs/perl'),
  r: () => import('@shikijs/langs/r'),
  sql: () => import('@shikijs/langs/sql'),
  graphql: () => import('@shikijs/langs/graphql'),
  prisma: () => import('@shikijs/langs/prisma'),
  proto: () => import('@shikijs/langs/proto'),
  terraform: () => import('@shikijs/langs/terraform'),
  hcl: () => import('@shikijs/langs/hcl'),
  nix: () => import('@shikijs/langs/nix'),
  zig: () => import('@shikijs/langs/zig'),
  diff: () => import('@shikijs/langs/diff'),
  cmake: () => import('@shikijs/langs/cmake'),
  nginx: () => import('@shikijs/langs/nginx'),
  groovy: () => import('@shikijs/langs/groovy'),
  clojure: () => import('@shikijs/langs/clojure'),
  ocaml: () => import('@shikijs/langs/ocaml'),
  fsharp: () => import('@shikijs/langs/fsharp'),
  latex: () => import('@shikijs/langs/latex'),
  solidity: () => import('@shikijs/langs/solidity'),
  regex: () => import('@shikijs/langs/regex'),
  dotenv: () => import('@shikijs/langs/dotenv'),
  csv: () => import('@shikijs/langs/csv'),
  log: () => import('@shikijs/langs/log')
}

/** Extension and filename aliases mapped to canonical keys in LANG_LOADERS. */
const EXT_TO_LANG: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonl: 'json',
  jsonc: 'jsonc',
  json5: 'jsonc',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  xml: 'xml',
  svg: 'xml',
  plist: 'xml',
  xaml: 'xml',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'mdx',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  shell: 'shellscript',
  ps1: 'powershell',
  psm1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  mk: 'makefile',
  py: 'python',
  pyi: 'python',
  pyw: 'python',
  rb: 'ruby',
  gemspec: 'ruby',
  rake: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  sc: 'scala',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  cs: 'csharp',
  csx: 'csharp',
  m: 'objective-c',
  mm: 'objective-c',
  php: 'php',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hrl: 'erlang',
  hs: 'haskell',
  lhs: 'haskell',
  lua: 'lua',
  pl: 'perl',
  pm: 'perl',
  r: 'r',
  sql: 'sql',
  gql: 'graphql',
  graphql: 'graphql',
  prisma: 'prisma',
  proto: 'proto',
  tf: 'terraform',
  tfvars: 'terraform',
  hcl: 'hcl',
  nix: 'nix',
  zig: 'zig',
  diff: 'diff',
  patch: 'diff',
  cmake: 'cmake',
  nginx: 'nginx',
  groovy: 'groovy',
  gradle: 'groovy',
  clj: 'clojure',
  cljs: 'clojure',
  cljc: 'clojure',
  edn: 'clojure',
  ml: 'ocaml',
  mli: 'ocaml',
  fs: 'fsharp',
  fsi: 'fsharp',
  fsx: 'fsharp',
  tex: 'latex',
  latex: 'latex',
  sol: 'solidity',
  env: 'dotenv',
  csv: 'csv',
  log: 'log'
}

const NAME_TO_LANG: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  'cmakelists.txt': 'cmake',
  '.bashrc': 'shellscript',
  '.zshrc': 'shellscript',
  '.profile': 'shellscript',
  '.zprofile': 'shellscript',
  '.env': 'dotenv',
  '.gitignore': 'ini',
  '.npmrc': 'ini',
  '.editorconfig': 'ini',
  'tsconfig.json': 'jsonc',
  'jsconfig.json': 'jsonc',
  'nginx.conf': 'nginx'
}

let highlighter: Promise<HighlighterCore> | undefined
const loadedLangs = new Set<string>()
const loadingLangs = new Map<string, Promise<void>>()
const tokenCache = new Map<string, Token[][]>()
const pendingHighlights = new Map<string, Promise<Token[][]>>()

/** Shiki's language for a file, by its extension or its name (Dockerfile, Makefile). */
function languageOf(path: string): string | undefined {
  const name = (path.split('/').pop() ?? '').toLowerCase()
  if (name in NAME_TO_LANG) return NAME_TO_LANG[name]
  if (name.startsWith('.env.')) return 'dotenv'
  if (name.startsWith('dockerfile.')) return 'dockerfile'
  const dot = name.lastIndexOf('.')
  if (dot !== -1) {
    const ext = name.slice(dot + 1)
    if (ext in EXT_TO_LANG) return EXT_TO_LANG[ext]
    if (ext in LANG_LOADERS) return ext
  }
  if (name in LANG_LOADERS) return name
  return undefined
}

async function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] =
      await Promise.all([
        import('shiki/core'),
        import('shiki/engine/javascript'),
        import('@shikijs/themes/light-plus'),
        import('@shikijs/themes/dark-plus')
      ])
    return createHighlighterCore({
      themes: [light.default, dark.default],
      langs: [],
      engine: createJavaScriptRegexEngine()
    })
  })()
  return highlighter
}

async function ensureLanguage(shiki: HighlighterCore, lang: string): Promise<void> {
  if (loadedLangs.has(lang)) return
  let pending = loadingLangs.get(lang)
  if (!pending) {
    const loader = LANG_LOADERS[lang]
    if (!loader) return
    pending = loader()
      .then((mod) => shiki.loadLanguage(mod.default))
      .then(() => {
        loadedLangs.add(lang)
      })
      .finally(() => {
        loadingLangs.delete(lang)
      })
    loadingLangs.set(lang, pending)
  }
  await pending
}

function cacheKey(path: string, text: string): string {
  return `${path}\0${text}`
}

function rememberTokens(key: string, lines: Token[][]): void {
  tokenCache.delete(key)
  tokenCache.set(key, lines)
  if (tokenCache.size > MAX_CACHE) {
    const oldest = tokenCache.keys().next().value
    if (oldest !== undefined) tokenCache.delete(oldest)
  }
}

/** A text's lines, each as its colored runs; uncolored for a language Shiki does not know. */
async function highlight(text: string, path: string): Promise<Token[][]> {
  const lang = languageOf(path)
  if (!lang || text.length > MAX_CHARS) return plain(text)
  const key = cacheKey(path, text)
  const cached = tokenCache.get(key)
  if (cached) {
    rememberTokens(key, cached)
    return cached
  }
  let pending = pendingHighlights.get(key)
  if (!pending) {
    pending = (async () => {
      const shiki = await getHighlighter()
      await ensureLanguage(shiki, lang)
      const { tokens } = shiki.codeToTokens(text, { lang, themes: THEMES, defaultColor: false })
      const lines = tokens.map((line) =>
        line.map((token) => ({
          content: token.content,
          style: {
            '--shiki-light': token.htmlStyle?.['--shiki-light'],
            '--shiki-dark': token.htmlStyle?.['--shiki-dark']
          } as React.CSSProperties
        }))
      )
      rememberTokens(key, lines)
      return lines
    })().finally(() => {
      pendingHighlights.delete(key)
    })
    pendingHighlights.set(key, pending)
  }
  return pending
}

function plain(text: string): Token[][] {
  return text.split('\n').map((line) => [{ content: line }])
}

/**
 * A text's lines as colored runs, uncolored until the colors are ready. A
 * grammar that fails leaves the text uncolored rather than missing.
 */
export function useHighlight(text: string, path: string): Token[][] {
  const key = cacheKey(path, text)
  const cached = tokenCache.get(key)
  const [colored, setColored] = useState<{ text: string; path: string; lines: Token[][] }>()
  useEffect(() => {
    if (tokenCache.has(key)) return
    let current = true
    highlight(text, path)
      .catch((error: unknown) => {
        console.error(`Could not color ${path}:`, error)
        return plain(text)
      })
      .then((lines) => {
        if (current) setColored({ text, path, lines })
      })
    return () => {
      current = false
    }
  }, [text, path, key])
  if (cached) return cached
  return colored?.text === text && colored.path === path ? colored.lines : plain(text)
}

/** A diff line's colored runs: from the file before for a deleted line, after for the others. */
export function lineTokens(line: DiffLine, oldLines: Token[][], newLines: Token[][]): Token[] {
  return (line.type === 'del' ? oldLines[(line.old ?? 0) - 1] : newLines[(line.new ?? 0) - 1]) ?? []
}

/** Color the code of an element outside React, in place, once its language is loaded. */
export async function colorCode(code: HTMLElement, lang: string): Promise<void> {
  const text = code.textContent ?? ''
  const lines = await highlight(text, `code.${lang}`).catch(() => undefined)
  // Written over since, or no colors for it.
  if (!lines?.some((line) => line.some((token) => token.style)) || code.textContent !== text) return
  const colored = document.createDocumentFragment()
  lines.forEach((line, index) => {
    if (index > 0) colored.append('\n')
    for (const token of line) {
      const span = document.createElement('span')
      span.className = 'tok'
      span.textContent = token.content
      for (const [name, value] of Object.entries(token.style ?? {}))
        if (value) span.style.setProperty(name, String(value))
      colored.append(span)
    }
  })
  code.replaceChildren(colored)
}
