import { EventEmitter } from 'node:events'
import path from 'node:path'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { pickDefaultInternationalLeague } from '../faustus/internationalDcRate.js'
import { ValuableBasesNinjaClient } from './ninjaClient.js'
import {
  CATEGORY_LABELS,
  INFLUENCE_LABELS,
  getValuableBaseMapper,
  mapValuableBaseEntry
} from './baseMapper.js'
import {
  ALT_COMBO_CATEGORIES,
  BUILTIN_ALT_PRESETS,
  CustomAltPresetRepository
} from './altPresets.js'
import {
  estimateAlterationCost,
  listNaturalAltModifiersForBase,
  loadCraftingDatasetSync,
  searchAltCraftableBases
} from './altCostEstimator.js'
import { ValuableBasesMarketPricer } from './marketPricing.js'
import { isAllowedOfficialTradeUrl } from '../window/tradeBrowserWindow.js'

const DEFAULT_FALLBACK_CURRENCY_PRICES = Object.freeze({
  alterationChaos: 0.1,
  augmentationChaos: 0.02,
  chaosPerDivine: 150
})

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

  async resolveCurrencyPrices() {
    let chaosPerDivine = 0
    let alterationChaos = 0
    let augmentationChaos = 0
    let source = 'fallback'

    let isolatedLeague = false

    // 1. 国服优先读取共享国服价格库（CnPriceDbProvider），再按赛季隔离规则决定是否回退 craftingService
    if (this.server.id === 'cn') {
      const league = this.resolveLeague('', 'cn')
      isolatedLeague = isChallengeCurrencyIsolatedLeague(league)

      if (!isolatedLeague && this.cnPriceDbProvider) {
        try {
          let catalog = this.cnPriceDbProvider.getCachedCatalogSync?.(league) || null
          if (!catalog && typeof this.cnPriceDbProvider.loadCachedCatalog === 'function') {
            catalog = await this.cnPriceDbProvider.loadCachedCatalog(league)
          }
          if (!catalog && typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
            catalog = await this.cnPriceDbProvider.fetchLeaguePrices({ league, force: false })
          }
          if (catalog?.isolatedLeague) {
            isolatedLeague = true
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
        } catch {
          // 忽略国服价格库读取失败，回退 craftingService / poe.ninja / 默认值
        }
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
      chaosPerDivine: chaosPerDivine > 0 ? chaosPerDivine : DEFAULT_FALLBACK_CURRENCY_PRICES.chaosPerDivine,
      alterationChaos: alterationChaos > 0 ? alterationChaos : DEFAULT_FALLBACK_CURRENCY_PRICES.alterationChaos,
      augmentationChaos: augmentationChaos > 0 ? augmentationChaos : DEFAULT_FALLBACK_CURRENCY_PRICES.augmentationChaos,
      source
    }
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
    const snapshot = await this.ninjaClient.fetchSnapshot({ league, force })
    this.lastNinjaSnapshot = snapshot
    const mapper = getValuableBaseMapper()
    const mappedItems = (snapshot.items || []).map((item) =>
      mapValuableBaseEntry(item, { mapper, chaosPerDivine: snapshot.chaosPerDivine })
    )
    return {
      league: snapshot.league,
      leagues: snapshot.leagues || [],
      leaguesFallback: Boolean(snapshot.leaguesFallback),
      partial: Boolean(snapshot.partial),
      updatedAt: snapshot.updatedAt,
      fetchedAt: snapshot.fetchedAt,
      fromCache: Boolean(snapshot.fromCache),
      stale: Boolean(snapshot.stale),
      cooldownRemainingSec: Number(snapshot.cooldownRemainingSec) || 0,
      chaosPerDivine: snapshot.chaosPerDivine || 0,
      currencyRates: snapshot.currencyRates || {},
      stats: snapshot.stats || {},
      warnings: snapshot.warnings || [],
      items: mappedItems
    }
  }

  async listAltCombos() {
    const dataset = this.getDataset()
    const currencyPrices = await this.resolveCurrencyPrices()
    const customList = await this.customPresets.list()
    const allPresets = [...customList, ...BUILTIN_ALT_PRESETS]

    const items = allPresets.map((preset) => {
      const evaluated = estimateAlterationCost({
        dataset,
        baseId: preset.baseId,
        baseNameCn: preset.baseNameCn,
        baseNameEn: preset.baseNameEn,
        minItemLevel: preset.minItemLevel,
        targets: preset.targets,
        currencyPrices
      })
      return {
        ...preset,
        valid: evaluated.valid,
        errors: evaluated.errors || [],
        itemClass: evaluated.base?.itemClass || '',
        poolStats: evaluated.poolStats || null,
        resolvedTargets: evaluated.resolvedTargets || [],
        estimate: evaluated.estimate || null
      }
    })

    return {
      serverId: this.server.id,
      currencyPrices,
      categories: ALT_COMBO_CATEGORIES,
      items
    }
  }

  async saveCustomAltCombo(input) {
    const dataset = this.getDataset()
    const currencyPrices = await this.resolveCurrencyPrices()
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
    const mapper = getValuableBaseMapper()
    const baseInfo = mapper.baseById.get(evaluated.base.id)
    const enrichedTargets = (input.targets || []).map((target, idx) => {
      const resolved = evaluated.resolvedTargets[idx]
      return {
        ...target,
        groupId: resolved?.groupId || target.groupId,
        affixType: resolved?.affixType || target.affixType,
        cnEffectKey: this.server.id === 'cn' ? (resolved?.effectKey || target.cnEffectKey) : (target.cnEffectKey || resolved?.effectKey),
        enEffectKey: this.server.id === 'international' ? (resolved?.effectKey || target.enEffectKey) : (target.enEffectKey || resolved?.effectKey),
        labelCn: target.labelCn || resolved?.effectKey || target.groupId,
        labelEn: target.labelEn || resolved?.effectKey || target.groupId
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

  listBaseAltModifiers(input = {}) {
    return listNaturalAltModifiersForBase(this.getDataset(), input)
  }

  async previewAltEstimate(input = {}) {
    const currencyPrices = await this.resolveCurrencyPrices()
    return estimateAlterationCost({
      dataset: this.getDataset(),
      ...input,
      currencyPrices
    })
  }

  async checkBaseMarketPrice({ entry, league = '' } = {}) {
    if (!this.pricer) throw new Error('市集查价客户端未就绪')
    const currencyPrices = await this.resolveCurrencyPrices()
    return await this.pricer.checkBaseEntry({
      entry,
      league,
      chaosPerDivine: currencyPrices.chaosPerDivine
    })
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
    await this.shell?.openExternal?.(raw)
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
