/**
 * Purpose: 异界天赋盘可计价变体大点实时行情服务（主进程只读聚合层）。
 * Inputs: 复用现有 cnPriceDbProvider（国服）与 poeNinjaPriceProvider（国际服），零新增外部爬虫。
 * Outputs: 优先零阻塞返回内存/本地磁盘缓存评估结果，缓存缺失或过期时在后台静默刷新并推送更新。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { evaluateVariantMarketPrices } from '../../../src/utils/atlasTree/variantPricing.js'
import { parsePoeNinjaLeagues, pickDefaultInternationalLeague } from '../faustus/internationalDcRate.js'

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000

async function findLatestCachedInternationalLeague(cacheDir) {
  if (!cacheDir) return ''
  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true })
    let latest = null
    for (const ent of entries) {
      if (!ent.isFile()) continue
      const match = /^prices-(.+)\.json$/i.exec(ent.name)
      if (!match) continue
      const fullPath = path.join(cacheDir, ent.name)
      const stat = await fs.stat(fullPath).catch(() => null)
      if (!stat) continue
      if (!latest || stat.mtimeMs > latest.mtimeMs) {
        latest = { filePath: fullPath, fallbackName: match[1], mtimeMs: stat.mtimeMs }
      }
    }
    if (!latest) return ''
    try {
      const parsed = JSON.parse(await fs.readFile(latest.filePath, 'utf8'))
      if (parsed?.league) return String(parsed.league).trim()
    } catch {
      // ignore corrupted cache metadata
    }
    return latest.fallbackName
  } catch {
    return ''
  }
}

export class AtlasTreeVariantMarketService {
  constructor({
    server = null,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    getLeague = () => '',
    fetchImpl = fetch,
    now = () => Date.now(),
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    onUpdated = null
  } = {}) {
    this.server = server
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.getLeague = typeof getLeague === 'function' ? getLeague : () => ''
    this.fetchImpl = fetchImpl
    this.now = now
    this.cacheTtlMs = cacheTtlMs
    this.onUpdated = typeof onUpdated === 'function' ? onUpdated : null
    this.resolvedIntlLeague = ''
    this.backgroundRefreshInFlight = null
  }

  serverId() {
    return this.server?.id === 'international' ? 'international' : 'cn'
  }

  setOnUpdated(callback) {
    this.onUpdated = typeof callback === 'function' ? callback : null
  }

  _activeProvider() {
    return this.serverId() === 'international'
      ? this.poeNinjaPriceProvider
      : this.cnPriceDbProvider
  }

  async _resolveLeagueFast(explicitLeague = '') {
    const provided = String(explicitLeague || '').trim()
    if (provided) return provided
    const configured = String(this.getLeague?.() || '').trim()
    if (configured) return configured
    if (this.serverId() === 'international') {
      if (this.resolvedIntlLeague) return this.resolvedIntlLeague
      const cachedLeague = await findLatestCachedInternationalLeague(this.poeNinjaPriceProvider?.cacheDir)
      if (cachedLeague) {
        this.resolvedIntlLeague = cachedLeague
        return cachedLeague
      }
    }
    return ''
  }

  async _resolveInternationalLeagueRemote() {
    const configured = String(this.getLeague?.() || '').trim()
    if (configured) return configured
    if (this.resolvedIntlLeague) return this.resolvedIntlLeague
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
          if (leagues.length) {
            const picked = pickDefaultInternationalLeague(leagues)
            if (picked) {
              this.resolvedIntlLeague = picked
              return picked
            }
          }
        }
      } catch {
        // 尝试下一个端点或降级 Standard
      } finally {
        clearTimeout(timer)
      }
    }
    return 'Standard'
  }

  async _loadCachedCatalog(provider, league) {
    if (!provider) return null
    const syncCatalog = provider.getCachedCatalogSync?.(league) || null
    if (syncCatalog) return syncCatalog
    if (typeof provider.loadCachedCatalog === 'function') {
      return (await provider.loadCachedCatalog(league)) || null
    }
    return null
  }

  _isStale(catalog) {
    if (!catalog) return true
    const fetchedAt = Number(catalog.fetchedAt || 0)
    if (!(fetchedAt > 0)) return true
    const age = this.now() - fetchedAt
    return age < 0 || age >= this.cacheTtlMs
  }

  _evaluate(catalog, { league = '', fromCache = true, refreshing = false } = {}) {
    const serverId = this.serverId()
    const providerName = catalog?.provider || (serverId === 'international' ? 'poe.ninja' : 'cn-price-db')
    return evaluateVariantMarketPrices(catalog, {
      serverId,
      league: league || catalog?.league || '',
      provider: providerName,
      fromCache,
      refreshing
    })
  }

  _triggerBackgroundRefresh({ league = '', force = false } = {}) {
    if (this.backgroundRefreshInFlight) return this.backgroundRefreshInFlight
    const provider = this._activeProvider()
    if (!provider || typeof provider.fetchLeaguePrices !== 'function') return null

    const task = (async () => {
      try {
        let targetLeague = String(league || '').trim()
        if (!targetLeague && this.serverId() === 'international') {
          targetLeague = await this._resolveInternationalLeagueRemote()
        }
        const refreshed = await provider.fetchLeaguePrices({
          league: targetLeague,
          force: Boolean(force)
        })
        const evaluated = this._evaluate(refreshed, {
          league: targetLeague || refreshed?.league || '',
          fromCache: Boolean(refreshed?.fromCache),
          refreshing: false
        })
        this.onUpdated?.(evaluated)
        return evaluated
      } catch {
        return null
      } finally {
        this.backgroundRefreshInFlight = null
      }
    })()

    this.backgroundRefreshInFlight = task
    return task
  }

  /**
   * 获取当前服可计价变体大点的实时行情。
   * - 默认 (`force: false`): 优先读取内存/本地磁盘缓存立即返回，绝不阻塞天赋盘打开；
   *   若缓存缺失或已过期，在后台静默刷新并通过 onUpdated 推送更新。
   * - 强制 (`force: true`): 主动刷新当前服价格库并返回最新结果，失败时静默回退缓存。
   */
  async getVariantMarketPrices({ league = '', force = false } = {}) {
    const provider = this._activeProvider()
    const serverId = this.serverId()
    const fastLeague = await this._resolveLeagueFast(league)

    if (!provider) {
      return this._evaluate(null, { league: fastLeague, fromCache: false, refreshing: false })
    }

    if (force) {
      let targetLeague = fastLeague
      if (!targetLeague && serverId === 'international') {
        targetLeague = await this._resolveInternationalLeagueRemote()
      }
      try {
        const fresh = await provider.fetchLeaguePrices({ league: targetLeague, force: true })
        const evaluated = this._evaluate(fresh, {
          league: targetLeague || fresh?.league || '',
          fromCache: Boolean(fresh?.fromCache),
          refreshing: false
        })
        this.onUpdated?.(evaluated)
        return evaluated
      } catch {
        const cachedFallback = await this._loadCachedCatalog(provider, targetLeague)
        return this._evaluate(cachedFallback, {
          league: targetLeague,
          fromCache: true,
          refreshing: false
        })
      }
    }

    const cached = (serverId === 'cn' || fastLeague)
      ? await this._loadCachedCatalog(provider, fastLeague)
      : null

    const stale = this._isStale(cached)
    if (stale) {
      void this._triggerBackgroundRefresh({ league: fastLeague, force: false })
    }

    return this._evaluate(cached, {
      league: fastLeague || cached?.league || '',
      fromCache: Boolean(cached),
      refreshing: stale
    })
  }
}
