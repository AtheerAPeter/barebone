#!/usr/bin/env node
/**
 * Sub-second parallel production bundler for Barebone (main + preload + renderer + mac-input.node).
 * Runs all four targets concurrently with esbuild and skips rebuilding when source fingerprints match.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const nodeRequire = createRequire(import.meta.url)

const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const JS_RESERVED = new Set([
  'default',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'await'
])

/** Check if a resolved file path is CommonJS (not ESM). */
function isCommonJsFile(filePath) {
  if (filePath.endsWith('.cjs')) return true
  if (filePath.endsWith('.mjs') || filePath.endsWith('.ts') || filePath.endsWith('.tsx')) {
    return false
  }
  if (!filePath.endsWith('.js')) return false
  let dir = dirname(filePath)
  while (true) {
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
        if (pkg.type === 'module') return false
        if (pkg.type === 'commonjs') return true
      } catch {
        // continue
      }
      break
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return true
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'out')
const CACHE = join(ROOT, '.cache')
const FINGERPRINT_FILE = join(CACHE, 'build-fingerprint')
const FORCE = process.argv.includes('--force')

const RENDERER_PAGES = [
  { html: 'index.html', entry: 'src/renderer/src/main.tsx', name: 'index' },
  { html: 'orb.html', entry: 'src/renderer/src/orb/main.tsx', name: 'orb' },
  { html: 'web.html', entry: 'src/renderer/src/web.tsx', name: 'web' },
  { html: 'pair.html', entry: 'src/renderer/src/remote/pair.ts', name: 'pair' },
  { html: 'parked.html', entry: 'src/renderer/src/remote/parked.ts', name: 'parked' }
]

/** Compute a fast stat-based fingerprint of all build inputs. */
function computeInputFingerprint() {
  const hash = createHash('sha256')
  hash.update(`v1\0${process.platform}\0${process.arch}\0${process.versions.modules}\0`)

  const extraFiles = ['package-lock.json', 'electron.vite.config.ts', 'scripts/build-fast.mjs']
  for (const rel of extraFiles) {
    const abs = join(ROOT, rel)
    if (existsSync(abs)) {
      const s = statSync(abs)
      hash.update(`${rel}:${s.size}:${s.mtimeMs}\n`)
    }
  }

  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else {
        const s = statSync(full)
        hash.update(`${relative(ROOT, full)}:${s.size}:${s.mtimeMs}\n`)
      }
    }
  }
  walk(join(ROOT, 'src'))
  return hash.digest('hex').slice(0, 24)
}

function outputsPresent() {
  if (!existsSync(join(OUT, 'main/index.js'))) return false
  if (!existsSync(join(OUT, 'main/speech-worker.js'))) return false
  if (!existsSync(join(OUT, 'preload/index.cjs'))) return false
  if (!existsSync(join(OUT, 'renderer/index.html'))) return false
  if (!existsSync(join(OUT, 'renderer/web.html'))) return false
  if (process.platform === 'darwin' && !existsSync(join(OUT, 'main/mac-input.node'))) return false
  return true
}

/** Compile (or restore from content-addressed cache) the native macOS input driver. */
function buildMacInput(mainOutDir) {
  if (process.platform !== 'darwin') return
  const source = join(ROOT, 'src/main/remote/mac-input.m')
  const output = join(mainOutDir, 'mac-input.node')
  const hash = createHash('sha256')
    .update(readFileSync(source))
    .update(`\0${process.versions.modules}\0${process.arch}`)
    .digest('hex')
    .slice(0, 16)
  const cacheDir = join(CACHE, 'mac-input')
  const cached = join(cacheDir, `mac-input-${hash}.node`)
  if (existsSync(cached)) {
    copyFileSync(cached, output)
    return
  }

  const baseArgs = [
    '-bundle',
    '-undefined',
    'dynamic_lookup',
    '-fobjc-arc',
    '-O2',
    '-framework',
    'AppKit',
    '-framework',
    'Carbon',
    '-framework',
    'CoreGraphics',
    '-framework',
    'ScreenCaptureKit',
    '-I',
    resolve(dirname(process.execPath), '../include/node'),
    source,
    '-o',
    output
  ]

  const cltClang = '/Library/Developer/CommandLineTools/usr/bin/clang'
  const cltSdk = '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk'
  try {
    execFileSync('/usr/bin/clang', baseArgs, { stdio: 'pipe' })
  } catch (err) {
    const msg = String(err?.stderr ?? err)
    if (msg.includes('Xcode license') && existsSync(cltClang) && existsSync(cltSdk)) {
      execFileSync(cltClang, ['-isysroot', cltSdk, ...baseArgs])
    } else {
      throw err
    }
  }

  execFileSync(process.execPath, [
    '-e',
    "const driver = require(process.argv[1]); for (const name of ['front', 'capturePermission', 'checkDisplays', 'context', 'perform']) " +
      "if (typeof driver[name] !== 'function') throw new Error('Missing Mac input method ' + name)",
    output
  ])

  mkdirSync(cacheDir, { recursive: true })
  copyFileSync(output, cached)
}

/** Rewrite @tabler/icons-react barrel imports to per-icon ESM files. */
function rewriteTablerImports(code) {
  return code.replace(/import\s*\{([^}]+)\}\s*from\s*['"]@tabler\/icons-react['"]/g, (_, names) =>
    names
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((spec) => {
        const [orig, alias] = spec.split(/\s+as\s+/).map((x) => x.trim())
        return `import ${alias || orig} from '@tabler/icons-react/dist/esm/icons/${orig}.mjs'`
      })
      .join(';\n')
  )
}

async function buildMain(mainOutDir) {
  const assetPlugin = {
    name: 'barebone-electron-asset',
    setup(build) {
      build.onResolve({ filter: /\?asset(&asarUnpack)?$/ }, (args) => {
        const [rel, query] = args.path.split('?')
        const abs = resolve(args.resolveDir, rel)
        return {
          path: abs,
          namespace: 'electron-asset',
          pluginData: { unpack: query.includes('asarUnpack') }
        }
      })
      build.onLoad({ filter: /.*/, namespace: 'electron-asset' }, (args) => {
        const relFromOut = relative(mainOutDir, args.path).split(sep).join('/')
        const expr =
          `join(import.meta.dirname, ${JSON.stringify(relFromOut)})` +
          (args.pluginData.unpack ? `.replace('app.asar', 'app.asar.unpacked')` : '')
        return {
          contents: `import { join } from 'node:path'; export default ${expr};`,
          loader: 'js'
        }
      })
    }
  }

  // esbuild emits only `export default` for dynamically imported CJS modules when splitting ESM.
  // Wrap any dynamically imported CJS module so named exports (e.g. `{ source }` from
  // playwright-injected-script, `{ USKeyboardLayout }`, `@grpc/grpc-js`, `@grpc/proto-loader`)
  // are preserved identically to Rollup/Vite.
  const cjsDynamicNamedExportsPlugin = {
    name: 'barebone-cjs-dynamic-named-exports',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind !== 'dynamic-import') return null
        if (args.namespace === 'cjs-dynamic-wrap') return null
        if (args.path.startsWith('node:') || args.path.startsWith('.')) return null
        if (['electron', 'onnxruntime-node', 'node-pty'].includes(args.path)) return null

        const resolved = await build.resolve(args.path, {
          kind: 'import-statement',
          resolveDir: args.resolveDir,
          importer: args.importer
        })
        if (!resolved.path || resolved.external || !isCommonJsFile(resolved.path)) return null

        return {
          path: resolved.path,
          namespace: 'cjs-dynamic-wrap'
        }
      })

      build.onLoad({ filter: /.*/, namespace: 'cjs-dynamic-wrap' }, (args) => {
        const mod = nodeRequire(args.path)
        const names =
          mod && (typeof mod === 'object' || typeof mod === 'function')
            ? Object.keys(mod).filter((k) => JS_IDENT_RE.test(k) && !JS_RESERVED.has(k))
            : []
        const lines = [
          `import * as __ns from ${JSON.stringify(args.path)};`,
          'const __cjs = __ns.default && typeof __ns.default === "object" ? { ...__ns.default, ...__ns } : __ns;',
          'export default __cjs;',
          ...names.map((n) => `export const ${n} = __cjs[${JSON.stringify(n)}];`)
        ]
        return {
          contents: lines.join('\n'),
          resolveDir: dirname(args.path),
          loader: 'js'
        }
      })
    }
  }

  await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: {
      index: 'src/main/index.ts',
      'speech-worker': 'src/main/speech/worker.ts'
    },
    outdir: mainOutDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: true,
    chunkNames: '[name]-[hash]',
    external: ['electron', 'onnxruntime-node', 'node-pty'],
    define: {
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.WS_NO_UTF_8_VALIDATE': JSON.stringify('1')
    },
    banner: {
      js: 'import { createRequire as __bbCreateRequire } from "node:module"; const require = __bbCreateRequire(import.meta.url);'
    },
    alias: {
      'playwright-injected-script': join(
        ROOT,
        'node_modules/playwright-core/lib/generated/injectedScriptSource.js'
      ),
      'playwright-keyboard-layout': join(
        ROOT,
        'node_modules/playwright-core/lib/server/usKeyboardLayout.js'
      )
    },
    plugins: [assetPlugin, cjsDynamicNamedExportsPlugin],
    logLevel: 'warning'
  })
}

async function buildPreload(preloadOutDir) {
  await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: {
      index: 'src/preload/index.ts',
      page: 'src/preload/page.ts',
      orb: 'src/preload/orb.ts'
    },
    outdir: preloadOutDir,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: true,
    external: ['electron'],
    logLevel: 'warning'
  })
}

async function buildRenderer(rendererOutDir) {
  const assetsDir = join(rendererOutDir, 'assets')
  const entryPoints = Object.fromEntries(RENDERER_PAGES.map((p) => [p.name, p.entry]))

  const rawPlugin = {
    name: 'barebone-raw',
    setup(build) {
      build.onResolve({ filter: /\?raw$/ }, (args) => ({
        path: resolve(args.resolveDir, args.path.slice(0, -4)),
        namespace: 'raw-text'
      }))
      build.onLoad({ filter: /.*/, namespace: 'raw-text' }, async (args) => ({
        contents: await readFile(args.path, 'utf8'),
        loader: 'text'
      }))
    }
  }

  const tablerPlugin = {
    name: 'barebone-tabler-direct',
    setup(build) {
      build.onLoad({ filter: /(?:^|\/)(?:icons|finder-icons)\.tsx$/ }, async (args) => {
        const code = await readFile(args.path, 'utf8')
        return { contents: rewriteTablerImports(code), loader: 'tsx' }
      })
    }
  }

  const result = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints,
    outdir: assetsDir,
    entryNames: '[name]-[hash]',
    chunkNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome130',
    jsx: 'automatic',
    minify: true,
    metafile: true,
    define: {
      'process.env.NODE_ENV': '"production"'
    },
    alias: {
      '@renderer': join(ROOT, 'src/renderer/src')
    },
    loader: {
      // Fonts stay files inside assets/ (referenced via relative url(./...) from assets/*.css; CSP forbids data: fonts).
      '.woff': 'file',
      '.woff2': 'file',
      // Small UI images/logos imported in JS inline cleanly as data URLs (CSP allows img-src data:).
      '.png': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
      '.jpeg': 'dataurl',
      '.webp': 'dataurl'
    },
    plugins: [rawPlugin, tablerPlugin],
    logLevel: 'warning'
  })

  const outputs = result.metafile.outputs

  // Copy static public assets (icons, sw.js) into out/renderer/.
  const publicDir = join(ROOT, 'src/renderer/public')
  const copyPublic = readdir(publicDir).then((names) =>
    Promise.all(
      names.map((n) => cp(join(publicDir, n), join(rendererOutDir, n), { recursive: true }))
    )
  )

  // Map entryPoint source path -> metafile output key.
  const entryToOut = new Map()
  for (const [outKey, meta] of Object.entries(outputs)) {
    if (meta.entryPoint && outKey.endsWith('.js')) {
      entryToOut.set(meta.entryPoint, outKey)
    }
  }

  const relAssetHref = (outKey) =>
    `./${relative(rendererOutDir, join(ROOT, outKey)).split(sep).join('/')}`

  // Generate each HTML file with its entry script, static modulepreload chunks, and CSS links.
  const htmlWrites = RENDERER_PAGES.map(async (page) => {
    const entryOutKey = entryToOut.get(page.entry)
    if (!entryOutKey) throw new Error(`Missing esbuild output for ${page.entry}`)

    const staticChunks = new Set()
    const cssFiles = new Set()
    const visitedStatic = new Set()
    const visitedAll = new Set()

    const walkStatic = (key) => {
      if (visitedStatic.has(key)) return
      visitedStatic.add(key)
      const meta = outputs[key]
      if (!meta) return
      if (meta.cssBundle) cssFiles.add(meta.cssBundle)
      for (const imp of meta.imports) {
        if (imp.kind === 'import-statement' && outputs[imp.path]) {
          staticChunks.add(imp.path)
          walkStatic(imp.path)
        }
      }
    }
    walkStatic(entryOutKey)

    // Also include CSS bundles emitted by dynamically imported chunks (e.g. xterm.css, mac.css),
    // because esbuild does not inject runtime <link> tags for lazy CSS chunks.
    const walkCss = (key) => {
      if (visitedAll.has(key)) return
      visitedAll.add(key)
      const meta = outputs[key]
      if (!meta) return
      if (meta.cssBundle) cssFiles.add(meta.cssBundle)
      for (const imp of meta.imports) {
        if (outputs[imp.path]) walkCss(imp.path)
      }
    }
    walkCss(entryOutKey)

    let html = await readFile(join(ROOT, 'src/renderer', page.html), 'utf8')
    // Remove dev entry script tag.
    html = html.replace(/\s*<script\s+type="module"\s+src="\/src\/[^"]+"\s*><\/script>/g, '')
    // Match Vite's relative public icon paths (keep /manifest.webmanifest absolute).
    html = html.replace(/(href|src)="\/(icon-[^"]+)"/g, '$1="./$2"')

    const tags = [
      `    <script type="module" crossorigin src="${relAssetHref(entryOutKey)}"></script>`,
      ...[...staticChunks].map(
        (chunk) => `    <link rel="modulepreload" crossorigin href="${relAssetHref(chunk)}">`
      ),
      ...[...cssFiles].map(
        (css) => `    <link rel="stylesheet" crossorigin href="${relAssetHref(css)}">`
      )
    ].join('\n')

    html = html.replace('</head>', `${tags}\n  </head>`)
    await writeFile(join(rendererOutDir, page.html), html)
  })

  await Promise.all([copyPublic, ...htmlWrites])
}

async function main() {
  const t0 = performance.now()
  const fp = computeInputFingerprint()
  if (
    !FORCE &&
    existsSync(FINGERPRINT_FILE) &&
    readFileSync(FINGERPRINT_FILE, 'utf8').trim() === fp &&
    outputsPresent()
  ) {
    console.log(`Bundles up to date (${((performance.now() - t0) / 1000).toFixed(2)}s)`)
    return
  }

  const mainOut = join(OUT, 'main')
  const preloadOut = join(OUT, 'preload')
  const rendererOut = join(OUT, 'renderer')

  await rm(OUT, { recursive: true, force: true })
  await Promise.all([
    mkdir(mainOut, { recursive: true }),
    mkdir(preloadOut, { recursive: true }),
    mkdir(rendererOut, { recursive: true })
  ])

  await Promise.all([
    buildMain(mainOut),
    buildPreload(preloadOut),
    buildRenderer(rendererOut),
    Promise.resolve().then(() => buildMacInput(mainOut))
  ])

  writeFileSync(FINGERPRINT_FILE, `${fp}\n`)
  console.log(`Built main, preload, renderer in ${((performance.now() - t0) / 1000).toFixed(2)}s`)
}

main().catch((err) => {
  console.error(err)
  rmSync(FINGERPRINT_FILE, { force: true })
  process.exit(1)
})
