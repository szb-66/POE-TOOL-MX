import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { FEEDBACK_CONFIG } from '../feedback/config.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import {
  CLASSIC_INFLUENCE_KEYS,
  buildBaseItemKey,
  normalizeClassicInfluences,
  parseBaseItemKey,
  slugifyBaseTypeEn
} from '../../../shared/stashValuation.js'
import { cnPriceSnapshotUrl } from '../cnPriceDb/cnPriceDbProvider.js'
import { mergeCrowdsourcedMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'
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

const CLASSIC_INFLUENCE_SET = new Set(CLASSIC_INFLUENCE_KEYS)
const BASE_NAMES_CN_URL = new URL('../../assets/crafting-base-names-cn.json', import.meta.url)
const CJK_RE = /[\u3400-\u9fff]/u
const HAS_LATIN_RE = /[A-Za-z]/

let cachedCnToEnBaseMap = null

function loadCnToEnBaseNameMap() {
  if (cachedCnToEnBaseMap) return cachedCnToEnBaseMap
  const map = new Map()
  try {
    const raw = JSON.parse(readFileSync(BASE_NAMES_CN_URL, 'utf8'))
    for (const [enName, cnName] of Object.entries(raw?.byEnName || {})) {
      const cnKey = String(cnName || '').trim()
      if (cnKey && enName && !map.has(cnKey)) {
        map.set(cnKey, enName)
      }
    }
    for (const [sourceId, cnName] of Object.entries(raw?.bySourceId || {})) {
      const cnKey = String(cnName || '').trim()
      if (cnKey && sourceId && !map.has(cnKey)) {
        let decoded = sourceId
        try { decoded = decodeURIComponent(sourceId) } catch { /* ignore */ }
        map.set(cnKey, decoded.replace(/_/g, ' '))
      }
    }
  } catch {
    // ignore missing asset
  }
  cachedCnToEnBaseMap = map
  return cachedCnToEnBaseMap
}

export function extractBaseNamesFromDatasetBase(base) {
  if (!base || typeof base !== 'object') {
    return { baseTypeEn: '', baseTypeCn: '', sourceId: '' }
  }
  const rawName = String(base.name || '').trim()
  const rawDisplay = String(base.displayName || '').trim()
  const rawSourceId = String(base.sourceId || '').trim()

  let baseTypeEn = ''
  if (rawName && HAS_LATIN_RE.test(rawName) && !CJK_RE.test(rawName)) {
    baseTypeEn = rawName
  } else if (rawSourceId && HAS_LATIN_RE.test(rawSourceId)) {
    let decoded = rawSourceId
    try { decoded = decodeURIComponent(rawSourceId) } catch { /* ignore */ }
    baseTypeEn = decoded.replace(/_/g, ' ')
  }

  let baseTypeCn = ''
  if (rawDisplay && CJK_RE.test(rawDisplay)) {
    baseTypeCn = rawDisplay
  } else if (rawName && CJK_RE.test(rawName)) {
    baseTypeCn = rawName
  }

  return { baseTypeEn, baseTypeCn, sourceId: rawSourceId }
}

export function formatPricingSnapshotWarning({ serverId = 'cn', baseCostIncluded = false } = {}) {
  if (baseCostIncluded) {
    return serverId === 'international'
      ? '国际服耗材价格来自 poe.ninja 当前赛季快照，仅供参考；底材参考价已自动计入。'
      : '国服通货价格来自清洗后的浮士德盘口快照，仅供参考；底材参考价已自动计入。'
  }
  return serverId === 'international'
    ? '国际服耗材价格来自 poe.ninja 当前赛季快照，仅供参考；底材成本单独计算。'
    : '国服通货价格来自清洗后的浮士德盘口快照，仅供参考；底材成本未计入。'
}

function normalizeBaseLookupSpec({
  baseTypeEn = '',
  baseTypeCn = '',
  sourceId = '',
  itemLevel = 84,
  influences = [],
  variant = null,
  fractured = false,
  synthesized = false,
  split = false
} = {}) {
  if (fractured || synthesized || split) return null
  if (variant && typeof variant === 'object') {
    const kind = String(variant.kind || '').trim().toLowerCase()
    if (kind === 'fractured' || kind === 'synthesized' || kind === 'eldritch') return null
    if (variant.fracturedTierId || variant.fractured || variant.synthesized || variant.split) return null
    if (Array.isArray(variant.implicits) && variant.implicits.length > 0) return null
  }

  const rawInfList = []
  const appendRawInfs = (src) => {
    if (Array.isArray(src)) {
      for (const item of src) {
        const s = String(item || '').trim().toLowerCase()
        if (s) rawInfList.push(s)
      }
    } else if (typeof src === 'string' && src.trim()) {
      for (const part of src.split(/[+/,\s]+/)) {
        const s = part.trim().toLowerCase()
        if (s) rawInfList.push(s)
      }
    }
  }
  appendRawInfs(influences)
  if (variant && typeof variant === 'object') {
    appendRawInfs(variant.influences)
  }

  // Any non-classic influence (e.g. eldritch / synthesized / fractured) disqualifies standard base pricing
  for (const inf of rawInfList) {
    if (!CLASSIC_INFLUENCE_SET.has(inf)) return null
  }
  const normalizedInfs = normalizeClassicInfluences(rawInfList)
  // Dual-influenced bases must NEVER use single-influence/normal base prices
  if (normalizedInfs.length > 1) return null

  const ilvl = Math.trunc(Number(itemLevel))
  if (!Number.isFinite(ilvl) || ilvl < 84) return null
  const ilvlTiers = ilvl >= 86 ? [86, 84] : [84]

  let resolvedEn = String(baseTypeEn || '').trim()
  const rawCn = String(baseTypeCn || '').trim()
  if (!resolvedEn || CJK_RE.test(resolvedEn)) {
    const src = String(sourceId || '').trim()
    if (src && HAS_LATIN_RE.test(src)) {
      let decoded = src
      try { decoded = decodeURIComponent(src) } catch { /* ignore */ }
      resolvedEn = decoded.replace(/_/g, ' ')
    } else if (rawCn || (resolvedEn && CJK_RE.test(resolvedEn))) {
      const lookupCn = rawCn || resolvedEn
      const mapped = loadCnToEnBaseNameMap().get(lookupCn)
      if (mapped) resolvedEn = mapped
    }
  }

  const slug = resolvedEn && !CJK_RE.test(resolvedEn) ? slugifyBaseTypeEn(resolvedEn) : ''
  const candidateKeys = []
  if (slug) {
    for (const tierIlvl of ilvlTiers) {
      const key = buildBaseItemKey({
        baseTypeEn: resolvedEn,
        minIlvl: tierIlvl,
        influences: normalizedInfs
      })
      if (key) candidateKeys.push({ tierIlvl, key })
    }
  }

  return {
    baseTypeEn: resolvedEn,
    baseTypeCn: rawCn,
    slug,
    itemLevel: ilvl,
    ilvl,
    ilvlTiers,
    influences: normalizedInfs,
    influencesSig: normalizedInfs.join('+'),
    candidateKeys
  }
}

export function lookupBaseCostFromMap(baseSpec = {}, { overrides = {}, basePrices = {}, dcRate = null } = {}) {
  const spec = Array.isArray(baseSpec?.candidateKeys) ? baseSpec : normalizeBaseLookupSpec(baseSpec)
  if (!spec) return null

  const toDivine = (chaos) => (Number(dcRate) > 0 ? Number((chaos / Number(dcRate)).toFixed(4)) : null)

  // 1. User manual overrides ALWAYS take highest priority
  const normalizedOverrides = normalizePriceOverrides(overrides)
  for (const { tierIlvl, key } of spec.candidateKeys) {
    const ov = Number(normalizedOverrides[key])
    if (Number.isFinite(ov) && ov > 0) {
      return {
        itemKey: key,
        chaosValue: Number(ov.toFixed(4)),
        divineValue: toDivine(ov),
        confidence: 'override',
        source: 'override',
        updatedAt: '',
        matchedIlvl: tierIlvl,
        influences: spec.influences
      }
    }
  }

  // 2. Pre-indexed basePrices map
  if (basePrices && typeof basePrices === 'object') {
    for (const { tierIlvl, key } of spec.candidateKeys) {
      const raw = basePrices[key]
      if (!raw) continue
      const chaosVal = typeof raw === 'object' ? Number(raw.chaosValue ?? raw.chaos) : Number(raw)
      if (!Number.isFinite(chaosVal) || chaosVal <= 0) continue
      return {
        itemKey: key,
        chaosValue: Number(chaosVal.toFixed(4)),
        divineValue: (typeof raw === 'object' && Number(raw.divineValue) > 0) ? Number(raw.divineValue) : toDivine(chaosVal),
        confidence: (typeof raw === 'object' && raw.confidence) ? String(raw.confidence) : 'crowdsourced',
        source: (typeof raw === 'object' && raw.source) ? String(raw.source) : 'crowdsourced:base',
        updatedAt: (typeof raw === 'object' && raw.updatedAt) ? String(raw.updatedAt) : '',
        matchedIlvl: tierIlvl,
        influences: spec.influences
      }
    }
  }

  return null
}

const CACHE_TTL_MS = 60 * 60 * 1000
const STALE_MS = 24 * 60 * 60 * 1000
const YESTERDAY_STALE_MS = 48 * 60 * 60 * 1000
const DEFAULT_BEAST_TRADE_MIN_INTERVAL_MS = 1200

/**
 * 核心做装野兽在官方市集目录（catalog.json / catalog.international.json）中的精确名称映射。
 * 用于在价格库（cn-price-db / poe.ninja）缺少野兽报价时，通过已登录的官方市集一口价通道拉取真实行情；
 * 严禁编造估价：未登录、孤立赛季或市集无挂单时保持未定价并沿用现有提示。
 */
export const OPTIMIZER_CORE_BEAST_TRADE_SPECS = Object.freeze([
  Object.freeze({ resourceId: 'beast:wild-bristle-matron', tradeNameCn: '荒野母兽', tradeNameEn: 'Wild Bristle Matron', unique: false, autoQueryOnRefresh: true }),
  Object.freeze({ resourceId: 'beast:craicic-chimeral', tradeNameCn: '深海鸣蛙', tradeNameEn: 'Craicic Croaker', unique: false, autoQueryOnRefresh: true }),
  Object.freeze({ resourceId: 'beast:farric-wolf-alpha', tradeNameCn: '大地巨狼', tradeNameEn: 'Farric Wolf Alpha', unique: false, autoQueryOnRefresh: true }),
  Object.freeze({ resourceId: 'beast:farric-lynx-alpha', tradeNameCn: '大地巨型猞猁', tradeNameEn: 'Farric Lynx Alpha', unique: false, autoQueryOnRefresh: true }),
  Object.freeze({ resourceId: 'beast:the-black-morrigan', tradeNameCn: '黑羽之莫丽根', tradeNameEn: 'Black Mórrigan', unique: true, autoQueryOnRefresh: false }),
  Object.freeze({ resourceId: 'beast:farrul-first-of-the-plains', tradeNameCn: '大地初子 法瑞尔', tradeNameEn: 'Farrul, First of the Plains', unique: false, autoQueryOnRefresh: false }),
  Object.freeze({ resourceId: 'beast:saqawal-first-of-the-sky', tradeNameCn: '苍空初子 萨奇沃', tradeNameEn: 'Saqawal, First of the Sky', unique: false, autoQueryOnRefresh: false }),
  Object.freeze({ resourceId: 'beast:craiceann-first-of-the-deep', tradeNameCn: '深海初子 克林斯昂', tradeNameEn: 'Craiceann, First of the Deep', unique: false, autoQueryOnRefresh: false }),
  Object.freeze({ resourceId: 'beast:fenumus-first-of-the-night', tradeNameCn: '暗夜初子 费努姆斯', tradeNameEn: 'Fenumus, First of the Night', unique: false, autoQueryOnRefresh: false })
])

export function buildCapturedBeastTradeItemText(spec, serverId = 'cn') {
  if (!spec) return ''
  if (serverId === 'international') {
    const rarity = spec.unique ? 'Unique' : 'Rare'
    return `Item Class: Stackable Currency\nRarity: ${rarity}\n${spec.tradeNameEn}\n--------\nRight-click to add this to your bestiary.`
  }
  const rarity = spec.unique ? '传奇' : '稀有'
  return `物品类别: 可堆叠通货\n稀 有 度: ${rarity}\n${spec.tradeNameCn}\n--------\n右击把该物品添加到你的魔物园中。`
}

function defaultWaitMs(ms) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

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

function findSnapshotLeagueBucket(itemsByLeague, targetLeague = '') {
  if (!itemsByLeague || typeof itemsByLeague !== 'object') return null
  const norm = (val) => String(val || '').trim().toLowerCase().replace(/\s+/g, '').replace(/赛季$/u, '')
  const trimmed = String(targetLeague || '').trim()
  if (trimmed) {
    if (itemsByLeague[trimmed] && typeof itemsByLeague[trimmed] === 'object') {
      return { league: trimmed, bucket: itemsByLeague[trimmed] }
    }
    const targetKey = norm(trimmed)
    for (const [key, bucket] of Object.entries(itemsByLeague)) {
      if (!bucket || typeof bucket !== 'object') continue
      if (norm(key) === targetKey) return { league: key, bucket }
    }
    return null
  }
  for (const [key, bucket] of Object.entries(itemsByLeague)) {
    if (!bucket || typeof bucket !== 'object') continue
    if (isChallengeCurrencyIsolatedLeague(key)) continue
    if (Array.isArray(bucket.entries) && bucket.entries.length > 0) {
      return { league: key, bucket }
    }
  }
  return null
}

export function normalizeCnSnapshotPrices(payload, { league = '' } = {}) {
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

  // 兼容反馈后台未来可能下发的专用野兽价格段（snapshot.beasts 或 snapshot.beasts.items）
  const rawBeasts = Array.isArray(payload?.beasts?.items)
    ? payload.beasts.items
    : (Array.isArray(payload?.beasts) ? payload.beasts : [])
  const beastsObservedAt = String(payload?.beasts?.updatedAt || payload?.beasts?.cleanedAt || observedAt)
  let extraIndex = mapped.length
  for (const item of rawBeasts) {
    if (!item || typeof item !== 'object') continue
    const chaosValue = Number(item.chaos ?? item.chaosValue)
    if (!(Number.isFinite(chaosValue) && chaosValue > 0)) continue
    const catalogEntry = resolveCraftingResource({
      resourceId: item.resourceId,
      name: item.name || item.item_name,
      engname: item.engname || item.nameEn
    })
    if (!catalogEntry) continue
    mapped.push({
      ...normalizePriceRecord({
        resourceId: catalogEntry.resourceId,
        itemName: catalogEntry.nameCn || item.name || catalogEntry.nameEn,
        sellAverage: chaosValue,
        priceField: 'sell_avg',
        currencyUnit: 'c',
        observedAt: String(item.observedAt || item.lastObservedAt || beastsObservedAt || new Date().toISOString()),
        error: false,
        errorInfo: ''
      }, extraIndex++),
      source: 'cn-price-db:beast',
      validationError: '',
      warning: item.lowConfidence ? '样本量较低，价格仅供参考' : ''
    })
  }

  // 直接读取快照内 itemsByLeague 众包野兽/耗材价格（确保无 cnPriceDbProvider 的直连降级路径也不漏野兽价）
  const matchedBucket = findSnapshotLeagueBucket(payload?.itemsByLeague, league)
  const rawLeagueEntries = Array.isArray(matchedBucket?.bucket?.entries) ? matchedBucket.bucket.entries : []
  for (const raw of rawLeagueEntries) {
    if (!raw || typeof raw !== 'object') continue
    const chaosValue = Number(raw.chaos ?? raw.chaosValue)
    if (!(Number.isFinite(chaosValue) && chaosValue > 0)) continue
    const catalogEntry = resolveCraftingResource({
      name: raw.name || raw.baseType,
      engname: raw.engname
    })
    if (!catalogEntry || !POE_NINJA_CRAFTING_CATEGORIES.has(catalogEntry.category)) continue
    mapped.push({
      ...normalizePriceRecord({
        resourceId: catalogEntry.resourceId,
        itemName: catalogEntry.nameCn || raw.name || catalogEntry.nameEn,
        sellAverage: chaosValue,
        priceField: 'sell_avg',
        currencyUnit: 'c',
        observedAt: String(raw.lastObservedAt || observedAt || new Date().toISOString()),
        error: false,
        errorInfo: ''
      }, extraIndex++),
      source: 'cn-price-db:crowdsourced',
      validationError: '',
      warning: (Boolean(raw.lowConfidence) || String(raw.confidence || '') === 'low') ? '样本量较低，价格仅供参考' : ''
    })
  }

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

export function estimateResources(resources, prices, overrides = {}, options = {}) {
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

  let resolvedBaseChaos = 0
  let resolvedBaseSource = ''
  let resolvedBaseKey = ''
  let resolvedBaseLabel = String(
    options?.baseName
    || options?.baseSpec?.baseTypeCn
    || options?.baseSpec?.baseTypeEn
    || '底材'
  ).trim()

  const explicitBaseChaos = Number(options?.baseCostChaos)
  if (Number.isFinite(explicitBaseChaos) && explicitBaseChaos > 0) {
    resolvedBaseChaos = Number(explicitBaseChaos.toFixed(4))
    resolvedBaseSource = String(options?.baseCostSource || 'override')
    resolvedBaseKey = String(options?.baseItemKey || 'base:item')
  } else if (options?.baseSpec && typeof options.baseSpec === 'object') {
    const hit = typeof options.lookupBaseCost === 'function'
      ? options.lookupBaseCost(options.baseSpec)
      : lookupBaseCostFromMap(options.baseSpec, {
          overrides,
          basePrices: options.basePrices || {}
        })
    if (hit && Number(hit.chaosValue) > 0) {
      resolvedBaseChaos = Number(hit.chaosValue)
      resolvedBaseSource = String(hit.source || 'crowdsourced:base')
      resolvedBaseKey = String(hit.itemKey || 'base:item')
    }
  }

  if (resolvedBaseChaos > 0) {
    details.push({
      resourceId: resolvedBaseKey || 'base:item',
      resourceName: resolvedBaseLabel,
      amount: 1,
      chaosValue: resolvedBaseChaos,
      subtotalChaos: resolvedBaseChaos,
      valid: true,
      source: resolvedBaseSource,
      isBaseCost: true
    })
  }

  const invalid = details.filter((entry) => !entry.valid)
  return {
    valid: invalid.length === 0,
    totalChaos: invalid.length ? null : details.reduce((sum, entry) => sum + entry.subtotalChaos, 0),
    details,
    reasons: invalid.map((entry) => `${entry.resourceName || entry.resourceId}：${entry.reason}`),
    baseCostChaos: resolvedBaseChaos,
    ...(resolvedBaseSource ? { baseCostSource: resolvedBaseSource } : {})
  }
}

export function buildPlanPricingContext(snapshot = {}, { lookupBaseCost = null, basePrices = null } = {}) {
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

  const resolvedBasePrices = {}
  const ingestBaseMap = (mapObj) => {
    if (!mapObj || typeof mapObj !== 'object') return
    for (const [key, entry] of Object.entries(mapObj)) {
      if (!String(key).startsWith('base:')) continue
      const chaosVal = typeof entry === 'object' ? Number(entry?.chaosValue ?? entry?.chaos) : Number(entry)
      if (!Number.isFinite(chaosVal) || chaosVal <= 0) continue
      resolvedBasePrices[key] = typeof entry === 'object'
        ? { ...entry, itemKey: entry.itemKey || key, chaosValue: Number(chaosVal.toFixed(4)) }
        : { itemKey: key, chaosValue: Number(chaosVal.toFixed(4)), source: 'crowdsourced:base', confidence: 'crowdsourced' }
    }
  }
  ingestBaseMap(snapshot?.basePrices)
  ingestBaseMap(basePrices)
  for (const [key, val] of Object.entries(normalizedOverrides)) {
    if (!key.startsWith('base:')) continue
    const num = Number(val)
    if (Number.isFinite(num) && num > 0) {
      resolvedBasePrices[key] = {
        itemKey: key,
        chaosValue: Number(num.toFixed(4)),
        divineValue: dcRate ? Number((num / dcRate).toFixed(4)) : null,
        confidence: 'override',
        source: 'override',
        updatedAt: ''
      }
    }
  }

  const resolveBaseCost = (baseSpec = {}) => {
    if (typeof lookupBaseCost === 'function') {
      return lookupBaseCost(baseSpec)
    }
    return lookupBaseCostFromMap(baseSpec, {
      overrides: normalizedOverrides,
      basePrices: resolvedBasePrices,
      dcRate
    })
  }

  return { priceMap, priceSources, dcRate, basePrices: resolvedBasePrices, resolveBaseCost }
}

export class CraftingPriceService {
  constructor({
    storageRoot,
    fetchImpl = fetch,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    crowdsourcedPriceProvider = null,
    priceCheckService = null,
    server = null,
    getLeague = () => '',
    config = FEEDBACK_CONFIG,
    now = () => Date.now(),
    waitImpl = defaultWaitMs,
    beastTradeMinIntervalMs = DEFAULT_BEAST_TRADE_MIN_INTERVAL_MS,
    getRequiredResources = () => [],
    logger = console
  }) {
    this.storageRoot = storageRoot
    this.fetchImpl = fetchImpl
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.priceCheckService = priceCheckService
    this.defaultPoeNinjaProvider = null
    this.server = server
    this.getLeague = typeof getLeague === 'function' ? getLeague : () => ''
    this.config = config
    this.now = now
    this.waitImpl = typeof waitImpl === 'function' ? waitImpl : defaultWaitMs
    this.beastTradeMinIntervalMs = Math.max(0, Number(beastTradeMinIntervalMs) || 0)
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

  setCrowdsourcedPriceProvider(provider) {
    if (provider !== undefined) {
      this.crowdsourcedPriceProvider = provider
    }
  }

  setPriceCheckService(priceCheckService) {
    if (priceCheckService !== undefined) {
      this.priceCheckService = priceCheckService
    }
  }

  _readPoeNinjaCatalogSync(league = '') {
    const provider = this.poeNinjaPriceProvider || this.defaultPoeNinjaProvider
    if (!provider) return null
    const mem = provider.memoryCache
    if (mem instanceof Map && mem.size > 0) {
      if (league && mem.has(league)) return mem.get(league)
      return [...mem.values()][0] || null
    }
    if (typeof provider.getCachedCatalogSync === 'function') {
      return provider.getCachedCatalogSync(league) || null
    }
    return null
  }

  _readCrowdsourcedItemsSync(league = '') {
    const mode = this.serverMode()
    const targetLeague = this.resolveLeague(league) || this.lastLeague || ''
    let fromProvider = {}
    if (this.crowdsourcedPriceProvider && typeof this.crowdsourcedPriceProvider.getCachedLeagueItemsSync === 'function') {
      const providerRealm = this.crowdsourcedPriceProvider.realm
      if (!providerRealm || providerRealm === mode) {
        try {
          const sync = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync(targetLeague)
          if (sync?.itemsByKey && typeof sync.itemsByKey === 'object') {
            fromProvider = sync.itemsByKey
          }
        } catch {
          fromProvider = {}
        }
      }
    }
    if (mode === 'cn') {
      const cnCatalog = typeof this.cnPriceDbProvider?.getCachedCatalogSync === 'function'
        ? this.cnPriceDbProvider.getCachedCatalogSync(targetLeague)
        : null
      const fromCnCatalog = cnCatalog?.crowdsourcedByKey && typeof cnCatalog.crowdsourcedByKey === 'object'
        ? cnCatalog.crowdsourcedByKey
        : {}
      return mergeCrowdsourcedMaps(fromProvider, fromCnCatalog)
    }
    return mergeCrowdsourcedMaps(fromProvider, {})
  }

  _collectBasePricesSync(league = '', dcRate = null) {
    const mode = this.serverMode()
    const targetLeague = this.resolveLeague(league) || this.lastLeague || ''
    const out = {}
    const toDivine = (chaos) => (Number(dcRate) > 0 ? Number((chaos / Number(dcRate)).toFixed(4)) : null)

    if (mode === 'international') {
      const catalog = this._readPoeNinjaCatalogSync(targetLeague)
      const basesIdx = catalog?.indexes?.bases
      if (basesIdx && typeof basesIdx === 'object') {
        for (const entries of Object.values(basesIdx)) {
          if (!Array.isArray(entries)) continue
          for (const entry of entries) {
            const key = String(entry?.itemKey || '')
            const chaosVal = Number(entry?.chaosValue)
            if (!key.startsWith('base:') || !(Number.isFinite(chaosVal) && chaosVal > 0)) continue
            out[key] = {
              itemKey: key,
              chaosValue: Number(chaosVal.toFixed(4)),
              divineValue: toDivine(chaosVal),
              confidence: entry.lowConfidence ? 'low' : 'poe.ninja',
              source: 'poe.ninja:base',
              updatedAt: String(catalog.updatedAt || '')
            }
          }
        }
      }
    }

    const crowdItems = this._readCrowdsourcedItemsSync(targetLeague)
    for (const [key, entry] of Object.entries(crowdItems)) {
      if (!key.startsWith('base:')) continue
      const chaosVal = Number(entry?.chaosValue)
      if (!Number.isFinite(chaosVal) || chaosVal <= 0) continue
      if (mode === 'international' && out[key]) continue
      out[key] = {
        itemKey: key,
        chaosValue: Number(chaosVal.toFixed(4)),
        divineValue: Number(entry.divineValue) > 0 ? Number(entry.divineValue) : toDivine(chaosVal),
        confidence: String(entry.confidence || 'crowdsourced'),
        source: 'crowdsourced:base',
        updatedAt: String(entry.updatedAt || '')
      }
    }

    const normalizedOverrides = normalizePriceOverrides(this.overrides)
    for (const [key, val] of Object.entries(normalizedOverrides)) {
      if (!key.startsWith('base:')) continue
      const chaosVal = Number(val)
      if (!Number.isFinite(chaosVal) || chaosVal <= 0) continue
      out[key] = {
        itemKey: key,
        chaosValue: Number(chaosVal.toFixed(4)),
        divineValue: toDivine(chaosVal),
        confidence: 'override',
        source: 'override',
        updatedAt: ''
      }
    }
    return out
  }

  /**
   * 0ms synchronous high-value base cost lookup reusing Item 707 `base:*` keys.
   * - Only supports clean (0 influence) and single classic influence bases at ilvl >= 84.
   * - Returns `null` for fractured / synthesized / split / dual-influence / low-ilvl bases.
   * - For ilvl >= 86, tries `ilvl86` first and falls back to `ilvl84`.
   * - User manual `overrides['base:...']` ALWAYS take highest priority.
   */
  lookupBaseCost({
    baseTypeEn = '',
    baseTypeCn = '',
    sourceId = '',
    itemLevel = 84,
    influences = [],
    variant = null,
    fractured = false,
    synthesized = false,
    split = false,
    league = ''
  } = {}) {
    const spec = normalizeBaseLookupSpec({
      baseTypeEn,
      baseTypeCn,
      sourceId,
      itemLevel,
      influences,
      variant,
      fractured,
      synthesized,
      split
    })
    if (!spec) return null

    const mode = this.serverMode()
    const targetLeague = this.resolveLeague(league) || this.lastLeague || ''
    const manualDivine = resolveOverrideValue(this.overrides, 'currency:divine')
    const dcRate = manualDivine > 0
      ? manualDivine
      : (Number(this.lastDcRate) > 0
          ? Number(this.lastDcRate)
          : (findBenchmark(this.records, 'currency:divine', ['神圣石', 'Divine Orb'], this.now()) || null))
    const toDivine = (chaos) => (Number(dcRate) > 0 ? Number((chaos / Number(dcRate)).toFixed(4)) : null)

    // 1. User manual overrides ALWAYS take highest priority
    const overrideHit = lookupBaseCostFromMap(spec, {
      overrides: this.overrides,
      basePrices: {},
      dcRate
    })
    if (overrideHit) return overrideHit

    // 2. International server: check poe.ninja BaseType catalog first, then international crowdsourced
    if (mode === 'international') {
      const catalog = this._readPoeNinjaCatalogSync(targetLeague)
      const basesList = spec.slug ? catalog?.indexes?.bases?.[spec.slug] : null
      if (Array.isArray(basesList) && basesList.length > 0) {
        for (const tierIlvl of spec.ilvlTiers) {
          const hit = basesList.find((entry) => {
            if (!entry || !(Number(entry.chaosValue) > 0)) return false
            if (Math.trunc(Number(entry.levelRequired)) !== tierIlvl) return false
            const entryInfs = normalizeClassicInfluences(entry.influences || [])
            return entryInfs.join('+') === spec.influencesSig
          })
          if (hit) {
            const chaosValue = Number(Number(hit.chaosValue).toFixed(4))
            return {
              itemKey: hit.itemKey || buildBaseItemKey({ baseTypeEn: spec.baseTypeEn, minIlvl: tierIlvl, influences: spec.influences }),
              chaosValue,
              divineValue: toDivine(chaosValue),
              confidence: hit.lowConfidence ? 'low' : 'poe.ninja',
              source: 'poe.ninja:base',
              updatedAt: String(catalog.updatedAt || ''),
              matchedIlvl: tierIlvl,
              influences: spec.influences
            }
          }
        }
      }
    }

    // 3. Crowdsourced `base:*` lookup (realm-isolated; CN merges crowdsourcedPriceProvider + cnPriceDb.crowdsourcedByKey)
    const crowdItems = this._readCrowdsourcedItemsSync(targetLeague)
    for (const { tierIlvl, key } of spec.candidateKeys) {
      const entry = crowdItems[key]
      const chaosVal = Number(entry?.chaosValue)
      if (!entry || !Number.isFinite(chaosVal) || chaosVal <= 0) continue
      return {
        itemKey: entry.itemKey || key,
        chaosValue: Number(chaosVal.toFixed(4)),
        divineValue: Number(entry.divineValue) > 0 ? Number(entry.divineValue) : toDivine(chaosVal),
        confidence: String(entry.confidence || 'crowdsourced'),
        source: 'crowdsourced:base',
        updatedAt: String(entry.updatedAt || ''),
        matchedIlvl: tierIlvl,
        influences: spec.influences
      }
    }

    // Fallback: match by CN base name when English baseType was unavailable
    if (spec.baseTypeCn) {
      const targetCn = spec.baseTypeCn.replace(/\s+/g, '')
      for (const tierIlvl of spec.ilvlTiers) {
        for (const entry of Object.values(crowdItems)) {
          if (!entry || !String(entry.itemKey || '').startsWith('base:')) continue
          const chaosVal = Number(entry.chaosValue)
          if (!Number.isFinite(chaosVal) || chaosVal <= 0) continue
          const parsed = parseBaseItemKey(entry.itemKey)
          if (!parsed || parsed.minIlvl !== tierIlvl || parsed.influencesSig !== spec.influencesSig) continue
          const entryCn = String(entry.nameZh || '').replace(/\s+/g, '')
          if (entryCn && (entryCn === targetCn || entryCn.startsWith(`${targetCn}(`) || entryCn.startsWith(`${targetCn}（`))) {
            return {
              itemKey: entry.itemKey,
              chaosValue: Number(chaosVal.toFixed(4)),
              divineValue: Number(entry.divineValue) > 0 ? Number(entry.divineValue) : toDivine(chaosVal),
              confidence: String(entry.confidence || 'crowdsourced'),
              source: 'crowdsourced:base',
              updatedAt: String(entry.updatedAt || ''),
              matchedIlvl: tierIlvl,
              influences: spec.influences
            }
          }
        }
      }
    }

    return null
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

  get cacheFile() {
    const release = this.cnPriceDbProvider?.season?.release
    return path.join(this.storageRoot, /^[a-f0-9]{64}$/.test(release) ? 'prices-' + release + '.json' : 'prices.json')
  }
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
    return String(league || this.getLeague?.() || this.cnPriceDbProvider?.season?.leagueId || '').trim()
  }

  async _fetchCnPrices({ targetLeague, force }) {
    let rawNormalized = []
    let detectedDcRate = 0
    if (this.cnPriceDbProvider && typeof this.cnPriceDbProvider.fetchCurrencySummary === 'function') {
      const summary = await this.cnPriceDbProvider.fetchCurrencySummary({ league: targetLeague, force })
      if (summary?.unavailable) {
        this.records = []
        this.lastDcRate = 0
        this.lastLeague = ''
        this.fetchedAt = 0
        await rm(this.cacheFile, { force: true }).catch(() => {})
        return { isolated: true, records: [], dcRate: 0 }
      }
      if (summary?.isolated) {
        return { isolated: true, records: [], dcRate: 0 }
      }
      rawNormalized = normalizeCnSnapshotPrices(summary)
      if (Number(summary?.divineChaosRate) > 0) {
        detectedDcRate = Number(summary.divineChaosRate)
      }

      // 合并国服价格库众包/仓库类耗材（例如野兽 beast:*、特殊共振器等）
      let catalogLeague = targetLeague
      if (!catalogLeague && typeof this.cnPriceDbProvider.listSnapshotLeagues === 'function') {
        const snapLeagues = this.cnPriceDbProvider.listSnapshotLeagues() || []
        const firstActive = snapLeagues.find((l) => l?.name && !isChallengeCurrencyIsolatedLeague(l.name))
        if (firstActive?.name) catalogLeague = firstActive.name
      }
      let catalog = null
      try {
        if (typeof this.cnPriceDbProvider.getCatalog === 'function') {
          catalog = await this.cnPriceDbProvider.getCatalog({ league: catalogLeague, force })
        } else if (typeof this.cnPriceDbProvider.getCachedCatalogSync === 'function') {
          catalog = this.cnPriceDbProvider.getCachedCatalogSync(catalogLeague)
        } else if (typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
          catalog = await this.cnPriceDbProvider.loadCachedCatalog(catalogLeague)
        }
        if (!catalog && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
          catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league: catalogLeague, force: false })
        }
      } catch (error) {
        this.logger?.warn?.('[crafting/priceService] 读取国服价格库扩展目录失败，仅保留浮士德通货快照:', error?.message || error)
      }

      // 若快照包含顶层专用 beasts 段，也同步归并
      const cachedSnap = typeof this.cnPriceDbProvider.getCachedSnapshotSync === 'function'
        ? this.cnPriceDbProvider.getCachedSnapshotSync(catalogLeague)
        : null
      if (cachedSnap && (Array.isArray(cachedSnap.beasts) || Array.isArray(cachedSnap.beasts?.items))) {
        const snapBeasts = normalizeCnSnapshotPrices({ currency: { items: [] }, beasts: cachedSnap.beasts, generatedAt: cachedSnap.generatedAt }, { league: catalogLeague })
        if (snapBeasts.length) {
          rawNormalized = deduplicateRecordsByResourceId([...rawNormalized, ...snapBeasts])
        }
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
      return { isolated: false, league: catalogLeague || targetLeague, records: rawNormalized, dcRate: detectedDcRate }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await this.fetchImpl(cnPriceSnapshotUrl(this.config), { signal: controller.signal })
      if (!response.ok) throw new Error(`价格服务返回 HTTP ${response.status}`)
      const payload = await response.json()
      rawNormalized = (payload && !Array.isArray(payload) && (Number(payload.schemaVersion) === 1 || Array.isArray(payload.currency?.items)))
        ? normalizeCnSnapshotPrices(payload, { league: targetLeague })
        : normalizeSummaryPrices(payload)
      if (Number(payload?.currency?.divineChaosRate) > 0) {
        detectedDcRate = Number(payload.currency.divineChaosRate)
      }
      return { isolated: false, league: targetLeague, records: rawNormalized, dcRate: detectedDcRate }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 经由已登录的官方市集一口价通道（PriceCheckService.quoteInstantMarket）补充价格库缺失的核心做装野兽真实报价。
   * 严禁编造估价：未登录、孤立赛季、网络异常或市集无有效挂单时直接跳过，保持未定价提示。
   */
  async _fetchMissingBeastsFromOfficialTrade({
    existingRecords = [],
    league = '',
    dcRate = 0,
    resourceIds = null
  } = {}) {
    const pc = this.priceCheckService
    if (!pc || typeof pc.quoteInstantMarket !== 'function') return []
    const authStatus = pc.auth?.getStatus?.() || pc.getStatus?.() || {}
    if (!authStatus.authenticated) return []

    const serverId = this.serverMode()
    const effectiveLeague = String(
      league
      || this.resolveLeague('')
      || authStatus.league
      || pc.getStatus?.()?.league
      || ''
    ).trim()
    if (!effectiveLeague || this.isIsolatedLeague(effectiveLeague)) return []

    const nowTs = this.now()
    const validIds = new Set()
    for (const rec of existingRecords) {
      if (!rec?.resourceId) continue
      if (priceHealth(rec, nowTs).valid) validIds.add(rec.resourceId)
    }
    const normalizedOverrides = normalizePriceOverrides(this.overrides)
    for (const [id, val] of Object.entries(normalizedOverrides)) {
      if (Number(val) > 0) validIds.add(id)
    }

    const allowedIds = Array.isArray(resourceIds) && resourceIds.length ? new Set(resourceIds) : null
    const targets = OPTIMIZER_CORE_BEAST_TRADE_SPECS.filter((spec) => {
      if (allowedIds) return allowedIds.has(spec.resourceId) && !validIds.has(spec.resourceId)
      return spec.autoQueryOnRefresh && !validIds.has(spec.resourceId)
    })
    if (!targets.length) return []

    const observedAt = new Date(nowTs).toISOString()
    const fetched = []
    const shouldBreakOnError = (errLike) => {
      const msg = String(errLike?.message || errLike?.code || errLike || '').toLowerCase()
      const status = Number(errLike?.status || errLike?.statusCode || errLike?.response?.status || 0)
      if (status === 429 || status === 401 || status === 403) return true
      return /\b(429|401|403)\b|rate[_\s-]?limit|too\s+many\s+requests|auth[_\s-]?required|unauthorized|forbidden|未登录|登录已失效/.test(msg)
    }
    for (let i = 0; i < targets.length; i += 1) {
      const spec = targets[i]
      if (i > 0 && this.beastTradeMinIntervalMs > 0) {
        await this.waitImpl(this.beastTradeMinIntervalMs)
      }
      try {
        const quoted = await pc.quoteInstantMarket({
          itemText: buildCapturedBeastTradeItemText(spec, serverId),
          league: effectiveLeague,
          exactBase: true,
          dcRateOverride: Number(dcRate) > 0 ? Number(dcRate) : null
        })
        if (
          quoted?.quoteStatus === 'rate_limited'
          || quoted?.quoteStatus === 'auth_required'
          || shouldBreakOnError(quoted?.error || quoted?.message)
        ) {
          this.logger?.warn?.(`[crafting/priceService] 官方市集查询野兽触发限流/认证异常（${quoted?.quoteStatus || quoted?.message || 'unknown'}），立即早停本轮剩余补查`)
          break
        }
        const chaosValue = Number(quoted?.referenceChaos)
        if (quoted?.quoteStatus !== 'ok' || !(Number.isFinite(chaosValue) && chaosValue > 0)) {
          continue
        }
        const catalogEntry = getCraftingResourceById(spec.resourceId)
        const sampleCount = Number(quoted?.sampleCount) || 0
        fetched.push({
          ...normalizePriceRecord({
            resourceId: spec.resourceId,
            itemName: catalogEntry?.nameCn || spec.tradeNameCn,
            sellAverage: Number(chaosValue.toFixed(4)),
            priceField: 'sell_avg',
            currencyUnit: 'c',
            observedAt,
            error: false,
            errorInfo: ''
          }, i),
          source: 'official-trade:beast',
          priceSource: 'official-trade:beast',
          validationError: '',
          warning: sampleCount > 0 && sampleCount < 3 ? '官方市集样本量较低，价格仅供参考' : ''
        })
      } catch (error) {
        this.logger?.warn?.(`[crafting/priceService] 官方市集查询野兽 ${spec.resourceId} 失败，已跳过:`, error?.message || error)
        if (shouldBreakOnError(error)) {
          this.logger?.warn?.('[crafting/priceService] 检测到官方市集 429/401/403 异常，立即早停本轮剩余野兽补查')
          break
        }
      }
    }
    return fetched
  }

  /**
   * 按需向官方市集补查指定野兽资源 ID（含 5 只默认非自动刷新野兽：黑羽之莫丽根与四大初子），
   * 仅在已登录、非孤立赛季且目标尚缺有效价格（亦无手动覆盖）时触发；无挂单/失败严禁编造价格。
   */
  async refreshMissingBeasts(resourceIds = [], { league = '' } = {}) {
    const requested = [...new Set((resourceIds || []).map((id) => String(id || '').trim()).filter((id) => id.startsWith('beast:')))]
    if (!requested.length) return this.getSnapshot({ league })
    const effectiveLeague = String(league || this.resolveLeague('') || this.lastLeague || '').trim()
    if (!effectiveLeague || this.isIsolatedLeague(effectiveLeague)) {
      return this.getSnapshot({ league: effectiveLeague })
    }
    const existing = this.relevantRecords()
    const dcRate = this.lastDcRate || findBenchmark(existing, 'currency:divine', ['神圣石', 'Divine Orb'], this.now()) || 0
    const beastTradeRecords = await this._fetchMissingBeastsFromOfficialTrade({
      existingRecords: existing,
      league: effectiveLeague,
      dcRate,
      resourceIds: requested
    })
    if (beastTradeRecords.length > 0) {
      this.records = filterCraftingPrices(
        deduplicateRecordsByResourceId([...this.records, ...beastTradeRecords]),
        this.getRequiredResources()
      )
      if (this.cacheFile) {
        await writeFile(this.cacheFile, JSON.stringify({
          serverId: this.serverMode(),
          league: this.lastLeague || effectiveLeague,
          dcRate: this.lastDcRate || null,
          fetchedAt: this.fetchedAt || this.now(),
          records: this.records
        }, null, 2)).catch(() => null)
      }
    }
    return this.getSnapshot({ league: effectiveLeague })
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
    const sameLeague = !targetLeague || targetLeague === this.lastLeague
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

    let nextRecords = filterCraftingPrices(fetched.records, this.getRequiredResources())
    const effectiveLeagueForTrade = String(fetched.league || targetLeague || this.lastLeague || '').trim()
    const effectiveDcRate = Number(fetched.dcRate) > 0
      ? Number(fetched.dcRate)
      : (findBenchmark(nextRecords, 'currency:divine', ['神圣石', 'Divine Orb'], this.now()) || (sameLeague ? this.lastDcRate : 0) || 0)
    const beastTradeRecords = await this._fetchMissingBeastsFromOfficialTrade({
      existingRecords: nextRecords,
      league: effectiveLeagueForTrade,
      dcRate: effectiveDcRate
    })
    if (beastTradeRecords.length > 0) {
      nextRecords = filterCraftingPrices(
        deduplicateRecordsByResourceId([...nextRecords, ...beastTradeRecords]),
        this.getRequiredResources()
      )
    }
    const previousValid = sameLeague ? usableRemoteCount(this.relevantRecords(), this.now()) : 0
    const nextValid = usableRemoteCount(nextRecords, this.now())
    const suspiciousThreshold = Math.max(1, Math.floor(previousValid * 0.3))
    if (previousValid > 0 && nextValid < previousValid && nextValid <= suspiciousThreshold) {
      throw new Error(`价格服务有效价格异常（${previousValid} → ${nextValid}），已保留上次有效缓存`)
    }
    if (!nextRecords.length || nextValid === 0) throw new Error('价格服务没有返回有效价格，已保留上次有效缓存')

    this.records = nextRecords
    this.fetchedAt = this.now()
    this.lastLeague = String(fetched.league || targetLeague || this.lastLeague || '')
    if (!sameLeague) this.lastDcRate = 0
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

  getSnapshot({ league = '', forceIsolated = false, baseCostIncluded = false } = {}) {
    const serverId = this.serverMode()
    const targetLeague = this.resolveLeague(league) || (serverId === 'international' ? this.lastLeague : '')
    const isolated = forceIsolated || this.isIsolatedLeague(targetLeague) ||
      Boolean(targetLeague && this.lastLeague && targetLeague !== this.lastLeague)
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
      const isolatedDcRate = this._resolveEffectiveDcRate([], true)
      return {
        fetchedAt: 0,
        serverId,
        isolated: true,
        league: targetLeague,
        dcRate: isolatedDcRate,
        records: overrideRecords,
        overrides: { ...normalizedOverrides },
        basePrices: this._collectBasePricesSync(targetLeague, isolatedDcRate),
        overrideAnomalies: [],
        warning: `当前赛季「${targetLeague || '非标准挑战区'}」不套用挑战赛季浮士德通货行情，仅使用本地手动覆盖价格。`
      }
    }
    const relevant = this.relevantRecords()
    const nowTs = this.now()
    const baseConvertedRecords = convertPricesToChaos(relevant, normalizedOverrides, nowTs)
    const convertedRecords = appendVendorFallbackRecords(baseConvertedRecords, normalizedOverrides, { serverId })
    const overrideAnomalies = detectPriceOverrideAnomalies(relevant, normalizedOverrides, { now: nowTs })
    const effectiveDcRate = this._resolveEffectiveDcRate(convertedRecords, false)
    const basePrices = this._collectBasePricesSync(targetLeague, effectiveDcRate)
    return {
      fetchedAt: this.fetchedAt,
      serverId,
      isolated: false,
      league: targetLeague,
      dcRate: effectiveDcRate,
      records: convertedRecords,
      overrides: { ...normalizedOverrides },
      basePrices,
      overrideAnomalies,
      warning: formatPricingSnapshotWarning({ serverId, baseCostIncluded })
    }
  }
}
