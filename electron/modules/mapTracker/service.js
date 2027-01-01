import { randomUUID } from 'node:crypto'
import { MapTrackerStateMachine } from './stateMachine.js'
import {
  normalizeManualAdjustments,
  normalizeMapTrackerSettings,
  normalizeTrackedStashEvent
} from './model.js'
import { beginMapSummary } from '../telemetry/stallMonitor.js'
import { createMapTrackerPriceAdapter } from './priceAdapter.js'
import {
  buildDashboardSummary,
  buildRunValuationDetail,
  LOOT_ATTRIBUTION_WINDOW_MS,
  resolveEffectiveChaosPerDivine,
  resolveTrackedLootEntry
} from '../../../shared/mapTrackerDashboard.js'
import { redactDiagnosticText } from '../system/diagnostics.js'

const HOUR = 3_600_000
const ACTIVE_RUN_PERSIST_INTERVAL_MS = 10_000
const STASH_PUBLISH_DEBOUNCE_MS = 350
const STASH_PUBLISH_MAX_WAIT_MS = 1500
const ERROR_SLOT_ORDER = Object.freeze(['init', 'clientLog', 'legacyLoot', 'summary', 'stash', 'runtime'])
const SAFE_SHORT_CODE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/
const clean = (value, max = 120) => String(value || '').trim().slice(0, max)
let nextSummaryVersion = 0

function sanitizeErrorCode(value, fallback = 'INIT_FAILED') {
  const normalized = String(value || '').trim().replace(/[^A-Za-z0-9._:-]+/g, '_').slice(0, 64)
  return SAFE_SHORT_CODE_PATTERN.test(normalized) ? normalized : fallback
}

function classifyInitFailure(error, stage = 'unknown') {
  const rawCode = typeof error?.code === 'string' && error.code.trim() ? error.code.trim() : ''
  const rawName = typeof error?.name === 'string' && error.name.trim() ? error.name.trim() : ''
  let reasonCode = 'unknown_failure'
  let errorCode = sanitizeErrorCode(rawCode || rawName, 'INIT_FAILED')

  if (stage === 'client_events_ready') {
    reasonCode = ['EACCES', 'EPERM'].includes(rawCode) ? 'permission_denied' : 'unavailable'
    errorCode = sanitizeErrorCode(rawCode, 'CLIENT_EVENTS_INIT_FAILED')
  } else if (error instanceof SyntaxError || /json/i.test(rawName)) {
    reasonCode = 'data_invalid'
    errorCode = 'CORRUPT_JSON'
  } else if (['EACCES', 'EPERM'].includes(rawCode)) {
    reasonCode = 'permission_denied'
    errorCode = rawCode
  } else if (['ENOSPC', 'EROFS', 'EBUSY'].includes(rawCode)) {
    reasonCode = 'write_failed'
    errorCode = rawCode
  } else if (rawCode) {
    reasonCode = 'data_unavailable'
    errorCode = sanitizeErrorCode(rawCode, 'FS_ERROR')
  }

  const rawMessage = String(error?.message || error || '').trim()
  const strippedPaths = rawMessage
    .replace(/\\\\[^\s"'<>|;,]+/g, '[local-path]')
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|;,]+/g, '[local-path]')
    .replace(/\/(?:Users|home)\/[^\s"'<>|;,]+/gi, '[local-path]')
    .replace(/%USERPROFILE%[^\s"'<>|;,]*/gi, '[local-path]')
  const safeMessage = strippedPaths ? redactDiagnosticText(strippedPaths).slice(0, 240) : null
  return { stage, reasonCode, errorCode, safeMessage }
}

export function sanitizeTrackedItem(item = {}) {
  const normalized = normalizeTrackedStashEvent(item)
  return {
    name: normalized.name,
    baseType: normalized.baseType,
    ...(normalized.zhName ? { zhName: normalized.zhName } : {}),
    category: normalized.category,
    rarity: normalized.rarity,
    quantity: normalized.quantity,
    ...(normalized.mapTier ? { mapTier: normalized.mapTier } : {}),
    ...(normalized.gemLevel ? { gemLevel: normalized.gemLevel } : {}),
    ...(normalized.gemQuality ? { gemQuality: normalized.gemQuality } : {}),
    ...(normalized.maxLinks ? { maxLinks: normalized.maxLinks } : {}),
    ...(normalized.itemLevel ? { itemLevel: normalized.itemLevel } : {}),
    ...(normalized.isCorrupted ? { isCorrupted: true } : {}),
    ...(normalized.isUnidentified ? { isUnidentified: true } : {})
  }
}

function activeRunStructuralKey(run) {
  if (!run) return ''
  return JSON.stringify([
    run.id,
    run.areaId,
    run.areaName,
    run.deaths,
    run.portalsUsed,
    run.costChaos || 0,
    Array.isArray(run.manualAdjustments) ? run.manualAdjustments.length : 0
  ])
}

function batchDecorator(adapter, events) {
  if (events.length && adapter.createEventDecorator) return adapter.createEventDecorator()
  return (event) => adapter.decorateEvent(event)
}

export class MapTrackerService {
  constructor({
    repository,
    clientEvents,
    priceAdapter = null,
    server = null,
    now = () => Date.now(),
    trace = null,
    diagnosticEvents = null,
    logger = null,
    onFeatureUsed = null,
    activePersistIntervalMs = ACTIVE_RUN_PERSIST_INTERVAL_MS,
    stashPublishDebounceMs = STASH_PUBLISH_DEBOUNCE_MS,
    stashPublishMaxWaitMs = STASH_PUBLISH_MAX_WAIT_MS
  } = {}) {
    this.repository = repository
    this.clientEvents = clientEvents
    this.priceAdapter = priceAdapter || createMapTrackerPriceAdapter({ server })
    this.now = now
    this.diagnosticEvents = diagnosticEvents
    this.logger = logger
    this.onFeatureUsed = typeof onFeatureUsed === 'function' ? onFeatureUsed : null
    this.activePersistIntervalMs = Math.max(0, Number(activePersistIntervalMs) || 0)
    this.stashPublishDebounceMs = Math.max(0, Number(stashPublishDebounceMs) || 0)
    this.stashPublishMaxWaitMs = Math.max(0, Number(stashPublishMaxWaitMs) || 0)
    this.settings = normalizeMapTrackerSettings()
    this.machine = null
    this.foreground = false
    this.listeners = new Set()
    this.unsubscribeEvents = null
    this.unsubscribeClientSnapshot = null
    this.tickTimer = null
    this.errorSlots = {
      init: [],
      clientLog: [],
      legacyLoot: [],
      summary: [],
      stash: [],
      runtime: []
    }
    this.errors = []
    this.initDiagnostics = {
      lastFailureStage: null,
      lastFailureReasonCode: null,
      lastFailureErrorCode: null,
      lastFailureMessage: null,
      lastFailureAt: null,
      recoveredAt: null
    }
    this.dashboardRuns = []
    this.stashEvents = []
    this.stashEventIds = new Set()
    this.pendingStashEvents = new Map()
    this.pendingStashWriteQueue = []
    this.stashWriteFlushScheduled = false
    this.inFlight = new Set()
    this.tickPending = null
    this.stopping = false
    this.workQueue = Promise.resolve()
    this.historyRevision = 0
    this.liveGameState = 'unknown'
    this.seenEvents = new Set()
    this.trace = trace
    this.initializationPromise = null
    this.initializationState = 'pending'

    // 性能优化：active-run 节流写盘 + 看板 summary 脏标记缓存 + 入库合批防抖发布 + 非看板页按需延迟重算
    this.lastActivePersistAt = 0
    this.lastActivePersistKey = ''
    this.lastActivePersistFailed = false
    this.summaryRevision = 0
    this.cachedSummary = null
    this.cachedSummaryMeta = null
    this.lastBuiltSummary = null
    this.summaryVisible = true
    this.summaryDirty = false
    this.stashPublishTimer = null
    this.stashPublishFirstAt = 0
    this.stashPublishPending = false

    if (this.repository && typeof this.repository.setCorruptHandler === 'function' && !this.repository.onCorrupt) {
      this.repository.setCorruptHandler((event) => {
        void this.diagnosticEvents?.record?.({
          area: 'mapTracker',
          operation: 'data_load',
          outcome: 'failed',
          reasonCode: 'data_invalid',
          stageCode: 'startup',
          metadata: { errorCode: 'CORRUPT_JSON' }
        })
        void this.diagnosticEvents?.record?.({
          area: 'mapTracker',
          operation: 'data_load',
          outcome: 'recovered',
          stageCode: 'startup',
          metadata: { errorCode: 'CORRUPT_JSON' }
        })
        this.logger?.record?.({
          phase: 'map-tracker-init',
          outcome: 'recovered',
          reasonCode: 'data_invalid',
          message: JSON.stringify({
            file: event.relativePath || event.fileName,
            reason: event.reason,
            backup: event.backupName
          })
        })
      })
    }
  }

  invalidateSummary(stage = 'revision') {
    this.summaryTrigger = stage
    this.summaryRevision += 1
    this.cachedSummary = null
    this.cachedSummaryMeta = null
    if (!this.summaryVisible) this.summaryDirty = true
  }

  clearStashPublishTimer() {
    if (this.stashPublishTimer) {
      clearTimeout(this.stashPublishTimer)
      this.stashPublishTimer = null
    }
    this.stashPublishFirstAt = 0
    this.stashPublishPending = false
  }

  scheduleStashPublish() {
    if (this.stopping || !this.summaryVisible) return
    if (this.stashPublishDebounceMs <= 0) {
      this.publish()
      return
    }
    const nowWall = Date.now()
    this.stashPublishPending = true
    if (!this.stashPublishFirstAt) this.stashPublishFirstAt = nowWall
    if (this.stashPublishTimer) {
      clearTimeout(this.stashPublishTimer)
      this.stashPublishTimer = null
    }
    const elapsed = Math.max(0, nowWall - this.stashPublishFirstAt)
    const maxRemaining = this.stashPublishMaxWaitMs > 0
      ? Math.max(0, this.stashPublishMaxWaitMs - elapsed)
      : this.stashPublishDebounceMs
    const delay = Math.min(this.stashPublishDebounceMs, maxRemaining)
    if (delay <= 0) {
      this.flushPendingPublish()
      return
    }
    this.stashPublishTimer = setTimeout(() => {
      this.stashPublishTimer = null
      this.flushPendingPublish()
    }, delay)
    this.stashPublishTimer.unref?.()
  }

  flushPendingPublish() {
    const hadPending = this.stashPublishPending
    this.clearStashPublishTimer()
    if (!hadPending || this.stopping || !this.summaryVisible) return null
    return this.publish()
  }

  setSummaryVisible(visible) {
    const next = visible === true
    if (this.summaryVisible === next) return false
    this.summaryVisible = next
    if (!next) {
      this.clearStashPublishTimer()
      return false
    }
    if (next && !this.stopping && this.machine) {
      const now = this.now()
      const minuteStale = !this.cachedSummaryMeta
        || this.cachedSummaryMeta.minuteBucket !== Math.floor(now / 60_000)
        || this.cachedSummaryMeta.revision !== this.summaryRevision
      if (this.summaryDirty || !this.cachedSummary || minuteStale) {
        this.summaryDirty = false
        this.publish({ forceSummary: true })
        return true
      }
    }
    return false
  }

  syncErrors() {
    const merged = []
    const seen = new Set()
    for (const slot of ERROR_SLOT_ORDER) {
      for (const entry of this.errorSlots[slot] || []) {
        const text = clean(entry, 200)
        if (!text || seen.has(text)) continue
        seen.add(text)
        merged.push(text)
      }
    }
    this.errors = merged
    return merged
  }

  setErrorSlot(slot, messages = [], { publish = true } = {}) {
    if (!Object.hasOwn(this.errorSlots, slot)) return
    const next = (Array.isArray(messages) ? messages : [messages])
      .map((item) => clean(item?.message || item, 200))
      .filter(Boolean)
    const prev = this.errorSlots[slot]
    const unchanged = prev.length === next.length && prev.every((item, index) => item === next[index])
    this.errorSlots[slot] = next
    this.syncErrors()
    if (publish && !unchanged) this.publish()
  }

  clearErrorSlot(slot, { publish = true } = {}) {
    this.setErrorSlot(slot, [], { publish })
  }

  getDiagnostics() {
    return {
      initializationState: this.initializationState,
      enabled: Boolean(this.settings?.enabled),
      paused: false,
      errorCount: this.errors.length,
      lastFailureStage: this.initDiagnostics.lastFailureStage,
      lastFailureReasonCode: this.initDiagnostics.lastFailureReasonCode,
      lastFailureErrorCode: this.initDiagnostics.lastFailureErrorCode,
      lastFailureMessage: this.initDiagnostics.lastFailureMessage,
      lastFailureAt: this.initDiagnostics.lastFailureAt,
      recoveredAt: this.initDiagnostics.recoveredAt
    }
  }

  initialize() {
    if (!this.initializationPromise) {
      this.initializationState = 'initializing'
      const tracker = { stage: 'client_events_ready' }
      const operation = async () => {
        if (this.stopping) return this.snapshot()
        tracker.stage = 'client_events_ready'
        if (this.clientEvents?.whenReady) await this.clientEvents.whenReady()
        else await this.clientEvents?.initialize?.()
        if (this.stopping) return this.snapshot()
        return this.initializeState(tracker)
      }
      const pending = (this.trace ? this.trace.measure('map-tracker', operation) : operation()).then(() => {
        this.initializationState = this.stopping ? 'stopped' : 'ready'
        if (!this.stopping) {
          // 仅清除初始化失败槽位，不误清分片损坏、入库或客户端日志等其他真实异常
          this.clearErrorSlot('init', { publish: false })
          if (this.initDiagnostics.lastFailureAt && !this.initDiagnostics.recoveredAt) {
            this.initDiagnostics.recoveredAt = new Date(this.now()).toISOString()
            void this.diagnosticEvents?.record?.({
              area: 'mapTracker',
              operation: 'data_load',
              outcome: 'recovered',
              stageCode: 'startup'
            })
            this.logger?.record?.({
              phase: 'map-tracker-init',
              outcome: 'recovered',
              reasonCode: 'none',
              message: JSON.stringify({ stage: this.initDiagnostics.lastFailureStage })
            })
          }
        }
        return this.publish()
      }, (error) => {
        this.unsubscribeEvents?.()
        this.unsubscribeEvents = null
        this.unsubscribeClientSnapshot?.()
        this.unsubscribeClientSnapshot = null
        this.initializationState = this.stopping ? 'stopped' : 'failed'
        const classified = classifyInitFailure(error, tracker.stage)
        this.initDiagnostics = {
          lastFailureStage: classified.stage,
          lastFailureReasonCode: classified.reasonCode,
          lastFailureErrorCode: classified.errorCode,
          lastFailureMessage: classified.safeMessage,
          lastFailureAt: new Date(this.now()).toISOString(),
          recoveredAt: null
        }
        void this.diagnosticEvents?.record?.({
          area: 'mapTracker',
          operation: 'data_load',
          outcome: 'failed',
          reasonCode: classified.reasonCode,
          stageCode: 'startup',
          metadata: { errorCode: classified.errorCode }
        })
        this.logger?.record?.({
          phase: 'map-tracker-init',
          outcome: 'failed',
          reasonCode: classified.reasonCode,
          message: JSON.stringify({ stage: classified.stage, errorCode: classified.errorCode })
        })
        this.setErrorSlot('init', ['地图跟踪初始化失败'], { publish: true })
        if (this.initializationPromise === pending) this.initializationPromise = null
        throw error
      })
      this.initializationPromise = pending
    }
    return this.initializationPromise
  }

  async whenReady() {
    if (this.stopping) throw new Error('地图跟踪已停止')
    await this.initialize()
    if (this.stopping) throw new Error('地图跟踪已停止')
  }

  async initializeState(tracker = { stage: 'initialize_state' }) {
    tracker.stage = 'load_settings'
    this.settings = await this.repository.getSettings({ persistMigration: true })
    if (this.stopping) return
    tracker.stage = 'clear_legacy_loot'
    try {
      this.setErrorSlot('legacyLoot', await this.repository.clearLegacyLoot(), { publish: false })
    } catch {
      this.setErrorSlot('legacyLoot', ['旧入库数据清理失败，将在下次启动重试'], { publish: false })
    }
    if (this.settings.valuation?.league) {
      await this.priceAdapter.loadCached?.(this.settings.valuation.league).catch(() => {})
    }
    tracker.stage = 'load_stash_events'
    await this.refreshStashEvents()
    if (this.stopping) return
    this.machine = new MapTrackerStateMachine({ now: this.now })
    this.machine.setForeground(this.foreground, this.now())
    this.machine.setEnabled(this.settings.enabled)
    this.machine.setDefaultMapCostChaos(this.settings.valuation?.defaultMapCostChaos || 0)
    tracker.stage = 'load_active_run'
    const draft = await this.repository.getActiveRun()
    if (draft) this.machine.restore(draft)
    if (this.stopping) return
    tracker.stage = 'load_history'
    await this.refreshSummary()
    if (this.stopping) return
    const historyForResume = this.dashboardRuns.length > 0
      ? this.dashboardRuns
      : (await this.repository.all({})).runs
    this.machine.loadHistory(historyForResume)
    tracker.stage = 'subscribe_client_events'
    this.unsubscribeEvents?.()
    this.unsubscribeEvents = this.clientEvents?.onEvent?.((event) => {
      if (!this.stopping) void this.handleEvent(event).catch((error) => this.report(error))
    }) || null
    this.unsubscribeClientSnapshot?.()
    this.unsubscribeClientSnapshot = this.clientEvents?.onSnapshot?.((clientSnapshot) => {
      if (this.stopping) return
      const ready = Boolean(
        clientSnapshot?.enabled
        && clientSnapshot?.logPath
        && ['started', 'resyncing'].includes(clientSnapshot?.state)
      )
      if (ready && this.errorSlots.clientLog.length > 0) {
        this.clearErrorSlot('clientLog', { publish: true })
      }
    }) || null
    if (this.settings.enabled) {
      try {
        await this.clientEvents?.ensureStarted?.()
        if (!this.stopping) {
          this.clearErrorSlot('clientLog', { publish: false })
          this.restoreClientContext()
        }
      } catch (error) {
        if (!this.stopping) this.setErrorSlot('clientLog', [error], { publish: true })
      }
    } else {
      this.clearErrorSlot('clientLog', { publish: false })
    }
    if (this.stopping) return
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.tickTimer = setInterval(() => { void this.runScheduledTick() }, 1000)
    this.tickTimer.unref?.()
    return this.publish()
  }

  restoreClientContext() {
    const event = this.clientEvents?.currentContext?.()
    if (!event) {
      this.machine.setGameState('unknown', this.now())
      this.liveGameState = 'unknown'
      return
    }
    this.liveGameState = event.loading ? 'loading' : 'in-game'
    this.machine.enterArea({ ...event, recovered: true }, this.now())
    this.invalidateSummary()
  }

  report(error, { slot = 'runtime' } = {}) {
    this.setErrorSlot(slot, [error], { publish: true })
  }

  computeSummary(active, now, { allowStale = false } = {}) {
    const minuteBucket = Math.floor(now / 60_000)
    const activeKey = activeRunStructuralKey(active)
    const activeReentryDuration = active && this.dashboardRuns.some((run) => run.id === active.id)
      ? active.activeDurationMs
      : null
    const lastSettledId = this.machine?.lastSettledRun?.id || ''
    const canReuse = this.cachedSummary
      && this.cachedSummaryMeta?.revision === this.summaryRevision
      && this.cachedSummaryMeta?.minuteBucket === minuteBucket
      && this.cachedSummaryMeta?.activeKey === activeKey
      && this.cachedSummaryMeta?.activeReentryDuration === activeReentryDuration
      && this.cachedSummaryMeta?.lastSettledId === lastSettledId

    if (canReuse) {
      // 仅更新进行中局的实时时长，避免每秒遍历全部历史与入库记录
      if (active && this.cachedSummary.activeRunSummary) {
        this.cachedSummary.activeRunSummary.activeDurationMs = active.activeDurationMs
      }
      return this.cachedSummary
    }

    if (allowStale) {
      this.summaryDirty = true
      const stale = this.cachedSummary || this.lastBuiltSummary
      if (stale) {
        if (active && stale.activeRunSummary && stale.activeRunSummary.id === active.id) {
          stale.activeRunSummary.activeDurationMs = active.activeDurationMs
        }
        return stale
      }
    }

    const stage = this.cachedSummaryMeta
      ? (this.cachedSummaryMeta.minuteBucket !== minuteBucket ? 'minute' : 'run')
      : (this.summaryTrigger || 'initial')
    const finish = beginMapSummary(stage, this.stashEvents.length)
    try {
      return this.rebuildSummary(active, now, minuteBucket, activeKey, activeReentryDuration, lastSettledId)
    } finally {
      finish?.()
    }
  }

  rebuildSummary(active, now, minuteBucket, activeKey, activeReentryDuration, lastSettledId) {
    const decoratedEvents = this.stashEvents.map(batchDecorator(this.priceAdapter, this.stashEvents))
    const summary = buildDashboardSummary({
      runs: this.dashboardRuns,
      activeRun: active,
      lastSettledRun: this.machine?.lastSettledRun || null,
      stashEvents: decoratedEvents,
      valuation: this.settings.valuation,
      priceStatus: this.priceAdapter.getStatus(),
      sessionStartedAt: this.settings.sessionStartedAt,
      now
    })
    summary.summaryVersion = ++nextSummaryVersion
    this.cachedSummary = summary
    this.lastBuiltSummary = summary
    this.summaryDirty = false
    this.cachedSummaryMeta = {
      revision: this.summaryRevision,
      minuteBucket,
      activeKey,
      activeReentryDuration,
      lastSettledId
    }
    return summary
  }

  snapshot({ allowStaleSummary = false } = {}) {
    const now = this.now()
    const active = this.machine?.activeRun ? structuredClone(this.machine.activeRun) : null
    const dashboard = this.computeSummary(active, now, { allowStale: allowStaleSummary })
    return structuredClone({
      settings: this.settings,
      initializationState: this.initializationState,
      activeRun: active,
      gameState: this.liveGameState,
      historyRevision: this.historyRevision,
      foreground: this.foreground,
      priceStatus: this.priceAdapter.getStatus(),
      summary: dashboard,
      diagnostics: this.getDiagnostics(),
      errors: this.errors
    })
  }

  publish({ forceSummary = false } = {}) {
    this.clearStashPublishTimer()
    const allowStaleSummary = !forceSummary && !this.summaryVisible
    const value = this.snapshot({ allowStaleSummary })
    for (const listener of this.listeners) listener(value)
    return value
  }

  onSnapshot(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  trackWork(operation) {
    const pending = Promise.resolve().then(operation)
    this.inFlight.add(pending)
    pending.then(() => this.inFlight.delete(pending), () => this.inFlight.delete(pending))
    return pending
  }

  enqueue(operation) {
    const pending = this.workQueue.then(operation)
    this.workQueue = pending.catch(() => {})
    return pending
  }

  runScheduledTick() {
    if (this.stopping) return Promise.resolve()
    if (this.tickPending) return this.tickPending
    this.tickPending = this.trackWork(() => this.tick())
      .catch((error) => this.report(error))
      .finally(() => { this.tickPending = null })
    return this.tickPending
  }

  persistTransition({ forceActiveWrite = true } = {}) {
    return this.enqueue(() => this.persistCurrentTransition({ forceActiveWrite }))
  }

  async persistCurrentTransition({ forceActiveWrite = true } = {}) {
    const completed = this.machine.completed.splice(0)
    for (const run of completed) {
      try {
        await this.repository.saveRun(run)
      } catch (error) {
        this.machine.completed.unshift(...completed.slice(completed.indexOf(run)))
        throw error
      }
    }
    if (completed.length) {
      await this.refreshSummary()
      this.historyRevision += 1
      this.invalidateSummary()
    }
    if (this.machine.activeRun) {
      const now = this.now()
      const currentKey = activeRunStructuralKey(this.machine.activeRun)
      const structuralChanged = currentKey !== this.lastActivePersistKey
      const intervalElapsed = this.activePersistIntervalMs <= 0
        || (now - this.lastActivePersistAt) >= this.activePersistIntervalMs
      if (forceActiveWrite || structuralChanged || intervalElapsed || this.lastActivePersistFailed) {
        try {
          await this.repository.saveActiveRun(this.machine.activeRun)
          this.lastActivePersistAt = now
          this.lastActivePersistKey = currentKey
          this.lastActivePersistFailed = false
        } catch (error) {
          this.lastActivePersistFailed = true
          throw error
        }
      }
    } else if (this.lastActivePersistKey || forceActiveWrite) {
      await this.repository.clearActiveRun()
      this.lastActivePersistAt = 0
      this.lastActivePersistKey = ''
      this.lastActivePersistFailed = false
    }
  }

  summaryWindowStartMs(now = this.now()) {
    const todayStart = new Date(now)
    todayStart.setHours(0, 0, 0, 0)
    const parsedSession = this.settings.sessionStartedAt ? Date.parse(this.settings.sessionStartedAt) : NaN
    const candidates = [todayStart.getTime(), now - 24 * HOUR]
    if (Number.isFinite(parsedSession)) candidates.push(parsedSession)
    return Math.min(...candidates)
  }

  async refreshSummary() {
    const now = this.now()
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    this.summaryDate = start.toDateString()
    const fromMs = this.summaryWindowStartMs(now)
    const { runs, errors = [] } = await this.repository.recentRuns(fromMs)
    this.dashboardRuns = runs
    this.setErrorSlot('summary', errors, { publish: false })
    this.invalidateSummary()
  }

  async refreshStashEvents() {
    const now = this.now()
    const fromMs = this.summaryWindowStartMs(now)
    const { events, errors } = await this.repository.getStashEvents(now, { fromMs })
    this.stashEvents = events
    this.stashEventIds = new Set(events.map((entry) => entry?.id).filter(Boolean))
    this.setErrorSlot('stash', errors, { publish: false })
    this.invalidateSummary()
  }

  tick() {
    return this.enqueue(() => this.processTick())
  }

  async processTick() {
    if (!this.machine || this.stopping) return
    const prevDuration = this.machine.activeRun?.activeDurationMs ?? null
    const wasRunning = Boolean(this.machine.activeRun)
    const now = this.now()
    this.machine.tick(now)
    let dateRolled = false
    if (this.summaryDate !== new Date(now).toDateString()) {
      await this.refreshSummary()
      await this.refreshStashEvents()
      dateRolled = true
    }
    const hasCompleted = this.machine.completed.length > 0
    await this.persistCurrentTransition({ forceActiveWrite: hasCompleted })
    const hadRuntimeError = this.errorSlots.runtime.length > 0
    if (hadRuntimeError) this.clearErrorSlot('runtime', { publish: false })
    const durationChanged = (this.machine.activeRun?.activeDurationMs ?? null) !== prevDuration
    const minuteBucketChanged = Boolean(
      this.cachedSummaryMeta && this.cachedSummaryMeta.minuteBucket !== Math.floor(now / 60_000)
    )
    const minuteChanged = Boolean(this.settings.enabled && this.summaryVisible && minuteBucketChanged)
    if (minuteBucketChanged && !minuteChanged) {
      this.summaryDirty = true
    }
    const shouldPublishDateRoll = Boolean(dateRolled && (this.settings.enabled || this.summaryVisible))
    if (hadRuntimeError || durationChanged || hasCompleted || shouldPublishDateRoll || minuteChanged || (wasRunning !== Boolean(this.machine.activeRun))) {
      this.publish()
    }
  }

  handleEvent(event) {
    if (event.eventId) {
      if (this.seenEvents.has(event.eventId) && !event.recovered) return Promise.resolve()
      this.seenEvents.add(event.eventId)
      if (this.seenEvents.size > 4096) this.seenEvents.delete(this.seenEvents.values().next().value)
    }
    const at = this.now()
    const prevLiveGameState = this.liveGameState
    if (event.type === 'area-entered' || event.type === 'game-state' || (event.type === 'client-state' && event.state !== 'started')) {
      this.liveGameState = event.type === 'area-entered'
        ? (event.loading ? 'loading' : 'in-game')
        : event.type === 'game-state'
          ? event.state
          : 'unknown'
    }
    const stateChanged = this.liveGameState !== prevLiveGameState
    return this.enqueue(() => this.processEvent(event, at, stateChanged))
  }

  async processEvent(event, at, stateChanged = false) {
    if (!this.machine) return
    const prevActiveKey = activeRunStructuralKey(this.machine.activeRun)
    const prevDuration = this.machine.activeRun?.activeDurationMs ?? null
    const prevLastSettledId = this.machine.lastSettledRun?.id || ''
    const transition = this.machine.handleEvent(event, at)
    if (transition?.action === 'started' && !event?.recovered) {
      try { this.onFeatureUsed?.() } catch { /* ignore telemetry failure */ }
    }
    const hasCompleted = this.machine.completed.length > 0
    const nextActiveKey = activeRunStructuralKey(this.machine.activeRun)
    const nextDuration = this.machine.activeRun?.activeDurationMs ?? null
    const nextLastSettledId = this.machine.lastSettledRun?.id || ''
    const activeChanged = nextActiveKey !== prevActiveKey || nextLastSettledId !== prevLastSettledId
    const durationChanged = nextDuration !== prevDuration
    if (hasCompleted || activeChanged || (this.machine.activeRun && transition) || this.lastActivePersistFailed) {
      await this.persistCurrentTransition({ forceActiveWrite: true })
    }
    const hadRuntimeError = this.errorSlots.runtime.length > 0
    if (hadRuntimeError) this.clearErrorSlot('runtime', { publish: false })
    if (hasCompleted || activeChanged || durationChanged || stateChanged || hadRuntimeError) {
      this.publish()
    }
  }

  async updateSettings(patch = {}) {
    await this.whenReady()
    return this.enqueue(() => this.applySettings(patch))
  }

  async applySettings(patch = {}) {
    const enabling = patch.enabled === true && !this.settings.enabled
    if (enabling) {
      await this.clientEvents?.ensureStarted?.()
      this.clearErrorSlot('clientLog', { publish: false })
    }
    if (patch.enabled === false) {
      this.clearErrorSlot('clientLog', { publish: false })
      this.machine.finish('disabled', this.now())
      await this.persistCurrentTransition({ forceActiveWrite: true })
    }

    // 回归地图追踪单一真相源：只要开启地图追踪即默认自动统计入库收益
    const nextEnhancements = {
      ...this.settings.enhancements,
      ...(patch.enhancements || {}),
      loot: true
    }
    const nextLootInitialized = true

    const nextValuation = patch.valuation
      ? {
          ...this.settings.valuation,
          ...patch.valuation,
          overrides: Object.hasOwn(patch.valuation, 'overrides')
            ? patch.valuation.overrides
            : this.settings.valuation.overrides,
          excludedKeys: Object.hasOwn(patch.valuation, 'excludedKeys')
            ? patch.valuation.excludedKeys
            : this.settings.valuation.excludedKeys
        }
      : this.settings.valuation

    const leagueChanged = nextValuation.league && nextValuation.league !== this.settings.valuation?.league

    this.settings = await this.repository.saveSettings({
      ...this.settings,
      ...patch,
      paused: false,
      lootInitialized: nextLootInitialized,
      enhancements: nextEnhancements,
      overlay: { ...this.settings.overlay, ...(patch.overlay || {}) },
      valuation: nextValuation
    })
    this.machine.setDefaultMapCostChaos(this.settings.valuation?.defaultMapCostChaos || 0)
    this.machine.setEnabled(this.settings.enabled, this.now())

    if (leagueChanged) {
      await this.priceAdapter.loadCached?.(this.settings.valuation.league).catch(() => {})
    }
    if (Object.hasOwn(patch, 'sessionStartedAt')) {
      await this.refreshSummary()
      await this.refreshStashEvents()
    }
    if (enabling) this.restoreClientContext()
    this.invalidateSummary()
    await this.persistCurrentTransition({ forceActiveWrite: true })
    return this.publish({ forceSummary: true })
  }

  setForeground(value) {
    const next = value === true
    const prevForeground = this.foreground
    const prevDuration = this.machine?.activeRun?.activeDurationMs ?? null
    this.foreground = next
    this.machine?.setForeground(this.foreground, this.now())
    const durationChanged = (this.machine?.activeRun?.activeDurationMs ?? null) !== prevDuration
    if (prevForeground === next && !durationChanged) {
      return this.snapshot({ allowStaleSummary: !this.summaryVisible })
    }
    return this.publish()
  }

  isStashCollectionActive() {
    return Boolean(!this.stopping && this.settings?.enabled)
  }

  /**
   * 决定当前入库事件应归属哪一局地图：
   * 1. 正在刷图中（中途回城存包）：归属当前 activeRun
   * 2. 刚打完图回藏身处且在 15 分钟归属窗口内（同会话未开新图）：归属 lastSettledRun
   * 3. 其余情况（藏身处日常整理仓库）：runId = null（未归属入库）
   */
  resolveLootRunId(at = this.now()) {
    if (this.machine?.activeRun?.id) return this.machine.activeRun.id
    const recent = this.machine?.lastSettledRun
    if (recent?.id && recent.endedAt) {
      const endedMs = Date.parse(recent.endedAt)
      if (Number.isFinite(endedMs) && at >= endedMs && (at - endedMs) <= LOOT_ATTRIBUTION_WINDOW_MS) {
        return recent.id
      }
    }
    return null
  }

  canBatchStashWrites() {
    return Boolean(
      typeof this.repository?.saveStashEvents === 'function'
      && !Object.hasOwn(this.repository, 'saveStashEvent')
    )
  }

  appendTrackedStashEvent(saved) {
    if (!saved?.id) return false
    if (this.stashEventIds.has(saved.id)) return false
    if (this.stashEvents.length !== this.stashEventIds.size && this.stashEvents.some((entry) => entry.id === saved.id)) {
      this.stashEventIds.add(saved.id)
      return false
    }
    this.stashEvents.push(saved)
    this.stashEventIds.add(saved.id)
    return true
  }

  async flushPendingStashWrites() {
    this.stashWriteFlushScheduled = false
    const batch = this.pendingStashWriteQueue.splice(0)
    if (batch.length === 0) return
    try {
      const savedList = await this.repository.saveStashEvents(batch.map((entry) => entry.event))
      for (const saved of savedList) {
        this.appendTrackedStashEvent(saved)
      }
      this.invalidateSummary('stash')
      if (this.summaryVisible) this.scheduleStashPublish()
      for (const entry of batch) entry.resolve(true)
    } catch (error) {
      for (const entry of batch) entry.reject(error)
    }
  }

  recordStashedItem(item, eventId) {
    if (!this.isStashCollectionActive()) return Promise.resolve(false)
    if (
      this.stashEventIds.has(eventId)
      || (this.stashEvents.length !== this.stashEventIds.size && this.stashEvents.some((entry) => entry.id === eventId))
    ) {
      this.stashEventIds.add(eventId)
      return Promise.resolve(true)
    }
    if (this.pendingStashEvents.has(eventId)) return this.pendingStashEvents.get(eventId)
    const at = this.now()
    const runId = this.resolveLootRunId(at)
    const event = normalizeTrackedStashEvent(item, {
      eventId,
      runId,
      recordedAt: new Date(at).toISOString()
    })
    let pending
    if (this.canBatchStashWrites()) {
      pending = new Promise((resolve, reject) => {
        this.pendingStashWriteQueue.push({ event, resolve, reject })
      })
      if (!this.stashWriteFlushScheduled) {
        this.stashWriteFlushScheduled = true
        void this.enqueue(() => this.flushPendingStashWrites())
      }
    } else {
      pending = this.enqueue(async () => {
        const saved = await this.repository.saveStashEvent(event)
        this.appendTrackedStashEvent(saved)
        this.invalidateSummary('stash')
        if (this.summaryVisible) this.scheduleStashPublish()
        return true
      })
    }
    this.pendingStashEvents.set(eventId, pending)
    pending.then(() => this.pendingStashEvents.delete(eventId), () => this.pendingStashEvents.delete(eventId))
    return pending
  }

  async startNewSession() {
    await this.whenReady()
    return this.enqueue(async () => {
      const at = new Date(this.now()).toISOString()
      this.settings = await this.repository.saveSettings({
        ...this.settings,
        sessionStartedAt: at
      })
      this.invalidateSummary()
      return this.publish({ forceSummary: true })
    })
  }

  async refreshPrices({ league = '', force = false } = {}) {
    await this.whenReady()
    const targetLeague = String(league || this.settings.valuation?.league || '').trim()
    if (targetLeague && targetLeague !== this.settings.valuation?.league) {
      await this.updateSettings({ valuation: { league: targetLeague } })
    }
    const status = await this.priceAdapter.refreshPrices({ league: targetLeague, force })
    this.invalidateSummary('prices')
    this.publish({ forceSummary: true })
    return status
  }

  async listLeagues() {
    return this.priceAdapter.listLeagues()
  }

  async setValuationOverride(valuationKey, chaosValue) {
    await this.whenReady()
    const key = clean(valuationKey, 180)
    if (!key) throw new Error('无效的物品估价标识')
    const overrides = { ...(this.settings.valuation?.overrides || {}) }
    const num = Number(chaosValue)
    if (!Number.isFinite(num) || num <= 0) {
      delete overrides[key]
    } else {
      overrides[key] = { chaosValue: Number(num.toFixed(4)), updatedAt: new Date(this.now()).toISOString() }
    }
    return this.updateSettings({ valuation: { overrides } })
  }

  async setExcludedItem(valuationKey, excluded) {
    await this.whenReady()
    const key = clean(valuationKey, 180)
    if (!key) throw new Error('无效的物品估价标识')
    const set = new Set(this.settings.valuation?.excludedKeys || [])
    if (excluded === true) set.add(key)
    else set.delete(key)
    return this.updateSettings({ valuation: { excludedKeys: [...set] } })
  }

  async addManualLoot(runId, entry = {}) {
    await this.whenReady()
    const id = clean(runId, 80)
    if (!id) throw new Error('缺少地图记录标识')
    const chaosValue = Number(entry.chaosValue)
    if (!Number.isFinite(chaosValue) || chaosValue <= 0) throw new Error('补记价值必须大于 0')
    const adjustment = {
      id: randomUUID(),
      label: clean(entry.label, 120) || '手动补记',
      chaosValue: Number(chaosValue.toFixed(4)),
      quantity: Math.max(1, Math.min(50_000, Math.floor(Number(entry.quantity) || 1))),
      recordedAt: new Date(this.now()).toISOString()
    }
    return this.enqueue(async () => {
      if (this.machine?.activeRun?.id === id) {
        this.machine.activeRun.manualAdjustments = normalizeManualAdjustments([
          ...(this.machine.activeRun.manualAdjustments || []),
          adjustment
        ])
        await this.persistCurrentTransition({ forceActiveWrite: true })
        this.invalidateSummary()
        this.publish()
        return this.machine.activeRun
      }
      const { runs } = await this.repository.all({})
      const target = runs.find((run) => run.id === id)
      if (!target) throw new Error('未找到地图记录')
      const nextList = normalizeManualAdjustments([...(target.manualAdjustments || []), adjustment])
      const updated = await this.repository.editRun(id, { manualAdjustments: nextList })
      this.machine.remember(updated)
      if (this.machine.lastSettledRun?.id === id) this.machine.lastSettledRun = updated
      await this.refreshSummary()
      this.historyRevision += 1
      this.publish()
      return updated
    })
  }

  async removeManualLoot(runId, adjustmentId) {
    await this.whenReady()
    const id = clean(runId, 80)
    const entryId = clean(adjustmentId, 80)
    if (!id || !entryId) throw new Error('缺少补记条目参数')
    return this.enqueue(async () => {
      if (this.machine?.activeRun?.id === id) {
        this.machine.activeRun.manualAdjustments = (this.machine.activeRun.manualAdjustments || [])
          .filter((item) => item.id !== entryId)
        await this.persistCurrentTransition({ forceActiveWrite: true })
        this.invalidateSummary()
        this.publish()
        return this.machine.activeRun
      }
      const { runs } = await this.repository.all({})
      const target = runs.find((run) => run.id === id)
      if (!target) throw new Error('未找到地图记录')
      const nextList = (target.manualAdjustments || []).filter((item) => item.id !== entryId)
      const updated = await this.repository.editRun(id, { manualAdjustments: nextList })
      this.machine.remember(updated)
      if (this.machine.lastSettledRun?.id === id) this.machine.lastSettledRun = updated
      await this.refreshSummary()
      this.historyRevision += 1
      this.publish()
      return updated
    })
  }

  async finish(reason = 'manual') {
    return this.enqueue(async () => {
      const run = this.machine.finish(reason, this.now())
      await this.persistCurrentTransition({ forceActiveWrite: true })
      this.invalidateSummary()
      this.publish()
      return run
    })
  }

  // 地图追踪为纯只读日志监听与被动入库统计，不产生游戏输入；全局急停不得打断地图追踪计时与掉落记录
  async emergencyStop() {
    return { success: true, stopped: false }
  }

  async enrichRunsWithValuation(runs = []) {
    const { events, errors } = await this.repository.getStashEventsForRuns(runs)
    const chaosPerDivine = resolveEffectiveChaosPerDivine({
      priceStatus: this.priceAdapter.getStatus(),
      valuation: this.settings.valuation
    })
    const overrides = this.settings.valuation?.overrides || {}
    const excludedSet = new Set(Array.isArray(this.settings.valuation?.excludedKeys) ? this.settings.valuation.excludedKeys : [])
    const resolveOptions = {
      overrides,
      excludedKeys: excludedSet,
      hasOverrides: Boolean(overrides && typeof overrides === 'object' && Object.keys(overrides).length > 0),
      minUnitChaos: this.settings.valuation?.minUnitChaos || 0,
      chaosPerDivine
    }
    const byRun = new Map()
    const decorate = batchDecorator(this.priceAdapter, events)
    for (const raw of events) {
      const decorated = decorate(raw)
      const resolved = resolveTrackedLootEntry(decorated, resolveOptions)
      if (!resolved.runId) continue
      let list = byRun.get(resolved.runId)
      if (!list) {
        list = []
        byRun.set(resolved.runId, list)
      }
      list.push(resolved)
    }
    const enriched = runs.map((run) => ({
      ...run,
      ...buildRunValuationDetail(run, byRun.get(run.id) || [], chaosPerDivine)
    }))
    return { enriched, errors, chaosPerDivine }
  }

  async query(filters = {}) {
    const { runs, errors } = await this.repository.all(filters)
    const { enriched, errors: lootErrors, chaosPerDivine } = await this.enrichRunsWithValuation(runs)
    const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize) || 25))
    const totalCount = enriched.length
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
    const page = Math.min(totalPages, Math.max(1, Number(filters.page) || 1))
    const totalDurationMs = enriched.reduce((sum, run) => sum + (run.activeDurationMs || 0), 0)
    const totalGrossChaos = Number(enriched.reduce((sum, run) => sum + (run.grossChaos || 0), 0).toFixed(2))
    const totalCostChaos = Number(enriched.reduce((sum, run) => sum + (run.costChaos || 0), 0).toFixed(2))
    const totalNetChaos = Number((totalGrossChaos - totalCostChaos).toFixed(2))
    const totalLoot = enriched.reduce((sum, run) => sum + (run.lootCount || 0), 0)
    const durationHours = totalDurationMs > 0 ? totalDurationMs / HOUR : 0
    const toDivine = (value) => (chaosPerDivine > 0 ? Number((value / chaosPerDivine).toFixed(2)) : 0)

    return {
      items: enriched.slice((page - 1) * pageSize, page * pageSize),
      total: totalCount,
      page,
      pageSize,
      errors: [...errors, ...lootErrors],
      summary: {
        count: totalCount,
        totalDurationMs,
        averageDurationMs: totalCount > 0 ? Math.round(totalDurationMs / totalCount) : 0,
        totalLoot,
        grossChaos: totalGrossChaos,
        costChaos: totalCostChaos,
        netChaos: totalNetChaos,
        grossDivine: toDivine(totalGrossChaos),
        netDivine: toDivine(totalNetChaos),
        avgGrossChaos: totalCount > 0 ? Number((totalGrossChaos / totalCount).toFixed(2)) : 0,
        avgNetChaos: totalCount > 0 ? Number((totalNetChaos / totalCount).toFixed(2)) : 0,
        avgGrossDivine: totalCount > 0 ? toDivine(totalGrossChaos / totalCount) : 0,
        avgNetDivine: totalCount > 0 ? toDivine(totalNetChaos / totalCount) : 0,
        chaosPerHour: durationHours > 0 ? Number((totalGrossChaos / durationHours).toFixed(2)) : 0,
        netChaosPerHour: durationHours > 0 ? Number((totalNetChaos / durationHours).toFixed(2)) : 0,
        divinePerHour: durationHours > 0 ? toDivine(totalGrossChaos / durationHours) : 0,
        netDivinePerHour: durationHours > 0 ? toDivine(totalNetChaos / durationHours) : 0,
        chaosPerDivine
      }
    }
  }

  editRun(id, patch) {
    return this.enqueue(async () => {
      if (this.machine?.activeRun?.id === id) {
        if (Object.hasOwn(patch || {}, 'areaName')) this.machine.activeRun.areaName = clean(patch.areaName, 160)
        if (Object.hasOwn(patch || {}, 'costChaos')) {
          const num = Number(patch.costChaos)
          this.machine.activeRun.costChaos = Number.isFinite(num) && num >= 0 ? Number(num.toFixed(4)) : 0
        }
        await this.persistCurrentTransition({ forceActiveWrite: true })
        this.invalidateSummary()
        this.publish()
        return this.machine.activeRun
      }
      const result = await this.repository.editRun(id, patch)
      this.machine.remember(result)
      for (const run of [this.machine.activeRun, this.machine.lastSettledRun]) {
        if (run?.id === id) {
          run.areaName = result.areaName
          run.costChaos = result.costChaos
          run.manualAdjustments = result.manualAdjustments
        }
      }
      await this.refreshSummary()
      this.historyRevision += 1
      this.publish()
      return result
    })
  }

  deleteRun(id) {
    return this.enqueue(async () => {
      if (this.machine.activeRun?.id === id) throw new Error('请先关闭地图追踪，再删除当前记录')
      const result = await this.repository.deleteRun(id)
      for (const [key, run] of this.machine.instances) {
        if (run.id === id) this.machine.instances.delete(key)
      }
      if (this.machine.lastSettledRun?.id === id) this.machine.lastSettledRun = null
      await this.refreshSummary()
      this.historyRevision += 1
      this.publish()
      return result
    })
  }

  exportCsv(filters, filePath) {
    return this.repository.exportCsv(filters, filePath, async (runs) => {
      const { enriched } = await this.enrichRunsWithValuation(runs)
      return enriched
    })
  }

  async shutdown({ normal = true } = {}) {
    this.stopping = true
    this.initializationState = 'stopped'
    this.clearStashPublishTimer()
    this.unsubscribeEvents?.()
    this.unsubscribeEvents = null
    this.unsubscribeClientSnapshot?.()
    this.unsubscribeClientSnapshot = null
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.tickTimer = null
    await this.initializationPromise?.catch(() => {})
    await this.workQueue
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight])
    if (normal && this.machine?.activeRun) this.machine.finish('app-exit', this.now())
    if (this.machine) await this.persistTransition({ forceActiveWrite: true })
  }
}
