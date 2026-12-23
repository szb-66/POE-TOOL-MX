import { randomUUID } from 'node:crypto'
import { createDefaultActionRegistry } from './actionProviders.js'
import { findBaseById } from './datasetIndex.js'
import { computeItemDisplayStats } from './localStatCalculator.js'
import { exportSessionToItemText, parseClipboardToManualSession } from './itemClipboardBridge.js'
import {
  captureSessionAux,
  createManualSession,
  normalizeSessionAux,
  restoreSessionAux
} from './manual/sessionState.js'
import { executeManualEdit } from './manual/itemEditor.js'
import { listManualAwakenerDonorCandidates } from './manual/influence.js'
import {
  executeManualDomainAction,
  executeRedoManualAction,
  executeResetManualSession,
  executeUndoManualAction,
  getManualSingleTabCatalog,
  normalizeManualTab,
  previewManualAction
} from './manualCrafting.js'

const DEFAULT_MAX_HISTORY = 500
const DEFAULT_MAX_SESSIONS = 32

const RARITY_LABELS = Object.freeze({
  normal: '普通',
  magic: '魔法',
  rare: '稀有'
})

function resolveSeed(rawSeed) {
  if (rawSeed !== undefined && rawSeed !== null && rawSeed !== '') {
    const numeric = Number(rawSeed)
    if (Number.isFinite(numeric) && Math.trunc(numeric) > 0) {
      return (Math.trunc(numeric) >>> 0) || 1
    }
  }
  return Math.floor(Math.random() * 0x7fffffff) || 1
}

function summarizeAffix(affix) {
  if (!affix || typeof affix !== 'object') return null
  return {
    tierId: affix.tierId ?? '',
    modifierId: affix.modifierId ?? '',
    name: affix.name ?? '',
    tierName: affix.tierName ?? '',
    affixType: affix.affixType ?? '',
    text: affix.text ?? '',
    rolledText: affix.rolledText ?? affix.text ?? '',
    source: affix.source ?? '',
    fractured: Boolean(affix.fractured),
    veiled: Boolean(affix.veiled),
    metaCraft: Boolean(affix.metaCraft),
    ...(affix.unmapped ? { unmapped: true } : {})
  }
}

function summarizeHistoryRecord(record, step) {
  const event = record?.event ?? {}
  const summary = {
    step,
    actionId: String(event.actionId || ''),
    actionName: String(event.actionName || ''),
    summary: String(event.summary || ''),
    operation: String(event.operation || ''),
    costs: structuredClone(event.costs ?? [])
  }

  if (event.editType) summary.editType = event.editType
  if (event.rarityBefore) summary.rarityBefore = event.rarityBefore
  if (event.rarityAfter) summary.rarityAfter = event.rarityAfter
  if (Array.isArray(event.added) && event.added.length) summary.added = event.added.map(summarizeAffix)
  if (Array.isArray(event.removed) && event.removed.length) summary.removed = event.removed.map(summarizeAffix)
  if (event.guaranteedModifier) summary.guaranteedModifier = structuredClone(event.guaranteedModifier)
  if (Array.isArray(event.guaranteedModifiers) && event.guaranteedModifiers.length) {
    summary.guaranteedModifiers = structuredClone(event.guaranteedModifiers)
  }
  if (event.guaranteedTag) summary.guaranteedTag = event.guaranteedTag
  if (Array.isArray(event.originalTags) && event.originalTags.length) summary.originalTags = [...event.originalTags]
  if (event.weightMultiplier != null) summary.weightMultiplier = event.weightMultiplier
  if (event.convertedFrom) summary.convertedFrom = summarizeAffix(event.convertedFrom)
  if (event.convertedTo) summary.convertedTo = summarizeAffix(event.convertedTo)
  if (event.removedModifier) summary.removedModifier = summarizeAffix(event.removedModifier)
  if (event.addedModifier) summary.addedModifier = summarizeAffix(event.addedModifier)
  if (event.guaranteedInfluenceModifier) summary.guaranteedInfluenceModifier = structuredClone(event.guaranteedInfluenceModifier)
  if (event.influenceChange) summary.influenceChange = structuredClone(event.influenceChange)
  if (event.qualityEffect) summary.qualityEffect = event.qualityEffect
  if (event.resonator) summary.resonator = structuredClone(event.resonator)
  if (Array.isArray(event.fossils) && event.fossils.length) summary.fossils = structuredClone(event.fossils)
  if (event.tangled) summary.tangled = structuredClone(event.tangled)
  if (event.replacedCraft) summary.replacedCraft = structuredClone(event.replacedCraft)
  if (event.eldritchBefore) summary.eldritchChanged = true
  if (event.dominanceBefore) summary.dominanceBefore = structuredClone(event.dominanceBefore)
  if (event.dominanceAfter) summary.dominanceAfter = structuredClone(event.dominanceAfter)
  if (event.conflict) summary.conflict = structuredClone(event.conflict)
  if (event.addedInfluenceModifier) summary.addedInfluenceModifier = summarizeAffix(event.addedInfluenceModifier)
  if (event.upgradedFrom) summary.upgradedFrom = summarizeAffix(event.upgradedFrom)
  if (event.upgradedTo) summary.upgradedTo = summarizeAffix(event.upgradedTo)
  if (event.rerolledElevated != null) summary.rerolledElevated = Boolean(event.rerolledElevated)
  if (Array.isArray(event.inheritedModifiers) && event.inheritedModifiers.length) {
    summary.inheritedModifiers = event.inheritedModifiers.map((entry) => ({
      influence: entry.influence,
      modifier: summarizeAffix(entry.modifier)
    }))
  }
  if (event.discardedConflict) {
    summary.discardedConflict = {
      influence: event.discardedConflict.influence,
      modifier: summarizeAffix(event.discardedConflict.modifier)
    }
  }
  if (event.donorConsumed) summary.donorConsumed = true
  if (event.pendingVeil) summary.pendingVeil = summarizeAffix(event.pendingVeil)
  if (Array.isArray(event.unveilOptions) && event.unveilOptions.length) {
    summary.unveilOptions = structuredClone(event.unveilOptions)
  }
  if (event.selectedModifier) summary.selectedModifier = summarizeAffix(event.selectedModifier)
  if (event.fracturedModifier) summary.fracturedModifier = summarizeAffix(event.fracturedModifier)
  if (event.corruptionOutcome) summary.corruptionOutcome = event.corruptionOutcome
  if (event.corruptionOutcomeLabel) summary.corruptionOutcomeLabel = event.corruptionOutcomeLabel
  if (event.corruptedImplicit) summary.corruptedImplicit = structuredClone(event.corruptedImplicit)
  if (event.corruptionReplacedImplicit) summary.corruptionReplacedImplicit = structuredClone(event.corruptionReplacedImplicit)
  if (event.qualityChange) summary.qualityChange = structuredClone(event.qualityChange)
  if (event.catalystQualityChange) summary.catalystQualityChange = structuredClone(event.catalystQualityChange)
  if (event.socketChange) summary.socketChange = structuredClone(event.socketChange)
  if (event.linkChange) summary.linkChange = structuredClone(event.linkChange)
  if (event.implicitChange) summary.implicitChange = structuredClone(event.implicitChange)
  if (event.baseDefenceChange) summary.baseDefenceChange = structuredClone(event.baseDefenceChange)
  if (event.selectedItemId) summary.selectedItemId = event.selectedItemId
  if (event.restoredItemId) summary.restoredItemId = event.restoredItemId
  if (event.imprintCreated) summary.imprintCreated = true
  if (event.imprintRestored) summary.imprintRestored = true
  if (event.foreseeingApplied) summary.foreseeingApplied = true
  if (event.foreseeingConsumed) summary.foreseeingConsumed = true
  if (event.removedEnchantment) summary.removedEnchantment = event.removedEnchantment
  if (event.harvestCraft) summary.harvestCraft = structuredClone(event.harvestCraft)
  if (event.beast) summary.beast = event.beast
  if (event.secondaryBeast) summary.secondaryBeast = event.secondaryBeast
  if (event.beastLevel != null) summary.beastLevel = event.beastLevel
  if (event.snapshotId) summary.snapshotId = event.snapshotId
  if (event.snapshotName) summary.snapshotName = event.snapshotName
  if (event.recombinatorResult) summary.recombinatorResult = structuredClone(event.recombinatorResult)

  // Lightweight item references only (never embed full item state snapshots)
  if (event.createdItem?.itemId) summary.createdItem = { itemId: event.createdItem.itemId }
  if (Array.isArray(event.createdItems) && event.createdItems.length) {
    summary.createdItems = event.createdItems.map((entry) => ({ itemId: entry.itemId }))
  }
  if (event.createdMirrorItem?.itemId) summary.createdMirrorItem = { itemId: event.createdMirrorItem.itemId }
  if (event.sourceItem?.itemId) summary.sourceItem = { itemId: event.sourceItem.itemId }

  return summary
}

function aggregateCosts(archivedCosts, history) {
  const totals = new Map()
  const accumulate = (cost) => {
    if (!cost?.resourceId) return
    const amount = Number(cost.amount) || 0
    if (amount <= 0) return
    const existing = totals.get(cost.resourceId)
    if (existing) {
      existing.amount += amount
      if (!existing.resourceName && cost.resourceName) existing.resourceName = String(cost.resourceName)
    } else {
      totals.set(cost.resourceId, {
        resourceId: String(cost.resourceId),
        resourceName: String(cost.resourceName || cost.resourceId),
        amount
      })
    }
  }
  for (const cost of archivedCosts.values()) accumulate(cost)
  for (const record of history) {
    for (const cost of record?.event?.costs ?? []) accumulate(cost)
  }
  return [...totals.values()]
}

function buildSnapshotSummary(session) {
  const state = session.state
  const affixCount = (state.prefixes?.length || 0) + (state.suffixes?.length || 0)
  const parts = [
    RARITY_LABELS[state.rarity] || state.rarity,
    `${affixCount} 词缀`,
    `ilvl ${session.itemLevel}`
  ]
  if (state.quality > 0) parts.push(`品质 +${state.quality}%`)
  if (state.corrupted) parts.push('已腐化')
  if (state.mirrored) parts.push('已镜像')
  if (state.split) parts.push('已分裂')
  return parts.join(' · ')
}

function toPublicSnapshot(snapshot) {
  return {
    id: snapshot.id,
    name: snapshot.name,
    createdAt: snapshot.createdAt,
    rarity: snapshot.rarity,
    affixCount: snapshot.affixCount,
    itemLevel: snapshot.itemLevel,
    summary: snapshot.summary
  }
}

export class ManualSessionManager {
  constructor({ getDataset, dataset = null, maxHistory = DEFAULT_MAX_HISTORY, maxSessions = DEFAULT_MAX_SESSIONS, registry = null } = {}) {
    this.getDataset = typeof getDataset === 'function' ? getDataset : () => dataset
    this.maxHistory = Math.max(1, Math.trunc(Number(maxHistory) || DEFAULT_MAX_HISTORY))
    this.maxSessions = Math.max(1, Math.trunc(Number(maxSessions) || DEFAULT_MAX_SESSIONS))
    this.registry = registry || createDefaultActionRegistry()
    this.sessions = new Map()
  }

  _requireEntry(sessionId) {
    const id = String(sessionId || '')
    const entry = this.sessions.get(id)
    if (!entry) throw new Error(`做装会话不存在或已释放：${id || '(空)'}`)
    entry.lastAccessedAt = Date.now()
    return entry
  }

  _evictOverflowSessions() {
    while (this.sessions.size >= this.maxSessions) {
      let oldestId = null
      let oldestTime = Infinity
      for (const [id, entry] of this.sessions) {
        if (entry.lastAccessedAt < oldestTime) {
          oldestTime = entry.lastAccessedAt
          oldestId = id
        }
      }
      if (!oldestId) break
      this.sessions.delete(oldestId)
    }
  }

  _registerSession(session, { activeTab = 'currency', event = null } = {}) {
    this._evictOverflowSessions()
    normalizeSessionAux(session)
    if (!Number.isFinite(Number(session.initialItemLevel))) {
      session.initialItemLevel = session.itemLevel
    }
    const sessionId = `ms:${randomUUID()}`
    const normalizedTab = normalizeManualTab(activeTab)
    const entry = {
      sessionId,
      session,
      stateVersion: 1,
      activeTab: normalizedTab,
      lastEvent: event,
      snapshots: [],
      archivedStepCount: 0,
      archivedCosts: new Map(),
      tabCache: { stateVersion: 1, dataset: null, map: new Map() },
      computedStatsCache: { stateVersion: -1, dataset: null, stats: null },
      lastAccessedAt: Date.now()
    }
    this.sessions.set(sessionId, entry)
    return entry
  }

  _bumpStateVersion(entry) {
    entry.stateVersion += 1
    entry.tabCache = { stateVersion: entry.stateVersion, dataset: null, map: new Map() }
    entry.computedStatsCache = { stateVersion: -1, dataset: null, stats: null }
  }

  _enforceHistoryCap(entry) {
    const history = entry.session.history
    const excess = history.length - this.maxHistory
    if (excess <= 0) return
    const dropped = history.splice(0, excess)
    entry.archivedStepCount += dropped.length
    for (const record of dropped) {
      for (const cost of record?.event?.costs ?? []) {
        if (!cost?.resourceId) continue
        const amount = Number(cost.amount) || 0
        if (amount <= 0) continue
        const existing = entry.archivedCosts.get(cost.resourceId)
        if (existing) {
          existing.amount += amount
          if (!existing.resourceName && cost.resourceName) existing.resourceName = String(cost.resourceName)
        } else {
          entry.archivedCosts.set(cost.resourceId, {
            resourceId: String(cost.resourceId),
            resourceName: String(cost.resourceName || cost.resourceId),
            amount
          })
        }
      }
    }
  }

  _getComputedStats(entry, dataset) {
    if (
      entry.computedStatsCache.stateVersion === entry.stateVersion
      && entry.computedStatsCache.dataset === dataset
      && entry.computedStatsCache.stats
    ) {
      return entry.computedStatsCache.stats
    }
    const baseObj = findBaseById(dataset, entry.session.baseId) || entry.session.base
    const stats = computeItemDisplayStats(entry.session.state, baseObj, { dataset })
    entry.computedStatsCache = { stateVersion: entry.stateVersion, dataset, stats }
    return stats
  }

  _getTabCatalog(entry, dataset, tab, params = {}) {
    const normalizedTab = normalizeManualTab(tab)
    if (entry.tabCache.stateVersion !== entry.stateVersion || entry.tabCache.dataset !== dataset) {
      entry.tabCache = { stateVersion: entry.stateVersion, dataset, map: new Map() }
    }
    const beastLevel = normalizedTab === 'beast'
      ? Math.max(68, Math.min(100, Math.trunc(Number(params?.beastLevel ?? entry.session.beastLevel) || 83)))
      : null
    const selectedKeys = normalizedTab === 'recombinator' && Array.isArray(params?.selectedKeys)
      ? params.selectedKeys.map(String)
      : []
    const cacheKey = normalizedTab === 'beast'
      ? `beast:${beastLevel}`
      : normalizedTab === 'recombinator'
        ? `recombinator:${selectedKeys.join('|')}`
        : normalizedTab
    if (entry.tabCache.map.has(cacheKey)) {
      return { tab: normalizedTab, catalog: entry.tabCache.map.get(cacheKey), cached: true }
    }
    const computed = getManualSingleTabCatalog(
      dataset,
      entry.session,
      normalizedTab,
      beastLevel != null ? { beastLevel } : (normalizedTab === 'recombinator' ? { selectedKeys } : params),
      this.registry
    )
    entry.tabCache.map.set(cacheKey, computed.catalog)
    return { tab: normalizedTab, catalog: computed.catalog, cached: false }
  }

  _buildView(entry, dataset, { activeTab, event, tabParams } = {}) {
    const session = entry.session
    const resolvedTab = normalizeManualTab(activeTab ?? entry.activeTab)
    entry.activeTab = resolvedTab
    const computedStats = this._getComputedStats(entry, dataset)
    const { catalog } = this._getTabCatalog(entry, dataset, resolvedTab, tabParams)
    const baseObj = findBaseById(dataset, session.baseId) || session.base

    const pendingSplitResults = (session.pendingSplitResults ?? []).map((item) => ({
      itemId: item.itemId,
      state: structuredClone(item.state),
      variant: structuredClone(item.variant),
      computedStats: computeItemDisplayStats(item.state, baseObj, { dataset })
    }))

    const historySummary = session.history.map((record, index) =>
      summarizeHistoryRecord(record, entry.archivedStepCount + index + 1)
    )

    return {
      sessionId: entry.sessionId,
      stateVersion: entry.stateVersion,
      baseId: session.baseId,
      base: structuredClone(session.base),
      itemLevel: session.itemLevel,
      variant: structuredClone(session.variant),
      seed: session.seed,
      state: structuredClone(session.state),
      computedStats: structuredClone(computedStats),
      awakenerDonor: structuredClone(session.awakenerDonor ?? null),
      recombinatorPartner: structuredClone(session.recombinatorPartner ?? null),
      recombinatorDestroyed: Boolean(session.recombinatorDestroyed),
      activeItemId: session.activeItemId,
      pendingSplitResults,
      imprint: structuredClone(session.imprint ?? null),
      foreseeing: Boolean(session.foreseeing),
      hasMirrorSource: Boolean(session.mirrorSourceItem),
      beastLevel: session.beastLevel,
      canUndo: session.history.length > 0,
      canRedo: session.future.length > 0,
      historyCount: session.history.length,
      historySummary,
      costTotals: aggregateCosts(entry.archivedCosts, session.history),
      snapshots: entry.snapshots.map(toPublicSnapshot),
      event: event !== undefined ? structuredClone(event) : structuredClone(entry.lastEvent),
      activeTab: resolvedTab,
      tabCatalog: structuredClone(catalog)
    }
  }

  hasSession(sessionId) {
    return this.sessions.has(String(sessionId || ''))
  }

  createSession(input = {}) {
    const dataset = this.getDataset()
    const seed = resolveSeed(input?.seed)
    const activeTab = normalizeManualTab(input?.activeTab)
    const session = createManualSession(dataset, { ...input, seed })
    const event = {
      actionId: 'session:create',
      actionName: '创建底材',
      operation: 'create',
      costs: [],
      summary: `已创建 ${session.base.displayName || session.base.name}`
    }
    const entry = this._registerSession(session, { activeTab, event })
    return this._buildView(entry, dataset, { activeTab, event })
  }

  importClipboardSession(rawText, options = {}) {
    const dataset = this.getDataset()
    const seed = resolveSeed(options?.seed)
    const activeTab = normalizeManualTab(options?.activeTab)
    const parsed = parseClipboardToManualSession(dataset, String(rawText ?? ''), {
      seed,
      fallbackItemLevel: options?.fallbackItemLevel
    })
    const event = {
      actionId: 'session:import-clipboard',
      actionName: '导入游戏装备',
      operation: 'import-clipboard',
      costs: [],
      summary: `已导入 ${parsed.diagnostics.baseName}（匹配 ${parsed.diagnostics.matchedCount} 条词缀${parsed.diagnostics.unmappedCount ? `，${parsed.diagnostics.unmappedCount} 条未识别` : ''}）`
    }
    const entry = this._registerSession(parsed.session, { activeTab, event })
    if (parsed.computedStats) {
      entry.computedStatsCache = { stateVersion: entry.stateVersion, dataset, stats: parsed.computedStats }
    }
    const view = this._buildView(entry, dataset, { activeTab, event })
    return {
      ...view,
      diagnostics: structuredClone(parsed.diagnostics)
    }
  }

  exportSessionText(sessionId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const computedStats = this._getComputedStats(entry, dataset)
    const text = exportSessionToItemText(entry.session, computedStats, {
      dataset,
      itemName: options?.itemName
    })
    return { text }
  }

  disposeSession(sessionId) {
    const id = String(sessionId || '')
    const disposed = this.sessions.delete(id)
    return { disposed, sessionId: id }
  }

  getSessionView(sessionId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    return this._buildView(entry, dataset, {
      activeTab: options?.activeTab,
      tabParams: options?.params
    })
  }

  getTabCatalog(sessionId, tab = 'currency', params = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const normalizedTab = normalizeManualTab(tab)
    const { catalog, cached } = this._getTabCatalog(entry, dataset, normalizedTab, params)
    entry.activeTab = normalizedTab
    return {
      sessionId: entry.sessionId,
      stateVersion: entry.stateVersion,
      tab: normalizedTab,
      tabCatalog: structuredClone(catalog),
      cached
    }
  }

  applyAction(sessionId, { domain, actionId = '', payload = {}, activeTab } = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const result = executeManualDomainAction(
      dataset,
      entry.session,
      { domain, actionId, payload },
      this.registry
    )
    entry.session = result.session
    this._enforceHistoryCap(entry)
    this._bumpStateVersion(entry)
    entry.lastEvent = result.event ?? null
    return this._buildView(entry, dataset, { activeTab, event: result.event ?? null })
  }

  previewAction(sessionId, { domain, actionId = '', payload = {} } = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    return previewManualAction(
      dataset,
      entry.session,
      { domain, actionId, payload },
      this.registry
    )
  }

  applyEdit(sessionId, editOp, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const initialItemLevel = entry.session.initialItemLevel ?? entry.session.itemLevel
    const result = executeManualEdit(dataset, entry.session, editOp)
    result.session.initialItemLevel = initialItemLevel
    entry.session = result.session
    this._enforceHistoryCap(entry)
    this._bumpStateVersion(entry)
    entry.lastEvent = result.event ?? null
    return this._buildView(entry, dataset, { activeTab: options?.activeTab, event: result.event ?? null })
  }

  undo(sessionId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const result = executeUndoManualAction(entry.session)
    if (result.changed) {
      entry.session = result.session
      this._bumpStateVersion(entry)
      entry.lastEvent = result.event
    }
    return this._buildView(entry, dataset, { activeTab: options?.activeTab, event: result.event })
  }

  redo(sessionId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const result = executeRedoManualAction(entry.session)
    if (result.changed) {
      entry.session = result.session
      this._enforceHistoryCap(entry)
      this._bumpStateVersion(entry)
      entry.lastEvent = result.event
    }
    return this._buildView(entry, dataset, { activeTab: options?.activeTab, event: result.event })
  }

  reset(sessionId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const result = executeResetManualSession(entry.session)
    entry.session = result.session
    entry.archivedStepCount = 0
    entry.archivedCosts.clear()
    this._bumpStateVersion(entry)
    entry.lastEvent = result.event
    return this._buildView(entry, dataset, { activeTab: options?.activeTab, event: result.event })
  }

  saveSnapshot(sessionId, name = '', options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const session = entry.session
    const trimmedName = String(name ?? '').trim().slice(0, 80)
    const snapshotName = trimmedName || `快照 #${entry.snapshots.length + 1}`
    const snapshotRecord = {
      id: `snap:${randomUUID()}`,
      name: snapshotName,
      createdAt: new Date().toISOString(),
      rarity: session.state.rarity,
      affixCount: (session.state.prefixes?.length || 0) + (session.state.suffixes?.length || 0),
      itemLevel: session.itemLevel,
      summary: buildSnapshotSummary(session),
      _payload: {
        baseId: session.baseId,
        base: structuredClone(session.base),
        state: structuredClone(session.state),
        variant: structuredClone(session.variant),
        itemLevel: session.itemLevel,
        rngState: session.rngState,
        awakenerDonor: structuredClone(session.awakenerDonor ?? null),
        aux: captureSessionAux(session),
        beastLevel: session.beastLevel
      }
    }
    entry.snapshots.push(snapshotRecord)
    const publicMeta = toPublicSnapshot(snapshotRecord)
    const event = {
      actionId: `snapshot:save:${snapshotRecord.id}`,
      actionName: '保存快照',
      operation: 'save-snapshot',
      snapshotId: snapshotRecord.id,
      snapshotName,
      costs: [],
      summary: `已保存快照「${snapshotName}」`
    }
    entry.lastEvent = event
    const view = this._buildView(entry, dataset, { activeTab: options?.activeTab, event })
    return { ...view, snapshot: publicMeta }
  }

  restoreSnapshot(sessionId, snapshotId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const snapshot = entry.snapshots.find((item) => item.id === snapshotId)
    if (!snapshot) throw new Error('指定的快照不存在')

    const session = normalizeSessionAux(structuredClone(entry.session))
    const before = structuredClone(session.state)
    const baseIdBefore = session.baseId
    const baseBefore = structuredClone(session.base)
    const variantBefore = structuredClone(session.variant)
    const donorBefore = structuredClone(session.awakenerDonor ?? null)
    const itemLevelBefore = session.itemLevel
    const auxBefore = captureSessionAux(session)
    const rngBefore = session.rngState

    const payload = snapshot._payload
    if (payload.baseId) session.baseId = payload.baseId
    if (payload.base) session.base = structuredClone(payload.base)
    session.state = structuredClone(payload.state)
    session.variant = structuredClone(payload.variant)
    session.itemLevel = payload.itemLevel
    session.rngState = payload.rngState
    session.awakenerDonor = structuredClone(payload.awakenerDonor ?? null)
    session.beastLevel = payload.beastLevel
    restoreSessionAux(session, payload.aux)
    normalizeSessionAux(session)

    const event = {
      actionId: `snapshot:restore:${snapshot.id}`,
      actionName: `恢复快照：${snapshot.name}`,
      operation: 'restore-snapshot',
      snapshotId: snapshot.id,
      snapshotName: snapshot.name,
      costs: [],
      summary: `已恢复快照「${snapshot.name}」`
    }
    session.history.push({
      before,
      after: structuredClone(session.state),
      rngBefore,
      rngAfter: session.rngState,
      baseIdBefore,
      baseIdAfter: session.baseId,
      baseBefore,
      baseAfter: structuredClone(session.base),
      variantBefore,
      variantAfter: structuredClone(session.variant),
      donorBefore,
      donorAfter: structuredClone(session.awakenerDonor),
      itemLevelBefore,
      itemLevelAfter: session.itemLevel,
      auxBefore,
      auxAfter: captureSessionAux(session),
      event
    })
    session.future = []

    entry.session = session
    this._enforceHistoryCap(entry)
    this._bumpStateVersion(entry)
    entry.lastEvent = event
    return this._buildView(entry, dataset, { activeTab: options?.activeTab, event })
  }

  deleteSnapshot(sessionId, snapshotId, options = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    const index = entry.snapshots.findIndex((item) => item.id === snapshotId)
    if (index < 0) throw new Error('指定的快照不存在')
    const [removed] = entry.snapshots.splice(index, 1)
    const event = {
      actionId: `snapshot:delete:${removed.id}`,
      actionName: '删除快照',
      operation: 'delete-snapshot',
      snapshotId: removed.id,
      snapshotName: removed.name,
      costs: [],
      summary: `已删除快照「${removed.name}」`
    }
    entry.lastEvent = event
    const view = this._buildView(entry, dataset, { activeTab: options?.activeTab, event })
    return { ...view, deleted: true, deletedSnapshotId: removed.id }
  }

  listAwakenerDonorCandidates(sessionId, input = {}) {
    const entry = this._requireEntry(sessionId)
    const dataset = this.getDataset()
    return listManualAwakenerDonorCandidates(dataset, entry.session, input)
  }

  clear() {
    this.sessions.clear()
  }
}
