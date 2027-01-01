import { EventEmitter } from 'node:events'
import path from 'node:path'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { buildBaseItemKey, parseBaseItemKey, slugifyBaseTypeEn } from '../../../shared/stashValuation.js'
import { extractCrowdsourcedLeagueBucket, mergeCrowdsourcedMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'
import { pickDefaultInternationalLeague } from '../faustus/internationalDcRate.js'
import { ValuableBasesNinjaClient } from './ninjaClient.js'
import {
  CATEGORY_LABELS,
  INFLUENCE_LABELS,
  getValuableBaseMapper,
  getValuableBaseMapperAsync,
  mapValuableBaseEntry,
  resolveBaseIconFromMapper
} from './baseMapper.js'
import {
  ALT_COMBO_CATEGORIES,
  BUILTIN_ALT_PRESETS,
  CustomAltPresetRepository
} from './altPresets.js'
import {
  estimateAlterationCost,
  listNaturalAltModifiersForBase,
  loadCraftingDatasetAsync,
  loadCraftingDatasetSync,
  preloadAltCostEstimatorAssetsAsync,
  searchAltCraftableBases
} from './altCostEstimator.js'
import { ValuableBasesMarketPricer } from './marketPricing.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { DEFAULT_BROWSER_NOT_FOUND_MESSAGE, openExternalUrl } from '../window/externalLinks.js'
import { isAllowedOfficialTradeUrl } from '../window/tradeBrowserWindow.js'

export function buildNinjaBaseIconMap(snapshot) {
  const byEn = new Map()
  const items = Array.isArray(snapshot?.items) ? snapshot.items : []
  // 优先选择无势力普通底材条目，确保图案与普通可改造底材一致
  for (const preferPlain of [true, false]) {
    for (const item of items) {
      const icon = String(item?.icon || '').trim()
      const baseEn = String(item?.baseTypeEn || '').trim().toLowerCase()
      if (!icon || !baseEn || byEn.has(baseEn)) continue
      const isPlain = !Array.isArray(item?.influences) || item.influences.length === 0
      if (preferPlain && !isPlain) continue
      byEn.set(baseEn, icon)
    }
  }
  return byEn
}

const DEFAULT_FALLBACK_CURRENCY_PRICES = Object.freeze({
  alterationChaos: 0.1,
  augmentationChaos: 0.02,
  chaosPerDivine: 150
})

const mapperSlugIndexCache = new WeakMap()

function getMapperBaseBySlug(mapper) {
  if (!mapper || typeof mapper !== 'object') return new Map()
  if (mapperSlugIndexCache.has(mapper)) return mapperSlugIndexCache.get(mapper)
  const bySlug = new Map()
  if (mapper.baseByEn instanceof Map) {
    for (const entry of mapper.baseByEn.values()) {
      const slug = slugifyBaseTypeEn(entry?.en || '')
      if (slug && !bySlug.has(slug)) {
        bySlug.set(slug, entry)
      }
    }
  }
  mapperSlugIndexCache.set(mapper, bySlug)
  return bySlug
}

function pickFirstActiveCnChallengeLeague(candidates = []) {
  for (const raw of candidates) {
    const name = String(typeof raw === 'object' ? (raw?.id || raw?.name || '') : (raw || '')).trim()
    if (!name) continue
    if (isChallengeCurrencyIsolatedLeague(name)) continue
    return name
  }
  return ''
}

function pickActiveCnChallengeLeagueFromCrowdsourcedSnapshot(snapshot) {
  const leaguesMap = snapshot?.realms?.cn?.leagues
  if (!leaguesMap || typeof leaguesMap !== 'object') return ''
  const candidates = []
  for (const [leagueName, bucket] of Object.entries(leaguesMap)) {
    const clean = String(leagueName || '').trim()
    if (!clean || isChallengeCurrencyIsolatedLeague(clean)) continue
    if (!bucket || typeof bucket !== 'object') continue
    const itemCount = bucket.itemsByKey && typeof bucket.itemsByKey === 'object'
      ? Object.keys(bucket.itemsByKey).length
      : 0
    const ts = Date.parse(String(bucket.updatedAt || snapshot?.generatedAt || '')) || 0
    candidates.push({ leagueName: clean, itemCount, ts })
  }
  if (!candidates.length) return ''
  candidates.sort((a, b) => (b.itemCount > 0) - (a.itemCount > 0) || b.ts - a.ts || b.itemCount - a.itemCount)
  return candidates[0].leagueName
}

function buildCnOnlyBaseEntry(itemKey, crowd, { mapper, ninjaIconByEn, cnChaosPerDivine = 0 } = {}) {
  const parsed = parseBaseItemKey(itemKey)
  if (!parsed) return null
  const bySlug = getMapperBaseBySlug(mapper)
  const enLookupKey = String(crowd?.nameEn || '').trim().toLowerCase()
  const cnLookupKey = String(crowd?.nameZh || '').trim().toLowerCase()
  const baseLookup = (enLookupKey && mapper?.baseByEn?.get(enLookupKey))
    || (cnLookupKey && mapper?.baseByCn?.get(cnLookupKey))
    || bySlug.get(parsed.slug)
    || null

  const baseTypeEn = String(baseLookup?.en || crowd?.nameEn || '').trim()
  const baseTypeCn = String(baseLookup?.cn || crowd?.nameZh || '').trim()
  if (!baseTypeEn && !baseTypeCn) return null

  const canonicalEn = baseTypeEn || baseTypeCn
  const canonicalCn = baseTypeCn || baseTypeEn
  const localIcon = resolveBaseIconFromMapper(mapper, {
    baseId: baseLookup?.baseId || '',
    baseNameCn: canonicalCn,
    baseNameEn: canonicalEn
  })
  const marketIcon = baseTypeEn ? (ninjaIconByEn?.get(baseTypeEn.toLowerCase()) || '') : ''
  const variant = parsed.influences
    .map((inf) => INFLUENCE_LABELS[inf]?.en || inf)
    .join('/')

  const mapped = mapValuableBaseEntry({
    id: `cn-only:${itemKey}`,
    kind: 'baseType',
    nameEn: canonicalEn,
    baseTypeEn: canonicalEn,
    itemType: baseLookup?.itemClass || '',
    itemLevel: parsed.minIlvl,
    variant,
    influences: parsed.influences,
    chaosValue: 0,
    divineValue: null,
    change7d: null,
    listingCount: 0,
    count: 0,
    lowConfidence: false,
    icon: localIcon || marketIcon || '',
    detailsId: itemKey,
    passiveCount: null,
    enchantOptionId: null,
    enchantTextEn: '',
    tradeInfo: [],
    source: 'cn-price-db:base-only'
  }, { mapper, chaosPerDivine: 0 })

  const finalCn = baseLookup?.cn || canonicalCn
  const finalEn = baseLookup?.en || canonicalEn
  const searchText = [
    finalCn,
    finalEn,
    ...(mapped.influenceBadges || []).flatMap((inf) => [inf.cn, inf.en])
  ].filter(Boolean).join(' ').toLowerCase()

  return {
    ...mapped,
    baseTypeCn: finalCn,
    baseTypeEn: finalEn,
    displayNameCn: finalCn,
    displayNameEn: finalEn,
    chaosValue: 0,
    divineValue: null,
    change7d: null,
    listingCount: 0,
    lowConfidence: false,
    hasNinjaReference: false,
    cnOnly: true,
    itemKey,
    searchText,
    crowdsourcedQuote: {
      itemKey: crowd.itemKey,
      chaosValue: crowd.chaosValue,
      divineValue: crowd.divineValue ?? (cnChaosPerDivine > 0 ? Number((crowd.chaosValue / cnChaosPerDivine).toFixed(2)) : null),
      sellerCount: crowd.sellerCount ?? null,
      reporterCount: crowd.reporterCount ?? null,
      confidence: crowd.confidence || 'crowdsourced',
      updatedAt: crowd.updatedAt || ''
    }
  }
}

export class ValuableBasesService extends EventEmitter {
  constructor({
    server = getServer('cn'),
    cacheDir = '',
    customPresetsFile = '',
    tradeClient = null,
    auth = null,
    priceCheckService = null,
    getLeague = null,
    craftingService = null,
    cnPriceDbProvider = null,
    crowdsourcedPriceProvider = null,
    backfillReporter = null,
    shell = null,
    openTradeWindow = null,
    fetchImpl = fetch,
    now = () => Date.now()
  } = {}) {
    super()
    this.server = getServer(server?.id || 'cn')
    this.auth = auth
    this.priceCheckService = priceCheckService
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.craftingService = craftingService
    this.cnPriceDbProvider = cnPriceDbProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.backfillReporter = backfillReporter
    this.shell = shell
    this.openTradeWindow = typeof openTradeWindow === 'function' ? openTradeWindow : null
    this.now = now

    this.ninjaClient = new ValuableBasesNinjaClient({
      cacheDir: cacheDir || '',
      fetchImpl,
      now
    })
    this.customPresets = new CustomAltPresetRepository(customPresetsFile)
    this.pricer = tradeClient
      ? new ValuableBasesMarketPricer({
          client: tradeClient,
          server: this.server,
          getAuthStatus: (realm) => this.resolveEffectiveAuthStatus({ realm }),
          getLeague: (realm) => this.resolveLeague('', realm),
          getCatalog: () => this.priceCheckService?.catalog || null
        })
      : null
    this.lastNinjaSnapshot = null
  }

  setBackfillReporter(reporter) {
    this.backfillReporter = reporter || null
  }

  _resolveDefaultCnChallengeLeagueSync({ cnSnapshot = null, crowdSnapshot = null } = {}) {
    if (this.server.id !== 'cn') return ''
    const fromProviderSeason = pickFirstActiveCnChallengeLeague([
      this.cnPriceDbProvider?.season?.leagueId,
      cnSnapshot?.season?.leagueId
    ])
    if (fromProviderSeason) return fromProviderSeason

    const fromCnSnapshotLeagues = pickFirstActiveCnChallengeLeague(
      this.cnPriceDbProvider?.listSnapshotLeagues?.() || []
    )
    if (fromCnSnapshotLeagues) return fromCnSnapshotLeagues

    if (cnSnapshot && typeof cnSnapshot === 'object') {
      const snapLeagues = [
        ...Object.keys(cnSnapshot.crowdsourcedByKeyByLeague || {}),
        ...Object.keys(cnSnapshot.itemsByLeague || {})
      ]
      const picked = pickFirstActiveCnChallengeLeague(snapLeagues)
      if (picked) return picked
    }

    const fromCrowdArg = pickActiveCnChallengeLeagueFromCrowdsourcedSnapshot(crowdSnapshot)
    if (fromCrowdArg) return fromCrowdArg

    const fromCrowdCached = pickActiveCnChallengeLeagueFromCrowdsourcedSnapshot(
      this.crowdsourcedPriceProvider?.cachedEnvelope?.snapshot
    )
    if (fromCrowdCached) return fromCrowdCached

    return ''
  }

  async _loadCrowdsourcedBaseData({ league = '', force = false } = {}) {
    const explicitOrConfigured = this.resolveLeague(league, this.server.id)
    let activeLeague = explicitOrConfigured
    let cnSnapshot = null
    let cnCatalog = null
    let crowdSnapshot = null
    let crowdFetched = null

    if (this.server.id !== 'cn') {
      if (!activeLeague) {
        return { activeLeague: '', itemsByKey: {}, cnChaosPerDivine: 0, cnUpdatedAt: '' }
      }
      let fromProvider = {}
      if (this.crowdsourcedPriceProvider) {
        try {
          const fetched = typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function'
            ? await this.crowdsourcedPriceProvider.fetchLeagueItems({ league: activeLeague, force: Boolean(force) })
            : this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(activeLeague)
          if (fetched?.itemsByKey && typeof fetched.itemsByKey === 'object') {
            fromProvider = fetched.itemsByKey
          }
        } catch {
          fromProvider = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(activeLeague)?.itemsByKey || {}
        }
      }
      return { activeLeague, itemsByKey: mergeCrowdsourcedMaps({}, fromProvider), cnChaosPerDivine: 0, cnUpdatedAt: '' }
    }

    // 国服未手选赛季时，先尝试同步识别国服当前活动挑战赛季（严禁串用永久区/独狼/专家/无情）
    if (!activeLeague) {
      activeLeague = this._resolveDefaultCnChallengeLeagueSync()
    }

    // 并发准备国服价格库快照与众包快照，避免冷启动未选赛季时两者都为空
    const cnTask = (async () => {
      if (!this.cnPriceDbProvider) return
      if (activeLeague && isChallengeCurrencyIsolatedLeague(activeLeague)) return
      try {
        if (activeLeague) {
          cnCatalog = this.cnPriceDbProvider.getCachedCatalogSync?.(activeLeague) || null
          if (!cnCatalog && typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
            cnCatalog = await this.cnPriceDbProvider.loadCachedCatalog(activeLeague)
          }
          if ((!cnCatalog || force) && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
            cnCatalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league: activeLeague, force: Boolean(force) })
          }
        } else {
          if (typeof this.cnPriceDbProvider.ensureDiskLoaded === 'function') {
            await this.cnPriceDbProvider.ensureDiskLoaded()
          }
          const diskLeague = this._resolveDefaultCnChallengeLeagueSync()
          if (diskLeague) {
            cnCatalog = this.cnPriceDbProvider.getCachedCatalogSync?.(diskLeague) || null
          }
          if ((!cnCatalog || force) && typeof this.cnPriceDbProvider.fetchSnapshot === 'function') {
            const res = await this.cnPriceDbProvider.fetchSnapshot({ league: diskLeague || '', force: Boolean(force) })
            cnSnapshot = res?.snapshot || null
          } else if (!cnCatalog && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
            cnCatalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league: diskLeague || '', force: Boolean(force) })
          }
        }
      } catch {
        // 忽略国服价格库拉取异常，继续尝试众包源
      }
    })()

    const crowdTask = (async () => {
      if (!this.crowdsourcedPriceProvider) return
      try {
        if (activeLeague && typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function') {
          crowdFetched = await this.crowdsourcedPriceProvider.fetchLeagueItems({ league: activeLeague, force: Boolean(force) })
        } else if (typeof this.crowdsourcedPriceProvider.fetchSnapshot === 'function') {
          const res = await this.crowdsourcedPriceProvider.fetchSnapshot({ force: Boolean(force) })
          crowdSnapshot = res?.snapshot || null
        } else if (activeLeague && typeof this.crowdsourcedPriceProvider.getCachedLeagueItemsSync === 'function') {
          crowdFetched = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync(activeLeague)
        }
      } catch {
        // 忽略众包拉取异常，后续尝试读取缓存
      }
    })()

    await Promise.all([cnTask, crowdTask])

    if (!activeLeague) {
      activeLeague = this._resolveDefaultCnChallengeLeagueSync({ cnSnapshot, crowdSnapshot })
    }
    if (!activeLeague) {
      return { activeLeague: '', itemsByKey: {}, cnChaosPerDivine: 0, cnUpdatedAt: '' }
    }

    const isolatedLeague = isChallengeCurrencyIsolatedLeague(activeLeague)
    if (!isolatedLeague && !cnCatalog && this.cnPriceDbProvider) {
      cnCatalog = this.cnPriceDbProvider.getCachedCatalogSync?.(activeLeague) || null
      if (!cnCatalog && typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
        cnCatalog = await this.cnPriceDbProvider.loadCachedCatalog(activeLeague).catch(() => null)
      }
      if (!cnCatalog && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
        cnCatalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league: activeLeague, force: Boolean(force) }).catch(() => null)
      }
    }

    if (!crowdFetched && !crowdSnapshot && this.crowdsourcedPriceProvider && typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function') {
      crowdFetched = await this.crowdsourcedPriceProvider.fetchLeagueItems({
        league: activeLeague,
        force: Boolean(force)
      }).catch(() => null)
    }

    const fromCnSnapshot = cnCatalog?.crowdsourcedByKey || {}
    let fromProvider = {}
    let crowdChaosPerDivine = 0
    let crowdUpdatedAt = ''

    if (crowdFetched?.itemsByKey && typeof crowdFetched.itemsByKey === 'object') {
      fromProvider = crowdFetched.itemsByKey
      crowdChaosPerDivine = Number(crowdFetched.chaosPerDivine) || 0
      crowdUpdatedAt = String(crowdFetched.updatedAt || crowdFetched.generatedAt || '')
    } else if (this.crowdsourcedPriceProvider) {
      if (typeof this.crowdsourcedPriceProvider.getCachedLeagueItemsSync === 'function') {
        const cachedCrowd = this.crowdsourcedPriceProvider.getCachedLeagueItemsSync(activeLeague)
        if (cachedCrowd?.itemsByKey && typeof cachedCrowd.itemsByKey === 'object') {
          fromProvider = cachedCrowd.itemsByKey
          crowdChaosPerDivine = Number(cachedCrowd.chaosPerDivine) || 0
          crowdUpdatedAt = String(cachedCrowd.updatedAt || cachedCrowd.generatedAt || '')
        }
      }
      if (!Object.keys(fromProvider).length && crowdSnapshot) {
        const extracted = extractCrowdsourcedLeagueBucket(crowdSnapshot, {
          realm: 'cn',
          league: activeLeague
        })
        fromProvider = extracted.itemsByKey || {}
        crowdChaosPerDivine = Number(extracted.chaosPerDivine) || 0
        crowdUpdatedAt = String(extracted.updatedAt || extracted.generatedAt || '')
      }
    }

    const cnCatalogRate = !isolatedLeague && Number(cnCatalog?.chaosPerDivine) > 0
      ? Number(cnCatalog.chaosPerDivine)
      : 0
    const cnChaosPerDivine = !isolatedLeague
      ? (cnCatalogRate || crowdChaosPerDivine || 0)
      : 0
    const cnUpdatedAt = crowdUpdatedAt || String(cnCatalog?.updatedAt || '')

    return {
      activeLeague,
      itemsByKey: mergeCrowdsourcedMaps(fromCnSnapshot, fromProvider),
      cnChaosPerDivine,
      cnUpdatedAt
    }
  }

  async _loadCrowdsourcedBaseMap({ league = '', force = false } = {}) {
    const data = await this._loadCrowdsourcedBaseData({ league, force })
    return data.itemsByKey
  }

  resolveLeague(explicitLeague = '', realm = this.server.id) {
    const targetServerId = String(realm || this.server.id || 'cn').trim() || this.server.id
    if (targetServerId !== this.server.id) return ''

    const explicit = String(explicitLeague || '').trim()
    if (explicit) return explicit

    if (this.getLeague) {
      const injected = String(this.getLeague(targetServerId) || '').trim()
      if (injected) return injected
    } else {
      const pcServerId = typeof this.priceCheckService?.serverMode === 'function'
        ? this.priceCheckService.serverMode()
        : (this.priceCheckService?.client?.server?.id || '')
      if (!pcServerId || pcServerId === targetServerId) {
        const pcLeague = String(this.priceCheckService?.getStatus?.()?.league || '').trim()
        if (pcLeague) return pcLeague
      }
    }

    const authServerId = this.auth?.server?.id || ''
    if (!authServerId || authServerId === targetServerId) {
      const authLeague = String(this.auth?.getStatus?.()?.league || '').trim()
      if (authLeague) return authLeague
    }
    return ''
  }

  resolveEffectiveAuthStatus({ league = '', realm = this.server.id } = {}) {
    const targetServerId = String(realm || this.server.id || 'cn').trim() || this.server.id
    if (targetServerId !== this.server.id) {
      return { authenticated: false, league: '', accountName: '' }
    }
    const authServerId = this.auth?.server?.id || ''
    const rawAuth = (!authServerId || authServerId === targetServerId)
      ? (this.auth?.getStatus?.() || {})
      : {}
    return {
      authenticated: Boolean(rawAuth.authenticated),
      league: this.resolveLeague(league, targetServerId),
      accountName: String(rawAuth.accountName || '')
    }
  }

  onProgress(listener) {
    this.on('progress', listener)
    return () => this.off('progress', listener)
  }

  getDataset() {
    try {
      const loaded = this.craftingService?.repository?.getDataset?.()
      if (loaded?.bases?.length) return loaded
    } catch {
      // 未初始化时回退同步加载离线快照
    }
    return loadCraftingDatasetSync(this.server.id)
  }

  async getDatasetAsync() {
    try {
      const loaded = this.craftingService?.repository?.getDataset?.()
      if (loaded?.bases?.length) return loaded
    } catch {
      // 未初始化时回退工作线程异步加载离线快照，避免主线程同步阻塞
    }
    return await loadCraftingDatasetAsync(this.server.id)
  }

  async resolveCurrencyPricesWithMeta({ force = false, league: explicitLeague = '' } = {}) {
    let chaosPerDivine = 0
    let alterationChaos = 0
    let augmentationChaos = 0
    let source = 'fallback'

    let isolatedLeague = false
    const priceMeta = {
      provider: this.server.id === 'cn' ? 'cn-price-db' : 'poe.ninja',
      league: '',
      updatedAt: '',
      fromCache: true,
      notModified: false,
      snapshotUnchanged: false,
      currencyIsStale: false,
      stale: false,
      partial: false,
      refreshFailed: false,
      refreshError: '',
      cooldownRemainingSec: 0,
      snapshotAvailable: true,
      isolated: false,
      warnings: []
    }

    // 1. 国服优先读取共享国服价格库（CnPriceDbProvider），再按赛季隔离规则决定是否回退 craftingService
    if (this.server.id === 'cn') {
      let league = this.resolveLeague(explicitLeague, 'cn')
      if (!league) {
        if (typeof this.cnPriceDbProvider?.ensureDiskLoaded === 'function') {
          await this.cnPriceDbProvider.ensureDiskLoaded().catch(() => {})
        }
        league = this._resolveDefaultCnChallengeLeagueSync()
      }
      priceMeta.league = league
      isolatedLeague = isChallengeCurrencyIsolatedLeague(league)
      priceMeta.isolated = isolatedLeague

      if (!isolatedLeague && this.cnPriceDbProvider) {
        try {
          let catalog = null
          if (force && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
            catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league, force: true })
          } else {
            catalog = this.cnPriceDbProvider.getCachedCatalogSync?.(league) || null
            if (!catalog && typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
              catalog = await this.cnPriceDbProvider.loadCachedCatalog(league)
            }
            if (!catalog && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
              catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league, force: false })
            }
          }
          if (!league) {
            const inferredLeague = this._resolveDefaultCnChallengeLeagueSync()
            if (inferredLeague) {
              league = inferredLeague
              priceMeta.league = inferredLeague
            }
          }
          if (catalog) {
            priceMeta.updatedAt = String(catalog.updatedAt || '')
            priceMeta.fromCache = catalog.fromCache !== undefined ? Boolean(catalog.fromCache) : !force
            priceMeta.notModified = Boolean(catalog.notModified)
            priceMeta.snapshotUnchanged = Boolean(catalog.snapshotUnchanged)
            priceMeta.currencyIsStale = Boolean(catalog.currencyIsStale)
            priceMeta.stale = Boolean(catalog.stale)
            priceMeta.refreshFailed = Boolean(catalog.refreshFailed)
            priceMeta.refreshError = String(catalog.refreshError || '')
            priceMeta.cooldownRemainingSec = Number(catalog.cooldownRemainingSec) || 0
            priceMeta.snapshotAvailable = catalog.snapshotAvailable !== false
            priceMeta.warnings = Array.isArray(catalog.warnings) ? [...catalog.warnings] : []
          }
          if (catalog?.isolatedLeague) {
            isolatedLeague = true
            priceMeta.isolated = true
          } else {
            const exact = catalog?.indexes?.exactByName || {}
            const readExact = (...keys) => {
              for (const k of keys) {
                const val = Number(exact[k]?.chaosValue)
                if (Number.isFinite(val) && val > 0) return val
              }
              return 0
            }
            const div = Number(catalog?.chaosPerDivine) > 0 ? Number(catalog.chaosPerDivine) : readExact('神圣石', 'divine orb')
            const alt = readExact('改造石', 'orb of alteration')
            const aug = readExact('增幅石', 'orb of augmentation')
            if (div > 0) chaosPerDivine = div
            if (alt > 0) alterationChaos = alt
            if (aug > 0) augmentationChaos = aug
            if (alt > 0 || div > 0) source = 'cn-price-db'
          }
        } catch (error) {
          if (force) {
            priceMeta.refreshFailed = true
            priceMeta.refreshError = String(error?.message || '网络异常')
            priceMeta.stale = true
            priceMeta.fromCache = true
          }
          // 忽略国服价格库读取失败，回退 craftingService / poe.ninja / 默认值
        }
      } else if (!isolatedLeague && force && !this.cnPriceDbProvider) {
        priceMeta.refreshFailed = true
        priceMeta.refreshError = '国服共享价格库未就绪'
        priceMeta.stale = true
      }

      if (!(alterationChaos > 0 && chaosPerDivine > 0) && this.craftingService?.prices) {
        try {
          await this.craftingService.initializePrices()
          const snapshot = this.craftingService.prices.getSnapshot?.({ league })
          const overrides = snapshot?.overrides || this.craftingService.prices.overrides || {}
          const records = isolatedLeague || snapshot?.isolated ? [] : (snapshot?.records || [])
          const findChaos = (id) => {
            const ov = Number(overrides?.[id])
            if (Number.isFinite(ov) && ov > 0) return ov
            if (isolatedLeague || snapshot?.isolated) return 0
            const rec = records.find((r) => r.resourceId === id && r.valid && Number(r.chaosValue) > 0)
            return rec ? Number(rec.chaosValue) : 0
          }
          const div = findChaos('currency:divine')
          const alt = findChaos('currency:alteration')
          const aug = findChaos('currency:augmentation')
          if (!(chaosPerDivine > 0) && div > 0) chaosPerDivine = div
          if (!(alterationChaos > 0) && alt > 0) alterationChaos = alt
          if (!(augmentationChaos > 0) && aug > 0) augmentationChaos = aug
          if ((alt > 0 || div > 0) && source === 'fallback') {
            source = isolatedLeague ? 'crafting-override' : 'cn-currency'
          }
        } catch {
          // 忽略通货读取失败，继续尝试本服 D:C 采样 / 默认值
        }
      }

      if (!(chaosPerDivine > 0) && this.priceCheckService?.currentDcRate) {
        try {
          const dcInfo = this.priceCheckService.currentDcRate(league)
          const dcValue = Number(dcInfo?.value)
          const dcSource = String(dcInfo?.source || '')
          const allowedForLeague = !isolatedLeague || dcSource === 'trade-sample' || dcSource === 'manual'
          if (allowedForLeague && Number.isFinite(dcValue) && dcValue > 0) {
            chaosPerDivine = dcValue
            if (source === 'fallback') {
              source = dcSource || 'trade-sample'
            }
          }
        } catch {
          // 忽略本服 D:C 读取失败
        }
      }
    }

    // 2. 仅国际服（且非隔离赛季）补充 poe.ninja Currency 汇率，防止国服或隔离赛季串入国际服挑战汇率
    if (this.server.id === 'international' && !isolatedLeague) {
      if (force) {
        try {
          const targetLeague = String(explicitLeague || this.lastNinjaSnapshot?.league || '').trim()
          const snapshot = await this.ninjaClient.fetchSnapshot({ league: targetLeague, force: true })
          this.lastNinjaSnapshot = snapshot
          priceMeta.league = String(snapshot.league || targetLeague)
          priceMeta.updatedAt = String(snapshot.updatedAt || '')
          priceMeta.fromCache = Boolean(snapshot.fromCache)
          priceMeta.stale = Boolean(snapshot.stale)
          priceMeta.partial = Boolean(snapshot.partial)
          priceMeta.refreshFailed = Boolean(snapshot.refreshFailed)
          priceMeta.refreshError = String(snapshot.refreshError || '')
          priceMeta.cooldownRemainingSec = Number(snapshot.cooldownRemainingSec) || 0
          priceMeta.warnings = Array.isArray(snapshot.warnings) ? [...snapshot.warnings] : []
        } catch (error) {
          priceMeta.refreshFailed = true
          priceMeta.refreshError = String(error?.message || '网络异常')
          priceMeta.stale = true
          priceMeta.fromCache = true
        }
      } else if (this.lastNinjaSnapshot) {
        priceMeta.league = String(this.lastNinjaSnapshot.league || '')
        priceMeta.updatedAt = String(this.lastNinjaSnapshot.updatedAt || '')
        priceMeta.fromCache = Boolean(this.lastNinjaSnapshot.fromCache)
        priceMeta.stale = Boolean(this.lastNinjaSnapshot.stale)
      }
    }

    const ninjaRates = this.server.id === 'international' && !isolatedLeague
      ? this.lastNinjaSnapshot?.currencyRates
      : null
    if (ninjaRates) {
      if (!(chaosPerDivine > 0) && ninjaRates.chaosPerDivine > 0) {
        chaosPerDivine = ninjaRates.chaosPerDivine
        if (source === 'fallback') source = 'poe.ninja'
      }
      if (!(alterationChaos > 0) && ninjaRates.alterationChaos > 0) {
        alterationChaos = ninjaRates.alterationChaos
        if (source === 'fallback') source = 'poe.ninja'
      }
      if (!(augmentationChaos > 0) && ninjaRates.augmentationChaos > 0) {
        augmentationChaos = ninjaRates.augmentationChaos
        if (source === 'fallback') source = 'poe.ninja'
      }
    }

    return {
      currencyPrices: {
        chaosPerDivine: chaosPerDivine > 0 ? chaosPerDivine : DEFAULT_FALLBACK_CURRENCY_PRICES.chaosPerDivine,
        alterationChaos: alterationChaos > 0 ? alterationChaos : DEFAULT_FALLBACK_CURRENCY_PRICES.alterationChaos,
        augmentationChaos: augmentationChaos > 0 ? augmentationChaos : DEFAULT_FALLBACK_CURRENCY_PRICES.augmentationChaos,
        source
      },
      priceMeta
    }
  }

  async resolveCurrencyPrices(options = {}) {
    const { currencyPrices } = await this.resolveCurrencyPricesWithMeta(options)
    return currencyPrices
  }

  async getState(realm = this.server.id) {
    const auth = this.resolveEffectiveAuthStatus({ realm })
    const leaguesMeta = await this.ninjaClient.listLeaguesDetailed().catch((error) => ({
      items: [{ id: 'Standard', name: 'Standard' }],
      fromFallback: true,
      error: String(error?.message || '赛季列表获取失败')
    }))
    const leagues = leaguesMeta.items
    return {
      serverId: this.server.id,
      serverLabel: this.server.label,
      serverOrigin: this.server.origin,
      auth: {
        authenticated: Boolean(auth.authenticated),
        league: String(auth.league || ''),
        accountName: String(auth.accountName || '')
      },
      ninjaLeagues: leagues,
      defaultNinjaLeague: pickDefaultInternationalLeague(leagues),
      leaguesFallback: Boolean(leaguesMeta.fromFallback),
      leaguesError: String(leaguesMeta.error || ''),
      categories: CATEGORY_LABELS,
      influences: INFLUENCE_LABELS,
      altComboCategories: ALT_COMBO_CATEGORIES
    }
  }

  async fetchBaseMarket({ league = '', force = false } = {}) {
    const [snapshot, crowdsourcedData, mapper] = await Promise.all([
      this.ninjaClient.fetchSnapshot({ league, force }),
      this._loadCrowdsourcedBaseData({ force }).catch(() => ({
        activeLeague: '',
        itemsByKey: {},
        cnChaosPerDivine: 0,
        cnUpdatedAt: ''
      })),
      getValuableBaseMapperAsync()
    ])
    const crowdsourcedMap = crowdsourcedData.itemsByKey || {}
    this.lastNinjaSnapshot = snapshot
    const existingBaseKeys = new Set()
    const mappedItems = (snapshot.items || []).map((item) => {
      const mapped = mapValuableBaseEntry(item, { mapper, chaosPerDivine: snapshot.chaosPerDivine })
      if (mapped.kind !== 'baseType') {
        return {
          ...mapped,
          hasNinjaReference: true
        }
      }
      const itemKey = buildBaseItemKey({
        baseTypeEn: mapped.baseTypeEn,
        minIlvl: mapped.itemLevel,
        influences: mapped.influences
      })
      if (itemKey) existingBaseKeys.add(itemKey)
      const crowd = itemKey ? crowdsourcedMap[itemKey] : null
      return {
        ...mapped,
        hasNinjaReference: true,
        itemKey,
        ...(crowd && crowd.chaosValue > 0
          ? {
              crowdsourcedQuote: {
                itemKey: crowd.itemKey,
                chaosValue: crowd.chaosValue,
                divineValue: crowd.divineValue ?? null,
                sellerCount: crowd.sellerCount ?? null,
                reporterCount: crowd.reporterCount ?? null,
                confidence: crowd.confidence || 'crowdsourced',
                updatedAt: crowd.updatedAt || ''
              }
            }
          : {})
      }
    })

    if (this.server.id === 'cn' && crowdsourcedMap && typeof crowdsourcedMap === 'object') {
      const ninjaIconByEn = buildNinjaBaseIconMap(snapshot)
      for (const [key, crowd] of Object.entries(crowdsourcedMap)) {
        if (!key.startsWith('base:') || existingBaseKeys.has(key)) continue
        if (!(Number(crowd?.chaosValue) > 0)) continue
        const cnOnlyRow = buildCnOnlyBaseEntry(key, crowd, {
          mapper,
          ninjaIconByEn,
          cnChaosPerDivine: crowdsourcedData.cnChaosPerDivine || 0
        })
        if (!cnOnlyRow) continue
        existingBaseKeys.add(key)
        mappedItems.push(cnOnlyRow)
      }
    }

    const cnCrowdsourcedCount = this.server.id === 'cn'
      ? mappedItems.filter((row) => Number(row?.crowdsourcedQuote?.chaosValue) > 0).length
      : 0

    return {
      league: snapshot.league,
      leagues: snapshot.leagues || [],
      leaguesFallback: Boolean(snapshot.leaguesFallback),
      partial: Boolean(snapshot.partial),
      updatedAt: snapshot.updatedAt,
      fetchedAt: snapshot.fetchedAt,
      fromCache: Boolean(snapshot.fromCache),
      stale: Boolean(snapshot.stale),
      refreshFailed: Boolean(snapshot.refreshFailed),
      refreshError: String(snapshot.refreshError || ''),
      cooldownRemainingSec: Number(snapshot.cooldownRemainingSec) || 0,
      chaosPerDivine: snapshot.chaosPerDivine || 0,
      currencyRates: snapshot.currencyRates || {},
      cnLeague: this.server.id === 'cn' ? String(crowdsourcedData.activeLeague || '') : '',
      cnChaosPerDivine: this.server.id === 'cn' ? (Number(crowdsourcedData.cnChaosPerDivine) || 0) : 0,
      cnUpdatedAt: this.server.id === 'cn' ? String(crowdsourcedData.cnUpdatedAt || '') : '',
      cnCrowdsourcedCount,
      stats: snapshot.stats || {},
      warnings: snapshot.warnings || [],
      items: mappedItems
    }
  }

  async listAltCombos({ force = false, league = '' } = {}) {
    const [dataset, mapper, { currencyPrices, priceMeta }, customList, ninjaSnapshot] = await Promise.all([
      this.getDatasetAsync(),
      getValuableBaseMapperAsync(),
      this.resolveCurrencyPricesWithMeta({
        force: Boolean(force),
        league
      }),
      this.customPresets.list(),
      this.lastNinjaSnapshot
        ? Promise.resolve(this.lastNinjaSnapshot)
        : this.ninjaClient.loadLatestCachedSnapshot().catch(() => null),
      preloadAltCostEstimatorAssetsAsync({
        serverId: this.server.id,
        includeEnFallback: true,
        includeCnFallback: this.server.id === 'international'
      })
    ])
    const allPresets = [...customList, ...BUILTIN_ALT_PRESETS]
    const ninjaIconByEn = buildNinjaBaseIconMap(ninjaSnapshot)

    const items = []
    for (let idx = 0; idx < allPresets.length; idx += 1) {
      if (idx > 0 && idx % 2 === 0) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      const preset = allPresets[idx]
      const evaluated = estimateAlterationCost({
        dataset,
        baseId: preset.baseId,
        baseNameCn: preset.baseNameCn,
        baseNameEn: preset.baseNameEn,
        minItemLevel: preset.minItemLevel,
        targets: preset.targets,
        currencyPrices
      })
      const baseId = evaluated.base?.id || preset.baseId || ''
      const localIcon = resolveBaseIconFromMapper(mapper, {
        baseId,
        baseNameCn: preset.baseNameCn,
        baseNameEn: preset.baseNameEn
      })
      const baseEnKey = String(
        preset.baseNameEn
        || mapper.baseById?.get(baseId)?.en
        || mapper.baseByCn?.get(String(preset.baseNameCn || '').trim().toLowerCase())?.en
        || ''
      ).trim().toLowerCase()
      const marketIcon = baseEnKey ? (ninjaIconByEn.get(baseEnKey) || '') : ''
      const icon = localIcon || marketIcon || ''
      const fallbackIcon = localIcon && marketIcon && localIcon !== marketIcon ? marketIcon : ''
      items.push({
        ...preset,
        valid: evaluated.valid,
        errors: evaluated.errors || [],
        itemClass: evaluated.base?.itemClass || '',
        icon,
        fallbackIcon,
        poolStats: evaluated.poolStats || null,
        resolvedTargets: evaluated.resolvedTargets || [],
        estimate: evaluated.estimate || null
      })
    }

    return {
      serverId: this.server.id,
      currencyPrices,
      priceMeta,
      categories: ALT_COMBO_CATEGORIES,
      items
    }
  }

  async saveCustomAltCombo(input) {
    const [dataset, mapper, currencyPrices] = await Promise.all([
      this.getDatasetAsync(),
      getValuableBaseMapperAsync(),
      this.resolveCurrencyPrices(),
      preloadAltCostEstimatorAssetsAsync({
        serverId: this.server.id,
        includeEnFallback: true,
        includeCnFallback: this.server.id === 'international'
      })
    ])
    const evaluated = estimateAlterationCost({
      dataset,
      baseId: input?.baseId,
      baseNameCn: input?.baseNameCn,
      baseNameEn: input?.baseNameEn,
      minItemLevel: input?.minItemLevel,
      targets: input?.targets,
      currencyPrices
    })
    if (!evaluated.valid) {
      throw new Error(evaluated.errors.join('；') || '所选底材与词缀组合不合法')
    }
    const baseInfo = mapper.baseById.get(evaluated.base.id)
    const enrichedTargets = (input.targets || []).map((target, idx) => {
      const resolved = evaluated.resolvedTargets[idx]
      return {
        ...target,
        groupId: resolved?.groupId || target.groupId,
        affixType: resolved?.affixType || target.affixType,
        cnEffectKey: resolved?.cnEffectKey || target.cnEffectKey || resolved?.effectKey,
        enEffectKey: resolved?.enEffectKey || target.enEffectKey || resolved?.effectKey,
        labelCn: resolved?.labelCn || resolved?.bestTierTextCn || target.labelCn || resolved?.cnEffectKey || target.groupId,
        labelEn: target.labelEn || resolved?.enEffectKey || resolved?.effectKey || target.groupId
      }
    })
    const saved = await this.customPresets.save({
      ...input,
      baseId: evaluated.base.id,
      baseNameCn: baseInfo?.cn || input.baseNameCn || evaluated.base.name,
      baseNameEn: baseInfo?.en || input.baseNameEn || evaluated.base.name,
      targets: enrichedTargets
    })
    return {
      saved,
      list: await this.listAltCombos()
    }
  }

  async deleteCustomAltCombo(id) {
    const deleted = await this.customPresets.remove(id)
    return {
      deleted,
      list: await this.listAltCombos()
    }
  }

  searchCraftableBases(input = {}) {
    return { items: searchAltCraftableBases(this.getDataset(), input) }
  }

  async searchCraftableBasesAsync(input = {}) {
    const [dataset] = await Promise.all([
      this.getDatasetAsync(),
      preloadAltCostEstimatorAssetsAsync({
        serverId: this.server.id,
        includeEnFallback: true,
        includeCnFallback: false
      })
    ])
    return { items: searchAltCraftableBases(dataset, input) }
  }

  listBaseAltModifiers(input = {}) {
    return listNaturalAltModifiersForBase(this.getDataset(), input)
  }

  async listBaseAltModifiersAsync(input = {}) {
    const [dataset] = await Promise.all([
      this.getDatasetAsync(),
      preloadAltCostEstimatorAssetsAsync({
        serverId: this.server.id,
        includeEnFallback: true,
        includeCnFallback: this.server.id === 'international'
      })
    ])
    return listNaturalAltModifiersForBase(dataset, input)
  }

  async previewAltEstimate(input = {}) {
    const [dataset, currencyPrices] = await Promise.all([
      this.getDatasetAsync(),
      this.resolveCurrencyPrices(),
      preloadAltCostEstimatorAssetsAsync({
        serverId: this.server.id,
        includeEnFallback: true,
        includeCnFallback: this.server.id === 'international'
      })
    ])
    return estimateAlterationCost({
      dataset,
      ...input,
      currencyPrices
    })
  }

  async checkBaseMarketPrice({ entry, league = '' } = {}) {
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const currencyPrices = await this.resolveCurrencyPrices()
    const result = await this.pricer.checkBaseEntry({
      entry,
      league,
      chaosPerDivine: currencyPrices.chaosPerDivine
    })

    if (entry && entry.kind !== 'clusterJewel' && result?.medianChaos > 0 && result?.sampleCount > 0) {
      const itemKey = String(entry.itemKey || '').trim() || buildBaseItemKey({
        baseTypeEn: entry.baseTypeEn,
        minIlvl: entry.itemLevel,
        influences: entry.influences
      })
      const targetLeague = this.resolveLeague(league, this.server.id)
      const observedAt = result.checkedAt || new Date(this.now()).toISOString()
      if (itemKey && targetLeague && this.crowdsourcedPriceProvider?.mergeLocalObservation) {
        this.crowdsourcedPriceProvider.mergeLocalObservation(targetLeague, {
          itemKey,
          kind: 'base',
          category: 'base',
          nameZh: entry.baseTypeCn || '',
          nameEn: entry.baseTypeEn || '',
          chaosValue: result.medianChaos,
          divineValue: result.medianDivine ?? null,
          sellerCount: result.sampleCount,
          reporterCount: 1,
          confidence: result.sampleCount >= 3 ? 'local_verified' : 'low',
          updatedAt: observedAt
        })
      }
      const parsedBase = parseBaseItemKey(itemKey)
      if (
        itemKey
        && targetLeague
        && result.sampleCount >= 3
        && parsedBase
        && parsedBase.influences.length <= 1
        && this.backfillReporter?.reportBackfillObservation
      ) {
        const samplePricesChaos = (result.listings || [])
          .map((l) => Number(l?.chaosEquiv))
          .filter((v) => Number.isFinite(v) && v > 0)
          .sort((a, b) => a - b)
        void this.backfillReporter.reportBackfillObservation({
          league: targetLeague,
          itemKey,
          priceChaos: result.medianChaos,
          priceDivine: result.medianDivine ?? null,
          chaosPerDivine: currencyPrices.chaosPerDivine > 0 ? currencyPrices.chaosPerDivine : null,
          sellerCount: result.sampleCount,
          listingCount: result.totalListings || result.sampleCount,
          samplePricesChaos: samplePricesChaos.length ? samplePricesChaos : null,
          currency: result.dominantCurrency || 'chaos',
          fetchedAt: observedAt
        })
      }
    }

    return result
  }

  async checkAltComboMarketPrice({ comboId, rarityMode = 'magic', league = '' } = {}) {
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const listData = await this.listAltCombos()
    const target = listData.items.find((item) => item.id === comboId)
    if (!target || !target.valid) throw new Error('未找到对应的有效改造组合')
    return await this.pricer.checkAltCombo({
      combo: target,
      resolvedTargets: target.resolvedTargets,
      itemClass: target.itemClass,
      rarityMode,
      league,
      chaosPerDivine: listData.currencyPrices.chaosPerDivine
    })
  }

  async batchCheckAltCombos({ comboIds = [], rarityMode = 'magic', league = '' } = {}) {
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const listData = await this.listAltCombos()
    const idSet = new Set(Array.isArray(comboIds) ? comboIds : [])
    const targets = listData.items
      .filter((item) => item.valid && (!idSet.size || idSet.has(item.id)))
      .map((item) => ({
        combo: item,
        resolvedTargets: item.resolvedTargets,
        itemClass: item.itemClass
      }))

    return await this.pricer.runBatchAltChecks({
      items: targets,
      rarityMode,
      league,
      chaosPerDivine: listData.currencyPrices.chaosPerDivine,
      onProgress: (progress) => this.emit('progress', progress)
    })
  }

  cancelBatchCheck() {
    return { cancelled: Boolean(this.pricer?.cancelBatch?.()) }
  }

  async openTradeUrl(url) {
    const raw = String(url || '').trim()
    if (!isAllowedOfficialTradeUrl(raw)) {
      throw new Error('仅允许打开官方市集链接')
    }
    if (this.openTradeWindow) {
      return await this.openTradeWindow(raw)
    }
    await openExternalUrl(
      (target) => this.shell?.openExternal?.(target),
      raw,
      {
        createError: (cause) => new ChaosRecipeError(
          CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND,
          DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
          {},
          { cause }
        )
      }
    )
    return { opened: true, url: raw, mode: 'external' }
  }

  async openBaseTrade({ entry, league = '', tradeUrl = '' } = {}) {
    const existing = String(tradeUrl || '').trim()
    if (existing && isAllowedOfficialTradeUrl(existing)) {
      return await this.openTradeUrl(existing)
    }
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const created = await this.pricer.createBaseTradeUrl({ entry, league })
    const opened = await this.openTradeUrl(created.tradeUrl)
    return { ...opened, queryId: created.queryId, tradeUrl: created.tradeUrl }
  }

  async openAltComboTrade({ comboId, rarityMode = 'magic', league = '', tradeUrl = '' } = {}) {
    const existing = String(tradeUrl || '').trim()
    if (existing && isAllowedOfficialTradeUrl(existing)) {
      return await this.openTradeUrl(existing)
    }
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const listData = await this.listAltCombos()
    const target = listData.items.find((item) => item.id === comboId)
    if (!target || !target.valid) throw new Error('未找到对应的有效改造组合')
    const created = await this.pricer.createAltComboTradeUrl({
      combo: target,
      resolvedTargets: target.resolvedTargets,
      itemClass: target.itemClass,
      rarityMode,
      league
    })
    const opened = await this.openTradeUrl(created.tradeUrl)
    return { ...opened, queryId: created.queryId, tradeUrl: created.tradeUrl }
  }
}

export function resolveValuableBasesPaths(dataRoot) {
  return {
    cacheDir: path.join(dataRoot, 'valuable-bases', 'ninja-cache'),
    customPresetsFile: path.join(dataRoot, 'valuable-bases', 'custom-alt-presets.json')
  }
}
