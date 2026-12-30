import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../api/electron.js'
import { currentServer } from '../utils/serverContext.js'
import { usePoeAccountStore } from './poeAccount.js'
import {
  computeCategoryBreakdown,
  computeTabBreakdown,
  computeValuationSummary,
  diffValuationSnapshots,
  filterAndSortValuationItems,
  recommendDefaultTabIds,
  resolveEffectiveValuationItem
} from '../../shared/stashValuation.js'
import { isChallengeCurrencyIsolatedLeague } from '../../shared/leagueScope.js'
import {
  SELL_COMPARISON_DEFAULTS,
  buildCnOrderbookSellRows,
  buildSellComparisonRows,
  computeCnOrderbookSellSummary,
  computeSellComparisonSummary,
  evaluateCnOrderbookSellItem,
  evaluateSellComparisonItem,
  isExchangeSellComparable
} from '../../shared/stashSellComparison.js'

function unwrap(response) {
  if (response?.success) return response.data
  const error = new Error(response?.error?.message || '仓库资产操作失败')
  error.code = response?.error?.code || 'UNKNOWN'
  error.details = response?.error?.details || {}
  throw error
}

const CN_ORDERBOOK_SORT_KEYS = new Set(['riskPriority', 'totalChaos', 'spreadPct', 'name'])
const INTL_PAIR_SORT_KEYS = new Set(['totalChaos', 'extraChaos', 'spreadPct', 'name'])

function emptyPreferences() {
  return {
    selectedTabIds: [],
    overrides: {},
    excludedKeys: [],
    displayUnit: 'divine',
    excludeEstimated: false,
    minUnitChaos: 0,
    autoSaveSnapshot: true,
    sellCompareMinTotalChaos: SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos,
    sellCompareCustomRate: null
  }
}

export const useStashValuationStore = defineStore('stashValuation', () => {
  const poeAccount = usePoeAccountStore()

  const isInternational = computed(() => currentServer.id === 'international')
  const supportsSellComparison = computed(() => true)
  const sellComparisonMode = computed(() => isInternational.value ? 'international_pair' : 'cn_orderbook')
  const serverLabel = computed(() => currentServer.label || (isInternational.value ? '国际服' : '国服'))
  const priceSourceLabel = computed(() => isInternational.value ? 'poe.ninja' : '国服价格库')
  const auth = computed(() => poeAccount.status)
  const league = computed(() => poeAccount.settings.league || '')
  const leagues = computed(() => poeAccount.leagues || [])
  const isCnIsolatedCurrencyLeague = computed(() => (
    !isInternational.value && isChallengeCurrencyIsolatedLeague(league.value)
  ))

  const initialized = ref(false)
  const tabs = ref([])
  const preferences = ref(emptyPreferences())
  const latestSnapshot = ref(null)
  const snapshots = ref([])
  const priceStatus = ref(null)

  const loadingState = ref(false)
  const loadingTabs = ref(false)
  const refreshingPrices = ref(false)
  const scanning = ref(false)
  const progress = ref(null)
  const error = ref(null)

  const activeView = ref('items')
  const search = ref('')
  const selectedCategories = ref([])
  const filterTabIds = ref([])
  const confidenceFilter = ref('all')
  const sortBy = ref('totalChaos')
  const sortOrder = ref('desc')

  const snapshotDetailCache = ref({})
  const compareBaseId = ref('')
  const compareTargetId = ref('')
  const loadingCompare = ref(false)

  const pairQuotes = ref({})
  const comparingSell = ref(false)
  const compareProgress = ref(null)
  const singleFetchingKeys = ref({})
  const liveQueryingKeys = ref({})
  const sellCompareWarnings = ref([])
  const sellCompareSearch = ref('')
  const sellCompareStatusFilter = ref('all')
  const sellCompareSortBy = ref(sellComparisonMode.value === 'cn_orderbook' ? 'riskPriority' : 'totalChaos')
  const sellCompareSortOrder = ref('desc')
  const selectedSellKeys = ref([])

  let progressUnsubscribe = null
  let leagueUnsubscribe = null
  let statusUnsubscribe = null
  let stateRequestId = 0
  let tabsRequestId = 0
  let scanRequestId = 0
  let refreshPricesRequestId = 0
  let sellCompareRequestId = 0
  let preferenceCommitQueue = Promise.resolve()

  const effectiveChaosPerDivine = computed(() =>
    Number(latestSnapshot.value?.chaosPerDivine || priceStatus.value?.chaosPerDivine || 0)
  )

  const effectiveSellChaosPerDivine = computed(() => {
    const custom = Number(preferences.value.sellCompareCustomRate)
    if (Number.isFinite(custom) && custom > 0) return custom
    return effectiveChaosPerDivine.value
  })

  const resolvedValuationItems = computed(() =>
    (latestSnapshot.value?.items || []).map((raw) =>
      resolveEffectiveValuationItem(raw, {
        overrides: preferences.value.overrides,
        excludedKeys: preferences.value.excludedKeys,
        chaosPerDivine: effectiveChaosPerDivine.value
      })
    )
  )

  const pendingBaseItems = computed(() =>
    resolvedValuationItems.value.filter((item) => item.effectivePendingBaseVerification && !item.excluded)
  )

  const pendingBaseCount = computed(() => pendingBaseItems.value.length)

  const pendingBaseStackCount = computed(() =>
    pendingBaseItems.value.reduce((acc, item) => acc + Math.max(1, Number(item.stackSize) || 1), 0)
  )

  const hasAnyChange7dData = computed(() =>
    resolvedValuationItems.value.some((item) => (
      item.change7d !== null && item.change7d !== undefined && item.change7d !== '' && Number.isFinite(Number(item.change7d))
    ))
  )

  const sellComparisonByKey = computed(() => {
    const map = new Map()
    const rate = effectiveSellChaosPerDivine.value
    if (sellComparisonMode.value === 'cn_orderbook') {
      if (isCnIsolatedCurrencyLeague.value) return map
      for (const item of resolvedValuationItems.value) {
        map.set(
          item.valuationKey,
          evaluateCnOrderbookSellItem(item, { chaosPerDivine: rate })
        )
      }
      return map
    }
    const quotes = pairQuotes.value || {}
    for (const item of resolvedValuationItems.value) {
      map.set(
        item.valuationKey,
        evaluateSellComparisonItem(item, quotes[item.valuationKey] || null, { chaosPerDivine: rate })
      )
    }
    return map
  })

  const sellComparisonEligibleCount = computed(() => {
    if (sellComparisonMode.value === 'cn_orderbook' && isCnIsolatedCurrencyLeague.value) return 0
    const minTotal = Math.max(0, Number(preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos))
    let count = 0
    for (const item of resolvedValuationItems.value) {
      if (item.excluded || !isExchangeSellComparable(item)) continue
      if (minTotal > 0 && item.effectiveTotalChaos < minTotal) continue
      count += 1
    }
    return count
  })

  const sellComparisonAllRows = computed(() => {
    if (sellComparisonMode.value === 'cn_orderbook') {
      if (isCnIsolatedCurrencyLeague.value) return []
      return buildCnOrderbookSellRows(resolvedValuationItems.value, {
        chaosPerDivine: effectiveSellChaosPerDivine.value,
        minTotalChaos: preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos,
        sortBy: 'totalChaos',
        sortOrder: 'desc'
      })
    }
    return buildSellComparisonRows(resolvedValuationItems.value, pairQuotes.value, {
      chaosPerDivine: effectiveSellChaosPerDivine.value,
      minTotalChaos: preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos,
      sortBy: 'totalChaos',
      sortOrder: 'desc'
    })
  })

  const sellComparisonRows = computed(() => {
    if (sellComparisonMode.value === 'cn_orderbook') {
      if (isCnIsolatedCurrencyLeague.value) return []
      return buildCnOrderbookSellRows(resolvedValuationItems.value, {
        chaosPerDivine: effectiveSellChaosPerDivine.value,
        minTotalChaos: preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos,
        search: sellCompareSearch.value,
        statusFilter: sellCompareStatusFilter.value,
        sortBy: sellCompareSortBy.value,
        sortOrder: sellCompareSortOrder.value
      })
    }
    return buildSellComparisonRows(resolvedValuationItems.value, pairQuotes.value, {
      chaosPerDivine: effectiveSellChaosPerDivine.value,
      minTotalChaos: preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos,
      search: sellCompareSearch.value,
      statusFilter: sellCompareStatusFilter.value,
      sortBy: sellCompareSortBy.value,
      sortOrder: sellCompareSortOrder.value
    })
  })

  const sellComparisonSummary = computed(() => {
    if (sellComparisonMode.value === 'cn_orderbook') {
      return computeCnOrderbookSellSummary(sellComparisonAllRows.value, {
        chaosPerDivine: effectiveSellChaosPerDivine.value
      })
    }
    return computeSellComparisonSummary(sellComparisonAllRows.value, {
      selectedKeys: selectedSellKeys.value,
      chaosPerDivine: effectiveSellChaosPerDivine.value
    })
  })

  const summary = computed(() => computeValuationSummary(latestSnapshot.value?.items || [], {
    overrides: preferences.value.overrides,
    excludedKeys: preferences.value.excludedKeys,
    chaosPerDivine: effectiveChaosPerDivine.value,
    excludeEstimated: preferences.value.excludeEstimated,
    minUnitChaos: preferences.value.minUnitChaos
  }))

  const filteredItems = computed(() => filterAndSortValuationItems(latestSnapshot.value?.items || [], {
    overrides: preferences.value.overrides,
    excludedKeys: preferences.value.excludedKeys,
    chaosPerDivine: effectiveChaosPerDivine.value,
    search: search.value,
    categories: selectedCategories.value,
    tabIds: filterTabIds.value,
    confidenceFilter: confidenceFilter.value,
    excludeEstimated: preferences.value.excludeEstimated,
    minUnitChaos: preferences.value.minUnitChaos,
    sortBy: sortBy.value,
    sortOrder: sortOrder.value
  }))

  const categoryBreakdown = computed(() => computeCategoryBreakdown(latestSnapshot.value?.items || [], {
    overrides: preferences.value.overrides,
    excludedKeys: preferences.value.excludedKeys,
    chaosPerDivine: effectiveChaosPerDivine.value,
    excludeEstimated: preferences.value.excludeEstimated,
    minUnitChaos: preferences.value.minUnitChaos
  }))

  const tabBreakdown = computed(() => computeTabBreakdown(
    latestSnapshot.value?.items || [],
    latestSnapshot.value?.selectedTabs || tabs.value,
    {
      overrides: preferences.value.overrides,
      excludedKeys: preferences.value.excludedKeys,
      chaosPerDivine: effectiveChaosPerDivine.value,
      excludeEstimated: preferences.value.excludeEstimated,
      minUnitChaos: preferences.value.minUnitChaos
    }
  ))

  const previousSnapshotSummary = computed(() => {
    if (snapshots.value.length < 2) return null
    return snapshots.value[1] || null
  })

  const latestDeltaVsPrevious = computed(() => {
    const prev = previousSnapshotSummary.value
    if (!prev || !latestSnapshot.value) return null
    const prevChaos = preferences.value.excludeEstimated
      ? Number(prev.summary?.exactChaos || 0)
      : Number(prev.summary?.totalChaos || 0)
    const currChaos = Number(summary.value.totalChaos || 0)
    const deltaChaos = Number((currChaos - prevChaos).toFixed(2))
    const rate = effectiveChaosPerDivine.value
    return {
      deltaChaos,
      deltaDivine: rate > 0 ? Number((deltaChaos / rate).toFixed(2)) : 0,
      previousCreatedAt: prev.createdAt
    }
  })

  const comparisonDiff = computed(() => {
    const baseSnap = snapshotDetailCache.value[compareBaseId.value]
    const targetSnap = snapshotDetailCache.value[compareTargetId.value]
    if (!baseSnap || !targetSnap) return null
    return diffValuationSnapshots(baseSnap, targetSnap, {
      overrides: preferences.value.overrides,
      excludedKeys: preferences.value.excludedKeys,
      excludeEstimated: preferences.value.excludeEstimated
    })
  })

  function applyPreferences(raw) {
    const merged = {
      ...emptyPreferences(),
      ...(raw || {}),
      overrides: { ...(raw?.overrides || {}) },
      excludedKeys: Array.isArray(raw?.excludedKeys) ? [...raw.excludedKeys] : []
    }
    if (!Array.isArray(merged.selectedTabIds)) merged.selectedTabIds = []
    preferences.value = merged
  }

  function syncDefaultComparisonIds() {
    const list = snapshots.value
    if (list.length < 2) {
      compareTargetId.value = list[0]?.id || ''
      compareBaseId.value = ''
      return
    }
    if (!compareTargetId.value || !list.some((s) => s.id === compareTargetId.value)) {
      compareTargetId.value = list[0].id
    }
    if (!compareBaseId.value || !list.some((s) => s.id === compareBaseId.value) || compareBaseId.value === compareTargetId.value) {
      compareBaseId.value = list.find((s) => s.id !== compareTargetId.value)?.id || list[1].id
    }
  }

  function invalidateAsyncRequests() {
    stateRequestId += 1
    tabsRequestId += 1
    scanRequestId += 1
    refreshPricesRequestId += 1
    sellCompareRequestId += 1
  }

  async function init() {
    if (!supportsSellComparison.value && activeView.value === 'sell-comparison') {
      activeView.value = 'items'
    }
    if (!progressUnsubscribe) {
      progressUnsubscribe = electronApi.stashValuation.onProgress((payload) => {
        if (payload?.phase === 'sell-comparison' || payload?.phase === 'sell-comparison-done' || payload?.phase === 'sell-comparison-cancelled') {
          compareProgress.value = payload
          if (payload.phase === 'sell-comparison-done' || payload.phase === 'sell-comparison-cancelled') {
            comparingSell.value = false
          }
          return
        }
        progress.value = payload
        if (payload?.phase === 'done' || payload?.phase === 'cancelled') {
          scanning.value = false
        }
      })
    }
    if (!leagueUnsubscribe) {
      leagueUnsubscribe = poeAccount.onLeagueChanged(() => {
        invalidateAsyncRequests()
        tabs.value = []
        latestSnapshot.value = null
        snapshots.value = []
        priceStatus.value = null
        pairQuotes.value = {}
        scanning.value = false
        comparingSell.value = false
        compareProgress.value = null
        singleFetchingKeys.value = {}
        liveQueryingKeys.value = {}
        sellCompareWarnings.value = []
        sellCompareStatusFilter.value = 'all'
        if (sellComparisonMode.value === 'cn_orderbook') {
          if (!CN_ORDERBOOK_SORT_KEYS.has(sellCompareSortBy.value)) {
            sellCompareSortBy.value = 'riskPriority'
            sellCompareSortOrder.value = 'desc'
          }
        } else if (!INTL_PAIR_SORT_KEYS.has(sellCompareSortBy.value)) {
          sellCompareSortBy.value = 'totalChaos'
          sellCompareSortOrder.value = 'desc'
        }
        selectedSellKeys.value = []
        loadingState.value = false
        loadingTabs.value = false
        refreshingPrices.value = false
        snapshotDetailCache.value = {}
        void loadState()
      })
    }
    if (!statusUnsubscribe) {
      statusUnsubscribe = poeAccount.onStatusChanged((next) => {
        if (!next?.authenticated) {
          invalidateAsyncRequests()
          tabs.value = []
          scanning.value = false
        } else if (league.value) {
          void loadState()
        }
      })
    }
    initialized.value = true
    if (league.value) {
      await loadState()
    }
  }

  function dispose() {
    invalidateAsyncRequests()
    progressUnsubscribe?.()
    progressUnsubscribe = null
    leagueUnsubscribe?.()
    leagueUnsubscribe = null
    statusUnsubscribe?.()
    statusUnsubscribe = null
    initialized.value = false
  }

  async function loadState() {
    if (!league.value) return null
    const targetLeague = league.value
    const requestId = ++stateRequestId
    loadingState.value = true
    error.value = null
    try {
      const data = unwrap(await electronApi.stashValuation.getState({ league: targetLeague }))
      if (requestId !== stateRequestId || league.value !== targetLeague) return null
      tabs.value = Array.isArray(data.tabs) ? data.tabs : []
      applyPreferences(data.preferences)
      latestSnapshot.value = data.latestSnapshot || null
      snapshots.value = Array.isArray(data.snapshots) ? data.snapshots : []
      priceStatus.value = data.priceStatus || null
      pairQuotes.value = data.pairQuotes && typeof data.pairQuotes === 'object' ? data.pairQuotes : {}
      scanning.value = Boolean(data.scanning)
      comparingSell.value = Boolean(data.comparingSell)
      if (latestSnapshot.value?.id) {
        snapshotDetailCache.value = {
          ...snapshotDetailCache.value,
          [latestSnapshot.value.id]: latestSnapshot.value
        }
      }
      syncDefaultComparisonIds()
      return data
    } catch (caught) {
      if (requestId === stateRequestId && league.value === targetLeague) {
        error.value = caught
      }
      return null
    } finally {
      if (requestId === stateRequestId) {
        loadingState.value = false
      }
    }
  }

  async function loadTabs() {
    if (!league.value) return []
    const targetLeague = league.value
    const requestId = ++tabsRequestId
    loadingTabs.value = true
    error.value = null
    try {
      const data = unwrap(await electronApi.stashValuation.listTabs({ league: targetLeague }))
      if (requestId !== tabsRequestId || league.value !== targetLeague) return tabs.value
      tabs.value = Array.isArray(data.tabs) ? data.tabs : []
      if (data.preferences) applyPreferences(data.preferences)
      return tabs.value
    } catch (caught) {
      if (requestId === tabsRequestId && league.value === targetLeague) {
        error.value = caught
      }
      throw caught
    } finally {
      if (requestId === tabsRequestId) {
        loadingTabs.value = false
      }
    }
  }

  function enqueuePreferencePatch(patch) {
    const targetLeague = league.value
    if (!targetLeague) return Promise.resolve(null)
    const commit = async () => {
      if (league.value !== targetLeague) return null
      try {
        const saved = unwrap(await electronApi.stashValuation.savePreferences({
          league: targetLeague,
          patch
        }))
        if (league.value === targetLeague) {
          applyPreferences(saved)
        }
        return saved
      } catch (caught) {
        if (league.value === targetLeague) {
          error.value = caught
        }
        return null
      }
    }
    preferenceCommitQueue = preferenceCommitQueue.then(commit, commit)
    return preferenceCommitQueue
  }

  async function updateSelectedTabs(ids) {
    const normalized = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))]
    preferences.value = { ...preferences.value, selectedTabIds: normalized }
    return enqueuePreferencePatch({ selectedTabIds: normalized })
  }

  async function selectRecommendedTabs() {
    await updateSelectedTabs(recommendDefaultTabIds(tabs.value))
  }

  async function selectAllSupportedTabs() {
    const ids = tabs.value.filter((tab) => tab.supported && !tab.removeOnly).map((tab) => String(tab.id))
    await updateSelectedTabs(ids)
  }

  async function clearSelectedTabs() {
    await updateSelectedTabs([])
  }

  async function updatePreference(patch) {
    preferences.value = { ...preferences.value, ...patch }
    return enqueuePreferencePatch(patch)
  }

  async function scan({ forceRefreshPrices = false, snapshotLabel = '' } = {}) {
    if (!league.value) return null
    const targetLeague = league.value
    const requestId = ++scanRequestId
    scanning.value = true
    error.value = null
    progress.value = { phase: 'prices', current: 0, total: 1, detail: '准备拉取行情与仓库数据' }
    try {
      const data = unwrap(await electronApi.stashValuation.scan({
        league: targetLeague,
        selectedTabIds: preferences.value.selectedTabIds,
        forceRefreshPrices,
        saveSnapshot: preferences.value.autoSaveSnapshot !== false,
        snapshotLabel
      }))
      if (requestId !== scanRequestId || league.value !== targetLeague) return null
      tabs.value = Array.isArray(data.tabs) ? data.tabs : tabs.value
      applyPreferences(data.preferences)
      latestSnapshot.value = data.latestSnapshot || null
      snapshots.value = Array.isArray(data.snapshots) ? data.snapshots : []
      priceStatus.value = data.priceStatus || null
      if (latestSnapshot.value?.id) {
        snapshotDetailCache.value = {
          ...snapshotDetailCache.value,
          [latestSnapshot.value.id]: latestSnapshot.value
        }
      }
      syncDefaultComparisonIds()
      return data
    } catch (caught) {
      if (requestId === scanRequestId && league.value === targetLeague && caught?.code !== 'SCAN_CANCELLED') {
        error.value = caught
      }
      throw caught
    } finally {
      if (requestId === scanRequestId) {
        scanning.value = false
      }
    }
  }

  async function cancelScan() {
    try {
      await electronApi.stashValuation.cancelScan()
    } finally {
      scanning.value = false
    }
  }

  async function refreshPrices() {
    if (!league.value) return null
    const targetLeague = league.value
    const requestId = ++refreshPricesRequestId
    refreshingPrices.value = true
    error.value = null
    try {
      const data = unwrap(await electronApi.stashValuation.refreshPrices({
        league: targetLeague,
        force: true
      }))
      if (requestId !== refreshPricesRequestId || league.value !== targetLeague) return null
      priceStatus.value = data.priceStatus || priceStatus.value
      if (data.latestSnapshot) {
        latestSnapshot.value = data.latestSnapshot
        snapshotDetailCache.value = {
          ...snapshotDetailCache.value,
          [data.latestSnapshot.id]: data.latestSnapshot
        }
      }
      if (Array.isArray(data.snapshots)) {
        snapshots.value = data.snapshots
        syncDefaultComparisonIds()
      }
      return data
    } catch (caught) {
      if (requestId === refreshPricesRequestId && league.value === targetLeague) {
        error.value = caught
      }
      throw caught
    } finally {
      if (requestId === refreshPricesRequestId) {
        refreshingPrices.value = false
      }
    }
  }

  async function setOverride(valuationKey, chaosValue) {
    if (!league.value) return
    const saved = unwrap(await electronApi.stashValuation.setOverride({
      league: league.value,
      valuationKey,
      chaosValue
    }))
    applyPreferences(saved)
  }

  async function removeOverride(valuationKey) {
    if (!league.value) return
    const saved = unwrap(await electronApi.stashValuation.removeOverride({
      league: league.value,
      valuationKey
    }))
    applyPreferences(saved)
  }

  async function setExcluded(valuationKey, excluded) {
    if (!league.value) return
    const saved = unwrap(await electronApi.stashValuation.setExcluded({
      league: league.value,
      valuationKey,
      excluded
    }))
    applyPreferences(saved)
  }

  async function fetchSnapshotDetail(snapshotId) {
    const id = String(snapshotId || '').trim()
    if (!id || !league.value) return null
    if (snapshotDetailCache.value[id]) return snapshotDetailCache.value[id]
    const snap = unwrap(await electronApi.stashValuation.getSnapshot({
      league: league.value,
      snapshotId: id
    }))
    if (snap) {
      snapshotDetailCache.value = { ...snapshotDetailCache.value, [id]: snap }
    }
    return snap
  }

  async function ensureComparisonSnapshots() {
    if (!compareBaseId.value || !compareTargetId.value) return null
    loadingCompare.value = true
    try {
      await Promise.all([
        fetchSnapshotDetail(compareBaseId.value),
        fetchSnapshotDetail(compareTargetId.value)
      ])
      return comparisonDiff.value
    } finally {
      loadingCompare.value = false
    }
  }

  async function deleteSnapshot(snapshotId) {
    if (!league.value) return
    const data = unwrap(await electronApi.stashValuation.deleteSnapshot({
      league: league.value,
      snapshotId
    }))
    snapshots.value = Array.isArray(data.snapshots) ? data.snapshots : []
    const nextCache = { ...snapshotDetailCache.value }
    delete nextCache[snapshotId]
    snapshotDetailCache.value = nextCache
    if (latestSnapshot.value?.id === snapshotId) {
      latestSnapshot.value = snapshots.value[0]
        ? await fetchSnapshotDetail(snapshots.value[0].id)
        : null
    }
    syncDefaultComparisonIds()
  }

  async function renameSnapshot(snapshotId, label) {
    if (!league.value) return
    const data = unwrap(await electronApi.stashValuation.renameSnapshot({
      league: league.value,
      snapshotId,
      label
    }))
    snapshots.value = Array.isArray(data.snapshots) ? data.snapshots : snapshots.value
    if (snapshotDetailCache.value[snapshotId] && data.snapshot) {
      snapshotDetailCache.value = {
        ...snapshotDetailCache.value,
        [snapshotId]: data.snapshot
      }
    }
    if (latestSnapshot.value?.id === snapshotId && data.snapshot) {
      latestSnapshot.value = data.snapshot
    }
  }

  function jumpToCategoryFilter(categoryId) {
    selectedCategories.value = categoryId ? [categoryId] : []
    filterTabIds.value = []
    activeView.value = 'items'
  }

  function jumpToTabFilter(tabId) {
    filterTabIds.value = tabId ? [String(tabId)] : []
    selectedCategories.value = []
    activeView.value = 'items'
  }

  function resetFilters() {
    search.value = ''
    selectedCategories.value = []
    filterTabIds.value = []
    confidenceFilter.value = 'all'
  }

  function focusPendingBases() {
    search.value = ''
    selectedCategories.value = []
    filterTabIds.value = []
    confidenceFilter.value = 'pendingBase'
    activeView.value = 'items'
  }

  function togglePendingBasesFilter() {
    if (activeView.value === 'items' && confidenceFilter.value === 'pendingBase') {
      confidenceFilter.value = 'all'
    } else {
      focusPendingBases()
    }
  }

  async function queryItemMarketPrice(valuationKey) {
    const key = String(valuationKey || '').trim()
    if (!league.value || !key || liveQueryingKeys.value[key]) return null
    const targetLeague = league.value
    liveQueryingKeys.value = { ...liveQueryingKeys.value, [key]: true }
    try {
      const data = unwrap(await electronApi.stashValuation.queryItemMarketPrice({
        league: targetLeague,
        valuationKey: key
      }))
      if (league.value !== targetLeague) return null
      if (data?.preferences) {
        applyPreferences(data.preferences)
      }
      return data
    } finally {
      const next = { ...liveQueryingKeys.value }
      delete next[key]
      liveQueryingKeys.value = next
    }
  }

  async function fetchSellComparison({ force = false, minTotalChaos = null } = {}) {
    if (!isInternational.value || !league.value) return null
    const targetLeague = league.value
    const requestId = ++sellCompareRequestId
    comparingSell.value = true
    error.value = null
    sellCompareWarnings.value = []
    compareProgress.value = { phase: 'sell-comparison', current: 0, total: Math.max(1, sellComparisonEligibleCount.value), detail: '准备拉取 C/D 双交易对报价' }
    try {
      const effectiveMin = minTotalChaos !== null && minTotalChaos !== undefined
        ? Number(minTotalChaos)
        : Number(preferences.value.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos)
      const data = unwrap(await electronApi.stashValuation.fetchSellComparison({
        league: targetLeague,
        minTotalChaos: effectiveMin,
        force: Boolean(force)
      }))
      if (requestId !== sellCompareRequestId || league.value !== targetLeague) return null
      if (data?.pairQuotes && typeof data.pairQuotes === 'object') {
        pairQuotes.value = { ...pairQuotes.value, ...data.pairQuotes }
      }
      sellCompareWarnings.value = Array.isArray(data?.warnings) ? data.warnings : []
      return data
    } catch (caught) {
      if (requestId === sellCompareRequestId && league.value === targetLeague && caught?.code !== 'SCAN_CANCELLED') {
        error.value = caught
      }
      throw caught
    } finally {
      if (requestId === sellCompareRequestId) {
        comparingSell.value = false
      }
    }
  }

  async function fetchSingleItemSellComparison(valuationKey, { force = true } = {}) {
    const key = String(valuationKey || '').trim()
    if (!isInternational.value || !league.value || !key) return null
    const targetLeague = league.value
    singleFetchingKeys.value = { ...singleFetchingKeys.value, [key]: true }
    try {
      const data = unwrap(await electronApi.stashValuation.fetchSellComparison({
        league: targetLeague,
        valuationKeys: [key],
        force: Boolean(force)
      }))
      if (league.value !== targetLeague) return null
      if (data?.pairQuotes && typeof data.pairQuotes === 'object') {
        pairQuotes.value = { ...pairQuotes.value, ...data.pairQuotes }
      }
      return data
    } finally {
      const next = { ...singleFetchingKeys.value }
      delete next[key]
      singleFetchingKeys.value = next
    }
  }

  async function cancelSellComparison() {
    try {
      await electronApi.stashValuation.cancelSellComparison()
    } finally {
      comparingSell.value = false
    }
  }

  function toggleSellSelection(valuationKey) {
    const key = String(valuationKey || '')
    if (!key) return
    const set = new Set(selectedSellKeys.value)
    if (set.has(key)) set.delete(key)
    else set.add(key)
    selectedSellKeys.value = [...set]
  }

  function setSellSelection(keys = []) {
    selectedSellKeys.value = [...new Set((Array.isArray(keys) ? keys : []).map(String).filter(Boolean))]
  }

  function selectAllActionableSellItems() {
    if (sellComparisonMode.value === 'cn_orderbook') {
      selectedSellKeys.value = []
      return
    }
    selectedSellKeys.value = sellComparisonAllRows.value
      .filter((row) => row.status === 'sell_divine' || row.status === 'sell_chaos')
      .map((row) => row.valuationKey)
  }

  function clearSellSelection() {
    selectedSellKeys.value = []
  }

  function updateSellCompareMinTotalChaos(value) {
    const num = Math.max(0, Number(value) || 0)
    return updatePreference({ sellCompareMinTotalChaos: num })
  }

  function updateSellCompareCustomRate(rate) {
    if (rate === null || rate === '' || rate === undefined) {
      return updatePreference({ sellCompareCustomRate: null })
    }
    const num = Number(rate)
    if (!Number.isFinite(num) || num <= 0) return Promise.resolve(null)
    return updatePreference({ sellCompareCustomRate: Number(num.toFixed(2)) })
  }

  function resetSellCompareCustomRate() {
    return updatePreference({ sellCompareCustomRate: null })
  }

  return {
    isInternational,
    supportsSellComparison,
    sellComparisonMode,
    isCnIsolatedCurrencyLeague,
    hasAnyChange7dData,
    serverLabel,
    priceSourceLabel,
    auth,
    league,
    leagues,
    initialized,
    tabs,
    preferences,
    latestSnapshot,
    snapshots,
    priceStatus,
    pairQuotes,
    loadingState,
    loadingTabs,
    refreshingPrices,
    scanning,
    comparingSell,
    progress,
    compareProgress,
    singleFetchingKeys,
    liveQueryingKeys,
    sellCompareWarnings,
    error,
    activeView,
    search,
    selectedCategories,
    filterTabIds,
    confidenceFilter,
    sortBy,
    sortOrder,
    sellCompareSearch,
    sellCompareStatusFilter,
    sellCompareSortBy,
    sellCompareSortOrder,
    selectedSellKeys,
    compareBaseId,
    compareTargetId,
    loadingCompare,
    effectiveChaosPerDivine,
    effectiveSellChaosPerDivine,
    summary,
    filteredItems,
    pendingBaseItems,
    pendingBaseCount,
    pendingBaseStackCount,
    categoryBreakdown,
    tabBreakdown,
    latestDeltaVsPrevious,
    comparisonDiff,
    sellComparisonByKey,
    sellComparisonEligibleCount,
    sellComparisonAllRows,
    sellComparisonRows,
    sellComparisonSummary,
    init,
    dispose,
    loadState,
    loadTabs,
    updateSelectedTabs,
    selectRecommendedTabs,
    selectAllSupportedTabs,
    clearSelectedTabs,
    updatePreference,
    scan,
    cancelScan,
    refreshPrices,
    setOverride,
    removeOverride,
    setExcluded,
    fetchSnapshotDetail,
    ensureComparisonSnapshots,
    deleteSnapshot,
    renameSnapshot,
    jumpToCategoryFilter,
    jumpToTabFilter,
    resetFilters,
    focusPendingBases,
    togglePendingBasesFilter,
    fetchSellComparison,
    fetchSingleItemSellComparison,
    queryItemMarketPrice,
    cancelSellComparison,
    toggleSellSelection,
    setSellSelection,
    selectAllActionableSellItems,
    clearSellSelection,
    updateSellCompareMinTotalChaos,
    updateSellCompareCustomRate,
    resetSellCompareCustomRate
  }
})
