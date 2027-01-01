import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { featureAvailability, serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import {
  VALUATION_CATEGORIES,
  buildBaseItemKey,
  computeCategoryBreakdown,
  computeTabBreakdown,
  computeValuationSummary,
  diffValuationSnapshots,
  filterAndSortValuationItems,
  isLiveMarketLookupSupportedItem,
  parseBaseItemKey,
  recommendDefaultTabIds
} from '../shared/stashValuation.js'
import {
  PoeNinjaPriceProvider,
  buildPriceCatalog,
  parseExchangeDetails,
  parseExchangeOverview,
  parseStashItemOverview
} from '../electron/modules/stashValuation/priceProvider.js'
import {
  buildCnOrderbookSellRows,
  buildSellComparisonRows,
  computeCnOrderbookSellSummary,
  computeSellComparisonSummary,
  evaluateCnOrderbookSellItem,
  evaluateSellComparisonItem,
  formatTradeRatio,
  inferExchangeTypeForItem,
  isExchangeSellComparable
} from '../shared/stashSellComparison.js'
import {
  buildCnPriceCatalogFromSnapshot
} from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import { mapCnCurrencyCategory } from '../electron/modules/cnPriceDb/nameDictionary.js'
import {
  StashValuationClient,
  computeRateLimitDelayMs,
  normalizeValuationStashItem,
  normalizeValuationStashTabs
} from '../electron/modules/stashValuation/stashClient.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import {
  buildEnToZhNameMap,
  createValuationBatchContext,
  matchSingleItem,
  resolveUnidentifiedUniqueBlindboxKey,
  valuateStashItems
} from '../electron/modules/stashValuation/valuator.js'
import { resolveTrackedItemBaseValuation } from '../electron/modules/mapTracker/priceAdapter.js'
import { StashValuationRepository } from '../electron/modules/stashValuation/repository.js'
import {
  StashValuationService,
  buildLiveMarketTradeQuery
} from '../electron/modules/stashValuation/service.js'
import {
  copyStashItemName,
  hasActiveTextSelection,
  resolveDisplayedItemName
} from '../src/domains/stashValuation/copyItemName.js'

test('serverMode 与 IPC 门禁：stash-valuation 双服开放，双卖法仅国际服开放', () => {
  const intlCap = featureAvailability('international', 'stash-valuation')
  const cnCap = featureAvailability('cn', 'stash-valuation')
  assert.equal(intlCap.available, true)
  assert.equal(cnCap.available, true)

  const intlCtx = serverContext('international')
  const cnCtx = serverContext('cn')
  assert.equal(serverChannelFailure(intlCtx, 'stash-valuation:scan', false, []), null)
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:scan', false, []), null)
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:query-item-market-price', false, []), null)
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:fetch-sell-comparison', false, [])?.code, 'SERVER_FEATURE_UNAVAILABLE')
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:cancel-scan', false, []), null)
})

test('poe.ninja exchange 与 stash/item 解析、D:C 汇率提取及核心通货补全', () => {
  const exchangePayload = {
    core: {
      primary: 'chaos',
      rates: { divine: 0.005 },
      items: [
        { id: 'chaos', name: 'Chaos Orb', image: '/gen/image/chaos.png' },
        { id: 'divine', name: 'Divine Orb', image: '/gen/image/divine.png' }
      ]
    },
    items: [
      { id: 'accelerating-catalyst', name: 'Accelerating Catalyst', image: '/gen/image/cat.png', category: 'Catalysts' }
    ],
    lines: [
      { id: 'accelerating-catalyst', primaryValue: 2.5, volumePrimaryValue: 500, sparkline: { totalChange: 12.4 } }
    ]
  }
  const parsed = parseExchangeOverview(exchangePayload, 'currency')
  assert.equal(parsed.chaosPerDivine, 200)
  const cat = parsed.entries.find((e) => e.name === 'Accelerating Catalyst')
  assert.equal(cat.category, 'catalyst')
  assert.equal(cat.chaosValue, 2.5)
  assert.equal(cat.icon, 'https://web.poecdn.com/gen/image/cat.png')
  assert.ok(parsed.entries.some((e) => e.name === 'Chaos Orb' && e.chaosValue === 1))
  assert.ok(parsed.entries.some((e) => e.name === 'Divine Orb' && e.chaosValue === 200))

  const uniqueLines = parseStashItemOverview(
    {
      lines: [
        { name: 'Mageblood', baseType: 'Heavy Belt', chaosValue: 22000, listingCount: 150, sparkLine: { totalChange: 3.2 } },
        { name: 'Mageblood', baseType: 'Heavy Belt', variant: '5 Flasks', chaosValue: 600000, listingCount: 1 }
      ]
    },
    { type: 'UniqueAccessory', category: 'unique', confidence: 'estimated', kind: 'unique' }
  )
  assert.equal(uniqueLines.length, 2)
  assert.equal(uniqueLines[0].lowConfidence, false)
  assert.equal(uniqueLines[1].lowConfidence, true)
})

test('PoeNinjaPriceProvider 缓存命中、冷却与部分分类失败降级', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-val-price-'))
  try {
    let calls = 0
    const mockFetch = async (url) => {
      calls += 1
      if (url.includes('type=Currency')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            core: { primary: 'chaos', rates: { divine: 0.005 }, items: [] },
            items: [{ id: 'exalted', name: 'Exalted Orb', category: 'Currency' }],
            lines: [{ id: 'exalted', primaryValue: 15, volumePrimaryValue: 1000 }]
          })
        }
      }
      if (url.includes('type=Essence')) {
        throw new Error('simulated timeout')
      }
      return { ok: true, status: 200, json: async () => ({ lines: [], items: [] }) }
    }

    let nowMs = 1_700_000_000_000
    const provider = new PoeNinjaPriceProvider({
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
      now: () => nowMs
    })

    const first = await provider.fetchLeaguePrices({ league: 'Covens', force: false })
    assert.equal(first.fromCache, false)
    assert.equal(first.chaosPerDivine, 200)
    assert.ok(first.warnings.some((w) => w.includes('Essence')))
    const callsAfterFirst = calls

    // TTL 内复用缓存
    nowMs += 60 * 1000
    const second = await provider.fetchLeaguePrices({ league: 'Covens', force: false })
    assert.equal(second.fromCache, true)
    assert.equal(calls, callsAfterFirst)

    // 30 秒冷却内强制刷新也复用
    const third = await provider.fetchLeaguePrices({ league: 'Covens', force: true })
    assert.equal(third.fromCache, false)
    assert.ok(calls > callsAfterFirst)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('限流响应头计算与仓库页归一化 / 智能预选', () => {
  const mkHeaders = (obj) => ({ get: (k) => obj[k.toLowerCase()] || null })
  assert.equal(computeRateLimitDelayMs(mkHeaders({})), 350)
  assert.equal(
    computeRateLimitDelayMs(mkHeaders({
      'x-rate-limit-account': '15:60:60',
      'x-rate-limit-account-state': '14:60:0'
    })),
    5000
  )
  assert.equal(
    computeRateLimitDelayMs(mkHeaders({
      'x-rate-limit-account': '15:60:60',
      'x-rate-limit-account-state': '16:60:12'
    })),
    13000
  )

  const tabs = normalizeValuationStashTabs({
    tabs: [
      { id: 't1', i: 0, n: 'Currency', type: 'CurrencyStash', colour: { r: 200, g: 150, b: 50 } },
      { id: 't2', i: 1, n: 'Essences', type: 'EssenceStash' },
      { id: 't3', i: 2, n: 'Maps', type: 'MapStash' },
      { id: 't4', i: 3, n: 'Dump', type: 'QuadStash' },
      { id: 't5', i: 4, n: 'Old Currency (Remove-only)', type: 'CurrencyStash' }
    ]
  })
  assert.equal(tabs.find((t) => t.id === 't1').recommended, true)
  assert.equal(tabs.find((t) => t.id === 't3').supported, false)
  assert.equal(tabs.find((t) => t.id === 't5').removeOnly, true)
  assert.deepEqual(recommendDefaultTabIds(tabs), ['t1', 't2'])
})

test('全量估价匹配引擎：精确物品跨页合并、暗金防变体误估、未鉴定暗金、技能宝石、菌潮图与星团珠宝', () => {
  const catalog = buildPriceCatalog({
    league: 'Covens',
    chaosPerDivine: 200,
    exchangeEntries: [
      { name: 'Chaos Orb', category: 'currency', confidence: 'exact', chaosValue: 1, change7d: 0 },
      { name: 'Divine Orb', category: 'currency', confidence: 'exact', chaosValue: 200, change7d: 5 },
      { name: 'Deafening Essence of Greed', category: 'essence', confidence: 'exact', chaosValue: 8, change7d: -2 }
    ],
    stashEntries: [
      { kind: 'unique', name: 'Mageblood', baseType: 'Heavy Belt', category: 'unique', confidence: 'estimated', chaosValue: 22000, links: 0, variant: '', listingCount: 120, lowConfidence: false },
      { kind: 'unique', name: 'Mageblood', baseType: 'Heavy Belt', category: 'unique', confidence: 'estimated', chaosValue: 600000, links: 0, variant: '5 Flasks', listingCount: 1, lowConfidence: true },
      { kind: 'unique', name: 'Lightning Coil', baseType: 'Desert Brigandine', category: 'unique', confidence: 'estimated', chaosValue: 20, links: 0, listingCount: 90, lowConfidence: false },
      { kind: 'unique', name: 'Lightning Coil', baseType: 'Desert Brigandine', category: 'unique', confidence: 'estimated', chaosValue: 420, links: 6, listingCount: 30, lowConfidence: false },
      { kind: 'gem', name: 'Enlighten Support', category: 'gem', confidence: 'estimated', chaosValue: 1800, gemLevel: 3, gemQuality: 0, corrupted: false, listingCount: 60, lowConfidence: false },
      { kind: 'gem', name: 'Enlighten Support', category: 'gem', confidence: 'estimated', chaosValue: 999999, gemLevel: 3, gemQuality: 0, corrupted: false, listingCount: 1, lowConfidence: true },
      { kind: 'blightedMap', name: 'Blighted Map (Tier 16)', category: 'map', confidence: 'estimated', chaosValue: 12, listingCount: 500, lowConfidence: false },
      { kind: 'cluster', name: '6% increased Mana Reservation Efficiency of Skills', baseType: 'Small Cluster Jewel', category: 'cluster', confidence: 'estimated', chaosValue: 2500, levelRequired: 84, variant: '3 passives', listingCount: 100, lowConfidence: false }
    ]
  })

  const enToZhMap = buildEnToZhNameMap([
    { kind: 'dat', table: 'BaseItemTypes.dat64', field: 'Name', en: 'Divine Orb', cn: '神圣石' }
  ])

  const result = valuateStashItems({
    priceCatalog: catalog,
    enToZhMap,
    tabResults: [
      {
        tab: { id: 't1', name: 'Currency' },
        items: [
          { baseType: 'Divine Orb', typeLine: 'Divine Orb', stackSize: 3, frameType: 5 },
          { baseType: 'Deafening Essence of Greed', typeLine: 'Deafening Essence of Greed', stackSize: 10, frameType: 5 }
        ]
      },
      {
        tab: { id: 't2', name: 'Dump' },
        items: [
          { baseType: 'Divine Orb', typeLine: 'Divine Orb', stackSize: 2, frameType: 5 },
          { name: 'Mageblood', baseType: 'Heavy Belt', stackSize: 1, frameType: 3, identified: true, maxLinks: 0 },
          { name: '', baseType: 'Heavy Belt', stackSize: 1, frameType: 3, identified: false, maxLinks: 0 },
          { name: 'Lightning Coil', baseType: 'Desert Brigandine', stackSize: 1, frameType: 3, identified: true, maxLinks: 6 },
          { baseType: 'Enlighten Support', typeLine: 'Enlighten Support', stackSize: 1, frameType: 4, corrupted: false, properties: [{ name: 'Level', values: ['3'] }] },
          { baseType: 'Blighted Dunes Map', typeLine: 'Blighted Dunes Map', stackSize: 2, frameType: 0, properties: [{ name: 'Map Tier', values: ['16'] }] },
          { baseType: 'Small Cluster Jewel', typeLine: 'Small Cluster Jewel', stackSize: 1, frameType: 2, ilvl: 85, enchantMods: ['Adds 3 Passive Skills', 'Added Small Passive Skills grant: 6% increased Mana Reservation Efficiency of Skills'] }
        ]
      }
    ]
  })

  const divine = result.items.find((i) => i.name === 'Divine Orb')
  assert.equal(divine.stackSize, 5)
  assert.equal(divine.totalChaos, 1000)
  assert.equal(divine.zhName, '神圣石')
  assert.equal(divine.tabBreakdown.length, 2)

  const mageblood = result.items.find((i) => i.name === 'Mageblood')
  assert.equal(mageblood.unitChaos, 22000)
  assert.equal(mageblood.confidence, 'estimated')

  const unidUnique = result.items.find((i) => i.valuationKey.includes('unid-unique'))
  assert.equal(unidUnique.confidence, 'unpriced')

  const coil = result.items.find((i) => i.name === 'Lightning Coil')
  assert.equal(coil.unitChaos, 420)
  assert.ok(coil.displayVariant.includes('6L'))

  const enlighten = result.items.find((i) => i.name === 'Enlighten Support')
  assert.equal(enlighten.unitChaos, 1800)

  const blighted = result.items.find((i) => i.valuationKey === 'map:blighted:t16')
  assert.equal(blighted.totalChaos, 24)

  const cluster = result.items.find((i) => i.category === 'cluster')
  assert.equal(cluster.unitChaos, 2500)
})

test('汇总口径、手动改价与剔除、单价排序、占比分布与双快照 Diff', () => {
  const items = [
    { valuationKey: 'exact:divine orb', name: 'Divine Orb', zhName: '神圣石', category: 'currency', confidence: 'exact', unitChaos: 200, stackSize: 5, change7d: 4, tabBreakdown: [{ tabId: 't1', tabName: 'Currency', stackSize: 5 }] },
    { valuationKey: 'exact:essence', name: 'Deafening Essence of Greed', zhName: '贪婪精华', category: 'essence', confidence: 'exact', unitChaos: 10, stackSize: 20, change7d: -5, tabBreakdown: [{ tabId: 't2', tabName: 'Essence', stackSize: 20 }] },
    { valuationKey: 'unique:mageblood', name: 'Mageblood', zhName: '魔血', category: 'unique', confidence: 'estimated', unitChaos: 20000, stackSize: 1, change7d: 1, tabBreakdown: [{ tabId: 't3', tabName: 'Dump', stackSize: 1 }] },
    { valuationKey: 'exact:dust', name: 'Scroll of Wisdom', zhName: '知识卷轴', category: 'currency', confidence: 'exact', unitChaos: 0.05, stackSize: 10, change7d: 0, tabBreakdown: [{ tabId: 't1', tabName: 'Currency', stackSize: 10 }] }
  ]

  // 全量汇总 + 低价过滤 (>= 1c)
  const sumFull = computeValuationSummary(items, { chaosPerDivine: 200, minUnitChaos: 1 })
  assert.equal(sumFull.exactChaos, 1200)
  assert.equal(sumFull.estimatedChaos, 20000)
  assert.equal(sumFull.totalChaos, 21200)
  assert.equal(sumFull.filteredOutDustCount, 1)

  // 一键排除仅供参考
  const sumExactOnly = computeValuationSummary(items, { chaosPerDivine: 200, excludeEstimated: true, minUnitChaos: 1 })
  assert.equal(sumExactOnly.totalChaos, 1200)

  // 手动改价 + 剔除
  const sumAdjusted = computeValuationSummary(items, {
    chaosPerDivine: 200,
    overrides: { 'exact:essence': { chaosValue: 15 } },
    excludedKeys: ['unique:mageblood'],
    minUnitChaos: 1
  })
  assert.equal(sumAdjusted.totalChaos, 1300) // 1000 + 20*15
  assert.equal(sumAdjusted.excludedCount, 1)
  assert.equal(sumAdjusted.overriddenCount, 1)

  // 单价排序
  const byUnitAsc = filterAndSortValuationItems(items, {
    chaosPerDivine: 200,
    sortBy: 'unitChaos',
    sortOrder: 'asc'
  })
  assert.equal(byUnitAsc[0].name, 'Scroll of Wisdom')
  assert.equal(byUnitAsc.at(-1).name, 'Mageblood')

  // 中英文搜索
  const searched = filterAndSortValuationItems(items, { search: '神圣' })
  assert.equal(searched.length, 1)
  assert.equal(searched[0].name, 'Divine Orb')

  // 分类占比 & 仓库页占比
  const catBreak = computeCategoryBreakdown(items, { chaosPerDivine: 200, excludeEstimated: true, minUnitChaos: 1 })
  assert.equal(catBreak[0].category, 'currency')
  assert.equal(catBreak[0].totalChaos, 1000)
  const tabBreak = computeTabBreakdown(items, [{ id: 't1', name: 'Currency' }, { id: 't2', name: 'Essence' }], { chaosPerDivine: 200, excludeEstimated: true, minUnitChaos: 1 })
  assert.equal(tabBreak[0].tabId, 't1')

  // 双快照 Diff
  const snapA = {
    id: 's1',
    createdAt: '2026-11-30T10:00:00.000Z',
    chaosPerDivine: 200,
    items: [
      { valuationKey: 'exact:divine orb', name: 'Divine Orb', category: 'currency', confidence: 'exact', unitChaos: 200, stackSize: 5 }
    ]
  }
  const snapB = {
    id: 's2',
    createdAt: '2026-11-30T11:00:00.000Z',
    chaosPerDivine: 200,
    items: [
      { valuationKey: 'exact:divine orb', name: 'Divine Orb', category: 'currency', confidence: 'exact', unitChaos: 200, stackSize: 8 },
      { valuationKey: 'exact:essence', name: 'Essence', category: 'essence', confidence: 'exact', unitChaos: 10, stackSize: 10 }
    ]
  }
  const diff = diffValuationSnapshots(snapA, snapB)
  assert.equal(diff.totalDeltaChaos, 700)
  assert.equal(diff.totalDeltaDivine, 3.5)
  assert.equal(diff.divinePerHour, 3.5)
  assert.equal(diff.changes.length, 2)
})

test('StashValuationService 端到端扫描、持久化、改价与取消', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-val-svc-'))
  try {
    const mockSession = {
      fetch: async (url) => {
        if (url.includes('tabs=1')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify({
              tabs: [
                { id: 'c1', i: 0, n: 'Currency', type: 'CurrencyStash' },
                { id: 'm1', i: 1, n: 'Maps', type: 'MapStash' }
              ]
            })
          }
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({
            items: [
              { id: 'i1', baseType: 'Divine Orb', typeLine: 'Divine Orb', stackSize: 4, frameType: 5 }
            ]
          })
        }
      }
    }

    const fakeProvider = {
      id: 'poe.ninja',
      loadCachedCatalog: async () => null,
      fetchLeaguePrices: async ({ league }) => buildPriceCatalog({
        league,
        chaosPerDivine: 200,
        exchangeEntries: [{ name: 'Divine Orb', category: 'currency', confidence: 'exact', chaosValue: 200 }]
      })
    }

    const service = new StashValuationService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'ExileTest' }) },
      stashClient: new StashValuationClient({
        session: mockSession,
        getAuthStatus: () => ({ authenticated: true, accountName: 'ExileTest' }),
        sleepImpl: async () => {}
      }),
      priceProvider: fakeProvider,
      repository: new StashValuationRepository(tmpDir)
    })

    const res = await service.scan({ league: 'Covens' })
    assert.equal(res.latestSnapshot.summary.totalChaos, 800)
    assert.equal(res.latestSnapshot.summary.totalDivine, 4)
    assert.equal(res.snapshots.length, 1)

    const prefsAfterOverride = await service.setOverride({
      league: 'Covens',
      valuationKey: 'exact:divine orb',
      chaosValue: 250
    })
    assert.equal(prefsAfterOverride.overrides['exact:divine orb'].chaosValue, 250)

    const renamed = await service.renameSnapshot({
      league: 'Covens',
      snapshotId: res.latestSnapshot.id,
      label: '刷图前基准'
    })
    assert.equal(renamed.snapshot.label, '刷图前基准')

    const deleted = await service.deleteSnapshot({
      league: 'Covens',
      snapshotId: res.latestSnapshot.id
    })
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.snapshots.length, 0)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('出售比价 IPC 门禁与 parseExchangeDetails 双经济体解析', () => {
  const intlCtx = serverContext('international')
  const cnCtx = serverContext('cn')
  assert.equal(serverChannelFailure(intlCtx, 'stash-valuation:fetch-sell-comparison', false, []), null)
  assert.equal(
    serverChannelFailure(cnCtx, 'stash-valuation:fetch-sell-comparison', false, [])?.code,
    'SERVER_FEATURE_UNAVAILABLE'
  )
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:cancel-sell-comparison', false, []), null)

  // primary === 'chaos'
  const chaosPrimary = parseExchangeDetails(
    {
      core: { primary: 'chaos', rates: { divine: 0.00595 } },
      item: { id: 'awakeners-orb', detailsId: 'awakeners-orb', name: "Awakener's Orb" },
      pairs: [
        { id: 'chaos', rate: 341.2, volumePrimaryValue: 65516 },
        { id: 'divine', rate: 2.4, volumePrimaryValue: 73528 }
      ]
    },
    { exchangeType: 'Currency', detailsId: 'awakeners-orb', fetchedAt: 1000 }
  )
  assert.equal(chaosPrimary.exchangeType, 'Currency')
  assert.equal(chaosPrimary.chaos.rate, 341.2)
  assert.equal(chaosPrimary.chaos.volumeChaos, 65516)
  assert.equal(chaosPrimary.divine.rate, 2.4)
  assert.equal(chaosPrimary.divine.volumeChaos, 73528)
  assert.ok(Math.abs(chaosPrimary.sourceChaosPerDivine - 168.0672) < 0.01)

  // primary === 'divine'（赛季后期神圣石为主计价单位）
  const divinePrimary = parseExchangeDetails(
    {
      core: { primary: 'divine', rates: { chaos: 200 } },
      item: { id: 'orb-of-conflict', detailsId: 'orb-of-conflict', name: 'Orb of Conflict' },
      pairs: [
        { id: 'chaos', rate: 220, volumePrimaryValue: 50 },
        { id: 'divine', rate: 1.25, volumePrimaryValue: 80 }
      ]
    },
    { exchangeType: 'Currency', detailsId: 'orb-of-conflict', fetchedAt: 2000 }
  )
  assert.equal(divinePrimary.sourceChaosPerDivine, 200)
  assert.equal(divinePrimary.chaos.volumeChaos, 10000)
  assert.equal(divinePrimary.divine.volumeChaos, 16000)
})

test('evaluateSellComparisonItem：卖 D、卖 C、不足 1 D 持仓门槛、严格流动性风控与平价判定', () => {
  const rate = 168

  // 1. 排除 C/D 自身与暗金
  assert.equal(isExchangeSellComparable({ name: 'Chaos Orb', source: 'poe.ninja:exchange' }), false)
  assert.equal(isExchangeSellComparable({ name: 'Divine Orb', source: 'poe.ninja:exchange' }), false)
  assert.equal(isExchangeSellComparable({ name: 'Mageblood', category: 'unique', valuationKey: 'unique:mageblood' }), false)
  assert.equal(isExchangeSellComparable({ name: "Awakener's Orb", source: 'poe.ninja:exchange' }), true)
  assert.equal(inferExchangeTypeForItem({ name: 'Prime Chaotic Resonator', category: 'fossil' }), 'Resonator')
  assert.equal(formatTradeRatio(2.4, 'D'), '1 个 ≈ 2.4 D')
  assert.equal(formatTradeRatio(0.25, 'C'), '4 个 ≈ 1 C')

  // 2. 推荐卖 D（持仓 >= 1 D）
  const sellD = evaluateSellComparisonItem(
    { valuationKey: "exact:awakener's orb", name: "Awakener's Orb", stackSize: 2, source: 'poe.ninja:exchange' },
    { chaos: { rate: 341.2, volumeChaos: 65516 }, divine: { rate: 2.4, volumeChaos: 73528 } },
    { chaosPerDivine: rate }
  )
  assert.equal(sellD.status, 'sell_divine')
  assert.equal(sellD.actionableCurrency, 'divine')
  assert.equal(sellD.canReachOneDivine, true)
  assert.ok(sellD.actionableExtraChaos > 120)
  assert.equal(sellD.expectedReceiveDivine, 4.8)

  // 3. 推荐卖 C
  const sellC = evaluateSellComparisonItem(
    { valuationKey: 'exact:fracturing shard', name: 'Fracturing Shard', stackSize: 10, source: 'poe.ninja:exchange' },
    { chaos: { rate: 60.46, volumeChaos: 21191 }, divine: { rate: 0.3, volumeChaos: 2500 } },
    { chaosPerDivine: rate }
  )
  assert.equal(sellC.status, 'sell_chaos')
  assert.equal(sellC.actionableCurrency, 'chaos')
  assert.ok(sellC.actionableExtraChaos > 100)

  // 4. 卖 D 单价更优但持仓不足 1 D -> hold_for_divine，且不计入立即可多赚
  const holdD = evaluateSellComparisonItem(
    { valuationKey: 'exact:abrasive catalyst', name: 'Abrasive Catalyst', stackSize: 40, source: 'poe.ninja:exchange' },
    { chaos: { rate: 0.241, volumeChaos: 5000 }, divine: { rate: 0.01, volumeChaos: 1200 } },
    { chaosPerDivine: rate }
  )
  assert.equal(holdD.status, 'hold_for_divine')
  assert.equal(holdD.neededForOneDivine, 100)
  assert.equal(holdD.shortfallForOneDivine, 60)
  assert.equal(holdD.actionableExtraChaos, 0)
  assert.ok(holdD.potentialExtraChaos > 50)

  // 5. 低流动性虚高陷阱（Echo of Loneliness：D 侧成交额 140 C < 2 D = 336 C 且 < C 侧 5%）
  const guarded = evaluateSellComparisonItem(
    { valuationKey: 'exact:echo of loneliness', name: 'Echo of Loneliness', stackSize: 3, source: 'poe.ninja:exchange' },
    { chaos: { rate: 57.05, volumeChaos: 5477 }, divine: { rate: 1, volumeChaos: 140.1 } },
    { chaosPerDivine: rate }
  )
  assert.equal(guarded.status, 'sell_chaos_safe')
  assert.equal(guarded.liquidityGuarded, true)
  assert.equal(guarded.actionableCurrency, 'chaos')
  assert.equal(guarded.actionableExtraChaos, 0)

  // 6. 双侧低流动
  const bothLow = evaluateSellComparisonItem(
    { valuationKey: 'exact:rare fossil', name: 'Rare Fossil', stackSize: 2, source: 'poe.ninja:exchange' },
    { chaos: { rate: 20, volumeChaos: 100 }, divine: { rate: 0.2, volumeChaos: 120 } },
    { chaosPerDivine: rate }
  )
  assert.equal(bothLow.status, 'both_low_liquidity')
  assert.equal(bothLow.actionableCurrency, null)

  // 7. 平价（价差 <= 3%）与自定义汇率翻转
  const evenRow = evaluateSellComparisonItem(
    { valuationKey: 'exact:orb of conflict', name: 'Orb of Conflict', stackSize: 2, source: 'poe.ninja:exchange' },
    { chaos: { rate: 166, volumeChaos: 30000 }, divine: { rate: 1, volumeChaos: 30000 } },
    { chaosPerDivine: 168 }
  )
  assert.equal(evenRow.status, 'even')
  assert.equal(evenRow.actionableExtraChaos, 0)

  // 汇率微调到 1 D = 180 C 后，1 D = 180 C vs 166 C (+8.4%) 立刻翻转为推荐卖 D
  const flipped = evaluateSellComparisonItem(
    { valuationKey: 'exact:orb of conflict', name: 'Orb of Conflict', stackSize: 2, source: 'poe.ninja:exchange' },
    { chaos: { rate: 166, volumeChaos: 30000 }, divine: { rate: 1, volumeChaos: 30000 } },
    { chaosPerDivine: 180 }
  )
  assert.equal(flipped.status, 'sell_divine')
  assert.equal(flipped.actionableExtraChaos, 28)
})

test('buildSellComparisonRows 与 computeSellComparisonSummary 待售清单汇总', () => {
  const items = [
    { valuationKey: 'exact:a', name: 'Item A', stackSize: 2, effectiveTotalChaos: 680, source: 'poe.ninja:exchange' },
    { valuationKey: 'exact:b', name: 'Item B', stackSize: 10, effectiveTotalChaos: 600, source: 'poe.ninja:exchange' },
    { valuationKey: 'exact:c', name: 'Item C', stackSize: 40, effectiveTotalChaos: 30, source: 'poe.ninja:exchange' },
    { valuationKey: 'exact:dust', name: 'Dust', stackSize: 5, effectiveTotalChaos: 5, source: 'poe.ninja:exchange' }
  ]
  const quotes = {
    'exact:a': { chaos: { rate: 340, volumeChaos: 50000 }, divine: { rate: 2.4, volumeChaos: 50000 } },
    'exact:b': { chaos: { rate: 60, volumeChaos: 20000 }, divine: { rate: 0.3, volumeChaos: 5000 } },
    'exact:c': { chaos: { rate: 0.5, volumeChaos: 5000 }, divine: { rate: 0.01, volumeChaos: 2000 } }
  }

  const rows = buildSellComparisonRows(items, quotes, { chaosPerDivine: 168, minTotalChaos: 20 })
  assert.equal(rows.length, 3) // dust 被 20C 门槛过滤
  assert.equal(rows[0].valuationKey, 'exact:a') // 默认按物品总价降序排列
  assert.equal(rows[1].valuationKey, 'exact:b')
  assert.equal(rows[2].valuationKey, 'exact:c')

  // 验证即使高价物品无差价，默认仍按总价排在前面，而切到 extraChaos 才按差价排
  const sortItems = [
    { valuationKey: 'exact:high-even', name: 'High Even', stackSize: 5, effectiveTotalChaos: 1000, source: 'poe.ninja:exchange' },
    { valuationKey: 'exact:mid-gain', name: 'Mid Gain', stackSize: 2, effectiveTotalChaos: 400, source: 'poe.ninja:exchange' }
  ]
  const sortQuotes = {
    'exact:high-even': { chaos: { rate: 200, volumeChaos: 50000 }, divine: { rate: 1.19, volumeChaos: 50000 } },
    'exact:mid-gain': { chaos: { rate: 200, volumeChaos: 50000 }, divine: { rate: 1.5, volumeChaos: 50000 } }
  }
  const byTotal = buildSellComparisonRows(sortItems, sortQuotes, { chaosPerDivine: 168 })
  assert.equal(byTotal[0].valuationKey, 'exact:high-even')
  const byExtra = buildSellComparisonRows(sortItems, sortQuotes, { chaosPerDivine: 168, sortBy: 'extraChaos' })
  assert.equal(byExtra[0].valuationKey, 'exact:mid-gain')

  const summary = computeSellComparisonSummary(rows, {
    selectedKeys: ['exact:a', 'exact:b'],
    chaosPerDivine: 168
  })
  assert.equal(summary.sellDivineCount, 1)
  assert.equal(summary.sellChaosCount, 1)
  assert.equal(summary.holdForDivineCount, 1)
  assert.equal(summary.selected.count, 2)
  assert.equal(summary.selected.receiveDivine, 4.8)
  assert.equal(summary.selected.receiveChaos, 600)
  assert.ok(summary.selected.extraChaos > 200)
  // hold_for_divine 不计入 actionableExtraChaos，仅计入 potentialHoldExtraChaos
  assert.equal(summary.actionableExtraChaos, summary.selected.extraChaos)
  assert.ok(summary.potentialHoldExtraChaos > 40)
})

test('PoeNinjaPriceProvider 双价缓存、部分失败降级、取消中断与 StashValuationService 旧快照兼容', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-val-pair-'))
  try {
    let fetchCalls = 0
    const mockFetch = async (url) => {
      fetchCalls += 1
      if (url.includes('id=awakeners-orb')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            core: { primary: 'chaos', rates: { divine: 0.005 } },
            item: { id: 'awakeners-orb', detailsId: 'awakeners-orb', name: "Awakener's Orb" },
            pairs: [
              { id: 'chaos', rate: 350, volumePrimaryValue: 50000 },
              { id: 'divine', rate: 2.2, volumePrimaryValue: 50000 }
            ]
          })
        }
      }
      throw new Error('simulated pair failure')
    }

    let nowMs = 1_700_000_000_000
    const provider1 = new PoeNinjaPriceProvider({
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
      now: () => nowMs
    })

    const targets = [
      { valuationKey: "exact:awakener's orb", detailsId: 'awakeners-orb', exchangeType: 'Currency', name: "Awakener's Orb" },
      { valuationKey: 'exact:broken-scarab', detailsId: 'broken-scarab', exchangeType: 'Scarab', name: 'Broken Scarab' }
    ]

    const first = await provider1.fetchExchangePairQuotes({ league: 'Covens', targets })
    assert.equal(first.fetchedCount, 1)
    assert.equal(first.failedCount, 1)
    assert.equal(first.warnings.length, 1)
    assert.equal(first.quotes["exact:awakener's orb"].divine.rate, 2.2)

    // 新建 Provider 实例验证磁盘缓存命中
    const provider2 = new PoeNinjaPriceProvider({
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
      now: () => nowMs + 60_000
    })
    const cachedOnly = await provider2.fetchExchangePairQuotes({
      league: 'Covens',
      targets: [targets[0]]
    })
    assert.equal(cachedOnly.cachedCount, 1)
    assert.equal(cachedOnly.fetchedCount, 0)
    assert.equal(fetchCalls, 2)

    // 验证旧快照未记录 exchangeType 时，service.fetchSellComparison 自动推断补齐
    const repo = new StashValuationRepository(path.join(tmpDir, 'repo'))
    await repo.saveSnapshot('Covens', {
      id: 'legacy-snap',
      league: 'Covens',
      createdAt: new Date(nowMs).toISOString(),
      chaosPerDivine: 200,
      selectedTabs: [],
      items: [
        {
          valuationKey: "exact:awakener's orb",
          name: "Awakener's Orb",
          category: 'currency',
          detailsId: 'awakeners-orb',
          // 刻意不写 exchangeType，模拟历史快照
          unitChaos: 350,
          stackSize: 2,
          totalChaos: 700,
          source: 'poe.ninja:exchange'
        }
      ]
    })

    const service = new StashValuationService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'ExileTest' }) },
      stashClient: { getCachedTabs: () => [], clearCache: () => {} },
      priceProvider: provider2,
      repository: repo
    })

    const cmpRes = await service.fetchSellComparison({ league: 'Covens', minTotalChaos: 20 })
    assert.equal(cmpRes.stats.requested, 1)
    assert.equal(cmpRes.stats.cachedCount, 1)
    assert.equal(cmpRes.pairQuotes["exact:awakener's orb"].divine.rate, 2.2)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('国服浮士德盘口风险：5 类异常盘口、正常中性不推荐挂单、筛选排序与风险汇总', () => {
  const rate = 360

  // 排除中英文 C/D 自身，允许国服 cn-price-db:currency
  assert.equal(isExchangeSellComparable({ name: '混沌石', engname: 'Chaos Orb', source: 'cn-price-db:currency' }), false)
  assert.equal(isExchangeSellComparable({ name: '神圣石', engname: 'Divine Orb', source: 'cn-price-db:currency' }), false)
  assert.equal(isExchangeSellComparable({ name: '倒映薄雾', engname: 'Reflecting Mist', source: 'cn-price-db:currency' }), true)

  // 1. 正常盘口（含原先 10% 价差与 2% 价差以及仅买单）：均归为 normal，中性不告警、绝不产出「推荐挂单」与「多赚」
  const normalMidSpread = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:倒映薄雾',
    name: '倒映薄雾',
    engname: 'Reflecting Mist',
    category: 'currency',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 68315,
    unitChaos: 34157.5,
    bidChaos: 32445,
    askChaos: 35870,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(normalMidSpread.status, 'normal')
  assert.equal(normalMidSpread.isRisk, false)
  assert.equal(normalMidSpread.badgeLabel, '正常')
  assert.equal(normalMidSpread.hasSpread, true)
  assert.ok(normalMidSpread.rawSpreadPct > 10 && normalMidSpread.rawSpreadPct < 11)
  assert.equal('recommendedMethod' in normalMidSpread, false)
  assert.equal('actionableExtraChaos' in normalMidSpread, false)
  assert.doesNotMatch(normalMidSpread.badgeLabel, /推荐挂单|多赚/)
  assert.doesNotMatch(normalMidSpread.reasonText, /推荐挂单|多赚/)

  const normalTightSpread = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:卡兰德的魔镜',
    name: '卡兰德的魔镜',
    category: 'currency',
    source: 'cn-price-db:currency',
    stackSize: 1,
    effectiveTotalChaos: 784448,
    unitChaos: 784448,
    bidChaos: 775796,
    askChaos: 793100,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(normalTightSpread.status, 'normal')
  assert.equal(normalTightSpread.isRisk, false)

  const bidOnlyNormal = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:bid-only',
    name: '仅买单通货',
    source: 'cn-price-db:currency',
    stackSize: 3,
    effectiveTotalChaos: 150,
    unitChaos: 50,
    bidChaos: 50,
    askChaos: null,
    depthScore: 4
  }, { chaosPerDivine: rate })
  assert.equal(bidOnlyNormal.status, 'normal')
  assert.equal(bidOnlyNormal.isRisk, false)
  assert.equal(bidOnlyNormal.hasSpread, false)
  assert.equal(bidOnlyNormal.rawSpreadPct, null)

  // 2. 盘口偏薄（thin_depth：仅当显式有限深度 depthScore < 2 时触发；深度未知 null/undefined 不误报）
  const thinDepth = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:慈父之爱',
    name: '慈父之爱',
    category: 'divination',
    source: 'cn-price-db:currency',
    stackSize: 1,
    effectiveTotalChaos: 23432.5,
    unitChaos: 23432.5,
    bidChaos: 23432.5,
    askChaos: 77507.5,
    depthScore: 1
  }, { chaosPerDivine: rate })
  assert.equal(thinDepth.status, 'thin_depth')
  assert.equal(thinDepth.isRisk, true)
  assert.equal(thinDepth.badgeLabel, '盘口偏薄')
  assert.match(thinDepth.riskHint, /深度 1\/5/)

  const zeroDepthTwoSided = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:zero-depth-two-sided',
    name: '零深度双边通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 200,
    unitChaos: 100,
    bidChaos: 95,
    askChaos: 105,
    depthScore: 0
  }, { chaosPerDivine: rate })
  assert.equal(zeroDepthTwoSided.status, 'thin_depth')
  assert.equal(zeroDepthTwoSided.isRisk, true)
  assert.match(zeroDepthTwoSided.riskHint, /深度 0\/5/)

  // 小数深度边界（1.5 / 1.99 < 2）严禁提前 Math.round 进位成 2 导致漏报 thin_depth
  for (const fracDepth of [1.5, 1.99]) {
    const fracThin = evaluateCnOrderbookSellItem({
      valuationKey: `exact:frac-depth-${fracDepth}`,
      name: `小数深度通货-${fracDepth}`,
      source: 'cn-price-db:currency',
      stackSize: 2,
      effectiveTotalChaos: 99,
      unitChaos: 49.5,
      bidChaos: 49,
      askChaos: 50,
      depthScore: fracDepth
    }, { chaosPerDivine: rate })
    assert.equal(fracThin.status, 'thin_depth', `depthScore=${fracDepth} 应判定为 thin_depth`)
    assert.equal(fracThin.isRisk, true)
    assert.equal(fracThin.depthScore, fracDepth)
    assert.match(fracThin.riskHint, new RegExp(`深度 ${fracDepth}\\/5`))
  }

  // 深度未知（null / undefined）且双边价格正常（同价或正常价差）：判为 normal，严禁误报 thin_depth
  const unknownDepthNormalSpread = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:unknown-depth-normal',
    name: '无深度字段正常通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 220,
    unitChaos: 110,
    bidChaos: 100,
    askChaos: 120
  }, { chaosPerDivine: rate })
  assert.equal(unknownDepthNormalSpread.status, 'normal')
  assert.equal(unknownDepthNormalSpread.isRisk, false)
  assert.equal(unknownDepthNormalSpread.depthScore, null)
  assert.doesNotMatch(unknownDepthNormalSpread.reasonText, /null\/5/)

  const unknownDepthSamePrice = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:unknown-depth-same',
    name: '无深度字段同价通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 200,
    unitChaos: 100,
    bidChaos: 100,
    askChaos: 100,
    depthScore: null
  }, { chaosPerDivine: rate })
  assert.equal(unknownDepthSamePrice.status, 'normal')
  assert.equal(unknownDepthSamePrice.isRisk, false)
  assert.doesNotMatch(unknownDepthSamePrice.reasonText, /null\/5/)

  // 3. 卖单虚高（ask_inflated）与手动改价不干扰锚点判定
  const askInflated = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:宝石工艺之符文嵌板',
    name: '宝石工艺之符文嵌板',
    category: 'seasonal',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 604,
    unitChaos: 302,
    bidChaos: 302,
    askChaos: 2200,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(askInflated.status, 'ask_inflated')
  assert.equal(askInflated.isRisk, true)
  assert.equal(askInflated.badgeLabel, '卖单虚高')
  assert.match(askInflated.riskHint, /参考买一/)

  const manualOverriddenAskInflated = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:wall-manual',
    name: '卖单虚高手动改价项',
    source: 'cn-price-db:currency',
    stackSize: 1,
    unitChaos: 302,
    effectiveUnitChaos: 2150,
    bidChaos: 302,
    askChaos: 2200,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(manualOverriddenAskInflated.status, 'ask_inflated')

  // 4. 买单压价（bid_depressed）
  const bidDepressed = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:天启',
    name: '天启',
    category: 'divination',
    source: 'cn-price-db:currency',
    stackSize: 1,
    effectiveTotalChaos: 2343,
    unitChaos: 2343,
    bidChaos: 1171,
    askChaos: 2343,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(bidDepressed.status, 'bid_depressed')
  assert.equal(bidDepressed.isRisk, true)
  assert.equal(bidDepressed.badgeLabel, '买单压价')
  assert.match(bidDepressed.riskHint, /勿直接秒卖/)
  assert.doesNotMatch(bidDepressed.badgeLabel, /推荐挂单/)

  // 5. 仅可挂单（ask_only：无买单，含 depthScore=0 / null 不得被 thin_depth 抢先）与无盘口（no_data）
  const askOnly = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:ask-only',
    name: '仅卖单通货',
    source: 'cn-price-db:currency',
    stackSize: 3,
    effectiveTotalChaos: 150,
    unitChaos: 50,
    bidChaos: null,
    askChaos: 50,
    depthScore: 3
  }, { chaosPerDivine: rate })
  assert.equal(askOnly.status, 'ask_only')
  assert.equal(askOnly.isRisk, true)
  assert.equal(askOnly.badgeLabel, '仅可挂单')
  assert.equal(askOnly.hasSpread, false)
  assert.equal(askOnly.rawSpreadPct, null)

  const askOnlyZeroDepth = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:ask-only-zero-depth',
    name: '无买单零深度通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 100,
    unitChaos: 50,
    bidChaos: 0,
    askChaos: 50,
    depthScore: 0
  }, { chaosPerDivine: rate })
  assert.equal(askOnlyZeroDepth.status, 'ask_only')
  assert.equal(askOnlyZeroDepth.isRisk, true)

  const askOnlyNullDepth = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:ask-only-null-depth',
    name: '无买单未知深度通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 100,
    unitChaos: 50,
    bidChaos: 0,
    askChaos: 50,
    depthScore: null
  }, { chaosPerDivine: rate })
  assert.equal(askOnlyNullDepth.status, 'ask_only')
  assert.equal(askOnlyNullDepth.isRisk, true)

  const noData = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:manual-only',
    name: '无盘口通货',
    source: 'cn-price-db:currency',
    stackSize: 3,
    effectiveTotalChaos: 150,
    unitChaos: 50
  }, { chaosPerDivine: rate })
  assert.equal(noData.status, 'no_data')
  assert.equal(noData.isRisk, false)

  // 6. 盘口倒挂（inverted：bidChaos > askChaos）
  const inverted = evaluateCnOrderbookSellItem({
    valuationKey: 'exact:inverted-item',
    name: '倒挂测试通货',
    source: 'cn-price-db:currency',
    stackSize: 2,
    effectiveTotalChaos: 220,
    unitChaos: 110,
    bidChaos: 140,
    askChaos: 100,
    depthScore: 5
  }, { chaosPerDivine: rate })
  assert.equal(inverted.status, 'inverted')
  assert.equal(inverted.isRisk, true)
  assert.ok(inverted.rawSpreadPct < 0, '倒挂盘口严禁谎报 0.0% 价差')
  assert.equal(inverted.badgeLabel, '盘口倒挂')
  assert.match(inverted.riskHint, /慎交易/)

  // 7. 批量筛选、排序（风险优先 / 总价 / 价差比例沉底 / 名称）与风控汇总
  const mixItems = [
    { valuationKey: 'exact:normal-big', name: '卡兰德的魔镜', category: 'currency', source: 'cn-price-db:currency', stackSize: 1, effectiveTotalChaos: 784448, unitChaos: 784448, bidChaos: 775796, askChaos: 793100, depthScore: 5 },
    { valuationKey: 'exact:normal-mid', name: '倒映薄雾', category: 'currency', source: 'cn-price-db:currency', stackSize: 2, effectiveTotalChaos: 68315, unitChaos: 34157.5, bidChaos: 32445, askChaos: 35870, depthScore: 5 },
    { valuationKey: 'exact:bid-dep', name: '天启', category: 'divination', source: 'cn-price-db:currency', stackSize: 1, effectiveTotalChaos: 2343, unitChaos: 2343, bidChaos: 1171, askChaos: 2343, depthScore: 5 },
    { valuationKey: 'exact:ask-inf', name: '宝石工艺之符文嵌板', category: 'seasonal', source: 'cn-price-db:currency', stackSize: 2, effectiveTotalChaos: 604, unitChaos: 302, bidChaos: 302, askChaos: 2200, depthScore: 5 },
    { valuationKey: 'exact:inv', name: '倒挂测试通货', category: 'currency', source: 'cn-price-db:currency', stackSize: 2, effectiveTotalChaos: 220, unitChaos: 110, bidChaos: 140, askChaos: 100, depthScore: 5 },
    { valuationKey: 'exact:thin', name: '慈父之爱', category: 'divination', source: 'cn-price-db:currency', stackSize: 1, effectiveTotalChaos: 23432, unitChaos: 23432, bidChaos: 23432, askChaos: 77507, depthScore: 1 },
    { valuationKey: 'exact:ask-only', name: '仅卖单通货', category: 'currency', source: 'cn-price-db:currency', stackSize: 3, effectiveTotalChaos: 150, unitChaos: 50, bidChaos: 0, askChaos: 50, depthScore: 0 },
    { valuationKey: 'exact:no-data', name: '无盘口通货', category: 'currency', source: 'cn-price-db:currency', stackSize: 2, effectiveTotalChaos: 80, unitChaos: 40 },
    { valuationKey: 'exact:dust', name: '低价杂物', category: 'currency', source: 'cn-price-db:currency', stackSize: 1, effectiveTotalChaos: 5, unitChaos: 5, bidChaos: 4, askChaos: 5, depthScore: 4 }
  ]

  // 默认按风险优先：inverted > bid_depressed > ask_inflated > thin_depth > ask_only > normal（总价降序） > no_data
  const rows = buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20 })
  assert.equal(rows.length, 8) // dust 被 20 C 门槛过滤
  assert.deepEqual(
    rows.map((r) => r.status),
    ['inverted', 'bid_depressed', 'ask_inflated', 'thin_depth', 'ask_only', 'normal', 'normal', 'no_data']
  )
  assert.equal(rows[5].valuationKey, 'exact:normal-big')
  assert.equal(rows[6].valuationKey, 'exact:normal-mid')
  assert.equal(rows[7].valuationKey, 'exact:no-data')

  // 各类状态筛选（含 bid=0/depth=0 归入 ask_only 与 no_data 筛选）
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'risk_only' }).length, 5)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'bid_depressed' }).length, 1)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'ask_inflated' }).length, 1)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'inverted' }).length, 1)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'thin_depth' }).length, 1)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'ask_only' }).length, 1)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'normal' }).length, 2)
  assert.equal(buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, statusFilter: 'no_data' }).length, 1)

  // 按总价降序排序
  const byTotal = buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, sortBy: 'totalChaos', sortOrder: 'desc' })
  assert.equal(byTotal[0].valuationKey, 'exact:normal-big')
  assert.equal(byTotal[1].valuationKey, 'exact:normal-mid')

  // 按价差比例排序：无双边价差项（ask_only / no_data）无论升降序均沉底
  const bySpreadDesc = buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, sortBy: 'spreadPct', sortOrder: 'desc' })
  assert.equal(bySpreadDesc[0].valuationKey, 'exact:ask-inf')
  assert.deepEqual(bySpreadDesc.slice(-2).map((r) => r.valuationKey), ['exact:ask-only', 'exact:no-data'])
  const bySpreadAsc = buildCnOrderbookSellRows(mixItems, { chaosPerDivine: rate, minTotalChaos: 20, sortBy: 'spreadPct', sortOrder: 'asc' })
  assert.equal(bySpreadAsc[0].valuationKey, 'exact:inv')
  assert.deepEqual(bySpreadAsc.slice(-2).map((r) => r.valuationKey), ['exact:ask-only', 'exact:no-data'])

  // 汇总统计：仅统计异常盘口数量与涉及资产总值，绝无「推荐挂单 / 多赚」指标
  const summary = computeCnOrderbookSellSummary(rows, { chaosPerDivine: rate })
  assert.equal(summary.comparableCount, 8)
  assert.equal(summary.fetchedCount, 7)
  assert.equal(summary.noDataCount, 1)
  assert.equal(summary.riskCount, 5)
  assert.equal(summary.normalCount, 2)
  assert.equal(summary.bidDepressedCount, 1)
  assert.equal(summary.askInflatedCount, 1)
  assert.equal(summary.invertedCount, 1)
  assert.equal(summary.thinDepthCount, 1)
  assert.equal(summary.askOnlyCount, 1)
  assert.equal(summary.riskTotalChaos, 26749) // 2343 + 604 + 220 + 23432 + 150
  assert.equal(summary.riskTotalDivine, Number((26749 / rate).toFixed(2)))
  assert.equal('actionableExtraChaos' in summary, false)
  assert.equal('sellAskCount' in summary, false)
  assert.equal('selected' in summary, false)
})

test('国服 7 日涨跌兼容与零造假、排序缺失沉底、精华/分类归类及旧快照盘口回填', async () => {
  // 1. 无 7 日历史时严格返回 null（绝不造假，连自动补全混沌石亦为 null）
  const snapWithout7d = {
    schemaVersion: 1,
    generatedAt: '2026-12-26T00:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 360,
      items: [
        { name: '神圣石', engname: 'Divine Orb', category: '通货仓库', chaos: 360, bidChaos: 353, askChaos: 368, depthScore: 5 },
        { name: '贪婪之破空精华', engname: 'Deafening Essence of Greed', category: '精华仓库', chaos: 12, bidChaos: 11, askChaos: 13, depthScore: 4 }
      ]
    },
    itemsByLeague: {}
  }
  const catNo7d = buildCnPriceCatalogFromSnapshot(snapWithout7d, { league: 'S31赛季' })
  assert.equal(catNo7d.indexes.exactByName['神圣石'].change7d, null)
  assert.equal(catNo7d.indexes.exactByName['贪婪之破空精华'].change7d, null)
  assert.equal(catNo7d.indexes.exactByName['混沌石'].change7d, null)

  // 2. 后端未来下发 change7d 与 sparkline 时自动消费并透传到 valuator
  const snapWith7d = {
    ...snapWithout7d,
    currency: {
      ...snapWithout7d.currency,
      items: [
        { name: '神圣石', engname: 'Divine Orb', category: '通货仓库', chaos: 360, bidChaos: 353, askChaos: 368, depthScore: 5, change7d: 8.5, sparkline: [330, 338, 345, 350, 352, 358, 360] },
        { name: '贪婪之破空精华', engname: 'Deafening Essence of Greed', category: '精华仓库', chaos: 12, bidChaos: 11, askChaos: 13, depthScore: 4, change7d: -4.2, sparkline: [12.5, 12.4, 12.2, 12.1, 12.0, 12.0, 12.0] }
      ]
    }
  }
  const catWith7d = buildCnPriceCatalogFromSnapshot(snapWith7d, { league: 'S31赛季' })
  assert.equal(catWith7d.indexes.exactByName['神圣石'].change7d, 8.5)
  assert.equal(catWith7d.indexes.exactByName['神圣石'].sparkline.length, 7)
  assert.equal(catWith7d.indexes.exactByName['贪婪之破空精华'].change7d, -4.2)
  assert.equal(catWith7d.indexes.exactByName['混沌石'].change7d, 0)

  const valued = valuateStashItems({
    priceCatalog: catWith7d,
    tabResults: [{
      tab: { id: 't-ess', name: '精华页' },
      items: [
        { baseType: '贪婪之破空精华', typeLine: '贪婪之破空精华', frameType: 5, stackSize: 10 },
        { baseType: '贪婪之尖啸精华', typeLine: '贪婪之尖啸精华', frameType: 5, stackSize: 5 }
      ]
    }]
  })
  const t7 = valued.items.find((i) => i.name === '贪婪之破空精华')
  assert.equal(t7.category, 'essence')
  assert.equal(t7.bidChaos, 11)
  assert.equal(t7.askChaos, 13)
  assert.equal(t7.depthScore, 4)
  assert.equal(t7.change7d, -4.2)
  assert.equal(t7.engname, 'Deafening Essence of Greed')

  // 未计价低阶精华正确归类为 essence 且支持查实价
  const t6 = valued.items.find((i) => i.name === '贪婪之尖啸精华')
  assert.equal(t6.category, 'essence')
  assert.equal(t6.confidence, 'unpriced')
  assert.equal(t6.marketQuery?.category, 'essence')

  // 3. mapCnCurrencyCategory 中文分类关键字与精髓容错
  assert.equal(mapCnCurrencyCategory('文身', '某测试项', ''), 'seasonal')
  assert.equal(mapCnCurrencyCategory('符文之结', '某测试项', ''), 'seasonal')
  assert.equal(mapCnCurrencyCategory('掘矿仓库', '某测试项', ''), 'fossil')
  assert.equal(mapCnCurrencyCategory('菌潮仓库', '某测试项', ''), 'oil')
  assert.equal(mapCnCurrencyCategory('精华仓库', '贪婪之破空精髓', ''), 'essence')

  // 4. change7d 排序：缺失值 null 无论升序还是降序均沉底（不被误当成 0）
  const sortable = [
    { valuationKey: 'a', name: 'NullItem', unitChaos: 10, stackSize: 1, change7d: null },
    { valuationKey: 'b', name: 'DownItem', unitChaos: 10, stackSize: 1, change7d: -5 },
    { valuationKey: 'c', name: 'UpItem', unitChaos: 10, stackSize: 1, change7d: 12 }
  ]
  const desc = filterAndSortValuationItems(sortable, { sortBy: 'change7d', sortOrder: 'desc' })
  assert.deepEqual(desc.map((x) => x.name), ['UpItem', 'DownItem', 'NullItem'])
  const asc = filterAndSortValuationItems(sortable, { sortBy: 'change7d', sortOrder: 'asc' })
  assert.deepEqual(asc.map((x) => x.name), ['DownItem', 'UpItem', 'NullItem'])

  // 5. [P1-1] 重启无内存扫描缓存时：刷新盘口整组原子覆盖（严禁 ?? 跨帧拼接、单边清空、change7d 撤回清空、不污染非 exact 项）
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-cn-hydrate-'))
  try {
    const repo = new StashValuationRepository(tmpDir)
    await repo.saveSnapshot('S31赛季', {
      id: 'old-cn-snap',
      league: 'S31赛季',
      createdAt: '2026-12-25T10:00:00.000Z',
      priceUpdatedAt: '2026-12-25T10:00:00.000Z',
      chaosPerDivine: 360,
      selectedTabs: [],
      summary: { totalChaos: 1200, exactChaos: 1200, estimatedChaos: 0 },
      items: [
        // 旧帧为单边买单 bid=100, ask=null, depth=2；另有旧 change7d=5.5
        { valuationKey: 'exact:贪婪之破空精华', name: '贪婪之破空精华', category: 'essence', confidence: 'exact', unitChaos: 100, stackSize: 10, totalChaos: 1000, source: 'cn-price-db:currency', bidChaos: 100, askChaos: null, depthScore: 2, change7d: 5.5 },
        // 旧帧为双边 bid=100, ask=110；新帧退化为单边 ask=145（bid 必须清空为 null）
        { valuationKey: 'exact:单边退化测试', name: '单边退化测试', category: 'currency', confidence: 'exact', unitChaos: 105, stackSize: 2, totalChaos: 210, source: 'cn-price-db:currency', bidChaos: 100, askChaos: 110, depthScore: 4, change7d: 3.1 },
        // 非 exact 项（暗金/未计价）即使 baseType 与 exactByName 重名也不得被误污染
        { valuationKey: 'unique:某暗金:贪婪之破空精华:0l', name: '某暗金', baseType: '贪婪之破空精华', category: 'unique', confidence: 'estimated', unitChaos: 500, stackSize: 1, totalChaos: 500, source: 'cn-price-db:crowdsourced', change7d: null }
      ]
    })

    const freshCatalog = buildCnPriceCatalogFromSnapshot({
      schemaVersion: 1,
      generatedAt: '2026-12-26T05:00:00.000Z',
      currency: {
        scope: 'current_challenge',
        divineChaosRate: 380,
        items: [
          { name: '神圣石', engname: 'Divine Orb', category: '通货仓库', chaos: 380, bidChaos: 375, askChaos: 385, depthScore: 5 },
          // 新帧涨至 bid=140, ask=145, depth=5，且撤回 change7d 为 null
          { name: '贪婪之破空精华', engname: 'Deafening Essence of Greed', category: '精华仓库', chaos: 142.5, bidChaos: 140, askChaos: 145, depthScore: 5, change7d: null },
          // 新帧仅剩卖单 ask=145, bid=null, depth=3
          { name: '单边退化测试', engname: 'Single Side Test', category: '通货仓库', chaos: 145, bidChaos: null, askChaos: 145, depthScore: 3, change7d: null }
        ]
      },
      itemsByLeague: {}
    }, { league: 'S31赛季', fetchedAt: Date.parse('2026-12-26T05:00:00.000Z') })

    const service = new StashValuationService({
      server: { id: 'cn' },
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
      stashClient: { getCachedTabs: () => [], clearCache: () => {} },
      priceProvider: {
        loadCachedCatalog: async () => freshCatalog,
        fetchLeaguePrices: async () => ({ ...freshCatalog, fromCache: false })
      },
      repository: repo
    })

    // 1) 重启后直接 refreshPrices（无 lastRawScanByLeague）整组原子替换并持久化
    const refreshed = await service.refreshPrices({ league: 'S31赛季', force: true })
    const refreshedEss = refreshed.latestSnapshot.items.find((i) => i.valuationKey === 'exact:贪婪之破空精华')
    assert.equal(refreshedEss.bidChaos, 140, '新帧 bid 必须覆盖旧帧 100，严禁跨帧拼出 100 vs 145 假套利')
    assert.equal(refreshedEss.askChaos, 145)
    assert.equal(refreshedEss.depthScore, 5)
    assert.equal(refreshedEss.unitChaos, 142.5)
    assert.equal(refreshedEss.totalChaos, 1425)
    assert.equal(refreshedEss.change7d, null, '后端撤回 change7d 时必须清空旧值')

    const refreshedSingle = refreshed.latestSnapshot.items.find((i) => i.valuationKey === 'exact:单边退化测试')
    assert.equal(refreshedSingle.bidChaos, null, '新帧仅单边卖单时必须清空旧 bidChaos')
    assert.equal(refreshedSingle.askChaos, 145)
    assert.equal(refreshedSingle.depthScore, 3)

    const untouchedUnique = refreshed.latestSnapshot.items.find((i) => i.valuationKey.startsWith('unique:'))
    assert.equal(untouchedUnique.bidChaos, undefined, '非 exact 条目不得被 exactByName 污染')
    assert.equal(untouchedUnique.unitChaos, 500)

    // 确认已持久化至磁盘，重启再次 getLatestSnapshot 可读到最新盘口
    const persisted = await repo.getLatestSnapshot('S31赛季')
    assert.equal(persisted.chaosPerDivine, 380)
    assert.equal(persisted.items.find((i) => i.valuationKey === 'exact:贪婪之破空精华').bidChaos, 140)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('资产 UI 契约：走势图正圆 1:1 坐标系（无 preserveAspectRatio=none）、双服出售建议与查实价对齐', async () => {
  const readRepo = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8')
  const [diffPanel, viewSrc, tableSrc, sellPanel, storeSrc] = await Promise.all([
    readRepo('src/domains/stashValuation/components/ValuationSnapshotDiffPanel.vue'),
    readRepo('src/domains/stashValuation/StashValuationView.vue'),
    readRepo('src/domains/stashValuation/components/ValuationItemTable.vue'),
    readRepo('src/domains/stashValuation/components/ValuationSellComparisonPanel.vue'),
    readRepo('src/stores/stashValuation.js')
  ])

  // 走势图正圆 + 无重叠热区 + 精准小幅波动刻度护栏（P1-3）
  assert.doesNotMatch(diffPanel, /preserveAspectRatio\s*=\s*["']none["']/i, '走势图 SVG 不得使用 preserveAspectRatio="none" 导致圆点变扁')
  assert.match(diffPanel, /ResizeObserver/, '走势图应使用 ResizeObserver 跟踪容器真实宽度')
  assert.match(diffPanel, /:width="chartWidth"/, '走势图 SVG 应绑定真实像素宽度')
  assert.match(diffPanel, /:viewBox="`0 0 \$\{chartWidth\} \$\{CHART_HEIGHT\}`"/, '走势图 SVG viewBox 必须与实际宽高保持 1:1 比例')
  assert.doesNotMatch(diffPanel, /<circle[^>]*r="14"/, '禁止使用固定 r="14" 的重叠热区圆导致 60 点窄屏劫持错选')
  assert.match(diffPanel, /hitLeft/, '走势图应使用互不重叠的水平 Voronoi 分区定位交互点')
  assert.match(diffPanel, /hoveredPointId/, '悬停状态应存 ID 并从 chartPoints 实时派生，避免 resize 引用旧坐标')
  assert.doesNotMatch(diffPanel, /Math\.max\(1,\s*maxVal\s*-\s*minVal\)/, '禁止用 Math.max(1, maxVal - minVal) 截断小幅波动导致点位与 Y 轴刻度错位')

  // 双服功能对齐：国际服保持出售建议，国服收敛为盘口风险
  assert.match(storeSrc, /supportsSellComparison\s*=\s*computed\(\(\)\s*=>\s*true\)/, '双服均应开放入口')
  assert.match(storeSrc, /cn_orderbook/, '国服应接入浮士德盘口风险模式')
  assert.match(storeSrc, /sellCompareStatusFilter\.value\s*=\s*'all'/, '切换赛季时应重置筛选状态')
  assert.match(storeSrc, /CN_ORDERBOOK_SORT_KEYS/, 'store 应按模式校验国服排序键合法性')
  assert.match(storeSrc, /INTL_PAIR_SORT_KEYS/, 'store 应按模式校验国际服排序键，切赛季时不强行重置国际服合法排序')
  assert.match(storeSrc, /riskPriority/, '国服默认排序应为风险优先')
  assert.doesNotMatch(storeSrc, /sell_ask/, 'store 不得残留国服推荐挂单 sell_ask 语义')
  assert.match(storeSrc, /liveQueryingKeys\.value\s*=\s*\{\}/, '切换赛季时应清理查实价进行态')
  assert.doesNotMatch(tableSrc, /function canLiveQuery[\s\S]*?!store\.isInternational/, '查实价应对国服与国际服统一开放')
  assert.match(tableSrc, /hasValidChange7d/, '明细表 7 日涨跌渲染应防御空串与 NaN')
  assert.match(tableSrc, /盘口风险/, '明细表国服列头应同步更名为盘口风险')
  assert.doesNotMatch(tableSrc, /sell_ask|instant_sell/, '明细表不得残留废弃的国服推荐挂单状态')
  assert.match(viewSrc, /:help-topics="pageHelpTopics"/, '资产页应接入 PrimaryPageShell 统一右下角帮助抽屉')
  assert.match(viewSrc, /盘口风险/, '资产页国服 Tab 应更名为盘口风险')
  assert.match(viewSrc, /盘口风险说明/, '资产页帮助应区分国服盘口风险说明')
  assert.match(viewSrc, /出售建议/, '资产页国际服 Tab 应保持出售建议')
  assert.match(sellPanel, /秒卖价（买一）/, '国服盘口风险面板应展示真实浮士德买一秒卖价')
  assert.match(sellPanel, /挂单价（卖一）/, '国服盘口风险面板应展示真实浮士德卖一挂单价')
  assert.match(sellPanel, /盘口风险/, '国服表格列头应为盘口风险')
  assert.match(sellPanel, /v-if="!isCnOrderbook"\s+width="36"/, '国服模式应移除无意义的表格勾选框列')
  assert.match(sellPanel, /bid_depressed/, '国服面板应支持买单压价风险态')
  assert.match(sellPanel, /ask_inflated/, '国服面板应支持卖单虚高风险态')
  assert.match(sellPanel, /inverted/, '国服面板应支持盘口倒挂风险态')
  assert.match(sellPanel, /thin_depth/, '国服面板应支持盘口偏薄风险态')
  assert.match(sellPanel, /ask_only/, '国服面板应支持仅可挂单（无买单）风险态')
  assert.match(sellPanel, /<el-option\s+label="暂无盘口"\s+value="no_data"/, '国服状态筛选下拉应保留暂无盘口选项')
  assert.match(sellPanel, /riskPriority/, '国服面板应提供风险优先排序')
  assert.doesNotMatch(sellPanel, /推荐挂单|勾选全部推荐挂单项|相比直接秒卖多赚|挂单可多赚差价/, '国服面板严禁残留推荐挂单与多赚差价文案')

  // 高价底材待核价顶部高亮提示、一键筛选与行内徽章契约
  assert.match(viewSrc, /pending-base-banner/, '资产页应在存在待核价底材时展示紧凑高亮提示')
  assert.match(viewSrc, /togglePendingBasesFilter/, '资产页待核价提示应提供一键筛选按钮')
  assert.match(storeSrc, /pendingBaseCount/, 'store 应派生待核价底材数量')
  assert.match(tableSrc, /高价底材·待核价/, '明细表应支持高价底材·待核价徽章与筛选项')
  assert.match(tableSrc, /参考 ~/, '明细表行内应展示国际服参考价副文')
})

test('stashClient 底材状态提取、高价底材规范键与向下物等/势力精确匹配硬过滤', () => {
  assert.ok(VALUATION_CATEGORIES.some((c) => c.id === 'base' && c.label === '高价底材'))
  assert.equal(buildBaseItemKey({ baseTypeEn: 'Opal Ring', minIlvl: 84, influences: [] }), 'base:opal-ring:ilvl84')
  assert.equal(buildBaseItemKey({ baseTypeEn: 'Stygian Vise', minIlvl: 86, influences: ['shaper'] }), 'base:stygian-vise:ilvl86:shaper')
  assert.equal(buildBaseItemKey({ baseTypeEn: 'Twilight Regalia', minIlvl: 86, influences: ['shaper', 'elder'] }), 'base:twilight-regalia:ilvl86:elder+shaper')
  assert.deepEqual(parseBaseItemKey('base:twilight-regalia:ilvl86:elder+shaper'), {
    slug: 'twilight-regalia',
    minIlvl: 86,
    influences: ['elder', 'shaper'],
    influencesSig: 'elder+shaper'
  })

  // 1. normalizeValuationStashItem 补提 influences（排序并把 synthesised 归入 synthesised）/ mirrored / fractured / split / searing / tangled
  const tab = { id: 't1', index: 0, name: 'Dump' }
  const synthBase = normalizeValuationStashItem({
    id: 's1',
    baseType: 'Opal Ring',
    typeLine: 'Opal Ring',
    frameType: 0,
    ilvl: 86,
    influences: { shaper: true, elder: true, synthesised: true },
    duplicated: true,
    fracturedMods: ['+10 to Maximum Life'],
    split: true,
    searing: true,
    tangled: true
  }, tab)
  assert.deepEqual(synthBase.influences, ['elder', 'shaper'])
  assert.equal(synthBase.synthesised, true)
  assert.equal(synthBase.mirrored, true)
  assert.equal(synthBase.fractured, true)
  assert.equal(synthBase.split, true)
  assert.equal(synthBase.searing, true)
  assert.equal(synthBase.tangled, true)

  // 2. 国际服 BaseType 直接计入总资产 + 按物等向下匹配 + 势力严格相等 + 异常状态/低价/低物等严格拦截
  const baseEntries = parseStashItemOverview({
    lines: [
      { name: 'Opal Ring', baseType: 'Opal Ring', levelRequired: 84, variant: '', chaosValue: 30, listingCount: 60 },
      { name: 'Opal Ring', baseType: 'Opal Ring', levelRequired: 86, variant: '', chaosValue: 120, listingCount: 40 },
      { name: 'Twilight Regalia', baseType: 'Twilight Regalia', levelRequired: 86, variant: 'Shaper', chaosValue: 260, listingCount: 18 },
      { name: 'Iron Ring', baseType: 'Iron Ring', levelRequired: 86, variant: '', chaosValue: 5, listingCount: 200 }, // < 15C 垃圾低价底材
      { name: 'Opal Ring', baseType: 'Opal Ring', levelRequired: 86, variant: 'Synthesised', chaosValue: 9999, listingCount: 2 } // 非经典势力变体必须丢弃
    ]
  }, { type: 'BaseType', category: 'base', confidence: 'estimated', kind: 'base' })
  assert.equal(baseEntries.some((e) => e.variant === 'Synthesised'), false)

  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    chaosPerDivine: 200,
    stashEntries: baseEntries
  })

  const intlValued = valuateStashItems({
    priceCatalog: intlCatalog,
    serverId: 'international',
    tabResults: [{
      tab: { id: 't1', name: 'Bases' },
      items: [
        // 87 向下匹配 86 (120C)
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 87, influences: [], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        // 85 向下匹配 84 (30C)
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 2, ilvl: 85, influences: [], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        // 83 低于最低 84 档位 -> 拦截
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 83, influences: [], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        // 势力严格相等：Shaper 86 命中 260C；无势力 Twilight Regalia 不得误命中 Shaper 260C
        { baseType: 'Twilight Regalia', typeLine: 'Twilight Regalia', frameType: 2, ilvl: 86, influences: ['shaper'], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        { baseType: 'Twilight Regalia', typeLine: 'Twilight Regalia', frameType: 0, ilvl: 86, influences: [], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        // 低价底材 (<15C) -> 拦截
        { baseType: 'Iron Ring', typeLine: 'Iron Ring', frameType: 0, ilvl: 86, influences: [], corrupted: false, mirrored: false, fractured: false, synthesised: false, split: false },
        // 5 种脏状态（腐化/镜像/分裂词缀/追忆/已分裂）严格拦截
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 86, influences: [], corrupted: true },
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 86, influences: [], mirrored: true },
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 86, influences: [], fractured: true },
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 86, influences: [], synthesised: true },
        { baseType: 'Opal Ring', typeLine: 'Opal Ring', frameType: 0, ilvl: 86, influences: [], split: true }
      ]
    }]
  })

  const pricedBases = intlValued.items.filter((i) => i.category === 'base')
  assert.equal(pricedBases.length, 3, '仅 3 件洁净合法高价底材命中')
  const opal86 = pricedBases.find((i) => i.valuationKey === 'base:opal-ring:ilvl86')
  const opal84 = pricedBases.find((i) => i.valuationKey === 'base:opal-ring:ilvl84')
  const shaperRegalia = pricedBases.find((i) => i.valuationKey === 'base:twilight-regalia:ilvl86:shaper')
  assert.equal(opal86.unitChaos, 120)
  assert.equal(opal86.confidence, 'estimated')
  assert.equal(isLiveMarketLookupSupportedItem(opal86), true)
  assert.equal(opal84.unitChaos, 30)
  assert.equal(shaperRegalia.unitChaos, 260)
  assert.deepEqual(shaperRegalia.marketQuery.influences, ['shaper'])

  const intlSummary = computeValuationSummary(intlValued.items, { chaosPerDivine: 200 })
  assert.equal(intlSummary.totalChaos, 410)
  assert.equal(intlSummary.pendingBaseCount, 0)
})

test('国服高价底材全链路：无本服价严格不混入总资产（pendingBaseVerification）、众包直计、查实价翻转+回流共享库', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-cn-base-val-'))
  try {
    // 校验 buildLiveMarketTradeQuery 区服 status.option 修复（国服 securable / 国际服 available）与 base 洁净排他查询
    const cnUniqueQ = buildLiveMarketTradeQuery({ kind: 'unique', name: '魔血', baseType: '重革腰带' }, { serverId: 'cn' })
    assert.equal(cnUniqueQ.query.status.option, 'securable', '国服查实价必须用 securable，修复原硬编码 available 隐患')
    const intlUniqueQ = buildLiveMarketTradeQuery({ kind: 'unique', name: 'Mageblood', baseType: 'Heavy Belt' }, { serverId: 'international' })
    assert.equal(intlUniqueQ.query.status.option, 'available')

    const cnBaseQ = buildLiveMarketTradeQuery({
      kind: 'base',
      baseTypeCn: '蛋白石戒指',
      baseTypeEn: 'Opal Ring',
      minIlvl: 84,
      influences: []
    }, { serverId: 'cn' })
    assert.equal(cnBaseQ.query.status.option, 'securable')
    assert.equal(cnBaseQ.query.type, '蛋白石戒指')
    assert.equal(cnBaseQ.query.name, undefined)
    assert.equal(cnBaseQ.query.filters.misc_filters.filters.corrupted.option, 'false')
    assert.equal(cnBaseQ.query.filters.misc_filters.filters.fractured_item.option, 'false')
    assert.equal(cnBaseQ.query.filters.misc_filters.filters.synthesised_item.option, 'false')
    assert.equal(cnBaseQ.query.filters.misc_filters.filters.mirrored.option, 'false')
    assert.equal(cnBaseQ.query.filters.misc_filters.filters.split.option, 'false')
    assert.equal(cnBaseQ.query.stats.find((g) => g.type === 'not')?.filters?.length, 6)

    const crowdProvider = new CrowdsourcedPriceProvider({
      realm: 'cn',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => '' },
        json: async () => ({
          schemaVersion: 1,
          generatedAt: '2026-12-30T10:00:00.000Z',
          realms: { cn: { leagues: {} } }
        })
      })
    })
    // 预先写入一条已有国服众包实价的高价底材（深渊腰带 ilvl 86）
    crowdProvider.mergeLocalObservation('S31赛季', {
      itemKey: 'base:stygian-vise:ilvl86',
      kind: 'base',
      category: 'base',
      nameZh: '深渊腰带',
      nameEn: 'Stygian Vise',
      chaosValue: 180,
      sellerCount: 6,
      confidence: 'crowdsourced',
      updatedAt: '2026-12-30T10:00:00.000Z'
    })

    const backfillCalls = []
    const seenSearchPayloads = []
    const cnCatalog = buildPriceCatalog({
      league: 'S31赛季',
      provider: 'cn-price-db',
      chaosPerDivine: 300,
      exchangeEntries: [{ name: '混沌石', category: 'currency', confidence: 'exact', chaosValue: 1 }]
    })

    const service = new StashValuationService({
      server: { id: 'cn' },
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
      stashClient: {
        getCachedTabs: () => [],
        listTabs: async () => [{ id: 't1', index: 0, name: '底材页', rawType: 'QuadStash', typeLabel: '大仓页', supported: true, recommended: true }],
        fetchTabs: async () => ({
          tabs: [{ id: 't1', index: 0, name: '底材页', rawType: 'QuadStash', typeLabel: '大仓页', supported: true, recommended: true }],
          selectedTabs: [{ id: 't1', index: 0, name: '底材页', rawType: 'QuadStash', typeLabel: '大仓页', supported: true, recommended: true }],
          tabResults: [{
            tab: { id: 't1', name: '底材页' },
            items: [
              // 1) 已有国服众包实价 -> 直接计入总资产 180C
              { id: 'b1', baseType: '深渊腰带', typeLine: '深渊腰带', frameType: 0, ilvl: 86, influences: [], stackSize: 1 },
              // 2) 无国服实价但命中参考名单 (60C >= 15C) -> pendingBaseVerification，unitChaos = 0，绝不混入总资产
              { id: 'b2', baseType: '蛋白石戒指', typeLine: '蛋白石戒指', frameType: 0, ilvl: 85, influences: [], stackSize: 1 },
              // 3) 更高参考价的待核价底材 (240C) -> 验证筛选按参考价降序且绕过 minUnitChaos
              { id: 'b3', baseType: '暮光法衣', typeLine: '暮光法衣', frameType: 2, ilvl: 86, influences: ['shaper'], stackSize: 1 },
              // 4) 腐化高物等底材 -> 严格拦截
              { id: 'b4', baseType: '蛋白石戒指', typeLine: '蛋白石戒指', frameType: 0, ilvl: 86, influences: [], corrupted: true, stackSize: 1 },
              // 5) 垃圾低价底材 (参考 8C < 15C) -> 拦截
              { id: 'b5', baseType: '铁锻戒指', typeLine: '铁锻戒指', frameType: 0, ilvl: 86, influences: [], stackSize: 1 }
            ]
          }]
        })
      },
      priceProvider: {
        loadCachedCatalog: async () => cnCatalog,
        fetchLeaguePrices: async () => cnCatalog
      },
      repository: new StashValuationRepository(tmpDir),
      crowdsourcedPriceProvider: crowdProvider,
      baseReferenceProvider: async () => [
        { kind: 'baseType', baseTypeEn: 'Stygian Vise', itemLevel: 86, influences: [], chaosValue: 999 },
        { kind: 'baseType', baseTypeEn: 'Opal Ring', itemLevel: 84, influences: [], chaosValue: 60 },
        { kind: 'baseType', baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['shaper'], chaosValue: 240 },
        { kind: 'baseType', baseTypeEn: 'Iron Ring', itemLevel: 86, influences: [], chaosValue: 8 }
      ],
      backfillReporter: {
        reportBackfillObservation: async (payload) => {
          backfillCalls.push(payload)
          return true
        }
      },
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async (_league, payload) => {
          seenSearchPayloads.push(payload)
          return { id: 'qCnBase1', total: 12, result: ['l1', 'l2', 'l3', 'l4'] }
        },
        fetch: async () => ({
          result: [
            { id: 'l1', listing: { price: { amount: 70, currency: 'chaos' }, account: { name: 'A1' } } },
            { id: 'l2', listing: { price: { amount: 80, currency: 'chaos' }, account: { name: 'A2' } } },
            { id: 'l3', listing: { price: { amount: 90, currency: 'chaos' }, account: { name: 'A3' } } },
            { id: 'l4', listing: { price: { amount: 100, currency: 'chaos' }, account: { name: 'A4' } } }
          ]
        })
      },
      waitImpl: async () => {}
    })

    const scanRes = await service.scan({ league: 'S31赛季', selectedTabIds: ['t1'] })
    const items = scanRes.latestSnapshot.items

    // 总资产只能包含深渊腰带 180C，严禁混入蛋白石 60C / 暮光法衣 240C 国际服参考价！
    assert.equal(scanRes.latestSnapshot.summary.totalChaos, 180)
    assert.equal(scanRes.latestSnapshot.summary.pendingBaseCount, 2)

    const stygian = items.find((i) => i.valuationKey === 'base:stygian-vise:ilvl86')
    assert.equal(stygian.unitChaos, 180)
    assert.equal(stygian.pendingBaseVerification, undefined)

    const opal = items.find((i) => i.valuationKey === 'base:opal-ring:ilvl84')
    assert.equal(opal.category, 'base')
    assert.equal(opal.confidence, 'unpriced')
    assert.equal(opal.unitChaos, 0)
    assert.equal(opal.pendingBaseVerification, true)
    assert.equal(opal.referenceChaos, 60)
    assert.equal(opal.marketQuery.kind, 'base')
    assert.equal(opal.marketQuery.itemKey, 'base:opal-ring:ilvl84')
    assert.equal(isLiveMarketLookupSupportedItem(opal), true)

    // 筛选 pendingBase 时绕过 minUnitChaos 过滤并按参考价降序（240C 暮光法衣在前，60C 蛋白石戒指在后）
    const pendingFiltered = filterAndSortValuationItems(items, {
      confidenceFilter: 'pendingBase',
      minUnitChaos: 50
    })
    assert.deepEqual(pendingFiltered.map((i) => i.valuationKey), [
      'base:twilight-regalia:ilvl86:shaper',
      'base:opal-ring:ilvl84'
    ])

    // 点击「查实价」查蛋白石戒指 -> 立即写入 override 翻转 exact 计入总资产 + 写本地 crowdsourced + 回传共享库
    const liveRes = await service.queryItemMarketPrice({ league: 'S31赛季', valuationKey: 'base:opal-ring:ilvl84' })
    assert.equal(liveRes.chaosValue, 85)
    assert.equal(liveRes.reported, true)
    assert.equal(seenSearchPayloads[0].query.status.option, 'securable')
    assert.equal(seenSearchPayloads[0].query.type, '蛋白石戒指')

    // 覆盖生效后立即计入总资产（180 + 85 = 265），且待核价数量减 1，不再标 pendingBaseVerification
    const afterSummary = computeValuationSummary(items, {
      overrides: liveRes.preferences.overrides,
      chaosPerDivine: 300
    })
    assert.equal(afterSummary.totalChaos, 265)
    assert.equal(afterSummary.exactChaos, 85)
    assert.equal(afterSummary.pendingBaseCount, 1)

    const afterPending = filterAndSortValuationItems(items, {
      overrides: liveRes.preferences.overrides,
      confidenceFilter: 'pendingBase'
    })
    assert.deepEqual(afterPending.map((i) => i.valuationKey), ['base:twilight-regalia:ilvl86:shaper'])

    // 已同步写入 crowdsourcedPriceProvider 本地缓存（行情页与下次扫描立即可见）
    const localCrowd = crowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['base:opal-ring:ilvl84']
    assert.ok(localCrowd)
    assert.equal(localCrowd.chaosValue, 85)
    assert.equal(localCrowd.confidence, 'local_verified')

    // 已通过 backfillReporter 回传共享库
    assert.equal(backfillCalls.length, 1)
    assert.equal(backfillCalls[0].itemKey, 'base:opal-ring:ilvl84')
    assert.equal(backfillCalls[0].priceChaos, 85)
    assert.equal(backfillCalls[0].sellerCount, 4)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('Item 708 Slice A: 仓库估价解锁未鉴定盲盒(防猜错边界)/T17梦魇图/红兽/菌潮图/禁域典籍/日志/6L暗金', () => {
  // 1. Stash API 未鉴定暗金防猜错边界（item.name === ''）
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Large Cluster Jewel', identified: false
  }), 'unid:voices', '唯一底材大型星团珠宝应 100% 映射为 unid:voices')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: '中型星团珠宝', identified: false
  }), 'unid:megalomaniac', '唯一底材中型星团珠宝应 100% 映射为 unid:megalomaniac')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Prismatic Jewel', ilvl: 85, identified: false,
    icon: 'https://web.poecdn.com/gen/image/abc/ElderJewel.png'
  }), 'unid:watchers-eye-ilvl85')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Prismatic Jewel', ilvl: 86, identified: false,
    icon: 'https://web.poecdn.com/gen/image/abc/ElderJewel.png'
  }), 'unid:watchers-eye-ilvl86')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: '三相珠宝', identified: false,
    icon: 'https://web.poecdn.com/gen/image/abc/AfflictionJewel.png'
  }), 'unid:the-light-of-meaning')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: '赤红珠宝', identified: false, corrupted: true,
    icon: 'https://web.poecdn.com/gen/image/abc/TrialmasterJew.png'
  }), 'unid:the-adorned')

  // 严禁猜错的负向边界
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Prismatic Jewel', ilvl: 86, identified: false, icon: ''
  }), null, '无 icon 的三相珠宝绝不能猜错')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Crimson Jewel', identified: false,
    icon: 'https://web.poecdn.com/gen/image/abc/AfflictionJewel.png'
  }), null, 'AfflictionJewel.png + 赤红珠宝与 That Which Was Taken 碰撞，绝不能误判为意义的光辉')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Simple Robe', identified: false, corrupted: true,
    icon: 'https://web.poecdn.com/gen/image/abc/MyriadGrasp.png'
  }), null, 'MyriadGrasp.png 与 Skin of the Loyal 碰撞，绝不能通过 icon 猜')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Vaal Rapier', identified: false, replica: true,
    icon: 'https://web.poecdn.com/gen/image/abc/AssassinationUnique2.png'
  }), null, '仿品悖论绝不能误套用正版悖论盲盒价')
  assert.equal(resolveUnidentifiedUniqueBlindboxKey({
    name: '', baseType: 'Prismatic Jewel', ilvl: 84, identified: false,
    icon: 'https://web.poecdn.com/gen/image/abc/ElderJewel.png'
  }), null, 'ilvl 84 守望之眼不满足 85/86 桶条件')

  // 2. 端到端 valuateStashItems 验证全部解锁品类
  const crowdsourcedByKey = {
    'unid:watchers-eye-ilvl86': { itemKey: 'unid:watchers-eye-ilvl86', nameZh: '守望之眼（3词）', nameEn: "Watcher's Eye", chaosValue: 1600, sellerCount: 9, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'unid:voices': { itemKey: 'unid:voices', nameZh: '天神之音', nameEn: 'Voices', chaosValue: 850, sellerCount: 7, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'map:fortress': { itemKey: 'map:fortress', nameZh: '堡垒', nameEn: 'Fortress Map', chaosValue: 105, sellerCount: 20, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'beast:black-morrigan': { itemKey: 'beast:black-morrigan', nameZh: '黑羽之莫丽根', nameEn: 'Black Mórrigan', chaosValue: 310, sellerCount: 14, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'map:blighted:t15': { itemKey: 'map:blighted:t15', nameZh: '菌潮地图 (T15)', nameEn: 'Blighted Map (T15)', chaosValue: 14, sellerCount: 18, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'sanctum:forbidden-tome:83': { itemKey: 'sanctum:forbidden-tome:83', nameZh: '禁域典籍（83+）', nameEn: 'Forbidden Tome (Lv83+)', chaosValue: 28, sellerCount: 25, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'logbook:83:mercenaries': { itemKey: 'logbook:83:mercenaries', nameZh: '先祖秘藏日志·黑镰佣兵 (83+)', chaosValue: 52, sellerCount: 11, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' },
    'unique6l:lightning-coil': { itemKey: 'unique6l:lightning-coil', nameZh: '雷语', nameEn: 'Lightning Coil', chaosValue: 540, sellerCount: 8, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z' }
  }

  const catalog = buildPriceCatalog({ league: 'S31赛季', provider: 'cn-price-db', chaosPerDivine: 200 })
  const res = valuateStashItems({
    priceCatalog: catalog,
    serverId: 'cn',
    crowdsourcedByKey,
    tabResults: [{
      tab: { id: 'dump', name: 'Dump' },
      items: [
        // Stash API 未鉴定守望之眼（有 icon + ilvl 86）
        { name: '', baseType: '三相珠宝', frameType: 3, identified: false, ilvl: 86, icon: 'https://web.poecdn.com/gen/image/x/ElderJewel.png', stackSize: 1 },
        // Stash API 未鉴定天神之音（唯一底材，无 icon）
        { name: '', baseType: '大型星团珠宝', frameType: 3, identified: false, ilvl: 84, icon: '', stackSize: 1 },
        // Stash API 未鉴定未知三相珠宝（无 icon -> 必须保持 unpriced）
        { name: '', baseType: '三相珠宝', frameType: 3, identified: false, ilvl: 86, icon: '', stackSize: 1 },
        // 无阶级 T17 梦魇地图
        { name: '', baseType: '梦魇地图', typeLine: '梦魇地图', frameType: 0, properties: [], stackSize: 2 },
        // 已捕获传奇红兽（frameType === 3）
        { name: '', baseType: '黑羽之莫丽根', typeLine: '黑羽之莫丽根', frameType: 3, identified: true, stackSize: 1 },
        // 菌潮地图 T15（来自 crowdsourcedByKey）
        { name: '', baseType: '菌潮幽暗地穴', typeLine: '菌潮幽暗地穴', frameType: 0, properties: [{ name: '地图阶级', values: ['15'] }], stackSize: 1 },
        // 83+ 禁域典籍
        { name: '', baseType: '禁域典籍', typeLine: '禁域典籍', frameType: 0, properties: [{ name: '区域等级', values: ['83'] }], stackSize: 1 },
        // 83+ 黑镰佣兵日志
        { name: '', baseType: '先祖秘藏日志', typeLine: '先祖秘藏日志', frameType: 2, properties: [{ name: '区域等级', values: ['83'] }], logbookMods: [{ faction: { id: 'Faction3', name: '黑镰佣兵' } }], stackSize: 1 },
        // 6L 雷语
        { name: '雷语', baseType: '荒野锁铠', frameType: 3, identified: true, maxLinks: 6, corrupted: false, stackSize: 1 }
      ]
    }]
  })

  const byKey = new Map(res.items.map((i) => [i.valuationKey, i]))
  assert.equal(byKey.get('unid:watchers-eye-ilvl86')?.unitChaos, 1600)
  assert.equal(byKey.get('unid:voices')?.unitChaos, 850)
  assert.equal(byKey.get('unpriced:unid-unique:三相珠宝')?.confidence, 'unpriced', '无 icon 的未鉴定三相珠宝严禁猜价')
  assert.equal(byKey.get('map:fortress')?.totalChaos, 210)
  assert.equal(byKey.get('beast:black-morrigan')?.unitChaos, 310)
  assert.equal(byKey.get('map:blighted:t15')?.unitChaos, 14)
  assert.equal(byKey.get('sanctum:forbidden-tome:83')?.unitChaos, 28)
  assert.equal(byKey.get('logbook:83:mercenaries')?.unitChaos, 52)
  assert.equal(byKey.get('unique6l:lightning-coil')?.unitChaos, 540)
})

test('Item 708 Slice A 盲审 P1-2 回归：真实 normalizeValuationStashItem -> valuateStashItems 保留 logbookMods/areaLevel/descrText 并命中 83+ 先祖秘藏日志', () => {
  const tab = { id: 'dump-1', index: 0, name: 'Dump' }
  const rawCnLogbook = {
    id: 'lb-cn-1',
    name: '古旧卷宗',
    typeLine: '先祖秘藏日志',
    baseType: '先祖秘藏日志',
    frameType: 2,
    identified: true,
    corrupted: false,
    ilvl: 83,
    properties: [{ name: '区域等级', values: [['83', 0]] }],
    logbookMods: [
      {
        name: '腐朽墓地',
        faction: { id: 'Faction3', name: '黑镰佣兵' },
        mods: ['区域内增加 1 个残骸']
      }
    ],
    explicitMods: ['怪物伤害提高 20%']
  }
  const rawEnLogbook = {
    id: 'lb-en-1',
    name: 'Ancient Chronicle',
    typeLine: 'Expedition Logbook',
    baseType: 'Expedition Logbook',
    frameType: 2,
    identified: true,
    corrupted: false,
    ilvl: 83,
    properties: [{ name: 'Area Level', values: [['83', 0]] }],
    logbookMods: [
      {
        name: 'Rotting Temple',
        faction: { id: 'Faction2', name: 'Black Scythe Mercenaries' },
        mods: ['Area contains an additional Remnant']
      },
      {
        name: 'Sunspire',
        faction: { id: 'Faction4', name: 'Knights of the Sun' },
        mods: ['Area contains an additional Underground Area']
      }
    ]
  }
  const rawLowLogbook = {
    id: 'lb-low-1',
    name: 'Low Chronicle',
    typeLine: '先祖秘藏日志',
    baseType: '先祖秘藏日志',
    frameType: 2,
    identified: true,
    corrupted: false,
    ilvl: 81,
    properties: [{ name: '区域等级', values: [['81', 0]] }],
    logbookMods: [
      { name: '旧址', faction: { id: 'Faction3', name: '黑镰佣兵' }, mods: [] }
    ]
  }
  const rawTome = {
    id: 'tome-1',
    name: '',
    typeLine: '禁域典籍',
    baseType: '禁域典籍',
    frameType: 0,
    identified: true,
    corrupted: false,
    ilvl: 83,
    areaLevel: 83,
    properties: []
  }

  const normalizedCn = normalizeValuationStashItem(rawCnLogbook, tab)
  assert.equal(normalizedCn.logbookMods?.length, 1)
  assert.equal(normalizedCn.logbookMods[0].faction?.name, '黑镰佣兵')

  const normalizedEn = normalizeValuationStashItem(rawEnLogbook, tab)
  assert.equal(normalizedEn.logbookMods?.length, 2)

  const normalizedLow = normalizeValuationStashItem(rawLowLogbook, tab)
  const normalizedTome = normalizeValuationStashItem(rawTome, tab)
  assert.equal(normalizedTome.areaLevel, 83)

  const catalog = buildPriceCatalog({ league: 'S31赛季', provider: 'cn-price-db', chaosPerDivine: 200 })
  const res = valuateStashItems({
    priceCatalog: catalog,
    serverId: 'cn',
    crowdsourcedByKey: {
      'logbook:83:mercenaries': {
        itemKey: 'logbook:83:mercenaries', nameZh: '先祖秘藏日志·黑镰佣兵 (83+)',
        chaosValue: 50, sellerCount: 12, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z'
      },
      'logbook:83:knights': {
        itemKey: 'logbook:83:knights', nameZh: '先祖秘藏日志·烈日骑士 (83+)',
        chaosValue: 68, sellerCount: 10, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z'
      },
      'sanctum:forbidden-tome:83': {
        itemKey: 'sanctum:forbidden-tome:83', nameZh: '禁域典籍（83+）',
        chaosValue: 27, sellerCount: 20, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00Z'
      }
    },
    tabResults: [{
      tab,
      items: [normalizedCn, normalizedEn, normalizedLow, normalizedTome]
    }]
  })

  const byKey = new Map(res.items.map((i) => [i.valuationKey, i]))
  assert.equal(byKey.get('logbook:83:mercenaries')?.unitChaos, 50, '经 normalizeValuationStashItem 后的中文 83+ 黑镰日志必须命中')
  assert.equal(byKey.get('logbook:83:knights')?.unitChaos, 68, '经 normalizeValuationStashItem 后的双派系英文 83+ 日志必须命中高价值派系')
  assert.equal(byKey.get('sanctum:forbidden-tome:83')?.unitChaos, 27, '经 normalizeValuationStashItem 后的 83+ 禁域典籍必须命中')
  const lowUnpriced = res.items.find((i) => i.name === 'Low Chronicle')
  assert.equal(lowUnpriced?.confidence, 'unpriced', '低于 83 级的日志严禁误套用 83+ 日志价')
})

test('Item 713：资产页点击物品名称复制纯名称逻辑、划选防护与三视图 UI 契约', async () => {
  // 1. 纯物品名称提取（不包含分类/状态徽章）
  assert.equal(resolveDisplayedItemName({ name: '神圣石', zhName: '', category: 'currency' }), '神圣石')
  assert.equal(
    resolveDisplayedItemName({
      name: 'Divine Orb',
      zhName: '  神圣石  ',
      category: 'currency',
      lowConfidence: true,
      effectivePendingBaseVerification: true
    }),
    '神圣石'
  )
  assert.equal(resolveDisplayedItemName('  冲突石  '), '冲突石')
  assert.equal(resolveDisplayedItemName({ name: '   ', zhName: '' }), '')
  assert.equal(resolveDisplayedItemName(null), '')

  // 2. 正常点击写入剪贴板并触发统一成功提示
  const copiedValues = []
  const successMessages = []
  const errorMessages = []
  const emptySelectionWin = { getSelection: () => ({ toString: () => '' }) }

  const okRes = await copyStashItemName(
    { name: 'Orb of Conflict', zhName: '冲突石', category: 'seasonal' },
    {
      win: emptySelectionWin,
      writeText: async (text) => {
        copiedValues.push(text)
        return { success: true }
      },
      onSuccess: (msg, text) => successMessages.push({ msg, text }),
      onError: (msg) => errorMessages.push(msg)
    }
  )
  assert.deepEqual(okRes, { copied: true, reason: 'ok', text: '冲突石' })
  assert.deepEqual(copiedValues, ['冲突石'])
  assert.deepEqual(successMessages, [{ msg: '已复制：冲突石', text: '冲突石' }])
  assert.deepEqual(errorMessages, [])

  // 3. 用户拖动划选文字时（window.getSelection()?.toString() 非空）不误触发复制
  const activeSelectionWin = { getSelection: () => ({ toString: () => '贪婪之贤主钉' }) }
  assert.equal(hasActiveTextSelection(activeSelectionWin), true)
  assert.equal(hasActiveTextSelection(emptySelectionWin), false)

  const skippedRes = await copyStashItemName(
    { name: '贪婪之贤主钉' },
    {
      win: activeSelectionWin,
      writeText: async (text) => {
        copiedValues.push(text)
        return { success: true }
      },
      onSuccess: (msg) => successMessages.push({ msg }),
      onError: (msg) => errorMessages.push(msg)
    }
  )
  assert.deepEqual(skippedRes, { copied: false, reason: 'selection', text: '' })
  assert.deepEqual(copiedValues, ['冲突石'], '存在文本划选时不得写入剪贴板')

  // 显式忽略划选（如键盘回车/显式按钮）时仍正常复制
  const forcedRes = await copyStashItemName(
    { name: '贪婪之贤主钉' },
    {
      win: activeSelectionWin,
      ignoreSelection: true,
      writeText: async (text) => {
        copiedValues.push(text)
        return { success: true }
      },
      onSuccess: (msg, text) => successMessages.push({ msg, text })
    }
  )
  assert.deepEqual(forcedRes, { copied: true, reason: 'ok', text: '贪婪之贤主钉' })
  assert.deepEqual(copiedValues, ['冲突石', '贪婪之贤主钉'])

  // 4. 空名称静默跳过；剪贴板异常与返回 success:false 走失败提示
  const emptyRes = await copyStashItemName(
    { name: '   ' },
    {
      win: emptySelectionWin,
      writeText: async () => { throw new Error('should not call') },
      onError: (msg) => errorMessages.push(msg)
    }
  )
  assert.deepEqual(emptyRes, { copied: false, reason: 'empty', text: '' })
  assert.deepEqual(errorMessages, [])

  const failedRes = await copyStashItemName(
    { name: '致命贪婪丝线' },
    {
      win: emptySelectionWin,
      writeText: async () => { throw new Error('clipboard denied') },
      onError: (msg) => errorMessages.push(msg)
    }
  )
  assert.deepEqual(failedRes, { copied: false, reason: 'error', text: '致命贪婪丝线' })
  assert.deepEqual(errorMessages, ['复制到剪贴板失败'])

  const falseResultRes = await copyStashItemName(
    { name: '神圣石' },
    {
      win: emptySelectionWin,
      writeText: async () => ({ success: false, error: '剪贴板不可用' }),
      onError: (msg) => errorMessages.push(msg)
    }
  )
  assert.deepEqual(falseResultRes, { copied: false, reason: 'error', text: '神圣石' })
  assert.deepEqual(errorMessages, ['复制到剪贴板失败', '剪贴板不可用'])

  // 5. UI 模板契约：明细清单 / 快照对比 / 盘口风险统一接入点击复制且徽章独立于名称之外
  const readRepo = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8')
  const [tableSrc, diffSrc, sellSrc] = await Promise.all([
    readRepo('src/domains/stashValuation/components/ValuationItemTable.vue'),
    readRepo('src/domains/stashValuation/components/ValuationSnapshotDiffPanel.vue'),
    readRepo('src/domains/stashValuation/components/ValuationSellComparisonPanel.vue')
  ])

  assert.match(tableSrc, /class="item-name item-name--copyable"[\s\S]*?title="点击复制名称"[\s\S]*?@click\.stop="onCopyItemName\(row\)"[\s\S]*?>\{\{\s*row\.zhName \|\| row\.name\s*\}\}<\/span>/)
  assert.match(tableSrc, /copyStashItemName/, '明细清单应复用统一物品名复制工具')
  assert.match(tableSrc, /electronApi\.clipboard\.writeText/, '明细清单应使用项目统一剪贴板 API')
  const copyableNameMatch = tableSrc.match(/<span[^>]*class="item-name item-name--copyable"[^>]*>([\s\S]*?)<\/span>/)
  assert.ok(copyableNameMatch, '明细清单应渲染可点击复制的名称 span')
  assert.doesNotMatch(copyableNameMatch[1], /<el-tag/, '分类/状态徽章不得包裹在可点击名称 span 内')

  assert.match(diffSrc, /class="diff-item-name item-name--copyable"[\s\S]*?title="点击复制名称"[\s\S]*?@click\.stop="onCopyItemName\(row\)"/)
  assert.match(diffSrc, /copyStashItemName/, '快照对比应复用统一物品名复制工具')

  assert.match(sellSrc, /@click\.stop="onCopyItemName\(row\)"/, '盘口风险/出售建议点击名称应阻止冒泡')
  assert.match(sellSrc, /copyStashItemName/, '盘口风险/出售建议应复用统一物品名复制工具与划选防护')
})

test('技能宝石资产估价防向上错配：1/0c 瓦尔宝石与转质宝石标 unpriced、低置信精确档不被高阶反杀、近似降档强制低置信且与批处理索引完全等价', () => {
  const updatedAt = '2026-12-31T04:09:09.352Z'
  const catalog = buildPriceCatalog({
    league: 'S31赛季',
    provider: 'cn-price-db',
    chaosPerDivine: 301.5,
    stashEntries: [
      { kind: 'gem', name: '瓦尔：绝命之镰', category: 'gem', confidence: 'estimated', chaosValue: 9888.1, gemLevel: 21, gemQuality: 20, corrupted: true, listingCount: 6, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '瓦尔：优雅', category: 'gem', confidence: 'estimated', chaosValue: 9127.5, gemLevel: 21, gemQuality: 20, corrupted: true, listingCount: 5, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '冰爆之冰霜闪现', category: 'gem', confidence: 'estimated', chaosValue: 4259.5, gemLevel: 20, gemQuality: 20, corrupted: false, listingCount: 8, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '冰爆之冰霜闪现', category: 'gem', confidence: 'estimated', chaosValue: 7910.5, gemLevel: 21, gemQuality: 20, corrupted: true, listingCount: 4, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '启蒙（辅）', category: 'gem', confidence: 'estimated', chaosValue: 10, gemLevel: 1, gemQuality: 0, corrupted: true, listingCount: 2, lowConfidence: true, lastObservedAt: updatedAt },
      { kind: 'gem', name: '启蒙（辅）', category: 'gem', confidence: 'estimated', chaosValue: 1331.87, gemLevel: 4, gemQuality: 0, corrupted: true, listingCount: 15, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '元素净化', category: 'gem', confidence: 'estimated', chaosValue: 19.5, gemLevel: 1, gemQuality: 0, corrupted: false, listingCount: 40, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '元素净化', category: 'gem', confidence: 'estimated', chaosValue: 350, gemLevel: 21, gemQuality: 20, corrupted: true, listingCount: 10, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '电弧', category: 'gem', confidence: 'estimated', chaosValue: 12, gemLevel: 20, gemQuality: 0, corrupted: false, listingCount: 30, lowConfidence: false, lastObservedAt: updatedAt },
      { kind: 'gem', name: '电弧', category: 'gem', confidence: 'estimated', chaosValue: 300, gemLevel: 21, gemQuality: 20, corrupted: true, listingCount: 12, lowConfidence: false, lastObservedAt: updatedAt }
    ]
  })
  const crowdsourcedByKey = {
    'gem:vaal-reap:l21:q20:c1': {
      itemKey: 'gem:vaal-reap:l21:q20:c1',
      kind: 'gem',
      category: 'gem',
      nameZh: '瓦尔：绝命之镰',
      nameEn: 'Vaal Reap',
      chaosValue: 9888.1,
      sellerCount: 4,
      reporterCount: 1,
      confidence: 'single_reporter',
      updatedAt
    }
  }
  const mkGem = (name, level, quality, corrupted) => ({
    name: '',
    baseType: name,
    typeLine: name,
    frameType: 4,
    corrupted,
    stackSize: 1,
    properties: [
      { name: '等级', values: [String(level)] },
      ...(quality > 0 ? [{ name: '品质', values: [`+${quality}%`] }] : [])
    ]
  })

  const gems = [
    mkGem('瓦尔：绝命之镰', 1, 0, true),
    mkGem('瓦尔：优雅', 1, 0, true),
    mkGem('冰爆之冰霜闪现', 1, 0, true),
    mkGem('冰爆之冰霜闪现', 1, 0, false),
    mkGem('启蒙（辅）', 1, 0, true),
    mkGem('元素净化', 1, 0, true),
    mkGem('元素净化', 1, 0, false),
    mkGem('瓦尔：绝命之镰', 21, 20, true),
    mkGem('电弧', 20, 20, false)
  ]

  // 验证无批处理索引与 createValuationBatchContext（buildCrowdsourcedLookupIndex）完全等价
  const batchContext = createValuationBatchContext(catalog, { crowdsourcedByKey })
  for (const gem of gems) {
    const direct = matchSingleItem(gem, catalog, { crowdsourcedByKey })
    const batched = matchSingleItem(gem, catalog, { batchContext })
    assert.deepEqual(batched, direct, `批处理索引与直查结果必须完全一致: ${gem.baseType}`)
  }

  const res = valuateStashItems({
    priceCatalog: catalog,
    crowdsourcedByKey,
    tabResults: [{ tab: { id: 'gems', name: 'Gems' }, items: gems }]
  })

  const findRow = (name, variant) => res.items.find((i) => i.name === name && i.displayVariant === variant)

  // 1. 1/0c 瓦尔：绝命之镰 / 瓦尔：优雅 / 冰爆之冰霜闪现(1/0c & 1/0) / 元素净化(1/0c) 均标 unpriced 且支持查实价
  for (const [name, variant] of [
    ['瓦尔：绝命之镰', '1/0c'],
    ['瓦尔：优雅', '1/0c'],
    ['冰爆之冰霜闪现', '1/0c'],
    ['冰爆之冰霜闪现', '1/0'],
    ['元素净化', '1/0c']
  ]) {
    const row = findRow(name, variant)
    assert.ok(row, `应产出 ${name} (${variant}) 明细行`)
    assert.equal(row.confidence, 'unpriced', `${name} (${variant}) 绝不可向上错配`)
    assert.equal(row.unitChaos, 0)
    assert.equal(row.totalChaos, 0)
    assert.equal(isLiveMarketLookupSupportedItem(row), true, `${name} (${variant}) 应保留查实价能力`)
  }

  // 2. 启蒙（辅）1/0c 命中精确 10 C（保留 lowConfidence: true），不被 4/0c 反杀
  const enlighten1c = findRow('启蒙（辅）', '1/0c')
  assert.equal(enlighten1c?.confidence, 'estimated')
  assert.equal(enlighten1c?.unitChaos, 10)
  assert.equal(enlighten1c?.lowConfidence, true)

  // 3. 元素净化 1/0（未腐化）正常精确命中 19.5 C
  const purity1 = findRow('元素净化', '1/0')
  assert.equal(purity1?.confidence, 'estimated')
  assert.equal(purity1?.unitChaos, 19.5)
  assert.equal(purity1?.lowConfidence, false)

  // 4. 瓦尔：绝命之镰 21/20c 正常精确命中 9888.1 C，且同时间戳优先保留众包 single_reporter 的 lowConfidence: true
  const vaalReap21 = findRow('瓦尔：绝命之镰', '21/20c')
  assert.equal(vaalReap21?.confidence, 'estimated')
  assert.equal(vaalReap21?.unitChaos, 9888.1)
  assert.equal(vaalReap21?.lowConfidence, true)

  // 5. 电弧 20/20 向下保守匹配 20/0 (12 C)，必须强制置 lowConfidence: true
  const arc2020 = findRow('电弧', '20/20')
  assert.equal(arc2020?.confidence, 'estimated')
  assert.equal(arc2020?.unitChaos, 12)
  assert.equal(arc2020?.lowConfidence, true, '近似降档匹配的宝石必须强制标 lowConfidence: true')

  // 6. MapTracker priceAdapter 同样遵守近似降档 lowConfidence 保护与禁止向上回退
  const catalogWithCrowd = { ...catalog, crowdsourcedByKey }
  const trackerVaalReap1c = resolveTrackedItemBaseValuation(
    { name: '瓦尔：绝命之镰', baseType: '瓦尔：绝命之镰', rarity: '宝石', gemLevel: 1, gemQuality: 0, isCorrupted: true },
    { catalog: catalogWithCrowd, batchContext }
  )
  assert.equal(trackerVaalReap1c.confidence, 'unpriced')
  assert.equal(trackerVaalReap1c.unitChaos, 0)

  const trackerArc2020 = resolveTrackedItemBaseValuation(
    { name: '电弧', baseType: '电弧', rarity: '宝石', gemLevel: 20, gemQuality: 20, isCorrupted: false },
    { catalog: catalogWithCrowd, batchContext }
  )
  assert.equal(trackerArc2020.unitChaos, 12)
  assert.equal(trackerArc2020.lowConfidence, true)
})

test('Item 818：资产页按需查实价无在线挂单返回正常 no_listings 结构、无有效标价返回 MARKET_PRICE_UNAVAILABLE，真实非法参数仍抛 INVALID_REQUEST', async () => {
  const { CHAOS_ERROR_CODES, ChaosRecipeError } = await import('../electron/modules/chaosRecipe/errors.js')
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stash-val-item818-'))
  try {
    const repo = new StashValuationRepository(tmpDir)
    const valuationKey = 'unpriced:unique:猎首:0l:c0'
    await repo.saveSnapshot('永久', {
      id: 'snap-perm-818',
      league: '永久',
      chaosPerDivine: 0,
      items: [
        {
          valuationKey,
          name: '猎首',
          zhName: '猎首',
          category: 'unique',
          confidence: 'unpriced',
          marketQuery: {
            kind: 'unique',
            category: 'unique',
            name: '猎首',
            baseType: '皮革腰带',
            links: 0,
            corrupted: false
          }
        }
      ]
    })

    let mode = 'empty_search'
    const service = new StashValuationService({
      server: { id: 'cn', label: '国服' },
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }), registerCacheClearer() {} },
      stashClient: { getCachedTabs: () => [] },
      priceProvider: { loadCachedCatalog: async () => null },
      priceCheckService: { currentDcRate: () => null },
      repository: repo,
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async () => {
          if (mode === 'empty_search') return { id: 'q-empty', total: 0, result: [] }
          if (mode === 'empty_fetch') return { id: 'q-expired', total: 2, result: ['id1', 'id2'] }
          if (mode === 'unpriced_only') return { id: 'q-exotic', total: 2, result: ['e1', 'e2'] }
          if (mode === 'divine_no_rate') return { id: 'q-div', total: 3, result: ['d1', 'd2', 'd3'] }
          return { id: 'q-ok', total: 3, result: ['c1', 'c2', 'c3'] }
        },
        fetch: async () => {
          if (mode === 'empty_fetch') return { result: [] }
          if (mode === 'unpriced_only') {
            return {
              result: [
                { id: 'e1', listing: { account: { name: 'S1' }, price: { amount: 1, currency: 'mirror' } } },
                { id: 'e2', listing: { account: { name: 'S2' }, price: null } }
              ]
            }
          }
          if (mode === 'divine_no_rate') {
            return {
              result: [
                { id: 'd1', listing: { account: { name: 'S1' }, price: { amount: 10, currency: 'divine' } } },
                { id: 'd2', listing: { account: { name: 'S2' }, price: { amount: 11, currency: 'divine' } } },
                { id: 'd3', listing: { account: { name: 'S3' }, price: { amount: 12, currency: 'divine' } } }
              ]
            }
          }
          return {
            result: [
              { id: 'c1', listing: { account: { name: 'S1' }, price: { amount: 100, currency: 'chaos' } } },
              { id: 'c2', listing: { account: { name: 'S2' }, price: { amount: 110, currency: 'chaos' } } },
              { id: 'c3', listing: { account: { name: 'S3' }, price: { amount: 120, currency: 'chaos' } } }
            ]
          }
        }
      },
      waitImpl: async () => {}
    })

    // 1. 市集 search 返回 0 条挂单 -> 正常业务态返回，不抛 INVALID_REQUEST，不写 override
    mode = 'empty_search'
    const noListingRes = await service.queryItemMarketPrice({ league: '永久', valuationKey })
    assert.equal(noListingRes.status, 'no_listings')
    assert.equal(noListingRes.noListings, true)
    assert.equal(noListingRes.valuationKey, valuationKey)
    assert.equal(noListingRes.chaosValue, null)
    assert.equal(noListingRes.listingCount, 0)
    assert.equal(noListingRes.totalListings, 0)
    assert.equal(noListingRes.reported, false)
    assert.equal(noListingRes.message, '当前「永久」市集暂未查到该物品在线挂单')
    assert.equal((await repo.getLeaguePreferences('永久')).overrides[valuationKey], undefined)

    // 2. search 有 ID 但 fetch 全部已下架 -> 同样正常返回 no_listings
    mode = 'empty_fetch'
    const expiredRes = await service.queryItemMarketPrice({ league: '永久', valuationKey })
    assert.equal(expiredRes.status, 'no_listings')
    assert.equal(expiredRes.noListings, true)
    assert.equal((await repo.getLeaguePreferences('永久')).overrides[valuationKey], undefined)

    // 3. 挂单均为异币/无标价 -> 抛 MARKET_PRICE_UNAVAILABLE 而非 INVALID_REQUEST
    mode = 'unpriced_only'
    await assert.rejects(
      () => service.queryItemMarketPrice({ league: '永久', valuationKey }),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE
    )

    // 4. 挂单以神圣石标价但缺 D:C 汇率 -> 抛 MARKET_PRICE_UNAVAILABLE 而非 INVALID_REQUEST
    mode = 'divine_no_rate'
    await assert.rejects(
      () => service.queryItemMarketPrice({ league: '永久', valuationKey }),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE && /神圣石标价/.test(err.message)
    )

    // 5. 有正常混沌石挂单 -> 正常返回 status: 'priced' 并写入 override
    mode = 'priced'
    const pricedRes = await service.queryItemMarketPrice({ league: '永久', valuationKey })
    assert.equal(pricedRes.status, 'priced')
    assert.equal(pricedRes.noListings, false)
    assert.equal(pricedRes.chaosValue, 110)
    assert.equal(pricedRes.listingCount, 3)

    // 6. 真正非法参数仍严格抛 INVALID_REQUEST
    await assert.rejects(
      () => service.queryItemMarketPrice(null),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.INVALID_REQUEST
    )
    await assert.rejects(
      () => service.queryItemMarketPrice({ league: '永久', valuationKey: '' }),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.INVALID_REQUEST
    )
    await assert.rejects(
      () => service.queryItemMarketPrice({ league: '永久', valuationKey: 'nonexistent:key' }),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.INVALID_REQUEST
    )

    // 7. 前端资产页表格消费契约：无挂单走 ElMessage.info，MARKET_PRICE_UNAVAILABLE 走 ElMessage.warning
    const tableSrc = await fs.readFile(path.resolve('src/domains/stashValuation/components/ValuationItemTable.vue'), 'utf8')
    assert.match(tableSrc, /res\.status === 'no_listings' \|\| res\.noListings/)
    assert.match(tableSrc, /ElMessage\.info\(/)
    assert.match(tableSrc, /caught\?\.code === 'MARKET_PRICE_UNAVAILABLE'/)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
