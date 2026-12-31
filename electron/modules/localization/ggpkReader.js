import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createHash } from 'node:crypto'

const TAG_GGPK = 0x4b504747 // "GGPK"
const TAG_PDIR = 0x52494450 // "PDIR"
const TAG_FILE = 0x454c4946 // "FILE"
const SUPPORTED_GGPK_VERSION = 3
const MAX_INDEX_BYTES = 512 * 1024 * 1024
const MAX_DIR_ENTRIES = 500_000
const MAX_NAME_CHARS = 1024

export function murmurHash2Utf16Lower(name) {
  const buf = Buffer.from(String(name).toLowerCase(), 'utf16le')
  const m = 0x5bd1e995
  let h = (0 ^ buf.length) >>> 0
  let i = 0
  while (i + 4 <= buf.length) {
    let k = buf.readUInt32LE(i)
    k = Math.imul(k, m) >>> 0
    k = (k ^ (k >>> 24)) >>> 0
    k = Math.imul(k, m) >>> 0
    h = (Math.imul(h, m) ^ k) >>> 0
    i += 4
  }
  const rem = buf.length - i
  if (rem > 0) {
    let tail = 0
    for (let b = 0; b < rem; b++) tail |= buf[i + b] << (b * 8)
    h = Math.imul((h ^ tail) >>> 0, m) >>> 0
  }
  h = (h ^ (h >>> 13)) >>> 0
  h = Math.imul(h, m) >>> 0
  h = (h ^ (h >>> 15)) >>> 0
  return h
}

const BUNDLES2_NAME_HASH = murmurHash2Utf16Lower('Bundles2')
const INDEX_NAME_HASH = murmurHash2Utf16Lower('_.index.bin')
const POEHELPER_NAME_HASH = murmurHash2Utf16Lower('PoEHelper')

function readExact(fd, length, position) {
  const buffer = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const read = fs.readSync(fd, buffer, total, length - total, position + total)
    if (read <= 0) throw new Error('GGPK 文件截断')
    total += read
  }
  return buffer
}

async function readExactAsync(fh, length, position) {
  const buffer = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const { bytesRead } = await fh.read(buffer, total, length - total, position + total)
    if (bytesRead <= 0) throw new Error('GGPK 文件截断')
    total += bytesRead
  }
  return buffer
}

function readSafeInt64(buf, offset) {
  const value = buf.readBigInt64LE(offset)
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('GGPK 偏移量超出安全范围')
  }
  return Number(value)
}

function readDirectory(fd, offset, fileSize) {
  if (offset < 28 || offset + 48 > fileSize) throw new Error('GGPK 目录偏移越界')
  const head = readExact(fd, 48, offset)
  const length = head.readUInt32LE(0)
  const tag = head.readInt32LE(4)
  const nameLength = head.readInt32LE(8)
  const entryCount = head.readInt32LE(12)
  if (tag !== TAG_PDIR) throw new Error('GGPK 记录不是 PDIR')
  if (nameLength < 1 || nameLength > MAX_NAME_CHARS + 1) throw new Error('GGPK 目录名长度无效')
  if (entryCount < 0 || entryCount > MAX_DIR_ENTRIES) throw new Error('GGPK 目录项数量无效')
  const expectedLength = 48 + nameLength * 2 + entryCount * 12
  if (length !== expectedLength || offset + expectedLength > fileSize) throw new Error('GGPK 目录长度无效')
  const nameBuf = readExact(fd, nameLength * 2, offset + 48)
  if (nameBuf.readUInt16LE((nameLength - 1) * 2) !== 0) throw new Error('GGPK 目录名缺少终止符')
  const name = nameBuf.subarray(0, (nameLength - 1) * 2).toString('utf16le')
  const entriesOffset = offset + 48 + nameLength * 2
  const entriesBuf = entryCount > 0 ? readExact(fd, entryCount * 12, entriesOffset) : Buffer.alloc(0)
  const entries = new Array(entryCount)
  for (let i = 0; i < entryCount; i++) {
    const nameHash = entriesBuf.readUInt32LE(i * 12)
    const childOffset = readSafeInt64(entriesBuf, i * 12 + 4)
    if (i > 0 && nameHash <= entries[i - 1].nameHash) throw new Error('GGPK 目录项未有序排列')
    if (childOffset < 28 || childOffset >= fileSize) throw new Error('GGPK 子项偏移越界')
    entries[i] = { nameHash, offset: childOffset }
  }
  return { offset, length, name, entriesOffset, entries }
}

function findEntry(directory, nameHash) {
  let lo = 0
  let hi = directory.entries.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const candidate = directory.entries[mid].nameHash
    if (candidate === nameHash) return directory.entries[mid]
    if (candidate < nameHash) lo = mid + 1
    else hi = mid - 1
  }
  return null
}

function readFileHeader(fd, offset, fileSize) {
  if (offset < 28 || offset + 44 > fileSize) throw new Error('GGPK 文件偏移越界')
  const head = readExact(fd, 44, offset)
  const length = head.readUInt32LE(0)
  const tag = head.readInt32LE(4)
  const nameLength = head.readInt32LE(8)
  if (tag !== TAG_FILE) throw new Error('GGPK 记录不是 FILE')
  if (nameLength < 1 || nameLength > MAX_NAME_CHARS + 1) throw new Error('GGPK 文件名长度无效')
  const headerSize = 44 + nameLength * 2
  if (length < headerSize || offset + length > fileSize) throw new Error('GGPK 文件长度越界')
  const headerHash = head.subarray(12, 44).toString('hex')
  const nameBuf = readExact(fd, nameLength * 2, offset + 44)
  if (nameBuf.readUInt16LE((nameLength - 1) * 2) !== 0) throw new Error('GGPK 文件名缺少终止符')
  const name = nameBuf.subarray(0, (nameLength - 1) * 2).toString('utf16le')
  const dataLength = length - headerSize
  if (dataLength < 0 || dataLength > MAX_INDEX_BYTES) throw new Error('GGPK 索引文件大小超出限制')
  return { offset, length, name, headerHash, dataOffset: offset + headerSize, dataLength }
}

export function locateGgpkIndexFromFd(fd) {
  const stat = fs.fstatSync(fd)
  const fileSize = stat.size
  if (fileSize < 28) throw new Error('GGPK 文件过小')
  const header = readExact(fd, 28, 0)
  const length = header.readUInt32LE(0)
  const tag = header.readInt32LE(4)
  const version = header.readUInt32LE(8)
  const rootOffset = readSafeInt64(header, 12)
  if (tag !== TAG_GGPK || length !== 28) throw new Error('GGPK 文件头无效')
  if (version !== SUPPORTED_GGPK_VERSION) throw new Error(`不支持的 GGPK 版本: ${version}`)
  const root = readDirectory(fd, rootOffset, fileSize)
  const bundles2Entry = findEntry(root, BUNDLES2_NAME_HASH)
  if (!bundles2Entry) throw new Error('GGPK 缺少 Bundles2 目录')
  const bundles2 = readDirectory(fd, bundles2Entry.offset, fileSize)
  if (bundles2.name.toLowerCase() !== 'bundles2') throw new Error('GGPK Bundles2 目录名不匹配')
  const indexEntry = findEntry(bundles2, INDEX_NAME_HASH)
  if (!indexEntry) throw new Error('GGPK 缺少 Bundles2/_.index.bin')
  const indexFile = readFileHeader(fd, indexEntry.offset, fileSize)
  if (indexFile.name.toLowerCase() !== '_.index.bin') throw new Error('GGPK _.index.bin 文件名不匹配')
  const hasPoeHelperDir = Boolean(findEntry(bundles2, POEHELPER_NAME_HASH))
  return {
    fileSize,
    version,
    rootOffset,
    bundles2Offset: bundles2.offset,
    indexRecordOffset: indexFile.offset,
    indexDataOffset: indexFile.dataOffset,
    indexDataLength: indexFile.dataLength,
    indexHeaderHash: indexFile.headerHash,
    hasPoeHelperDir
  }
}

export function hashGgpkIndex(ggpkPath) {
  const fd = fs.openSync(ggpkPath, 'r')
  try {
    const location = locateGgpkIndexFromFd(fd)
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let remaining = location.indexDataLength
    let position = location.indexDataOffset
    while (remaining > 0) {
      const toRead = Math.min(chunk.length, remaining)
      const read = fs.readSync(fd, chunk, 0, toRead, position)
      if (read <= 0) throw new Error('读取 GGPK 索引数据时遇到意外截断')
      hash.update(chunk.subarray(0, read))
      position += read
      remaining -= read
    }
    const indexHash = hash.digest('hex')
    if (indexHash !== location.indexHeaderHash) {
      throw new Error('GGPK 内 _.index.bin 哈希校验失败')
    }
    return { indexHash, location }
  } finally {
    fs.closeSync(fd)
  }
}

async function readDirectoryAsync(fh, offset, fileSize) {
  if (offset < 28 || offset + 48 > fileSize) throw new Error('GGPK 目录偏移越界')
  const head = await readExactAsync(fh, 48, offset)
  const length = head.readUInt32LE(0)
  const tag = head.readInt32LE(4)
  const nameLength = head.readInt32LE(8)
  const entryCount = head.readInt32LE(12)
  if (tag !== TAG_PDIR) throw new Error('GGPK 记录不是 PDIR')
  if (nameLength < 1 || nameLength > MAX_NAME_CHARS + 1) throw new Error('GGPK 目录名长度无效')
  if (entryCount < 0 || entryCount > MAX_DIR_ENTRIES) throw new Error('GGPK 目录项数量无效')
  const expectedLength = 48 + nameLength * 2 + entryCount * 12
  if (length !== expectedLength || offset + expectedLength > fileSize) throw new Error('GGPK 目录长度无效')
  const nameBuf = await readExactAsync(fh, nameLength * 2, offset + 48)
  if (nameBuf.readUInt16LE((nameLength - 1) * 2) !== 0) throw new Error('GGPK 目录名缺少终止符')
  const name = nameBuf.subarray(0, (nameLength - 1) * 2).toString('utf16le')
  const entriesOffset = offset + 48 + nameLength * 2
  const entriesBuf = entryCount > 0 ? await readExactAsync(fh, entryCount * 12, entriesOffset) : Buffer.alloc(0)
  const entries = new Array(entryCount)
  for (let i = 0; i < entryCount; i++) {
    const nameHash = entriesBuf.readUInt32LE(i * 12)
    const childOffset = readSafeInt64(entriesBuf, i * 12 + 4)
    if (i > 0 && nameHash <= entries[i - 1].nameHash) throw new Error('GGPK 目录项未有序排列')
    if (childOffset < 28 || childOffset >= fileSize) throw new Error('GGPK 子项偏移越界')
    entries[i] = { nameHash, offset: childOffset }
  }
  return { offset, length, name, entriesOffset, entries }
}

async function readFileHeaderAsync(fh, offset, fileSize) {
  if (offset < 28 || offset + 44 > fileSize) throw new Error('GGPK 文件偏移越界')
  const head = await readExactAsync(fh, 44, offset)
  const length = head.readUInt32LE(0)
  const tag = head.readInt32LE(4)
  const nameLength = head.readInt32LE(8)
  if (tag !== TAG_FILE) throw new Error('GGPK 记录不是 FILE')
  if (nameLength < 1 || nameLength > MAX_NAME_CHARS + 1) throw new Error('GGPK 文件名长度无效')
  const headerSize = 44 + nameLength * 2
  if (length < headerSize || offset + length > fileSize) throw new Error('GGPK 文件长度越界')
  const headerHash = head.subarray(12, 44).toString('hex')
  const nameBuf = await readExactAsync(fh, nameLength * 2, offset + 44)
  if (nameBuf.readUInt16LE((nameLength - 1) * 2) !== 0) throw new Error('GGPK 文件名缺少终止符')
  const name = nameBuf.subarray(0, (nameLength - 1) * 2).toString('utf16le')
  const dataLength = length - headerSize
  if (dataLength < 0 || dataLength > MAX_INDEX_BYTES) throw new Error('GGPK 索引文件大小超出限制')
  return { offset, length, name, headerHash, dataOffset: offset + headerSize, dataLength }
}

export async function locateGgpkIndexFromHandle(fh) {
  const stat = await fh.stat()
  const fileSize = stat.size
  if (fileSize < 28) throw new Error('GGPK 文件过小')
  const header = await readExactAsync(fh, 28, 0)
  const length = header.readUInt32LE(0)
  const tag = header.readInt32LE(4)
  const version = header.readUInt32LE(8)
  const rootOffset = readSafeInt64(header, 12)
  if (tag !== TAG_GGPK || length !== 28) throw new Error('GGPK 文件头无效')
  if (version !== SUPPORTED_GGPK_VERSION) throw new Error(`不支持的 GGPK 版本: ${version}`)
  const root = await readDirectoryAsync(fh, rootOffset, fileSize)
  const bundles2Entry = findEntry(root, BUNDLES2_NAME_HASH)
  if (!bundles2Entry) throw new Error('GGPK 缺少 Bundles2 目录')
  const bundles2 = await readDirectoryAsync(fh, bundles2Entry.offset, fileSize)
  if (bundles2.name.toLowerCase() !== 'bundles2') throw new Error('GGPK Bundles2 目录名不匹配')
  const indexEntry = findEntry(bundles2, INDEX_NAME_HASH)
  if (!indexEntry) throw new Error('GGPK 缺少 Bundles2/_.index.bin')
  const indexFile = await readFileHeaderAsync(fh, indexEntry.offset, fileSize)
  if (indexFile.name.toLowerCase() !== '_.index.bin') throw new Error('GGPK _.index.bin 文件名不匹配')
  const hasPoeHelperDir = Boolean(findEntry(bundles2, POEHELPER_NAME_HASH))
  return {
    fileSize,
    version,
    rootOffset,
    bundles2Offset: bundles2.offset,
    indexRecordOffset: indexFile.offset,
    indexDataOffset: indexFile.dataOffset,
    indexDataLength: indexFile.dataLength,
    indexHeaderHash: indexFile.headerHash,
    hasPoeHelperDir
  }
}

export async function hashGgpkIndexAsync(ggpkPath) {
  const fh = await fsp.open(ggpkPath, 'r')
  try {
    const location = await locateGgpkIndexFromHandle(fh)
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let remaining = location.indexDataLength
    let position = location.indexDataOffset
    while (remaining > 0) {
      const toRead = Math.min(chunk.length, remaining)
      const { bytesRead } = await fh.read(chunk, 0, toRead, position)
      if (bytesRead <= 0) throw new Error('读取 GGPK 索引数据时遇到意外截断')
      hash.update(chunk.subarray(0, bytesRead))
      position += bytesRead
      remaining -= bytesRead
    }
    const indexHash = hash.digest('hex')
    if (indexHash !== location.indexHeaderHash) {
      throw new Error('GGPK 内 _.index.bin 哈希校验失败')
    }
    return { indexHash, location }
  } finally {
    await fh.close()
  }
}
