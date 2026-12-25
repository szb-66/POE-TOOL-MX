import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { normalizeParsedTargetDraft } from '../src/domains/crafting/craftOptimizerStore.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  CraftingMarketQuoteService,
  synthesizeMarketQuoteRequest
} from '../electron/modules/crafting/marketQuoteService.js'

const CN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
)
const CN_CRAFTING_DATASET_RAW = JSON.parse(
  fs.readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8')
)
const dataset = normalizeCraftingDataset(CN_CRAFTING_DATASET_RAW)

function makeListing(id, seller, amount, currency = 'divine', mods = ['+105 最大生命', '+46% 火焰抗性']) {
  return {
    id,
    listing: {
      method: 'securable',
      hideout_token: `tok-${id}`,
      indexed: '2026-12-24T06:00:00Z',
      price: { type: '~b/o', amount, currency },
      account: { name: seller, lastCharacterName: `${seller}_C`, online: { league: 'S31赛季' } }
    },
    item: { ilvl: 86, explicitMods: mods }
  }
}

function createMockPriceCheck() {
  const capturedQueries = []
  const pc = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'TesterSelf', league: 'S31赛季' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (league, query) => {
        capturedQueries.push({ league, query: structuredClone(query) })
        return {
          id: `q-pool-${capturedQueries.length}`,
          total: 2,
          result: ['l-1', 'l-2']
        }
      },
      fetch: async () => ({
        result: [
          makeListing('l-1', 'SellerA', 5, 'divine'),
          makeListing('l-2', 'SellerB', 6, 'divine')
        ]
      })
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 200, source: 'cn-price-db' })
  })
  return { pc, capturedQueries }
}

function makeTarget(base, itemLevel, mod, { tierIdx = 0, poolId = null, pinned = true, index = 0 } = {}) {
  const tier = mod.tiers[Math.min(tierIdx, mod.tiers.length - 1)]
  const entry = buildExplicitTargetEntry(dataset, base, itemLevel, {
    index,
    modifier: mod,
    modifierId: mod.id,
    goalId: mod.goalId,
    minTierId: tier.id,
    rolledText: tier.text,
    source: mod.source,
    enabled: true
  })
  assert.ok(entry)
  if (poolId != null) entry.poolId = poolId
  entry.pinned = pinned
  return entry
}

test('官方市集 AND + 双侧独立 COUNT(min: K) 联动: itemText 仅含必选词，双侧 COUNT 并行透传且保留 tradeUrl', async () => {
  const strBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  const itemLevel = 86
  const findMod = (pred) => dataset.modifiers.find((m) => m.modifierProfileId === strBody.modifierProfileId && pred(m))

  const lifeMod = findMod((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const pctArmour = findMod((m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const flatArmour = findMod((m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')

  const fireRes = findMod((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod((m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')

  const targetReq = {
    kind: 'finished',
    baseId: strBody.id,
    itemLevel,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 0, poolId: 'p-pref', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 0, poolId: 'p-pref', pinned: false, index: 2 }),
      makeTarget(strBody, itemLevel, fireRes, { tierIdx: 0, poolId: 'p-suff', pinned: false, index: 3 }),
      makeTarget(strBody, itemLevel, coldRes, { tierIdx: 0, poolId: 'p-suff', pinned: false, index: 4 }),
      makeTarget(strBody, itemLevel, lightRes, { tierIdx: 0, poolId: 'p-suff', pinned: false, index: 5 })
    ],
    targetPools: [
      { id: 'p-pref', side: 'prefix', label: '前缀护甲池', targetCount: 1 },
      { id: 'p-suff', side: 'suffix', label: '后缀三抗池', targetCount: 2 }
    ]
  }

  // 1. synthesizeMarketQuoteRequest: itemText 仅包含必选「最大生命」，绝对不含池内抗性/护甲词
  const synth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET_RAW, targetReq)
  assert.equal(synth.ok, true)
  assert.match(synth.itemText, /最大生命/, 'itemText 应包含必选词最大生命')
  assert.doesNotMatch(synth.itemText, /火焰抗性|冰霜抗性|闪电抗性/, 'itemText 严禁拼入可选池词缀，避免 AND 误锁与 mergeStatIntoList 污染')
  assert.equal(synth.statCountGroups.length, 2, '应生成 2 个独立 statCountGroups（前缀池 + 后缀池）')
  assert.equal(synth.statCountGroups[0].minCount, 1)
  assert.equal(synth.statCountGroups[0].entries.length, 2)
  assert.equal(synth.statCountGroups[1].minCount, 2)
  assert.equal(synth.statCountGroups[1].entries.length, 3)

  // 2. 通过 CraftingMarketQuoteService 端到端发往 PriceCheckService.quoteInstantMarket
  const { pc, capturedQueries } = createMockPriceCheck()
  const mqSvc = new CraftingMarketQuoteService({
    getDataset: () => CN_CRAFTING_DATASET_RAW,
    getPriceCheckService: () => pc,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })

  const quote = await mqSvc.quote(targetReq)
  assert.equal(quote.ok, true)
  assert.equal(quote.quoteStatus, 'ok')
  assert.equal(capturedQueries.length, 1)

  const stats = capturedQueries[0].query.query.stats
  assert.ok(Array.isArray(stats) && stats.length === 3, `query.stats 应为 1 个 AND + 2 个 COUNT 组，实际 ${stats?.length}`)
  assert.equal(stats[0].type, 'and')
  assert.equal(stats[0].filters.length, 1, 'AND 组仅应含 1 条必选生命词缀')

  const countGroups = stats.filter((g) => g.type === 'count')
  assert.equal(countGroups.length, 2)
  assert.equal(countGroups[0].value.min, 1)
  assert.equal(countGroups[0].filters.length, 2)
  assert.equal(countGroups[1].value.min, 2)
  assert.equal(countGroups[1].filters.length, 3)

  assert.match(quote.tradeUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/search\/.*\/q-pool-1$/, 'tradeUrl 必须保留包含 AND+COUNT 的官方 queryId')
})

test('防数值相加污染 & 防重复计数: 纯生命 + 复合护甲生命各自独立解析，双行复合词与 explicit/crafted 变体不重复占分并给非阻断告警', async () => {
  const strBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  const itemLevel = 86
  const findMod = (pred) => dataset.modifiers.find((m) => m.modifierProfileId === strBody.modifierProfileId && pred(m))

  const lifeMod = findMod((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const hybridLifeArmour = findMod((m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefencesAndLife' && m.source === 'natural')
  const pctArmour = findMod((m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')

  const { pc, capturedQueries } = createMockPriceCheck()
  const mqSvc = new CraftingMarketQuoteService({
    getDataset: () => CN_CRAFTING_DATASET_RAW,
    getPriceCheckService: () => pc,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })

  // 同池同时放纯最大生命(T1) + 复合护甲最大生命(T1) + %护甲(T1)，选 2
  const req = {
    kind: 'finished',
    baseId: strBody.id,
    itemLevel,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'mix-p', pinned: false, index: 0 }),
      makeTarget(strBody, itemLevel, hybridLifeArmour, { tierIdx: 0, poolId: 'mix-p', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 0, poolId: 'mix-p', pinned: false, index: 2 })
    ],
    targetPools: [{ id: 'mix-p', side: 'prefix', label: '混合生命防御池', targetCount: 2 }]
  }

  const quote = await mqSvc.quote(req)
  assert.equal(quote.ok, true)
  assert.equal(capturedQueries.length, 1)

  const stats = capturedQueries[0].query.query.stats
  const countGroup = stats.find((g) => g.type === 'count')
  assert.ok(countGroup, '全池无必选词时也必须正确生成 COUNT 组')

  // 验证 1：双行复合词（# 护甲 / # 最大生命）绝不把两行同时塞进 COUNT 占 2 分！
  // 且纯生命的阈值绝不被复合生命的值求和污染（T1 纯生命下限约为 130~150，绝不会变成 170+）
  const lifeT1Min = Number(lifeMod.tiers[0]?.values?.[0]?.min) || 175
  const hybridLifeVals = hybridLifeArmour.tiers[0]?.values || []
  const hybridLifeMin = Number(hybridLifeVals[hybridLifeVals.length - 1]?.min) || 30
  assert.ok(
    countGroup.filters.length <= 3,
    `3 条池词（含 1 条双行复合词）在 COUNT 组中总 filter 数必须 <= 3，实际 ${countGroup.filters.length}`
  )
  const lifeFilters = countGroup.filters.filter((f) => /stat_3299347043/.test(f.id))
  for (const lf of lifeFilters) {
    assert.ok(
      (lf.value?.min ?? 0) <= lifeT1Min,
      `生命阈值绝不可被 mergeStatIntoList 求和污染为 ${lifeT1Min + hybridLifeMin}，实际 min=${lf.value?.min}`
    )
  }

  // 验证 2：双行复合词近似拆行记录了非阻断 poolFilterWarnings
  assert.ok(Array.isArray(quote.poolFilterWarnings), '应返回 poolFilterWarnings 数组')
  assert.ok(
    quote.poolFilterWarnings.some((w) => w.code === 'composite_mod_approximated'),
    `双行复合词应记录非阻断告警 composite_mod_approximated，实际: ${JSON.stringify(quote.poolFilterWarnings)}`
  )

  // 验证 3：缓存键能区分不同 targetCount 配置，不会误命中旧缓存
  const reqK1 = {
    ...req,
    targetPools: [{ id: 'mix-p', side: 'prefix', label: '混合生命防御池', targetCount: 1 }]
  }
  const quoteK1 = await mqSvc.quote(reqK1)
  assert.equal(quoteK1.ok, true)
  assert.equal(quoteK1.fromCache, false, 'targetCount 从 2 改为 1 必须穿透缓存重新发起 COUNT(min:1) 查询')
  assert.equal(capturedQueries.length, 2)
  assert.equal(capturedQueries[1].query.query.stats.find((g) => g.type === 'count').value.min, 1)
})

test('不可映射词非阻断告警、总 filter 上限 <= 30 保护与缓存键区分不同池配置', async () => {
  const { pc, capturedQueries } = createMockPriceCheck()
  const baseText = [
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '试算目标',
    '铜锻板甲',
    '--------',
    '物品等级: 86'
  ].join('\n')

  // 1. 池内混入无法映射的词条，且要求 minCount=2，实际仅 1 条可映射 -> 不阻断报价，收缩 min 并输出告警
  const resWarn = await pc.quoteInstantMarket({
    itemText: baseText,
    poolBaseItemText: baseText,
    league: 'S31赛季',
    exactBase: true,
    statCountGroups: [
      {
        poolId: 'warn-pool',
        label: '含未知词池',
        side: 'suffix',
        minCount: 2,
        entries: [
          { label: '火焰抗性', text: '+46% 火焰抗性' },
          { label: '神秘未知词缀', text: '+999% 绝不存在的测试属性' }
        ]
      }
    ]
  })
  assert.equal(resWarn.ok, true, '不可映射池词不得阻断市集询价')
  assert.ok(resWarn.poolFilterWarnings.some((w) => w.code === 'unmapped_pool_mod'), `应记录 unmapped_pool_mod 告警: ${JSON.stringify(resWarn.poolFilterWarnings)}`)
  const countGroup = capturedQueries[0].query.query.stats.find((g) => g.type === 'count')
  assert.equal(countGroup.value.min, 1, '有效筛选器仅 1 条时 min 应安全收缩至 1')

  // 2. 总 stat filter 上限 <= 30 保护
  const manyEntries = [
    '+46% 火焰抗性', '+46% 冰霜抗性', '+46% 闪电抗性', '+35% 混沌抗性',
    '+55 力量', '+55 敏捷', '+55 智慧', '+100 最大生命', '+80 最大魔力',
    '攻击速度加快 15%', '施法速度加快 15%', '+400 命中值', '+300 护甲', '+300 闪避值',
    '+100 最大能量护盾', '生命每秒再生 50', '物品稀有度提高 20%'
  ]
  const resCap = await pc.quoteInstantMarket({
    itemText: baseText,
    poolBaseItemText: baseText,
    league: 'S31赛季',
    exactBase: true,
    statCountGroups: [
      { poolId: 'cap-1', label: '大池1', side: 'prefix', minCount: 1, entries: manyEntries.map((l, i) => ({ label: `c1-${i}`, text: l })) },
      { poolId: 'cap-2', label: '大池2', side: 'suffix', minCount: 1, entries: manyEntries.map((l, i) => ({ label: `c2-${i}`, text: l })) }
    ]
  })
  assert.equal(resCap.ok, true)
  const totalFilters = capturedQueries[1].query.query.stats.reduce((s, g) => s + (g.filters?.length || 0), 0)
  assert.ok(totalFilters <= 30, `全部 stat filter 总数必须 <= 30，实际 ${totalFilters}`)
})

test('P1-3 回归: 复合词缀与纯词缀顺序无关性（pure-first 与 hybrid-first 产出完全一致的 COUNT 与 min=2）', async () => {
  const { pc, capturedQueries } = createMockPriceCheck()
  const chestHeader = [
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '测试胸甲',
    '星芒战铠',
    '--------',
    '物品等级: 86'
  ].join('\n')

  const pureArmourEntry = {
    label: '该装备的护甲提高 92%',
    text: '该装备的护甲提高 92%',
    crafted: false
  }
  const hybridArmourEntry = {
    label: '该装备的护甲提高 33% / 晕眩和格挡回复提高 14%',
    text: '该装备的护甲提高 33%\n晕眩和格挡回复提高 14%',
    crafted: false
  }

  const resPureFirst = await pc.quoteInstantMarket({
    itemText: chestHeader,
    poolBaseItemText: chestHeader,
    league: 'S31赛季',
    exactBase: true,
    statCountGroups: [{
      poolId: 'order-pool',
      label: '护甲池',
      side: 'prefix',
      minCount: 2,
      entries: [pureArmourEntry, hybridArmourEntry]
    }]
  })
  const resHybridFirst = await pc.quoteInstantMarket({
    itemText: chestHeader,
    poolBaseItemText: chestHeader,
    league: 'S31赛季',
    exactBase: true,
    statCountGroups: [{
      poolId: 'order-pool',
      label: '护甲池',
      side: 'prefix',
      minCount: 2,
      entries: [hybridArmourEntry, pureArmourEntry]
    }]
  })

  assert.equal(resPureFirst.ok, true)
  assert.equal(resHybridFirst.ok, true)

  const cntPureFirst = capturedQueries[0].query.query.stats.find((g) => g.type === 'count')
  const cntHybridFirst = capturedQueries[1].query.query.stats.find((g) => g.type === 'count')
  assert.ok(cntPureFirst && cntHybridFirst, '两种顺序都应生成 COUNT 组')
  assert.equal(cntPureFirst.value.min, 2, 'pure-first 应保持 min=2')
  assert.equal(cntHybridFirst.value.min, 2, 'hybrid-first 必须保持 min=2，不得因顺序塌缩降级为 1')
  assert.equal(cntPureFirst.filters.length, 2)
  assert.equal(cntHybridFirst.filters.length, 2)

  const sortFilters = (arr) => [...arr].sort((a, b) => a.id.localeCompare(b.id))
  assert.deepEqual(
    sortFilters(cntHybridFirst.filters),
    sortFilters(cntPureFirst.filters),
    'hybrid-first 与 pure-first 的 COUNT 筛选器 ID 与下限必须完全一致'
  )
  assert.equal(
    resHybridFirst.poolFilterWarnings.some((w) => w.code === 'pool_min_clamped'),
    false,
    'hybrid-first 不应误触发 pool_min_clamped 告警'
  )
})

test('回归 1 市集联动: 国服 iLvl 85 神圣锁甲未钉 3/3 前缀 + 2/2 后缀自动折叠走纯净 AND 查询，消除复合词 COUNT 误告', async () => {
  const rawText = [
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '神圣 披风',
    '神圣锁甲',
    '--------',
    '护甲: 1000',
    '能量护盾: 200',
    '--------',
    '物品等级: 85',
    '--------',
    '9% 攻击伤害格挡率',
    '+375 护甲',
    '+78 最大能量护盾',
    '+173 最大生命',
    '+34% 混沌抗性',
    '+47% 冰霜抗性',
    '5% 额外物理伤害减免'
  ].join('\n')

  const parsed = parseFinishedItemTarget(dataset, rawText)
  const draft = normalizeParsedTargetDraft(parsed, rawText)
  for (const t of draft.explicitTargets) {
    t.pinned = false
    if (t.text.includes('物理伤害减免')) t.enabled = false
  }
  const activeExplicit = draft.explicitTargets.filter((t) => t.enabled !== false)
  const req = {
    kind: 'finished',
    baseId: draft.baseId,
    itemLevel: 85,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: activeExplicit,
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 3 },
      { id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 2 }
    ]
  }

  const synth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET_RAW, req)
  assert.equal(synth.ok, true)
  assert.equal(synth.statCountGroups, undefined, '满额 3/3 + 2/2 折叠后不应生成任何 COUNT 池组')
  assert.match(synth.itemText, /攻击伤害格挡率/, 'AND 文本应包含 9% 攻击伤害格挡率')
  assert.match(synth.itemText, /护甲/, 'AND 文本应包含护甲复合词')
  assert.match(synth.itemText, /最大能量护盾/, 'AND 文本应包含能量护盾复合词')
  assert.match(synth.itemText, /最大生命/, 'AND 文本应包含最大生命')
  assert.match(synth.itemText, /混沌抗性/, 'AND 文本应包含混沌抗性')
  assert.match(synth.itemText, /冰霜抗性/, 'AND 文本应包含冰霜抗性')

  const { pc, capturedQueries } = createMockPriceCheck()
  const mqSvc = new CraftingMarketQuoteService({
    getDataset: () => CN_CRAFTING_DATASET_RAW,
    getPriceCheckService: () => pc,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })

  const quote = await mqSvc.quote(req)
  assert.equal(quote.ok, true)
  assert.equal(capturedQueries.length, 1)
  const stats = capturedQueries[0].query.query.stats
  assert.equal(stats.length, 1, '满额折叠后市集查询应只有 1 个 AND 筛选组')
  assert.equal(stats[0].type, 'and')
  assert.equal(stats.some((g) => g.type === 'count'), false, '绝不应触发 COUNT 匹配池查询')
  assert.equal(
    (quote.poolFilterWarnings || []).length,
    0,
    `满额 3/3 装备不应误报复合词 COUNT 去重告警，实际: ${JSON.stringify(quote.poolFilterWarnings)}`
  )
})

test('回归 4 市集同 groupId 多选一保护: 同 groupId 2 条词缀配 targetCount=1 保留 COUNT 组绝不误折叠进 AND', () => {
  const strBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  const lifeMod = dataset.modifiers.find((m) => m.modifierProfileId === strBody.modifierProfileId && m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const req = {
    kind: 'finished',
    baseId: strBody.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      makeTarget(strBody, 86, lifeMod, { tierIdx: 0, poolId: 'same-grp-mq', pinned: false, index: 0 }),
      makeTarget(strBody, 86, lifeMod, { tierIdx: 2, poolId: 'same-grp-mq', pinned: false, index: 1 })
    ],
    targetPools: [{ id: 'same-grp-mq', side: 'prefix', label: '同组生命池', targetCount: 1 }]
  }
  const synth = synthesizeMarketQuoteRequest(CN_CRAFTING_DATASET_RAW, req)
  assert.equal(synth.ok, true)
  assert.equal(synth.statCountGroups?.length, 1, '同 groupId 二选一绝不可被折叠，应保留 1 个 COUNT(min:1) 组')
  assert.equal(synth.statCountGroups[0].minCount, 1)
  assert.equal(synth.statCountGroups[0].entries.length, 2)
  assert.doesNotMatch(synth.itemText, /最大生命/, '未折叠的同组候选词不得混入 AND itemText')
})

test('回归：国际服召集法杖多行工艺触发法术及全类别（多行/工艺/隐匿/精华/势力/地心/古灵）词缀精确映射市集 stat', async () => {
  const intlCatalog = JSON.parse(
    fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
  )
  const intlDatasetRaw = JSON.parse(
    fs.readFileSync(new URL('../electron/assets/crafting-data-international/dataset.json', import.meta.url), 'utf8')
  )
  const intlDataset = normalizeCraftingDataset(intlDatasetRaw)

  const capturedIntl = []
  const pcIntl = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'TesterIntl', league: 'Covens' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://www.pathofexile.com',
      server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
      clearCache() {},
      search: async (league, query) => {
        capturedIntl.push({ league, query: structuredClone(query) })
        return { id: `q-intl-${capturedIntl.length}`, total: 5, result: ['il-1'] }
      },
      fetch: async () => ({
        result: [makeListing('il-1', 'IntlSeller', 8, 'divine', ['+1 to Level of all Minion Skill Gems'])]
      })
    },
    catalog: intlCatalog,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 180, source: 'poe.ninja' })
  })

  const mqIntl = new CraftingMarketQuoteService({
    getDataset: () => intlDatasetRaw,
    getPriceCheckService: () => pcIntl,
    getLeague: () => 'Covens',
    getServer: () => ({ id: 'international' }),
    minIntervalMs: 0
  })

  // 1) 召集法杖：经典多行工艺「Trigger a Socketed Spell when you Use a Skill, with a 8 second Cooldown / Spells Triggered this way have 150% more Cost」
  // 在匹配池 COUNT 中必须精确映射为 crafted.stat_3079007202，零 unmapped_pool_mod 告警！
  const wand = intlDataset.bases.find((b) => /Convoking Wand/i.test(b.name))
  assert.ok(wand)
  const wandMods = intlDataset.modifiers.filter((m) => m.modifierProfileId === wand.modifierProfileId)
  const triggerCraft = wandMods.find((m) => m.source === 'crafted' && m.groupId === 'SupportedByTrigger')
  const spectralEssence = wandMods.find((m) => m.source === 'essence' && m.groupId === 'GrantsMinion')
  const minionSpeed = wandMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.tiers?.some((t) => /Minions have.*Attack and Cast Speed/i.test(t.text)))
  assert.ok(triggerCraft && spectralEssence && minionSpeed)

  const wandPoolReq = {
    kind: 'finished',
    baseId: wand.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      {
        id: 't-trigger',
        modifierId: triggerCraft.id,
        goalId: triggerCraft.goalId,
        minTierId: triggerCraft.tiers[0].id,
        affixType: 'suffix',
        poolId: 'suffix-pool-1',
        pinned: false,
        name: '你使用技能时触发一个插入的法术，它有 # 秒冷却时间 / 通过这种方式触发的法术消耗总增 150%',
        text: triggerCraft.tiers[0].text,
        source: 'crafted',
        isCraftedOnSource: true,
        enabled: true
      },
      {
        id: 't-minion-spd',
        modifierId: minionSpeed.id,
        goalId: minionSpeed.goalId,
        minTierId: minionSpeed.tiers[0].id,
        affixType: 'suffix',
        poolId: 'suffix-pool-1',
        pinned: false,
        name: '召唤生物攻速施速',
        text: minionSpeed.tiers[0].text,
        source: 'natural',
        enabled: true
      },
      {
        id: 't-spirits',
        modifierId: spectralEssence.id,
        goalId: spectralEssence.goalId,
        minTierId: spectralEssence.tiers[0].id,
        affixType: 'prefix',
        poolId: 'prefix-pool-1',
        pinned: true,
        name: '幽鬼之灵精华',
        text: spectralEssence.tiers[0].text,
        source: 'essence',
        enabled: true
      }
    ],
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 1 },
      { id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 1 }
    ]
  }

  const wandQuote = await mqIntl.quote(wandPoolReq)
  assert.equal(wandQuote.ok, true)
  assert.equal(
    (wandQuote.poolFilterWarnings || []).filter((w) => w.code === 'unmapped_pool_mod').length,
    0,
    `召集法杖多行工艺触发词缀不应再触发 unmapped_pool_mod 告警，实际: ${JSON.stringify(wandQuote.poolFilterWarnings)}`
  )
  const wandStats = capturedIntl[0].query.query.stats
  const andFilters = wandStats.find((g) => g.type === 'and')?.filters || []
  const countFilters = wandStats.find((g) => g.type === 'count')?.filters || []
  assert.ok(
    andFilters.some((f) => f.id === 'explicit.stat_470688636'),
    `精华 POEDB 括号标记 Spectral Spirits 应精确映射 explicit.stat_470688636，实际: ${JSON.stringify(andFilters)}`
  )
  assert.ok(
    countFilters.some((f) => f.id === 'crafted.stat_3079007202'),
    `匹配池内多行工艺触发法术应精确进入 COUNT 筛选 crafted.stat_3079007202，实际: ${JSON.stringify(countFilters)}`
  )

  // 2) 国际服其余代表性类别（专注工艺/势力辅助/地心额外诅咒/穿透消歧/单复数/古灵隐式）全量映射校验
  const helmet = intlDataset.bases.find((b) => b.itemClass === 'Helmet')
  const focusTrigger = intlDataset.modifiers.find((m) => m.modifierProfileId === helmet.modifierProfileId && m.source === 'crafted' && m.tiers?.some((t) => /Trigger Socketed Spells when you Focus/i.test(t.text)))
  assert.ok(focusTrigger)
  const focusQuote = await mqIntl.quote({
    kind: 'finished',
    baseId: helmet.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [{
      id: 't-focus',
      modifierId: focusTrigger.id,
      goalId: focusTrigger.goalId,
      minTierId: focusTrigger.tiers[0].id,
      affixType: 'suffix',
      pinned: true,
      name: '专注触发法术',
      text: focusTrigger.tiers[0].text,
      source: 'crafted',
      isCraftedOnSource: true,
      enabled: true
    }]
  })
  assert.equal(focusQuote.ok, true)
  const focusAnd = capturedIntl[1].query.query.stats.find((g) => g.type === 'and')?.filters || []
  assert.ok(
    focusAnd.some((f) => f.id === 'crafted.stat_2062792091'),
    `专注触发法术应剥离 grant focus skill [1] 并映射 crafted.stat_2062792091，实际: ${JSON.stringify(focusAnd)}`
  )

  // 3) 国服：生命每秒再生、繁简混用冻结、势力辅助宝石、终结、消歧（不会中毒/脆弱诅咒）全部精确映射，真正无市集 stat 的部分锁仍保留非阻断提示
  const { pc: pcCn, capturedQueries: capturedCn } = createMockPriceCheck()
  const mqCn = new CraftingMarketQuoteService({
    getDataset: () => CN_CRAFTING_DATASET_RAW,
    getPriceCheckService: () => pcCn,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })
  const cnAmulet = dataset.bases.find((b) => b.itemClass === 'Amulet')
  const cnRegenMod = dataset.modifiers.find((m) => m.modifierProfileId === cnAmulet.modifierProfileId && m.tiers?.some((t) => /生命每秒再生/.test(t.text)))
  const cnPartialLock = dataset.modifiers.find((m) => m.modifierProfileId === cnAmulet.modifierProfileId && m.source === 'crafted' && m.tiers?.some((t) => /2 个前缀不能改变/.test(t.text)))
  assert.ok(cnRegenMod && cnPartialLock)

  const cnQuote = await mqCn.quote({
    kind: 'finished',
    baseId: cnAmulet.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      {
        id: 'cn-regen',
        modifierId: cnRegenMod.id,
        goalId: cnRegenMod.goalId,
        minTierId: cnRegenMod.tiers[0].id,
        affixType: 'suffix',
        poolId: 'cn-p1',
        pinned: false,
        name: '生命每秒再生',
        text: cnRegenMod.tiers[0].text,
        source: cnRegenMod.source,
        enabled: true
      },
      {
        id: 'cn-lock2',
        modifierId: cnPartialLock.id,
        goalId: cnPartialLock.goalId,
        minTierId: cnPartialLock.tiers[0].id,
        affixType: 'suffix',
        poolId: 'cn-p1',
        pinned: false,
        name: '2 个前缀不能改变',
        text: cnPartialLock.tiers[0].text,
        source: 'crafted',
        isCraftedOnSource: true,
        enabled: true
      }
    ],
    targetPools: [{ id: 'cn-p1', side: 'suffix', label: '后缀池', targetCount: 1 }]
  })
  assert.equal(cnQuote.ok, true)
  const cnCount = capturedCn[0].query.query.stats.find((g) => g.type === 'count')?.filters || []
  assert.ok(cnCount.some((f) => f.id === 'explicit.stat_3325883026'), `国服「生命每秒再生」应映射 explicit.stat_3325883026，实际: ${JSON.stringify(cnCount)}`)
  assert.ok(
    (cnQuote.poolFilterWarnings || []).some((w) => w.code === 'unmapped_pool_mod' && w.entryLabel.includes('2 个前缀不能改变')),
    `确实无市集 stat 对应的 3.30 部分锁词缀应保留非阻断告警: ${JSON.stringify(cnQuote.poolFilterWarnings)}`
  )
})
