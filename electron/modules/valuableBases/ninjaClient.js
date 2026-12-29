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
const REQUEST_TIMEOUT_MS = 15 * 1000
const OVERVIEW_TIMEOUT_MS = 30 * 1000
const OVERVIEW_RETRY_DELAY_MS = 600
const USER_AGENT = 'PoeHelper/2.4 (Valuable Bases)'

const LEAGUES_URLS = Object.freeze([
  'https://poe.ninja/poe1/api/economy/leagues',
  'https://poe.ninja/poe1/api/data/index-state',
  'https://www.pathofexile.com/api/leagues?type=main&realm=pc'
])

const FALLBACK_LEAGUES = Object.freeze([
  { id: 'Standard', name: 'Standard' },
  { id: 'Hardcore', name: 'Hardcore' }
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

function isCallerAborted(error, signal) {
  return Boolean(signal?.aborted || (signal && error?.name === 'AbortError' && error?.code !== 'TIMEOUT'))
}

function isRetryableNetworkError(error) {
  if (!error) return false
  if (error.code === 'TIMEOUT') return true
  const status = Number(error.status)
  if (Number.isFinite(status)) return status >= 500 || status === 429
  return true
}

function waitMs(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('已取消操作', 'AbortError'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason || new DOMException('已取消操作', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

async function fetchJson(fetchImpl, url, signal, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted) {
    throw signal.reason || new DOMException('已取消操作', 'AbortError')
  }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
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
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status })
    }
    return await response.json()
  } catch (error) {
    if (timedOut && !signal?.aborted) {
      throw Object.assign(new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`), {
        name: 'TimeoutError',
        code: 'TIMEOUT'
      })
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
  }
}

async function fetchJsonWithRetry(fetchImpl, url, signal, { timeoutMs = OVERVIEW_TIMEOUT_MS, retries = 1, retryDelayMs = OVERVIEW_RETRY_DELAY_MS } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetchJson(fetchImpl, url, signal, { timeoutMs })
    } catch (error) {
      if (isCallerAborted(error, signal)) throw error
      lastError = error
      if (attempt < retries && isRetryableNetworkError(error)) {
        await waitMs(retryDelayMs, signal)
        continue
      }
      throw error
    }
  }
  throw lastError
}

function normalizeLeagueList(payload, url = '') {
  const parsed = parsePoeNinjaLeagues(payload)
  if (!parsed.length) return []
  // 官方 pathofexile.com 列表包含大量 SSF/Ruthless 变体，poe.ninja 仅提供非 SSF/非无情经济区
  if (String(url).includes('pathofexile.com')) {
    const filtered = parsed.filter((entry) => !/\b(?:SSF|Solo Self-Found|Ruthless)\b/i.test(entry.id))
    return filtered.length ? filtered : parsed
  }
  return parsed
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
    leaguesTtlMs = LEAGUES_TTL_MS,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    overviewTimeoutMs = OVERVIEW_TIMEOUT_MS,
    overviewRetries = 1,
    retryDelayMs = OVERVIEW_RETRY_DELAY_MS
  } = {}) {
    this.cacheDir = String(cacheDir || '')
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.forceCooldownMs = forceCooldownMs
    this.leaguesTtlMs = leaguesTtlMs
    this.requestTimeoutMs = requestTimeoutMs
    this.overviewTimeoutMs = overviewTimeoutMs
    this.overviewRetries = overviewRetries
    this.retryDelayMs = retryDelayMs
    this.leaguesCache = { items: [], fetchedAt: 0 }
    this.leaguesLoaded = false
    this.leaguesLoadPromise = null
    this.leaguesInFlight = null
    this.lastLeaguesMeta = { fromFallback: false, error: '' }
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
    if (this.leaguesLoadPromise) return this.leaguesLoadPromise
    const file = this.leaguesCachePath()
    if (!file) {
      this.leaguesLoaded = true
      return
    }
    this.leaguesLoadPromise = (async () => {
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
      } finally {
        this.leaguesLoaded = true
        this.leaguesLoadPromise = null
      }
    })()
    return this.leaguesLoadPromise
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

  async listLeaguesDetailed({ force = false, signal } = {}) {
    await this.ensureLeaguesLoaded()
    const leaguesAge = this.now() - this.leaguesCache.fetchedAt
    const fresh = !force
      && this.leaguesCache.items.length > 0
      && leaguesAge >= 0
      && leaguesAge < this.leaguesTtlMs
    if (fresh) {
      this.lastLeaguesMeta = { fromFallback: false, error: '' }
      return {
        items: [...this.leaguesCache.items],
        fromFallback: false,
        error: ''
      }
    }
    if (this.leaguesInFlight) return this.leaguesInFlight

    this.leaguesInFlight = (async () => {
      let lastError = null
      for (const url of LEAGUES_URLS) {
        try {
          const payload = await fetchJson(this.fetchImpl, url, signal, { timeoutMs: this.requestTimeoutMs })
          const parsed = normalizeLeagueList(payload, url)
          if (parsed.length > 0) {
            this.leaguesCache = { items: parsed, fetchedAt: this.now() }
            this.lastLeaguesMeta = { fromFallback: false, error: '' }
            await this.persistLeagues()
            return {
              items: [...parsed],
              fromFallback: false,
              error: ''
            }
          }
        } catch (error) {
          if (isCallerAborted(error, signal)) throw error
          lastError = error
        }
      }
      const errorMessage = String(lastError?.message || '赛季列表接口无响应')
      if (this.leaguesCache.items.length > 0) {
        this.lastLeaguesMeta = { fromFallback: false, error: errorMessage }
        return {
          items: [...this.leaguesCache.items],
          fromFallback: false,
          error: errorMessage
        }
      }
      this.lastLeaguesMeta = { fromFallback: true, error: errorMessage }
      return {
        items: FALLBACK_LEAGUES.map((entry) => ({ ...entry })),
        fromFallback: true,
        error: errorMessage
      }
    })().finally(() => {
      this.leaguesInFlight = null
    })

    return this.leaguesInFlight
  }

  async listLeagues({ force = false, signal } = {}) {
    const result = await this.listLeaguesDetailed({ force, signal })
    return result.items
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

  async loadLatestCachedSnapshot() {
    let best = null
    let bestTs = -1
    for (const snapshot of this.memoryCache.values()) {
      if (snapshot && snapshot.version === 1 && Array.isArray(snapshot.items) && snapshot.items.length) {
        const ts = Number(snapshot.fetchedAt) || 0
        if (ts >= bestTs) {
          bestTs = ts
          best = snapshot
        }
      }
    }
    if (best) return best
    if (!this.cacheDir) return null
    try {
      const entries = await fs.readdir(this.cacheDir)
      const candidates = entries.filter((name) => /^valuable-bases-.+\.json$/i.test(name))
      for (const name of candidates) {
        try {
          const parsed = JSON.parse(await fs.readFile(path.join(this.cacheDir, name), 'utf8'))
          if (parsed && parsed.version === 1 && Array.isArray(parsed.items) && parsed.items.length) {
            const ts = Number(parsed.fetchedAt) || 0
            if (ts >= bestTs) {
              bestTs = ts
              best = parsed
            }
          }
        } catch {
          // 忽略单个损坏缓存文件
        }
      }
      if (best?.league) {
        this.memoryCache.set(String(best.league).trim(), best)
      }
    } catch {
      // 缓存目录不存在或不可读时静默忽略
    }
    return best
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
    let leaguesMeta = { items: [], fromFallback: false, error: '' }
    try {
      leaguesMeta = await this.listLeaguesDetailed({
        force: Boolean(force || this.lastLeaguesMeta.fromFallback),
        signal
      })
    } catch (error) {
      if (isCallerAborted(error, signal)) throw error
      leaguesMeta = {
        items: requestedLeague ? [{ id: requestedLeague, name: requestedLeague }] : FALLBACK_LEAGUES.map((e) => ({ ...e })),
        fromFallback: !requestedLeague,
        error: String(error?.message || '赛季列表获取失败')
      }
    }
    const leagues = leaguesMeta.items

    const resolvedLeague = requestedLeague || pickDefaultInternationalLeague(leagues)
    const cached = await this.loadCachedSnapshot(resolvedLeague)
    const age = cached ? this.now() - Number(cached.fetchedAt || 0) : Infinity
    const canReuse = Boolean(cached) && age >= 0 && (
      (!force && age < this.cacheTtlMs)
      || (force && age < this.forceCooldownMs)
    )
    if (canReuse) {
      return {
        ...cached,
        leagues,
        leaguesFallback: Boolean(leaguesMeta.fromFallback),
        fromCache: true,
        stale: false,
        refreshFailed: false,
        refreshError: '',
        cooldownRemainingSec: force && age >= 0 && age < this.forceCooldownMs
          ? Math.max(1, Math.ceil((this.forceCooldownMs - age) / 1000))
          : 0
      }
    }

    const flightKey = `${resolvedLeague}:${force ? 'force' : 'normal'}`
    if (this.inFlight.has(flightKey)) return this.inFlight.get(flightKey)

    const task = (async () => {
      const warnings = []
      if (leaguesMeta.fromFallback) {
        warnings.push(`未能拉取 poe.ninja 活跃赛季列表（${leaguesMeta.error || '网络异常'}），临时回退至 ${resolvedLeague}`)
      }
      const baseUrl = `https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=${encodeURIComponent(resolvedLeague)}&type=BaseType`
      const clusterUrl = `https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=${encodeURIComponent(resolvedLeague)}&type=ClusterJewel`
      const currencyUrl = `https://poe.ninja/poe1/api/economy/exchange/current/overview?league=${encodeURIComponent(resolvedLeague)}&type=Currency`

      const [baseResult, clusterResult, currencyResult] = await Promise.allSettled([
        fetchJsonWithRetry(this.fetchImpl, baseUrl, signal, {
          timeoutMs: this.overviewTimeoutMs,
          retries: this.overviewRetries,
          retryDelayMs: this.retryDelayMs
        }),
        fetchJsonWithRetry(this.fetchImpl, clusterUrl, signal, {
          timeoutMs: this.overviewTimeoutMs,
          retries: this.overviewRetries,
          retryDelayMs: this.retryDelayMs
        }),
        fetchJsonWithRetry(this.fetchImpl, currencyUrl, signal, {
          timeoutMs: this.requestTimeoutMs,
          retries: this.overviewRetries,
          retryDelayMs: this.retryDelayMs
        })
      ])

      for (const result of [baseResult, clusterResult, currencyResult]) {
        if (result.status === 'rejected' && isCallerAborted(result.reason, signal)) {
          throw result.reason
        }
      }

      const baseFailed = baseResult.status === 'rejected'
      const baseItems = baseResult.status === 'fulfilled' && baseResult.value
        ? parseBaseTypeOverview(baseResult.value)
        : []
      if (baseFailed) {
        warnings.push(`裸底材行情拉取失败：${baseResult.reason?.message || '网络异常'}`)
      }

      const clusterFailed = clusterResult.status === 'rejected'
      const clusterItems = clusterResult.status === 'fulfilled' && clusterResult.value
        ? parseClusterJewelOverview(clusterResult.value)
        : []
      if (clusterFailed) {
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
          const reason = warnings[0] || 'poe.ninja 实时行情拉取失败'
          return {
            ...cached,
            leagues,
            leaguesFallback: Boolean(leaguesMeta.fromFallback),
            fromCache: true,
            stale: true,
            refreshFailed: true,
            refreshError: reason,
            cooldownRemainingSec: 0,
            warnings: [...new Set([...(cached.warnings || []), 'poe.ninja 实时行情拉取失败，已优雅回退至本地缓存', ...warnings])]
          }
        }
        const detail = warnings.length ? `（${warnings.join('；')}）` : ''
        throw Object.assign(
          new Error(`无法从 poe.ninja 获取 ${resolvedLeague} 赛季底材行情${detail}，请检查网络或代理设置后重试`),
          {
            code: 'POE_NINJA_UNAVAILABLE',
            details: { league: resolvedLeague, warnings, leaguesFallback: Boolean(leaguesMeta.fromFallback) }
          }
        )
      }

      // 若裸底材主数据拉取失败而仅拉到星团，避免用残缺数据覆盖已有完整缓存
      const isDegradedBaseMissing = baseFailed && baseItems.length === 0
      if (isDegradedBaseMissing && cached && Number(cached.stats?.baseTypeCount) > 0) {
        const reason = warnings[0] || '裸底材实时拉取超时或异常'
        return {
          ...cached,
          leagues,
          leaguesFallback: Boolean(leaguesMeta.fromFallback),
          fromCache: true,
          stale: true,
          refreshFailed: true,
          refreshError: reason,
          cooldownRemainingSec: 0,
          warnings: [...new Set([...(cached.warnings || []), '裸底材实时拉取超时或异常，已保留上次完整缓存', ...warnings])]
        }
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
      // 仅在主裸底材数据正常获取时才落盘/写入长效缓存，避免残缺快照锁死 15 分钟
      if (!isDegradedBaseMissing) {
        await this.saveCachedSnapshot(resolvedLeague, snapshot)
      }
      return {
        ...snapshot,
        leagues,
        leaguesFallback: Boolean(leaguesMeta.fromFallback),
        partial: isDegradedBaseMissing || clusterFailed,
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
