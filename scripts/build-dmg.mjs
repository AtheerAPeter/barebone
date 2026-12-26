#!/usr/bin/env node
/**
 * Ultra-fast incremental, multi-core, block-cached macOS UDIF (UDZO) DMG builder.
 *
 * Why standard dmgbuild / hdiutil takes 20–45s per release:
 *   1. Copies all ~370 MB of Barebone.app into a fresh disk image every time
 *   2. Runs single-threaded compression over all 370 MB (even though 340+ MB of
 *      Electron Framework + onnxruntime-node are byte-identical across releases)
 *
 * How this builder cuts warm DMG creation to ~1–2 seconds:
 *   1. Maintains a styled HFS+ raw disk image template (.cache/mac-dmg/template.raw)
 *      keyed by the base app hash (Electron + native deps + icon + entitlements).
 *   2. On warm releases, mounts template.raw RW and updates ONLY the ~24 MB of files
 *      changed by incremental packaging (app.asar, Info.plist, main binary, signature,
 *      resources, install.sh, and the 4 tiny Helper apps if version bumped).
 *   3. Compresses 512 KB blocks in parallel across all CPU cores (SharedArrayBuffer +
 *      worker_threads), reusing already-compressed blocks from the previous DMG whenever
 *      a block's SHA-256 matches (~90%+ cache hit rate!) and emitting ZERO_FILL for free space.
 *   4. Writes a 100% standard Apple UDIF UDZO DMG (valid under `hdiutil verify`,
 *      `hdiutil attach`, `install.sh`, and Finder drag-to-Applications).
 */
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import zlib from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const APP_SRC = join(ROOT, 'dist/mac-arm64/Barebone.app')
const PACK_STATE = join(ROOT, 'dist/mac-arm64/.pack-state.json')
const CACHE_DIR = join(ROOT, '.cache/mac-dmg')
const ASSETS_DIR = join(CACHE_DIR, 'assets')
const TEMPLATE_BASE = join(CACHE_DIR, 'template-base.raw')
const TEMPLATE_WORK = join(CACHE_DIR, 'template-work.raw')
const TEMPLATE_META = join(CACHE_DIR, 'template.json')
const LAST_DMG = join(CACHE_DIR, 'last-blocks.dmg')
const LAST_INDEX = join(CACHE_DIR, 'last-blocks.json')

const VOL_NAME = 'Barebone'
const CHUNK_SECTORS = 1024 // 512 KB blocks for high incremental cache hit rate
const CHUNK_BYTES = CHUNK_SECTORS * 512
const ZLIB_LEVEL = Number(process.env.BAREBONE_ZLIB_LEVEL || '6')
const FORCE_FULL = process.argv.includes('--full')

const HELPER_APPS = [
  'Contents/Frameworks/Barebone Helper.app',
  'Contents/Frameworks/Barebone Helper (GPU).app',
  'Contents/Frameworks/Barebone Helper (Plugin).app',
  'Contents/Frameworks/Barebone Helper (Renderer).app'
]

const WORKER_SCRIPT = `
import { createHash } from 'node:crypto'
import { parentPort, workerData } from 'node:worker_threads'
import zlib from 'node:zlib'

const { shared, rawSize, chunkBytes, zlibLevel } = workerData
const view = new Uint8Array(shared)

function isAllZero(buf) {
  const alignedLen = buf.byteLength - (buf.byteLength % 8)
  const u64 = new BigUint64Array(buf.buffer, buf.byteOffset, alignedLen / 8)
  for (let i = 0; i < u64.length; i++) {
    if (u64[i] !== 0n) return false
  }
  for (let i = alignedLen; i < buf.byteLength; i++) {
    if (buf[i] !== 0) return false
  }
  return true
}

parentPort.on('message', (msg) => {
  if (msg.cmd === 'hash') {
    const out = []
    for (let idx = msg.startIdx; idx < msg.endIdx; idx++) {
      const start = idx * chunkBytes
      const end = Math.min(start + chunkBytes, rawSize)
      const slice = view.subarray(start, end)
      if (isAllZero(slice)) {
        out.push({ idx, zero: true, hash: null })
      } else {
        const hash = createHash('sha256').update(slice).digest('hex')
        out.push({ idx, zero: false, hash })
      }
    }
    parentPort.postMessage({ cmd: 'hashed', results: out })
  } else if (msg.cmd === 'compress') {
    const { idx } = msg
    const start = idx * chunkBytes
    const end = Math.min(start + chunkBytes, rawSize)
    const slice = view.subarray(start, end)
    const comp = zlib.deflateSync(slice, { level: zlibLevel })
    if (comp.length < slice.length) {
      // Copy into a tight standalone ArrayBuffer before transferring
      const tight = new Uint8Array(comp.length)
      tight.set(comp)
      parentPort.postMessage({ cmd: 'compressed', idx, type: 0x80000005, data: tight }, [
        tight.buffer
      ])
    } else {
      parentPort.postMessage({ cmd: 'compressed', idx, type: 1, data: null })
    }
  }
})
`

function readJsonOrNull(filePath) {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function readVersion() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
}

function detachVolume(mountPoint) {
  if (!mountPoint) return
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      execFileSync('/usr/bin/hdiutil', ['detach', mountPoint, '-quiet'], { stdio: 'ignore' })
      return
    } catch {
      if (attempt === 0) {
        execFileSync('/bin/sleep', ['0.4'])
      }
    }
  }
  try {
    execFileSync('/usr/bin/hdiutil', ['detach', mountPoint, '-force', '-quiet'], {
      stdio: 'ignore'
    })
  } catch {
    // ignore cleanup errors
  }
}

function attachRawImage(rawPath) {
  const out = execFileSync(
    '/usr/bin/hdiutil',
    [
      'attach',
      '-imagekey',
      'diskimage-class=CRawDiskImage',
      '-nobrowse',
      '-noverify',
      '-noautoopen',
      '-readwrite',
      rawPath
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const line = out
    .split('\n')
    .reverse()
    .find((l) => l.includes('/Volumes/'))
  const mountPoint = line ? line.slice(line.indexOf('/Volumes/')).trim() : ''
  if (!mountPoint || !existsSync(mountPoint)) {
    throw new Error(`Failed to mount raw DMG template: ${out}`)
  }
  return mountPoint
}

/**
 * Extract Finder styling (.DS_Store, .background, .VolumeIcon.icns) from an existing DMG once.
 */
function ensureDmgAssets() {
  if (existsSync(join(ASSETS_DIR, '.DS_Store'))) return
  mkdirSync(ASSETS_DIR, { recursive: true })

  const distDir = join(ROOT, 'dist')
  if (existsSync(distDir)) {
    const dmgs = readdirSync(distDir)
      .filter((f) => f.endsWith('.dmg'))
      .map((f) => ({ path: join(distDir, f), mtime: statSync(join(distDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)

    if (dmgs.length > 0) {
      let mountPoint = ''
      try {
        const out = execFileSync(
          '/usr/bin/hdiutil',
          ['attach', dmgs[0].path, '-nobrowse', '-readonly', '-noverify'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        )
        const line = out
          .split('\n')
          .reverse()
          .find((l) => l.includes('/Volumes/'))
        mountPoint = line ? line.slice(line.indexOf('/Volumes/')).trim() : ''
        if (mountPoint && existsSync(mountPoint)) {
          for (const item of ['.DS_Store', '.background', '.VolumeIcon.icns']) {
            const src = join(mountPoint, item)
            if (existsSync(src)) {
              cpSync(src, join(ASSETS_DIR, item), { recursive: true })
            }
          }
          if (existsSync(join(ASSETS_DIR, '.DS_Store'))) return
        }
      } catch {
        // fall through to icon-only fallback
      } finally {
        detachVolume(mountPoint)
      }
    }
  }

  const icon = join(ROOT, 'build/icon.icns')
  if (existsSync(icon) && !existsSync(join(ASSETS_DIR, '.VolumeIcon.icns'))) {
    copyFileSync(icon, join(ASSETS_DIR, '.VolumeIcon.icns'))
  }
}

/** Compute recursive directory size in MB. */
function dirSizeMB(dirPath) {
  const out = execFileSync('/usr/bin/du', ['-sk', dirPath], { encoding: 'utf8' })
  return Math.ceil(Number(out.trim().split(/\s+/)[0]) / 1024)
}

/**
 * Create an immutable HFS+ raw disk image template containing the pre-signed base
 * Barebone.app (Frameworks + native node_modules) + Finder layout, with app.asar
 * omitted so every release clones this clean template (via instant APFS CoW) and writes
 * fresh app.asar into clean zeroed blocks — zero DMG size drift over time.
 */
function createTemplateBase(baseHash, version) {
  mkdirSync(CACHE_DIR, { recursive: true })
  ensureDmgAssets()

  const appMB = dirSizeMB(APP_SRC)
  // Unused space is all zeros and encodes as 0-byte UDIF ZERO_FILL blocks.
  const sizeMB = appMB + 64

  const tmpDmg = join(CACHE_DIR, '.template.tmp.dmg')
  rmSync(tmpDmg, { force: true })
  rmSync(TEMPLATE_BASE, { force: true })
  rmSync(TEMPLATE_META, { force: true })

  execFileSync(
    '/usr/bin/hdiutil',
    [
      'create',
      '-size',
      `${sizeMB}m`,
      '-fs',
      'HFS+',
      '-volname',
      VOL_NAME,
      '-layout',
      'GPTSPUD',
      '-type',
      'UDIF',
      '-ov',
      tmpDmg
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )

  const created = existsSync(tmpDmg) ? tmpDmg : `${tmpDmg}.dmg`
  execFileSync('/bin/mv', [created, TEMPLATE_BASE])

  let mountPoint = ''
  try {
    mountPoint = attachRawImage(TEMPLATE_BASE)
    // Copy Barebone.app WITHOUT app.asar so those 23 MB of sectors stay pure zeros in the
    // immutable template (zero orphaned free-space bytes -> ~6 MB smaller DMG forever!).
    execFileSync('/usr/bin/rsync', [
      '-a',
      '--exclude=/Contents/Resources/app.asar',
      `${APP_SRC}/`,
      join(mountPoint, 'Barebone.app/')
    ])
    symlinkSync('/Applications', join(mountPoint, 'Applications'))

    for (const item of ['.DS_Store', '.background', '.VolumeIcon.icns']) {
      const src = join(ASSETS_DIR, item)
      if (existsSync(src)) {
        cpSync(src, join(mountPoint, item), { recursive: true })
      }
    }
    // Disable Spotlight indexing on the mounted image to keep metadata minimal and detach instant.
    writeFileSync(join(mountPoint, '.metadata_never_index'), '')
  } finally {
    detachVolume(mountPoint)
  }

  writeFileSync(
    TEMPLATE_META,
    JSON.stringify({ baseHash, version, sizeMB, createdAt: Date.now() }, null, 2)
  )
}

/**
 * APFS-clone the immutable base template into a working copy and write only the ~24 MB of
 * changed release files (app.asar, Info.plist, main binary, signature, resources, install.sh,
 * and Helpers when version changed). Returns the path to the working raw image.
 */
function prepareWorkingRaw(version, baseVersion) {
  rmSync(TEMPLATE_WORK, { force: true })
  try {
    execFileSync('/bin/cp', ['-c', TEMPLATE_BASE, TEMPLATE_WORK], { stdio: 'pipe' })
  } catch {
    copyFileSync(TEMPLATE_BASE, TEMPLATE_WORK)
  }

  let mountPoint = ''
  try {
    mountPoint = attachRawImage(TEMPLATE_WORK)
    const dstApp = join(mountPoint, 'Barebone.app')
    if (!existsSync(dstApp)) {
      throw new Error('Template raw image missing Barebone.app')
    }

    // 1. Write fresh app.asar (~23 MB)
    copyFileSync(
      join(APP_SRC, 'Contents/Resources/app.asar'),
      join(dstApp, 'Contents/Resources/app.asar')
    )

    // 2. Sync unpacked resources/ (~112 KB) and unpacked out/ (mac-input.node, 72 KB)
    for (const sub of [
      'Contents/Resources/app.asar.unpacked/resources',
      'Contents/Resources/app.asar.unpacked/out'
    ]) {
      const src = join(APP_SRC, sub)
      const dst = join(dstApp, sub)
      rmSync(dst, { recursive: true, force: true })
      if (existsSync(src)) {
        cpSync(src, dst, { recursive: true })
      }
    }

    // 3. Sync install.sh, Info.plist, main binary, and top-level _CodeSignature
    copyFileSync(
      join(APP_SRC, 'Contents/Resources/install.sh'),
      join(dstApp, 'Contents/Resources/install.sh')
    )
    copyFileSync(join(APP_SRC, 'Contents/Info.plist'), join(dstApp, 'Contents/Info.plist'))
    copyFileSync(join(APP_SRC, 'Contents/MacOS/Barebone'), join(dstApp, 'Contents/MacOS/Barebone'))

    const sigDst = join(dstApp, 'Contents/_CodeSignature')
    rmSync(sigDst, { recursive: true, force: true })
    cpSync(join(APP_SRC, 'Contents/_CodeSignature'), sigDst, { recursive: true })

    // 4. Sync the 4 tiny 232 KB Helper apps when version differs from the immutable base
    if (version !== baseVersion) {
      for (const rel of HELPER_APPS) {
        const src = join(APP_SRC, rel)
        const dst = join(dstApp, rel)
        if (!existsSync(src)) continue
        rmSync(dst, { recursive: true, force: true })
        execFileSync('/usr/bin/ditto', [src, dst])
      }
    }
  } finally {
    detachVolume(mountPoint)
  }

  return TEMPLATE_WORK
}

/**
 * Compress a raw disk image into a valid Apple UDIF UDZO DMG using all CPU cores + cached blocks
 * from the previous DMG.
 */
async function buildUdzoDmg(rawPath, outDmg) {
  const rawSize = statSync(rawPath).size
  if (rawSize % 512 !== 0) {
    throw new Error(`Raw template size (${rawSize}) is not a multiple of 512 bytes`)
  }
  const totalSectors = rawSize / 512
  const numChunks = Math.ceil(rawSize / CHUNK_BYTES)

  // Read entire raw disk image once into a SharedArrayBuffer (zero-copy across workers)
  const shared = new SharedArrayBuffer(rawSize)
  const rawView = new Uint8Array(shared)
  const rawFd = openSync(rawPath, 'r')
  try {
    let pos = 0
    const step = 16 * 1024 * 1024
    while (pos < rawSize) {
      const n = readSync(rawFd, rawView, pos, Math.min(step, rawSize - pos), pos)
      if (n <= 0) break
      pos += n
    }
  } finally {
    closeSync(rawFd)
  }

  // Hardware-accelerated SIMD CRC-32 over raw disk image
  const rawCrc = zlib.crc32(rawView) >>> 0

  // Load previous DMG block cache if present and matching chunk size + compression level
  const prevIndex = readJsonOrNull(LAST_INDEX)
  const hasPrevCache =
    !FORCE_FULL &&
    prevIndex?.chunkBytes === CHUNK_BYTES &&
    prevIndex?.zlibLevel === ZLIB_LEVEL &&
    existsSync(LAST_DMG)
  const prevBlocks = hasPrevCache ? prevIndex.blocks : null

  const nWorkers = Math.max(1, Math.min(os.cpus().length, numChunks))
  const workers = Array.from(
    { length: nWorkers },
    () =>
      new Worker(WORKER_SCRIPT, {
        eval: true,
        workerData: { shared, rawSize, chunkBytes: CHUNK_BYTES, zlibLevel: ZLIB_LEVEL }
      })
  )

  const chunkMeta = new Array(numChunks)

  try {
    // Phase 1: Parallel SHA-256 + zero-detection across all CPU cores
    const perWorker = Math.ceil(numChunks / nWorkers)
    await Promise.all(
      workers.map(
        (w, wi) =>
          new Promise((resolvePromise, rejectPromise) => {
            const startIdx = wi * perWorker
            const endIdx = Math.min(startIdx + perWorker, numChunks)
            if (startIdx >= endIdx) {
              resolvePromise()
              return
            }
            const onMsg = (msg) => {
              if (msg.cmd !== 'hashed') return
              w.off('message', onMsg)
              w.off('error', onErr)
              for (const r of msg.results) chunkMeta[r.idx] = r
              resolvePromise()
            }
            const onErr = (err) => {
              w.off('message', onMsg)
              rejectPromise(err)
            }
            w.on('message', onMsg)
            w.on('error', onErr)
            w.postMessage({ cmd: 'hash', startIdx, endIdx })
          })
      )
    )

    // Phase 2: Partition into zero blocks, cache hits (reused from LAST_DMG), and misses to deflate
    const compressed = new Array(numChunks)
    const misses = []
    let zeroCount = 0
    let hitCount = 0
    let prevFd = null

    try {
      if (prevBlocks) {
        prevFd = openSync(LAST_DMG, 'r')
      }
      for (let i = 0; i < numChunks; i++) {
        const m = chunkMeta[i]
        if (m.zero) {
          // 0x00000000 = UDIF ZERO_FILL (0 bytes stored, guaranteed zeros on read, included in CRC-32)
          compressed[i] = { type: 0, data: null }
          zeroCount++
        } else if (prevBlocks && prevBlocks[m.hash]) {
          const [off, len, type] = prevBlocks[m.hash]
          const buf = Buffer.allocUnsafe(len)
          const got = readSync(prevFd, buf, 0, len, off)
          if (got === len) {
            compressed[i] = { type, data: buf }
            hitCount++
          } else {
            misses.push(i)
          }
        } else {
          misses.push(i)
        }
      }
    } finally {
      if (prevFd !== null) closeSync(prevFd)
    }

    // Phase 3: Compress ONLY cache-miss chunks in parallel across all CPU cores
    if (misses.length > 0) {
      let nextMiss = 0
      let completed = 0
      await new Promise((resolvePromise, rejectPromise) => {
        for (const w of workers) {
          const dispatch = () => {
            if (nextMiss >= misses.length) return
            w.postMessage({ cmd: 'compress', idx: misses[nextMiss++] })
          }
          w.on('message', (msg) => {
            if (msg.cmd !== 'compressed') return
            if (msg.type === 1) {
              const start = msg.idx * CHUNK_BYTES
              const end = Math.min(start + CHUNK_BYTES, rawSize)
              compressed[msg.idx] = { type: 1, data: rawView.subarray(start, end) }
            } else {
              compressed[msg.idx] = { type: msg.type, data: Buffer.from(msg.data.buffer) }
            }
            completed++
            if (completed === misses.length) resolvePromise()
            else dispatch()
          })
          w.on('error', rejectPromise)
          dispatch()
        }
      })
    }

    // Phase 4: Assemble UDIF data fork, blkx mish XML, and 512-byte koly trailer
    const chunkEntries = []
    const nextIndexBlocks = {}
    let compOffset = 0n
    let sectorPos = 0n
    let dfCrc = 0

    const tmpOut = join(dirname(outDmg), `.${Date.now()}-${process.pid}.dmg.tmp`)
    const outFd = openSync(tmpOut, 'w')
    try {
      for (let i = 0; i < numChunks; i++) {
        const c = compressed[i]
        const byteLen = Math.min(CHUNK_BYTES, rawSize - i * CHUNK_BYTES)
        const secLen = BigInt(byteLen / 512)
        const data = c.data
        const cLen = data ? BigInt(data.length) : 0n

        chunkEntries.push({
          type: c.type,
          secPos: sectorPos,
          secLen,
          compOff: compOffset,
          compLen: cLen
        })

        if (data && data.length > 0) {
          writeSync(outFd, data)
          dfCrc = zlib.crc32(data, dfCrc) >>> 0
          const h = chunkMeta[i].hash
          if (h && !nextIndexBlocks[h]) {
            nextIndexBlocks[h] = [Number(compOffset), data.length, c.type]
          }
        }

        compOffset += cLen
        sectorPos += secLen
      }

      // Terminator chunk entry
      chunkEntries.push({
        type: 0xffffffff,
        secPos: sectorPos,
        secLen: 0n,
        compOff: compOffset,
        compLen: 0n
      })

      const dataForkLen = compOffset
      const mish = Buffer.alloc(204 + chunkEntries.length * 40)
      mish.write('mish', 0, 'ascii')
      mish.writeUInt32BE(1, 4) // version
      mish.writeBigUInt64BE(0n, 8) // sectorNumber
      mish.writeBigUInt64BE(BigInt(totalSectors), 16) // sectorCount
      mish.writeBigUInt64BE(0n, 24) // dataOffset
      mish.writeUInt32BE(CHUNK_SECTORS + 8, 32) // buffersNeeded
      mish.writeUInt32BE(0, 36) // blockDescriptors
      mish.writeUInt32BE(2, 64) // checksum type = CRC32
      mish.writeUInt32BE(32, 68) // checksum size = 32 bits
      mish.writeUInt32BE(rawCrc, 72) // uncompressed image CRC32
      mish.writeUInt32BE(chunkEntries.length, 200)

      for (let i = 0; i < chunkEntries.length; i++) {
        const e = chunkEntries[i]
        const off = 204 + i * 40
        mish.writeUInt32BE(e.type >>> 0, off)
        mish.writeUInt32BE(0, off + 4)
        mish.writeBigUInt64BE(e.secPos, off + 8)
        mish.writeBigUInt64BE(e.secLen, off + 16)
        mish.writeBigUInt64BE(e.compOff, off + 24)
        mish.writeBigUInt64BE(e.compLen, off + 32)
      }

      const xmlStr = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>resource-fork</key>
\t<dict>
\t\t<key>blkx</key>
\t\t<array>
\t\t\t<dict>
\t\t\t\t<key>Attributes</key>
\t\t\t\t<string>0x0050</string>
\t\t\t\t<key>CFName</key>
\t\t\t\t<string>whole disk (unknown : 0)</string>
\t\t\t\t<key>Data</key>
\t\t\t\t<data>
${mish.toString('base64')}
\t\t\t\t</data>
\t\t\t\t<key>ID</key>
\t\t\t\t<string>-1</string>
\t\t\t\t<key>Name</key>
\t\t\t\t<string>whole disk (unknown : 0)</string>
\t\t\t</dict>
\t\t</array>
\t</dict>
</dict>
</plist>
`
      const xmlBuf = Buffer.from(xmlStr, 'utf8')

      const masterCrcInput = Buffer.alloc(4)
      masterCrcInput.writeUInt32BE(rawCrc, 0)
      const masterCrc = zlib.crc32(masterCrcInput) >>> 0

      const koly = Buffer.alloc(512)
      koly.write('koly', 0, 'ascii')
      koly.writeUInt32BE(4, 4) // version
      koly.writeUInt32BE(512, 8) // headerSize
      koly.writeUInt32BE(1, 12) // flags = flattened
      koly.writeBigUInt64BE(0n, 16) // runningDataForkOffset
      koly.writeBigUInt64BE(0n, 24) // dataForkOffset
      koly.writeBigUInt64BE(dataForkLen, 32) // dataForkLength
      koly.writeBigUInt64BE(0n, 40) // rsrcForkOffset
      koly.writeBigUInt64BE(0n, 48) // rsrcForkLength
      koly.writeUInt32BE(1, 56) // segmentNumber
      koly.writeUInt32BE(1, 60) // segmentCount
      koly.writeUInt32BE(0x42415245, 64) // segmentID ("BARE")
      koly.writeUInt32BE(2, 80) // dataForkChecksum type = CRC32
      koly.writeUInt32BE(32, 84) // dataForkChecksum size = 32 bits
      koly.writeUInt32BE(dfCrc, 88) // compressed data fork CRC32
      koly.writeBigUInt64BE(dataForkLen, 216) // xmlOffset
      koly.writeBigUInt64BE(BigInt(xmlBuf.length), 224) // xmlLength
      koly.writeUInt32BE(2, 352) // mainChecksum type = CRC32
      koly.writeUInt32BE(32, 356) // mainChecksum size = 32 bits
      koly.writeUInt32BE(masterCrc, 360) // master CRC32
      koly.writeUInt32BE(1, 488) // imageVariant
      koly.writeBigUInt64BE(BigInt(totalSectors), 492) // sectorCount

      writeSync(outFd, xmlBuf)
      writeSync(outFd, koly)
    } finally {
      closeSync(outFd)
    }

    rmSync(outDmg, { force: true })
    execFileSync('/bin/mv', [tmpOut, outDmg])

    // APFS copy-on-write clone of the new DMG for the next release's block cache (~2 ms, 0 extra space)
    rmSync(LAST_DMG, { force: true })
    try {
      execFileSync('/bin/cp', ['-c', outDmg, LAST_DMG], { stdio: 'pipe' })
    } catch {
      copyFileSync(outDmg, LAST_DMG)
    }
    writeFileSync(
      LAST_INDEX,
      JSON.stringify({ chunkBytes: CHUNK_BYTES, zlibLevel: ZLIB_LEVEL, blocks: nextIndexBlocks })
    )

    // Prune older barebone-*.dmg artifacts in dist/ so repeated releases don't fill the SSD.
    const distDir = dirname(outDmg)
    const keepName = `barebone-${readVersion()}.dmg`
    for (const file of readdirSync(distDir)) {
      if (file.startsWith('barebone-') && file.endsWith('.dmg') && file !== keepName) {
        rmSync(join(distDir, file), { force: true })
      }
    }

    return {
      totalChunks: numChunks,
      zeroCount,
      hitCount,
      missCount: misses.length
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()))
  }
}

async function main() {
  const t0 = performance.now()
  if (process.platform !== 'darwin') {
    throw new Error('build-dmg.mjs only runs on macOS')
  }
  if (!existsSync(APP_SRC)) {
    throw new Error(`Missing signed app: ${APP_SRC} — run scripts/package-mac.mjs first`)
  }

  const version = readVersion()
  const outDmg = join(ROOT, 'dist', `barebone-${version}.dmg`)
  const packState = readJsonOrNull(PACK_STATE)
  const baseHash = packState?.baseHash || 'unknown'
  const tplMeta = readJsonOrNull(TEMPLATE_META)

  const canIncremental =
    !FORCE_FULL &&
    existsSync(TEMPLATE_BASE) &&
    tplMeta?.baseHash === baseHash &&
    baseHash !== 'unknown'

  let mode = 'incremental'
  let baseVersion = tplMeta?.version
  if (!canIncremental) {
    mode = 'fresh-template'
    createTemplateBase(baseHash, version)
    baseVersion = version
  }

  let rawPath = ''
  try {
    try {
      rawPath = prepareWorkingRaw(version, baseVersion)
    } catch {
      mode = 'rebuilt-template'
      createTemplateBase(baseHash, version)
      rawPath = prepareWorkingRaw(version, version)
    }

    const stats = await buildUdzoDmg(rawPath, outDmg)
    const sizeMb = (statSync(outDmg).size / 1048576).toFixed(1)
    const dt = ((performance.now() - t0) / 1000).toFixed(2)
    console.log(
      `Built ${outDmg} (${sizeMb} MB, ${mode}, cache ${stats.hitCount}/${stats.hitCount + stats.missCount} blocks, ${stats.zeroCount} zero) in ${dt}s`
    )
  } finally {
    rmSync(TEMPLATE_WORK, { force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
