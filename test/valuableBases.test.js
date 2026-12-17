import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'

import { featureAvailability, serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { FEATURE_CATALOG, featureForRoute } from '../src/features/featureCatalog.js'
import {
  ValuableBasesNinjaClient,
  extractCurrencyRates,
  parseBaseTypeOverview,
  parseClusterJewelOverview,
  parseVariantInfluences
} from '../electron/modules/valuableBases/ninjaClient.js'
import {
  filterAndSortValuableBases,
  getValuableBaseMapper,
  mapValuableBaseEntry
} from '../electron/modules/valuableBases/baseMapper.js'
import {
  BUILTIN_ALT_PRESETS,
  CustomAltPresetRepository,
  normalizeCustomAltPreset
} from '../electron/modules/valuableBases/altPresets.js'
import {
  estimateAlterationCost,
  listNaturalAltModifiersForBase,
  loadCraftingDatasetSync,
  searchAltCraftableBases
} from '../electron/modules/valuableBases/altCostEstimator.js'
import {
  ValuableBasesMarketPricer,
  buildAltComboTradeQuery,
  buildBaseTradeQuery,
  resolveTargetTradeStatFilters,
  summarizeMarketListings
} from '../electron/modules/valuableBases/marketPricing.js'
import { ValuableBasesService } from '../electron/modules/valuableBases/service.js'
import {
  applyAltComboToPresetStore,
  buildItemPresetPatchFromAltCombo
} from '../src/domains/valuableBases/craftTransfer.js'
import {
  buildMarketRateSignature,
  computeEstimatedMargin,
  filterBaseMarketItems,
  formatPrimaryPrice,
  formatSignedPriceDiff,
  formatValuableBasesError,
  resolveMarketEmptyState,
  shouldRefreshAltCombosAfterMarket
} from '../src/domains/valuableBases/formatting.js'

const CN_CATALOG = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const EN_CATALOG = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  }
}

test('双服 serverMode 与 featureCatalog 均开放 valuable-bases 且位于市集与玩法分组', () => {
  assert.equal(featureAvailability('cn', 'valuable-bases').available, true)
  assert.equal(featureAvailability('international', 'valuable-bases').available, true)
  assert.equal(serverContext('cn').capabilities['valuable-bases'].available, true)
  assert.equal(serverContext('international').capabilities['valuable-bases'].available, true)

  const feature = FEATURE_CATALOG.find((item) => item.id === 'valuable-bases')
  assert.ok(feature)
  assert.equal(feature.route, '/valuable-bases')
  assert.equal(feature.icon, 'DataLine')
  assert.equal(feature.group, 'trade')
  assert.equal(featureForRoute('/valuable-bases')?.id, 'valuable-bases')

  // 双服 IPC 门禁放行校验
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  for (const ch of [
    'valuable-bases:get-state',
    'valuable-bases:fetch-market',
    'valuable-bases:list-alt-combos',
    'valuable-bases:check-base-price',
    'valuable-bases:batch-check-alt-combos'
  ]) {
    assert.equal(serverChannelFailure(cnCtx, ch, false), null, `国服应放行 ${ch}`)
    assert.equal(serverChannelFailure(intlCtx, ch, false), null, `国际服应放行 ${ch}`)
  }
  assert.equal(serverChannelFailure(intlCtx, 'valuable-bases:cancel-batch-check', true), null)
  assert.equal(serverChannelFailure(intlCtx, 'valuable-bases:fetch-market', true)?.code, 'SERVER_SWITCHING')
})

test('poe.ninja BaseType / ClusterJewel / Currency 解析与缓存/冷却/网络异常优雅回退', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-ninja-'))
  try {
    let nowMs = 1_700_000_000_000
    let failRequests = false
    let fetchCalls = 0

    const mockFetch = async (url) => {
      fetchCalls += 1
      if (failRequests) throw new Error('simulated offline')
      if (url.includes('/economy/leagues')) {
        return jsonResponse([
          { id: 'Covens', name: 'Covens' },
          { id: 'Hardcore Covens', name: 'Hardcore Covens' },
          { id: 'Standard', name: 'Standard' }
        ])
      }
      if (url.includes('type=BaseType')) {
        return jsonResponse({
          lines: [
            {
              name: 'Twilight Regalia',
              levelRequired: 86,
              variant: 'Shaper/Elder',
              itemType: 'Body Armour',
              chaosValue: 360,
              divineValue: 2,
              listingCount: 18,
              sparkLine: { totalChange: 12.5 },
              detailsId: 'twilight-regalia-86-shaper-elder'
            },
            {
              name: 'Helical Ring',
              levelRequired: 85,
              variant: '',
              itemType: 'Ring',
              chaosValue: 6440,
              divineValue: 35.78,
              listingCount: 300,
              sparkLine: { totalChange: -4.2 },
              detailsId: 'helical-ring-85'
            }
          ]
        })
      }
      if (url.includes('type=ClusterJewel')) {
        return jsonResponse({
          lines: [
            {
              name: 'Minions deal 10% increased Damage',
              baseType: 'Large Cluster Jewel',
              levelRequired: 84,
              variant: '12 passives',
              chaosValue: 2880,
              divineValue: 16,
              listingCount: 600,
              sparkLine: { totalChange: 15.4 },
              detailsId: 'minions-12-84',
              tradeInfo: [
                { mod: 'enchant.stat_3948993189', option: '17' },
                { mod: 'enchant.stat_3086156145', min: 12, max: 12 }
              ]
            }
          ]
        })
      }
      if (url.includes('type=Currency')) {
        return jsonResponse({
          core: { primary: 'chaos', rates: { divine: 1 / 180 } },
          items: [
            { id: 'alteration', name: 'Orb of Alteration' },
            { id: 'augmentation', name: 'Orb of Augmentation' }
          ],
          lines: [
            { id: 'alteration', primaryValue: 0.12 },
            { id: 'augmentation', primaryValue: 0.02 }
          ]
        })
      }
      return jsonResponse({}, 404)
    }

    const client = new ValuableBasesNinjaClient({
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
      now: () => nowMs
    })

    // 1. 首次拉取应自动选择非永久主赛季 Covens
    const first = await client.fetchSnapshot()
    assert.equal(first.league, 'Covens')
    assert.equal(first.fromCache, false)
    assert.equal(first.stale, false)
    assert.equal(first.chaosPerDivine, 180)
    assert.equal(first.currencyRates.alterationChaos, 0.12)
    assert.equal(first.items.length, 3)

    // 2. 15 分钟内正常请求应命中内存缓存（不新增网络请求）
    const callsAfterFirst = fetchCalls
    nowMs += 5 * 60 * 1000
    const second = await client.fetchSnapshot({ league: 'Covens' })
    assert.equal(second.fromCache, true)
    assert.equal(fetchCalls, callsAfterFirst)

    // 3. 30 秒内强制刷新应触发冷却并复用缓存
    nowMs = first.fetchedAt + 10 * 1000
    const cooled = await client.fetchSnapshot({ league: 'Covens', force: true })
    assert.equal(cooled.fromCache, true)
    assert.ok(cooled.cooldownRemainingSec >= 19)

    // 4. 超过 TTL 后如网络异常，应优雅回退旧磁盘/内存缓存并标记 stale: true
    nowMs = first.fetchedAt + 20 * 60 * 1000
    failRequests = true
    const fallback = await client.fetchSnapshot({ league: 'Covens' })
    assert.equal(fallback.fromCache, true)
    assert.equal(fallback.stale, true)
    assert.equal(fallback.items.length, 3)
    assert.ok(fallback.warnings.some((w) => w.includes('回退')))

    // 5. 新实例从磁盘缓存冷启动恢复
    const freshClient = new ValuableBasesNinjaClient({
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
      now: () => first.fetchedAt + 2 * 60 * 1000
    })
    const diskHit = await freshClient.fetchSnapshot({ league: 'Covens' })
    assert.equal(diskHit.fromCache, true)
    assert.equal(diskHit.items.length, 3)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('跨服中文映射与底材筛选排序（护甲/首饰/星团/势力/低样本/中英文搜索）', () => {
  assert.deepEqual(parseVariantInfluences('Shaper/Redeemer'), ['shaper', 'redeemer'])
  assert.deepEqual(parseVariantInfluences(''), [])

  const mapper = getValuableBaseMapper()
  const rawBases = parseBaseTypeOverview({
    lines: [
      { name: 'Helical Ring', levelRequired: 85, variant: '', itemType: 'Ring', chaosValue: 6440, listingCount: 200 },
      { name: 'Twilight Regalia', levelRequired: 86, variant: 'Shaper', itemType: 'Body Armour', chaosValue: 180, listingCount: 20 },
      { name: 'Fishing Rod', levelRequired: 86, variant: '', itemType: 'Fishing Rod', chaosValue: 9000, listingCount: 2 },
      { name: 'Prismatic Tincture', levelRequired: 85, variant: '', itemType: 'Tincture', chaosValue: 40, listingCount: 15 }
    ]
  })
  const rawClusters = parseClusterJewelOverview({
    lines: [
      {
        name: 'Minions deal 10% increased Damage',
        baseType: 'Large Cluster Jewel',
        levelRequired: 84,
        variant: '12 passives',
        chaosValue: 2880,
        listingCount: 500,
        tradeInfo: [
          { mod: 'enchant.stat_3948993189', option: '17' },
          { mod: 'enchant.stat_3086156145', min: 12, max: 12 }
        ]
      }
    ]
  })

  const mapped = [...rawBases, ...rawClusters].map((item) => mapValuableBaseEntry(item, { mapper, chaosPerDivine: 180 }))
  const ring = mapped.find((i) => i.baseTypeEn === 'Helical Ring')
  const armour = mapped.find((i) => i.baseTypeEn === 'Twilight Regalia')
  const rod = mapped.find((i) => i.baseTypeEn === 'Fishing Rod')
  const tincture = mapped.find((i) => i.baseTypeEn === 'Prismatic Tincture')
  const cluster = mapped.find((i) => i.kind === 'clusterJewel')

  assert.equal(ring.baseTypeCn, '螺纹戒指')
  assert.equal(ring.category, 'accessory')
  assert.equal(armour.baseTypeCn, '暮光法衣')
  assert.equal(armour.category, 'armour')
  assert.deepEqual(armour.influenceBadges.map((b) => b.cn), ['塑界者'])
  assert.equal(rod.baseTypeCn, '鱼竿')
  assert.equal(rod.lowConfidence, true)
  assert.equal(tincture.baseTypeCn, '虹彩酊剂')
  assert.equal(cluster.baseTypeCn, '大型星团珠宝')
  assert.equal(cluster.category, 'cluster')
  assert.match(cluster.enchantTextCn, /召唤生物/)

  // 默认隐藏低样本（Fishing Rod listingCount=2 被隐藏）
  const defaultList = filterAndSortValuableBases(mapped, { hideLowConfidence: true })
  assert.equal(defaultList.some((i) => i.baseTypeEn === 'Fishing Rod'), false)
  assert.equal(defaultList[0].baseTypeEn, 'Helical Ring')

  // 无势力过滤 + 中文搜索
  const plainOnly = filterAndSortValuableBases(mapped, { influenceMode: 'none', query: '螺纹' })
  assert.equal(plainOnly.length, 1)
  assert.equal(plainOnly[0].baseTypeCn, '螺纹戒指')

  // 英文搜索星团
  const clusterByEn = filterBaseMarketItems(mapped, { category: 'cluster', query: 'minions' })
  assert.equal(clusterByEn.length, 1)
})

test('全量内置 23 条精选改造词缀组合在国服与国际服真实 dataset.json 中 100% 合法且权重非零', () => {
  assert.ok(BUILTIN_ALT_PRESETS.length >= 15 && BUILTIN_ALT_PRESETS.length <= 30)
  const cnDs = loadCraftingDatasetSync('cn')
  const enDs = loadCraftingDatasetSync('international')
  const prices = { alterationChaos: 0.1, augmentationChaos: 0.02, chaosPerDivine: 150 }

  for (const preset of BUILTIN_ALT_PRESETS) {
    const cnResult = estimateAlterationCost({ dataset: cnDs, ...preset, currencyPrices: prices })
    const enResult = estimateAlterationCost({ dataset: enDs, ...preset, currencyPrices: prices })

    assert.equal(cnResult.valid, true, `国服校验失败 ${preset.id}: ${cnResult.errors?.join(';')}`)
    assert.equal(enResult.valid, true, `国际服校验失败 ${preset.id}: ${enResult.errors?.join(';')}`)
    assert.equal(cnResult.resolvedTargets.length, preset.targets.length)
    assert.equal(enResult.resolvedTargets.length, preset.targets.length)

    for (let i = 0; i < preset.targets.length; i += 1) {
      assert.ok(cnResult.resolvedTargets[i].targetWeight > 0, `${preset.id} 国服目标权重须 > 0`)
      assert.ok(enResult.resolvedTargets[i].targetWeight > 0, `${preset.id} 国际服目标权重须 > 0`)
      assert.ok(cnResult.resolvedTargets[i].requiredLevel <= preset.minItemLevel, `${preset.id} 国服物等超限`)
      assert.ok(enResult.resolvedTargets[i].requiredLevel <= preset.minItemLevel, `${preset.id} 国际服物等超限`)
    }

    assert.equal(
      cnResult.estimate.altAug.expectedAlts,
      enResult.estimate.altAug.expectedAlts,
      `${preset.id} 国服与国际服改造期望石数应一致`
    )
    assert.ok(cnResult.estimate.estimatedChaos > 0)
  }
})

test('改造期望计算：拦截非法同侧双词缀，支持底材搜索与自然词缀池浏览', () => {
  const cnDs = loadCraftingDatasetSync('cn')
  const invalid = estimateAlterationCost({
    dataset: cnDs,
    baseId: 'base:628f5c4217a8591d',
    minItemLevel: 86,
    targets: [
      { groupId: 'DefencesPercent', affixType: 'prefix', cnEffectKey: '该装备的能量护盾提高 #%', minTier: 1 },
      { groupId: 'BaseLocalDefences', affixType: 'prefix', cnEffectKey: '+# 最大能量护盾', minTier: 1 }
    ]
  })
  assert.equal(invalid.valid, false)
  assert.ok(invalid.errors.some((e) => e.includes('两条前缀')))

  const foundBases = searchAltCraftableBases(cnDs, { query: '水银药剂' })
  assert.ok(foundBases.some((b) => b.baseNameEn === 'Quicksilver Flask'))

  const mods = listNaturalAltModifiersForBase(cnDs, { baseId: 'base:36d8f3fb40da074f', itemLevel: 85 })
  assert.ok(mods.prefixes.length > 0)
  assert.ok(mods.suffixes.length > 0)
})

test('自定义改造组合持久化 CRUD 与非法同侧校验', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-custom-'))
  try {
    assert.throws(() => normalizeCustomAltPreset({
      baseId: 'base:1',
      baseNameCn: '暮光法衣',
      minItemLevel: 86,
      targets: [
        { groupId: 'A', affixType: 'prefix', cnEffectKey: 'P1' },
        { groupId: 'B', affixType: 'prefix', cnEffectKey: 'P2' }
      ]
    }), /1 条前缀与 1 条后缀/)

    const repo = new CustomAltPresetRepository(path.join(tmpDir, 'custom.json'))
    const saved = await repo.save({
      title: '我的 86 脊弓',
      baseId: 'base:9f48f46cdd9a55ba',
      baseNameCn: '脊弓',
      baseNameEn: 'Spine Bow',
      minItemLevel: 86,
      targets: [{ groupId: 'AdditionalArrows', affixType: 'suffix', cnEffectKey: '弓类攻击发射 # 支额外箭矢', minTier: 1 }]
    })
    assert.ok(saved.id)
    assert.equal((await repo.list()).length, 1)

    const reloaded = new CustomAltPresetRepository(path.join(tmpDir, 'custom.json'))
    assert.equal((await reloaded.list())[0].title, '我的 86 脊弓')

    assert.equal(await reloaded.remove(saved.id), true)
    assert.equal((await reloaded.list()).length, 0)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('官方市集查询 payload 构建：裸底材/势力/星团及全量 23 条改造组合在双服 catalog 中均可生成有效 stat filter', () => {
  // 1. 势力底材查询（国服中文 type + 国际服英文 type）
  const cnBaseQuery = buildBaseTradeQuery({
    serverId: 'cn',
    entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['shaper', 'elder'] }
  })
  assert.equal(cnBaseQuery.query.type, '暮光法衣')
  assert.equal(cnBaseQuery.query.filters.type_filters.filters.ilvl.min, 86)
  assert.equal(cnBaseQuery.query.filters.misc_filters.filters.shaper_item.option, 'true')
  assert.equal(cnBaseQuery.query.filters.misc_filters.filters.elder_item.option, 'true')

  // 2. 星团珠宝查询
  const clusterQuery = buildBaseTradeQuery({
    serverId: 'international',
    entry: { kind: 'clusterJewel', baseTypeCn: '大型星团珠宝', baseTypeEn: 'Large Cluster Jewel', itemLevel: 84, passiveCount: 12, enchantOptionId: '17' }
  })
  assert.equal(clusterQuery.query.type, 'Large Cluster Jewel')
  assert.equal(clusterQuery.query.stats[0].filters.length, 2)
  assert.equal(clusterQuery.query.stats[0].filters[0].id, 'enchant.stat_3948993189')
  assert.equal(clusterQuery.query.stats[0].filters[1].value.min, 12)

  // 3. 全量 23 条改造组合双服 Trade stat ID 映射
  const cnDs = loadCraftingDatasetSync('cn')
  const enDs = loadCraftingDatasetSync('international')
  for (const preset of BUILTIN_ALT_PRESETS) {
    const cnEst = estimateAlterationCost({ dataset: cnDs, ...preset })
    const enEst = estimateAlterationCost({ dataset: enDs, ...preset })
    const cnBuilt = buildAltComboTradeQuery({
      combo: preset,
      resolvedTargets: cnEst.resolvedTargets,
      catalog: CN_CATALOG,
      serverId: 'cn',
      itemClass: cnEst.base.itemClass
    })
    const enBuilt = buildAltComboTradeQuery({
      combo: preset,
      resolvedTargets: enEst.resolvedTargets,
      catalog: EN_CATALOG,
      serverId: 'international',
      itemClass: enEst.base.itemClass
    })
    assert.ok(cnBuilt.statFilters.length >= preset.targets.length, `国服 stat 映射缺失: ${preset.id}`)
    assert.ok(enBuilt.statFilters.length >= preset.targets.length, `国际服 stat 映射缺失: ${preset.id}`)
    assert.equal(cnBuilt.payload.query.type, preset.baseNameCn)
    assert.equal(enBuilt.payload.query.type, preset.baseNameEn)
    assert.equal(cnBuilt.payload.query.filters.type_filters.filters.rarity.option, 'magic')
  }
})

test('市集挂单中位数汇总、批量核价限流队列与中途取消机制', async () => {
  const summary = summarizeMarketListings([
    { id: '1', listing: { price: { amount: 1, currency: 'divine' }, account: { name: 'a' } }, item: { ilvl: 86 } },
    { id: '2', listing: { price: { amount: 220, currency: 'chaos' }, account: { name: 'b' } }, item: { ilvl: 86 } },
    { id: '3', listing: { price: { amount: 180, currency: 'chaos' }, account: { name: 'self' } }, item: { ilvl: 86 } }, // 自己挂单应跳过
    { id: '4', listing: { price: { amount: 2, currency: 'divine' }, account: { name: 'c' } }, item: { ilvl: 86 } }
  ], { accountName: 'self', chaosPerDivine: 180, total: 12, tradeUrl: 'https://poe.game.qq.com/trade/search/S28/abc123' })

  assert.equal(summary.sampleCount, 3)
  assert.equal(summary.medianChaos, 220)
  assert.equal(summary.minChaos, 180)
  assert.equal(summary.maxChaos, 360)

  const margin = computeEstimatedMargin(summary, { estimatedChaos: 120 }, 180)
  assert.equal(margin.diffChaos, 100)
  assert.equal(margin.profitable, true)
  assert.equal(formatPrimaryPrice(360, 180, 'auto'), '2 D')

  // 批量核价与中途取消验证
  let searchCount = 0
  const fakeClient = {
    getRecommendedDelayMs: () => 50,
    search: async () => {
      searchCount += 1
      return { id: `q${searchCount}`, total: 3, result: ['id1'] }
    },
    fetch: async () => ({
      result: [{ id: 'id1', listing: { price: { amount: 100, currency: 'chaos' }, account: { name: 'seller1' } }, item: { ilvl: 85 } }]
    })
  }
  const pricer = new ValuableBasesMarketPricer({
    client: fakeClient,
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    getAuthStatus: () => ({ authenticated: true, league: 'S28', accountName: 'me' }),
    getCatalog: () => CN_CATALOG,
    waitImpl: async (_ms, signal) => {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
    }
  })

  const cnDs = loadCraftingDatasetSync('cn')
  const batchItems = BUILTIN_ALT_PRESETS.slice(0, 3).map((combo) => {
    const est = estimateAlterationCost({ dataset: cnDs, ...combo })
    return { combo, resolvedTargets: est.resolvedTargets, itemClass: est.base.itemClass }
  })

  const events = []
  const batchResult = await pricer.runBatchAltChecks({
    items: batchItems,
    rarityMode: 'magic',
    chaosPerDivine: 180,
    onProgress: (ev) => {
      events.push(ev)
      if (ev.current === 1 && ev.running) pricer.cancelBatch()
    }
  })
  assert.equal(batchResult.cancelled, true)
  assert.equal(batchResult.completed, 1)
  assert.equal(Object.keys(batchResult.results).length, 1)
  assert.equal(events.at(-1).running, false)
})

test('一键去洗装：生成 /items 兼容目录词缀并独立建预设，不覆盖用户原有预设', () => {
  const cnDs = loadCraftingDatasetSync('cn')
  const preset = BUILTIN_ALT_PRESETS.find((p) => p.id === 'builtin:quicksilver-flask-effect-ms')
  const evaluated = estimateAlterationCost({ dataset: cnDs, ...preset })
  const combo = { ...preset, resolvedTargets: evaluated.resolvedTargets, estimate: evaluated.estimate }

  const patch = buildItemPresetPatchFromAltCombo(combo, { serverId: 'cn' })
  assert.equal(patch.moduleTwo.enabled, true)
  assert.equal(patch.moduleTwo.mode, 'alteration')
  assert.equal(patch.moduleTwo.enableAugmentation, true)
  assert.equal(patch.conditionCount, 2)
  assert.equal(patch.moduleTwo.affixGroups[0].requiredAffixes.length, 2)
  assert.equal(patch.moduleTwo.affixGroups[0].requiredAffixes[0].kind, 'catalog')

  // 模拟 Pinia presetStore
  const existingUserPreset = { id: 'user_1', name: '我的毕业手套', moduleTwo: { enabled: true, mode: 'chaos', affixGroups: [] } }
  const storeState = {
    itemPresets: [{ id: 'default', name: '默认预设', moduleTwo: {} }, existingUserPreset],
    currentId: 'user_1',
    craftingKind: 'essence'
  }
  const fakeStore = {
    get itemPresets() { return storeState.itemPresets },
    addItemPreset(name) {
      const created = { id: `preset_${storeState.itemPresets.length}`, name, moduleTwo: {} }
      storeState.itemPresets.push(created)
      storeState.currentId = created.id
      return created
    },
    switchItemPreset(id) { storeState.currentId = id },
    updateCurrentItemPreset(updates) {
      const idx = storeState.itemPresets.findIndex((p) => p.id === storeState.currentId)
      storeState.itemPresets[idx] = { ...storeState.itemPresets[idx], ...updates }
    },
    setItemCraftingKind(kind) { storeState.craftingKind = kind }
  }

  const firstApply = applyAltComboToPresetStore(combo, fakeStore, { serverId: 'cn' })
  assert.equal(firstApply.created, true)
  assert.equal(storeState.craftingKind, 'general')
  assert.equal(storeState.itemPresets.length, 3)
  assert.equal(existingUserPreset.moduleTwo.mode, 'chaos', '不应覆盖破坏用户原有预设')

  // 第二次点击同一组合应复用同名专用预设，避免预设无限膨胀
  const secondApply = applyAltComboToPresetStore(combo, fakeStore, { serverId: 'cn' })
  assert.equal(secondApply.created, false)
  assert.equal(secondApply.presetId, firstApply.presetId)
  assert.equal(storeState.itemPresets.length, 3)
})

test('ValuableBasesService 集成：双服状态、列表估算与外链安全校验', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-svc-'))
  try {
    const svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      fetchImpl: async () => jsonResponse([{ id: 'Covens', name: 'Covens' }])
    })
    const state = await svc.getState()
    assert.equal(state.serverId, 'cn')
    assert.equal(state.defaultNinjaLeague, 'Covens')
    assert.equal(state.leaguesFallback, false)
    const combos = await svc.listAltCombos()
    assert.equal(combos.items.length, BUILTIN_ALT_PRESETS.length)
    assert.ok(combos.items.every((item) => item.valid))
    await assert.rejects(() => svc.openTradeUrl('https://evil.example.com/trade/1'), /仅允许打开官方市集链接/)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('poe.ninja 赛季列表降级链路（index-state 与官网 leagues）与超时重试/防残缺缓存污染', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-resilience-'))
  try {
    // 1. /economy/leagues 失败时自动回退 /poe1/api/data/index-state，仍准确选中主挑战赛季 Covens
    const indexStateClient = new ValuableBasesNinjaClient({
      cacheDir: path.join(tmpDir, 'index-state'),
      retryDelayMs: 0,
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse({}, 503)
        if (url.includes('/poe1/api/data/index-state')) {
          return jsonResponse({
            economyLeagues: [
              { name: 'Covens', url: 'covens', displayName: 'Covens', isPrivate: false },
              { name: 'Hardcore Covens', url: 'covenshc', displayName: 'Hardcore Covens', isPrivate: false },
              { name: 'Standard', url: 'standard', displayName: 'Standard', isPrivate: false }
            ]
          })
        }
        return jsonResponse({}, 404)
      }
    })
    const indexLeagues = await indexStateClient.listLeaguesDetailed()
    assert.equal(indexLeagues.fromFallback, false)
    assert.equal(indexLeagues.items[0].id, 'Covens')

    // 2. 两个 poe.ninja 赛季接口均失败时，自动回退官网 pathofexile.com/api/leagues 并过滤 SSF/Ruthless
    const officialFallbackClient = new ValuableBasesNinjaClient({
      cacheDir: path.join(tmpDir, 'official'),
      retryDelayMs: 0,
      fetchImpl: async (url) => {
        if (url.includes('poe.ninja')) throw new Error('ninja edge timeout')
        if (url.includes('pathofexile.com/api/leagues')) {
          return jsonResponse([
            { id: 'Standard', name: 'Standard' },
            { id: 'Solo Self-Found', name: 'Solo Self-Found' },
            { id: 'SSF Covens', name: 'SSF Covens' },
            { id: 'Ruthless Covens', name: 'Ruthless Covens' },
            { id: 'Covens', name: 'Covens' },
            { id: 'Hardcore Covens', name: 'Hardcore Covens' }
          ])
        }
        return jsonResponse({}, 404)
      }
    })
    const officialLeagues = await officialFallbackClient.listLeaguesDetailed()
    assert.equal(officialLeagues.fromFallback, false)
    assert.equal(officialLeagues.items.some((l) => /ssf|ruthless/i.test(l.id)), false)
    assert.equal(officialLeagues.items.some((l) => l.id === 'Covens'), true)

    // 3. BaseType 首次超时自动重试成功，且不会把内部超时误判为用户 AbortError
    let baseAttempts = 0
    const retryClient = new ValuableBasesNinjaClient({
      cacheDir: path.join(tmpDir, 'retry'),
      overviewTimeoutMs: 40,
      requestTimeoutMs: 200,
      overviewRetries: 1,
      retryDelayMs: 5,
      fetchImpl: async (url, { signal } = {}) => {
        if (url.includes('/economy/leagues')) {
          return jsonResponse([{ id: 'Covens', name: 'Covens' }, { id: 'Standard', name: 'Standard' }])
        }
        if (url.includes('type=BaseType')) {
          baseAttempts += 1
          if (baseAttempts === 1) {
            // 模拟挂起直至内部超时触发 AbortController.abort()
            await new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
            })
          }
          return jsonResponse({
            lines: [{ name: 'Champion Kite Shield', levelRequired: 86, variant: 'Shaper/Redeemer', itemType: 'Shield', chaosValue: 2610 * 256, divineValue: 2610, listingCount: 6 }]
          })
        }
        if (url.includes('type=ClusterJewel')) {
          return jsonResponse({
            lines: [{ name: 'Minions deal 10% increased Damage', baseType: 'Large Cluster Jewel', levelRequired: 84, variant: '12 passives', chaosValue: 5132, divineValue: 20, listingCount: 593 }]
          })
        }
        if (url.includes('type=Currency')) {
          return jsonResponse({ core: { primary: 'chaos', rates: { divine: 0.003897 } }, items: [], lines: [] })
        }
        return jsonResponse({}, 404)
      }
    })
    const retried = await retryClient.fetchSnapshot()
    assert.equal(baseAttempts, 2)
    assert.equal(retried.league, 'Covens')
    assert.equal(retried.stats.baseTypeCount, 1)
    assert.equal(retried.stats.clusterJewelCount, 1)
    assert.ok(retried.chaosPerDivine > 250)

    // 4. 若 BaseType 彻底失败而仅 ClusterJewel 成功，不得把 0 条裸底材的残缺快照写入磁盘缓存
    const partialCacheDir = path.join(tmpDir, 'partial')
    const partialClient = new ValuableBasesNinjaClient({
      cacheDir: partialCacheDir,
      overviewRetries: 0,
      retryDelayMs: 0,
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse([{ id: 'Covens', name: 'Covens' }])
        if (url.includes('type=BaseType')) throw new Error('ETIMEDOUT')
        if (url.includes('type=ClusterJewel')) {
          return jsonResponse({
            lines: [{ name: 'Minions deal 10% increased Damage', baseType: 'Large Cluster Jewel', levelRequired: 84, variant: '12 passives', chaosValue: 5132, listingCount: 593 }]
          })
        }
        return jsonResponse({ core: { primary: 'chaos', rates: { divine: 0.004 } }, items: [], lines: [] })
      }
    })
    const partialSnap = await partialClient.fetchSnapshot()
    assert.equal(partialSnap.partial, true)
    assert.equal(partialSnap.stats.baseTypeCount, 0)
    assert.equal(partialSnap.stats.clusterJewelCount, 1)
    assert.equal(await partialClient.loadCachedSnapshot('Covens'), null, '残缺 0 底材快照不应写入长效缓存')

    // 5. 全链路失败时抛出含具体原因的 POE_NINJA_UNAVAILABLE，而非静默返回空数组
    const offlineClient = new ValuableBasesNinjaClient({
      cacheDir: path.join(tmpDir, 'offline'),
      overviewRetries: 0,
      retryDelayMs: 0,
      fetchImpl: async () => { throw new Error('ECONNREFUSED 127.0.0.1:7897') }
    })
    await assert.rejects(
      () => offlineClient.fetchSnapshot(),
      (err) => err?.code === 'POE_NINJA_UNAVAILABLE' && /ECONNREFUSED/.test(err.message)
    )
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('前端异常文案与表格空状态判定：网络报错/主进程未就绪/0条原始数据绝不误导为筛选无匹配', () => {
  const ipcMsg = formatValuableBasesError(
    new Error("Error invoking remote method 'valuable-bases:get-state': Error: No handler registered for 'valuable-bases:get-state'")
  )
  assert.match(ipcMsg, /重启客户端/)

  const errState = resolveMarketEmptyState({
    loading: false,
    error: '无法从 poe.ninja 获取行情（请求超时）',
    hasLoaded: true,
    totalItems: 0,
    filteredItems: 0,
    league: 'Covens'
  })
  assert.equal(errState.kind, 'error')
  assert.equal(errState.showRetry, true)
  assert.equal(errState.showResetFilters, false)
  assert.doesNotMatch(errState.title + errState.description, /当前筛选条件下暂无匹配底材/)

  const noDataState = resolveMarketEmptyState({
    loading: false,
    error: '',
    hasLoaded: true,
    totalItems: 0,
    filteredItems: 0,
    league: 'Covens'
  })
  assert.equal(noDataState.kind, 'no-data')
  assert.equal(noDataState.showRetry, true)
  assert.match(noDataState.title, /Covens/)

  const filteredState = resolveMarketEmptyState({
    loading: false,
    error: '',
    hasLoaded: true,
    totalItems: 17215,
    filteredItems: 0,
    league: 'Covens'
  })
  assert.equal(filteredState.kind, 'filtered-empty')
  assert.equal(filteredState.showResetFilters, true)
  assert.match(filteredState.title, /当前筛选条件下暂无匹配底材/)
})

test('P0 #1: 真实 PoeCnAuthService.getStatus() 无 league 字段时，从赛季注入源/priceCheckService 读取并严格隔离双服赛季', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-p0-league-'))
  try {
    const searchCalls = []
    const fakeTradeClient = {
      getRecommendedDelayMs: () => 10,
      search: async (league, payload) => {
        searchCalls.push({ league, payload })
        return { id: `q-${searchCalls.length}`, total: 2, result: ['id1'] }
      },
      fetch: async () => ({
        result: [{ id: 'id1', listing: { price: { amount: 120, currency: 'chaos' }, account: { name: 'seller1' } }, item: { ilvl: 86 } }]
      })
    }

    // 1. 国服真实 PoeCnAuthService.getStatus() 不含 league 字段，通过 getLeague / priceCheckService 读取 S28
    let cnAccountLeague = 'S28'
    const cnService = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cn-cache'),
      customPresetsFile: path.join(tmpDir, 'cn-custom.json'),
      tradeClient: fakeTradeClient,
      auth: {
        server: { id: 'cn' },
        getStatus: () => ({ authenticated: true, mode: 'web', accountName: 'CnExile' })
      },
      priceCheckService: {
        serverMode: () => 'cn',
        catalog: CN_CATALOG,
        getStatus: () => ({ league: 'S27' })
      },
      getLeague: (realm) => (realm === 'cn' ? cnAccountLeague : ''),
      fetchImpl: async () => jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
    })
    cnService.pricer.waitImpl = async () => {}

    const cnState = await cnService.getState()
    assert.equal(cnState.auth.authenticated, true)
    assert.equal(cnState.auth.accountName, 'CnExile')
    assert.equal(cnState.auth.league, 'S28')
    assert.equal(cnState.defaultNinjaLeague, 'Mirage')
    // 跨服请求 getState('international') 不得把国服 S28 泄漏给国际服
    const crossState = await cnService.getState('international')
    assert.equal(crossState.auth.league, '')
    assert.equal(crossState.auth.authenticated, false)

    // 单条裸底材核价
    const baseQuote = await cnService.checkBaseMarketPrice({
      entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: [] }
    })
    assert.equal(baseQuote.medianChaos, 120)
    assert.equal(searchCalls.at(-1).league, 'S28')

    // Tab 2 单条改造组合核价
    const comboId = BUILTIN_ALT_PRESETS[0].id
    const altQuote = await cnService.checkAltComboMarketPrice({ comboId, rarityMode: 'magic' })
    assert.equal(altQuote.medianChaos, 120)
    assert.equal(searchCalls.at(-1).league, 'S28')

    // Tab 2 批量核价
    const batchRes = await cnService.batchCheckAltCombos({ comboIds: [BUILTIN_ALT_PRESETS[0].id, BUILTIN_ALT_PRESETS[1].id] })
    assert.equal(Object.keys(batchRes.results).length, 2)
    assert.equal(searchCalls.at(-1).league, 'S28')

    // 显式清空账号赛季后，不得回落旧的 priceCheckService('S27') 或 poe.ninja('Mirage')
    cnAccountLeague = ''
    const clearedState = await cnService.getState()
    assert.equal(clearedState.auth.league, '')
    await assert.rejects(
      () => cnService.checkBaseMarketPrice({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: [] } }),
      /选择国服赛季/
    )

    // 2. 国际服通过 priceCheckService.getStatus().league 读取 Mirage，且无须 auth.league 字段
    const intlService = new ValuableBasesService({
      server: { id: 'international' },
      cacheDir: path.join(tmpDir, 'intl-cache'),
      customPresetsFile: path.join(tmpDir, 'intl-custom.json'),
      tradeClient: fakeTradeClient,
      auth: {
        server: { id: 'international' },
        getStatus: () => ({ authenticated: false, mode: null, accountName: '' })
      },
      priceCheckService: {
        serverMode: () => 'international',
        catalog: EN_CATALOG,
        getStatus: () => ({ league: 'Mirage' })
      },
      fetchImpl: async () => jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
    })
    intlService.pricer.waitImpl = async () => {}

    const intlState = await intlService.getState()
    assert.equal(intlState.auth.league, 'Mirage')
    await intlService.checkBaseMarketPrice({
      entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: [] }
    })
    assert.equal(searchCalls.at(-1).league, 'Mirage')

    // 3. 跨服错配保护：国际服服务绝不读取国服 priceCheckService('S28')；国服服务绝不读取国际服 priceCheckService('Mirage')
    const mismatchedIntl = new ValuableBasesService({
      server: { id: 'international' },
      cacheDir: path.join(tmpDir, 'mis-intl'),
      customPresetsFile: path.join(tmpDir, 'mis-intl.json'),
      tradeClient: fakeTradeClient,
      auth: { server: { id: 'international' }, getStatus: () => ({ authenticated: true, mode: 'web', accountName: 'IntlExile' }) },
      priceCheckService: { serverMode: () => 'cn', catalog: CN_CATALOG, getStatus: () => ({ league: 'S28' }) },
      fetchImpl: async () => jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
    })
    assert.equal((await mismatchedIntl.getState()).auth.league, '')
    assert.throws(() => mismatchedIntl.pricer.resolveLeagueAndAccount(), /选择国际服赛季/)
    assert.throws(() => mismatchedIntl.pricer.resolveLeagueAndAccount('cn'), /跨服核价/)

    const mismatchedCn = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'mis-cn'),
      customPresetsFile: path.join(tmpDir, 'mis-cn.json'),
      tradeClient: fakeTradeClient,
      auth: { server: { id: 'cn' }, getStatus: () => ({ authenticated: true, mode: 'web', accountName: 'CnExile' }) },
      priceCheckService: { serverMode: () => 'international', catalog: EN_CATALOG, getStatus: () => ({ league: 'Mirage' }) },
      fetchImpl: async () => jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
    })
    assert.equal((await mismatchedCn.getState()).auth.league, '')

    // 4. 向后兼容回退：未注入 getLeague/priceCheckService 时仍兼容 auth.getStatus().league
    const legacyService = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'legacy'),
      customPresetsFile: path.join(tmpDir, 'legacy.json'),
      tradeClient: fakeTradeClient,
      auth: { getStatus: () => ({ authenticated: true, league: 'S29', accountName: 'LegacyUser' }) },
      fetchImpl: async () => jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
    })
    assert.equal((await legacyService.getState()).auth.league, 'S29')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('P2 #5: 亏损差价补负号格式化与国际服首屏行情汇率联动刷新防循环', async () => {
  // 1. 正负/零/非法差价格式化
  assert.equal(formatSignedPriceDiff(100, 180, 'auto'), '+100 C')
  assert.equal(formatSignedPriceDiff(-100, 180, 'auto'), '-100 C')
  assert.equal(formatSignedPriceDiff(-360, 180, 'auto'), '-2 D')
  assert.equal(formatSignedPriceDiff(360, 180, 'auto'), '+2 D')
  assert.equal(formatSignedPriceDiff(0, 180, 'auto'), '0 C')
  assert.equal(formatSignedPriceDiff(Number.NaN, 180, 'auto'), '--')

  const lossMargin = computeEstimatedMargin({ medianChaos: 80 }, { estimatedChaos: 200 }, 180)
  assert.equal(lossMargin.diffChaos, -120)
  assert.equal(lossMargin.profitable, false)
  assert.equal(formatSignedPriceDiff(lossMargin.diffChaos, 180, 'auto'), '-120 C')

  // 2. 国际服首屏并行加载竞态：listAltCombos 先于 fetchBaseMarket 返回静态兜底汇率，行情到达后应触发同步刷新且相同汇率不循环
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-p2-rates-'))
  try {
    const svc = new ValuableBasesService({
      server: { id: 'international' },
      cacheDir: path.join(tmpDir, 'cache'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse([{ id: 'Mirage', name: 'Mirage' }])
        if (url.includes('type=BaseType')) {
          return jsonResponse({
            lines: [{ name: 'Twilight Regalia', levelRequired: 86, variant: '', itemType: 'Body Armour', chaosValue: 200, listingCount: 25 }]
          })
        }
        if (url.includes('type=ClusterJewel')) return jsonResponse({ lines: [] })
        if (url.includes('type=Currency')) {
          return jsonResponse({
            core: { primary: 'chaos', rates: { divine: 1 / 220 } },
            items: [
              { id: 'alteration', name: 'Orb of Alteration' },
              { id: 'augmentation', name: 'Orb of Augmentation' }
            ],
            lines: [
              { id: 'alteration', primaryValue: 0.25 },
              { id: 'augmentation', primaryValue: 0.05 }
            ]
          })
        }
        return jsonResponse({}, 404)
      }
    })

    // 行情尚未返回时先调用 listAltCombos -> 静态兜底
    const beforeMarket = await svc.listAltCombos()
    assert.equal(beforeMarket.currencyPrices.source, 'fallback')
    assert.equal(beforeMarket.currencyPrices.alterationChaos, 0.1)

    // 行情返回真实汇率
    const market = await svc.fetchBaseMarket()
    assert.equal(shouldRefreshAltCombosAfterMarket(beforeMarket.currencyPrices, market), true)
    const sig1 = buildMarketRateSignature(market)
    assert.ok(sig1.length > 0)

    // 联动刷新后采用 poe.ninja 真实汇率，期望成本同步变化
    const afterMarket = await svc.listAltCombos()
    assert.equal(afterMarket.currencyPrices.source, 'poe.ninja')
    assert.equal(afterMarket.currencyPrices.alterationChaos, 0.25)
    assert.equal(afterMarket.currencyPrices.augmentationChaos, 0.05)
    assert.equal(afterMarket.currencyPrices.chaosPerDivine, 220)
    assert.ok(afterMarket.items[0].estimate.estimatedChaos > beforeMarket.items[0].estimate.estimatedChaos)

    // 汇率未变化时不再重复刷新（防止循环）
    assert.equal(shouldRefreshAltCombosAfterMarket(afterMarket.currencyPrices, market), false)
    // 切换赛季或汇率变动时再次触发刷新
    assert.equal(
      shouldRefreshAltCombosAfterMarket(afterMarket.currencyPrices, {
        chaosPerDivine: 250,
        currencyRates: { chaosPerDivine: 250, alterationChaos: 0.3, augmentationChaos: 0.05 }
      }),
      true
    )
    // 国服专属通货源不受 poe.ninja 国际服行情覆盖
    assert.equal(
      shouldRefreshAltCombosAfterMarket({ source: 'cn-currency', chaosPerDivine: 160, alterationChaos: 0.08, augmentationChaos: 0.02 }, market),
      false
    )
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('底材核价旁路按武器/护甲/药剂分域消歧并在国服严格过滤 international 独有词缀', () => {
  // 1. 手套（护甲域）上的攻速必须选全局 stat_681332047，不得误选武器本地 stat_210067635
  const glovesAs = resolveTargetTradeStatFilters(
    { groupId: 'IncreasedAttackSpeed', effectKey: '攻击速度加快 #%', minValues: [15] },
    { catalog: CN_CATALOG, itemClass: 'Gloves' }
  )
  assert.equal(glovesAs[0]?.id, 'explicit.stat_681332047')

  // 2. 武器（单手剑）上的攻速必须选武器本地 stat_210067635
  const swordAs = resolveTargetTradeStatFilters(
    { groupId: 'IncreasedAttackSpeed', effectKey: '攻击速度加快 #%', minValues: [25] },
    { catalog: CN_CATALOG, itemClass: 'OneHandSword' }
  )
  assert.equal(swordAs[0]?.id, 'explicit.stat_210067635')

  // 3. 胸甲（护甲域）上的护甲/能量护盾百分比选护甲本地 stat_4015621042
  const chestEs = resolveTargetTradeStatFilters(
    { groupId: 'DefencesPercent', effectKey: '该装备的能量护盾提高 #%', minValues: [100] },
    { catalog: CN_CATALOG, itemClass: 'BodyArmour' }
  )
  assert.equal(chestEs[0]?.id, 'explicit.stat_4015621042')

  // 4. 国服目录若人为混入 availability: 'international' 条目，resolveTargetTradeStatFilters 必须忽略
  const syntheticCnCatalog = {
    provider: 'poe-cn',
    stats: [
      { label: '国际服测试词缀 #', availability: 'international', matchers: ['国际服测试词缀 #'], ids: { explicit: 'explicit.stat_999111' } },
      { label: '国服测试词缀 #', availability: 'both', matchers: ['国服测试词缀 #'], ids: { explicit: 'explicit.stat_999222' } }
    ]
  }
  assert.deepEqual(
    resolveTargetTradeStatFilters({ groupId: 'Test', effectKey: '国际服测试词缀 #' }, { catalog: syntheticCnCatalog, itemClass: 'Ring' }),
    []
  )
  assert.equal(
    resolveTargetTradeStatFilters({ groupId: 'Test', effectKey: '国服测试词缀 #' }, { catalog: syntheticCnCatalog, itemClass: 'Ring' })[0]?.id,
    'explicit.stat_999222'
  )

  // 5. P1-3：英文复数 itemClass（Staves / Warstaves / Body Armours / Helmets / Shields）正确分域
  assert.equal(
    resolveTargetTradeStatFilters(
      { groupId: 'IncreasedAttackSpeed', effectKey: '#% increased Attack Speed', minValues: [20] },
      { catalog: EN_CATALOG, itemClass: 'Staves' }
    )[0]?.id,
    'explicit.stat_210067635'
  )
  assert.equal(
    resolveTargetTradeStatFilters(
      { groupId: 'IncreasedAttackSpeed', effectKey: '#% increased Attack Speed', minValues: [20] },
      { catalog: EN_CATALOG, itemClass: 'Warstaves' }
    )[0]?.id,
    'explicit.stat_210067635'
  )
  assert.equal(
    resolveTargetTradeStatFilters(
      { groupId: 'DefencesPercent', effectKey: '#% increased Energy Shield', minValues: [100] },
      { catalog: EN_CATALOG, itemClass: 'Body Armours' }
    )[0]?.id,
    'explicit.stat_4015621042'
  )

  // 6. P2-3：国际服命中 negatedMatchers（reduced 词缀）时正确生成 { max: -n } 而非 { min: n }
  const reducedAttr = resolveTargetTradeStatFilters(
    { groupId: 'AttributeRequirements', effectKey: '#% reduced Attribute Requirements', minValues: [18] },
    { catalog: EN_CATALOG, itemClass: 'Body Armours' }
  )
  assert.equal(reducedAttr[0]?.id, 'explicit.stat_3639275092')
  assert.deepEqual(reducedAttr[0]?.value, { max: -18 })
})
