import { randomUUID } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import {
  buildBaseItemKey,
  computeValuationSummary,
  isLiveMarketLookupSupportedItem,
  parseBaseItemKey,
  recommendDefaultTabIds,
  resolveEffectiveValuationItem
} from '../../../shared/stashValuation.js'
import {
  SELL_COMPARISON_DEFAULTS,
  inferExchangeTypeForItem,
  isExchangeSellComparable
} from '../../../shared/stashSellComparison.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { mergeCrowdsourcedMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'
import {
  buildStandardItemKey,
  computeObservationPriceStats,
  isHighVarianceUnique
} from '../cnPriceDb/observationReporter.js'
import {
  buildCleanBaseTradeQuery,
  resolveTradeStatusOption
} from '../valuableBases/marketPricing.js'
import { normalizeNameKey } from './priceProvider.js'
import { buildEnToZhNameMap, valuateStashItems } from './valuator.js'

function waitMs(ms) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export function buildLiveMarketTradeQuery(mq, { serverId = 'international' } = {}) {
  if (mq?.kind === 'base') {
    const cleanBaseQuery = buildCleanBaseTradeQuery({
      typeZh: mq.baseTypeCn || (serverId === 'cn' ? (mq.baseType || mq.name) : ''),
      typeEn: mq.baseTypeEn || (serverId !== 'cn' ? (mq.baseType || mq.name) : ''),
      minIlvl: mq.minIlvl,
      influences: mq.influences,
      serverId
    })
    if (!cleanBaseQuery) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '该底材缺少有效的市集查询条件')
    }
    return cleanBaseQuery
  }

  const filters = {}
  const query = {
    status: { option: resolveTradeStatusOption(serverId) },
    stats: [{ type: 'and', filters: [] }]
  }

  if (mq.kind === 'unique') {
    query.name = mq.name
    if (mq.baseType) query.type = mq.baseType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    if (Number(mq.links) >= 5) {
      filters.socket_filters = { filters: { links: { min: Number(mq.links) } } }
    }
    filters.misc_filters = {
      filters: {
        identified: { option: 'true' },
        corrupted: { option: mq.corrupted ? 'true' : 'false' }
      }
    }
  } else if (mq.kind === 'unique_map') {
    query.name = mq.name
    if (mq.baseType) query.type = mq.baseType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    if (Number(mq.mapTier) > 0) {
      filters.map_filters = { filters: { map_tier: { min: Number(mq.mapTier), max: Number(mq.mapTier) } } }
    }
    filters.misc_filters = {
      filters: {
        identified: { option: 'true' },
        corrupted: { option: mq.corrupted ? 'true' : 'false' }
      }
    }
  } else if (mq.kind === 'gem') {
    query.type = mq.name
    const misc = {
      corrupted: { option: mq.corrupted ? 'true' : 'false' }
    }
    if (Number(mq.gemLevel) > 1) misc.gem_level = { min: Number(mq.gemLevel) }
    if (Number(mq.gemQuality) > 0) misc.quality = { min: Number(mq.gemQuality) }
    filters.misc_filters = { filters: misc }
  } else if (mq.kind === 'map') {
    query.type = mq.baseType || mq.name
    const mapFilters = {}
    if (Number(mq.mapTier) > 0) {
      mapFilters.map_tier = { min: Number(mq.mapTier), max: Number(mq.mapTier) }
    }
    if (mq.blightType === 'blighted') mapFilters.map_blighted = { option: 'true' }
    if (mq.blightType === 'blight-ravaged') mapFilters.map_uberblighted = { option: 'true' }
    if (Object.keys(mapFilters).length) filters.map_filters = { filters: mapFilters }
    filters.misc_filters = { filters: { corrupted: { option: mq.corrupted ? 'true' : 'false' } } }
  } else {
    query.type = mq.name || mq.baseType
  }

  if (Object.keys(filters).length > 0) query.filters = filters
  return { query, sort: { price: 'asc' } }
}

function relaxedMedianChaos(entries, { accountName = '', dcRate = 0 } = {}) {
  const selfAccountLower = String(accountName || '').trim().toLowerCase()
  const perSeller = new Map()
  const seenSellers = new Set()
  let skippedDivineBecauseNoRate = 0

  for (const entry of Array.isArray(entries) ? entries : []) {
    const price = entry?.listing?.price
    const amount = Number(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    if (!Number.isFinite(amount) || amount <= 0) continue
    if (currency !== 'chaos' && currency !== 'divine') continue
    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '').trim()
    if (selfAccountLower && sellerAccount && sellerAccount.toLowerCase() === selfAccountLower) continue
    const rawSeller = sellerAccount || String(account.lastCharacterName || '').trim() || String(entry?.id || '')
    const seller = rawSeller.toLowerCase()
    if (!seller || seenSellers.has(seller)) continue
    seenSellers.add(seller)
    if (currency === 'divine') {
      if (!(dcRate > 0)) {
        skippedDivineBecauseNoRate += 1
        continue
      }
      perSeller.set(seller, amount * dcRate)
    } else {
      perSeller.set(seller, amount)
    }
  }

  const totalObserved = perSeller.size + skippedDivineBecauseNoRate
  if (skippedDivineBecauseNoRate > 0 && totalObserved > 0 && (skippedDivineBecauseNoRate / totalObserved) >= 0.2) {
    return {
      chaosValue: null,
      listingCount: 0,
      missingDcRateForDivine: true
    }
  }

  const sorted = [...perSeller.values()].sort((a, b) => a - b)
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return {
    chaosValue: median >= 1 ? Number(median.toFixed(2)) : Number(median.toFixed(4)),
    listingCount: sorted.length,
    missingDcRateForDivine: false
  }
}

function isExactCatalogItem(item) {
  if (!item || typeof item !== 'object') return false
  const source = String(item.source || '')
  const key = String(item.valuationKey || '')
  return source === 'cn-price-db:currency'
    || source === 'poe.ninja:exchange'
    || key.startsWith('exact:')
}

function normalizePositiveChaos(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Number(num.toFixed(4)) : null
}

function normalizeOptionalDepth(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizeOptionalChange7d(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null
}

function sparklinesEqual(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function extractDistinctSellerChaosSamples(entries, { accountName = '', dcRate = 0 } = {}) {
  const selfLower = String(accountName || '').trim().toLowerCase()
  const rate = Number(dcRate)
  const seen = new Set()
  const prices = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const price = entry?.listing?.price
    const amount = Number(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    if (!Number.isFinite(amount) || amount <= 0) continue
    if (currency !== 'chaos' && currency !== 'divine') continue
    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '').trim()
    if (selfLower && sellerAccount && sellerAccount.toLowerCase() === selfLower) continue
    const sellerKey = (sellerAccount || String(account.lastCharacterName || '').trim() || String(entry?.id || '')).toLowerCase()
    if (!sellerKey || seen.has(sellerKey)) continue
    seen.add(sellerKey)
    if (currency === 'divine') {
      if (!(rate > 0)) continue
      prices.push(Number((amount * rate).toFixed(2)))
    } else {
      prices.push(Number(amount.toFixed(2)))
    }
  }
  return prices.sort((a, b) => a - b).slice(0, 10)
}

/**
 * 以整帧原子方式用最新 catalog 同步精确匹配条目（盘口三元组 bid/ask/depth 与 7 日涨跌/参考单价同帧替换，
 * 严禁逐字段 ?? 跨帧拼接造成虚假套利或倒挂），同时回填本服众包高价底材实价。
 */
function hydrateSnapshotWithCatalog(snapshot, catalog, {
  forceRefresh = false,
  chaosPerDivine = 0,
  preferences = null,
  crowdsourcedByKey = null
} = {}) {
  if (!snapshot || !Array.isArray(snapshot.items)) return snapshot
  const exactByName = catalog?.indexes?.exactByName || null
  const mergedCrowd = mergeCrowdsourcedMaps(catalog?.crowdsourcedByKey || {}, crowdsourcedByKey || {})
  const hasCrowdEntries = Object.keys(mergedCrowd).length > 0
  if (!exactByName && !hasCrowdEntries) return snapshot

  const snapPriceMs = Date.parse(snapshot.priceUpdatedAt || '')
  const catalogUpdatedMs = Date.parse(catalog?.updatedAt || '')
  const hasAnyLegacyMissingOrderbook = Boolean(exactByName) && snapshot.items.some(
    (item) => isExactCatalogItem(item) && item.bidChaos === undefined && item.askChaos === undefined && item.depthScore === undefined
  )
  const hasCrowdHydratable = hasCrowdEntries && snapshot.items.some(
    (item) => Boolean(item?.valuationKey && mergedCrowd[item.valuationKey])
  )
  // 非显式刷新时，避免用更旧的本地缓存倒退覆盖较新的快照
  if (!forceRefresh && !hasAnyLegacyMissingOrderbook && !hasCrowdHydratable && Number.isFinite(snapPriceMs) && Number.isFinite(catalogUpdatedMs) && catalogUpdatedMs < snapPriceMs) {
    return snapshot
  }

  const effectiveRate = Number(chaosPerDivine) > 0
    ? Number(chaosPerDivine)
    : (Number(catalog?.chaosPerDivine) > 0 ? Number(catalog.chaosPerDivine) : Number(snapshot.chaosPerDivine || 0))
  let changed = false

  const items = snapshot.items.map((item) => {
    if (hasCrowdEntries && item?.valuationKey && mergedCrowd[item.valuationKey]) {
      const crowd = mergedCrowd[item.valuationKey]
      if (crowd && crowd.chaosValue > 0) {
        const nextUnitChaos = normalizePositiveChaos(crowd.chaosValue) ?? Number(item.unitChaos || 0)
        const stackSize = Math.max(0, Number(item.stackSize) || 0)
        const nextTotalChaos = Number((nextUnitChaos * stackSize).toFixed(4))
        const nextUnitDivine = effectiveRate > 0 && nextUnitChaos > 0
          ? Number((nextUnitChaos / effectiveRate).toFixed(4))
          : 0
        const nextLowConfidence = Boolean(crowd.confidence === 'low' || crowd.confidence === 'single_reporter')
        const nextSource = crowd.confidence === 'local_verified' ? 'local:verified-base' : 'cn-price-db:crowdsourced'
        if (
          item.pendingBaseVerification
          || item.confidence === 'unpriced'
          || nextUnitChaos !== Number(item.unitChaos || 0)
          || nextTotalChaos !== Number(item.totalChaos || 0)
        ) {
          changed = true
          const nextItem = {
            ...item,
            confidence: item.category === 'beast' ? 'exact' : 'estimated',
            unpricedReason: '',
            unitChaos: nextUnitChaos,
            unitDivine: nextUnitDivine,
            totalChaos: nextTotalChaos,
            listingCount: crowd.sellerCount ?? crowd.reporterCount ?? item.listingCount ?? null,
            lowConfidence: nextLowConfidence,
            source: nextSource
          }
          delete nextItem.pendingBaseVerification
          return nextItem
        }
      }
      if (item.category === 'base') return item
    }

    if (!exactByName || !isExactCatalogItem(item)) return item
    const entry = exactByName[normalizeNameKey(item.name)]
      || (item.engname ? exactByName[normalizeNameKey(item.engname)] : null)
      || null

    if (!entry) {
      if (!forceRefresh) return item
      if (
        (item.bidChaos ?? null) === null &&
        (item.askChaos ?? null) === null &&
        (item.depthScore ?? null) === null &&
        (item.change7d ?? null) === null &&
        (item.sparkline ?? null) === null
      ) {
        return item
      }
      changed = true
      return {
        ...item,
        bidChaos: null,
        askChaos: null,
        depthScore: null,
        change7d: null,
        sparkline: null
      }
    }

    const nextBid = normalizePositiveChaos(entry.bidChaos)
    const nextAsk = normalizePositiveChaos(entry.askChaos)
    const nextDepth = normalizeOptionalDepth(entry.depthScore)
    const nextEng = String(entry.engname || item.engname || '')
    const nextChange7d = normalizeOptionalChange7d(entry.change7d)
    const nextSparkline = Array.isArray(entry.sparkline) ? entry.sparkline : null
    const nextUnitChaos = normalizePositiveChaos(entry.chaosValue) ?? Number(item.unitChaos || 0)
    const stackSize = Math.max(0, Number(item.stackSize) || 0)
    const nextTotalChaos = Number((nextUnitChaos * stackSize).toFixed(4))
    const nextUnitDivine = effectiveRate > 0 && nextUnitChaos > 0
      ? Number((nextUnitChaos / effectiveRate).toFixed(4))
      : 0
    const nextLowConfidence = Boolean(entry.lowConfidence)

    if (
      nextBid === (item.bidChaos ?? null) &&
      nextAsk === (item.askChaos ?? null) &&
      nextDepth === (item.depthScore ?? null) &&
      nextEng === (item.engname || '') &&
      nextChange7d === (item.change7d ?? null) &&
      sparklinesEqual(nextSparkline, item.sparkline ?? null) &&
      nextUnitChaos === Number(item.unitChaos || 0) &&
      nextTotalChaos === Number(item.totalChaos || 0) &&
      nextUnitDivine === Number(item.unitDivine || 0) &&
      nextLowConfidence === Boolean(item.lowConfidence)
    ) {
      return item
    }
    changed = true
    return {
      ...item,
      engname: nextEng,
      unitChaos: nextUnitChaos,
      unitDivine: nextUnitDivine,
      totalChaos: nextTotalChaos,
      lowConfidence: nextLowConfidence,
      bidChaos: nextBid,
      askChaos: nextAsk,
      depthScore: nextDepth,
      change7d: nextChange7d,
      sparkline: nextSparkline
    }
  })

  if (!changed && !forceRefresh) return snapshot

  const nextSnapshot = {
    ...snapshot,
    items,
    ...(forceRefresh
      ? {
          priceUpdatedAt: catalog?.updatedAt || snapshot.priceUpdatedAt,
          chaosPerDivine: effectiveRate,
          warnings: catalog?.warnings || []
        }
      : {})
  }
  if (forceRefresh && preferences) {
    nextSnapshot.summary = computeValuationSummary(items, {
      overrides: preferences.overrides,
      excludedKeys: preferences.excludedKeys,
      chaosPerDivine: effectiveRate,
      excludeEstimated: preferences.excludeEstimated,
      minUnitChaos: preferences.minUnitChaos
    })
  }
  return nextSnapshot
}

const DEFAULT_MAX_AUTO_PACE_WAIT_MS = 12_000

export class StashValuationService {
  constructor({
    server = getServer('international'),
    auth,
    stashClient,
    priceProvider,
    repository,
    tradeClient = null,
    priceCheckService = null,
    observationReporter = null,
    crowdsourcedPriceProvider = null,
    baseReferenceProvider = null,
    backfillReporter = null,
    waitImpl = waitMs,
    maxAutoPaceWaitMs = DEFAULT_MAX_AUTO_PACE_WAIT_MS,
    localizationEntriesProvider = () => [],
    localizationRevisionProvider = () => '',
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server.id)
    this.auth = auth
    this.stashClient = stashClient
    this.priceProvider = priceProvider
    this.repository = repository
    this.tradeClient = tradeClient
    this.priceCheckService = priceCheckService
    this.observationReporter = observationReporter
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.baseReferenceProvider = typeof baseReferenceProvider === 'function' ? baseReferenceProvider : null
    this.backfillReporter = backfillReporter
    this.waitImpl = waitImpl
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.localizationEntriesProvider = localizationEntriesProvider
    this.localizationRevisionProvider = localizationRevisionProvider
    this.now = now

    this.activeScanController = null
    this.activeSellCompareController = null
    this.lastRawScanByLeague = new Map()
    this.cachedZhRevision = null
    this.cachedZhMap = new Map()
    this.progressListeners = new Set()
    this.liveMarketInFlight = new Map()
    this.liveMarketQueue = Promise.resolve()

    this.auth?.registerCacheClearer?.(() => this.clearRuntimeCache())
  }

  setBackfillReporter(reporter) {
    this.backfillReporter = reporter || null
  }

  async _loadBaseValuationContext(resolvedLeague, { catalog = null, force = false, signal } = {}) {
    let crowdsourcedItems = {}
    if (this.crowdsourcedPriceProvider) {
      try {
        const fetched = typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function'
          ? await this.crowdsourcedPriceProvider.fetchLeagueItems({ league: resolvedLeague, force: Boolean(force), signal })
          : this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(resolvedLeague)
        if (fetched?.itemsByKey && typeof fetched.itemsByKey === 'object') {
          crowdsourcedItems = fetched.itemsByKey
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
        crowdsourcedItems = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(resolvedLeague)?.itemsByKey || {}
      }
    }

    const crowdsourcedByKey = mergeCrowdsourcedMaps(catalog?.crowdsourcedByKey || {}, crowdsourcedItems)

    let referenceBaseEntries = []
    if (this.server.id === 'cn' && this.baseReferenceProvider) {
      try {
        const rawRef = await this.baseReferenceProvider({ force: Boolean(force), signal })
        if (Array.isArray(rawRef)) {
          referenceBaseEntries = rawRef
        } else if (Array.isArray(rawRef?.items)) {
          referenceBaseEntries = rawRef.items
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
        referenceBaseEntries = []
      }
    }

    return {
      crowdsourcedByKey,
      referenceBaseEntries
    }
  }

  assertSellComparisonSupported() {
    if (this.server.id !== 'international' || typeof this.priceProvider?.fetchExchangePairQuotes !== 'function') {
      throw Object.assign(new Error('双通货出售建议仅支持国际服 poe.ninja 行情源'), { code: 'SERVER_FEATURE_UNAVAILABLE' })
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
    const cachedCrowd = resolvedLeague && this.crowdsourcedPriceProvider
      ? (this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(resolvedLeague)?.itemsByKey || null)
      : null
    const hydratedLatestSnapshot = hydrateSnapshotWithCatalog(latestSnapshot, cachedPrice, {
      crowdsourcedByKey: cachedCrowd
    })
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
      latestSnapshot: hydratedLatestSnapshot,
      snapshots,
      pairQuotes,
      priceStatus: cachedPrice
        ? {
            provider: cachedPrice.provider,
            updatedAt: cachedPrice.updatedAt,
            chaosPerDivine: this.resolveEffectiveChaosPerDivine(resolvedLeague, cachedPrice.chaosPerDivine),
            stats: cachedPrice.stats,
            warnings: cachedPrice.warnings || []
          }
        : null
    }
  }

  resolveEffectiveChaosPerDivine(resolvedLeague, catalogChaosPerDivine = 0) {
    const direct = Number(catalogChaosPerDivine)
    if (Number.isFinite(direct) && direct > 0) return direct
    const isolatedLeague = this.server.id === 'cn' && isChallengeCurrencyIsolatedLeague(resolvedLeague)
    const dcRate = this.priceCheckService?.currentDcRate?.(resolvedLeague) || null
    const value = Number(dcRate?.value)
    const source = String(dcRate?.source || '')
    const allowed = Number.isFinite(value) && value > 0 && (
      !isolatedLeague || source === 'trade-sample' || source === 'manual'
    )
    return allowed ? value : 0
  }

  async listTabs({ league = '' } = {}) {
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
    const resolvedLeague = String(league || '').trim()
    const catalog = await this.priceProvider.fetchLeaguePrices({
      league: resolvedLeague,
      force: Boolean(force),
      onProgress: (info) => this.emitProgress(info)
    })
    const baseContext = await this._loadBaseValuationContext(resolvedLeague, {
      catalog,
      force: Boolean(force)
    })

    // 如果本次会话已拉取过该赛季原始仓库数据，立刻用新行情重新估价（不重复打官网仓库接口）
    let updatedSnapshot = null
    const cachedRaw = this.lastRawScanByLeague.get(resolvedLeague)
    if (cachedRaw) {
      const preferences = await this.repository.getLeaguePreferences(resolvedLeague)
      const valued = valuateStashItems({
        tabResults: cachedRaw.tabResults,
        priceCatalog: catalog,
        enToZhMap: this.getEnToZhMap(),
        serverId: this.server.id,
        crowdsourcedByKey: baseContext.crowdsourcedByKey,
        referenceBaseEntries: baseContext.referenceBaseEntries
      })
      const effectiveChaosPerDivine = this.resolveEffectiveChaosPerDivine(resolvedLeague, valued.chaosPerDivine)
      const summary = computeValuationSummary(valued.items, {
        overrides: preferences.overrides,
        excludedKeys: preferences.excludedKeys,
        chaosPerDivine: effectiveChaosPerDivine,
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
        chaosPerDivine: effectiveChaosPerDivine,
        selectedTabs: cachedRaw.selectedTabs,
        warnings: catalog.warnings || [],
        summary,
        items: valued.items
      }
      await this.repository.saveSnapshot(resolvedLeague, updatedSnapshot)
    } else {
      const latest = await this.repository.getLatestSnapshot(resolvedLeague)
      if (latest) {
        const preferences = await this.repository.getLeaguePreferences(resolvedLeague)
        const effectiveChaosPerDivine = this.resolveEffectiveChaosPerDivine(resolvedLeague, catalog.chaosPerDivine)
        updatedSnapshot = hydrateSnapshotWithCatalog(latest, catalog, {
          forceRefresh: true,
          chaosPerDivine: effectiveChaosPerDivine,
          preferences,
          crowdsourcedByKey: baseContext.crowdsourcedByKey
        })
        await this.repository.saveSnapshot(resolvedLeague, updatedSnapshot)
      }
    }

    const effectiveStatusRate = this.resolveEffectiveChaosPerDivine(resolvedLeague, catalog.chaosPerDivine)
    return {
      priceStatus: {
        provider: catalog.provider,
        updatedAt: catalog.updatedAt,
        chaosPerDivine: effectiveStatusRate,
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
    const resolvedLeague = String(league || '').trim()
    if (!resolvedLeague) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先在设置中选择${this.server.label}赛季`)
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

      // 1. 拉取/复用赛季行情与高价底材上下文
      const sourceLabel = this.server.id === 'international' ? 'poe.ninja' : '国服价格库'
      this.emitProgress({ phase: 'prices', current: 0, total: 1, detail: `正在获取${sourceLabel}赛季行情` })
      const catalog = await this.priceProvider.fetchLeaguePrices({
        league: resolvedLeague,
        force: Boolean(forceRefreshPrices),
        signal,
        onProgress: (info) => this.emitProgress(info)
      })
      const baseContext = await this._loadBaseValuationContext(resolvedLeague, {
        catalog,
        force: Boolean(forceRefreshPrices),
        signal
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
        enToZhMap: this.getEnToZhMap(),
        serverId: this.server.id,
        crowdsourcedByKey: baseContext.crowdsourcedByKey,
        referenceBaseEntries: baseContext.referenceBaseEntries
      })
      const effectiveChaosPerDivine = this.resolveEffectiveChaosPerDivine(resolvedLeague, valued.chaosPerDivine)

      const summary = computeValuationSummary(valued.items, {
        overrides: preferences.overrides,
        excludedKeys: preferences.excludedKeys,
        chaosPerDivine: effectiveChaosPerDivine,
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
        chaosPerDivine: effectiveChaosPerDivine,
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
          chaosPerDivine: effectiveChaosPerDivine,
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
    return this.repository.updateLeaguePreferences(league, patch)
  }

  async setOverride({ league = '', valuationKey = '', chaosValue } = {}) {
    return this.repository.setOverride(league, valuationKey, chaosValue)
  }

  async removeOverride({ league = '', valuationKey = '' } = {}) {
    return this.repository.removeOverride(league, valuationKey)
  }

  async setExcluded({ league = '', valuationKey = '', excluded = true } = {}) {
    return this.repository.setExcluded(league, valuationKey, Boolean(excluded))
  }

  async listSnapshots({ league = '' } = {}) {
    return this.repository.listSnapshotSummaries(league)
  }

  async getSnapshot({ league = '', snapshotId = '' } = {}) {
    return this.repository.getSnapshot(league, snapshotId)
  }

  async deleteSnapshot({ league = '', snapshotId = '' } = {}) {
    const deleted = await this.repository.deleteSnapshot(league, snapshotId)
    return {
      deleted,
      snapshots: await this.repository.listSnapshotSummaries(league)
    }
  }

  async renameSnapshot({ league = '', snapshotId = '', label = '' } = {}) {
    const updated = await this.repository.renameSnapshot(league, snapshotId, label)
    return {
      snapshot: updated,
      snapshots: await this.repository.listSnapshotSummaries(league)
    }
  }

  /**
   * 按需查询单条未计价标准品的本服市集挂单，去极值回填本地覆盖价并顺带匿名上报纯净观测。
   * 同 (league, valuationKey) 并发请求自动复用 inFlight Promise，不同行经单通道串行执行以避免触发官方市集 429。
   */
  async queryItemMarketPrice(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少赛季或物品标识')
    }
    const resolvedLeague = String(payload.league || '').trim()
    const key = String(payload.valuationKey || '').trim()
    if (!key) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少赛季或物品标识')
    }
    if (!resolvedLeague) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先在设置中选择${this.server.label}赛季`)
    }
    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境不支持本服市集查实价')
    }
    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先在设置中登录${this.server.label}账号后再查实价`)
    }

    const flightKey = `${resolvedLeague}::${key}`
    if (this.liveMarketInFlight.has(flightKey)) {
      return this.liveMarketInFlight.get(flightKey)
    }

    const task = this.liveMarketQueue.then(
      () => this._executeQueryItemMarketPrice(resolvedLeague, key),
      () => this._executeQueryItemMarketPrice(resolvedLeague, key)
    )
    this.liveMarketQueue = task.then(() => {}, () => {})
    this.liveMarketInFlight.set(flightKey, task)
    try {
      return await task
    } finally {
      if (this.liveMarketInFlight.get(flightKey) === task) {
        this.liveMarketInFlight.delete(flightKey)
      }
    }
  }

  _assertLiveMarketPaceWithinLimit(group, waitMs) {
    if (this.tradeClient?.isRateLimited?.(group)) {
      const cooldownInfo = this.tradeClient?.getRateLimitCooldownInfo?.(group) || null
      const retryAfter = cooldownInfo?.retryAfter || Math.max(1, Math.ceil(Math.max(1000, waitMs) / 1000))
      const retryAt = cooldownInfo?.retryAt || (this.now() + retryAfter * 1000)
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
        {
          retryAfter,
          retryAt,
          localCooldown: true,
          ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
        }
      )
    }
    if (this.maxAutoPaceWaitMs > 0 && waitMs > this.maxAutoPaceWaitMs) {
      const retryAfter = Math.max(1, Math.ceil(waitMs / 1000))
      const retryAt = this.now() + retryAfter * 1000
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}市集请求频率受限，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt, localCooldown: true }
      )
    }
  }

  async _executeQueryItemMarketPrice(resolvedLeague, key) {
    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先在设置中登录${this.server.label}账号后再查实价`)
    }

    const snapshot = await this.repository.getLatestSnapshot(resolvedLeague)
    const targetItem = snapshot?.items?.find((item) => item?.valuationKey === key)
    if (!targetItem || !isLiveMarketLookupSupportedItem(targetItem)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '该物品不支持标准品一键查实价，请使用手动改价')
    }

    const mq = targetItem.marketQuery
    const tradeQuery = buildLiveMarketTradeQuery(mq, { serverId: this.server.id })

    const searchWait = Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0
    this._assertLiveMarketPaceWithinLimit('search', searchWait)
    if (searchWait > 800) await this.waitImpl(searchWait)

    const search = await this.tradeClient.search(resolvedLeague, tradeQuery)
    const rawIds = Array.isArray(search?.result)
      ? search.result
      : (search?.result && typeof search.result === 'object' ? Object.keys(search.result) : [])
    const allIds = rawIds.slice(0, 20)
    if (!allIds.length) {
      return {
        valuationKey: key,
        status: 'no_listings',
        noListings: true,
        chaosValue: null,
        listingCount: 0,
        totalListings: Number(search?.total) || 0,
        lowConfidence: false,
        reported: false,
        message: `当前「${resolvedLeague}」市集暂未查到该物品在线挂单`
      }
    }

    const rawEntries = []
    for (let offset = 0; offset < allIds.length; offset += 10) {
      const batch = allIds.slice(offset, offset + 10)
      const recommendedFetchWait = Number(this.tradeClient.getRecommendedDelayMs?.('fetch')) || 0
      this._assertLiveMarketPaceWithinLimit('fetch', recommendedFetchWait)
      const fetchWait = Math.max(offset > 0 ? 450 : 0, recommendedFetchWait)
      if (fetchWait > 400) await this.waitImpl(fetchWait)
      const fetched = await this.tradeClient.fetch(search.id, batch)
      rawEntries.push(...(fetched?.result || []).filter(Boolean))
    }

    if (!rawEntries.length) {
      return {
        valuationKey: key,
        status: 'no_listings',
        noListings: true,
        chaosValue: null,
        listingCount: 0,
        totalListings: Number(search?.total) || 0,
        lowConfidence: false,
        reported: false,
        message: `当前「${resolvedLeague}」市集暂未查到该物品在线挂单`
      }
    }

    const isolatedLeague = this.server.id === 'cn' && isChallengeCurrencyIsolatedLeague(resolvedLeague)
    const dcFromPriceCheck = this.priceCheckService?.currentDcRate?.(resolvedLeague) || null
    const dcFromPriceCheckSource = String(dcFromPriceCheck?.source || '')
    const isPriceCheckRateAllowed = Number(dcFromPriceCheck?.value) > 0 && (
      !isolatedLeague || dcFromPriceCheckSource === 'trade-sample' || dcFromPriceCheckSource === 'manual'
    )

    let effectiveDcRate = null
    if (isPriceCheckRateAllowed) {
      effectiveDcRate = dcFromPriceCheck
    } else if (!isolatedLeague) {
      const cachedCatalog = await this.priceProvider?.loadCachedCatalog?.(resolvedLeague).catch(() => null)
      const fallbackRate = Number(snapshot?.chaosPerDivine || cachedCatalog?.chaosPerDivine || 0)
      if (fallbackRate > 0) {
        effectiveDcRate = { value: fallbackRate, source: 'cn-price-db' }
      }
    }

    const effectiveSource = String(effectiveDcRate?.source || '')
    const convertibleDcRate = Number(effectiveDcRate?.value) > 0 && (
      !isolatedLeague || effectiveSource === 'trade-sample' || effectiveSource === 'manual'
    ) ? Number(effectiveDcRate.value) : 0

    const accountName = String(authStatus.accountName || '')
    const strictStats = computeObservationPriceStats(rawEntries, {
      accountName,
      dcRate: effectiveDcRate,
      league: resolvedLeague
    })
    const relaxedStats = strictStats ? null : relaxedMedianChaos(rawEntries, {
      accountName,
      dcRate: convertibleDcRate
    })
    if (!strictStats && relaxedStats?.missingDcRateForDivine) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE,
        '该物品主要以神圣石标价，当前赛季暂未自动获取到 D:C 汇率，请确认已登录官网账号并稍后重试',
        { reason: 'missing_dc_rate' }
      )
    }
    const displayStats = strictStats || relaxedStats

    if (!displayStats || !(displayStats.chaosValue > 0)) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE,
        '未能从市集挂单中换算出有效的混沌石参考价（可能缺少 D:C 汇率或均为异币标价）',
        { reason: 'unconvertible_listings' }
      )
    }

    const preferences = await this.repository.setOverride(resolvedLeague, key, displayStats.chaosValue)

    let reported = false
    if (mq.kind === 'base') {
      const baseItemKey = String(mq.itemKey || '').trim()
        || buildBaseItemKey({
          baseTypeEn: mq.baseTypeEn || '',
          minIlvl: mq.minIlvl,
          influences: mq.influences
        })
      const observedAtIso = new Date(this.now()).toISOString()
      const priceDivine = convertibleDcRate > 0
        ? Number((displayStats.chaosValue / convertibleDcRate).toFixed(4))
        : null

      const parsedBase = parseBaseItemKey(baseItemKey)
      const inCrowdsourcedCatalog = Boolean(
        baseItemKey
        && this.crowdsourcedPriceProvider?.getCachedLeagueItemsSync?.(resolvedLeague)?.itemsByKey?.[baseItemKey]
      )

      if (this.crowdsourcedPriceProvider?.mergeLocalObservation && baseItemKey) {
        this.crowdsourcedPriceProvider.mergeLocalObservation(resolvedLeague, {
          itemKey: baseItemKey,
          kind: 'base',
          category: 'base',
          nameZh: mq.baseTypeCn || mq.name || '',
          nameEn: mq.baseTypeEn || '',
          chaosValue: displayStats.chaosValue,
          divineValue: priceDivine,
          sellerCount: displayStats.listingCount,
          reporterCount: 1,
          confidence: strictStats ? 'local_verified' : 'low',
          updatedAt: observedAtIso
        })
      }

      const isBackfillEligible = Boolean(
        strictStats
        && strictStats.listingCount >= 3
        && parsedBase
        && (parsedBase.influences.length <= 1 || inCrowdsourcedCatalog)
      )
      if (isBackfillEligible && this.backfillReporter?.reportBackfillObservation) {
        const samplePricesChaos = extractDistinctSellerChaosSamples(rawEntries, {
          accountName,
          dcRate: convertibleDcRate
        })
        reported = Boolean(await this.backfillReporter.reportBackfillObservation({
          league: resolvedLeague,
          itemKey: baseItemKey,
          priceChaos: displayStats.chaosValue,
          priceDivine,
          chaosPerDivine: convertibleDcRate > 0 ? convertibleDcRate : null,
          sellerCount: strictStats.listingCount,
          listingCount: Number(search.total) || rawIds.length,
          samplePricesChaos: samplePricesChaos.length ? samplePricesChaos : null,
          currency: 'chaos',
          fetchedAt: observedAtIso
        }))
      }
    } else {
      // 仅当国服且满足纯净样本门槛时顺带喂给匿名观测上报器（非腐化暗金/传奇图/常规图，且严格排除已鉴定高方差随机暗金）
      const isCleanForReport = this.server.id === 'cn' && Boolean(strictStats) && (
        mq.kind === 'gem' || mq.kind === 'divination_card' || mq.kind === 'exact' || !mq.corrupted
      ) && !(mq.kind === 'unique' && isHighVarianceUnique(mq.name, mq.baseType))
      if (isCleanForReport && this.observationReporter) {
        const candidate = {
          league: resolvedLeague,
          kind: mq.kind,
          category: mq.category,
          name: mq.name,
          baseType: mq.baseType || mq.name,
          links: Number(mq.links) || 0,
          gemLevel: mq.gemLevel ?? null,
          gemQuality: mq.gemQuality ?? null,
          corrupted: Boolean(mq.corrupted),
          mapTier: mq.mapTier ?? null,
          blightType: mq.blightType || null,
          lowConfidence: false
        }
        candidate.itemKey = buildStandardItemKey(candidate)
        reported = Boolean(this.observationReporter.recordDirectObservation({
          serverMode: this.server.id,
          league: resolvedLeague,
          queryId: search.id,
          candidate,
          rawEntries,
          total: Number(search.total) || rawIds.length,
          accountName,
          dcRate: effectiveDcRate
        }))
      }
    }

    return {
      valuationKey: key,
      status: 'priced',
      noListings: false,
      chaosValue: displayStats.chaosValue,
      listingCount: displayStats.listingCount,
      totalListings: Number(search.total) || rawIds.length,
      lowConfidence: !strictStats,
      reported,
      preferences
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
    this.assertSellComparisonSupported()
    const resolvedLeague = String(league || '').trim()
    if (!resolvedLeague) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, '请先在设置中选择国际服赛季')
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
