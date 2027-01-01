import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { sha256Hex } from '../../../shared/pureSha256.js'
import { visibleText } from './text.js'
import { toSimplifiedChinese } from './opencc.js'
import { readConfigLanguage } from './configLanguage.js'
import { hashGgpkIndex, hashGgpkIndexAsync } from './ggpkReader.js'
import { writeJsonAtomic, writeJsonAtomicAsync } from './downloader.js'

export const CLIENT_DICTIONARY_ALIGNER_VERSION = 2
export const CLIENT_OVERLAY_SCHEMA_VERSION = 1
export const MAX_RAW_CLIENT_TEXT_LENGTH = 4096
export const MAX_VISIBLE_CLIENT_TEXT_LENGTH = 2048
const MAX_CACHE_FILE_BYTES = 32 * 1024 * 1024
const MAX_CACHED_OVERLAY_FILES = 4
const DEFAULT_EXTRACT_TIMEOUT_MS = 60_000
const MASS_DUPLICATE_THRESHOLD = 4

const CJK_RE = /[\u3400-\u9fff]/u
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/u
const PLACEHOLDER_RE = /\{(\d*)(?::([^}]+))?\}|#/g
const DISPLAY_LINK_RE = /\[([^\]|]+)\|([^\]]*)\]/g
const SIMPLE_LINK_RE = /\[([^\]]+)\]/g
const DOUBLE_RICH_TAG_RE = /<[^<>]+>\{\{([^{}]*)\}\}/g
const SINGLE_RICH_TAG_RE = /<[^<>]+>\{([^{}]*)\}/g
const DANGLING_STYLE_TAG_RE = /<\/?(?:rgba?\([^<>]*\)|size:\d+|default|normal|magic|rare|unique|augmented|corrupted|crafted|enchanted|fractured|currency|gemitem|questitem|prophecy|divination|nemesismod|talismanmod|whiteitem|unmet|value)>/gi
const DISPLAY_REMINDER_RE = /(?<!\S)reminderstring\s+[A-Za-z_][A-Za-z0-9_]*(?!\S)/g

const indexHashMemo = new Map()

function normalizeDirectoryKey(directory) {
  const raw = typeof directory === 'string' ? directory.trim() : ''
  if (!raw) return ''
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : raw
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function normalizeTableName(table) {
  return String(table || '').trim().replace(/\\/g, '/').toLowerCase()
}

function normalizeSpaces(value) {
  return String(value || '').trim().replace(/\s+/g, ' ')
}

function normalizeNumericHandlers(value) {
  return normalizeSpaces(String(value || '').replace(DISPLAY_REMINDER_RE, ''))
}

function isOrdinaryPathSafe(targetPath) {
  try {
    for (let current = path.resolve(targetPath); ; current = path.dirname(current)) {
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) return false
      if (path.dirname(current) === current) break
    }
    return true
  } catch {
    return false
  }
}

function hashFileSync(filePath) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(filePath, 'r')
  try {
    let bytesRead
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}

async function hashFileAsync(filePath) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fh = await fsp.open(filePath, 'r')
  try {
    let position = 0
    while (true) {
      const { bytesRead } = await fh.read(buffer, 0, buffer.length, position)
      if (bytesRead <= 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
    return hash.digest('hex')
  } finally {
    await fh.close()
  }
}

/**
 * 纯只读快速计算游戏客户端索引指纹（< 5ms，带 stat 内存缓存），绝不修改游戏文件。
 */
export function readClientIndexFingerprint(gameDirectory) {
  const trimmed = typeof gameDirectory === 'string' ? gameDirectory.trim() : ''
  if (!trimmed) return null
  try {
    const fullDir = path.resolve(trimmed)
    if (!fs.existsSync(fullDir) || !isOrdinaryPathSafe(fullDir)) return null

    const steamIndex = path.join(fullDir, 'Bundles2', '_.index.bin')
    const standaloneGgpk = path.join(fullDir, 'Content.ggpk')
    let targetPath = ''
    let clientType = ''

    if (fs.existsSync(steamIndex)) {
      targetPath = steamIndex
      clientType = 'steam'
    } else if (fs.existsSync(standaloneGgpk)) {
      targetPath = standaloneGgpk
      clientType = 'standalone'
    } else {
      return null
    }

    if (!isOrdinaryPathSafe(targetPath)) return null
    const info = fs.statSync(targetPath)
    if (!info.isFile()) return null

    const statKey = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    const memoKey = normalizeDirectoryKey(targetPath)
    const cached = indexHashMemo.get(memoKey)
    if (cached && cached.statKey === statKey) {
      return cached.indexHash ? { clientType, indexHash: cached.indexHash } : null
    }

    let indexHash = null
    try {
      indexHash = clientType === 'standalone'
        ? hashGgpkIndex(targetPath).indexHash
        : hashFileSync(targetPath)
    } catch {
      indexHash = null
    }

    if (indexHashMemo.size >= 32) {
      indexHashMemo.delete(indexHashMemo.keys().next().value)
    }
    indexHashMemo.set(memoKey, { statKey, indexHash })
    return indexHash ? { clientType, indexHash } : null
  } catch {
    return null
  }
}

/**
 * 异步只读计算游戏客户端索引指纹（避免在主进程事件循环中同步读取 Content.ggpk / _.index.bin）。
 */
export async function readClientIndexFingerprintAsync(gameDirectory) {
  const trimmed = typeof gameDirectory === 'string' ? gameDirectory.trim() : ''
  if (!trimmed) return null
  try {
    const fullDir = path.resolve(trimmed)
    if (!fs.existsSync(fullDir) || !isOrdinaryPathSafe(fullDir)) return null

    const steamIndex = path.join(fullDir, 'Bundles2', '_.index.bin')
    const standaloneGgpk = path.join(fullDir, 'Content.ggpk')
    let targetPath = ''
    let clientType = ''

    if (fs.existsSync(steamIndex)) {
      targetPath = steamIndex
      clientType = 'steam'
    } else if (fs.existsSync(standaloneGgpk)) {
      targetPath = standaloneGgpk
      clientType = 'standalone'
    } else {
      return null
    }

    if (!isOrdinaryPathSafe(targetPath)) return null
    const info = await fsp.stat(targetPath)
    if (!info.isFile()) return null

    const statKey = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    const memoKey = normalizeDirectoryKey(targetPath)
    const cached = indexHashMemo.get(memoKey)
    if (cached && cached.statKey === statKey) {
      return cached.indexHash ? { clientType, indexHash: cached.indexHash } : null
    }

    let indexHash = null
    try {
      indexHash = clientType === 'standalone'
        ? (await hashGgpkIndexAsync(targetPath)).indexHash
        : await hashFileAsync(targetPath)
    } catch {
      indexHash = null
    }

    if (indexHashMemo.size >= 32) {
      indexHashMemo.delete(indexHashMemo.keys().next().value)
    }
    indexHashMemo.set(memoKey, { statKey, indexHash })
    return indexHash ? { clientType, indexHash } : null
  } catch {
    return null
  }
}

function unwrapBalancedRichTags(input) {
  let text = input
  for (let pass = 0; pass < 6; pass += 1) {
    let out = ''
    let changed = false
    let i = 0
    while (i < text.length) {
      if (text[i] === '<') {
        const closeGt = text.indexOf('>', i + 1)
        if (closeGt > i + 1 && closeGt + 1 < text.length && text[closeGt + 1] === '{') {
          const tagBody = text.slice(i + 1, closeGt)
          if (!/[<>{}\r\n]/.test(tagBody)) {
            const isDouble = closeGt + 2 < text.length && text[closeGt + 2] === '{'
            const openStart = closeGt + (isDouble ? 3 : 2)
            let depth = isDouble ? 2 : 1
            let j = openStart
            while (j < text.length && depth > 0) {
              if (text[j] === '{') depth += 1
              else if (text[j] === '}') depth -= 1
              j += 1
            }
            if (depth === 0) {
              const innerEnd = j - (isDouble ? 2 : 1)
              if (innerEnd >= openStart && (!isDouble || text[j - 2] === '}')) {
                out += text.slice(openStart, innerEnd)
                i = j
                changed = true
                continue
              }
            }
          }
        }
      }
      out += text[i]
      i += 1
    }
    text = out
    if (!changed) break
  }
  return text
}

export function stripRichMarkup(raw) {
  let text = String(raw || '')
  if (!text) return ''
  // 迭代剥离嵌套富文本标签与链接，支持含占位符的 <rgb(0,255,0)>{+{0} 生命}、嵌套 <rgb(...)>{<size:24>{猎首}} 与 [Link|Display]
  for (let pass = 0; pass < 4; pass += 1) {
    let next = text
      .replace(DISPLAY_LINK_RE, '$2')
      .replace(SIMPLE_LINK_RE, '$1')
    if (next.includes('<') && next.includes('{')) {
      next = unwrapBalancedRichTags(next)
    }
    if (next === text) break
    text = next
  }
  if (text.includes('<')) {
    text = text.replace(DANGLING_STYLE_TAG_RE, '')
  }
  return text
}

/**
 * 不可信客户端文本安全清洗与边界校验。
 * 拒绝异常超长、控制字符污染、未剥离干净的恶意尖括号装饰或畸形花括号。
 */
export function sanitizeUntrustedClientText(
  rawText,
  {
    maxRawLength = MAX_RAW_CLIENT_TEXT_LENGTH,
    maxVisibleLength = MAX_VISIBLE_CLIENT_TEXT_LENGTH,
    requireValidTemplateBraces = false
  } = {}
) {
  if (typeof rawText !== 'string' || !rawText) return null
  if (rawText.length > maxRawLength) return null
  if (CONTROL_CHAR_RE.test(rawText)) return null

  const stripped = stripRichMarkup(rawText)
  const cleaned = visibleText(stripped)
  if (!cleaned || cleaned.length > maxVisibleLength) return null
  if (CONTROL_CHAR_RE.test(cleaned)) return null

  if (requireValidTemplateBraces) {
    const withoutPlaceholders = cleaned.replace(PLACEHOLDER_RE, '')
    if (withoutPlaceholders.includes('{') || withoutPlaceholders.includes('}')) return null
  }
  return cleaned
}

/**
 * 提取模板占位符签名（数量 + 排序后的参数序号多重集），确保参数数量与槽位序号完全一致。
 */
export function extractPlaceholderSignature(text) {
  const value = visibleText(stripRichMarkup(text))
  const keys = []
  let sequential = 0
  PLACEHOLDER_RE.lastIndex = 0
  let match
  while ((match = PLACEHOLDER_RE.exec(value)) !== null) {
    const indexed = match[0] !== '#' && match[1] !== '' && match[1] !== undefined
    keys.push(indexed ? Number(match[1]) : sequential++)
  }
  keys.sort((a, b) => a - b)
  return {
    count: keys.length,
    sortedKeys: keys.join(',')
  }
}

export function samePlaceholderSignature(left, right) {
  return left.count === right.count && left.sortedKeys === right.sortedKeys
}

/**
 * 基于已提取的 CJK 样本自动识别客户端实际展示文字是简体（zh-CN）还是繁体（zh-TW）。
 */
export function detectClientChineseScript(samples = [], { fallbackSlot = '' } = {}) {
  let totalCjk = 0
  let changedCjk = 0
  let sampled = 0
  for (const raw of samples) {
    if (sampled >= 200) break
    const text = typeof raw === 'string' ? raw : ''
    if (!text || !CJK_RE.test(text)) continue
    sampled += 1
    const simplified = toSimplifiedChinese(text, { from: 'tw', to: 'cn' })
    const chars = [...text]
    const simpChars = [...simplified]
    const len = Math.min(chars.length, simpChars.length)
    for (let i = 0; i < len; i += 1) {
      if (!CJK_RE.test(chars[i])) continue
      totalCjk += 1
      if (chars[i] !== simpChars[i]) changedCjk += 1
    }
  }
  if (totalCjk >= 6) {
    return (changedCjk / totalCjk) >= 0.08 ? 'zh-TW' : 'zh-CN'
  }
  if (String(fallbackSlot || '').toLowerCase() === 'traditional chinese') {
    return 'zh-TW'
  }
  return 'zh-CN'
}

export function datOverlayKey(table, id, field) {
  return `${normalizeTableName(table)}\0${String(id || '')}\0${String(field || '')}`
}

export function csdOverlayKey(csdPath, id, field) {
  return `${normalizeTableName(csdPath)}\0${String(id || '')}\0${String(field || '')}`
}

function isVerifiedReadyEntry(entry, hashCache) {
  if (!entry || typeof entry.en !== 'string' || !entry.en) return false
  if (!entry.table || !entry.id || !entry.field) return false
  if (entry.kind !== 'dat' && entry.kind !== 'stat') return false
  if (!entry.sourceHash) return true
  let digest = hashCache.get(entry.en)
  if (digest === undefined) {
    digest = sha256Hex(entry.en)
    hashCache.set(entry.en, digest)
  }
  return entry.sourceHash === digest
}

function parseVariantIndex(field) {
  const match = String(field || '').match(/^variant:(\d+)$/)
  return match ? Number(match[1]) : -1
}

/**
 * 将客户端只读提取结果与云端已验签 ready.json 按稳定 ID 与 CSD 签名联合对齐，
 * 输出轻量派生 overlay 并拒绝所有畸形/污染/占位符失配条目。
 */
export function alignClientDictionaryWithReady(extracted, readyEntries = []) {
  if (!extracted || typeof extracted !== 'object') {
    return {
      schemaVersion: CLIENT_OVERLAY_SCHEMA_VERSION,
      alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION,
      isEnglishOriginal: true,
      detectedSlot: 'English',
      detectedGameLanguage: 'en',
      englishSlotHasCjk: false,
      configLanguage: 'missing',
      indexHash: '',
      datOverlay: {},
      csdOverlay: {},
      entryCount: 0,
      skippedTables: [],
      stats: { datAligned: 0, datRejected: 0, csdAligned: 0, csdRejected: 0, massDuplicateDropped: 0 }
    }
  }

  const detectedSlot = String(extracted.detectedSlot || 'English')
  const englishSlotHasCjk = Boolean(extracted.englishSlotHasCjk)
  const configLanguage = String(extracted.configLanguage || 'missing')
  const indexHash = String(extracted.indexHash || '')
  const skippedTables = Array.isArray(extracted.skippedTables) ? extracted.skippedTables : []

  if (extracted.isEnglishOriginal === true) {
    return {
      schemaVersion: CLIENT_OVERLAY_SCHEMA_VERSION,
      alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION,
      isEnglishOriginal: true,
      detectedSlot,
      detectedGameLanguage: 'en',
      englishSlotHasCjk: false,
      configLanguage,
      indexHash,
      datOverlay: {},
      csdOverlay: {},
      entryCount: 0,
      skippedTables,
      stats: { datAligned: 0, datRejected: 0, csdAligned: 0, csdRejected: 0, massDuplicateDropped: 0 }
    }
  }

  const hashCache = new Map()
  const readyDatMap = new Map()
  const readyStatByIds = new Map()
  const readyStatByEntryId = new Map()

  for (const entry of Array.isArray(readyEntries) ? readyEntries : []) {
    if (!isVerifiedReadyEntry(entry, hashCache)) continue
    const tableLower = normalizeTableName(entry.table)
    if (entry.kind === 'dat') {
      readyDatMap.set(datOverlayKey(tableLower, entry.id, entry.field), {
        entry,
        enVisible: visibleText(entry.en),
        enPlaceholderSig: extractPlaceholderSignature(entry.en)
      })
    } else if (entry.kind === 'stat') {
      const variantIndex = parseVariantIndex(entry.field)
      const variantMeta = Array.isArray(entry.stats?.variants) && variantIndex >= 0
        ? entry.stats.variants[variantIndex]
        : null
      const enVisible = visibleText(entry.en)
      const record = {
        entry,
        variantIndex,
        enVisible,
        condition: normalizeSpaces(variantMeta?.condition || ''),
        numericHandlers: normalizeNumericHandlers(variantMeta?.handlers || ''),
        placeholderSig: extractPlaceholderSignature(entry.en)
      }
      const ids = Array.isArray(entry.stats?.ids) && entry.stats.ids.length > 0
        ? entry.stats.ids.map(String)
        : [String(entry.id)]
      const idsKey = `${tableLower}\0${ids.join('\0')}`
      if (!readyStatByIds.has(idsKey)) readyStatByIds.set(idsKey, [])
      readyStatByIds.get(idsKey).push(record)

      const entryIdKey = `${tableLower}\0${String(entry.id)}`
      if (!readyStatByEntryId.has(entryIdKey)) readyStatByEntryId.set(entryIdKey, [])
      readyStatByEntryId.get(entryIdKey).push(record)
    }
  }

  const datCandidates = []
  let datRejected = 0
  for (const item of Array.isArray(extracted.datEntries) ? extracted.datEntries : []) {
    if (!item || typeof item !== 'object') { datRejected += 1; continue }
    const key = datOverlayKey(item.table, item.id, item.field)
    const ready = readyDatMap.get(key)
    if (!ready) { datRejected += 1; continue }

    const cleaned = sanitizeUntrustedClientText(item.text, {
      requireValidTemplateBraces: ready.enPlaceholderSig.count > 0
    })
    if (!cleaned || !CJK_RE.test(cleaned) || cleaned === ready.enVisible) {
      datRejected += 1
      continue
    }
    const clientPlaceholderSig = extractPlaceholderSignature(cleaned)
    if ((ready.enPlaceholderSig.count > 0 || clientPlaceholderSig.count > 0)
      && !samePlaceholderSignature(ready.enPlaceholderSig, clientPlaceholderSig)) {
      datRejected += 1
      continue
    }
    datCandidates.push({
      key,
      table: normalizeTableName(item.table),
      en: ready.enVisible,
      text: cleaned
    })
  }

  const csdCandidates = []
  let csdRejected = 0
  for (const item of Array.isArray(extracted.csdEntries) ? extracted.csdEntries : []) {
    if (!item || typeof item !== 'object') { csdRejected += 1; continue }
    const csdPath = normalizeTableName(item.csdPath)
    const statIds = Array.isArray(item.statIds) ? item.statIds.map(String).filter(Boolean) : []
    const idsKey = statIds.length ? `${csdPath}\0${statIds.join('\0')}` : ''
    const fallbackIdKey = item.id ? `${csdPath}\0${String(item.id)}` : ''
    const group = (idsKey && readyStatByIds.get(idsKey)) || (fallbackIdKey && readyStatByEntryId.get(fallbackIdKey)) || null
    if (!group || !group.length) { csdRejected += 1; continue }

    const cleaned = sanitizeUntrustedClientText(item.text, { requireValidTemplateBraces: true })
    if (!cleaned || !CJK_RE.test(cleaned)) { csdRejected += 1; continue }

    const clientSig = extractPlaceholderSignature(cleaned)
    const clientCond = normalizeSpaces(item.condition || '')
    const clientHandlers = normalizeNumericHandlers(item.handlers || '')
    const clientVariantIndex = Number.isInteger(item.variantIndex) ? item.variantIndex : -1

    // 1. 优先按 (condition, numericHandlers, placeholders) 联合签名精确对齐
    let matched = null
    const exactMatches = group.filter(candidate =>
      candidate.condition === clientCond
      && candidate.numericHandlers === clientHandlers
      && samePlaceholderSignature(candidate.placeholderSig, clientSig)
    )
    if (exactMatches.length === 1) {
      matched = exactMatches[0]
    } else if (exactMatches.length > 1 && clientVariantIndex >= 0) {
      const byIndex = exactMatches.filter(candidate => candidate.variantIndex === clientVariantIndex)
      if (byIndex.length === 1) matched = byIndex[0]
    }

    // 2. 兜底按 variantIndex 对齐，但仍强制要求占位符数量/序号与数值 handler 完全一致
    if (!matched && clientVariantIndex >= 0) {
      const idxMatches = group.filter(candidate => candidate.variantIndex === clientVariantIndex)
      if (idxMatches.length === 1) {
        const candidate = idxMatches[0]
        const conditionCompatible = candidate.condition === clientCond || group.length === 1
        if (conditionCompatible
          && candidate.numericHandlers === clientHandlers
          && samePlaceholderSignature(candidate.placeholderSig, clientSig)) {
          matched = candidate
        }
      }
    }

    if (!matched || cleaned === matched.enVisible) {
      csdRejected += 1
      continue
    }

    csdCandidates.push({
      key: csdOverlayKey(csdPath, matched.entry.id, matched.entry.field),
      table: csdPath,
      en: matched.enVisible,
      text: cleaned
    })
  }

  // 防污染守卫：若同一张身份表中同一个异常占位译文被大面积（>=4 个不同 en）重复填充（如半成品补丁的“待翻译”），自动剔除。
  let massDuplicateDropped = 0
  const identityTableTextToEns = new Map()
  const GUARDED_IDENTITY_TABLES = new Set(['baseitemtypes', 'words', 'itemclasses'])
  for (const item of datCandidates) {
    if (!GUARDED_IDENTITY_TABLES.has(item.table)) continue
    const bucketKey = `${item.table}\0${item.text}`
    if (!identityTableTextToEns.has(bucketKey)) identityTableTextToEns.set(bucketKey, new Set())
    identityTableTextToEns.get(bucketKey).add(item.en)
  }

  const datOverlay = {}
  const scriptSamples = []
  for (const item of datCandidates) {
    if (GUARDED_IDENTITY_TABLES.has(item.table)) {
      const ens = identityTableTextToEns.get(`${item.table}\0${item.text}`)
      if (ens && ens.size >= MASS_DUPLICATE_THRESHOLD) {
        massDuplicateDropped += 1
        continue
      }
    }
    datOverlay[item.key] = item.text
    if (scriptSamples.length < 120 && (item.table === 'clientstrings' || item.table === 'baseitemtypes' || item.table === 'itemclasses')) {
      scriptSamples.push(item.text)
    }
  }

  const csdOverlay = {}
  for (const item of csdCandidates) {
    csdOverlay[item.key] = item.text
    if (scriptSamples.length < 200) scriptSamples.push(item.text)
  }

  // 若 readyEntries 为空（如尚未下载 ready.json），也从原始提取文本采样判定简繁体，解决“language=en + 英文原位覆写”的盲区
  if (scriptSamples.length === 0) {
    for (const item of Array.isArray(extracted.datEntries) ? extracted.datEntries : []) {
      if (scriptSamples.length >= 120) break
      const cleaned = sanitizeUntrustedClientText(item?.text)
      if (cleaned && CJK_RE.test(cleaned)) scriptSamples.push(cleaned)
    }
    for (const item of Array.isArray(extracted.csdEntries) ? extracted.csdEntries : []) {
      if (scriptSamples.length >= 200) break
      const cleaned = sanitizeUntrustedClientText(item?.text)
      if (cleaned && CJK_RE.test(cleaned)) scriptSamples.push(cleaned)
    }
  }

  const datAligned = Object.keys(datOverlay).length
  const csdAligned = Object.keys(csdOverlay).length
  const detectedGameLanguage = detectClientChineseScript(scriptSamples, { fallbackSlot: detectedSlot })

  return {
    schemaVersion: CLIENT_OVERLAY_SCHEMA_VERSION,
    alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION,
    isEnglishOriginal: false,
    detectedSlot,
    detectedGameLanguage,
    englishSlotHasCjk,
    configLanguage,
    indexHash,
    datOverlay,
    csdOverlay,
    entryCount: datAligned + csdAligned,
    skippedTables,
    stats: {
      datAligned,
      datRejected,
      csdAligned,
      csdRejected,
      massDuplicateDropped
    }
  }
}

/**
 * 将已对齐的客户端 overlay 以最高优先级字段 `entry.client` 无破坏叠加到 readyEntries 上。
 */
export function applyClientDictionaryOverlay(baseEntries = [], overlay = null) {
  if (!Array.isArray(baseEntries) || baseEntries.length === 0) return []
  if (!overlay || overlay.isEnglishOriginal === true) return baseEntries
  const datOverlay = overlay.datOverlay && typeof overlay.datOverlay === 'object' ? overlay.datOverlay : null
  const csdOverlay = overlay.csdOverlay && typeof overlay.csdOverlay === 'object' ? overlay.csdOverlay : null
  if (!datOverlay && !csdOverlay) return baseEntries
  if (Object.keys(datOverlay || {}).length === 0 && Object.keys(csdOverlay || {}).length === 0) {
    return baseEntries
  }

  let appliedAny = false
  const merged = new Array(baseEntries.length)
  for (let i = 0; i < baseEntries.length; i += 1) {
    const entry = baseEntries[i]
    let clientText = ''
    if (entry?.kind === 'dat' && datOverlay) {
      clientText = datOverlay[datOverlayKey(entry.table, entry.id, entry.field)] || ''
    } else if (entry?.kind === 'stat' && csdOverlay) {
      clientText = csdOverlay[csdOverlayKey(entry.table, entry.id, entry.field)] || ''
    }
    if (clientText) {
      appliedAny = true
      merged[i] = { ...entry, client: clientText }
    } else {
      merged[i] = entry
    }
  }
  return appliedAny ? merged : baseEntries
}

export function computeClientOverlayFingerprint({
  gameDirectory = '',
  indexHash = '',
  configLanguage = '',
  readyReleaseId = '',
  alignerVersion = CLIENT_DICTIONARY_ALIGNER_VERSION
} = {}) {
  const payload = [
    normalizeDirectoryKey(gameDirectory),
    String(indexHash || '').trim().toLowerCase(),
    String(configLanguage || 'missing').trim(),
    String(readyReleaseId || '').trim(),
    String(alignerVersion)
  ].join('\0')
  return createHash('sha256').update(payload).digest('hex')
}

function overlayCacheDir(storageRoot) {
  return path.join(storageRoot, 'client-overlay')
}

function overlayCacheFile(storageRoot, fingerprint) {
  return path.join(overlayCacheDir(storageRoot), `${fingerprint}.json`)
}

export function loadCachedClientOverlay({ storageRoot, fingerprint } = {}) {
  if (!storageRoot || !fingerprint || !/^[a-f0-9]{64}$/i.test(fingerprint)) return null
  try {
    const filePath = overlayCacheFile(storageRoot, fingerprint)
    if (!fs.existsSync(filePath) || !isOrdinaryPathSafe(filePath)) return null
    const info = fs.statSync(filePath)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CACHE_FILE_BYTES) return null
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.schemaVersion !== CLIENT_OVERLAY_SCHEMA_VERSION) return null
    if (parsed.alignerVersion !== CLIENT_DICTIONARY_ALIGNER_VERSION) return null
    if (parsed.fingerprint !== fingerprint) return null
    return parsed
  } catch {
    return null
  }
}

export async function loadCachedClientOverlayAsync({ storageRoot, fingerprint } = {}) {
  if (!storageRoot || !fingerprint || !/^[a-f0-9]{64}$/i.test(fingerprint)) return null
  try {
    const filePath = overlayCacheFile(storageRoot, fingerprint)
    if (!fs.existsSync(filePath) || !isOrdinaryPathSafe(filePath)) return null
    const info = await fsp.stat(filePath)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CACHE_FILE_BYTES) return null
    const parsed = JSON.parse(await fsp.readFile(filePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.schemaVersion !== CLIENT_OVERLAY_SCHEMA_VERSION) return null
    if (parsed.alignerVersion !== CLIENT_DICTIONARY_ALIGNER_VERSION) return null
    if (parsed.fingerprint !== fingerprint) return null
    return parsed
  } catch {
    return null
  }
}

export function saveCachedClientOverlay({ storageRoot, fingerprint, overlay } = {}) {
  if (!storageRoot || !fingerprint || !overlay || typeof overlay !== 'object') return false
  try {
    const dir = overlayCacheDir(storageRoot)
    fs.mkdirSync(dir, { recursive: true })
    if (!isOrdinaryPathSafe(dir)) return false
    const record = {
      ...overlay,
      schemaVersion: CLIENT_OVERLAY_SCHEMA_VERSION,
      alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION,
      fingerprint,
      cachedAt: new Date().toISOString()
    }
    writeJsonAtomic(overlayCacheFile(storageRoot, fingerprint), record)
    pruneOverlayCache(dir, `${fingerprint}.json`)
    return true
  } catch {
    return false
  }
}

export async function saveCachedClientOverlayAsync({ storageRoot, fingerprint, overlay } = {}) {
  if (!storageRoot || !fingerprint || !overlay || typeof overlay !== 'object') return false
  try {
    const dir = overlayCacheDir(storageRoot)
    await fsp.mkdir(dir, { recursive: true })
    if (!isOrdinaryPathSafe(dir)) return false
    const record = {
      ...overlay,
      schemaVersion: CLIENT_OVERLAY_SCHEMA_VERSION,
      alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION,
      fingerprint,
      cachedAt: new Date().toISOString()
    }
    await writeJsonAtomicAsync(overlayCacheFile(storageRoot, fingerprint), record)
    pruneOverlayCache(dir, `${fingerprint}.json`)
    return true
  } catch {
    return false
  }
}

function pruneOverlayCache(dir, keepName) {
  try {
    const files = fs.readdirSync(dir)
      .filter(name => /^[a-f0-9]{64}\.json$/i.test(name))
      .map(name => {
        const full = path.join(dir, name)
        try {
          return { name, full, mtimeMs: fs.statSync(full).mtimeMs }
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    let kept = 0
    for (const file of files) {
      if (file.name === keepName || kept < MAX_CACHED_OVERLAY_FILES) {
        kept += 1
        continue
      }
      try { fs.unlinkSync(file.full) } catch { /* ignore cleanup failure */ }
    }
  } catch { /* ignore cleanup failure */ }
}

/**
 * 异步后台刷新客户端词典 overlay（支持指纹磁盘缓存、单飞并发防重入、超时隔离、失败静默降级层级 A）。
 */
export class ClientDictionaryOverlayController {
  constructor({
    storageRoot,
    helper,
    configPath = '',
    timeoutMs = DEFAULT_EXTRACT_TIMEOUT_MS,
    readIndexFingerprint = readClientIndexFingerprint,
    readIndexFingerprintAsync = null,
    readConfigLang = readConfigLanguage,
    logger = null
  } = {}) {
    this.storageRoot = storageRoot
    this.helper = helper
    this.configPath = configPath
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || DEFAULT_EXTRACT_TIMEOUT_MS)
    this.readIndexFingerprint = readIndexFingerprint
    this.readIndexFingerprintAsync = readIndexFingerprintAsync
      || (readIndexFingerprint === readClientIndexFingerprint ? readClientIndexFingerprintAsync : readIndexFingerprint)
    this.readConfigLang = readConfigLang
    this.logger = logger
    this.inFlight = new Map()
  }

  /**
   * 同步快路径检查磁盘指纹缓存（< 50ms，零子进程）。未命中时返回 null。
   */
  tryLoadCachedSync({ gameDirectory, readyReleaseId = '' } = {}) {
    if (!this.storageRoot || !gameDirectory) return null
    const dir = overlayCacheDir(this.storageRoot)
    if (!fs.existsSync(dir)) return null
    const idx = this.readIndexFingerprint(gameDirectory)
    if (!idx?.indexHash) return null
    const configLanguage = this.readConfigLang(this.configPath) || 'missing'
    const fingerprint = computeClientOverlayFingerprint({
      gameDirectory,
      indexHash: idx.indexHash,
      configLanguage,
      readyReleaseId
    })
    let cached = loadCachedClientOverlay({ storageRoot: this.storageRoot, fingerprint })
    let resolvedFingerprint = fingerprint
    if (!cached && readyReleaseId) {
      const probeFp = computeClientOverlayFingerprint({
        gameDirectory,
        indexHash: idx.indexHash,
        configLanguage,
        readyReleaseId: ''
      })
      const probeCached = loadCachedClientOverlay({ storageRoot: this.storageRoot, fingerprint: probeFp })
      if (probeCached?.isEnglishOriginal === true) {
        cached = probeCached
        resolvedFingerprint = probeFp
      }
    }
    if (!cached) return null
    return {
      ok: true,
      fromCache: true,
      fingerprint: resolvedFingerprint,
      overlay: cached,
      isEnglishOriginal: Boolean(cached.isEnglishOriginal),
      detectedSlot: cached.detectedSlot || 'English',
      detectedGameLanguage: cached.detectedGameLanguage || (cached.isEnglishOriginal ? 'en' : 'zh-CN'),
      englishSlotHasCjk: Boolean(cached.englishSlotHasCjk),
      indexHash: cached.indexHash || idx.indexHash,
      configLanguage: cached.configLanguage || configLanguage,
      entryCount: Number(cached.entryCount) || 0,
      skippedTables: Array.isArray(cached.skippedTables) ? cached.skippedTables : [],
      stats: cached.stats || null
    }
  }

  /**
   * 异步检查磁盘指纹缓存（避免在事件循环主线程同步读取 Content.ggpk / 大缓存 JSON）。未命中时返回 null。
   */
  async tryLoadCachedAsync({ gameDirectory, readyReleaseId = '' } = {}) {
    if (!this.storageRoot || !gameDirectory) return null
    const dir = overlayCacheDir(this.storageRoot)
    if (!fs.existsSync(dir)) return null
    const idx = await this.readIndexFingerprintAsync(gameDirectory)
    if (!idx?.indexHash) return null
    const configLanguage = this.readConfigLang(this.configPath) || 'missing'
    const fingerprint = computeClientOverlayFingerprint({
      gameDirectory,
      indexHash: idx.indexHash,
      configLanguage,
      readyReleaseId
    })
    let cached = await loadCachedClientOverlayAsync({ storageRoot: this.storageRoot, fingerprint })
    let resolvedFingerprint = fingerprint
    if (!cached && readyReleaseId) {
      const probeFp = computeClientOverlayFingerprint({
        gameDirectory,
        indexHash: idx.indexHash,
        configLanguage,
        readyReleaseId: ''
      })
      const probeCached = await loadCachedClientOverlayAsync({ storageRoot: this.storageRoot, fingerprint: probeFp })
      if (probeCached?.isEnglishOriginal === true) {
        cached = probeCached
        resolvedFingerprint = probeFp
      }
    }
    if (!cached) return null
    return {
      ok: true,
      fromCache: true,
      fingerprint: resolvedFingerprint,
      overlay: cached,
      isEnglishOriginal: Boolean(cached.isEnglishOriginal),
      detectedSlot: cached.detectedSlot || 'English',
      detectedGameLanguage: cached.detectedGameLanguage || (cached.isEnglishOriginal ? 'en' : 'zh-CN'),
      englishSlotHasCjk: Boolean(cached.englishSlotHasCjk),
      indexHash: cached.indexHash || idx.indexHash,
      configLanguage: cached.configLanguage || configLanguage,
      entryCount: Number(cached.entryCount) || 0,
      skippedTables: Array.isArray(cached.skippedTables) ? cached.skippedTables : [],
      stats: cached.stats || null
    }
  }

  /**
   * 异步执行：命中缓存直接返回，未命中时单飞调用独立子进程 `extract-client-dictionary` 并联合对齐落盘缓存。
   */
  async resolveOverlay({
    gameDirectory,
    readyBundle = null,
    force = false
  } = {}) {
    if (!this.storageRoot || !gameDirectory) {
      return { ok: false, skipped: true, reason: 'missing_game_directory' }
    }
    const readyEntries = Array.isArray(readyBundle?.entries) ? readyBundle.entries : []
    const readyReleaseId = String(readyBundle?.manifest?.releaseId || '')
    const configLanguage = this.readConfigLang(this.configPath) || 'missing'
    const idx = await this.readIndexFingerprintAsync(gameDirectory)

    if (!force && idx?.indexHash) {
      const fingerprint = computeClientOverlayFingerprint({
        gameDirectory,
        indexHash: idx.indexHash,
        configLanguage,
        readyReleaseId
      })
      let cached = await loadCachedClientOverlayAsync({ storageRoot: this.storageRoot, fingerprint })
      let resolvedFingerprint = fingerprint
      if (!cached && readyReleaseId) {
        const probeFp = computeClientOverlayFingerprint({
          gameDirectory,
          indexHash: idx.indexHash,
          configLanguage,
          readyReleaseId: ''
        })
        const probeCached = await loadCachedClientOverlayAsync({ storageRoot: this.storageRoot, fingerprint: probeFp })
        if (probeCached?.isEnglishOriginal === true) {
          cached = probeCached
          resolvedFingerprint = probeFp
        }
      }
      if (cached) {
        return {
          ok: true,
          fromCache: true,
          fingerprint: resolvedFingerprint,
          overlay: cached,
          isEnglishOriginal: Boolean(cached.isEnglishOriginal),
          detectedSlot: cached.detectedSlot || 'English',
          detectedGameLanguage: cached.detectedGameLanguage || (cached.isEnglishOriginal ? 'en' : 'zh-CN'),
          englishSlotHasCjk: Boolean(cached.englishSlotHasCjk),
          indexHash: cached.indexHash || idx.indexHash,
          configLanguage: cached.configLanguage || configLanguage,
          entryCount: Number(cached.entryCount) || 0,
          skippedTables: Array.isArray(cached.skippedTables) ? cached.skippedTables : [],
          stats: cached.stats || null
        }
      }
    }

    if (!this.helper || typeof this.helper.run !== 'function' || this.helper.available?.() === false) {
      return { ok: false, skipped: true, reason: 'helper_unavailable' }
    }

    const flightKey = `${normalizeDirectoryKey(gameDirectory)}|${idx?.indexHash || ''}|${configLanguage}|${readyReleaseId}`
    if (this.inFlight.has(flightKey)) {
      return this.inFlight.get(flightKey)
    }

    const task = this._extractAndAlign({
      gameDirectory,
      configLanguage,
      readyEntries,
      readyReleaseId,
      fallbackIndexHash: idx?.indexHash || ''
    }).finally(() => {
      if (this.inFlight.get(flightKey) === task) {
        this.inFlight.delete(flightKey)
      }
    })
    this.inFlight.set(flightKey, task)
    return task
  }

  async _extractAndAlign({ gameDirectory, configLanguage, readyEntries, readyReleaseId, fallbackIndexHash }) {
    const cacheDir = overlayCacheDir(this.storageRoot)
    const tempOutputPath = path.join(cacheDir, `tmp-extract-${randomUUID()}.json`)
    try {
      await fsp.mkdir(cacheDir, { recursive: true })
      const helperInput = {
        gameDirectory,
        ...(this.configPath ? { configPath: this.configPath } : {}),
        outputPath: tempOutputPath
      }
      const rawResponse = await this._runWithTimeout(
        () => this.helper.run('extract-client-dictionary', helperInput, () => {}),
        this.timeoutMs
      )

      let extracted = null
      if (rawResponse && typeof rawResponse === 'object' && Array.isArray(rawResponse.datEntries)) {
        extracted = rawResponse
      } else if (fs.existsSync(tempOutputPath) && isOrdinaryPathSafe(tempOutputPath)) {
        const info = await fsp.stat(tempOutputPath)
        if (info.isFile() && info.size > 0 && info.size <= MAX_CACHE_FILE_BYTES * 2) {
          extracted = JSON.parse(await fsp.readFile(tempOutputPath, 'utf8'))
        }
      } else if (rawResponse && typeof rawResponse === 'object' && typeof rawResponse.isEnglishOriginal === 'boolean') {
        extracted = rawResponse
      }

      if (!extracted || typeof extracted !== 'object') {
        return { ok: false, reason: 'empty_extract_output', fallbackToPhaseA: true }
      }

      const resolvedIndexHash = String(extracted.indexHash || fallbackIndexHash || '')
      const resolvedConfigLang = String(extracted.configLanguage || configLanguage || 'missing')
      const aligned = alignClientDictionaryWithReady(extracted, readyEntries)
      const fingerprint = resolvedIndexHash
        ? computeClientOverlayFingerprint({
            gameDirectory,
            indexHash: resolvedIndexHash,
            configLanguage: resolvedConfigLang,
            readyReleaseId
          })
        : ''

      // 纯英文确认结果或已完成 ready.json 联合对齐的结果落盘缓存；
      // 若尚未下载 ready.json 且非纯英文，暂不把空 overlay 写成 ready 缓存，返回 rawExtracted 供 ready.json 到达后立即对齐。
      const shouldCache = Boolean(fingerprint) && (aligned.isEnglishOriginal || readyEntries.length > 0)
      if (shouldCache) {
        await saveCachedClientOverlayAsync({
          storageRoot: this.storageRoot,
          fingerprint,
          overlay: aligned
        })
      }

      return {
        ok: true,
        fromCache: false,
        fingerprint,
        overlay: aligned.isEnglishOriginal || readyEntries.length > 0 ? { ...aligned, fingerprint } : null,
        rawExtracted: !aligned.isEnglishOriginal && readyEntries.length === 0 ? extracted : null,
        isEnglishOriginal: aligned.isEnglishOriginal,
        detectedSlot: aligned.detectedSlot,
        detectedGameLanguage: aligned.detectedGameLanguage,
        englishSlotHasCjk: aligned.englishSlotHasCjk,
        indexHash: resolvedIndexHash,
        configLanguage: resolvedConfigLang,
        entryCount: aligned.entryCount,
        skippedTables: aligned.skippedTables,
        stats: aligned.stats
      }
    } catch (error) {
      try {
        this.logger?.warn?.('localization', `[client-overlay] extract failed (fallback to Phase A): ${error?.code || error?.name || 'ERROR'} ${error?.message || ''}`)
      } catch { /* ignore log error */ }
      return {
        ok: false,
        reason: error?.code || error?.reasonCode || 'extract_failed',
        fallbackToPhaseA: true
      }
    } finally {
      try {
        if (fs.existsSync(tempOutputPath)) fs.unlinkSync(tempOutputPath)
      } catch { /* ignore temp cleanup failure */ }
    }
  }

  _runWithTimeout(action, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(Object.assign(new Error('客户端词典提取超时'), { code: 'CLIENT_DICTIONARY_TIMEOUT' }))
      }, timeoutMs)
      timer.unref?.()
      Promise.resolve().then(action).then(
        value => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(value)
        },
        error => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  }
}
