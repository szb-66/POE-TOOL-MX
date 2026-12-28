import fs from 'node:fs/promises'
import path from 'node:path'
import { FEEDBACK_CONFIG, feedbackApiUrl, isDailyUsageConfigured } from '../feedback/config.js'
import { normalizeDetectedGameVersion } from './versionComparison.js'

const SCHEMA_VERSION = 1
const MAX_BODY_BYTES = 32768
const MAX_REPORTS_PER_REQUEST = 5
const MAX_DEDUP_ENTRIES = 64
const DEDUP_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const DEFAULT_DEBOUNCE_MS = 45 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15 * 1000
const DEFAULT_RETRY_BASE_MS = 60 * 1000
const DEFAULT_RETRY_MAX_MS = 30 * 60 * 1000

const HASH64_RE = /^[0-9a-f]{64}$/
const BUILD_ID_RE = /^[0-9]{4,20}$/
const FINGERPRINT_RE = /^[a-z0-9:._-]{8,80}$/
const STEAM_FINGERPRINT_RE = /^steam:build:[0-9]{4,20}$/
const STANDALONE_FINGERPRINT_RE = /^standalone:(?:[0-9a-f]{12}|noexe):[0-9a-f]{12}$/
const EPIC_FINGERPRINT_RE = /^epic:(?:[0-9a-f]{12}|noexe):[0-9a-f]{12}$/
const RELEASE_ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const TABLE_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/
const MARKET_FAILURE_CODE_RE = /^[A-Za-z0-9:._-]{1,120}$/

export const ALLOWED_CLIENT_KINDS = Object.freeze(['steam', 'standalone', 'epic'])
export const ALLOWED_TRIGGER_REASONS = Object.freeze([
  'version_newer_than_dictionary',
  'active_localization_overwritten',
  'dat_schema_mismatch',
  'market_binary_updated'
])
export const ALLOWED_SCHEMA_STATUSES = Object.freeze([
  'compatible',
  'schema_mismatch',
  'check_deferred'
])
export const ALLOWED_MARKET_STATUSES = Object.freeze([
  'compatible',
  'incompatible',
  'not_applicable',
  'not_checked'
])
export const ALLOWED_DETECTION_SOURCES = Object.freeze([
  'startup_check',
  'page_inspect',
  'apply_scan',
  'market_poll'
])

const ALLOWED_CLIENT_KIND_SET = new Set(ALLOWED_CLIENT_KINDS)
const ALLOWED_TRIGGER_REASON_SET = new Set(ALLOWED_TRIGGER_REASONS)
const ALLOWED_SCHEMA_STATUS_SET = new Set(ALLOWED_SCHEMA_STATUSES)
const ALLOWED_MARKET_STATUS_SET = new Set(ALLOWED_MARKET_STATUSES)
const ALLOWED_DETECTION_SOURCE_SET = new Set(ALLOWED_DETECTION_SOURCES)

// 双端隐私硬拦截（严格对齐契约 v1.0）
const FORBIDDEN_PRIVACY_PATTERNS = [
  /[A-Za-z]:[\\/]/,
  /(?:^|[\s"'`])\\\\[^\s\\]+\\/,
  /[\\/]Users[\\/]/i,
  /[\\/]home[\\/]/i,
  /~(?:price|b\/o)\b/i,
  /^\s*Note:\s/im,
  /\.\./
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

function normalizeHash64(value) {
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  return HASH64_RE.test(lower) ? lower : null
}

function normalizeBuildId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return BUILD_ID_RE.test(trimmed) ? trimmed : null
}

function normalizeReleaseId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || containsForbiddenPrivacyText(trimmed)) return null
  return RELEASE_ID_RE.test(trimmed) ? trimmed : null
}

function normalizeMarketFailureCode(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || containsForbiddenPrivacyText(trimmed)) return null
  return MARKET_FAILURE_CODE_RE.test(trimmed) ? trimmed : null
}

/**
 * 构造并校验单条符合契约 v1.0 的脱敏报告；不合法或触发隐私拦截返回 null。
 * 严格白名单字段，不透传任何未声明属性。
 */
export function buildSanitizedLocalizationVersionReport(input = {}) {
  if (!input || typeof input !== 'object') return null

  const clientKind = ALLOWED_CLIENT_KIND_SET.has(input.clientKind) ? input.clientKind : null
  if (!clientKind) return null

  const rawBuildId = clientKind === 'steam' ? normalizeBuildId(input.buildId) : null
  if (clientKind === 'steam' && !rawBuildId) return null

  const versionFingerprint = typeof input.versionFingerprint === 'string'
    ? input.versionFingerprint.trim().toLowerCase()
    : ''
  if (!FINGERPRINT_RE.test(versionFingerprint)) return null
  if (clientKind === 'steam') {
    if (!STEAM_FINGERPRINT_RE.test(versionFingerprint) || versionFingerprint !== `steam:build:${rawBuildId}`) {
      return null
    }
  } else if (clientKind === 'epic') {
    if (!EPIC_FINGERPRINT_RE.test(versionFingerprint)) return null
  } else if (!STANDALONE_FINGERPRINT_RE.test(versionFingerprint)) {
    return null
  }

  const detectedGameVersion = normalizeDetectedGameVersion(input.detectedGameVersion)
  const executableSha256 = normalizeHash64(input.executableSha256)
  const officialIndexHash = normalizeHash64(input.officialIndexHash)
  const dictionaryReleaseId = normalizeReleaseId(input.dictionaryReleaseId)
  const dictionaryGameVersion = normalizeDetectedGameVersion(input.dictionaryGameVersion)
  const marketBaselineBuildId = clientKind === 'steam'
    ? normalizeBuildId(input.marketBaselineBuildId)
    : null

  const triggerReasons = [...new Set(
    (Array.isArray(input.triggerReasons) ? input.triggerReasons : [])
      .filter(reason => ALLOWED_TRIGGER_REASON_SET.has(reason))
  )].slice(0, 4)
  if (triggerReasons.length === 0) return null

  const localizationSchemaStatus = ALLOWED_SCHEMA_STATUS_SET.has(input.localizationSchemaStatus)
    ? input.localizationSchemaStatus
    : null
  if (!localizationSchemaStatus) return null

  const mismatchedTables = [...new Set(
    (Array.isArray(input.mismatchedTables) ? input.mismatchedTables : [])
      .map(name => (typeof name === 'string' ? name.trim() : ''))
      .filter(name => name && TABLE_NAME_RE.test(name) && !containsForbiddenPrivacyText(name))
  )].slice(0, 20)

  const marketCompatibilityStatus = clientKind !== 'steam'
    ? 'not_applicable'
    : (ALLOWED_MARKET_STATUS_SET.has(input.marketCompatibilityStatus) ? input.marketCompatibilityStatus : null)
  if (!marketCompatibilityStatus) return null

  const marketFailureCode = marketCompatibilityStatus === 'incompatible'
    ? (normalizeMarketFailureCode(input.marketFailureCode) || 'pe_layout_invalid')
    : null

  const detectionSource = ALLOWED_DETECTION_SOURCE_SET.has(input.detectionSource)
    ? input.detectionSource
    : null
  if (!detectionSource) return null

  const report = {
    clientKind,
    versionFingerprint,
    detectedGameVersion,
    buildId: rawBuildId,
    executableSha256,
    officialIndexHash,
    dictionaryReleaseId,
    dictionaryGameVersion,
    marketBaselineBuildId,
    triggerReasons,
    localizationSchemaStatus,
    mismatchedTables,
    marketCompatibilityStatus,
    marketFailureCode,
    detectionSource
  }

  if (deepContainsForbiddenPrivacy(report)) return null
  return report
}

function fitReportsWithinByteLimit({ schemaVersion, runtimeMode, clientVersion, reports }) {
  const selected = []
  for (const item of reports.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const candidate = [...selected, item]
    const bytes = Buffer.byteLength(
      JSON.stringify({ schemaVersion, runtimeMode, clientVersion, reports: candidate }),
      'utf8'
    )
    if (bytes <= MAX_BODY_BYTES) {
      selected.push(item)
      continue
    }
    if (selected.length === 0) {
      const trimmed = structuredClone(item)
      while (trimmed.mismatchedTables.length > 0) {
        trimmed.mismatchedTables.pop()
        const size = Buffer.byteLength(
          JSON.stringify({ schemaVersion, runtimeMode, clientVersion, reports: [trimmed] }),
          'utf8'
        )
        if (size <= MAX_BODY_BYTES) return [trimmed]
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

export class LocalizationVersionTelemetryReporter {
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
      ? path.join(this.userDataPath, 'feedback', 'localization-version-telemetry-state.json')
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
    return [
      report.clientKind,
      report.versionFingerprint,
      report.detectedGameVersion || 'unknown',
      report.dictionaryReleaseId || 'none',
      report.localizationSchemaStatus,
      report.marketCompatibilityStatus
    ].join('|')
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
      schemaVersion: SCHEMA_VERSION,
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
    const report = buildSanitizedLocalizationVersionReport(rawInput)
    if (!report) return { queued: false, reason: 'invalid_or_redacted' }

    const key = this.dedupKeyFor(report)
    this.pruneSentKeys()
    if (this.sentKeys.has(key)) {
      return { queued: false, reason: 'deduplicated', key }
    }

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
    const mergedReasons = [...new Set([...base.triggerReasons, ...incoming.triggerReasons])].slice(0, 4)
    const mergedTables = [...new Set([...base.mismatchedTables, ...incoming.mismatchedTables])].slice(0, 20)
    return {
      ...base,
      executableSha256: incoming.executableSha256 || base.executableSha256,
      officialIndexHash: incoming.officialIndexHash || base.officialIndexHash,
      dictionaryGameVersion: incoming.dictionaryGameVersion || base.dictionaryGameVersion,
      marketBaselineBuildId: incoming.marketBaselineBuildId || base.marketBaselineBuildId,
      marketFailureCode: incoming.marketFailureCode || base.marketFailureCode,
      triggerReasons: mergedReasons,
      mismatchedTables: mergedTables,
      detectionSource: incoming.detectionSource || base.detectionSource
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
      for (const [key, ref] of entries) {
        if (this.pendingByKey.get(key) === ref) this.pendingByKey.delete(key)
      }
      return { sent: 0, dropped: entries.length }
    }

    const sentKeys = batch.map(report => this.dedupKeyFor(report))
    const sentRefs = new Map(sentKeys.map(key => [key, this.pendingByKey.get(key)]))

    const bodyObject = {
      schemaVersion: SCHEMA_VERSION,
      runtimeMode: this.runtimeMode,
      clientVersion: this.clientVersion,
      reports: batch
    }
    if (deepContainsForbiddenPrivacy(bodyObject)) {
      for (const key of sentKeys) {
        if (this.pendingByKey.get(key) === sentRefs.get(key)) this.pendingByKey.delete(key)
      }
      return { sent: 0, blockedByPrivacy: true }
    }

    const bodyText = JSON.stringify(bodyObject)
    const url = feedbackApiUrl(this.config, '/localization-version-reports')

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
          redirect: 'error',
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
          if (this.pendingByKey.get(key) === sentRefs.get(key)) {
            this.pendingByKey.delete(key)
            this.sentKeys.set(key, ts)
          }
        }
        this.retryAttempt = 0
        await this.persistState()
        if (this.pendingByKey.size > 0) this._scheduleDebounce()
        let json = null
        try { json = await response.json() } catch { /* ignore non-json */ }
        return { sent: batch.length, status, response: json }
      }

      if (status === 400 || status === 422) {
        for (const key of sentKeys) {
          if (this.pendingByKey.get(key) === sentRefs.get(key)) {
            this.pendingByKey.delete(key)
          }
        }
        this.retryAttempt = 0
        if (this.pendingByKey.size > 0) this._scheduleDebounce()
        return { sent: 0, dropped: batch.length, status }
      }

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
