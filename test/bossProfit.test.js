import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'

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
  formatDurationCompact,
  overrideEntryKey,
  parseDurationToSeconds,
  parsePriceInputToChaos
} from '../shared/bossProfitCalculator.js'
import {
  BOSS_PROFIT_TRADE_CACHE_TTL_MS,
  BossProfitService,
  buildBossItemTradeQuery,
  matchCatalogPriceForItem
} from '../electron/modules/bossProfit/service.js'
import { buildPriceCatalog } from '../electron/modules/stashValuation/priceProvider.js'
import { buildCnPriceCatalogFromSnapshot } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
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

  // 专项校验 5 张 T17 梦魇地图：双服 Trade 查询统一为 3.30 底材 + map_tier=17，且 L1 价格库可命中梦魇地图
  const itemsByKey = new Map(collectCatalogPricingItems().map((i) => [i.itemKey, i]))
  const intlNightmareCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 200,
    stashEntries: [
      { kind: 'map', name: 'Nightmare Map', baseType: 'Nightmare Map', mapTier: 17, chaosValue: 135, listingCount: 99, corrupted: false }
    ]
  })
  const cnNightmareCatalog = buildCnPriceCatalogFromSnapshot({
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

  for (const key of ['map:ziggurat', 'map:abomination', 'map:citadel', 'map:sanctuary', 'map:fortress']) {
    const item = itemsByKey.get(key)
    assert.ok(item, `缺少 T17 条目 ${key}`)
    const cnQ = buildBossItemTradeQuery(item, { serverId: 'cn' }).query
    const intlQ = buildBossItemTradeQuery(item, { serverId: 'international' }).query
    assert.equal(cnQ.type, '梦魇地图', `${key} 国服 query.type 应为梦魇地图`)
    assert.equal(intlQ.type, 'Nightmare Map', `${key} 国际服 query.type 应为 Nightmare Map`)
    assert.deepEqual(cnQ.filters.map_filters.filters.map_tier, { min: 17, max: 17 })
    assert.deepEqual(intlQ.filters.map_filters.filters.map_tier, { min: 17, max: 17 })
    assert.equal(matchCatalogPriceForItem(item, intlNightmareCatalog, { serverId: 'international' })?.chaosValue, 135)
    assert.equal(matchCatalogPriceForItem(item, cnNightmareCatalog, { serverId: 'cn' })?.chaosValue, 180)
  }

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
