import fs from 'node:fs/promises'
import path from 'node:path'
import {
  extractDivineChaosValue,
  parsePoeNinjaLeagues,
  pickDefaultInternationalLeague,
  sanitizeLeagueName
} from '../faustus/internationalDcRate.js'
import {
  normalizeNameKey,
  parseExchangeOverview,
  resolveIconUrl
} from '../stashValuation/priceProvider.js'

const CACHE_TTL_MS = 15 * 60 * 1000
const FORCE_COOLDOWN_MS = 30 * 1000
const LEAGUES_TTL_MS = 30 * 60 * 1000
const REQUEST_TIMEOUT_MS = 12 * 1000
const USER_AGENT = 'PoeHelper/2.4 (Valuable Bases)'

const LEAGUES_URLS = Object.freeze([
  'https://poe.ninja/poe1/api/economy/leagues',
  'https://poe.ninja/api/data/getindexstate'
])

const INFLUENCE_KEYS = Object.freeze([
  'shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'
])

const INFLUENCE_KEY_SET = new Set(INFLUENCE_KEYS)

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function finiteNumber(value, fallback = null) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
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

export function parseVariantInfluences(variant = '') {
  const raw = String(variant || '').trim()
  if (!raw) return []
  const parts = raw.split('/').map((part) => part.trim().toLowerCase()).filter(Boolean)
  const influences = []
  for (const part of parts) {
    if (INFLUENCE_KEY_SET.has(part) && !influences.includes(part)) {
      influences.push(part)
    }
  }
  return influences
}

export function parsePassiveCount(variant = '', tradeInfo = []) {
  const fromTrade = (Array.isArray(tradeInfo) ? tradeInfo : [])
    .find((entry) => entry?.mod === 'enchant.stat_3086156145')
  const tradeMin = finiteNumber(fromTrade?.min, null)
  if (tradeMin && tradeMin > 0) return Math.trunc(tradeMin)
  const match = String(variant || '').match(/(\d+)\s*passives?/i)
  return match ? Math.trunc(Number(match[1])) : null
}

export function parseBaseTypeOverview(payload) {
  if (!payload || typeof payload !== 'object') return []
  const lines = Array.isArray(payload.lines) ? payload.lines : []
  const items = []
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue
    const baseTypeEn = String(line.baseType || line.name || '').trim()
    const chaosValue = positiveFinite(line.chaosValue)
    if (!baseTypeEn || !chaosValue) continue
    const levelRequired = finiteNumber(line.levelRequired, 0) || 0
    const variant = String(line.variant || '').trim()
    const influences = parseVariantInfluences(variant)
    const listingCount = finiteNumber(line.listingCount ?? line.count, 0) || 0
    const count = finiteNumber(line.count, listingCount) || 0
    const divineValue = positiveFinite(line.divineValue)
    const change7d = finiteNumber(line.sparkLine?.totalChange ?? line.lowConfidenceSparkLine?.totalChange, null)
    const id = `base:${String(line.detailsId || `${baseTypeEn}-${levelRequired}-${variant}`).toLowerCase()}`
    items.push({
      id,
      kind: 'baseType',
      nameEn: baseTypeEn,
      baseTypeEn,
      itemType: String(line.itemType || '').trim(),
      itemLevel: Math.trunc(levelRequired),
      variant,
      influences,
      chaosValue: Number(chaosValue.toFixed(2)),
      divineValue: divineValue ? Number(divineValue.toFixed(3)) : null,
      change7d: change7d !== null ? Number(change7d.toFixed(2)) : null,
      listingCount: Math.trunc(listingCount),
      count: Math.trunc(count),
      lowConfidence: listingCount < 5,
      icon: resolveIconUrl(line.icon || ''),
      detailsId: String(line.detailsId || ''),
      passiveCount: null,
      enchantOptionId: null,
      enchantTextEn: '',
      tradeInfo: [],
      source: 'poe.ninja:BaseType'
    })
  }
  return items
}

export function parseClusterJewelOverview(payload) {
  if (!payload || typeof payload !== 'object') return []
  const lines = Array.isArray(payload.lines) ? payload.lines : []
  const items = []
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue
    const enchantTextEn = String(line.name || '').trim()
    const baseTypeEn = String(line.baseType || '').trim() || 'Cluster Jewel'
    const chaosValue = positiveFinite(line.chaosValue)
    if (!enchantTextEn || !chaosValue) continue
    const levelRequired = finiteNumber(line.levelRequired, 0) || 0
    const variant = String(line.variant || '').trim()
    const tradeInfo = Array.isArray(line.tradeInfo) ? line.tradeInfo : []
    const passiveCount = parsePassiveCount(variant, tradeInfo)
    const enchantInfo = tradeInfo.find((entry) => entry?.mod === 'enchant.stat_3948993189')
    const enchantOptionId = enchantInfo?.option != null ? String(enchantInfo.option) : null
    const listingCount = finiteNumber(line.listingCount ?? line.count, 0) || 0
    const count = finiteNumber(line.count, listingCount) || 0
    const divineValue = positiveFinite(line.divineValue)
    const change7d = finiteNumber(line.sparkLine?.totalChange ?? line.lowConfidenceSparkLine?.totalChange, null)
    const id = `cluster:${String(line.detailsId || `${baseTypeEn}-${enchantTextEn}-${passiveCount || 0}-${levelRequired}`).toLowerCase()}`
    items.push({
      id,
      kind: 'clusterJewel',
      nameEn: enchantTextEn,
      baseTypeEn,
      itemType: 'Cluster Jewel',
      itemLevel: Math.trunc(levelRequired),
      variant,
      influences: [],
      chaosValue: Number(chaosValue.toFixed(2)),
      divineValue: divineValue ? Number(divineValue.toFixed(3)) : null,
      change7d: change7d !== null ? Number(change7d.toFixed(2)) : null,
      listingCount: Math.trunc(listingCount),
      count: Math.trunc(count),
      lowConfidence: listingCount < 5,
      icon: resolveIconUrl(line.icon || ''),
      detailsId: String(line.detailsId || ''),
      passiveCount,
      enchantOptionId,
      enchantTextEn,
      tradeInfo: tradeInfo.map((entry) => ({
        mod: String(entry.mod || ''),
        ...(entry.min != null ? { min: Number(entry.min) } : {}),
        ...(entry.max != null ? { max: Number(entry.max) } : {}),
        ...(entry.option != null ? { option: String(entry.option) } : {})
      })),
      source: 'poe.ninja:ClusterJewel'
    })
  }
  return items
}

export function extractCurrencyRates(payload) {
  const parsed = parseExchangeOverview(payload, 'currency', 'Currency')
  let chaosPerDivine = parsed.chaosPerDivine || extractDivineChaosValue(payload) || 0
  let alterationChaos = 0
  let augmentationChaos = 0
  for (const entry of parsed.entries) {
    const key = normalizeNameKey(entry.name)
    if (key === 'divine orb' && !chaosPerDivine && entry.chaosValue > 0) {
      chaosPerDivine = entry.chaosValue
    } else if (key === 'orb of alteration' && entry.chaosValue > 0) {
      alterationChaos = entry.chaosValue
    } else if (key === 'orb of augmentation' && entry.chaosValue > 0) {
      augmentationChaos = entry.chaosValue
    }
  }
  return {
    chaosPerDivine: chaosPerDivine > 0 ? Number(chaosPerDivine.toFixed(4)) : 0,
    alterationChaos: alterationChaos > 0 ? Number(alterationChaos.toFixed(6)) : 0,
    augmentationChaos: augmentationChaos > 0 ? Number(augmentationChaos.toFixed(6)) : 0
  }
}

export class ValuableBasesNinjaClient {
  constructor({
    cacheDir = '',
    fetchImpl = fetch,
    now = () => Date.now(),
    cacheTtlMs = CACHE_TTL_MS,
    forceCooldownMs = FORCE_COOLDOWN_MS,
    leaguesTtlMs = LEAGUES_TTL_MS
  } = {}) {
    this.cacheDir = String(cacheDir || '')
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.forceCooldownMs = forceCooldownMs
    this.leaguesTtlMs = leaguesTtlMs
    this.leaguesCache = { items: [], fetchedAt: 0 }
    this.leaguesLoaded = false
    this.leaguesInFlight = null
    this.memoryCache = new Map()
    this.inFlight = new Map()
  }

  leaguesCachePath() {
    return this.cacheDir ? path.join(this.cacheDir, 'leagues.json') : ''
  }

  snapshotCachePath(league) {
    return this.cacheDir ? path.join(this.cacheDir, `valuable-bases-${safeFileSegment(league)}.json`) : ''
  }

  async ensureLeaguesLoaded() {
    if (this.leaguesLoaded) return
    this.leaguesLoaded = true
    const file = this.leaguesCachePath()
    if (!file) return
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (Array.isArray(parsed?.items)) {
        this.leaguesCache = {
          items: parsePoeNinjaLeagues(parsed.items),
          fetchedAt: Number(parsed.fetchedAt) || 0
        }
      }
    } catch {
      // 忽略缺失或损坏的缓存
    }
  }

  async persistLeagues() {
    const file = this.leaguesCachePath()
    if (!file) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, JSON.stringify(this.leaguesCache), 'utf8')
    } catch {
      // 写缓存失败不影响内存返回
    }
  }

  async listLeagues({ force = false, signal } = {}) {
    await this.ensureLeaguesLoaded()
    const fresh = !force
      && this.leaguesCache.items.length > 0
      && (this.now() - this.leaguesCache.fetchedAt < this.leaguesTtlMs)
    if (fresh) return [...this.leaguesCache.items]
    if (this.leaguesInFlight) return this.leaguesInFlight

    this.leaguesInFlight = (async () => {
      let lastError = null
      for (const url of LEAGUES_URLS) {
        try {
          const payload = await fetchJson(this.fetchImpl, url, signal)
          const parsed = parsePoeNinjaLeagues(payload)
          if (parsed.length > 0) {
            this.leaguesCache = { items: parsed, fetchedAt: this.now() }
            await this.persistLeagues()
            return [...parsed]
          }
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted) throw error
          lastError = error
        }
      }
      if (this.leaguesCache.items.length > 0) return [...this.leaguesCache.items]
      return [
        { id: 'Standard', name: 'Standard' },
        { id: 'Hardcore', name: 'Hardcore' }
      ]
    })().finally(() => {
      this.leaguesInFlight = null
    })

    return this.leaguesInFlight
  }

  async loadCachedSnapshot(league) {
    const key = String(league || '').trim()
    if (!key) return null
    if (this.memoryCache.has(key)) return this.memoryCache.get(key)
    const file = this.snapshotCachePath(key)
    if (!file) return null
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) {
        this.memoryCache.set(key, parsed)
        return parsed
      }
    } catch {
      // 忽略损坏缓存
    }
    return null
  }

  async saveCachedSnapshot(league, snapshot) {
    const key = String(league || '').trim()
    if (!key || !snapshot) return
    this.memoryCache.set(key, snapshot)
    const file = this.snapshotCachePath(key)
    if (!file) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, JSON.stringify(snapshot), 'utf8')
    } catch {
      // 落盘失败不影响返回
    }
  }

  async fetchSnapshot({ league = '', force = false, signal } = {}) {
    const requestedLeague = league ? sanitizeLeagueName(league) : ''
    let leagues = []
    try {
      leagues = await this.listLeagues({ force: false, signal })
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw error
      leagues = requestedLeague ? [{ id: requestedLeague, name: requestedLeague }] : [{ id: 'Standard', name: 'Standard' }]
    }

    const resolvedLeague = requestedLeague || pickDefaultInternationalLeague(leagues)
    const cached = await this.loadCachedSnapshot(resolvedLeague)
    const age = cached ? this.now() - Number(cached.fetchedAt || 0) : Infinity
    const canReuse = Boolean(cached) && (
      (!force && age < this.cacheTtlMs)
      || (force && age < this.forceCooldownMs)
    )
    if (canReuse) {
      return {
        ...cached,
        leagues,
        fromCache: true,
        stale: false,
        cooldownRemainingSec: force && age < this.forceCooldownMs
          ? Math.max(1, Math.ceil((this.forceCooldownMs - age) / 1000))
          : 0
      }
    }

    const flightKey = `${resolvedLeague}:${force ? 'force' : 'normal'}`
    if (this.inFlight.has(flightKey)) return this.inFlight.get(flightKey)

    const task = (async () => {
      const warnings = []
      const baseUrl = `https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=${encodeURIComponent(resolvedLeague)}&type=BaseType`
      const clusterUrl = `https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=${encodeURIComponent(resolvedLeague)}&type=ClusterJewel`
      const currencyUrl = `https://poe.ninja/poe1/api/economy/exchange/current/overview?league=${encodeURIComponent(resolvedLeague)}&type=Currency`

      const [baseResult, clusterResult, currencyResult] = await Promise.allSettled([
        fetchJson(this.fetchImpl, baseUrl, signal),
        fetchJson(this.fetchImpl, clusterUrl, signal),
        fetchJson(this.fetchImpl, currencyUrl, signal)
      ])

      for (const result of [baseResult, clusterResult, currencyResult]) {
        if (result.status === 'rejected' && (result.reason?.name === 'AbortError' || signal?.aborted)) {
          throw result.reason
        }
      }

      const baseItems = baseResult.status === 'fulfilled' && baseResult.value
        ? parseBaseTypeOverview(baseResult.value)
        : []
      if (baseResult.status === 'rejected') {
        warnings.push(`裸底材行情拉取失败：${baseResult.reason?.message || '网络异常'}`)
      }

      const clusterItems = clusterResult.status === 'fulfilled' && clusterResult.value
        ? parseClusterJewelOverview(clusterResult.value)
        : []
      if (clusterResult.status === 'rejected') {
        warnings.push(`星团珠宝行情拉取失败：${clusterResult.reason?.message || '网络异常'}`)
      }

      const currencyRates = currencyResult.status === 'fulfilled' && currencyResult.value
        ? extractCurrencyRates(currencyResult.value)
        : { chaosPerDivine: cached?.chaosPerDivine || 0, alterationChaos: cached?.currencyRates?.alterationChaos || 0, augmentationChaos: cached?.currencyRates?.augmentationChaos || 0 }
      if (currencyResult.status === 'rejected') {
        warnings.push(`D/C 汇率拉取失败：${currencyResult.reason?.message || '网络异常'}`)
      }

      const combined = [...baseItems, ...clusterItems]
      if (!combined.length) {
        if (cached) {
          return {
            ...cached,
            leagues,
            fromCache: true,
            stale: true,
            warnings: [...new Set([...(cached.warnings || []), 'poe.ninja 实时行情拉取失败，已优雅回退至本地缓存', ...warnings])]
          }
        }
        throw Object.assign(
          new Error(`无法从 poe.ninja 获取 ${resolvedLeague} 赛季底材行情，请检查网络或稍后重试`),
          { code: 'POE_NINJA_UNAVAILABLE' }
        )
      }

      // 优先使用 Currency 汇率，否则从高置信度条目反推 D/C 汇率
      let chaosPerDivine = currencyRates.chaosPerDivine
      if (!(chaosPerDivine > 0)) {
        const sample = combined.find((item) => item.chaosValue > 10 && item.divineValue > 0.1)
        if (sample) chaosPerDivine = Number((sample.chaosValue / sample.divineValue).toFixed(2))
      }

      const fetchedAt = this.now()
      const snapshot = {
        version: 1,
        provider: 'poe.ninja',
        league: resolvedLeague,
        fetchedAt,
        updatedAt: new Date(fetchedAt).toISOString(),
        chaosPerDivine: chaosPerDivine || 0,
        currencyRates: {
          chaosPerDivine: chaosPerDivine || 0,
          alterationChaos: currencyRates.alterationChaos || 0,
          augmentationChaos: currencyRates.augmentationChaos || 0
        },
        stats: {
          baseTypeCount: baseItems.length,
          clusterJewelCount: clusterItems.length,
          totalCount: combined.length
        },
        warnings,
        items: combined
      }
      await this.saveCachedSnapshot(resolvedLeague, snapshot)
      return {
        ...snapshot,
        leagues,
        fromCache: false,
        stale: false,
        cooldownRemainingSec: 0
      }
    })().finally(() => {
      this.inFlight.delete(flightKey)
    })

    this.inFlight.set(flightKey, task)
    return task
  }
}
