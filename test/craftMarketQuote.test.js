import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { getServer } from '../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { PriceCheckService, computeInstantMarketQuoteSummary, extractQuoteListingSummaryLines } from '../electron/modules/priceCheck/service.js'
import { createListingLocalizer } from '../electron/modules/priceCheck/listingLocalizer.js'
import { PoeNinjaPriceProvider, buildPriceCatalog } from '../electron/modules/stashValuation/priceProvider.js'
import {
  CRAFTING_RESOURCE_CATALOG,
  expandPriceMapAliases,
  expandPriceSourceAliases,
  getCraftingResourceById,
  listRequiredCraftingResources,
  resolveCraftingResource,
  resolveCraftingResourceId
} from '../electron/modules/crafting/resourceCatalog.js'
import {
  CraftingPriceService,
  buildPlanPricingContext,
  estimateResources,
  filterCraftingPrices,
  resourceIdFor
} from '../electron/modules/crafting/priceService.js'
import {
  CraftingMarketQuoteService,
  renderTierThresholdText,
  synthesizeMarketQuoteRequest
} from '../electron/modules/crafting/marketQuoteService.js'
import { CraftingService } from '../electron/modules/crafting/service.js'

const CN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
)
const EN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)
const CN_CRAFTING_DATASET = JSON.parse(
  fs.readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8')
)

function makeTradeListing(id, seller, amount, currency = 'divine', mods = ['+105 最大生命', '+46% 火焰抗性']) {
  return {
    id,
    listing: {
      method: 'securable',
      hideout_token: `token-${id}`,
      indexed: '2026-12-23T06:00:00Z',
      price: { type: '~b/o', amount, currency },
      account: { name: seller, lastCharacterName: `${seller}_Char`, online: { league: 'S31赛季' } }
    },
    item: {
      ilvl: 86,
      explicitMods: mods
    }
  }
}

test('resourceCatalog: 双向覆盖 3.30.0 全体系做装耗材与 dataset.json 工艺台哈希别名', () => {
  assert.ok(CRAFTING_RESOURCE_CATALOG.length >= 180, '应包含通货、古灵、势力、106 精华、25 化石、4 共振器、命能与野兽')

  // 3.30.0 关键通货（圣玉/崇神石、祝福石、破溃宝珠、秽生增幅/富豪/崇高）
  assert.equal(resolveCraftingResourceId('圣玉'), 'currency:sacred')
  assert.equal(resolveCraftingResourceId('崇神石'), 'currency:sacred')
  assert.equal(resolveCraftingResourceId('Sacred Orb'), 'currency:sacred')
  assert.equal(resolveCraftingResourceId('祝福石'), 'currency:blessed')
  assert.equal(resolveCraftingResourceId('Blessed Orb'), 'currency:blessed')
  assert.equal(resolveCraftingResourceId('破溃宝珠'), 'currency:fracturing')
  assert.equal(resolveCraftingResourceId('Fracturing Orb'), 'currency:fracturing')
  assert.equal(resolveCraftingResourceId('秽生增幅石'), 'currency:foulborn-augmentation')
  assert.equal(resolveCraftingResourceId('Foulborn Orb of Augmentation'), 'currency:foulborn-augmentation')
  assert.equal(resolveCraftingResourceId('秽生富豪石'), 'currency:foulborn-regal')
  assert.equal(resolveCraftingResourceId('Foulborn Regal Orb'), 'currency:foulborn-regal')
  assert.equal(resolveCraftingResourceId('秽生崇高石'), 'currency:foulborn-exalted')
  assert.equal(resolveCraftingResourceId('Foulborn Exalted Orb'), 'currency:foulborn-exalted')

  // 精华（含 3.30 哀恸精华 / 诡计精华）、化石、共振器、命能、野兽
  assert.equal(resolveCraftingResourceId('愤怒之破空精华'), 'essence:Deafening_Essence_of_Anger')
  assert.equal(resolveCraftingResourceId('Deafening Essence of Anger'), 'essence:Deafening_Essence_of_Anger')
  assert.equal(resolveCraftingResourceId('哀恸精华'), 'essence:Essence_of_Desolation')
  assert.equal(resolveCraftingResourceId('Essence of Trickery'), 'essence:Essence_of_Trickery')
  assert.equal(resolveCraftingResourceId('雕刻化石'), 'fossil:glyphic')
  assert.equal(resolveCraftingResourceId('Prime Chaotic Resonator'), 'resonator:prime')
  assert.equal(resolveCraftingResourceId('Wild Crystallised Lifeforce'), 'resource:harvest:wild-crystallised-lifeforce')
  assert.equal(resolveCraftingResourceId('狂野紫晶命能'), 'resource:harvest:wild-crystallised-lifeforce')
  assert.equal(resolveCraftingResourceId('荒野鬃毛母兽'), 'beast:wild-bristle-matron')
  assert.equal(resolveCraftingResourceId('荒野母兽'), 'beast:wild-bristle-matron')
  assert.equal(resolveCraftingResourceId('Wild Bristle Matron'), 'beast:wild-bristle-matron')
  assert.equal(resolveCraftingResourceId('Farric Wolf Alpha'), 'beast:farric-wolf-alpha')
  assert.equal(resolveCraftingResourceId('大地巨狼'), 'beast:farric-wolf-alpha')

  // dataset.json 中的全部 58 个 resourceId 均可映射到标准目录，且 expandPriceMapAliases 自动补齐工艺台 hash ID
  for (const craft of CN_CRAFTING_DATASET.crafts) {
    for (const cost of craft.cost || []) {
      const entry = resolveCraftingResource({ resourceId: cost.resourceId, resourceName: cost.resourceName })
      assert.ok(entry, `craft ${craft.id} cost ${cost.resourceId} (${cost.resourceName}) 应可解析`)
    }
  }

  const expanded = expandPriceMapAliases({
    'currency:chaos': 1,
    'currency:divine': 200,
    'currency:sacred': 35,
    'currency:blessed': 0.5,
    'resource:harvest:wild-crystallised-lifeforce': 0.02
  })
  assert.equal(expanded['resource:5ddaf6a3dcaa559d'], 1, '工艺台混沌石 hash 应同步获得单价')
  assert.equal(expanded['resource:3cef4ef9b3fc6870'], 200, '工艺台神圣石 hash 应同步获得单价')
  assert.equal(expanded['resource:5f64e2da7c137b56'], 35, '工艺台崇神石/圣玉 hash 应同步获得单价')
  assert.equal(expanded['resource:d16dc1077018bedd'], 0.5, '工艺台祝福石 hash 应同步获得单价')
  assert.equal(expanded['lifeforce:wild'], 0.02, '命能简写别名应同步获得单价')
  assert.ok(getCraftingResourceById('resource:5ddaf6a3dcaa559d'))
})

test('PriceCheckService.quoteInstantMarket: 强制 status=instant (securable)，绝不触碰悬浮窗或 latest，支持 exactBase 放宽至同装备类别', async () => {
  const capturedQueries = []
  const overlayCalls = []
  const sentinelLatest = Object.freeze({ league: 'S31赛季', marker: 'keep-untouched' })

  const service = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'MySelf', league: 'S31赛季' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (league, query) => {
        capturedQueries.push({ league, query: structuredClone(query) })
        return {
          id: 'q-instant-1',
          total: 7,
          result: ['l-bait', 'l-self', 'l-dup1', 'l-dup2', 'l-3', 'l-4', 'l-5']
        }
      },
      fetch: async () => ({
        result: [
          makeTradeListing('l-bait', 'PriceFixer', 1, 'chaos'), // 底部异常摆设单
          makeTradeListing('l-self', 'MySelf', 2, 'divine'), // 本人挂单剔除
          makeTradeListing('l-dup1', 'SellerA', 10, 'divine'),
          makeTradeListing('l-dup2', 'SellerA', 10.5, 'divine'), // 同卖家去重
          makeTradeListing('l-3', 'SellerB', 11, 'divine'),
          makeTradeListing('l-4', 'SellerC', 12, 'divine'),
          makeTradeListing('l-5', 'SellerD', 13, 'divine')
        ]
      })
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    overlay: {
      create: () => overlayCalls.push('create'),
      update: () => overlayCalls.push('update'),
      close: () => overlayCalls.push('close'),
      setOnClose() {}
    },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 200, source: 'cn-price-db' })
  })

  // 即使查价器快捷键未启用（runtime.enabled === false），无头询价也必须正常工作且绝不修改 latest / overlay
  service.latest = sentinelLatest

  const shieldText = [
    '物品类别: 盾',
    '稀 有 度: 稀有',
    '试算目标',
    '巨人魔盾',
    '--------',
    '物品等级: 86',
    '--------',
    '+100 最大生命',
    '+46% 火焰抗性'
  ].join('\n')

  // 1. 严格同底材查询（exactBase: true）
  const exactRes = await service.quoteInstantMarket({
    itemText: shieldText,
    league: 'S31赛季',
    exactBase: true
  })

  assert.equal(overlayCalls.length, 0, '无头询价绝对不得触发查价悬浮窗')
  assert.equal(service.latest, sentinelLatest, '无头询价绝对不得覆盖 service.latest')
  assert.equal(capturedQueries.length, 1)
  assert.equal(capturedQueries[0].query.query.status.option, 'securable', '必须强制仅可立即购买 securable')
  assert.equal(capturedQueries[0].query.query.type, '巨人魔盾')
  assert.equal(capturedQueries[0].query.query.filters.type_filters.filters.category.option, 'armour.shield')

  // 验证去重 + 异步金币直购模式（statusMode=instant/securable）：
  // 每一单均可直接进藏身处立即买走，不跳单、不被后排高价拉高，直接取去重后最低直购价（1C）
  assert.equal(exactRes.ok, true)
  assert.equal(exactRes.quoteStatus, 'ok')
  assert.equal(exactRes.statusMode, 'instant')
  assert.equal(exactRes.exactBase, true)
  assert.equal(exactRes.dcRate, 200)
  assert.equal(exactRes.referenceChaos, 1)
  assert.equal(exactRes.referenceDivine, 0.01)
  assert.equal(exactRes.sampleCount, 5)
  assert.equal(exactRes.listings.length, 5)
  assert.match(exactRes.tradeUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/search\//)

  // 2. 放宽至同装备类别（exactBase: false）+ statThresholds 动态门槛调整
  const explicitLifeFilterId = capturedQueries[0].query.query.stats[0].filters[0].id
  const relaxedRes = await service.quoteInstantMarket({
    itemText: shieldText,
    league: 'S31赛季',
    exactBase: false,
    statThresholds: { [explicitLifeFilterId]: { min: 85 } }
  })

  assert.equal(relaxedRes.ok, true)
  assert.equal(relaxedRes.exactBase, false)
  assert.equal(capturedQueries.length, 2)
  assert.equal(capturedQueries[1].query.query.status.option, 'securable', '放宽类别后依然必须强制 securable')
  assert.equal(capturedQueries[1].query.query.type, undefined, '放宽同装备类别后应移除具体底材 type')
  assert.equal(capturedQueries[1].query.query.name, undefined)
  assert.equal(
    capturedQueries[1].query.query.filters.type_filters.filters.category.option,
    'armour.shield',
    '放宽同装备类别后必须保留装备类别 category 过滤'
  )
  const lifeFilter = capturedQueries[1].query.query.stats[0].filters.find((f) => f.id === explicitLifeFilterId)
  assert.equal(lifeFilter?.value?.min, 85, 'statThresholds 应精确更新对应词缀 min 门槛')
})

test('CraftingMarketQuoteService: 成品与破裂/势力起手底材合成、1.1s 节流队列、5min LRU 缓存与 0单/429/未登录降级', async () => {
  const twilightBase = CN_CRAFTING_DATASET.bases.find((b) => b.itemClass === 'BodyArmour')
  assert.ok(twilightBase)
  const allMods = CN_CRAFTING_DATASET.modifierFamilies.flatMap((f) => f.entries)
  const lifeMod = allMods.find((m) => m.affixType === 'prefix' && m.source === 'natural' && m.tiers.some((t) => /最大生命/.test(t.text)))
  assert.ok(lifeMod)
  const lifeTier = lifeMod.tiers[0]
  const exarchFamily = CN_CRAFTING_DATASET.eldritchImplicitFamilies.find(
    (f) => f.source === 'exarch' && f.itemClasses.includes('BodyArmour')
  )

  // 验证范围下限渲染（含正数区间与负数区间）
  assert.equal(renderTierThresholdText('+(90—99) 最大生命', [{ min: 90, max: 99 }]), '+90 最大生命')
  assert.equal(renderTierThresholdText('非吟唱技能的总魔力消耗 (-7—-6)', [{ min: -7, max: -6 }]), '非吟唱技能的总魔力消耗 -6')

  const finishedSynth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET, {
    kind: 'finished',
    baseId: twilightBase.id,
    itemLevel: 86,
    explicitTargets: [{
      modifierId: lifeMod.id,
      goalId: lifeMod.goalId,
      minTierId: lifeTier.id,
      enabled: true
    }],
    eldritchTargets: exarchFamily
      ? { exarch: { enabled: true, familyId: exarchFamily.id, tier: 4 } }
      : {}
  })
  assert.equal(finishedSynth.ok, true)
  assert.match(finishedSynth.itemText, new RegExp(twilightBase.name))

  const fracturedBaseSynth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET, {
    kind: 'base',
    baseId: twilightBase.id,
    itemLevel: 86,
    variant: { kind: 'fractured', influences: [], fracturedTierId: lifeTier.id }
  })
  assert.equal(fracturedBaseSynth.ok, true)
  assert.equal(fracturedBaseSynth.minItemLevel, 86)
  assert.equal(fracturedBaseSynth.stateFilters.fractured, 'true')
  assert.match(fracturedBaseSynth.itemText, /\(fractured\)/)

  // 验证节流间隔、缓存命中及 0 在售 / 429 / 未登录优雅降级
  let fakeNow = 10_000
  const waitLog = []
  const searchPayloads = []
  let authenticated = true
  let authLeague = 'S31赛季'
  let searchMode = 'empty'

  const pcService = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated, accountName: 'Tester', league: authLeague }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (_league, query) => {
        searchPayloads.push({ at: fakeNow, query: structuredClone(query) })
        if (searchMode === 'rate_limit') {
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '请求过快', { status: 429, retryAfter: 12 })
        }
        if (searchMode === 'session_expired') {
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, '会话已过期', { status: 401 })
        }
        return { id: `q-${searchPayloads.length}`, total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    now: () => fakeNow
  })

  const quoteService = new CraftingMarketQuoteService({
    getDataset: () => CN_CRAFTING_DATASET,
    getPriceCheckService: () => pcService,
    getPriceSnapshot: () => ({ dcRate: 200 }),
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 1100,
    cacheTtlMs: 5 * 60 * 1000,
    now: () => fakeNow,
    waitImpl: async (ms) => {
      waitLog.push(ms)
      fakeNow += ms
    }
  })

  // 第 1 次：成品查价返回 0 单 -> quoteStatus === 'empty'，status.option === 'securable'
  const q1 = await quoteService.quote({
    kind: 'finished',
    baseId: twilightBase.id,
    itemLevel: 86,
    exactBase: true,
    explicitTargets: [{ modifierId: lifeMod.id, minTierId: lifeTier.id, enabled: true }]
  })
  assert.equal(q1.ok, true)
  assert.equal(q1.quoteStatus, 'empty')
  assert.equal(q1.statusMode, 'instant')
  assert.equal(q1.fromCache, false)
  assert.equal(searchPayloads[0].query.query.status.option, 'securable')

  // 重复相同查询：直接命中 5 分钟缓存，不发网络请求、不排队等待
  const q1Cached = await quoteService.quote({
    kind: 'finished',
    baseId: twilightBase.id,
    itemLevel: 86,
    exactBase: true,
    explicitTargets: [{ modifierId: lifeMod.id, minTierId: lifeTier.id, enabled: true }]
  })
  assert.equal(q1Cached.fromCache, true)
  assert.equal(searchPayloads.length, 1)
  assert.equal(waitLog.length, 0)

  // 仅过 300ms 发起第 2 次不同查询（破裂底材查价）：节流队列必须自动等待 800ms 补足 1100ms 间隔，且仍强制 securable + fractured + ilvl>=86
  fakeNow += 300
  const q2 = await quoteService.quote({
    kind: 'base',
    baseId: twilightBase.id,
    itemLevel: 86,
    variant: { kind: 'fractured', influences: [], fracturedTierId: lifeTier.id }
  })
  assert.equal(q2.quoteStatus, 'empty')
  assert.deepEqual(waitLog, [800], '两次官方市集搜索之间必须严格节流补足 1100ms')
  assert.equal(searchPayloads.length, 2)
  assert.equal(searchPayloads[1].query.query.status.option, 'securable', '底材询价同样必须强制 securable')
  assert.equal(searchPayloads[1].query.query.filters.misc_filters.filters.fractured_item.option, 'true')
  assert.equal(searchPayloads[1].query.query.filters.misc_filters.filters.ilvl.min, 86)

  // 429 限流优雅降级（不抛未捕获异常，不污染缓存）
  fakeNow += 2000
  searchMode = 'rate_limit'
  const qRateLimited = await quoteService.quote({
    kind: 'base',
    baseId: twilightBase.id,
    itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper'] }
  })
  assert.equal(qRateLimited.ok, false)
  assert.equal(qRateLimited.quoteStatus, 'rate_limited')
  assert.equal(qRateLimited.code, 'RATE_LIMITED')
  assert.equal(qRateLimited.retryAfter, 12)

  // 未登录优雅降级：必须透传标准 UNAUTHENTICATED 供 IPC 遥测识别
  authenticated = false
  const qNoAuth = await quoteService.quote({
    kind: 'base',
    baseId: twilightBase.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] }
  })
  assert.equal(qNoAuth.ok, false)
  assert.equal(qNoAuth.quoteStatus, 'auth_required')
  assert.equal(qNoAuth.code, 'UNAUTHENTICATED')

  // 未选赛季降级：透传 CONFIGURATION_REQUIRED
  authenticated = true
  authLeague = ''
  const qNoLeague = await pcService.quoteInstantMarket({
    itemText: '物品类别: 胸甲\n稀 有 度: 稀有\n测试\n暮光法衣\n--------\n物品等级: 86\n--------\n+100 最大生命',
    league: ''
  })
  assert.equal(qNoLeague.ok, false)
  assert.equal(qNoLeague.quoteStatus, 'auth_required')
  assert.equal(qNoLeague.code, 'CONFIGURATION_REQUIRED')
  authLeague = 'S31赛季'

  // 国际服英文无头询价同样强制 securable
  let intlCaptured = null
  const intlPc = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'IntlTester', league: 'Covens' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://www.pathofexile.com',
      server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
      clearCache() {},
      search: async (_league, query) => {
        intlCaptured = query
        return { id: 'intl-q1', total: 1, result: ['i1'] }
      },
      fetch: async () => ({
        result: [makeTradeListing('i1', 'IntlSeller', 4, 'divine', ['+100 to maximum Life'])]
      })
    },
    catalog: EN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    dcRateProvider: async () => ({ valid: true, chaosValue: 180, source: 'poe.ninja' })
  })

  const intlQuote = await intlPc.quoteInstantMarket({
    itemText: [
      'Item Class: Body Armours',
      'Rarity: Rare',
      'Crafted Target',
      'Twilight Regalia',
      '--------',
      'Item Level: 86',
      '--------',
      '+100 to maximum Life'
    ].join('\n'),
    league: 'Covens',
    exactBase: true
  })
  assert.equal(intlCaptured.query.status.option, 'securable')
  assert.equal(intlQuote.quoteStatus, 'ok')
  assert.equal(intlQuote.referenceChaos, 720)
  assert.equal(intlQuote.referenceDivine, 4)
})

test('CraftingPriceService: 双服（国服 cnPriceDb 合并野兽/共振器 + 国际服 poe.ninja 全品类）映射与手动覆盖优先级', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'craft-dual-prices-'))
  const nowTs = Date.now()
  const recentCleanedAt = new Date(nowTs - 5 * 60 * 1000).toISOString()
  try {
    const required = listRequiredCraftingResources({ locale: 'zh-CN' })

    // 1. 国服：cnPriceDb fetchCurrencySummary + getCatalog 扩展野兽/共振器耗材合并
    const cnCatalog = buildPriceCatalog({
      league: 'S31赛季',
      provider: 'cn-price-db',
      fetchedAt: nowTs,
      chaosPerDivine: 240,
      exchangeEntries: [],
      stashEntries: [
        { kind: 'exact', name: '荒野母兽', category: 'invitation', confidence: 'exact', chaosValue: 135, source: 'cn-price-db:crowdsourced' },
        { kind: 'exact', name: '大地巨狼', category: 'invitation', confidence: 'exact', chaosValue: 88, source: 'cn-price-db:crowdsourced' },
        { kind: 'exact', name: '威能混乱共振器', category: 'fossil', confidence: 'exact', chaosValue: 42, source: 'cn-price-db:crowdsourced' }
      ]
    })

    const cnPrices = new CraftingPriceService({
      storageRoot: path.join(tmpDir, 'cn'),
      server: { id: 'cn', label: '国服' },
      getLeague: () => 'S31赛季',
      now: () => nowTs,
      getRequiredResources: () => required,
      cnPriceDbProvider: {
        fetchCurrencySummary: async () => ({
          isolated: false,
          league: 'S31赛季',
          divineChaosRate: 240,
          cleanedAt: recentCleanedAt,
          isStale: false,
          items: [
            { name: '神圣石', engname: 'Divine Orb', chaos: 240 },
            { name: '崇神石', engname: 'Sacred Orb', chaos: 48 },
            { name: '祝福石', engname: 'Blessed Orb', chaos: 0.6 },
            { name: '破溃宝珠', engname: 'Fracturing Orb', chaos: 960 },
            { name: '秽生崇高石', engname: 'Foulborn Exalted Orb', chaos: 190 },
            { name: '愤怒之破空精华', engname: 'Deafening Essence of Anger', chaos: 6.5 },
            { name: '哀恸精华', engname: 'Essence of Desolation', chaos: 85 },
            { name: '雕刻化石', engname: 'Glyphic Fossil', chaos: 55 },
            { name: '狂野紫晶命能', engname: 'Wild Crystallised Lifeforce', chaos: 0.025 }
          ]
        }),
        getCatalog: async () => cnCatalog
      }
    })

    await cnPrices.initialize()
    const cnSnap = await cnPrices.refresh({ force: true })
    assert.equal(cnSnap.serverId, 'cn')
    assert.equal(cnSnap.isolated, false)
    assert.equal(cnSnap.dcRate, 240)

    const byIdCn = new Map(cnSnap.records.map((r) => [r.resourceId, r]))
    assert.equal(byIdCn.get('currency:sacred')?.chaosValue, 48, '崇神石应归一化映射到 currency:sacred (圣玉)')
    assert.equal(byIdCn.get('currency:blessed')?.chaosValue, 0.6)
    assert.equal(byIdCn.get('currency:fracturing')?.chaosValue, 960)
    assert.equal(byIdCn.get('currency:foulborn-exalted')?.chaosValue, 190)
    assert.equal(byIdCn.get('essence:Deafening_Essence_of_Anger')?.chaosValue, 6.5)
    assert.equal(byIdCn.get('essence:Essence_of_Desolation')?.chaosValue, 85)
    assert.equal(byIdCn.get('fossil:glyphic')?.chaosValue, 55)
    assert.equal(byIdCn.get('resource:harvest:wild-crystallised-lifeforce')?.chaosValue, 0.025)
    assert.equal(byIdCn.get('beast:wild-bristle-matron')?.chaosValue, 135, 'getCatalog 中的荒野母兽应合并为 beast:wild-bristle-matron')
    assert.equal(byIdCn.get('beast:farric-wolf-alpha')?.chaosValue, 88)
    assert.equal(byIdCn.get('resonator:prime')?.chaosValue, 42)

    // 手动覆盖优先级验证（含神圣石汇率同步更新与工艺台 legacy hash 估价兼容）
    await cnPrices.setOverride('beast:wild-bristle-matron', 99)
    await cnPrices.setOverride('currency:divine', 250)
    const cnOverridden = cnPrices.getSnapshot()
    assert.equal(cnOverridden.dcRate, 250, '手动覆盖神圣石价格后 dcRate 应同步优先采用覆盖值')
    const matronAfter = cnOverridden.records.find((r) => r.resourceId === 'beast:wild-bristle-matron')
    assert.equal(matronAfter?.chaosValue, 99)
    assert.equal(matronAfter?.source, 'override')

    const planCtx = buildPlanPricingContext(cnOverridden)
    assert.equal(planCtx.dcRate, 250)
    assert.equal(planCtx.priceSources['beast:wild-bristle-matron'], 'override')
    assert.equal(planCtx.priceSources['currency:divine'], 'override')
    assert.equal(planCtx.priceSources['resource:3cef4ef9b3fc6870'], 'override')
    assert.equal(planCtx.priceSources['currency:sacred'], 'cn-price-db')
    assert.equal(planCtx.priceSources['resource:5f64e2da7c137b56'], 'cn-price-db')

    const benchEstimate = estimateResources(
      [{ resourceId: 'resource:5f64e2da7c137b56', resourceName: '崇神石', amount: 2 }],
      cnPrices.records,
      cnPrices.overrides
    )
    assert.equal(benchEstimate.valid, true)
    assert.equal(benchEstimate.totalChaos, 96)

    // 2. 国际服：PoeNinjaPriceProvider 拉取 Currency / Essence / Fossil / Resonator / Beast（包括 Standard 赛季不被误隔离）
    const ninjaFetch = async (url) => {
      const u = new URL(url)
      const type = u.searchParams.get('type')
      if (type === 'Currency') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            core: { primary: 'chaos', rates: { divine: 0.005 } }, // 1 / 0.005 = 200C
            items: [
              { id: 'sacred-orb', name: 'Sacred Orb', category: 'Currency' },
              { id: 'foulborn-regal-orb', name: 'Foulborn Regal Orb', category: 'Currency' },
              { id: 'wild-lifeforce', name: 'Wild Crystallised Lifeforce', category: 'Currency' }
            ],
            lines: [
              { id: 'sacred-orb', primaryValue: 32 },
              { id: 'foulborn-regal-orb', primaryValue: 28 },
              { id: 'wild-lifeforce', primaryValue: 0.02 }
            ]
          })
        }
      }
      if (type === 'Essence') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            core: { primary: 'chaos' },
            items: [{ id: 'deafening-greed', name: 'Deafening Essence of Greed', category: 'Essence' }],
            lines: [{ id: 'deafening-greed', primaryValue: 5 }]
          })
        }
      }
      if (type === 'Fossil') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            core: { primary: 'chaos' },
            items: [{ id: 'dense', name: 'Dense Fossil', category: 'Fossil' }],
            lines: [{ id: 'dense', primaryValue: 4 }]
          })
        }
      }
      if (type === 'Resonator') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            core: { primary: 'chaos' },
            items: [{ id: 'potent', name: 'Potent Chaotic Resonator', category: 'Resonator' }],
            lines: [{ id: 'potent', primaryValue: 2.5 }]
          })
        }
      }
      if (type === 'Beast') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            lines: [
              { name: 'Wild Bristle Matron', chaosValue: 110, listingCount: 45 },
              { name: 'Craicic Chimeral', chaosValue: 165, listingCount: 30 }
            ]
          })
        }
      }
      return { status: 200, ok: true, json: async () => ({ lines: [] }) }
    }

    const ninjaProvider = new PoeNinjaPriceProvider({
      cacheDir: path.join(tmpDir, 'ninja-cache'),
      fetchImpl: ninjaFetch,
      now: () => nowTs
    })

    const intlPrices = new CraftingPriceService({
      storageRoot: path.join(tmpDir, 'intl'),
      server: { id: 'international', label: '国际服' },
      poeNinjaPriceProvider: ninjaProvider,
      getLeague: () => 'Standard',
      now: () => nowTs,
      getRequiredResources: () => required
    })

    await intlPrices.initialize()
    const intlSnap = await intlPrices.refresh({ force: true })
    assert.equal(intlSnap.serverId, 'international')
    assert.equal(intlSnap.isolated, false, '国际服 Standard 在 poe.ninja 有完整实时行情，不得套用国服隔离')
    assert.equal(intlSnap.dcRate, 200)

    const byIdIntl = new Map(intlSnap.records.map((r) => [r.resourceId, r]))
    assert.equal(byIdIntl.get('currency:divine')?.chaosValue, 200)
    assert.equal(byIdIntl.get('currency:sacred')?.chaosValue, 32)
    assert.equal(byIdIntl.get('currency:foulborn-regal')?.chaosValue, 28)
    assert.equal(byIdIntl.get('resource:harvest:wild-crystallised-lifeforce')?.chaosValue, 0.02)
    assert.equal(byIdIntl.get('essence:Deafening_Essence_of_Greed')?.chaosValue, 5)
    assert.equal(byIdIntl.get('fossil:dense')?.chaosValue, 4)
    assert.equal(byIdIntl.get('resonator:potent')?.chaosValue, 2.5)
    assert.equal(byIdIntl.get('beast:wild-bristle-matron')?.chaosValue, 110)
    assert.equal(byIdIntl.get('beast:craicic-chimeral')?.chaosValue, 165)

    // 3. CraftingService.requiredPriceResources & setMarketQuoteDependencies 集成校验
    const craftSvc = new CraftingService({
      storageRoot: path.join(tmpDir, 'svc'),
      server: getServer('cn'),
      getLeague: () => 'S31赛季'
    })
    await craftSvc.initialize()
    const allRequired = craftSvc.requiredPriceResources()
    const reqIds = new Set(allRequired.map((r) => r.resourceId))
    for (const expectedId of [
      'currency:sacred',
      'currency:blessed',
      'currency:fracturing',
      'currency:foulborn-augmentation',
      'currency:foulborn-regal',
      'currency:foulborn-exalted',
      'essence:Deafening_Essence_of_Anger',
      'fossil:glyphic',
      'resonator:prime',
      'beast:wild-bristle-matron',
      'currency:orb-of-conflict',
      'currency:awakeners-orb'
    ]) {
      assert.equal(reqIds.has(expectedId), true, `requiredPriceResources 应包含 ${expectedId}`)
    }

    let setterQuoteCalled = false
    craftSvc.setMarketQuoteDependencies({
      priceCheckService: {
        quoteInstantMarket: async (args) => {
          setterQuoteCalled = true
          return {
            ok: true,
            quoteStatus: 'empty',
            statusMode: 'instant',
            exactBase: args.exactBase,
            league: args.league,
            matchedTotal: 0,
            referenceChaos: null,
            referenceDivine: null,
            dcRate: 200,
            sampleCount: 0,
            listings: [],
            tradeUrl: 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/test'
          }
        }
      }
    })
    const bodyBase = CN_CRAFTING_DATASET.bases.find((b) => b.itemClass === 'BodyArmour')
    const viaSvcQuote = await craftSvc.quoteOptimizerMarket({
      kind: 'base',
      baseId: bodyBase.id,
      itemLevel: 86,
      variant: { kind: 'normal', influences: [] }
    })
    assert.equal(setterQuoteCalled, true)
    assert.equal(viaSvcQuote.statusMode, 'instant')
    assert.equal(viaSvcQuote.quoteStatus, 'empty')

    // 验证 parseOptimizerTarget 动态导入桥接与野兽势技能市集词缀合成
    const parsedDraft = await craftSvc.parseOptimizerTarget([
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '测试护甲',
      bodyBase.name,
      '--------',
      '物品等级: 86',
      '--------',
      '+95 最大生命',
      '获得 20 级的主动技能猫之势'
    ].join('\n'))
    assert.equal(parsedDraft.baseId, bodyBase.id)
    assert.ok(parsedDraft.explicitTargets.length >= 2)
    const aspectSynth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET, {
      kind: 'finished',
      baseId: parsedDraft.baseId,
      itemLevel: parsedDraft.itemLevel,
      explicitTargets: parsedDraft.explicitTargets
    })
    assert.equal(aspectSynth.ok, true)
    assert.match(aspectSynth.itemText, /赋予 20 级 猫之势/)

    // 兼容旧版 resourceIdFor / filterCraftingPrices 辅助函数
    assert.equal(resourceIdFor({ item_name: '剥离石' }), 'currency:annulment')
    assert.equal(filterCraftingPrices(cnSnap.records, [{ resourceId: 'currency:sacred', resourceName: '圣玉' }]).length, 1)
    assert.equal(computeInstantMarketQuoteSummary([]).sampleCount, 0)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('createServices bootstrap 接线校验：container.craftingService 在 priceCheckService 与 sharedPoeNinjaPriceProvider 就绪后完成依赖注入', async () => {
  const bootstrapSource = fs.readFileSync(
    new URL('../electron/bootstrap/createServices.js', import.meta.url),
    'utf8'
  )
  const craftingInitIdx = bootstrapSource.indexOf('container.craftingService = new CraftingService(')
  const priceCheckInitIdx = bootstrapSource.indexOf('container.priceCheckService = new PriceCheckService(')
  const poeNinjaInitIdx = bootstrapSource.indexOf('const sharedPoeNinjaPriceProvider =')
  const wireCallIdx = bootstrapSource.indexOf('container.craftingService?.setMarketQuoteDependencies?.({')

  assert.ok(craftingInitIdx > 0, 'createServices.js 应实例化 container.craftingService')
  assert.ok(priceCheckInitIdx > craftingInitIdx, 'container.priceCheckService 在 craftingService 之后创建')
  assert.ok(poeNinjaInitIdx > priceCheckInitIdx, 'sharedPoeNinjaPriceProvider 在 priceCheckService 之后创建')
  assert.ok(wireCallIdx > poeNinjaInitIdx, 'setMarketQuoteDependencies 必须在二者创建完成后调用')

  const wireSnippet = bootstrapSource.slice(wireCallIdx, wireCallIdx + 240)
  assert.match(wireSnippet, /priceCheckService:\s*container\.priceCheckService/)
  assert.match(wireSnippet, /poeNinjaPriceProvider:\s*sharedPoeNinjaPriceProvider/)

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'craft-bootstrap-wire-'))
  try {
    const intlCrafting = new CraftingService({
      storageRoot: path.join(tmpDir, 'intl-svc'),
      server: getServer('international'),
      getLeague: () => 'Covens'
    })
    const fakePc = { quoteInstantMarket: async () => ({ ok: true, quoteStatus: 'empty', statusMode: 'instant' }) }
    const fakeNinja = new PoeNinjaPriceProvider({ cacheDir: path.join(tmpDir, 'ninja') })

    intlCrafting.setMarketQuoteDependencies({
      priceCheckService: fakePc,
      poeNinjaPriceProvider: fakeNinja
    })

    assert.equal(intlCrafting.priceCheckService, fakePc)
    assert.equal(intlCrafting.marketQuotes.getPriceCheckService(), fakePc)
    assert.equal(intlCrafting.prices.poeNinjaPriceProvider, fakeNinja)

    // 验证 crafting-start-plan 的 priceSources 与别名透传（override > cn-price-db / poe.ninja）
    const cnPlanCtx = expandPriceSourceAliases({
      'currency:chaos': 'fixed-chaos',
      'currency:sacred': 'cn-price-db',
      'currency:divine': 'override',
      'beast:wild-bristle-matron': 'override'
    })
    assert.equal(cnPlanCtx['currency:divine'], 'override')
    assert.equal(cnPlanCtx['resource:3cef4ef9b3fc6870'], 'override', '工艺台神圣石 hash 应同步继承 override 来源')
    assert.equal(cnPlanCtx['resource:5f64e2da7c137b56'], 'cn-price-db', '工艺台崇神石/圣玉 hash 应同步继承 cn-price-db 来源')
    assert.equal(cnPlanCtx['beast:wild-bristle-matron'], 'override')

    const ipcCraftingSrc = fs.readFileSync(
      new URL('../electron/modules/ipc/crafting.js', import.meta.url),
      'utf8'
    )
    assert.match(ipcCraftingSrc, /buildPlanPricingContext\(snapshot\)/)
    assert.match(ipcCraftingSrc, /priceSources/)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('实机回归（Item 450）：异步金币直购一口价精确取最低直购价 211D（绝非虚高 295D），非直购模式也不被 1 Mirror 天价拉爆', () => {
  const realEntries = [
    makeTradeListing('m-1', 'ABBIDAGA#0902', 211, 'divine'),
    makeTradeListing('m-2', 'JINBUHAN#6762', 220, 'divine'),
    makeTradeListing('m-3', 'mamochka#7522', 247, 'divine'),
    makeTradeListing('m-4', 'seller4#6998', 250, 'divine'),
    makeTradeListing('m-5', 'shadystick#6551', 1, 'mirror'),
    makeTradeListing('m-6', 'overpriced1#1001', 340, 'divine'),
    makeTradeListing('m-7', 'overpriced2#1002', 400, 'divine')
  ]

  // 1. 异步金币立即一口价（instant / securable）模式：必须精确等于第 1 单真实直购价 211 D
  const instantSummary = computeInstantMarketQuoteSummary(realEntries, {
    dcRate: 229,
    statusMode: 'instant'
  })
  assert.equal(instantSummary.referenceDivine, 211, '立即一口价必须精确取最低可直购价 211 D')
  assert.equal(instantSummary.referenceChaos, 211 * 229)
  assert.equal(instantSummary.listings.length, 5)
  assert.equal(instantSummary.listings[0].priceAmount, 211)

  // 2. 非直购（传统私聊 any）模式：严禁被尾部 340D/400D/1 Mirror 拉爆超过前排合理报价 [211, 250]
  const nonInstantSummary = computeInstantMarketQuoteSummary(realEntries, {
    dcRate: 229,
    statusMode: 'any'
  })
  assert.ok(
    nonInstantSummary.referenceDivine >= 211 && nonInstantSummary.referenceDivine <= 250,
    `非直购模式基准价应落在前排合理报价 [211, 250] D 内，实际得到 ${nonInstantSummary.referenceDivine} D`
  )

  // 3. 非直购模式仍可剔除断崖式 1C 摆拍钓鱼单（[1C, 2000C, 2200C, 2400C, 2600C] -> 2300C）
  const baitEntries = [
    makeTradeListing('b-1', 'PriceFixer', 1, 'chaos'),
    makeTradeListing('b-2', 'SellerA', 10, 'divine'),
    makeTradeListing('b-3', 'SellerB', 11, 'divine'),
    makeTradeListing('b-4', 'SellerC', 12, 'divine'),
    makeTradeListing('b-5', 'SellerD', 13, 'divine')
  ]
  const baitRes = computeInstantMarketQuoteSummary(baitEntries, { dcRate: 200, statusMode: 'any' })
  assert.equal(baitRes.referenceChaos, 2300)
  assert.equal(baitRes.referenceDivine, 11.5)
})

test('实机回归（Item 448）：新版对象格式挂单词缀绝不输出 [object Object]，且国际服挂单词缀优先汉化为简体中文', () => {
  const objectModEntry = {
    id: 'intl-obj-1',
    listing: {
      indexed: '2026-12-23T06:00:00Z',
      account: { name: 'ABBIDAGA#0902', lastCharacterName: 'NecroHero' },
      price: { type: '~price', amount: 211, currency: 'divine' }
    },
    item: {
      ilvl: 78,
      typeLine: 'Convoking Wand',
      implicitMods: [
        { description: 'Minions deal 30% increased Damage', hash: 'implicit.stat_1' }
      ],
      explicitMods: [
        { description: 'Minions deal 94% increased Damage', flags: { fractured: true }, domain: 'fractured' },
        { description: '+1 to Level of all Spell Skill Gems' },
        { description: '+1 to Level of all Minion Skill Gems' },
        { description: 'Minions have 22% increased Attack and Cast Speed' },
        { description: 'Trigger a Socketed Spell on Using a Skill, with a 8 second Cooldown', flags: { crafted: true }, domain: 'crafted' }
      ]
    }
  }

  // 场景 A：接入真实 createListingLocalizer（调用 localizeMod 而非不存在的 translateLine）
  const localizer = createListingLocalizer([
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'minion_damage_pct',
      en: 'Minions deal {0}% increased Damage',
      cn: '召唤生物的伤害提高 {0}%',
      tw: '增加 {0}% 召喚物所造成的傷害'
    },
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'all_spell_gems',
      en: '+{0} to Level of all Spell Skill Gems',
      cn: '所有法术主动技能石等级 +{0}'
    }
  ])

  const summaryWithLocalizer = computeInstantMarketQuoteSummary([objectModEntry], {
    dcRate: 229,
    listingLocalizer: localizer,
    serverMode: 'international',
    statusMode: 'instant'
  })
  const lines = summaryWithLocalizer.listings[0].summaryLines
  assert.ok(lines.length >= 5, '应完整提取破裂/基底/显式/工艺词缀')
  for (const line of lines) {
    assert.equal(typeof line, 'string')
    assert.doesNotMatch(line, /\[object Object\]/, '绝不允许渲染出 [object Object]')
    assert.doesNotMatch(line, /召喚物|傷害/, '绝不允许残留台服繁体术语')
  }
  assert.ok(lines.some((l) => l.includes('[破裂]') && l.includes('召唤生物的伤害提高 94%')), `应正确标注破裂并汉化：${JSON.stringify(lines)}`)
  assert.ok(lines.some((l) => l.includes('[基底]') && l.includes('召唤生物的伤害提高 30%')), `应正确标注基底并汉化：${JSON.stringify(lines)}`)
  assert.ok(lines.some((l) => l.includes('所有法术主动技能石等级 +1')), `应正确汉化法术技能石：${JSON.stringify(lines)}`)
  assert.ok(lines.some((l) => l.includes('所有召唤生物主动技能石等级 +1')), `应通过内置词典兜底汉化召唤技能石：${JSON.stringify(lines)}`)
  assert.ok(lines.some((l) => l.includes('召唤生物的攻击和施法速度加快 22%')), `应通过内置词典兜底汉化攻施速：${JSON.stringify(lines)}`)
  assert.ok(lines.some((l) => l.includes('[工艺]') && l.includes('使用技能时触发一个插入的法术')), `应正确标注工艺并汉化触发法术：${JSON.stringify(lines)}`)

  // 场景 B：无 listingLocalizer 时走内置兜底汉化，且未知英文安全回退纯字符串
  const fallbackLines = extractQuoteListingSummaryLines({
    item: {
      explicitMods: [
        { description: 'Minions deal 90% increased Damage' },
        { description: 'Some Rare Unmapped Custom Mod +5' }
      ]
    }
  }, { shouldLocalize: true })
  assert.equal(fallbackLines[0], '召唤生物的伤害提高 90%')
  assert.equal(fallbackLines[1], 'Some Rare Unmapped Custom Mod +5')

  // 场景 C（P1-2）：多行复合词缀（触发法术双句 / 双行庄园品质附魔 / 繁体多行含空行）逐行拆译并合并为 ' · '，零换行零中英混排
  const multiLineSummary = extractQuoteListingSummaryLines({
    item: {
      enchantMods: [
        { description: 'Quality does not increase Physical Damage\nGrants 1% increased Elemental Damage per 2% Quality' }
      ],
      craftedMods: [
        { description: 'Trigger a Socketed Spell on Using a Skill, with a 8 second Cooldown\r\n\r\nSpells Triggered this way have 150% more Cost' }
      ],
      explicitMods: [
        '品質不提高物理傷害\r\n  \n增加 15% 召喚物所造成的傷害'
      ]
    }
  }, { listingLocalizer: localizer, shouldLocalize: true })

  assert.equal(multiLineSummary.length, 3)
  for (const line of multiLineSummary) {
    assert.doesNotMatch(line, /[\r\n]/, `挂单词缀行不得残留换行符：${JSON.stringify(line)}`)
    assert.doesNotMatch(line, /[A-Za-z]/, `已覆盖多行复合词缀不得中英混排：${line}`)
    assert.doesNotMatch(line, /召喚物|傷害|品質/, `不得残留繁体字符：${line}`)
  }
  assert.equal(multiLineSummary[0], '[附魔] 品质不提高物理伤害 · 每 2% 品质使元素伤害提高 1%')
  assert.equal(multiLineSummary[1], '品质不提高物理伤害 · 增加 15% 召唤生物所造成的伤害')
  assert.equal(multiLineSummary[2], '[工艺] 使用技能时触发一个插入的法术，冷却时间 8 秒 · 通过这种方式触发的法术消耗总增 150%')
})

test('红队回归（P2-1）：过滤不可折算无效货币且明细严格按单价升序对齐顶部最低直购价（含 dcRate 未就绪纯神圣石场景）', () => {
  const mixedEntries = [
    makeTradeListing('u-invalid-1', 'SellerA', 100, 'invalid_orb'),
    makeTradeListing('u-250', 'SellerB', 250, 'divine'),
    makeTradeListing('u-mirror', 'SellerMirror', 1, 'mirror'),
    makeTradeListing('u-211', 'SellerA', 211, 'divine'), // 同卖家前单为无效货币，不得阻挡其后续有效挂单
    makeTradeListing('u-220', 'SellerC', 220, 'divine'),
    makeTradeListing('u-247', 'SellerD', 247, 'divine')
  ]

  // 1) dcRate 就绪：过滤 invalid_orb 与不可折算货币，listings 按 chaosValue 升序，#1 严格对应最低直购价 211D
  const withRate = computeInstantMarketQuoteSummary(mixedEntries, {
    dcRate: 229,
    statusMode: 'instant'
  })
  assert.equal(withRate.referenceDivine, 211)
  assert.equal(withRate.referenceChaos, 211 * 229)
  assert.equal(withRate.sampleCount, 4)
  assert.deepEqual(
    withRate.listings.map((l) => l.priceAmount),
    [211, 220, 247, 250],
    '明细列表必须剔除无效货币并严格按单价升序排列'
  )
  assert.equal(withRate.listings.some((l) => l.priceCurrency === 'invalid_orb' || l.priceCurrency === 'mirror'), false)

  // 2) dcRate 未就绪（null / 0）：纯神圣石降级分支同样剔除无效货币并按神圣石单价升序排列
  const withoutRate = computeInstantMarketQuoteSummary(mixedEntries, {
    dcRate: null,
    statusMode: 'instant'
  })
  assert.equal(withoutRate.referenceChaos, null)
  assert.equal(withoutRate.referenceDivine, 211)
  assert.equal(withoutRate.sampleCount, 4)
  assert.deepEqual(
    withoutRate.listings.map((l) => l.priceAmount),
    [211, 220, 247, 250]
  )

  // 3) 全为无效货币时返回空明细与 null 参考价
  const onlyInvalid = computeInstantMarketQuoteSummary([
    makeTradeListing('bad-1', 'SellerX', 50, 'invalid_orb')
  ], { dcRate: 200, statusMode: 'instant' })
  assert.equal(onlyInvalid.referenceChaos, null)
  assert.equal(onlyInvalid.referenceDivine, null)
  assert.equal(onlyInvalid.sampleCount, 0)
  assert.deepEqual(onlyInvalid.listings, [])
})

