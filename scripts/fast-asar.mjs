#!/usr/bin/env node
/**
 * Incremental ASAR builder for Barebone.
 * Caches the packed node_modules payload slab and its precomputed SHA-256 integrity tree
 * so rebuilding app.asar on code/UI changes only reads and hashes out/ (~8 MB) in ~80 ms.
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  closeSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'

const require = createRequire(import.meta.url)
const { Pickle } = require('@electron/asar/lib/pickle.js')
const { readArchiveHeaderSync } = require('@electron/asar/lib/disk.js')

const BLOCK_SIZE = 4 * 1024 * 1024
const EMPTY_SHA256 = createHash('sha256').update(Buffer.alloc(0)).digest('hex')

/** Compute @electron/asar-compatible 4MB-block SHA-256 integrity metadata for a buffer. */
export function computeBufferIntegrity(buf) {
  if (buf.length === 0) {
    return {
      algorithm: 'SHA256',
      hash: EMPTY_SHA256,
      blockSize: BLOCK_SIZE,
      blocks: [EMPTY_SHA256]
    }
  }
  const blocks = []
  for (let offset = 0; offset < buf.length; offset += BLOCK_SIZE) {
    const slice = buf.subarray(offset, Math.min(offset + BLOCK_SIZE, buf.length))
    blocks.push(createHash('sha256').update(slice).digest('hex'))
  }
  const hash = blocks.length === 1 ? blocks[0] : createHash('sha256').update(buf).digest('hex')
  return {
    algorithm: 'SHA256',
    hash,
    blockSize: BLOCK_SIZE,
    blocks
  }
}

/**
 * Extract the node_modules subtree + contiguous raw byte slab from an electron-builder app.asar
 * so subsequent builds never re-stat, re-read, or re-hash node_modules.
 */
export function extractNodeModulesCache(asarPath, cacheDir) {
  const { header, headerSize } = readArchiveHeaderSync(asarPath)
  const nmNode = header.files?.node_modules
  if (!nmNode) {
    throw new Error(`No node_modules entry found in ${asarPath}`)
  }

  mkdirSync(cacheDir, { recursive: true })
  const slabPath = join(cacheDir, 'node_modules.slab')
  const treePath = join(cacheDir, 'node_modules.tree.json')
  const dataStart = 8 + headerSize

  const srcFd = openSync(asarPath, 'r')
  const dstChunks = []
  let slabOffset = 0

  try {
    const cloneAndPack = (node) => {
      if (node.files) {
        const files = {}
        for (const [k, v] of Object.entries(node.files)) {
          files[k] = cloneAndPack(v)
        }
        return node.unpacked ? { files, unpacked: true } : { files }
      }
      if (node.link !== undefined || node.unpacked) {
        return structuredClone(node)
      }
      const size = node.size ?? 0
      const oldOffset = Number(node.offset)
      const buf = Buffer.allocUnsafe(size)
      if (size > 0) {
        const bytesRead = readSync(srcFd, buf, 0, size, dataStart + oldOffset)
        if (bytesRead !== size) {
          throw new Error(`Short read from ${asarPath} at offset ${oldOffset}`)
        }
        dstChunks.push(buf)
      }
      const copy = { ...node, offset: String(slabOffset) }
      slabOffset += size
      return copy
    }

    const clonedTree = cloneAndPack(nmNode)
    writeFileSync(slabPath, Buffer.concat(dstChunks, slabOffset))
    writeFileSync(treePath, JSON.stringify({ tree: clonedTree, slabSize: slabOffset }))
    return { slabSize: slabOffset }
  } finally {
    closeSync(srcFd)
  }
}

/** Build the slim production package.json matching what electron-builder packs into app.asar. */
function buildSlimPackageJson(rootDir) {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
  const slim = {}
  const keepKeys = [
    'name',
    'version',
    'description',
    'main',
    'author',
    'homepage',
    'productName',
    'type',
    'repository',
    'license',
    'dependencies'
  ]
  for (const key of keepKeys) {
    if (pkg[key] !== undefined) slim[key] = pkg[key]
  }
  return Buffer.from(JSON.stringify(slim, null, 2))
}

/**
 * Assemble a new app.asar using the cached node_modules slab + fresh out/, resources/, and metadata.
 * Returns { headerHash, asarSize }.
 */
export async function assembleFastAsar({
  rootDir,
  outAsarPath,
  unpackedDir,
  cacheDir,
  platform = process.platform
}) {
  const slabPath = join(cacheDir, 'node_modules.slab')
  const treePath = join(cacheDir, 'node_modules.tree.json')
  if (!existsSync(slabPath) || !existsSync(treePath)) {
    throw new Error(`Missing node_modules ASAR cache in ${cacheDir}`)
  }

  const { tree: nmTree, slabSize } = JSON.parse(readFileSync(treePath, 'utf8'))
  const rootFiles = {
    node_modules: nmTree
  }

  const freshBuffers = []
  let offset = slabSize

  const addPackedBuffer = (buf, executable = false) => {
    const entry = {
      size: buf.length,
      offset: String(offset),
      integrity: computeBufferIntegrity(buf)
    }
    if (executable) entry.executable = true
    if (buf.length > 0) freshBuffers.push(buf)
    offset += buf.length
    return entry
  }

  const addPackedFile = (absPath) => {
    const st = statSync(absPath)
    const buf = readFileSync(absPath)
    const executable = (st.mode & 0o111) !== 0
    return addPackedBuffer(buf, executable)
  }

  // Top-level metadata files
  for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    const abs = join(rootDir, name)
    if (existsSync(abs)) {
      rootFiles[name] = addPackedFile(abs)
    }
  }

  // Slim production package.json
  rootFiles['package.json'] = addPackedBuffer(buildSlimPackageJson(rootDir), false)

  // Pack out/ (keeping out/main/mac-input.node unpacked on macOS)
  const outRoot = join(rootDir, 'out')
  const buildOutNode = (dir) => {
    const files = {}
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const abs = join(dir, entry.name)
      const rel = relative(rootDir, abs).split(sep).join('/')
      if (entry.isDirectory()) {
        files[entry.name] = buildOutNode(abs)
      } else if (platform === 'darwin' && rel === 'out/main/mac-input.node') {
        // Use the actual unpacked binary on disk (already signed or freshly signed before assembly)
        // so the ASAR metadata matches the unpacked file exactly.
        const unpackedAbs = join(unpackedDir, rel)
        const buf = readFileSync(existsSync(unpackedAbs) ? unpackedAbs : abs)
        files[entry.name] = {
          size: buf.length,
          unpacked: true,
          integrity: computeBufferIntegrity(buf)
        }
      } else {
        files[entry.name] = addPackedFile(abs)
      }
    }
    return { files }
  }
  rootFiles.out = buildOutNode(outRoot)

  // Sync unpacked resources/ (13 tiny files, ~112 KB)
  const resourcesSrc = join(rootDir, 'resources')
  const resourcesDst = join(unpackedDir, 'resources')
  rmSync(resourcesDst, { recursive: true, force: true })
  mkdirSync(resourcesDst, { recursive: true })

  const buildResourcesNode = (dir) => {
    const files = {}
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const abs = join(dir, entry.name)
      const relFromResources = relative(resourcesSrc, abs)
      const dst = join(resourcesDst, relFromResources)
      if (entry.isDirectory()) {
        mkdirSync(dst, { recursive: true })
        files[entry.name] = buildResourcesNode(abs)
      } else {
        mkdirSync(dirname(dst), { recursive: true })
        copyFileSync(abs, dst)
        const buf = readFileSync(abs)
        files[entry.name] = {
          size: buf.length,
          unpacked: true,
          integrity: computeBufferIntegrity(buf)
        }
      }
    }
    return { files, unpacked: true }
  }
  if (existsSync(resourcesSrc)) {
    rootFiles.resources = buildResourcesNode(resourcesSrc)
  }

  // Encode ASAR header using Chromium Pickle (byte-identical to @electron/asar)
  const headerString = JSON.stringify({ files: rootFiles })
  const headerHash = createHash('sha256').update(headerString).digest('hex')

  const headerPickle = Pickle.createEmpty()
  headerPickle.writeString(headerString)
  const headerBuf = headerPickle.toBuffer()

  const sizePickle = Pickle.createEmpty()
  sizePickle.writeUInt32(headerBuf.length)
  const sizeBuf = sizePickle.toBuffer()

  // Write header + cached node_modules slab + fresh buffers in one sequential pass
  await new Promise((resolvePromise, rejectPromise) => {
    const out = createWriteStream(outAsarPath)
    out.on('error', rejectPromise)
    out.on('finish', resolvePromise)

    out.write(sizeBuf)
    out.write(headerBuf)

    const slabStream = createReadStream(slabPath, { highWaterMark: 4 * 1024 * 1024 })
    slabStream.on('error', rejectPromise)
    slabStream.on('end', () => {
      for (const buf of freshBuffers) {
        out.write(buf)
      }
      out.end()
    })
    slabStream.pipe(out, { end: false })
  })

  return {
    headerHash,
    asarSize: sizeBuf.length + headerBuf.length + offset
  }
}
