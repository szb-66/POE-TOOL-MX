import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  BOSS_PRICING_POLICIES,
  BOSS_PROFIT_CATALOG,
  collectCatalogPricingItems,
  findBossVariantById,
  flattenBossVariants
} from '../shared/bossProfitCatalog.js'
import {
  calculateAllBossProfits,
  calculateBossVariantProfit,
  evaluateBossSnapshotUpdate,
  formatDurationCompact,
  hasPricedBossEntries,
  isPricedBossQuoteEntry,
  overrideEntryKey,
  parseDurationToSeconds,
  parsePriceInputToChaos
} from '../shared/bossProfitCalculator.js'
import {
  BOSS_PROFIT_TRADE_CACHE_TTL_MS,
  BossProfitService,
  INHERENTLY_CORRUPTED_UNID_KEYS,
  INHERENTLY_CORRUPTED_UNIQUE_KEYS,
  buildBossItemTradeQuery,
  buildLookupNameCandidates,
  buildUniqueItemIconIndex,
  matchCatalogPriceForItem,
  matchCrowdsourcedPriceForItem,
  pickUniqueSnapshotIcon
} from '../electron/modules/bossProfit/service.js'
import { computeMarketAnchorPrice, summarizeMarketListings } from '../electron/modules/valuableBases/marketPricing.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import {
  BOSS_PROFIT_LOCAL_ICON_MAP,
  BOSS_PROFIT_LOCAL_ICON_URLS,
  resolveBossItemIcon,
  resolveBossItemIconCandidates,
  resolveBossPrimaryTicketIcon,
  resolveBossProfitLocalIcon
} from '../src/domains/valuableBases/bossProfitIcons.js'
import { PoeNinjaPriceProvider, buildPriceCatalog } from '../electron/modules/stashValuation/priceProvider.js'
import { CnPriceDbProvider, buildCnPriceCatalogFromSnapshot } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import {
  buildMarketRefreshFeedback,
  ensureMinLoadingDuration,
  formatMarketCacheBadge,
  formatMarketRefreshButtonLabel
} from '../src/domains/valuableBases/formatting.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { FEATURE_CATALOG, availableFeatureCatalog, featureForRoute } from '../src/features/featureCatalog.js'
import { buildQuickCommandIndex, searchQuickCommands } from '../src/components/Layout/quickCommandIndex.js'

test('Boss 利润目录完整性：覆盖 24+ Boss / 34+ 变体，修正普通贤主门票与终极瓦尔女王合并', () => {
  assert.ok(BOSS_PROFIT_CATALOG.length >= 24, `应包含至少 24 个 Boss（当前 ${BOSS_PROFIT_CATALOG.length}）`)
  const variants = flattenBossVariants(BOSS_PROFIT_CATALOG)
  assert.ok(variants.length >= 34, `应包含至少 34 个难度变体（当前 ${variants.length}）`)

  const validPolicies = new Set(BOSS_PRICING_POLICIES)
  const seenIds = new Set()
  for (const v of variants) {
    assert.ok(v.id && !seenIds.has(v.id), `变体 ID 必须非空且唯一：${v.id}`)
    seenIds.add(v.id)
    assert.ok(v.bossNameCn && v.bossNameEn, `变体 ${v.id} 必须包含中英文 Boss 名`)
    assert.ok(v.tickets.length > 0, `变体 ${v.id} 必须包含至少 1 条门票`)
    assert.ok(v.drops.length > 0, `变体 ${v.id} 必须包含至少 1 条掉落`)
    for (const item of [...v.tickets, ...v.drops]) {
      assert.ok(item.itemKey && item.nameCn && item.nameEn, `条目缺少必填字段：${v.id}`)
      assert.ok(validPolicies.has(item.pricingPolicy), `非法 pricingPolicy：${item.pricingPolicy}`)
    }
  }

  // 修正 1：普通贤主必须包含「贤主敕令 / The Maven's Writ × 1」门票
  const mavenNormal = findBossVariantById('maven:normal')
  assert.ok(mavenNormal)
  assert.equal(mavenNormal.tickets.length, 1)
  assert.equal(mavenNormal.tickets[0].nameEn, "The Maven's Writ")
  assert.equal(mavenNormal.tickets[0].nameCn, '贤主敕令')
  assert.equal(mavenNormal.tickets[0].amount, 1)

  // 修正 2：终极瓦尔女王门票（4 凡人碎片）与 Lv84 掉落合并在同一变体中
  const uberAtziri = findBossVariantById('atziri:uber')
  assert.ok(uberAtziri)
  assert.equal(uberAtziri.tickets.length, 4)
  assert.ok(uberAtziri.tickets.every((t) => t.nameEn.startsWith('Mortal ')))
  assert.ok(uberAtziri.drops.some((d) => d.nameEn === "Atziri's Acuity"))
  assert.ok(uberAtziri.drops.some((d) => d.nameEn === "Atziri's Disfavour"))

  // 5 张 T17 梦魇地图全覆盖
  for (const id of [
    't17-ziggurat:normal',
    't17-abomination:normal',
    't17-citadel:normal',
    't17-sanctuary:normal',
    't17-fortress:normal'
  ]) {
    assert.ok(findBossVariantById(id), `应包含 T17 变体 ${id}`)
  }
})

test('利润、ROI、小时收益、输入解析与低价掉落阈值计算精度', () => {
  assert.equal(parsePriceInputToChaos('300', 200), 300)
  assert.equal(parsePriceInputToChaos('300c', 200), 300)
  assert.equal(parsePriceInputToChaos('2.5d', 200), 500)
  assert.equal(parsePriceInputToChaos('1.5 神圣', 200), 300)
  assert.equal(parsePriceInputToChaos('2d', 0), null)
  assert.equal(parsePriceInputToChaos('abc', 200), null)

  assert.equal(parseDurationToSeconds('90'), 90)
  assert.equal(parseDurationToSeconds('90s'), 90)
  assert.equal(parseDurationToSeconds('1.5m'), 90)
  assert.equal(parseDurationToSeconds('1m30s'), 90)
  assert.equal(parseDurationToSeconds('2分30秒'), 150)
  assert.equal(parseDurationToSeconds('1:30'), 90)
  assert.equal(formatDurationCompact(90), '1m30s')

  const shaper = findBossVariantById('shaper:normal')
  const priceMap = {
    'exact:fragment-of-the-phoenix': { chaosValue: 20, source: 'catalog' },
    'exact:fragment-of-the-hydra': { chaosValue: 20, source: 'catalog' },
    'exact:fragment-of-the-minotaur': { chaosValue: 20, source: 'catalog' },
    'exact:fragment-of-the-chimera': { chaosValue: 20, source: 'catalog' },
    'exact:fragment-of-knowledge': { chaosValue: 100, source: 'catalog' },
    'exact:fragment-of-shape': { chaosValue: 100, source: 'catalog' },
    'exact:orb-of-dominance': { chaosValue: 300, source: 'catalog' },
    'unique:dying-sun': { chaosValue: 100, source: 'catalog' },
    'unique:shapers-touch': { chaosValue: 4, source: 'catalog' }, // 低价垃圾暗金（<10C）
    'unique:voidwalker': { chaosValue: 2, source: 'catalog' },    // 低价垃圾暗金（<10C）
    'unique:solstice-vigil': { chaosValue: 5, source: 'catalog' }, // 低价垃圾暗金（<10C）
    'unique:starforge': { chaosValue: 1000, source: 'catalog' }
  }

  // 不过滤低价阈值：门票=80，EV = 50+50+6+20+1.8+0.4+0.65+20 = 148.85
  const full = calculateBossVariantProfit(shaper, {
    priceMap,
    chaosPerDivine: 200,
    minDropChaos: 0,
    overrides: { durations: { 'shaper:normal': 180 } }
  })
  assert.equal(full.ticketCostChaos, 80)
  assert.equal(full.expectedValueChaos, 148.85)
  assert.equal(full.profitChaos, 68.85)
  assert.equal(full.roiPct, 86.1)
  // 180s = 20 runs/h -> 68.85 / 200 * 20 = 6.885 -> 6.89 D/h
  assert.equal(full.divinesPerHour, 6.89)
  assert.equal(full.ignoredDropCount, 0)

  // 开启剔除 < 10C 低价阈值：排除 4C / 2C / 5C 三件垃圾暗金 -> EV = 50+50+6+20+20 = 146
  const filtered = calculateBossVariantProfit(shaper, {
    priceMap,
    chaosPerDivine: 200,
    minDropChaos: 10,
    overrides: {
      durations: { 'shaper:normal': 180 },
      dropRates: { [overrideEntryKey('shaper:normal', 'unique:starforge')]: 5 } // 覆盖掉率 2% -> 5% (+30C)
    }
  })
  assert.equal(filtered.ignoredDropCount, 3)
  assert.equal(filtered.expectedValueChaos, 176)
  assert.equal(filtered.profitChaos, 96)
  assert.equal(filtered.hasManualOverrides, true)
  assert.equal(filtered.drops.find((d) => d.itemKey === 'unique:shapers-touch')?.ignoredByThreshold, true)
  assert.equal(filtered.drops.find((d) => d.itemKey === 'unique:shapers-touch')?.expectedChaos, 0)
})

test('国际服高方差盲盒暗金绝不误用 poe.ninja 已鉴定低价，且强辅严格匹配 Lv1 未腐化', () => {
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    exchangeEntries: [
      { name: 'Reality Fragment', category: 'fragment', chaosValue: 150, source: 'poe.ninja:exchange' }
    ],
    stashEntries: [
      // 模拟 poe.ninja 低估 168 倍的已鉴定 Sublime Vision / Impossible Escape / Thread of Hope
      { kind: 'unique', name: 'Sublime Vision', baseType: 'Prismatic Jewel', chaosValue: 195, links: 0, corrupted: false },
      { kind: 'unique', name: 'Impossible Escape', baseType: 'Viridian Jewel', chaosValue: 15, links: 0, corrupted: false },
      { kind: 'unique', name: 'Thread of Hope', baseType: 'Crimson Jewel', chaosValue: 35, links: 0, corrupted: false },
      { kind: 'unique', name: 'Progenesis', baseType: 'Amethyst Flask', chaosValue: 25300, links: 0, corrupted: false },
      // 模拟 poe.ninja 混杂多规格 Awakened Empower Support
      { kind: 'gem', name: 'Awakened Empower Support', chaosValue: 173194, gemLevel: 5, gemQuality: 20, corrupted: true },
      { kind: 'gem', name: 'Awakened Empower Support', chaosValue: 92000, gemLevel: 5, gemQuality: 0, corrupted: false },
      { kind: 'gem', name: 'Awakened Empower Support', chaosValue: 19000, gemLevel: 1, gemQuality: 0, corrupted: true },
      { kind: 'gem', name: 'Awakened Empower Support', chaosValue: 41995, gemLevel: 1, gemQuality: 0, corrupted: false },
      // 模拟仅有 Lv5 腐化的技能石（不应被 Lv1 强辅策略错误命中）
      { kind: 'gem', name: 'Awakened Enlighten Support', chaosValue: 160000, gemLevel: 5, gemQuality: 0, corrupted: true }
    ]
  })

  const itemsByKey = new Map(collectCatalogPricingItems().map((i) => [i.itemKey, i]))

  // 盲盒暗金和特殊圈暗金必须返回 null
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('unid:sublime-vision'), intlCatalog, { serverId: 'international' }), null)
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('unid:impossible-escape'), intlCatalog, { serverId: 'international' }), null)
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('special:thread-of-hope:massive'), intlCatalog, { serverId: 'international' }), null)

  // 常规固定暗金正常命中
  const progenesis = matchCatalogPriceForItem(itemsByKey.get('unique:progenesis'), intlCatalog, { serverId: 'international' })
  assert.equal(progenesis?.chaosValue, 25300)

  // 强辅严格命中 Lv1 未腐化（41995），绝不混入 Lv5 腐化（173194）或 Lv1 腐化（19000）
  const empower = matchCatalogPriceForItem(itemsByKey.get('gem1:awakened-empower-support'), intlCatalog, { serverId: 'international' })
  assert.equal(empower?.chaosValue, 41995)

  // 若仅有 Lv5 腐化条目，必须返回 null
  const enlighten = matchCatalogPriceForItem(itemsByKey.get('gem1:awakened-enlighten-support'), intlCatalog, { serverId: 'international' })
  assert.equal(enlighten, null)

  // Calculator 兜底护栏：即使有人硬塞 catalog 盲盒低价，也绝不计入 EV
  const uberMaven = findBossVariantById('maven:uber')
  const calc = calculateBossVariantProfit(uberMaven, {
    priceMap: {
      'exact:reality-fragment': { chaosValue: 150, source: 'catalog' },
      'unid:sublime-vision': { chaosValue: 195, source: 'catalog' }, // 非法来源，必须被拦截
      'unid:impossible-escape': { chaosValue: 220, source: 'trade' } // 合法本服实价，允许计入
    },
    chaosPerDivine: 200
  })
  const sublimeRow = calc.drops.find((d) => d.itemKey === 'unid:sublime-vision')
  const escapeRow = calc.drops.find((d) => d.itemKey === 'unid:impossible-escape')
  assert.equal(sublimeRow.priceSource, 'unpriced')
  assert.equal(sublimeRow.expectedChaos, 0)
  assert.equal(escapeRow.priceSource, 'trade')
  assert.equal(escapeRow.expectedChaos, 44)
  assert.ok(calc.unpricedHighValueCount >= 1)
})

test('国服缺价暗金安全标记待核价且全表计算无 NaN', async () => {
  const cnSnapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-28T10:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 320,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 320 },
        { name: '贤主敕令', engname: "The Maven's Writ", chaos: 140 },
        { name: '现实碎片', engname: 'Reality Fragment', chaos: 190 },
        { name: '冲突石', engname: 'Orb of Conflict', chaos: 110 },
        { name: '统御宝珠', engname: 'Orb of Dominance', chaos: 380 }
      ]
    },
    itemsByLeague: {
      'S31赛季': { entries: [] } // 国服暗金/强辅缺价场景
    }
  }
  const cnCatalog = buildCnPriceCatalogFromSnapshot(cnSnapshot, { league: 'S31赛季' })

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      getCachedCatalogSync: () => cnCatalog,
      loadCachedCatalog: async () => cnCatalog,
      fetchLeaguePrices: async () => cnCatalog
    },
    getLeague: () => 'S31赛季'
  })

  const snap = await service.getSnapshot()
  assert.equal(snap.serverId, 'cn')
  assert.equal(snap.chaosPerDivine, 320)
  assert.equal(snap.priceMap['exact:the-mavens-writ']?.chaosValue, 140)
  assert.equal(snap.priceMap['unique:progenesis'], undefined)

  const rows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
    priceMap: snap.priceMap,
    chaosPerDivine: snap.chaosPerDivine
  })
  for (const row of rows) {
    assert.ok(Number.isFinite(row.ticketCostChaos), `${row.id} ticketCostChaos 不能为 NaN`)
    assert.ok(Number.isFinite(row.expectedValueChaos), `${row.id} expectedValueChaos 不能为 NaN`)
    assert.ok(Number.isFinite(row.profitChaos), `${row.id} profitChaos 不能为 NaN`)
    if (row.roiPct !== null) assert.ok(Number.isFinite(row.roiPct))
    if (row.divinesPerHour !== null) assert.ok(Number.isFinite(row.divinesPerHour))
  }

  const uberMavenRow = rows.find((r) => r.id === 'maven:uber')
  assert.ok(uberMavenRow.unpricedHighValueCount >= 5)
  assert.equal(uberMavenRow.drops.find((d) => d.itemKey === 'unique:progenesis')?.priceSource, 'unpriced')
})

test('按需核价 Trade 查询载荷严格符合未鉴定 / Lv1 强辅 / 希望之线特例规范，并命中 30 分钟本地缓存', async () => {
  const itemsByKey = new Map(collectCatalogPricingItems().map((i) => [i.itemKey, i]))

  // 1. 盲盒暗金：identified=false, corrupted=false（守望之眼带 ilvl）
  const watcherQuery = buildBossItemTradeQuery(itemsByKey.get('unid:watchers-eye-ilvl86'), { serverId: 'cn' })
  assert.equal(watcherQuery.query.status.option, 'securable')
  assert.equal(watcherQuery.query.name, '守望之眼')
  assert.equal(watcherQuery.query.filters.misc_filters.filters.identified.option, 'false')
  assert.equal(watcherQuery.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(watcherQuery.query.filters.misc_filters.filters.ilvl.min, 86)

  // 2. Lv1 未腐化强辅：gem_level min=1 max=1, corrupted=false
  const gemQuery = buildBossItemTradeQuery(itemsByKey.get('gem1:awakened-empower-support'), { serverId: 'international' })
  assert.equal(gemQuery.query.status.option, 'available')
  assert.equal(gemQuery.query.type, 'Awakened Empower Support')
  assert.deepEqual(gemQuery.query.filters.misc_filters.filters.gem_level, { min: 1, max: 1 })
  assert.equal(gemQuery.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 3. 希望之线特例：Uber 限定 Massive Ring，Normal 排除 Massive Ring
  const massiveQuery = buildBossItemTradeQuery(itemsByKey.get('special:thread-of-hope:massive'), { serverId: 'international' })
  assert.equal(massiveQuery.query.filters.misc_filters.filters.identified.option, 'true')
  assert.equal(massiveQuery.query.stats[0].type, 'and')
  assert.equal(massiveQuery.query.stats[0].filters[0].id, 'explicit.stat_3642528642')
  assert.equal(massiveQuery.query.stats[0].filters[0].value.option, 5)

  const nonMassiveQuery = buildBossItemTradeQuery(itemsByKey.get('special:thread-of-hope:non-massive'), { serverId: 'cn' })
  assert.equal(nonMassiveQuery.query.name, '希望之线')
  const notGroup = nonMassiveQuery.query.stats.find((g) => g.type === 'not')
  assert.ok(notGroup)
  assert.equal(notGroup.filters[0].id, 'explicit.stat_3642528642')
  assert.equal(notGroup.filters[0].value.option, 5)

  // 4. 完整核价流程 + 30 分钟磁盘缓存命中 + 过期重查 + 未登录拦截
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'boss-profit-'))
  const cacheFile = path.join(tmpDir, 'trade-cache.json')
  try {
    let nowMs = 1_750_000_000_000
    let searchCalls = 0
    let authenticated = false

    const mockTradeClient = {
      getRecommendedDelayMs: () => 0,
      search: async () => {
        searchCalls += 1
        return { id: 'q123', total: 18, result: ['id1', 'id2', 'id3'] }
      },
      fetch: async () => ({
        result: [
          { id: 'id1', listing: { price: { amount: 20, currency: 'divine' }, account: { name: 'sellerA' } } },
          { id: 'id2', listing: { price: { amount: 21, currency: 'divine' }, account: { name: 'sellerB' } } },
          { id: 'id3', listing: { price: { amount: 22, currency: 'divine' }, account: { name: 'sellerC' } } }
        ]
      })
    }

    const service = new BossProfitService({
      server: { id: 'cn' },
      cacheFile,
      tradeClient: mockTradeClient,
      auth: { getStatus: () => ({ authenticated, league: 'S31赛季', accountName: 'myAcc' }) },
      getLeague: () => 'S31赛季',
      waitImpl: async () => {},
      now: () => nowMs
    })

    // 未登录国服必须返回 SESSION_EXPIRED
    await assert.rejects(
      () => service.checkMarketPrices({ itemKeys: ['unid:forbidden-flesh'], chaosPerDivine: 200 }),
      (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.SESSION_EXPIRED
    )

    authenticated = true
    const first = await service.checkMarketPrices({
      itemKeys: ['unid:forbidden-flesh'],
      chaosPerDivine: 200
    })
    assert.equal(searchCalls, 1)
    assert.equal(first.checkedCount, 1)
    assert.equal(first.prices['unid:forbidden-flesh'].chaosValue, 4200)
    assert.equal(first.prices['unid:forbidden-flesh'].source, 'trade')

    // 10 分钟后复查命中 30 分钟缓存，不再请求官方市集
    nowMs += 10 * 60 * 1000
    const second = await service.checkMarketPrices({
      itemKeys: ['unid:forbidden-flesh'],
      chaosPerDivine: 200
    })
    assert.equal(searchCalls, 1)
    assert.equal(second.cachedCount, 1)
    assert.equal(second.prices['unid:forbidden-flesh'].chaosValue, 4200)

    // 持久化验证：新实例读取磁盘缓存同样命中
    const restarted = new BossProfitService({
      server: { id: 'cn' },
      cacheFile,
      tradeClient: mockTradeClient,
      auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'myAcc' }) },
      getLeague: () => 'S31赛季',
      waitImpl: async () => {},
      now: () => nowMs
    })
    const snapFromDisk = await restarted.getSnapshot()
    assert.equal(snapFromDisk.priceMap['unid:forbidden-flesh']?.source, 'trade')
    assert.equal(snapFromDisk.priceMap['unid:forbidden-flesh']?.chaosValue, 4200)

    // 超过 30 分钟后过期重查
    nowMs += BOSS_PROFIT_TRADE_CACHE_TTL_MS + 1000
    await service.checkMarketPrices({
      itemKeys: ['unid:forbidden-flesh'],
      chaosPerDivine: 200
    })
    assert.equal(searchCalls, 2)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('IPC / Preload / electronApi 对称性、双服门禁、导航更名与零反向引用', () => {
  const ipcSrc = readFileSync(new URL('../electron/modules/ipc/bossProfit.js', import.meta.url), 'utf8')
  const preloadSrc = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const apiSrc = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  const bossSvcSrc = readFileSync(new URL('../electron/modules/bossProfit/service.js', import.meta.url), 'utf8')

  for (const channel of ['boss-profit:get-snapshot', 'boss-profit:check-market-prices']) {
    assert.ok(ipcSrc.includes(`'${channel}'`), `IPC 应注册 ${channel}`)
    assert.ok(preloadSrc.includes(`'${channel}'`), `preload 应桥接 ${channel}`)
    assert.equal(serverChannelFailure(serverContext('cn'), channel, false), null, `国服应放行 ${channel}`)
    assert.equal(serverChannelFailure(serverContext('international'), channel, false), null, `国际服应放行 ${channel}`)
    assert.equal(serverChannelFailure(serverContext('international'), channel, true)?.code, 'SERVER_SWITCHING')
  }
  assert.match(apiSrc, /bossProfit:\s*\(\(\)\s*=>/)
  assert.match(apiSrc, /getSnapshot:/)
  assert.match(apiSrc, /checkMarketPrices:/)
  assert.doesNotMatch(bossSvcSrc, /(?:from|import)\s*\(?\s*['"][^'"]*src\//)

  // 导航与速搜更名校验：保留原路由与 id，侧栏短名「行情」/ 完整名「行情收益」，速搜覆盖 boss / boss利润 / 门票
  const feature = FEATURE_CATALOG.find((item) => item.id === 'valuable-bases')
  assert.equal(feature?.route, '/valuable-bases')
  assert.equal(feature?.label, '行情')
  assert.equal(feature?.fullLabel, '行情收益')
  assert.equal(featureForRoute('/valuable-bases')?.id, 'valuable-bases')

  const commands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    capabilities: serverContext('cn').capabilities,
    serverId: 'cn'
  })
  for (const query of ['boss', 'boss利润', '门票', '行情收益']) {
    const hits = searchQuickCommands(commands, query)
    assert.ok(
      hits.some((c) => c.id === 'feature:boss-profit' || c.id === 'feature:valuable-bases'),
      `速搜「${query}」应命中 Boss 利润或行情收益入口`
    )
  }
})

test('静态防漂移：全量 Boss 物品在 3.30 双服官方交易目录中 100% 真实存在（含 name / baseType / T17 梦魇底材）', () => {
  const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))

  const buildLookup = (cat) => {
    const baseTypes = new Set()
    const names = new Set()
    const nameAndBasePairs = new Set()
    const currencyLabels = new Set(Object.values(cat.currencyLabels || {}))
    for (const entry of cat.items || []) {
      if (entry.baseType) baseTypes.add(entry.baseType)
      if (entry.name) names.add(entry.name)
      if (entry.name && entry.baseType) nameAndBasePairs.add(`${entry.name}::${entry.baseType}`)
    }
    return { baseTypes, names, nameAndBasePairs, currencyLabels }
  }

  const cnLookup = buildLookup(cnCatalog)
  const intlLookup = buildLookup(intlCatalog)
  const variants = flattenBossVariants(BOSS_PROFIT_CATALOG)

  const failures = []
  for (const variant of variants) {
    for (const item of [...variant.tickets, ...variant.drops]) {
      if (item.baseTypeCn && !cnLookup.baseTypes.has(item.baseTypeCn)) {
        failures.push(`[CN baseType] ${variant.id} / ${item.itemKey}: "${item.baseTypeCn}" 不在国服 catalog.json`)
      }
      if (item.baseTypeEn && !intlLookup.baseTypes.has(item.baseTypeEn)) {
        failures.push(`[INTL baseType] ${variant.id} / ${item.itemKey}: "${item.baseTypeEn}" 不在国际服 catalog.international.json`)
      }

      for (const [label, serverId, lookup] of [
        ['CN', 'cn', cnLookup],
        ['INTL', 'international', intlLookup]
      ]) {
        const { query } = buildBossItemTradeQuery(item, { serverId })
        if (query.name && query.type) {
          if (!lookup.nameAndBasePairs.has(`${query.name}::${query.type}`)) {
            failures.push(`[${label} name+type] ${variant.id} / ${item.itemKey}: name="${query.name}" type="${query.type}" 组合不在官方目录`)
          }
        } else if (query.name) {
          if (!lookup.names.has(query.name)) {
            failures.push(`[${label} name] ${variant.id} / ${item.itemKey}: name="${query.name}" 不在官方目录`)
          }
        } else if (query.type) {
          const validType = lookup.baseTypes.has(query.type) || lookup.currencyLabels.has(query.type)
          if (!validType) {
            failures.push(`[${label} type] ${variant.id} / ${item.itemKey}: type="${query.type}" 不在官方目录`)
          }
        } else {
          failures.push(`[${label} empty] ${variant.id} / ${item.itemKey}: 既无 query.name 也无 query.type`)
        }
      }
    }
  }

  assert.deepEqual(failures, [], `存在名称/底材漂移项：\n${failures.join('\n')}`)

  // 专项校验 5 张 T17 梦魇地图：
  // 1) 3.30 异界改版后底材统一为「梦魇地图 / Nightmare Map」且无 Map Tier 属性，
  //    双服官方市集核价严禁携带 map_filters.map_tier=17，统一使用 category=map + corrupted=false + price=chaos_divine + collapse=true；
  // 2) 双服 L1 价格库同时兼容 3.30 无 mapTier（null/0）及众包/exactByName 多形态，且不受低样本旧 t17 或 T16 普通图干扰。
  const itemsByKey = new Map(collectCatalogPricingItems().map((i) => [i.itemKey, i]))
  const intlNightmareCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    stashEntries: [
      { kind: 'map', name: 'Nightmare Map', baseType: '', mapTier: null, chaosValue: 35, listingCount: 43187, corrupted: false },
      { kind: 'map', name: 'Nightmare Map', baseType: 'Nightmare Map', mapTier: 17, chaosValue: 180, listingCount: 2, corrupted: false },
      { kind: 'map', name: 'Nightmare Map', baseType: 'Nightmare Map', mapTier: 16, chaosValue: 5, listingCount: 99999, corrupted: false }
    ]
  })
  const cnNightmareCurrencyCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-28T10:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 300,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 300 },
        { name: '梦魇地图', engname: 'Nightmare Map', chaos: 180 }
      ]
    },
    itemsByLeague: {}
  }, { league: 'S31赛季' })
  const cnNightmareCrowdsourcedCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-29T10:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 336,
      items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 336 }]
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [
          {
            key: 'map:normal:梦魇地图:t0',
            kind: 'map',
            category: 'map',
            name: '梦魇地图',
            baseType: '梦魇地图',
            mapTier: null,
            corrupted: false,
            chaos: 125,
            samples: 18
          }
        ]
      }
    }
  }, { league: 'S31赛季' })

  const t17Keys = ['map:ziggurat', 'map:abomination', 'map:citadel', 'map:sanctuary', 'map:fortress']
  for (const key of t17Keys) {
    const item = itemsByKey.get(key)
    assert.ok(item, `缺少 T17 条目 ${key}`)
    const cnQ = buildBossItemTradeQuery(item, { serverId: 'cn' }).query
    const intlQ = buildBossItemTradeQuery(item, { serverId: 'international' }).query
    assert.equal(cnQ.status.option, 'securable', `${key} 国服 status 应为 securable`)
    assert.equal(intlQ.status.option, 'available', `${key} 国际服 status 应为 available`)
    assert.equal(cnQ.type, '梦魇地图', `${key} 国服 query.type 应为梦魇地图`)
    assert.equal(intlQ.type, 'Nightmare Map', `${key} 国际服 query.type 应为 Nightmare Map`)
    assert.equal(cnQ.filters.map_filters?.filters?.map_tier, undefined, `${key} 国服 3.30 梦魇地图严禁传 map_tier=17 导致 0 单`)
    assert.equal(intlQ.filters.map_filters?.filters?.map_tier, undefined, `${key} 国际服 3.30 梦魇地图严禁传 map_tier=17 导致 0 单`)
    assert.equal(cnQ.filters.type_filters?.filters?.category?.option, 'map')
    assert.equal(intlQ.filters.type_filters?.filters?.category?.option, 'map')
    assert.equal(cnQ.filters.misc_filters?.filters?.corrupted?.option, 'false')
    assert.equal(intlQ.filters.misc_filters?.filters?.corrupted?.option, 'false')
    assert.equal(cnQ.filters.trade_filters?.filters?.price?.option, 'chaos_divine')
    assert.equal(intlQ.filters.trade_filters?.filters?.price?.option, 'chaos_divine')
    assert.equal(cnQ.filters.trade_filters?.filters?.collapse?.option, 'true')
    assert.equal(intlQ.filters.trade_filters?.filters?.collapse?.option, 'true')
    // 国际服 3.30 poe.ninja (mapTier=null, 高样本 43187) 优先于旧低样本 t17 并排除 T16
    assert.equal(matchCatalogPriceForItem(item, intlNightmareCatalog, { serverId: 'international' })?.chaosValue, 35)
    // 国服通货表与国服 S31 众包表（无 mapTier）均 100% 命中全部 5 张 T17
    assert.equal(matchCatalogPriceForItem(item, cnNightmareCurrencyCatalog, { serverId: 'cn' })?.chaosValue, 180)
    assert.equal(matchCatalogPriceForItem(item, cnNightmareCrowdsourcedCatalog, { serverId: 'cn' })?.chaosValue, 125)
  }

  // 常规门票（邀请 / 传奇地图 / 碎片）也必须限定 chaos_divine 与 collapse=true，避免幻色石/单卖家钓鱼单导致换算失败
  for (const [key, expectedCn, expectedIntl] of [
    ['exact:screaming-invitation', { type: '咆哮的邀请' }, { type: 'Screaming Invitation' }],
    ['exact:incandescent-invitation', { type: '炽焰的邀请' }, { type: 'Incandescent Invitation' }],
    ['unique_map:cortex', { name: '脑层' }, { name: 'Cortex' }],
    ['exact:the-mavens-writ', { type: '贤主敕令' }, { type: "The Maven's Writ" }]
  ]) {
    const item = itemsByKey.get(key)
    const cnQ = buildBossItemTradeQuery(item, { serverId: 'cn' }).query
    const intlQ = buildBossItemTradeQuery(item, { serverId: 'international' }).query
    if (expectedCn.type) assert.equal(cnQ.type, expectedCn.type)
    if (expectedCn.name) {
      assert.equal(cnQ.name, expectedCn.name)
      assert.equal(cnQ.type, undefined, `${key} 传奇地图不应附加 type=地图 导致官方市集返回 0 单`)
    }
    if (expectedIntl.type) assert.equal(intlQ.type, expectedIntl.type)
    if (expectedIntl.name) {
      assert.equal(intlQ.name, expectedIntl.name)
      assert.equal(intlQ.type, undefined)
    }
    assert.equal(cnQ.filters.trade_filters?.filters?.price?.option, 'chaos_divine')
    assert.equal(cnQ.filters.trade_filters?.filters?.collapse?.option, 'true')
    assert.equal(intlQ.filters.trade_filters?.filters?.price?.option, 'chaos_divine')
    assert.equal(intlQ.filters.trade_filters?.filters?.collapse?.option, 'true')
  }

  // 专项校验全部 36 个 Boss 变体的全部门票在双服官方交易目录中均真实存在
  assert.equal(variants.length, 36, '应覆盖全部 36 个 Boss 变体')
  const ticketFailures = []
  for (const variant of variants) {
    for (const ticketItem of variant.tickets) {
      for (const [label, serverId, lookup] of [
        ['CN', 'cn', cnLookup],
        ['INTL', 'international', intlLookup]
      ]) {
        const { query } = buildBossItemTradeQuery(ticketItem, { serverId })
        const ok = query.name
          ? lookup.names.has(query.name)
          : (lookup.baseTypes.has(query.type) || lookup.currencyLabels.has(query.type))
        if (!ok) {
          ticketFailures.push(`[${label}] ${variant.id} / ${ticketItem.itemKey}: ${JSON.stringify({ name: query.name, type: query.type })}`)
        }
      }
    }
  }
  assert.deepEqual(ticketFailures, [], `存在未在官方目录命中的 Boss 门票：\n${ticketFailures.join('\n')}`)

  // 专项校验佐拉斯专属盲盒珠宝（再造恶意 / Reclaimed Malevolence）
  const zorathJewel = itemsByKey.get('unid:reclaimed-malevolence')
  assert.ok(zorathJewel, '应包含佐拉斯真实 3.30 掉落 unid:reclaimed-malevolence')
  const zorathCnQ = buildBossItemTradeQuery(zorathJewel, { serverId: 'cn' }).query
  const zorathIntlQ = buildBossItemTradeQuery(zorathJewel, { serverId: 'international' }).query
  assert.equal(zorathCnQ.name, '再造恶意')
  assert.equal(zorathCnQ.type, '聚合之凝珠宝')
  assert.equal(zorathIntlQ.name, 'Reclaimed Malevolence')
  assert.equal(zorathIntlQ.type, 'Assembled Eye Jewel')
  assert.equal(zorathIntlQ.filters.misc_filters.filters.identified.option, 'false')
})

test('loadPriceCatalog 非强制刷新优先复用 Provider 15 分钟 TTL 与离线兜底，而非绕过 TTL 读永不过期旧缓存', async () => {
  const freshCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 210,
    exchangeEntries: [{ name: 'Reality Fragment', category: 'fragment', chaosValue: 165 }]
  })
  const calls = []
  let syncReadCount = 0

  const intlService = new BossProfitService({
    server: { id: 'international' },
    poeNinjaPriceProvider: {
      getCachedCatalogSync: () => {
        syncReadCount += 1
        return { ...freshCatalog, chaosPerDivine: 99, fromCache: false }
      },
      fetchLeaguePrices: async ({ league, force }) => {
        calls.push({ league, force })
        return { ...freshCatalog, fromCache: true }
      }
    },
    getLeague: () => 'Covens'
  })

  const snap = await intlService.getSnapshot({ forceRefresh: false })
  assert.equal(syncReadCount, 0, '非强制刷新不应绕过 fetchLeaguePrices 直接读不校验 TTL 的旧缓存')
  assert.deepEqual(calls, [{ league: 'Covens', force: false }])
  assert.equal(snap.chaosPerDivine, 210)
  assert.equal(snap.fromCache, true)

  const cnCalls = []
  const cnService = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      getCachedCatalogSync: () => {
        throw new Error('不应绕过 fetchLeaguePrices')
      },
      fetchLeaguePrices: async ({ league, force }) => {
        cnCalls.push({ league, force })
        return { ...freshCatalog, provider: 'cn-price-db', fromCache: true }
      }
    },
    getLeague: () => 'S31赛季'
  })
  const cnSnap = await cnService.getSnapshot({ forceRefresh: false })
  assert.deepEqual(cnCalls, [{ league: 'S31赛季', force: false }])
  assert.equal(cnSnap.fromCache, true)
})

test('Boss 利润刷新行情全链路：精准回传冷却剩余秒数、304/云端未更新、失败沿用缓存与真实时间戳', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'boss-profit-refresh-'))
  try {
    let nowMs = Date.parse('2026-12-29T09:00:00.000Z')
    let mode = 'initial'
    let fetchCalls = 0
    const mkSnapshot = ({ generatedAt, isStale = false, chaos = 336 }) => ({
      schemaVersion: 1,
      generatedAt,
      currency: {
        scope: 'current_challenge',
        cleanedAt: generatedAt,
        isStale,
        divineChaosRate: chaos,
        items: [
          { name: '神圣石', engname: 'Divine Orb', chaos },
          { name: '贤主敕令', engname: "The Maven's Writ", chaos: 140 },
          { name: '现实碎片', engname: 'Reality Fragment', chaos: 190 },
          { name: '冲突石', engname: 'Orb of Conflict', chaos: 110 },
          { name: '统御宝珠', engname: 'Orb of Dominance', chaos: 380 }
        ]
      },
      itemsByLeague: { 'S31赛季': { entries: [] } }
    })

    const cnProvider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: path.join(tmpDir, 'cn'),
      season: null,
      now: () => nowMs,
      fetchImpl: async () => {
        fetchCalls += 1
        if (mode === '304') {
          return { status: 304, ok: false, headers: new Headers({ etag: '"v1"' }) }
        }
        if (mode === 'stale-cloud') {
          return {
            status: 200,
            ok: true,
            headers: new Headers({ etag: '"v1"' }),
            json: async () => mkSnapshot({ generatedAt: '2026-12-29T08:50:00.000Z', isStale: true, chaos: 336 })
          }
        }
        if (mode === 'fresh') {
          return {
            status: 200,
            ok: true,
            headers: new Headers({ etag: '"v2"' }),
            json: async () => mkSnapshot({ generatedAt: '2026-12-29T09:05:00.000Z', isStale: false, chaos: 350 })
          }
        }
        if (mode === 'error') {
          throw new Error('请求超时')
        }
        return {
          status: 200,
          ok: true,
          headers: new Headers({ etag: '"v1"' }),
          json: async () => mkSnapshot({ generatedAt: '2026-12-29T08:50:00.000Z', isStale: false, chaos: 336 })
        }
      }
    })

    const cnService = new BossProfitService({
      server: { id: 'cn' },
      cnPriceDbProvider: cnProvider,
      getLeague: () => 'S31赛季',
      now: () => nowMs
    })

    // 1. 首次拉取成功：fromCache=false，updatedAt 为真实拉取时间
    const first = await cnService.getSnapshot({ forceRefresh: false })
    assert.equal(fetchCalls, 1)
    assert.equal(first.fromCache, false)
    assert.equal(first.stale, false)
    assert.equal(first.refreshFailed, false)
    assert.equal(first.updatedAt, '2026-12-29T09:00:00.000Z')

    // 2. 9 秒内手动刷新命中 30s 保护冷却：保留真实缓存时间 + 回传剩余 21s
    nowMs += 9 * 1000
    const cooled = await cnService.getSnapshot({ forceRefresh: true })
    assert.equal(fetchCalls, 1, '30 秒冷却内不应重复发起网络请求')
    assert.equal(cooled.fromCache, true)
    assert.equal(cooled.cooldownRemainingSec, 21)
    assert.equal(cooled.updatedAt, '2026-12-29T09:00:00.000Z', '命中缓存时不得用当前点击时间冒充更新时间')

    // 3. 超过 30 秒后手动刷新收到 304 Not Modified：fromCache=false, notModified=true, updatedAt 更新为核对时间
    nowMs += 31 * 1000
    mode = '304'
    const notMod = await cnService.getSnapshot({ forceRefresh: true })
    assert.equal(fetchCalls, 2)
    assert.equal(notMod.fromCache, false)
    assert.equal(notMod.notModified, true)
    assert.equal(notMod.snapshotUnchanged, true)
    assert.equal(notMod.refreshFailed, false)
    assert.equal(notMod.updatedAt, '2026-12-29T09:00:40.000Z')

    // 4. 超过 30 秒后收到 200 但云端通货源未刷新（isStale=true & generatedAt 未变）
    nowMs += 40 * 1000
    mode = 'stale-cloud'
    const cloudStale = await cnService.getSnapshot({ forceRefresh: true })
    assert.equal(fetchCalls, 3)
    assert.equal(cloudStale.fromCache, false)
    assert.equal(cloudStale.currencyIsStale, true)
    assert.equal(cloudStale.snapshotUnchanged, true)

    // 5. 超过 30 秒后收到 200 且云端生成时间更新：fresh 最新行情
    nowMs += 40 * 1000
    mode = 'fresh'
    const fresh = await cnService.getSnapshot({ forceRefresh: true })
    assert.equal(fetchCalls, 4)
    assert.equal(fresh.fromCache, false)
    assert.equal(fresh.notModified, false)
    assert.equal(fresh.snapshotUnchanged, false)
    assert.equal(fresh.currencyIsStale, false)
    assert.equal(fresh.chaosPerDivine, 350)

    // 6. 超过 30 秒后网络失败：回退上次缓存，标 refreshFailed=true / stale=true / cooldownRemainingSec=0，且保留旧时间
    const prevUpdatedAt = fresh.updatedAt
    nowMs += 40 * 1000
    mode = 'error'
    const fallback = await cnService.getSnapshot({ forceRefresh: true })
    assert.equal(fetchCalls, 5)
    assert.equal(fallback.fromCache, true)
    assert.equal(fallback.stale, true)
    assert.equal(fallback.refreshFailed, true)
    assert.match(fallback.refreshError, /请求超时/)
    assert.equal(fallback.cooldownRemainingSec, 0)
    assert.equal(fallback.updatedAt, prevUpdatedAt)

    // 7. 无缓存且 Provider 抛错：refreshFailed=true, updatedAt 为空，cooldownRemainingSec=0
    const brokenService = new BossProfitService({
      server: { id: 'cn' },
      cnPriceDbProvider: {
        fetchLeaguePrices: async () => { throw new Error('DNS 失败') }
      },
      getLeague: () => 'S31赛季',
      now: () => nowMs
    })
    const hardFail = await brokenService.getSnapshot({ forceRefresh: true })
    assert.equal(hardFail.refreshFailed, true)
    assert.match(hardFail.refreshError, /DNS 失败/)
    assert.equal(hardFail.updatedAt, '')
    assert.equal(hardFail.cooldownRemainingSec, 0)

    // 8. 国际服 PoeNinjaPriceProvider 30s 冷却回传 cooldownRemainingSec，失败回退标 refreshFailed=true
    let intlNow = Date.parse('2026-12-29T10:00:00.000Z')
    let intlFail = false
    const intlProvider = new PoeNinjaPriceProvider({
      cacheDir: path.join(tmpDir, 'intl'),
      now: () => intlNow,
      fetchImpl: async (url) => {
        if (intlFail) throw new Error('502 Bad Gateway')
        if (url.includes('type=Currency')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              core: { primary: 'chaos', rates: { divine: 1 / 200 } },
              items: [{ id: 'divine', name: 'Divine Orb' }],
              lines: [{ id: 'divine', primaryValue: 200 }]
            })
          }
        }
        return { ok: true, status: 200, json: async () => ({ lines: [] }) }
      }
    })
    const intlService = new BossProfitService({
      server: { id: 'international' },
      poeNinjaPriceProvider: intlProvider,
      getLeague: () => 'Covens',
      now: () => intlNow
    })
    const intlFirst = await intlService.getSnapshot({ forceRefresh: false })
    assert.equal(intlFirst.fromCache, false)
    intlNow += 8 * 1000
    const intlCooled = await intlService.getSnapshot({ forceRefresh: true })
    assert.equal(intlCooled.fromCache, true)
    assert.equal(intlCooled.cooldownRemainingSec, 22)
    intlNow += 40 * 1000
    intlFail = true
    const intlFallback = await intlService.getSnapshot({ forceRefresh: true })
    assert.equal(intlFallback.fromCache, true)
    assert.equal(intlFallback.stale, true)
    assert.equal(intlFallback.refreshFailed, true)
    assert.equal(intlFallback.cooldownRemainingSec, 0)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('行情刷新过程/结果反馈文案、按钮状态与 BossProfitPanel 契约校验', async () => {
  // 按钮文案
  assert.equal(formatMarketRefreshButtonLabel({ loading: true, cooldown: 0 }), '刷新中...')
  assert.equal(formatMarketRefreshButtonLabel({ loading: true, cooldown: 15 }), '刷新中...')
  assert.equal(formatMarketRefreshButtonLabel({ loading: false, cooldown: 21 }), '冷却 (21s)')
  assert.equal(formatMarketRefreshButtonLabel({ loading: false, cooldown: 0 }), '刷新行情')

  // 状态栏角标
  assert.equal(formatMarketCacheBadge({ updatedAt: '', fromCache: false, stale: false }), '')
  assert.equal(formatMarketCacheBadge({ updatedAt: '2026-12-29T09:00:00.000Z', fromCache: false, stale: false }), '最新')
  assert.equal(formatMarketCacheBadge({ updatedAt: '2026-12-29T09:00:00.000Z', fromCache: true, stale: false }), '缓存')
  assert.equal(formatMarketCacheBadge({ updatedAt: '2026-12-29T09:00:00.000Z', fromCache: true, stale: true }), '离线回退缓存')

  // 结果反馈分支：最新 / 云端未更新 / 冷却 / 失败沿用缓存（不锁 30s）/ 彻底失败（不锁 30s）
  const freshFb = buildMarketRefreshFeedback(
    { fromCache: false, notModified: false, currencyIsStale: false },
    { ok: true, sourceLabel: '国服价格库', timeText: '17:05:12' }
  )
  assert.equal(freshFb.type, 'success')
  assert.equal(freshFb.message, '已刷新国服价格库最新行情（17:05:12）')
  assert.equal(freshFb.cooldownSeconds, 30)

  const intlFreshFb = buildMarketRefreshFeedback(
    { fromCache: false },
    { ok: true, sourceLabel: 'poe.ninja', timeText: '17:05:12' }
  )
  assert.equal(intlFreshFb.type, 'success')
  assert.equal(intlFreshFb.message, '已刷新 poe.ninja 最新行情（17:05:12）')

  const unchangedFb = buildMarketRefreshFeedback(
    { fromCache: false, notModified: true },
    { ok: true, sourceLabel: '国服价格库', timeText: '17:05:12' }
  )
  assert.equal(unchangedFb.type, 'info')
  assert.equal(unchangedFb.message, '行情已是最新快照（云端暂未更新，继续展示最近快照）')
  assert.equal(unchangedFb.cooldownSeconds, 30)

  const cloudStaleFb = buildMarketRefreshFeedback(
    { fromCache: false, currencyIsStale: true },
    { ok: true, sourceLabel: '国服价格库' }
  )
  assert.equal(cloudStaleFb.type, 'info')
  assert.match(cloudStaleFb.message, /行情已是最新快照/)

  const cooledFb = buildMarketRefreshFeedback(
    { fromCache: true, cooldownRemainingSec: 21 },
    { ok: true, sourceLabel: '国服价格库' }
  )
  assert.equal(cooledFb.type, 'info')
  assert.equal(cooledFb.cooldownSeconds, 21)
  assert.match(cooledFb.message, /21s/)

  const fallbackFb = buildMarketRefreshFeedback(
    { fromCache: true, stale: true, refreshFailed: true, refreshError: '请求超时' },
    { ok: true, hasCachedData: true, sourceLabel: '国服价格库' }
  )
  assert.equal(fallbackFb.type, 'warning')
  assert.equal(fallbackFb.cooldownSeconds, 0, '刷新失败沿用缓存时不得锁死 30s 冷却')
  assert.match(fallbackFb.message, /请求超时.*沿用上次缓存/)

  const hardFailFb = buildMarketRefreshFeedback(
    {},
    { ok: false, hasCachedData: false, errorMessage: '网络断开' }
  )
  assert.equal(hardFailFb.type, 'warning')
  assert.equal(hardFailFb.cooldownSeconds, 0, '彻底失败时不得锁死 30s 冷却')
  assert.match(hardFailFb.message, /网络断开/)

  // 最小可感知加载时长工具验证
  const t0 = Date.now()
  await ensureMinLoadingDuration(t0, 40)
  assert.ok(Date.now() - t0 >= 30, 'ensureMinLoadingDuration 应保证可感知最短加载态')

  // BossProfitPanel.vue 源码契约：必须具备加载态文案、状态角标、最小加载时长与结果反馈
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /ensureMinLoadingDuration/)
  assert.match(panelSrc, /buildMarketRefreshFeedback/)
  assert.match(panelSrc, /formatMarketRefreshButtonLabel/)
  assert.match(panelSrc, /formatMarketCacheBadge/)
  assert.match(panelSrc, /ElMessage\[feedback\.type\]\(feedback\.message\)/)
  assert.doesNotMatch(panelSrc, /if\s*\(forceRefresh\)\s*\{\s*startCooldown\(30\)/, '不得在 forceRefresh 后无条件锁死 30s 冷却')
})

test('Boss 利润物品图标：全量 36 个 Boss 的门票与掉落 100% 命中真实游戏图标且本地 PNG 全部有效', async () => {
  // 1. 校验 Boss 专属本地 PNG 全部真实存在且具备合法 PNG 文件头
  assert.equal(BOSS_PROFIT_LOCAL_ICON_URLS.length, 63, '应同步 63 个非传奇/非基础通货 Boss 专属 PNG 图标')
  for (const url of BOSS_PROFIT_LOCAL_ICON_URLS) {
    assert.doesNotMatch(url, /^data:image\/svg\+xml/, `不应使用 SVG 占位图冒充真实图标：${url}`)
    const filePath = fileURLToPath(url)
    assert.equal(existsSync(filePath), true, `Boss 图标文件不存在：${filePath}`)
    const header = readFileSync(filePath).subarray(0, 8).toString('hex')
    assert.equal(header, '89504e470d0a1a0a', `应为有效 PNG 文件：${filePath}`)
  }

  // 2. 加载真实本地传奇快照并注入 BossProfitService（模拟国服无远程 icon 的离线场景）
  const uniqueCatalog = JSON.parse(
    readFileSync(new URL('../electron/assets/unique-items/catalog.json', import.meta.url), 'utf8')
  )
  const uniqueIndex = buildUniqueItemIconIndex(uniqueCatalog)
  const service = new BossProfitService({
    server: { id: 'cn' },
    uniqueItemImages: { catalog: uniqueCatalog },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => buildCnPriceCatalogFromSnapshot({
        schemaVersion: 1,
        generatedAt: '2026-12-28T10:00:00.000Z',
        currency: {
          scope: 'current_challenge',
          divineChaosRate: 300,
          items: [
            { name: '神圣石', engname: 'Divine Orb', chaos: 300 },
            { name: '冲突石', engname: 'Orb of Conflict', chaos: 180 }
          ]
        },
        itemsByLeague: {}
      }, { league: 'S31赛季' })
    },
    getLeague: () => 'S31赛季'
  })

  const snap = await service.getSnapshot({ forceRefresh: false })
  const rows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
    priceMap: snap.priceMap,
    chaosPerDivine: snap.chaosPerDivine
  })
  assert.equal(rows.length, 36, '应覆盖全部 36 个 Boss 变体')

  const missing = []
  let ticketTotal = 0
  let dropTotal = 0
  let uniqueSnapshotHits = 0
  let localStaticHits = 0

  for (const variant of rows) {
    for (const t of variant.tickets) {
      ticketTotal += 1
      const icon = resolveBossItemIcon(t)
      if (!icon) missing.push(`ticket:${variant.id}:${t.itemKey}`)
    }
    for (const d of variant.drops) {
      dropTotal += 1
      const icon = resolveBossItemIcon(d)
      if (!icon) missing.push(`drop:${variant.id}:${d.itemKey}`)
    }
  }
  assert.deepEqual(missing, [], `存在缺失图标的 Boss 物品：\n${missing.join('\n')}`)
  assert.ok(ticketTotal >= 50 && dropTotal >= 200)

  // 逐一核查 173 个去重物品的图标来源及传奇快照底层文件真实存在
  const allItems = collectCatalogPricingItems(BOSS_PROFIT_CATALOG)
  for (const item of allItems) {
    const snapIcon = pickUniqueSnapshotIcon(item, uniqueIndex)
    const localIcon = resolveBossProfitLocalIcon(item)
    assert.ok(snapIcon || localIcon, `物品缺少离线兜底图标：${item.itemKey} (${item.nameCn} / ${item.nameEn})`)
    if (snapIcon) {
      uniqueSnapshotHits += 1
      assert.match(snapIcon, /^price-check-image:\/\/snapshot\/unique-[a-f0-9]{20}$/)
      const imageId = decodeURIComponent(snapIcon.replace('price-check-image://snapshot/', ''))
      const relFile = uniqueCatalog.images[imageId]
      assert.ok(relFile, `unique-items/catalog.json 缺少图片索引：${imageId}`)
      const absFile = fileURLToPath(new URL(`../electron/assets/unique-items/${relFile}`, import.meta.url))
      assert.equal(existsSync(absFile), true, `本地传奇图片文件缺失：${absFile}`)
    } else if (localIcon) {
      localStaticHits += 1
    }
  }
  assert.equal(uniqueSnapshotHits, 99, '99 个传奇/盲盒/脑层条目应全部命中本地传奇快照')
  assert.equal(localStaticHits, allItems.length - 99, '其余 74 个门票/通货/T17地图/强辅应全部命中本地静态 PNG')

  // 3. 校验全部 36/36 个 Boss 变体均暴露主门票名称并命中真实主门票图标
  const missingBossTicketIcons = []
  for (const variant of rows) {
    assert.ok(variant.primaryTicketNameCn && variant.primaryTicketNameEn, `Boss 缺少主门票名称字段：${variant.id}`)
    const bossIcon = resolveBossPrimaryTicketIcon(variant)
    if (!bossIcon) missingBossTicketIcons.push(variant.id)
  }
  assert.deepEqual(missingBossTicketIcons, [], `存在缺失主门票图标的 Boss：${missingBossTicketIcons.join(', ')}`)

  // 多碎片 Boss（塑界者/终极阿兹里）取首张主门票图标；脑层取本地传奇快照图标
  const shaperRow = rows.find((r) => r.id === 'shaper:normal')
  const uberAtziriRow = rows.find((r) => r.id === 'atziri:uber')
  const cortexRow = rows.find((r) => r.id === 'venarius:normal')
  assert.equal(resolveBossPrimaryTicketIcon(shaperRow), BOSS_PROFIT_LOCAL_ICON_MAP['exact:fragment-of-the-phoenix'])
  assert.equal(resolveBossPrimaryTicketIcon(uberAtziriRow), BOSS_PROFIT_LOCAL_ICON_MAP['exact:mortal-grief'])
  assert.match(resolveBossPrimaryTicketIcon(cortexRow), /^price-check-image:\/\/snapshot\/unique-[a-f0-9]{20}$/)
  assert.equal(resolveBossPrimaryTicketIcon({ tickets: [] }), '')
})

test('Boss 利润图标优先级与降级：优先价格库/市集 icon，失败时逐级回退本地备份并最终优雅占位不破图', async () => {
  const uniqueCatalog = JSON.parse(
    readFileSync(new URL('../electron/assets/unique-items/catalog.json', import.meta.url), 'utf8')
  )
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    exchangeEntries: [
      {
        name: 'Reality Fragment',
        category: 'fragment',
        chaosValue: 150,
        icon: 'https://web.poecdn.com/gen/image/reality-fragment.png',
        source: 'poe.ninja:exchange'
      }
    ],
    stashEntries: [
      {
        kind: 'unique',
        name: 'Nimis',
        baseType: 'Topaz Ring',
        chaosValue: 20000,
        links: 0,
        corrupted: false,
        icon: 'https://web.poecdn.com/gen/image/nimis.png'
      },
      {
        kind: 'unique',
        name: 'Forbidden Flesh',
        baseType: 'Cobalt Jewel',
        chaosValue: 50,
        links: 0,
        corrupted: false,
        icon: 'https://web.poecdn.com/gen/image/forbidden-flesh.png'
      }
    ]
  })

  const service = new BossProfitService({
    server: { id: 'international' },
    uniqueItemImages: { catalog: uniqueCatalog },
    poeNinjaPriceProvider: {
      fetchLeaguePrices: async () => intlCatalog
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      search: async () => ({ id: 'q-icon', total: 5, result: ['id1'] }),
      fetch: async () => ({
        result: [{
          id: 'id1',
          item: { icon: 'https://web.poecdn.com/gen/image/trade-forbidden-flesh.png' },
          listing: { price: { amount: 15, currency: 'divine' }, account: { name: 'seller1' } }
        }]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: 'me' }) },
    getLeague: () => 'Covens',
    waitImpl: async () => {}
  })

  const snap = await service.getSnapshot()
  const uberEater = calculateBossVariantProfit(findBossVariantById('eater:uber'), {
    priceMap: snap.priceMap,
    chaosPerDivine: snap.chaosPerDivine
  })
  const nimis = uberEater.drops.find((d) => d.itemKey === 'unique:nimis')
  const flesh = uberEater.drops.find((d) => d.itemKey === 'unid:forbidden-flesh')
  const uberMaven = calculateBossVariantProfit(findBossVariantById('maven:uber'), {
    priceMap: snap.priceMap,
    chaosPerDivine: snap.chaosPerDivine
  })
  const realityFrag = uberMaven.tickets.find((t) => t.itemKey === 'exact:reality-fragment')

  // 1. 优先复用价格库下发的远程 icon URL，同时保留本地快照 fallbackIcon
  assert.equal(nimis.icon, 'https://web.poecdn.com/gen/image/nimis.png')
  assert.match(nimis.fallbackIcon, /^price-check-image:\/\/snapshot\/unique-/)
  const nimisCandidates = resolveBossItemIconCandidates(nimis)
  assert.equal(nimisCandidates[0], 'https://web.poecdn.com/gen/image/nimis.png')
  assert.equal(nimisCandidates[1], nimis.fallbackIcon)

  // 远程 icon 加载失败后自动降级为本地快照 icon；全部失败后返回空字符串进入占位态
  const failed = new Set(['https://web.poecdn.com/gen/image/nimis.png'])
  assert.equal(resolveBossItemIcon(nimis, failed), nimis.fallbackIcon)
  failed.add(nimis.fallbackIcon)
  assert.equal(resolveBossItemIcon(nimis, failed), '')

  // 盲盒未计价条目仍然保留价格库 icon + 本地快照备份，且价格仍保持待核价
  assert.equal(flesh.priceSource, 'unpriced')
  assert.equal(flesh.icon, 'https://web.poecdn.com/gen/image/forbidden-flesh.png')
  assert.match(flesh.fallbackIcon, /^price-check-image:\/\/snapshot\/unique-/)

  // 门票远程 icon 失败时自动回退本地静态 PNG
  assert.equal(realityFrag.icon, 'https://web.poecdn.com/gen/image/reality-fragment.png')
  assert.equal(
    resolveBossItemIcon(realityFrag, new Set([realityFrag.icon])),
    BOSS_PROFIT_LOCAL_ICON_MAP['exact:reality-fragment']
  )

  // 2. 实时市集核价捕获 Trade API 返回的 item.icon
  const checked = await service.checkMarketPrices({ itemKeys: ['unid:forbidden-flesh'], chaosPerDivine: 200 })
  assert.equal(checked.prices['unid:forbidden-flesh'].icon, 'https://web.poecdn.com/gen/image/trade-forbidden-flesh.png')
  assert.match(checked.prices['unid:forbidden-flesh'].fallbackIcon, /^price-check-image:\/\/snapshot\/unique-/)

  // 3. 未知物品无图标时返回空字符串，优雅降级统一占位框不破图
  const unknownItem = { itemKey: 'unknown:mystery-drop', nameCn: '未知测试物品', nameEn: 'Mystery Test Item', icon: '' }
  assert.equal(resolveBossItemIcon(unknownItem), '')

  // 4. 校验主进程接线与前端 Boss 列表/掉落/门票图标模板结构
  const bootstrapSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(bootstrapSrc, /new BossProfitService\(\{[\s\S]*?uniqueItemImages/)
  assert.match(panelSrc, /bp-boss-icon-box/)
  assert.match(panelSrc, /activeBossTicketIcon/)
  assert.match(panelSrc, /bp-item-icon-box/)
  assert.match(panelSrc, /bp-item-icon-placeholder/)
  assert.match(panelSrc, /onItemIconError/)

  // 校验主门票远程 icon 失败时自动回退本地静态 PNG，全部失败后优雅返回空字符串
  assert.equal(resolveBossPrimaryTicketIcon(uberMaven), 'https://web.poecdn.com/gen/image/reality-fragment.png')
  assert.equal(
    resolveBossPrimaryTicketIcon(uberMaven, new Set(['https://web.poecdn.com/gen/image/reality-fragment.png'])),
    BOSS_PROFIT_LOCAL_ICON_MAP['exact:reality-fragment']
  )
  assert.equal(
    resolveBossPrimaryTicketIcon(
      uberMaven,
      new Set(['https://web.poecdn.com/gen/image/reality-fragment.png', BOSS_PROFIT_LOCAL_ICON_MAP['exact:reality-fragment']])
    ),
    ''
  )
})

test('P1-1 回归：注入 uniqueItemImages 后刷新彻底失败不污染 priceMap、保留旧缓存且冷失败不误报沿用缓存', async () => {
  const uniqueCatalog = JSON.parse(
    readFileSync(new URL('../electron/assets/unique-items/catalog.json', import.meta.url), 'utf8')
  )

  let shouldFail = false
  const cnCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-29T09:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 336,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 336 },
        { name: '灭界碎片', engname: 'Devouring Fragment', chaos: 155 },
        { name: '冲突石', engname: 'Orb of Conflict', chaos: 120 }
      ]
    },
    itemsByLeague: {}
  }, { league: 'S31赛季' })

  const service = new BossProfitService({
    server: { id: 'cn' },
    uniqueItemImages: { catalog: uniqueCatalog },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => {
        if (shouldFail) throw new Error('DNS 解析失败')
        return cnCatalog
      }
    },
    getLeague: () => 'S31赛季'
  })

  // 1. 首次成功拉取：有效价格条目存在，且 iconMap 包含 99 条本地传奇快照图标
  const okSnap = await service.getSnapshot({ forceRefresh: false })
  assert.equal(okSnap.refreshFailed, false)
  assert.equal(hasPricedBossEntries(okSnap.priceMap), true)
  assert.equal(Object.keys(okSnap.iconMap || {}).length, 99)

  // 2. 已有缓存后手动刷新彻底失败：priceMap 绝不混入无价图标壳，keepPreviousOnHardFail 为 true
  shouldFail = true
  const hardFailSnap = await service.getSnapshot({ forceRefresh: true })
  assert.equal(hardFailSnap.refreshFailed, true)
  assert.equal(hardFailSnap.snapshotAvailable, false)
  assert.deepEqual(hardFailSnap.priceMap, {}, '硬失败空目录时绝不能向 priceMap 注入无价图标条目')
  assert.equal(hasPricedBossEntries(hardFailSnap.priceMap), false)
  assert.equal(Object.keys(hardFailSnap.iconMap || {}).length, 99, '纯图标映射应经独立 iconMap 下发')

  const warmEval = evaluateBossSnapshotUpdate({
    existingPriceMap: okSnap.priceMap,
    incomingData: hardFailSnap
  })
  assert.equal(warmEval.hadExistingPrices, true)
  assert.equal(warmEval.hasIncomingPrices, false)
  assert.equal(warmEval.keepPreviousOnHardFail, true)
  assert.equal(warmEval.hasCachedData, true)
  const warmFb = buildMarketRefreshFeedback(hardFailSnap, {
    ok: true,
    hasCachedData: warmEval.hasCachedData,
    sourceLabel: '国服价格库'
  })
  assert.match(warmFb.message, /沿用上次缓存/)
  assert.equal(warmFb.cooldownSeconds, 0)

  // 3. 冷启动无缓存时刷新彻底失败：hasCachedData 必须为 false，忠实报错不误判为沿用缓存
  const coldEval = evaluateBossSnapshotUpdate({
    existingPriceMap: {},
    incomingData: hardFailSnap
  })
  assert.equal(coldEval.hadExistingPrices, false)
  assert.equal(coldEval.hasIncomingPrices, false)
  assert.equal(coldEval.keepPreviousOnHardFail, false)
  assert.equal(coldEval.hasCachedData, false)
  const coldFb = buildMarketRefreshFeedback(hardFailSnap, {
    ok: true,
    hasCachedData: coldEval.hasCachedData,
    sourceLabel: '国服价格库'
  })
  assert.doesNotMatch(coldFb.message, /沿用上次缓存/, '冷启动无缓存失败绝不能误报已沿用上次缓存')
  assert.match(coldFb.message, /DNS 解析失败/)
  assert.equal(coldFb.cooldownSeconds, 0)

  // 即使冷启动彻底失败，经由 iconMap 仍可完整渲染 36 Boss 主门票与 173 件物品图标
  const coldRows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
    priceMap: hardFailSnap.priceMap,
    iconMap: hardFailSnap.iconMap,
    chaosPerDivine: hardFailSnap.chaosPerDivine
  })
  const uberEaterCold = coldRows.find((r) => r.id === 'eater:uber')
  assert.match(resolveBossItemIcon(uberEaterCold.drops.find((d) => d.itemKey === 'unique:nimis')), /^price-check-image:\/\/snapshot\/unique-/)
  assert.ok(resolveBossPrimaryTicketIcon(uberEaterCold))

  // 4. 双重护栏：即便上游硬塞 99 条 source='unpriced' 无价壳，也不得触发清空旧缓存或误报有缓存
  const shellOnlyMap = Object.fromEntries(
    Object.entries(hardFailSnap.iconMap).map(([k, v]) => [k, { chaosValue: null, source: 'unpriced', ...v }])
  )
  assert.equal(isPricedBossQuoteEntry(Object.values(shellOnlyMap)[0]), false)
  assert.equal(hasPricedBossEntries(shellOnlyMap), false)
  const shellWarmEval = evaluateBossSnapshotUpdate({
    existingPriceMap: okSnap.priceMap,
    incomingData: { refreshFailed: true, priceMap: shellOnlyMap }
  })
  assert.equal(shellWarmEval.keepPreviousOnHardFail, true)
  const shellColdEval = evaluateBossSnapshotUpdate({
    existingPriceMap: shellOnlyMap,
    incomingData: { refreshFailed: true, priceMap: shellOnlyMap }
  })
  assert.equal(shellColdEval.hadExistingPrices, false)
  assert.equal(shellColdEval.hasCachedData, false)

  // 5. BossProfitPanel.vue 源码契约：使用解耦后的有效价格判定，不再以 Object.keys(priceMap).length 误判
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /evaluateBossSnapshotUpdate/)
  assert.match(panelSrc, /hasPricedBossEntries\(priceMap\)/)
  assert.doesNotMatch(panelSrc, /const hadExistingPrices = Object\.keys\(priceMap\)\.length > 0/)
})

test('T17 梦魇地图核价全链路：单次核价去掉 map_tier 并同步 5 张 T17 缓存、众包上报 t0 且不掉图标', async () => {
  const capturedPayloads = []
  const recordedObservations = []
  let searchCalls = 0
  const mockTradeClient = {
    getRecommendedDelayMs: () => 0,
    search: async (league, payload) => {
      searchCalls += 1
      capturedPayloads.push({ league, payload })
      return { id: 'q-t17', total: 240, result: ['id1', 'id2', 'id3'] }
    },
    fetch: async () => ({
      result: [
        { id: 'id1', item: { icon: '' }, listing: { price: { amount: 110, currency: 'chaos' }, account: { name: 'seller1' } } },
        { id: 'id2', item: { icon: '' }, listing: { price: { amount: 120, currency: 'chaos' }, account: { name: 'seller2' } } },
        { id: 'id3', item: { icon: '' }, listing: { price: { amount: 130, currency: 'chaos' }, account: { name: 'seller3' } } }
      ]
    })
  }

  const service = new BossProfitService({
    server: { id: 'cn' },
    tradeClient: mockTradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'myAcc' }) },
    getLeague: () => 'S31赛季',
    observationReporter: {
      recordDirectObservation: (obs) => recordedObservations.push(obs)
    },
    waitImpl: async () => {}
  })

  // 点击「上古堡垒 (T17)」单行核价：只发起 1 次官方搜索，且载荷不含 map_tier
  const res = await service.checkMarketPrices({
    itemKeys: ['map:fortress'],
    chaosPerDivine: 336,
    force: true
  })
  assert.equal(searchCalls, 1)
  assert.equal(res.checkedCount, 1)
  assert.equal(capturedPayloads.length, 1)
  assert.equal(capturedPayloads[0].payload.query.type, '梦魇地图')
  assert.equal(capturedPayloads[0].payload.query.filters.map_filters, undefined)
  assert.equal(capturedPayloads[0].payload.query.filters.type_filters.filters.category.option, 'map')
  assert.equal(capturedPayloads[0].payload.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(capturedPayloads[0].payload.query.filters.trade_filters.filters.price.option, 'chaos_divine')
  assert.equal(capturedPayloads[0].payload.query.filters.trade_filters.filters.collapse.option, 'true')

  // 全部 5 张 T17 共享同一梦魇地图实价（120 C），且后续再查其余 T17 直接命中 30 分钟缓存不再发请求
  const t17Keys = ['map:ziggurat', 'map:abomination', 'map:citadel', 'map:sanctuary', 'map:fortress']
  for (const key of t17Keys) {
    assert.equal(res.prices[key]?.chaosValue, 120, `${key} 应同步拿到梦魇地图实价 120C`)
    assert.equal(res.prices[key]?.source, 'trade')
  }

  const cachedZiggurat = await service.checkMarketPrices({
    itemKeys: ['map:ziggurat'],
    chaosPerDivine: 336,
    force: false
  })
  assert.equal(searchCalls, 1, '同底材 T17 命中共享缓存，不应重复请求官方市集')
  assert.equal(cachedZiggurat.cachedCount, 1)
  assert.equal(cachedZiggurat.prices['map:ziggurat']?.chaosValue, 120)

  // 众包上报应使用 3.30 真实无 tier 梦魇地图（map:normal:梦魇地图:t0）
  assert.equal(recordedObservations.length, 1)
  assert.equal(recordedObservations[0].candidate.kind, 'map')
  assert.equal(recordedObservations[0].candidate.name, '梦魇地图')
  assert.equal(recordedObservations[0].candidate.baseType, '梦魇地图')
  assert.equal(recordedObservations[0].candidate.mapTier, null)
  assert.equal(recordedObservations[0].candidate.itemKey, 'map:normal:梦魇地图:t0')

  // 5 张 T17 独立本地图腾图标全部保留不掉图
  const rows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
    priceMap: res.prices,
    chaosPerDivine: 336
  })
  for (const [variantId, ticketKey] of [
    ['t17-ziggurat:normal', 'map:ziggurat'],
    ['t17-abomination:normal', 'map:abomination'],
    ['t17-citadel:normal', 'map:citadel'],
    ['t17-sanctuary:normal', 'map:sanctuary'],
    ['t17-fortress:normal', 'map:fortress']
  ]) {
    const row = rows.find((r) => r.id === variantId)
    assert.equal(row.ticketCostChaos, 120, `${variantId} 门票成本应同步更新为 120C`)
    assert.equal(resolveBossPrimaryTicketIcon(row), BOSS_PROFIT_LOCAL_ICON_MAP[ticketKey])
    assert.equal(resolveBossItemIcon(row.tickets[0]), BOSS_PROFIT_LOCAL_ICON_MAP[ticketKey])
  }
})

test('Boss 利润宽屏双栏高度填充与左右独立内部滚动布局契约', () => {
  const appSrc = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  const mainLayoutSrc = readFileSync(new URL('../src/components/Layout/MainLayout.vue', import.meta.url), 'utf8')
  const viewSrc = readFileSync(new URL('../src/domains/valuableBases/ValuableBasesView.vue', import.meta.url), 'utf8')
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')

  // 1. App 壳层打通 min-height: 0 高度链路
  assert.match(appSrc, /\.main-content-wrapper\s*\{[\s\S]*?flex:\s*1;[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/)
  assert.match(mainLayoutSrc, /\.main-layout\s*\{[\s\S]*?height:\s*100%;[\s\S]*?min-height:\s*0;/)
  assert.match(mainLayoutSrc, /\.main-content\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/)

  // 2. ValuableBasesView 仅在 Boss 利润 + 详情排行宽屏（> 1160px）启用视口高度填充，不影响其余页签和 D/h 对比视图
  assert.match(viewSrc, /isBossProfitSplitMode\s*=\s*computed\(\(\)\s*=>\s*activeTab\.value === 'boss-profit' && bossProfitViewMode\.value === 'detail'\)/)
  assert.match(viewSrc, /'valuable-bases-page--boss-split':\s*isBossProfitSplitMode/)
  assert.match(viewSrc, /@view-mode-change="onBossProfitViewModeChange"/)
  assert.match(viewSrc, /@media\s*\(min-width:\s*1161px\)\s*\{[\s\S]*?\.valuable-bases-page--boss-split[\s\S]*?:deep\(\.primary-page__scroll\)[\s\S]*?overflow:\s*hidden;[\s\S]*?:deep\(\.primary-page__content\)[\s\S]*?flex:\s*1;[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/)

  // 3. BossProfitPanel 左侧吸顶固定表头独立滚动 + 右侧详情头部固定与明细区独立滚动 + 窄屏自动退回自然流
  assert.match(panelSrc, /class="boss-profit-panel"\s*:class="\{\s*'boss-profit-panel--split':\s*viewMode === 'detail'\s*\}"/)
  assert.match(panelSrc, /:height="isWideViewport \? '100%' : undefined"/)
  assert.match(panelSrc, /ref="detailScrollRef"\s+class="bp-detail-scroll"/)
  assert.match(panelSrc, /@media\s*\(min-width:\s*1161px\)\s*\{[\s\S]*?\.boss-profit-panel--split[\s\S]*?\.bp-split-layout[\s\S]*?grid-template-rows:\s*minmax\(0,\s*1fr\);[\s\S]*?\.bp-detail-scroll[\s\S]*?overflow-y:\s*auto;/)
  assert.match(panelSrc, /@media\s*\(max-width:\s*1160px\)\s*\{[\s\S]*?\.bp-split-layout\s*\{\s*grid-template-columns:\s*1fr;\s*\}/)
})

test('3 处纯价格库映射 Bug 修复：固定 6 连忠诚之肤、全/半角括号与去撇号归一化、传奇地图 maps 索引兜底', () => {
  const itemsByKey = new Map(collectCatalogPricingItems().map((i) => [i.itemKey, i]))

  // 1. Skin of the Loyal（固定 6 连传奇）：< 5 连集合为空时回退 !corrupted（再回退全量）
  const skinOfTheLoyal = itemsByKey.get('unique:skin-of-the-loyal')
  assert.ok(skinOfTheLoyal)
  const fixedSixLinkCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    stashEntries: [
      { kind: 'unique', name: 'Skin of the Loyal', baseType: 'Simple Robe', links: 6, corrupted: true, chaosValue: 300 },
      { kind: 'unique', name: 'Skin of the Loyal', baseType: 'Simple Robe', links: 6, corrupted: false, chaosValue: 992 },
      // 普通传奇同时有 0L 和 6L 时，必须仍然选择 0L，不被 6L 污染
      { kind: 'unique', name: 'Starforge', baseType: 'Infernal Sword', links: 0, corrupted: false, chaosValue: 556 },
      { kind: 'unique', name: 'Starforge', baseType: 'Infernal Sword', links: 6, corrupted: false, chaosValue: 1800 }
    ]
  })
  assert.equal(matchCatalogPriceForItem(skinOfTheLoyal, fixedSixLinkCatalog, { serverId: 'international' })?.chaosValue, 992)
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('unique:starforge'), fixedSixLinkCatalog, { serverId: 'international' })?.chaosValue, 556)

  // 若固定 6 连传奇仅有腐化条目，进一步回退全量最低价
  const corruptedOnlySixLinkCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    stashEntries: [
      { kind: 'unique', name: 'Skin of the Loyal', baseType: 'Simple Robe', links: 6, corrupted: true, chaosValue: 410 }
    ]
  })
  assert.equal(matchCatalogPriceForItem(skinOfTheLoyal, corruptedOnlySixLinkCatalog, { serverId: 'international' })?.chaosValue, 410)

  // 2. 全/半角括号与英文撇号归一化：The Mavens Writ、记忆碎片（不死鸟）
  const mavenWritCandidates = buildLookupNameCandidates(itemsByKey.get('exact:the-mavens-writ'))
  assert.ok(mavenWritCandidates.includes("the maven's writ"))
  assert.ok(mavenWritCandidates.includes('the mavens writ'))
  const phoenixCandidates = buildLookupNameCandidates(itemsByKey.get('exact:fragment-of-the-phoenix'))
  assert.ok(phoenixCandidates.includes('记忆碎片(不死鸟)'))
  assert.ok(phoenixCandidates.includes('记忆碎片（不死鸟）'))

  const normalizedCatalog = buildPriceCatalog({
    league: 'S31赛季',
    provider: 'cn-price-db',
    chaosPerDivine: 330,
    exchangeEntries: [
      { name: 'The Mavens Writ', category: 'fragment', chaosValue: 105 },
      { name: '记忆碎片（不死鸟）', category: 'fragment', chaosValue: 16 }
    ]
  })
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('exact:the-mavens-writ'), normalizedCatalog, { serverId: 'cn' })?.chaosValue, 105)
  assert.equal(matchCatalogPriceForItem(itemsByKey.get('exact:fragment-of-the-phoenix'), normalizedCatalog, { serverId: 'cn' })?.chaosValue, 16)

  // 3. 传奇地图索引兜底：uniqueMaps[key] 缺失时回退 maps[key]
  const cortex = itemsByKey.get('unique_map:cortex')
  const mapsFallbackCatalog = buildPriceCatalog({
    league: 'S31赛季',
    provider: 'cn-price-db',
    chaosPerDivine: 330,
    stashEntries: [
      { kind: 'map', name: '脑层', baseType: '脑层', mapTier: null, corrupted: false, chaosValue: 185 }
    ]
  })
  assert.equal(mapsFallbackCatalog.indexes.uniqueMaps['脑层'], undefined)
  assert.equal(matchCatalogPriceForItem(cortex, mapsFallbackCatalog, { serverId: 'cn' })?.chaosValue, 185)
})

test('双服共享众包快照接入：国服 crowdsourcedByKeyByLeague 与国际服 crowdsourced.json 命中盲盒/门票/强辅并严格遵守价格优先级', async () => {
  // 1. 国服 snapshot.json 新增 crowdsourcedByKeyByLeague[league][itemKey]
  const cnSnapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-30T08:30:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 330,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 330 },
        { name: '现实碎片', engname: 'Reality Fragment', chaos: 340 }
      ]
    },
    itemsByLeague: { 'S31赛季': { entries: [] } },
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'map:ziggurat': {
          itemKey: 'map:ziggurat',
          kind: 'map',
          category: 'map',
          nameZh: '梦魇地图',
          nameEn: 'Nightmare Map',
          chaosValue: 118,
          divineValue: 0.3576,
          sellerCount: 9,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:20:00.000Z'
        },
        'unique_map:cortex': {
          itemKey: 'unique_map:cortex',
          kind: 'unique_map',
          category: 'map',
          nameZh: '脑层',
          nameEn: 'Cortex',
          chaosValue: 165,
          divineValue: 0.5,
          sellerCount: 6,
          reporterCount: 2,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:22:00.000Z'
        },
        'unid:sublime-vision': {
          itemKey: 'unid:sublime-vision',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '崇高愿景',
          nameEn: 'Sublime Vision',
          chaosValue: 19800,
          divineValue: 60,
          sellerCount: 7,
          reporterCount: 4,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:25:00.000Z'
        },
        'special:thread-of-hope:massive': {
          itemKey: 'special:thread-of-hope:massive',
          kind: 'special_unique',
          category: 'unique',
          nameZh: '希望之线（巨大圈）',
          nameEn: 'Thread of Hope',
          chaosValue: 2640,
          divineValue: 8,
          sellerCount: 5,
          reporterCount: 2,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:26:00.000Z'
        },
        'gem1:eclipse-support': {
          itemKey: 'gem1:eclipse-support',
          kind: 'gem',
          category: 'gem',
          nameZh: '月蚀（辅）',
          nameEn: 'Eclipse Support',
          chaosValue: 16500,
          divineValue: 50,
          sellerCount: 8,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:27:00.000Z'
        }
      }
    }
  }
  const cnCatalog = buildCnPriceCatalogFromSnapshot(cnSnapshot, { league: 'S31赛季' })
  assert.equal(cnCatalog.crowdsourcedByKey['unid:sublime-vision']?.chaosValue, 19800)

  const cnService = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      getCachedCatalogSync: () => cnCatalog,
      fetchLeaguePrices: async () => cnCatalog
    },
    getLeague: () => 'S31赛季'
  })

  // 写入一条本机 30 分钟实价缓存以验证优先级：manual > trade > crowdsourced > catalog
  cnService.tradeCacheLoaded = true
  cnService.setTradeCacheEntries('S31赛季', {
    'unique_map:cortex': { chaosValue: 199, listingCount: 5, updatedAt: '2026-12-30T08:29:00.000Z' }
  })

  const cnSnap = await cnService.getSnapshot()
  // 5 张 T17 共享 map:ziggurat 众包实价
  for (const t17Key of ['map:ziggurat', 'map:abomination', 'map:citadel', 'map:sanctuary', 'map:fortress']) {
    assert.equal(cnSnap.priceMap[t17Key]?.source, 'crowdsourced')
    assert.equal(cnSnap.priceMap[t17Key]?.chaosValue, 118)
  }
  // 脑层：本机实价缓存（199）优先于服务端众包（165）
  assert.equal(cnSnap.priceMap['unique_map:cortex']?.source, 'trade')
  assert.equal(cnSnap.priceMap['unique_map:cortex']?.chaosValue, 199)
  // 未鉴定盲盒、希望之线巨大圈、强辅均命中 crowdsourced，而普通圈未在众包中绝不误套巨大圈价
  assert.equal(cnSnap.priceMap['unid:sublime-vision']?.source, 'crowdsourced')
  assert.equal(cnSnap.priceMap['unid:sublime-vision']?.chaosValue, 19800)
  assert.equal(cnSnap.priceMap['special:thread-of-hope:massive']?.source, 'crowdsourced')
  assert.equal(cnSnap.priceMap['special:thread-of-hope:massive']?.chaosValue, 2640)
  assert.equal(cnSnap.priceMap['special:thread-of-hope:non-massive']?.chaosValue ?? null, null)
  assert.equal(cnSnap.priceMap['gem1:eclipse-support']?.source, 'crowdsourced')
  assert.equal(cnSnap.priceMap['gem1:eclipse-support']?.chaosValue, 16500)
  // 常规通货走 catalog
  assert.equal(cnSnap.priceMap['exact:reality-fragment']?.source, 'catalog')
  assert.equal(cnSnap.priceMap['exact:reality-fragment']?.chaosValue, 340)

  // 计算器验证：crowdsourced 盲盒允许计入 EV，且用户手动覆写最高优先
  const uberMaven = findBossVariantById('maven:uber')
  const calc = calculateBossVariantProfit(uberMaven, {
    priceMap: cnSnap.priceMap,
    chaosPerDivine: 330,
    overrides: { itemPrices: { 'unid:sublime-vision': 22000 } }
  })
  const sublimeRow = calc.drops.find((d) => d.itemKey === 'unid:sublime-vision')
  const eclipseRow = calc.drops.find((d) => d.itemKey === 'gem1:eclipse-support')
  assert.equal(sublimeRow.priceSource, 'manual')
  assert.equal(sublimeRow.unitChaos, 22000)
  assert.equal(eclipseRow.priceSource, 'crowdsourced')
  assert.equal(eclipseRow.unitChaos, 16500)

  // 2. 国际服通用众包快照 GET /resources/market-prices/v1/crowdsourced.json?realm=international
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    stashEntries: [
      // 已鉴定低价 Sublime Vision 仍被 catalog 策略拦截
      { kind: 'unique', name: 'Sublime Vision', baseType: 'Prismatic Jewel', chaosValue: 180, links: 0, corrupted: false }
    ]
  })
  const intlCrowdsourcedProvider = new CrowdsourcedPriceProvider({
    realm: 'international',
    config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
    fetchImpl: async (url) => {
      assert.equal(url, 'https://api.poetool.cn/resources/market-prices/v1/crowdsourced.json?realm=international')
      return new Response(JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-30T08:30:00.000Z',
        realms: {
          international: {
            leagues: {
              Covens: {
                updatedAt: '2026-12-30T08:29:00.000Z',
                chaosPerDivine: 200,
                itemsByKey: {
                  'unid:sublime-vision': {
                    itemKey: 'unid:sublime-vision',
                    kind: 'unidentified_unique',
                    category: 'unique',
                    nameZh: '崇高愿景',
                    nameEn: 'Sublime Vision',
                    chaosValue: 14000,
                    divineValue: 70,
                    sellerCount: 10,
                    reporterCount: 5,
                    confidence: 'crowdsourced',
                    updatedAt: '2026-12-30T08:28:00.000Z'
                  },
                  'exact:sacrifice-at-midnight': {
                    itemKey: 'exact:sacrifice-at-midnight',
                    kind: 'exact',
                    category: 'fragment',
                    nameZh: '午夜的奉献',
                    nameEn: 'Sacrifice at Midnight',
                    chaosValue: 2.5,
                    divineValue: 0.0125,
                    sellerCount: 10,
                    reporterCount: 2,
                    confidence: 'crowdsourced',
                    updatedAt: '2026-12-30T08:28:00.000Z'
                  }
                }
              }
            }
          }
        }
      }), { status: 200, headers: { etag: '"intl-1"' } })
    }
  })

  const intlService = new BossProfitService({
    server: { id: 'international' },
    poeNinjaPriceProvider: { fetchLeaguePrices: async () => intlCatalog },
    crowdsourcedPriceProvider: intlCrowdsourcedProvider,
    getLeague: () => 'Covens'
  })
  const intlSnap = await intlService.getSnapshot()
  assert.equal(intlSnap.priceMap['unid:sublime-vision']?.source, 'crowdsourced')
  assert.equal(intlSnap.priceMap['unid:sublime-vision']?.chaosValue, 14000)
  assert.equal(intlSnap.priceMap['exact:sacrifice-at-midnight']?.source, 'crowdsourced')
  assert.equal(intlSnap.priceMap['exact:sacrifice-at-midnight']?.chaosValue, 2.5)
  assert.equal(matchCrowdsourcedPriceForItem(
    { itemKey: 'unid:forbidden-flame', pricingPolicy: 'trade_unidentified' },
    { 'unique:forbidden-flame': { itemKey: 'unique:forbidden-flame', chaosValue: 10 } }
  ), null, '盲盒严格只匹配精确 itemKey，绝不误套其他 key')
})

test('刷新行情冷启动自动补齐兜底：非阻塞返回快照、后台补齐缺口门票/选中 Boss 盲盒并回传共享且推送前端增量更新', async () => {
  const cnCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-30T08:30:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 300,
      items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 300 }]
    },
    itemsByLeague: { 'S31赛季': { entries: [] } }
  }, { league: 'S31赛季' })

  const pushedEvents = []
  const reportedBackfills = []
  let searchCallCount = 0

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: { fetchLeaguePrices: async () => cnCatalog },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      isForegroundBusy: () => false,
      msSinceForegroundActivity: () => 60_000,
      search: async (_league, payload, opts) => {
        searchCallCount += 1
        assert.equal(opts?.background, true, '冷启动后台补齐必须使用 background=true 以免阻塞前台')
        return { id: `bgq${searchCallCount}`, total: 12, result: ['a1', 'a2', 'a3', 'a4'] }
      },
      fetch: async () => ({
        result: [
          { id: 'a1', listing: { price: { amount: 25, currency: 'chaos' }, account: { name: 's1' } } },
          { id: 'a2', listing: { price: { amount: 26, currency: 'chaos' }, account: { name: 's2' } } },
          { id: 'a3', listing: { price: { amount: 27, currency: 'chaos' }, account: { name: 's3' } } },
          { id: 'a4', listing: { price: { amount: 28, currency: 'chaos' }, account: { name: 's4' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    backfillReporter: {
      reportBackfillObservation: async (obs) => {
        reportedBackfills.push(obs)
        return true
      }
    },
    coldStartBackfillMaxItems: 2,
    coldStartBackfillDelayMs: 0,
    waitImpl: async () => {}
  })

  service.onPricesUpdated((ev) => pushedEvents.push(ev))

  const snap = await service.getSnapshot({
    forceRefresh: true,
    selectedVariantId: 'shaper:uber',
    autoBackfill: true
  })
  // 主响应立即可用，不阻塞等待后台补齐完成
  assert.equal(snap.backfillPendingCount, 2)
  assert.ok(service.backfillPromise, '应启动后台非阻塞补齐任务')
  await service.backfillPromise

  assert.equal(searchCallCount, 2)
  assert.equal(pushedEvents.length, 2)
  assert.equal(pushedEvents[0].source, 'auto-backfill')
  assert.ok(reportedBackfills.length >= 2)
  assert.equal(reportedBackfills[0].sellerCount, 4)
  assert.equal(reportedBackfills[0].priceChaos, 26)

  // IPC / Preload / electronApi 增量推送事件对称性
  const ipcSrc = readFileSync(new URL('../electron/modules/ipc/bossProfit.js', import.meta.url), 'utf8')
  const preloadSrc = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const apiSrc = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  assert.ok(ipcSrc.includes("'boss-profit:prices-updated'"))
  assert.ok(preloadSrc.includes("'boss-profit:prices-updated'"))
  assert.match(apiSrc, /onPricesUpdated:/)
})

test('P1-1 回归：BossProfitService._querySingleItem 在缺 D:C 汇率且混有神圣石挂单时严禁以残余混沌价污染缓存与共享库', async () => {
  const reportedBackfills = []
  const directObservations = []
  const pushedEvents = []
  const crowdProvider = new CrowdsourcedPriceProvider({
    realm: 'cn',
    fetchImpl: async () => new Response(JSON.stringify({ schemaVersion: 1, leagues: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  })

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => buildCnPriceCatalogFromSnapshot({
        schemaVersion: 1,
        generatedAt: '2026-12-30T08:30:00.000Z',
        currency: { scope: 'current_challenge', divineChaosRate: 0, items: [] },
        itemsByLeague: { '永久': { entries: [] } }
      }, { league: '永久' })
    },
    crowdsourcedPriceProvider: crowdProvider,
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      isForegroundBusy: () => false,
      msSinceForegroundActivity: () => 60_000,
      search: async () => ({ id: 'q-mixed-no-dc', total: 40, result: ['c1', 'c2', 'c3', 'd1', 'd2', 'd3', 'd4'] }),
      fetch: async () => ({
        result: [
          { id: 'c1', listing: { price: { amount: 100, currency: 'chaos' }, account: { name: 'fish1' } } },
          { id: 'c2', listing: { price: { amount: 200, currency: 'chaos' }, account: { name: 'fish2' } } },
          { id: 'c3', listing: { price: { amount: 300, currency: 'chaos' }, account: { name: 'fish3' } } },
          { id: 'd1', listing: { price: { amount: 50, currency: 'divine' }, account: { name: 'div1' } } },
          { id: 'd2', listing: { price: { amount: 52, currency: 'divine' }, account: { name: 'div2' } } },
          { id: 'd3', listing: { price: { amount: 54, currency: 'divine' }, account: { name: 'div3' } } },
          { id: 'd4', listing: { price: { amount: 56, currency: 'divine' }, account: { name: 'div4' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: '永久', accountName: 'Me' }) },
    getLeague: () => '永久',
    observationReporter: {
      recordDirectObservation: (obs) => directObservations.push(obs)
    },
    backfillReporter: {
      reportBackfillObservation: async (obs) => {
        reportedBackfills.push(obs)
        return true
      }
    },
    coldStartBackfillMaxItems: 1,
    coldStartBackfillDelayMs: 0,
    waitImpl: async () => {}
  })
  service.onPricesUpdated((ev) => pushedEvents.push(ev))

  // 1. 手动市集核价遇到缺汇率 + 神圣石/低价混沌石混合挂单：必须拒绝并返回 missing_dc_rate 错误，不得产出 200C 假价
  const checked = await service.checkMarketPrices({
    itemKeys: ['unid:sublime-vision'],
    chaosPerDivine: 0,
    force: true
  })
  assert.equal(checked.checkedCount, 0)
  assert.equal(checked.failedCount, 1)
  assert.equal(checked.prices['unid:sublime-vision'], undefined)
  assert.equal(checked.errors['unid:sublime-vision']?.details?.reason, 'missing_dc_rate')
  assert.equal(checked.errors['unid:sublime-vision']?.details?.skippedDivineBecauseNoRate, 4)
  assert.equal(directObservations.length, 0)

  // 2. 冷启动自动补齐遇到缺汇率 + 神圣石/低价混沌石混合挂单：静默跳过，严禁回写缓存、推送前端或上报共享库
  const snap = await service.getSnapshot({
    forceRefresh: true,
    selectedVariantId: 'maven:uber',
    autoBackfill: true
  })
  assert.equal(snap.chaosPerDivine, 0)
  if (service.backfillPromise) await service.backfillPromise
  assert.equal(reportedBackfills.length, 0, '缺汇率含神圣石挂单时严禁向共享众包库回传污染价')
  assert.equal(pushedEvents.length, 0, '缺汇率含神圣石挂单时严禁推送污染价给前端')
  assert.equal(Object.keys(service.getFreshTradeCacheMap('永久')).length, 0)
  assert.equal(Object.keys(crowdProvider.getCachedLeagueItemsSync('永久').itemsByKey).length, 0)

  // 3. 校验 createServices.js 已为 PriceTaskRunner 接入双服价格源与启动期本地缓存预热
  const bootstrapSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(bootstrapSrc, /new PriceTaskRunner\(\{[\s\S]*?cnPriceDbProvider:\s*sharedCnPriceDbProvider[\s\S]*?poeNinjaPriceProvider:\s*sharedPoeNinjaPriceProvider/)
  assert.match(bootstrapSrc, /sharedCnPriceDbProvider\?\.ensureDiskLoaded\?\.\(\)/)
})

test('核查本服实价防卡死回归：复用已有国服通货快照、浮士德碎片 0 挂单负缓存与准确提示', async () => {
  let nowMs = 1_798_630_000_000
  const queriedNames = []
  const liveUpdates = []
  const progressEvents = []

  const snapshotCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-30T11:18:37.628Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 335,
      items: [
        { name: '知识碎片', engname: 'Fragment of Knowledge', chaos: 120, category: '碎片仓库' },
        { name: '塑形碎片', engname: 'Fragment of Shape', chaos: 63, category: '碎片仓库' },
        { name: '统御宝珠', engname: 'Orb of Dominance', chaos: 2556, category: '通货仓库' }
      ]
    },
    itemsByLeague: { 'S31赛季': { entries: [] } }
  }, { league: 'S31赛季' })

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => snapshotCatalog,
      getCachedCatalogSync: () => snapshotCatalog
    },
    tradeClient: {
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0,
      search: async (_league, payload) => {
        const label = payload?.query?.name || payload?.query?.type || ''
        queriedNames.push(label)
        if (label.startsWith('记忆碎片')) {
          return { id: 'q-empty', total: 0, result: [] }
        }
        return { id: `q-${queriedNames.length}`, total: 20, result: ['id1', 'id2', 'id3'] }
      },
      fetch: async () => ({
        result: [
          { id: 'id1', listing: { price: { amount: 100, currency: 'chaos' }, account: { name: 's1' } } },
          { id: 'id2', listing: { price: { amount: 105, currency: 'chaos' }, account: { name: 's2' } } },
          { id: 'id3', listing: { price: { amount: 110, currency: 'chaos' }, account: { name: 's3' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {},
    now: () => nowMs
  })

  service.onPricesUpdated((ev) => liveUpdates.push(ev))
  service.onCheckProgress((ev) => progressEvents.push(ev))

  // 1. 首次整 Boss 核查塑界者：已有国服通货快照的 3 项（知识碎片/塑形碎片/统御宝珠）必须直接复用跳过
  const first = await service.checkMarketPrices({ variantId: 'shaper:normal', chaosPerDivine: 335 })
  assert.equal(first.skippedCatalogCount, 3, '已有国服通货快照价的 3 项碎片/通货不应发网页市集请求')
  assert.equal(first.checkedCount, 5, '5 件暗金掉落应成功查出实价')
  assert.equal(first.failedCount, 4, '4 张记忆碎片网页市集 0 挂单')
  assert.ok(!queriedNames.includes('知识碎片'))
  assert.ok(!queriedNames.includes('塑形碎片'))
  assert.ok(!queriedNames.includes('统御宝珠'))
  assert.equal(queriedNames.length, 9, '总网络搜索次数应从 12 次降至 9 次')
  assert.equal(liveUpdates.length, 5, '每核完 1 项必须实时推送给前端上屏，不等整批结束')
  assert.equal(progressEvents.at(-1)?.running, false)
  assert.equal(progressEvents.at(-1)?.status, 'completed')

  // 4 张记忆碎片必须标明走游戏内通货市集（浮士德）
  const phoenixErr = first.errors['exact:fragment-of-the-phoenix']
  assert.equal(phoenixErr?.details?.reason, 'no_listings')
  assert.equal(phoenixErr?.details?.likelyCurrencyExchange, true)
  assert.match(phoenixErr?.message || '', /游戏内通货市集/)

  // 2. 2 分钟内重复点击塑界者核价：5 件暗金命中 30 分钟缓存 + 4 张记忆碎片命中 5 分钟无挂单负缓存 -> 0 次网络请求
  nowMs += 2 * 60 * 1000
  const callsBeforeSecond = queriedNames.length
  const second = await service.checkMarketPrices({ variantId: 'shaper:normal', chaosPerDivine: 335 })
  assert.equal(queriedNames.length, callsBeforeSecond, '重复点整 Boss 核价不得重复撞 0 挂单碎片')
  assert.equal(second.cachedCount, 5)
  assert.equal(second.skippedCatalogCount, 3)
  assert.equal(second.skippedNoListingCount, 4)
  assert.equal(second.errors['exact:fragment-of-the-phoenix']?.details?.fromNoListingCache, true)

  // 3. 单行强制核价（force: true）仍可穿透负缓存实查
  await service.checkMarketPrices({ itemKeys: ['exact:fragment-of-the-phoenix'], force: true, chaosPerDivine: 335 })
  assert.equal(queriedNames.length, callsBeforeSecond + 1)
})

test('核查本服实价限流保护：连续多 Boss 触发限流窗口/429 时立即中止保留已查项、无双重等待、支持冷却后续查', async () => {
  let nowMs = 1_798_630_100_000
  const waitedDurations = []
  const progressEvents = []
  let rateLimitedMode = false
  let searchCount = 0

  const service = new BossProfitService({
    server: { id: 'cn' },
    tradeClient: {
      isRateLimited: () => rateLimitedMode,
      getRecommendedDelayMs: (group) => {
        if (rateLimitedMode) return 60_000
        return group === 'search' ? 3000 : 0
      },
      search: async () => {
        searchCount += 1
        // 第 3 次请求触发 429 惩罚窗口 45s
        if (searchCount === 3) {
          rateLimitedMode = true
          throw new ChaosRecipeError(
            CHAOS_ERROR_CODES.RATE_LIMITED,
            '国服交易接口已限制请求频率，请在 45 秒后重试',
            { retryAfter: 45, retryAt: nowMs + 45_000 }
          )
        }
        return { id: `q-${searchCount}`, total: 12, result: ['id1', 'id2', 'id3'] }
      },
      fetch: async () => ({
        result: [
          { id: 'id1', listing: { price: { amount: 200, currency: 'chaos' }, account: { name: 'a' } } },
          { id: 'id2', listing: { price: { amount: 210, currency: 'chaos' }, account: { name: 'b' } } },
          { id: 'id3', listing: { price: { amount: 220, currency: 'chaos' }, account: { name: 'c' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async (ms) => { waitedDurations.push(ms) },
    now: () => nowMs
  })

  service.onCheckProgress((ev) => progressEvents.push(ev))

  // 1. 首次核查：前 2 项成功（验证无双重等待），第 3 项撞 429 -> 立刻中止并保留已查的 2 项
  const res1 = await service.checkMarketPrices({ variantId: 'shaper:normal', chaosPerDivine: 335 })
  assert.equal(res1.rateLimited, true)
  assert.equal(res1.retryAfterSec, 45)
  assert.equal(res1.checkedCount, 2, '遇限流中止必须保留前 2 项已查实价')
  assert.ok(res1.remainingCount > 0, '必须准确报告剩余未核项数')
  assert.equal(waitedDurations.length, 3, '每项仅等待 1 次 search 间隔，绝无 _runSerialTradeQueries + _querySingleItem 双重等待')
  assert.ok(waitedDurations.every((ms) => ms === 3000), '平滑限流等待应为单次 3000ms')
  assert.ok(progressEvents.some((ev) => ev.waitSeconds === 3), '限流排队超 1.2s 必须推送等待秒数给前端')
  assert.equal(progressEvents.at(-1)?.running, false)
  assert.equal(progressEvents.at(-1)?.status, 'rate_limited')

  // 2. 仍在 60s 冷却惩罚窗口内再次点击其他 Boss：必须立刻返回限流，绝不干等 60000ms！
  const waitsBeforeCooldownCall = waitedDurations.length
  const resBlocked = await service.checkMarketPrices({ variantId: 'elder:normal', chaosPerDivine: 335 })
  assert.equal(resBlocked.rateLimited, true)
  assert.equal(resBlocked.retryAfterSec, 60)
  assert.equal(waitedDurations.length, waitsBeforeCooldownCall, '处于本地限流冷却期时严禁静默 waitImpl 死等')

  // 3. 冷却解除后续查塑界者：前 2 项自动命中缓存，仅补查剩余项
  rateLimitedMode = false
  nowMs += 65_000
  const callsBeforeResume = searchCount
  const resResume = await service.checkMarketPrices({ variantId: 'shaper:normal', chaosPerDivine: 335 })
  assert.equal(resResume.rateLimited, false)
  assert.equal(resResume.cachedCount, 2, '续查必须复用之前已保留的 2 项实价缓存')
  assert.equal(resResume.checkedCount, res1.remainingCount, '续查应补齐全部剩余项')
  assert.equal(searchCount - callsBeforeResume, res1.remainingCount)
})

test('核查本服实价取消、切 Boss 抢占与单项挂起超时兜底：绝不永久转圈', async () => {
  // 1. 单项 search 永不 settle：必须由 singleItemTimeoutMs 兜底退出且进度必回收
  const hungProgress = []
  const hungService = new BossProfitService({
    server: { id: 'cn' },
    tradeClient: {
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0,
      search: () => new Promise(() => {}), // 故意永不 settle
      fetch: async () => ({ result: [] })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    singleItemTimeoutMs: 40,
    batchTimeoutMs: 120,
    waitImpl: async () => {}
  })
  hungService.onCheckProgress((ev) => hungProgress.push(ev))

  const hungRes = await hungService.checkMarketPrices({
    itemKeys: ['unid:forbidden-flesh'],
    chaosPerDivine: 335
  })
  assert.equal(hungRes.checkedCount, 0)
  assert.equal(hungRes.failedCount, 1)
  assert.equal(hungRes.errors['unid:forbidden-flesh']?.details?.timeout, true)

  // 2. 用户中途取消 + 切换 Boss 发起新批次抢占旧批次：旧批次立刻取消并保留已查项，新批次正常完成不卡死
  let resolveSlowSearch = null
  let slowCallIndex = 0
  const cancelService = new BossProfitService({
    server: { id: 'cn' },
    tradeClient: {
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0,
      search: async (_league, payload, { signal } = {}) => {
        slowCallIndex += 1
        if (slowCallIndex === 2) {
          return await new Promise((resolve, reject) => {
            if (signal?.aborted) return reject(signal.reason || new DOMException('Aborted', 'AbortError'))
            const onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'))
            signal?.addEventListener?.('abort', onAbort, { once: true })
            resolveSlowSearch = () => {
              signal?.removeEventListener?.('abort', onAbort)
              resolve({ id: 'q-slow', total: 5, result: ['id1', 'id2', 'id3'] })
            }
          })
        }
        return { id: `q-${slowCallIndex}`, total: 10, result: ['id1', 'id2', 'id3'] }
      },
      fetch: async () => ({
        result: [
          { id: 'id1', listing: { price: { amount: 50, currency: 'chaos' }, account: { name: 'a' } } },
          { id: 'id2', listing: { price: { amount: 55, currency: 'chaos' }, account: { name: 'b' } } },
          { id: 'id3', listing: { price: { amount: 60, currency: 'chaos' }, account: { name: 'c' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {}
  })

  const firstRun = cancelService.checkMarketPrices({ variantId: 'shaper:normal', chaosPerDivine: 335 })
  // 等待第 1 项完成并进入第 2 项挂起态
  await new Promise((r) => setTimeout(r, 25))
  assert.ok(resolveSlowSearch, '第 2 项应已进入等待状态')

  // 直接发起另一个 Boss 的核价：应自动取消旧批次并完成新批次，绝不在 tradeQueue 死锁
  const secondRun = cancelService.checkMarketPrices({ variantId: 'shaper:uber', chaosPerDivine: 335 })
  const [firstResult, secondResult] = await Promise.all([firstRun, secondRun])

  assert.equal(firstResult.cancelled, true, '被新 Boss 抢占的旧批次应立即标记 cancelled')
  assert.equal(firstResult.checkedCount, 1, '取消前已查出的第 1 项必须保留')
  assert.equal(secondResult.cancelled, false)
  assert.ok(secondResult.checkedCount > 0, '新 Boss 批次应不受旧批次阻塞而正常完成')

  // 3. IPC / Preload / electronApi / BossProfitPanel 进度与取消契约校验
  const ipcSrc = readFileSync(new URL('../electron/modules/ipc/bossProfit.js', import.meta.url), 'utf8')
  const preloadSrc = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const apiSrc = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')

  for (const channel of ['boss-profit:cancel-market-check', 'boss-profit:check-progress']) {
    assert.ok(ipcSrc.includes(`'${channel}'`), `IPC 应注册 ${channel}`)
    assert.ok(preloadSrc.includes(`'${channel}'`), `preload 应桥接 ${channel}`)
  }
  assert.equal(serverChannelFailure(serverContext('cn'), 'boss-profit:cancel-market-check', false), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'boss-profit:cancel-market-check', false), null)
  assert.match(apiSrc, /cancelMarketCheck:/)
  assert.match(apiSrc, /onCheckProgress:/)
  assert.match(panelSrc, /cancelBossMarketCheck/)
  assert.match(panelSrc, /marketCheckButtonLabel/)
  assert.match(panelSrc, /startRateLimitCooldown/)
  assert.match(panelSrc, /onCheckProgress/)
})

test('BossProfitService _startColdStartBackfill 首次循环同步提前退出时不触发 run TDZ 且正确清空 backfillPromise', async () => {
  const service = new BossProfitService({
    server: { id: 'international' },
    isManualCheckBusy: () => true,
    tradeClient: {
      isForegroundBusy: () => false,
      msSinceForegroundActivity: () => 0,
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: 'Me' }) },
    getLeague: () => 'Covens',
    waitImpl: async () => {}
  })

  const run = service._startColdStartBackfill({
    items: [{ itemKey: 'unique:test-item', nameEn: 'Test Item', nameCn: '测试物品' }],
    league: 'Covens',
    chaosPerDivine: 200,
    catalog: null
  })
  assert.ok(run, '应返回回填 Promise')
  await assert.doesNotReject(run)
  assert.equal(service.backfillPromise, null, '同步早退结束后必须清空 backfillPromise')
  assert.equal(service.backfillAbortController, null, '同步早退结束后必须清空 backfillAbortController')
})

test('Boss 利润「无挂单 vs 待核价」闭环：消费 emptyByKey、本地核价即时切态、统计拆分、跳过冷启动补齐与重查恢复', async () => {
  let nowMs = Date.parse('2026-12-31T08:00:00.000Z')
  let tradeSearchMode = 'empty'
  const queriedNames = []
  const crowdProvider = new CrowdsourcedPriceProvider({
    realm: 'cn',
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-31T07:55:00.000Z',
      realms: {
        cn: {
          leagues: {
            'S31赛季': {
              updatedAt: '2026-12-31T07:55:00.000Z',
              chaosPerDivine: 210,
              itemsByKey: {},
              emptyByKey: {
                'unid:impossible-escape': {
                  itemKey: 'unid:impossible-escape',
                  kind: 'unidentified_unique',
                  category: 'unique',
                  nameZh: '无所遁形',
                  nameEn: 'Impossible Escape',
                  status: 'no_listings',
                  checkedAt: '2026-12-31T07:45:00.000Z',
                  expiresAt: '2026-12-31T09:45:00.000Z',
                  emptyCount: 2
                }
              }
            }
          }
        }
      }
    }), { status: 200, headers: { etag: '"bp-empty-1"' } })
  })

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => ({
        provider: 'cn-price-db',
        league: 'S31赛季',
        chaosPerDivine: 210,
        updatedAt: '2026-12-31T07:55:00.000Z',
        indexes: { exactByName: {}, uniquesByName: {}, gemsByName: {}, mapsByName: {} },
        crowdsourcedByKey: {},
        emptyByKey: {},
        snapshotAvailable: true
      }),
      getCachedCatalogSync: () => ({
        provider: 'cn-price-db',
        league: 'S31赛季',
        chaosPerDivine: 210,
        updatedAt: '2026-12-31T07:55:00.000Z',
        indexes: { exactByName: {}, uniquesByName: {}, gemsByName: {}, mapsByName: {} },
        crowdsourcedByKey: {},
        emptyByKey: {},
        snapshotAvailable: true
      })
    },
    crowdsourcedPriceProvider: crowdProvider,
    tradeClient: {
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0,
      isForegroundBusy: () => false,
      msSinceForegroundActivity: () => 60_000,
      search: async (_league, payload) => {
        queriedNames.push(payload?.query?.name || payload?.query?.type || '')
        if (tradeSearchMode === 'empty') {
          return { id: 'q-empty-ie', total: 0, result: [] }
        }
        return { id: 'q-priced-ie', total: 8, result: ['l1', 'l2', 'l3'] }
      },
      fetch: async () => ({
        result: [
          { id: 'l1', listing: { price: { amount: 15, currency: 'divine' }, account: { name: 'a1' } } },
          { id: 'l2', listing: { price: { amount: 16, currency: 'divine' }, account: { name: 'a2' } } },
          { id: 'l3', listing: { price: { amount: 17, currency: 'divine' }, account: { name: 'a3' } } }
        ]
      })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {},
    now: () => nowMs
  })

  // 1. 快照与纯内存同步快照均消费 emptyByKey，将「无所遁形」映射为 source: 'no_listings'
  const snap = await service.getSnapshot({ league: 'S31赛季' })
  assert.equal(snap.priceMap['unid:impossible-escape']?.source, 'no_listings')
  assert.equal(snap.priceMap['unid:impossible-escape']?.checkedAt, '2026-12-31T07:45:00.000Z')
  assert.equal(snap.priceMap['unid:impossible-escape']?.emptyCount, 2)

  const syncSnap = service.getCachedSnapshotSync({ league: 'S31赛季', variantIds: ['maven:uber'] })
  assert.equal(syncSnap.priceMap['unid:impossible-escape']?.source, 'no_listings')

  // 2. 纯计算层拆分 noListingHighValueCount 与 unpricedHighValueCount，且手改价仍优先覆盖 no_listings
  const uberMaven = findBossVariantById('maven:uber', BOSS_PROFIT_CATALOG)
  const profit = calculateBossVariantProfit(uberMaven, { priceMap: snap.priceMap, chaosPerDivine: 210 })
  const ieDrop = profit.drops.find((d) => d.itemKey === 'unid:impossible-escape')
  assert.equal(ieDrop?.priceSource, 'no_listings')
  assert.equal(ieDrop?.isNoListings, true)
  assert.equal(ieDrop?.isPriced, false)
  assert.equal(profit.noListingHighValueCount, 1)
  assert.equal(profit.noListingCount, 1)
  assert.ok(profit.unpricedHighValueCount >= 0)
  assert.equal(
    profit.drops.filter((d) => !d.isPriced && !d.isNoListings && (d.highValue || d.pricingPolicy === 'trade_unidentified' || d.pricingPolicy === 'trade_special')).length,
    profit.unpricedHighValueCount,
    'unpricedHighValueCount 不得把已确认无挂单条目算作待核价'
  )

  const manualProfit = calculateBossVariantProfit(uberMaven, {
    priceMap: snap.priceMap,
    overrides: { itemPrices: { 'unid:impossible-escape': 2500 } },
    chaosPerDivine: 210
  })
  const manualIe = manualProfit.drops.find((d) => d.itemKey === 'unid:impossible-escape')
  assert.equal(manualIe?.priceSource, 'manual')
  assert.equal(manualIe?.isPriced, true)
  assert.equal(manualProfit.noListingHighValueCount, 0)

  // 3. 冷启动补齐跳过已确认近期无挂单条目
  const backfillItems = service._selectColdStartBackfillItems({
    priceMap: snap.priceMap,
    selectedVariantId: 'maven:uber'
  })
  assert.equal(
    backfillItems.some((item) => item.itemKey === 'unid:impossible-escape'),
    false,
    '冷启动自动补齐必须跳过已标记 no_listings 的物品'
  )

  // 4. 手动点击单行核价（force: true）查出 0 挂单：即时返回 noListings 并写本地缓存；再次点击核价查出挂单时恢复 trade
  const checkEmpty = await service.checkMarketPrices({
    itemKeys: ['unid:impossible-escape'],
    league: 'S31赛季',
    force: true,
    chaosPerDivine: 210
  })
  assert.equal(checkEmpty.noListings['unid:impossible-escape']?.source, 'no_listings')
  assert.equal(checkEmpty.errors['unid:impossible-escape']?.details?.reason, 'no_listings')

  tradeSearchMode = 'priced'
  const checkPriced = await service.checkMarketPrices({
    itemKeys: ['unid:impossible-escape'],
    league: 'S31赛季',
    force: true,
    chaosPerDivine: 210
  })
  assert.equal(checkPriced.prices['unid:impossible-escape']?.source, 'trade')
  assert.equal(checkPriced.prices['unid:impossible-escape']?.chaosValue, 3360)
  assert.equal(service._getFreshNoListingEntry('S31赛季', 'unid:impossible-escape'), null, '重查出挂单后必须清除本地无挂单缓存')

  // 5. BossProfitPanel.vue 与 PriceCheckSourceWing.vue UI 契约校验
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  const wingSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckSourceWing.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /row\.priceSource === 'no_listings' \? '无挂单' : '待核价'/)
  assert.match(panelSrc, /if \(source === 'no_listings'\) return '无挂单'/)
  assert.match(panelSrc, /noListingsTooltip/)
  assert.match(panelSrc, /noListingHighValueCount/)
  assert.match(panelSrc, /data\.noListings/)
  assert.match(wingSrc, /noListingHighValueCount/)
  assert.match(wingSrc, /noListingTicketCount/)
})

test('Boss 利润图标零缺失回归：price-check-image 协议须在主窗口创建前注册，全量 36 Boss 双服多态（众包/无挂单/价格库/同步快照/远程失败降级）100% 命中真实图标', async () => {
  // 1. 启动时序护栏：registerUniqueItemImageProtocol 必须在 createServices.js 中于 uniqueItemImages.load() 后立即注册
  //    （与 crafting-image / exile-media 一致，在主窗口创建之前完成），严禁滞后于 schedulePostWindowServices 的 restoreAuth()
  const createServicesSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const registerIpcSrc = readFileSync(new URL('../electron/bootstrap/registerAllIpc.js', import.meta.url), 'utf8')
  const mainSrc = readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8')
  const loadIdx = createServicesSrc.indexOf('uniqueItemImages.load()')
  const registerIdx = createServicesSrc.indexOf('registerUniqueItemImageProtocol({ protocol, net, repository: uniqueItemImages })')
  assert.ok(loadIdx > 0 && registerIdx > loadIdx, 'createServices.js 必须在 uniqueItemImages.load() 之后立即注册 price-check-image 协议')
  assert.ok(mainSrc.indexOf('createServices(') < mainSrc.indexOf('createApplicationWindow()'), 'createServices 必须在主窗口创建之前完成')
  assert.doesNotMatch(registerIpcSrc, /registerUniqueItemImageProtocol\(/, 'registerAllIpc.js 不得将 price-check-image 协议注册延迟到 restoreAuth() 之后')

  // 2. 国服全态（众包实价 + 无挂单 + 价格库 + 未核价）与纯内存同步快照：36 Boss × 267 槽位 100% 有真实图标
  const uniqueCatalog = JSON.parse(
    readFileSync(new URL('../electron/assets/unique-items/catalog.json', import.meta.url), 'utf8')
  )
  const cnCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-31T14:41:41.357Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 302,
      isStale: true,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 302 },
        { name: '灭界碎片', engname: 'Devouring Fragment', chaos: 273 },
        { name: '卓越古灵溶液', engname: 'Exceptional Eldritch Ichor', chaos: 153 },
        { name: '冲突石', engname: 'Orb of Conflict', chaos: 1963 },
        { name: '古灵混沌石', engname: 'Eldritch Chaos Orb', chaos: 67 },
        { name: '古灵剥离石', engname: 'Eldritch Orb of Annulment', chaos: 84.5 },
        { name: '古灵崇高石', engname: 'Eldritch Exalted Orb', chaos: 40 }
      ]
    },
    itemsByLeague: { 'S31赛季': { entries: [] } },
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'unique:nimis': { itemKey: 'unique:nimis', nameZh: '尼米斯', nameEn: 'Nimis', chaosValue: 54765, updatedAt: '2026-12-31T12:00:00.000Z' },
        'unique:ashes-of-the-stars': { itemKey: 'unique:ashes-of-the-stars', nameZh: '群星之灰', nameEn: 'Ashes of the Stars', chaosValue: 98.75, updatedAt: '2026-12-31T12:00:00.000Z' },
        'unique:melding-of-the-flesh': { itemKey: 'unique:melding-of-the-flesh', nameZh: '血肉融合', nameEn: 'Melding of the Flesh', chaosValue: 21333, updatedAt: '2026-12-31T12:00:00.000Z' },
        'unique_map:cortex': { itemKey: 'unique_map:cortex', nameZh: '脑层', nameEn: 'Cortex', chaosValue: 165, updatedAt: '2026-12-31T12:00:00.000Z' }
      }
    },
    emptyByKeyByLeague: {
      'S31赛季': {
        'unid:forbidden-flesh': {
          itemKey: 'unid:forbidden-flesh',
          nameZh: '禁断之肉',
          nameEn: 'Forbidden Flesh',
          status: 'no_listings',
          checkedAt: '2026-12-31T12:00:00.000Z',
          expiresAt: '2027-01-01T12:00:00.000Z',
          emptyCount: 4
        }
      }
    }
  }, { league: 'S31赛季', nowMs: Date.parse('2026-12-31T14:45:00.000Z') })

  const cnService = new BossProfitService({
    server: { id: 'cn' },
    uniqueItemImages: { catalog: uniqueCatalog },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => cnCatalog,
      getCachedCatalogSync: () => cnCatalog
    },
    getLeague: () => 'S31赛季',
    now: () => Date.parse('2026-12-31T14:45:00.000Z')
  })

  const cnSnap = await cnService.getSnapshot({ forceRefresh: false })
  const cnSyncSnap = cnService.getCachedSnapshotSync({ league: 'S31赛季' })
  assert.equal(Object.keys(cnSyncSnap.iconMap || {}).length, 99, '同步快照必须完整下发 99 件传奇/盲盒/脑层离线图标映射')

  for (const [label, snap] of [['async', cnSnap], ['sync', cnSyncSnap]]) {
    const rows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
      priceMap: snap.priceMap,
      iconMap: snap.iconMap,
      chaosPerDivine: snap.chaosPerDivine
    })
    assert.equal(rows.length, 36, `${label} 应包含全部 36 个 Boss 变体`)
    const missing = []
    for (const boss of rows) {
      if (!resolveBossPrimaryTicketIcon(boss)) missing.push(`primary:${boss.id}`)
      for (const item of [...boss.tickets, ...boss.drops]) {
        const icon = resolveBossItemIcon(item)
        if (!icon) missing.push(`${boss.id}:${item.itemKey}`)
      }
    }
    assert.deepEqual(missing, [], `CN ${label} 快照存在缺失图标：\n${missing.join('\n')}`)

    // 精确校验截图反馈的「灭界者（终极）」前 4 项（尼米斯 / 禁断之肉 / 群星之灰 / 血肉融合）全部命中本地传奇快照
    const eaterUber = rows.find((r) => r.id === 'eater:uber')
    for (const key of ['unique:nimis', 'unid:forbidden-flesh', 'unique:ashes-of-the-stars', 'unique:melding-of-the-flesh']) {
      const dropRow = eaterUber.drops.find((d) => d.itemKey === key)
      assert.match(resolveBossItemIcon(dropRow), /^price-check-image:\/\/snapshot\/unique-[a-f0-9]{20}$/, `CN ${label} ${key} 必须命中有效传奇快照图标`)
    }
  }

  // 3. 国际服远程图标加载失败时：全部 36 Boss × 全部门票/掉落 100% 优雅降级到本地离线图标（零空菱形）
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    exchangeEntries: [
      { name: 'Devouring Fragment', category: 'fragment', chaosValue: 180, icon: 'https://web.poecdn.com/gen/image/blocked-devouring.png', source: 'poe.ninja:exchange' }
    ],
    stashEntries: [
      { kind: 'unique', name: 'Nimis', baseType: 'Topaz Ring', chaosValue: 20000, links: 0, corrupted: false, icon: 'https://web.poecdn.com/gen/image/blocked-nimis.png' },
      { kind: 'unique', name: 'Ashes of the Stars', baseType: 'Onyx Amulet', chaosValue: 200, links: 0, corrupted: false, icon: 'https://web.poecdn.com/gen/image/blocked-ashes.png' }
    ]
  })
  const intlService = new BossProfitService({
    server: { id: 'international' },
    uniqueItemImages: { catalog: uniqueCatalog },
    poeNinjaPriceProvider: { fetchLeaguePrices: async () => intlCatalog, getCachedCatalogSync: () => intlCatalog },
    getLeague: () => 'Covens'
  })
  const intlSnap = await intlService.getSnapshot({ forceRefresh: false })
  const intlRows = calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
    priceMap: intlSnap.priceMap,
    iconMap: intlSnap.iconMap,
    chaosPerDivine: intlSnap.chaosPerDivine
  })
  const blockedRemoteUrls = new Set([
    'https://web.poecdn.com/gen/image/blocked-devouring.png',
    'https://web.poecdn.com/gen/image/blocked-nimis.png',
    'https://web.poecdn.com/gen/image/blocked-ashes.png'
  ])
  const intlMissingAfterBlock = []
  for (const boss of intlRows) {
    if (!resolveBossPrimaryTicketIcon(boss, blockedRemoteUrls)) intlMissingAfterBlock.push(`primary:${boss.id}`)
    for (const item of [...boss.tickets, ...boss.drops]) {
      if (!resolveBossItemIcon(item, blockedRemoteUrls)) intlMissingAfterBlock.push(`${boss.id}:${item.itemKey}`)
    }
  }
  assert.deepEqual(intlMissingAfterBlock, [], `国际服远程图失效降级后存在缺失图标：\n${intlMissingAfterBlock.join('\n')}`)

  // 4. BossProfitPanel.vue 前端图标自愈与增量同步契约
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /function resetFailedIcons\(/)
  assert.match(panelSrc, /function syncIconMapEntry\(/)
  assert.match(panelSrc, /:key="activeItemIcon\(row\)"/)
  assert.match(panelSrc, /:key="activeBossTicketIcon\(row\)"/)
  assert.match(panelSrc, /@error="onItemIconError\(\$event, activeItemIcon\(row\)\)"/)
})

test('定价统计口径升级：国服 securable 取前 2~3 单低位中位，国际服 available 按主查价器防钓鱼前排窗口，默认契约不回归', async () => {
  // 1. 纯函数边界测试：securable（1单/2单/3单/10单）
  assert.equal(computeMarketAnchorPrice([150], { pricingMode: 'securable' }), 150)
  assert.equal(computeMarketAnchorPrice([150, 160], { pricingMode: 'securable' }), 155)
  assert.equal(computeMarketAnchorPrice([150, 155, 160], { pricingMode: 'securable' }), 155)
  // 模拟茁育助长仅 28 挂单、前 10 跨入高 Roll：第 5~6 名均值 182.5，但直购前 3 单低位中位取第 2 名 155
  const progenesis10 = [150, 155, 160, 175, 180, 185, 190, 200, 210, 220]
  assert.equal(computeMarketAnchorPrice(progenesis10, { pricingMode: 'securable' }), 155)
  assert.equal(computeMarketAnchorPrice(progenesis10, { pricingMode: 'median' }), 182.5)

  // 2. non_instant（国际服 available）：剔除断崖低价钓鱼单（< 次低 60%，最多连剔 2 单），再取 <= 首单 2 倍的前 4 单中位
  assert.equal(computeMarketAnchorPrice([10, 100, 105, 110, 120, 500], { pricingMode: 'non_instant' }), 107.5)
  assert.equal(computeMarketAnchorPrice([10, 40, 100, 105, 110, 120, 500], { pricingMode: 'non_instant' }), 107.5)
  assert.equal(computeMarketAnchorPrice([100, 105, 110, 120, 250, 300], { pricingMode: 'non_instant' }), 107.5)

  // 3. summarizeMarketListings 默认模式保持全量中位数，显式模式切换并输出 minChaos/maxChaos
  const rawListings = progenesis10.map((amount, idx) => ({
    id: `p${idx}`,
    listing: { price: { amount, currency: 'divine' }, account: { name: `seller_${idx}` } }
  }))
  const defaultSum = summarizeMarketListings(rawListings, { chaosPerDivine: 297, total: 28 })
  assert.equal(defaultSum.medianChaos, Number((182.5 * 297).toFixed(1)))
  const securableSum = summarizeMarketListings(rawListings, { chaosPerDivine: 297, total: 28, pricingMode: 'securable' })
  assert.equal(securableSum.medianChaos, Number((155 * 297).toFixed(1)))
  assert.equal(securableSum.minChaos, Number((150 * 297).toFixed(1)))
  assert.equal(securableSum.maxChaos, Number((220 * 297).toFixed(1)))

  // 4. BossProfitService 国服（securable）与国际服（non_instant）端到端透传 minChaos/maxChaos
  const cnService = new BossProfitService({
    server: { id: 'cn' },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      search: async () => ({ id: 'q-prog', total: 28, result: rawListings.map((r) => r.id) }),
      fetch: async () => ({ result: rawListings })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {}
  })
  const cnRes = await cnService.checkMarketPrices({ itemKeys: ['unique:progenesis'], force: true, chaosPerDivine: 297 })
  assert.equal(cnRes.prices['unique:progenesis']?.chaosValue, 46035) // 155 * 297
  assert.equal(cnRes.prices['unique:progenesis']?.minChaos, 44550)   // 150 * 297
  assert.equal(cnRes.prices['unique:progenesis']?.maxChaos, 65340)   // 220 * 297

  const intlListings = [10, 100, 105, 110, 120, 500].map((amount, idx) => ({
    id: `i${idx}`,
    listing: { price: { amount, currency: 'divine' }, account: { name: `intl_${idx}` } }
  }))
  const intlService = new BossProfitService({
    server: { id: 'international' },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      search: async () => ({ id: 'q-intl', total: 60, result: intlListings.map((r) => r.id) }),
      fetch: async () => ({ result: intlListings })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: 'Me' }) },
    getLeague: () => 'Covens',
    waitImpl: async () => {}
  })
  const intlRes = await intlService.checkMarketPrices({ itemKeys: ['unique:progenesis'], force: true, chaosPerDivine: 200 })
  assert.equal(intlRes.prices['unique:progenesis']?.chaosValue, 21500) // 107.5 * 200
})

test('核价防覆盖与通货单行刷价格库：no_listings 永不覆盖已有有效价，国服通货单行核价不走网页市集', async () => {
  let forceRefreshCalls = 0
  let searchCalls = 0
  let dominanceChaos = 2301.75

  const makeCatalog = () => buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2027-01-01T15:00:00.000Z',
    currency: {
      scope: 'current_challenge',
      divineChaosRate: 297,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 297 },
        { name: '统御宝珠', engname: 'Orb of Dominance', chaos: dominanceChaos }
      ]
    },
    itemsByLeague: {
      'S31赛季': { entries: [] }
    },
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'unique:progenesis': {
          itemKey: 'unique:progenesis',
          kind: 'unique',
          category: 'unique',
          nameZh: '茁育助长',
          nameEn: 'Progenesis',
          chaosValue: 48421.01,
          sellerCount: 10,
          updatedAt: '2027-01-01T15:05:00.000Z'
        }
      }
    }
  }, { league: 'S31赛季' })

  const service = new BossProfitService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      getCachedCatalogSync: () => makeCatalog(),
      fetchLeaguePrices: async ({ force } = {}) => {
        if (force) {
          forceRefreshCalls += 1
          dominanceChaos = 2400
        }
        return makeCatalog()
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      search: async () => {
        searchCalls += 1
        return { id: 'q-empty', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {}
  })

  // 1. 单行点击国服通货（统御宝珠）核价：走价格库刷新而不发 trade/search，绝不覆盖成无挂单
  const domRes = await service.checkMarketPrices({
    itemKeys: ['exact:orb-of-dominance'],
    force: true,
    chaosPerDivine: 297
  })
  assert.equal(forceRefreshCalls, 1, '单行通货核价必须触发价格库刷新')
  assert.equal(searchCalls, 0, '单行通货核价在价格库有价时不得请求普通网页市集')
  assert.equal(domRes.prices['exact:orb-of-dominance']?.source, 'catalog')
  assert.equal(domRes.prices['exact:orb-of-dominance']?.chaosValue, 2400)
  assert.equal(domRes.prices['exact:orb-of-dominance']?.refreshedFromCatalog, true)
  assert.equal(domRes.noListings['exact:orb-of-dominance'], undefined)

  // 2. 已有 crowdsourced 有效价的物品（茁育助长）在强制核价查空时：不得写入 noListings 或污染本地无挂单缓存
  const progEmptyRes = await service.checkMarketPrices({
    itemKeys: ['unique:progenesis'],
    force: true,
    chaosPerDivine: 297
  })
  assert.equal(searchCalls, 1)
  assert.equal(progEmptyRes.noListings['unique:progenesis'], undefined, '已有有效价时严禁下发 noListings 覆盖')
  assert.equal(progEmptyRes.errors['unique:progenesis']?.details?.preservedExistingPrice, true)
  assert.equal(service._getFreshNoListingEntry('S31赛季', 'unique:progenesis'), null)

  // 3. ingestExternalEmptyResult 收到已有价格库/众包价物品的外部空单时必须静默忽略且不广播
  const pushed = []
  service.onPricesUpdated((ev) => pushed.push(ev))
  const ingestedDom = await service.ingestExternalEmptyResult({ league: 'S31赛季', itemKey: 'exact:orb-of-dominance' })
  const ingestedProg = await service.ingestExternalEmptyResult({ league: 'S31赛季', itemKey: 'unique:progenesis' })
  assert.equal(ingestedDom, false)
  assert.equal(ingestedProg, false)
  assert.equal(pushed.length, 0)

  // 4. 前端 BossProfitPanel.vue 契约校验：统一 applyNoListingEntry 守卫 + 对齐 Toast 格式化 + 悬停区间 tooltip
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /function applyNoListingEntry\(/)
  assert.match(panelSrc, /if \(isPricedBossQuoteEntry\(priceMap\[key\]\)\) return false/)
  assert.match(panelSrc, /function formatToastPrice\(/)
  assert.match(panelSrc, /function priceSourceTooltip\(/)
})

test('天生腐化未鉴定盲盒与 3.30 Boss 掉落目录校验：8 项天生腐化盲盒传 corrupted=true，移除旧强辅并接入 3.30 卓越辅助', () => {
  const itemsByKey = new Map(collectCatalogPricingItems(BOSS_PROFIT_CATALOG).map((item) => [item.itemKey, item]))

  // 1. Boss 目录中的 4 项天生腐化盲盒 + 1 项天生腐化传奇均输出 corrupted: 'true'
  for (const key of ['unid:impossible-escape', 'unid:forbidden-flesh', 'unid:forbidden-flame', 'unid:skin-of-the-lords']) {
    const item = itemsByKey.get(key)
    assert.ok(item, `目录应包含 ${key}`)
    const qCn = buildBossItemTradeQuery(item, { serverId: 'cn' }).query
    const qIntl = buildBossItemTradeQuery(item, { serverId: 'international' }).query
    assert.equal(qCn.filters.misc_filters.filters.identified.option, 'false', `${key} 必须限定未鉴定`)
    assert.equal(qCn.filters.misc_filters.filters.corrupted.option, 'true', `${key} 国服必须限定已腐化`)
    assert.equal(qIntl.filters.misc_filters.filters.corrupted.option, 'true', `${key} 国际服必须限定已腐化`)
  }
  const utmostQ = buildBossItemTradeQuery(itemsByKey.get('unique:the-utmost'), { serverId: 'cn' }).query
  assert.equal(utmostQ.filters.misc_filters.filters.corrupted.option, 'true', '临峰天生已腐化，必须限定 corrupted=true')

  // 2. 天生未腐化盲盒保持 corrupted: 'false'
  for (const key of ['unid:sublime-vision', 'unid:watchers-eye-ilvl85', 'unid:watchers-eye-ilvl86', 'unid:bound-by-destiny', 'unid:the-light-of-meaning', 'unid:forbidden-shako', 'unid:reclaimed-malevolence']) {
    const item = itemsByKey.get(key)
    assert.ok(item, `目录应包含 ${key}`)
    const q = buildBossItemTradeQuery(item, { serverId: 'cn' }).query
    assert.equal(q.filters.misc_filters.filters.identified.option, 'false')
    assert.equal(q.filters.misc_filters.filters.corrupted.option, 'false', `${key} 为未腐化掉落，应保持 corrupted=false`)
  }

  // 3. 确认 8 项天生腐化盲盒兜底集合完整
  assert.equal(INHERENTLY_CORRUPTED_UNID_KEYS.size, 8)
  assert.ok(INHERENTLY_CORRUPTED_UNIQUE_KEYS.has('unique:the-utmost'))

  // 4. 3.30 掉落目录：终极贤主 / 终极希鲁斯移除已下线旧强辅，新增 3.30 卓越辅助宝石
  const uberMaven = findBossVariantById('maven:uber')
  const uberMavenKeys = new Set(uberMaven.drops.map((d) => d.itemKey))
  assert.equal(uberMavenKeys.has('gem1:awakened-multistrike-support'), false)
  assert.equal(uberMavenKeys.has('gem1:awakened-spell-echo-support'), false)
  assert.equal(uberMavenKeys.has('gem1:awakened-gmp-support'), false)
  assert.equal(uberMavenKeys.has('gem1:awakened-empower-support'), true)
  assert.equal(uberMavenKeys.has('gem1:awakened-enlighten-support'), true)
  assert.equal(uberMavenKeys.has('gem1:awakened-enhance-support'), true)
  assert.equal(uberMavenKeys.has('gem1:eclipse-support'), true)

  const normalSirus = findBossVariantById('sirus:normal')
  const uberSirus = findBossVariantById('sirus:uber')
  assert.equal(uberSirus.drops.some((d) => d.itemKey === 'gem1:awakened-multistrike-support'), false)
  assert.equal(uberSirus.drops.some((d) => d.itemKey === 'gem1:awakened-spell-echo-support'), false)
  assert.equal(normalSirus.drops.some((d) => d.itemKey === 'gem1:annihilation-support'), true)
  assert.equal(uberSirus.drops.some((d) => d.itemKey === 'gem1:annihilation-support'), true)

  const uberAtziri = findBossVariantById('atziri:uber')
  assert.equal(uberAtziri.drops.some((d) => d.itemKey === 'gem1:greater-spell-echo-support'), true)
})
