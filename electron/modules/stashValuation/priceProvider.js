import fs from 'node:fs/promises'
import path from 'node:path'
import {
  CLASSIC_INFLUENCE_KEYS,
  buildBaseItemKey,
  normalizeClassicInfluences,
  slugifyBaseTypeEn
} from '../../../shared/stashValuation.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'

const CLASSIC_INFLUENCE_SET = new Set(CLASSIC_INFLUENCE_KEYS)

const CACHE_TTL_MS = 15 * 60 * 1000
const FORCE_COOLDOWN_MS = 30 * 1000
const REQUEST_TIMEOUT_MS = 12 * 1000
const CONCURRENCY = 4
const USER_AGENT = 'PoeHelper/2.1 (Stash Valuation)'
const POECDN_ORIGIN = 'https://web.poecdn.com'

export const POE_NINJA_EXCHANGE_TYPES = Object.freeze([
  { type: 'Currency', category: 'currency' },
  { type: 'Fragment', category: 'fragment' },
  { type: 'Scarab', category: 'scarab' },
  { type: 'Essence', category: 'essence' },
  { type: 'Fossil', category: 'fossil' },
  { type: 'Resonator', category: 'fossil' },
  { type: 'Oil', category: 'oil' },
  { type: 'DeliriumOrb', category: 'delirium' },
  { type: 'DivinationCard', category: 'divination' },
  { type: 'Tattoo', category: 'seasonal' },
  { type: 'Omen', category: 'seasonal' },
  { type: 'Runegraft', category: 'seasonal' },
  { type: 'AllflameEmber', category: 'seasonal' },
  { type: 'Artifact', category: 'seasonal' },
  { type: 'Astrolabe', category: 'seasonal' },
  { type: 'Thread', category: 'seasonal', optional: true }
])

export const POE_NINJA_STASH_ITEM_TYPES = Object.freeze([
  { type: 'Invitation', category: 'invitation', confidence: 'exact', kind: 'exact' },
  { type: 'Beast', category: 'invitation', confidence: 'exact', kind: 'exact' },
  { type: 'UniqueWeapon', category: 'unique', confidence: 'estimated', kind: 'unique' },
  { type: 'UniqueArmour', category: 'unique', confidence: 'estimated', kind: 'unique' },
  { type: 'UniqueAccessory', category: 'unique', confidence: 'estimated', kind: 'unique' },
  { type: 'UniqueFlask', category: 'unique', confidence: 'estimated', kind: 'unique' },
  { type: 'UniqueJewel', category: 'unique', confidence: 'estimated', kind: 'unique' },
  { type: 'UniqueMap', category: 'map', confidence: 'estimated', kind: 'uniqueMap' },
  { type: 'SkillGem', category: 'gem', confidence: 'estimated', kind: 'gem' },
  { type: 'Map', category: 'map', confidence: 'estimated', kind: 'map' },
  { type: 'BlightedMap', category: 'map', confidence: 'estimated', kind: 'blightedMap' },
  { type: 'BlightRavagedMap', category: 'map', confidence: 'estimated', kind: 'blightedRavagedMap' },
  { type: 'ClusterJewel', category: 'cluster', confidence: 'estimated', kind: 'cluster' },
  { type: 'BaseType', category: 'base', confidence: 'estimated', kind: 'base' }
])

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function finiteNumber(value, fallback = null) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

export function normalizeNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function resolveIconUrl(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  if (/^https?:\/\//i.test(value)) return value
  if (value.startsWith('/')) return `${POECDN_ORIGIN}${value}`
  return value
}

function safeFileSegment(value) {
  return String(value || 'unknown').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'unknown'
}

async function fetchJson(fetchImpl, url, signal) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  signal?.addEventListener?.('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), REQUEST_TIMEOUT_MS)
  timer.unref?.()
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      signal: controller.signal
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
  }
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

function mapExchangeSubcategory(defaultCategory, rawCategory, name) {
  const sub = normalizeNameKey(rawCategory)
  const itemName = normalizeNameKey(name)
  if (sub.includes('catalyst') || itemName.endsWith('catalyst')) return 'catalyst'
  if (sub.includes('scarab') || itemName.includes('scarab')) return 'scarab'
  if (sub.includes('essence') || itemName.includes('essence of')) return 'essence'
  if (sub.includes('fossil') || sub.includes('resonator')) return 'fossil'
  if (sub.includes('oil')) return 'oil'
  if (sub.includes('delirium')) return 'delirium'
  if (sub.includes('divination')) return 'divination'
  if (sub.includes('fragment')) return 'fragment'
  return defaultCategory
}

/**
 * 解析 poe.ninja exchange/current/overview 响应，同时提取 D:C 汇率。
 */
export function parseExchangeOverview(payload, defaultCategory, exchangeType = '') {
  if (!payload || typeof payload !== 'object') return { entries: [], chaosPerDivine: null }
  const lines = Array.isArray(payload.lines) ? payload.lines : []
  const items = Array.isArray(payload.items) ? payload.items : []
  const itemById = new Map()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.id != null) itemById.set(String(item.id).toLowerCase(), item)
    if (item.detailsId) itemById.set(String(item.detailsId).toLowerCase(), item)
  }

  const primary = normalizeNameKey(payload.core?.primary)
  const rateDivine = positiveFinite(payload.core?.rates?.divine)
  const rateChaos = positiveFinite(payload.core?.rates?.chaos)

  let chaosPerDivine = null
  if (primary === 'chaos' && rateDivine) {
    chaosPerDivine = 1 / rateDivine
  } else if (primary === 'divine' && rateChaos) {
    chaosPerDivine = rateChaos
  }

  let primaryToChaos = 1
  if (primary === 'divine') {
    primaryToChaos = chaosPerDivine || 1
  }

  const entries = []
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue
    const meta = itemById.get(String(line.id ?? '').toLowerCase())
      || itemById.get(String(line.detailsId ?? '').toLowerCase())
      || null
    const name = String(meta?.name || line.name || line.currencyTypeName || '').trim()
    if (!name) continue

    const rawChaos = positiveFinite(line.chaosEquivalent)
      ?? (positiveFinite(line.primaryValue) ? positiveFinite(line.primaryValue) * primaryToChaos : null)
      ?? positiveFinite(line.receive?.value)
    if (!rawChaos) continue

    if (!chaosPerDivine && normalizeNameKey(name) === 'divine orb') {
      chaosPerDivine = rawChaos
    }

    const category = mapExchangeSubcategory(defaultCategory, meta?.category, name)
    const change7d = finiteNumber(line.sparkline?.totalChange ?? line.receiveSparkLine?.totalChange, null)
    const volume = positiveFinite(line.volumePrimaryValue)
    entries.push({
      name,
      category,
      confidence: 'exact',
      chaosValue: Number(rawChaos.toFixed(4)),
      change7d,
      icon: resolveIconUrl(meta?.image || line.icon || ''),
      detailsId: String(meta?.detailsId || line.detailsId || line.id || ''),
      exchangeType: String(exchangeType || ''),
      lowConfidence: volume !== null ? volume < 15 : false,
      listingCount: null,
      source: 'poe.ninja:exchange'
    })
  }

  // 确保基础通货 Chaos Orb 与 Divine Orb 始终存在（核心锚点在 exchange lines 中可能省略）
  if (defaultCategory === 'currency') {
    const coreItems = Array.isArray(payload.core?.items) ? payload.core.items : []
    const chaosMeta = coreItems.find((item) => normalizeNameKey(item?.name) === 'chaos orb')
    const divineMeta = coreItems.find((item) => normalizeNameKey(item?.name) === 'divine orb')
    if (!entries.some((entry) => normalizeNameKey(entry.name) === 'chaos orb')) {
      entries.push({
        name: 'Chaos Orb',
        category: 'currency',
        confidence: 'exact',
        chaosValue: 1,
        change7d: 0,
        icon: resolveIconUrl(chaosMeta?.image || ''),
        detailsId: 'chaos-orb',
        exchangeType: String(exchangeType || 'Currency'),
        lowConfidence: false,
        listingCount: null,
        source: 'poe.ninja:exchange'
      })
    }
    if (chaosPerDivine && !entries.some((entry) => normalizeNameKey(entry.name) === 'divine orb')) {
      entries.push({
        name: 'Divine Orb',
        category: 'currency',
        confidence: 'exact',
        chaosValue: Number(chaosPerDivine.toFixed(4)),
        change7d: 0,
        icon: resolveIconUrl(divineMeta?.image || ''),
        detailsId: 'divine-orb',
        exchangeType: String(exchangeType || 'Currency'),
        lowConfidence: false,
        listingCount: null,
        source: 'poe.ninja:exchange'
      })
    }
  }

  return {
    entries,
    chaosPerDivine: chaosPerDivine ? Number(chaosPerDivine.toFixed(4)) : null
  }
}

/**
 * 解析 poe.ninja exchange/current/details 响应，提取 chaos 与 divine 独立交易对实时成交率与 24h 成交额（统一折算为 C）。
 */
export function parseExchangeDetails(payload, { exchangeType = '', detailsId = '', fetchedAt = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object') return null

  const primary = normalizeNameKey(payload.core?.primary)
  const rateDivine = positiveFinite(payload.core?.rates?.divine)
  const rateChaos = positiveFinite(payload.core?.rates?.chaos)

  let sourceChaosPerDivine = null
  if (primary === 'chaos' && rateDivine) {
    sourceChaosPerDivine = 1 / rateDivine
  } else if (primary === 'divine' && rateChaos) {
    sourceChaosPerDivine = rateChaos
  }

  const primaryToChaos = primary === 'divine'
    ? (sourceChaosPerDivine || 1)
    : 1

  const pairs = Array.isArray(payload.pairs) ? payload.pairs : []
  let chaos = null
  let divine = null

  for (const pair of pairs) {
    if (!pair || typeof pair !== 'object') continue
    const id = normalizeNameKey(pair.id)
    const rate = positiveFinite(pair.rate)
    if (!rate) continue
    const rawVol = positiveFinite(pair.volumePrimaryValue) ?? 0
    const volumeChaos = Number((rawVol * primaryToChaos).toFixed(2))
    if (id === 'chaos') {
      chaos = { rate: Number(rate.toFixed(6)), volumeChaos }
    } else if (id === 'divine') {
      divine = { rate: Number(rate.toFixed(6)), volumeChaos }
    }
  }

  return {
    detailsId: String(payload.item?.detailsId || detailsId || payload.item?.id || ''),
    exchangeType: String(exchangeType || ''),
    itemName: String(payload.item?.name || ''),
    fetchedAt: Number(fetchedAt) || Date.now(),
    sourceChaosPerDivine: sourceChaosPerDivine ? Number(sourceChaosPerDivine.toFixed(4)) : 0,
    chaos,
    divine
  }
}

function parseClassicVariantInfluences(variant = '') {
  const raw = String(variant || '').trim()
  if (!raw) return { valid: true, influences: [] }
  const parts = raw.split('/').map((part) => part.trim().toLowerCase()).filter(Boolean)
  const matched = []
  for (const part of parts) {
    if (!CLASSIC_INFLUENCE_SET.has(part)) return { valid: false, influences: [] }
    matched.push(part)
  }
  return { valid: true, influences: normalizeClassicInfluences(matched) }
}

/**
 * 解析 poe.ninja stash/current/item/overview 响应。
 */
export function parseStashItemOverview(payload, spec) {
  if (!payload || typeof payload !== 'object') return []
  const lines = Array.isArray(payload.lines) ? payload.lines : []
  const entries = []
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue
    const name = String(line.name || '').trim()
    const chaosValue = positiveFinite(line.chaosValue)
    if (!name || !chaosValue) continue
    const listingCount = finiteNumber(line.listingCount ?? line.count, null)
    const change7d = finiteNumber(line.sparkLine?.totalChange ?? line.lowConfidenceSparkLine?.totalChange, null)
    const variant = String(line.variant || '').trim()

    if (spec.kind === 'base') {
      const baseType = String(line.baseType || name).trim()
      const levelRequired = finiteNumber(line.levelRequired, 0) || 0
      const parsedInf = parseClassicVariantInfluences(variant)
      if (!baseType || !(levelRequired > 0) || !parsedInf.valid) continue
      const itemKey = buildBaseItemKey({
        baseTypeEn: baseType,
        minIlvl: levelRequired,
        influences: parsedInf.influences
      })
      if (!itemKey) continue
      entries.push({
        kind: 'base',
        name: baseType,
        baseType,
        itemKey,
        influences: parsedInf.influences,
        category: spec.category,
        confidence: spec.confidence,
        chaosValue: Number(chaosValue.toFixed(4)),
        change7d,
        icon: resolveIconUrl(line.icon || ''),
        detailsId: String(line.detailsId || itemKey),
        links: 0,
        variant,
        gemLevel: null,
        gemQuality: null,
        corrupted: false,
        mapTier: null,
        levelRequired: Math.trunc(levelRequired),
        listingCount,
        lowConfidence: listingCount !== null ? listingCount < 3 : false,
        source: `poe.ninja:stash:${spec.type}`
      })
      continue
    }

    entries.push({
      kind: spec.kind,
      name,
      baseType: String(line.baseType || '').trim(),
      category: spec.category,
      confidence: spec.confidence,
      chaosValue: Number(chaosValue.toFixed(4)),
      change7d,
      icon: resolveIconUrl(line.icon || ''),
      detailsId: String(line.detailsId || ''),
      links: finiteNumber(line.links, 0) || 0,
      variant,
      gemLevel: finiteNumber(line.gemLevel, null),
      gemQuality: finiteNumber(line.gemQuality, null),
      corrupted: Boolean(line.corrupted),
      mapTier: finiteNumber(line.mapTier, null),
      levelRequired: finiteNumber(line.levelRequired, null),
      listingCount,
      lowConfidence: listingCount !== null ? listingCount < 3 : false,
      source: `poe.ninja:stash:${spec.type}`
    })
  }
  return entries
}

/**
 * 构建用于 O(1) / 快速检索的标准化行情目录。
 */
export function buildPriceCatalog({
  league,
  provider = 'poe.ninja',
  fetchedAt = Date.now(),
  chaosPerDivine = null,
  exchangeEntries = [],
  stashEntries = [],
  warnings = []
} = {}) {
  const exactByName = {}
  const uniques = {}
  const gems = {}
  const maps = {}
  const blightedMaps = {}
  const blightedRavagedMaps = {}
  const uniqueMaps = {}
  const clusters = {}
  const bases = {}

  let resolvedRate = positiveFinite(chaosPerDivine)

  for (const entry of exchangeEntries) {
    const key = normalizeNameKey(entry.name)
    if (!key) continue
    if (!resolvedRate && key === 'divine orb') resolvedRate = positiveFinite(entry.chaosValue)
    if (!exactByName[key]) exactByName[key] = entry
  }

  for (const entry of stashEntries) {
    const nameKey = normalizeNameKey(entry.name)
    if (!nameKey) continue
    if (entry.kind === 'exact') {
      if (!exactByName[nameKey]) exactByName[nameKey] = entry
      continue
    }
    if (entry.kind === 'unique') {
      const baseKey = normalizeNameKey(entry.baseType)
      const compositeKey = baseKey ? `${nameKey}::${baseKey}` : nameKey
      if (!uniques[compositeKey]) uniques[compositeKey] = []
      uniques[compositeKey].push(entry)
      if (!uniques[nameKey]) uniques[nameKey] = []
      if (compositeKey !== nameKey) uniques[nameKey].push(entry)
      continue
    }
    if (entry.kind === 'uniqueMap') {
      if (!uniqueMaps[nameKey]) uniqueMaps[nameKey] = []
      uniqueMaps[nameKey].push(entry)
      continue
    }
    if (entry.kind === 'gem') {
      if (!gems[nameKey]) gems[nameKey] = []
      gems[nameKey].push(entry)
      continue
    }
    if (entry.kind === 'map') {
      const baseKey = normalizeNameKey(entry.baseType)
      if (!maps[nameKey]) maps[nameKey] = []
      maps[nameKey].push(entry)
      if (baseKey && baseKey !== nameKey) {
        if (!maps[baseKey]) maps[baseKey] = []
        maps[baseKey].push(entry)
      }
      continue
    }
    if (entry.kind === 'blightedMap') {
      const tierMatch = entry.name.match(/tier\s*(\d+)/i)
      const tierKey = tierMatch ? String(Number(tierMatch[1])) : nameKey
      if (!blightedMaps[tierKey] || (entry.listingCount || 0) > (blightedMaps[tierKey].listingCount || 0)) {
        blightedMaps[tierKey] = entry
      }
      continue
    }
    if (entry.kind === 'blightedRavagedMap') {
      const tierMatch = entry.name.match(/tier\s*(\d+)/i)
      const tierKey = tierMatch ? String(Number(tierMatch[1])) : nameKey
      if (!blightedRavagedMaps[tierKey] || (entry.listingCount || 0) > (blightedRavagedMaps[tierKey].listingCount || 0)) {
        blightedRavagedMaps[tierKey] = entry
      }
      continue
    }
    if (entry.kind === 'cluster') {
      const baseKey = normalizeNameKey(entry.baseType)
      const clusterKey = `${baseKey}::${nameKey}`
      if (!clusters[clusterKey]) clusters[clusterKey] = []
      clusters[clusterKey].push(entry)
      continue
    }
    if (entry.kind === 'base') {
      const baseSlug = slugifyBaseTypeEn(entry.baseType || entry.name)
      if (!baseSlug) continue
      if (!bases[baseSlug]) bases[baseSlug] = []
      bases[baseSlug].push(entry)
    }
  }

  return {
    version: 1,
    provider,
    league: String(league || ''),
    fetchedAt: Number(fetchedAt) || Date.now(),
    updatedAt: new Date(Number(fetchedAt) || Date.now()).toISOString(),
    chaosPerDivine: resolvedRate ? Number(resolvedRate.toFixed(4)) : 0,
    warnings: [...new Set(warnings.filter(Boolean))],
    stats: {
      exactCount: Object.keys(exactByName).length,
      uniqueEntryCount: stashEntries.filter((e) => e.kind === 'unique').length,
      gemEntryCount: stashEntries.filter((e) => e.kind === 'gem').length,
      mapEntryCount: stashEntries.filter((e) => ['map', 'blightedMap', 'blightedRavagedMap', 'uniqueMap'].includes(e.kind)).length,
      clusterEntryCount: stashEntries.filter((e) => e.kind === 'cluster').length,
      baseEntryCount: stashEntries.filter((e) => e.kind === 'base').length,
      totalEntries: Object.keys(exactByName).length + stashEntries.filter((e) => e.kind !== 'exact').length
    },
    indexes: {
      exactByName,
      uniques,
      uniqueMaps,
      gems,
      maps,
      blightedMaps,
      blightedRavagedMaps,
      clusters,
      bases
    }
  }
}

/**
 * 价格源抽象基类（预留未来国服或其他第三方行情源扩展）。
 */
export class PriceProvider {
  constructor(id = 'base') {
    this.id = id
  }

  async fetchLeaguePrices() {
    throw new Error('PriceProvider.fetchLeaguePrices 必须由子类实现')
  }
}

export class PoeNinjaPriceProvider extends PriceProvider {
  constructor({
    cacheDir = '',
    fetchImpl = fetch,
    now = () => Date.now(),
    cacheTtlMs = CACHE_TTL_MS,
    forceCooldownMs = FORCE_COOLDOWN_MS
  } = {}) {
    super('poe.ninja')
    this.cacheDir = String(cacheDir || '')
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.forceCooldownMs = forceCooldownMs
    this.memoryCache = new Map()
    this.pairMemoryCache = new Map()
    this.dcRateCache = new Map()
    this.inFlight = new Map()
  }

  cachePathFor(league) {
    if (!this.cacheDir) return ''
    return path.join(this.cacheDir, `prices-${safeFileSegment(league)}.json`)
  }

  pairCachePathFor(league) {
    if (!this.cacheDir) return ''
    return path.join(this.cacheDir, `pair-quotes-${safeFileSegment(league)}.json`)
  }

  async loadCachedPairQuotes(league) {
    const key = String(league || '').trim()
    if (!key) return {}
    let store = this.pairMemoryCache.get(key)
    if (!store) {
      store = {}
      const file = this.pairCachePathFor(key)
      if (file) {
        try {
          const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
          if (parsed && parsed.version === 1 && parsed.quotes && typeof parsed.quotes === 'object') {
            store = parsed.quotes
          }
        } catch {
          // 忽略缺失或损坏的缓存文件
        }
      }
      this.pairMemoryCache.set(key, store)
    }

    const now = this.now()
    const fresh = {}
    for (const [valuationKey, entry] of Object.entries(store)) {
      if (!entry || typeof entry !== 'object') continue
      const age = now - Number(entry.fetchedAt || 0)
      if (age >= 0 && age < this.cacheTtlMs) {
        fresh[valuationKey] = entry
      }
    }
    return fresh
  }

  async saveCachedPairQuotes(league, quotesObj) {
    const key = String(league || '').trim()
    if (!key || !quotesObj || typeof quotesObj !== 'object') return
    const existing = this.pairMemoryCache.get(key) || {}
    const now = this.now()
    const merged = {}
    for (const [k, v] of Object.entries({ ...existing, ...quotesObj })) {
      if (!v || typeof v !== 'object') continue
      const age = now - Number(v.fetchedAt || 0)
      if (age >= 0 && age < this.cacheTtlMs * 2) {
        merged[k] = v
      }
    }
    this.pairMemoryCache.set(key, merged)
    const file = this.pairCachePathFor(key)
    if (!file) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(
        file,
        JSON.stringify({ version: 1, league: key, updatedAt: new Date(now).toISOString(), quotes: merged }),
        'utf8'
      )
    } catch {
      // 磁盘写缓存失败不影响内存返回
    }
  }

  async fetchExchangePairQuotes({ league, targets = [], force = false, signal, onProgress } = {}) {
    const leagueName = String(league || '').trim()
    if (!leagueName) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, '请先选择国际服赛季')
    }

    const deduped = []
    const seen = new Set()
    for (const raw of Array.isArray(targets) ? targets : []) {
      const valuationKey = String(raw?.valuationKey || '').trim()
      const detailsId = String(raw?.detailsId || '').trim()
      const exchangeType = String(raw?.exchangeType || '').trim()
      if (!valuationKey || !detailsId || !exchangeType || seen.has(valuationKey)) continue
      seen.add(valuationKey)
      deduped.push({
        valuationKey,
        detailsId,
        exchangeType,
        name: String(raw?.name || detailsId)
      })
    }

    const existingQuotes = await this.loadCachedPairQuotes(leagueName)
    if (!deduped.length) {
      return {
        quotes: existingQuotes,
        fetchedCount: 0,
        cachedCount: 0,
        failedCount: 0,
        warnings: []
      }
    }

    const now = this.now()
    const toFetch = []
    let cachedCount = 0

    for (const target of deduped) {
      const cached = existingQuotes[target.valuationKey]
      const age = cached ? now - Number(cached.fetchedAt || 0) : Infinity
      const canReuse = Boolean(cached) && age >= 0 && ((!force && age < this.cacheTtlMs) || (force && age < this.forceCooldownMs))
      if (canReuse) {
        cachedCount += 1
      } else {
        toFetch.push(target)
      }
    }

    const updatedQuotes = { ...existingQuotes }
    const warnings = []
    let fetchedCount = 0
    let failedCount = 0
    let completed = cachedCount
    const total = deduped.length

    onProgress?.({
      phase: 'sell-comparison',
      current: completed,
      total,
      detail: toFetch.length ? '准备拉取 C/D 双交易对报价' : '已全部命中缓存'
    })

    if (toFetch.length > 0) {
      let abortedError = null
      try {
        await runPool(toFetch, CONCURRENCY, async (target) => {
          if (signal?.aborted) {
            throw signal.reason || new DOMException('已取消分析', 'AbortError')
          }
          const url = `https://poe.ninja/poe1/api/economy/exchange/current/details?league=${encodeURIComponent(leagueName)}&type=${encodeURIComponent(target.exchangeType)}&id=${encodeURIComponent(target.detailsId)}`
          try {
            const payload = await fetchJson(this.fetchImpl, url, signal)
            const parsed = payload
              ? parseExchangeDetails(payload, {
                  exchangeType: target.exchangeType,
                  detailsId: target.detailsId,
                  fetchedAt: this.now()
                })
              : null
            if (parsed) {
              updatedQuotes[target.valuationKey] = parsed
              fetchedCount += 1
            } else {
              updatedQuotes[target.valuationKey] = {
                detailsId: target.detailsId,
                exchangeType: target.exchangeType,
                itemName: target.name,
                fetchedAt: this.now(),
                sourceChaosPerDivine: 0,
                chaos: null,
                divine: null
              }
              fetchedCount += 1
            }
          } catch (error) {
            if (error?.name === 'AbortError' || signal?.aborted) throw error
            failedCount += 1
            warnings.push(`${target.name} 双价拉取失败（${error?.message || '网络异常'}）`)
          } finally {
            completed += 1
            onProgress?.({
              phase: 'sell-comparison',
              current: Math.min(total, completed),
              total,
              detail: target.name
            })
          }
        })
      } catch (error) {
        abortedError = error
      }

      if (fetchedCount > 0) {
        await this.saveCachedPairQuotes(leagueName, updatedQuotes)
      }
      if (abortedError) throw abortedError
    }

    return {
      quotes: updatedQuotes,
      fetchedCount,
      cachedCount,
      failedCount,
      warnings
    }
  }

  getCachedCatalogSync(league) {
    const key = String(league || '').trim()
    if (!key) return null
    return this.memoryCache.get(key) || null
  }

  async loadCachedCatalog(league) {
    const key = String(league || '').trim()
    if (!key) return null
    if (this.memoryCache.has(key)) return this.memoryCache.get(key)
    const file = this.cachePathFor(key)
    if (!file) return null
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (parsed && parsed.version === 1 && parsed.indexes?.exactByName) {
        this.memoryCache.set(key, parsed)
        return parsed
      }
    } catch {
      // 忽略损坏或不存在的本地缓存
    }
    return null
  }

  async saveCachedCatalog(league, catalog) {
    const key = String(league || '').trim()
    if (!key || !catalog) return
    this.memoryCache.set(key, catalog)
    const file = this.cachePathFor(key)
    if (!file) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, JSON.stringify(catalog), 'utf8')
    } catch {
      // 磁盘写缓存失败不影响内存返回
    }
  }

  async fetchDivineChaosRate({ league, force = false, signal } = {}) {
    const leagueName = String(league || '').trim()
    if (!leagueName) return 0

    const cached = await this.loadCachedCatalog(leagueName)
    const now = this.now()
    const catalogAge = cached ? now - Number(cached.fetchedAt || 0) : Infinity
    if (!force && positiveFinite(cached?.chaosPerDivine) && catalogAge >= 0 && catalogAge < this.cacheTtlMs) {
      return Number(cached.chaosPerDivine)
    }

    const rateEntry = this.dcRateCache.get(leagueName)
    const rateAge = rateEntry ? now - Number(rateEntry.fetchedAt || 0) : Infinity
    if (!force && positiveFinite(rateEntry?.value) && rateAge >= 0 && rateAge < 5 * 60 * 1000) {
      return Number(rateEntry.value)
    }

    const flightKey = `dc-rate:${leagueName}`
    if (this.inFlight.has(flightKey)) return this.inFlight.get(flightKey)

    const task = (async () => {
      const url = `https://poe.ninja/poe1/api/economy/exchange/current/overview?league=${encodeURIComponent(leagueName)}&type=Currency`
      try {
        const payload = await fetchJson(this.fetchImpl, url, signal)
        const parsed = parseExchangeOverview(payload, 'currency', 'Currency')
        const value = positiveFinite(parsed?.chaosPerDivine)
        if (value) {
          this.dcRateCache.set(leagueName, { value, fetchedAt: this.now() })
          return Number(value)
        }
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw error
      }
      return positiveFinite(rateEntry?.value) || positiveFinite(cached?.chaosPerDivine) || 0
    })().finally(() => {
      this.inFlight.delete(flightKey)
    })

    this.inFlight.set(flightKey, task)
    return task
  }

  async fetchLeaguePrices({ league, force = false, signal, onProgress } = {}) {
    const leagueName = String(league || '').trim()
    if (!leagueName) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, '请先选择国际服赛季')
    }

    const cached = await this.loadCachedCatalog(leagueName)
    const age = cached ? this.now() - Number(cached.fetchedAt || 0) : Infinity
    const canReuse = Boolean(cached) && age >= 0 && ((!force && age < this.cacheTtlMs) || (force && age < this.forceCooldownMs))
    if (canReuse) {
      const cooldownRemainingSec = force && age >= 0 && age < this.forceCooldownMs
        ? Math.max(1, Math.ceil((this.forceCooldownMs - age) / 1000))
        : 0
      return {
        ...cached,
        fromCache: true,
        stale: false,
        refreshFailed: false,
        refreshError: '',
        cooldownRemainingSec
      }
    }

    const flightKey = `${leagueName}:${force ? 'force' : 'normal'}`
    if (this.inFlight.has(flightKey)) return this.inFlight.get(flightKey)

    const task = (async () => {
      const tasks = [
        ...POE_NINJA_EXCHANGE_TYPES.map((spec) => ({ mode: 'exchange', spec })),
        ...POE_NINJA_STASH_ITEM_TYPES.map((spec) => ({ mode: 'stash', spec }))
      ]
      let completed = 0
      const warnings = []
      const exchangeEntries = []
      const stashEntries = []
      let chaosPerDivine = null

      await runPool(tasks, CONCURRENCY, async (job) => {
        if (signal?.aborted) throw signal.reason || new DOMException('已取消', 'AbortError')
        const url = job.mode === 'exchange'
          ? `https://poe.ninja/poe1/api/economy/exchange/current/overview?league=${encodeURIComponent(leagueName)}&type=${encodeURIComponent(job.spec.type)}`
          : `https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=${encodeURIComponent(leagueName)}&type=${encodeURIComponent(job.spec.type)}`

        try {
          const payload = await fetchJson(this.fetchImpl, url, signal)
          if (payload) {
            if (job.mode === 'exchange') {
              const parsed = parseExchangeOverview(payload, job.spec.category, job.spec.type)
              if (parsed.chaosPerDivine && (!chaosPerDivine || job.spec.type === 'Currency')) {
                chaosPerDivine = parsed.chaosPerDivine
              }
              exchangeEntries.push(...parsed.entries)
            } else {
              stashEntries.push(...parseStashItemOverview(payload, job.spec))
            }
          }
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted) throw error
          if (!job.spec.optional) {
            warnings.push(`poe.ninja ${job.spec.type} 拉取失败（${error?.message || '网络异常'}）`)
          }
        } finally {
          completed += 1
          onProgress?.({
            phase: 'prices',
            current: completed,
            total: tasks.length,
            detail: job.spec.type
          })
        }
      })

      if (!exchangeEntries.length && !stashEntries.length) {
        if (cached) {
          const reason = warnings[0] || '无法连接 poe.ninja 或暂无响应'
          return {
            ...cached,
            fromCache: true,
            stale: true,
            refreshFailed: true,
            refreshError: reason,
            cooldownRemainingSec: 0,
            warnings: [...(cached.warnings || []), '本次拉取 poe.ninja 失败，已沿用上次缓存行情']
          }
        }
        throw Object.assign(
          new Error(`无法从 poe.ninja 获取 ${leagueName} 赛季行情，请检查网络或稍后重试`),
          { code: 'PRICE_SOURCE_UNAVAILABLE' }
        )
      }

      const catalog = buildPriceCatalog({
        league: leagueName,
        provider: this.id,
        fetchedAt: this.now(),
        chaosPerDivine: chaosPerDivine || cached?.chaosPerDivine || 0,
        exchangeEntries,
        stashEntries,
        warnings
      })
      await this.saveCachedCatalog(leagueName, catalog)
      return {
        ...catalog,
        fromCache: false,
        stale: false,
        refreshFailed: false,
        refreshError: '',
        cooldownRemainingSec: 0
      }
    })().finally(() => {
      this.inFlight.delete(flightKey)
    })

    this.inFlight.set(flightKey, task)
    return task
  }
}
