/**
 * 国际服仓库资产「神圣石（D）vs 混沌石（C）出售比价」纯函数领域逻辑。
 * 主进程与渲染进程共用，无副作用，支持前端实时调整参考 D:C 汇率即时重算。
 */

export const SELL_COMPARISON_DEFAULTS = Object.freeze({
  minSpreadPct: 3,
  minPairVolumeDivine: 2,
  minPairVolumeShare: 0.05,
  defaultMinTotalChaos: 20
})

const EXCHANGE_EXCLUDED_NAMES = new Set(['chaos orb', 'divine orb'])
const NON_EXCHANGE_CATEGORIES = new Set(['unique', 'gem', 'map', 'cluster', 'invitation', 'unpriced'])

function safeFinite(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

export function normalizeSellItemKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * 判断该资产条目是否属于 15 类通货交易所可比价物品（自动排除 C/D 自身与非交易所品类）。
 */
export function isExchangeSellComparable(item) {
  if (!item || typeof item !== 'object') return false
  const nameKey = normalizeSellItemKey(item.name)
  if (!nameKey || EXCHANGE_EXCLUDED_NAMES.has(nameKey)) return false
  if (item.source === 'poe.ninja:exchange') return true
  const valKey = String(item.valuationKey || '')
  if (valKey.startsWith('exact:') && !NON_EXCHANGE_CATEGORIES.has(item.category)) {
    return true
  }
  return false
}

/**
 * 为新旧快照物品解析 poe.ninja exchange/current/details 所需的 type 参数。
 */
export function inferExchangeTypeForItem(item) {
  if (!item || typeof item !== 'object') return ''
  if (item.exchangeType) return String(item.exchangeType).trim()

  const category = String(item.category || '').toLowerCase()
  const nameKey = normalizeSellItemKey(item.name)

  if (category === 'currency' || category === 'catalyst') return 'Currency'
  if (category === 'fragment') return 'Fragment'
  if (category === 'scarab') return 'Scarab'
  if (category === 'essence') return 'Essence'
  if (category === 'oil') return 'Oil'
  if (category === 'delirium') return 'DeliriumOrb'
  if (category === 'divination') return 'DivinationCard'
  if (category === 'fossil') {
    return nameKey.includes('resonator') ? 'Resonator' : 'Fossil'
  }
  if (category === 'seasonal') {
    if (nameKey.includes('tattoo')) return 'Tattoo'
    if (nameKey.includes('omen')) return 'Omen'
    if (nameKey.includes('runegraft')) return 'Runegraft'
    if (nameKey.includes('allflame')) return 'AllflameEmber'
    if (nameKey.includes('astrolabe')) return 'Astrolabe'
    if (
      nameKey.includes('artifact') ||
      nameKey.includes('astragali') ||
      nameKey.includes('burial medallion') ||
      nameKey.includes('exotic coinage') ||
      nameKey.includes('scrap metal')
    ) {
      return 'Artifact'
    }
    return 'Currency'
  }
  return ''
}

/**
 * 格式化紧凑数字（便于比例与差价展示）。
 */
export function formatCompactNumber(value) {
  const num = positiveFinite(value)
  if (!num) return '0'
  if (num >= 1000) return Math.round(num).toLocaleString('en-US')
  if (num >= 100) return String(Math.round(num))
  if (num >= 10) return String(Number(num.toFixed(1)))
  if (num >= 1) return String(Number(num.toFixed(2)))
  return String(Number(num.toFixed(3)))
}

/**
 * 格式化符合游戏内通货交易所直觉的挂单比例：
 * - 单价 >= 1: "1 个 ≈ 2.4 D" / "1 个 ≈ 341 C"
 * - 单价 < 1 : "1.73 个 ≈ 1 C" / "107 个 ≈ 1 D"
 */
export function formatTradeRatio(rate, unitLabel) {
  const value = positiveFinite(rate)
  if (!value) return '—'
  if (value >= 1) {
    return `1 个 ≈ ${formatCompactNumber(value)} ${unitLabel}`
  }
  const perOneUnit = 1 / value
  return `${formatCompactNumber(perOneUnit)} 个 ≈ 1 ${unitLabel}`
}

/**
 * 针对单个资产条目结合双交易对报价与基准 D:C 汇率进行严格风控与出售建议判定。
 */
export function evaluateSellComparisonItem(item, pairQuote, {
  chaosPerDivine = 0,
  minSpreadPct = SELL_COMPARISON_DEFAULTS.minSpreadPct,
  minPairVolumeDivine = SELL_COMPARISON_DEFAULTS.minPairVolumeDivine,
  minPairVolumeShare = SELL_COMPARISON_DEFAULTS.minPairVolumeShare
} = {}) {
  const comparable = isExchangeSellComparable(item)
  const stackSize = Math.max(0, safeFinite(item?.stackSize, 0))
  const effectiveUnitChaos = safeFinite(item?.effectiveUnitChaos ?? item?.unitChaos, 0)
  const effectiveTotalChaos = safeFinite(item?.effectiveTotalChaos ?? item?.totalChaos, 0)
  const rate = positiveFinite(chaosPerDivine) || positiveFinite(pairQuote?.sourceChaosPerDivine) || 0

  const baseResult = {
    valuationKey: String(item?.valuationKey || ''),
    name: String(item?.name || ''),
    zhName: String(item?.zhName || ''),
    icon: String(item?.icon || ''),
    category: String(item?.category || 'currency'),
    detailsId: String(item?.detailsId || pairQuote?.detailsId || ''),
    exchangeType: inferExchangeTypeForItem(item) || String(pairQuote?.exchangeType || ''),
    tabBreakdown: Array.isArray(item?.tabBreakdown) ? item.tabBreakdown : [],
    excluded: Boolean(item?.excluded),
    comparable,
    stackSize,
    effectiveUnitChaos,
    effectiveTotalChaos,
    chaosPerDivine: rate,
    fetchedAt: pairQuote?.fetchedAt || 0,
    chaosUnitPrice: null,
    chaosVolume: 0,
    chaosLiquid: false,
    chaosRatioText: '—',
    totalChaosIfSoldForChaos: 0,
    divineUnitPrice: null,
    divineEquivChaos: null,
    divineVolume: 0,
    divineLiquid: false,
    divineRatioText: '—',
    totalDivineIfSoldForDivine: 0,
    totalChaosIfSoldForDivine: 0,
    neededForOneDivine: null,
    shortfallForOneDivine: null,
    canReachOneDivine: false,
    wholeDivines: 0,
    rawUnitDiffChaos: 0,
    rawHigherSide: null,
    rawSpreadPct: 0,
    rawTotalDiffChaos: 0,
    status: 'unfetched',
    actionableCurrency: null, // 'divine' | 'chaos' | 'either' | null
    actionableExtraChaos: 0,
    actionableExtraDivine: 0,
    potentialExtraChaos: 0,
    potentialExtraDivine: 0,
    expectedReceiveChaos: 0,
    expectedReceiveDivine: 0,
    liquidityGuarded: false,
    guardedSide: null,
    lowLiquidityWarning: false,
    badgeLabel: '未查双价',
    shortLabel: '未查',
    reasonText: ''
  }

  if (!comparable) {
    return {
      ...baseResult,
      status: 'not_comparable',
      badgeLabel: '非交易所',
      shortLabel: '—'
    }
  }

  if (!pairQuote || typeof pairQuote !== 'object') {
    return baseResult
  }

  const chaosUnitPrice = positiveFinite(pairQuote.chaos?.rate)
  const chaosVolume = Math.max(0, safeFinite(pairQuote.chaos?.volumeChaos, 0))
  const divineUnitPrice = positiveFinite(pairQuote.divine?.rate)
  const divineVolume = Math.max(0, safeFinite(pairQuote.divine?.volumeChaos, 0))

  const divineEquivChaos = divineUnitPrice && rate > 0
    ? Number((divineUnitPrice * rate).toFixed(4))
    : null
  const totalChaosIfSoldForChaos = chaosUnitPrice
    ? Number((chaosUnitPrice * stackSize).toFixed(2))
    : 0
  const totalDivineIfSoldForDivine = divineUnitPrice
    ? Number((divineUnitPrice * stackSize).toFixed(3))
    : 0
  const totalChaosIfSoldForDivine = divineEquivChaos
    ? Number((divineEquivChaos * stackSize).toFixed(2))
    : 0

  const neededForOneDivine = divineUnitPrice ? Math.ceil(1 / divineUnitPrice) : null
  const shortfallForOneDivine = neededForOneDivine !== null
    ? Math.max(0, neededForOneDivine - stackSize)
    : null
  const canReachOneDivine = divineUnitPrice
    ? (divineUnitPrice * stackSize >= 1 - 1e-9)
    : false
  const wholeDivines = divineUnitPrice
    ? Math.floor(divineUnitPrice * stackSize + 1e-9)
    : 0

  const minAbsVol = rate > 0 ? minPairVolumeDivine * rate : 0
  let chaosLiquid = false
  let divineLiquid = false
  if (chaosUnitPrice && divineUnitPrice) {
    chaosLiquid = chaosVolume >= minAbsVol && chaosVolume >= divineVolume * minPairVolumeShare
    divineLiquid = divineVolume >= minAbsVol && divineVolume >= chaosVolume * minPairVolumeShare
  } else {
    chaosLiquid = Boolean(chaosUnitPrice) && chaosVolume >= minAbsVol
    divineLiquid = Boolean(divineUnitPrice) && divineVolume >= minAbsVol
  }

  let rawUnitDiffChaos = 0
  let rawHigherSide = null
  let rawSpreadPct = 0
  let rawTotalDiffChaos = 0

  if (chaosUnitPrice && divineEquivChaos) {
    rawUnitDiffChaos = Number((divineEquivChaos - chaosUnitPrice).toFixed(4))
    rawHigherSide = rawUnitDiffChaos >= 0 ? 'divine' : 'chaos'
    const lower = Math.min(chaosUnitPrice, divineEquivChaos)
    const higher = Math.max(chaosUnitPrice, divineEquivChaos)
    rawSpreadPct = lower > 0 ? Number((((higher - lower) / lower) * 100).toFixed(2)) : 0
    rawTotalDiffChaos = Number((Math.abs(rawUnitDiffChaos) * stackSize).toFixed(2))
  }

  let status = 'no_data'
  let actionableCurrency = null
  let actionableExtraChaos = 0
  let potentialExtraChaos = 0
  let liquidityGuarded = false
  let guardedSide = null
  let lowLiquidityWarning = false
  let badgeLabel = '暂无双价'
  let shortLabel = '暂无'
  let reasonText = ''

  if (!chaosUnitPrice && !divineUnitPrice) {
    status = 'no_data'
    badgeLabel = '暂无双价'
    shortLabel = '无数据'
    reasonText = 'poe.ninja 暂未收录该物品的 C/D 交易对数据'
  } else if (chaosUnitPrice && !divineUnitPrice) {
    status = 'chaos_only'
    actionableCurrency = 'chaos'
    lowLiquidityWarning = !chaosLiquid
    badgeLabel = chaosLiquid ? '仅支持卖 C' : '仅卖 C · 低流动'
    shortLabel = '仅卖 C'
    reasonText = chaosLiquid
      ? '交易所当前仅有混沌石交易对'
      : '仅有混沌石交易对且 24h 成交额偏低'
  } else if (!chaosUnitPrice && divineUnitPrice) {
    if (!divineLiquid) {
      status = 'both_low_liquidity'
      actionableCurrency = null
      lowLiquidityWarning = true
      badgeLabel = '低流动参考'
      shortLabel = '低流动'
      reasonText = '仅有神圣石交易对且 24h 成交额低于风控下限'
    } else if (canReachOneDivine) {
      status = 'divine_only'
      actionableCurrency = 'divine'
      badgeLabel = '仅支持卖 D'
      shortLabel = '仅卖 D'
      reasonText = '交易所当前仅有神圣石交易对，且持仓已达 1 D 门槛'
    } else {
      status = 'hold_for_divine'
      actionableCurrency = null
      badgeLabel = `攒够 ${neededForOneDivine} 个卖 D`
      shortLabel = `攒 ${neededForOneDivine} 个`
      reasonText = `仅有神圣石交易对，当前还差 ${shortfallForOneDivine} 个凑齐 1 D`
    }
  } else if (!chaosLiquid && !divineLiquid) {
    status = 'both_low_liquidity'
    actionableCurrency = null
    lowLiquidityWarning = true
    badgeLabel = '双侧低流动'
    shortLabel = '低流动'
    reasonText = `C/D 双侧 24h 成交额均低于 ${minPairVolumeDivine} D 风控线，报价仅供参考`
  } else if (rawHigherSide === 'divine' && !divineLiquid && chaosLiquid) {
    status = 'sell_chaos_safe'
    actionableCurrency = 'chaos'
    liquidityGuarded = true
    guardedSide = 'divine'
    lowLiquidityWarning = true
    badgeLabel = '卖 C（D 侧低流动）'
    shortLabel = '卖 C · 防坑'
    reasonText = `D 侧账面虽高 +${rawSpreadPct.toFixed(1)}%，但 24h 成交额过低（${Math.round(divineVolume)} C），风控拦截并建议走高流动的 C 侧`
  } else if (rawHigherSide === 'chaos' && !chaosLiquid && divineLiquid) {
    liquidityGuarded = true
    guardedSide = 'chaos'
    lowLiquidityWarning = true
    if (canReachOneDivine) {
      status = 'sell_divine_safe'
      actionableCurrency = 'divine'
      badgeLabel = '卖 D（C 侧低流动）'
      shortLabel = '卖 D · 防坑'
      reasonText = `C 侧账面虽高 +${rawSpreadPct.toFixed(1)}%，但 24h 成交额过低（${Math.round(chaosVolume)} C），风控拦截并建议走高流动的 D 侧`
    } else {
      status = 'hold_for_divine'
      actionableCurrency = null
      badgeLabel = `攒够 ${neededForOneDivine} 个卖 D`
      shortLabel = `攒 ${neededForOneDivine} 个`
      reasonText = `C 侧成交额过低已拦截；D 侧流动正常但当前还差 ${shortfallForOneDivine} 个凑齐 1 D`
    }
  } else {
    // 较高价侧满足流动性风控（另一侧可能也满足，或本身就是更低价且低流动）
    const worseSideIlliquid = (rawHigherSide === 'divine' && !chaosLiquid) || (rawHigherSide === 'chaos' && !divineLiquid)
    lowLiquidityWarning = worseSideIlliquid

    if (rawSpreadPct <= minSpreadPct) {
      status = 'even'
      actionableCurrency = canReachOneDivine && divineLiquid ? 'either' : (chaosLiquid ? 'chaos' : (canReachOneDivine ? 'divine' : 'chaos'))
      badgeLabel = '差不多 / 均可'
      shortLabel = '差不多'
      reasonText = `双侧有效价差仅 ${rawSpreadPct.toFixed(1)}%（≤ ${minSpreadPct}%），按需自由选择`
    } else if (rawHigherSide === 'chaos') {
      status = 'sell_chaos'
      actionableCurrency = 'chaos'
      actionableExtraChaos = rawTotalDiffChaos
      badgeLabel = `推荐卖 C +${rawSpreadPct.toFixed(1)}%`
      shortLabel = `卖 C +${rawSpreadPct.toFixed(0)}%`
      reasonText = `卖成混沌石比卖成神圣石每件多赚 ${formatCompactNumber(Math.abs(rawUnitDiffChaos))} C`
    } else if (canReachOneDivine) {
      status = 'sell_divine'
      actionableCurrency = 'divine'
      actionableExtraChaos = rawTotalDiffChaos
      badgeLabel = `推荐卖 D +${rawSpreadPct.toFixed(1)}%`
      shortLabel = `卖 D +${rawSpreadPct.toFixed(0)}%`
      reasonText = `卖成神圣石折算比卖成混沌石每件多赚 ${formatCompactNumber(Math.abs(rawUnitDiffChaos))} C，当前持仓可换约 ${totalDivineIfSoldForDivine.toFixed(2)} D`
    } else {
      status = 'hold_for_divine'
      actionableCurrency = 'chaos'
      actionableExtraChaos = 0
      potentialExtraChaos = rawTotalDiffChaos
      badgeLabel = `攒够 ${neededForOneDivine} 个卖 D`
      shortLabel = `攒 ${neededForOneDivine} 个`
      reasonText = `卖 D 单价高 +${rawSpreadPct.toFixed(1)}%，但当前持仓不足 1 D（还差 ${shortfallForOneDivine} 个），急卖当前仅可卖 C`
    }
  }

  let expectedReceiveChaos = 0
  let expectedReceiveDivine = 0
  if (actionableCurrency === 'divine') {
    expectedReceiveDivine = totalDivineIfSoldForDivine
  } else if (actionableCurrency === 'chaos') {
    expectedReceiveChaos = totalChaosIfSoldForChaos
  } else if (actionableCurrency === 'either') {
    if (canReachOneDivine && divineUnitPrice) {
      expectedReceiveDivine = totalDivineIfSoldForDivine
    } else if (chaosUnitPrice) {
      expectedReceiveChaos = totalChaosIfSoldForChaos
    }
  }

  return {
    ...baseResult,
    chaosUnitPrice,
    chaosVolume: Number(chaosVolume.toFixed(1)),
    chaosLiquid,
    chaosRatioText: formatTradeRatio(chaosUnitPrice, 'C'),
    totalChaosIfSoldForChaos,
    divineUnitPrice,
    divineEquivChaos,
    divineVolume: Number(divineVolume.toFixed(1)),
    divineLiquid,
    divineRatioText: formatTradeRatio(divineUnitPrice, 'D'),
    totalDivineIfSoldForDivine,
    totalChaosIfSoldForDivine,
    neededForOneDivine,
    shortfallForOneDivine,
    canReachOneDivine,
    wholeDivines,
    rawUnitDiffChaos,
    rawHigherSide,
    rawSpreadPct,
    rawTotalDiffChaos,
    status,
    actionableCurrency,
    actionableExtraChaos: Number(actionableExtraChaos.toFixed(2)),
    actionableExtraDivine: rate > 0 ? Number((actionableExtraChaos / rate).toFixed(3)) : 0,
    potentialExtraChaos: Number(potentialExtraChaos.toFixed(2)),
    potentialExtraDivine: rate > 0 ? Number((potentialExtraChaos / rate).toFixed(3)) : 0,
    expectedReceiveChaos: Number(expectedReceiveChaos.toFixed(2)),
    expectedReceiveDivine: Number(expectedReceiveDivine.toFixed(3)),
    liquidityGuarded,
    guardedSide,
    lowLiquidityWarning,
    badgeLabel,
    shortLabel,
    reasonText
  }
}

/**
 * 批量评估、筛选并排序出售比价列表。
 */
export function buildSellComparisonRows(items = [], pairQuotesByKey = {}, {
  chaosPerDivine = 0,
  minTotalChaos = 0,
  search = '',
  statusFilter = 'all',
  onlyFetched = false,
  sortBy = 'totalChaos',
  sortOrder = 'desc',
  minSpreadPct = SELL_COMPARISON_DEFAULTS.minSpreadPct,
  minPairVolumeDivine = SELL_COMPARISON_DEFAULTS.minPairVolumeDivine,
  minPairVolumeShare = SELL_COMPARISON_DEFAULTS.minPairVolumeShare
} = {}) {
  const quotes = pairQuotesByKey && typeof pairQuotesByKey === 'object' ? pairQuotesByKey : {}
  const minTotal = Math.max(0, safeFinite(minTotalChaos, 0))
  const keyword = String(search || '').trim().toLowerCase()

  const evaluated = []
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.excluded) continue
    if (!isExchangeSellComparable(item)) continue
    const quote = quotes[item.valuationKey] || null
    const totalChaos = safeFinite(item.effectiveTotalChaos ?? item.totalChaos, 0)
    // 若已手动查过该行双价，即使低于总价门槛也保留显示，防止单行补查后“消失”
    if (!quote && minTotal > 0 && totalChaos < minTotal) continue
    if (onlyFetched && !quote) continue

    const row = evaluateSellComparisonItem(item, quote, {
      chaosPerDivine,
      minSpreadPct,
      minPairVolumeDivine,
      minPairVolumeShare
    })
    evaluated.push(row)
  }

  const filtered = evaluated.filter((row) => {
    if (keyword) {
      const haystack = [
        row.name,
        row.zhName,
        row.badgeLabel,
        ...(row.tabBreakdown || []).map((t) => t.tabName)
      ].filter(Boolean).join(' ').toLowerCase()
      if (!haystack.includes(keyword)) return false
    }

    if (statusFilter === 'actionable') {
      return row.status === 'sell_divine' || row.status === 'sell_chaos'
    }
    if (statusFilter === 'sell_divine') return row.status === 'sell_divine'
    if (statusFilter === 'sell_chaos') return row.status === 'sell_chaos'
    if (statusFilter === 'hold_for_divine') return row.status === 'hold_for_divine'
    if (statusFilter === 'even') return row.status === 'even'
    if (statusFilter === 'guarded') {
      return row.liquidityGuarded || row.status === 'both_low_liquidity'
    }
    if (statusFilter === 'unfetched') return row.status === 'unfetched'
    return true
  })

  const statusPriority = (status) => {
    switch (status) {
      case 'sell_divine':
      case 'sell_chaos':
        return 5
      case 'hold_for_divine':
        return 4
      case 'sell_chaos_safe':
      case 'sell_divine_safe':
        return 3
      case 'even':
      case 'chaos_only':
      case 'divine_only':
        return 2
      case 'both_low_liquidity':
        return 1
      default:
        return 0
    }
  }

  const direction = sortOrder === 'asc' ? 1 : -1
  filtered.sort((a, b) => {
    let cmp = 0
    if (sortBy === 'spreadPct') {
      const av = (a.status === 'sell_divine' || a.status === 'sell_chaos' || a.status === 'hold_for_divine') ? a.rawSpreadPct : -1
      const bv = (b.status === 'sell_divine' || b.status === 'sell_chaos' || b.status === 'hold_for_divine') ? b.rawSpreadPct : -1
      cmp = av - bv
    } else if (sortBy === 'totalChaos') {
      cmp = a.effectiveTotalChaos - b.effectiveTotalChaos
    } else if (sortBy === 'name') {
      cmp = String(a.zhName || a.name || '').localeCompare(String(b.zhName || b.name || ''), 'zh-CN')
    } else {
      // 默认 extraChaos：优先按立即可多赚差价排序
      cmp = a.actionableExtraChaos - b.actionableExtraChaos
      if (cmp === 0) {
        cmp = a.potentialExtraChaos - b.potentialExtraChaos
      }
      if (cmp === 0) {
        cmp = statusPriority(a.status) - statusPriority(b.status)
      }
    }
    if (cmp !== 0) return cmp * direction
    const fallback = b.effectiveTotalChaos - a.effectiveTotalChaos
    if (fallback !== 0) return fallback
    return String(a.name || '').localeCompare(String(b.name || ''))
  })

  return filtered
}

/**
 * 汇总全量已分析资产与用户勾选「待售清单」的预计到手与差价收益。
 */
export function computeSellComparisonSummary(rows = [], {
  selectedKeys = [],
  chaosPerDivine = 0
} = {}) {
  const rate = positiveFinite(chaosPerDivine) || 0
  const selectedSet = selectedKeys instanceof Set
    ? selectedKeys
    : new Set(Array.isArray(selectedKeys) ? selectedKeys : [])

  let comparableCount = 0
  let fetchedCount = 0
  let sellDivineCount = 0
  let sellChaosCount = 0
  let holdForDivineCount = 0
  let evenCount = 0
  let guardedCount = 0
  let actionableExtraChaos = 0
  let potentialHoldExtraChaos = 0
  let recommendedDivineTotal = 0
  let recommendedChaosTotal = 0

  let selectedCount = 0
  let selectedReceiveDivine = 0
  let selectedReceiveChaos = 0
  let selectedExtraChaos = 0
  let selectedHoldCount = 0

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.comparable) continue
    comparableCount += 1
    if (row.status !== 'unfetched') fetchedCount += 1

    if (row.status === 'sell_divine') {
      sellDivineCount += 1
      actionableExtraChaos += row.actionableExtraChaos
      recommendedDivineTotal += row.expectedReceiveDivine
    } else if (row.status === 'sell_chaos') {
      sellChaosCount += 1
      actionableExtraChaos += row.actionableExtraChaos
      recommendedChaosTotal += row.expectedReceiveChaos
    } else if (row.status === 'hold_for_divine') {
      holdForDivineCount += 1
      potentialHoldExtraChaos += row.potentialExtraChaos
    } else if (row.status === 'even') {
      evenCount += 1
    }

    if (row.liquidityGuarded || row.status === 'both_low_liquidity') {
      guardedCount += 1
    }

    if (selectedSet.has(row.valuationKey)) {
      selectedCount += 1
      selectedReceiveDivine += row.expectedReceiveDivine
      selectedReceiveChaos += row.expectedReceiveChaos
      selectedExtraChaos += row.actionableExtraChaos
      if (row.status === 'hold_for_divine') selectedHoldCount += 1
    }
  }

  const toDivine = (chaos) => (rate > 0 ? Number((chaos / rate).toFixed(2)) : 0)

  return {
    chaosPerDivine: rate,
    comparableCount,
    fetchedCount,
    sellDivineCount,
    sellChaosCount,
    actionableCount: sellDivineCount + sellChaosCount,
    holdForDivineCount,
    evenCount,
    guardedCount,
    actionableExtraChaos: Number(actionableExtraChaos.toFixed(2)),
    actionableExtraDivine: toDivine(actionableExtraChaos),
    potentialHoldExtraChaos: Number(potentialHoldExtraChaos.toFixed(2)),
    potentialHoldExtraDivine: toDivine(potentialHoldExtraChaos),
    recommendedDivineTotal: Number(recommendedDivineTotal.toFixed(2)),
    recommendedChaosTotal: Number(recommendedChaosTotal.toFixed(1)),
    selected: {
      count: selectedCount,
      holdCount: selectedHoldCount,
      receiveDivine: Number(selectedReceiveDivine.toFixed(2)),
      receiveChaos: Number(selectedReceiveChaos.toFixed(1)),
      extraChaos: Number(selectedExtraChaos.toFixed(2)),
      extraDivine: toDivine(selectedExtraChaos),
      totalEquivChaos: Number((selectedReceiveChaos + selectedReceiveDivine * rate).toFixed(1)),
      totalEquivDivine: rate > 0
        ? Number((selectedReceiveDivine + selectedReceiveChaos / rate).toFixed(2))
        : Number(selectedReceiveDivine.toFixed(2))
    }
  }
}
