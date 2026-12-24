import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { FEEDBACK_CONFIG } from '../feedback/config.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { cnPriceSnapshotUrl } from '../cnPriceDb/cnPriceDbProvider.js'
import { PoeNinjaPriceProvider } from '../stashValuation/priceProvider.js'
import { parsePoeNinjaLeagues, pickDefaultInternationalLeague } from '../faustus/internationalDcRate.js'
import { normalizePriceRecord, stableCraftingId } from './model.js'
import {
  expandPriceMapAliases,
  expandPriceSourceAliases,
  getCraftingResourceById,
  resolveCraftingResource,
  resolveCraftingResourceId
} from './resourceCatalog.js'

const CACHE_TTL_MS = 60 * 60 * 1000
const STALE_MS = 24 * 60 * 60 * 1000
const YESTERDAY_STALE_MS = 48 * 60 * 60 * 1000

/**
 * 基础低阶/NPC 恒定通货安全回退锚点（仅针对浮士德盘口常年不挂牌的低阶通货，单位：混沌石 C）。
 * 严禁在此为高价波动通货或魔物（beast:*）编造固定价格。
 * 优先级严格遵守：用户手动覆写 (override) > 有效盘口实价 > 参考回退价 (vendor-fallback)。
 */
export const VENDOR_FALLBACK_PRICES_CHAOS = Object.freeze({
  'currency:transmutation': 0.05,
  'currency:alchemy': 0.1,
  'currency:blessed': 0.3,
  'currency:augmentation': 0.03,
  'currency:alteration': 0.1,
  'currency:scouring': 0.5,
  'currency:chance': 0.1,
  'currency:armourers-scrap': 0.05,
  'currency:blacksmiths-whetstone': 0.05,
  'currency:jewellers': 0.1,
  'currency:chromatic': 0.1,
  'currency:fusing': 0.25,
  'currency:glassblowers-bauble': 0.2
})
const POE_NINJA_CRAFTING_CATEGORIES = new Set([
  'currency',
  'eldritch',
  'influence',
  'essence',
  'fossil',
  'resonator',
  'lifeforce',
  'beast',
  'catalyst',
  'tainted'
])

function parseTimestamp(raw) {
  const normalized = String(raw || '').replace(' ', 'T')
  const withTz = /[zZ]|[+-]\d\d:?\d\d$/.test(normalized) ? normalized : `${normalized}+08:00`
  return Date.parse(withTz)
}

function flattenSummary(payload) {
  const rows = Array.isArray(payload) ? payload : []
  return rows.flatMap((category) => {
    const categoryLabel = category.category_label ?? category.categoryLabel ?? ''
    if (Array.isArray(category.items)) return category.items.map((item) => ({ ...item, category_label: categoryLabel }))
    return category.item_name ? [category] : []
  })
}

export function resourceIdFor(item) {
  const name = item?.item_name || item?.itemName || item?.name || ''
  const english = item?.engname || item?.englishName || ''
  const canonical = resolveCraftingResourceId({
    resourceId: item?.resourceId,
    name,
    engname: english
  })
  if (canonical) return canonical
  return stableCraftingId('resource', english || name)
}

function comparableResourceName(value) {
  return String(value || '').replace(/\s+x\s*\d+(?:\.\d+)?\s*$/i, '').replace(/\s+/g, '').trim()
}

function deduplicateRecordsByResourceId(records = []) {
  const byId = new Map()
  for (const record of records) {
    if (!record?.resourceId) continue
    const existing = byId.get(record.resourceId)
    if (!existing) {
      byId.set(record.resourceId, record)
      continue
    }
    const existingPositive = Number(existing.sellAverage) > 0 && !existing.validationError
    const candidatePositive = Number(record.sellAverage) > 0 && !record.validationError
    if (!existingPositive && candidatePositive) {
      byId.set(record.resourceId, record)
    }
  }
  return [...byId.values()]
}

export function filterCraftingPrices(records, resources = []) {
  if (!Array.isArray(resources) || !resources.length) return records
  const ids = new Set()
  const names = new Set()
  for (const resource of resources) {
    const rawId = resource?.resourceId
    if (rawId) {
      ids.add(rawId)
      const catalogEntry = getCraftingResourceById(rawId)
      if (catalogEntry) {
        ids.add(catalogEntry.resourceId)
        for (const legacyId of catalogEntry.legacyIds) ids.add(legacyId)
        for (const alias of [...catalogEntry.aliasesCn, ...catalogEntry.aliasesEn]) {
          const norm = comparableResourceName(alias)
          if (norm) names.add(norm)
        }
      }
    }
    const resolvedByObj = resolveCraftingResource(resource)
    if (resolvedByObj) {
      ids.add(resolvedByObj.resourceId)
      for (const legacyId of resolvedByObj.legacyIds) ids.add(legacyId)
    }
    const normName = comparableResourceName(resource?.resourceName)
    if (normName) names.add(normName)
  }
  return records.filter((record) => ids.has(record.resourceId) || names.has(comparableResourceName(record.itemName)))
}

export function priceHealth(record, now = Date.now()) {
  if (record.validationError) return { valid: false, reason: record.validationError }
  if (!(record.sellAverage > 0)) return { valid: false, reason: '买卖双方均价均缺失或非正数' }
  const observed = parseTimestamp(record.observedAt)
  if (!Number.isFinite(observed)) return { valid: false, reason: '价格时间格式无效' }
  const staleAfter = String(record.source || '').startsWith('remote-yesterday-') ? YESTERDAY_STALE_MS : STALE_MS
  if (now - observed > staleAfter) return { valid: false, reason: `价格超过 ${staleAfter / 60 / 60 / 1000} 小时` }
  return { valid: true, reason: '', warning: record.warning || (record.error ? record.errorInfo || 'API 标记为 OCR 异常' : '') }
}

export function normalizeCnSnapshotPrices(payload) {
  const currency = payload?.currency || payload || {}
  const rawItems = Array.isArray(currency.items) ? currency.items : []
  const observedAt = String(currency.cleanedAt || payload?.generatedAt || new Date().toISOString())
  const mapped = rawItems
    .filter((item) => item && (item.name || item.engname))
    .map((item, index) => {
      const chaosValue = Number(item.chaos)
      const invalidReasons = []
      if (!observedAt) invalidReasons.push('价格时间缺失')
      if (!(Number.isFinite(chaosValue) && chaosValue > 0)) invalidReasons.push('通货均价缺失或非正数')
      return {
        ...normalizePriceRecord({
          resourceId: resourceIdFor({ item_name: item.name, engname: item.engname }),
          itemName: item.name || item.engname,
          sellAverage: Number.isFinite(chaosValue) && chaosValue > 0 ? chaosValue : 0,
          priceField: 'sell_avg',
          currencyUnit: 'c',
          observedAt: observedAt || 'invalid',
          error: invalidReasons.length > 0,
          errorInfo: invalidReasons.join('；')
        }, index),
        source: 'cn-price-db',
        validationError: invalidReasons.join('；'),
        warning: currency.isStale ? '国服价格库上游数据暂未刷新' : ''
      }
    })
  return deduplicateRecordsByResourceId(mapped)
}

export function normalizeCatalogExactPrices(catalog, {
  sourcePrefix = 'cn-price-db:catalog',
  preferChineseName = true,
  observedAtFallback = ''
} = {}) {
  const exactMap = catalog?.indexes?.exactByName
  if (!exactMap || typeof exactMap !== 'object') return []
  const fallbackTime = String(
    catalog?.updatedAt ||
    catalog?.snapshotGeneratedAt ||
    catalog?.currencyCleanedAt ||
    observedAtFallback ||
    (Number(catalog?.fetchedAt) > 0 ? new Date(Number(catalog.fetchedAt)).toISOString() : new Date().toISOString())
  )
  const uniqueEntries = [...new Set(Object.values(exactMap))]
  const records = []
  let index = 0
  for (const entry of uniqueEntries) {
    if (!entry || typeof entry !== 'object') continue
    const chaosValue = Number(entry.chaosValue ?? entry.chaos)
    if (!(Number.isFinite(chaosValue) && chaosValue > 0)) continue
    const catalogEntry = resolveCraftingResource({
      name: entry.name,
      engname: entry.engname
    })
    if (!catalogEntry || !POE_NINJA_CRAFTING_CATEGORIES.has(catalogEntry.category)) continue
    const observedAt = String(entry.lastObservedAt || fallbackTime)
    const itemName = preferChineseName
      ? (catalogEntry.nameCn || entry.name || catalogEntry.nameEn)
      : (catalogEntry.nameEn || entry.name || catalogEntry.nameCn)
    records.push({
      ...normalizePriceRecord({
        resourceId: catalogEntry.resourceId,
        itemName,
        sellAverage: chaosValue,
        priceField: 'sell_avg',
        currencyUnit: 'c',
        observedAt,
        error: false,
        errorInfo: ''
      }, index++),
      source: String(entry.source || sourcePrefix),
      validationError: '',
      warning: entry.lowConfidence ? '样本量较低，价格仅供参考' : ''
    })
  }
  return deduplicateRecordsByResourceId(records)
}

export function normalizePoeNinjaCatalogPrices(catalog, { preferChineseName = true } = {}) {
  return normalizeCatalogExactPrices(catalog, {
    sourcePrefix: 'poe.ninja',
    preferChineseName
  })
}

export function normalizeSummaryPrices(payload) {
  if (payload && !Array.isArray(payload) && (Number(payload.schemaVersion) === 1 || Array.isArray(payload.currency?.items))) {
    return normalizeCnSnapshotPrices(payload)
  }
  return flattenSummary(payload).filter((item) => item.item_name || item.itemName || item.engname).map((item, index) => {
    const observedAt = item.latest_datetime ?? item.observedAt
    const sellAverage = Number(item.sell_avg ?? item.sellAverage)
    const buyAverage = Number(item.buy_avg ?? item.buyAverage)
    const yesterdaySellAverage = Number(item.sell_avg_yesterday ?? item.yesterdaySellAverage)
    const yesterdayBuyAverage = Number(item.buy_avg_yesterday ?? item.yesterdayBuyAverage)
    const latestSell = Number(item.latest_sell1 ?? item.latestSell)
    const latestBuy = Number(item.latest_buy1 ?? item.latestBuy)
    const useSellAverage = Number.isFinite(sellAverage) && sellAverage > 0
    const useBuyAverage = !useSellAverage && Number.isFinite(buyAverage) && buyAverage > 0
    const useYesterdaySellAverage = !useSellAverage && !useBuyAverage && Number.isFinite(yesterdaySellAverage) && yesterdaySellAverage > 0
    const useYesterdayBuyAverage = !useSellAverage && !useBuyAverage && !useYesterdaySellAverage && Number.isFinite(yesterdayBuyAverage) && yesterdayBuyAverage > 0
    const useLatestSell = !useSellAverage && !useBuyAverage && !useYesterdaySellAverage && !useYesterdayBuyAverage && Number.isFinite(latestSell) && latestSell > 0
    const useLatestBuy = !useSellAverage && !useBuyAverage && !useYesterdaySellAverage && !useYesterdayBuyAverage && !useLatestSell && Number.isFinite(latestBuy) && latestBuy > 0
    const selectedAverage = useSellAverage
      ? sellAverage
      : useBuyAverage
        ? buyAverage
        : useYesterdaySellAverage
          ? yesterdaySellAverage
          : useYesterdayBuyAverage
            ? yesterdayBuyAverage
            : useLatestSell ? latestSell : useLatestBuy ? latestBuy : 0
    const source = useBuyAverage
      ? 'remote-buy-fallback'
      : useYesterdaySellAverage
        ? 'remote-yesterday-sell'
        : useYesterdayBuyAverage
          ? 'remote-yesterday-buy'
          : useLatestSell ? 'remote-latest-sell' : useLatestBuy ? 'remote-latest-buy' : 'remote'
    const rawUnit = String(item.currency_unit ?? item.currencyUnit ?? 'c').toLowerCase()
    const invalidReasons = []
    if (!observedAt) invalidReasons.push('价格时间缺失')
    if (!(selectedAverage > 0)) invalidReasons.push('买卖双方均价均缺失或非正数')
    if (!['c', 'd', 'e'].includes(rawUnit)) invalidReasons.push(`未知计价单位 ${rawUnit}`)
    return { ...normalizePriceRecord({
      resourceId: resourceIdFor(item),
      itemName: item.item_name ?? item.itemName ?? item.engname,
      sellAverage: selectedAverage,
      priceField: useBuyAverage || useYesterdayBuyAverage || useLatestBuy ? 'buy_avg' : 'sell_avg',
      currencyUnit: ['c', 'd', 'e'].includes(rawUnit) ? rawUnit : 'c',
      observedAt: observedAt || 'invalid',
      error: Boolean(item.error) || invalidReasons.length > 0,
      errorInfo: item.error_info || item.errorInfo || invalidReasons.join('；')
    }, index), source, validationError: invalidReasons.join('；'), warning: item.error ? item.error_info || item.errorInfo || 'API 标记为 OCR 异常' : '' }
  })
}

function findBenchmark(records, resourceId, names, now) {
  return records.find((record) =>
    (record.resourceId === resourceId || names.includes(record.itemName)) &&
    record.currencyUnit === 'c' &&
    priceHealth(record, now).valid
  )?.sellAverage
}

export const OVERRIDE_ANOMALY_RATIO_THRESHOLD = 5

/**
 * 将本地 price-overrides.json 中的历史旧哈希 / 别名 ID 规范化映射为标准 canonical resourceId。
 * 若同一资源同时存在标准 ID 与旧哈希 ID，标准 ID 优先。
 */
export function normalizePriceOverrides(rawOverrides = {}) {
  const normalized = {}
  if (!rawOverrides || typeof rawOverrides !== 'object') return normalized
  const canonicalKeys = new Set()
  for (const [rawId, rawVal] of Object.entries(rawOverrides)) {
    const num = Number(rawVal)
    if (!rawId || !(Number.isFinite(num) && num > 0)) continue
    const entry = getCraftingResourceById(rawId)
    const canonicalId = entry ? entry.resourceId : rawId
    const isDirectCanonical = !entry || rawId === entry.resourceId
    if (isDirectCanonical) {
      normalized[canonicalId] = num
      canonicalKeys.add(canonicalId)
    } else if (!canonicalKeys.has(canonicalId)) {
      normalized[canonicalId] = num
    }
  }
  return normalized
}

function formatCompactPriceC(val) {
  const n = Number(val)
  if (!Number.isFinite(n)) return '0'
  if (n >= 10) return n.toFixed(1).replace(/\.0$/, '')
  if (n >= 1) return n.toFixed(2).replace(/\.?0+$/, '')
  return n.toFixed(4).replace(/\.?0+$/, '')
}

/**
 * 检测用户手动价格覆盖与当前最新行情快照偏离超过阈值（默认 >5x 或 <0.2x）的异常条目，
 * 重点防范历史遗留旧哈希覆盖或命能按“整组”误填为单价（1 C/个）导致的报价失真。
 */
export function detectPriceOverrideAnomalies(records = [], overrides = {}, {
  ratioThreshold = OVERRIDE_ANOMALY_RATIO_THRESHOLD,
  now = Date.now()
} = {}) {
  const normalizedOverrides = normalizePriceOverrides(overrides)
  const overrideEntries = Object.entries(normalizedOverrides)
  if (!overrideEntries.length) return []

  const threshold = Math.max(1.01, Number(ratioThreshold) || OVERRIDE_ANOMALY_RATIO_THRESHOLD)
  const marketRecords = convertPricesToChaos(Array.isArray(records) ? records : [], {}, now)
  const marketById = new Map()
  for (const rec of marketRecords) {
    if (!rec?.resourceId || !rec.valid || !(Number(rec.chaosValue) > 0)) continue
    marketById.set(rec.resourceId, rec)
    const catalogEntry = getCraftingResourceById(rec.resourceId)
    if (catalogEntry && !marketById.has(catalogEntry.resourceId)) {
      marketById.set(catalogEntry.resourceId, rec)
    }
  }

  const anomalies = []
  for (const [resourceId, overrideChaos] of overrideEntries) {
    if (resourceId === 'currency:chaos') continue
    const marketRec = marketById.get(resourceId)
    const marketChaosValue = Number(marketRec?.chaosValue)
    if (!(Number.isFinite(marketChaosValue) && marketChaosValue > 0)) continue
    const ratio = overrideChaos / marketChaosValue
    if (ratio > threshold || ratio < (1 / threshold)) {
      const entry = getCraftingResourceById(resourceId)
      const direction = ratio > 1 ? 'higher' : 'lower'
      const factor = Number((ratio > 1 ? ratio : 1 / ratio).toFixed(1))
      const isLifeforce = entry?.category === 'lifeforce'
      const itemName = entry?.nameCn || marketRec?.itemName || resourceId
      const reason = isLifeforce && direction === 'higher'
        ? `当前覆盖价 ${formatCompactPriceC(overrideChaos)} C/个，为实时行情 ${formatCompactPriceC(marketChaosValue)} C/个的 ${factor} 倍（命能按“单个”计价，请确认是否误按整组填写）`
        : (direction === 'higher'
            ? `当前覆盖价 ${formatCompactPriceC(overrideChaos)} C，高于实时行情 ${formatCompactPriceC(marketChaosValue)} C（偏离 ${factor} 倍）`
            : `当前覆盖价 ${formatCompactPriceC(overrideChaos)} C，低于实时行情 ${formatCompactPriceC(marketChaosValue)} C（偏离 ${factor} 倍）`)
      anomalies.push({
        resourceId,
        itemName,
        category: entry?.category || '',
        overrideChaos,
        marketChaosValue: Number(marketChaosValue.toFixed(6)),
        ratio: Number(ratio.toFixed(3)),
        direction,
        factor,
        isLifeforce,
        reason
      })
    }
  }

  return anomalies.sort((a, b) => b.factor - a.factor)
}

function resolveOverrideValue(overrides, resourceId) {
  if (!overrides || typeof overrides !== 'object') return 0
  const direct = Number(overrides[resourceId])
  if (Number.isFinite(direct) && direct > 0) return direct
  const entry = getCraftingResourceById(resourceId)
  if (!entry) return 0
  const canonical = Number(overrides[entry.resourceId])
  if (Number.isFinite(canonical) && canonical > 0) return canonical
  for (const legacyId of entry.legacyIds) {
    const val = Number(overrides[legacyId])
    if (Number.isFinite(val) && val > 0) return val
  }
  return 0
}

export function convertPricesToChaos(records, overrides = {}, now = Date.now()) {
  const normalizedOverrides = normalizePriceOverrides(overrides)
  const marketDivine = findBenchmark(records, 'currency:divine', ['神圣石', 'Divine Orb'], now)
  const marketExalted = findBenchmark(records, 'currency:exalted', ['崇高石', 'Exalted Orb'], now)
  const divineInChaos = resolveOverrideValue(normalizedOverrides, 'currency:divine') || marketDivine
  const exaltedInChaos = resolveOverrideValue(normalizedOverrides, 'currency:exalted') || marketExalted
  return records.map((record) => {
    const health = priceHealth(record, now)
    let marketMultiplier = 1
    if (record.currencyUnit === 'd') marketMultiplier = marketDivine
    if (record.currencyUnit === 'e') marketMultiplier = marketExalted
    const marketChaosValue = record.resourceId === 'currency:chaos'
      ? 1
      : (health.valid && marketMultiplier > 0 ? record.sellAverage * marketMultiplier : null)

    const override = resolveOverrideValue(normalizedOverrides, record.resourceId)
    if (override > 0) {
      return {
        ...record,
        chaosValue: override,
        ...(marketChaosValue > 0 ? { marketChaosValue } : {}),
        valid: true,
        reason: '',
        source: 'override'
      }
    }
    if (record.resourceId === 'currency:chaos') return { ...record, sellAverage: 1, chaosValue: 1, marketChaosValue: 1, valid: true, reason: '', source: 'fixed-chaos' }
    let multiplier = 1
    if (record.currencyUnit === 'd') multiplier = divineInChaos
    if (record.currencyUnit === 'e') multiplier = exaltedInChaos
    if (!health.valid) {
      const displayValue = record.sellAverage > 0 && multiplier > 0 && !String(health.reason).includes('未知计价单位')
        ? record.sellAverage * multiplier
        : null
      return { ...record, chaosValue: displayValue, valid: false, reason: health.reason, source: record.source || 'remote' }
    }
    if (!(multiplier > 0)) return { ...record, chaosValue: null, valid: false, reason: `缺少 ${record.currencyUnit} 基准通货混沌价`, source: 'remote' }
    return { ...record, chaosValue: record.sellAverage * multiplier, ...(marketChaosValue > 0 ? { marketChaosValue } : {}), valid: true, reason: '', warning: health.warning || '', source: record.source || (record.priceField === 'buy_avg' ? 'remote-buy-fallback' : 'remote') }
  })
}

function usableRemoteCount(records, now) {
  return convertPricesToChaos(records, {}, now).filter((record) => record.valid && record.source !== 'fixed-chaos' && record.source !== 'vendor-fallback').length
}

/**
 * 为浮士德盘口常年不挂牌的基础低阶/NPC 通货补充保守参考回退价（priceSource: 'vendor-fallback'）。
 * 仅在存在有效实时行情或非空盘口时兜底；任何盘口实价或用户覆写存在时 100% 优先盘口/覆写，绝不盖过实价。
 */
export function appendVendorFallbackRecords(convertedRecords = [], overrides = {}, { serverId = 'cn' } = {}) {
  const list = Array.isArray(convertedRecords) ? convertedRecords.slice() : []
  const hasUsableMarket = list.some((r) => r?.valid && r.source !== 'vendor-fallback' && r.source !== 'fixed-chaos')
  if (!hasUsableMarket) return list

  const normalizedOverrides = normalizePriceOverrides(overrides)
  const warningText = serverId === 'international'
    ? '国际服市场未挂牌，按基础低阶通货参考回退价计入（可手动覆盖）'
    : '浮士德盘口未挂牌，按基础低阶通货参考回退价计入（可手动覆盖）'
  const indexById = new Map()
  list.forEach((rec, idx) => {
    if (!rec?.resourceId) return
    indexById.set(rec.resourceId, idx)
    const entry = getCraftingResourceById(rec.resourceId)
    if (entry && !indexById.has(entry.resourceId)) {
      indexById.set(entry.resourceId, idx)
    }
  })

  for (const [resourceId, fallbackChaos] of Object.entries(VENDOR_FALLBACK_PRICES_CHAOS)) {
    const overrideVal = resolveOverrideValue(normalizedOverrides, resourceId)
    if (overrideVal > 0) continue

    const existingIdx = indexById.get(resourceId)
    if (existingIdx !== undefined) {
      const existing = list[existingIdx]
      if (existing?.valid && Number(existing.chaosValue) > 0) continue
    }

    const entry = getCraftingResourceById(resourceId)
    const fallbackRecord = {
      resourceId,
      itemName: entry?.nameCn || resourceId,
      sellAverage: fallbackChaos,
      chaosValue: fallbackChaos,
      marketChaosValue: null,
      priceField: 'vendor_fallback',
      currencyUnit: 'c',
      observedAt: '',
      error: false,
      errorInfo: '',
      valid: true,
      reason: '',
      warning: warningText,
      source: 'vendor-fallback',
      priceSource: 'vendor-fallback'
    }
    if (existingIdx !== undefined) {
      list[existingIdx] = fallbackRecord
    } else {
      indexById.set(resourceId, list.length)
      list.push(fallbackRecord)
    }
  }
  return list
}

export function estimateResources(resources, prices, overrides = {}) {
  const converted = convertPricesToChaos(prices, overrides)
  const byId = new Map()
  for (const record of converted) {
    byId.set(record.resourceId, record)
    const entry = getCraftingResourceById(record.resourceId)
    if (entry) {
      if (!byId.has(entry.resourceId)) byId.set(entry.resourceId, record)
      for (const legacyId of entry.legacyIds) {
        if (!byId.has(legacyId)) byId.set(legacyId, record)
      }
    }
  }
  const expandedOverrides = expandPriceMapAliases(overrides)
  const details = resources.map((resource) => {
    const override = Number(expandedOverrides[resource.resourceId])
    const price = override > 0
      ? { chaosValue: override, valid: true, source: 'override', reason: '' }
      : (byId.get(resource.resourceId) || byId.get(resolveCraftingResourceId(resource)))
    if (!price?.valid) return { ...resource, chaosValue: null, subtotalChaos: null, valid: false, reason: price?.reason || '没有公开价格或本地覆盖' }
    return { ...resource, chaosValue: price.chaosValue, subtotalChaos: resource.amount * price.chaosValue, valid: true, source: price.source }
  })
  const invalid = details.filter((entry) => !entry.valid)
  return { valid: invalid.length === 0, totalChaos: invalid.length ? null : details.reduce((sum, entry) => sum + entry.subtotalChaos, 0), details, reasons: invalid.map((entry) => `${entry.resourceName || entry.resourceId}：${entry.reason}`), baseCostChaos: 0 }
}

export function buildPlanPricingContext(snapshot = {}) {
  const rawPriceMap = {}
  const rawPriceSources = {}
  let hasUsableMarket = false
  for (const record of Array.isArray(snapshot?.records) ? snapshot.records : []) {
    if (!record?.resourceId) continue
    const isExplicitValid = typeof record.valid === 'boolean'
      ? record.valid
      : (!record.validationError && Number(record.chaosValue ?? record.sellAverage) > 0)
    const chaosVal = Number(record.chaosValue ?? record.sellAverage)
    if (!isExplicitValid || !(Number.isFinite(chaosVal) && chaosVal > 0)) continue
    rawPriceMap[record.resourceId] = chaosVal
    const src = String(record.priceSource || record.source || '').trim()
    if (src) {
      rawPriceSources[record.resourceId] = src
    }
    if (src !== 'vendor-fallback' && src !== 'fixed-chaos' && !(record.resourceId === 'currency:chaos' && !src)) {
      hasUsableMarket = true
    }
  }
  const normalizedOverrides = normalizePriceOverrides(snapshot?.overrides || {})
  for (const [id, value] of Object.entries(normalizedOverrides)) {
    const num = Number(value)
    if (!(Number.isFinite(num) && num > 0)) continue
    rawPriceMap[id] = num
    rawPriceSources[id] = 'override'
  }
  if (!snapshot?.isolated && hasUsableMarket) {
    const preExpanded = expandPriceMapAliases(rawPriceMap)
    for (const [resourceId, fallbackChaos] of Object.entries(VENDOR_FALLBACK_PRICES_CHAOS)) {
      if (Number(preExpanded[resourceId]) > 0) continue
      rawPriceMap[resourceId] = fallbackChaos
      rawPriceSources[resourceId] = 'vendor-fallback'
    }
  }
  const priceMap = expandPriceMapAliases(rawPriceMap)
  const priceSources = expandPriceSourceAliases(rawPriceSources)
  const dcRate = Number(snapshot?.dcRate) > 0
    ? Number(snapshot.dcRate)
    : (Number(priceMap['currency:divine']) > 0 ? Number(priceMap['currency:divine']) : null)
  return { priceMap, priceSources, dcRate }
}

export class CraftingPriceService {
  constructor({
    storageRoot,
    fetchImpl = fetch,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    server = null,
    getLeague = () => '',
    config = FEEDBACK_CONFIG,
    now = () => Date.now(),
    getRequiredResources = () => [],
    logger = console
  }) {
    this.storageRoot = storageRoot
    this.fetchImpl = fetchImpl
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.defaultPoeNinjaProvider = null
    this.server = server
    this.getLeague = typeof getLeague === 'function' ? getLeague : () => ''
    this.config = config
    this.now = now
    this.getRequiredResources = getRequiredResources
    this.logger = logger
    this.records = []
    this.fetchedAt = 0
    this.lastDcRate = 0
    this.lastLeague = ''
    this.overrides = {}
  }

  serverMode() {
    return this.server?.id === 'international' ? 'international' : 'cn'
  }

  isIsolatedLeague(league = '') {
    if (this.serverMode() === 'international') return false
    return isChallengeCurrencyIsolatedLeague(league)
  }

  setPoeNinjaPriceProvider(provider) {
    if (provider) this.poeNinjaPriceProvider = provider
  }

  _resolvePoeNinjaProvider() {
    if (this.poeNinjaPriceProvider) return this.poeNinjaPriceProvider
    if (!this.defaultPoeNinjaProvider) {
      this.defaultPoeNinjaProvider = new PoeNinjaPriceProvider({
        cacheDir: this.storageRoot ? path.join(this.storageRoot, 'poe-ninja-cache') : '',
        fetchImpl: this.fetchImpl,
        now: this.now
      })
    }
    return this.defaultPoeNinjaProvider
  }

  async _resolveInternationalLeague(explicitLeague = '') {
    const trimmed = String(explicitLeague || '').trim()
    if (trimmed) return trimmed
    if (this.lastLeague) return this.lastLeague
    const urls = [
      'https://poe.ninja/poe1/api/economy/leagues',
      'https://poe.ninja/api/data/getindexstate'
    ]
    for (const url of urls) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      timer.unref?.()
      try {
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        })
        if (res?.ok) {
          const leagues = parsePoeNinjaLeagues(await res.json())
          if (leagues.length) return pickDefaultInternationalLeague(leagues)
        }
      } catch {
        // 回退下一个候选或 Standard
      } finally {
        clearTimeout(timer)
      }
    }
    return 'Standard'
  }

  get cacheFile() { return path.join(this.storageRoot, 'prices.json') }
  get overrideFile() { return path.join(this.storageRoot, 'price-overrides.json') }

  relevantRecords(records = this.records) {
    return filterCraftingPrices(records, this.getRequiredResources())
  }

  async initialize() {
    await mkdir(this.storageRoot, { recursive: true })
    try {
      const cached = JSON.parse(await readFile(this.cacheFile, 'utf8'))
      const cachedServer = cached.serverId || 'cn'
      if (!this.server || cachedServer === this.serverMode()) {
        this.records = (cached.records || []).map((record, index) => ({
          ...normalizePriceRecord(record, index),
          source: record.source,
          validationError: record.validationError || '',
          warning: record.warning || ''
        }))
        this.fetchedAt = Number(cached.fetchedAt) || 0
        this.lastDcRate = Number(cached.dcRate) || 0
        this.lastLeague = String(cached.league || '')
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger?.warn?.('[crafting/priceService] 读取本地价格缓存失败，已回退为空缓存:', error?.message || error)
      }
    }
    try {
      const rawOverrides = JSON.parse(await readFile(this.overrideFile, 'utf8'))
      this.overrides = normalizePriceOverrides(rawOverrides)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger?.warn?.('[crafting/priceService] 读取本地价格覆盖配置失败，已回退为空覆盖:', error?.message || error)
      }
    }
    return this.getSnapshot()
  }

  resolveLeague(league = '') {
    return String(league || this.getLeague?.() || '').trim()
  }

  async _fetchCnPrices({ targetLeague, force }) {
    let rawNormalized = []
    let detectedDcRate = 0
    if (this.cnPriceDbProvider && typeof this.cnPriceDbProvider.fetchCurrencySummary === 'function') {
      const summary = await this.cnPriceDbProvider.fetchCurrencySummary({ league: targetLeague, force })
      if (summary?.isolated) {
        return { isolated: true, records: [], dcRate: 0 }
      }
      rawNormalized = normalizeCnSnapshotPrices(summary)
      if (Number(summary?.divineChaosRate) > 0) {
        detectedDcRate = Number(summary.divineChaosRate)
      }

      // 合并国服价格库众包/仓库类耗材（例如野兽 beast:*、特殊共振器等）
      let catalog = null
      try {
        if (typeof this.cnPriceDbProvider.getCatalog === 'function') {
          catalog = await this.cnPriceDbProvider.getCatalog({ league: targetLeague, force })
        } else if (typeof this.cnPriceDbProvider.getCachedCatalogSync === 'function') {
          catalog = this.cnPriceDbProvider.getCachedCatalogSync(targetLeague)
        } else if (typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
          catalog = await this.cnPriceDbProvider.loadCachedCatalog(targetLeague)
        }
      } catch (error) {
        this.logger?.warn?.('[crafting/priceService] 读取国服价格库扩展目录失败，仅保留浮士德通货快照:', error?.message || error)
      }

      if (catalog && !catalog.isolatedLeague) {
        if (!(detectedDcRate > 0) && Number(catalog.chaosPerDivine) > 0) {
          detectedDcRate = Number(catalog.chaosPerDivine)
        }
        const catalogRecords = normalizeCatalogExactPrices(catalog, {
          sourcePrefix: 'cn-price-db:catalog',
          preferChineseName: true,
          observedAtFallback: summary?.cleanedAt || ''
        })
        rawNormalized = deduplicateRecordsByResourceId([...rawNormalized, ...catalogRecords])
      }
      return { isolated: false, records: rawNormalized, dcRate: detectedDcRate }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await this.fetchImpl(cnPriceSnapshotUrl(this.config), { signal: controller.signal })
      if (!response.ok) throw new Error(`价格服务返回 HTTP ${response.status}`)
      const payload = await response.json()
      rawNormalized = normalizeSummaryPrices(payload)
      if (Number(payload?.currency?.divineChaosRate) > 0) {
        detectedDcRate = Number(payload.currency.divineChaosRate)
      }
      return { isolated: false, records: rawNormalized, dcRate: detectedDcRate }
    } finally {
      clearTimeout(timer)
    }
  }

  async _fetchInternationalPrices({ targetLeague, force }) {
    const effectiveLeague = await this._resolveInternationalLeague(targetLeague)
    const provider = this._resolvePoeNinjaProvider()
    const catalog = await provider.fetchLeaguePrices({ league: effectiveLeague, force })
    const records = normalizePoeNinjaCatalogPrices(catalog, { preferChineseName: true })
    const dcRate = Number(catalog?.chaosPerDivine) > 0 ? Number(catalog.chaosPerDivine) : 0
    return {
      isolated: false,
      league: catalog?.league || effectiveLeague,
      records,
      dcRate
    }
  }

  async refresh({ force = false, league = '' } = {}) {
    const targetLeague = this.resolveLeague(league)
    if (this.isIsolatedLeague(targetLeague)) {
      return this.getSnapshot({ league: targetLeague })
    }
    const sameLeague = !targetLeague || !this.lastLeague || targetLeague === this.lastLeague
    if (!force && sameLeague && this.relevantRecords().length && this.now() - this.fetchedAt < CACHE_TTL_MS) {
      return this.getSnapshot({ league: targetLeague || this.lastLeague })
    }

    let fetched
    if (this.serverMode() === 'international') {
      fetched = await this._fetchInternationalPrices({ targetLeague, force })
    } else {
      fetched = await this._fetchCnPrices({ targetLeague, force })
    }

    if (fetched.isolated) {
      return this.getSnapshot({ league: targetLeague, forceIsolated: true })
    }

    const nextRecords = filterCraftingPrices(fetched.records, this.getRequiredResources())
    const previousValid = usableRemoteCount(this.relevantRecords(), this.now())
    const nextValid = usableRemoteCount(nextRecords, this.now())
    const suspiciousThreshold = Math.max(1, Math.floor(previousValid * 0.3))
    if (previousValid > 0 && nextValid < previousValid && nextValid <= suspiciousThreshold) {
      throw new Error(`价格服务有效价格异常（${previousValid} → ${nextValid}），已保留上次有效缓存`)
    }
    if (!nextRecords.length || nextValid === 0) throw new Error('价格服务没有返回有效价格，已保留上次有效缓存')

    this.records = nextRecords
    this.fetchedAt = this.now()
    this.lastLeague = String(fetched.league || targetLeague || this.lastLeague || '')
    if (Number(fetched.dcRate) > 0) {
      this.lastDcRate = Number(fetched.dcRate)
    }
    await writeFile(this.cacheFile, JSON.stringify({
      serverId: this.serverMode(),
      league: this.lastLeague,
      dcRate: this.lastDcRate || null,
      fetchedAt: this.fetchedAt,
      records: this.records
    }, null, 2))
    return this.getSnapshot({ league: this.lastLeague || targetLeague })
  }

  async setOverride(resourceId, chaosValue) {
    if (!/^[a-zA-Z0-9:_-]+$/.test(resourceId)) throw new Error('资源 ID 无效')
    const value = Number(chaosValue)
    if (!(value > 0)) throw new Error('覆盖价格必须大于 0')
    const entry = getCraftingResourceById(resourceId)
    const canonicalId = entry ? entry.resourceId : resourceId
    if (entry) {
      for (const legacyId of entry.legacyIds) {
        delete this.overrides[legacyId]
      }
    }
    this.overrides[canonicalId] = value
    this.overrides = normalizePriceOverrides(this.overrides)
    await writeFile(this.overrideFile, JSON.stringify(this.overrides, null, 2))
    return this.getSnapshot()
  }

  async removeOverride(resourceId) {
    delete this.overrides[resourceId]
    const entry = getCraftingResourceById(resourceId)
    if (entry) {
      delete this.overrides[entry.resourceId]
      for (const legacyId of entry.legacyIds) {
        delete this.overrides[legacyId]
      }
    }
    this.overrides = normalizePriceOverrides(this.overrides)
    await writeFile(this.overrideFile, JSON.stringify(this.overrides, null, 2))
    return this.getSnapshot()
  }

  _resolveEffectiveDcRate(convertedRecords = [], isolated = false) {
    const manualDivine = resolveOverrideValue(this.overrides, 'currency:divine')
    if (manualDivine > 0) return manualDivine
    if (isolated) return null
    const divineRecord = convertedRecords.find((r) => r.resourceId === 'currency:divine' && r.valid && Number(r.chaosValue) > 0)
    if (divineRecord) return Number(divineRecord.chaosValue)
    if (Number(this.lastDcRate) > 0) return Number(this.lastDcRate)
    return null
  }

  getSnapshot({ league = '', forceIsolated = false } = {}) {
    const serverId = this.serverMode()
    const targetLeague = this.resolveLeague(league) || (serverId === 'international' ? this.lastLeague : '')
    const isolated = forceIsolated || this.isIsolatedLeague(targetLeague)
    const normalizedOverrides = normalizePriceOverrides(this.overrides)
    if (isolated) {
      const overrideRecords = Object.entries(normalizedOverrides)
        .filter(([, value]) => Number(value) > 0)
        .map(([resourceId, value]) => {
          const entry = getCraftingResourceById(resourceId)
          return {
            resourceId,
            itemName: entry?.nameCn || resourceId,
            chaosValue: Number(value),
            valid: true,
            source: 'override',
            reason: '',
            warning: ''
          }
        })
      return {
        fetchedAt: 0,
        serverId,
        isolated: true,
        league: targetLeague,
        dcRate: this._resolveEffectiveDcRate([], true),
        records: overrideRecords,
        overrides: { ...normalizedOverrides },
        overrideAnomalies: [],
        warning: `当前赛季「${targetLeague || '非标准挑战区'}」不套用挑战赛季浮士德通货行情，仅使用本地手动覆盖价格。`
      }
    }
    const relevant = this.relevantRecords()
    const nowTs = this.now()
    const baseConvertedRecords = convertPricesToChaos(relevant, normalizedOverrides, nowTs)
    const convertedRecords = appendVendorFallbackRecords(baseConvertedRecords, normalizedOverrides, { serverId })
    const overrideAnomalies = detectPriceOverrideAnomalies(relevant, normalizedOverrides, { now: nowTs })
    return {
      fetchedAt: this.fetchedAt,
      serverId,
      isolated: false,
      league: targetLeague,
      dcRate: this._resolveEffectiveDcRate(convertedRecords, false),
      records: convertedRecords,
      overrides: { ...normalizedOverrides },
      overrideAnomalies,
      warning: serverId === 'international'
        ? '国际服耗材价格来自 poe.ninja 当前赛季快照，仅供参考；底材成本单独计算。'
        : '国服通货价格来自清洗后的浮士德盘口快照，仅供参考；底材成本未计入。'
    }
  }
}
