#!/usr/bin/env node
/**
 * Incremental signed macOS .app packager for Barebone.
 *
 * Caches a pre-signed base Barebone.app (287 MB Electron Frameworks + 46 MB native modules)
 * keyed by Electron version, production dependencies, electron-builder.ts, entitlements, and icon.
 *
 * When only app code / UI / version / resources change (99% of builds):
 *   1. Reuses or APFS-clones the pre-signed base .app (~0.0–0.25s)
 *   2. Assembles app.asar from cached node_modules slab + fresh out/ (~0.08s)
 *   3. Updates Info.plist (version + ElectronAsarIntegrity) and Helper versions if bumped
 *   4. Re-signs ONLY changed binaries + top-level Barebone.app (~0.5s instead of ~25s)
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assembleFastAsar, extractNodeModulesCache } from './fast-asar.mjs'

const execFileAsync = promisify(execFile)

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST_MAC = join(ROOT, 'dist/mac-arm64')
const APP_PATH = join(DIST_MAC, 'Barebone.app')
const CACHE_DIR = join(ROOT, '.cache/mac-base')
const BASE_APP = join(CACHE_DIR, 'Barebone.app')
const BASE_META = join(CACHE_DIR, 'base.json')
const PACK_STATE = join(DIST_MAC, '.pack-state.json')
const ENTITLEMENTS = join(ROOT, 'build/entitlements.mac.plist')
const SIGN_IDENTITY = process.env.BAREBONE_SIGN_IDENTITY || 'Barebone Code Signing'

const HELPER_APPS = [
  'Contents/Frameworks/Barebone Helper.app',
  'Contents/Frameworks/Barebone Helper (GPU).app',
  'Contents/Frameworks/Barebone Helper (Plugin).app',
  'Contents/Frameworks/Barebone Helper (Renderer).app'
]

const FORCE_FULL = process.argv.includes('--full')
const NO_SIGN = process.argv.includes('--no-sign')

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

/**
 * Fingerprint everything that lives inside the pre-signed base skeleton:
 * Electron version, production dependencies, packaging config, entitlements, and icon.
 * Excludes package.json version and src/ so code & version releases always hit the fast path.
 */
function computeBaseHash() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
  const packages = lock.packages || {}

  // Include Electron + every non-dev package entry in package-lock.json
  const relevantPkgs = {}
  for (const [key, val] of Object.entries(packages)) {
    if (key === '') continue
    if (key === 'node_modules/electron' || !val.dev) {
      relevantPkgs[key] = { version: val.version, integrity: val.integrity, resolved: val.resolved }
    }
  }

  const hash = createHash('sha256')
  hash.update('mac-base-v1\0')
  hash.update(
    JSON.stringify({ name: pkg.name, productName: pkg.productName, deps: pkg.dependencies })
  )
  hash.update('\0')
  hash.update(JSON.stringify(relevantPkgs))
  hash.update('\0')
  hash.update(readFileSync(join(ROOT, 'electron-builder.ts')))
  hash.update('\0')
  hash.update(readFileSync(ENTITLEMENTS))
  hash.update('\0')
  hash.update(readFileSync(join(ROOT, 'build/icon.icns')))
  hash.update('\0')
  hash.update(SIGN_IDENTITY)
  return hash.digest('hex').slice(0, 24)
}

/** Update a single string value for a plist key in XML Info.plist. */
function replacePlistKey(xml, key, newValue) {
  const re = new RegExp(`(<key>${key}<\\/key>\\s*<string>)[^<]*(<\\/string>)`)
  if (!re.test(xml)) {
    throw new Error(`Missing plist key ${key}`)
  }
  return xml.replace(re, `$1${newValue}$2`)
}

/** Update version fields and ElectronAsarIntegrity hash in Barebone.app/Contents/Info.plist. */
function updateMainInfoPlist(appPath, version, asarHeaderHash) {
  const plistPath = join(appPath, 'Contents/Info.plist')
  let xml = readFileSync(plistPath, 'utf8')
  xml = replacePlistKey(xml, 'CFBundleShortVersionString', version)
  xml = replacePlistKey(xml, 'CFBundleVersion', version)

  const integrityRe =
    /(<key>Resources\/app\.asar<\/key>\s*<dict>[\s\S]*?<key>hash<\/key>\s*<string>)[^<]*(<\/string>)/
  if (!integrityRe.test(xml)) {
    throw new Error('Missing ElectronAsarIntegrity Resources/app.asar hash in Info.plist')
  }
  xml = xml.replace(integrityRe, `$1${asarHeaderHash}$2`)
  writeFileSync(plistPath, xml)
}

/** Update CFBundleVersion in one of the four Electron Helper apps. */
function updateHelperPlist(helperPath, version) {
  const plistPath = join(helperPath, 'Contents/Info.plist')
  let xml = readFileSync(plistPath, 'utf8')
  xml = replacePlistKey(xml, 'CFBundleVersion', version)
  writeFileSync(plistPath, xml)
}

async function codesignTarget(targetPath) {
  await execFileAsync('/usr/bin/codesign', [
    '--sign',
    SIGN_IDENTITY,
    '--force',
    '--timestamp=none',
    '--options',
    'runtime',
    '--entitlements',
    ENTITLEMENTS,
    targetPath
  ])
}

/** APFS copy-on-write clone (falls back to cp -R if cross-volume). */
function cloneApp(src, dst) {
  rmSync(dst, { recursive: true, force: true })
  mkdirSync(dirname(dst), { recursive: true })
  try {
    execFileSync('/bin/cp', ['-cR', src, dst], { stdio: 'pipe' })
  } catch {
    execFileSync('/bin/cp', ['-R', src, dst], { stdio: 'inherit' })
  }
}

function readJsonOrNull(filePath) {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

/** Full canonical build via electron-builder --mac dir, then populate the incremental cache. */
function fullBuildAndCache(baseHash, version, macInputHash) {
  console.log('Mac base cache miss or --full requested — running full electron-builder --mac dir')
  const args = ['--mac', 'dir', '--publish', 'never']
  if (existsSync(join(ROOT, 'node_modules/electron/dist/Electron.app'))) {
    args.push('-c.electronDist=node_modules/electron/dist')
  }
  const builderBin = join(ROOT, 'node_modules/.bin/electron-builder')
  execFileSync(builderBin, args, { cwd: ROOT, stdio: 'inherit' })

  if (!existsSync(APP_PATH)) {
    throw new Error(`Expected app not produced: ${APP_PATH}`)
  }

  // Populate cache atomically
  rmSync(CACHE_DIR, { recursive: true, force: true })
  mkdirSync(CACHE_DIR, { recursive: true })
  cloneApp(APP_PATH, BASE_APP)
  const { slabSize } = extractNodeModulesCache(
    join(APP_PATH, 'Contents/Resources/app.asar'),
    CACHE_DIR
  )

  const meta = {
    baseHash,
    version,
    macInputHash,
    slabSize,
    identity: SIGN_IDENTITY
  }
  writeFileSync(BASE_META, JSON.stringify(meta, null, 2))
  writeFileSync(PACK_STATE, JSON.stringify({ baseHash, version, macInputHash }, null, 2))
}

async function incrementalBuild(baseHash, version, macInputHash, baseMeta) {
  const packState = readJsonOrNull(PACK_STATE)
  const canPatchInPlace =
    existsSync(APP_PATH) &&
    packState?.baseHash === baseHash &&
    existsSync(join(APP_PATH, 'Contents/Resources/app.asar.unpacked/node_modules'))

  let currentVersion = baseMeta.version
  let currentMacInputHash = baseMeta.macInputHash

  if (!canPatchInPlace) {
    cloneApp(BASE_APP, APP_PATH)
  } else {
    currentVersion = packState.version
    currentMacInputHash = packState.macInputHash
  }

  // Invalidate pack state until signing finishes cleanly so an interrupted build always re-clones.
  rmSync(PACK_STATE, { force: true })

  const unpackedDir = join(APP_PATH, 'Contents/Resources/app.asar.unpacked')
  const innerSignTasks = []

  // 1. Update & sign mac-input.node ONLY when its compiled binary changed
  const macInputSrc = join(ROOT, 'out/main/mac-input.node')
  const macInputDst = join(unpackedDir, 'out/main/mac-input.node')
  if (macInputHash !== currentMacInputHash || !existsSync(macInputDst)) {
    mkdirSync(dirname(macInputDst), { recursive: true })
    copyFileSync(macInputSrc, macInputDst)
    chmodSync(macInputDst, 0o755)
    if (!NO_SIGN) {
      innerSignTasks.push(codesignTarget(macInputDst))
    }
  }

  // 2. Update & sign the 4 tiny Helper apps ONLY when the app version changed
  if (version !== currentVersion) {
    for (const rel of HELPER_APPS) {
      const helperPath = join(APP_PATH, rel)
      if (!existsSync(helperPath)) continue
      updateHelperPlist(helperPath, version)
      if (!NO_SIGN) {
        innerSignTasks.push(codesignTarget(helperPath))
      }
    }
  }

  // Wait for any inner binary re-signs before assembling app.asar (so mac-input.node hash matches)
  if (innerSignTasks.length > 0) {
    await Promise.all(innerSignTasks)
  }

  // 3. Assemble app.asar from cached node_modules slab + fresh out/ and resources/
  const { headerHash, asarSize } = await assembleFastAsar({
    rootDir: ROOT,
    outAsarPath: join(APP_PATH, 'Contents/Resources/app.asar'),
    unpackedDir,
    cacheDir: CACHE_DIR,
    platform: 'darwin'
  })

  // 4. Sync install.sh extraResource
  const installSrc = join(ROOT, 'install.sh')
  const installDst = join(APP_PATH, 'Contents/Resources/install.sh')
  copyFileSync(installSrc, installDst)
  chmodSync(installDst, 0o755)

  // 5. Update Barebone.app/Contents/Info.plist (version + ElectronAsarIntegrity)
  updateMainInfoPlist(APP_PATH, version, headerHash)

  // 6. Re-sign ONLY the top-level Barebone.app bundle (nested frameworks & native libs stay signed)
  if (!NO_SIGN) {
    await codesignTarget(APP_PATH)
  }

  writeFileSync(
    PACK_STATE,
    JSON.stringify({ baseHash, version, macInputHash, asarHash: headerHash }, null, 2)
  )

  return { asarSize, headerHash, patchedInPlace: canPatchInPlace }
}

async function main() {
  const t0 = performance.now()
  if (process.platform !== 'darwin') {
    throw new Error('package-mac.mjs only runs on macOS')
  }

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const version = pkg.version
  const macInputSrc = join(ROOT, 'out/main/mac-input.node')
  if (!existsSync(macInputSrc)) {
    throw new Error('Missing out/main/mac-input.node — run scripts/build-fast.mjs first')
  }

  const baseHash = computeBaseHash()
  const macInputHash = sha256File(macInputSrc)
  const baseMeta = readJsonOrNull(BASE_META)

  const cacheValid =
    !FORCE_FULL &&
    baseMeta?.baseHash === baseHash &&
    existsSync(BASE_APP) &&
    existsSync(join(CACHE_DIR, 'node_modules.slab')) &&
    existsSync(join(CACHE_DIR, 'node_modules.tree.json'))

  if (!cacheValid) {
    fullBuildAndCache(baseHash, version, macInputHash)
    console.log(
      `Packaged Barebone.app v${version} (full + cached base) in ${((performance.now() - t0) / 1000).toFixed(2)}s`
    )
  } else {
    const { asarSize, patchedInPlace } = await incrementalBuild(
      baseHash,
      version,
      macInputHash,
      baseMeta
    )
    console.log(
      `Packaged Barebone.app v${version} (${patchedInPlace ? 'in-place' : 'APFS-cloned'}, asar ${(asarSize / 1048576).toFixed(1)} MB) in ${((performance.now() - t0) / 1000).toFixed(2)}s`
    )
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
