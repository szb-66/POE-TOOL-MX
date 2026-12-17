/**
 * Purpose: 正式版匿名功能使用统计本地持久化与批量幂等上报服务。
 * Inputs: FeedbackAuthClient、FEEDBACK_CONFIG、runtimeMode、appVersion、userDataPath 及区服读取函数。
 * Outputs: FeatureUsageStateStore 与 FeatureUsageService（按自然日+区服+功能累加总次数并幂等同步）。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ALLOWED_FEATURE_IDS,
  ALLOWED_FEATURE_SERVER_MODES,
  MAX_DAILY_FEATURE_COUNT,
  normalizeFeatureServerMode
} from '../../../shared/featureUsageCatalog.js'
import { beijingDate } from '../dailyUsage/service.js'
import {
  FEEDBACK_CONFIG,
  FEEDBACK_SERVICE_ID,
  feedbackApiUrl,
  feedbackBaseUrl,
  isDailyUsageConfigured
} from '../feedback/config.js'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const DEFAULT_RETENTION_DAYS = 7
const DEFAULT_STARTUP_FLUSH_DELAY_MS = 8_000
const DEFAULT_DEBOUNCE_FLUSH_MS = 45_000
const DEFAULT_PERIODIC_CHECK_MS = 5 * 60_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 1_500
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_SHUTDOWN_FLUSH_TIMEOUT_MS = 1_200
const DEFAULT_MAX_BATCH_SIZE = 50
const DEFAULT_RETRY_BASE_DELAY_MS = 60_000
const DEFAULT_RETRY_MAX_DELAY_MS = 30 * 60_000

function featureUsageOriginHash(config = FEEDBACK_CONFIG) {
  let source = ''
  try {
    source = feedbackBaseUrl(config)
  } catch {
    source = String(config?.baseUrl || '').trim()
  }
  return createHash('sha256').update(source).digest('hex').slice(0, 16)
}

function entryKey(usageDate, serverMode, featureId) {
  return `${usageDate}|${serverMode}|${featureId}`
}

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegativeNumber(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function clampTotalCount(value) {
  const num = Math.trunc(Number(value))
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.min(MAX_DAILY_FEATURE_COUNT, num)
}

function sanitizeStoredEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const usageDate = String(raw.usageDate || raw.usage_date || '').trim()
  if (!DATE_PATTERN.test(usageDate)) return null
  const serverMode = String(raw.serverMode || raw.server_mode || '').trim().toLowerCase()
  if (!ALLOWED_FEATURE_SERVER_MODES.has(serverMode)) return null
  const featureId = String(raw.featureId || raw.feature_id || '').trim()
  if (!ALLOWED_FEATURE_IDS.has(featureId)) return null
  const totalCount = clampTotalCount(raw.totalCount ?? raw.total_count)
  if (totalCount <= 0) return null
  const syncedRaw = Math.trunc(Number(raw.syncedCount ?? raw.synced_count ?? 0))
  const syncedCount = Number.isFinite(syncedRaw) ? Math.max(0, Math.min(totalCount, syncedRaw)) : 0
  return { usageDate, serverMode, featureId, totalCount, syncedCount }
}

export function retentionCutoffBeijingDate(now = Date.now(), retentionDays = DEFAULT_RETENTION_DAYS) {
  const days = Math.max(1, Math.trunc(Number(retentionDays) || DEFAULT_RETENTION_DAYS))
  return beijingDate(now - (days - 1) * DAY_MS)
}

export class FeatureUsageStateStore {
  constructor({ userDataPath, config = FEEDBACK_CONFIG, fs = { mkdir, readFile, rename, writeFile, rm } }) {
    this.directory = path.join(userDataPath, 'feedback')
    const originHash = featureUsageOriginHash(config)
    this.filePath = path.join(this.directory, `feature-usage-state-${FEEDBACK_SERVICE_ID}-${originHash}.json`)
    this.fs = fs
  }

  async read() {
    try {
      const rawText = await this.fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(rawText)
      const list = Array.isArray(parsed?.entries)
        ? parsed.entries
        : (parsed?.entries && typeof parsed.entries === 'object' ? Object.values(parsed.entries) : [])
      const entries = new Map()
      for (const item of list) {
        const sanitized = sanitizeStoredEntry(item)
        if (!sanitized) continue
        const key = entryKey(sanitized.usageDate, sanitized.serverMode, sanitized.featureId)
        const existing = entries.get(key)
        if (existing) {
          existing.totalCount = Math.min(MAX_DAILY_FEATURE_COUNT, Math.max(existing.totalCount, sanitized.totalCount))
          existing.syncedCount = Math.min(existing.totalCount, Math.max(existing.syncedCount, sanitized.syncedCount))
        } else {
          entries.set(key, sanitized)
        }
      }
      return entries
    } catch {
      return new Map()
    }
  }

  async write(entries) {
    const serializedEntries = []
    const iterable = entries instanceof Map ? entries.values() : (Array.isArray(entries) ? entries : [])
    for (const item of iterable) {
      const sanitized = sanitizeStoredEntry(item)
      if (sanitized) serializedEntries.push(sanitized)
    }
    serializedEntries.sort((a, b) => (
      a.usageDate.localeCompare(b.usageDate) ||
      a.serverMode.localeCompare(b.serverMode) ||
      a.featureId.localeCompare(b.featureId)
    ))
    await this.fs.mkdir(this.directory, { recursive: true })
    const temporaryPath = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`
    try {
      const payload = JSON.stringify({ version: 1, entries: serializedEntries }, null, 2)
      await this.fs.writeFile(temporaryPath, `${payload}\n`, { encoding: 'utf8', mode: 0o600 })
      await this.fs.rename(temporaryPath, this.filePath)
    } catch (error) {
      await this.fs.rm?.(temporaryPath, { force: true }).catch(() => { /* 清理临时文件失败不影响写入错误传播 */ })
      throw error
    }
  }
}

export class FeatureUsageService {
  constructor({
    config = FEEDBACK_CONFIG,
    auth,
    appVersion = '',
    runtimeMode,
    userDataPath = '',
    getServerMode = () => 'cn',
    stateStore = userDataPath ? new FeatureUsageStateStore({ userDataPath, config }) : null,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    scheduler = globalThis,
    timers = globalThis,
    startupFlushDelayMs = DEFAULT_STARTUP_FLUSH_DELAY_MS,
    debounceFlushMs = DEFAULT_DEBOUNCE_FLUSH_MS,
    periodicCheckMs = DEFAULT_PERIODIC_CHECK_MS,
    persistDebounceMs = DEFAULT_PERSIST_DEBOUNCE_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    shutdownFlushTimeoutMs = DEFAULT_SHUTDOWN_FLUSH_TIMEOUT_MS,
    maxBatchSize = DEFAULT_MAX_BATCH_SIZE,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
    retentionDays = DEFAULT_RETENTION_DAYS,
    onRecorded = null
  }) {
    this.config = config
    this.auth = auth
    this.appVersion = String(appVersion || '')
    this.runtimeMode = runtimeMode
    this.getServerMode = typeof getServerMode === 'function' ? getServerMode : () => 'cn'
    this.onRecorded = typeof onRecorded === 'function' ? onRecorded : null
    this.stateStore = stateStore
    this.fetch = fetchImpl
    this.now = now
    this.scheduler = scheduler
    this.timers = timers
    this.startupFlushDelayMs = nonNegativeNumber(startupFlushDelayMs, DEFAULT_STARTUP_FLUSH_DELAY_MS)
    this.debounceFlushMs = nonNegativeNumber(debounceFlushMs, DEFAULT_DEBOUNCE_FLUSH_MS)
    this.periodicCheckMs = positiveNumber(periodicCheckMs, DEFAULT_PERIODIC_CHECK_MS)
    this.persistDebounceMs = nonNegativeNumber(persistDebounceMs, DEFAULT_PERSIST_DEBOUNCE_MS)
    this.requestTimeoutMs = positiveNumber(requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS)
    this.shutdownFlushTimeoutMs = positiveNumber(shutdownFlushTimeoutMs, DEFAULT_SHUTDOWN_FLUSH_TIMEOUT_MS)
    this.maxBatchSize = Math.max(1, Math.min(50, Math.trunc(Number(maxBatchSize) || DEFAULT_MAX_BATCH_SIZE)))
    this.retryBaseDelayMs = positiveNumber(retryBaseDelayMs, DEFAULT_RETRY_BASE_DELAY_MS)
    this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, positiveNumber(retryMaxDelayMs, DEFAULT_RETRY_MAX_DELAY_MS))
    this.retentionDays = Math.max(1, Math.trunc(Number(retentionDays) || DEFAULT_RETENTION_DAYS))

    this.entries = new Map()
    this.started = false
    this.loaded = false
    this.loadPromise = null
    this.stateDirty = false
    this.persistPromise = null
    this.inFlight = null
    this.activeController = null
    this.retryAttempt = 0

    this.startupTimer = null
    this.debounceTimer = null
    this.retryTimer = null
    this.periodicTimer = null
    this.persistTimer = null
  }

  isEnabled() {
    return this.runtimeMode === 'packaged' && isDailyUsageConfigured(this.config)
  }

  resolveServerMode(serverMode) {
    let fallback = 'cn'
    try {
      fallback = normalizeFeatureServerMode(this.getServerMode(), 'cn')
    } catch {
      fallback = 'cn'
    }
    return normalizeFeatureServerMode(serverMode, fallback)
  }

  pruneExpiredEntries(referenceNow = this.now()) {
    const cutoff = retentionCutoffBeijingDate(referenceNow, this.retentionDays)
    let pruned = false
    for (const [key, entry] of this.entries.entries()) {
      if (entry.usageDate < cutoff) {
        this.entries.delete(key)
        pruned = true
      }
    }
    if (pruned) this.stateDirty = true
    return pruned
  }

  ensureLoaded() {
    if (this.loaded) return Promise.resolve()
    if (!this.stateStore) {
      this.loaded = true
      return Promise.resolve()
    }
    if (!this.loadPromise) {
      this.loadPromise = Promise.resolve()
        .then(() => this.stateStore.read())
        .then((diskEntries) => {
          if (diskEntries instanceof Map) {
            for (const [key, diskEntry] of diskEntries.entries()) {
              const current = this.entries.get(key)
              if (current) {
                current.totalCount = Math.min(MAX_DAILY_FEATURE_COUNT, diskEntry.totalCount + current.totalCount)
                current.syncedCount = Math.min(current.totalCount, Math.max(diskEntry.syncedCount, current.syncedCount))
              } else {
                this.entries.set(key, { ...diskEntry })
              }
            }
          }
          const pruned = this.pruneExpiredEntries()
          this.loaded = true
          if (pruned) this.schedulePersist()
        })
        .catch(() => {
          this.loaded = true
        })
        .finally(() => {
          this.loadPromise = null
        })
    }
    return this.loadPromise
  }

  start() {
    if (this.started) return true
    if (!this.isEnabled()) return false
    this.started = true
    void this.ensureLoaded()
    this.scheduleStartupFlush()
    this.schedulePeriodicCheck()
    return true
  }

  record({ featureId, serverMode, count = 1 } = {}) {
    if (!this.isEnabled()) return false
    if (typeof featureId !== 'string' || !ALLOWED_FEATURE_IDS.has(featureId)) return false
    const increment = Math.trunc(Number(count))
    if (!Number.isFinite(increment) || increment <= 0) return false

    const resolvedServerMode = this.resolveServerMode(serverMode)
    const usageDate = beijingDate(this.now())
    const key = entryKey(usageDate, resolvedServerMode, featureId)
    const existing = this.entries.get(key)
    if (existing) {
      existing.totalCount = Math.min(MAX_DAILY_FEATURE_COUNT, existing.totalCount + increment)
    } else {
      this.entries.set(key, {
        usageDate,
        serverMode: resolvedServerMode,
        featureId,
        totalCount: Math.min(MAX_DAILY_FEATURE_COUNT, increment),
        syncedCount: 0
      })
    }

    this.stateDirty = true
    this.schedulePersist()
    if (this.started) this.scheduleDebounceFlush()
    try {
      this.onRecorded?.({ featureId, serverMode: resolvedServerMode, count: increment })
    } catch {
      // 联动回调失败不影响功能使用统计主流程
    }
    return true
  }

  getDirtyEntries() {
    const dirty = []
    for (const entry of this.entries.values()) {
      if (entry.totalCount > entry.syncedCount) dirty.push(entry)
    }
    dirty.sort((a, b) => (
      a.usageDate.localeCompare(b.usageDate) ||
      a.serverMode.localeCompare(b.serverMode) ||
      a.featureId.localeCompare(b.featureId)
    ))
    return dirty
  }

  scheduleStartupFlush() {
    if (!this.started) return
    if (this.startupTimer !== null) this.scheduler.clearTimeout(this.startupTimer)
    this.startupTimer = this.scheduler.setTimeout(() => {
      this.startupTimer = null
      if (!this.started) return
      void this.flush()
    }, this.startupFlushDelayMs)
    this.startupTimer?.unref?.()
  }

  scheduleDebounceFlush() {
    if (!this.started) return
    if (this.debounceTimer !== null) return
    this.debounceTimer = this.scheduler.setTimeout(() => {
      this.debounceTimer = null
      if (!this.started) return
      void this.flush()
    }, this.debounceFlushMs)
    this.debounceTimer?.unref?.()
  }

  schedulePeriodicCheck() {
    if (!this.started) return
    if (this.periodicTimer !== null) this.scheduler.clearTimeout(this.periodicTimer)
    this.periodicTimer = this.scheduler.setTimeout(() => {
      this.periodicTimer = null
      if (!this.started) return
      this.pruneExpiredEntries()
      if (this.getDirtyEntries().length > 0 && this.retryTimer === null) {
        void this.flush().finally(() => {
          if (this.started) this.schedulePeriodicCheck()
        })
      } else {
        this.schedulePeriodicCheck()
      }
    }, this.periodicCheckMs)
    this.periodicTimer?.unref?.()
  }

  scheduleRetry() {
    if (!this.started || this.retryTimer !== null) return
    const delay = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * (2 ** this.retryAttempt))
    this.retryAttempt = Math.min(this.retryAttempt + 1, 10)
    this.retryTimer = this.scheduler.setTimeout(() => {
      this.retryTimer = null
      if (!this.started) return
      void this.flush()
    }, delay)
    this.retryTimer?.unref?.()
  }

  schedulePersist() {
    if (!this.stateStore) return
    if (this.persistTimer !== null) return
    this.persistTimer = this.timers.setTimeout(() => {
      this.persistTimer = null
      void this.persistNow()
    }, this.persistDebounceMs)
    this.persistTimer?.unref?.()
  }

  persistNow() {
    if (!this.stateStore) return Promise.resolve(false)
    if (this.persistTimer !== null) {
      this.timers.clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (!this.stateDirty) return this.persistPromise || Promise.resolve(false)
    const run = async () => {
      if (!this.loaded) {
        await this.ensureLoaded()
      }
      while (this.stateDirty) {
        if (this.persistTimer !== null) {
          this.timers.clearTimeout(this.persistTimer)
          this.persistTimer = null
        }
        this.stateDirty = false
        try {
          await this.stateStore.write(this.entries)
        } catch {
          // 落盘失败不阻断业务，保留内存数据供后续重试写盘
          this.stateDirty = true
          return false
        }
      }
      return true
    }
    const previous = this.persistPromise || Promise.resolve()
    const current = previous.then(run, run)
    this.persistPromise = current.finally(() => {
      if (this.persistPromise === current) this.persistPromise = null
    })
    return current
  }

  flush({ timeoutMs = this.requestTimeoutMs, drainAll = true } = {}) {
    if (!this.isEnabled()) return Promise.resolve(false)
    if (this.inFlight) return this.inFlight
    const operation = this.performFlush({ timeoutMs, drainAll })
      .catch(() => false)
      .finally(() => {
        if (this.inFlight === operation) this.inFlight = null
      })
    this.inFlight = operation
    return operation
  }

  async performFlush({ timeoutMs, drainAll }) {
    await this.ensureLoaded()
    this.pruneExpiredEntries()

    let syncedAny = false
    while (true) {
      const dirty = this.getDirtyEntries()
      if (dirty.length === 0) {
        this.retryAttempt = 0
        if (this.stateDirty) await this.persistNow()
        return syncedAny
      }
      const batch = dirty.slice(0, this.maxBatchSize)
      const snapshot = batch.map(entry => ({
        key: entryKey(entry.usageDate, entry.serverMode, entry.featureId),
        usage_date: entry.usageDate,
        server_mode: entry.serverMode,
        feature_id: entry.featureId,
        total_count: entry.totalCount
      }))
      const ok = await this.sendBatchWithTimeout(snapshot, timeoutMs)
      if (!ok) {
        if (this.stateDirty) await this.persistNow()
        if (this.started) this.scheduleRetry()
        return false
      }
      syncedAny = true
      this.retryAttempt = 0
      if (this.retryTimer !== null) {
        this.scheduler.clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      for (const sent of snapshot) {
        const current = this.entries.get(sent.key)
        if (current) {
          current.syncedCount = Math.min(current.totalCount, Math.max(current.syncedCount, sent.total_count))
        }
      }
      this.stateDirty = true
      await this.persistNow()

      if (!drainAll) break
      if (this.getDirtyEntries().length === 0) break
    }
    return syncedAny
  }

  async sendBatchWithTimeout(snapshot, timeoutMs) {
    const effectiveTimeout = positiveNumber(timeoutMs, this.requestTimeoutMs)
    const controller = new AbortController()
    this.activeController = controller
    let timeout = null
    const timeoutPromise = new Promise(resolve => {
      timeout = this.timers.setTimeout(() => {
        controller.abort()
        resolve(false)
      }, effectiveTimeout)
      timeout?.unref?.()
    })
    try {
      return await Promise.race([
        this.sendBatchAttempt(snapshot, controller.signal).catch(() => false),
        timeoutPromise
      ])
    } finally {
      if (timeout !== null) this.timers.clearTimeout(timeout)
      if (this.activeController === controller) this.activeController = null
    }
  }

  async sendBatchAttempt(snapshot, signal) {
    let session = await this.auth.getSession({ signal })
    if (signal.aborted || !session?.accessToken) return false
    const body = JSON.stringify({
      runtime_mode: 'packaged',
      app_version: this.appVersion,
      entries: snapshot.map(({ usage_date, server_mode, feature_id, total_count }) => ({
        usage_date,
        server_mode,
        feature_id,
        total_count
      }))
    })
    let response = await this.postFeatureUsage(session.accessToken, body, signal)
    if (response?.status === 401) {
      this.auth.invalidate()
      session = await this.auth.getSession({ force: true, signal })
      if (signal.aborted || !session?.accessToken) return false
      response = await this.postFeatureUsage(session.accessToken, body, signal)
    }
    return Boolean(response?.ok)
  }

  postFeatureUsage(accessToken, body, signal) {
    return this.fetch(
      feedbackApiUrl(this.config, '/feature-usage'),
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body
      }
    )
  }

  clearTimers() {
    if (this.startupTimer !== null) {
      this.scheduler.clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.debounceTimer !== null) {
      this.scheduler.clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer !== null) {
      this.scheduler.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.periodicTimer !== null) {
      this.scheduler.clearTimeout(this.periodicTimer)
      this.periodicTimer = null
    }
    if (this.persistTimer !== null) {
      this.timers.clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
  }

  async stop() {
    this.started = false
    this.clearTimers()
    if (!this.isEnabled()) return false

    // 若有正在进行的常规请求，先取消以免在退出窗口内排队占满时间
    if (this.activeController) {
      this.activeController.abort()
      this.activeController = null
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => false)
    }

    await this.ensureLoaded()
    this.pruneExpiredEntries()
    if (this.stateDirty) {
      await this.persistNow()
    }
    if (this.getDirtyEntries().length === 0) return false

    const flushed = await this.flush({
      timeoutMs: this.shutdownFlushTimeoutMs,
      drainAll: false
    })
    if (this.stateDirty) {
      await this.persistNow()
    }
    return flushed
  }
}
