import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import {
  BOSS_PROFIT_CATALOG,
  collectCatalogPricingItems,
  findBossVariantById
} from '../../../shared/bossProfitCatalog.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { normalizeNameKey } from '../stashValuation/priceProvider.js'
import {
  resolveTradeStatusOption,
  summarizeMarketListings,
  waitWithAbort
} from '../valuableBases/marketPricing.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import {
  buildStandardItemKey,
  computeObservationPriceStats,
  isHighVarianceUnique
} from '../cnPriceDb/observationReporter.js'
import { mergeCrowdsourcedMaps, mergeEmptyMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'
import {
  UNIQUE_ITEM_PLACEHOLDER_ID,
  safeUniqueItemImageId,
  uniqueItemImageUrl
} from '../priceCheck/uniqueItemSnapshotCore.js'

export const BOSS_PROFIT_TRADE_CACHE_TTL_MS = 30 * 60 * 1000
export const BOSS_PROFIT_EMPTY_RESULT_TTL_MS = 30 * 60 * 1000
const DEFAULT_MAX_AUTO_PACE_WAIT_MS = 12_000
const DEFAULT_SINGLE_ITEM_TIMEOUT_MS = 30_000
const DEFAULT_BATCH_TIMEOUT_MS = 90_000
const THREAD_OF_HOPE_RING_STAT_ID = 'explicit.stat_3642528642'
const THREAD_OF_HOPE_MASSIVE_OPTION = 5
const STRICT_TRADE_ONLY_POLICIES = new Set(['trade_unidentified', 'trade_special'])
// 天生掉落即必然已腐化的未鉴定盲盒暗金（若误传 corrupted: false 会 100% 返回 0 挂单）
export const INHERENTLY_CORRUPTED_UNID_KEYS = Object.freeze(new Set([
  'unid:impossible-escape',
  'unid:forbidden-flesh',
  'unid:forbidden-flame',
  'unid:skin-of-the-lords',
  'unid:voices',
  'unid:megalomaniac',
  'unid:split-personality',
  'unid:the-adorned'
]))
// 天生必然已腐化的常规暗金（如 4 奇珍拼合的临峰）
export const INHERENTLY_CORRUPTED_UNIQUE_KEYS = Object.freeze(new Set([
  'unique:the-utmost'
]))
const T17_SHARED_CROWDSOURCED_KEYS = Object.freeze([
  'map:ziggurat',
  'map:abomination',
  'map:citadel',
  'map:sanctuary',
  'map:fortress',
  'map:nightmare',
  'map:normal:梦魇地图:t0',
  'map:normal:nightmare map:t0'
])
const DEFAULT_COLD_START_BACKFILL_MAX_ITEMS = 6
const DEFAULT_COLD_START_BACKFILL_DELAY_MS = 1500
const COLD_START_USER_IDLE_MS = 15_000

export function isLikelyCurrencyExchangeItem(item, serverId = 'cn') {
  if (!item || typeof item !== 'object') return false
  return serverId === 'cn' && String(item.pricingPolicy || 'catalog_exact') === 'catalog_exact' && !item.tradeFilter?.kind
}

function isAbortLikeError(error) {
  return Boolean(error && (error.name === 'AbortError' || error.code === 'ABORT_ERR' || error.code === 'CANCELLED'))
}

function runWithAbortAndTimeout(taskFn, { signal = null, timeoutMs = 0, timeoutMessage = '本服市集核价超时，请稍后重试' } = {}) {
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 0
  if (signal?.aborted) {
    return Promise.reject(signal.reason || new DOMException('已取消核价', 'AbortError'))
  }
  const innerController = new AbortController()
  const onParentAbort = () => {
    try {
      innerController.abort(signal?.reason || new DOMException('已取消核价', 'AbortError'))
    } catch {
      // ignore
    }
  }
  signal?.addEventListener?.('abort', onParentAbort, { once: true })

  let timer = null
  let settled = false
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener?.('abort', onParentAbort)
    }
    const finishResolve = (value) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const finishReject = (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    if (effectiveTimeout > 0) {
      timer = setTimeout(() => {
        const timeoutErr = new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, timeoutMessage, { timeout: true })
        try {
          innerController.abort(timeoutErr)
        } catch {
          // ignore
        }
        finishReject(timeoutErr)
      }, effectiveTimeout)
      timer.unref?.()
    }

    Promise.resolve()
      .then(() => taskFn(innerController.signal))
      .then(finishResolve, finishReject)
  })
}

export function stripDisplayQualifier(name = '') {
  return String(name || '')
    .replace(/[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+)[^）)]*[）)]/gi, '')
    .trim()
}

function positiveNumber(val) {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function buildLookupNameCandidates(item) {
  const names = []
  const addKey = (val) => {
    const key = normalizeNameKey(val)
    if (key && !names.includes(key)) names.push(key)
  }
  const addVariants = (raw) => {
    const clean = String(raw || '').trim()
    if (!clean) return
    const forms = [
      clean,
      clean.replace(/（/g, '(').replace(/）/g, ')'),
      clean.replace(/\(/g, '（').replace(/\)/g, '）')
    ]
    for (const form of forms) {
      addKey(form)
      const noApostrophe = form.replace(/['’]/g, '')
      if (noApostrophe !== form) addKey(noApostrophe)
    }
  }
  const push = (val) => {
    const clean = String(val || '').trim()
    if (!clean) return
    addVariants(clean)
    const stripped = stripDisplayQualifier(clean)
    if (stripped && stripped !== clean) {
      addVariants(stripped)
    }
  }
  push(item?.nameEn)
  push(item?.nameCn)
  for (const alias of item?.aliasesEn || []) push(alias)
  for (const alias of item?.aliasesCn || []) push(alias)
  return names
}

function toUniqueEnglishSlug(value = '') {
  return String(value || '')
    .trim()
    .replace(/['’]/g, '')
    .replace(/\s+/g, '_')
    .toLowerCase()
}

export function buildUniqueItemIconIndex(uniqueItemCatalog) {
  const byCn = new Map()
  const bySlug = new Map()
  for (const entry of uniqueItemCatalog?.items || []) {
    if (!entry || typeof entry !== 'object') continue
    const imageId = safeUniqueItemImageId(entry.imageId)
    if (imageId === UNIQUE_ITEM_PLACEHOLDER_ID || imageId !== entry.imageId) continue
    const cn = String(entry.name || '').trim()
    const slug = toUniqueEnglishSlug(entry.englishSlug || '')
    const record = {
      imageId,
      baseType: String(entry.baseType || '').trim()
    }
    if (cn) {
      if (!byCn.has(cn)) byCn.set(cn, [])
      byCn.get(cn).push(record)
    }
    if (slug) {
      if (!bySlug.has(slug)) bySlug.set(slug, [])
      bySlug.get(slug).push(record)
    }
  }
  return { byCn, bySlug }
}

export function pickUniqueSnapshotIcon(item, uniqueIconIndex) {
  if (!item || !uniqueIconIndex) return ''
  const cnCandidates = []
  const slugCandidates = []
  const pushCn = (val) => {
    const clean = stripDisplayQualifier(val)
    if (clean && !cnCandidates.includes(clean)) cnCandidates.push(clean)
  }
  const pushSlug = (val) => {
    const slug = toUniqueEnglishSlug(stripDisplayQualifier(val))
    if (slug && !slugCandidates.includes(slug)) slugCandidates.push(slug)
  }

  pushCn(item.nameCn)
  for (const alias of item.aliasesCn || []) pushCn(alias)
  pushSlug(item.nameEn)
  for (const alias of item.aliasesEn || []) pushSlug(alias)

  const pool = []
  for (const cn of cnCandidates) {
    const hits = uniqueIconIndex.byCn.get(cn)
    if (hits?.length) pool.push(...hits)
  }
  for (const slug of slugCandidates) {
    const hits = uniqueIconIndex.bySlug.get(slug)
    if (hits?.length) pool.push(...hits)
  }
  if (!pool.length) return ''

  const baseTypeCn = String(item.baseTypeCn || '').trim()
  const exactBase = baseTypeCn ? pool.find((entry) => entry.baseType === baseTypeCn) : null
  const picked = exactBase || pool[0]
  return picked?.imageId ? uniqueItemImageUrl(picked.imageId) : ''
}

function pickIconFromCatalog(item, catalog) {
  if (!catalog?.indexes) return ''
  const candidates = buildLookupNameCandidates(item)
  const { exactByName = {}, uniques = {}, gems = {}, maps = {}, uniqueMaps = {} } = catalog.indexes
  const baseCandidates = [normalizeNameKey(item?.baseTypeEn), normalizeNameKey(item?.baseTypeCn)].filter(Boolean)

  for (const key of candidates) {
    if (exactByName[key]?.icon) return String(exactByName[key].icon).trim()
    for (const bk of baseCandidates) {
      const composite = uniques[`${key}::${bk}`]
      if (Array.isArray(composite) && composite[0]?.icon) return String(composite[0].icon).trim()
    }
    if (Array.isArray(uniques[key]) && uniques[key][0]?.icon) return String(uniques[key][0].icon).trim()
    if (Array.isArray(gems[key]) && gems[key][0]?.icon) return String(gems[key][0].icon).trim()
    if (Array.isArray(uniqueMaps[key]) && uniqueMaps[key][0]?.icon) return String(uniqueMaps[key][0].icon).trim()
    if (Array.isArray(maps[key]) && maps[key][0]?.icon) return String(maps[key][0].icon).trim()
  }
  if (item?.tradeFilter?.kind === 'map_t17') {
    for (const bk of baseCandidates) {
      if (exactByName[bk]?.icon) return String(exactByName[bk].icon).trim()
      if (Array.isArray(maps[bk]) && maps[bk][0]?.icon) return String(maps[bk][0].icon).trim()
    }
  }
  return ''
}

/**
 * 从 L1 共享价格库匹配单件 Boss 物品价格：
 * - `trade_unidentified` / `trade_special` 严禁返回 poe.ninja / 众包已鉴定低价；
 * - `catalog_gem_lv1` 严格按 `gemLevel === 1 && !corrupted` 过滤，绝不混入 Lv5 腐化价；
 * - `catalog_unique` 排除腐化与 5/6 连高价变体。
 */
export function matchCatalogPriceForItem(item, catalog, { serverId = 'cn' } = {}) {
  if (!item || !catalog?.indexes) return null
  const policy = String(item.pricingPolicy || 'catalog_exact')
  if (STRICT_TRADE_ONLY_POLICIES.has(policy)) {
    return null
  }

  const candidates = buildLookupNameCandidates(item)
  const {
    exactByName = {},
    uniques = {},
    uniqueMaps = {},
    gems = {},
    maps = {}
  } = catalog.indexes

  const formatHit = (entry) => {
    const val = positiveNumber(entry?.chaosValue)
    if (!val) return null
    return {
      chaosValue: Number(val.toFixed(4)),
      source: 'catalog',
      provider: String(catalog.provider || entry.source || (serverId === 'cn' ? 'cn-price-db' : 'poe.ninja')),
      icon: String(entry.icon || ''),
      listingCount: entry.listingCount ?? null,
      updatedAt: String(catalog.updatedAt || '')
    }
  }

  if (policy === 'catalog_exact') {
    const lookupKeys = item.tradeFilter?.kind === 'map_t17'
      ? [...new Set([
          ...candidates,
          normalizeNameKey(item.baseTypeEn),
          normalizeNameKey(item.baseTypeCn)
        ].filter(Boolean))]
      : candidates

    for (const key of lookupKeys) {
      if (exactByName[key]) {
        const hit = formatHit(exactByName[key])
        if (hit) return hit
      }
    }
    if (item.tradeFilter?.kind === 'unique_map') {
      for (const key of candidates) {
        const list = (Array.isArray(uniqueMaps[key]) && uniqueMaps[key].length)
          ? uniqueMaps[key]
          : (Array.isArray(maps[key]) && maps[key].length ? maps[key] : null)
        if (list) {
          const clean = list.filter((e) => !e.corrupted)
          const picked = (clean.length ? clean : list).slice().sort((a, b) => (a.chaosValue || 0) - (b.chaosValue || 0))[0]
          const hit = formatHit(picked)
          if (hit) return hit
        }
      }
    }
    if (item.tradeFilter?.kind === 'map_t17') {
      for (const key of lookupKeys) {
        const list = maps[key]
        if (Array.isArray(list) && list.length) {
          // 3.30 梦魇地图已移除 Map Tier 属性（poe.ninja 为 t0 / null，众包或历史库可能为 null / 0 / 17），
          // 排除 T1~T16 普通地图，优先未腐化且样本数最多的权威条目。
          const validTier = list.filter((e) => e.mapTier == null || Number(e.mapTier) === 0 || Number(e.mapTier) === 17)
          const cleanValid = validTier.filter((e) => !e.corrupted)
          const cleanAny = list.filter((e) => !e.corrupted)
          const pool = cleanValid.length
            ? cleanValid
            : (validTier.length ? validTier : (cleanAny.length ? cleanAny : list))
          const picked = pool.slice().sort((a, b) => (b.listingCount || 0) - (a.listingCount || 0))[0]
          const hit = formatHit(picked)
          if (hit) return hit
        }
      }
    }
    return null
  }

  if (policy === 'catalog_unique') {
    const baseCandidates = [normalizeNameKey(item.baseTypeEn), normalizeNameKey(item.baseTypeCn)].filter(Boolean)
    const compositeKeys = []
    for (const nk of candidates) {
      for (const bk of baseCandidates) {
        compositeKeys.push(`${nk}::${bk}`)
      }
    }
    for (const key of [...compositeKeys, ...candidates]) {
      const list = uniques[key]
      if (!Array.isArray(list) || !list.length) continue
      const uncorruptedLowLinks = list.filter((e) => !e.corrupted && (Number(e.links) || 0) < 5)
      const lowLinks = uncorruptedLowLinks.length
        ? uncorruptedLowLinks
        : list.filter((e) => (Number(e.links) || 0) < 5)
      let pool = lowLinks
      if (!pool.length) {
        // 仅当 < 5 连集合为空（如天生固定 6 连的忠诚之肤 Skin of the Loyal）时，回退至未腐化全量，再回退全量取最低价。
        const uncorruptedAny = list.filter((e) => !e.corrupted)
        pool = uncorruptedAny.length ? uncorruptedAny : list
      }
      if (!pool.length) continue
      const picked = pool.slice().sort((a, b) => (a.chaosValue || 0) - (b.chaosValue || 0))[0]
      const hit = formatHit(picked)
      if (hit) return hit
    }
    return null
  }

  if (policy === 'catalog_gem_lv1') {
    for (const key of candidates) {
      const list = gems[key]
      if (!Array.isArray(list) || !list.length) continue
      // 严格限定 Lv1 且未腐化，绝不混入 Lv5 或腐化强辅价格
      const strictLv1 = list.filter((e) => Number(e.gemLevel) === 1 && !e.corrupted)
      if (!strictLv1.length) continue
      const zeroQual = strictLv1.filter((e) => e.gemQuality == null || Number(e.gemQuality) === 0)
      const pool = zeroQual.length ? zeroQual : strictLv1
      const picked = pool.slice().sort((a, b) => (a.chaosValue || 0) - (b.chaosValue || 0))[0]
      const hit = formatHit(picked)
      if (hit) return hit
    }
    return null
  }

  return null
}

/**
 * 从服务端双服共享众包快照按 itemKey 精确匹配单件 Boss 物品价格：
 * - 13 项未鉴定盲盒（`unid:*`）与希望之线特例（`special:*`）严格只匹配精确 `itemKey`，绝不回退已鉴定普通暗金价；
 * - 3.30 5 张 T17 梦魇地图共享同一底材，命中任一 T17 共享 key 即同步生效。
 */
export function matchCrowdsourcedPriceForItem(item, crowdsourcedByKey, { serverId = 'cn' } = {}) {
  if (!item || !crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  const itemKey = String(item.itemKey || '').trim()
  if (!itemKey) return null

  let entry = crowdsourcedByKey[itemKey] || null
  if (!entry && item.tradeFilter?.kind === 'map_t17') {
    for (const sharedKey of T17_SHARED_CROWDSOURCED_KEYS) {
      if (crowdsourcedByKey[sharedKey]) {
        entry = crowdsourcedByKey[sharedKey]
        break
      }
    }
  }
  if (!entry || typeof entry !== 'object') return null

  const chaosValue = positiveNumber(entry.chaosValue ?? entry.chaos)
  if (!chaosValue) return null

  return {
    chaosValue: Number(chaosValue.toFixed(4)),
    source: 'crowdsourced',
    provider: `${serverId}-crowdsourced`,
    icon: '',
    listingCount: entry.sellerCount ?? null,
    reporterCount: entry.reporterCount ?? null,
    confidence: String(entry.confidence || 'crowdsourced'),
    updatedAt: String(entry.updatedAt || '')
  }
}

/**
 * 从价格库近期空单映射中按 itemKey（含 T17 共享键）匹配「近期已查无挂单」状态。
 */
export function matchEmptyStatusForItem(item, emptyByKey, { serverId = 'cn', nowMs = Date.now() } = {}) {
  if (!item || !emptyByKey || typeof emptyByKey !== 'object') return null
  const itemKey = String(item.itemKey || '').trim()
  if (!itemKey) return null

  let entry = emptyByKey[itemKey] || null
  if (!entry && item.tradeFilter?.kind === 'map_t17') {
    for (const sharedKey of T17_SHARED_CROWDSOURCED_KEYS) {
      if (emptyByKey[sharedKey]) {
        entry = emptyByKey[sharedKey]
        break
      }
    }
  }
  if (!entry || typeof entry !== 'object') return null
  const expiresAt = String(entry.expiresAt || '').trim()
  if (expiresAt) {
    const expMs = Date.parse(expiresAt)
    if (Number.isFinite(expMs) && expMs <= nowMs) return null
  }
  const checkedAt = String(entry.checkedAt || entry.updatedAt || '').trim()
  return {
    chaosValue: null,
    source: 'no_listings',
    provider: `${serverId}-crowdsourced`,
    icon: '',
    listingCount: 0,
    totalListings: 0,
    tradeUrl: '',
    checkedAt,
    updatedAt: checkedAt,
    expiresAt,
    emptyCount: Number(entry.emptyCount) > 0 ? Math.trunc(Number(entry.emptyCount)) : 1,
    likelyCurrencyExchange: Boolean(entry.likelyCurrencyExchange),
    message: String(entry.message || '')
  }
}

/**
 * 构造本服官方 Trade API 查询载荷：
 * - `trade_unidentified`: `identified: false`, `corrupted: false`（守望之眼附带 ilvl 过滤）
 * - `catalog_gem_lv1`: `gem_level: { min: 1, max: 1 }`, `corrupted: false`
 * - `trade_special`: 希望之线区分 Massive Ring（option: 5）与非 Massive Ring（not 组）
 */
export function buildBossItemTradeQuery(item, { serverId = 'cn' } = {}) {
  if (!item || typeof item !== 'object') {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效的 Boss 物品定义')
  }

  const isCn = serverId === 'cn'
  const queryName = stripDisplayQualifier(isCn ? (item.nameCn || item.nameEn) : (item.nameEn || item.nameCn))
  const queryBaseType = String(isCn ? (item.baseTypeCn || '') : (item.baseTypeEn || '')).trim()
  if (!queryName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '物品名称无效，无法构造市集查询')
  }

  const policy = String(item.pricingPolicy || 'catalog_exact')
  // 双服官方 Trade API 均原生支持 trade_filters.price = 'chaos_divine' 与 collapse = 'true'：
  // 防止前 10 条低价被幻色石等冷门通货或单卖家钓鱼挂单霸占导致无法换算 C/D 价格。
  const filters = {
    trade_filters: {
      filters: {
        collapse: { option: 'true' },
        price: { option: 'chaos_divine' }
      }
    }
  }
  const stats = [{ type: 'and', filters: [] }]
  const query = {
    status: { option: resolveTradeStatusOption(serverId) },
    stats
  }

  if (policy === 'trade_unidentified') {
    query.name = queryName
    if (queryBaseType) query.type = queryBaseType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    const isInherentlyCorrupted = item.tradeFilter?.corrupted === true
      || (item.tradeFilter?.corrupted !== false && INHERENTLY_CORRUPTED_UNID_KEYS.has(String(item.itemKey || '')))
    const misc = {
      identified: { option: 'false' },
      corrupted: { option: isInherentlyCorrupted ? 'true' : 'false' }
    }
    if (Number(item.tradeFilter?.ilvlMin) > 0 || Number(item.tradeFilter?.ilvlMax) > 0) {
      misc.ilvl = {
        ...(Number(item.tradeFilter?.ilvlMin) > 0 ? { min: Number(item.tradeFilter.ilvlMin) } : {}),
        ...(Number(item.tradeFilter?.ilvlMax) > 0 ? { max: Number(item.tradeFilter.ilvlMax) } : {})
      }
    }
    filters.misc_filters = { filters: misc }
  } else if (policy === 'catalog_gem_lv1') {
    query.type = queryName
    filters.misc_filters = {
      filters: {
        gem_level: { min: 1, max: 1 },
        corrupted: { option: 'false' }
      }
    }
  } else if (policy === 'trade_special') {
    query.name = queryName
    if (queryBaseType) query.type = queryBaseType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.misc_filters = {
      filters: {
        identified: { option: 'true' },
        corrupted: { option: 'false' }
      }
    }
    const kind = String(item.tradeFilter?.kind || '')
    if (kind === 'thread_of_hope_massive') {
      query.stats = [{
        type: 'and',
        filters: [{
          id: THREAD_OF_HOPE_RING_STAT_ID,
          value: { option: THREAD_OF_HOPE_MASSIVE_OPTION },
          disabled: false
        }]
      }]
    } else if (kind === 'thread_of_hope_non_massive') {
      query.stats = [
        { type: 'and', filters: [] },
        {
          type: 'not',
          filters: [{
            id: THREAD_OF_HOPE_RING_STAT_ID,
            value: { option: THREAD_OF_HOPE_MASSIVE_OPTION },
            disabled: false
          }]
        }
      ]
    }
  } else if (policy === 'catalog_unique') {
    query.name = queryName
    if (queryBaseType) query.type = queryBaseType
    const isInherentlyCorrupted = item.tradeFilter?.corrupted === true
      || (item.tradeFilter?.corrupted !== false && INHERENTLY_CORRUPTED_UNIQUE_KEYS.has(String(item.itemKey || '')))
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.misc_filters = { filters: { corrupted: { option: isInherentlyCorrupted ? 'true' : 'false' } } }
  } else if (item.tradeFilter?.kind === 'unique_map') {
    query.name = queryName
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
  } else if (item.tradeFilter?.kind === 'map_t17') {
    // 3.30 异界改版后 5 张 T17 统一使用「梦魇地图 / Nightmare Map」底材且无 Map Tier 属性，
    // 附加 map_filters.map_tier=17 会导致双服官方市集返回 0 挂单，故按底材 + 地图分类 + 未腐化查询。
    query.type = queryBaseType || queryName
    filters.type_filters = { filters: { category: { option: 'map' } } }
    filters.misc_filters = { filters: { corrupted: { option: 'false' } } }
  } else {
    query.type = queryName
  }

  if (Object.keys(filters).length > 0) {
    query.filters = filters
  }

  return { query, sort: { price: 'asc' } }
}

export class BossProfitService {
  constructor({
    server = getServer('cn'),
    cacheFile = '',
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    crowdsourcedPriceProvider = null,
    tradeClient = null,
    auth = null,
    priceCheckService = null,
    getLeague = null,
    getDefaultIntlLeague = null,
    observationReporter = null,
    backfillReporter = null,
    uniqueItemImages = null,
    uniqueItemCatalog = null,
    tradeCacheTtlMs = BOSS_PROFIT_TRADE_CACHE_TTL_MS,
    emptyResultTtlMs = BOSS_PROFIT_EMPTY_RESULT_TTL_MS,
    maxAutoPaceWaitMs = DEFAULT_MAX_AUTO_PACE_WAIT_MS,
    singleItemTimeoutMs = DEFAULT_SINGLE_ITEM_TIMEOUT_MS,
    batchTimeoutMs = DEFAULT_BATCH_TIMEOUT_MS,
    coldStartBackfillMaxItems = DEFAULT_COLD_START_BACKFILL_MAX_ITEMS,
    coldStartBackfillDelayMs = DEFAULT_COLD_START_BACKFILL_DELAY_MS,
    waitImpl = waitWithAbort,
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server?.id || 'cn')
    this.cacheFile = String(cacheFile || '')
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.tradeClient = tradeClient
    this.auth = auth
    this.priceCheckService = priceCheckService
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.getDefaultIntlLeague = typeof getDefaultIntlLeague === 'function' ? getDefaultIntlLeague : null
    this.observationReporter = observationReporter
    this.backfillReporter = backfillReporter
    this.uniqueItemImages = uniqueItemImages
    this.uniqueItemCatalog = uniqueItemCatalog
    this._cachedUniqueCatalogRef = null
    this._cachedUniqueIconIndex = null
    this.tradeCacheTtlMs = tradeCacheTtlMs
    this.emptyResultTtlMs = Math.max(0, Number(emptyResultTtlMs) || 0)
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.singleItemTimeoutMs = Math.max(0, Number(singleItemTimeoutMs) || 0)
    this.batchTimeoutMs = Math.max(0, Number(batchTimeoutMs) || 0)
    this.coldStartBackfillMaxItems = Math.max(0, Math.trunc(Number(coldStartBackfillMaxItems) || 0))
    this.coldStartBackfillDelayMs = Math.max(0, Number(coldStartBackfillDelayMs) || 0)
    this.waitImpl = waitImpl
    this.now = now

    this.catalogItemsByKey = new Map(
      collectCatalogPricingItems(BOSS_PROFIT_CATALOG).map((item) => [item.itemKey, item])
    )
    this.tradeCacheLoaded = false
    this.tradeCache = {} // { `${serverId}::${league}`: { [itemKey]: entry } }
    this.noListingCache = new Map() // `${serverId}::${league}::${itemKey}` -> { checkedAtMs, message, likelyCurrencyExchange }
    this.tradeQueue = Promise.resolve()
    this.inFlightChecks = new Map()
    this.activeBatchController = null
    this.backfillAbortController = null
    this.backfillPromise = null
    this.priceUpdateListeners = new Set()
    this.checkProgressListeners = new Set()
    this.foregroundUnsub = typeof tradeClient?.onForegroundActivity === 'function'
      ? tradeClient.onForegroundActivity(() => this.cancelAutoBackfill('user_priority'))
      : null
  }

  onPricesUpdated(listener) {
    if (typeof listener !== 'function') return () => {}
    this.priceUpdateListeners.add(listener)
    return () => this.priceUpdateListeners.delete(listener)
  }

  _emitPricesUpdated(payload) {
    for (const listener of this.priceUpdateListeners) {
      try {
        listener(payload)
      } catch {
        // 忽略单个监听器异常
      }
    }
  }

  onCheckProgress(listener) {
    if (typeof listener !== 'function') return () => {}
    this.checkProgressListeners.add(listener)
    return () => this.checkProgressListeners.delete(listener)
  }

  _emitCheckProgress(payload) {
    for (const listener of this.checkProgressListeners) {
      try {
        listener(payload)
      } catch {
        // 忽略单个监听器异常
      }
    }
  }

  cancelMarketPriceCheck(reason = '用户已取消核价') {
    if (!this.activeBatchController) return false
    const controller = this.activeBatchController
    this.activeBatchController = null
    try {
      controller.abort(new DOMException(String(reason || '已取消核价'), 'AbortError'))
    } catch {
      // ignore abort error
    }
    return true
  }

  _noListingCacheKey(league, itemKey) {
    return `${this.server.id}::${String(league || '').trim() || 'default'}::${String(itemKey || '').trim()}`
  }

  _getFreshNoListingEntry(league, itemKey) {
    if (!(this.emptyResultTtlMs > 0)) return null
    const key = this._noListingCacheKey(league, itemKey)
    const entry = this.noListingCache.get(key)
    if (!entry) return null
    const nowMs = this.now()
    const age = nowMs - Number(entry.checkedAtMs || 0)
    const expMs = entry.expiresAt ? Date.parse(entry.expiresAt) : Number.NaN
    const withinExpires = !Number.isFinite(expMs) || expMs > nowMs
    if (age >= 0 && age < this.emptyResultTtlMs && withinExpires) {
      return entry
    }
    this.noListingCache.delete(key)
    return null
  }

  _setNoListingEntry(league, itemKey, {
    message = '',
    likelyCurrencyExchange = false,
    checkedAt = '',
    expiresAt = '',
    emptyCount = 1,
    provider = ''
  } = {}) {
    if (!(this.emptyResultTtlMs > 0) || !itemKey) return null
    const nowMs = this.now()
    const effectiveCheckedAt = String(checkedAt || new Date(nowMs).toISOString())
    const effectiveExpiresAt = String(expiresAt || new Date(nowMs + this.emptyResultTtlMs).toISOString())
    const record = {
      checkedAtMs: nowMs,
      checkedAt: effectiveCheckedAt,
      expiresAt: effectiveExpiresAt,
      emptyCount: Number(emptyCount) > 0 ? Math.trunc(Number(emptyCount)) : 1,
      provider: String(provider || `${this.server.id}-trade`),
      message: String(message || ''),
      likelyCurrencyExchange: Boolean(likelyCurrencyExchange)
    }
    const key = this._noListingCacheKey(league, itemKey)
    this.noListingCache.set(key, record)
    return record
  }

  _buildNoListingPriceEntry(item, noListing, catalog = null) {
    if (!item || !noListing) return null
    const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog)
    const checkedAt = String(noListing.checkedAt || noListing.updatedAt || '')
    return {
      chaosValue: null,
      source: 'no_listings',
      provider: String(noListing.provider || `${this.server.id}-trade`),
      icon,
      fallbackIcon,
      listingCount: 0,
      totalListings: 0,
      tradeUrl: '',
      checkedAt,
      updatedAt: checkedAt,
      expiresAt: String(noListing.expiresAt || ''),
      emptyCount: Number(noListing.emptyCount) > 0 ? Math.trunc(Number(noListing.emptyCount)) : 1,
      likelyCurrencyExchange: Boolean(noListing.likelyCurrencyExchange),
      message: String(noListing.message || '')
    }
  }

  _pickFresherNoListing(localEntry, remoteEntry) {
    if (!localEntry) return remoteEntry || null
    if (!remoteEntry) return localEntry
    const localTs = Date.parse(localEntry.checkedAt || '') || Number(localEntry.checkedAtMs) || 0
    const remoteTs = Date.parse(remoteEntry.checkedAt || '') || 0
    return localTs >= remoteTs ? localEntry : remoteEntry
  }

  _clearNoListingEntry(league, itemKey) {
    if (!itemKey) return
    this.noListingCache.delete(this._noListingCacheKey(league, itemKey))
  }

  async _checkRateLimitOrWait({ group = 'search', signal = undefined, minDelayMs = 0, onWait = null } = {}) {
    if (signal?.aborted) {
      throw signal.reason || new DOMException('已取消核价', 'AbortError')
    }

    const nowMs = this.now()
    const recommendedMs = Math.max(0, Number(this.tradeClient?.getRecommendedDelayMs?.(group)) || 0)
    if (this.tradeClient?.isRateLimited?.(group)) {
      const waitMs = Math.max(1000, recommendedMs)
      const retryAfter = Math.max(1, Math.ceil(waitMs / 1000))
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt: nowMs + retryAfter * 1000, localCooldown: true }
      )
    }

    if (this.maxAutoPaceWaitMs > 0 && recommendedMs > this.maxAutoPaceWaitMs) {
      const retryAfter = Math.max(1, Math.ceil(recommendedMs / 1000))
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}市集请求频率受限，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt: nowMs + retryAfter * 1000, localCooldown: true }
      )
    }

    const waitMs = Math.max(Math.max(0, Number(minDelayMs) || 0), recommendedMs)
    if (waitMs > 0) {
      if (waitMs > 1200) {
        onWait?.(Math.ceil(waitMs / 1000))
      }
      await this.waitImpl(waitMs, signal)
      if (signal?.aborted) {
        throw signal.reason || new DOMException('已取消核价', 'AbortError')
      }
    }
  }

  isManualCheckBusy() {
    return this.inFlightChecks.size > 0
  }

  setBackfillReporter(reporter) {
    this.backfillReporter = reporter || null
  }

  cancelAutoBackfill(reason = 'cancelled') {
    if (!this.backfillAbortController) return false
    const controller = this.backfillAbortController
    this.backfillAbortController = null
    try {
      controller.abort(new DOMException(String(reason || '已取消自动补齐'), 'AbortError'))
    } catch {
      // ignore abort error
    }
    return true
  }

  dispose() {
    this.cancelMarketPriceCheck('dispose')
    this.cancelAutoBackfill('dispose')
    try {
      this.foregroundUnsub?.()
    } catch {
      // ignore
    }
    this.foregroundUnsub = null
    this.priceUpdateListeners.clear()
    this.checkProgressListeners.clear()
  }

  async ingestExternalPriceResult({
    league = '',
    itemKey = '',
    chaosValue = 0,
    listingCount = null,
    totalListings = null,
    tradeUrl = '',
    icon = '',
    updatedAt = '',
    source = 'crowdsourced'
  } = {}) {
    const cleanKey = String(itemKey || '').trim()
    const value = positiveNumber(chaosValue)
    const resolvedLeague = String(league || '').trim() || this.resolveEffectiveLeagueSync('')
    if (!cleanKey || !value || !resolvedLeague) return false
    const item = this.catalogItemsByKey.get(cleanKey)
    if (!item) return false

    const nowMs = this.now()
    const effectiveUpdatedAt = String(updatedAt || new Date(nowMs).toISOString())
    const catalog = this.server.id === 'cn'
      ? (this.cnPriceDbProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
      : (this.poeNinjaPriceProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
    const resolvedIcons = this.resolveItemIcons(item, catalog, icon)

    const cacheEntry = {
      chaosValue: Number(value.toFixed(2)),
      listingCount: listingCount ?? null,
      totalListings: totalListings ?? null,
      tradeUrl: String(tradeUrl || ''),
      icon: resolvedIcons.icon,
      fallbackIcon: resolvedIcons.fallbackIcon,
      updatedAt: effectiveUpdatedAt,
      checkedAtMs: nowMs
    }
    const priceEntry = {
      ...cacheEntry,
      source: source === 'trade' ? 'trade' : 'crowdsourced',
      provider: source === 'trade' ? `${this.server.id}-trade` : `${this.server.id}-crowdsourced`
    }

    const cacheBatch = { [cleanKey]: cacheEntry }
    const priceBatch = { [cleanKey]: priceEntry }
    this._clearNoListingEntry(resolvedLeague, cleanKey)
    for (const sibling of this._sharedTradeSiblingItems(item)) {
      this._clearNoListingEntry(resolvedLeague, sibling.itemKey)
      const siblingIcons = this.resolveItemIcons(sibling, catalog, icon)
      cacheBatch[sibling.itemKey] = {
        ...cacheEntry,
        icon: siblingIcons.icon,
        fallbackIcon: siblingIcons.fallbackIcon
      }
      priceBatch[sibling.itemKey] = {
        ...priceEntry,
        icon: siblingIcons.icon,
        fallbackIcon: siblingIcons.fallbackIcon
      }
    }

    if (source === 'trade') {
      await this.ensureTradeCacheLoaded()
      this.setTradeCacheEntries(resolvedLeague, cacheBatch)
      await this.persistTradeCache()
    }
    this._emitPricesUpdated({
      serverId: this.server.id,
      league: resolvedLeague,
      source: priceEntry.source,
      prices: priceBatch
    })
    return true
  }

  async ingestExternalEmptyResult({
    league = '',
    itemKey = '',
    checkedAt = '',
    expiresAt = '',
    emptyCount = 1,
    message = '',
    likelyCurrencyExchange = false
  } = {}) {
    const cleanKey = String(itemKey || '').trim()
    const resolvedLeague = String(league || '').trim() || this.resolveEffectiveLeagueSync('')
    if (!cleanKey || !resolvedLeague) return false
    const item = this.catalogItemsByKey.get(cleanKey)
    if (!item) return false

    await this.ensureTradeCacheLoaded()
    const freshTrade = this.getFreshTradeCacheMap(resolvedLeague)
    if (freshTrade[cleanKey]) return false

    const catalog = this.server.id === 'cn'
      ? (this.cnPriceDbProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
      : (this.poeNinjaPriceProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
    const crowdsourcedCached = this.crowdsourcedPriceProvider?.getCachedLeagueItemsSync?.(resolvedLeague) || null
    const crowdsourcedByKey = mergeCrowdsourcedMaps(
      catalog?.crowdsourcedByKey,
      crowdsourcedCached?.itemsByKey
    )

    const hasExistingValidPrice = (target) => Boolean(
      freshTrade[target.itemKey]
      || matchCrowdsourcedPriceForItem(target, crowdsourcedByKey, { serverId: this.server.id })
      || matchCatalogPriceForItem(target, catalog, { serverId: this.server.id })
    )

    const priceBatch = {}
    const targets = [item, ...this._sharedTradeSiblingItems(item)]
    for (const target of targets) {
      if (hasExistingValidPrice(target)) continue
      const record = this._setNoListingEntry(resolvedLeague, target.itemKey, {
        message: message || `当前「${resolvedLeague}」暂无在售挂单`,
        likelyCurrencyExchange: likelyCurrencyExchange || isLikelyCurrencyExchangeItem(target, this.server.id),
        checkedAt,
        expiresAt,
        emptyCount,
        provider: `${this.server.id}-crowdsourced`
      })
      if (record) {
        priceBatch[target.itemKey] = this._buildNoListingPriceEntry(target, record, catalog)
      }
    }

    if (Object.keys(priceBatch).length === 0) return false
    this._emitPricesUpdated({
      serverId: this.server.id,
      league: resolvedLeague,
      source: 'no_listings',
      prices: priceBatch
    })
    return true
  }

  cacheBucketKey(league) {
    return `${this.server.id}::${String(league || '').trim() || 'default'}`
  }

  getUniqueIconIndex() {
    const catalog = this.uniqueItemImages?.catalog || this.uniqueItemCatalog || null
    if (!catalog) return null
    if (this._cachedUniqueCatalogRef !== catalog) {
      this._cachedUniqueCatalogRef = catalog
      this._cachedUniqueIconIndex = buildUniqueItemIconIndex(catalog)
    }
    return this._cachedUniqueIconIndex
  }

  resolveItemIcons(item, catalog, preferredIcon = '') {
    const primaryRemote = String(preferredIcon || '').trim()
    const catalogIcon = pickIconFromCatalog(item, catalog)
    const localUniqueIcon = pickUniqueSnapshotIcon(item, this.getUniqueIconIndex())
    const icon = primaryRemote || catalogIcon || localUniqueIcon
    const fallbackIcon = localUniqueIcon && localUniqueIcon !== icon ? localUniqueIcon : ''
    return { icon, fallbackIcon }
  }

  async ensureTradeCacheLoaded() {
    if (this.tradeCacheLoaded) return
    this.tradeCacheLoaded = true
    if (!this.cacheFile) return
    try {
      const parsed = JSON.parse(await fs.readFile(this.cacheFile, 'utf8'))
      if (parsed && parsed.version === 1 && parsed.buckets && typeof parsed.buckets === 'object') {
        this.tradeCache = parsed.buckets
      }
    } catch {
      this.tradeCache = {}
    }
  }

  async persistTradeCache() {
    if (!this.cacheFile) return
    const tempPath = `${this.cacheFile}.tmp-${process.pid}-${randomUUID()}`
    try {
      await fs.mkdir(path.dirname(this.cacheFile), { recursive: true })
      await fs.writeFile(
        tempPath,
        JSON.stringify({ version: 1, updatedAt: new Date(this.now()).toISOString(), buckets: this.tradeCache }),
        'utf8'
      )
      await fs.rename(tempPath, this.cacheFile)
    } catch {
      await fs.rm(tempPath, { force: true }).catch(() => {})
    }
  }

  getFreshTradeCacheMap(league) {
    const bucket = this.tradeCache[this.cacheBucketKey(league)]
    if (!bucket || typeof bucket !== 'object') return {}
    const nowMs = this.now()
    const fresh = {}
    for (const [itemKey, entry] of Object.entries(bucket)) {
      if (!entry || typeof entry !== 'object') continue
      const age = nowMs - Number(entry.checkedAtMs || 0)
      if (age >= 0 && age < this.tradeCacheTtlMs && positiveNumber(entry.chaosValue)) {
        fresh[itemKey] = entry
      }
    }
    return fresh
  }

  setTradeCacheEntries(league, entriesObj) {
    const key = this.cacheBucketKey(league)
    const current = { ...(this.tradeCache[key] || {}) }
    const nowMs = this.now()
    for (const [itemKey, entry] of Object.entries(entriesObj || {})) {
      if (entry && typeof entry === 'object' && positiveNumber(entry.chaosValue)) {
        current[itemKey] = {
          ...entry,
          checkedAtMs: Number(entry.checkedAtMs) || nowMs
        }
      }
    }
    // 清理严重过期条目（超过 2 倍 TTL）
    for (const [itemKey, entry] of Object.entries(current)) {
      const age = nowMs - Number(entry?.checkedAtMs || 0)
      if (!(age >= 0 && age < this.tradeCacheTtlMs * 2)) {
        delete current[itemKey]
      }
    }
    this.tradeCache[key] = current
  }

  resolveAuthStatus() {
    const raw = this.auth?.getStatus?.() || {}
    return {
      authenticated: Boolean(raw.authenticated),
      league: String(raw.league || '').trim(),
      accountName: String(raw.accountName || '').trim()
    }
  }

  resolveEffectiveLeagueSync(explicitLeague = '') {
    const explicit = String(explicitLeague || '').trim()
    if (explicit) return explicit
    if (this.getLeague) {
      const injected = String(this.getLeague(this.server.id) || '').trim()
      if (injected) return injected
    }
    const pcLeague = String(this.priceCheckService?.getStatus?.()?.league || '').trim()
    if (pcLeague) return pcLeague
    const authLeague = this.resolveAuthStatus().league
    if (authLeague) return authLeague
    if (this.server.id === 'international') {
      return 'Standard'
    }
    const cnLeagues = this.cnPriceDbProvider?.listSnapshotLeagues?.() || []
    return String(cnLeagues[0]?.id || '').trim()
  }

  /**
   * 纯内存只读快照（零网络 I/O、零磁盘阻塞），供查价热路径毫秒级联动 Boss 利润。
   * 仅读取当前内存已就绪的共享价格库缓存与 30 分钟内有效本服实价缓存。
   */
  getCachedSnapshotSync({ league = '', variantIds = null } = {}) {
    if (!this.tradeCacheLoaded && this.cacheFile) {
      // 首次未预热本地 trade 缓存文件时仅后台异步预热，绝不阻塞当前同步热路径
      void this.ensureTradeCacheLoaded().catch(() => {})
    }
    const resolvedLeague = this.resolveEffectiveLeagueSync(league)
    let catalog = null
    try {
      if (this.server.id === 'cn') {
        catalog = this.cnPriceDbProvider?.getCachedCatalogSync?.(resolvedLeague) || null
      } else {
        catalog = this.poeNinjaPriceProvider?.getCachedCatalogSync?.(resolvedLeague) || null
      }
    } catch {
      catalog = null
    }

    const nowMs = this.now()
    const crowdsourcedCached = this.crowdsourcedPriceProvider?.getCachedLeagueItemsSync?.(resolvedLeague) || null
    const crowdsourcedByKey = mergeCrowdsourcedMaps(
      catalog?.crowdsourcedByKey,
      crowdsourcedCached?.itemsByKey
    )
    const emptyByKey = mergeEmptyMaps(
      catalog?.emptyByKey,
      crowdsourcedCached?.emptyByKey,
      { nowMs, pricedItemsByKey: crowdsourcedByKey }
    )

    const { chaosPerDivine, source: dcRateSource } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog,
      crowdsourcedChaosPerDivine: crowdsourcedCached?.chaosPerDivine || 0
    })
    const tradeCacheMap = this.tradeCacheLoaded ? this.getFreshTradeCacheMap(resolvedLeague) : {}

    const scopedKeys = new Set()
    if (Array.isArray(variantIds) && variantIds.length > 0) {
      for (const variantId of variantIds) {
        const variant = findBossVariantById(variantId, BOSS_PROFIT_CATALOG)
        if (!variant) continue
        for (const item of [...(variant.tickets || []), ...(variant.drops || [])]) {
          if (item?.itemKey) scopedKeys.add(item.itemKey)
        }
      }
    }

    const targetEntries = scopedKeys.size > 0
      ? [...scopedKeys].map((key) => [key, this.catalogItemsByKey.get(key)]).filter(([, item]) => Boolean(item))
      : [...this.catalogItemsByKey.entries()]

    const priceMap = {}
    const iconMap = {}
    for (const [itemKey, item] of targetEntries) {
      const cachedTrade = tradeCacheMap[itemKey]
      if (cachedTrade) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, cachedTrade.icon)
        const resolvedFallback = fallbackIcon || String(cachedTrade.fallbackIcon || '')
        if (icon || resolvedFallback) {
          iconMap[itemKey] = { icon, fallbackIcon: resolvedFallback }
        }
        priceMap[itemKey] = {
          chaosValue: Number(cachedTrade.chaosValue),
          source: 'trade',
          provider: `${this.server.id}-trade`,
          icon,
          fallbackIcon: resolvedFallback,
          listingCount: cachedTrade.listingCount ?? null,
          totalListings: cachedTrade.totalListings ?? null,
          minChaos: positiveNumber(cachedTrade.minChaos),
          maxChaos: positiveNumber(cachedTrade.maxChaos),
          tradeUrl: cachedTrade.tradeUrl || '',
          updatedAt: cachedTrade.updatedAt || ''
        }
        continue
      }
      const matchedCrowd = matchCrowdsourcedPriceForItem(item, crowdsourcedByKey, { serverId: this.server.id })
      if (matchedCrowd) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, matchedCrowd.icon)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
        }
        priceMap[itemKey] = {
          ...matchedCrowd,
          icon,
          fallbackIcon
        }
        continue
      }
      const matched = matchCatalogPriceForItem(item, catalog, { serverId: this.server.id })
      if (matched) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, matched.icon)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
        }
        priceMap[itemKey] = {
          ...matched,
          icon,
          fallbackIcon
        }
        continue
      }
      const localNoListing = this._getFreshNoListingEntry(resolvedLeague, itemKey)
      const remoteNoListing = matchEmptyStatusForItem(item, emptyByKey, { serverId: this.server.id, nowMs })
      const resolvedNoListing = this._pickFresherNoListing(localNoListing, remoteNoListing)
      const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog)
      if (icon || fallbackIcon) {
        iconMap[itemKey] = { icon, fallbackIcon }
      }
      if (resolvedNoListing) {
        priceMap[itemKey] = this._buildNoListingPriceEntry(item, resolvedNoListing, catalog)
      }
    }

    const catalogUpdatedAt = String(catalog?.updatedAt || '')
    return {
      serverId: this.server.id,
      serverLabel: this.server.label,
      league: resolvedLeague,
      provider: String(catalog?.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja')),
      chaosPerDivine,
      dcRateSource,
      catalogAvailable: Boolean(catalog && catalog.snapshotAvailable !== false),
      catalogUpdatedAt,
      catalogStale: Boolean(catalog?.stale),
      priceMap,
      iconMap
    }
  }

  async resolveEffectiveLeague(explicitLeague = '') {
    const explicit = String(explicitLeague || '').trim()
    if (explicit) return explicit
    if (this.getLeague) {
      const injected = String(this.getLeague(this.server.id) || '').trim()
      if (injected) return injected
    }
    const pcLeague = String(this.priceCheckService?.getStatus?.()?.league || '').trim()
    if (pcLeague) return pcLeague
    const authLeague = this.resolveAuthStatus().league
    if (authLeague) return authLeague
    if (this.server.id === 'international') {
      if (this.getDefaultIntlLeague) {
        try {
          const def = String((await this.getDefaultIntlLeague()) || '').trim()
          if (def) return def
        } catch {
          // 回退 Standard
        }
      }
      return 'Standard'
    }
    const cnLeagues = this.cnPriceDbProvider?.listSnapshotLeagues?.() || []
    return String(cnLeagues[0]?.id || '').trim()
  }

  async loadPriceCatalog({ league = '', forceRefresh = false } = {}) {
    const warnings = []
    const formatResult = (catalog) => ({
      catalog,
      fromCache: Boolean(catalog?.fromCache),
      notModified: Boolean(catalog?.notModified),
      snapshotUnchanged: Boolean(catalog?.snapshotUnchanged),
      currencyIsStale: Boolean(catalog?.currencyIsStale),
      stale: Boolean(catalog?.stale),
      refreshFailed: Boolean(catalog?.refreshFailed),
      refreshError: String(catalog?.refreshError || ''),
      cooldownRemainingSec: Number(catalog?.cooldownRemainingSec) || 0,
      snapshotAvailable: catalog ? (catalog.snapshotAvailable !== false) : false,
      warnings: Array.isArray(catalog?.warnings) ? [...catalog.warnings] : []
    })

    if (this.server.id === 'cn') {
      if (!this.cnPriceDbProvider) {
        return {
          catalog: null,
          fromCache: true,
          notModified: false,
          snapshotUnchanged: false,
          currencyIsStale: false,
          stale: true,
          refreshFailed: true,
          refreshError: '国服共享价格库未就绪',
          cooldownRemainingSec: 0,
          snapshotAvailable: false,
          warnings: ['国服共享价格库未就绪']
        }
      }
      try {
        let catalog = null
        if (typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
          catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league, force: Boolean(forceRefresh) })
        } else {
          catalog = this.cnPriceDbProvider.getCachedCatalogSync?.(league)
            || (await this.cnPriceDbProvider.loadCachedCatalog?.(league))
            || null
        }
        return formatResult(catalog)
      } catch (error) {
        const errMsg = String(error?.message || '网络异常')
        warnings.push(`国服价格库加载失败：${errMsg}`)
        return {
          catalog: null,
          fromCache: true,
          notModified: false,
          snapshotUnchanged: false,
          currencyIsStale: false,
          stale: true,
          refreshFailed: true,
          refreshError: errMsg,
          cooldownRemainingSec: 0,
          snapshotAvailable: false,
          warnings
        }
      }
    }

    if (!this.poeNinjaPriceProvider) {
      return {
        catalog: null,
        fromCache: true,
        notModified: false,
        snapshotUnchanged: false,
        currencyIsStale: false,
        stale: true,
        refreshFailed: true,
        refreshError: '国际服 poe.ninja 价格库未就绪',
        cooldownRemainingSec: 0,
        snapshotAvailable: false,
        warnings: ['国际服 poe.ninja 价格库未就绪']
      }
    }
    try {
      let catalog = null
      if (typeof this.poeNinjaPriceProvider.fetchLeaguePrices === 'function') {
        catalog = await this.poeNinjaPriceProvider.fetchLeaguePrices({ league, force: Boolean(forceRefresh) })
      } else {
        catalog = this.poeNinjaPriceProvider.getCachedCatalogSync?.(league)
          || (await this.poeNinjaPriceProvider.loadCachedCatalog?.(league))
          || null
      }
      return formatResult(catalog)
    } catch (error) {
      const errMsg = String(error?.message || '网络异常')
      warnings.push(`poe.ninja 行情加载失败：${errMsg}`)
      return {
        catalog: null,
        fromCache: true,
        notModified: false,
        snapshotUnchanged: false,
        currencyIsStale: false,
        stale: true,
        refreshFailed: true,
        refreshError: errMsg,
        cooldownRemainingSec: 0,
        snapshotAvailable: false,
        warnings
      }
    }
  }

  resolveChaosPerDivine({ league = '', catalog = null, explicitRate = 0, crowdsourcedChaosPerDivine = 0 } = {}) {
    const explicit = positiveNumber(explicitRate)
    if (explicit) return { chaosPerDivine: explicit, source: 'override' }

    const isolatedLeague = this.server.id === 'cn' && isChallengeCurrencyIsolatedLeague(league)
    const fromCatalog = !isolatedLeague ? positiveNumber(catalog?.chaosPerDivine) : null
    if (fromCatalog) {
      return {
        chaosPerDivine: Number(fromCatalog.toFixed(2)),
        source: String(catalog?.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja'))
      }
    }

    const fromCrowd = !isolatedLeague ? positiveNumber(crowdsourcedChaosPerDivine) : null
    if (fromCrowd) {
      return {
        chaosPerDivine: Number(fromCrowd.toFixed(2)),
        source: `${this.server.id}-crowdsourced`
      }
    }

    const dcInfo = this.priceCheckService?.currentDcRate?.(league) || null
    const dcValue = positiveNumber(dcInfo?.value)
    const dcSource = String(dcInfo?.source || '')
    const allowedForLeague = !isolatedLeague || dcSource === 'trade-sample' || dcSource === 'manual'
    if (dcValue && allowedForLeague) {
      return { chaosPerDivine: Number(dcValue.toFixed(2)), source: dcSource || 'trade-sample' }
    }

    return { chaosPerDivine: 0, source: 'unavailable' }
  }

  async _loadCrowdsourcedLeagueItems({ league = '', forceRefresh = false } = {}) {
    if (!this.crowdsourcedPriceProvider || typeof this.crowdsourcedPriceProvider.fetchLeagueItems !== 'function') {
      return { available: false, updatedAt: '', chaosPerDivine: null, itemsByKey: {}, emptyByKey: {} }
    }
    try {
      const res = await this.crowdsourcedPriceProvider.fetchLeagueItems({
        league,
        force: Boolean(forceRefresh)
      })
      return {
        ...res,
        itemsByKey: res?.itemsByKey && typeof res.itemsByKey === 'object' ? res.itemsByKey : {},
        emptyByKey: res?.emptyByKey && typeof res.emptyByKey === 'object' ? res.emptyByKey : {}
      }
    } catch {
      return { available: false, updatedAt: '', chaosPerDivine: null, itemsByKey: {}, emptyByKey: {} }
    }
  }

  _canRunColdStartBackfill(league) {
    if (this.coldStartBackfillMaxItems <= 0) return false
    if (!league) return false
    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      return false
    }
    if (this.tradeClient.isRateLimited?.('search') || this.tradeClient.isRateLimited?.('fetch')) {
      return false
    }
    if (this.tradeClient.isForegroundBusy?.()) return false
    const idleMs = this.tradeClient.msSinceForegroundActivity?.()
    if (Number.isFinite(idleMs) && idleMs < COLD_START_USER_IDLE_MS) return false
    const auth = this.resolveAuthStatus()
    if (!auth.authenticated) return false
    return true
  }

  _selectColdStartBackfillItems({ priceMap = {}, selectedVariantId = '' } = {}) {
    const selected = []
    const seen = new Set()
    let hasT17Queued = false

    const isPriced = (itemKey) => {
      const entry = priceMap?.[itemKey]
      return Boolean(entry && (entry.source === 'trade' || entry.source === 'crowdsourced' || entry.source === 'catalog') && positiveNumber(entry.chaosValue))
    }

    const isKnownNoListings = (itemKey) => Boolean(priceMap?.[itemKey]?.source === 'no_listings')

    const pushIfMissing = (item) => {
      if (!item?.itemKey || seen.has(item.itemKey) || isPriced(item.itemKey) || isKnownNoListings(item.itemKey)) return
      if (item.tradeFilter?.kind === 'map_t17') {
        if (hasT17Queued) return
        hasT17Queued = true
      }
      seen.add(item.itemKey)
      selected.push(item)
    }

    // 1. 优先补齐极少数冷启动缺失门票（T17 梦魇地图 5 张共享 1 次查询、脑层、缺失碎片/邀请）
    for (const boss of BOSS_PROFIT_CATALOG) {
      for (const variant of boss.variants || []) {
        for (const ticketItem of variant.tickets || []) {
          pushIfMissing(ticketItem)
          if (selected.length >= this.coldStartBackfillMaxItems) return selected
        }
      }
    }

    // 2. 其次补齐当前选中 Boss 的未核价盲盒 / 强辅 / 高价值产出
    const activeVariant = selectedVariantId
      ? findBossVariantById(selectedVariantId, BOSS_PROFIT_CATALOG)
      : null
    if (activeVariant) {
      for (const d of activeVariant.drops || []) {
        if (STRICT_TRADE_ONLY_POLICIES.has(d.pricingPolicy)) {
          pushIfMissing(d)
          if (selected.length >= this.coldStartBackfillMaxItems) return selected
        }
      }
      for (const d of activeVariant.drops || []) {
        if (d.highValue || d.pricingPolicy === 'catalog_gem_lv1') {
          pushIfMissing(d)
          if (selected.length >= this.coldStartBackfillMaxItems) return selected
        }
      }
    }

    return selected
  }

  _startColdStartBackfill({ items = [], league = '', chaosPerDivine = 0, catalog = null } = {}) {
    if (!items.length || !league) return null
    this.cancelAutoBackfill('superseded')
    const controller = new AbortController()
    this.backfillAbortController = controller
    const signal = controller.signal
    const auth = this.resolveAuthStatus()

    const run = (async () => {
      let queriedCount = 0
      for (let i = 0; i < items.length; i += 1) {
        if (signal.aborted) break
        if (this.isManualCheckBusy() || this.tradeClient.isForegroundBusy?.()) break
        const idleMs = this.tradeClient.msSinceForegroundActivity?.()
        if (Number.isFinite(idleMs) && idleMs < COLD_START_USER_IDLE_MS) break

        if (queriedCount > 0) {
          if (this.tradeClient.isRateLimited?.('search')) break
          const delayMs = Math.max(
            this.coldStartBackfillDelayMs,
            this.tradeClient.getRecommendedDelayMs?.('search') || this.coldStartBackfillDelayMs
          )
          if (this.maxAutoPaceWaitMs > 0 && delayMs > this.maxAutoPaceWaitMs) break
          await this.waitImpl(delayMs, signal)
          if (signal.aborted) break
        }

        const item = items[i]
        try {
          const result = await this._querySingleItem({
            item,
            league,
            accountName: auth.accountName,
            chaosPerDivine,
            catalog,
            signal,
            background: true,
            skipPreSearchWait: queriedCount > 0
          })
          queriedCount += 1

          const cacheBatch = { [item.itemKey]: result.cacheEntry }
          const priceBatch = { [item.itemKey]: result.priceEntry }
          for (const sibling of this._sharedTradeSiblingItems(item)) {
            const { icon, fallbackIcon } = this.resolveItemIcons(sibling, catalog, result.tradeIcon)
            cacheBatch[sibling.itemKey] = {
              ...result.cacheEntry,
              icon,
              fallbackIcon
            }
            priceBatch[sibling.itemKey] = {
              ...result.priceEntry,
              icon,
              fallbackIcon
            }
          }

          this.setTradeCacheEntries(league, cacheBatch)
          await this.persistTradeCache()

          // 同步更新本机众包叠加层，并按服务端冷启动白名单规则回传共享（leaseId: null 且 sellerCount >= 3）
          this._syncCrowdsourcedBackfill({
            league,
            item,
            result,
            chaosPerDivine
          })

          this._emitPricesUpdated({
            serverId: this.server.id,
            league,
            source: 'auto-backfill',
            prices: priceBatch
          })
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) break
          if (
            error?.code === CHAOS_ERROR_CODES.RATE_LIMITED ||
            error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
            error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED
          ) {
            break
          }
          if (error?.details?.reason === 'no_listings') {
            const emptyBatch = {}
            for (const target of [item, ...this._sharedTradeSiblingItems(item)]) {
              const noListingRec = this._getFreshNoListingEntry(league, target.itemKey)
              if (noListingRec) {
                emptyBatch[target.itemKey] = this._buildNoListingPriceEntry(target, noListingRec, catalog)
              }
            }
            if (Object.keys(emptyBatch).length > 0) {
              this._emitPricesUpdated({
                serverId: this.server.id,
                league,
                source: 'no_listings',
                prices: emptyBatch
              })
            }
          }
          // 单项冷启动补齐失败静默跳过，继续处理下一项
        }
      }
    })().finally(() => {
      if (this.backfillAbortController === controller) {
        this.backfillAbortController = null
      }
      if (this.backfillPromise === run) {
        this.backfillPromise = null
      }
    })

    this.backfillPromise = run
    return run
  }

  _syncCrowdsourcedBackfill({ league, item, result, chaosPerDivine }) {
    const priceChaos = positiveNumber(result?.priceEntry?.chaosValue)
    const sellerCount = Number(result?.backfillStats?.sellerCount ?? result?.priceEntry?.listingCount) || 0
    if (!priceChaos) return

    const updatedAt = result.priceEntry.updatedAt || new Date(this.now()).toISOString()
    const priceDivine = chaosPerDivine > 0 ? Number((priceChaos / chaosPerDivine).toFixed(4)) : null

    if (this.crowdsourcedPriceProvider?.mergeLocalObservation) {
      const targetItems = [item, ...this._sharedTradeSiblingItems(item)]
      for (const target of targetItems) {
        this.crowdsourcedPriceProvider.mergeLocalObservation(league, {
          itemKey: target.itemKey,
          nameZh: target.nameCn || '',
          nameEn: target.nameEn || '',
          chaosValue: priceChaos,
          divineValue: priceDivine,
          sellerCount,
          reporterCount: 1,
          confidence: 'single_reporter',
          updatedAt
        })
      }
    }

    // 仅当 sellerCount >= 3 时允许免 leaseId 冷启动回传共享价格库
    if (sellerCount >= 3 && typeof this.backfillReporter?.reportBackfillObservation === 'function') {
      const samplePricesChaos = Array.isArray(result?.backfillStats?.samplePricesChaos)
        ? result.backfillStats.samplePricesChaos
        : [priceChaos]
      const targetItems = [item, ...this._sharedTradeSiblingItems(item)]
      for (const target of targetItems) {
        void this.backfillReporter.reportBackfillObservation({
          league,
          itemKey: target.itemKey,
          priceChaos,
          priceDivine,
          chaosPerDivine: chaosPerDivine > 0 ? Number(chaosPerDivine.toFixed(2)) : null,
          sellerCount,
          listingCount: Number(result?.priceEntry?.totalListings ?? sellerCount) || sellerCount,
          samplePricesChaos,
          currency: result?.backfillStats?.currency || 'chaos',
          fetchedAt: updatedAt
        }).catch(() => {})
      }
    }
  }

  async getSnapshot({ league = '', forceRefresh = false, selectedVariantId = '', autoBackfill = false } = {}) {
    await this.ensureTradeCacheLoaded()
    const resolvedLeague = await this.resolveEffectiveLeague(league)
    const [catalogResult, crowdsourcedResult] = await Promise.all([
      this.loadPriceCatalog({
        league: resolvedLeague,
        forceRefresh: Boolean(forceRefresh)
      }),
      this._loadCrowdsourcedLeagueItems({
        league: resolvedLeague,
        forceRefresh: Boolean(forceRefresh)
      })
    ])
    const {
      catalog,
      fromCache,
      notModified,
      snapshotUnchanged,
      currencyIsStale,
      stale,
      refreshFailed,
      refreshError,
      cooldownRemainingSec,
      snapshotAvailable,
      warnings
    } = catalogResult

    const nowMs = this.now()
    const crowdsourcedByKey = mergeCrowdsourcedMaps(
      catalog?.crowdsourcedByKey,
      crowdsourcedResult?.itemsByKey
    )
    const emptyByKey = mergeEmptyMaps(
      catalog?.emptyByKey,
      crowdsourcedResult?.emptyByKey,
      { nowMs, pricedItemsByKey: crowdsourcedByKey }
    )

    const { chaosPerDivine, source: dcRateSource } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog,
      crowdsourcedChaosPerDivine: crowdsourcedResult?.chaosPerDivine || 0
    })
    const tradeCacheMap = this.getFreshTradeCacheMap(resolvedLeague)

    const priceMap = {}
    const iconMap = {}
    const hasValidCatalog = Boolean(catalog && snapshotAvailable) || Object.keys(crowdsourcedByKey).length > 0 || Object.keys(emptyByKey).length > 0
    for (const [itemKey, item] of this.catalogItemsByKey.entries()) {
      const cachedTrade = tradeCacheMap[itemKey]
      if (cachedTrade) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, cachedTrade.icon)
        const resolvedFallback = fallbackIcon || String(cachedTrade.fallbackIcon || '')
        if (icon || resolvedFallback) {
          iconMap[itemKey] = { icon, fallbackIcon: resolvedFallback }
        }
        priceMap[itemKey] = {
          chaosValue: Number(cachedTrade.chaosValue),
          source: 'trade',
          provider: `${this.server.id}-trade`,
          icon,
          fallbackIcon: resolvedFallback,
          listingCount: cachedTrade.listingCount ?? null,
          totalListings: cachedTrade.totalListings ?? null,
          minChaos: positiveNumber(cachedTrade.minChaos),
          maxChaos: positiveNumber(cachedTrade.maxChaos),
          tradeUrl: cachedTrade.tradeUrl || '',
          updatedAt: cachedTrade.updatedAt || ''
        }
        continue
      }

      const matchedCrowd = matchCrowdsourcedPriceForItem(item, crowdsourcedByKey, { serverId: this.server.id })
      if (matchedCrowd) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, matchedCrowd.icon)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
        }
        priceMap[itemKey] = {
          ...matchedCrowd,
          icon,
          fallbackIcon
        }
        continue
      }

      const matched = matchCatalogPriceForItem(item, catalog, { serverId: this.server.id })
      if (matched) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, matched.icon)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
        }
        priceMap[itemKey] = {
          ...matched,
          icon,
          fallbackIcon
        }
      } else {
        const localNoListing = this._getFreshNoListingEntry(resolvedLeague, itemKey)
        const remoteNoListing = matchEmptyStatusForItem(item, emptyByKey, { serverId: this.server.id, nowMs })
        const resolvedNoListing = this._pickFresherNoListing(localNoListing, remoteNoListing)
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
        }
        if (resolvedNoListing && !refreshFailed) {
          priceMap[itemKey] = this._buildNoListingPriceEntry(item, resolvedNoListing, catalog)
        } else if ((icon || fallbackIcon) && hasValidCatalog && !refreshFailed) {
          // 仅当价格目录有效且未处于刷新失败空目录态时才将无价图标条目附入 priceMap，
          // 彻底解耦纯图标映射与有效价格目录/缓存保留判定。
          priceMap[itemKey] = {
            chaosValue: null,
            source: 'unpriced',
            provider: '',
            icon,
            fallbackIcon,
            listingCount: null,
            totalListings: null,
            tradeUrl: '',
            updatedAt: ''
          }
        }
      }
    }

    // 刷新行情冷启动自动补齐兜底：拉完最新服务端快照后，如仍有极少数缺失门票或当前 Boss 缺失高价值/盲盒产出，
    // 在本机已有可用登录态且未触发限流时，后台非阻塞自动补查并回传共享，绝不阻塞刷新行情主响应。
    let backfillPendingCount = 0
    if ((forceRefresh || autoBackfill) && this._canRunColdStartBackfill(resolvedLeague)) {
      const gapItems = this._selectColdStartBackfillItems({
        priceMap,
        selectedVariantId
      })
      backfillPendingCount = gapItems.length
      if (gapItems.length > 0) {
        void this._startColdStartBackfill({
          items: gapItems,
          league: resolvedLeague,
          chaosPerDivine,
          catalog
        })
      }
    }

    const catalogUpdatedAt = String(catalog?.updatedAt || '')
    const effectiveUpdatedAt = catalogUpdatedAt || crowdsourcedResult?.updatedAt || (catalog ? new Date(this.now()).toISOString() : '')

    return {
      serverId: this.server.id,
      serverLabel: this.server.label,
      league: resolvedLeague,
      provider: String(catalog?.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja')),
      chaosPerDivine,
      dcRateSource,
      updatedAt: effectiveUpdatedAt,
      catalogUpdatedAt,
      snapshotGeneratedAt: String(catalog?.snapshotGeneratedAt || catalog?.currencyCleanedAt || ''),
      fromCache: Boolean(fromCache),
      notModified: Boolean(notModified),
      snapshotUnchanged: Boolean(snapshotUnchanged),
      currencyIsStale: Boolean(currencyIsStale),
      stale: Boolean(stale),
      refreshFailed: Boolean(refreshFailed),
      refreshError: String(refreshError || ''),
      cooldownRemainingSec: Number(cooldownRemainingSec) || 0,
      snapshotAvailable: Boolean(snapshotAvailable || Object.keys(crowdsourcedByKey).length > 0 || Object.keys(emptyByKey).length > 0),
      crowdsourcedCount: Object.keys(crowdsourcedByKey).length,
      emptyCount: Object.keys(emptyByKey).length,
      backfillPendingCount,
      warnings,
      tradeCacheTtlMs: this.tradeCacheTtlMs,
      auth: this.resolveAuthStatus(),
      priceMap,
      iconMap
    }
  }

  async checkMarketPrices({
    variantId = '',
    itemKeys = [],
    league = '',
    force = false,
    chaosPerDivine = 0
  } = {}) {
    await this.ensureTradeCacheLoaded()
    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境不支持本服市集核价')
    }

    const auth = this.resolveAuthStatus()
    const resolvedLeague = await this.resolveEffectiveLeague(league)
    if (!resolvedLeague) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.NO_LEAGUE,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再核查本服实价`
      )
    }
    if (this.server.id === 'cn' && !auth.authenticated) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.SESSION_EXPIRED,
        '国服本服市集核价需要先登录国服账号，请前往「设置 → 账号与赛季」完成登录'
      )
    }

    const requestedKeys = Array.isArray(itemKeys) ? itemKeys.map((k) => String(k || '').trim()).filter(Boolean) : []
    const isBossBatch = Boolean(String(variantId || '').trim()) && requestedKeys.length === 0
    const targetItems = this._resolveCheckTargetItems({ variantId, itemKeys })
    if (!targetItems.length) {
      return {
        variantId: String(variantId || ''),
        league: resolvedLeague,
        chaosPerDivine: positiveNumber(chaosPerDivine) || 0,
        totalTargetCount: 0,
        checkedCount: 0,
        cachedCount: 0,
        skippedCatalogCount: 0,
        skippedNoListingCount: 0,
        failedCount: 0,
        remainingCount: 0,
        rateLimited: false,
        retryAfterSec: 0,
        retryAtMs: 0,
        cancelled: false,
        timedOut: false,
        prices: {},
        noListings: {},
        errors: {}
      }
    }

    this.cancelAutoBackfill('manual_check')

    const hasSingleCurrencyExchangeTarget = !isBossBatch && targetItems.some(
      (item) => isLikelyCurrencyExchangeItem(item, this.server.id)
    )

    const [catalogLoadResult, crowdsourcedResult] = await Promise.all([
      this.loadPriceCatalog({ league: resolvedLeague, forceRefresh: hasSingleCurrencyExchangeTarget }),
      this._loadCrowdsourcedLeagueItems({ league: resolvedLeague, forceRefresh: false })
    ])
    let catalog = catalogLoadResult?.catalog || null
    if (!catalog && hasSingleCurrencyExchangeTarget) {
      const cachedCatalog = this.server.id === 'cn'
        ? (this.cnPriceDbProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
        : (this.poeNinjaPriceProvider?.getCachedCatalogSync?.(resolvedLeague) || null)
      if (cachedCatalog) catalog = cachedCatalog
    }
    const crowdsourcedByKey = mergeCrowdsourcedMaps(catalog?.crowdsourcedByKey, crowdsourcedResult?.itemsByKey)
    const { chaosPerDivine: effectiveRate } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog,
      explicitRate: chaosPerDivine,
      crowdsourcedChaosPerDivine: crowdsourcedResult?.chaosPerDivine || 0
    })

    const freshCache = this.getFreshTradeCacheMap(resolvedLeague)
    const prices = {}
    const noListings = {}
    const errors = {}
    const toQuery = []
    const existingPricedKeys = new Set()
    let cachedCount = 0
    let skippedCatalogCount = 0
    let skippedNoListingCount = 0

    for (const item of targetItems) {
      const cached = freshCache[item.itemKey]
      const existingCrowd = matchCrowdsourcedPriceForItem(item, crowdsourcedByKey, { serverId: this.server.id })
      const existingCatalog = existingCrowd || matchCatalogPriceForItem(item, catalog, { serverId: this.server.id })
      if (cached || existingCatalog) {
        existingPricedKeys.add(item.itemKey)
        for (const sibling of this._sharedTradeSiblingItems(item)) {
          existingPricedKeys.add(sibling.itemKey)
        }
      }

      // 国服通货/碎片（如统御宝珠、冲突石等）主要在游戏内通货交易所流通：
      // 单行点击「核价」时优先刷新并回填价格库通货快照，绝不错查普通网页市集将原有效价覆盖成无挂单。
      if (!isBossBatch && isLikelyCurrencyExchangeItem(item, this.server.id) && existingCatalog) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, existingCatalog.icon)
        prices[item.itemKey] = {
          ...existingCatalog,
          icon,
          fallbackIcon,
          refreshedFromCatalog: true
        }
        skippedCatalogCount += 1
        continue
      }

      if (!force && cached) {
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, cached.icon)
        prices[item.itemKey] = {
          chaosValue: Number(cached.chaosValue),
          source: 'trade',
          provider: `${this.server.id}-trade`,
          icon,
          fallbackIcon: fallbackIcon || String(cached.fallbackIcon || ''),
          listingCount: cached.listingCount ?? null,
          totalListings: cached.totalListings ?? null,
          minChaos: positiveNumber(cached.minChaos),
          maxChaos: positiveNumber(cached.maxChaos),
          tradeUrl: cached.tradeUrl || '',
          updatedAt: cached.updatedAt || '',
          fromCache: true
        }
        cachedCount += 1
        continue
      }

      // 整 Boss 非强制核价：已有价格库/众包价的通货/碎片项（如国服浮士德通货快照已收录的知识碎片、统御宝珠等）
      // 直接复用快照价，避免无意义请求网页市集（网页市集通货/碎片几乎无挂单且白耗限流配额）。
      if (isBossBatch && !force && item.pricingPolicy === 'catalog_exact' && !item.tradeFilter?.kind) {
        if (existingCatalog) {
          skippedCatalogCount += 1
          continue
        }

        // 近期已核实网页市集 0 挂单的通货/碎片（如塑界记忆碎片、红门奉献碎片）在短期窗口内免重复撞墙
        const noListing = this._getFreshNoListingEntry(resolvedLeague, item.itemKey)
        if (noListing) {
          skippedNoListingCount += 1
          noListings[item.itemKey] = this._buildNoListingPriceEntry(item, noListing, catalog)
          errors[item.itemKey] = {
            code: CHAOS_ERROR_CODES.INVALID_REQUEST,
            message: noListing.message || '当前网页市集暂无在售挂单',
            details: {
              reason: 'no_listings',
              likelyCurrencyExchange: Boolean(noListing.likelyCurrencyExchange),
              fromNoListingCache: true,
              checkedAt: noListing.checkedAt || ''
            }
          }
          continue
        }
      }

      toQuery.push(item)
    }

    let checkedCount = 0
    let remainingCount = 0
    let rateLimited = false
    let retryAfterSec = 0
    let retryAtMs = 0
    let cancelled = false
    let timedOut = false

    if (toQuery.length > 0) {
      const flightKey = `${this.server.id}::${resolvedLeague}::${isBossBatch ? `variant:${variantId}` : 'items'}::${toQuery.map((i) => i.itemKey).sort().join(',')}`
      let task = this.inFlightChecks.get(flightKey)

      if (!task) {
        if (isBossBatch && this.activeBatchController) {
          this.cancelMarketPriceCheck('superseded')
        }
        const batchController = isBossBatch ? new AbortController() : null
        if (batchController) {
          this.activeBatchController = batchController
        }

        const runBatch = async () => {
          let batchTimedOut = false
          let batchTimer = null
          const effectiveBatchTimeoutMs = isBossBatch ? this.batchTimeoutMs : this.singleItemTimeoutMs
          if (batchController && effectiveBatchTimeoutMs > 0) {
            batchTimer = setTimeout(() => {
              batchTimedOut = true
              try {
                batchController.abort(new DOMException('本服市集批量核价超时', 'AbortError'))
              } catch {
                // ignore
              }
            }, effectiveBatchTimeoutMs)
            batchTimer.unref?.()
          }

          try {
            return await this._runSerialTradeQueries({
              items: toQuery,
              variantId: isBossBatch ? String(variantId || '') : '',
              emitProgress: isBossBatch,
              league: resolvedLeague,
              accountName: auth.accountName,
              chaosPerDivine: effectiveRate,
              catalog,
              existingPricedKeys,
              signal: batchController?.signal,
              isBatchTimedOut: () => batchTimedOut
            })
          } finally {
            if (batchTimer) {
              clearTimeout(batchTimer)
              batchTimer = null
            }
            if (batchController && this.activeBatchController === batchController) {
              this.activeBatchController = null
            }
          }
        }

        task = this.tradeQueue.then(runBatch, runBatch)
        this.tradeQueue = task.then(() => {}, () => {})
        this.inFlightChecks.set(flightKey, task)
        task.finally(() => {
          if (this.inFlightChecks.get(flightKey) === task) {
            this.inFlightChecks.delete(flightKey)
          }
        })
      }

      const batchResult = await task
      checkedCount = Number(batchResult.queriedCount) || 0
      remainingCount = Number(batchResult.remainingCount) || 0
      rateLimited = Boolean(batchResult.rateLimited)
      retryAfterSec = Number(batchResult.retryAfterSec) || 0
      retryAtMs = Number(batchResult.retryAtMs) || 0
      cancelled = Boolean(batchResult.cancelled)
      timedOut = Boolean(batchResult.timedOut)
      Object.assign(prices, batchResult.prices)
      Object.assign(noListings, batchResult.noListings || {})
      Object.assign(errors, batchResult.errors)

      if (Object.keys(batchResult.cacheEntries).length > 0) {
        this.setTradeCacheEntries(resolvedLeague, batchResult.cacheEntries)
        await this.persistTradeCache()
      }
    }

    return {
      variantId: String(variantId || ''),
      league: resolvedLeague,
      chaosPerDivine: effectiveRate,
      totalTargetCount: targetItems.length,
      checkedCount,
      cachedCount,
      skippedCatalogCount,
      skippedNoListingCount,
      failedCount: Object.keys(errors).length,
      remainingCount,
      rateLimited,
      retryAfterSec,
      retryAtMs,
      cancelled,
      timedOut,
      prices,
      noListings,
      errors
    }
  }

  _resolveCheckTargetItems({ variantId = '', itemKeys = [] } = {}) {
    const requestedKeys = Array.isArray(itemKeys) ? itemKeys.map((k) => String(k || '').trim()).filter(Boolean) : []
    if (requestedKeys.length > 0) {
      const seen = new Set()
      const list = []
      for (const key of requestedKeys) {
        if (seen.has(key)) continue
        const item = this.catalogItemsByKey.get(key)
        if (item) {
          seen.add(key)
          list.push(item)
        }
      }
      return list
    }

    const variant = findBossVariantById(variantId, BOSS_PROFIT_CATALOG)
    if (!variant) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '未找到对应的 Boss 配置')
    }

    // 按需整 Boss 核价：优先核查所有盲盒/特例项、未计价门票、以及国服高价值/强辅掉落（避免单次请求过多触发 429）
    const seen = new Set()
    const prioritized = []
    const pushIfNew = (item) => {
      if (!item?.itemKey || seen.has(item.itemKey)) return
      seen.add(item.itemKey)
      prioritized.push(item)
    }

    for (const d of variant.drops || []) {
      if (STRICT_TRADE_ONLY_POLICIES.has(d.pricingPolicy)) {
        pushIfNew(d)
      }
    }
    for (const d of variant.drops || []) {
      if (d.highValue || d.pricingPolicy === 'catalog_gem_lv1') {
        pushIfNew(d)
      }
    }
    for (const t of variant.tickets || []) {
      pushIfNew(t)
    }
    if (this.server.id === 'cn') {
      for (const d of variant.drops || []) {
        pushIfNew(d)
      }
    }
    return prioritized
  }

  _sharedTradeSiblingItems(item) {
    if (item?.tradeFilter?.kind !== 'map_t17') return []
    const siblings = []
    for (const candidate of this.catalogItemsByKey.values()) {
      if (candidate?.tradeFilter?.kind === 'map_t17' && candidate.itemKey !== item.itemKey) {
        siblings.push(candidate)
      }
    }
    return siblings
  }

  async _runSerialTradeQueries({
    items,
    variantId = '',
    emitProgress = false,
    league,
    accountName,
    chaosPerDivine,
    catalog,
    existingPricedKeys = new Set(),
    signal = undefined,
    isBatchTimedOut = () => false
  }) {
    const prices = {}
    const noListings = {}
    const errors = {}
    const cacheEntries = {}
    const total = items.length
    let completed = 0
    let queriedCount = 0
    let attemptedNetworkCount = 0
    let remainingCount = 0
    let rateLimited = false
    let retryAfterSec = 0
    let retryAtMs = 0
    let cancelled = false
    let timedOut = false
    let finalStatus = 'completed'

    const reportProgress = (extra = {}) => {
      if (!emitProgress) return
      this._emitCheckProgress({
        serverId: this.server.id,
        league,
        variantId,
        running: true,
        completed,
        total,
        checkedCount: queriedCount,
        failedCount: Object.keys(errors).length,
        currentItemKey: '',
        currentItemName: '',
        waitSeconds: 0,
        status: 'running',
        retryAfterSec: 0,
        ...extra
      })
    }

    try {
      for (let i = 0; i < items.length; i += 1) {
        if (signal?.aborted) {
          if (isBatchTimedOut()) {
            timedOut = true
            finalStatus = 'timeout'
          } else {
            cancelled = true
            finalStatus = 'cancelled'
          }
          remainingCount = Math.max(0, items.length - i)
          break
        }

        const item = items[i]
        const itemLabel = this.server.id === 'cn' ? (item.nameCn || item.nameEn || item.itemKey) : (item.nameEn || item.nameCn || item.itemKey)
        if (prices[item.itemKey]) {
          completed += 1
          reportProgress({ currentItemKey: item.itemKey, currentItemName: itemLabel })
          continue
        }

        reportProgress({
          currentItemKey: item.itemKey,
          currentItemName: itemLabel,
          waitSeconds: 0
        })

        try {
          await this._checkRateLimitOrWait({
            group: 'search',
            signal,
            minDelayMs: attemptedNetworkCount > 0 ? 900 : 0,
            onWait: (waitSeconds) => {
              reportProgress({
                currentItemKey: item.itemKey,
                currentItemName: itemLabel,
                waitSeconds
              })
            }
          })

          attemptedNetworkCount += 1
          const result = await runWithAbortAndTimeout(
            (itemSignal) => this._querySingleItem({
              item,
              league,
              accountName,
              chaosPerDivine,
              catalog,
              hasExistingPrice: existingPricedKeys.has(item.itemKey),
              signal: itemSignal,
              skipPreSearchWait: true,
              onRateLimitWait: (waitSeconds) => {
                reportProgress({
                  currentItemKey: item.itemKey,
                  currentItemName: itemLabel,
                  waitSeconds
                })
              }
            }),
            {
              signal,
              timeoutMs: this.singleItemTimeoutMs,
              timeoutMessage: `${this.server.label}市集核价超时（${itemLabel}），请稍后重试`
            }
          )

          queriedCount += 1
          completed += 1
          prices[item.itemKey] = result.priceEntry
          cacheEntries[item.itemKey] = result.cacheEntry

          const liveCacheBatch = { [item.itemKey]: result.cacheEntry }
          const livePriceBatch = { [item.itemKey]: result.priceEntry }

          // 3.30 全部 5 张 T17 共享同一底材「梦魇地图 / Nightmare Map」，一次核价同步刷新 5 张门票实价与缓存，
          // 同时按各自条目独立解析图标（保留各自官方图腾与离线兜底不掉图）。
          for (const sibling of this._sharedTradeSiblingItems(item)) {
            const { icon, fallbackIcon } = this.resolveItemIcons(sibling, catalog, result.tradeIcon)
            const siblingCache = {
              ...result.cacheEntry,
              icon,
              fallbackIcon
            }
            const siblingPrice = {
              ...result.priceEntry,
              icon,
              fallbackIcon
            }
            cacheEntries[sibling.itemKey] = siblingCache
            prices[sibling.itemKey] = siblingPrice
            liveCacheBatch[sibling.itemKey] = siblingCache
            livePriceBatch[sibling.itemKey] = siblingPrice
          }

          // 每核完一项立即写入内存缓存并推送给前端上屏，避免整批结束前界面毫无反馈
          this.setTradeCacheEntries(league, liveCacheBatch)
          this._emitPricesUpdated({
            serverId: this.server.id,
            league,
            source: 'trade',
            prices: livePriceBatch
          })
          reportProgress({
            currentItemKey: item.itemKey,
            currentItemName: itemLabel,
            waitSeconds: 0
          })
        } catch (error) {
          if (isAbortLikeError(error) || signal?.aborted) {
            if (isBatchTimedOut()) {
              timedOut = true
              finalStatus = 'timeout'
            } else {
              cancelled = true
              finalStatus = 'cancelled'
            }
            remainingCount = Math.max(0, items.length - i)
            break
          }

          const preservedExistingPrice = error?.details?.reason === 'no_listings' && existingPricedKeys.has(item.itemKey)
          errors[item.itemKey] = {
            code: String(error?.code || 'CHECK_FAILED'),
            message: preservedExistingPrice
              ? '当前网页市集暂无在售挂单，已保留原有有效价格'
              : String(error?.message || '市集核价失败'),
            details: {
              ...(error?.details || {}),
              ...(preservedExistingPrice ? { preservedExistingPrice: true } : {})
            }
          }

          let lastNoListing = null
          if (error?.details?.reason === 'no_listings') {
            for (const target of [item, ...this._sharedTradeSiblingItems(item)]) {
              if (existingPricedKeys.has(target.itemKey)) continue
              const noListingRec = this._getFreshNoListingEntry(league, target.itemKey)
              if (noListingRec) {
                const entry = this._buildNoListingPriceEntry(target, noListingRec, catalog)
                noListings[target.itemKey] = entry
                if (target.itemKey === item.itemKey) {
                  lastNoListing = { itemKey: target.itemKey, entry }
                }
              }
            }
          }

          // 登录失效时立即中止，避免无效重试
          if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED) {
            remainingCount = Math.max(0, items.length - i)
            finalStatus = 'error'
            break
          }

          // 遇限流惩罚立即中止并保留已查结果，绝不在后台静默死等 429 惩罚窗口
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
            const rawRetry = Number(error?.details?.retryAfter) || Math.ceil((Number(this.tradeClient?.getRecommendedDelayMs?.('search')) || 0) / 1000)
            retryAfterSec = Math.max(1, Number.isFinite(rawRetry) && rawRetry > 0 ? Math.ceil(rawRetry) : 10)
            retryAtMs = Number(error?.details?.retryAt) || (this.now() + retryAfterSec * 1000)
            rateLimited = true
            remainingCount = Math.max(0, items.length - i)
            finalStatus = 'rate_limited'
            break
          }

          completed += 1
          reportProgress({
            currentItemKey: item.itemKey,
            currentItemName: itemLabel,
            waitSeconds: 0,
            ...(lastNoListing ? { lastNoListing } : {})
          })
        }
      }
    } finally {
      reportProgress({
        running: false,
        waitSeconds: 0,
        status: finalStatus,
        retryAfterSec
      })
    }

    return {
      prices,
      noListings,
      errors,
      cacheEntries,
      queriedCount,
      remainingCount,
      rateLimited,
      retryAfterSec,
      retryAtMs,
      cancelled,
      timedOut
    }
  }

  async _querySingleItem({
    item,
    league,
    accountName,
    chaosPerDivine,
    catalog,
    hasExistingPrice = false,
    signal = undefined,
    background = false,
    skipPreSearchWait = false,
    onRateLimitWait = null
  }) {
    const queryPayload = buildBossItemTradeQuery(item, { serverId: this.server.id })
    if (!skipPreSearchWait) {
      await this._checkRateLimitOrWait({
        group: 'search',
        signal,
        minDelayMs: 0,
        onWait: onRateLimitWait
      })
    }

    const searchResult = await this.tradeClient.search(league, queryPayload, { signal, background })
    if (!searchResult || typeof searchResult !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}市集搜索返回无效`)
    }
    const queryId = encodeTradeQueryId(searchResult.id)
    const tradeUrl = `${this.server.origin}/trade/search/${encodeURIComponent(league)}/${queryId}`
    const rawIds = Array.isArray(searchResult.result)
      ? searchResult.result
      : (searchResult.result && typeof searchResult.result === 'object' ? Object.keys(searchResult.result) : [])
    const ids = rawIds.slice(0, 10)
    if (!ids.length) {
      const likelyCurrencyExchange = isLikelyCurrencyExchangeItem(item, this.server.id)
      const message = likelyCurrencyExchange
        ? '网页市集暂无挂单（此类通货/碎片主要在游戏内通货市集交易，可直接手动填价）'
        : `当前「${league}」暂无在售挂单`
      const nowMs = this.now()
      const checkedAt = new Date(nowMs).toISOString()
      const expiresAt = new Date(nowMs + Math.max(this.emptyResultTtlMs, 30 * 60 * 1000)).toISOString()
      const targets = [item, ...this._sharedTradeSiblingItems(item)]
      if (!hasExistingPrice) {
        for (const target of targets) {
          this._setNoListingEntry(league, target.itemKey, {
            message,
            likelyCurrencyExchange,
            checkedAt,
            expiresAt,
            emptyCount: 1,
            provider: `${this.server.id}-trade`
          })
          if (this.crowdsourcedPriceProvider?.mergeLocalEmptyObservation) {
            this.crowdsourcedPriceProvider.mergeLocalEmptyObservation(league, {
              itemKey: target.itemKey,
              nameZh: target.nameCn || '',
              nameEn: target.nameEn || '',
              status: 'no_listings',
              checkedAt,
              expiresAt,
              emptyCount: 1,
              likelyCurrencyExchange,
              message
            })
          }
        }
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, message, {
        reason: 'no_listings',
        likelyCurrencyExchange,
        checkedAt,
        expiresAt
      })
    }

    await this._checkRateLimitOrWait({
      group: 'fetch',
      signal,
      minDelayMs: 0,
      onWait: onRateLimitWait
    })
    const fetched = await this.tradeClient.fetch(searchResult.id, ids, { signal, league, background })
    const rawEntries = (fetched?.result || []).filter(Boolean)

    const pricingMode = resolveTradeStatusOption(this.server.id) === 'securable' ? 'securable' : 'non_instant'
    const summary = summarizeMarketListings(rawEntries, {
      accountName,
      chaosPerDivine,
      total: Number(searchResult.total) || rawIds.length,
      tradeUrl,
      pricingMode
    })

    const rate = positiveNumber(chaosPerDivine)
    const selfLower = String(accountName || '').trim().toLowerCase()
    const seenSellers = new Set()
    const samplePricesChaos = []
    let skippedDivineBecauseNoRate = 0
    for (const entry of rawEntries) {
      const price = entry?.listing?.price
      const amount = positiveNumber(price?.amount)
      const curr = String(price?.currency || '').trim().toLowerCase()
      if (!amount || !curr) continue
      const acc = entry?.listing?.account || {}
      const sellerAcc = String(acc.name || '').trim()
      if (selfLower && sellerAcc && sellerAcc.toLowerCase() === selfLower) continue
      const sellerKey = (sellerAcc || String(acc.lastCharacterName || '').trim() || String(entry?.id || '')).toLowerCase()
      if (!sellerKey || seenSellers.has(sellerKey)) continue
      seenSellers.add(sellerKey)
      if (curr === 'divine') {
        if (!rate) {
          skippedDivineBecauseNoRate += 1
          continue
        }
        samplePricesChaos.push(Number((amount * rate).toFixed(2)))
      } else if (curr === 'chaos') {
        samplePricesChaos.push(Number(amount.toFixed(2)))
      }
    }
    samplePricesChaos.sort((a, b) => a - b)

    if (skippedDivineBecauseNoRate > 0 && !rate) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        '挂单包含神圣石标价，但当前缺少有效 D:C 汇率，已中止本次价格汇总以防失真',
        { reason: 'missing_dc_rate', skippedDivineBecauseNoRate }
      )
    }

    const chaosValue = positiveNumber(summary.medianChaos)
      ?? (positiveNumber(summary.medianDivine) && rate
        ? Number((summary.medianDivine * rate).toFixed(2))
        : null)

    if (!chaosValue) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        rate
          ? '市集前 10 条挂单中未能换算出有效混沌石价格'
          : '挂单以神圣石标价，但当前缺少有效 D:C 汇率'
      )
    }

    // 国服纯净标准品顺带向众包价格库贡献匿名观测（严格排除未鉴定盲盒与特殊圈过滤项）
    if (
      this.server.id === 'cn' &&
      this.observationReporter &&
      !STRICT_TRADE_ONLY_POLICIES.has(item.pricingPolicy)
    ) {
      try {
        const dcRate = chaosPerDivine > 0 ? { value: chaosPerDivine, source: 'cn-price-db' } : null
        const strictStats = computeObservationPriceStats(rawEntries, { accountName, dcRate, league })
        if (strictStats) {
          const cleanName = stripDisplayQualifier(item.nameCn || item.nameEn)
          const isT17Map = item.tradeFilter?.kind === 'map_t17'
          const kind = item.pricingPolicy === 'catalog_gem_lv1'
            ? 'gem'
            : (item.pricingPolicy === 'catalog_unique'
                ? 'unique'
                : (item.tradeFilter?.kind === 'unique_map'
                    ? 'unique_map'
                    : (isT17Map ? 'map' : 'exact')))
          const obsName = isT17Map ? (item.baseTypeCn || cleanName) : cleanName
          const candidate = {
            league,
            kind,
            category: kind === 'gem' ? 'gem' : (kind === 'unique' ? 'unique' : (isT17Map ? 'map' : 'fragment')),
            name: obsName,
            baseType: item.baseTypeCn || cleanName,
            links: 0,
            gemLevel: kind === 'gem' ? 1 : null,
            gemQuality: kind === 'gem' ? 0 : null,
            corrupted: false,
            mapTier: null,
            blightType: null,
            lowConfidence: kind === 'unique' ? isHighVarianceUnique(cleanName, item.baseTypeCn || cleanName) : false
          }
          candidate.itemKey = buildStandardItemKey(candidate)
          this.observationReporter.recordDirectObservation({
            serverMode: this.server.id,
            league,
            queryId: searchResult.id,
            candidate,
            rawEntries,
            total: Number(searchResult.total) || rawIds.length,
            accountName,
            dcRate
          })
        }
      } catch {
        // 众包上报异常不影响核价主流程
      }
    }

    this._clearNoListingEntry(league, item.itemKey)

    const nowMs = this.now()
    const updatedAt = new Date(nowMs).toISOString()
    const tradeIcon = String(rawEntries.find((entry) => entry?.item?.icon)?.item?.icon || '').trim()
    const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, tradeIcon)

    const cacheEntry = {
      chaosValue: Number(chaosValue.toFixed(2)),
      listingCount: summary.sampleCount,
      totalListings: summary.totalListings,
      minChaos: positiveNumber(summary.minChaos),
      maxChaos: positiveNumber(summary.maxChaos),
      pricingMode,
      tradeUrl,
      icon,
      fallbackIcon,
      updatedAt,
      checkedAtMs: nowMs
    }
    const priceEntry = {
      ...cacheEntry,
      source: 'trade',
      provider: `${this.server.id}-trade`,
      fromCache: false
    }
    const backfillStats = {
      sellerCount: samplePricesChaos.length || summary.sampleCount,
      samplePricesChaos,
      currency: summary.dominantCurrency || 'chaos'
    }
    return { priceEntry, cacheEntry, tradeIcon, backfillStats }
  }
}

export function resolveBossProfitCacheFile(dataRoot) {
  return path.join(dataRoot, 'boss-profit', 'trade-price-cache.json')
}
