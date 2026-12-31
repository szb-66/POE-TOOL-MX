import fs from 'node:fs/promises'
import path from 'node:path'
import { activeSeason } from '../season.js'
import { randomUUID, createHash } from 'node:crypto'
import { FEEDBACK_CONFIG, feedbackBaseUrl } from '../feedback/config.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { PriceProvider, buildPriceCatalog, normalizeNameKey } from '../stashValuation/priceProvider.js'
import { getCnPriceNameDictionary, mapCnCurrencyCategory } from './nameDictionary.js'
import { normalizeCrowdsourcedMap, normalizeEmptyMap } from './crowdsourcedPriceProvider.js'

export { isChallengeCurrencyIsolatedLeague }

const CACHE_TTL_MS = 15 * 60 * 1000
const FORCE_COOLDOWN_MS = 30 * 1000
const REQUEST_TIMEOUT_MS = 15 * 1000
const USER_AGENT = 'PoeHelper/2.6 (CN Price DB)'
const SNAPSHOT_PATH = '/resources/cn-prices/v1/snapshot.json'

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function finiteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function parseOptionalChange7d(raw) {
  if (!raw || typeof raw !== 'object') return null
  const direct = finiteNumber(raw.change7d, null)
  if (direct !== null) return Number(direct.toFixed(2))
  const fromSpark = finiteNumber(raw.sparkline?.totalChange ?? raw.sparkLine?.totalChange, null)
  return fromSpark !== null ? Number(fromSpark.toFixed(2)) : null
}

function parseOptionalSparkline(raw) {
  const source = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw?.data) ? raw.data : null)
  if (!source) return null
  const points = source.map((v) => finiteNumber(v, null))
  const validCount = points.filter((v) => v !== null).length
  return validCount >= 2 ? points : null
}

function isSupportedChallengeCurrencyScope(currency) {
  const scope = String(currency?.scope || '').trim()
  return !scope || scope === 'current_challenge'
}

function normalizeLeagueLookupKey(league) {
  return String(league || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/赛季$/u, '')
}

function findLeagueBucket(itemsByLeague, targetLeague) {
  if (!targetLeague || !itemsByLeague || typeof itemsByLeague !== 'object') return null
  if (itemsByLeague[targetLeague] && typeof itemsByLeague[targetLeague] === 'object') {
    return itemsByLeague[targetLeague]
  }
  const normalizedTarget = normalizeLeagueLookupKey(targetLeague)
  if (!normalizedTarget) return null
  for (const [key, bucket] of Object.entries(itemsByLeague)) {
    if (!bucket || typeof bucket !== 'object') continue
    if (normalizeLeagueLookupKey(key) === normalizedTarget) return bucket
  }
  return null
}

export function resolveSnapshotDivineChaosRate(currency = {}, dictionary = getCnPriceNameDictionary()) {
  const direct = positiveFinite(currency?.divineChaosRate)
  if (direct) return direct
  const rawItems = Array.isArray(currency?.items) ? currency.items : []
  for (const item of rawItems) {
    const chaosValue = positiveFinite(item?.chaos)
    if (!chaosValue) continue
    const rawName = String(item?.name || '').trim()
    const rawEn = normalizeNameKey(item?.engname)
    if (rawName === '神圣石' || rawEn === 'divine orb') return chaosValue
    const resolved = dictionary?.resolveAliases?.({ name: item?.name, engname: item?.engname })
    if (resolved && (normalizeNameKey(resolved.officialEn) === 'divine orb' || resolved.displayName === '神圣石')) {
      return chaosValue
    }
  }
  return 0
}

export function cnPriceSnapshotUrl(config = FEEDBACK_CONFIG) {
  return `${feedbackBaseUrl(config)}${SNAPSHOT_PATH}`
}

function validSeason(season) {
  return season?.server === 'cn' && ['leagueId', 'patch', 'revision'].every(key =>
    typeof season[key] === 'string' && season[key].trim() !== '')
}

function sameRevision(a, b) {
  return ['server', 'leagueId', 'patch', 'revision'].every(key => a?.[key] === b?.[key])
}

function legacyLeague(snapshot) {
  const leagues = Object.keys(snapshot?.itemsByLeague || {}).filter(key => !isChallengeCurrencyIsolatedLeague(key))
  return leagues.length === 1 ? leagues[0] : ''
}

function countValidCurrencyItems(snapshot) {
  const items = Array.isArray(snapshot?.currency?.items) ? snapshot.currency.items : []
  let count = 0
  for (const item of items) {
    if (positiveFinite(item?.chaos)) count += 1
  }
  return count
}

function mapCrowdsourcedEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const chaosValue = positiveFinite(raw.chaos)
  const name = String(raw.name || '').trim()
  const baseType = String(raw.baseType || '').trim()
  if (!chaosValue || (!name && !baseType)) return null

  const kindRaw = String(raw.kind || '').trim()
  const blightType = String(raw.blightType || '').trim().toLowerCase()
  const lowConfidence = Boolean(raw.lowConfidence) || String(raw.confidence || '') === 'low'
  const listingCount = finiteNumber(raw.samples ?? raw.reporters, null)

  const common = {
    name: name || baseType,
    baseType: baseType || name,
    chaosValue: Number(chaosValue.toFixed(4)),
    change7d: parseOptionalChange7d(raw),
    sparkline: parseOptionalSparkline(raw.sparkline ?? raw.sparkLine),
    icon: '',
    detailsId: String(raw.key || ''),
    exchangeType: '',
    links: finiteNumber(raw.links, 0) || 0,
    variant: '',
    gemLevel: finiteNumber(raw.gemLevel, null),
    gemQuality: finiteNumber(raw.gemQuality, null),
    corrupted: Boolean(raw.corrupted),
    mapTier: finiteNumber(raw.mapTier, null),
    levelRequired: null,
    listingCount,
    reporters: finiteNumber(raw.reporters, null),
    samples: finiteNumber(raw.samples, null),
    lowConfidence,
    lastObservedAt: String(raw.lastObservedAt || ''),
    source: 'cn-price-db:crowdsourced'
  }

  if (kindRaw === 'unique') {
    return { ...common, kind: 'unique', category: 'unique', confidence: 'estimated' }
  }
  if (kindRaw === 'unique_map') {
    return { ...common, kind: 'uniqueMap', category: 'map', confidence: 'estimated' }
  }
  if (kindRaw === 'divination_card') {
    return { ...common, kind: 'exact', category: 'divination', confidence: 'exact' }
  }
  if (kindRaw === 'beast') {
    return { ...common, kind: 'exact', category: 'beast', confidence: 'exact' }
  }
  if (kindRaw === 'gem') {
    return { ...common, kind: 'gem', category: 'gem', confidence: 'estimated' }
  }
  if (kindRaw === 'map') {
    if (blightType === 'blight-ravaged') {
      return {
        ...common,
        kind: 'blightedRavagedMap',
        category: 'map',
        confidence: 'estimated',
        name: common.mapTier ? `Tier ${common.mapTier} ${common.baseType}` : common.name
      }
    }
    if (blightType === 'blighted') {
      return {
        ...common,
        kind: 'blightedMap',
        category: 'map',
        confidence: 'estimated',
        name: common.mapTier ? `Tier ${common.mapTier} ${common.baseType}` : common.name
      }
    }
    return { ...common, kind: 'map', category: 'map', confidence: 'estimated' }
  }
  const rawKeyLower = String(raw.key || raw.itemKey || '').trim().toLowerCase()
  const inferredCategory = rawKeyLower.startsWith('exact:beast:') || rawKeyLower.startsWith('beast:')
    ? 'beast'
    : (String(raw.category || 'other').trim() || 'other')
  return {
    ...common,
    kind: 'exact',
    category: inferredCategory,
    confidence: 'exact'
  }
}

export function buildCnPriceCatalogFromSnapshot(snapshot, {
  league = '',
  fetchedAt = Date.now(),
  nowMs = Date.now(),
  warnings = [],
  dictionary = getCnPriceNameDictionary()
} = {}) {
  const targetLeague = String(league || '').trim()
  const seasonMismatch = snapshot?.season != null && (!validSeason(snapshot.season) ||
    (targetLeague && snapshot.season.leagueId !== targetLeague))
  const isolated = isChallengeCurrencyIsolatedLeague(targetLeague) || seasonMismatch
  const resolvedWarnings = [...(Array.isArray(warnings) ? warnings : [])]

  const exchangeEntries = []
  const aliasPairs = []
  let chaosPerDivine = 0

  if (!isolated) {
    const currency = snapshot?.currency || {}
    if (!isSupportedChallengeCurrencyScope(currency)) {
      resolvedWarnings.push(`国服通货快照作用域（${String(currency.scope || '').trim()}）不匹配当前挑战赛季，已跳过自动通货价格`)
    } else {
      chaosPerDivine = resolveSnapshotDivineChaosRate(currency, dictionary)
      if (currency.isStale) {
        resolvedWarnings.push('国服通货行情源暂未刷新，当前展示最近一次清洗快照')
      }

      const rawItems = Array.isArray(currency.items) ? currency.items : []
      for (const item of rawItems) {
        const chaosValue = positiveFinite(item?.chaos)
        if (!chaosValue) continue
        const resolved = dictionary.resolveAliases({
          name: item?.name,
          engname: item?.engname
        })
        if (!resolved.displayName) continue
        if (!chaosPerDivine && (normalizeNameKey(resolved.officialEn) === 'divine orb' || resolved.displayName === '神圣石')) {
          chaosPerDivine = chaosValue
        }
        const depthScore = finiteNumber(item?.depthScore, null)
        const entry = {
          name: resolved.displayName,
          engname: resolved.officialEn || String(item?.engname || '').trim(),
          category: mapCnCurrencyCategory(item?.category, resolved.displayName, resolved.officialEn || item?.engname),
          confidence: 'exact',
          chaosValue: Number(chaosValue.toFixed(4)),
          change7d: parseOptionalChange7d(item),
          sparkline: parseOptionalSparkline(item?.sparkline ?? item?.sparkLine),
          icon: '',
          detailsId: resolved.officialSlug || '',
          exchangeType: '',
          lowConfidence: depthScore !== null && depthScore < 2,
          listingCount: null,
          bidChaos: positiveFinite(item?.bidChaos),
          askChaos: positiveFinite(item?.askChaos),
          depthScore,
          source: 'cn-price-db:currency'
        }
        exchangeEntries.push(entry)
        aliasPairs.push({ entry, aliasKeys: resolved.aliasKeys })
      }

      // 保证非隔离挑战赛季中混沌石始终存在基准 1 C
      const hasChaos = aliasPairs.some(({ aliasKeys }) => aliasKeys.includes('混沌石') || aliasKeys.includes('chaos orb'))
      if (!hasChaos && exchangeEntries.length > 0) {
        const snapshotHasAnyChange7d = exchangeEntries.some((entry) => entry.change7d !== null && entry.change7d !== undefined)
        const chaosEntry = {
          name: '混沌石',
          engname: 'Chaos Orb',
          category: 'currency',
          confidence: 'exact',
          chaosValue: 1,
          change7d: snapshotHasAnyChange7d ? 0 : null,
          sparkline: null,
          icon: '',
          detailsId: 'chaos',
          exchangeType: '',
          lowConfidence: false,
          listingCount: null,
          source: 'cn-price-db:currency'
        }
        exchangeEntries.push(chaosEntry)
        aliasPairs.push({ entry: chaosEntry, aliasKeys: ['混沌石', 'chaos orb'] })
      }
    }
  } else {
    resolvedWarnings.push(`当前赛季「${targetLeague}」不套用挑战赛季通货行情，仅加载本赛季众包价格`)
  }

  const leagueBucket = seasonMismatch ? null : findLeagueBucket(snapshot?.itemsByLeague, targetLeague)
  const rawLeagueEntries = Array.isArray(leagueBucket?.entries) ? leagueBucket.entries : []
  const stashEntries = []
  for (const raw of rawLeagueEntries) {
    const mapped = mapCrowdsourcedEntry(raw)
    if (mapped) stashEntries.push(mapped)
  }
  // 平滑过渡：itemsByLeague 中若同一野兽同时存在派单键 beast:*、新键 exact:beast:* 与旧键 exact:invitation:*，确保高优先级键先被索引
  stashEntries.sort((a, b) => {
    const rank = (entry) => {
      if (entry.kind !== 'exact') return 0
      const id = String(entry.detailsId || '').toLowerCase()
      if (id.startsWith('beast:')) return -3
      if (entry.category === 'beast' || id.startsWith('exact:beast:')) return -2
      if (id.startsWith('exact:invitation:')) return 1
      if (id.startsWith('exact:other:')) return 2
      return 0
    }
    return rank(a) - rank(b)
  })

  // 解析统一众包共享快照按 itemKey 索引的精准条目（涵盖 T17、脑层、缺失门票、未鉴定盲盒、强辅、高价暗金、派单红兽等）
  const rawCrowdsourcedByKey = seasonMismatch
    ? null
    : findLeagueBucket(snapshot?.crowdsourcedByKeyByLeague, targetLeague)
  const crowdsourcedByKey = normalizeCrowdsourcedMap(rawCrowdsourcedByKey)
  const rawEmptyByKey = seasonMismatch
    ? null
    : findLeagueBucket(snapshot?.emptyByKeyByLeague, targetLeague)
  const emptyByKey = normalizeEmptyMap(rawEmptyByKey, {
    nowMs,
    pricedItemsByKey: crowdsourcedByKey
  })

  const snapshotTime = Date.parse(snapshot?.generatedAt || snapshot?.currency?.cleanedAt || '')
  const effectiveFetchedAt = Number.isFinite(fetchedAt) && fetchedAt > 0
    ? fetchedAt
    : (Number.isFinite(snapshotTime) ? snapshotTime : Date.now())

  const catalog = buildPriceCatalog({
    league: targetLeague,
    provider: 'cn-price-db',
    fetchedAt: effectiveFetchedAt,
    chaosPerDivine: isolated ? 0 : chaosPerDivine,
    exchangeEntries,
    stashEntries,
    warnings: resolvedWarnings
  })

  // 将国服官方中文名、快照原始中文名、英文 engname 三键全部写入 exactByName
  const exactByName = catalog.indexes.exactByName
  for (const { entry, aliasKeys } of aliasPairs) {
    for (const key of aliasKeys) {
      if (!exactByName[key]) exactByName[key] = entry
    }
  }
  // 同步将 crowdsourcedByKey 中派单野兽（beast:<slug>）及新旧 exact 野兽键回填至 exactByName（优先级：派单键 > 新键 > 旧键，绝不覆盖通货）
  const beastExactPriority = (detailsId = '') => {
    const id = String(detailsId || '').trim().toLowerCase()
    if (id.startsWith('beast:')) return 0
    if (id.startsWith('exact:beast:')) return 1
    if (id.startsWith('exact:invitation:')) return 2
    if (id.startsWith('exact:other:')) return 3
    return 4
  }
  const beastCrowdEntries = Object.values(crowdsourcedByKey).filter((entry) => {
    const key = String(entry?.itemKey || '').toLowerCase()
    return entry?.kind === 'beast' || entry?.category === 'beast' || key.startsWith('beast:') || key.startsWith('exact:beast:')
  })
  beastCrowdEntries.sort((a, b) => beastExactPriority(a.itemKey) - beastExactPriority(b.itemKey))
  const writtenByBeastCrowd = new Set()
  for (const rawBeast of beastCrowdEntries) {
    const mapped = {
      name: rawBeast.nameZh || rawBeast.nameEn,
      baseType: rawBeast.nameZh || rawBeast.nameEn,
      engname: rawBeast.nameEn || '',
      kind: 'exact',
      category: 'beast',
      confidence: 'exact',
      chaosValue: rawBeast.chaosValue,
      divineValue: rawBeast.divineValue ?? null,
      change7d: null,
      sparkline: null,
      icon: '',
      detailsId: rawBeast.itemKey,
      exchangeType: '',
      links: 0,
      variant: '',
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: null,
      levelRequired: null,
      listingCount: rawBeast.sellerCount ?? rawBeast.reporterCount ?? null,
      reporters: rawBeast.reporterCount ?? null,
      samples: rawBeast.sellerCount ?? null,
      lowConfidence: rawBeast.confidence === 'single_reporter' || rawBeast.confidence === 'low',
      lastObservedAt: rawBeast.updatedAt || '',
      source: 'cn-price-db:crowdsourced'
    }
    const incomingRank = beastExactPriority(mapped.detailsId)
    for (const candidateName of [rawBeast.nameZh, rawBeast.nameEn]) {
      const key = normalizeNameKey(candidateName)
      if (!key) continue
      const existing = exactByName[key]
      if (!existing) {
        exactByName[key] = mapped
        writtenByBeastCrowd.add(key)
        continue
      }
      if (existing.source === 'cn-price-db:currency') continue
      const existingRank = beastExactPriority(existing.detailsId)
      const isBeastLikeExisting = existingRank <= 3 || existing.category === 'beast'
      if (!isBeastLikeExisting) continue
      const shouldReplace = incomingRank < existingRank
        || (incomingRank === existingRank && !writtenByBeastCrowd.has(key))
      if (shouldReplace) {
        exactByName[key] = mapped
        writtenByBeastCrowd.add(key)
      }
    }
  }
  // 同步对众包 exact 条目补充官方中文/英文别名索引
  for (const entry of stashEntries) {
    if (entry.kind !== 'exact') continue
    const resolved = dictionary.resolveAliases({ name: entry.name })
    for (const key of resolved.aliasKeys) {
      if (!exactByName[key]) exactByName[key] = entry
    }
  }

  // 补齐 stats.totalEntries（mapTracker 与展示状态统一消费）
  const uniqueCanonicalExact = new Set(Object.values(exactByName)).size
  catalog.stats = {
    ...catalog.stats,
    exactCount: uniqueCanonicalExact,
    totalEntries: uniqueCanonicalExact
      + (catalog.stats?.uniqueEntryCount || 0)
      + (catalog.stats?.gemEntryCount || 0)
      + (catalog.stats?.mapEntryCount || 0)
      + (catalog.stats?.clusterEntryCount || 0)
  }
  catalog.isolatedLeague = isolated
  catalog.crowdsourcedByKey = crowdsourcedByKey
  catalog.emptyByKey = emptyByKey
  catalog.snapshotGeneratedAt = String(snapshot?.generatedAt || '')
  catalog.currencyCleanedAt = String(snapshot?.currency?.cleanedAt || '')
  catalog.currencyUpstreamUpdatedAt = String(snapshot?.currency?.upstreamUpdatedAt || '')
  catalog.currencyIsStale = Boolean(snapshot?.currency?.isStale)
  return catalog
}

export class CnPriceDbProvider extends PriceProvider {
  constructor({
    config = FEEDBACK_CONFIG,
    cacheDir = '',
    fetchImpl = fetch,
    now = () => Date.now(),
    cacheTtlMs = CACHE_TTL_MS,
    forceCooldownMs = FORCE_COOLDOWN_MS,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    season = activeSeason('cn'),
    dictionary = null
  } = {}) {
    super('cn-price-db')
    if (season && (season.server !== 'cn' || !season.leagueId || !season.patch)) throw new Error('国服价格库赛季无效')
    this.season = season
    this.config = config
    this.cacheDir = String(cacheDir || '')
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.forceCooldownMs = forceCooldownMs
    this.requestTimeoutMs = requestTimeoutMs
    this.dictionary = dictionary || getCnPriceNameDictionary()

    this.bound = Boolean(season)
    this.cachedEnvelope = null
    this.diskLoaded = false
    this.diskLoadPromise = null
    this.catalogCache = new Map()
    this.inFlight = null
  }

  snapshotCachePath() {
    if (!this.cacheDir) return ''
    // Never migrate the unbound v1 disk cache. A single head is replaced on revision changes.
    const key = createHash('sha256').update(JSON.stringify(['cn', this.season?.leagueId, this.season?.patch,
      this.season?.release, cnPriceSnapshotUrl(this.config)])).digest('hex')
    return path.join(this.cacheDir, 'snapshot-v2-' + key + '.json')
  }

  accepts(snapshot, league, legacyId = '') {
    if (!snapshot || snapshot.schemaVersion !== 1) return false
    const season = snapshot.season
    if (season != null) {
      return validSeason(season) && (!league || season.leagueId === league) &&
        (!this.season || (this.season.leagueId === season.leagueId && this.season.patch === season.patch))
    }
    return !this.bound && (!league || isChallengeCurrencyIsolatedLeague(league) || legacyId === league)
  }

  matchingEnvelope(league = '') {
    const item = this.cachedEnvelope
    return this.accepts(item?.snapshot, league, item?.legacyId) ? item : null
  }

  async ensureDiskLoaded() {
    if (this.diskLoaded) return this.cachedEnvelope
    if (this.diskLoadPromise) return this.diskLoadPromise
    const file = this.snapshotCachePath()
    if (!file) {
      this.diskLoaded = true
      return null
    }
    this.diskLoadPromise = (async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
        if (parsed?.version === 2 && (parsed.bound || parsed.snapshot?.season)) this.bound = true
        if (parsed?.version === 2 && this.accepts(parsed.snapshot, '', parsed.legacyId)) {
          this.cachedEnvelope = {
            version: 2,
            legacyId: parsed.legacyId || '',
            etag: String(parsed.etag || ''),
            fetchedAt: Number(parsed.fetchedAt) || 0,
            snapshot: parsed.snapshot
          }
        }
      } catch {
        // 忽略缺失或损坏的本地缓存
      } finally {
        this.diskLoaded = true
        this.diskLoadPromise = null
      }
      return this.cachedEnvelope
    })()
    return this.diskLoadPromise
  }

  async persistEnvelope(envelope) {
    this.cachedEnvelope = envelope.snapshot ? envelope : null
    this.catalogCache.clear()
    const file = this.snapshotCachePath()
    if (!file) return
    const tempPath = `${file}.tmp-${process.pid}-${randomUUID()}`
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(tempPath, JSON.stringify(envelope), 'utf8')
      await fs.rename(tempPath, file)
    } catch {
      await fs.rm(tempPath, { force: true }).catch(() => {})
    }
  }

  getCachedSnapshotSync(league = '') {
    return this.matchingEnvelope(league)?.snapshot || null
  }

  getCachedCurrencySummarySync(league = '') {
    const targetLeague = String(league || '').trim()
    if (isChallengeCurrencyIsolatedLeague(targetLeague)) return null
    const snapshot = this.matchingEnvelope(targetLeague)?.snapshot
    if (!snapshot || typeof snapshot !== 'object') return null
    const currency = snapshot.currency || {}
    if (!isSupportedChallengeCurrencyScope(currency)) return null
    const divineChaosRate = resolveSnapshotDivineChaosRate(currency, this.dictionary)
    if (!(divineChaosRate > 0)) return null
    return {
      isolated: false,
      league: targetLeague,
      divineChaosRate,
      cleanedAt: String(currency.cleanedAt || snapshot.generatedAt || ''),
      upstreamUpdatedAt: String(currency.upstreamUpdatedAt || ''),
      staleSeconds: finiteNumber(currency.staleSeconds, 0) || 0,
      isStale: Boolean(currency.isStale),
      items: Array.isArray(currency.items) ? currency.items : [],
      fetchedAt: Number(this.cachedEnvelope?.fetchedAt) || 0,
      fromCache: true,
      warnings: []
    }
  }

  getCachedCatalogSync(league = '') {
    const key = String(league || '').trim()
    if (!this.matchingEnvelope(key)) return null
    const nowMs = this.now()
    if (this.catalogCache.has(key)) {
      const cached = this.catalogCache.get(key)
      if (cached?.emptyByKey && Object.keys(cached.emptyByKey).length > 0) {
        const freshEmpty = normalizeEmptyMap(cached.emptyByKey, {
          nowMs,
          pricedItemsByKey: cached.crowdsourcedByKey
        })
        if (Object.keys(freshEmpty).length !== Object.keys(cached.emptyByKey).length) {
          const updated = { ...cached, emptyByKey: freshEmpty }
          this.catalogCache.set(key, updated)
          return updated
        }
      }
      return cached
    }
    const catalog = buildCnPriceCatalogFromSnapshot(this.cachedEnvelope.snapshot, {
      league: key,
      fetchedAt: this.cachedEnvelope.fetchedAt || nowMs,
      nowMs,
      dictionary: this.dictionary
    })
    this.catalogCache.set(key, catalog)
    return catalog
  }

  async loadCachedCatalog(league = '') {
    await this.ensureDiskLoaded()
    return this.getCachedCatalogSync(league)
  }

  async fetchSnapshot({ league = '', force = false, signal } = {}) {
    await this.ensureDiskLoaded()
    const target = String(league || this.season?.leagueId || '').trim()
    if (this.season && target !== this.season.leagueId) {
      return {
        snapshot: null,
        fetchedAt: this.now(),
        fromCache: false,
        notModified: false,
        snapshotUnchanged: false,
        stale: false,
        refreshFailed: false,
        refreshError: '',
        cooldownRemainingSec: 0,
        warnings: ['目标赛季与本服活动价格库不一致']
      }
    }
    const existing = this.matchingEnvelope(target)
    const age = existing ? this.now() - Number(existing.fetchedAt || 0) : Infinity
    const canReuse = Boolean(existing?.snapshot) && (!existing.snapshot.season || (!force && countValidCurrencyItems(existing.snapshot) > 0))
      && age >= 0
      && ((!force && age < this.cacheTtlMs) || (force && age < this.forceCooldownMs))
    if (canReuse) {
      const cooldownRemainingSec = force && age >= 0 && age < this.forceCooldownMs
        ? Math.max(1, Math.ceil((this.forceCooldownMs - age) / 1000))
        : 0
      return {
        snapshot: existing.snapshot,
        etag: existing.etag,
        fetchedAt: existing.fetchedAt,
        fromCache: true,
        notModified: false,
        snapshotUnchanged: false,
        stale: false,
        refreshFailed: false,
        refreshError: '',
        cooldownRemainingSec,
        warnings: []
      }
    }

    if (this.inFlight) {
      if (this.inFlightLeague === target) return this.inFlight
      // The API exposes just one mutable head. Serialize different requests without sharing results.
      await this.inFlight.catch(() => {})
      return this.fetchSnapshot({ league, force, signal })
    }
    this.inFlightLeague = target

    const run = (async () => {
      const url = cnPriceSnapshotUrl(this.config)
      const controller = new AbortController()
      const onAbort = () => controller.abort(signal?.reason)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      const timer = setTimeout(() => controller.abort(new Error('请求超时')), this.requestTimeoutMs)
      timer.unref?.()

      try {
        const headers = {
          Accept: 'application/json',
          'User-Agent': USER_AGENT
        }
        if (existing?.etag) {
          headers['If-None-Match'] = existing.etag
        }

        const response = await this.fetchImpl(url, {
          method: 'GET',
          redirect: 'error',
          headers,
          signal: controller.signal
        })

        if (response.status === 304 && existing?.snapshot) {
          const nextEtag = String(response.headers?.get?.('etag') || existing.etag || '')
          const refreshedAt = this.now()
          await this.persistEnvelope({
            version: 2,
            legacyId: existing.legacyId,
            etag: nextEtag,
            fetchedAt: refreshedAt,
            snapshot: existing.snapshot
          })
          return {
            snapshot: existing.snapshot,
            etag: nextEtag,
            fetchedAt: refreshedAt,
            fromCache: false,
            notModified: true,
            snapshotUnchanged: true,
            stale: false,
            refreshFailed: false,
            refreshError: '',
            cooldownRemainingSec: 0,
            warnings: []
          }
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }

        const payload = await response.json()
        if (!payload || typeof payload !== 'object' || payload.schemaVersion !== 1) {
          throw new Error('国服价格快照格式无效')
        }

        const prior = this.cachedEnvelope
        if (payload.season != null) this.bound = true
        const legacyId = payload.season ? '' : prior?.legacyId || legacyLeague(payload) ||
          (!prior?.snapshot.season && !isChallengeCurrencyIsolatedLeague(target) ? target : '')
        if (!this.accepts(payload, target, legacyId) || (!payload.season && prior?.snapshot.season)) {
          // An explicit head mismatch is authoritative, even if the previous cache was healthy.
          if (this.bound) await this.persistEnvelope({ version: 2, bound: true, snapshot: null })
          return {
            snapshot: null,
            fetchedAt: this.now(),
            fromCache: false,
            notModified: false,
            snapshotUnchanged: false,
            stale: false,
            refreshFailed: false,
            refreshError: '',
            cooldownRemainingSec: 0,
            warnings: ['国服价格库尚无本赛季匹配的快照']
          }
        }
        const prevCount = sameRevision(existing?.snapshot.season, payload.season)
          ? countValidCurrencyItems(existing?.snapshot) : 0
        const nextCount = countValidCurrencyItems(payload)
        const suspiciousThreshold = Math.max(1, Math.floor(prevCount * 0.3))
        const explicitlyEmpty = payload.season && payload.currency?.divineChaosRate === null && nextCount === 0
        if (!explicitlyEmpty && prevCount > 0 && nextCount < prevCount && nextCount <= suspiciousThreshold) {
          return {
            snapshot: existing.snapshot,
            etag: existing.etag,
            fetchedAt: existing.fetchedAt,
            fromCache: true,
            notModified: false,
            snapshotUnchanged: false,
            stale: true,
            refreshFailed: true,
            refreshError: `有效通货骤降（${prevCount} → ${nextCount}）`,
            cooldownRemainingSec: 0,
            warnings: [`国服价格快照有效通货骤降（${prevCount} → ${nextCount}），已沿用上次有效缓存`]
          }
        }

        const prevGenAt = String(existing?.snapshot?.generatedAt || '')
        const nextGenAt = String(payload?.generatedAt || '')
        const prevCleanedAt = String(existing?.snapshot?.currency?.cleanedAt || '')
        const nextCleanedAt = String(payload?.currency?.cleanedAt || '')
        const snapshotUnchanged = Boolean(
          existing?.snapshot
          && ((prevGenAt && prevGenAt === nextGenAt) || (!prevGenAt && prevCleanedAt && prevCleanedAt === nextCleanedAt))
        )

        const nextEtag = String(response.headers?.get?.('etag') || '')
        const fetchedAt = this.now()
        await this.persistEnvelope({
          version: 2,
          legacyId,
          etag: nextEtag,
          fetchedAt,
          snapshot: payload
        })
        return {
          snapshot: payload,
          etag: nextEtag,
          fetchedAt,
          fromCache: false,
          notModified: false,
          snapshotUnchanged,
          stale: false,
          refreshFailed: false,
          refreshError: '',
          cooldownRemainingSec: 0,
          warnings: []
        }
      } catch (error) {
        if (signal?.aborted || (error?.name === 'AbortError' && signal?.aborted)) {
          throw signal.reason || new DOMException('已取消', 'AbortError')
        }
        if (existing?.snapshot) {
          const reason = String(error?.message || '网络异常')
          return {
            snapshot: existing.snapshot,
            etag: existing.etag,
            fetchedAt: existing.fetchedAt,
            fromCache: true,
            notModified: false,
            snapshotUnchanged: false,
            stale: true,
            refreshFailed: true,
            refreshError: reason,
            cooldownRemainingSec: 0,
            warnings: [`本次拉取国服价格库失败（${reason}），已沿用上次缓存行情`]
          }
        }
        throw Object.assign(
          new Error(`无法获取国服价格库快照（${error?.message || '网络异常'}），请检查网络或稍后重试`),
          { code: 'PRICE_SOURCE_UNAVAILABLE' }
        )
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
      }
    })().finally(() => {
      this.inFlight = null
    })

    this.inFlight = run
    return run
  }

  async fetchLeaguePrices({ league = '', force = false, signal, onProgress } = {}) {
    const targetLeague = String(league || '').trim()
    onProgress?.({ phase: 'prices', current: 0, total: 1, detail: '国服价格库' })
    const result = await this.fetchSnapshot({ league: targetLeague, force, signal })
    const catalog = buildCnPriceCatalogFromSnapshot(result.snapshot, {
      league: targetLeague,
      fetchedAt: result.fetchedAt,
      nowMs: this.now(),
      warnings: result.warnings,
      dictionary: this.dictionary
    })
    if (result.snapshot && result.snapshot === this.cachedEnvelope?.snapshot) this.catalogCache.set(targetLeague, catalog)
    onProgress?.({ phase: 'prices', current: 1, total: 1, detail: '国服价格库' })
    return {
      ...catalog,
      fromCache: Boolean(result.fromCache),
      notModified: Boolean(result.notModified),
      snapshotUnchanged: Boolean(result.snapshotUnchanged),
      stale: Boolean(result.stale),
      refreshFailed: Boolean(result.refreshFailed),
      refreshError: String(result.refreshError || ''),
      cooldownRemainingSec: Number(result.cooldownRemainingSec) || 0,
      snapshotAvailable: Boolean(result.snapshot)
    }
  }

  async fetchCurrencySummary({ league = '', force = false, signal } = {}) {
    const targetLeague = String(league || '').trim()
    if (isChallengeCurrencyIsolatedLeague(targetLeague)) {
      return {
        isolated: true,
        league: targetLeague,
        divineChaosRate: 0,
        cleanedAt: '',
        upstreamUpdatedAt: '',
        isStale: false,
        items: [],
        fromCache: true,
        warnings: [`当前赛季「${targetLeague}」不套用挑战赛季通货行情`]
      }
    }
    const result = await this.fetchSnapshot({ league: targetLeague, force, signal })
    const currency = result.snapshot?.currency || {}
    const unavailable = !result.snapshot || (result.snapshot.season != null && currency.divineChaosRate === null && !currency.items?.length)
    if (!isSupportedChallengeCurrencyScope(currency)) {
      return {
        isolated: true,
        league: targetLeague,
        divineChaosRate: 0,
        cleanedAt: '',
        upstreamUpdatedAt: '',
        staleSeconds: 0,
        isStale: false,
        items: [],
        fetchedAt: result.fetchedAt,
        fromCache: Boolean(result.fromCache),
        warnings: [...(result.warnings || []), `国服通货快照作用域（${String(currency.scope || '').trim()}）不匹配当前挑战赛季`]
      }
    }
    return {
      isolated: false,
      unavailable,
      league: targetLeague,
      divineChaosRate: resolveSnapshotDivineChaosRate(currency, this.dictionary),
      cleanedAt: String(currency.cleanedAt || result.snapshot?.generatedAt || ''),
      upstreamUpdatedAt: String(currency.upstreamUpdatedAt || ''),
      staleSeconds: finiteNumber(currency.staleSeconds, 0) || 0,
      isStale: Boolean(currency.isStale),
      items: Array.isArray(currency.items) ? currency.items : [],
      fetchedAt: result.fetchedAt,
      fromCache: Boolean(result.fromCache),
      warnings: result.warnings || []
    }
  }

  listSnapshotLeagues() {
    const names = new Set()
    for (const source of [
      this.cachedEnvelope?.snapshot?.itemsByLeague,
      this.cachedEnvelope?.snapshot?.crowdsourcedByKeyByLeague,
      this.cachedEnvelope?.snapshot?.emptyByKeyByLeague
    ]) {
      if (!source || typeof source !== 'object') continue
      for (const name of Object.keys(source)) {
        const clean = String(name || '').trim()
        if (clean) names.add(clean)
      }
    }
    return [...names].map((name) => ({ id: name, name }))
  }
}
