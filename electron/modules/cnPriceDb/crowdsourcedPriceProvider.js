import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { FEEDBACK_CONFIG, feedbackBaseUrl } from '../feedback/config.js'

const CACHE_TTL_MS = 15 * 60 * 1000
const FORCE_COOLDOWN_MS = 30 * 1000
const REQUEST_TIMEOUT_MS = 12 * 1000
const LOCAL_OVERLAY_TTL_MS = 30 * 60 * 1000
const USER_AGENT = 'PoeHelper/2.6 (Crowdsourced Market Prices)'
const CROWDSOURCED_PATH = '/resources/market-prices/v1/crowdsourced.json'

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function finiteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function normalizeLeagueLookupKey(league) {
  return String(league || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/赛季$/u, '')
}

function findLeagueBucket(leaguesMap, targetLeague) {
  if (!targetLeague || !leaguesMap || typeof leaguesMap !== 'object') return null
  if (leaguesMap[targetLeague] && typeof leaguesMap[targetLeague] === 'object') {
    return leaguesMap[targetLeague]
  }
  const normalizedTarget = normalizeLeagueLookupKey(targetLeague)
  if (!normalizedTarget) return null
  for (const [key, bucket] of Object.entries(leaguesMap)) {
    if (!bucket || typeof bucket !== 'object') continue
    if (normalizeLeagueLookupKey(key) === normalizedTarget) return bucket
  }
  return null
}

function parseTimestampMs(iso) {
  if (!iso) return 0
  const parsed = Date.parse(String(iso))
  return Number.isFinite(parsed) ? parsed : 0
}

export function crowdsourcedSnapshotUrl(config = FEEDBACK_CONFIG, realm = '') {
  const base = `${feedbackBaseUrl(config)}${CROWDSOURCED_PATH}`
  const safeRealm = realm === 'cn' || realm === 'international' ? realm : ''
  return safeRealm ? `${base}?realm=${safeRealm}` : base
}

export function normalizeCrowdsourcedEntry(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null
  const itemKey = String(raw.itemKey || fallbackKey || '').trim()
  const chaosValue = positiveFinite(raw.chaosValue ?? raw.chaos)
  if (!itemKey || !chaosValue) return null
  const variant = raw.variant != null && String(raw.variant).trim()
    ? String(raw.variant).trim()
    : null
  const ilvlMin = finiteNumber(raw.ilvlMin, null)
  return {
    itemKey,
    kind: String(raw.kind || '').trim(),
    category: String(raw.category || '').trim(),
    nameZh: String(raw.nameZh || '').trim(),
    nameEn: String(raw.nameEn || '').trim(),
    chaosValue: Number(chaosValue.toFixed(4)),
    divineValue: positiveFinite(raw.divineValue ?? raw.divine),
    sellerCount: finiteNumber(raw.sellerCount, null),
    reporterCount: finiteNumber(raw.reporterCount, null),
    confidence: String(raw.confidence || 'crowdsourced').trim() || 'crowdsourced',
    updatedAt: String(raw.updatedAt || '').trim(),
    ...(variant !== null ? { variant } : {}),
    ...(ilvlMin !== null ? { ilvlMin } : {})
  }
}

export function normalizeCrowdsourcedMap(rawMap) {
  const out = {}
  if (!rawMap || typeof rawMap !== 'object') return out
  for (const [key, raw] of Object.entries(rawMap)) {
    const normalized = normalizeCrowdsourcedEntry(raw, key)
    if (normalized) {
      out[normalized.itemKey] = normalized
    }
  }
  return out
}

export function extractCrowdsourcedLeagueBucket(snapshot, { realm = 'cn', league = '' } = {}) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.schemaVersion !== 1) {
    return {
      generatedAt: '',
      updatedAt: '',
      chaosPerDivine: null,
      itemsByKey: {}
    }
  }
  const safeRealm = realm === 'international' ? 'international' : 'cn'
  const leaguesMap = snapshot.realms?.[safeRealm]?.leagues
  const bucket = findLeagueBucket(leaguesMap, league)
  if (!bucket || typeof bucket !== 'object') {
    return {
      generatedAt: String(snapshot.generatedAt || ''),
      updatedAt: '',
      chaosPerDivine: null,
      itemsByKey: {}
    }
  }
  return {
    generatedAt: String(snapshot.generatedAt || ''),
    updatedAt: String(bucket.updatedAt || snapshot.generatedAt || ''),
    chaosPerDivine: positiveFinite(bucket.chaosPerDivine),
    itemsByKey: normalizeCrowdsourcedMap(bucket.itemsByKey)
  }
}

export function mergeCrowdsourcedMaps(primaryMap = {}, secondaryMap = {}) {
  const merged = { ...normalizeCrowdsourcedMap(primaryMap) }
  const secondary = normalizeCrowdsourcedMap(secondaryMap)
  for (const [key, entry] of Object.entries(secondary)) {
    const existing = merged[key]
    if (!existing) {
      merged[key] = entry
      continue
    }
    const existingTs = parseTimestampMs(existing.updatedAt)
    const incomingTs = parseTimestampMs(entry.updatedAt)
    if (incomingTs > existingTs) {
      merged[key] = entry
    }
  }
  return merged
}

function inferCatalogRealm(catalog) {
  const provider = String(catalog?.provider || '').trim().toLowerCase()
  if (provider === 'cn-price-db') return 'cn'
  if (provider === 'poe.ninja') return 'international'
  return ''
}

/**
 * 0ms 同步合成读取器：将 crowdsourcedPriceProvider 的本服缓存（含 30m localOverlay）
 * 合并挂载到 catalog.crowdsourcedByKey。严格按区服隔离，绝不跨服混用。
 */
export function attachCrowdsourcedToCatalog(catalog, crowdsourcedProvider, league = '') {
  if (!crowdsourcedProvider || typeof crowdsourcedProvider.getCachedLeagueItemsSync !== 'function') {
    return catalog || null
  }
  const providerRealm = crowdsourcedProvider.realm === 'international' ? 'international' : 'cn'
  const catalogRealm = inferCatalogRealm(catalog)
  if (catalogRealm && catalogRealm !== providerRealm) {
    return catalog
  }

  const targetLeague = String(league || catalog?.league || '').trim()
  if (!targetLeague) {
    return catalog || null
  }

  const crowdSync = crowdsourcedProvider.getCachedLeagueItemsSync(targetLeague)
  const incomingMap = crowdSync?.itemsByKey && typeof crowdSync.itemsByKey === 'object'
    ? crowdSync.itemsByKey
    : {}
  const mergedCrowd = mergeCrowdsourcedMaps(catalog?.crowdsourcedByKey || {}, incomingMap)
  const hasAnyCrowd = Object.keys(mergedCrowd).length > 0

  if (!catalog) {
    if (!hasAnyCrowd) return null
    return {
      league: targetLeague,
      provider: providerRealm === 'international' ? 'poe.ninja' : 'cn-price-db',
      chaosPerDivine: positiveFinite(crowdSync?.chaosPerDivine) || 0,
      updatedAt: String(crowdSync?.updatedAt || crowdSync?.generatedAt || ''),
      indexes: {},
      crowdsourcedByKey: mergedCrowd
    }
  }

  return {
    ...catalog,
    chaosPerDivine: positiveFinite(catalog.chaosPerDivine) || positiveFinite(crowdSync?.chaosPerDivine) || 0,
    crowdsourcedByKey: mergedCrowd
  }
}

export class CrowdsourcedPriceProvider {
  constructor({
    realm = 'cn',
    config = FEEDBACK_CONFIG,
    cacheDir = '',
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    cacheTtlMs = CACHE_TTL_MS,
    forceCooldownMs = FORCE_COOLDOWN_MS,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    localOverlayTtlMs = LOCAL_OVERLAY_TTL_MS
  } = {}) {
    this.realm = realm === 'international' ? 'international' : 'cn'
    this.config = config
    this.cacheDir = String(cacheDir || '')
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.forceCooldownMs = forceCooldownMs
    this.requestTimeoutMs = requestTimeoutMs
    this.localOverlayTtlMs = localOverlayTtlMs

    this.cachedEnvelope = null
    this.diskLoaded = false
    this.diskLoadPromise = null
    this.inFlight = null
    this.localOverlayByLeague = new Map()
  }

  cacheFilePath() {
    if (!this.cacheDir) return ''
    const urlHash = createHash('sha256')
      .update(crowdsourcedSnapshotUrl(this.config, this.realm))
      .digest('hex')
      .slice(0, 16)
    return path.join(this.cacheDir, `crowdsourced-v1-${this.realm}-${urlHash}.json`)
  }

  async ensureDiskLoaded() {
    if (this.diskLoaded) return this.cachedEnvelope
    if (this.diskLoadPromise) return this.diskLoadPromise
    const file = this.cacheFilePath()
    if (!file) {
      this.diskLoaded = true
      return null
    }
    this.diskLoadPromise = (async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
        if (parsed?.version === 1 && parsed?.snapshot?.schemaVersion === 1) {
          this.cachedEnvelope = {
            version: 1,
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
    this.cachedEnvelope = envelope?.snapshot ? envelope : null
    const file = this.cacheFilePath()
    if (!file || !envelope?.snapshot) return
    const tempPath = `${file}.tmp-${process.pid}-${randomUUID()}`
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(tempPath, JSON.stringify(envelope), 'utf8')
      await fs.rename(tempPath, file)
    } catch {
      await fs.rm(tempPath, { force: true }).catch(() => {})
    }
  }

  mergeLocalObservation(league, rawEntry) {
    const leagueKey = normalizeLeagueLookupKey(league)
    const normalized = normalizeCrowdsourcedEntry(rawEntry)
    if (!leagueKey || !normalized) return false
    let bucket = this.localOverlayByLeague.get(leagueKey)
    if (!bucket) {
      bucket = new Map()
      this.localOverlayByLeague.set(leagueKey, bucket)
    }
    bucket.set(normalized.itemKey, {
      entry: {
        ...normalized,
        updatedAt: normalized.updatedAt || new Date(this.now()).toISOString()
      },
      recordedAtMs: this.now()
    })
    return true
  }

  _collectFreshLocalOverlay(league) {
    const leagueKey = normalizeLeagueLookupKey(league)
    if (!leagueKey) return {}
    const bucket = this.localOverlayByLeague.get(leagueKey)
    if (!bucket || bucket.size === 0) return {}
    const nowMs = this.now()
    const out = {}
    for (const [itemKey, record] of bucket.entries()) {
      const age = nowMs - Number(record.recordedAtMs || 0)
      if (age >= 0 && age < this.localOverlayTtlMs) {
        out[itemKey] = record.entry
      } else {
        bucket.delete(itemKey)
      }
    }
    return out
  }

  getCachedLeagueItemsSync(league = '') {
    const extracted = extractCrowdsourcedLeagueBucket(this.cachedEnvelope?.snapshot, {
      realm: this.realm,
      league
    })
    const localOverlay = this._collectFreshLocalOverlay(league)
    const itemsByKey = mergeCrowdsourcedMaps(extracted.itemsByKey, localOverlay)
    return {
      available: Boolean(this.cachedEnvelope?.snapshot) || Object.keys(localOverlay).length > 0,
      generatedAt: extracted.generatedAt,
      updatedAt: extracted.updatedAt,
      chaosPerDivine: extracted.chaosPerDivine,
      itemsByKey
    }
  }

  async fetchSnapshot({ force = false, signal } = {}) {
    await this.ensureDiskLoaded()
    const existing = this.cachedEnvelope
    const age = existing ? this.now() - Number(existing.fetchedAt || 0) : Infinity
    const canReuse = Boolean(existing?.snapshot)
      && age >= 0
      && ((!force && age < this.cacheTtlMs) || (force && age < this.forceCooldownMs))
    if (canReuse) {
      return {
        snapshot: existing.snapshot,
        etag: existing.etag,
        fetchedAt: existing.fetchedAt,
        fromCache: true,
        notModified: false,
        stale: false
      }
    }

    if (this.inFlight) return this.inFlight

    const run = (async () => {
      const url = crowdsourcedSnapshotUrl(this.config, this.realm)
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
            version: 1,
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
            stale: false
          }
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }

        const payload = await response.json()
        if (!payload || typeof payload !== 'object' || payload.schemaVersion !== 1) {
          throw new Error('众包价格快照格式无效')
        }

        const nextEtag = String(response.headers?.get?.('etag') || '')
        const fetchedAt = this.now()
        await this.persistEnvelope({
          version: 1,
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
          stale: false
        }
      } catch (error) {
        if (signal?.aborted || (error?.name === 'AbortError' && signal?.aborted)) {
          throw signal.reason || new DOMException('已取消', 'AbortError')
        }
        if (existing?.snapshot) {
          return {
            snapshot: existing.snapshot,
            etag: existing.etag,
            fetchedAt: existing.fetchedAt,
            fromCache: true,
            notModified: false,
            stale: true
          }
        }
        return {
          snapshot: null,
          etag: '',
          fetchedAt: 0,
          fromCache: true,
          notModified: false,
          stale: true
        }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
      }
    })().finally(() => {
      if (this.inFlight === run) this.inFlight = null
    })

    this.inFlight = run
    return run
  }

  async fetchLeagueItems({ league = '', force = false, signal } = {}) {
    const res = await this.fetchSnapshot({ force, signal })
    const extracted = extractCrowdsourcedLeagueBucket(res.snapshot, {
      realm: this.realm,
      league
    })
    const localOverlay = this._collectFreshLocalOverlay(league)
    const itemsByKey = mergeCrowdsourcedMaps(extracted.itemsByKey, localOverlay)
    return {
      available: Boolean(res.snapshot) || Object.keys(localOverlay).length > 0,
      fromCache: Boolean(res.fromCache),
      notModified: Boolean(res.notModified),
      stale: Boolean(res.stale),
      generatedAt: extracted.generatedAt,
      updatedAt: extracted.updatedAt,
      chaosPerDivine: extracted.chaosPerDivine,
      itemsByKey
    }
  }
}
