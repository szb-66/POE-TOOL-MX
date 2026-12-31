export function formatChaosValue(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return '--'
  if (num >= 1000) return `${Math.round(num).toLocaleString()} C`
  if (num >= 100) return `${Math.round(num)} C`
  if (num >= 10) return `${Number(num.toFixed(1))} C`
  return `${Number(num.toFixed(2))} C`
}

export function formatDivineValue(chaos, chaosPerDivine) {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(rate) || rate <= 0) return ''
  const div = c / rate
  if (div >= 100) return `${Math.round(div)} D`
  if (div >= 10) return `${Number(div.toFixed(1))} D`
  return `${Number(div.toFixed(2))} D`
}

export function formatPrimaryPrice(chaos, chaosPerDivine, unit = 'auto') {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0) return '--'
  if (unit === 'divine' && rate > 0) return formatDivineValue(c, rate)
  if (unit === 'chaos') return formatChaosValue(c)
  if (rate > 0 && c >= rate * 0.9) return formatDivineValue(c, rate)
  return formatChaosValue(c)
}

export function formatSecondaryPrice(chaos, chaosPerDivine, unit = 'auto') {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(rate) || rate <= 0) return ''
  if (unit === 'divine') return formatChaosValue(c)
  if (unit === 'chaos') return formatDivineValue(c, rate)
  if (c >= rate * 0.9) return formatChaosValue(c)
  return formatDivineValue(c, rate)
}

export function formatSignedPriceDiff(diffChaos, chaosPerDivine, unit = 'auto') {
  const num = Number(diffChaos)
  if (!Number.isFinite(num)) return '--'
  if (num === 0) return '0 C'
  const formatted = formatPrimaryPrice(Math.abs(num), chaosPerDivine, unit)
  if (formatted === '--') return '--'
  return `${num > 0 ? '+' : '-'}${formatted}`
}

export function buildMarketRateSignature(marketData) {
  if (!marketData || typeof marketData !== 'object') return ''
  const rates = marketData.currencyRates || {}
  const div = Number(rates.chaosPerDivine || marketData.chaosPerDivine) || 0
  const alt = Number(rates.alterationChaos) || 0
  const aug = Number(rates.augmentationChaos) || 0
  if (!(div > 0 || alt > 0 || aug > 0)) return ''
  return `${div.toFixed(4)}|${alt.toFixed(4)}|${aug.toFixed(4)}`
}

export function resolveValuableBasesChaosPerDivine({
  isInternational = false,
  marketChaosPerDivine = 0,
  altChaosPerDivine = 0,
  scope = 'alt'
} = {}) {
  const marketRate = Number(marketChaosPerDivine) || 0
  const altRate = Number(altChaosPerDivine) || 0
  if (scope === 'market') {
    if (marketRate > 0) return marketRate
    return isInternational && altRate > 0 ? altRate : 0
  }
  // Tab 2 (alt combos) & local server trade quotes:
  // In CN mode, NEVER fall back to or be overwritten by international poe.ninja Tab 1 rate.
  if (!isInternational) {
    return altRate > 0 ? altRate : 0
  }
  return altRate > 0 ? altRate : (marketRate > 0 ? marketRate : 0)
}

export function resolveCnBaseChaosPerDivine({
  isInternational = false,
  marketCnChaosPerDivine = 0,
  altChaosPerDivine = 0,
  altPriceSource = ''
} = {}) {
  if (isInternational) return 0
  const marketCnRate = Number(marketCnChaosPerDivine)
  if (Number.isFinite(marketCnRate) && marketCnRate > 0) {
    return marketCnRate
  }
  const source = String(altPriceSource || '').trim()
  if (!source || source === 'fallback') {
    return 0
  }
  const altRate = Number(altChaosPerDivine)
  return Number.isFinite(altRate) && altRate > 0 ? altRate : 0
}

const CN_ALT_COMBO_PRICE_SOURCES = new Set(['cn-currency', 'cn-price-db', 'crafting-override'])

export function shouldRefreshAltCombosAfterMarket(currentCurrencyPrices, marketData, { isInternational = true } = {}) {
  if (!isInternational) return false
  if (!marketData || typeof marketData !== 'object') return false
  if (CN_ALT_COMBO_PRICE_SOURCES.has(String(currentCurrencyPrices?.source || ''))) return false
  const rates = marketData.currencyRates || {}
  const nextDiv = Number(rates.chaosPerDivine || marketData.chaosPerDivine) || 0
  const nextAlt = Number(rates.alterationChaos) || 0
  const nextAug = Number(rates.augmentationChaos) || 0
  if (!(nextDiv > 0 || nextAlt > 0 || nextAug > 0)) return false
  if (currentCurrencyPrices?.source !== 'poe.ninja') return true
  const curDiv = Number(currentCurrencyPrices?.chaosPerDivine) || 0
  const curAlt = Number(currentCurrencyPrices?.alterationChaos) || 0
  const curAug = Number(currentCurrencyPrices?.augmentationChaos) || 0
  return (
    (nextDiv > 0 && Math.abs(nextDiv - curDiv) > 1e-6) ||
    (nextAlt > 0 && Math.abs(nextAlt - curAlt) > 1e-6) ||
    (nextAug > 0 && Math.abs(nextAug - curAug) > 1e-6)
  )
}

export function formatProbabilityPercent(prob) {
  const num = Number(prob)
  if (!Number.isFinite(num) || num <= 0) return '--'
  const pct = num * 100
  if (pct >= 1) return `${pct.toFixed(2)}%`
  if (pct >= 0.1) return `${pct.toFixed(3)}%`
  return `${pct.toFixed(4)}%`
}

export function formatChange7d(change) {
  const num = Number(change)
  if (change === null || change === undefined || !Number.isFinite(num)) return '--'
  const prefix = num > 0 ? '+' : ''
  return `${prefix}${num.toFixed(1)}%`
}

export function resolveMarketQuoteChaos(marketQuote, chaosPerDivine = 0) {
  if (!marketQuote || typeof marketQuote !== 'object') return null
  if (marketQuote.sampleCount !== undefined && !(Number(marketQuote.sampleCount) > 0)) {
    return null
  }
  const medianChaos = Number(marketQuote.medianChaos)
  if (Number.isFinite(medianChaos) && medianChaos > 0) return medianChaos

  const rate = Number(chaosPerDivine)
  const medianDivine = Number(marketQuote.medianDivine)
  if (Number.isFinite(medianDivine) && medianDivine > 0 && Number.isFinite(rate) && rate > 0) {
    return Number((medianDivine * rate).toFixed(2))
  }

  const dominantMedian = Number(marketQuote.dominantMedian)
  const dominantCurrency = String(marketQuote.dominantCurrency || '').trim().toLowerCase()
  if (Number.isFinite(dominantMedian) && dominantMedian > 0) {
    if (dominantCurrency === 'chaos') return dominantMedian
    if (dominantCurrency === 'divine' && Number.isFinite(rate) && rate > 0) {
      return Number((dominantMedian * rate).toFixed(2))
    }
  }
  return null
}

export function computeEstimatedMargin(marketQuote, estimate, chaosPerDivine = 0) {
  const sellChaos = resolveMarketQuoteChaos(marketQuote, chaosPerDivine)
  const costChaos = Number(estimate?.estimatedChaos)
  if (sellChaos === null || !Number.isFinite(costChaos) || costChaos <= 0) {
    return null
  }
  const diffChaos = Number((sellChaos - costChaos).toFixed(1))
  const roiPct = Number(((diffChaos / costChaos) * 100).toFixed(1))
  const diffDivine = chaosPerDivine > 0 ? Number((diffChaos / chaosPerDivine).toFixed(2)) : null
  return {
    diffChaos,
    diffDivine,
    roiPct,
    profitable: diffChaos > 0
  }
}

export function resolveAltComboSortValue(combo, prop, { quotes = {}, chaosPerDivine = 0 } = {}) {
  if (!combo || typeof combo !== 'object') return null
  if (prop === 'estimatedCost') {
    const cost = Number(combo.estimate?.estimatedChaos)
    return Number.isFinite(cost) && cost > 0 ? cost : null
  }
  const quote = quotes?.[combo.id]
  if (prop === 'marketPrice') {
    return resolveMarketQuoteChaos(quote, chaosPerDivine)
  }
  if (prop === 'estimatedMargin') {
    const margin = computeEstimatedMargin(quote, combo.estimate, chaosPerDivine)
    return margin && Number.isFinite(margin.diffChaos) ? margin.diffChaos : null
  }
  return null
}

export function sortAltComboRows(combos = [], { sortProp = '', sortOrder = '', quotes = {}, chaosPerDivine = 0 } = {}) {
  const list = Array.isArray(combos) ? [...combos] : []
  if (!sortProp || (sortOrder !== 'ascending' && sortOrder !== 'descending')) {
    return list
  }
  const decorated = list.map((item, index) => ({
    item,
    index,
    value: resolveAltComboSortValue(item, sortProp, { quotes, chaosPerDivine })
  }))
  decorated.sort((a, b) => {
    const aNull = a.value === null
    const bNull = b.value === null
    if (aNull && bNull) return a.index - b.index
    if (aNull) return 1
    if (bNull) return -1
    const diff = sortOrder === 'ascending' ? a.value - b.value : b.value - a.value
    return diff !== 0 ? diff : a.index - b.index
  })
  return decorated.map((entry) => entry.item)
}

export function resolveBaseRowEffectivePrice(row, {
  isInternational = false,
  localQuote = null,
  cnChaosPerDivine = 0,
  marketChaosPerDivine = 0
} = {}) {
  const ninjaChaos = Number(row?.chaosValue)
  const validNinjaChaos = Number.isFinite(ninjaChaos) && ninjaChaos > 0 ? ninjaChaos : 0
  const marketRate = Number(marketChaosPerDivine) > 0 ? Number(marketChaosPerDivine) : 0
  const cnRate = Number(cnChaosPerDivine) > 0 ? Number(cnChaosPerDivine) : 0

  // 国际服模式保持原有 poe.ninja 参考价行为不变
  if (isInternational) {
    return {
      chaosValue: validNinjaChaos,
      rateChaosPerDivine: marketRate,
      source: validNinjaChaos > 0 ? 'ninja' : 'none',
      sourceLabel: validNinjaChaos > 0 ? '国际服参考' : '',
      hasCnRealPrice: false,
      ninjaChaosValue: validNinjaChaos,
      sellerCount: null,
      reporterCount: null,
      totalListings: Number(row?.listingCount) || 0,
      updatedAt: '',
      confidence: ''
    }
  }

  // 国服模式优先级 1：用户本次本服核价结果
  const localChaos = resolveMarketQuoteChaos(localQuote, cnRate)
  if (localChaos !== null && localChaos > 0) {
    return {
      chaosValue: localChaos,
      rateChaosPerDivine: cnRate,
      source: 'local',
      sourceLabel: '本服实价',
      hasCnRealPrice: true,
      ninjaChaosValue: validNinjaChaos,
      sellerCount: Number(localQuote?.sampleCount) || null,
      reporterCount: null,
      totalListings: Number(localQuote?.totalListings) || 0,
      updatedAt: String(localQuote?.checkedAt || ''),
      confidence: 'local_verified'
    }
  }

  // 国服模式优先级 2：国服价格库 crowdsourcedQuote
  const crowd = row?.crowdsourcedQuote
  const crowdChaos = Number(crowd?.chaosValue)
  if (Number.isFinite(crowdChaos) && crowdChaos > 0) {
    const confidence = String(crowd?.confidence || 'crowdsourced').trim() || 'crowdsourced'
    return {
      chaosValue: crowdChaos,
      rateChaosPerDivine: cnRate,
      source: 'crowdsourced',
      sourceLabel: confidence === 'local_verified' ? '本服实价' : '国服众包',
      hasCnRealPrice: true,
      ninjaChaosValue: validNinjaChaos,
      sellerCount: crowd?.sellerCount ?? null,
      reporterCount: crowd?.reporterCount ?? null,
      totalListings: crowd?.sellerCount ?? 0,
      updatedAt: String(crowd?.updatedAt || ''),
      confidence
    }
  }

  // 国服模式优先级 3：poe.ninja 国际服参考价兜底
  if (validNinjaChaos > 0) {
    return {
      chaosValue: validNinjaChaos,
      rateChaosPerDivine: marketRate,
      source: 'ninja',
      sourceLabel: '国际服参考',
      hasCnRealPrice: false,
      ninjaChaosValue: validNinjaChaos,
      sellerCount: null,
      reporterCount: null,
      totalListings: Number(row?.listingCount) || 0,
      updatedAt: '',
      confidence: ''
    }
  }

  return {
    chaosValue: 0,
    rateChaosPerDivine: 0,
    source: 'none',
    sourceLabel: '',
    hasCnRealPrice: false,
    ninjaChaosValue: 0,
    sellerCount: null,
    reporterCount: null,
    totalListings: 0,
    updatedAt: '',
    confidence: ''
  }
}

export function countBaseRowsWithCnRealPrice(items = [], { baseQuotes = {}, cnChaosPerDivine = 0 } = {}) {
  let count = 0
  for (const item of Array.isArray(items) ? items : []) {
    const eff = resolveBaseRowEffectivePrice(item, {
      isInternational: false,
      localQuote: baseQuotes?.[item?.id],
      cnChaosPerDivine
    })
    if (eff.hasCnRealPrice) count += 1
  }
  return count
}

export function buildBaseMarketNoticeText({
  isInternational = false,
  cnRealPriceCount = 0,
  totalCount = 0,
  cnLeague = ''
} = {}) {
  if (isInternational) {
    return 'poe.ninja 提供国际服参考价，实际售价请用「本服核价」查询。'
  }
  const hitCount = Math.max(0, Math.trunc(Number(cnRealPriceCount) || 0))
  const total = Math.max(0, Math.trunc(Number(totalCount) || 0))
  const leagueTag = String(cnLeague || '').trim()
  if (hitCount > 0) {
    return `国服优先展示国服价格库实价（${leagueTag ? `${leagueTag} ` : ''}已命中 ${hitCount} 条），其余以国际服参考价兜底，可点「本服核价」查实价。`
  }
  if (total > 0) {
    return '当前暂未命中该赛季国服底材实价，暂以国际服参考价兜底，可点「本服核价」查实价。'
  }
  return '国服优先展示国服价格库实价，其余以国际服参考价兜底，可点「本服核价」查实价。'
}

export function filterBaseMarketItems(items = [], filters = {}, options = {}) {
  const minItemLevel = Number(filters.minItemLevel) || 0
  const category = String(filters.category || 'all')
  const influenceMode = String(filters.influenceMode || 'all')
  const minChaos = Number(filters.minChaos) || 0
  const hideLowConfidence = filters.hideLowConfidence !== false
  const isInternational = Boolean(options?.isInternational)
  const cnRealPriceOnly = !isInternational && Boolean(filters.cnRealPriceOnly)
  const baseQuotes = options?.baseQuotes && typeof options.baseQuotes === 'object' ? options.baseQuotes : {}
  const cnChaosPerDivine = Number(options?.cnChaosPerDivine) || 0
  const marketChaosPerDivine = Number(options?.marketChaosPerDivine) || 0
  const query = String(filters.query || '').trim().toLowerCase()
  const sortBy = String(filters.sortBy || 'chaosDesc')

  const decorated = []
  for (const item of Array.isArray(items) ? items : []) {
    const eff = resolveBaseRowEffectivePrice(item, {
      isInternational,
      localQuote: baseQuotes[item?.id],
      cnChaosPerDivine,
      marketChaosPerDivine
    })

    if (cnRealPriceOnly && !eff.hasCnRealPrice) continue

    // 国服模式下，命中国服实价或国服独有的底材不受 poe.ninja「国际服挂单 < 5」低样本过滤误杀
    const bypassLowConfidence = !isInternational && (eff.hasCnRealPrice || Boolean(item?.cnOnly))
    if (hideLowConfidence && item.lowConfidence && !bypassLowConfidence) continue

    if (minItemLevel > 0 && (Number(item.itemLevel) || 0) < minItemLevel) continue
    if (category && category !== 'all' && item.category !== category) continue
    if (minChaos > 0 && eff.chaosValue < minChaos) continue

    const influences = Array.isArray(item.influences) ? item.influences : []
    if (influenceMode === 'none') {
      if (influences.length > 0) continue
    } else if (influenceMode === 'any') {
      if (influences.length === 0) continue
    } else if (influenceMode && influenceMode !== 'all') {
      if (!influences.includes(influenceMode)) continue
    }

    if (query) {
      const hay = item.searchText || `${item.displayNameCn || ''} ${item.displayNameEn || ''}`.toLowerCase()
      const tokens = query.split(/\s+/).filter(Boolean)
      if (!tokens.every((token) => hay.includes(token))) continue
    }

    decorated.push({ item, effectiveChaosValue: eff.chaosValue, sampleMetric: eff.hasCnRealPrice ? (eff.sellerCount || eff.totalListings || 0) : (item.listingCount || 0) })
  }

  decorated.sort((a, b) => {
    if (sortBy === 'chaosAsc') return a.effectiveChaosValue - b.effectiveChaosValue
    if (sortBy === 'ilvlDesc') return (b.item.itemLevel || 0) - (a.item.itemLevel || 0) || b.effectiveChaosValue - a.effectiveChaosValue
    if (sortBy === 'changeDesc') return (b.item.change7d ?? -999999) - (a.item.change7d ?? -999999) || b.effectiveChaosValue - a.effectiveChaosValue
    if (sortBy === 'listingDesc') return (b.item.listingCount || 0) - (a.item.listingCount || 0) || b.effectiveChaosValue - a.effectiveChaosValue
    return b.effectiveChaosValue - a.effectiveChaosValue || b.sampleMetric - a.sampleMetric
  })

  return decorated.map((entry) => entry.item)
}

export function formatValuableBasesError(error, fallback = '操作失败，请稍后重试') {
  const raw = typeof error === 'string'
    ? error
    : String(error?.message || error?.error?.message || '').trim()
  if (!raw) return fallback
  if (/No handler registered for ['"]?(?:valuable-bases|boss-profit|beast-market):/i.test(raw)) {
    return '桌面端主进程尚未加载「行情收益」服务（可能为热更新后未重启主进程），请完全重启客户端后重试'
  }
  return raw
}

export function classifyMarketQuoteError(error, fallback = '核价失败') {
  const code = String(error?.code || error?.error?.code || '').trim().toUpperCase()
  const message = formatValuableBasesError(error, fallback)
  if (code === 'SESSION_EXPIRED' || /登录|会话已失效|POESESSID/i.test(message)) {
    return {
      code: code || 'SESSION_EXPIRED',
      kind: 'auth',
      badge: '需登录',
      message,
      needsLogin: true
    }
  }
  if (code === 'RATE_LIMITED' || /频率|限流|429/i.test(message)) {
    return {
      code: code || 'RATE_LIMITED',
      kind: 'rate-limit',
      badge: '请求限流',
      message,
      needsLogin: false
    }
  }
  if (code === 'NETWORK_ERROR' || /超时|无法连接|网络/i.test(message)) {
    return {
      code: code || 'NETWORK_ERROR',
      kind: 'network',
      badge: '网络异常',
      message,
      needsLogin: false
    }
  }
  return {
    code: code || 'CHECK_FAILED',
    kind: 'error',
    badge: '查询失败',
    message,
    needsLogin: false
  }
}

export function resolveMarketEmptyState({
  loading = false,
  error = '',
  hasLoaded = false,
  totalItems = 0,
  filteredItems = 0,
  league = '',
  cnRealPriceOnly = false
} = {}) {
  const errorText = String(error || '').trim()
  if (errorText) {
    return {
      kind: 'error',
      title: 'poe.ninja 行情拉取失败',
      description: errorText,
      showRetry: true,
      showResetFilters: false
    }
  }
  if (loading || !hasLoaded) {
    return {
      kind: 'loading',
      title: '正在加载 poe.ninja 高价底材行情…',
      description: '',
      showRetry: false,
      showResetFilters: false
    }
  }
  if (Number(totalItems) <= 0) {
    return {
      kind: 'no-data',
      title: league ? `poe.ninja「${league}」赛季暂未返回底材行情数据` : 'poe.ninja 暂未返回底材行情数据',
      description: '可能是当前赛季暂无报价、接口限流或网络异常，请切换赛季或点击重试',
      showRetry: true,
      showResetFilters: false
    }
  }
  if (Number(filteredItems) <= 0) {
    return {
      kind: 'filtered-empty',
      title: cnRealPriceOnly ? '当前筛选条件下暂无国服实价底材' : '当前筛选条件下暂无匹配底材',
      description: cnRealPriceOnly
        ? `当前共加载 ${totalItems} 条底材，可关闭「仅看国服实价」或放宽物等、最低价格筛选`
        : `当前赛季已加载 ${totalItems} 条行情，可放宽物等、最低参考价或取消低样本过滤`,
      showRetry: false,
      showResetFilters: true
    }
  }
  return {
    kind: 'ready',
    title: '',
    description: '',
    showRetry: false,
    showResetFilters: false
  }
}

export const MIN_MANUAL_REFRESH_LOADING_MS = 320

export async function ensureMinLoadingDuration(startedAt, minMs = MIN_MANUAL_REFRESH_LOADING_MS) {
  const target = Number(minMs) || 0
  if (!(target > 0)) return
  const elapsed = Date.now() - Number(startedAt || 0)
  const remaining = target - elapsed
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining))
  }
}

export function formatMarketRefreshButtonLabel({
  loading = false,
  cooldown = 0,
  idleLabel = '刷新行情',
  loadingLabel = '刷新中...',
  cooldownPrefix = '冷却'
} = {}) {
  if (loading) return loadingLabel
  const sec = Math.max(0, Math.trunc(Number(cooldown) || 0))
  if (sec > 0) return `${cooldownPrefix} (${sec}s)`
  return idleLabel
}

export function formatMarketCacheBadge({
  updatedAt = '',
  fromCache = false,
  stale = false
} = {}) {
  if (!updatedAt) return ''
  if (stale) return '离线回退缓存'
  if (fromCache) return '缓存'
  return '最新'
}

export function buildMarketRefreshFeedback(payload = {}, {
  ok = true,
  hasCachedData = true,
  sourceLabel = '',
  timeText = '',
  errorMessage = '',
  fallbackCooldownSec = 30
} = {}) {
  const rawSource = String(sourceLabel || '').trim()
  const source = rawSource
    ? `${/^[A-Za-z0-9]/.test(rawSource) ? ' ' : ''}${rawSource}${/[A-Za-z0-9]$/.test(rawSource) ? ' ' : ''}`
    : ''
  const timeSuffix = timeText ? `（${timeText}）` : ''
  const data = payload && typeof payload === 'object' ? payload : {}
  const reason = String(errorMessage || data.refreshError || data.warnings?.[0] || '').trim() || '网络异常'

  // 1. 彻底失败（无可用快照或 IPC 异常）：不锁 30s 冷却，允许立即重试
  if (!ok || (data.refreshFailed && !hasCachedData)) {
    return {
      kind: 'error',
      type: 'warning',
      message: `刷新行情失败（${reason}），请稍后重试`,
      cooldownSeconds: 0
    }
  }

  // 2. 刷新失败但回退上次缓存：提示原因并沿用缓存，不锁 30s 冷却
  if (data.refreshFailed || data.stale) {
    return {
      kind: 'fallback-cache',
      type: 'warning',
      message: `刷新行情失败（${reason}），已沿用上次缓存`,
      cooldownSeconds: 0
    }
  }

  // 3. 隔离赛季（永久区/专家/无情）不套用挑战赛季通货快照
  if (data.isolated) {
    return {
      kind: 'isolated',
      type: 'info',
      message: '当前赛季不套用挑战赛季通货快照，请使用本服核价获取实价',
      cooldownSeconds: 0
    }
  }

  // 4. 云端暂无匹配本赛季快照
  if (data.snapshotAvailable === false) {
    return {
      kind: 'unavailable',
      type: 'warning',
      message: String(data.warnings?.[0] || '当前赛季暂无可用云端行情快照'),
      cooldownSeconds: 0
    }
  }

  // 5. 命中后端 30s 强制刷新保护冷却：按剩余秒数冷却，而非重置为 30s
  const remainingSec = Math.max(0, Math.trunc(Number(data.cooldownRemainingSec) || 0))
  if (data.fromCache && remainingSec > 0) {
    return {
      kind: 'cooldown',
      type: 'info',
      message: `行情刚更新过，已是最近快照（${remainingSec}s 后可再次刷新）`,
      cooldownSeconds: remainingSec
    }
  }

  // 6. 已向远端核对，云端暂未更新（304 / 快照未变 / 上游行情源暂未刷新）
  if (data.notModified || data.snapshotUnchanged || data.currencyIsStale) {
    return {
      kind: 'unchanged',
      type: 'info',
      message: '行情已是最新快照（云端暂未更新，继续展示最近快照）',
      cooldownSeconds: fallbackCooldownSec
    }
  }

  // 7. 部分分类刷新成功（如裸底材成功但星团超时）：不锁 30s 冷却以便重试
  if (data.partial) {
    return {
      kind: 'partial',
      type: 'warning',
      message: `已部分刷新${source}行情${timeSuffix}（部分分类拉取异常，可稍后重试）`,
      cooldownSeconds: 0
    }
  }

  // 8. 成功拉取到最新行情
  return {
    kind: 'fresh',
    type: 'success',
    message: `已刷新${source}最新行情${timeSuffix}`,
    cooldownSeconds: fallbackCooldownSec
  }
}

export function buildMarketBaseIconLookup(baseItems = []) {
  const byId = new Map()
  const byEn = new Map()
  const byCn = new Map()
  const list = Array.isArray(baseItems) ? baseItems : []

  // 优先选择无势力普通底材条目，确保与可改造底材原图一致
  for (const preferPlain of [true, false]) {
    for (const item of list) {
      const icon = String(item?.icon || '').trim()
      if (!icon) continue
      const isPlain = !Array.isArray(item?.influences) || item.influences.length === 0
      if (preferPlain && !isPlain) continue

      const idKey = String(item?.baseId || '').trim()
      if (idKey && !byId.has(idKey)) byId.set(idKey, icon)

      const enKey = String(item?.baseTypeEn || '').trim().toLowerCase()
      if (enKey && !byEn.has(enKey)) byEn.set(enKey, icon)

      const cnKey = String(item?.baseTypeCn || '').trim().toLowerCase()
      if (cnKey && !byCn.has(cnKey)) byCn.set(cnKey, icon)
    }
  }

  return { byId, byEn, byCn }
}

export function resolveAltComboIconCandidates(combo, { marketIconLookup = null, quote = null } = {}) {
  if (!combo || typeof combo !== 'object') return []
  const candidates = []
  const push = (raw) => {
    const url = String(raw || '').trim()
    if (url && !candidates.includes(url)) candidates.push(url)
  }

  push(combo.icon)
  push(combo.fallbackIcon)

  if (marketIconLookup) {
    const idKey = String(combo.baseId || '').trim()
    const enKey = String(combo.baseNameEn || '').trim().toLowerCase()
    const cnKey = String(combo.baseNameCn || '').trim().toLowerCase()
    push(idKey ? marketIconLookup.byId?.get(idKey) : '')
    push(enKey ? marketIconLookup.byEn?.get(enKey) : '')
    push(cnKey ? marketIconLookup.byCn?.get(cnKey) : '')
  }

  push(quote?.icon)
  return candidates
}

export function resolveAltComboPlaceholderKind(combo) {
  const itemClass = String(combo?.itemClass || '').trim().toLowerCase()
  const category = String(combo?.category || '').trim().toLowerCase()
  const nameEn = String(combo?.baseNameEn || '').trim().toLowerCase()

  if (itemClass.includes('flask') || category === 'flask' || nameEn.includes('flask')) return 'flask'
  if (category === 'cluster' || itemClass.includes('jewel') || nameEn.includes('cluster jewel')) return 'cluster'
  if (itemClass === 'wand' || itemClass === 'sceptre' || itemClass === 'staff' || itemClass === 'warstaff') return 'wand'
  if (itemClass === 'dagger' || itemClass === 'runedagger' || itemClass === 'claw' || itemClass.includes('sword') || itemClass.includes('axe') || itemClass.includes('mace')) return 'dagger'
  if (itemClass === 'bow' || itemClass === 'quiver' || category === 'bow_quiver') return 'bow'
  if (itemClass === 'shield') return 'shield'
  if (itemClass === 'bodyarmour' || itemClass === 'helmet' || itemClass === 'gloves' || itemClass === 'boots' || category === 'armour_shield') return 'armour'
  if (itemClass === 'amulet' || category === 'amulet') return 'amulet'
  if (itemClass === 'ring') return 'ring'
  if (itemClass === 'belt') return 'belt'
  if (category === 'ring_belt') return nameEn.includes('belt') || nameEn.includes('vise') ? 'belt' : 'ring'
  if (category === 'caster_weapon') return 'wand'
  return 'default'
}
