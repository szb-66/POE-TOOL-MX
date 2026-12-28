import fs from 'node:fs/promises'
import path from 'node:path'
import { FEEDBACK_CONFIG, feedbackApiUrl, isDailyUsageConfigured } from '../feedback/config.js'
import { ALLOWED_GRAPHICS_MOD_KINDS, ALLOWED_ISSUE_FLAGS } from './evaluator.js'

const SCHEMA_VERSION = 1
const MAX_BODY_BYTES = 32768
const MAX_REPORTS_PER_REQUEST = 5
const MAX_DEDUP_ENTRIES = 64
const DEDUP_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const DEFAULT_DEBOUNCE_MS = 45 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15 * 1000
const DEFAULT_RETRY_BASE_MS = 60 * 1000
const DEFAULT_RETRY_MAX_MS = 30 * 60 * 1000

const HASH_RE = /^[0-9a-f]{64}$/
const ALLOWED_SERVER_MODES = new Set(['cn', 'international'])
const ALLOWED_CLIENT_KINDS = new Set(['wegame_cn', 'steam', 'standalone', 'epic', 'unknown'])
const ALLOWED_SOURCES = new Set(['static_bundle', 'static_config', 'runtime_clipboard', 'runtime_ocr'])
const ALLOWED_ISSUE_FLAG_SET = new Set(ALLOWED_ISSUE_FLAGS)
const ALLOWED_GRAPHICS_MOD_KIND_SET = new Set(ALLOWED_GRAPHICS_MOD_KINDS)

// 双端隐私硬拦截（严格对齐 affix-patch-contract.md v1.1）
const FORBIDDEN_PRIVACY_PATTERNS = [
  /[A-Za-z]:[\\/]/,
  /(?:^|[\s"'`])\\\\[^\s\\]+\\/,
  /[\\/]Users[\\/]/i,
  /~(?:price|b\/o)\b/i,
  /^\s*Note:\s/im
]

function trunc(value, maxLen) {
  const str = String(value ?? '').trim()
  return str.length <= maxLen ? str : str.slice(0, maxLen)
}

export function containsForbiddenPrivacyText(value) {
  if (typeof value !== 'string') return false
  return FORBIDDEN_PRIVACY_PATTERNS.some(re => re.test(value))
}

export function deepContainsForbiddenPrivacy(node) {
  if (typeof node === 'string') return containsForbiddenPrivacyText(node)
  if (Array.isArray(node)) return node.some(deepContainsForbiddenPrivacy)
  if (node && typeof node === 'object') {
    for (const val of Object.values(node)) {
      if (deepContainsForbiddenPrivacy(val)) return true
    }
  }
  return false
}

/**
 * 严格脱敏运行时词缀头：引号内未知词缀名置空 ""，所有数字替换为 #，绝不保留物品名或备注。
 */
export function sanitizeRuntimeHeaderShape(rawHeader) {
  const line = String(rawHeader || '').split(/\r?\n/)[0].trim()
  if (!line || containsForbiddenPrivacyText(line)) return ''
  const cleaned = line
    .replace(/"[^"]*"/g, '""')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
  if (containsForbiddenPrivacyText(cleaned)) return ''
  return trunc(cleaned, 120)
}

/**
 * 严格脱敏运行时未知词缀行：数值与区间统一替换为 #，拦截任何路径或交易备注。
 */
export function sanitizeRuntimeModPattern(rawLine) {
  const line = String(rawLine || '').split(/\r?\n/)[0].trim()
  if (!line || containsForbiddenPrivacyText(line)) return ''
  const cleaned = line
    .replace(/[（(]\s*-?\d+(?:\.\d+)?\s*[-–—]\s*-?\d+(?:\.\d+)?\s*[）)]/g, '')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || containsForbiddenPrivacyText(cleaned)) return ''
  return trunc(cleaned, 240)
}

function sanitizeBasename(rawFile) {
  const str = String(rawFile || '').trim()
  if (!str || containsForbiddenPrivacyText(str)) return ''
  const base = str.replace(/^.*[\\/]/, '')
  if (!base || containsForbiddenPrivacyText(base)) return ''
  return trunc(base, 80)
}

function sanitizeSamples(rawSamples = {}) {
  const src = rawSamples && typeof rawSamples === 'object' ? rawSamples : {}

  const colorTags = []
  for (const item of Array.isArray(src.colorTags) ? src.colorTags : []) {
    if (colorTags.length >= 12) break
    const file = sanitizeBasename(item?.file)
    const tag = trunc(item?.tag, 64)
    const count = Math.max(1, Math.trunc(Number(item?.count) || 1))
    const sampleCn = trunc(item?.sampleCn, 200)
    if (!file || !tag || containsForbiddenPrivacyText(tag) || containsForbiddenPrivacyText(sampleCn)) continue
    colorTags.push({ file, tag, count, sampleCn })
  }

  const headers = []
  for (const item of Array.isArray(src.headers) ? src.headers : []) {
    if (headers.length >= 10) break
    const id = trunc(item?.id, 80)
    const en = trunc(item?.en, 160)
    const cn = trunc(item?.cn, 160)
    if (!id || !cn || containsForbiddenPrivacyText(id) || containsForbiddenPrivacyText(en) || containsForbiddenPrivacyText(cn)) continue
    headers.push({ id, en, cn })
  }

  const csdMismatches = []
  for (const item of Array.isArray(src.csdMismatches) ? src.csdMismatches : []) {
    if (csdMismatches.length >= 20) break
    const file = sanitizeBasename(item?.file)
    const statIds = (Array.isArray(item?.statIds) ? item.statIds : [])
      .slice(0, 6)
      .map(id => trunc(id, 96))
      .filter(id => id && !containsForbiddenPrivacyText(id))
    const en = trunc(item?.en, 240)
    const cnRaw = trunc(item?.cnRaw, 240)
    const cnCleaned = trunc(item?.cnCleaned, 240)
    if (!file || !cnRaw || containsForbiddenPrivacyText(en) || containsForbiddenPrivacyText(cnRaw) || containsForbiddenPrivacyText(cnCleaned)) continue
    csdMismatches.push({ file, statIds, en, cnRaw, cnCleaned })
  }

  const baseItems = []
  for (const item of Array.isArray(src.baseItems) ? src.baseItems : []) {
    if (baseItems.length >= 15) break
    const itemId = trunc(item?.itemId, 120)
    const en = trunc(item?.en, 120)
    const cnRaw = trunc(item?.cnRaw, 120)
    const cnCleaned = trunc(item?.cnCleaned, 120)
    if (!itemId || !cnRaw || containsForbiddenPrivacyText(itemId) || containsForbiddenPrivacyText(en) || containsForbiddenPrivacyText(cnRaw) || containsForbiddenPrivacyText(cnCleaned)) continue
    baseItems.push({ itemId, en, cnRaw, cnCleaned })
  }

  const runtimeUnknowns = []
  for (const item of Array.isArray(src.runtimeUnknowns) ? src.runtimeUnknowns : []) {
    if (runtimeUnknowns.length >= 10) break
    const rawCategory = trunc(item?.category, 64)
    if (containsForbiddenPrivacyText(rawCategory)) continue
    const category = rawCategory || 'unknown'
    const headerShape = sanitizeRuntimeHeaderShape(item?.headerShape)
    const modPattern = sanitizeRuntimeModPattern(item?.modPattern)
    if (!headerShape && !modPattern) continue
    runtimeUnknowns.push({ category, headerShape, modPattern })
  }

  const graphicsMods = []
  for (const item of Array.isArray(src.graphicsMods) ? src.graphicsMods : []) {
    if (graphicsMods.length >= 10) break
    const kind = trunc(item?.kind, 40)
    const target = trunc(item?.target, 80)
    const detail = trunc(item?.detail, 160)
    if (!ALLOWED_GRAPHICS_MOD_KIND_SET.has(kind) || !target || !detail) continue
    if (
      containsForbiddenPrivacyText(kind)
      || containsForbiddenPrivacyText(target)
      || containsForbiddenPrivacyText(detail)
    ) {
      continue
    }
    graphicsMods.push({ kind, target, detail })
  }

  return { colorTags, headers, csdMismatches, baseItems, runtimeUnknowns, graphicsMods }
}

/**
 * 构造并校验单条符合 affix-patch-contract.md 契约的脱敏报告；不合法或触发隐私拦截返回 null。
 */
export function buildSanitizedAffixPatchReport(input = {}) {
  const hash = String(input.patchSignatureHash || '').trim().toLowerCase()
  if (!HASH_RE.test(hash)) return null

  const serverMode = ALLOWED_SERVER_MODES.has(input.serverMode) ? input.serverMode : null
  if (!serverMode) return null

  const clientKind = ALLOWED_CLIENT_KINDS.has(input.clientKind) ? input.clientKind : 'unknown'
  const source = ALLOWED_SOURCES.has(input.source) ? input.source : null
  if (!source) return null

  const rawRuleSeq = Number(input.ruleSeq)
  const ruleSeq = Number.isInteger(rawRuleSeq) && rawRuleSeq >= 0 && rawRuleSeq <= 2147483647 ? rawRuleSeq : 0
  const gameVersion = trunc(input.gameVersion || '', 32)
  if (containsForbiddenPrivacyText(gameVersion)) return null

  const issueFlags = [...new Set(
    (Array.isArray(input.issueFlags) ? input.issueFlags : [])
      .filter(flag => ALLOWED_ISSUE_FLAG_SET.has(flag))
  )].slice(0, 12)
  if (issueFlags.length === 0) return null

  const samples = sanitizeSamples(input.samples)
  const detectedAt = typeof input.detectedAt === 'string' && !Number.isNaN(Date.parse(input.detectedAt))
    ? new Date(input.detectedAt).toISOString()
    : new Date().toISOString()

  const report = {
    patchSignatureHash: hash,
    serverMode,
    clientKind,
    gameVersion,
    ruleSeq,
    source,
    detectedAt,
    issueFlags,
    samples
  }

  if (deepContainsForbiddenPrivacy(report)) return null
  return report
}

function fitReportsWithinByteLimit({ schemaVersion, runtimeMode, clientVersion, reports }) {
  const selected = []
  for (const item of reports.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const candidate = [...selected, item]
    const bytes = Buffer.byteLength(JSON.stringify({ schemaVersion, runtimeMode, clientVersion, reports: candidate }), 'utf8')
    if (bytes <= MAX_BODY_BYTES) {
      selected.push(item)
      continue
    }
    if (selected.length === 0) {
      // 单条超限时逐步裁剪样本数组确保严格 <= 32 KiB
      const trimmed = structuredClone(item)
      const keys = ['csdMismatches', 'baseItems', 'colorTags', 'headers', 'runtimeUnknowns', 'graphicsMods']
      for (const key of keys) {
        while (trimmed.samples[key].length > 1) {
          trimmed.samples[key].pop()
          const size = Buffer.byteLength(JSON.stringify({ schemaVersion, runtimeMode, clientVersion, reports: [trimmed] }), 'utf8')
          if (size <= MAX_BODY_BYTES) return [trimmed]
        }
      }
      if (Buffer.byteLength(JSON.stringify({ schemaVersion, runtimeMode, clientVersion, reports: [trimmed] }), 'utf8') <= MAX_BODY_BYTES) {
        return [trimmed]
      }
    }
    break
  }
  return selected
}

async function writeFileAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.rename(tmpPath, filePath)
  } catch (error) {
    try { await fs.unlink(tmpPath) } catch { /* ignore cleanup */ }
    throw error
  }
}

export class AffixPatchTelemetryReporter {
  constructor({
    userDataPath = '',
    config = FEEDBACK_CONFIG,
    auth = null,
    fetchImpl = (...args) => fetch(...args),
    appVersion = '0.0.0',
    runtimeMode = 'development',
    allowUnpackaged = false,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    retryBaseMs = DEFAULT_RETRY_BASE_MS,
    retryMaxMs = DEFAULT_RETRY_MAX_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    now = () => Date.now(),
    logger = null
  } = {}) {
    this.userDataPath = userDataPath ? path.resolve(userDataPath) : ''
    this.statePath = this.userDataPath
      ? path.join(this.userDataPath, 'feedback', 'affix-patch-telemetry-state.json')
      : ''
    this.config = config
    this.auth = auth
    this.fetchImpl = fetchImpl
    this.clientVersion = trunc(appVersion || '0.0.0', 32) || '0.0.0'
    this.runtimeMode = String(runtimeMode || 'development')
    this.allowUnpackaged = Boolean(allowUnpackaged)
    this.debounceMs = Math.max(0, Number(debounceMs) || 0)
    this.retryBaseMs = Math.max(10, Number(retryBaseMs) || DEFAULT_RETRY_BASE_MS)
    this.retryMaxMs = Math.max(this.retryBaseMs, Number(retryMaxMs) || DEFAULT_RETRY_MAX_MS)
    this.requestTimeoutMs = Math.max(1000, Number(requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS)
    this.now = now
    this.logger = logger

    this.loaded = false
    this.loadPromise = null
    this.sentKeys = new Map() // dedupKey -> sentAtMs
    this.pendingByKey = new Map() // dedupKey -> sanitizedReport
    this.debounceTimer = null
    this.retryTimer = null
    this.retryAttempt = 0
    this.inFlight = null
    this.stopped = false
  }

  isEnabled() {
    if (this.stopped) return false
    if (!this.allowUnpackaged && this.runtimeMode !== 'packaged') return false
    if (!this.auth || typeof this.auth.getSession !== 'function') return false
    return isDailyUsageConfigured(this.config)
  }

  dedupKeyFor(report) {
    return `${report.serverMode}|${report.patchSignatureHash}|${report.ruleSeq}`
  }

  pruneSentKeys(referenceNow = this.now()) {
    const cutoff = referenceNow - DEDUP_RETENTION_MS
    for (const [key, sentAt] of this.sentKeys.entries()) {
      if (!Number.isFinite(sentAt) || sentAt < cutoff) {
        this.sentKeys.delete(key)
      }
    }
    if (this.sentKeys.size > MAX_DEDUP_ENTRIES) {
      const sorted = [...this.sentKeys.entries()].sort((a, b) => a[1] - b[1])
      const removeCount = sorted.length - MAX_DEDUP_ENTRIES
      for (let i = 0; i < removeCount; i += 1) {
        this.sentKeys.delete(sorted[i][0])
      }
    }
  }

  async ensureLoaded() {
    if (this.loaded) return
    if (!this.statePath) {
      this.loaded = true
      return
    }
    if (!this.loadPromise) {
      this.loadPromise = fs.readFile(this.statePath, 'utf8')
        .then((raw) => {
          const parsed = JSON.parse(raw)
          const entries = parsed && typeof parsed.sent === 'object' && parsed.sent ? parsed.sent : {}
          for (const [key, sentAt] of Object.entries(entries)) {
            const ts = Number(sentAt)
            if (typeof key === 'string' && key && Number.isFinite(ts)) {
              this.sentKeys.set(key, ts)
            }
          }
          this.pruneSentKeys()
        })
        .catch(() => { /* 状态文件不存在或损坏时从空集合开始 */ })
        .finally(() => {
          this.loaded = true
        })
    }
    await this.loadPromise
  }

  async persistState() {
    if (!this.statePath) return
    this.pruneSentKeys()
    const payload = {
      schemaVersion: 1,
      updatedAt: new Date(this.now()).toISOString(),
      sent: Object.fromEntries(this.sentKeys.entries())
    }
    try {
      await writeFileAtomic(this.statePath, `${JSON.stringify(payload, null, 2)}\n`)
    } catch {
      /* 本地状态落盘失败不影响主流程 */
    }
  }

  async enqueue(rawInput) {
    if (this.stopped) return { queued: false, reason: 'stopped' }
    await this.ensureLoaded()
    const report = buildSanitizedAffixPatchReport(rawInput)
    if (!report) return { queued: false, reason: 'invalid_or_redacted' }

    const key = this.dedupKeyFor(report)
    this.pruneSentKeys()
    if (this.sentKeys.has(key)) {
      return { queued: false, reason: 'deduplicated', key }
    }

    // 同签名待发队列合并（保留最新/更丰富样本）
    const existing = this.pendingByKey.get(key)
    if (existing) {
      this.pendingByKey.set(key, this._mergeReports(existing, report))
    } else {
      this.pendingByKey.set(key, report)
      if (this.pendingByKey.size > MAX_DEDUP_ENTRIES) {
        const oldestKey = this.pendingByKey.keys().next().value
        this.pendingByKey.delete(oldestKey)
      }
    }

    if (!this.isEnabled()) {
      return { queued: true, scheduled: false, reason: 'disabled', key }
    }

    this._scheduleDebounce()
    return { queued: true, scheduled: true, key }
  }

  _mergeReports(base, incoming) {
    const mergedFlags = [...new Set([...base.issueFlags, ...incoming.issueFlags])].slice(0, 12)
    const mergeBy = (left, right, keyFn, limit) => {
      const map = new Map()
      for (const entry of [...(left || []), ...(right || [])]) {
        const k = keyFn(entry)
        if (!map.has(k)) map.set(k, entry)
        if (map.size >= limit) break
      }
      return [...map.values()]
    }
    return {
      ...base,
      detectedAt: incoming.detectedAt || base.detectedAt,
      gameVersion: incoming.gameVersion || base.gameVersion,
      issueFlags: mergedFlags,
      samples: {
        colorTags: mergeBy(base.samples.colorTags, incoming.samples.colorTags, x => `${x.file}|${x.tag}`, 12),
        headers: mergeBy(base.samples.headers, incoming.samples.headers, x => `${x.id}|${x.cn}`, 10),
        csdMismatches: mergeBy(base.samples.csdMismatches, incoming.samples.csdMismatches, x => `${x.file}|${x.cnCleaned}`, 20),
        baseItems: mergeBy(base.samples.baseItems, incoming.samples.baseItems, x => `${x.itemId}|${x.cnCleaned}`, 15),
        runtimeUnknowns: mergeBy(base.samples.runtimeUnknowns, incoming.samples.runtimeUnknowns, x => `${x.category}|${x.headerShape}|${x.modPattern}`, 10),
        graphicsMods: mergeBy(base.samples.graphicsMods, incoming.samples.graphicsMods, x => `${x.kind}|${x.target}|${x.detail}`, 10)
      }
    }
  }

  _scheduleDebounce() {
    if (this.stopped || this.retryTimer) return
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.flush()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  _scheduleRetry() {
    if (this.stopped || this.pendingByKey.size === 0) return
    if (this.retryTimer) return
    const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** Math.min(this.retryAttempt, 8)))
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.flush()
    }, delay)
    this.retryTimer.unref?.()
  }

  async flush() {
    if (this.inFlight) return this.inFlight
    this.inFlight = this._doFlush().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  async _doFlush() {
    await this.ensureLoaded()
    if (!this.isEnabled() || this.pendingByKey.size === 0) {
      return { sent: 0, skipped: true }
    }

    const entries = [...this.pendingByKey.entries()]
    const batch = fitReportsWithinByteLimit({
      schemaVersion: SCHEMA_VERSION,
      runtimeMode: this.runtimeMode,
      clientVersion: this.clientVersion,
      reports: entries.map(([, report]) => report)
    })
    if (batch.length === 0) {
      for (const [key] of entries) this.pendingByKey.delete(key)
      return { sent: 0, dropped: entries.length }
    }

    const bodyObject = {
      schemaVersion: SCHEMA_VERSION,
      runtimeMode: this.runtimeMode,
      clientVersion: this.clientVersion,
      reports: batch
    }
    // 最终出站隐私硬校验
    if (deepContainsForbiddenPrivacy(bodyObject)) {
      for (const report of batch) {
        this.pendingByKey.delete(this.dedupKeyFor(report))
      }
      return { sent: 0, blockedByPrivacy: true }
    }

    const bodyText = JSON.stringify(bodyObject)
    const url = feedbackApiUrl(this.config, '/affix-patch-reports')
    const sentKeys = batch.map(report => this.dedupKeyFor(report))

    const sendOnce = async (forceRefreshToken = false) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)
      timer.unref?.()
      try {
        if (forceRefreshToken) this.auth.invalidate?.()
        const session = await this.auth.getSession({ force: forceRefreshToken, signal: controller.signal })
        const accessToken = session?.accessToken
        if (!accessToken) throw new Error('missing_access_token')
        return await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          },
          body: bodyText,
          signal: controller.signal
        })
      } finally {
        clearTimeout(timer)
      }
    }

    try {
      let response = await sendOnce(false)
      if (response?.status === 401) {
        response = await sendOnce(true)
      }
      const status = Number(response?.status || 0)

      if (status >= 200 && status < 300) {
        const ts = this.now()
        for (const key of sentKeys) {
          this.pendingByKey.delete(key)
          this.sentKeys.set(key, ts)
        }
        this.retryAttempt = 0
        await this.persistState()
        if (this.pendingByKey.size > 0) this._scheduleDebounce()
        let json = null
        try { json = await response.json() } catch { /* ignore non-json */ }
        return { sent: batch.length, status, response: json }
      }

      if (status === 400 || status === 422) {
        // 坏参数条目直接丢弃，防止死循环重试
        for (const key of sentKeys) {
          this.pendingByKey.delete(key)
        }
        this.retryAttempt = 0
        if (this.pendingByKey.size > 0) this._scheduleDebounce()
        return { sent: 0, dropped: batch.length, status }
      }

      // 503 / 5xx / 429 / 其他临时异常：保留待发队列并按指数退避重试
      this._scheduleRetry()
      return { sent: 0, retryScheduled: true, status }
    } catch {
      this._scheduleRetry()
      return { sent: 0, retryScheduled: true, status: 0 }
    }
  }

  stop() {
    this.stopped = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}
