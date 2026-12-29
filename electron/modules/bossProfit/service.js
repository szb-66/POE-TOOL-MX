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
import {
  UNIQUE_ITEM_PLACEHOLDER_ID,
  safeUniqueItemImageId,
  uniqueItemImageUrl
} from '../priceCheck/uniqueItemSnapshotCore.js'

export const BOSS_PROFIT_TRADE_CACHE_TTL_MS = 30 * 60 * 1000
const THREAD_OF_HOPE_RING_STAT_ID = 'explicit.stat_3642528642'
const THREAD_OF_HOPE_MASSIVE_OPTION = 5
const STRICT_TRADE_ONLY_POLICIES = new Set(['trade_unidentified', 'trade_special'])

export function stripDisplayQualifier(name = '') {
  return String(name || '')
    .replace(/[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+)[^）)]*[）)]/gi, '')
    .trim()
}

function positiveNumber(val) {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? n : null
}

function buildLookupNameCandidates(item) {
  const names = []
  const push = (val) => {
    const clean = String(val || '').trim()
    if (!clean) return
    const key = normalizeNameKey(clean)
    if (key && !names.includes(key)) names.push(key)
    const stripped = normalizeNameKey(stripDisplayQualifier(clean))
    if (stripped && !names.includes(stripped)) names.push(stripped)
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
        const list = uniqueMaps[key]
        if (Array.isArray(list) && list.length) {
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
      const pool = uncorruptedLowLinks.length
        ? uncorruptedLowLinks
        : list.filter((e) => (Number(e.links) || 0) < 5)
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
    const misc = {
      identified: { option: 'false' },
      corrupted: { option: 'false' }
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
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.misc_filters = { filters: { corrupted: { option: 'false' } } }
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
    tradeClient = null,
    auth = null,
    priceCheckService = null,
    getLeague = null,
    getDefaultIntlLeague = null,
    observationReporter = null,
    uniqueItemImages = null,
    uniqueItemCatalog = null,
    tradeCacheTtlMs = BOSS_PROFIT_TRADE_CACHE_TTL_MS,
    waitImpl = waitWithAbort,
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server?.id || 'cn')
    this.cacheFile = String(cacheFile || '')
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.tradeClient = tradeClient
    this.auth = auth
    this.priceCheckService = priceCheckService
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.getDefaultIntlLeague = typeof getDefaultIntlLeague === 'function' ? getDefaultIntlLeague : null
    this.observationReporter = observationReporter
    this.uniqueItemImages = uniqueItemImages
    this.uniqueItemCatalog = uniqueItemCatalog
    this._cachedUniqueCatalogRef = null
    this._cachedUniqueIconIndex = null
    this.tradeCacheTtlMs = tradeCacheTtlMs
    this.waitImpl = waitImpl
    this.now = now

    this.catalogItemsByKey = new Map(
      collectCatalogPricingItems(BOSS_PROFIT_CATALOG).map((item) => [item.itemKey, item])
    )
    this.tradeCacheLoaded = false
    this.tradeCache = {} // { `${serverId}::${league}`: { [itemKey]: entry } }
    this.tradeQueue = Promise.resolve()
    this.inFlightChecks = new Map()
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

    const { chaosPerDivine, source: dcRateSource } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog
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
    for (const [itemKey, item] of targetEntries) {
      const cachedTrade = tradeCacheMap[itemKey]
      const icon = pickIconFromCatalog(item, catalog)
      if (cachedTrade) {
        priceMap[itemKey] = {
          chaosValue: Number(cachedTrade.chaosValue),
          source: 'trade',
          provider: `${this.server.id}-trade`,
          icon: cachedTrade.icon || icon,
          listingCount: cachedTrade.listingCount ?? null,
          totalListings: cachedTrade.totalListings ?? null,
          tradeUrl: cachedTrade.tradeUrl || '',
          updatedAt: cachedTrade.updatedAt || ''
        }
        continue
      }
      const matched = matchCatalogPriceForItem(item, catalog, { serverId: this.server.id })
      if (matched) {
        priceMap[itemKey] = {
          ...matched,
          icon: matched.icon || icon
        }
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
      priceMap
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

  resolveChaosPerDivine({ league = '', catalog = null, explicitRate = 0 } = {}) {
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

    const dcInfo = this.priceCheckService?.currentDcRate?.(league) || null
    const dcValue = positiveNumber(dcInfo?.value)
    const dcSource = String(dcInfo?.source || '')
    const allowedForLeague = !isolatedLeague || dcSource === 'trade-sample' || dcSource === 'manual'
    if (dcValue && allowedForLeague) {
      return { chaosPerDivine: Number(dcValue.toFixed(2)), source: dcSource || 'trade-sample' }
    }

    return { chaosPerDivine: 0, source: 'unavailable' }
  }

  async getSnapshot({ league = '', forceRefresh = false } = {}) {
    await this.ensureTradeCacheLoaded()
    const resolvedLeague = await this.resolveEffectiveLeague(league)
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
    } = await this.loadPriceCatalog({
      league: resolvedLeague,
      forceRefresh: Boolean(forceRefresh)
    })
    const { chaosPerDivine, source: dcRateSource } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog
    })
    const tradeCacheMap = this.getFreshTradeCacheMap(resolvedLeague)

    const priceMap = {}
    const iconMap = {}
    const hasValidCatalog = Boolean(catalog && snapshotAvailable)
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
          tradeUrl: cachedTrade.tradeUrl || '',
          updatedAt: cachedTrade.updatedAt || ''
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
        const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog)
        if (icon || fallbackIcon) {
          iconMap[itemKey] = { icon, fallbackIcon }
          // 仅当价格目录有效且未处于刷新失败空目录态时才将无价图标条目附入 priceMap，
          // 彻底解耦纯图标映射与有效价格目录/缓存保留判定。
          if (hasValidCatalog && !refreshFailed) {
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
    }

    const catalogUpdatedAt = String(catalog?.updatedAt || '')
    const effectiveUpdatedAt = catalogUpdatedAt || (catalog ? new Date(this.now()).toISOString() : '')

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
      snapshotAvailable: Boolean(snapshotAvailable),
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
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再核查本服实价`
      )
    }
    if (this.server.id === 'cn' && !auth.authenticated) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.SESSION_EXPIRED,
        '国服本服市集核价需要先登录国服账号，请前往「设置 → 账号与赛季」完成登录'
      )
    }

    const targetItems = this._resolveCheckTargetItems({ variantId, itemKeys })
    if (!targetItems.length) {
      return {
        league: resolvedLeague,
        checkedCount: 0,
        cachedCount: 0,
        failedCount: 0,
        prices: {},
        errors: {}
      }
    }

    const { catalog } = await this.loadPriceCatalog({ league: resolvedLeague, forceRefresh: false })
    const { chaosPerDivine: effectiveRate } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog,
      explicitRate: chaosPerDivine
    })

    const freshCache = this.getFreshTradeCacheMap(resolvedLeague)
    const prices = {}
    const errors = {}
    const toQuery = []
    let cachedCount = 0

    for (const item of targetItems) {
      const cached = freshCache[item.itemKey]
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
          tradeUrl: cached.tradeUrl || '',
          updatedAt: cached.updatedAt || '',
          fromCache: true
        }
        cachedCount += 1
      } else {
        toQuery.push(item)
      }
    }

    let checkedCount = 0
    if (toQuery.length > 0) {
      const flightKey = `${this.server.id}::${resolvedLeague}::${toQuery.map((i) => i.itemKey).sort().join(',')}`
      const runBatch = () => this._runSerialTradeQueries({
        items: toQuery,
        league: resolvedLeague,
        accountName: auth.accountName,
        chaosPerDivine: effectiveRate,
        catalog
      })

      let task = this.inFlightChecks.get(flightKey)
      if (!task) {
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
      Object.assign(prices, batchResult.prices)
      Object.assign(errors, batchResult.errors)

      if (Object.keys(batchResult.cacheEntries).length > 0) {
        this.setTradeCacheEntries(resolvedLeague, batchResult.cacheEntries)
        await this.persistTradeCache()
      }
    }

    return {
      league: resolvedLeague,
      chaosPerDivine: effectiveRate,
      checkedCount,
      cachedCount,
      failedCount: Object.keys(errors).length,
      prices,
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

  async _runSerialTradeQueries({ items, league, accountName, chaosPerDivine, catalog }) {
    const prices = {}
    const errors = {}
    const cacheEntries = {}
    let queriedCount = 0

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (prices[item.itemKey]) continue
      if (queriedCount > 0) {
        const delayMs = Math.max(900, this.tradeClient.getRecommendedDelayMs?.('search') || 900)
        await this.waitImpl(delayMs)
      }

      try {
        const result = await this._querySingleItem({
          item,
          league,
          accountName,
          chaosPerDivine,
          catalog
        })
        queriedCount += 1
        prices[item.itemKey] = result.priceEntry
        cacheEntries[item.itemKey] = result.cacheEntry

        // 3.30 全部 5 张 T17 共享同一底材「梦魇地图 / Nightmare Map」，一次核价同步刷新 5 张门票实价与缓存，
        // 同时按各自条目独立解析图标（保留各自官方图腾与离线兜底不掉图）。
        for (const sibling of this._sharedTradeSiblingItems(item)) {
          const { icon, fallbackIcon } = this.resolveItemIcons(sibling, catalog, result.tradeIcon)
          const siblingCache = {
            ...result.cacheEntry,
            icon,
            fallbackIcon
          }
          cacheEntries[sibling.itemKey] = siblingCache
          prices[sibling.itemKey] = {
            ...result.priceEntry,
            icon,
            fallbackIcon
          }
        }
      } catch (error) {
        errors[item.itemKey] = {
          code: String(error?.code || 'CHECK_FAILED'),
          message: String(error?.message || '市集核价失败'),
          details: error?.details || {}
        }
        // 登录失效或限流严重时立刻停止队列，避免刷爆 429
        if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED) {
          break
        }
        if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
          const retryAfter = Number(error?.details?.retryAfter) || 0
          if (retryAfter > 0 && retryAfter <= 12) {
            await this.waitImpl(retryAfter * 1000 + 300)
          } else {
            break
          }
        }
      }
    }

    return { prices, errors, cacheEntries, queriedCount }
  }

  async _querySingleItem({ item, league, accountName, chaosPerDivine, catalog }) {
    const queryPayload = buildBossItemTradeQuery(item, { serverId: this.server.id })
    const searchWait = this.tradeClient.getRecommendedDelayMs?.('search') || 0
    if (searchWait > 900) {
      await this.waitImpl(searchWait)
    }

    const searchResult = await this.tradeClient.search(league, queryPayload)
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
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `当前「${league}」暂无在售挂单`)
    }

    const fetchWait = this.tradeClient.getRecommendedDelayMs?.('fetch') || 0
    if (fetchWait > 400) {
      await this.waitImpl(fetchWait)
    }
    const fetched = await this.tradeClient.fetch(searchResult.id, ids)
    const rawEntries = (fetched?.result || []).filter(Boolean)

    const summary = summarizeMarketListings(rawEntries, {
      accountName,
      chaosPerDivine,
      total: Number(searchResult.total) || rawIds.length,
      tradeUrl
    })

    const chaosValue = positiveNumber(summary.medianChaos)
      ?? (positiveNumber(summary.medianDivine) && chaosPerDivine > 0
        ? Number((summary.medianDivine * chaosPerDivine).toFixed(2))
        : null)

    if (!chaosValue) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        chaosPerDivine > 0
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

    const nowMs = this.now()
    const updatedAt = new Date(nowMs).toISOString()
    const tradeIcon = String(rawEntries.find((entry) => entry?.item?.icon)?.item?.icon || '').trim()
    const { icon, fallbackIcon } = this.resolveItemIcons(item, catalog, tradeIcon)

    const cacheEntry = {
      chaosValue: Number(chaosValue.toFixed(2)),
      listingCount: summary.sampleCount,
      totalListings: summary.totalListings,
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
    return { priceEntry, cacheEntry, tradeIcon }
  }
}

export function resolveBossProfitCacheFile(dataRoot) {
  return path.join(dataRoot, 'boss-profit', 'trade-price-cache.json')
}
