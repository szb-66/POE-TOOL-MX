/**
 * Purpose: 正式版新手里程碑、匿名错误枚举计数与环境参数本地持久化及批量幂等上报服务（Item 232）。
 * Inputs: FeedbackAuthClient、FEEDBACK_CONFIG、runtimeMode、clientVersion、userDataPath 及可选环境采集函数。
 * Outputs: OnboardingTelemetryStateStore 与 OnboardingTelemetryService（上报至 POST /api/client/v1/onboarding）。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isValidFeatureId } from '../../../shared/featureUsageCatalog.js'
import {
  ALLOWED_ONBOARDING_CLIENT_KINDS,
  ALLOWED_ONBOARDING_DISPLAY_MODES,
  ALLOWED_ONBOARDING_ERROR_CODES,
  ALLOWED_ONBOARDING_MILESTONE_EVENTS,
  MAX_DAILY_ONBOARDING_ERROR_COUNT,
  isValidOnboardingErrorCode,
  isValidOnboardingMilestoneEvent,
  normalizeOnboardingClientKind,
  normalizeOnboardingDisplayMode,
  normalizeOnboardingGameLanguage,
  normalizeScreenResolution
} from '../../../shared/onboardingTelemetryCatalog.js'
import { beijingDate } from '../dailyUsage/service.js'
import { isShortcutTriggerReason, sanitizeShortcutTriggerEvent } from './shortcutTrigger.js'
import { detectionFeature, probeGameDetection, sanitizeDetectionEvent } from './gameDetection.js'
import { sanitizePriceCheckFailureEvent } from './priceCheckFailure.js'
import { sanitizeShortcutRegistrationEvent } from './shortcutRegistration.js'
import {
  FEEDBACK_CONFIG,
  FEEDBACK_SERVICE_ID,
  feedbackApiUrl,
  feedbackBaseUrl,
  isDailyUsageConfigured
} from '../feedback/config.js'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const DEFAULT_RETENTION_DAYS = 14
const DEFAULT_STARTUP_FLUSH_DELAY_MS = 10_000
const DEFAULT_DEBOUNCE_FLUSH_MS = 45_000
const DEFAULT_PERIODIC_CHECK_MS = 5 * 60_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 1_500
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_SHUTDOWN_FLUSH_TIMEOUT_MS = 1_200
const DEFAULT_MAX_ERROR_BATCH_SIZE = 50
const DEFAULT_RETRY_BASE_DELAY_MS = 60_000
const DEFAULT_RETRY_MAX_DELAY_MS = 30 * 60_000
const MAX_QUEUED_EVENTS = 1000
const MAX_EVENT_BATCH = 50
const MAX_BODY_BYTES = 32 * 1024
const MAX_SAFE_BODY_BYTES = 30 * 1024
const DEFAULT_PRICE_CHECK_FAILURE_THROTTLE_MS = 5_000
const DEFAULT_OCR_COOLDOWN_MS = 60_000
const DEFAULT_OCR_MAX_PER_MODULE_PER_SESSION = 10
const CANCELLED_ELEVATION_REASONS = new Set([
  'elevation_cancelled',
  'user_cancelled',
  'uac_cancelled',
  'uac_cancelled_for_pid',
  'cancelled',
  'canceled'
])
const EVENT_RECEIPT_KEYS = Object.freeze({
  game_detection_events: 'acceptedGameDetectionEventIds',
  shortcut_trigger_events: 'acceptedShortcutTriggerEventIds',
  price_check_failure_events: 'acceptedPriceCheckFailureEventIds',
  shortcut_registration_events: 'acceptedShortcutRegistrationEventIds'
})

function eventQueue(items, sanitize = sanitizeDetectionEvent) {
  const queue = new Map()
  for (const item of items) {
    const event = sanitize(item)
    if (event) queue.set(event.event_id, event)
    if (queue.size >= MAX_QUEUED_EVENTS) break
  }
  return queue
}

function onboardingOriginHash(config = FEEDBACK_CONFIG) {
  let source = ''
  try {
    source = feedbackBaseUrl(config)
  } catch {
    source = String(config?.baseUrl || '').trim()
  }
  return createHash('sha256').update(source).digest('hex').slice(0, 16)
}

function errorEntryKey(date, code) {
  return `${date}|${code}`
}

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegativeNumber(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function clampErrorCount(value) {
  const num = Math.trunc(Number(value))
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.min(MAX_DAILY_ONBOARDING_ERROR_COUNT, num)
}

function normalizeIsoTimestamp(value, fallbackMs) {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  if (Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  return new Date(fallbackMs).toISOString()
}

function isEarlierIso(a, b) {
  const pa = Date.parse(a)
  const pb = Date.parse(b)
  if (Number.isFinite(pa) && Number.isFinite(pb)) return pa < pb
  return String(a || '') < String(b || '')
}

function sanitizeStoredMilestone(raw) {
  if (!raw || typeof raw !== 'object') return null
  const event = String(raw.event || '').trim()
  if (!ALLOWED_ONBOARDING_MILESTONE_EVENTS.has(event)) return null
  const parsedMs = Date.parse(raw.occurredAt || raw.occurred_at || '')
  if (!Number.isFinite(parsedMs)) return null
  const occurredAt = new Date(parsedMs).toISOString()
  const synced = raw.synced === true
  if (event === 'first_feature_success') {
    const featureKey = String(raw.featureKey || raw.feature_key || '').trim()
    if (!isValidFeatureId(featureKey)) return null
    return { event, occurredAt, featureKey, synced }
  }
  return { event, occurredAt, synced }
}

function sanitizeStoredError(raw) {
  if (!raw || typeof raw !== 'object') return null
  const date = String(raw.date || '').trim()
  if (!DATE_PATTERN.test(date)) return null
  const code = String(raw.code || '').trim()
  if (!ALLOWED_ONBOARDING_ERROR_CODES.has(code)) return null
  const count = clampErrorCount(raw.count)
  if (count <= 0) return null
  const syncedRaw = Math.trunc(Number(raw.syncedCount ?? raw.synced_count ?? 0))
  const syncedCount = Number.isFinite(syncedRaw) ? Math.max(0, Math.min(count, syncedRaw)) : 0
  return { date, code, count, syncedCount }
}

function sanitizeStoredEnvSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null
  const screenResolution = normalizeScreenResolution(raw.screen_resolution ?? raw.screenResolution)
  const gameLanguage = normalizeOnboardingGameLanguage(raw.game_language ?? raw.gameLanguage)
  const isAdmin = typeof (raw.is_admin ?? raw.isAdmin) === 'boolean'
    ? Boolean(raw.is_admin ?? raw.isAdmin)
    : null
  const rawDisplayMode = raw.display_mode ?? raw.displayMode
  const displayMode = rawDisplayMode !== undefined && rawDisplayMode !== null && String(rawDisplayMode).trim()
    ? normalizeOnboardingDisplayMode(rawDisplayMode)
    : null
  const rawClientKind = raw.client_kind ?? raw.clientKind
  const clientKind = rawClientKind !== undefined && rawClientKind !== null && String(rawClientKind).trim()
    ? normalizeOnboardingClientKind(rawClientKind)
    : null
  if (!screenResolution && !gameLanguage && isAdmin === null && !displayMode && !clientKind) return null
  return {
    screen_resolution: screenResolution,
    game_language: gameLanguage,
    is_admin: isAdmin,
    display_mode: displayMode,
    client_kind: clientKind
  }
}

function hasReportableEnvSnapshot(env) {
  if (!env || typeof env !== 'object') return false
  return Boolean(
    normalizeScreenResolution(env.screen_resolution) ||
    normalizeOnboardingGameLanguage(env.game_language) ||
    typeof env.is_admin === 'boolean' ||
    (ALLOWED_ONBOARDING_DISPLAY_MODES.has(env.display_mode) && env.display_mode !== 'unknown') ||
    (ALLOWED_ONBOARDING_CLIENT_KINDS.has(env.client_kind) && env.client_kind !== 'unknown')
  )
}

function buildEnvPayload(env) {
  const payload = {
    display_mode: ALLOWED_ONBOARDING_DISPLAY_MODES.has(env?.display_mode) ? env.display_mode : 'unknown'
  }
  const screenResolution = normalizeScreenResolution(env?.screen_resolution)
  if (screenResolution) payload.screen_resolution = screenResolution
  const gameLanguage = normalizeOnboardingGameLanguage(env?.game_language)
  if (gameLanguage) payload.game_language = gameLanguage
  payload.is_admin = typeof env?.is_admin === 'boolean' ? env.is_admin : null
  if (ALLOWED_ONBOARDING_CLIENT_KINDS.has(env?.client_kind) && env.client_kind !== 'unknown') {
    payload.client_kind = env.client_kind
  }
  return payload
}

function computeEnvSignature(clientVersion, env) {
  const screenResolution = normalizeScreenResolution(env?.screen_resolution)
  const gameLanguage = normalizeOnboardingGameLanguage(env?.game_language)
  const adminPart = typeof env?.is_admin === 'boolean' ? String(env.is_admin) : 'unknown'
  const displayMode = ALLOWED_ONBOARDING_DISPLAY_MODES.has(env?.display_mode) ? env.display_mode : 'unknown'
  const base = `${String(clientVersion || '')}|${screenResolution}|${gameLanguage}|${adminPart}|${displayMode}`
  const clientKind = ALLOWED_ONBOARDING_CLIENT_KINDS.has(env?.client_kind) ? env.client_kind : 'unknown'
  return clientKind !== 'unknown' ? `${base}|${clientKind}` : base
}

export function onboardingRetentionCutoffDate(now = Date.now(), retentionDays = DEFAULT_RETENTION_DAYS) {
  const days = Math.max(1, Math.trunc(Number(retentionDays) || DEFAULT_RETENTION_DAYS))
  return beijingDate(now - (days - 1) * DAY_MS)
}

export class OnboardingTelemetryStateStore {
  constructor({ userDataPath, config = FEEDBACK_CONFIG, fs = { mkdir, readFile, rename, writeFile, rm } }) {
    this.directory = path.join(userDataPath, 'feedback')
    const originHash = onboardingOriginHash(config)
    this.filePath = path.join(this.directory, `onboarding-telemetry-state-${FEEDBACK_SERVICE_ID}-${originHash}.json`)
    this.fs = fs
  }

  async read() {
    const empty = {
      milestones: new Map(),
      errors: new Map(),
      gameDetectionEvents: new Map(),
      shortcutTriggerEvents: new Map(),
      priceCheckFailureEvents: new Map(),
      shortcutRegistrationEvents: new Map(),
      env: { current: null, lastReportedDate: null, lastReportedSignature: null }
    }
    try {
      const rawText = await this.fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(rawText)
      if (!parsed || typeof parsed !== 'object') return empty

      const milestones = new Map()
      const rawMilestones = Array.isArray(parsed.milestones)
        ? parsed.milestones
        : (parsed.milestones && typeof parsed.milestones === 'object' ? Object.values(parsed.milestones) : [])
      for (const item of rawMilestones) {
        const sanitized = sanitizeStoredMilestone(item)
        if (!sanitized) continue
        const existing = milestones.get(sanitized.event)
        if (!existing || (sanitized.synced && !existing.synced) || (!existing.synced && isEarlierIso(sanitized.occurredAt, existing.occurredAt))) {
          milestones.set(sanitized.event, sanitized)
        }
      }

      const errors = new Map()
      const rawErrors = Array.isArray(parsed.errors)
        ? parsed.errors
        : (parsed.errors && typeof parsed.errors === 'object' ? Object.values(parsed.errors) : [])
      for (const item of rawErrors) {
        const sanitized = sanitizeStoredError(item)
        if (!sanitized) continue
        const key = errorEntryKey(sanitized.date, sanitized.code)
        const existing = errors.get(key)
        if (existing) {
          existing.count = Math.min(MAX_DAILY_ONBOARDING_ERROR_COUNT, Math.max(existing.count, sanitized.count))
          existing.syncedCount = Math.min(existing.count, Math.max(existing.syncedCount, sanitized.syncedCount))
        } else {
          errors.set(key, sanitized)
        }
      }

      const rawEnv = parsed.env && typeof parsed.env === 'object' ? parsed.env : {}
      const lastReportedDate = typeof rawEnv.lastReportedDate === 'string' && DATE_PATTERN.test(rawEnv.lastReportedDate)
        ? rawEnv.lastReportedDate
        : null
      const lastReportedSignature = typeof rawEnv.lastReportedSignature === 'string' && rawEnv.lastReportedSignature.trim()
        ? rawEnv.lastReportedSignature.trim()
        : null

      return {
        milestones,
        errors,
        shortcutTriggerEvents: eventQueue(Array.isArray(parsed.shortcutTriggerEvents) ? parsed.shortcutTriggerEvents : [], sanitizeShortcutTriggerEvent),
        gameDetectionEvents: eventQueue(Array.isArray(parsed.gameDetectionEvents) ? parsed.gameDetectionEvents : []),
        priceCheckFailureEvents: eventQueue(Array.isArray(parsed.priceCheckFailureEvents) ? parsed.priceCheckFailureEvents : [], sanitizePriceCheckFailureEvent),
        shortcutRegistrationEvents: eventQueue(Array.isArray(parsed.shortcutRegistrationEvents) ? parsed.shortcutRegistrationEvents : [], sanitizeShortcutRegistrationEvent),
        env: {
          current: sanitizeStoredEnvSnapshot(rawEnv.current),
          lastReportedDate,
          lastReportedSignature
        }
      }
    } catch {
      return empty
    }
  }

  async write({
    milestones,
    errors,
    env,
    gameDetectionEvents = new Map(),
    shortcutTriggerEvents = new Map(),
    priceCheckFailureEvents = new Map(),
    shortcutRegistrationEvents = new Map()
  } = {}) {
    const serializedMilestones = {}
    const milestoneIterable = milestones instanceof Map
      ? milestones.values()
      : (Array.isArray(milestones) ? milestones : Object.values(milestones || {}))
    for (const item of milestoneIterable) {
      const sanitized = sanitizeStoredMilestone(item)
      if (sanitized) serializedMilestones[sanitized.event] = sanitized
    }

    const serializedErrors = []
    const errorIterable = errors instanceof Map
      ? errors.values()
      : (Array.isArray(errors) ? errors : [])
    for (const item of errorIterable) {
      const sanitized = sanitizeStoredError(item)
      if (sanitized) serializedErrors.push(sanitized)
    }
    serializedErrors.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))

    const sanitizedEnvCurrent = sanitizeStoredEnvSnapshot(env?.current)
    const lastReportedDate = typeof env?.lastReportedDate === 'string' && DATE_PATTERN.test(env.lastReportedDate)
      ? env.lastReportedDate
      : null
    const lastReportedSignature = typeof env?.lastReportedSignature === 'string' && env.lastReportedSignature.trim()
      ? env.lastReportedSignature.trim()
      : null

    await this.fs.mkdir(this.directory, { recursive: true })
    const temporaryPath = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`
    try {
      const payload = JSON.stringify({
        version: 1,
        milestones: serializedMilestones,
        errors: serializedErrors,
        shortcutTriggerEvents: [...eventQueue(shortcutTriggerEvents.values(), sanitizeShortcutTriggerEvent).values()],
        gameDetectionEvents: [...eventQueue(gameDetectionEvents.values()).values()],
        priceCheckFailureEvents: [...eventQueue(priceCheckFailureEvents.values(), sanitizePriceCheckFailureEvent).values()],
        shortcutRegistrationEvents: [...eventQueue(shortcutRegistrationEvents.values(), sanitizeShortcutRegistrationEvent).values()],
        env: {
          current: sanitizedEnvCurrent,
          lastReportedDate,
          lastReportedSignature
        }
      }, null, 2)
      await this.fs.writeFile(temporaryPath, `${payload}\n`, { encoding: 'utf8', mode: 0o600 })
      await this.fs.rename(temporaryPath, this.filePath)
    } catch (error) {
      await this.fs.rm?.(temporaryPath, { force: true }).catch(() => { /* 清理临时文件失败不影响写入错误传播 */ })
      throw error
    }
  }
}

export class OnboardingTelemetryService {
  constructor({
    config = FEEDBACK_CONFIG,
    auth,
    clientVersion = '',
    appVersion = '',
    runtimeMode,
    userDataPath = '',
    envProvider = null,
    detectionProbe = probeGameDetection,
    stateStore = userDataPath ? new OnboardingTelemetryStateStore({ userDataPath, config }) : null,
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
    maxErrorBatchSize = DEFAULT_MAX_ERROR_BATCH_SIZE,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
    retentionDays = DEFAULT_RETENTION_DAYS,
    priceCheckFailureThrottleMs = DEFAULT_PRICE_CHECK_FAILURE_THROTTLE_MS,
    ocrCooldownMs = DEFAULT_OCR_COOLDOWN_MS,
    ocrMaxPerModulePerSession = DEFAULT_OCR_MAX_PER_MODULE_PER_SESSION
  }) {
    this.config = config
    this.auth = auth
    this.clientVersion = String(clientVersion || appVersion || '')
    this.runtimeMode = runtimeMode
    this.envProvider = typeof envProvider === 'function' ? envProvider : null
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
    this.maxErrorBatchSize = Math.max(1, Math.min(50, Math.trunc(Number(maxErrorBatchSize) || DEFAULT_MAX_ERROR_BATCH_SIZE)))
    this.retryBaseDelayMs = positiveNumber(retryBaseDelayMs, DEFAULT_RETRY_BASE_DELAY_MS)
    this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, positiveNumber(retryMaxDelayMs, DEFAULT_RETRY_MAX_DELAY_MS))
    this.retentionDays = Math.max(1, Math.trunc(Number(retentionDays) || DEFAULT_RETENTION_DAYS))
    this.priceCheckFailureThrottleMs = nonNegativeNumber(priceCheckFailureThrottleMs, DEFAULT_PRICE_CHECK_FAILURE_THROTTLE_MS)
    this.ocrCooldownMs = nonNegativeNumber(ocrCooldownMs, DEFAULT_OCR_COOLDOWN_MS)
    this.ocrMaxPerModulePerSession = Math.max(1, Math.trunc(Number(ocrMaxPerModulePerSession) || DEFAULT_OCR_MAX_PER_MODULE_PER_SESSION))

    this.milestones = new Map()
    this.errors = new Map()
    this.gameDetectionEvents = new Map()
    this.shortcutTriggerEvents = new Map()
    this.priceCheckFailureEvents = new Map()
    this.shortcutRegistrationEvents = new Map()
    this.priceCheckFailureLastAt = new Map()
    this.ocrModuleLastAt = new Map()
    this.ocrModuleSessionCounts = new Map()
    this.reportedElevationBlocked = new Set()
    this.detectionProbe = detectionProbe
    this.probing = new Set()
    this.probeQueue = []
    this.activeProbes = 0
    // 旧服务端可能分别拒绝新错误码或明细字段，各自退避以免阻塞历史流量。
    this.extensionRetries = {
      game_detection_events: { timer: null, at: 0, failures: 0 },
      shortcut_trigger_events: { timer: null, at: 0, failures: 0 },
      price_check_failure_events: { timer: null, at: 0, failures: 0 },
      shortcut_registration_events: { timer: null, at: 0, failures: 0 },
      triggerCounts: { timer: null, at: 0, failures: 0 }
    }
    this.envCurrent = {
      screen_resolution: '',
      game_language: '',
      is_admin: null,
      display_mode: 'unknown',
      client_kind: 'unknown'
    }
    this.envLastReportedDate = null
    this.envLastReportedSignature = null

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

  pruneExpiredErrors(referenceNow = this.now()) {
    const cutoff = onboardingRetentionCutoffDate(referenceNow, this.retentionDays)
    let pruned = false
    for (const [key, entry] of this.errors.entries()) {
      if (entry.date < cutoff) {
        this.errors.delete(key)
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
        .then((diskState) => {
          if (diskState?.milestones instanceof Map) {
            for (const [event, diskEntry] of diskState.milestones.entries()) {
              const current = this.milestones.get(event)
              if (!current) {
                this.milestones.set(event, { ...diskEntry })
              } else if (diskEntry.synced) {
                // 磁盘已标记同步过：以磁盘权威记录为准，杜绝重启后重复上报
                this.milestones.set(event, { ...diskEntry })
              } else if (isEarlierIso(diskEntry.occurredAt, current.occurredAt)) {
                this.milestones.set(event, { ...diskEntry, synced: false })
              }
            }
          }

          if (diskState?.errors instanceof Map) {
            for (const [key, diskEntry] of diskState.errors.entries()) {
              const current = this.errors.get(key)
              if (current) {
                current.count = Math.min(MAX_DAILY_ONBOARDING_ERROR_COUNT, diskEntry.count + current.count)
                current.syncedCount = Math.min(current.count, Math.max(diskEntry.syncedCount, current.syncedCount))
              } else {
                this.errors.set(key, { ...diskEntry })
              }
            }
          }

          if (diskState?.shortcutTriggerEvents instanceof Map) {
            this.shortcutTriggerEvents = eventQueue([
              ...diskState.shortcutTriggerEvents.values(), ...this.shortcutTriggerEvents.values()
            ], sanitizeShortcutTriggerEvent)
          }

          if (diskState?.gameDetectionEvents instanceof Map) {
            this.gameDetectionEvents = eventQueue([
              ...diskState.gameDetectionEvents.values(), ...this.gameDetectionEvents.values()
            ])
          }

          if (diskState?.priceCheckFailureEvents instanceof Map) {
            this.priceCheckFailureEvents = eventQueue([
              ...diskState.priceCheckFailureEvents.values(), ...this.priceCheckFailureEvents.values()
            ], sanitizePriceCheckFailureEvent)
          }

          if (diskState?.shortcutRegistrationEvents instanceof Map) {
            this.shortcutRegistrationEvents = eventQueue([
              ...diskState.shortcutRegistrationEvents.values(), ...this.shortcutRegistrationEvents.values()
            ], sanitizeShortcutRegistrationEvent)
          }

          if (diskState?.env) {
            if (!this.envLastReportedDate && diskState.env.lastReportedDate) {
              this.envLastReportedDate = diskState.env.lastReportedDate
            }
            if (!this.envLastReportedSignature && diskState.env.lastReportedSignature) {
              this.envLastReportedSignature = diskState.env.lastReportedSignature
            }
            const diskCurrent = diskState.env.current
            if (diskCurrent) {
              if (!this.envCurrent.screen_resolution && diskCurrent.screen_resolution) {
                this.envCurrent.screen_resolution = diskCurrent.screen_resolution
              }
              if (!this.envCurrent.game_language && diskCurrent.game_language) {
                this.envCurrent.game_language = diskCurrent.game_language
              }
              if (this.envCurrent.is_admin === null && typeof diskCurrent.is_admin === 'boolean') {
                this.envCurrent.is_admin = diskCurrent.is_admin
              }
              if (this.envCurrent.display_mode === 'unknown' && diskCurrent.display_mode && diskCurrent.display_mode !== 'unknown') {
                this.envCurrent.display_mode = diskCurrent.display_mode
              }
              if (this.envCurrent.client_kind === 'unknown' && diskCurrent.client_kind && diskCurrent.client_kind !== 'unknown') {
                this.envCurrent.client_kind = diskCurrent.client_kind
              }
            }
          }

          const pruned = this.pruneExpiredErrors()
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

  recordMilestone(event, { featureKey, occurredAt } = {}) {
    if (!this.isEnabled()) return false
    if (!isValidOnboardingMilestoneEvent(event)) return false
    if (this.milestones.has(event)) return false

    const entry = {
      event,
      occurredAt: normalizeIsoTimestamp(occurredAt, this.now()),
      synced: false
    }
    if (event === 'first_feature_success') {
      const normalizedKey = String(featureKey || '').trim()
      if (!isValidFeatureId(normalizedKey)) return false
      entry.featureKey = normalizedKey
    }

    this.milestones.set(event, entry)
    this.stateDirty = true
    this.schedulePersist()
    if (this.started) this.scheduleDebounceFlush()
    return true
  }

  recordShortcutTriggerFailure(key, reason) {
    // 明细满队列或版本格式异常时，仍保留日累计。
    if (!isShortcutTriggerReason(reason) || !this.recordError('SHORTCUT_TRIGGER_FAILED')) return false
    if (this.shortcutTriggerEvents.size >= MAX_QUEUED_EVENTS) return false
    const event = sanitizeShortcutTriggerEvent({
      event_id: randomUUID(), occurred_at: new Date(this.now()).toISOString(),
      client_version: this.clientVersion, feature_key: key, reason
    })
    if (!event) return false
    this.shortcutTriggerEvents.set(event.event_id, event)
    return true
  }

  recordPriceCheckFailure({ serverMode = 'cn', stage = 'unknown', reason = 'unknown' } = {}) {
    if (!this.isEnabled()) return false
    if (this.priceCheckFailureEvents.size >= MAX_QUEUED_EVENTS) return false
    const nowMs = this.now()
    const event = sanitizePriceCheckFailureEvent({
      event_id: randomUUID(),
      occurred_at: new Date(nowMs).toISOString(),
      client_version: this.clientVersion,
      server_mode: serverMode,
      stage,
      reason
    })
    if (!event) return false
    const throttleKey = `${event.stage}|${event.reason}`
    const lastAt = this.priceCheckFailureLastAt.get(throttleKey)
    if (lastAt !== undefined && nowMs - lastAt >= 0 && nowMs - lastAt < this.priceCheckFailureThrottleMs) {
      return false
    }
    this.priceCheckFailureLastAt.set(throttleKey, nowMs)
    this.priceCheckFailureEvents.set(event.event_id, event)
    this.stateDirty = true
    this.schedulePersist()
    if (this.started) this.scheduleDebounceFlush()
    return true
  }

  recordShortcutRegistrationFailure({ featureKey = 'unknown', reason = 'unknown', isDefaultKey = false } = {}) {
    if (!this.isEnabled()) return false
    if (this.shortcutRegistrationEvents.size >= MAX_QUEUED_EVENTS) return false
    const event = sanitizeShortcutRegistrationEvent({
      event_id: randomUUID(),
      occurred_at: new Date(this.now()).toISOString(),
      client_version: this.clientVersion,
      feature_key: featureKey,
      reason,
      is_default_key: Boolean(isDefaultKey)
    })
    if (!event) return false
    this.shortcutRegistrationEvents.set(event.event_id, event)
    this.stateDirty = true
    this.schedulePersist()
    if (this.started) this.scheduleDebounceFlush()
    return true
  }

  recordOcrFailure(moduleName = 'unknown', reason = 'ocr_failed') {
    if (!this.isEnabled()) return false
    const moduleKey = String(moduleName || 'unknown').trim().toLowerCase() || 'unknown'
    void reason
    const count = this.ocrModuleSessionCounts.get(moduleKey) || 0
    if (count >= this.ocrMaxPerModulePerSession) return false
    const nowMs = this.now()
    const lastAt = this.ocrModuleLastAt.get(moduleKey)
    if (lastAt !== undefined && nowMs - lastAt >= 0 && nowMs - lastAt < this.ocrCooldownMs) {
      return false
    }
    this.ocrModuleLastAt.set(moduleKey, nowMs)
    this.ocrModuleSessionCounts.set(moduleKey, count + 1)
    return this.recordError('OCR_FAILED')
  }

  recordElevationBlocked(source = 'unknown', reason = 'unknown') {
    if (!this.isEnabled()) return false
    const normalizedReason = String(reason || 'unknown').trim().toLowerCase() || 'unknown'
    if (CANCELLED_ELEVATION_REASONS.has(normalizedReason)) return false
    const normalizedSource = String(source || 'unknown').trim().toLowerCase() || 'unknown'
    const dedupKey = `${normalizedSource}::${normalizedReason}`
    if (this.reportedElevationBlocked.has(dedupKey)) return false
    this.reportedElevationBlocked.add(dedupKey)
    return this.recordError('ELEVATION_BLOCKED')
  }

  recordGameNotDetected(context = {}) {
    if (!this.recordError('GAME_NOT_DETECTED')) return false
    // 队列满时保留未确认记录，汇总计数不受影响。探测中断时磁盘占位保留 unknown。
    if (this.gameDetectionEvents.size >= MAX_QUEUED_EVENTS) return false
    const event = sanitizeDetectionEvent({
      event_id: randomUUID(), occurred_at: new Date(this.now()).toISOString(),
      client_version: this.clientVersion, feature_key: detectionFeature(context.source)
    })
    if (!event) return false
    const id = event.event_id
    this.gameDetectionEvents.set(id, event)
    this.probing.add(id)
    this.probeQueue.push({ id, event, context })
    this.startNextProbe()
    return true
  }

  startNextProbe() {
    if (this.activeProbes >= 4 || !this.probeQueue.length) return
    const { id, event, context } = this.probeQueue.shift()
    this.activeProbes++
    void Promise.resolve()
      .then(() => this.isEnabled() && this.detectionProbe(context))
      .catch(() => null)
      .then(result => {
        this.activeProbes--
        this.startNextProbe()
        if (!this.probing.delete(id) || !this.gameDetectionEvents.has(id) || !this.isEnabled()) return
        this.gameDetectionEvents.set(id, sanitizeDetectionEvent({
          ...event, process_match: result?.process_match, window_state: result?.window_state,
          candidate_process_names: result?.candidate_process_names
        }))
        this.stateDirty = true
        this.schedulePersist()
        if (this.started) this.scheduleDebounceFlush()
      })
  }

  recordError(code, { count = 1 } = {}) {
    if (!this.isEnabled()) return false
    if (!isValidOnboardingErrorCode(code)) return false
    const increment = Math.trunc(Number(count))
    if (!Number.isFinite(increment) || increment <= 0) return false

    const date = beijingDate(this.now())
    const key = errorEntryKey(date, code)
    const existing = this.errors.get(key)
    if (existing) {
      existing.count = Math.min(MAX_DAILY_ONBOARDING_ERROR_COUNT, existing.count + increment)
    } else {
      this.errors.set(key, {
        date,
        code,
        count: Math.min(MAX_DAILY_ONBOARDING_ERROR_COUNT, increment),
        syncedCount: 0
      })
    }

    this.stateDirty = true
    this.schedulePersist()
    if (this.started) this.scheduleDebounceFlush()
    return true
  }

  updateEnv(patch = {}, { preserveKnownDisplayMode = false, preserveKnownClientKind = true } = {}) {
    if (!this.isEnabled()) return false
    if (!patch || typeof patch !== 'object') return false

    let changed = false
    const nextResolution = patch.screen_resolution !== undefined || patch.screenResolution !== undefined
      ? normalizeScreenResolution(patch.screen_resolution ?? patch.screenResolution)
      : ''
    if (nextResolution && nextResolution !== this.envCurrent.screen_resolution) {
      this.envCurrent.screen_resolution = nextResolution
      changed = true
    }

    const nextLanguage = patch.game_language !== undefined || patch.gameLanguage !== undefined
      ? normalizeOnboardingGameLanguage(patch.game_language ?? patch.gameLanguage)
      : ''
    if (nextLanguage && nextLanguage !== this.envCurrent.game_language) {
      this.envCurrent.game_language = nextLanguage
      changed = true
    }

    const rawAdmin = patch.is_admin !== undefined ? patch.is_admin : patch.isAdmin
    if (typeof rawAdmin === 'boolean' && rawAdmin !== this.envCurrent.is_admin) {
      this.envCurrent.is_admin = rawAdmin
      changed = true
    }

    const rawDisplayMode = patch.display_mode !== undefined ? patch.display_mode : patch.displayMode
    if (rawDisplayMode !== undefined && rawDisplayMode !== null && String(rawDisplayMode).trim()) {
      const normalizedMode = normalizeOnboardingDisplayMode(rawDisplayMode)
      const skipUnknownClobber = preserveKnownDisplayMode && normalizedMode === 'unknown' && this.envCurrent.display_mode !== 'unknown'
      if (!skipUnknownClobber && normalizedMode !== this.envCurrent.display_mode) {
        this.envCurrent.display_mode = normalizedMode
        changed = true
      }
    }

    const rawClientKind = patch.client_kind !== undefined ? patch.client_kind : patch.clientKind
    if (rawClientKind !== undefined && rawClientKind !== null && String(rawClientKind).trim()) {
      const normalizedKind = normalizeOnboardingClientKind(rawClientKind)
      const skipUnknownClobber = preserveKnownClientKind && normalizedKind === 'unknown' && this.envCurrent.client_kind !== 'unknown'
      if (!skipUnknownClobber && normalizedKind !== this.envCurrent.client_kind) {
        this.envCurrent.client_kind = normalizedKind
        changed = true
      }
    }

    if (changed) {
      this.stateDirty = true
      this.schedulePersist()
      if (this.started && this.shouldSendEnv()) {
        this.scheduleDebounceFlush()
      }
    }
    return changed
  }

  async resolveEnvFromProvider() {
    if (!this.envProvider) return
    try {
      const provided = await this.envProvider()
      if (provided && typeof provided === 'object') {
        this.updateEnv(provided, { preserveKnownDisplayMode: true })
      }
    } catch {
      // 环境采集失败不阻断其他统计上报
    }
  }

  getDirtyMilestones() {
    const dirty = []
    for (const entry of this.milestones.values()) {
      if (!entry.synced) dirty.push(entry)
    }
    dirty.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.event.localeCompare(b.event))
    return dirty
  }

  getDirtyErrors() {
    const dirty = []
    for (const entry of this.errors.values()) {
      if (entry.count > entry.syncedCount) dirty.push(entry)
    }
    dirty.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))
    return dirty
  }

  shouldSendEnv(today = beijingDate(this.now())) {
    if (!hasReportableEnvSnapshot(this.envCurrent)) return false
    const signature = computeEnvSignature(this.clientVersion, this.envCurrent)
    return this.envLastReportedDate !== today || this.envLastReportedSignature !== signature
  }

  deferExtension(retry, legacy = false) {
    const delay = legacy ? this.retryMaxDelayMs
      : Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * 2 ** retry.failures)
    retry.failures = Math.min(10, retry.failures + 1)
    retry.at = this.now() + delay
    if (!this.started) return
    if (retry.timer !== null) this.scheduler.clearTimeout(retry.timer)
    retry.timer = this.scheduler.setTimeout(() => {
      retry.timer = null
      if (this.started) void this.flush()
    }, delay)
    retry.timer?.unref?.()
  }

  pendingEvents(field, queue) {
    if (!queue.size || this.now() < this.extensionRetries[field].at) return []
    const batch = []
    let bytes = Buffer.byteLength(this.serializeBatch({ milestones: [], errors: [], field, events: [] }))
    for (const event of queue.values()) {
      if (this.probing.has(event.event_id)) continue
      bytes += Buffer.byteLength(JSON.stringify(event)) + (batch.length ? 1 : 0)
      if (bytes >= MAX_SAFE_BODY_BYTES) break
      batch.push(event)
      if (batch.length >= MAX_EVENT_BATCH) break
    }
    return batch
  }

  diagnosticEventQueues() {
    return [
      { field: 'game_detection_events', queue: this.gameDetectionEvents },
      { field: 'shortcut_trigger_events', queue: this.shortcutTriggerEvents },
      { field: 'price_check_failure_events', queue: this.priceCheckFailureEvents },
      { field: 'shortcut_registration_events', queue: this.shortcutRegistrationEvents }
    ]
  }

  hasPendingData(today = beijingDate(this.now())) {
    return (
      this.diagnosticEventQueues().some(({ field, queue }) => this.pendingEvents(field, queue).length > 0) ||
      this.getDirtyMilestones().length > 0 ||
      this.getDirtyErrors().length > 0 ||
      this.shouldSendEnv(today)
    )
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
      this.pruneExpiredErrors()
      if ((this.hasPendingData() || this.envProvider) && this.retryTimer === null) {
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
          await this.stateStore.write({
            milestones: this.milestones,
            errors: this.errors,
            gameDetectionEvents: this.gameDetectionEvents,
            shortcutTriggerEvents: this.shortcutTriggerEvents,
            priceCheckFailureEvents: this.priceCheckFailureEvents,
            shortcutRegistrationEvents: this.shortcutRegistrationEvents,
            env: {
              current: this.envCurrent,
              lastReportedDate: this.envLastReportedDate,
              lastReportedSignature: this.envLastReportedSignature
            }
          })
        } catch {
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

  flush({ timeoutMs = this.requestTimeoutMs, drainAll = true, resolveEnv = true } = {}) {
    if (!this.isEnabled()) return Promise.resolve(false)
    if (this.inFlight) return this.inFlight
    const operation = this.performFlush({ timeoutMs, drainAll, resolveEnv })
      .catch(() => false)
      .finally(() => {
        if (this.inFlight === operation) this.inFlight = null
      })
    this.inFlight = operation
    return operation
  }

  async performFlush({ timeoutMs, drainAll, resolveEnv }) {
    await this.ensureLoaded()
    this.pruneExpiredErrors()
    if (resolveEnv) {
      await this.resolveEnvFromProvider()
    }

    let syncedAny = false
    while (true) {
      const today = beijingDate(this.now())
      const dirtyMilestones = this.getDirtyMilestones()
      const allErrors = this.getDirtyErrors()
      const includeEnv = this.shouldSendEnv(today)
      const standard = allErrors.filter(entry => entry.code !== 'SHORTCUT_TRIGGER_FAILED')
      const countRetry = this.extensionRetries.triggerCounts
      const sendingTriggerCounts = !standard.length && !dirtyMilestones.length && !includeEnv &&
        allErrors.length > 0 && this.now() >= countRetry.at
      const dirtyErrors = sendingTriggerCounts ? allErrors : standard

      if (dirtyMilestones.length === 0 && dirtyErrors.length === 0 && !includeEnv) {
        if (this.stateDirty) await this.persistNow()
        // 旧接口可能拒绝新字段，按类别逐批提交（单批 <=50 且严格 <30 KiB），以免阻塞原有流量或超 32 KiB 上限。
        let field = ''
        let queue = null
        let events = []
        for (const candidate of this.diagnosticEventQueues()) {
          const batch = this.pendingEvents(candidate.field, candidate.queue)
          if (batch.length) {
            field = candidate.field
            queue = candidate.queue
            events = batch
            break
          }
        }
        if (!events.length) {
          this.retryAttempt = 0
          return syncedAny
        }
        const retry = this.extensionRetries[field]
        const result = await this.sendBatchWithTimeout({
          milestones: [], errors: [], field, events
        }, timeoutMs)
        const accepted = new Set(result?.acceptedIds || [])
        let removed = 0
        for (const event of events) {
          if (accepted.has(event.event_id) && queue.delete(event.event_id)) removed++
        }
        if (removed) {
          syncedAny = true
          this.stateDirty = true
          await this.persistNow()
        }
        if (removed !== events.length) {
          // 超出服务端补传期限的未确认项不能长期挡住新事件。
          if (result?.acceptedIds && queue.size > events.length - removed) {
            for (const event of events) {
              if (queue.delete(event.event_id)) queue.set(event.event_id, event)
            }
            this.stateDirty = true
            await this.persistNow()
          }
          // 未返回逐条确认的旧服务端也可能返回 2xx，不能立即重发。
          this.deferExtension(retry, result?.legacy)
        } else {
          retry.failures = 0
          retry.at = 0
        }
        if (!drainAll) return syncedAny
        continue
      }

      const milestoneSnapshot = dirtyMilestones.map(entry => ({
        event: entry.event,
        occurred_at: entry.occurredAt,
        ...(entry.featureKey ? { feature_key: entry.featureKey } : {})
      }))
      const errorBatch = dirtyErrors.slice(0, this.maxErrorBatchSize)
      const errorSnapshot = errorBatch.map(entry => ({
        key: errorEntryKey(entry.date, entry.code),
        date: entry.date,
        code: entry.code,
        count: entry.count
      }))
      const envSnapshot = includeEnv
        ? {
            date: today,
            signature: computeEnvSignature(this.clientVersion, this.envCurrent),
            payload: buildEnvPayload(this.envCurrent)
          }
        : null

      const ok = await this.sendBatchWithTimeout({
        milestones: milestoneSnapshot,
        errors: errorSnapshot,
        env: envSnapshot?.payload || null
      }, timeoutMs)

      if (!ok) {
        if (this.stateDirty) await this.persistNow()
        if (sendingTriggerCounts) {
          this.deferExtension(countRetry)
          if (drainAll) continue
          return syncedAny
        }
        if (this.started) this.scheduleRetry()
        return false
      }

      if (sendingTriggerCounts) {
        countRetry.at = 0
        countRetry.failures = 0
      }
      syncedAny = true
      this.retryAttempt = 0
      if (this.retryTimer !== null) {
        this.scheduler.clearTimeout(this.retryTimer)
        this.retryTimer = null
      }

      for (const sent of milestoneSnapshot) {
        const current = this.milestones.get(sent.event)
        if (current) current.synced = true
      }
      for (const sent of errorSnapshot) {
        const current = this.errors.get(sent.key)
        if (current) {
          current.syncedCount = Math.min(current.count, Math.max(current.syncedCount, sent.count))
        }
      }
      if (envSnapshot) {
        this.envLastReportedDate = envSnapshot.date
        this.envLastReportedSignature = envSnapshot.signature
      }

      this.stateDirty = true
      await this.persistNow()

      if (!drainAll) break
      if (!this.hasPendingData(beijingDate(this.now()))) break
    }
    return syncedAny
  }

  async sendBatchWithTimeout(batch, timeoutMs) {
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
        this.sendBatchAttempt(batch, controller.signal).catch(() => false),
        timeoutPromise
      ])
    } finally {
      if (timeout !== null) this.timers.clearTimeout(timeout)
      if (this.activeController === controller) this.activeController = null
    }
  }

  serializeBatch(batch) {
    const payload = {
      runtime_mode: 'packaged',
      client_version: this.clientVersion,
      milestones: batch.milestones,
      errors: batch.errors.map(({ date, code, count }) => ({ date, code, count }))
    }
    if (batch.env) {
      payload.env = batch.env
    }
    if (batch.events) payload[batch.field] = batch.events
    return JSON.stringify(payload)
  }

  async sendBatchAttempt(batch, signal) {
    let session = await this.auth.getSession({ signal })
    if (signal.aborted || !session?.accessToken) return false
    const body = this.serializeBatch(batch)
    if (Buffer.byteLength(body, 'utf8') >= MAX_BODY_BYTES) return false
    let response = await this.postOnboarding(session.accessToken, body, signal)
    if (response?.status === 401) {
      this.auth.invalidate()
      session = await this.auth.getSession({ force: true, signal })
      if (signal.aborted || !session?.accessToken) return false
      response = await this.postOnboarding(session.accessToken, body, signal)
    }
    if (!batch.events || !response?.ok) return Boolean(response?.ok)
    try {
      const data = await response.json()
      const receiptKey = EVENT_RECEIPT_KEYS[batch.field]
      const ids = receiptKey ? data?.[receiptKey] : null
      if (Array.isArray(ids)) {
        return { acceptedIds: ids.filter(id => typeof id === 'string') }
      }
    } catch { /* 旧接口空响应不代表逐条确认 */ }
    return { legacy: true }
  }

  postOnboarding(accessToken, body, signal) {
    return this.fetch(
      feedbackApiUrl(this.config, '/onboarding'),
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
    for (const retry of Object.values(this.extensionRetries)) {
      if (retry.timer !== null) this.scheduler.clearTimeout(retry.timer)
      retry.timer = null
    }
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
    this.probeQueue.length = 0
    this.probing.clear()
    this.clearTimers()
    if (!this.isEnabled()) return false

    if (this.activeController) {
      this.activeController.abort()
      this.activeController = null
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => false)
    }

    await this.ensureLoaded()
    this.pruneExpiredErrors()
    if (this.stateDirty) {
      await this.persistNow()
    }
    if (!this.hasPendingData(beijingDate(this.now()))) return false

    const flushed = await this.flush({
      timeoutMs: this.shutdownFlushTimeoutMs,
      drainAll: false,
      resolveEnv: false
    })
    if (this.stateDirty) {
      await this.persistNow()
    }
    return flushed
  }
}
