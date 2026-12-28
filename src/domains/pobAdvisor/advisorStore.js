import { markRaw, toRaw } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../../api/electron.js'
import {
  ANIMATE_GUARDIAN_SLOTS,
  compareCardsBySortMode,
  createDefaultAdvisorPreferences,
  createEmptyMercenaryConfig,
  formatWaitDuration,
  isLevelUpPassiveCard,
  normalizeComputeMode,
  normalizeSortMode,
  projectTradeResultsForSortMode,
  projectTradeSlotResultForSortMode,
  resolveTradeSlotResultForSortMode,
  sanitizeMercenaryConfig,
  sanitizeRetainedModsBySlot
} from '../../../shared/pobAdvisor.js'

const SORT_MODE_STORAGE_KEY = 'pobAdvisor.sortMode'

function createEmptyTaskState() {
  return {
    active: false,
    taskId: '',
    kind: '',
    mode: 'local',
    label: '',
    jobId: '',
    jobType: '',
    jobStatus: '',
    stage: '',
    stageIndex: 0,
    stageTotal: 0,
    completedStages: [],
    queue: null,
    etaAnchorSeconds: null,
    etaAnchorAt: 0,
    version: null,
    batch: null,
    reconnecting: false,
    disconnectedSeconds: 0,
    recovered: false,
    pollIntervalSeconds: 3,
    startedAt: 0,
    updatedAt: 0
  }
}

let globalListenerDisposers = null
let globalNotifyCallback = null
const storeMetaMap = new WeakMap()

function resolveStoreMetaKey(store) {
  if (!store || typeof store !== 'object') return store
  if (store.$state && typeof store.$state === 'object') {
    return toRaw(store.$state)
  }
  return toRaw(store)
}

function getStoreMeta(store) {
  const key = resolveStoreMetaKey(store)
  let meta = storeMetaMap.get(key)
  if (!meta) {
    meta = {
      retiredTaskIds: new Set(),
      retiredJobIds: new Set(),
      appliedReportSessionIds: new Set(),
      pendingPreviousReport: null,
      tradeScanSeq: 0,
      activeTaskSeq: 0,
      activeTaskOwner: 0,
      activeTaskBaseSessionId: null,
      activeTaskAppliedOwner: 0,
      activeTaskAppliedSessionId: ''
    }
    storeMetaMap.set(key, meta)
  }
  return meta
}

function claimActiveTaskOwner(store, { baseSessionId = null } = {}) {
  const meta = getStoreMeta(store)
  const ownerSeq = ++meta.activeTaskSeq
  meta.activeTaskOwner = ownerSeq
  meta.activeTaskBaseSessionId = baseSessionId
  meta.activeTaskAppliedOwner = 0
  meta.activeTaskAppliedSessionId = ''
  return ownerSeq
}

function isActiveTaskOwner(store, ownerSeq) {
  return ownerSeq > 0 && getStoreMeta(store).activeTaskOwner === ownerSeq
}

function rememberRetiredId(set, id) {
  const val = String(id || '').trim()
  if (!val) return
  set.add(val)
  if (set.size > 40) {
    const first = set.values().next().value
    if (first) set.delete(first)
  }
}

function loadSavedSortMode() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return normalizeSortMode(window.localStorage.getItem(SORT_MODE_STORAGE_KEY))
    }
  } catch { /* ignore storage errors */ }
  return 'max_upgrade'
}

function saveSortMode(mode) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SORT_MODE_STORAGE_KEY, normalizeSortMode(mode))
    }
  } catch { /* ignore storage errors */ }
}

function wrapReportReadonlyBranches(report) {
  if (!report || typeof report !== 'object') return report
  return {
    ...report,
    snapshot: report.snapshot ? markRaw(report.snapshot) : report.snapshot,
    localOptimizations: report.localOptimizations ? markRaw(report.localOptimizations) : report.localOptimizations,
    referenceDiff: report.referenceDiff ? markRaw(report.referenceDiff) : report.referenceDiff,
    diagnostics: report.diagnostics ? markRaw(report.diagnostics) : report.diagnostics,
    overview: Array.isArray(report.overview) ? markRaw(report.overview) : report.overview
  }
}

function mergeTradeResultsIntoOverview(currentOverview = [], nextTradeResultsBySlot = {}, updatedSlotNames = null, sortMode = 'max_upgrade') {
  const replaceAllTradeSlots = updatedSlotNames == null
  const updatedSet = replaceAllTradeSlots ? null : new Set((updatedSlotNames || []).filter(Boolean))
  const retained = (Array.isArray(currentOverview) ? currentOverview : []).filter(card => {
    if (!card) return false
    if (card.category !== 'trade') return true
    if (card.subType === 'watchersEye') return true
    if (replaceAllTradeSlots) return false
    const cardSlot = card.slotName || card.patch?.slotName || ''
    return !updatedSet.has(cardSlot)
  })

  const added = []
  const seenIds = new Set(retained.map(c => c.id).filter(Boolean))
  const targetSlots = replaceAllTradeSlots
    ? Object.keys(nextTradeResultsBySlot || {})
    : [...updatedSet]
  for (const slotName of targetSlots) {
    const slotResult = nextTradeResultsBySlot?.[slotName]
    const resolved = resolveTradeSlotResultForSortMode(slotResult, sortMode)
    if (!resolved.valid) continue
    // Select Top 2 per slot strictly AFTER resolving & sorting for the active sortMode
    const passedTop = resolved.recommended.filter(card => card && card.passed !== false).slice(0, 2)
    for (const card of passedTop) {
      if (card.id && seenIds.has(card.id)) continue
      if (card.id) seenIds.add(card.id)
      added.push(card)
    }
  }

  const merged = [...retained, ...added].sort((a, b) => compareCardsBySortMode(a, b, sortMode))
  return markRaw(merged)
}

function projectReportForSortMode(report, sortMode = 'max_upgrade') {
  if (!report || typeof report !== 'object') return report
  const mode = normalizeSortMode(sortMode)
  const projectedTrade = projectTradeResultsForSortMode(report.tradeResultsBySlot || {}, mode)
  const projectedOverview = mergeTradeResultsIntoOverview(report.overview || [], projectedTrade, null, mode)
  return wrapReportReadonlyBranches({
    ...report,
    preferences: {
      ...(report.preferences || {}),
      sortMode: mode
    },
    tradeResultsBySlot: projectedTrade,
    overview: projectedOverview
  })
}

function syncSelectedTradeItemsWithSlots(selectedItems = [], projectedTradeResultsBySlot = {}) {
  if (!Array.isArray(selectedItems) || !selectedItems.length) {
    return { items: selectedItems, changed: false }
  }
  const cardById = new Map()
  for (const slotResult of Object.values(projectedTradeResultsBySlot || {})) {
    if (!slotResult || slotResult.staleForSortMode) continue
    for (const card of [...(slotResult.recommended || []), ...(slotResult.intercepted || [])]) {
      if (card?.id && !cardById.has(card.id)) {
        cardById.set(card.id, card)
      }
    }
  }

  let changed = false
  const nextItems = []
  for (const item of selectedItems) {
    if (!item || item.category !== 'trade' || item.subType === 'watchersEye') {
      nextItems.push(item)
      continue
    }
    const slotName = item.patch?.slotName || item.slotName || ''
    const slotResult = slotName ? projectedTradeResultsBySlot?.[slotName] : null
    if (slotResult?.staleForSortMode) {
      changed = true
      continue
    }
    const updatedCard = cardById.get(item.id)
    if (!updatedCard) {
      nextItems.push(item)
      continue
    }
    const nextPatches = Array.isArray(updatedCard.bundlePatches) && updatedCard.bundlePatches.length
      ? updatedCard.bundlePatches
      : (Array.isArray(updatedCard.bundleSwap?.patches) && updatedCard.bundleSwap.patches.length
          ? updatedCard.bundleSwap.patches
          : (updatedCard.patch ? [updatedCard.patch] : []))
    if (!nextPatches.length) {
      changed = true
      continue
    }
    const nextTitle = updatedCard.bundleSwap?.passed
      ? `${updatedCard.title}（${updatedCard.bundleSwap.label}）`
      : updatedCard.title
    const nextPriceText = updatedCard.costDisplayText || updatedCard.priceText || ''
    const prevRaw = item.patch?.rawText || ''
    const nextRaw = nextPatches[0]?.rawText || ''
    if (prevRaw !== nextRaw || item.priceText !== nextPriceText || item.title !== nextTitle) {
      changed = true
      nextItems.push({
        ...item,
        title: nextTitle,
        priceText: nextPriceText,
        patch: markRaw(nextPatches[0]),
        patches: markRaw(nextPatches)
      })
    } else {
      nextItems.push(item)
    }
  }
  return { items: nextItems, changed }
}

function isSupportSetPatch(patch) {
  return Boolean(
    patch && (
      patch.type === 'replaceSupports' ||
      patch.type === 'replaceSupportSet' ||
      patch.type === 'replaceMainSupports' ||
      patch.type === 'replaceSkillSupports'
    )
  )
}

function isSingleGemPatch(patch) {
  return Boolean(patch && (patch.type === 'upgradeGem' || patch.type === 'replaceGem'))
}

function extractModifiedNodeIds(patch) {
  const ids = new Set()
  if (!patch || patch.type !== 'modifyNodes') return ids
  for (const id of patch.addNodeIds || []) ids.add(Number(id))
  for (const id of patch.removeNodeIds || []) ids.add(Number(id))
  return ids
}

function createEmptyMinionDraft() {
  const items = {}
  for (const slot of ANIMATE_GUARDIAN_SLOTS) {
    items[slot.slotName] = ''
  }
  return {
    spectres: [],
    animateGuardian: {
      enabled: false,
      items,
      gloveVaalCurse: ''
    }
  }
}

function normalizeMinionDraftFromConfig(cfg) {
  const draft = createEmptyMinionDraft()
  draft.spectres = Array.isArray(cfg?.spectres) ? [...cfg.spectres] : []
  draft.animateGuardian.enabled = Boolean(cfg?.animateGuardian?.enabled)
  draft.animateGuardian.gloveVaalCurse = cfg?.animateGuardian?.gloveVaalCurse || ''
  for (const slot of ANIMATE_GUARDIAN_SLOTS) {
    draft.animateGuardian.items[slot.slotName] = cfg?.animateGuardian?.items?.[slot.slotName] || ''
  }
  return draft
}

function normalizeMercenaryDraftFromConfig(cfg) {
  return sanitizeMercenaryConfig(cfg)
}

function serializeMercenaryComparable(cfg) {
  const clean = sanitizeMercenaryConfig(cfg)
  return JSON.stringify({
    enabled: clean.enabled,
    role: clean.role,
    archetypeId: clean.archetypeId,
    name: clean.name,
    level: clean.level,
    primarySkill: clean.primarySkill,
    supportGems: [...clean.supportGems].sort(),
    auras: [...clean.auras].sort(),
    curses: [...clean.curses].sort(),
    gearIds: [...clean.gearIds].sort(),
    uniqueItemCount: clean.uniqueItemCount,
    customXmlLen: clean.customXml ? clean.customXml.length : 0,
    embeddedCount: clean.embeddedItemRaws.length
  })
}

function resolveExpectedSourceLabel(input = {}) {
  const mode = input?.source || 'self'
  if (mode === 'localBuild') {
    return String(input.localBuildPath || '').replace(/\.xml$/i, '')
  }
  if (mode === 'code') {
    const charName = String(input.character || '').trim()
    const league = String(input.league || '').trim()
    if (charName) return league ? `${charName} (${league})` : charName
    return '导入的 PoB 构筑'
  }
  const charName = String(input.character || '').trim()
  const league = String(input.league || '').trim()
  if (charName && league) return `${charName} (${league})`
  return charName
}

export const usePobAdvisorStore = defineStore('pobAdvisor', {
  state: () => ({
    status: {
      loaded: false,
      pobInstalled: false,
      pobDir: '',
      pobInstallKind: 'none',
      pobVersion: '',
      pythonReady: false,
      ready: false,
      localBuilds: [],
      computeMode: null,
      savedComputeMode: null,
      recommendedComputeMode: 'local',
      online: null,
      activeTask: null,
      aiConfig: { enabled: false, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hasApiKey: false }
    },
    statusError: '',
    onlineStatusLoading: false,
    modeSwitching: false,
    advisorPageVisible: false,
    _statusSeq: 0,
    _modeSwitchSeq: 0,
    _taskEpoch: 0,
    _clearEpoch: 0,
    _lastClearedAt: 0,
    taskState: createEmptyTaskState(),
    sortMode: loadSavedSortMode(),
    preferences: {
      ...createDefaultAdvisorPreferences(),
      sortMode: loadSavedSortMode()
    },
    analyzing: false,
    recalculating: false,
    progressText: '',
    progressPercent: 0,
    progressPhase: '',
    progressStartedAt: 0,
    error: '',
    errorDetails: [],
    blockingErrorDetails: [],
    nonBlockingErrorDetails: [],
    report: null,
    selectedItems: [],
    bundleLoading: false,
    bundleResult: null,
    bundleError: '',
    tradeScanningSlot: '',
    tradeScanningTop: false,
    tradeError: '',
    watchersEyeScanningComboId: '',
    watchersEyeError: '',
    auraConfigOpen: false,
    activeLevelUpOptionId: '',
    aiDrawerOpen: false,
    aiLoading: false,
    aiError: '',
    aiMessages: [],
    prefillCode: '',
    prefillLeague: '',
    prefillCharacter: '',
    minionDraft: createEmptyMinionDraft(),
    mercenaryDraft: createEmptyMercenaryConfig()
  }),
  getters: {
    computeMode: state => normalizeComputeMode(state.status.computeMode) || 'local',
    isOnlineMode() {
      return this.computeMode === 'online'
    },
    hasLocalBuilds: state => Boolean(state.status.pobInstalled && Array.isArray(state.status.localBuilds) && state.status.localBuilds.length > 0),
    hasActiveTask: state => Boolean(
      state.analyzing ||
      state.recalculating ||
      state.tradeScanningSlot ||
      state.tradeScanningTop ||
      state.watchersEyeScanningComboId ||
      state.bundleLoading ||
      state.taskState.active
    ),
    activeTaskMode(state) {
      return state.taskState.mode || this.computeMode
    },
    globalTaskSummary(state) {
      const ts = state.taskState
      if (ts.reconnecting) return '网络重连中（服务端保留 5 分钟）'
      if (ts.mode === 'online' && ts.jobStatus === 'queued') {
        const rawAhead = ts.queue?.aheadCount
        const ahead = (rawAhead != null && rawAhead !== '' && Number.isFinite(Number(rawAhead)))
          ? Number(rawAhead)
          : null
        const eta = ts.queue?.etaReliable && ts.queue?.estimatedStartWaitSeconds != null
          ? ` · 约 ${formatWaitDuration(ts.queue.estimatedStartWaitSeconds)}`
          : ''
        const batchPrefix = ts.batch?.total > 1 ? `第 ${ts.batch.current}/${ts.batch.total} 批 · ` : ''
        if (ahead !== null) {
          return `${batchPrefix}排队中 · 前方 ${ahead} 个${eta}`
        }
        return `${batchPrefix}排队等待中…`
      }
      const pct = Math.max(0, Math.min(100, Math.round(Number(state.progressPercent) || 0)))
      const batchPrefix = ts.batch?.total > 1 ? `第 ${ts.batch.current}/${ts.batch.total} 批 · ` : ''
      return `${batchPrefix}${state.progressText || `计算中 ${pct}%`}`
    },
    selectedIds: state => new Set(state.selectedItems.map(item => item.id)),
    selectedPatches: state => state.selectedItems.flatMap(item =>
      Array.isArray(item.patches) && item.patches.length
        ? item.patches
        : (item.patch ? [item.patch] : [])
    ),
    isMinionDraftDirty: state => {
      const saved = state.report?.minionConfig || createEmptyMinionDraft()
      const draft = state.minionDraft || createEmptyMinionDraft()
      const savedSpectres = [...(saved.spectres || [])].sort().join(',')
      const curSpectres = [...(draft.spectres || [])].sort().join(',')
      if (savedSpectres !== curSpectres) return true
      const curHasAny = Object.values(draft.animateGuardian?.items || {}).some(Boolean) || Boolean(draft.animateGuardian?.gloveVaalCurse)
      const curEffectiveAgEnabled = Boolean(draft.animateGuardian?.enabled) && curHasAny
      if (Boolean(saved.animateGuardian?.enabled) !== curEffectiveAgEnabled) return true
      if ((saved.animateGuardian?.gloveVaalCurse || '') !== (draft.animateGuardian?.gloveVaalCurse || '')) return true
      for (const slot of ANIMATE_GUARDIAN_SLOTS) {
        const a = saved.animateGuardian?.items?.[slot.slotName] || ''
        const b = draft.animateGuardian?.items?.[slot.slotName] || ''
        if (a !== b) return true
      }
      return false
    },
    isMercenaryDraftDirty: state => {
      const saved = state.report?.mercenaryConfig || createEmptyMercenaryConfig()
      const draft = state.mercenaryDraft || createEmptyMercenaryConfig()
      return serializeMercenaryComparable(saved) !== serializeMercenaryComparable(draft)
    }
  },
  actions: {
    setSortMode(mode) {
      const next = normalizeSortMode(mode)
      this.sortMode = next
      this.preferences = {
        ...this.preferences,
        sortMode: next
      }
      saveSortMode(next)
      if (this.report) {
        const projected = projectReportForSortMode(this.report, next)
        this.report = projected
        const synced = syncSelectedTradeItemsWithSlots(this.selectedItems, projected.tradeResultsBySlot)
        if (synced.changed) {
          this.selectedItems = synced.items
          this.bundleResult = null
          this.bundleError = ''
        }
      }
    },

    syncMinionDraftFromReport(report = this.report) {
      this.minionDraft = normalizeMinionDraftFromConfig(report?.minionConfig)
      this.mercenaryDraft = normalizeMercenaryDraftFromConfig(report?.mercenaryConfig)
    },

    buildCleanMercenaryDraft() {
      return sanitizeMercenaryConfig(this.mercenaryDraft)
    },

    async parseMercenaryInput(text, preferredRole = null) {
      return await electronApi.pobAdvisor.parseMercenary({
        text: String(text || '').trim(),
        preferredRole
      })
    },

    buildCleanMinionDraft() {
      const draft = this.minionDraft || createEmptyMinionDraft()
      const cleanItems = {}
      for (const slot of ANIMATE_GUARDIAN_SLOTS) {
        const val = draft.animateGuardian?.items?.[slot.slotName]
        if (val) cleanItems[slot.slotName] = val
      }
      const gloveVaalCurse = draft.animateGuardian?.gloveVaalCurse || ''
      const hasAny = Object.keys(cleanItems).length > 0 || Boolean(gloveVaalCurse)
      return {
        spectres: [...(draft.spectres || [])],
        animateGuardian: {
          enabled: Boolean(draft.animateGuardian?.enabled) && hasAny,
          items: cleanItems,
          gloveVaalCurse
        }
      }
    },

    async refreshStatus(options = {}) {
      const myStatusSeq = ++this._statusSeq
      const myClearEpoch = this._clearEpoch
      const res = await electronApi.pobAdvisor.getStatus(options)
      if (myStatusSeq !== this._statusSeq) return res
      if (res?.success && res.data) {
        const { lastReport, ...envStatus } = res.data
        this.status = { loaded: true, ...envStatus }
        this.statusError = ''
        if (envStatus.activeTask && !this.hasActiveTask && myClearEpoch === this._clearEpoch) {
          this.syncActiveTaskFromMain(envStatus.activeTask)
        }
        if (myClearEpoch === this._clearEpoch && !this.report && lastReport) {
          this.report = projectReportForSortMode(lastReport, this.sortMode)
          this.preferences = {
            ...this.preferences,
            ...(lastReport.preferences || {}),
            sortMode: this.sortMode,
            retainedModsBySlot: sanitizeRetainedModsBySlot(lastReport.preferences?.retainedModsBySlot)
          }
          this.syncMinionDraftFromReport(lastReport)
        }
      } else {
        this.status.loaded = true
        this.statusError = res?.error?.message || ''
      }
      return res
    },

    async refreshOnlineStatus() {
      if (this.onlineStatusLoading) return null
      const myModeSeq = this._modeSwitchSeq
      this.onlineStatusLoading = true
      try {
        const res = await electronApi.pobAdvisor.refreshOnlineStatus?.()
        if (myModeSeq === this._modeSwitchSeq && res?.success && res.data) {
          this.status = { ...this.status, online: res.data }
        }
        return res
      } finally {
        this.onlineStatusLoading = false
      }
    },

    async setComputeMode(mode, { cancelActive = false } = {}) {
      const target = normalizeComputeMode(mode)
      if (!target) return false
      const meta = getStoreMeta(this)
      const myModeSeq = ++this._modeSwitchSeq
      this._statusSeq += 1
      this.modeSwitching = true
      const shouldCancel = Boolean(cancelActive || this.hasActiveTask)
      if (shouldCancel) {
        this._taskEpoch += 1
        if (this.taskState.taskId) rememberRetiredId(meta.retiredTaskIds, this.taskState.taskId)
        if (this.taskState.jobId) rememberRetiredId(meta.retiredJobIds, this.taskState.jobId)
        if (this.report?.partial) {
          this.report = meta.pendingPreviousReport
          this.syncMinionDraftFromReport(meta.pendingPreviousReport)
          meta.pendingPreviousReport = null
        }
        this.resetActiveTaskFlags()
      }
      try {
        const res = await electronApi.pobAdvisor.setComputeMode?.({
          mode: target,
          cancelActive: shouldCancel
        })
        if (myModeSeq !== this._modeSwitchSeq) {
          return false
        }
        if (!res?.success || !res.data) {
          this.error = res?.error?.message || '切换计算模式失败'
          return false
        }
        const { lastReport: _ignore, ...envStatus } = res.data
        this.status = { loaded: true, ...envStatus }
        this.error = ''
        return true
      } finally {
        if (myModeSeq === this._modeSwitchSeq) {
          this.modeSwitching = false
        }
      }
    },

    async clearCurrentSession() {
      const meta = getStoreMeta(this)
      const hadActiveTask = this.hasActiveTask
      this._clearEpoch += 1
      this._taskEpoch += 1
      this._statusSeq += 1
      this._lastClearedAt = Date.now()
      if (this.taskState.taskId) rememberRetiredId(meta.retiredTaskIds, this.taskState.taskId)
      if (this.taskState.jobId) rememberRetiredId(meta.retiredJobIds, this.taskState.jobId)
      meta.pendingPreviousReport = null

      this.report = null
      this.selectedItems = []
      this.bundleResult = null
      this.bundleError = ''
      this.tradeError = ''
      this.watchersEyeError = ''
      this.error = ''
      this.errorDetails = []
      this.blockingErrorDetails = []
      this.nonBlockingErrorDetails = []
      this.auraConfigOpen = false
      this.activeLevelUpOptionId = ''
      this.aiDrawerOpen = false
      this.aiLoading = false
      this.aiError = ''
      this.aiMessages = []
      this.prefillCode = ''
      this.prefillLeague = ''
      this.prefillCharacter = ''
      this.minionDraft = createEmptyMinionDraft()
      this.mercenaryDraft = createEmptyMercenaryConfig()
      this.resetActiveTaskFlags()

      try {
        if (typeof electronApi.pobAdvisor.clearSession === 'function') {
          await electronApi.pobAdvisor.clearSession()
        } else if (hadActiveTask && typeof electronApi.pobAdvisor.cancelTask === 'function') {
          await electronApi.pobAdvisor.cancelTask()
        }
      } catch {
        /* local UI state is already cleared cleanly */
      }
      return true
    },

    async ensureReadyForComputeAction() {
      if (!this.status.loaded) {
        await this.refreshStatus({ checkOnline: false })
      }
      return true
    },

    async probeBackgroundRecovery() {
      if (typeof electronApi.pobAdvisor.getActiveTask !== 'function') return null
      const myClearEpoch = this._clearEpoch
      try {
        const res = await electronApi.pobAdvisor.getActiveTask()
        if (myClearEpoch === this._clearEpoch && res?.success && res.data && !this.hasActiveTask) {
          this.syncActiveTaskFromMain(res.data)
        }
        return res?.data || null
      } catch {
        return null
      }
    },

    syncActiveTaskFromMain(activeTask) {
      if (!activeTask) return
      claimActiveTaskOwner(this)
      const kind = activeTask.kind || 'analyze'
      const normalizedActiveMode = normalizeComputeMode(activeTask.mode)
      if (!this.status.loaded && !this.status.computeMode && normalizedActiveMode) {
        this.status.computeMode = normalizedActiveMode
      }
      const mode = normalizedActiveMode || this.computeMode
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        taskId: activeTask.id || '',
        kind,
        mode,
        label: activeTask.label || '',
        recovered: Boolean(activeTask.recovered),
        startedAt: activeTask.startedAt || Date.now()
      }
      if (kind === 'analyze') this.analyzing = true
      else if (kind === 'recalculate') this.recalculating = true
      else if (kind === 'tradeTop') this.tradeScanningTop = true
      else if (kind === 'bundle') this.bundleLoading = true
      if (activeTask.lastProgress) {
        this.setProgress(activeTask.lastProgress)
      }
    },

    resetActiveTaskFlags() {
      const meta = getStoreMeta(this)
      meta.activeTaskOwner = 0
      meta.activeTaskBaseSessionId = null
      meta.activeTaskAppliedOwner = 0
      meta.activeTaskAppliedSessionId = ''
      this.analyzing = false
      this.recalculating = false
      this.tradeScanningSlot = ''
      this.tradeScanningTop = false
      this.watchersEyeScanningComboId = ''
      this.bundleLoading = false
      this.progressText = ''
      this.progressPercent = 0
      this.progressPhase = ''
      this.progressStartedAt = 0
      this.taskState = createEmptyTaskState()
    },

    setProgress(progress) {
      if (!progress || typeof progress !== 'object') return
      const meta = getStoreMeta(this)
      if (progress.taskId && meta.retiredTaskIds.has(String(progress.taskId))) return
      if (progress.jobId && meta.retiredJobIds.has(String(progress.jobId))) return
      if (progress.timestamp && this._lastClearedAt && Number(progress.timestamp) <= this._lastClearedAt) return
      if (
        this.taskState.taskId &&
        progress.taskId &&
        progress.taskId !== this.taskState.taskId &&
        !progress.recovered
      ) {
        return
      }
      if (
        progress.mode &&
        this.taskState.mode &&
        progress.mode !== this.taskState.mode &&
        !progress.recovered
      ) {
        return
      }
      // Never revive an inactive/cancelled task from a late out-of-order progress packet
      if (!this.hasActiveTask && !progress.recovered) {
        return
      }
      if (progress.recovered && !this.status.loaded && !this.status.computeMode) {
        const recoveredMode = normalizeComputeMode(progress.mode)
        if (recoveredMode) {
          this.status.computeMode = recoveredMode
        }
      }
      if (progress.message) this.progressText = progress.message
      if (progress.phase) this.progressPhase = progress.phase
      if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
        this.progressPercent = Math.max(0, Math.min(100, Math.round(progress.percent)))
      }
      const next = {
        ...this.taskState,
        active: this.hasActiveTask || Boolean(progress.recovered),
        mode: progress.mode || this.taskState.mode || this.computeMode,
        updatedAt: Date.now()
      }
      if (!next.startedAt) next.startedAt = this.progressStartedAt || Date.now()
      if (progress.taskId && !next.taskId) next.taskId = progress.taskId
      if (progress.jobId) next.jobId = progress.jobId
      if (progress.jobType) next.jobType = progress.jobType
      if (progress.taskKind && !next.kind) next.kind = progress.taskKind
      if (progress.jobStatus) next.jobStatus = progress.jobStatus
      if (progress.stage || progress.phase) next.stage = progress.stage || progress.phase
      if (typeof progress.stageIndex === 'number') next.stageIndex = progress.stageIndex
      if (typeof progress.stageTotal === 'number') next.stageTotal = progress.stageTotal
      if (Array.isArray(progress.completedStages)) next.completedStages = [...progress.completedStages]
      if (progress.version) next.version = progress.version
      if (progress.batch !== undefined) next.batch = progress.batch
      if (progress.pollIntervalSeconds) next.pollIntervalSeconds = Number(progress.pollIntervalSeconds) || 3
      if (typeof progress.reconnecting === 'boolean') next.reconnecting = progress.reconnecting
      if (typeof progress.disconnectedSeconds === 'number') next.disconnectedSeconds = progress.disconnectedSeconds
      if (progress.recovered) next.recovered = true
      if (progress.queue) {
        next.queue = progress.queue
        if (progress.queue.etaReliable !== false && progress.queue.estimatedStartWaitSeconds != null) {
          next.etaAnchorSeconds = Number(progress.queue.estimatedStartWaitSeconds)
          next.etaAnchorAt = Date.now()
        } else {
          next.etaAnchorSeconds = null
          next.etaAnchorAt = 0
        }
      }
      this.taskState = next
    },

    applyStageResult(stageResult) {
      if (!stageResult?.partialReport) return
      const meta = getStoreMeta(this)
      if (stageResult.taskId && meta.retiredTaskIds.has(String(stageResult.taskId))) return
      if (stageResult.jobId && meta.retiredJobIds.has(String(stageResult.jobId))) return
      if (stageResult.timestamp && this._lastClearedAt && Number(stageResult.timestamp) <= this._lastClearedAt) return
      const acceptingStage = Boolean(this.analyzing || this.recalculating || this.taskState.recovered)
      if (!acceptingStage) return
      if (
        stageResult.mode &&
        this.taskState.mode &&
        stageResult.mode !== this.taskState.mode
      ) {
        return
      }
      if (
        this.taskState.taskId &&
        stageResult.taskId &&
        stageResult.taskId !== this.taskState.taskId
      ) {
        return
      }
      if (stageResult.taskId && !this.taskState.taskId) {
        this.taskState = { ...this.taskState, taskId: stageResult.taskId }
      }
      const keepMinionDraft = this.isMinionDraftDirty
      const keepMercenaryDraft = this.isMercenaryDraftDirty
      const preview = { ...stageResult.partialReport, partial: true }
      this.report = wrapReportReadonlyBranches(preview)
      if (Array.isArray(stageResult.completedStages)) {
        this.taskState = {
          ...this.taskState,
          completedStages: [...stageResult.completedStages]
        }
      }
      if (!keepMinionDraft) {
        this.minionDraft = normalizeMinionDraftFromConfig(preview?.minionConfig)
      }
      if (!keepMercenaryDraft) {
        this.mercenaryDraft = normalizeMercenaryDraftFromConfig(preview?.mercenaryConfig)
      }
    },

    applyTaskFinished(finished) {
      if (!finished || typeof finished !== 'object') return
      const meta = getStoreMeta(this)
      if (finished.taskId && meta.retiredTaskIds.has(String(finished.taskId))) return
      if (finished.jobId && meta.retiredJobIds.has(String(finished.jobId))) return
      if (finished.timestamp && this._lastClearedAt && Number(finished.timestamp) <= this._lastClearedAt) return
      if (finished.taskId) rememberRetiredId(meta.retiredTaskIds, finished.taskId)
      if (this.taskState.jobId && (!finished.taskId || finished.taskId === this.taskState.taskId)) {
        rememberRetiredId(meta.retiredJobIds, this.taskState.jobId)
      }
      const knownComputeMode = this.status.loaded ? normalizeComputeMode(this.status.computeMode) : null
      const modeMismatch = Boolean(
        finished.mode && (
          knownComputeMode
            ? finished.mode !== knownComputeMode
            : (!finished.recovered && finished.mode !== this.computeMode)
        )
      )
      if (finished.recovered && !modeMismatch && !this.status.loaded && !this.status.computeMode) {
        const recoveredMode = normalizeComputeMode(finished.mode)
        if (recoveredMode) {
          this.status.computeMode = recoveredMode
        }
      }
      const kindMismatch = Boolean(
        !finished.recovered &&
        finished.kind &&
        this.taskState.kind &&
        finished.kind !== this.taskState.kind
      )
      const taskIdMismatch = Boolean(
        !finished.recovered &&
        finished.taskId &&
        this.taskState.taskId &&
        finished.taskId !== this.taskState.taskId
      )
      const externalSessionSwitched = Boolean(
        !finished.recovered &&
        meta.activeTaskBaseSessionId !== null &&
        !this.report?.partial &&
        meta.activeTaskAppliedOwner !== meta.activeTaskOwner &&
        (this.report?.sessionId || '') !== meta.activeTaskBaseSessionId
      )
      const canApplyResult = !modeMismatch && !kindMismatch && !taskIdMismatch && !externalSessionSwitched && Boolean(finished.recovered || this.hasActiveTask)
      if (finished.report && canApplyResult) {
        const sid = String(finished.report.sessionId || '')
        const alreadyApplied = Boolean(
          (meta.activeTaskOwner > 0 && meta.activeTaskAppliedOwner === meta.activeTaskOwner && (!sid || sid === meta.activeTaskAppliedSessionId)) ||
          (!finished.recovered && sid && meta.appliedReportSessionIds.has(sid))
        )
        if (!alreadyApplied) {
          this.report = projectReportForSortMode(finished.report, this.sortMode)
          meta.pendingPreviousReport = null
          this.preferences = {
            ...this.preferences,
            ...(finished.report.preferences || {}),
            sortMode: this.sortMode,
            retainedModsBySlot: sanitizeRetainedModsBySlot(finished.report.preferences?.retainedModsBySlot)
          }
          this.syncMinionDraftFromReport(finished.report)
          if (sid) rememberRetiredId(meta.appliedReportSessionIds, sid)
          if (meta.activeTaskOwner > 0) {
            meta.activeTaskAppliedOwner = meta.activeTaskOwner
            meta.activeTaskAppliedSessionId = sid
          }
        }
      } else if (finished.bundleResult && canApplyResult) {
        this.bundleResult = finished.bundleResult
      } else if ((!finished.success || finished.cancelled) && this.report?.partial) {
        this.report = meta.pendingPreviousReport
        this.syncMinionDraftFromReport(meta.pendingPreviousReport)
        meta.pendingPreviousReport = null
      }
      const shouldResetRecoveredTask = Boolean(
        finished.recovered && (
          !modeMismatch ||
          (this.taskState.recovered && (!finished.taskId || !this.taskState.taskId || finished.taskId === this.taskState.taskId))
        )
      )
      if (shouldResetRecoveredTask) {
        this.resetActiveTaskFlags()
      }
      if (!finished.cancelled && canApplyResult && typeof globalNotifyCallback === 'function') {
        // Light non-focus-stealing notification when user is away from the advisor tab (or recovered in background)
        if (!this.advisorPageVisible || finished.recovered) {
          globalNotifyCallback(finished)
        }
      }
    },

    installGlobalListeners({ onTaskFinishedNotify = null } = {}) {
      if (typeof onTaskFinishedNotify === 'function') {
        globalNotifyCallback = onTaskFinishedNotify
      }
      if (globalListenerDisposers) {
        return () => {}
      }
      const stopProgress = electronApi.pobAdvisor.onProgress?.(progress => {
        this.setProgress(progress)
      })
      const stopStage = electronApi.pobAdvisor.onStageResult?.(stageResult => {
        this.applyStageResult(stageResult)
      })
      const stopFinished = electronApi.pobAdvisor.onTaskFinished?.(finished => {
        this.applyTaskFinished(finished)
      })
      globalListenerDisposers = [stopProgress, stopStage, stopFinished].filter(fn => typeof fn === 'function')
      return () => {
        const list = globalListenerDisposers || []
        globalListenerDisposers = null
        globalNotifyCallback = null
        for (const fn of list) {
          try { fn() } catch { /* ignore */ }
        }
      }
    },

    async cancelActiveTask() {
      if (!this.hasActiveTask) return
      const meta = getStoreMeta(this)
      const cancelOwnerSeq = claimActiveTaskOwner(this)
      this._taskEpoch += 1
      if (this.taskState.taskId) rememberRetiredId(meta.retiredTaskIds, this.taskState.taskId)
      if (this.taskState.jobId) rememberRetiredId(meta.retiredJobIds, this.taskState.jobId)
      this.progressText = '正在取消计算任务…'
      try {
        if (typeof electronApi.pobAdvisor.cancelTask === 'function') {
          await electronApi.pobAdvisor.cancelTask()
        } else {
          await electronApi.pobAdvisor.cancelAnalyze?.()
          await electronApi.pobAdvisor.cancelTradeScan?.()
        }
      } finally {
        if (isActiveTaskOwner(this, cancelOwnerSeq)) {
          if (this.report?.partial) {
            this.report = meta.pendingPreviousReport
            this.syncMinionDraftFromReport(meta.pendingPreviousReport)
            meta.pendingPreviousReport = null
          }
          this.resetActiveTaskFlags()
        }
      }
    },

    async cancelAnalyze() {
      return await this.cancelActiveTask()
    },

    queueDiagnoseFromExport({ code, league, character }) {
      this.prefillCode = String(code || '')
      this.prefillLeague = String(league || '')
      this.prefillCharacter = String(character || '')
    },

    async analyze(input) {
      if (this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || this.hasActiveTask) return false
      const meta = getStoreMeta(this)
      const myOwnerSeq = claimActiveTaskOwner(this)
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode
      )
      const previousReport = this.report?.partial ? meta.pendingPreviousReport : this.report
      meta.pendingPreviousReport = previousReport
      this.analyzing = true
      this.error = ''
      this.errorDetails = []
      this.blockingErrorDetails = []
      this.nonBlockingErrorDetails = []
      this.tradeError = ''
      this.watchersEyeError = ''
      this.bundleResult = null
      this.bundleError = ''
      this.selectedItems = []
      this.activeLevelUpOptionId = ''
      this.aiMessages = []
      this.auraConfigOpen = false
      const startedAt = Date.now()
      this.progressText = myMode === 'online' ? '正在准备提交在线 PoB 计算队列…' : '正在初始化本地 PoB 引擎…'
      this.progressPercent = 4
      this.progressPhase = myMode === 'online' ? 'queued' : 'init'
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'analyze',
        mode: myMode,
        startedAt
      }
      let committed = false
      try {
        const payload = {
          ...input,
          preferences: this.preferences
        }
        const targetLabel = resolveExpectedSourceLabel(input)
        if (
          payload.minionConfig === undefined &&
          this.isMinionDraftDirty &&
          targetLabel &&
          targetLabel === previousReport?.sourceLabel
        ) {
          payload.minionConfig = this.buildCleanMinionDraft()
        }
        if (
          payload.mercenaryConfig === undefined &&
          this.isMercenaryDraftDirty &&
          targetLabel &&
          targetLabel === previousReport?.sourceLabel
        ) {
          payload.mercenaryConfig = this.buildCleanMercenaryDraft()
        }
        const res = await electronApi.pobAdvisor.analyze(payload)
        if (isResultStale()) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.error = res?.error?.message || '构筑分析失败'
            this.errorDetails = Array.isArray(res?.error?.details?.warnings) ? res.error.details.warnings : []
            this.blockingErrorDetails = Array.isArray(res?.error?.details?.blockingIssues) ? res.error.details.blockingIssues : []
            this.nonBlockingErrorDetails = Array.isArray(res?.error?.details?.nonBlockingWarnings) ? res.error.details.nonBlockingWarnings : []
          }
          return false
        }
        const sid = String(res.data?.sessionId || '')
        const alreadyAppliedByEvent = (
          meta.activeTaskAppliedOwner === myOwnerSeq &&
          (!sid || sid === meta.activeTaskAppliedSessionId)
        )
        if (!alreadyAppliedByEvent) {
          this.report = projectReportForSortMode(res.data, this.sortMode)
          this.preferences = {
            ...this.preferences,
            ...(res.data.preferences || {}),
            sortMode: this.sortMode,
            retainedModsBySlot: sanitizeRetainedModsBySlot(res.data.preferences?.retainedModsBySlot)
          }
          this.syncMinionDraftFromReport(res.data)
          if (sid) rememberRetiredId(meta.appliedReportSessionIds, sid)
          meta.activeTaskAppliedOwner = myOwnerSeq
          meta.activeTaskAppliedSessionId = sid
        }
        committed = true
        return true
      } catch (err) {
        if (isResultStale()) return false
        if (err?.code !== 'CANCELLED') {
          this.error = err?.message || '构筑分析发生异常'
        }
        return false
      } finally {
        if (isTaskOwner()) {
          if (!committed && this.report?.partial) {
            this.report = previousReport
            this.syncMinionDraftFromReport(previousReport)
          }
          meta.pendingPreviousReport = null
          this.resetActiveTaskFlags()
        }
      }
    },

    async recalculate(patch = {}) {
      if (!this.report || this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || !this.report || this.hasActiveTask) return false
      const meta = getStoreMeta(this)
      const mySessionId = this.report?.sessionId || ''
      const myOwnerSeq = claimActiveTaskOwner(this, { baseSessionId: mySessionId })
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isSameTaskSessionUpdate = () => (
        (meta.activeTaskAppliedOwner === myOwnerSeq && (this.report?.sessionId || '') === meta.activeTaskAppliedSessionId) ||
        Boolean(this.report?.partial)
      )
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode ||
        (!isSameTaskSessionUpdate() && (this.report?.sessionId || '') !== mySessionId)
      )
      const previousReport = this.report?.partial ? meta.pendingPreviousReport : this.report
      meta.pendingPreviousReport = previousReport
      this.recalculating = true
      this.error = ''
      this.errorDetails = []
      this.blockingErrorDetails = []
      this.nonBlockingErrorDetails = []
      this.bundleResult = null
      this.selectedItems = []
      this.activeLevelUpOptionId = ''
      const startedAt = Date.now()
      this.progressText = myMode === 'online' ? '正在按新配置提交在线重算队列…' : '正在按新配置重算 PoB…'
      this.progressPercent = 8
      this.progressPhase = myMode === 'online' ? 'queued' : 'loading'
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'recalculate',
        mode: myMode,
        startedAt
      }
      let committed = false
      try {
        const res = await electronApi.pobAdvisor.recalculate(patch)
        if (isResultStale()) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.error = res?.error?.message || '重算失败'
            this.errorDetails = Array.isArray(res?.error?.details?.warnings) ? res.error.details.warnings : []
            this.blockingErrorDetails = Array.isArray(res?.error?.details?.blockingIssues) ? res.error.details.blockingIssues : []
            this.nonBlockingErrorDetails = Array.isArray(res?.error?.details?.nonBlockingWarnings) ? res.error.details.nonBlockingWarnings : []
          }
          return false
        }
        const sid = String(res.data?.sessionId || '')
        const alreadyAppliedByEvent = (
          meta.activeTaskAppliedOwner === myOwnerSeq &&
          (!sid || sid === meta.activeTaskAppliedSessionId)
        )
        if (!alreadyAppliedByEvent) {
          this.report = projectReportForSortMode(res.data, this.sortMode)
          this.preferences = {
            ...this.preferences,
            ...(res.data.preferences || {}),
            sortMode: this.sortMode,
            retainedModsBySlot: sanitizeRetainedModsBySlot(res.data.preferences?.retainedModsBySlot)
          }
          this.syncMinionDraftFromReport(res.data)
          if (sid) rememberRetiredId(meta.appliedReportSessionIds, sid)
          meta.activeTaskAppliedOwner = myOwnerSeq
          meta.activeTaskAppliedSessionId = sid
        }
        committed = true
        return true
      } catch (err) {
        if (isResultStale()) return false
        if (err?.code !== 'CANCELLED') {
          this.error = err?.message || '重算发生异常'
        }
        return false
      } finally {
        if (isTaskOwner()) {
          if (!committed && this.report?.partial) {
            this.report = previousReport
            this.syncMinionDraftFromReport(previousReport)
          }
          meta.pendingPreviousReport = null
          this.resetActiveTaskFlags()
        }
      }
    },

    toggleUnlockUniqueSlot(slotName) {
      const current = new Set(this.preferences.unlockedUniqueSlots || [])
      if (current.has(slotName)) current.delete(slotName)
      else current.add(slotName)
      this.preferences.unlockedUniqueSlots = [...current]
      if (this.report) {
        return this.recalculate({ preferences: { unlockedUniqueSlots: this.preferences.unlockedUniqueSlots } })
      }
      return Promise.resolve(true)
    },

    getEffectiveRetainedMods(slot) {
      if (!slot?.slotName) return []
      const map = this.preferences.retainedModsBySlot || {}
      if (Object.prototype.hasOwnProperty.call(map, slot.slotName) && Array.isArray(map[slot.slotName])) {
        return map[slot.slotName]
      }
      return (slot.currentMods || [])
        .filter(m => m.queryable && m.recommendedRetain)
        .map(m => ({
          modKey: m.modKey,
          min: m.hasValue && Number.isFinite(Number(m.defaultMin)) ? Number(m.defaultMin) : null
        }))
    },

    setSlotRetainedMods(slotName, list) {
      const next = { ...(this.preferences.retainedModsBySlot || {}) }
      next[slotName] = list.map(item => ({
        modKey: item.modKey,
        min: item.min === '' || item.min === null || item.min === undefined || !Number.isFinite(Number(item.min))
          ? null
          : Number(item.min)
      }))
      this.preferences.retainedModsBySlot = next
    },

    toggleRetainedMod(slot, mod) {
      if (!slot?.slotName || !mod?.modKey || !mod.queryable) return
      const current = this.getEffectiveRetainedMods(slot).map(item => ({ ...item }))
      const idx = current.findIndex(item => item.modKey === mod.modKey)
      if (idx >= 0) {
        current.splice(idx, 1)
      } else {
        current.push({
          modKey: mod.modKey,
          min: mod.hasValue && Number.isFinite(Number(mod.defaultMin)) ? Number(mod.defaultMin) : null
        })
      }
      this.setSlotRetainedMods(slot.slotName, current)
    },

    setRetainedModMin(slot, modKey, value) {
      if (!slot?.slotName || !modKey) return
      const current = this.getEffectiveRetainedMods(slot).map(item => ({ ...item }))
      const target = current.find(item => item.modKey === modKey)
      if (!target) return
      const parsed = value === '' || value === null || value === undefined ? null : Number(value)
      target.min = Number.isFinite(parsed) ? parsed : null
      this.setSlotRetainedMods(slot.slotName, current)
    },

    resetRetainedModsToCore(slot) {
      if (!slot?.slotName) return
      const next = { ...(this.preferences.retainedModsBySlot || {}) }
      delete next[slot.slotName]
      this.preferences.retainedModsBySlot = next
    },

    clearRetainedMods(slot) {
      if (!slot?.slotName) return
      this.setSlotRetainedMods(slot.slotName, [])
    },

    async scanTradeSlot(slotName, league = '') {
      if (!this.report || this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || !this.report || this.hasActiveTask) return false
      const meta = getStoreMeta(this)
      const myOwnerSeq = claimActiveTaskOwner(this)
      const myScanSeq = ++meta.tradeScanSeq
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const mySessionId = this.report?.sessionId || ''
      const myObjective = this.preferences.objective
      const myBudget = this.preferences.budgetDivine
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode ||
        myScanSeq !== meta.tradeScanSeq ||
        (this.report?.sessionId || '') !== mySessionId ||
        this.preferences.objective !== myObjective ||
        this.preferences.budgetDivine !== myBudget
      )
      const startedAt = Date.now()
      this.tradeScanningSlot = slotName
      this.tradeError = ''
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'tradeSlot',
        mode: myMode,
        startedAt
      }
      const allSlots = [
        ...(this.report.localOptimizations?.slotWeights || []),
        ...(this.report.localOptimizations?.jewelSlotWeights || [])
      ]
      const slot = allSlots.find(s => s.slotName === slotName)
      const effectiveForSlot = slot ? this.getEffectiveRetainedMods(slot) : []
      const retainedModsBySlot = {
        ...(this.preferences.retainedModsBySlot || {}),
        ...(slot ? { [slotName]: effectiveForSlot } : {})
      }
      const tradePrefs = {
        budgetDivine: this.preferences.budgetDivine,
        objective: this.preferences.objective,
        sortMode: this.sortMode,
        tradeOnlineStatus: this.preferences.tradeOnlineStatus,
        retainedModsBySlot
      }
      try {
        const res = await electronApi.pobAdvisor.scanTradeSlot({
          slotName,
          league: league || this.report.league,
          preferences: tradePrefs
        })
        if (isResultStale() || !this.report) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.tradeError = res?.error?.message || '市集试算失败'
          }
          return false
        }
        const activeSortMode = this.sortMode
        const projectedSlot = projectTradeSlotResultForSortMode(res.data, activeSortMode)
        const nextTradeResultsBySlot = {
          ...(this.report.tradeResultsBySlot || {}),
          [slotName]: projectedSlot
        }
        this.report = {
          ...this.report,
          preferences: { ...(this.report.preferences || {}), ...tradePrefs, sortMode: activeSortMode },
          tradeResultsBySlot: nextTradeResultsBySlot,
          overview: mergeTradeResultsIntoOverview(this.report.overview, nextTradeResultsBySlot, [slotName], activeSortMode)
        }
        const synced = syncSelectedTradeItemsWithSlots(this.selectedItems, nextTradeResultsBySlot)
        if (synced.changed) {
          this.selectedItems = synced.items
          this.bundleResult = null
          this.bundleError = ''
        }
        return true
      } catch (err) {
        if (isResultStale()) return false
        this.tradeError = err?.message || '市集试算异常'
        return false
      } finally {
        if (isTaskOwner()) this.resetActiveTaskFlags()
      }
    },

    async scanTradeTop(league = '', count = 3) {
      if (!this.report || this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || !this.report || this.hasActiveTask) return false
      const meta = getStoreMeta(this)
      const myOwnerSeq = claimActiveTaskOwner(this)
      const myScanSeq = ++meta.tradeScanSeq
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const mySessionId = this.report?.sessionId || ''
      const myObjective = this.preferences.objective
      const myBudget = this.preferences.budgetDivine
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode ||
        myScanSeq !== meta.tradeScanSeq ||
        (this.report?.sessionId || '') !== mySessionId ||
        this.preferences.objective !== myObjective ||
        this.preferences.budgetDivine !== myBudget
      )
      const startedAt = Date.now()
      this.tradeScanningTop = true
      this.tradeError = ''
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'tradeTop',
        mode: myMode,
        startedAt
      }
      const tradePrefs = {
        budgetDivine: this.preferences.budgetDivine,
        objective: this.preferences.objective,
        sortMode: this.sortMode,
        tradeOnlineStatus: this.preferences.tradeOnlineStatus,
        retainedModsBySlot: { ...(this.preferences.retainedModsBySlot || {}) }
      }
      try {
        const res = await electronApi.pobAdvisor.scanTradeTop({
          league: league || this.report.league,
          count,
          preferences: tradePrefs
        })
        if (isResultStale() || !this.report) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.tradeError = res?.error?.message || '批量市集试算失败'
          }
          return false
        }
        const activeSortMode = this.sortMode
        const incoming = projectTradeResultsForSortMode(res.data || {}, activeSortMode)
        const updatedSlots = Object.keys(incoming)
        const nextTradeResultsBySlot = {
          ...(this.report.tradeResultsBySlot || {}),
          ...incoming
        }
        this.report = {
          ...this.report,
          preferences: { ...(this.report.preferences || {}), ...tradePrefs, sortMode: activeSortMode },
          tradeResultsBySlot: nextTradeResultsBySlot,
          overview: mergeTradeResultsIntoOverview(this.report.overview, nextTradeResultsBySlot, updatedSlots, activeSortMode)
        }
        const synced = syncSelectedTradeItemsWithSlots(this.selectedItems, nextTradeResultsBySlot)
        if (synced.changed) {
          this.selectedItems = synced.items
          this.bundleResult = null
          this.bundleError = ''
        }
        return true
      } catch (err) {
        if (isResultStale()) return false
        this.tradeError = err?.message || '批量市集试算异常'
        return false
      } finally {
        if (isTaskOwner()) this.resetActiveTaskFlags()
      }
    },

    async scanWatchersEyeCombo(combo, league = '') {
      if (!this.report || !combo?.comboId || !combo?.statIds?.length) return false
      if (this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || !this.report || this.hasActiveTask) return false
      const myOwnerSeq = claimActiveTaskOwner(this)
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const mySessionId = this.report?.sessionId || ''
      const myObjective = this.preferences.objective
      const myBudget = this.preferences.budgetDivine
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode ||
        (this.report?.sessionId || '') !== mySessionId ||
        this.preferences.objective !== myObjective ||
        this.preferences.budgetDivine !== myBudget
      )
      const startedAt = Date.now()
      this.watchersEyeScanningComboId = combo.comboId
      this.watchersEyeError = ''
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'watchersEye',
        mode: myMode,
        startedAt
      }
      const tradePrefs = {
        budgetDivine: this.preferences.budgetDivine,
        objective: this.preferences.objective,
        sortMode: this.sortMode,
        tradeOnlineStatus: this.preferences.tradeOnlineStatus
      }
      const label = (combo.modLinesZh || [combo.textZh]).filter(Boolean).join(' + ')
      try {
        const res = await electronApi.pobAdvisor.scanWatchersEye({
          comboId: combo.comboId,
          statIds: [...combo.statIds],
          label,
          league: league || this.report.league,
          preferences: tradePrefs
        })
        if (isResultStale() || !this.report) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.watchersEyeError = res?.error?.message || '守望之眼在售试算失败'
          }
          return false
        }
        const nextByCombo = {
          ...(this.report.watchersEyeResultsByCombo || {}),
          [combo.comboId]: res.data
        }
        this.report = {
          ...this.report,
          preferences: { ...(this.report.preferences || {}), ...tradePrefs },
          watchersEyeResultsByCombo: nextByCombo
        }
        return true
      } catch (err) {
        if (isResultStale()) return false
        this.watchersEyeError = err?.message || '守望之眼在售试算异常'
        return false
      } finally {
        if (isTaskOwner()) this.resetActiveTaskFlags()
      }
    },

    async openWatchersEyeTrade(combo, league = '') {
      if (!combo) return false
      const cachedUrl = this.report?.watchersEyeResultsByCombo?.[combo.comboId]?.officialSearchUrl
      if (cachedUrl) {
        await electronApi.pobAdvisor.openTradeUrl(cachedUrl)
        return true
      }
      if (combo.statIds?.length && electronApi.pobAdvisor.openWatchersEyeTrade) {
        const res = await electronApi.pobAdvisor.openWatchersEyeTrade({
          statIds: [...combo.statIds],
          league: league || this.report?.league || '',
          preferences: {
            budgetDivine: this.preferences.budgetDivine,
            tradeOnlineStatus: this.preferences.tradeOnlineStatus
          }
        })
        if (res?.success) return true
      }
      if (combo.tradeSearchUrl) {
        await electronApi.pobAdvisor.openTradeUrl(combo.tradeSearchUrl)
        return true
      }
      return false
    },

    async openReferenceTrade(card, league = '') {
      const spec = card?.tradeSearch
      if (!spec || (!spec.queryPayload && !spec.directUrl)) return false
      if (electronApi.pobAdvisor.openReferenceTrade) {
        const res = await electronApi.pobAdvisor.openReferenceTrade({
          queryPayload: spec.queryPayload || null,
          directUrl: spec.directUrl || '',
          league: league || this.report?.league || ''
        })
        if (res?.success) return true
      }
      if (spec.directUrl) {
        await electronApi.pobAdvisor.openTradeUrl(spec.directUrl)
        return true
      }
      return false
    },

    async cancelTradeScan() {
      await this.cancelActiveTask()
    },

    toggleSelectCard(card) {
      const cardPatches = Array.isArray(card?.bundlePatches) && card.bundlePatches.length
        ? card.bundlePatches
        : (Array.isArray(card?.bundleSwap?.patches) && card.bundleSwap.patches.length
            ? card.bundleSwap.patches
            : (card?.patch ? [card.patch] : []))
      if (!card?.id || !cardPatches.length) return
      const existsIdx = this.selectedItems.findIndex(item => item.id === card.id)
      if (existsIdx >= 0) {
        this.selectedItems.splice(existsIdx, 1)
      } else {
        // Prevent conflicting patches across single or bundled selections
        this.selectedItems = this.selectedItems.filter(item => {
          const existingPatches = Array.isArray(item.patches) && item.patches.length
            ? item.patches
            : (item.patch ? [item.patch] : [])
          return !existingPatches.some(ep => cardPatches.some(cp => this.patchesConflict(ep, cp)))
        })
        const displayTitle = card.bundleSwap?.passed
          ? `${card.title}（${card.bundleSwap.label}）`
          : card.title
        this.selectedItems.push({
          id: card.id,
          title: displayTitle,
          category: card.category,
          subType: card.subType || '',
          priceText: card.costDisplayText || card.priceText || '',
          patch: markRaw(cardPatches[0]),
          patches: markRaw(cardPatches)
        })
      }
      this.bundleResult = null
      this.bundleError = ''
    },

    selectLevelUpOption(card, allOptions = []) {
      if (!card?.id) return
      this.activeLevelUpOptionId = card.id
      const optionIds = new Set((Array.isArray(allOptions) ? allOptions : []).map(opt => opt?.id).filter(Boolean))
      const hadSelectedOption = this.selectedItems.some(item =>
        optionIds.has(item.id) || isLevelUpPassiveCard(item)
      )
      if (hadSelectedOption && card.patch) {
        const remaining = this.selectedItems.filter(item =>
          !optionIds.has(item.id) &&
          !isLevelUpPassiveCard(item) &&
          !this.patchesConflict(item.patch, card.patch)
        )
        remaining.push({
          id: card.id,
          title: card.title,
          category: card.category,
          subType: card.subType || '',
          priceText: card.priceText || '',
          patch: markRaw(card.patch)
        })
        this.selectedItems = remaining
        this.bundleResult = null
        this.bundleError = ''
      }
    },

    patchesConflict(patchA, patchB) {
      if (!patchA || !patchB) return false
      const keyA = this.patchConflictKey(patchA)
      const keyB = this.patchConflictKey(patchB)
      if (keyA && keyB && keyA === keyB) return true

      // Full support-set swap conflicts with single gem changes in the same skill group
      if (
        (isSupportSetPatch(patchA) && isSingleGemPatch(patchB)) ||
        (isSingleGemPatch(patchA) && isSupportSetPatch(patchB))
      ) {
        if (patchA.groupIndex != null && patchB.groupIndex != null && Number(patchA.groupIndex) === Number(patchB.groupIndex)) {
          return true
        }
      }

      // Multi-node passive patches touching overlapping nodes conflict
      if (patchA.type === 'modifyNodes' && patchB.type === 'modifyNodes') {
        const nodesA = extractModifiedNodeIds(patchA)
        const nodesB = extractModifiedNodeIds(patchB)
        for (const id of nodesA) {
          if (nodesB.has(id)) return true
        }
      }

      return false
    },

    patchConflictKey(patch) {
      if (!patch) return ''
      if (patch.type === 'equipItem') return `slot:${patch.slotName}`
      if (patch.type === 'equipFlask') {
        const flaskSlot = patch.slotName || (patch.flaskIndex != null ? `Flask ${patch.flaskIndex}` : '')
        return flaskSlot ? `slot:${flaskSlot}` : ''
      }
      if (patch.type === 'equipJewel' || patch.type === 'replaceJewel') {
        const target = patch.nodeId ?? patch.socketNodeId ?? patch.slotName ?? ''
        return target !== '' ? `jewel:${target}` : ''
      }
      if (patch.type === 'setAnoint') return 'anoint'
      if (patch.type === 'setMastery') return `mastery:${patch.nodeId}`
      if (isSingleGemPatch(patch)) return `gem:${patch.groupIndex}:${patch.gemIndex}`
      if (isSupportSetPatch(patch)) return `skillSupports:${patch.groupIndex ?? 'main'}`
      if (patch.type === 'modifyNodes') {
        if (patch.targetNodeId != null && patch.targetNodeId !== '') {
          return `passive:target:${patch.targetNodeId}`
        }
        const adds = [...(patch.addNodeIds || [])].sort((a, b) => a - b).join(',')
        const removes = [...(patch.removeNodeIds || [])].sort((a, b) => a - b).join(',')
        return adds || removes ? `passive:${removes}->${adds}` : ''
      }
      return ''
    },

    clearSelection() {
      this.selectedItems = []
      this.bundleResult = null
      this.bundleError = ''
    },

    async simulateBundle() {
      if (!this.selectedItems.length || this.hasActiveTask) return false
      const ready = await this.ensureReadyForComputeAction()
      if (!ready || !this.selectedItems.length || this.hasActiveTask) return false
      const myOwnerSeq = claimActiveTaskOwner(this)
      const myTaskEpoch = this._taskEpoch
      const myClearEpoch = this._clearEpoch
      const myMode = this.computeMode
      const mySessionId = this.report?.sessionId || ''
      const isTaskOwner = () => isActiveTaskOwner(this, myOwnerSeq)
      const isResultStale = () => (
        !isTaskOwner() ||
        myTaskEpoch !== this._taskEpoch ||
        myClearEpoch !== this._clearEpoch ||
        myMode !== this.computeMode ||
        (this.report?.sessionId || '') !== mySessionId
      )
      const startedAt = Date.now()
      this.bundleLoading = true
      this.bundleError = ''
      this.progressStartedAt = startedAt
      this.taskState = {
        ...createEmptyTaskState(),
        active: true,
        kind: 'bundle',
        mode: myMode,
        startedAt
      }
      try {
        const res = await electronApi.pobAdvisor.simulateBundle({
          patches: this.selectedPatches,
          itemTitles: this.selectedItems.map(item => String(item?.title || '').trim()).filter(Boolean),
          includeCode: true
        })
        if (isResultStale()) return false
        if (!res?.success) {
          if (res?.error?.code !== 'CANCELLED') {
            this.bundleError = res?.error?.message || '组合试算失败'
          }
          return false
        }
        this.bundleResult = res.data
        return true
      } catch (err) {
        if (isResultStale()) return false
        this.bundleError = err?.message || '组合试算异常'
        return false
      } finally {
        if (isTaskOwner()) this.resetActiveTaskFlags()
      }
    },

    async saveAiConfig(payload) {
      const res = await electronApi.pobAdvisor.saveAiConfig(payload)
      if (res?.success && res.data) {
        this.status.aiConfig = res.data
      }
      return res
    },

    async askAi(userQuestion = '', mode = 'summary') {
      if (this.aiLoading) return false
      const myClearEpoch = this._clearEpoch
      this.aiLoading = true
      this.aiError = ''
      const nextMessages = [...this.aiMessages]
      if (userQuestion.trim()) {
        nextMessages.push({ role: 'user', content: userQuestion.trim() })
        this.aiMessages = [...nextMessages]
      }
      try {
        const res = await electronApi.pobAdvisor.askAi({
          messages: nextMessages,
          mode
        })
        if (myClearEpoch !== this._clearEpoch) return false
        if (!res?.success) {
          this.aiError = res?.error?.message || 'AI 解读失败'
          return false
        }
        if (!userQuestion.trim() && mode === 'summary') {
          this.aiMessages = [
            { role: 'user', content: '请帮我总结当前角色的短板与最高性价比提升顺序。' },
            { role: 'assistant', content: res.data.content }
          ]
        } else {
          this.aiMessages = [...nextMessages, { role: 'assistant', content: res.data.content }]
        }
        return true
      } catch (err) {
        if (myClearEpoch !== this._clearEpoch) return false
        this.aiError = err?.message || 'AI 请求异常'
        return false
      } finally {
        if (myClearEpoch === this._clearEpoch) {
          this.aiLoading = false
        }
      }
    }
  }
})
