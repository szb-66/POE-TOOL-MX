import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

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
  getValuableBaseMapperAsync,
  mapValuableBaseEntry,
  resolveBaseIconFromMapper
} from '../electron/modules/valuableBases/baseMapper.js'
import {
  BUILTIN_ALT_PRESETS,
  CustomAltPresetRepository,
  normalizeCustomAltPreset
} from '../electron/modules/valuableBases/altPresets.js'
import {
  estimateAlterationCost,
  listNaturalAltModifiersForBase,
  loadCraftingDatasetAsync,
  loadCraftingDatasetSync,
  searchAltCraftableBases
} from '../electron/modules/valuableBases/altCostEstimator.js'
import {
  ValuableBasesMarketPricer,
  buildAltComboTradeQuery,
  buildBaseTradeQuery,
  buildCleanBaseTradeQuery,
  resolveTargetTradeStatFilters,
  resolveTradeStatusOption,
  summarizeMarketListings
} from '../electron/modules/valuableBases/marketPricing.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import { ValuableBasesService, buildNinjaBaseIconMap } from '../electron/modules/valuableBases/service.js'
import { CraftingDataRepository, DEFAULT_BUILTIN_ROOT, DEFAULT_INTERNATIONAL_BUILTIN_ROOT } from '../electron/modules/crafting/dataRepository.js'
import { TradeBrowserWindowManager, isAllowedOfficialTradeUrl } from '../electron/modules/window/tradeBrowserWindow.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import {
  applyAltComboToPresetStore,
  buildItemPresetPatchFromAltCombo
} from '../src/domains/valuableBases/craftTransfer.js'
import {
  buildBaseMarketNoticeText,
  buildMarketBaseIconLookup,
  buildMarketRateSignature,
  classifyMarketQuoteError,
  computeEstimatedMargin,
  countBaseRowsWithCnRealPrice,
  filterBaseMarketItems,
  formatPrimaryPrice,
  formatSignedPriceDiff,
  formatValuableBasesError,
  resolveAltComboIconCandidates,
  resolveAltComboPlaceholderKind,
  resolveBaseRowEffectivePrice,
  resolveCnBaseChaosPerDivine,
  resolveMarketEmptyState,
  resolveMarketQuoteChaos,
  resolveValuableBasesChaosPerDivine,
  shouldRefreshAltCombosAfterMarket,
  sortAltComboRows
} from '../src/domains/valuableBases/formatting.js'
import { matchAffixes } from '../electron/modules/item/matcher.js'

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

test('官方市集查询 payload 构建：裸底材/势力/星团及全量 23 条改造组合在双服 catalog 中均可生成有效 type 与 stat filter', () => {
  const cnBaseTypes = new Set((CN_CATALOG.items || []).map((i) => i.baseType).filter(Boolean))
  const enBaseTypes = new Set((EN_CATALOG.items || []).map((i) => i.baseType).filter(Boolean))
  const collectStatIds = (catalog, type) => {
    const ids = new Set()
    for (const s of catalog.stats || []) {
      const raw = s?.ids?.[type]
      for (const id of Array.isArray(raw) ? raw : (raw ? [raw] : [])) ids.add(id)
    }
    return ids
  }
  const cnExplicitIds = collectStatIds(CN_CATALOG, 'explicit')
  const enExplicitIds = collectStatIds(EN_CATALOG, 'explicit')
  const cnPseudoIds = collectStatIds(CN_CATALOG, 'pseudo')
  const enPseudoIds = collectStatIds(EN_CATALOG, 'pseudo')
  const cnEnchantIds = collectStatIds(CN_CATALOG, 'enchant')
  const enEnchantIds = collectStatIds(EN_CATALOG, 'enchant')

  // 0. 区服 status.option 规范：国服 securable，国际服 available
  assert.equal(resolveTradeStatusOption('cn'), 'securable')
  assert.equal(resolveTradeStatusOption('international'), 'available')

  // 1. 势力底材查询（国服中文 type + 国际服英文 type；ilvl 在 misc_filters；六势力走 pseudo stat）
  const allInfluences = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']
  const cnBaseQuery = buildBaseTradeQuery({
    serverId: 'cn',
    entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: allInfluences }
  })
  assert.equal(cnBaseQuery.query.status.option, 'securable')
  assert.equal(cnBaseQuery.query.type, '暮光法衣')
  assert.equal(cnBaseTypes.has(cnBaseQuery.query.type), true)
  assert.equal(cnBaseQuery.query.filters.type_filters.filters.ilvl, undefined)
  assert.equal(cnBaseQuery.query.filters.misc_filters.filters.ilvl.min, 86)
  assert.equal(cnBaseQuery.query.filters.misc_filters.filters.shaper_item, undefined)
  for (const inf of allInfluences) {
    const id = `pseudo.pseudo_has_${inf}_influence`
    assert.ok(cnBaseQuery.query.stats[0].filters.some((f) => f.id === id), `缺少势力过滤 ${id}`)
    assert.equal(cnPseudoIds.has(id), true, `CN_CATALOG 应包含 ${id}`)
    assert.equal(enPseudoIds.has(id), true, `EN_CATALOG 应包含 ${id}`)
  }

  // 2. 星团珠宝查询（官方管道格式 enchant.stat_3948993189|<opt>，以及无 optionId 时按英文附魔反查）
  const clusterQuery = buildBaseTradeQuery({
    serverId: 'international',
    entry: { kind: 'clusterJewel', baseTypeCn: '大型星团珠宝', baseTypeEn: 'Large Cluster Jewel', itemLevel: 84, passiveCount: 12, enchantOptionId: '17' }
  })
  assert.equal(clusterQuery.query.status.option, 'available')
  assert.equal(clusterQuery.query.type, 'Large Cluster Jewel')
  assert.equal(enBaseTypes.has(clusterQuery.query.type), true)
  assert.equal(clusterQuery.query.filters.misc_filters.filters.ilvl.min, 84)
  assert.equal(clusterQuery.query.stats[0].filters.length, 2)
  assert.equal(clusterQuery.query.stats[0].filters[0].id, 'enchant.stat_3948993189|17')
  assert.equal(cnEnchantIds.has('enchant.stat_3948993189|17'), true)
  assert.equal(enEnchantIds.has('enchant.stat_3948993189|17'), true)
  assert.equal(clusterQuery.query.stats[0].filters[1].id, 'enchant.stat_3086156145')
  assert.equal(clusterQuery.query.stats[0].filters[1].value.min, 12)

  const clusterByTextQuery = buildBaseTradeQuery({
    serverId: 'cn',
    entry: {
      kind: 'clusterJewel',
      baseTypeCn: '大型星团珠宝',
      baseTypeEn: 'Large Cluster Jewel',
      itemLevel: 84,
      passiveCount: 12,
      enchantTextEn: 'Minions deal 10% increased Damage'
    }
  })
  assert.equal(clusterByTextQuery.query.stats[0].filters[0].id, 'enchant.stat_3948993189|17')

  // 3. 全量 23 条改造组合双服 Trade type 与 stat ID 精确全量校验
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
    assert.equal(cnBuilt.unresolvedTargets.length, 0, `国服存在未解析目标词缀: ${preset.id}`)
    assert.equal(enBuilt.unresolvedTargets.length, 0, `国际服存在未解析目标词缀: ${preset.id}`)
    assert.ok(cnBuilt.statFilters.length >= preset.targets.length, `国服 stat 映射缺失: ${preset.id}`)
    assert.ok(enBuilt.statFilters.length >= preset.targets.length, `国际服 stat 映射缺失: ${preset.id}`)
    assert.equal(cnBuilt.payload.query.status.option, 'securable', `国服应使用 securable: ${preset.id}`)
    assert.equal(enBuilt.payload.query.status.option, 'available', `国际服应使用 available: ${preset.id}`)
    assert.equal(cnBuilt.payload.query.type, preset.baseNameCn)
    assert.equal(enBuilt.payload.query.type, preset.baseNameEn)
    assert.equal(cnBaseTypes.has(cnBuilt.payload.query.type), true, `国服官方目录缺失底材 ${preset.baseNameCn}`)
    assert.equal(enBaseTypes.has(enBuilt.payload.query.type), true, `国际服官方目录缺失底材 ${preset.baseNameEn}`)
    assert.equal(cnBuilt.payload.query.filters.type_filters.filters.rarity.option, 'magic')
    assert.equal(cnBuilt.payload.query.filters.type_filters.filters.ilvl, undefined)
    assert.equal(cnBuilt.payload.query.filters.misc_filters.filters.ilvl.min, preset.minItemLevel)
    assert.equal(enBuilt.payload.query.filters.misc_filters.filters.ilvl.min, preset.minItemLevel)

    // 校验生成的 query.stats 内所有 filter.id 均 100% 存在于官方目录 explicit 词缀集合
    const allCnQueryFilters = cnBuilt.payload.query.stats.flatMap((g) => g.filters || [])
    const allEnQueryFilters = enBuilt.payload.query.stats.flatMap((g) => g.filters || [])
    assert.ok(allCnQueryFilters.length >= preset.targets.length, `国服 query.stats 为空: ${preset.id}`)
    assert.ok(allEnQueryFilters.length >= preset.targets.length, `国际服 query.stats 为空: ${preset.id}`)
    for (const f of allCnQueryFilters) {
      assert.equal(cnExplicitIds.has(f.id), true, `国服官方目录不存在 stat ID ${f.id} (${preset.id})`)
    }
    for (const f of allEnQueryFilters) {
      assert.equal(enExplicitIds.has(f.id), true, `国际服官方目录不存在 stat ID ${f.id} (${preset.id})`)
    }
  }

  // 4. 双数值点伤（脊弓 T1 闪电点伤）按官方均值过滤，等价词缀（药剂效果/法压）生成 count(min:1) 组
  const bowPreset = BUILTIN_ALT_PRESETS.find((p) => p.id === 'builtin:spine-bow-t1-lightning')
  const bowBuilt = buildAltComboTradeQuery({
    combo: bowPreset,
    resolvedTargets: estimateAlterationCost({ dataset: cnDs, ...bowPreset }).resolvedTargets,
    catalog: CN_CATALOG,
    serverId: 'cn',
    itemClass: 'Bow'
  })
  assert.equal(bowBuilt.statFilters[0].id, 'explicit.stat_3336890334')
  assert.equal(bowBuilt.statFilters[0].value.min, 288)

  const flaskPreset = BUILTIN_ALT_PRESETS.find((p) => p.id === 'builtin:quicksilver-flask-effect-ms')
  const flaskBuilt = buildAltComboTradeQuery({
    combo: flaskPreset,
    resolvedTargets: estimateAlterationCost({ dataset: cnDs, ...flaskPreset }).resolvedTargets,
    catalog: CN_CATALOG,
    serverId: 'cn',
    itemClass: 'UtilityFlask'
  })
  const countGroup = flaskBuilt.payload.query.stats.find((g) => g.type === 'count')
  assert.ok(countGroup, '药剂「效果提高 #%」存在等价 stat ID，应生成 count(min:1) 过滤组')
  assert.equal(countGroup.value.min, 1)
  assert.ok(countGroup.filters.some((f) => f.id === 'explicit.stat_2448920197'))
  assert.ok(countGroup.filters.some((f) => f.id === 'explicit.stat_3529940209'))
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
      (err) => err?.code === 'NO_LEAGUE' && /选择国服赛季/.test(err?.message || '')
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
    assert.throws(
      () => mismatchedIntl.pricer.resolveLeagueAndAccount(),
      (err) => err?.code === 'NO_LEAGUE' && /选择国际服赛季/.test(err?.message || '')
    )
    assert.throws(
      () => mismatchedIntl.pricer.resolveLeagueAndAccount('cn'),
      (err) => err?.code === 'INVALID_REQUEST' && /跨服核价/.test(err?.message || '')
    )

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

test('核价错误防御：鉴权失败/限流/网络异常绝不伪装为 0 挂单，且明确区分无挂单与有挂单无标价', async () => {
  const mkPricer = (searchImpl, fetchImpl = async () => ({ result: [] }), authStatus = { authenticated: true, league: 'S31赛季', accountName: 'CnExile' }) =>
    new ValuableBasesMarketPricer({
      client: { getRecommendedDelayMs: () => 0, search: searchImpl, fetch: fetchImpl },
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      getAuthStatus: () => authStatus,
      getCatalog: () => CN_CATALOG,
      waitImpl: async () => {}
    })

  // 1. 未登录 / 会话失效必须抛出 SESSION_EXPIRED
  const unauthPricer = mkPricer(async () => ({ id: 'q1', total: 0, result: [] }), undefined, { authenticated: false, league: 'S31赛季', accountName: '' })
  await assert.rejects(
    () => unauthPricer.checkBaseEntry({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86 } }),
    (err) => err?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED
  )

  // 2. 429 限流必须透传 RATE_LIMITED，不得吞掉成 0 挂单
  const rateLimitedPricer = mkPricer(async () => {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '国服交易接口已限制请求频率，请在 12 秒后重试', { retryAfter: 12 })
  })
  await assert.rejects(
    () => rateLimitedPricer.checkBaseEntry({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86 } }),
    (err) => err?.code === CHAOS_ERROR_CODES.RATE_LIMITED
  )

  // 3. 网络异常必须透传 NETWORK_ERROR
  const networkErrPricer = mkPricer(async () => {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '连接国服交易接口超时')
  })
  await assert.rejects(
    () => networkErrPricer.checkBaseEntry({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86 } }),
    (err) => err?.code === CHAOS_ERROR_CODES.NETWORK_ERROR
  )

  // 4. 真实 0 挂单 vs 有挂单但无有效标价
  const zeroPricer = mkPricer(async () => ({ id: 'zero123', total: 0, result: [] }))
  const zeroRes = await zeroPricer.checkBaseEntry({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86 } })
  assert.equal(zeroRes.totalListings, 0)
  assert.equal(zeroRes.sampleCount, 0)
  assert.equal(zeroRes.unpricedOnly, false)
  assert.equal(zeroRes.queryId, 'zero123')

  const unpricedPricer = mkPricer(
    async () => ({ id: 'unpriced1', total: 5, result: ['a1'] }),
    async () => ({ result: [{ id: 'a1', listing: { account: { name: 'other' } }, item: { ilvl: 86 } }] })
  )
  const unpricedRes = await unpricedPricer.checkBaseEntry({ entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86 } })
  assert.equal(unpricedRes.totalListings, 5)
  assert.equal(unpricedRes.sampleCount, 0)
  assert.equal(unpricedRes.unpricedOnly, true)

  // 5. 前端错误分类助手校验
  assert.deepEqual(
    classifyMarketQuoteError({ code: 'SESSION_EXPIRED', message: '国服登录会话已失效' }),
    { code: 'SESSION_EXPIRED', kind: 'auth', badge: '需登录', message: '国服登录会话已失效', needsLogin: true }
  )
  assert.equal(classifyMarketQuoteError({ code: 'RATE_LIMITED', message: '限流' }).kind, 'rate-limit')
  assert.equal(classifyMarketQuoteError({ code: 'NETWORK_ERROR', message: '连接超时' }).kind, 'network')
  assert.equal(classifyMarketQuoteError({ code: 'API_INCOMPATIBLE', message: 'HTTP 400' }).kind, 'error')
})

test('共享登录态内置市集窗口：复用已登录 session、顶栏支持复制与外部打开、未核价自动建搜索直达结果页', async () => {
  assert.equal(isAllowedOfficialTradeUrl('https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/abc123'), true)
  assert.equal(isAllowedOfficialTradeUrl('https://www.pathofexile.com/trade/search/Mirage/xyz999'), true)
  assert.equal(isAllowedOfficialTradeUrl('https://evil.example.com/trade/search/S31/abc123'), false)

  const sharedSession = { id: 'persist:poe-cn-auth' }
  const createdWindows = []
  let copiedText = ''
  let externalUrl = ''
  let builtMenuTemplate = null

  class FakeBrowserWindow {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.minimized = false
      this.shown = false
      this.focused = false
      this.loadedUrls = []
      this.listeners = new Map()
      this.menu = null
      this.webContents = {
        getURL: () => this.loadedUrls.at(-1) || '',
        setWindowOpenHandler: (fn) => { this.windowOpenHandler = fn },
        on: (ev, fn) => {
          const list = this.listeners.get(ev) || []
          list.push(fn)
          this.listeners.set(ev, list)
        },
        canGoBack: () => true,
        goBack: () => { this.wentBack = true },
        canGoForward: () => true,
        goForward: () => { this.wentForward = true },
        reload: () => { this.reloaded = true }
      }
      createdWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isMinimized() { return this.minimized }
    restore() { this.minimized = false }
    show() { this.shown = true }
    focus() { this.focused = true }
    setTitle(t) { this.title = t }
    setMenu(m) { this.menu = m }
    on() {}
    once(ev, fn) {
      if (ev === 'closed') this.onClosed = fn
    }
    async loadURL(url) { this.loadedUrls.push(url) }
    close() {
      this.destroyed = true
      this.onClosed?.()
    }
  }

  const manager = new TradeBrowserWindowManager({
    BrowserWindow: FakeBrowserWindow,
    Menu: {
      buildFromTemplate: (tpl) => {
        builtMenuTemplate = tpl
        return { template: tpl }
      }
    },
    clipboard: { writeText: (t) => { copiedText = t } },
    shell: { openExternal: async (u) => { externalUrl = u } },
    session: sharedSession,
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' }
  })

  // 1. 首次打开：绑定共享 session + 安全 webPreferences + 顶栏工具菜单
  const firstOpen = await manager.open('https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q111')
  assert.equal(firstOpen.opened, true)
  assert.equal(firstOpen.mode, 'in-app')
  assert.equal(firstOpen.reused, false)
  assert.equal(createdWindows.length, 1)
  assert.equal(createdWindows[0].options.webPreferences.session, sharedSession)
  assert.equal(createdWindows[0].options.webPreferences.sandbox, true)
  assert.equal(createdWindows[0].options.webPreferences.contextIsolation, true)
  assert.equal(createdWindows[0].options.webPreferences.nodeIntegration, false)
  assert.equal(createdWindows[0].shown, true)
  assert.equal(createdWindows[0].loadedUrls[0], 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q111')

  // 触发顶栏菜单的复制链接和外部浏览器打开
  builtMenuTemplate.find((item) => item.label === '复制市集链接').click()
  assert.equal(copiedText, 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q111')
  builtMenuTemplate.find((item) => item.label === '外部浏览器打开').click()
  assert.equal(externalUrl, 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q111')

  // 2. 再次打开：复用已有内置市集窗口
  const secondOpen = await manager.open('https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q222')
  assert.equal(secondOpen.reused, true)
  assert.equal(createdWindows.length, 1)
  assert.equal(createdWindows[0].loadedUrls.at(-1), 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q222')

  // 3. 拦截非法外链
  await assert.rejects(() => manager.open('https://phishing.example.com/trade/search/S31/q1'), /仅允许打开官方市集链接/)

  // 4. ValuableBasesService.openAltComboTrade & openBaseTrade：未核价自动建搜索拿 queryId 直达；已核价复用 tradeUrl 不重复发 search
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-open-trade-'))
  try {
    const searchCalls = []
    const svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async (league, payload) => {
          searchCalls.push({ league, payload })
          return { id: `autoQ${searchCalls.length}`, total: 3, result: ['id1'] }
        }
      },
      auth: { server: { id: 'cn' }, getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
      priceCheckService: { serverMode: () => 'cn', catalog: CN_CATALOG, getStatus: () => ({ league: 'S31赛季' }) },
      openTradeWindow: (url) => manager.open(url),
      fetchImpl: async () => jsonResponse([{ id: 'Covens', name: 'Covens' }])
    })
    svc.pricer.waitImpl = async () => {}

    // 未核价直接打开改造组合市集 -> 自动发 search(securable) 拿 queryId 并用内置窗口打开
    const autoAlt = await svc.openAltComboTrade({ comboId: BUILTIN_ALT_PRESETS[0].id, rarityMode: 'magic' })
    assert.equal(searchCalls.length, 1)
    assert.equal(searchCalls[0].payload.query.status.option, 'securable')
    assert.equal(autoAlt.queryId, 'autoQ1')
    assert.equal(autoAlt.mode, 'in-app')
    assert.match(autoAlt.tradeUrl, /\/trade\/search\/S31%E8%B5%9B%E5%AD%A3\/autoQ1$/)

    // 已有缓存 tradeUrl -> 直接打开内置窗口，不再发 search
    const cachedOpen = await svc.openAltComboTrade({
      comboId: BUILTIN_ALT_PRESETS[0].id,
      tradeUrl: autoAlt.tradeUrl
    })
    assert.equal(searchCalls.length, 1)
    assert.equal(cachedOpen.url, autoAlt.tradeUrl)

    // 未核价直接打开底材榜市集
    const autoBase = await svc.openBaseTrade({
      entry: { kind: 'baseType', baseTypeCn: '暮光法衣', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['shaper'] }
    })
    assert.equal(searchCalls.length, 2)
    assert.equal(searchCalls[1].payload.query.filters.misc_filters.filters.ilvl.min, 86)
    assert.equal(autoBase.queryId, 'autoQ2')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }

  // 5. PriceCheckService.openOfficial() 同样优先走共享登录态内置市集窗口
  const openedByPc = []
  const pcService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
    client: { origin: 'https://poe.game.qq.com', server: { id: 'cn' }, clearCache: () => {} },
    catalog: CN_CATALOG,
    catalogStatus: {},
    shell: { openExternal: async () => { throw new Error('should not use external shell when openTradeWindow provided') } },
    openTradeWindow: async (url) => { openedByPc.push(url); return { opened: true } }
  })
  pcService.runtime.enabled = true
  pcService.latest = { league: 'S31赛季', result: { queryId: 'pcQ88' } }
  await pcService.openOfficial()
  assert.deepEqual(openedByPc, ['https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/pcQ88'])

  manager.close()
  assert.equal(manager.window, null)
})

test('审查回归：国服/隔离赛季绝不串入国际服 poe.ninja 汇率，且 TradeBrowserWindowManager 连点 ERR_ABORTED 优雅降级', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-iso-dc-'))
  try {
    const svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      getLeague: () => '永久区',
      priceCheckService: {
        currentDcRate: (league) => league === '永久区'
          ? { value: 420, source: 'trade-sample', league: '永久区' }
          : null
      },
      fetchImpl: async () => jsonResponse([])
    })
    // 模拟用户此前浏览过高价底材页缓存了国际服 poe.ninja 汇率
    svc.lastNinjaSnapshot = {
      currencyRates: { chaosPerDivine: 256, alterationChaos: 0.35, augmentationChaos: 0.08 }
    }
    const prices = await svc.resolveCurrencyPrices()
    assert.equal(prices.chaosPerDivine, 420, '国服永久区应优先采信本服 trade-sample 汇率')
    assert.equal(prices.source, 'trade-sample')
    assert.notEqual(prices.alterationChaos, 0.35, '国服永久区绝不可串入国际服 poe.ninja 改造石汇率')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }

  class AbortingBrowserWindow {
    constructor() {
      this.webContents = {
        getURL: () => '',
        setWindowOpenHandler: () => {},
        on: () => {}
      }
    }
    isDestroyed() { return false }
    isMinimized() { return false }
    show() {}
    focus() {}
    once() {}
    setMenu() {}
    async loadURL() {
      const err = new Error('ERR_ABORTED (-3) loading')
      err.code = 'ERR_ABORTED'
      err.errno = -3
      throw err
    }
    close() {}
  }

  const abortMgr = new TradeBrowserWindowManager({
    BrowserWindow: AbortingBrowserWindow,
    session: {},
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' }
  })
  const res = await abortMgr.open('https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/q999')
  assert.equal(res.opened, true)
  assert.equal(res.superseded, true)
  abortMgr.close()
})

test('高价改造词缀组合 3 列统一货币折算排序（升序/降序/取消）与未核价空值置底', () => {
  const rate = 234 // 1 D ≈ 234 C
  const combos = [
    { id: 'c_high_d', title: '亵渎法杖', estimate: { estimatedChaos: 248.04 } }, // 显示 1.06 D
    { id: 'c_mid_c', title: '召集法杖', estimate: { estimatedChaos: 39.1 } },    // 显示 39.1 C
    { id: 'c_loss', title: '黑曜护身符', estimate: { estimatedChaos: 270 } },    // 显示 1.15 D
    { id: 'c_no_quote', title: '暮光法衣', estimate: { estimatedChaos: 9.55 } }, // 显示 9.55 C，未核价
    { id: 'c_zero_listing', title: '脊弓', estimate: { estimatedChaos: 500 } },  // 显示 2.14 D，核价 0 挂单
    { id: 'c_no_est', title: '无效估算', estimate: null }                         // 成本缺失
  ]
  const quotes = {
    c_high_d: { sampleCount: 16, totalListings: 16, medianChaos: 3276, medianDivine: 14 },           // 14 D，差价 +3028 C
    c_mid_c: { sampleCount: 8, totalListings: 8, medianChaos: 120 },                                  // 120 C，差价 +80.9 C
    c_loss: { sampleCount: 5, totalListings: 5, medianChaos: null, dominantCurrency: 'divine', dominantMedian: 0.8 }, // 折算 187.2 C，差价 -82.8 C
    c_zero_listing: { sampleCount: 0, totalListings: 0, medianChaos: null }
  }

  // 0. 折算助手正确处理 Chaos 与 Divine 兜底
  assert.equal(resolveMarketQuoteChaos(quotes.c_high_d, rate), 3276)
  assert.equal(resolveMarketQuoteChaos(quotes.c_loss, rate), 187.2)
  assert.equal(resolveMarketQuoteChaos(quotes.c_zero_listing, rate), null)
  assert.equal(resolveMarketQuoteChaos(undefined, rate), null)

  // 1. 改造期望成本：按真实混沌石值比较（1.06 D = 248.04 C 必须大于 39.1 C），空值始终置底
  const costAsc = sortAltComboRows(combos, { sortProp: 'estimatedCost', sortOrder: 'ascending', quotes, chaosPerDivine: rate })
  assert.deepEqual(costAsc.map((r) => r.id), ['c_no_quote', 'c_mid_c', 'c_high_d', 'c_loss', 'c_zero_listing', 'c_no_est'])

  const costDesc = sortAltComboRows(combos, { sortProp: 'estimatedCost', sortOrder: 'descending', quotes, chaosPerDivine: rate })
  assert.deepEqual(costDesc.map((r) => r.id), ['c_zero_listing', 'c_loss', 'c_high_d', 'c_mid_c', 'c_no_quote', 'c_no_est'])

  // 2. 本服实价：14 D (3276 C) > 0.8 D (187.2 C) > 120 C；未核价与 0 挂单无论升序/降序一律置底
  const priceAsc = sortAltComboRows(combos, { sortProp: 'marketPrice', sortOrder: 'ascending', quotes, chaosPerDivine: rate })
  assert.deepEqual(priceAsc.map((r) => r.id), ['c_mid_c', 'c_loss', 'c_high_d', 'c_no_quote', 'c_zero_listing', 'c_no_est'])

  const priceDesc = sortAltComboRows(combos, { sortProp: 'marketPrice', sortOrder: 'descending', quotes, chaosPerDivine: rate })
  assert.deepEqual(priceDesc.map((r) => r.id), ['c_high_d', 'c_loss', 'c_mid_c', 'c_no_quote', 'c_zero_listing', 'c_no_est'])

  // 3. 预估差价：+3028 C > +80.9 C > -82.8 C；未核价/缺失成本无论升序/降序一律置底
  const marginAsc = sortAltComboRows(combos, { sortProp: 'estimatedMargin', sortOrder: 'ascending', quotes, chaosPerDivine: rate })
  assert.deepEqual(marginAsc.map((r) => r.id), ['c_loss', 'c_mid_c', 'c_high_d', 'c_no_quote', 'c_zero_listing', 'c_no_est'])

  const marginDesc = sortAltComboRows(combos, { sortProp: 'estimatedMargin', sortOrder: 'descending', quotes, chaosPerDivine: rate })
  assert.deepEqual(marginDesc.map((r) => r.id), ['c_high_d', 'c_mid_c', 'c_loss', 'c_no_quote', 'c_zero_listing', 'c_no_est'])

  // 4. 取消排序恢复默认原始顺序
  const resetOrder = sortAltComboRows(combos, { sortProp: 'estimatedMargin', sortOrder: '', quotes, chaosPerDivine: rate })
  assert.deepEqual(resetOrder.map((r) => r.id), combos.map((r) => r.id))
})

test('国际服与国服目标改造词缀及新增弹窗全量中文展示无英文残留，且市集查询与去洗装双语联动无损', async () => {
  const CJK_RE = /[\u3400-\u9fff]/u
  const EN_WORD_RE = /[A-Za-z]{3,}/
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-intl-i18n-'))
  try {
    const intlSvc = new ValuableBasesService({
      server: { id: 'international' },
      cacheDir: path.join(tmpDir, 'intl-cache'),
      customPresetsFile: path.join(tmpDir, 'intl-custom.json'),
      fetchImpl: async () => jsonResponse([{ id: 'Covens', name: 'Covens' }])
    })
    const cnSvc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cn-cache'),
      customPresetsFile: path.join(tmpDir, 'cn-custom.json'),
      fetchImpl: async () => jsonResponse([{ id: 'Covens', name: 'Covens' }])
    })

    // 1. 国际服与国服全部 23 条内置组合的展示词缀均完整汉化，无英文残留
    const [intlList, cnList] = await Promise.all([intlSvc.listAltCombos(), cnSvc.listAltCombos()])
    assert.equal(intlList.items.length, BUILTIN_ALT_PRESETS.length)
    assert.equal(cnList.items.length, BUILTIN_ALT_PRESETS.length)

    for (const item of intlList.items) {
      assert.equal(item.valid, true, `国际服组合应合法: ${item.id}`)
      for (const target of item.resolvedTargets) {
        assert.ok(CJK_RE.test(target.bestTierTextCn), `${item.id} 缺少中文 bestTierTextCn: ${target.bestTierTextCn}`)
        assert.equal(EN_WORD_RE.test(target.bestTierTextCn), false, `${item.id} 存在英文残留: ${target.bestTierTextCn}`)
        assert.doesNotMatch(target.bestTierTextCn, /\(区域\)|\(局部\)/, `${item.id} 不应带多余区域标注: ${target.bestTierTextCn}`)
        assert.ok(CJK_RE.test(target.cnEffectKey), `${item.id} 缺少中文 cnEffectKey`)
        assert.ok(EN_WORD_RE.test(target.enEffectKey), `${item.id} 应保留英文 enEffectKey 用于底层联动`)

        // 国际服市集查询仍准确生成英文底材 + 官方 stat ID
        const built = buildAltComboTradeQuery({
          combo: item,
          resolvedTargets: item.resolvedTargets,
          catalog: EN_CATALOG,
          serverId: 'international',
          itemClass: item.itemClass
        })
        assert.equal(built.unresolvedTargets.length, 0, `国际服核价存在未解析词缀: ${item.id}`)
        assert.equal(built.payload.query.type, item.baseNameEn)
      }
    }

    // 精确核验截图 3 中的高频条目译文与数值区间格式
    const pickText = (id) => intlList.items.find((i) => i.id === id)?.resolvedTargets[0]?.bestTierTextCn
    assert.equal(pickText('builtin:profane-wand-all-spell'), '所有法术主动技能石等级 +1')
    assert.equal(pickText('builtin:convoking-wand-all-minion'), '所有召唤生物主动技能石等级 +1')
    assert.equal(pickText('builtin:onyx-amulet-all-skill'), '所有主动技能石等级 +1')
    assert.equal(pickText('builtin:onyx-amulet-dot-multi'), '+(24—26)% 持续伤害加成')
    assert.equal(pickText('builtin:twilight-regalia-es-percent'), '该装备的能量护盾提高 (101—110)%')
    assert.equal(pickText('builtin:twilight-regalia-flat-es'), '+(91—100) 最大能量护盾')

    // 2. 国际服「新增关注组合」弹窗：底材分类、候选前缀/后缀及阶数文本全部为中文，且支持中英文搜索
    const basesRes = intlSvc.searchCraftableBases({ query: '暮光法衣', limit: 20 })
    assert.ok(basesRes.items.length > 0)
    assert.equal(basesRes.items[0].baseNameCn, '暮光法衣')
    assert.equal(basesRes.items[0].baseNameEn, 'Twilight Regalia')
    assert.ok(CJK_RE.test(basesRes.items[0].category), `底材分类应为中文: ${basesRes.items[0].category}`)

    const modsRes = intlSvc.listBaseAltModifiers({ baseId: 'base:628f5c4217a8591d', itemLevel: 86 })
    assert.ok(modsRes.prefixes.length > 0 && modsRes.suffixes.length > 0)
    for (const mod of [...modsRes.prefixes, ...modsRes.suffixes]) {
      assert.ok(CJK_RE.test(mod.bestTierTextCn), `弹窗词缀缺少中文 bestTierTextCn: ${mod.bestTierText}`)
      assert.equal(EN_WORD_RE.test(mod.bestTierTextCn), false, `弹窗词缀含英文残留: ${mod.bestTierTextCn}`)
      assert.ok(CJK_RE.test(mod.cnEffectKey), `弹窗词缀缺少中文 cnEffectKey: ${mod.effectKey}`)
      assert.ok(EN_WORD_RE.test(mod.enEffectKey), `弹窗词缀应保留英文 enEffectKey: ${mod.enEffectKey}`)
      for (const tier of mod.tiers) {
        assert.ok(CJK_RE.test(tier.textCn), `弹窗阶数缺少中文 textCn: ${tier.text}`)
        assert.equal(EN_WORD_RE.test(tier.textCn), false, `弹窗阶数含英文残留: ${tier.textCn}`)
      }
    }

    // 支持中文关键词搜索国际服词缀池
    const zhSearchMods = intlSvc.listBaseAltModifiers({ baseId: 'base:628f5c4217a8591d', itemLevel: 86, query: '能量护盾' })
    assert.ok(zhSearchMods.prefixes.length > 0)

    // 3. 国际服保存自定义组合 -> 自动标题和词缀展示为中文，且仍可命中官方市集查询与去洗装双语匹配
    const esMod = modsRes.prefixes.find((m) => m.groupId === 'DefencesPercent')
    assert.ok(esMod)
    const savedCustom = await intlSvc.saveCustomAltCombo({
      baseId: 'base:628f5c4217a8591d',
      baseNameCn: '暮光法衣',
      baseNameEn: 'Twilight Regalia',
      minItemLevel: 86,
      targets: [{
        groupId: esMod.groupId,
        affixType: 'prefix',
        effectKey: esMod.effectKey,
        cnEffectKey: esMod.cnEffectKey,
        enEffectKey: esMod.enEffectKey,
        minTier: 1,
        labelCn: esMod.bestTierTextCn,
        labelEn: esMod.bestTierText
      }]
    })
    assert.ok(CJK_RE.test(savedCustom.saved.title), `自定义组合自动标题应为中文: ${savedCustom.saved.title}`)
    assert.equal(EN_WORD_RE.test(savedCustom.saved.title), false, `自定义组合自动标题不应含英文: ${savedCustom.saved.title}`)

    // 4. 国际服点击「去洗装」生成的 moduleTwo 条件同时匹配英文和中文游戏词缀
    const spellCombo = intlList.items.find((i) => i.id === 'builtin:profane-wand-all-spell')
    const craftPatch = buildItemPresetPatchFromAltCombo(spellCombo, { serverId: 'international' })
    const cond = craftPatch.moduleTwo.affixGroups[0].requiredAffixes[0]
    assert.equal(cond.kind, 'catalog')
    assert.equal(cond.canonicalPattern, '# to Level of all Spell Skill Gems')

    const enMatch = matchAffixes(
      { modifiers: [{ text: '+1 to Level of all Spell Skill Gems', tier: 1 }] },
      craftPatch.moduleTwo.affixGroups
    )
    assert.equal(enMatch.isMatch, true, '去洗装条件必须准确命中英文游戏客户端词缀')

    const cnMatch = matchAffixes(
      { modifiers: [{ text: '所有法术主动技能石等级 +1', tier: 1 }] },
      craftPatch.moduleTwo.affixGroups
    )
    assert.equal(cnMatch.isMatch, true, '去洗装条件必须同时命中中文/汉化词缀')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[Spec-P1-14] 国服模式下高价改造词缀组合严格使用国服汇率，不被 Tab 1 poe.ninja 国际服 D:C 汇率覆盖，且豁免 cn-price-db 重拉', () => {
  // 国服 Tab 2 (scope: 'alt')：即使 Tab 1 加载了国际服 150 C/D，也必须严格使用国服 395 C/D
  assert.equal(
    resolveValuableBasesChaosPerDivine({
      isInternational: false,
      marketChaosPerDivine: 150,
      altChaosPerDivine: 395,
      scope: 'alt'
    }),
    395
  )
  // 国服 Tab 2 尚未拿到国服汇率时返回 0（不回退到国际服 150 C/D）
  assert.equal(
    resolveValuableBasesChaosPerDivine({
      isInternational: false,
      marketChaosPerDivine: 150,
      altChaosPerDivine: 0,
      scope: 'alt'
    }),
    0
  )
  // 国服 Tab 1 (scope: 'market') 仍使用 poe.ninja 国际服参考汇率
  assert.equal(
    resolveValuableBasesChaosPerDivine({
      isInternational: false,
      marketChaosPerDivine: 150,
      altChaosPerDivine: 395,
      scope: 'market'
    }),
    150
  )
  // 国际服 Tab 2 可正常回退至 marketChaosPerDivine
  assert.equal(
    resolveValuableBasesChaosPerDivine({
      isInternational: true,
      marketChaosPerDivine: 150,
      altChaosPerDivine: 0,
      scope: 'alt'
    }),
    150
  )

  const intlMarketData = {
    chaosPerDivine: 150,
    currencyRates: { chaosPerDivine: 150, alterationChaos: 0.25, augmentationChaos: 0.05 }
  }
  assert.equal(
    shouldRefreshAltCombosAfterMarket({ source: 'cn-price-db', chaosPerDivine: 395, alterationChaos: 0.12, augmentationChaos: 0.05 }, intlMarketData),
    false,
    'cn-price-db 价格来源必须豁免 Tab 1 国际服行情触发的重拉'
  )
  assert.equal(
    shouldRefreshAltCombosAfterMarket({ source: 'fallback', chaosPerDivine: 180, alterationChaos: 0.1, augmentationChaos: 0.04 }, intlMarketData, { isInternational: false }),
    false,
    '国服模式下即使回退默认价也不应因 Tab 1 国际服行情重拉 Tab 2'
  )

  const viewSrc = readFileSync(path.resolve('src/domains/valuableBases/ValuableBasesView.vue'), 'utf8')
  assert.doesNotMatch(viewSrc, /\beffectiveChaosPerDivine\b/, 'ValuableBasesView 应拆分 marketChaosPerDivine 与 altChaosPerDivine')
  assert.match(viewSrc, /chaosPerDivine:\s*altChaosPerDivine\.value/)
})

test('高价底材榜与改造词缀组合操作列宽度充足且禁用省略号裁切', () => {
  const viewSrc = readFileSync(path.resolve('src/domains/valuableBases/ValuableBasesView.vue'), 'utf8')
  const actionCols = [...viewSrc.matchAll(/<el-table-column\s+label="操作"[^>]*>/g)].map((m) => m[0])
  assert.equal(actionCols.length, 2, '高价底材页应包含 Tab 1 与 Tab 2 共 2 处操作列')

  const baseActionWidth = Number(actionCols[0].match(/\bwidth="(\d+)"/)?.[1] || 0)
  const altActionWidth = Number(actionCols[1].match(/\bwidth="(\d+)"/)?.[1] || 0)
  assert.ok(baseActionWidth >= 96, `高价底材榜操作列宽度应 ≥ 96px 以完整容纳「本服核价」按钮（当前 ${baseActionWidth}px）`)
  assert.ok(altActionWidth >= 120, `高价改造词缀组合操作列宽度应 ≥ 120px（当前 ${altActionWidth}px）`)
  for (const colTag of actionCols) {
    assert.match(colTag, /class-name="vb-action-col"/, `操作列应标记 vb-action-col：${colTag}`)
  }
  assert.match(
    viewSrc,
    /:deep\(\.vb-action-col \.cell\)\s*\{[^}]*overflow:\s*visible;[^}]*text-overflow:\s*clip;/s,
    '操作列单元格应显式禁用 ellipsis 省略号裁切'
  )
})

test('高价底材榜与高价改造词缀组合刷新行情链路、失败不锁冷却与反馈体验一致', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-refresh-feedback-'))
  try {
    // 1. Tab 2 (listAltCombos) 透传 force: true 到国服价格库并回传结构化 priceMeta
    const calls = []
    let mode = 'fresh'
    const cnProviderStub = {
      getCachedCatalogSync: () => null,
      loadCachedCatalog: async () => null,
      fetchLeaguePrices: async ({ league, force }) => {
        calls.push({ league, force })
        if (mode === 'error') {
          throw new Error('连接超时')
        }
        return {
          provider: 'cn-price-db',
          league,
          updatedAt: '2026-12-29T09:10:00.000Z',
          chaosPerDivine: 340,
          fromCache: mode === 'cooldown',
          notModified: mode === '304',
          snapshotUnchanged: mode === '304',
          currencyIsStale: false,
          stale: mode === 'fallback',
          refreshFailed: mode === 'fallback',
          refreshError: mode === 'fallback' ? 'HTTP 502' : '',
          cooldownRemainingSec: mode === 'cooldown' ? 18 : 0,
          snapshotAvailable: true,
          warnings: [],
          indexes: {
            exactByName: {
              神圣石: { chaosValue: 340 },
              改造石: { chaosValue: 0.15 },
              增幅石: { chaosValue: 0.03 }
            }
          }
        }
      }
    }

    const svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'ninja'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      cnPriceDbProvider: cnProviderStub,
      getLeague: () => 'S31赛季'
    })

    const freshRes = await svc.listAltCombos({ force: true })
    assert.deepEqual(calls[0], { league: 'S31赛季', force: true })
    assert.equal(freshRes.currencyPrices.chaosPerDivine, 340)
    assert.equal(freshRes.currencyPrices.alterationChaos, 0.15)
    assert.equal(freshRes.priceMeta.fromCache, false)
    assert.equal(freshRes.priceMeta.refreshFailed, false)

    mode = '304'
    const unchangedRes = await svc.listAltCombos({ force: true })
    assert.equal(unchangedRes.priceMeta.notModified, true)

    mode = 'cooldown'
    const cooledRes = await svc.listAltCombos({ force: true })
    assert.equal(cooledRes.priceMeta.fromCache, true)
    assert.equal(cooledRes.priceMeta.cooldownRemainingSec, 18)

    mode = 'fallback'
    const fallbackRes = await svc.listAltCombos({ force: true })
    assert.equal(fallbackRes.priceMeta.refreshFailed, true)
    assert.equal(fallbackRes.priceMeta.stale, true)
    assert.equal(fallbackRes.priceMeta.refreshError, 'HTTP 502')
    assert.equal(fallbackRes.priceMeta.cooldownRemainingSec, 0)

    mode = 'error'
    const errRes = await svc.listAltCombos({ force: true })
    assert.equal(errRes.priceMeta.refreshFailed, true)
    assert.match(errRes.priceMeta.refreshError, /连接超时/)
    assert.ok(errRes.items.length > 0, '刷新失败后仍应安全返回改造词缀组合列表')

    // 2. Tab 1 (fetchBaseMarket) 网络异常回退缓存时回传 refreshFailed=true & cooldownRemainingSec=0
    let nowMs = Date.parse('2026-12-29T09:00:00.000Z')
    let failNinja = false
    const tab1Svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'tab1-ninja'),
      customPresetsFile: path.join(tmpDir, 'tab1-custom.json'),
      now: () => nowMs,
      fetchImpl: async (url) => {
        if (failNinja) throw new Error('ECONNRESET')
        if (url.includes('/leagues')) {
          return new Response(JSON.stringify([{ id: 'Covens', text: 'Covens' }]), { status: 200 })
        }
        if (url.includes('type=BaseType')) {
          return new Response(JSON.stringify({
            lines: [{ name: 'Helical Ring', baseType: 'Helical Ring', levelRequired: 85, chaosValue: 6440, listingCount: 200 }]
          }), { status: 200 })
        }
        if (url.includes('type=ClusterJewel')) {
          return new Response(JSON.stringify({ lines: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({
          core: { primary: 'chaos', rates: { divine: 1 / 180 } },
          items: [{ id: 'alteration', name: 'Orb of Alteration' }],
          lines: [{ id: 'alteration', primaryValue: 0.12 }]
        }), { status: 200 })
      }
    })
    const firstMarket = await tab1Svc.fetchBaseMarket({ league: 'Covens', force: false })
    assert.equal(firstMarket.fromCache, false)
    assert.equal(firstMarket.refreshFailed, false)

    nowMs += 40 * 1000
    failNinja = true
    const fallbackMarket = await tab1Svc.fetchBaseMarket({ league: 'Covens', force: true })
    assert.equal(fallbackMarket.fromCache, true)
    assert.equal(fallbackMarket.stale, true)
    assert.equal(fallbackMarket.refreshFailed, true)
    assert.equal(fallbackMarket.cooldownRemainingSec, 0)
    assert.ok(fallbackMarket.refreshError.length > 0)

    // 3. IPC / API 透传 payload 与前端三标签页统一过程/结果反馈契约
    const ipcSrc = readFileSync(path.resolve('electron/modules/ipc/valuableBases.js'), 'utf8')
    const apiSrc = readFileSync(path.resolve('src/api/electron.js'), 'utf8')
    const viewSrc = readFileSync(path.resolve('src/domains/valuableBases/ValuableBasesView.vue'), 'utf8')
    assert.match(ipcSrc, /'valuable-bases:list-alt-combos',\s*invoke\(\(payload\)\s*=>\s*service\.listAltCombos\(payload\)\)/)
    assert.match(apiSrc, /listAltCombos:\s*\(payload\)\s*=>\s*invoke\('listAltCombos'/)
    assert.match(viewSrc, /marketRefreshButtonLabel/)
    assert.match(viewSrc, /altRefreshButtonLabel/)
    assert.match(viewSrc, /marketCacheBadge/)
    assert.match(viewSrc, /altCacheBadge/)
    assert.match(viewSrc, /ensureMinLoadingDuration/)
    assert.match(viewSrc, /buildMarketRefreshFeedback/)
    assert.match(viewSrc, /ElMessage\[feedback\.type\]\(feedback\.message\)/)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('高价改造词缀组合离线底材图标映射与 crafting-image 协议双服回退解析完整可用', async () => {
  const mapper = getValuableBaseMapper()
  const cnRepo = new CraftingDataRepository({ builtinRoot: DEFAULT_BUILTIN_ROOT, server: serverContext('cn') })
  const intlRepo = new CraftingDataRepository({ builtinRoot: DEFAULT_INTERNATIONAL_BUILTIN_ROOT, server: serverContext('international') })
  await cnRepo.initialize()
  await intlRepo.initialize()

  let localCovered = 0
  for (const preset of BUILTIN_ALT_PRESETS) {
    const byId = resolveBaseIconFromMapper(mapper, { baseId: preset.baseId })
    const byEn = resolveBaseIconFromMapper(mapper, { baseNameEn: preset.baseNameEn })
    const byCn = resolveBaseIconFromMapper(mapper, { baseNameCn: preset.baseNameCn })
    if (byId) {
      localCovered += 1
      assert.match(byId, /^crafting-image:\/\/snapshot\/image%3A[a-f0-9]+$/i)
      assert.equal(byEn, byId, `${preset.baseNameEn} 应支持按英文底材名匹配相同离线图标`)
      assert.equal(byCn, byId, `${preset.baseNameCn} 应支持按中文底材名匹配相同离线图标`)

      const imageId = decodeURIComponent(new URL(byId).pathname.replace(/^\//, ''))
      const cnFile = cnRepo.resolveImage(imageId)
      const intlFile = intlRepo.resolveImage(imageId)
      assert.ok(cnFile && existsSync(cnFile), `国服仓库应解析到真实存在的本地图标文件：${imageId}`)
      assert.equal(intlFile, cnFile, `国际服仓库应安全回退复用国服内置离线底材图标：${imageId}`)
    }
  }
  assert.ok(localCovered >= 18, `23 条内置改造组合中离线本地底材图标覆盖应 ≥ 18 条（当前 ${localCovered}）`)
  assert.equal(intlRepo.resolveImage('../../secret'), null, '国际服图标回退仍必须拦截路径穿越')
  assert.equal(intlRepo.resolveImage('image:nonexistent_000'), null, '未知 imageId 应返回 null')
})

test('ValuableBasesService 复用同页 poe.ninja 磁盘缓存与自定义组合底材名自动匹配图标，且核价挂单透传 icon', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-vb-icons-'))
  try {
    const cacheDir = path.join(tmpDir, 'ninja-cache')
    const customFile = path.join(tmpDir, 'custom.json')
    await fs.mkdir(cacheDir, { recursive: true })

    // 写入同页 Tab 1 已缓存的 poe.ninja BaseType 快照（含势力与无势力变体，验证优先普通底材图标）
    const cachedSnapshot = {
      version: 1,
      provider: 'poe.ninja',
      league: 'Standard',
      fetchedAt: Date.now() - 60_000,
      updatedAt: new Date(Date.now() - 60_000).toISOString(),
      chaosPerDivine: 150,
      currencyRates: { chaosPerDivine: 150, alterationChaos: 0.1, augmentationChaos: 0.02 },
      stats: { baseTypeCount: 5, clusterJewelCount: 0, totalCount: 5 },
      warnings: [],
      items: [
        {
          id: 'base:convoking-shaper',
          kind: 'baseType',
          baseTypeEn: 'Convoking Wand',
          influences: ['shaper'],
          icon: 'https://web.poecdn.com/gen/image/convoking-shaper.png'
        },
        {
          id: 'base:convoking-plain',
          kind: 'baseType',
          baseTypeEn: 'Convoking Wand',
          influences: [],
          icon: 'https://web.poecdn.com/gen/image/convoking-plain.png'
        },
        {
          id: 'base:void-sceptre',
          kind: 'baseType',
          baseTypeEn: 'Void Sceptre',
          influences: [],
          icon: 'https://web.poecdn.com/gen/image/void-sceptre.png'
        },
        {
          id: 'base:helical-ring',
          kind: 'baseType',
          baseTypeEn: 'Helical Ring',
          influences: [],
          icon: 'https://web.poecdn.com/gen/image/helical-ring.png'
        },
        {
          id: 'base:profane-wand',
          kind: 'baseType',
          baseTypeEn: 'Profane Wand',
          influences: [],
          icon: 'https://web.poecdn.com/gen/image/profane-wand.png'
        }
      ]
    }
    await fs.writeFile(path.join(cacheDir, 'valuable-bases-Standard.json'), JSON.stringify(cachedSnapshot), 'utf8')

    const ninjaIconMap = buildNinjaBaseIconMap(cachedSnapshot)
    assert.equal(
      ninjaIconMap.get('convoking wand'),
      'https://web.poecdn.com/gen/image/convoking-plain.png',
      'poe.ninja 底材图标索引应优先取无势力普通底材'
    )

    const service = new ValuableBasesService({
      server: serverContext('cn'),
      cacheDir,
      customPresetsFile: customFile,
      fetchImpl: async () => { throw new Error('不应触发任何网络请求') }
    })

    const listed = await service.listAltCombos()
    const byId = new Map(listed.items.map((item) => [item.id, item]))
    const coveredCount = listed.items.filter((item) => Boolean(item.icon)).length
    assert.equal(coveredCount, 21, `离线 + poe.ninja 磁盘缓存合并应覆盖 21/23 条内置组合（当前 ${coveredCount}）`)

    // 有离线本地图且有 poe.ninja 缓存图时：主图用离线协议，fallbackIcon 用 poe.ninja
    const profane = byId.get('builtin:profane-wand-all-spell')
    assert.match(profane.icon, /^crafting-image:\/\/snapshot\//)
    assert.equal(profane.fallbackIcon, 'https://web.poecdn.com/gen/image/profane-wand.png')

    // 离线库无图（placeholder）的底材自动复用同页 poe.ninja 缓存图标
    assert.equal(byId.get('builtin:convoking-wand-all-minion').icon, 'https://web.poecdn.com/gen/image/convoking-plain.png')
    assert.equal(byId.get('builtin:void-sceptre-all-spell').icon, 'https://web.poecdn.com/gen/image/void-sceptre.png')
    assert.equal(byId.get('builtin:helical-ring-t1-chaos-res').icon, 'https://web.poecdn.com/gen/image/helical-ring.png')

    // 自定义新增关注组合：仅传底材名称与目标词缀，保存后应自动匹配对应底材图标
    const onyxPreset = BUILTIN_ALT_PRESETS.find((p) => p.id === 'builtin:onyx-amulet-all-skill')
    const savedResp = await service.saveCustomAltCombo({
      title: '自定义黑曜护身符测试',
      baseNameCn: '黑曜护身符',
      baseNameEn: 'Onyx Amulet',
      minItemLevel: 82,
      targets: onyxPreset.targets
    })
    const customItem = savedResp.list.items.find((item) => item.id === savedResp.saved.id)
    assert.ok(customItem, '保存后的列表应包含新增自定义组合')
    assert.match(customItem.icon, /^crafting-image:\/\/snapshot\//, '自定义组合应按底材名自动匹配对应离线图标')

    // 市集核价汇总应透传挂单物品图标（经 resolveIconUrl 规范化）
    const summarized = summarizeMarketListings([
      {
        id: 'l-1',
        listing: { price: { amount: 25, currency: 'chaos' }, account: { name: 'seller1' } },
        item: { ilvl: 85, icon: '/gen/image/quicksilver-flask.png' }
      }
    ], { chaosPerDivine: 150, total: 1 })
    assert.equal(summarized.icon, 'https://web.poecdn.com/gen/image/quicksilver-flask.png')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('前端底材图标候选链路、优雅占位分类及表格图标框与窄屏防裁切契约', () => {
  const lookup = buildMarketBaseIconLookup([
    { baseId: 'b1', baseTypeEn: 'Convoking Wand', baseTypeCn: '召集法杖', influences: ['elder'], icon: 'https://cdn/elder.png' },
    { baseId: 'b1', baseTypeEn: 'Convoking Wand', baseTypeCn: '召集法杖', influences: [], icon: 'https://cdn/plain.png' }
  ])
  assert.equal(lookup.byEn.get('convoking wand'), 'https://cdn/plain.png')
  assert.equal(lookup.byCn.get('召集法杖'), 'https://cdn/plain.png')

  // 冷启动：主进程暂未拿到缓存图，Tab 1 到达后应通过 marketIconLookup 补齐，核价后再补充 quote.icon 且自动去重
  const candidates = resolveAltComboIconCandidates(
    {
      baseId: 'b1',
      baseNameEn: 'Convoking Wand',
      baseNameCn: '召集法杖',
      icon: 'crafting-image://snapshot/test',
      fallbackIcon: 'https://cdn/plain.png'
    },
    {
      marketIconLookup: lookup,
      quote: { icon: 'https://cdn/trade-listing.png' }
    }
  )
  assert.deepEqual(candidates, [
    'crafting-image://snapshot/test',
    'https://cdn/plain.png',
    'https://cdn/trade-listing.png'
  ])

  // 药剂核价后从 quote.icon 获取官方图
  const flaskCandidates = resolveAltComboIconCandidates(
    { baseNameEn: 'Quicksilver Flask', baseNameCn: '水银药剂', icon: '', fallbackIcon: '' },
    { marketIconLookup: lookup, quote: { icon: 'https://cdn/flask.png' } }
  )
  assert.deepEqual(flaskCandidates, ['https://cdn/flask.png'])

  // 优雅降级占位分类覆盖各类装备底材
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Wand' }), 'wand')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'RuneDagger' }), 'dagger')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'BodyArmour' }), 'armour')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Shield' }), 'shield')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Amulet' }), 'amulet')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Ring' }), 'ring')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Belt' }), 'belt')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'UtilityFlask' }), 'flask')
  assert.equal(resolveAltComboPlaceholderKind({ category: 'cluster' }), 'cluster')
  assert.equal(resolveAltComboPlaceholderKind({ itemClass: 'Bow' }), 'bow')
  assert.equal(resolveAltComboPlaceholderKind({}), 'default')

  // 模板与样式结构契约：底材图标框在底材列最左侧、object-fit: contain、双主题/窄屏适配且不挤占操作列
  const viewSrc = readFileSync(path.resolve('src/domains/valuableBases/ValuableBasesView.vue'), 'utf8')
  const indexHtml = readFileSync(path.resolve('index.html'), 'utf8')
  assert.match(indexHtml, /img-src[^;]*crafting-image:/, 'index.html CSP img-src 必须放行 crafting-image: 协议以允许本地离线底材图标加载')
  assert.match(viewSrc, /<el-table-column label="底材与组合说明" min-width="(\d+)">/)
  const altBaseColWidth = Number(viewSrc.match(/<el-table-column label="底材与组合说明" min-width="(\d+)">/)?.[1] || 0)
  assert.ok(altBaseColWidth >= 112 && altBaseColWidth <= 116, `底材与组合说明列 min-width 应保持 ≤ 116px，避免 800px 窄屏挤占右侧操作列（当前 ${altBaseColWidth}px）`)
  assert.match(viewSrc, /class="combo-base-icon-box"/)
  assert.match(viewSrc, /\.combo-base-icon-box__img\s*\{[^}]*object-fit:\s*contain;/s)
  assert.match(viewSrc, /@error="onAltIconError\(/)
  assert.match(viewSrc, /combo-base-icon-box__placeholder/)
  assert.match(viewSrc, /:global\(html\.app-light-theme\)\s+\.combo-base-icon-box/)
  assert.match(viewSrc, /@media\s*\(max-width:\s*1120px\)\s*\{[\s\S]*?\.combo-base-icon-box\s*\{[^}]*width:\s*36px;/s)
})

test('buildCleanBaseTradeQuery 与 ValuableBasesService 众包底材价格展示及核价回写互通', async () => {
  // 1. buildCleanBaseTradeQuery：洁净过滤 + 单势力排他 + 无势力 6 势力全排他
  const shaperClean = buildCleanBaseTradeQuery({
    typeZh: '暮光法衣',
    typeEn: 'Twilight Regalia',
    minIlvl: 86,
    influences: ['shaper'],
    serverId: 'cn'
  })
  assert.equal(shaperClean.query.status.option, 'securable')
  assert.equal(shaperClean.query.type, '暮光法衣')
  assert.equal(shaperClean.query.name, undefined)
  assert.equal(shaperClean.query.filters.type_filters.filters.rarity.option, 'nonunique')
  assert.equal(shaperClean.query.filters.misc_filters.filters.ilvl.min, 86)
  assert.equal(shaperClean.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(shaperClean.query.filters.misc_filters.filters.fractured_item.option, 'false')
  assert.equal(shaperClean.query.filters.misc_filters.filters.synthesised_item.option, 'false')
  assert.equal(shaperClean.query.filters.misc_filters.filters.mirrored.option, 'false')
  assert.equal(shaperClean.query.filters.misc_filters.filters.split.option, 'false')
  assert.equal(shaperClean.query.filters.trade_filters.filters.collapse.option, 'true')
  assert.equal(shaperClean.query.filters.trade_filters.filters.price.option, 'chaos_divine')
  assert.deepEqual(shaperClean.query.stats[0].filters, [{ id: 'pseudo.pseudo_has_shaper_influence' }])
  assert.equal(shaperClean.query.stats.find((g) => g.type === 'not')?.filters?.length, 5)

  // 2. ValuableBasesService 接入 crowdsourcedPriceProvider：展示众包价 + 本服核价后回写本地缓存实现与资产页互通
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-crowd-'))
  try {
    const crowdProvider = new CrowdsourcedPriceProvider({
      realm: 'cn',
      fetchImpl: async () => new Response(JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-30T10:00:00.000Z',
        realms: {
          cn: {
            leagues: {
              'S31赛季': {
                updatedAt: '2026-12-30T10:00:00.000Z',
                chaosPerDivine: 300,
                itemsByKey: {
                  'base:opal-ring:ilvl84': {
                    itemKey: 'base:opal-ring:ilvl84',
                    kind: 'base',
                    category: 'base',
                    nameZh: '蛋白石戒指',
                    nameEn: 'Opal Ring',
                    chaosValue: 65,
                    sellerCount: 7,
                    reporterCount: 2,
                    confidence: 'crowdsourced',
                    updatedAt: '2026-12-30T09:50:00.000Z'
                  }
                }
              }
            }
          }
        }
      }), { status: 200 })
    })

    const backfillCalls = []
    const svc = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache'),
      customPresetsFile: path.join(tmpDir, 'custom.json'),
      auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'CnPlayer' }) },
      getLeague: () => 'S31赛季',
      crowdsourcedPriceProvider: crowdProvider,
      backfillReporter: {
        reportBackfillObservation: async (payload) => {
          backfillCalls.push(payload)
          return true
        }
      },
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async () => ({ id: 'qVbBase1', total: 10, result: ['v1', 'v2', 'v3'] }),
        fetch: async () => ({
          result: [
            { id: 'v1', listing: { price: { amount: 110, currency: 'chaos' }, account: { name: 'P1' } }, item: { ilvl: 86 } },
            { id: 'v2', listing: { price: { amount: 120, currency: 'chaos' }, account: { name: 'P2' } }, item: { ilvl: 86 } },
            { id: 'v3', listing: { price: { amount: 130, currency: 'chaos' }, account: { name: 'P3' } }, item: { ilvl: 86 } }
          ]
        })
      },
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse([{ id: 'Covens', name: 'Covens' }])
        if (url.includes('type=BaseType')) {
          return jsonResponse({
            lines: [
              { name: 'Opal Ring', levelRequired: 84, variant: '', itemType: 'Ring', chaosValue: 40, listingCount: 50 },
              { name: 'Twilight Regalia', levelRequired: 86, variant: 'Shaper', itemType: 'Body Armour', chaosValue: 200, listingCount: 30 }
            ]
          })
        }
        return jsonResponse({ lines: [], items: [] })
      }
    })

    const market = await svc.fetchBaseMarket({ league: 'Covens' })
    const opal = market.items.find((i) => i.baseTypeEn === 'Opal Ring')
    const regalia = market.items.find((i) => i.baseTypeEn === 'Twilight Regalia')
    assert.equal(opal.itemKey, 'base:opal-ring:ilvl84')
    assert.equal(opal.crowdsourcedQuote.chaosValue, 65)
    assert.equal(regalia.itemKey, 'base:twilight-regalia:ilvl86:shaper')
    assert.equal(regalia.crowdsourcedQuote, undefined)

    // 用户点击本服核价后回写本地 crowdsourcedPriceProvider 缓存并回传共享库
    const checked = await svc.checkBaseMarketPrice({ entry: regalia, league: 'S31赛季' })
    assert.equal(checked.medianChaos, 120)
    const synced = crowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['base:twilight-regalia:ilvl86:shaper']
    assert.ok(synced)
    assert.equal(synced.chaosValue, 120)
    assert.equal(synced.confidence, 'local_verified')
    assert.equal(backfillCalls.length, 1)
    assert.equal(backfillCalls[0].itemKey, 'base:twilight-regalia:ilvl86:shaper')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('高价底材榜国服混合优先模式：有效价优先级、排序/最低价筛选联动、仅看国服实价与国际服不回归', () => {
  const rows = [
    {
      id: 'base:opal-ring-84',
      kind: 'baseType',
      baseTypeEn: 'Opal Ring',
      baseTypeCn: '蛋白石戒指',
      displayNameCn: '蛋白石戒指',
      displayNameEn: 'Opal Ring',
      itemLevel: 84,
      category: 'accessory',
      influences: [],
      chaosValue: 40, // 国际服参考价较低
      listingCount: 2, // 国际服挂单 < 5（低样本）
      lowConfidence: true,
      hasNinjaReference: true,
      change7d: 5,
      crowdsourcedQuote: {
        itemKey: 'base:opal-ring:ilvl84',
        chaosValue: 260,
        sellerCount: 9,
        confidence: 'crowdsourced',
        updatedAt: '2026-12-30T10:00:00.000Z'
      }
    },
    {
      id: 'base:twilight-regalia-86-shaper',
      kind: 'baseType',
      baseTypeEn: 'Twilight Regalia',
      baseTypeCn: '暮光法衣',
      displayNameCn: '暮光法衣',
      displayNameEn: 'Twilight Regalia',
      itemLevel: 86,
      category: 'armour',
      influences: ['shaper'],
      chaosValue: 180,
      listingCount: 25,
      lowConfidence: false,
      hasNinjaReference: true,
      change7d: -3.2,
      crowdsourcedQuote: {
        itemKey: 'base:twilight-regalia:ilvl86:shaper',
        chaosValue: 150,
        sellerCount: 5,
        confidence: 'crowdsourced',
        updatedAt: '2026-12-30T09:00:00.000Z'
      }
    },
    {
      id: 'base:helical-ring-85',
      kind: 'baseType',
      baseTypeEn: 'Helical Ring',
      baseTypeCn: '螺纹戒指',
      displayNameCn: '螺纹戒指',
      displayNameEn: 'Helical Ring',
      itemLevel: 85,
      category: 'accessory',
      influences: [],
      chaosValue: 500,
      listingCount: 80,
      lowConfidence: false,
      hasNinjaReference: true,
      change7d: 12.1
    },
    {
      id: 'cn-only:base:stygian-vise:ilvl86',
      kind: 'baseType',
      baseTypeEn: 'Stygian Vise',
      baseTypeCn: '深渊腰带',
      displayNameCn: '深渊腰带',
      displayNameEn: 'Stygian Vise',
      itemLevel: 86,
      category: 'accessory',
      influences: [],
      chaosValue: 0,
      listingCount: 0,
      lowConfidence: false,
      hasNinjaReference: false,
      cnOnly: true,
      change7d: null,
      crowdsourcedQuote: {
        itemKey: 'base:stygian-vise:ilvl86',
        chaosValue: 95,
        sellerCount: 11,
        confidence: 'crowdsourced',
        updatedAt: '2026-12-30T10:05:00.000Z'
      }
    },
    {
      id: 'base:low-sample-intl',
      kind: 'baseType',
      baseTypeEn: 'Fishing Rod',
      baseTypeCn: '鱼竿',
      displayNameCn: '鱼竿',
      displayNameEn: 'Fishing Rod',
      itemLevel: 86,
      category: 'other',
      influences: [],
      chaosValue: 900,
      listingCount: 2,
      lowConfidence: true,
      hasNinjaReference: true,
      change7d: 0
    }
  ]

  const localQuotes = {
    'base:twilight-regalia-86-shaper': {
      sampleCount: 6,
      totalListings: 14,
      medianChaos: 620,
      checkedAt: '2026-12-30T10:20:00.000Z'
    }
  }

  // 1. 国服优先级：本次本服核价 (620C) > 国服众包 (260C) > 国际服参考 (500C)，且汇率隔离
  const effLocal = resolveBaseRowEffectivePrice(rows[1], {
    isInternational: false,
    localQuote: localQuotes[rows[1].id],
    cnChaosPerDivine: 320,
    marketChaosPerDivine: 150
  })
  assert.equal(effLocal.source, 'local')
  assert.equal(effLocal.sourceLabel, '本服实价')
  assert.equal(effLocal.chaosValue, 620)
  assert.equal(effLocal.rateChaosPerDivine, 320)
  assert.equal(effLocal.hasCnRealPrice, true)

  const effCrowd = resolveBaseRowEffectivePrice(rows[0], {
    isInternational: false,
    localQuote: null,
    cnChaosPerDivine: 320,
    marketChaosPerDivine: 150
  })
  assert.equal(effCrowd.source, 'crowdsourced')
  assert.equal(effCrowd.sourceLabel, '国服众包')
  assert.equal(effCrowd.chaosValue, 260)
  assert.equal(effCrowd.rateChaosPerDivine, 320)
  assert.equal(effCrowd.hasCnRealPrice, true)

  const effNinja = resolveBaseRowEffectivePrice(rows[2], {
    isInternational: false,
    localQuote: null,
    cnChaosPerDivine: 320,
    marketChaosPerDivine: 150
  })
  assert.equal(effNinja.source, 'ninja')
  assert.equal(effNinja.sourceLabel, '国际服参考')
  assert.equal(effNinja.chaosValue, 500)
  assert.equal(effNinja.rateChaosPerDivine, 150)
  assert.equal(effNinja.hasCnRealPrice, false)

  // 国服统计命中国服实价条目数
  assert.equal(countBaseRowsWithCnRealPrice(rows, { baseQuotes: localQuotes, cnChaosPerDivine: 320 }), 3)

  // 2. 国服排序与最低价筛选联动 + 跳过“国际服挂单 < 5 隐藏”对国服实价/独有条目的误杀
  const cnDefaultSorted = filterBaseMarketItems(
    rows,
    { hideLowConfidence: true, minChaos: 80, sortBy: 'chaosDesc', cnRealPriceOnly: false },
    { isInternational: false, baseQuotes: localQuotes, cnChaosPerDivine: 320, marketChaosPerDivine: 150 }
  )
  // 鱼竿（无国服实价且 lowConfidence=true）应被隐藏；蛋白石戒指（有国服众包 260C 即使国际服挂单 < 5）和深渊腰带（国服独有 95C）必须保留！
  assert.deepEqual(
    cnDefaultSorted.map((r) => r.id),
    [
      'base:twilight-regalia-86-shaper', // 620C 本服实价
      'base:helical-ring-85', // 500C 国际服参考
      'base:opal-ring-84', // 260C 国服众包（不受国际服 lowConfidence 误杀，且通过 >= 80C 筛选）
      'cn-only:base:stygian-vise:ilvl86' // 95C 国服独有
    ]
  )

  // 最低价 >= 200C 应按有效主价过滤（保留 620 / 500 / 260，排除 95）
  const cnMin200 = filterBaseMarketItems(
    rows,
    { hideLowConfidence: true, minChaos: 200, sortBy: 'chaosDesc', cnRealPriceOnly: false },
    { isInternational: false, baseQuotes: localQuotes, cnChaosPerDivine: 320, marketChaosPerDivine: 150 }
  )
  assert.deepEqual(
    cnMin200.map((r) => r.id),
    ['base:twilight-regalia-86-shaper', 'base:helical-ring-85', 'base:opal-ring-84']
  )

  // 3. 开启「仅看国服实价」：仅展示命中本服核价或国服价格库的条目，且无视国际服低样本过滤
  const cnRealOnly = filterBaseMarketItems(
    rows,
    { hideLowConfidence: true, minChaos: 0, sortBy: 'chaosDesc', cnRealPriceOnly: true },
    { isInternational: false, baseQuotes: localQuotes, cnChaosPerDivine: 320, marketChaosPerDivine: 150 }
  )
  assert.deepEqual(
    cnRealOnly.map((r) => r.id),
    [
      'base:twilight-regalia-86-shaper',
      'base:opal-ring-84',
      'cn-only:base:stygian-vise:ilvl86'
    ]
  )

  // 4. 国际服行为不回归：忽略 crowdsourcedQuote / localQuotes / cnRealPriceOnly，完全沿用 poe.ninja chaosValue 与 lowConfidence
  const intlEffective = resolveBaseRowEffectivePrice(rows[1], {
    isInternational: true,
    localQuote: localQuotes[rows[1].id],
    cnChaosPerDivine: 320,
    marketChaosPerDivine: 150
  })
  assert.equal(intlEffective.source, 'ninja')
  assert.equal(intlEffective.chaosValue, 180)
  assert.equal(intlEffective.rateChaosPerDivine, 150)

  const intlList = filterBaseMarketItems(
    rows,
    { hideLowConfidence: true, minChaos: 50, sortBy: 'chaosDesc', cnRealPriceOnly: true },
    { isInternational: true, baseQuotes: localQuotes, cnChaosPerDivine: 320, marketChaosPerDivine: 150 }
  )
  assert.deepEqual(
    intlList.map((r) => r.id),
    ['base:helical-ring-85', 'base:twilight-regalia-86-shaper']
  )

  // 5. 动态提示文案与空态提示
  const cnNoticeHit = buildBaseMarketNoticeText({ isInternational: false, cnRealPriceCount: 132, totalCount: 11200, cnLeague: 'S31赛季' })
  assert.match(cnNoticeHit, /132/)
  assert.match(cnNoticeHit, /S31赛季/)
  assert.match(cnNoticeHit, /国服价格库/)

  const intlNotice = buildBaseMarketNoticeText({ isInternational: true, cnRealPriceCount: 0, totalCount: 11200 })
  assert.match(intlNotice, /poe\.ninja 提供国际服参考价/)

  const cnEmpty = resolveMarketEmptyState({ loading: false, hasLoaded: true, totalItems: 100, filteredItems: 0, cnRealPriceOnly: true })
  assert.equal(cnEmpty.kind, 'filtered-empty')
  assert.match(cnEmpty.title, /国服实价/)
  assert.equal(cnEmpty.showResetFilters, true)
})

test('ValuableBasesService 国服未手选赛季自动兜底当前活动挑战赛季、严格隔离永久区并补入国服独有 base:* 底材', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-cn-default-league-'))
  try {
    // 场景 A：用户未在设置中选赛季（getLeague/auth 均为空），自动从国服价格库/众包快照识别当前挑战赛季 S31赛季（跳过永久区），并补入国服独有 base:* 底材
    const crowdProvider = new CrowdsourcedPriceProvider({
      realm: 'cn',
      fetchImpl: async () => new Response(JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-30T11:00:00.000Z',
        realms: {
          cn: {
            leagues: {
              '永久区': {
                updatedAt: '2026-12-30T12:00:00.000Z',
                chaosPerDivine: 999,
                itemsByKey: {
                  'base:opal-ring:ilvl84': {
                    itemKey: 'base:opal-ring:ilvl84',
                    kind: 'base',
                    category: 'base',
                    nameZh: '蛋白石戒指',
                    nameEn: 'Opal Ring',
                    chaosValue: 888,
                    sellerCount: 10,
                    updatedAt: '2026-12-30T12:00:00.000Z'
                  }
                }
              },
              'S31赛季': {
                updatedAt: '2026-12-30T10:30:00.000Z',
                chaosPerDivine: 315,
                itemsByKey: {
                  'base:opal-ring:ilvl84': {
                    itemKey: 'base:opal-ring:ilvl84',
                    kind: 'base',
                    category: 'base',
                    nameZh: '蛋白石戒指',
                    nameEn: 'Opal Ring',
                    chaosValue: 75,
                    sellerCount: 8,
                    reporterCount: 3,
                    confidence: 'crowdsourced',
                    updatedAt: '2026-12-30T10:20:00.000Z'
                  },
                  // poe.ninja 未收录的国服独有底材
                  'base:stygian-vise:ilvl86:elder': {
                    itemKey: 'base:stygian-vise:ilvl86:elder',
                    kind: 'base',
                    category: 'base',
                    nameZh: '深渊腰带',
                    nameEn: 'Stygian Vise',
                    chaosValue: 210,
                    sellerCount: 6,
                    reporterCount: 2,
                    confidence: 'crowdsourced',
                    updatedAt: '2026-12-30T10:25:00.000Z'
                  },
                  // 缺少名称与映射的非法条目应安全忽略不报错
                  'base:unknown-phantom-item-xyz:ilvl86': {
                    itemKey: 'base:unknown-phantom-item-xyz:ilvl86',
                    kind: 'base',
                    category: 'base',
                    chaosValue: 50,
                    sellerCount: 3,
                    updatedAt: '2026-12-30T10:25:00.000Z'
                  },
                  // 非 base:* 条目（野兽）不应混入底材榜
                  'beast:craicic-chimeral': {
                    itemKey: 'beast:craicic-chimeral',
                    kind: 'beast',
                    category: 'beast',
                    nameZh: '深海奇美拉',
                    nameEn: 'Craicic Chimeral',
                    chaosValue: 350,
                    sellerCount: 12,
                    updatedAt: '2026-12-30T10:25:00.000Z'
                  }
                }
              }
            }
          }
        }
      }), { status: 200 })
    })

    const svcNoLeague = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache-a'),
      customPresetsFile: path.join(tmpDir, 'custom-a.json'),
      getLeague: () => '',
      auth: { getStatus: () => ({ authenticated: false, league: '', accountName: '' }) },
      crowdsourcedPriceProvider: crowdProvider,
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse([{ id: 'Covens', name: 'Covens' }])
        if (url.includes('type=BaseType')) {
          return jsonResponse({
            lines: [
              { name: 'Opal Ring', levelRequired: 84, variant: '', itemType: 'Ring', chaosValue: 40, listingCount: 50 }
            ]
          })
        }
        if (url.includes('type=ClusterJewel')) return jsonResponse({ lines: [] })
        return jsonResponse({ core: { primary: 'chaos', rates: { divine: 1 / 160 } }, items: [], lines: [] })
      }
    })

    const market = await svcNoLeague.fetchBaseMarket({ league: 'Covens' })
    assert.equal(market.cnLeague, 'S31赛季', '未选赛季应自动命中当前挑战赛季，严禁命中永久区')
    assert.equal(market.cnChaosPerDivine, 315, '应回传国服当前挑战赛季 D:C 汇率，严禁串用永久区 999 或国际服 160')
    assert.equal(market.chaosPerDivine, 160, 'poe.ninja 国际服参考汇率字段保持独立不被污染')
    assert.equal(market.cnCrowdsourcedCount, 2)

    const opal = market.items.find((i) => i.baseTypeEn === 'Opal Ring')
    assert.ok(opal)
    assert.equal(opal.hasNinjaReference, true)
    assert.equal(opal.crowdsourcedQuote.chaosValue, 75)

    const cnOnlyVise = market.items.find((i) => i.id === 'cn-only:base:stygian-vise:ilvl86:elder')
    assert.ok(cnOnlyVise, 'poe.ninja 未收录的国服独有 base:* 底材应补入列表')
    assert.equal(cnOnlyVise.baseTypeCn, '深渊腰带')
    assert.equal(cnOnlyVise.category, 'accessory')
    assert.equal(cnOnlyVise.itemLevel, 86)
    assert.deepEqual(cnOnlyVise.influences, ['elder'])
    assert.equal(cnOnlyVise.hasNinjaReference, false)
    assert.equal(cnOnlyVise.cnOnly, true)
    assert.equal(cnOnlyVise.chaosValue, 0)
    assert.equal(cnOnlyVise.change7d, null)
    assert.equal(cnOnlyVise.crowdsourcedQuote.chaosValue, 210)
    assert.equal(cnOnlyVise.crowdsourcedQuote.sellerCount, 6)

    assert.equal(market.items.some((i) => i.itemKey === 'base:unknown-phantom-item-xyz:ilvl86'), false, '缺失基本映射的条目应安全忽略')
    assert.equal(market.items.some((i) => i.itemKey === 'beast:craicic-chimeral'), false, '非底材条目不得混入高价底材榜')

    // 场景 B：用户显式选择永久区时，严禁回退挑战赛季或串用挑战赛季汇率
    const svcPermanent = new ValuableBasesService({
      server: { id: 'cn' },
      cacheDir: path.join(tmpDir, 'cache-b'),
      customPresetsFile: path.join(tmpDir, 'custom-b.json'),
      getLeague: () => '永久区',
      crowdsourcedPriceProvider: crowdProvider,
      fetchImpl: async (url) => {
        if (url.includes('/economy/leagues')) return jsonResponse([{ id: 'Covens', name: 'Covens' }])
        if (url.includes('type=BaseType')) {
          return jsonResponse({
            lines: [
              { name: 'Opal Ring', levelRequired: 84, variant: '', itemType: 'Ring', chaosValue: 40, listingCount: 50 }
            ]
          })
        }
        return jsonResponse({ lines: [], items: [] })
      }
    })
    const permMarket = await svcPermanent.fetchBaseMarket({ league: 'Covens' })
    assert.equal(permMarket.cnLeague, '永久区')
    assert.equal(permMarket.cnChaosPerDivine, 0, '隔离赛季（永久区）不得套用挑战赛季或自动 D:C 汇率')
    assert.equal(permMarket.items.find((i) => i.baseTypeEn === 'Opal Ring')?.crowdsourcedQuote?.chaosValue, 888)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('resolveCnBaseChaosPerDivine: 优先 marketCnRate、屏蔽 fallback:150 并在隔离区手配 crafting-override 正常生效', () => {
  // 1. 挑战赛季优先采用 marketMeta.cnChaosPerDivine（Tab 1 刷新后立即生效，不被旧 altChaosPerDivine 短路）
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 315,
      altChaosPerDivine: 340,
      altPriceSource: 'cn-price-db'
    }),
    315
  )

  // 2. 仅众包提供真实国服 D:C 汇率时，不被 listAltCombos 的 fallback:150 覆盖
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 295,
      altChaosPerDivine: 150,
      altPriceSource: 'fallback'
    }),
    295
  )

  // 3. 永久区/隔离赛季（marketCnRate = 0）且 alt 来源为 fallback（默认 150）时，必须返回 0 以保持原 C 展示
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 0,
      altChaosPerDivine: 150,
      altPriceSource: 'fallback'
    }),
    0
  )
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 0,
      altChaosPerDivine: 150,
      altPriceSource: ''
    }),
    0
  )
  // 确认 rate = 0 时 formatPrimaryPrice 安全回退为 C 展示而非错算为 D
  assert.equal(formatPrimaryPrice(888, 0, 'auto'), '888 C')
  assert.equal(formatPrimaryPrice(888, 0, 'divine'), '888 C')

  // 4. 永久区/隔离赛季手配 crafting-override 或实时采样 trade-sample 时，在 marketCnRate = 0 下正常回退生效
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 0,
      altChaosPerDivine: 420,
      altPriceSource: 'crafting-override'
    }),
    420
  )
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: false,
      marketCnChaosPerDivine: 0,
      altChaosPerDivine: 380,
      altPriceSource: 'trade-sample'
    }),
    380
  )

  // 5. 国际服模式恒返回 0，绝不串用
  assert.equal(
    resolveCnBaseChaosPerDivine({
      isInternational: true,
      marketCnChaosPerDivine: 315,
      altChaosPerDivine: 340,
      altPriceSource: 'cn-price-db'
    }),
    0
  )

  // 6. ValuableBasesView 接入校验：调用 resolveCnBaseChaosPerDivine 并传入 marketMeta.cnChaosPerDivine 与 altCurrencyPrices.source
  const viewSrc = readFileSync(path.resolve('src/domains/valuableBases/ValuableBasesView.vue'), 'utf8')
  assert.match(viewSrc, /resolveCnBaseChaosPerDivine\(\{[\s\S]*?marketCnChaosPerDivine:\s*marketMeta\.cnChaosPerDivine[\s\S]*?altPriceSource:\s*altCurrencyPrices\.value\?\.source/)
})

test('valuableBases 异步工作线程资产加载与 IPC 入口去同步化：getValuableBaseMapperAsync / loadCraftingDatasetAsync / searchCraftableBasesAsync / listBaseAltModifiersAsync 结果一致', async () => {
  const [asyncMapper, enAsyncDs] = await Promise.all([
    getValuableBaseMapperAsync(),
    loadCraftingDatasetAsync('international')
  ])
  assert.ok(asyncMapper.baseByEn.size > 500)
  assert.ok(asyncMapper.enchantByOption.size > 20)
  assert.ok(enAsyncDs.bases.length > 500)
  assert.ok(enAsyncDs.modifiers.length > 1000)

  const intlSvc = new ValuableBasesService({
    server: serverContext('international'),
    fetchImpl: async () => new Response(JSON.stringify({ lines: [] }), { status: 200 })
  })
  const [basesRes, modsRes] = await Promise.all([
    intlSvc.searchCraftableBasesAsync({ query: '暮光法衣', limit: 20 }),
    intlSvc.listBaseAltModifiersAsync({ baseId: 'base:628f5c4217a8591d', itemLevel: 86, query: '能量护盾' })
  ])
  assert.ok(basesRes.items.some((item) => item.baseNameCn.includes('暮光法衣')))
  assert.ok(modsRes.prefixes.length > 0 || modsRes.suffixes.length > 0)

  const ipcSrc = readFileSync(path.resolve('electron/modules/ipc/valuableBases.js'), 'utf8')
  assert.match(ipcSrc, /service\.searchCraftableBasesAsync\(payload\)/)
  assert.match(ipcSrc, /service\.listBaseAltModifiersAsync\(payload\)/)
})
