import { randomUUID } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import {
  computeValuationSummary,
  recommendDefaultTabIds,
  resolveEffectiveValuationItem
} from '../../../shared/stashValuation.js'
import {
  SELL_COMPARISON_DEFAULTS,
  inferExchangeTypeForItem,
  isExchangeSellComparable
} from '../../../shared/stashSellComparison.js'
import { normalizeNameKey } from './priceProvider.js'
import { buildEnToZhNameMap, valuateStashItems } from './valuator.js'

export class StashValuationService {
  constructor({
    server = getServer('international'),
    auth,
    stashClient,
    priceProvider,
    repository,
    localizationEntriesProvider = () => [],
    localizationRevisionProvider = () => '',
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server.id)
    this.auth = auth
    this.stashClient = stashClient
    this.priceProvider = priceProvider
    this.repository = repository
    this.localizationEntriesProvider = localizationEntriesProvider
    this.localizationRevisionProvider = localizationRevisionProvider
    this.now = now

    this.activeScanController = null
    this.activeSellCompareController = null
    this.lastRawScanByLeague = new Map()
    this.cachedZhRevision = null
    this.cachedZhMap = new Map()
    this.progressListeners = new Set()

    this.auth?.registerCacheClearer?.(() => this.clearRuntimeCache())
  }

  assertInternational() {
    if (this.server.id !== 'international') {
      throw Object.assign(new Error('仓库资产统计仅支持国际服'), { code: 'SERVER_FEATURE_UNAVAILABLE' })
    }
  }

  clearRuntimeCache() {
    this.cancelScan()
    this.cancelSellComparison()
    this.stashClient?.clearCache?.()
    this.lastRawScanByLeague.clear()
  }

  onProgress(listener) {
    if (typeof listener !== 'function') return () => {}
    this.progressListeners.add(listener)
    return () => this.progressListeners.delete(listener)
  }

  emitProgress(payload) {
    for (const listener of this.progressListeners) {
      try { listener(payload) } catch { /* ignore listener errors */ }
    }
  }

  getEnToZhMap() {
    const revision = String(this.localizationRevisionProvider?.() || '')
    if (this.cachedZhRevision !== revision) {
      this.cachedZhRevision = revision
      this.cachedZhMap = revision
        ? buildEnToZhNameMap(this.localizationEntriesProvider?.() || [])
        : new Map()
    }
    return this.cachedZhMap
  }

  cancelScan() {
    if (!this.activeScanController) return { cancelled: false }
    const controller = this.activeScanController
    this.activeScanController = null
    controller.abort(new DOMException('用户已取消扫描', 'AbortError'))
    this.emitProgress({ phase: 'cancelled', current: 0, total: 0, tabName: '', waitSeconds: 0 })
    return { cancelled: true }
  }

  cancelSellComparison() {
    if (!this.activeSellCompareController) return { cancelled: false }
    const controller = this.activeSellCompareController
    this.activeSellCompareController = null
    controller.abort(new DOMException('用户已取消出售差价分析', 'AbortError'))
    this.emitProgress({ phase: 'sell-comparison-cancelled', current: 0, total: 0, detail: '' })
    return { cancelled: true }
  }

  async getState({ league = '' } = {}) {
    this.assertInternational()
    const resolvedLeague = String(league || '').trim()
    const preferences = resolvedLeague
      ? await this.repository.getLeaguePreferences(resolvedLeague)
      : null
    const latestSnapshot = resolvedLeague
      ? await this.repository.getLatestSnapshot(resolvedLeague)
      : null
    const snapshots = resolvedLeague
      ? await this.repository.listSnapshotSummaries(resolvedLeague)
      : []
    const cachedPrice = resolvedLeague
      ? await this.priceProvider.loadCachedCatalog(resolvedLeague)
      : null
    const pairQuotes = resolvedLeague && typeof this.priceProvider.loadCachedPairQuotes === 'function'
      ? await this.priceProvider.loadCachedPairQuotes(resolvedLeague)
      : {}
    const tabs = resolvedLeague ? this.stashClient.getCachedTabs(resolvedLeague) : []

    return {
      league: resolvedLeague,
      scanning: Boolean(this.activeScanController),
      comparingSell: Boolean(this.activeSellCompareController),
      tabs,
      preferences,
      latestSnapshot,
      snapshots,
      pairQuotes,
      priceStatus: cachedPrice
        ? {
            provider: cachedPrice.provider,
            updatedAt: cachedPrice.updatedAt,
            chaosPerDivine: cachedPrice.chaosPerDivine,
            stats: cachedPrice.stats,
            warnings: cachedPrice.warnings || []
          }
        : null
    }
  }

  async listTabs({ league = '' } = {}) {
    this.assertInternational()
    const resolvedLeague = String(league || '').trim()
    const tabs = await this.stashClient.listTabs(resolvedLeague)
    let preferences = await this.repository.getLeaguePreferences(resolvedLeague)
    if (preferences.selectedTabIds === null) {
      preferences = await this.repository.updateLeaguePreferences(resolvedLeague, {
        selectedTabIds: recommendDefaultTabIds(tabs)
      })
    }
    return { tabs, preferences }
  }

  async refreshPrices({ league = '', force = true } = {}) {
    this.assertInternational()
    const resolvedLeague = String(league || '').trim()
    const catalog = await this.priceProvider.fetchLeaguePrices({
      league: resolvedLeague,
      force: Boolean(force),
      onProgress: (info) => this.emitProgress(info)
    })

    // 如果本次会话已拉取过该赛季原始仓库数据，立刻用新行情重新估价（不重复打官网仓库接口）
    let updatedSnapshot = null
    const cachedRaw = this.lastRawScanByLeague.get(resolvedLeague)
    if (cachedRaw) {
      const preferences = await this.repository.getLeaguePreferences(resolvedLeague)
      const valued = valuateStashItems({
        tabResults: cachedRaw.tabResults,
        priceCatalog: catalog,
        enToZhMap: this.getEnToZhMap()
      })
      const summary = computeValuationSummary(valued.items, {
        overrides: preferences.overrides,
        excludedKeys: preferences.excludedKeys,
        chaosPerDivine: valued.chaosPerDivine,
        excludeEstimated: preferences.excludeEstimated,
        minUnitChaos: preferences.minUnitChaos
      })
      const latest = await this.repository.getLatestSnapshot(resolvedLeague)
      updatedSnapshot = {
        id: latest?.id || randomUUID(),
        label: latest?.label || '',
        league: resolvedLeague,
        createdAt: latest?.createdAt || new Date(this.now()).toISOString(),
        priceUpdatedAt: catalog.updatedAt,
        chaosPerDivine: valued.chaosPerDivine,
        selectedTabs: cachedRaw.selectedTabs,
        warnings: catalog.warnings || [],
        summary,
        items: valued.items
      }
      await this.repository.saveSnapshot(resolvedLeague, updatedSnapshot)
    }

    return {
      priceStatus: {
        provider: catalog.provider,
        updatedAt: catalog.updatedAt,
        chaosPerDivine: catalog.chaosPerDivine,
        fromCache: Boolean(catalog.fromCache),
        stats: catalog.stats,
        warnings: catalog.warnings || []
      },
      latestSnapshot: updatedSnapshot,
      snapshots: await this.repository.listSnapshotSummaries(resolvedLeague)
    }
  }

  async scan({
    league = '',
    selectedTabIds = null,
    forceRefreshPrices = false,
    saveSnapshot = true,
    snapshotLabel = ''
  } = {}) {
    this.assertInternational()
    const resolvedLeague = String(league || '').trim()
    if (!resolvedLeague) {
      throw Object.assign(new Error('请先在设置中选择国际服赛季'), { code: 'INVALID_REQUEST' })
    }
    if (this.activeScanController) {
      throw Object.assign(new Error('当前已有正在进行的仓库扫描，请先等待完成或取消'), { code: 'SCAN_IN_PROGRESS' })
    }

    const controller = new AbortController()
    this.activeScanController = controller
    const { signal } = controller

    try {
      let preferences = await this.repository.getLeaguePreferences(resolvedLeague)
      const effectiveTabIds = Array.isArray(selectedTabIds) && selectedTabIds.length > 0
        ? selectedTabIds.map(String)
        : preferences.selectedTabIds

      // 1. 拉取/复用 poe.ninja 行情
      this.emitProgress({ phase: 'prices', current: 0, total: 1, detail: '正在获取 poe.ninja 赛季行情' })
      const catalog = await this.priceProvider.fetchLeaguePrices({
        league: resolvedLeague,
        force: Boolean(forceRefreshPrices),
        signal,
        onProgress: (info) => this.emitProgress(info)
      })

      // 2. 若未指定仓库页，先拉列表并智能预选
      let tabsToFetch = effectiveTabIds
      if (!Array.isArray(tabsToFetch) || !tabsToFetch.length) {
        const tabs = await this.stashClient.listTabs(resolvedLeague, { signal })
        tabsToFetch = recommendDefaultTabIds(tabs)
        preferences = await this.repository.updateLeaguePreferences(resolvedLeague, {
          selectedTabIds: tabsToFetch
        })
      } else {
        preferences = await this.repository.updateLeaguePreferences(resolvedLeague, {
          selectedTabIds: tabsToFetch
        })
      }

      // 3. 按限流策略逐页拉取仓库内容
      const { tabs, selectedTabs, tabResults } = await this.stashClient.fetchTabs(
        resolvedLeague,
        tabsToFetch,
        {
          signal,
          onProgress: (info) => this.emitProgress(info)
        }
      )

      this.lastRawScanByLeague.set(resolvedLeague, {
        fetchedAt: this.now(),
        selectedTabs,
        tabResults
      })

      // 4. 全量估价与跨页聚合
      this.emitProgress({ phase: 'valuating', current: selectedTabs.length, total: selectedTabs.length, tabName: '', waitSeconds: 0 })
      const valued = valuateStashItems({
        tabResults,
        priceCatalog: catalog,
        enToZhMap: this.getEnToZhMap()
      })

      const summary = computeValuationSummary(valued.items, {
        overrides: preferences.overrides,
        excludedKeys: preferences.excludedKeys,
        chaosPerDivine: valued.chaosPerDivine,
        excludeEstimated: preferences.excludeEstimated,
        minUnitChaos: preferences.minUnitChaos
      })

      const createdAt = new Date(this.now()).toISOString()
      const snapshot = {
        id: randomUUID(),
        label: String(snapshotLabel || '').trim(),
        league: resolvedLeague,
        createdAt,
        priceUpdatedAt: catalog.updatedAt,
        chaosPerDivine: valued.chaosPerDivine,
        selectedTabs: selectedTabs.map((tab) => ({
          id: tab.id,
          index: tab.index,
          name: tab.name,
          rawType: tab.rawType,
          typeLabel: tab.typeLabel,
          colour: tab.colour
        })),
        warnings: catalog.warnings || [],
        summary,
        items: valued.items
      }

      if (saveSnapshot !== false) {
        await this.repository.saveSnapshot(resolvedLeague, snapshot)
      }

      this.emitProgress({ phase: 'done', current: selectedTabs.length, total: selectedTabs.length, tabName: '', waitSeconds: 0 })

      return {
        tabs,
        preferences,
        latestSnapshot: snapshot,
        snapshots: await this.repository.listSnapshotSummaries(resolvedLeague),
        priceStatus: {
          provider: catalog.provider,
          updatedAt: catalog.updatedAt,
          chaosPerDivine: catalog.chaosPerDivine,
          fromCache: Boolean(catalog.fromCache),
          stats: catalog.stats,
          warnings: catalog.warnings || []
        }
      }
    } finally {
      if (this.activeScanController === controller) {
        this.activeScanController = null
      }
    }
  }

  async savePreferences({ league = '', patch = {} } = {}) {
    this.assertInternational()
    return this.repository.updateLeaguePreferences(league, patch)
  }

  async setOverride({ league = '', valuationKey = '', chaosValue } = {}) {
    this.assertInternational()
    return this.repository.setOverride(league, valuationKey, chaosValue)
  }

  async removeOverride({ league = '', valuationKey = '' } = {}) {
    this.assertInternational()
    return this.repository.removeOverride(league, valuationKey)
  }

  async setExcluded({ league = '', valuationKey = '', excluded = true } = {}) {
    this.assertInternational()
    return this.repository.setExcluded(league, valuationKey, Boolean(excluded))
  }

  async listSnapshots({ league = '' } = {}) {
    this.assertInternational()
    return this.repository.listSnapshotSummaries(league)
  }

  async getSnapshot({ league = '', snapshotId = '' } = {}) {
    this.assertInternational()
    return this.repository.getSnapshot(league, snapshotId)
  }

  async deleteSnapshot({ league = '', snapshotId = '' } = {}) {
    this.assertInternational()
    const deleted = await this.repository.deleteSnapshot(league, snapshotId)
    return {
      deleted,
      snapshots: await this.repository.listSnapshotSummaries(league)
    }
  }

  async renameSnapshot({ league = '', snapshotId = '', label = '' } = {}) {
    this.assertInternational()
    const updated = await this.repository.renameSnapshot(league, snapshotId, label)
    return {
      snapshot: updated,
      snapshots: await this.repository.listSnapshotSummaries(league)
    }
  }

  /**
   * 按需拉取当前快照中交易所物品的 C/D 双交易对实时报价（支持批量门槛模式与单行补查模式）。
   */
  async fetchSellComparison({
    league = '',
    valuationKeys = null,
    minTotalChaos = null,
    force = false
  } = {}) {
    this.assertInternational()
    const resolvedLeague = String(league || '').trim()
    if (!resolvedLeague) {
      throw Object.assign(new Error('请先在设置中选择国际服赛季'), { code: 'INVALID_REQUEST' })
    }
    if (typeof this.priceProvider.fetchExchangePairQuotes !== 'function') {
      throw Object.assign(new Error('当前行情源不支持双通货交易对查询'), { code: 'PRICE_SOURCE_UNAVAILABLE' })
    }

    const isTargetedSingle = Array.isArray(valuationKeys) && valuationKeys.length > 0
    if (!isTargetedSingle && this.activeSellCompareController) {
      throw Object.assign(new Error('当前已有正在进行的出售差价分析，请先等待完成或取消'), { code: 'SELL_COMPARISON_IN_PROGRESS' })
    }

    const snapshot = await this.repository.getLatestSnapshot(resolvedLeague)
    if (!snapshot || !Array.isArray(snapshot.items) || !snapshot.items.length) {
      return {
        pairQuotes: await this.priceProvider.loadCachedPairQuotes(resolvedLeague),
        stats: { requested: 0, fetchedCount: 0, cachedCount: 0, failedCount: 0 },
        warnings: []
      }
    }

    const preferences = await this.repository.getLeaguePreferences(resolvedLeague)
    const cachedCatalog = await this.priceProvider.loadCachedCatalog(resolvedLeague)
    const exactByName = cachedCatalog?.indexes?.exactByName || {}
    const rate = Number(snapshot.chaosPerDivine || cachedCatalog?.chaosPerDivine || 0)

    const effectiveMinTotal = minTotalChaos !== null && minTotalChaos !== undefined
      ? Math.max(0, Number(minTotalChaos) || 0)
      : Math.max(0, Number(preferences.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos))

    const keyFilter = isTargetedSingle ? new Set(valuationKeys.map(String)) : null

    const targets = []
    for (const rawItem of snapshot.items) {
      const resolved = resolveEffectiveValuationItem(rawItem, {
        overrides: preferences.overrides,
        excludedKeys: preferences.excludedKeys,
        chaosPerDivine: rate
      })
      if (!isExchangeSellComparable(resolved)) continue
      if (keyFilter) {
        if (!keyFilter.has(resolved.valuationKey)) continue
      } else {
        if (resolved.excluded) continue
        if (effectiveMinTotal > 0 && resolved.effectiveTotalChaos < effectiveMinTotal) continue
      }

      const catalogEntry = exactByName[normalizeNameKey(resolved.name)] || null
      const detailsId = String(resolved.detailsId || catalogEntry?.detailsId || '').trim()
      const exchangeType = String(
        resolved.exchangeType || catalogEntry?.exchangeType || inferExchangeTypeForItem(resolved)
      ).trim()

      if (!detailsId || !exchangeType) continue
      targets.push({
        valuationKey: resolved.valuationKey,
        detailsId,
        exchangeType,
        name: resolved.zhName || resolved.name
      })
    }

    const controller = new AbortController()
    if (!isTargetedSingle) {
      this.activeSellCompareController = controller
    }

    try {
      const result = await this.priceProvider.fetchExchangePairQuotes({
        league: resolvedLeague,
        targets,
        force: Boolean(force),
        signal: controller.signal,
        onProgress: isTargetedSingle ? undefined : (info) => this.emitProgress(info)
      })

      if (!isTargetedSingle) {
        this.emitProgress({
          phase: 'sell-comparison-done',
          current: targets.length,
          total: targets.length,
          detail: ''
        })
      }

      return {
        pairQuotes: result.quotes,
        stats: {
          requested: targets.length,
          fetchedCount: result.fetchedCount,
          cachedCount: result.cachedCount,
          failedCount: result.failedCount
        },
        warnings: result.warnings || []
      }
    } finally {
      if (!isTargetedSingle && this.activeSellCompareController === controller) {
        this.activeSellCompareController = null
      }
    }
  }
}
