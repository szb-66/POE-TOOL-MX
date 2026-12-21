import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { murmurHash2Utf16Lower } from '../../electron/modules/localization/ggpkReader.js'

const TAG_GGPK = 0x4b504747 // "GGPK"
const TAG_PDIR = 0x52494450 // "PDIR"
const TAG_FILE = 0x454c4946 // "FILE"
const TAG_FREE = 0x45455246 // "FREE"

function writeUtf16Null(name) {
  return Buffer.concat([Buffer.from(String(name), 'utf16le'), Buffer.from([0, 0])])
}

function buildFileRecord(name, data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const nameBuf = writeUtf16Null(name)
  const hash = createHash('sha256').update(payload).digest()
  const length = 44 + nameBuf.length + payload.length
  const head = Buffer.alloc(44)
  head.writeUInt32LE(length, 0)
  head.writeInt32LE(TAG_FILE, 4)
  head.writeInt32LE(name.length + 1, 8)
  hash.copy(head, 12)
  return { record: Buffer.concat([head, nameBuf, payload]), hash }
}

function buildDirRecord(name, entries, overrideHash = null) {
  const sorted = [...entries].sort((a, b) => a.nameHash - b.nameHash)
  const hash = overrideHash
    ? Buffer.from(overrideHash)
    : createHash('sha256').update(Buffer.concat(sorted.map(entry => entry.hash))).digest()
  const nameBuf = writeUtf16Null(name)
  const entryBuf = Buffer.alloc(sorted.length * 12)
  for (let i = 0; i < sorted.length; i++) {
    entryBuf.writeUInt32LE(sorted[i].nameHash, i * 12)
    entryBuf.writeBigInt64LE(BigInt(sorted[i].offset), i * 12 + 4)
  }
  const length = 48 + nameBuf.length + entryBuf.length
  const head = Buffer.alloc(48)
  head.writeUInt32LE(length, 0)
  head.writeInt32LE(TAG_PDIR, 4)
  head.writeInt32LE(name.length + 1, 8)
  head.writeInt32LE(sorted.length, 12)
  hash.copy(head, 16)
  return { record: Buffer.concat([head, nameBuf, entryBuf]), hash }
}

/**
 * Reusable synthetic GGPK v3 generator matching real Content.ggpk structure
 * (28-byte header, FREE chain, gateway_list.txt, Bundles2/ggdh, Bundles2/_.index.bin, and bundles).
 */
export function buildSyntheticGgpk({
  indexBytes = Buffer.from('synthetic-index-payload'),
  bundles = [],
  version = 3,
  includeGgdh = true
} = {}) {
  const chunks = []
  let cursor = 0
  const append = buf => {
    const offset = cursor
    chunks.push(buf)
    cursor += buf.length
    return offset
  }

  const headerPlaceholder = Buffer.alloc(28)
  append(headerPlaceholder)

  const firstFreeBuf = Buffer.alloc(50)
  firstFreeBuf.writeUInt32LE(firstFreeBuf.length, 0)
  firstFreeBuf.writeInt32LE(TAG_FREE, 4)
  const firstFreeOffset = append(firstFreeBuf)

  const gateway = buildFileRecord('gateway_list.txt', Buffer.from('Singapore\n', 'utf8'))
  const gatewayOffset = append(gateway.record)

  const bundles2Entries = []
  const indexFile = buildFileRecord('_.index.bin', indexBytes)
  const indexOffset = append(indexFile.record)
  bundles2Entries.push({ nameHash: murmurHash2Utf16Lower('_.index.bin'), offset: indexOffset, hash: indexFile.hash })

  if (includeGgdh) {
    const ggdh = buildFileRecord('ggdh', Buffer.alloc(32))
    const ggdhOffset = append(ggdh.record)
    bundles2Entries.push({ nameHash: murmurHash2Utf16Lower('ggdh'), offset: ggdhOffset, hash: ggdh.hash })
  }

  for (const item of bundles) {
    const file = buildFileRecord(item.name, item.bytes)
    const offset = append(file.record)
    bundles2Entries.push({ nameHash: murmurHash2Utf16Lower(item.name), offset, hash: file.hash })
  }

  const bundles2Dir = buildDirRecord('Bundles2', bundles2Entries)
  const bundles2Offset = append(bundles2Dir.record)

  const rootDir = buildDirRecord('', [
    { nameHash: murmurHash2Utf16Lower('gateway_list.txt'), offset: gatewayOffset, hash: gateway.hash },
    { nameHash: murmurHash2Utf16Lower('Bundles2'), offset: bundles2Offset, hash: bundles2Dir.hash }
  ])
  const rootOffset = append(rootDir.record)

  const tailFreeBuf = Buffer.alloc(64)
  tailFreeBuf.writeUInt32LE(tailFreeBuf.length, 0)
  tailFreeBuf.writeInt32LE(TAG_FREE, 4)
  tailFreeBuf.writeBigInt64LE(0n, 8)
  const tailFreeOffset = append(tailFreeBuf)

  firstFreeBuf.writeBigInt64LE(BigInt(tailFreeOffset), 8)
  headerPlaceholder.writeUInt32LE(28, 0)
  headerPlaceholder.writeInt32LE(TAG_GGPK, 4)
  headerPlaceholder.writeUInt32LE(version, 8)
  headerPlaceholder.writeBigInt64LE(BigInt(rootOffset), 12)
  headerPlaceholder.writeBigInt64LE(BigInt(firstFreeOffset), 20)

  return {
    buffer: Buffer.concat(chunks),
    rootOffset,
    bundles2Offset,
    indexOffset,
    indexHash: indexFile.hash.toString('hex')
  }
}

export function createStandaloneGameFixture(gameDirectory, {
  indexBytes = Buffer.from('synthetic-index-payload'),
  bundles = [],
  logText = '2026/12/20 15:12:34 [INFO Client 1] [HTTP2] User agent: PoE release/tags/3.30.0f Windows x64\n'
} = {}) {
  fs.mkdirSync(path.join(gameDirectory, 'logs'), { recursive: true })
  const ggpk = buildSyntheticGgpk({ indexBytes, bundles })
  const ggpkPath = path.join(gameDirectory, 'Content.ggpk')
  const executablePath = path.join(gameDirectory, 'PathOfExile.exe')
  fs.writeFileSync(ggpkPath, ggpk.buffer)
  fs.writeFileSync(executablePath, 'standalone-exe')
  fs.writeFileSync(path.join(gameDirectory, 'PathOfExile_x64.exe'), 'standalone-x64-stub')
  fs.writeFileSync(path.join(gameDirectory, 'Client.exe'), 'standalone-launcher-stub')
  fs.writeFileSync(path.join(gameDirectory, 'PackCheck.exe'), 'packcheck-stub')
  if (logText != null) {
    fs.writeFileSync(path.join(gameDirectory, 'logs', 'LatestClient.txt'), logText, 'utf8')
  }
  return { gameDirectory, ggpkPath, executablePath, ...ggpk }
}
