/**
 * Boss 利润纯计算模块（前后端共享，无任何 DOM / Electron / src 依赖）。
 */

import { BOSS_PROFIT_CATALOG, flattenBossVariants } from './bossProfitCatalog.js'

const STRICT_TRADE_ONLY_POLICIES = new Set(['trade_unidentified', 'trade_special'])

function round(value, digits = 2) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  const factor = 10 ** digits
  const sign = num < 0 ? -1 : 1
  return (sign * Math.round(Math.abs(num) * factor + 1e-9)) / factor
}

export function overrideEntryKey(variantId, itemKey) {
  return `${String(variantId || '').trim()}::${String(itemKey || '').trim()}`
}

/**
 * 解析用户输入的价格文本为混沌石数值：
 * 支持 "300"、"300c"、"2.5d"、"1.5 div"、"1.5神圣" 等格式。
 */
export function parsePriceInputToChaos(raw, chaosPerDivine = 0) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? round(raw, 4) : null
  }
  const text = String(raw).trim().toLowerCase().replace(/,/g, '')
  if (!text) return null
  const match = text.match(/^([0-9]+(?:\.[0-9]+)?)\s*(d|div|divine|神圣|c|chaos|混沌)?$/)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = match[2] || 'c'
  if (unit === 'd' || unit === 'div' || unit === 'divine' || unit === '神圣') {
    const rate = Number(chaosPerDivine)
    if (!Number.isFinite(rate) || rate <= 0) return null
    return round(amount * rate, 4)
  }
  return round(amount, 4)
}

/**
 * 解析单次耗时文本为秒数：
 * 支持 "90"（秒）、"90s"、"1.5m"、"1m30s"、"2分30秒"、"1:30"。
 */
export function parseDurationToSeconds(raw) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? round(raw, 2) : null
  }
  const text = String(raw).trim().toLowerCase()
  if (!text) return null

  const colonMatch = text.match(/^(\d+):(\d{1,2})$/)
  if (colonMatch) {
    const mins = Number(colonMatch[1])
    const secs = Number(colonMatch[2])
    const total = mins * 60 + secs
    return total > 0 ? total : null
  }

  const compoundMatch = text.match(/^(?:(\d+(?:\.\d+)?)\s*(?:m|min|分|分钟))?\s*(?:(\d+(?:\.\d+)?)\s*(?:s|sec|秒))?$/)
  if (compoundMatch && (compoundMatch[1] !== undefined || compoundMatch[2] !== undefined)) {
    const mins = compoundMatch[1] ? Number(compoundMatch[1]) : 0
    const secs = compoundMatch[2] ? Number(compoundMatch[2]) : 0
    const total = mins * 60 + secs
    return Number.isFinite(total) && total > 0 ? round(total, 2) : null
  }

  const plainNum = Number(text)
  if (Number.isFinite(plainNum) && plainNum > 0) {
    return round(plainNum, 2)
  }
  return null
}

export function formatDurationCompact(seconds) {
  const sec = Number(seconds)
  if (!Number.isFinite(sec) || sec <= 0) return ''
  const rounded = Math.round(sec)
  if (rounded < 60) return `${rounded}s`
  const mins = Math.floor(rounded / 60)
  const rem = rounded % 60
  return rem > 0 ? `${mins}m${rem}s` : `${mins}m`
}

/**
 * 判断单条报价是否为有效已计价条目（彻底排除纯图标/待核价空壳条目）。
 */
export function isPricedBossQuoteEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  const src = String(entry.source || '')
  const val = Number(entry.chaosValue)
  return (src === 'catalog' || src === 'trade' || src === 'crowdsourced') && Number.isFinite(val) && val > 0
}

/**
 * 判断 priceMap 是否包含至少一条真实有效价格（用于刷新失败回退缓存判定，不受纯图标条影响）。
 */
export function hasPricedBossEntries(priceMap) {
  if (!priceMap || typeof priceMap !== 'object') return false
  return Object.values(priceMap).some((entry) => isPricedBossQuoteEntry(entry))
}

/**
 * 解析快照更新策略：将纯图标映射补齐与「是否保留上次有效价格缓存 / 是否存在缓存数据」解耦。
 */
export function evaluateBossSnapshotUpdate({ existingPriceMap = {}, incomingData = {} } = {}) {
  const hadExistingPrices = hasPricedBossEntries(existingPriceMap)
  const incomingPriceMap = incomingData?.priceMap && typeof incomingData.priceMap === 'object'
    ? incomingData.priceMap
    : {}
  const hasIncomingPrices = hasPricedBossEntries(incomingPriceMap)
  const keepPreviousOnHardFail = Boolean(incomingData?.refreshFailed && !hasIncomingPrices && hadExistingPrices)
  const hasCachedData = hadExistingPrices || hasIncomingPrices
  return {
    hadExistingPrices,
    hasIncomingPrices,
    keepPreviousOnHardFail,
    hasCachedData
  }
}

/**
 * 解析单件物品的最终生效单价与来源标签：
 * 优先级：manual（本地手改） > trade（本机 30 分钟实价缓存） > crowdsourced（服务端按 itemKey 共享众包实价） > catalog（基础价格库，盲盒/特例禁用） > no_listings（近期已查无在售挂单） > unpriced（待核价）。
 */
export function resolveItemEffectivePrice(item, { priceMap = {}, itemPrices = {}, iconMap = {} } = {}) {
  const itemKey = String(item?.itemKey || '')
  const policy = String(item?.pricingPolicy || 'catalog_exact')
  const manualVal = itemPrices && Object.hasOwn(itemPrices, itemKey) ? Number(itemPrices[itemKey]) : NaN
  const quote = priceMap?.[itemKey] || null
  const iconEntry = iconMap?.[itemKey] || null
  const resolvedIcon = String(quote?.icon || iconEntry?.icon || '')
  const resolvedFallbackIcon = String(quote?.fallbackIcon || iconEntry?.fallbackIcon || '')

  if (Number.isFinite(manualVal) && manualVal >= 0) {
    return {
      unitChaos: round(manualVal, 4),
      priceSource: 'manual',
      isManualPrice: true,
      isPriced: true,
      isNoListings: false,
      checkedAt: String(quote?.checkedAt || quote?.updatedAt || ''),
      expiresAt: String(quote?.expiresAt || ''),
      emptyCount: 0,
      likelyCurrencyExchange: false,
      listingCount: quote?.listingCount ?? null,
      totalListings: quote?.totalListings ?? null,
      minChaos: Number.isFinite(Number(quote?.minChaos)) && Number(quote?.minChaos) > 0 ? round(Number(quote.minChaos), 2) : null,
      maxChaos: Number.isFinite(Number(quote?.maxChaos)) && Number(quote?.maxChaos) > 0 ? round(Number(quote.maxChaos), 2) : null,
      updatedAt: quote?.updatedAt || '',
      tradeUrl: quote?.tradeUrl || '',
      icon: resolvedIcon,
      fallbackIcon: resolvedFallbackIcon
    }
  }

  if (quote && typeof quote === 'object') {
    const rawVal = Number(quote.chaosValue)
    const src = String(quote.source || '')
    const allowedByPolicy = !STRICT_TRADE_ONLY_POLICIES.has(policy) || src === 'trade' || src === 'crowdsourced'
    if (allowedByPolicy && Number.isFinite(rawVal) && rawVal > 0 && (src === 'trade' || src === 'crowdsourced' || src === 'catalog')) {
      return {
        unitChaos: round(rawVal, 4),
        priceSource: src,
        isManualPrice: false,
        isPriced: true,
        isNoListings: false,
        checkedAt: String(quote.checkedAt || quote.updatedAt || ''),
        expiresAt: '',
        emptyCount: 0,
        likelyCurrencyExchange: false,
        listingCount: quote.listingCount ?? null,
        totalListings: quote.totalListings ?? null,
        minChaos: Number.isFinite(Number(quote.minChaos)) && Number(quote.minChaos) > 0 ? round(Number(quote.minChaos), 2) : null,
        maxChaos: Number.isFinite(Number(quote.maxChaos)) && Number(quote.maxChaos) > 0 ? round(Number(quote.maxChaos), 2) : null,
        updatedAt: quote.updatedAt || '',
        tradeUrl: quote.tradeUrl || '',
        icon: resolvedIcon,
        fallbackIcon: resolvedFallbackIcon
      }
    }
    if (src === 'no_listings') {
      const checkedAt = String(quote.checkedAt || quote.updatedAt || '')
      return {
        unitChaos: null,
        priceSource: 'no_listings',
        isManualPrice: false,
        isPriced: false,
        isNoListings: true,
        checkedAt,
        expiresAt: String(quote.expiresAt || ''),
        emptyCount: Number(quote.emptyCount) > 0 ? Math.trunc(Number(quote.emptyCount)) : 1,
        likelyCurrencyExchange: Boolean(quote.likelyCurrencyExchange),
        listingCount: 0,
        totalListings: 0,
        minChaos: null,
        maxChaos: null,
        updatedAt: checkedAt,
        tradeUrl: quote.tradeUrl || '',
        icon: resolvedIcon,
        fallbackIcon: resolvedFallbackIcon
      }
    }
  }

  return {
    unitChaos: null,
    priceSource: 'unpriced',
    isManualPrice: false,
    isPriced: false,
    isNoListings: false,
    checkedAt: '',
    expiresAt: '',
    emptyCount: 0,
    likelyCurrencyExchange: false,
    listingCount: quote?.listingCount ?? null,
    totalListings: quote?.totalListings ?? null,
    updatedAt: quote?.updatedAt || '',
    tradeUrl: quote?.tradeUrl || '',
    icon: resolvedIcon,
    fallbackIcon: resolvedFallbackIcon
  }
}

export function calculateBossVariantProfit(variant, {
  priceMap = {},
  iconMap = {},
  overrides = {},
  chaosPerDivine = 0,
  minDropChaos = 0
} = {}) {
  const itemPrices = overrides?.itemPrices || {}
  const dropRates = overrides?.dropRates || {}
  const ticketAmounts = overrides?.ticketAmounts || {}
  const durations = overrides?.durations || {}

  const effectiveRate = Number(overrides?.chaosPerDivine) > 0
    ? Number(overrides.chaosPerDivine)
    : (Number(chaosPerDivine) > 0 ? Number(chaosPerDivine) : 0)
  const threshold = Math.max(0, Number(minDropChaos) || 0)

  let ticketCostChaos = 0
  let unpricedTicketCount = 0
  let noListingTicketCount = 0
  let hasManualOverrides = false

  const tickets = (variant.tickets || []).map((t) => {
    const amountKey = overrideEntryKey(variant.id, t.itemKey)
    const customAmount = Object.hasOwn(ticketAmounts, amountKey) ? Number(ticketAmounts[amountKey]) : NaN
    const isManualAmount = Number.isFinite(customAmount) && customAmount >= 0
    const amount = isManualAmount ? customAmount : Number(t.amount || 0)
    const resolved = resolveItemEffectivePrice(t, { priceMap, itemPrices, iconMap })
    const totalChaos = resolved.isPriced ? round(resolved.unitChaos * amount, 4) : 0

    if (!resolved.isPriced && amount > 0) {
      if (resolved.isNoListings) noListingTicketCount += 1
      else unpricedTicketCount += 1
    }
    if (resolved.isManualPrice || isManualAmount) hasManualOverrides = true
    ticketCostChaos += totalChaos

    return {
      ...t,
      amount,
      defaultAmount: Number(t.amount || 0),
      isManualAmount,
      unitChaos: resolved.unitChaos,
      totalChaos,
      priceSource: resolved.priceSource,
      isManualPrice: resolved.isManualPrice,
      isPriced: resolved.isPriced,
      isNoListings: resolved.isNoListings,
      checkedAt: resolved.checkedAt,
      expiresAt: resolved.expiresAt,
      emptyCount: resolved.emptyCount,
      likelyCurrencyExchange: resolved.likelyCurrencyExchange,
      listingCount: resolved.listingCount,
      totalListings: resolved.totalListings,
      minChaos: resolved.minChaos ?? null,
      maxChaos: resolved.maxChaos ?? null,
      updatedAt: resolved.updatedAt,
      tradeUrl: resolved.tradeUrl,
      icon: resolved.icon,
      fallbackIcon: resolved.fallbackIcon
    }
  })

  let expectedValueChaos = 0
  let unpricedCount = 0
  let noListingCount = 0
  let unpricedHighValueCount = 0
  let noListingHighValueCount = 0
  let ignoredDropCount = 0

  const drops = (variant.drops || []).map((d) => {
    const rateKey = overrideEntryKey(variant.id, d.itemKey)
    const customRate = Object.hasOwn(dropRates, rateKey) ? Number(dropRates[rateKey]) : NaN
    const isManualRate = Number.isFinite(customRate) && customRate >= 0
    const effectiveDropRatePct = isManualRate ? customRate : Number(d.dropRatePct || 0)
    const resolved = resolveItemEffectivePrice(d, { priceMap, itemPrices, iconMap })
    const ignoredByThreshold = Boolean(threshold > 0 && resolved.isPriced && resolved.unitChaos < threshold)
    const isHighValueDrop = Boolean(d.highValue || STRICT_TRADE_ONLY_POLICIES.has(d.pricingPolicy))

    if (resolved.isManualPrice || isManualRate) hasManualOverrides = true
    if (!resolved.isPriced) {
      if (resolved.isNoListings) {
        noListingCount += 1
        if (isHighValueDrop) noListingHighValueCount += 1
      } else {
        unpricedCount += 1
        if (isHighValueDrop) unpricedHighValueCount += 1
      }
    }
    if (ignoredByThreshold) {
      ignoredDropCount += 1
    }

    const expectedChaos = (!resolved.isPriced || ignoredByThreshold)
      ? 0
      : round(resolved.unitChaos * (effectiveDropRatePct / 100), 4)
    expectedValueChaos += expectedChaos

    return {
      ...d,
      effectiveDropRatePct,
      defaultDropRatePct: Number(d.dropRatePct || 0),
      isManualRate,
      unitChaos: resolved.unitChaos,
      expectedChaos,
      ignoredByThreshold,
      priceSource: resolved.priceSource,
      isManualPrice: resolved.isManualPrice,
      isPriced: resolved.isPriced,
      isNoListings: resolved.isNoListings,
      checkedAt: resolved.checkedAt,
      expiresAt: resolved.expiresAt,
      emptyCount: resolved.emptyCount,
      likelyCurrencyExchange: resolved.likelyCurrencyExchange,
      listingCount: resolved.listingCount,
      totalListings: resolved.totalListings,
      minChaos: resolved.minChaos ?? null,
      maxChaos: resolved.maxChaos ?? null,
      updatedAt: resolved.updatedAt,
      tradeUrl: resolved.tradeUrl,
      icon: resolved.icon,
      fallbackIcon: resolved.fallbackIcon
    }
  })

  ticketCostChaos = round(ticketCostChaos, 2)
  expectedValueChaos = round(expectedValueChaos, 2)
  const profitChaos = round(expectedValueChaos - ticketCostChaos, 2)
  const roiPct = ticketCostChaos > 0 ? round((profitChaos / ticketCostChaos) * 100, 1) : null

  const customDuration = Object.hasOwn(durations, variant.id) ? Number(durations[variant.id]) : NaN
  const isManualDuration = Number.isFinite(customDuration) && customDuration > 0
  if (isManualDuration) hasManualOverrides = true
  const durationSeconds = isManualDuration ? round(customDuration, 2) : (Number(variant.defaultDurationSec) || 90)

  const chaosPerHour = durationSeconds > 0 ? round(profitChaos * (3600 / durationSeconds), 2) : null
  const divinesPerHour = (effectiveRate > 0 && durationSeconds > 0)
    ? round((profitChaos / effectiveRate) * (3600 / durationSeconds), 2)
    : null

  const primaryTicket = tickets[0] || null

  return {
    id: variant.id,
    bossKey: variant.bossKey,
    bossNameCn: variant.bossNameCn,
    bossNameEn: variant.bossNameEn,
    variantLabelCn: variant.variantLabelCn,
    variantLabelEn: variant.variantLabelEn,
    difficulty: variant.difficulty,
    category: variant.category,
    note: variant.note || '',
    primaryTicketIcon: primaryTicket?.icon || '',
    primaryTicketFallbackIcon: primaryTicket?.fallbackIcon || '',
    primaryTicketNameCn: primaryTicket?.nameCn || '',
    primaryTicketNameEn: primaryTicket?.nameEn || '',
    tickets,
    drops,
    ticketCostChaos,
    expectedValueChaos,
    profitChaos,
    roiPct,
    durationSeconds,
    defaultDurationSec: Number(variant.defaultDurationSec) || 90,
    isManualDuration,
    chaosPerHour,
    divinesPerHour,
    chaosPerDivine: effectiveRate,
    unpricedTicketCount,
    noListingTicketCount,
    unpricedCount,
    noListingCount,
    unpricedHighValueCount,
    noListingHighValueCount,
    ignoredDropCount,
    hasManualOverrides
  }
}

export function calculateAllBossProfits(catalog = BOSS_PROFIT_CATALOG, options = {}) {
  const variants = flattenBossVariants(catalog)
  return variants
    .map((v) => calculateBossVariantProfit(v, options))
    .sort((a, b) => (b.profitChaos - a.profitChaos) || a.id.localeCompare(b.id))
}
