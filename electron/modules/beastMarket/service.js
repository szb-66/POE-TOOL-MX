import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import {
  BEAST_MARKET_CATALOG,
  HOT_BEAST_IDS,
  findBeastCatalogEntry
} from '../../../shared/beastMarketCatalog.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { DEFAULT_BROWSER_NOT_FOUND_MESSAGE, openExternalUrl } from '../window/externalLinks.js'
import { normalizeNameKey, resolveIconUrl } from '../stashValuation/priceProvider.js'
import {
  resolveTradeStatusOption,
  summarizeMarketListings,
  waitWithAbort
} from '../valuableBases/marketPricing.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import {
  buildStandardItemKey,
  computeObservationPriceStats
} from '../cnPriceDb/observationReporter.js'
import { mergeCrowdsourcedMaps, mergeEmptyMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'

export const BEAST_MARKET_TRADE_CACHE_TTL_MS = 30 * 60 * 1000
export const BEAST_MARKET_EMPTY_RESULT_TTL_MS = 30 * 60 * 1000

const BEAST_SERVER_SLUG_OVERRIDES = Object.freeze({
  Craicic_Croaker: 'craicic-chimeral'
})

export function slugifyBeastCatalogId(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

/**
 * 将 51 只红兽目录条目归一化为与服务端 market-price-catalog.js 100% 对齐的标准键 `beast:<slug>`。
 */
export function resolveBeastCrowdsourcedItemKey(beast) {
  if (!beast || typeof beast !== 'object') return ''
  const idRaw = String(beast.id || '').trim()
  if (idRaw && BEAST_SERVER_SLUG_OVERRIDES[idRaw]) {
    return `beast:${BEAST_SERVER_SLUG_OVERRIDES[idRaw]}`
  }
  const slug = slugifyBeastCatalogId(idRaw || beast.enName || '')
  return slug ? `beast:${slug}` : ''
}

export function parseAllowedBeastTradeUrl(rawUrl, expectedOrigin) {
  const cleanUrl = String(rawUrl || '').trim()
  if (!cleanUrl || !expectedOrigin) return ''
  let expected
  let parsed
  try {
    expected = new URL(expectedOrigin)
    parsed = new URL(cleanUrl)
  } catch {
    return ''
  }
  if (expected.protocol !== 'https:' || parsed.protocol !== 'https:') return ''
  if (parsed.origin !== expected.origin) return ''
  if (parsed.username !== '' || parsed.password !== '') return ''
  if (!parsed.pathname.startsWith('/trade/')) return ''
  return parsed.toString()
}

function positiveNumber(val) {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? n : null
}

function finiteNumber(val, fallback = null) {
  if (val === null || val === undefined || val === '') return fallback
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function parseOptionalChange7d(raw) {
  if (!raw || typeof raw !== 'object') return null
  const direct = finiteNumber(raw.change7d, null)
  if (direct !== null) return Number(direct.toFixed(2))
  const fromSpark = finiteNumber(raw.sparkline?.totalChange ?? raw.sparkLine?.totalChange, null)
  return fromSpark !== null ? Number(fromSpark.toFixed(2)) : null
}

function normalizeLeagueLookupKey(league) {
  return String(league || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/赛季$/u, '')
}

function findLeagueBucket(byLeague, targetLeague) {
  if (!byLeague || typeof byLeague !== 'object') return null
  const raw = String(targetLeague || '').trim()
  if (!raw) return null
  if (byLeague[raw] && typeof byLeague[raw] === 'object') {
    return byLeague[raw]
  }
  const normalizedTarget = normalizeLeagueLookupKey(raw)
  if (!normalizedTarget) return null
  for (const [key, bucket] of Object.entries(byLeague)) {
    if (!bucket || typeof bucket !== 'object') continue
    if (normalizeLeagueLookupKey(key) === normalizedTarget) return bucket
  }
  return null
}

function buildBeastCrowdsourcedKeys(beast) {
  const canonicalKey = resolveBeastCrowdsourcedItemKey(beast)
  const idRaw = String(beast?.id || '').trim()
  const idLower = idRaw.toLowerCase()
  const idSlug = slugifyBeastCatalogId(idRaw)
  const enSlug = slugifyBeastCatalogId(beast?.enName)
  const cnKey = normalizeNameKey(beast?.cnName)
  const enKey = normalizeNameKey(beast?.enName)
  return [...new Set([
    canonicalKey,
    idSlug ? `beast:${idSlug}` : '',
    enSlug ? `beast:${enSlug}` : '',
    idRaw ? `beast:${idRaw}` : '',
    idLower ? `beast:${idLower}` : '',
    cnKey ? `beast:${cnKey}` : '',
    enKey ? `beast:${enKey}` : '',
    cnKey ? `exact:beast:${cnKey}` : '',
    enKey ? `exact:beast:${enKey}` : '',
    cnKey ? `exact:invitation:${cnKey}` : '',
    enKey ? `exact:invitation:${enKey}` : '',
    cnKey ? `exact:other:${cnKey}` : '',
    enKey ? `exact:other:${enKey}` : ''
  ].filter(Boolean))]
}

function extractDistinctSellerChaosSamples(rawEntries = [], { accountName = '', chaosPerDivine = 0 } = {}) {
  const selfLower = String(accountName || '').trim().toLowerCase()
  const rate = positiveNumber(chaosPerDivine)
  const seen = new Set()
  const prices = []
  for (const entry of Array.isArray(rawEntries) ? rawEntries : []) {
    const price = entry?.listing?.price
    const amount = positiveNumber(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    if (!amount || (currency !== 'chaos' && currency !== 'divine')) continue
    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '').trim()
    if (selfLower && sellerAccount && sellerAccount.toLowerCase() === selfLower) continue
    const sellerKey = (sellerAccount || String(account.lastCharacterName || '').trim() || String(entry?.id || '')).toLowerCase()
    if (!sellerKey || seen.has(sellerKey)) continue
    seen.add(sellerKey)
    if (currency === 'divine') {
      if (!rate) continue
      prices.push(Number((amount * rate).toFixed(2)))
    } else {
      prices.push(Number(amount.toFixed(2)))
    }
  }
  return prices.sort((a, b) => a - b).slice(0, 10)
}

function normalizeCrowdsourcedKeyMap(bucket) {
  const map = new Map()
  if (!bucket || typeof bucket !== 'object') return map

  const register = (key, entry) => {
    if (!entry || typeof entry !== 'object') return
    const k = String(key || entry.itemKey || entry.key || '').trim()
    if (!k) return
    const lower = k.toLowerCase()
    if (!map.has(k)) map.set(k, entry)
    if (!map.has(lower)) map.set(lower, entry)
  }

  if (bucket.itemsByKey && typeof bucket.itemsByKey === 'object' && !Array.isArray(bucket.itemsByKey)) {
    for (const [k, v] of Object.entries(bucket.itemsByKey)) register(k, v)
    return map
  }
  if (bucket.entries && typeof bucket.entries === 'object') {
    if (Array.isArray(bucket.entries)) {
      for (const entry of bucket.entries) register(entry?.itemKey || entry?.key, entry)
    } else {
      for (const [k, v] of Object.entries(bucket.entries)) register(k, v)
    }
    return map
  }
  if (Array.isArray(bucket)) {
    for (const entry of bucket) register(entry?.itemKey || entry?.key, entry)
    return map
  }
  for (const [k, v] of Object.entries(bucket)) {
    if (v && typeof v === 'object') register(k, v)
  }
  return map
}

function formatCnCrowdsourcedEntry(raw, { fallbackUpdatedAt = '' } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const chaosValue = positiveNumber(raw.chaosValue ?? raw.chaos)
  if (!chaosValue) return null
  const divineValue = positiveNumber(raw.divineValue)
  const sellerCount = finiteNumber(raw.sellerCount, null)
  const reporterCount = finiteNumber(raw.reporterCount ?? raw.reporters, null)
  const listingCount = finiteNumber(
    raw.samples ?? raw.listingCount ?? raw.sellerCount ?? raw.reporterCount ?? raw.reporters,
    null
  )
  const confidence = String(raw.confidence || '').trim()
    || (raw.lowConfidence ? 'single_reporter' : 'crowdsourced')
  const lowConfidence = Boolean(raw.lowConfidence)
    || confidence === 'single_reporter'
    || confidence === 'low'

  return {
    chaosValue: Number(chaosValue.toFixed(4)),
    divineValue: divineValue !== null ? Number(divineValue.toFixed(4)) : null,
    change7d: parseOptionalChange7d(raw),
    listingCount,
    sellerCount,
    reporterCount,
    confidence,
    lowConfidence,
    icon: resolveIconUrl(raw.icon || ''),
    baseType: String(raw.baseType || '').trim(),
    source: 'crowdsourced',
    provider: 'cn-price-db',
    updatedAt: String(raw.updatedAt || raw.lastObservedAt || fallbackUpdatedAt || '')
  }
}

/**
 * 构造官方 Trade API 已捕获野兽查询载荷：
 * - 双服统一只发 `query.type`（绝不发 `query.name`，与 test/capturedBeastPriceCheck.test.js 口径完全一致）
 * - `type_filters.category = 'monster.beast'`
 * - `trade_filters.collapse = 'true'` + `price = 'chaos_divine'`
 */
export function buildBeastTradeQuery(beast, { serverId = 'cn' } = {}) {
  if (!beast || typeof beast !== 'object') {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效的野兽定义')
  }
  const typeName = serverId === 'cn'
    ? String(beast.cnName || '').trim()
    : String(beast.enName || '').trim()
  if (!typeName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '野兽名称无效，无法构造市集查询')
  }
  return {
    query: {
      status: { option: resolveTradeStatusOption(serverId) },
      type: typeName,
      stats: [{ type: 'and', filters: [] }],
      filters: {
        type_filters: {
          filters: {
            category: { option: 'monster.beast' }
          }
        },
        trade_filters: {
          filters: {
            collapse: { option: 'true' },
            price: { option: 'chaos_divine' }
          }
        }
      }
    },
    sort: { price: 'asc' }
  }
}

/**
 * 国服专用：仅从国服快照的 crowdsourcedByKeyByLeague、合并后的 crowdsourcedByKey（含 localOverlay）、
 * itemsByLeague 与 catalog.indexes.exactByName 匹配野兽价格。绝不回退国际服 poe.ninja。
 */
export function matchCnSnapshotBeastPrice(beast, { snapshot = null, catalog = null, league = '', crowdsourcedByKey = null } = {}) {
  if (!beast || typeof beast !== 'object') return null
  const cnKey = normalizeNameKey(beast.cnName)
  const enKey = normalizeNameKey(beast.enName)
  const candidateKeys = buildBeastCrowdsourcedKeys(beast)
  const snapshotUpdatedAt = String(snapshot?.generatedAt || catalog?.updatedAt || '')

  // 1) 优先读取合并后的 crowdsourcedByKey（snapshot.crowdsourcedByKeyByLeague + crowdsourcedPriceProvider 含 30m localOverlay）
  const snapshotBucket = findLeagueBucket(snapshot?.crowdsourcedByKeyByLeague, league)
  const snapshotPlainMap = {}
  if (snapshotBucket) {
    const snapKeyMap = normalizeCrowdsourcedKeyMap(snapshotBucket)
    for (const [k, v] of snapKeyMap.entries()) {
      const canonical = String(v?.itemKey || k || '').trim()
      if (canonical && !snapshotPlainMap[canonical]) snapshotPlainMap[canonical] = v
    }
  }
  const mergedMapObj = crowdsourcedByKey && typeof crowdsourcedByKey === 'object'
    ? mergeCrowdsourcedMaps(snapshotPlainMap, crowdsourcedByKey)
    : snapshotPlainMap

  if (Object.keys(mergedMapObj).length > 0) {
    const keyMap = normalizeCrowdsourcedKeyMap(mergedMapObj)
    for (const key of candidateKeys) {
      const hit = keyMap.get(key) || keyMap.get(key.toLowerCase())
      const formatted = formatCnCrowdsourcedEntry(hit, { fallbackUpdatedAt: snapshotUpdatedAt })
      if (formatted) return formatted
    }
    for (const entry of new Set(keyMap.values())) {
      const kind = String(entry?.kind || '').trim().toLowerCase()
      if (kind && kind !== 'beast' && kind !== 'exact') continue
      const entryZh = normalizeNameKey(entry?.nameZh || entry?.name)
      const entryEn = normalizeNameKey(entry?.nameEn)
      if ((cnKey && entryZh === cnKey) || (enKey && (entryEn === enKey || entryZh === enKey))) {
        const formatted = formatCnCrowdsourcedEntry(entry, { fallbackUpdatedAt: snapshotUpdatedAt })
        if (formatted) return formatted
      }
    }
  }

  // 2) 兼容既有 snapshot.itemsByLeague 众包层（按派单键 > 新键 exact:beast:* > 旧键 exact:invitation:* > 名称兜底的优先级匹配）
  const leagueBucket = findLeagueBucket(snapshot?.itemsByLeague, league)
  if (leagueBucket) {
    const rawEntries = Array.isArray(leagueBucket.entries)
      ? leagueBucket.entries
      : (Array.isArray(leagueBucket) ? leagueBucket : [])
    const byKeyLower = new Map()
    for (const raw of rawEntries) {
      if (!raw || typeof raw !== 'object') continue
      const rawKey = String(raw.key || raw.itemKey || '').trim().toLowerCase()
      if (rawKey && !byKeyLower.has(rawKey)) byKeyLower.set(rawKey, raw)
    }
    for (const key of candidateKeys) {
      const hit = byKeyLower.get(key.toLowerCase())
      const formatted = formatCnCrowdsourcedEntry(hit, { fallbackUpdatedAt: snapshotUpdatedAt })
      if (formatted) return formatted
    }
    for (const raw of rawEntries) {
      if (!raw || typeof raw !== 'object') continue
      const kind = String(raw.kind || '').trim().toLowerCase()
      const nameKey = normalizeNameKey(raw.name || raw.nameZh)
      const baseKey = normalizeNameKey(raw.baseType)
      const enNameKey = normalizeNameKey(raw.nameEn)
      const nameMatched = (!kind || kind === 'exact' || kind === 'beast') && (
        (cnKey && (nameKey === cnKey || baseKey === cnKey))
        || (enKey && (enNameKey === enKey || nameKey === enKey))
      )
      if (nameMatched) {
        const formatted = formatCnCrowdsourcedEntry(raw, { fallbackUpdatedAt: snapshotUpdatedAt })
        if (formatted) return formatted
      }
    }
  }

  // 3) 兼容已构建的国服共享 catalog.indexes.exactByName（排除纯通货条目）
  const exactByName = catalog?.indexes?.exactByName
  if (exactByName && typeof exactByName === 'object') {
    for (const key of [cnKey, enKey].filter(Boolean)) {
      const entry = exactByName[key]
      if (!entry || entry.source === 'cn-price-db:currency') continue
      const formatted = formatCnCrowdsourcedEntry(entry, { fallbackUpdatedAt: snapshotUpdatedAt })
      if (formatted) return formatted
    }
  }

  return null
}

/**
 * 国际服专用：从共享 PoeNinjaPriceProvider 目录精确匹配 51 只红兽（type=Beast）。
 */
export function matchIntlCatalogBeastPrice(beast, { catalog = null } = {}) {
  if (!beast || !catalog?.indexes?.exactByName) return null
  const exactByName = catalog.indexes.exactByName
  const keys = [
    normalizeNameKey(beast.enName),
    normalizeNameKey(String(beast.id || '').replace(/_/g, ' '))
  ].filter(Boolean)

  for (const key of keys) {
    const entry = exactByName[key]
    const chaosValue = positiveNumber(entry?.chaosValue)
    if (!chaosValue) continue
    return {
      chaosValue: Number(chaosValue.toFixed(4)),
      divineValue: null,
      change7d: parseOptionalChange7d(entry),
      listingCount: finiteNumber(entry.listingCount, null),
      sellerCount: null,
      reporterCount: null,
      confidence: entry.lowConfidence ? 'low' : 'exact',
      lowConfidence: Boolean(entry.lowConfidence),
      icon: resolveIconUrl(entry.icon || ''),
      baseType: String(entry.baseType || '').trim(),
      source: 'poe.ninja',
      provider: String(catalog.provider || 'poe.ninja'),
      updatedAt: String(catalog.updatedAt || '')
    }
  }
  return null
}

function matchIntlCrowdsourcedBeastPrice(beast, { crowdsourcedByKey = null } = {}) {
  if (!beast || !crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  const keyMap = normalizeCrowdsourcedKeyMap(crowdsourcedByKey)
  if (keyMap.size === 0) return null
  const candidateKeys = buildBeastCrowdsourcedKeys(beast)
  for (const key of candidateKeys) {
    const hit = keyMap.get(key) || keyMap.get(key.toLowerCase())
    const formatted = formatCnCrowdsourcedEntry(hit)
    if (formatted) {
      return { ...formatted, provider: 'crowdsourced' }
    }
  }
  const enKey = normalizeNameKey(beast.enName)
  const cnKey = normalizeNameKey(beast.cnName)
  for (const entry of new Set(keyMap.values())) {
    const kind = String(entry?.kind || '').trim().toLowerCase()
    if (kind && kind !== 'beast' && kind !== 'exact') continue
    const entryEn = normalizeNameKey(entry?.nameEn)
    const entryZh = normalizeNameKey(entry?.nameZh || entry?.name)
    if ((enKey && entryEn === enKey) || (cnKey && entryZh === cnKey)) {
      const formatted = formatCnCrowdsourcedEntry(entry)
      if (formatted) return { ...formatted, provider: 'crowdsourced' }
    }
  }
  return null
}

function formatEmptyBeastHit(raw, { nowMs = Date.now(), provider = '' } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const expiresAt = String(raw.expiresAt || '').trim()
  if (expiresAt) {
    const expMs = Date.parse(expiresAt)
    if (Number.isFinite(expMs) && expMs <= nowMs) return null
  }
  const checkedAt = String(raw.checkedAt || raw.updatedAt || '').trim()
  return {
    checkedAt,
    expiresAt,
    emptyCount: Number(raw.emptyCount) > 0 ? Math.trunc(Number(raw.emptyCount)) : 1,
    message: String(raw.message || '').trim(),
    provider: String(raw.provider || provider || '')
  }
}

export function matchEmptyBeastStatus(beast, {
  snapshot = null,
  catalog = null,
  league = '',
  emptyByKey = null,
  serverId = 'cn',
  nowMs = Date.now()
} = {}) {
  if (!beast || typeof beast !== 'object') return null
  const snapshotBucket = serverId === 'cn' ? findLeagueBucket(snapshot?.emptyByKeyByLeague, league) : null
  const mergedFromCatalog = mergeEmptyMaps(snapshotBucket || {}, catalog?.emptyByKey || {}, { nowMs })
  const merged = mergeEmptyMaps(mergedFromCatalog, emptyByKey || {}, { nowMs })
  if (Object.keys(merged).length === 0) return null

  const keyMap = normalizeCrowdsourcedKeyMap(merged)
  const candidateKeys = buildBeastCrowdsourcedKeys(beast)
  const defaultProvider = serverId === 'cn' ? 'cn-price-db' : 'crowdsourced'
  for (const key of candidateKeys) {
    const hit = keyMap.get(key) || keyMap.get(key.toLowerCase())
    const formatted = formatEmptyBeastHit(hit, { nowMs, provider: defaultProvider })
    if (formatted) return formatted
  }
  const cnKey = normalizeNameKey(beast.cnName)
  const enKey = normalizeNameKey(beast.enName)
  for (const entry of new Set(keyMap.values())) {
    const kind = String(entry?.kind || '').trim().toLowerCase()
    if (kind && kind !== 'beast' && kind !== 'exact') continue
    const entryZh = normalizeNameKey(entry?.nameZh || entry?.name)
    const entryEn = normalizeNameKey(entry?.nameEn)
    if ((cnKey && entryZh === cnKey) || (enKey && (entryEn === enKey || entryZh === enKey))) {
      const formatted = formatEmptyBeastHit(entry, { nowMs, provider: defaultProvider })
      if (formatted) return formatted
    }
  }
  return null
}

const DEFAULT_MAX_AUTO_PACE_WAIT_MS = 12_000

export class BeastMarketService {
  constructor({
    server = getServer('cn'),
    cacheFile = '',
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    crowdsourcedPriceProvider = null,
    backfillReporter = null,
    tradeClient = null,
    auth = null,
    priceCheckService = null,
    getLeague = null,
    getDefaultIntlLeague = null,
    observationReporter = null,
    shell = null,
    tradeCacheTtlMs = BEAST_MARKET_TRADE_CACHE_TTL_MS,
    emptyResultTtlMs = BEAST_MARKET_EMPTY_RESULT_TTL_MS,
    maxAutoPaceWaitMs = DEFAULT_MAX_AUTO_PACE_WAIT_MS,
    waitImpl = waitWithAbort,
    now = () => Date.now()
  } = {}) {
    this.server = getServer(server?.id || 'cn')
    this.cacheFile = String(cacheFile || '')
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.backfillReporter = backfillReporter
    this.tradeClient = tradeClient
    this.auth = auth
    this.priceCheckService = priceCheckService
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.getDefaultIntlLeague = typeof getDefaultIntlLeague === 'function' ? getDefaultIntlLeague : null
    this.observationReporter = observationReporter
    this.shell = shell
    this.tradeCacheTtlMs = tradeCacheTtlMs
    this.emptyResultTtlMs = Math.max(0, Number(emptyResultTtlMs) || 0)
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.waitImpl = waitImpl
    this.now = now

    this.tradeCacheLoaded = false
    this.tradeCache = {}
    this.noListingCache = new Map()
    this.batchAbortController = null
    this.progressListeners = new Set()
  }

  _noListingCacheKey(league, beastId) {
    return `${this.server.id}::${String(league || '').trim() || 'default'}::${String(beastId || '').trim()}`
  }

  _getFreshNoListingEntry(league, beastId) {
    if (!(this.emptyResultTtlMs > 0) || !beastId) return null
    const key = this._noListingCacheKey(league, beastId)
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

  _setNoListingEntry(league, beastId, { checkedAt = '', expiresAt = '', emptyCount = 1, message = '', provider = '' } = {}) {
    if (!(this.emptyResultTtlMs > 0) || !beastId) return null
    const nowMs = this.now()
    const record = {
      checkedAtMs: nowMs,
      checkedAt: String(checkedAt || new Date(nowMs).toISOString()),
      expiresAt: String(expiresAt || new Date(nowMs + this.emptyResultTtlMs).toISOString()),
      emptyCount: Number(emptyCount) > 0 ? Math.trunc(Number(emptyCount)) : 1,
      message: String(message || ''),
      provider: String(provider || `${this.server.id}-trade`)
    }
    this.noListingCache.set(this._noListingCacheKey(league, beastId), record)
    return record
  }

  _clearNoListingEntry(league, beastId) {
    if (!beastId) return
    this.noListingCache.delete(this._noListingCacheKey(league, beastId))
  }

  _pickFresherNoListing(localEntry, remoteEntry) {
    if (!localEntry) return remoteEntry || null
    if (!remoteEntry) return localEntry
    const localTs = Date.parse(localEntry.checkedAt || '') || Number(localEntry.checkedAtMs) || 0
    const remoteTs = Date.parse(remoteEntry.checkedAt || '') || 0
    return localTs >= remoteTs ? localEntry : remoteEntry
  }

  setBackfillReporter(reporter) {
    this.backfillReporter = reporter || null
  }

  _isCrowdsourcedProviderSameRealm() {
    if (!this.crowdsourcedPriceProvider) return false
    const realm = String(this.crowdsourcedPriceProvider.realm || '').trim()
    return !realm || realm === this.server.id
  }

  async _loadCrowdsourcedItems({ league = '', forceRefresh = false } = {}) {
    if (!this._isCrowdsourcedProviderSameRealm()) {
      return { itemsByKey: {}, emptyByKey: {}, chaosPerDivine: null }
    }
    try {
      if (typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function') {
        const res = await this.crowdsourcedPriceProvider.fetchLeagueItems({
          league,
          force: Boolean(forceRefresh)
        })
        return {
          itemsByKey: res?.itemsByKey && typeof res.itemsByKey === 'object' ? res.itemsByKey : {},
          emptyByKey: res?.emptyByKey && typeof res.emptyByKey === 'object' ? res.emptyByKey : {},
          chaosPerDivine: positiveNumber(res?.chaosPerDivine)
        }
      }
      const sync = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(league)
      return {
        itemsByKey: sync?.itemsByKey && typeof sync.itemsByKey === 'object' ? sync.itemsByKey : {},
        emptyByKey: sync?.emptyByKey && typeof sync.emptyByKey === 'object' ? sync.emptyByKey : {},
        chaosPerDivine: positiveNumber(sync?.chaosPerDivine)
      }
    } catch {
      const sync = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(league)
      return {
        itemsByKey: sync?.itemsByKey && typeof sync.itemsByKey === 'object' ? sync.itemsByKey : {},
        emptyByKey: sync?.emptyByKey && typeof sync.emptyByKey === 'object' ? sync.emptyByKey : {},
        chaosPerDivine: positiveNumber(sync?.chaosPerDivine)
      }
    }
  }

  onProgress(listener) {
    if (typeof listener !== 'function') return () => {}
    this.progressListeners.add(listener)
    return () => this.progressListeners.delete(listener)
  }

  emitProgress(payload) {
    for (const listener of this.progressListeners) {
      try {
        listener(payload)
      } catch {
        // 忽略单个监听异常
      }
    }
  }

  cacheBucketKey(league) {
    return `${this.server.id}::${String(league || '').trim() || 'default'}`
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
    for (const [beastId, entry] of Object.entries(bucket)) {
      if (!entry || typeof entry !== 'object') continue
      const age = nowMs - Number(entry.checkedAtMs || 0)
      if (age >= 0 && age < this.tradeCacheTtlMs && positiveNumber(entry.chaosValue)) {
        fresh[beastId] = entry
      }
    }
    return fresh
  }

  setTradeCacheEntries(league, entriesObj) {
    const key = this.cacheBucketKey(league)
    const current = { ...(this.tradeCache[key] || {}) }
    const nowMs = this.now()
    for (const [beastId, entry] of Object.entries(entriesObj || {})) {
      if (entry && typeof entry === 'object' && positiveNumber(entry.chaosValue)) {
        current[beastId] = {
          ...entry,
          checkedAtMs: Number(entry.checkedAtMs) || nowMs
        }
      }
    }
    for (const [beastId, entry] of Object.entries(current)) {
      const age = nowMs - Number(entry?.checkedAtMs || 0)
      if (!(age >= 0 && age < this.tradeCacheTtlMs * 2)) {
        delete current[beastId]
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

  async loadPriceSource({ league = '', forceRefresh = false } = {}) {
    const crowdPending = this._loadCrowdsourcedItems({ league, forceRefresh })
    const formatMeta = (catalog, snapshot = null, crowd = { itemsByKey: {}, emptyByKey: {}, chaosPerDivine: null }) => ({
      catalog: catalog || null,
      snapshot: snapshot || catalog?.snapshot || null,
      crowdsourcedByKey: crowd?.itemsByKey || {},
      emptyByKey: crowd?.emptyByKey || {},
      crowdsourcedChaosPerDivine: crowd?.chaosPerDivine || null,
      fromCache: Boolean(catalog?.fromCache),
      notModified: Boolean(catalog?.notModified),
      snapshotUnchanged: Boolean(catalog?.snapshotUnchanged),
      currencyIsStale: Boolean(catalog?.currencyIsStale),
      stale: Boolean(catalog?.stale),
      refreshFailed: Boolean(catalog?.refreshFailed),
      refreshError: String(catalog?.refreshError || ''),
      cooldownRemainingSec: Number(catalog?.cooldownRemainingSec) || 0,
      snapshotAvailable: Boolean(
        snapshot
        || (catalog && catalog.snapshotAvailable !== false)
        || Object.keys(crowd?.itemsByKey || {}).length > 0
        || Object.keys(crowd?.emptyByKey || {}).length > 0
      ),
      warnings: Array.isArray(catalog?.warnings) ? [...catalog.warnings] : []
    })

    // 双服严格隔离：国服仅允许读取 cnPriceDbProvider + 同服 crowdsourcedPriceProvider，绝不接触 poeNinjaPriceProvider
    if (this.server.id === 'cn') {
      if (!this.cnPriceDbProvider) {
        const crowd = await crowdPending
        return {
          catalog: null,
          snapshot: null,
          crowdsourcedByKey: crowd.itemsByKey,
          emptyByKey: crowd.emptyByKey,
          crowdsourcedChaosPerDivine: crowd.chaosPerDivine,
          fromCache: true,
          notModified: false,
          snapshotUnchanged: false,
          currencyIsStale: false,
          stale: true,
          refreshFailed: true,
          refreshError: '国服共享价格库未就绪',
          cooldownRemainingSec: 0,
          snapshotAvailable: Object.keys(crowd.itemsByKey).length > 0 || Object.keys(crowd.emptyByKey).length > 0,
          warnings: ['国服共享价格库未就绪']
        }
      }
      try {
        let catalog = null
        let snapshot = null
        if (typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
          catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league, force: Boolean(forceRefresh) })
          snapshot = this.cnPriceDbProvider.getCachedSnapshotSync?.(league) || catalog?.snapshot || null
        } else if (typeof this.cnPriceDbProvider.fetchSnapshot === 'function') {
          const res = await this.cnPriceDbProvider.fetchSnapshot({ league, force: Boolean(forceRefresh) })
          snapshot = res?.snapshot || null
          catalog = {
            provider: 'cn-price-db',
            league,
            updatedAt: String(snapshot?.generatedAt || ''),
            chaosPerDivine: positiveNumber(snapshot?.currency?.divineChaosRate) || 0,
            fromCache: Boolean(res?.fromCache),
            notModified: Boolean(res?.notModified),
            snapshotUnchanged: Boolean(res?.snapshotUnchanged),
            stale: Boolean(res?.stale),
            refreshFailed: Boolean(res?.refreshFailed),
            refreshError: String(res?.refreshError || ''),
            cooldownRemainingSec: Number(res?.cooldownRemainingSec) || 0,
            snapshotAvailable: Boolean(snapshot),
            warnings: Array.isArray(res?.warnings) ? res.warnings : []
          }
        } else {
          catalog = this.cnPriceDbProvider.getCachedCatalogSync?.(league)
            || (await this.cnPriceDbProvider.loadCachedCatalog?.(league))
            || null
          snapshot = this.cnPriceDbProvider.getCachedSnapshotSync?.(league) || catalog?.snapshot || null
        }
        const crowd = await crowdPending
        return formatMeta(catalog, snapshot, crowd)
      } catch (error) {
        const crowd = await crowdPending
        const errMsg = String(error?.message || '网络异常')
        return {
          catalog: null,
          snapshot: null,
          crowdsourcedByKey: crowd.itemsByKey,
          emptyByKey: crowd.emptyByKey,
          crowdsourcedChaosPerDivine: crowd.chaosPerDivine,
          fromCache: true,
          notModified: false,
          snapshotUnchanged: false,
          currencyIsStale: false,
          stale: true,
          refreshFailed: true,
          refreshError: errMsg,
          cooldownRemainingSec: 0,
          snapshotAvailable: Object.keys(crowd.itemsByKey).length > 0 || Object.keys(crowd.emptyByKey).length > 0,
          warnings: [`国服价格库加载失败：${errMsg}`]
        }
      }
    }

    // 国际服仅允许读取共享 poeNinjaPriceProvider + 同服 crowdsourcedPriceProvider 兜底
    if (!this.poeNinjaPriceProvider) {
      const crowd = await crowdPending
      return {
        catalog: null,
        snapshot: null,
        crowdsourcedByKey: crowd.itemsByKey,
        emptyByKey: crowd.emptyByKey,
        crowdsourcedChaosPerDivine: crowd.chaosPerDivine,
        fromCache: true,
        notModified: false,
        snapshotUnchanged: false,
        currencyIsStale: false,
        stale: true,
        refreshFailed: true,
        refreshError: '国际服 poe.ninja 价格库未就绪',
        cooldownRemainingSec: 0,
        snapshotAvailable: Object.keys(crowd.itemsByKey).length > 0 || Object.keys(crowd.emptyByKey).length > 0,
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
      const crowd = await crowdPending
      return formatMeta(catalog, null, crowd)
    } catch (error) {
      const crowd = await crowdPending
      const errMsg = String(error?.message || '网络异常')
      return {
        catalog: null,
        snapshot: null,
        crowdsourcedByKey: crowd.itemsByKey,
        emptyByKey: crowd.emptyByKey,
        crowdsourcedChaosPerDivine: crowd.chaosPerDivine,
        fromCache: true,
        notModified: false,
        snapshotUnchanged: false,
        currencyIsStale: false,
        stale: true,
        refreshFailed: true,
        refreshError: errMsg,
        cooldownRemainingSec: 0,
        snapshotAvailable: Object.keys(crowd.itemsByKey).length > 0 || Object.keys(crowd.emptyByKey).length > 0,
        warnings: [`poe.ninja 野兽行情加载失败：${errMsg}`]
      }
    }
  }

  resolveChaosPerDivine({ league = '', catalog = null, snapshot = null, explicitRate = 0 } = {}) {
    const explicit = positiveNumber(explicitRate)
    if (explicit) return { chaosPerDivine: explicit, source: 'override' }

    const isolatedLeague = this.server.id === 'cn' && isChallengeCurrencyIsolatedLeague(league)
    const fromCatalog = !isolatedLeague
      ? (positiveNumber(catalog?.chaosPerDivine) ?? positiveNumber(snapshot?.currency?.divineChaosRate))
      : null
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

  _buildRowFromSources(beast, { tradeCacheEntry = null, sourceMatch = null, emptyMatch = null, chaosPerDivine = 0 } = {}) {
    if (tradeCacheEntry && positiveNumber(tradeCacheEntry.chaosValue)) {
      const chaosValue = Number(tradeCacheEntry.chaosValue)
      const divineValue = chaosPerDivine > 0 ? Number((chaosValue / chaosPerDivine).toFixed(2)) : null
      return {
        ...beast,
        isPriced: true,
        isNoListings: false,
        chaosValue,
        divineValue,
        change7d: sourceMatch?.change7d ?? null,
        listingCount: tradeCacheEntry.listingCount ?? null,
        totalListings: tradeCacheEntry.totalListings ?? null,
        sellerCount: tradeCacheEntry.listingCount ?? null,
        reporterCount: null,
        confidence: 'trade',
        lowConfidence: false,
        icon: tradeCacheEntry.icon || sourceMatch?.icon || '',
        baseType: sourceMatch?.baseType || '',
        tradeUrl: tradeCacheEntry.tradeUrl || '',
        priceSource: 'trade',
        provider: `${this.server.id}-trade`,
        checkedAt: tradeCacheEntry.updatedAt || '',
        expiresAt: '',
        emptyCount: 0,
        updatedAt: tradeCacheEntry.updatedAt || ''
      }
    }

    if (sourceMatch && positiveNumber(sourceMatch.chaosValue)) {
      const chaosValue = Number(sourceMatch.chaosValue)
      const divineValue = sourceMatch.divineValue ?? (chaosPerDivine > 0 ? Number((chaosValue / chaosPerDivine).toFixed(2)) : null)
      return {
        ...beast,
        isPriced: true,
        isNoListings: false,
        chaosValue,
        divineValue,
        change7d: sourceMatch.change7d ?? null,
        listingCount: sourceMatch.listingCount ?? null,
        totalListings: null,
        sellerCount: sourceMatch.sellerCount ?? null,
        reporterCount: sourceMatch.reporterCount ?? null,
        confidence: sourceMatch.confidence || 'exact',
        lowConfidence: Boolean(sourceMatch.lowConfidence),
        icon: sourceMatch.icon || '',
        baseType: sourceMatch.baseType || '',
        tradeUrl: '',
        priceSource: sourceMatch.source,
        provider: sourceMatch.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja'),
        checkedAt: sourceMatch.updatedAt || '',
        expiresAt: '',
        emptyCount: 0,
        updatedAt: sourceMatch.updatedAt || ''
      }
    }

    if (emptyMatch) {
      const checkedAt = String(emptyMatch.checkedAt || emptyMatch.updatedAt || '')
      return {
        ...beast,
        isPriced: false,
        isNoListings: true,
        chaosValue: null,
        divineValue: null,
        change7d: null,
        listingCount: 0,
        totalListings: 0,
        sellerCount: 0,
        reporterCount: null,
        confidence: 'no_listings',
        lowConfidence: false,
        icon: '',
        baseType: '',
        tradeUrl: '',
        priceSource: 'no_listings',
        provider: emptyMatch.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'crowdsourced'),
        checkedAt,
        expiresAt: String(emptyMatch.expiresAt || ''),
        emptyCount: Number(emptyMatch.emptyCount) > 0 ? Math.trunc(Number(emptyMatch.emptyCount)) : 1,
        updatedAt: checkedAt
      }
    }

    return {
      ...beast,
      isPriced: false,
      isNoListings: false,
      chaosValue: null,
      divineValue: null,
      change7d: null,
      listingCount: null,
      totalListings: null,
      sellerCount: null,
      reporterCount: null,
      confidence: 'unpriced',
      lowConfidence: false,
      icon: '',
      baseType: '',
      tradeUrl: '',
      priceSource: 'unpriced',
      provider: '',
      checkedAt: '',
      expiresAt: '',
      emptyCount: 0,
      updatedAt: ''
    }
  }

  async getSnapshot({ league = '', forceRefresh = false } = {}) {
    await this.ensureTradeCacheLoaded()
    const resolvedLeague = await this.resolveEffectiveLeague(league)
    const loaded = await this.loadPriceSource({
      league: resolvedLeague,
      forceRefresh: Boolean(forceRefresh)
    })
    const { chaosPerDivine, source: dcRateSource } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog: loaded.catalog,
      snapshot: loaded.snapshot
    })
    const tradeCacheMap = this.getFreshTradeCacheMap(resolvedLeague)
    const nowMs = this.now()

    const items = BEAST_MARKET_CATALOG.map((beast) => {
      const tradeCacheEntry = tradeCacheMap[beast.id] || null
      const sourceMatch = this.server.id === 'cn'
        ? matchCnSnapshotBeastPrice(beast, {
            snapshot: loaded.snapshot,
            catalog: loaded.catalog,
            league: resolvedLeague,
            crowdsourcedByKey: loaded.crowdsourcedByKey
          })
        : (matchIntlCatalogBeastPrice(beast, { catalog: loaded.catalog })
          || matchIntlCrowdsourcedBeastPrice(beast, { crowdsourcedByKey: loaded.crowdsourcedByKey }))
      const localNoListing = this._getFreshNoListingEntry(resolvedLeague, beast.id)
      const remoteNoListing = matchEmptyBeastStatus(beast, {
        snapshot: loaded.snapshot,
        catalog: loaded.catalog,
        league: resolvedLeague,
        emptyByKey: loaded.emptyByKey,
        serverId: this.server.id,
        nowMs
      })
      const emptyMatch = this._pickFresherNoListing(localNoListing, remoteNoListing)

      return this._buildRowFromSources(beast, {
        tradeCacheEntry,
        sourceMatch,
        emptyMatch,
        chaosPerDivine
      })
    })

    const pricedCount = items.filter((item) => item.isPriced).length
    const noListingCount = items.filter((item) => item.isNoListings).length
    const unpricedCount = items.length - pricedCount - noListingCount
    const hotMissingIds = HOT_BEAST_IDS.filter((id) => {
      const row = items.find((item) => item.id === id)
      return row && !row.isPriced && !row.isNoListings
    })
    const catalogUpdatedAt = String(loaded.catalog?.updatedAt || loaded.snapshot?.generatedAt || '')
    const effectiveUpdatedAt = catalogUpdatedAt || (loaded.catalog || loaded.snapshot ? new Date(this.now()).toISOString() : '')

    return {
      serverId: this.server.id,
      serverLabel: this.server.label,
      league: resolvedLeague,
      provider: String(loaded.catalog?.provider || (this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja')),
      chaosPerDivine,
      dcRateSource,
      updatedAt: effectiveUpdatedAt,
      catalogUpdatedAt,
      fromCache: Boolean(loaded.fromCache),
      notModified: Boolean(loaded.notModified),
      snapshotUnchanged: Boolean(loaded.snapshotUnchanged),
      currencyIsStale: Boolean(loaded.currencyIsStale),
      stale: Boolean(loaded.stale),
      refreshFailed: Boolean(loaded.refreshFailed),
      refreshError: String(loaded.refreshError || ''),
      cooldownRemainingSec: Number(loaded.cooldownRemainingSec) || 0,
      snapshotAvailable: Boolean(loaded.snapshotAvailable),
      warnings: loaded.warnings,
      tradeCacheTtlMs: this.tradeCacheTtlMs,
      auth: this.resolveAuthStatus(),
      totalCount: items.length,
      pricedCount,
      noListingCount,
      unpricedCount,
      hotMissingIds,
      hotMissingCount: hotMissingIds.length,
      items
    }
  }

  _ensureTradeReady(explicitLeague = '') {
    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境不支持本服市集核价')
    }
    const auth = this.resolveAuthStatus()
    if (this.server.id === 'cn' && !auth.authenticated) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.SESSION_EXPIRED,
        '国服本服市集核价需要先登录国服账号，请前往「设置 → 账号与赛季」完成登录'
      )
    }
    return { auth, explicitLeague }
  }

  _assertAutoPaceWithinLimit(group, waitMs) {
    if (this.tradeClient?.isRateLimited?.(group)) {
      const retryAfter = Math.max(1, Math.ceil(Math.max(1000, waitMs) / 1000))
      const cooldownInfo = this.tradeClient?.getRateLimitCooldownInfo?.(group)
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
        {
          retryAfter,
          retryAt: cooldownInfo?.retryAt || (this.now() + retryAfter * 1000),
          localCooldown: true,
          ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
        }
      )
    }
    if (this.maxAutoPaceWaitMs > 0 && waitMs > this.maxAutoPaceWaitMs) {
      const retryAfter = Math.max(1, Math.ceil(waitMs / 1000))
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}市集请求频率受限，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt: this.now() + retryAfter * 1000, localCooldown: true }
      )
    }
  }

  async _querySingleBeast({ beast, league, accountName, chaosPerDivine, signal, onRateLimitWait } = {}) {
    const payload = buildBeastTradeQuery(beast, { serverId: this.server.id })
    const searchWait = this.tradeClient.getRecommendedDelayMs?.('search') || 0
    this._assertAutoPaceWithinLimit('search', searchWait)
    if (searchWait > 950) {
      onRateLimitWait?.(Math.ceil(searchWait / 1000))
      await this.waitImpl(searchWait, signal)
    }

    const searchResult = await this.tradeClient.search(league, payload, { signal })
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
      const message = `当前「${league}」暂无在售挂单`
      const nowMs = this.now()
      const checkedAt = new Date(nowMs).toISOString()
      const expiresAt = new Date(nowMs + Math.max(this.emptyResultTtlMs, 30 * 60 * 1000)).toISOString()
      this._setNoListingEntry(league, beast.id, {
        checkedAt,
        expiresAt,
        emptyCount: 1,
        message,
        provider: `${this.server.id}-trade`
      })
      const canonicalItemKey = resolveBeastCrowdsourcedItemKey(beast)
      if (this._isCrowdsourcedProviderSameRealm() && this.crowdsourcedPriceProvider?.mergeLocalEmptyObservation && canonicalItemKey) {
        try {
          this.crowdsourcedPriceProvider.mergeLocalEmptyObservation(league, {
            itemKey: canonicalItemKey,
            kind: 'beast',
            category: 'beast',
            nameZh: beast.cnName,
            nameEn: beast.enName,
            status: 'no_listings',
            checkedAt,
            expiresAt,
            emptyCount: 1,
            message
          })
        } catch {
          // 忽略本地叠加层写入异常
        }
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, message, {
        reason: 'no_listings',
        checkedAt,
        expiresAt,
        emptyCount: 1
      })
    }

    const fetchWait = this.tradeClient.getRecommendedDelayMs?.('fetch') || 0
    this._assertAutoPaceWithinLimit('fetch', fetchWait)
    if (fetchWait > 450) {
      onRateLimitWait?.(Math.ceil(fetchWait / 1000))
      await this.waitImpl(fetchWait, signal)
    }

    const fetched = await this.tradeClient.fetch(searchResult.id, ids, { signal })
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

    const nowMs = this.now()
    const updatedAt = new Date(nowMs).toISOString()
    const tradeIcon = resolveIconUrl(rawEntries.find((entry) => entry?.item?.icon)?.item?.icon || '')
    this._clearNoListingEntry(league, beast.id)

    const cacheEntry = {
      chaosValue: Number(chaosValue.toFixed(2)),
      listingCount: summary.sampleCount,
      totalListings: summary.totalListings,
      minChaos: summary.minChaos,
      maxChaos: summary.maxChaos,
      tradeUrl,
      icon: tradeIcon,
      updatedAt,
      checkedAtMs: nowMs
    }
    const priceEntry = {
      ...cacheEntry,
      divineValue: chaosPerDivine > 0 ? Number((cacheEntry.chaosValue / chaosPerDivine).toFixed(2)) : null,
      source: 'trade',
      priceSource: 'trade',
      provider: `${this.server.id}-trade`,
      fromCache: false
    }

    // 1) 立即回写本机 crowdsourcedPriceProvider 30m 叠加层（查价浮窗/仓库估价/刷图统计 0ms 立即生效）
    const canonicalItemKey = resolveBeastCrowdsourcedItemKey(beast)
    if (this._isCrowdsourcedProviderSameRealm() && this.crowdsourcedPriceProvider?.mergeLocalObservation && canonicalItemKey) {
      try {
        this.crowdsourcedPriceProvider.mergeLocalObservation(league, {
          itemKey: canonicalItemKey,
          kind: 'beast',
          category: 'beast',
          nameZh: beast.cnName,
          nameEn: beast.enName,
          chaosValue: cacheEntry.chaosValue,
          divineValue: priceEntry.divineValue,
          sellerCount: summary.sampleCount,
          reporterCount: 1,
          confidence: 'single_reporter',
          updatedAt
        })
      } catch {
        // 本地叠加层写入异常不影响核价主流程
      }
    }

    const dcRate = chaosPerDivine > 0
      ? { value: chaosPerDivine, source: this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja' }
      : null
    let strictStats = null
    try {
      strictStats = computeObservationPriceStats(rawEntries, { accountName, dcRate, league })
    } catch {
      strictStats = null
    }

    // 2) 达标（sellerCount >= 3）非阻塞回传至 /price-tasks/report 反哺全服共享众包库
    if (strictStats && strictStats.listingCount >= 3 && canonicalItemKey && this.backfillReporter?.reportBackfillObservation) {
      try {
        const samplePricesChaos = extractDistinctSellerChaosSamples(rawEntries, {
          accountName,
          chaosPerDivine
        })
        const strictDivine = chaosPerDivine > 0
          ? Number((strictStats.chaosValue / chaosPerDivine).toFixed(4))
          : null
        void Promise.resolve(this.backfillReporter.reportBackfillObservation({
          league,
          itemKey: canonicalItemKey,
          priceChaos: strictStats.chaosValue,
          priceDivine: strictDivine,
          chaosPerDivine: chaosPerDivine > 0 ? chaosPerDivine : null,
          sellerCount: strictStats.listingCount,
          listingCount: Number(searchResult.total) || rawIds.length,
          samplePricesChaos: samplePricesChaos.length ? samplePricesChaos : null,
          currency: summary.dominantCurrency || 'chaos',
          fetchedAt: updatedAt
        })).catch(() => {})
      } catch {
        // 共享众包回写异常不影响核价主流程
      }
    }

    // 3) 兼容既有国服匿名观测上报器（使用标准 exact:beast:<中文名> 口径，≥3 独立卖家）
    if (this.server.id === 'cn' && this.observationReporter && strictStats) {
      try {
        const candidate = {
          league,
          kind: 'exact',
          category: 'beast',
          name: beast.cnName,
          baseType: beast.cnName,
          links: 0,
          gemLevel: null,
          gemQuality: null,
          corrupted: false,
          mapTier: null,
          blightType: null,
          lowConfidence: false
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
      } catch {
        // 众包上报异常不影响核价主流程
      }
    }

    return { cacheEntry, priceEntry }
  }

  async checkBeastPrice({ beastId = '', league = '', force = false, chaosPerDivine = 0 } = {}) {
    await this.ensureTradeCacheLoaded()
    const { auth } = this._ensureTradeReady(league)
    const beast = findBeastCatalogEntry(beastId)
    if (!beast) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '未找到对应的野兽配置')
    }

    const resolvedLeague = await this.resolveEffectiveLeague(league)
    if (!resolvedLeague) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.NO_LEAGUE,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再核查本服实价`
      )
    }

    const loaded = await this.loadPriceSource({ league: resolvedLeague, forceRefresh: false })
    const { chaosPerDivine: effectiveRate } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog: loaded.catalog,
      snapshot: loaded.snapshot,
      explicitRate: chaosPerDivine
    })

    const freshCache = this.getFreshTradeCacheMap(resolvedLeague)
    if (!force && freshCache[beast.id]) {
      const cached = freshCache[beast.id]
      return {
        beastId: beast.id,
        league: resolvedLeague,
        chaosPerDivine: effectiveRate,
        quote: {
          ...cached,
          divineValue: effectiveRate > 0 ? Number((cached.chaosValue / effectiveRate).toFixed(2)) : null,
          source: 'trade',
          priceSource: 'trade',
          provider: `${this.server.id}-trade`,
          fromCache: true
        }
      }
    }

    try {
      const { cacheEntry, priceEntry } = await this._querySingleBeast({
        beast,
        league: resolvedLeague,
        accountName: auth.accountName,
        chaosPerDivine: effectiveRate
      })
      this.setTradeCacheEntries(resolvedLeague, { [beast.id]: cacheEntry })
      await this.persistTradeCache()

      return {
        beastId: beast.id,
        league: resolvedLeague,
        chaosPerDivine: effectiveRate,
        quote: priceEntry,
        noListing: null
      }
    } catch (error) {
      if (error?.details?.reason === 'no_listings') {
        const checkedAt = String(error.details.checkedAt || new Date(this.now()).toISOString())
        return {
          beastId: beast.id,
          league: resolvedLeague,
          chaosPerDivine: effectiveRate,
          quote: null,
          noListing: {
            priceSource: 'no_listings',
            isNoListings: true,
            checkedAt,
            expiresAt: String(error.details.expiresAt || ''),
            emptyCount: Number(error.details.emptyCount) || 1,
            provider: `${this.server.id}-trade`,
            message: String(error.message || `当前「${resolvedLeague}」暂无在售挂单`)
          }
        }
      }
      throw error
    }
  }

  cancelBatchCheck() {
    if (!this.batchAbortController) return false
    this.batchAbortController.abort(new DOMException('用户已取消野兽批量核价', 'AbortError'))
    this.batchAbortController = null
    return true
  }

  async batchCheckBeasts({
    beastIds = [],
    mode = 'hot-missing',
    league = '',
    force = false,
    chaosPerDivine = 0
  } = {}) {
    await this.ensureTradeCacheLoaded()
    const { auth } = this._ensureTradeReady(league)
    const resolvedLeague = await this.resolveEffectiveLeague(league)
    if (!resolvedLeague) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.NO_LEAGUE,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再批量核价`
      )
    }

    const loaded = await this.loadPriceSource({ league: resolvedLeague, forceRefresh: false })
    const { chaosPerDivine: effectiveRate } = this.resolveChaosPerDivine({
      league: resolvedLeague,
      catalog: loaded.catalog,
      snapshot: loaded.snapshot,
      explicitRate: chaosPerDivine
    })
    const freshCache = this.getFreshTradeCacheMap(resolvedLeague)

    let targets = []
    if (Array.isArray(beastIds) && beastIds.length > 0) {
      const seen = new Set()
      for (const rawId of beastIds) {
        const beast = findBeastCatalogEntry(rawId)
        if (beast && !seen.has(beast.id)) {
          seen.add(beast.id)
          targets.push(beast)
        }
      }
    } else if (mode === 'hot-missing') {
      const nowMs = this.now()
      for (const id of HOT_BEAST_IDS) {
        const beast = findBeastCatalogEntry(id)
        if (!beast) continue
        if (!force && freshCache[beast.id]) continue
        const matched = this.server.id === 'cn'
          ? matchCnSnapshotBeastPrice(beast, {
              snapshot: loaded.snapshot,
              catalog: loaded.catalog,
              league: resolvedLeague,
              crowdsourcedByKey: loaded.crowdsourcedByKey
            })
          : (matchIntlCatalogBeastPrice(beast, { catalog: loaded.catalog })
            || matchIntlCrowdsourcedBeastPrice(beast, { crowdsourcedByKey: loaded.crowdsourcedByKey }))
        if (!force && matched) continue
        const emptyHit = !force && (
          this._getFreshNoListingEntry(resolvedLeague, beast.id)
          || matchEmptyBeastStatus(beast, {
            snapshot: loaded.snapshot,
            catalog: loaded.catalog,
            league: resolvedLeague,
            emptyByKey: loaded.emptyByKey,
            serverId: this.server.id,
            nowMs
          })
        )
        if (emptyHit) continue
        targets.push(beast)
      }
    }

    const results = {}
    const noListings = {}
    const errors = {}
    const cacheEntries = {}
    let cachedCount = 0

    const toQuery = []
    for (const beast of targets) {
      if (!force && freshCache[beast.id]) {
        const cached = freshCache[beast.id]
        results[beast.id] = {
          ...cached,
          divineValue: effectiveRate > 0 ? Number((cached.chaosValue / effectiveRate).toFixed(2)) : null,
          source: 'trade',
          priceSource: 'trade',
          provider: `${this.server.id}-trade`,
          fromCache: true
        }
        cachedCount += 1
      } else {
        toQuery.push(beast)
      }
    }

    if (!toQuery.length) {
      return {
        league: resolvedLeague,
        chaosPerDivine: effectiveRate,
        total: targets.length,
        completed: targets.length,
        checkedCount: 0,
        cachedCount,
        noListingCount: 0,
        failedCount: 0,
        cancelled: false,
        results,
        noListings,
        errors
      }
    }

    this.cancelBatchCheck()
    const controller = new AbortController()
    this.batchAbortController = controller
    const signal = controller.signal

    const total = toQuery.length
    let completed = 0
    let checkedCount = 0
    let rateLimited = false
    let retryAfterSec = 0
    let retryAtMs = 0

    try {
      for (let i = 0; i < toQuery.length; i += 1) {
        const beast = toQuery[i]
        if (signal.aborted) break

        const displayTitle = this.server.id === 'cn' ? beast.cnName : beast.enName
        this.emitProgress({
          running: true,
          current: completed,
          total,
          currentId: beast.id,
          currentTitle: displayTitle,
          waitSeconds: 0
        })

        if (i > 0) {
          const recommendedMs = this.tradeClient.getRecommendedDelayMs?.('search') || 0
          const delayMs = Math.max(950, recommendedMs)
          if (this.tradeClient.isRateLimited?.('search') || (this.maxAutoPaceWaitMs > 0 && recommendedMs > this.maxAutoPaceWaitMs)) {
            retryAfterSec = Math.max(1, Math.ceil(delayMs / 1000))
            const cooldownInfo = this.tradeClient.getRateLimitCooldownInfo?.('search')
            retryAtMs = cooldownInfo?.retryAt || (this.now() + retryAfterSec * 1000)
            rateLimited = true
            errors[beast.id] = {
              code: CHAOS_ERROR_CODES.RATE_LIMITED,
              message: `${this.server.label}市集请求频率受限，请在 ${retryAfterSec} 秒后重试`,
              details: {
                retryAfter: retryAfterSec,
                retryAt: retryAtMs,
                localCooldown: true,
                ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
              }
            }
            break
          }
          if (delayMs > 1200) {
            this.emitProgress({
              running: true,
              current: completed,
              total,
              currentId: beast.id,
              currentTitle: displayTitle,
              waitSeconds: Math.ceil(delayMs / 1000)
            })
          }
          await this.waitImpl(delayMs, signal)
        }

        try {
          const { cacheEntry, priceEntry } = await this._querySingleBeast({
            beast,
            league: resolvedLeague,
            accountName: auth.accountName,
            chaosPerDivine: effectiveRate,
            signal,
            onRateLimitWait: (waitSeconds) => {
              this.emitProgress({
                running: true,
                current: completed,
                total,
                currentId: beast.id,
                currentTitle: displayTitle,
                waitSeconds
              })
            }
          })
          results[beast.id] = priceEntry
          cacheEntries[beast.id] = cacheEntry
          checkedCount += 1
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) throw error
          if (error?.details?.reason === 'no_listings') {
            noListings[beast.id] = {
              priceSource: 'no_listings',
              isNoListings: true,
              checkedAt: String(error.details.checkedAt || new Date(this.now()).toISOString()),
              expiresAt: String(error.details.expiresAt || ''),
              emptyCount: Number(error.details.emptyCount) || 1,
              provider: `${this.server.id}-trade`,
              message: String(error.message || `当前「${resolvedLeague}」暂无在售挂单`)
            }
          } else {
            errors[beast.id] = {
              code: String(error?.code || 'CHECK_FAILED'),
              message: String(error?.message || '野兽核价失败'),
              details: error?.details || {}
            }
          }
          if (
            error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
            error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED
          ) {
            break
          }
          // 遇任意 429 / RATE_LIMITED 立即中止当前批量循环，保留已核结果并返回倒计时，避免继续连打导致惩罚升级
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
            const rawRetry = Number(error?.details?.retryAfter) || Math.ceil((Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0) / 1000)
            retryAfterSec = Math.max(1, Number.isFinite(rawRetry) && rawRetry > 0 ? Math.ceil(rawRetry) : 10)
            retryAtMs = Number(error?.details?.retryAt) || (this.now() + retryAfterSec * 1000)
            rateLimited = true
            break
          }
        } finally {
          completed += 1
          this.emitProgress({
            running: true,
            current: completed,
            total,
            currentId: beast.id,
            currentTitle: displayTitle,
            waitSeconds: 0,
            lastResult: results[beast.id] ? { id: beast.id, quote: results[beast.id] } : null,
            lastNoListing: noListings[beast.id] ? { id: beast.id, noListing: noListings[beast.id] } : null,
            lastError: errors[beast.id] ? { id: beast.id, error: errors[beast.id] } : null
          })
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') throw error
    } finally {
      if (Object.keys(cacheEntries).length > 0) {
        this.setTradeCacheEntries(resolvedLeague, cacheEntries)
        await this.persistTradeCache()
      }
      if (this.batchAbortController === controller) {
        this.batchAbortController = null
      }
      this.emitProgress({
        running: false,
        cancelled: signal.aborted,
        rateLimited,
        retryAfterSec,
        retryAtMs,
        current: completed,
        total,
        waitSeconds: 0
      })
    }

    return {
      league: resolvedLeague,
      chaosPerDivine: effectiveRate,
      total: targets.length,
      completed: cachedCount + completed,
      checkedCount,
      cachedCount,
      noListingCount: Object.keys(noListings).length,
      failedCount: Object.keys(errors).length,
      cancelled: signal.aborted,
      rateLimited,
      retryAfterSec,
      retryAtMs,
      results,
      noListings,
      errors
    }
  }

  async openBeastTrade({ beastId = '', league = '', tradeUrl = '' } = {}) {
    const cleanUrl = String(tradeUrl || '').trim()
    if (cleanUrl) {
      const safeUrl = parseAllowedBeastTradeUrl(cleanUrl, this.server.origin)
      if (!safeUrl) {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '仅允许打开当前服务器官方市集链接')
      }
      if (this.shell?.openExternal) {
        await openExternalUrl(
          (target) => this.shell.openExternal(target),
          safeUrl,
          {
            createError: (cause) => new ChaosRecipeError(
              CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND,
              DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
              {},
              { cause }
            )
          }
        )
      }
      return { tradeUrl: safeUrl }
    }

    this._ensureTradeReady(league)
    const beast = findBeastCatalogEntry(beastId)
    if (!beast) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '未找到对应的野兽配置')
    }
    const resolvedLeague = await this.resolveEffectiveLeague(league)
    if (!resolvedLeague) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.NO_LEAGUE,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再打开市集`
      )
    }
    const payload = buildBeastTradeQuery(beast, { serverId: this.server.id })
    const searchResult = await this.tradeClient.search(resolvedLeague, payload)
    const queryId = encodeTradeQueryId(searchResult?.id)
    const safeUrl = parseAllowedBeastTradeUrl(
      `${this.server.origin}/trade/search/${encodeURIComponent(resolvedLeague)}/${queryId}`,
      this.server.origin
    )
    if (!safeUrl) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '无法构造有效的官方市集链接')
    }
    if (this.shell?.openExternal) {
      await openExternalUrl(
        (target) => this.shell.openExternal(target),
        safeUrl,
        {
          createError: (cause) => new ChaosRecipeError(
            CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND,
            DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
            {},
            { cause }
          )
        }
      )
    }
    return { tradeUrl: safeUrl, queryId }
  }
}

export function resolveBeastMarketCacheFile(dataRoot) {
  return path.join(dataRoot, 'beast-market', 'trade-price-cache.json')
}
