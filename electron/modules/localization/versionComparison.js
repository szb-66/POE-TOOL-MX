import fsp from 'node:fs/promises'
import path from 'node:path'

const SAFE_VERSION_RE = /^[0-9][a-zA-Z0-9._-]{0,39}$/
const BUILD_ID_RE = /^[0-9]{4,20}$/
const NUMERIC_4PLUS_RE = /^(\d+)\.(\d+)\.(\d+)((?:\.\d+)+)$/
const TAG_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)([a-zA-Z]+)?(?:([._-])([a-zA-Z0-9._-]+))?$/
const LOG_TAG_RE = /(?:release|poe1_production2_tc)\/tags\/([a-zA-Z0-9._-]+)/g
const LOG_WEB_ROOT_RE = /Web root:\s*https?:\/\/patch\.poecdn\.com\/([0-9][a-zA-Z0-9._-]+)\//g

const LOG_HEAD_BYTES = 64 * 1024
const LOG_TAIL_BYTES = 2 * 1024 * 1024
const MAX_LOG_CACHE_ENTRIES = 16
export const DEFAULT_LOG_STALE_THRESHOLD_MS = 60_000

export function normalizeDetectedGameVersion(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (lower === 'unknown' || lower === 'unverified') return null
  return SAFE_VERSION_RE.test(trimmed) ? trimmed : null
}

export function compareBuildId(a, b) {
  const left = typeof a === 'string' ? a.trim() : ''
  const right = typeof b === 'string' ? b.trim() : ''
  if (!BUILD_ID_RE.test(left) || !BUILD_ID_RE.test(right)) return null
  const leftVal = BigInt(left)
  const rightVal = BigInt(right)
  if (leftVal < rightVal) return -1
  if (leftVal > rightVal) return 1
  return 0
}

export function parsePoeVersion(raw) {
  const normalized = normalizeDetectedGameVersion(raw)
  if (!normalized) return null

  const numericMatch = normalized.match(NUMERIC_4PLUS_RE)
  if (numericMatch) {
    const rest = numericMatch[4]
      .slice(1)
      .split('.')
      .map(part => Number.parseInt(part, 10))
    return {
      kind: 'numeric',
      major: Number.parseInt(numericMatch[1], 10),
      minor: Number.parseInt(numericMatch[2], 10),
      patch: Number.parseInt(numericMatch[3], 10),
      rest
    }
  }

  const tagMatch = normalized.match(TAG_VERSION_RE)
  if (tagMatch) {
    return {
      kind: 'tag',
      major: Number.parseInt(tagMatch[1], 10),
      minor: Number.parseInt(tagMatch[2], 10),
      patch: Number.parseInt(tagMatch[3], 10),
      letter: String(tagMatch[4] || '').toLowerCase(),
      extra: String(tagMatch[6] || '').toLowerCase()
    }
  }

  return null
}

function compareLetters(a, b) {
  if (a === b) return 0
  if (!a) return -1
  if (!b) return 1
  if (a.length !== b.length) return a.length < b.length ? -1 : 1
  return a < b ? -1 : 1
}

function compareExtraToken(a, b) {
  if (a === b) return 0
  if (!a) return -1
  if (!b) return 1
  const leftParts = a.match(/\d+|[a-z]+/g) || [a]
  const rightParts = b.match(/\d+|[a-z]+/g) || [b]
  const maxLen = Math.max(leftParts.length, rightParts.length)
  for (let i = 0; i < maxLen; i += 1) {
    const lp = leftParts[i]
    const rp = rightParts[i]
    if (lp === undefined) return -1
    if (rp === undefined) return 1
    if (lp === rp) continue
    const ln = /^\d+$/.test(lp) ? Number.parseInt(lp, 10) : null
    const rn = /^\d+$/.test(rp) ? Number.parseInt(rp, 10) : null
    if (ln !== null && rn !== null) {
      if (ln !== rn) return ln < rn ? -1 : 1
      continue
    }
    return lp < rp ? -1 : 1
  }
  return 0
}

/**
 * 比较 PoE 版本号（支持 3.30.0 / 3.30.0f / 3.30.0g / 3.30.1b 及 web_root 4+ 段纯数字 3.30.0.9.2）。
 * 无法解析或同 major.minor.patch 跨格式（例如字母标签 3.30.0f vs 4+ 段纯数字 3.30.0.9.2）不可比时返回 null（绝不返回 0）。
 */
export function comparePoeVersion(a, b) {
  const left = parsePoeVersion(a)
  const right = parsePoeVersion(b)
  if (!left || !right) return null

  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1

  // 同 major.minor.patch 跨格式（例如 3.30.0f vs 3.30.0.9.2 或 3.30.0 vs 3.30.0.9.2）不可比较
  if (left.kind !== right.kind) return null

  if (left.kind === 'numeric') {
    const maxLen = Math.max(left.rest.length, right.rest.length)
    for (let i = 0; i < maxLen; i += 1) {
      const lv = left.rest[i] ?? 0
      const rv = right.rest[i] ?? 0
      if (lv !== rv) return lv < rv ? -1 : 1
    }
    return 0
  }

  const letterCmp = compareLetters(left.letter, right.letter)
  if (letterCmp !== 0) return letterCmp
  return compareExtraToken(left.extra, right.extra)
}

export function parseVersionFromLogText(text) {
  const sample = String(text || '')
  if (!sample) return { version: null, source: null }

  let lastTag = null
  LOG_TAG_RE.lastIndex = 0
  let match
  while ((match = LOG_TAG_RE.exec(sample)) !== null) {
    const normalized = normalizeDetectedGameVersion(match[1])
    if (normalized) lastTag = normalized
  }
  if (lastTag) return { version: lastTag, source: 'tag' }

  let lastWebRoot = null
  LOG_WEB_ROOT_RE.lastIndex = 0
  while ((match = LOG_WEB_ROOT_RE.exec(sample)) !== null) {
    const normalized = normalizeDetectedGameVersion(match[1])
    if (normalized) lastWebRoot = normalized
  }
  if (lastWebRoot) return { version: lastWebRoot, source: 'web_root' }

  return { version: null, source: null }
}

async function readLogHeadAndTail(filePath, fileSize, fsImpl = fsp) {
  const handle = await fsImpl.open(filePath, 'r')
  try {
    if (fileSize <= 0) return ''
    if (fileSize <= LOG_HEAD_BYTES + LOG_TAIL_BYTES) {
      const buf = Buffer.allocUnsafe(fileSize)
      let total = 0
      while (total < fileSize) {
        const { bytesRead } = await handle.read(buf, total, fileSize - total, total)
        if (bytesRead <= 0) break
        total += bytesRead
      }
      return buf.subarray(0, total).toString('utf8')
    }

    const headBuf = Buffer.allocUnsafe(LOG_HEAD_BYTES)
    let headRead = 0
    while (headRead < LOG_HEAD_BYTES) {
      const { bytesRead } = await handle.read(headBuf, headRead, LOG_HEAD_BYTES - headRead, headRead)
      if (bytesRead <= 0) break
      headRead += bytesRead
    }

    const tailBuf = Buffer.allocUnsafe(LOG_TAIL_BYTES)
    const tailOffset = Math.max(0, fileSize - LOG_TAIL_BYTES)
    let tailRead = 0
    while (tailRead < LOG_TAIL_BYTES) {
      const { bytesRead } = await handle.read(tailBuf, tailRead, LOG_TAIL_BYTES - tailRead, tailOffset + tailRead)
      if (bytesRead <= 0) break
      tailRead += bytesRead
    }

    return `${headBuf.subarray(0, headRead).toString('utf8')}\n${tailBuf.subarray(0, tailRead).toString('utf8')}`
  } finally {
    await handle.close()
  }
}

export function createGameLogVersionReader({ fsImpl = fsp } = {}) {
  const cache = new Map()

  const remember = (key, value) => {
    cache.delete(key)
    cache.set(key, value)
    if (cache.size > MAX_LOG_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value
      cache.delete(oldest)
    }
  }

  return async function readGameLogVersion(gameDirectory) {
    if (typeof gameDirectory !== 'string' || !gameDirectory.trim()) {
      return { version: null, source: null, logMtimeMs: null, logFile: null }
    }
    const baseDir = path.resolve(gameDirectory.trim())
    for (const fileName of ['LatestClient.txt', 'Client.txt']) {
      const logFile = path.join(baseDir, 'logs', fileName)
      let stat
      try {
        stat = await fsImpl.stat(logFile)
      } catch {
        continue
      }
      if (!stat?.isFile?.()) continue
      const cacheKey = `${logFile.toLowerCase()}|${stat.dev}:${stat.ino}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
      if (cache.has(cacheKey)) {
        const cached = cache.get(cacheKey)
        if (cached.version) return cached
        continue
      }
      try {
        const text = await readLogHeadAndTail(logFile, Number(stat.size) || 0, fsImpl)
        const parsed = parseVersionFromLogText(text)
        const result = {
          version: parsed.version,
          source: parsed.source,
          logMtimeMs: Number(stat.mtimeMs),
          logFile
        }
        remember(cacheKey, result)
        if (result.version) return result
      } catch {
        continue
      }
    }
    return { version: null, source: null, logMtimeMs: null, logFile: null }
  }
}

/**
 * 陈旧日志版本号防污染：
 * - 缺少 logMtimeMs 但存在有效二进制/非受管归档时间戳时无法证明日志新鲜，返回 null。
 * - Steam：PathOfExileSteam.exe 比日志新 > 60s，或非受管 _.index.bin 比日志新 > 60s -> 返回 null。
 * - Standalone：exe 比日志新 > 60s，或非受管 Content.ggpk 比日志新 > 60s -> 返回 null。
 * - Epic：EGS exe 比日志新 > 60s，或非受管 _.index.bin / Content.ggpk 比日志新 > 60s -> 返回 null。
 */
export function resolveFreshDetectedGameVersion({
  clientKind,
  logVersion,
  logMtimeMs,
  executableMtimeMs = null,
  indexMtimeMs = null,
  ggpkMtimeMs = null,
  isActiveManagedIndex = false,
  staleThresholdMs = DEFAULT_LOG_STALE_THRESHOLD_MS
} = {}) {
  const normalized = normalizeDetectedGameVersion(logVersion)
  if (!normalized) return null

  const hasFreshnessAnchor = Number.isFinite(executableMtimeMs)
    || (clientKind === 'steam' && !isActiveManagedIndex && Number.isFinite(indexMtimeMs))
    || (clientKind === 'standalone' && !isActiveManagedIndex && Number.isFinite(ggpkMtimeMs))
    || (clientKind === 'epic' && !isActiveManagedIndex && (Number.isFinite(indexMtimeMs) || Number.isFinite(ggpkMtimeMs)))

  if (!Number.isFinite(logMtimeMs)) {
    return hasFreshnessAnchor ? null : normalized
  }

  const threshold = Number.isFinite(staleThresholdMs) && staleThresholdMs >= 0
    ? staleThresholdMs
    : DEFAULT_LOG_STALE_THRESHOLD_MS

  if (Number.isFinite(executableMtimeMs) && (executableMtimeMs - logMtimeMs) > threshold) {
    return null
  }

  if (clientKind === 'steam') {
    if (!isActiveManagedIndex && Number.isFinite(indexMtimeMs) && (indexMtimeMs - logMtimeMs) > threshold) {
      return null
    }
    return normalized
  }

  if (clientKind === 'standalone') {
    if (!isActiveManagedIndex && Number.isFinite(ggpkMtimeMs) && (ggpkMtimeMs - logMtimeMs) > threshold) {
      return null
    }
    return normalized
  }

  if (clientKind === 'epic') {
    if (!isActiveManagedIndex && Number.isFinite(indexMtimeMs) && (indexMtimeMs - logMtimeMs) > threshold) {
      return null
    }
    if (!isActiveManagedIndex && Number.isFinite(ggpkMtimeMs) && (ggpkMtimeMs - logMtimeMs) > threshold) {
      return null
    }
    return normalized
  }

  return normalized
}
