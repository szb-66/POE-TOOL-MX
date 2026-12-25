import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { electronApi } from '../src/api/electron.js'
import { useCraftingStore } from '../src/domains/crafting/craftingStore.js'
import {
  buildBaseCostOverridesChaos,
  computeMarketVsCraftVerdict,
  normalizeParsedTargetDraft,
  openOfficialTradeUrl,
  useCraftOptimizerStore
} from '../src/domains/crafting/craftOptimizerStore.js'
import { getCurrencyIcon } from '../src/domains/crafting/currencyIcons.js'
import {
  ELDRITCH_TIER_LABELS,
  cleanCraftDisplayText,
  derivePlanStepSummaryRows,
  priceSourceLabel,
  splitStageStepLines
} from '../src/domains/crafting/components/craftLabels.js'

function withStorage(t, initial = {}) {
  const values = new Map(Object.entries(initial))
  globalThis.localStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  }
  t.after(() => { delete globalThis.localStorage })
  return values
}

function withCraftingApi(t, overrides = {}) {
  const prevKeys = new Map()
  const hadOwn = new Map()
  for (const key of Object.keys(overrides)) {
    hadOwn.set(key, Object.prototype.hasOwnProperty.call(electronApi.crafting, key))
    prevKeys.set(key, electronApi.crafting[key])
  }
  Object.assign(electronApi.crafting, overrides)
  t.after(() => {
    for (const key of Object.keys(overrides)) {
      if (hadOwn.get(key)) electronApi.crafting[key] = prevKeys.get(key)
      else delete electronApi.crafting[key]
    }
  })
}

function sampleParsedDraft() {
  return {
    baseId: 'base:profane-wand',
    baseName: 'Profane Wand',
    displayBaseName: '亵渎法杖',
    itemClass: 'Wand',
    itemLevel: 86,
    rarity: 'rare',
    variant: {
      kind: 'normal',
      influences: [],
      fracturedTierId: null,
      implicits: []
    },
    explicitTargets: [
      {
        id: 't-all-spell',
        goalId: 'tier:all-spell-1',
        modifierId: 'mod:all-spell',
        minTierId: 'tier:all-spell-1',
        tierNumber: 1,
        tierName: 'T1',
        affixType: 'prefix',
        name: '+1 所有法术技能石',
        text: '所有法术主动技能石等级 +1',
        source: 'natural',
        isFracturedOnSource: false,
        isCraftedOnSource: false,
        enabled: true,
        availableTiers: [
          { tierId: 'tier:all-spell-1', tier: 1, tierName: 'T1', text: '所有法术主动技能石等级 +1', requiredLevel: 55, values: [{ min: 1, max: 1 }] }
        ]
      },
      {
        id: 't-spell-dmg',
        goalId: 'tier:spell-dmg-1',
        modifierId: 'mod:spell-dmg',
        minTierId: 'tier:spell-dmg-1',
        tierNumber: 1,
        tierName: 'T1',
        affixType: 'prefix',
        name: '法术伤害提高',
        text: '法术伤害提高 105%',
        source: 'natural',
        isFracturedOnSource: false,
        isCraftedOnSource: false,
        enabled: true,
        availableTiers: [
          { tierId: 'tier:spell-dmg-1', tier: 1, tierName: 'T1', text: '法术伤害提高 (100—109)%', requiredLevel: 84, values: [{ min: 100, max: 109 }] },
          { tierId: 'tier:spell-dmg-2', tier: 2, tierName: 'T2', text: '法术伤害提高 (90—99)%', requiredLevel: 78, values: [{ min: 90, max: 99 }] }
        ]
      },
      {
        id: 't-cast-speed',
        goalId: 'tier:cast-speed-1',
        modifierId: 'mod:cast-speed',
        minTierId: 'tier:cast-speed-1',
        tierNumber: 1,
        tierName: 'T1',
        affixType: 'suffix',
        name: '施法速度',
        text: '施法速度加快 25%',
        source: 'natural',
        isFracturedOnSource: false,
        isCraftedOnSource: false,
        enabled: true,
        availableTiers: [
          { tierId: 'tier:cast-speed-1', tier: 1, tierName: 'T1', text: '施法速度加快 (23—25)%', requiredLevel: 83, values: [{ min: 23, max: 25 }] },
          { tierId: 'tier:cast-speed-2', tier: 2, tierName: 'T2', text: '施法速度加快 (19—22)%', requiredLevel: 72, values: [{ min: 19, max: 22 }] }
        ]
      },
      {
        id: 't-junk-stun',
        goalId: 'tier:stun-4',
        modifierId: 'mod:stun-recovery',
        minTierId: 'tier:stun-4',
        tierNumber: 4,
        tierName: 'T4',
        affixType: 'suffix',
        name: '眩晕与格挡回复',
        text: '眩晕与格挡回复提高 13%',
        source: 'natural',
        isFracturedOnSource: false,
        isCraftedOnSource: false,
        enabled: true,
        availableTiers: [
          { tierId: 'tier:stun-4', tier: 4, tierName: 'T4', text: '眩晕与格挡回复提高 (12—14)%', requiredLevel: 18, values: [{ min: 12, max: 14 }] }
        ]
      }
    ],
    eldritchTargets: { exarch: null, eater: null },
    unmappedLines: []
  }
}

test('useCraftOptimizerStore 与手动工作台 useCraftingStore 状态完全隔离且互不污染', async (t) => {
  withStorage(t)
  const pinia = createPinia()
  setActivePinia(pinia)

  let planListener = null
  withCraftingApi(t, {
    createManualSessionV2: async () => ({
      sessionId: 'manual-session-1',
      baseId: 'base:spine-bow',
      itemLevel: 85,
      stateVersion: 1,
      base: { id: 'base:spine-bow', name: 'Spine Bow', displayName: '脊弓', itemClass: 'Bow' },
      state: { rarity: 'normal', prefixes: [], suffixes: [] }
    }),
    searchModifierCatalog: async () => ({ groups: [], sourceCoverage: {}, totalFamilies: 0 }),
    parseOptimizerTarget: async () => sampleParsedDraft(),
    startPlan: async () => ({ taskId: 'opt-task-1' }),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: (cb) => { planListener = cb; return () => { planListener = null } },
    quoteOptimizerMarket: async () => ({
      ok: true,
      quoteStatus: 'ok',
      statusMode: 'instant',
      exactBase: true,
      league: 'S31',
      matchedTotal: 12,
      referenceChaos: 3600,
      referenceDivine: 20,
      dcRate: 180,
      sampleCount: 5,
      listings: [{ id: 'l1', chaosValue: 3600, priceAmount: 20, priceCurrency: 'divine', accountName: 'exile1', summaryLines: ['+1 法术'] }],
      tradeUrl: 'https://poe.game.qq.com/trade/search/S31/abc'
    })
  })

  const manualStore = useCraftingStore()
  const optimizerStore = useCraftOptimizerStore()

  await manualStore.createSession({ baseId: 'base:spine-bow', itemLevel: 85, quality: 20, variant: { kind: 'normal' } })
  assert.equal(manualStore.sessionId, 'manual-session-1')
  assert.equal(optimizerStore.draft.baseId, '', '创建手动模拟会话不应改变规划面板状态')

  await optimizerStore.parseTargetFromText('稀 有 度: 稀有\n亵渎法杖', { autoRun: true })
  assert.equal(optimizerStore.draft.baseId, 'base:profane-wand')
  assert.equal(optimizerStore.activeTaskId, 'opt-task-1')

  planListener?.({
    type: 'complete',
    taskId: 'opt-task-1',
    result: {
      valid: true,
      phase: 'refined',
      mode: 'finished-item',
      dcRate: 180,
      plans: [{
        candidateId: 'plan-a',
        rank: 1,
        name: '破裂法伤底 + 改造富豪 + 1锁前隐匿',
        expectedChaos: 2160,
        expectedDivine: 12,
        p50Chaos: 1800,
        p90Chaos: 3900,
        baseCostChaos: 720,
        craftCostChaos: 1440,
        reliable: true,
        stages: [],
        shoppingList: [],
        breakEvenNotes: []
      }]
    }
  })

  assert.equal(optimizerStore.plans.length, 1)
  assert.equal(manualStore.sessionId, 'manual-session-1', '试算完成不应修改手动工作台当前会话')
  assert.equal(manualStore.session.baseId, 'base:spine-bow', '手动工作台底材与词缀保持零变更')

  optimizerStore.dispose()
})

test('修改词缀勾选或放宽最低 T 级立即取消旧任务并拦截延迟事件，重算同步更新做装与市集过滤条件', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  let planListener = null
  const cancelledTaskIds = []
  const startedPlanRequests = []
  const marketRequests = []
  let taskCounter = 0

  let resolveFirstMarket = null
  const firstMarketPromise = new Promise((resolve) => { resolveFirstMarket = resolve })

  withCraftingApi(t, {
    parseOptimizerTarget: async () => sampleParsedDraft(),
    startPlan: async (request) => {
      startedPlanRequests.push(request)
      taskCounter += 1
      return { taskId: `task-${taskCounter}` }
    },
    cancelPlan: async (taskId) => {
      cancelledTaskIds.push(taskId)
      return { success: true }
    },
    onPlanEvent: (cb) => { planListener = cb; return () => { planListener = null } },
    quoteOptimizerMarket: async (req) => {
      marketRequests.push(req)
      if (marketRequests.length === 1) {
        return await firstMarketPromise
      }
      return {
        ok: true,
        quoteStatus: 'ok',
        statusMode: 'instant',
        exactBase: req.exactBase,
        matchedTotal: 8,
        referenceChaos: 1800,
        referenceDivine: 10,
        dcRate: 180,
        sampleCount: 4,
        listings: [],
        tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/xyz'
      }
    }
  })

  const optimizerStore = useCraftOptimizerStore()
  optimizerStore.autoSyncEnabled = false

  await optimizerStore.parseTargetFromText('Rarity: Rare\nProfane Wand', { autoRun: false })
  const firstRun = optimizerStore.runOptimizationAndMarketQuote({ quoteMarket: true })
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(optimizerStore.activeTaskId, 'task-1')
  assert.equal(optimizerStore.planRunning, true)
  assert.equal(startedPlanRequests[0].explicitTargets.length, 4)

  // 玩家取消勾选第 4 条凑数眩晕回复词缀，并将法术伤害从 T1 放宽到 T2
  optimizerStore.toggleExplicitTarget('t-junk-stun', false, { autoSync: false })
  assert.deepEqual(cancelledTaskIds, ['task-1'], '修改词缀勾选必须立即取消正在运行的旧任务')
  assert.equal(optimizerStore.activeTaskId, '')
  assert.equal(optimizerStore.planRunning, false)

  optimizerStore.setExplicitTargetMinTier('t-spell-dmg', 'tier:spell-dmg-2', { autoSync: false })

  // 模拟旧任务 task-1 延迟送达结果，验证防串线丢弃
  planListener?.({
    type: 'complete',
    taskId: 'task-1',
    result: { valid: true, plans: [{ candidateId: 'stale-plan', expectedChaos: 99999 }] }
  })
  assert.equal(optimizerStore.planResult, null, '已取消旧任务的迟到事件必须被丢弃')

  // 启动第二次重算
  const secondRunPromise = optimizerStore.runOptimizationAndMarketQuote({ quoteMarket: true })

  // 此时第一次慢速市集请求才返回，也必须被防串线丢弃
  resolveFirstMarket({
    ok: true,
    quoteStatus: 'ok',
    statusMode: 'instant',
    exactBase: true,
    matchedTotal: 1,
    referenceChaos: 99999,
    referenceDivine: 555,
    dcRate: 180,
    listings: []
  })
  await firstRun
  await secondRunPromise

  assert.equal(startedPlanRequests.length, 2)
  assert.equal(marketRequests.length, 2)

  // 验证做装请求与市集查价请求的词缀列表与最低 T 级门槛 100% 同步
  const planTargets = startedPlanRequests[1].explicitTargets
  const marketTargets = marketRequests[1].explicitTargets
  assert.equal(planTargets.length, 3, '凑数词缀已从做装目标剔除')
  assert.equal(marketTargets.length, 3, '凑数词缀同步从市集查价条件剔除')
  assert.equal(planTargets.some((item) => item.id === 't-junk-stun'), false)
  assert.equal(planTargets.find((item) => item.id === 't-spell-dmg').minTierId, 'tier:spell-dmg-2')
  assert.equal(planTargets.find((item) => item.id === 't-spell-dmg').tierNumber, 2)
  assert.equal(marketTargets.find((item) => item.id === 't-spell-dmg').minTierId, 'tier:spell-dmg-2')
  assert.equal(optimizerStore.marketQuote.referenceChaos, 1800, '市集报价采用新请求结果，未被旧响应覆盖')

  optimizerStore.dispose()
})

test('严格同底材 0 挂单时支持一键放宽至同装备类别重查并可切回严格同底材', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  const seenExactFlags = []
  withCraftingApi(t, {
    parseOptimizerTarget: async () => sampleParsedDraft(),
    startPlan: async () => ({ taskId: 'task-exact-flow' }),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: () => () => {},
    quoteOptimizerMarket: async (req) => {
      seenExactFlags.push(req.exactBase)
      if (req.exactBase) {
        return {
          ok: true,
          quoteStatus: 'empty',
          statusMode: 'instant',
          exactBase: true,
          matchedTotal: 0,
          referenceChaos: null,
          referenceDivine: null,
          dcRate: 180,
          sampleCount: 0,
          listings: [],
          tradeUrl: 'https://poe.game.qq.com/trade/search/S31/exact0'
        }
      }
      return {
        ok: true,
        quoteStatus: 'ok',
        statusMode: 'instant',
        exactBase: false,
        matchedTotal: 6,
        referenceChaos: 2700,
        referenceDivine: 15,
        dcRate: 180,
        sampleCount: 5,
        listings: [{ id: 'l-class-1', chaosValue: 2700, priceAmount: 15, priceCurrency: 'divine', accountName: 'sellerA' }],
        tradeUrl: 'https://poe.game.qq.com/trade/search/S31/relaxed6'
      }
    }
  })

  const optimizerStore = useCraftOptimizerStore()
  await optimizerStore.parseTargetFromText('Rarity: Rare\nProfane Wand', { autoRun: true })

  assert.equal(optimizerStore.marketExactBase, true)
  assert.equal(optimizerStore.marketQuote.quoteStatus, 'empty')
  assert.equal(optimizerStore.marketQuote.matchedTotal, 0)

  await optimizerStore.relaxMarketToClass()
  assert.equal(optimizerStore.marketExactBase, false)
  assert.equal(optimizerStore.marketQuote.quoteStatus, 'ok')
  assert.equal(optimizerStore.marketQuote.exactBase, false)
  assert.equal(optimizerStore.marketQuote.referenceDivine, 15)

  await optimizerStore.restoreExactBaseMarket()
  assert.equal(optimizerStore.marketExactBase, true)
  assert.equal(optimizerStore.marketQuote.quoteStatus, 'empty')
  assert.deepEqual(seenExactFlags, [true, false, true])

  optimizerStore.dispose()
})

test('风险感知买 vs 做决策引擎正确识别自制稳赚、期望省但 P90 黑脸爆仓、直购更优及无挂单兜底', () => {
  // 1) 自制期望显著更省且 P90 可控
  const safeCraft = computeMarketVsCraftVerdict({
    marketQuote: { quoteStatus: 'ok', exactBase: true, referenceChaos: 3600, dcRate: 180 },
    topPlan: { expectedChaos: 1800, p50Chaos: 1440, p90Chaos: 3240 },
    dcRate: 180
  })
  assert.equal(safeCraft.kind, 'craft_recommended')
  assert.equal(safeCraft.tone, 'success')

  // 2) 期望自制更省，但黑脸 P90 远高于市集一口价 (> 1.5x)
  const riskyCraft = computeMarketVsCraftVerdict({
    marketQuote: { quoteStatus: 'ok', exactBase: true, referenceChaos: 2000, dcRate: 200 },
    topPlan: { expectedChaos: 1500, p50Chaos: 1100, p90Chaos: 4200 },
    dcRate: 200
  })
  assert.equal(riskyCraft.kind, 'craft_risky')
  assert.equal(riskyCraft.tone, 'warning')
  assert.match(riskyCraft.title, /黑脸 P90/)

  // 3) 市集一口价低于自制期望 -> 建议直接买成品
  const buyBetter = computeMarketVsCraftVerdict({
    marketQuote: { quoteStatus: 'ok', exactBase: true, referenceChaos: 1200, dcRate: 200 },
    topPlan: { expectedChaos: 1900, p50Chaos: 1600, p90Chaos: 3500 },
    dcRate: 200
  })
  assert.equal(buyBetter.kind, 'buy_recommended')
  assert.equal(buyBetter.tone, 'primary')

  // 4) 市集 0 在售 / 限流 / 未登录 -> 开启盈亏平衡临界价兜底展示
  for (const status of ['empty', 'auth_required', 'rate_limited']) {
    const fallback = computeMarketVsCraftVerdict({
      marketQuote: { quoteStatus: status, exactBase: true, referenceChaos: null, dcRate: 180 },
      topPlan: { expectedChaos: 2160, p50Chaos: 1800, p90Chaos: 3960 },
      dcRate: 180
    })
    assert.equal(fallback.showBreakEvenFallback, true, `${status} 状态应展示盈亏平衡兜底`)
  }
})

test('底材 C/D 双单位覆盖转换、3.30 秽生通货图标及外链打开辅助函数工作正常', async (t) => {
  const overrides = buildBaseCostOverridesChaos({
    baseCostInputs: {
      clean: { amount: 40, unit: 'C' },
      fractured: { amount: 6, unit: 'D', tierId: '__auto__' },
      influenced: { amount: 1.5, unit: 'D', influence: '__auto__' },
      donor: { amount: 2, unit: 'D', tierId: '__auto__' }
    },
    activeTargets: [{ minTierId: 'tier:spell-1', goalId: 'tier:spell-1' }],
    variant: { kind: 'influenced', influences: ['shaper'] },
    dcRate: 200
  })
  assert.equal(overrides.cleanBaseChaos, 40)
  assert.equal(overrides.fracturedBaseByTierId['tier:spell-1'], 1200)
  assert.equal(overrides.influencedBaseByInfluence.shaper, 300)
  assert.equal(overrides.donorBaseByTierId['tier:spell-1'], 400)

  // 校验 3.30 秽生通货拥有专属中文徽章图标
  assert.equal(getCurrencyIcon('currency:foulborn-augmentation').shortLabel, '秽生增幅')
  assert.equal(getCurrencyIcon('currency:foulborn-regal').shortLabel, '秽生富豪')
  assert.equal(getCurrencyIcon('currency:foulborn-exalted').shortLabel, '秽生崇高')

  // 校验 openOfficialTradeUrl 优先调用 electronApi.openExternal
  const openedUrls = []
  const prevOpenExternal = electronApi.openExternal
  electronApi.openExternal = async (url) => { openedUrls.push(url); return { opened: true, url } }
  t.after(() => {
    if (prevOpenExternal === undefined) delete electronApi.openExternal
    else electronApi.openExternal = prevOpenExternal
  })
  const ok = await openOfficialTradeUrl('https://www.pathofexile.com/trade/search/Covens/test123')
  assert.equal(ok, true)
  assert.deepEqual(openedUrls, ['https://www.pathofexile.com/trade/search/Covens/test123'])

  // 校验 priceSourceLabel 覆盖 solver 的 fixed / snapshot / override / cn-price-db / poe.ninja 标签
  assert.equal(priceSourceLabel('fixed'), '基准混沌')
  assert.equal(priceSourceLabel('snapshot'), '行情快照')
  assert.equal(priceSourceLabel('override'), '手动覆盖')
  assert.equal(priceSourceLabel('cn-price-db'), '浮士德行情')
  assert.equal(priceSourceLabel('poe.ninja'), 'poe.ninja')

  // 校验古灵 T5 阶数文案对齐 eldritchRules.js 的「精美」，且占位符清洗与分步拆解消除 # 与箭头长文本墙
  assert.equal(ELDRITCH_TIER_LABELS[5], '精美')
  assert.equal(
    cleanCraftDisplayText('市集直购破裂【T1 天选的 效果区域扩大 # 范围伤害提高 #】'),
    '市集直购破裂【T1 天选的 效果区域扩大 · 范围伤害提高】'
  )
  assert.equal(cleanCraftDisplayText('工艺【# 敏捷】'), '工艺【敏捷】')
  assert.equal(cleanCraftDisplayText('最优 #1 / 备选 #2'), '最优 #1 / 备选 #2')

  const derivedFromStages = derivePlanStepSummaryRows({
    name: 'A → B → C',
    stages: [
      { stageId: 's1', stageIndex: 1, title: '阶段 1：起手胚子获取', methodLabel: '直购破裂【效果区域扩大 # 范围伤害提高 #】', expectedChaos: 360, hitProbability: 1, expectedAttempts: 1 },
      { stageId: 's2', stageIndex: 2, title: '阶段 2：后缀推进', methodLabel: '花园【速度】重铸', expectedChaos: 900, hitProbability: 0.125, expectedAttempts: 8 }
    ]
  })
  assert.equal(derivedFromStages.length, 2)
  assert.equal(derivedFromStages[0].phaseLabel, '起手胚子获取')
  assert.equal(derivedFromStages[0].actionLabel, '直购破裂【效果区域扩大 · 范围伤害提高】')
  assert.equal(derivedFromStages[0].isDeterministic, true)
  assert.equal(derivedFromStages[1].isDeterministic, false)

  const derivedFallback = derivePlanStepSummaryRows({
    name: '市集直购破裂【T1 # 生命】 → 【轻视之尖啸精华】重铸 → 工艺【# 敏捷】',
    stages: []
  })
  assert.deepEqual(
    derivedFallback.map((s) => s.actionLabel),
    ['市集直购破裂【T1 生命】', '【轻视之尖啸精华】重铸', '工艺【敏捷】']
  )
})

test('对象结构的 unmappedLines、errors 及 unpriced 与 solver 输出完全对齐且绝不渲染 [object Object]', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  const normalized = normalizeParsedTargetDraft({
    ...sampleParsedDraft(),
    unmappedLines: [
      { text: '插槽中技能石受到 30 级 优雅 辅助', affixType: 'suffix', crafted: false, fractured: false, reason: 'special' },
      { rolledText: '无法识别的测试词缀' },
      '纯文本未映射词缀'
    ]
  })
  assert.deepEqual(normalized.unmappedLines, [
    '插槽中技能石受到 30 级 优雅 辅助',
    '无法识别的测试词缀',
    '纯文本未映射词缀'
  ])

  let planListener = null
  withCraftingApi(t, {
    parseOptimizerTarget: async () => normalized,
    startPlan: async () => ({ taskId: 'task-err-obj' }),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: (cb) => { planListener = cb; return () => { planListener = null } },
    quoteOptimizerMarket: async () => ({ ok: true, quoteStatus: 'empty', statusMode: 'instant', exactBase: true, listings: [] })
  })

  const optimizerStore = useCraftOptimizerStore()
  await optimizerStore.parseTargetFromText('Rarity: Rare\nProfane Wand', { autoRun: true })
  planListener?.({
    type: 'complete',
    taskId: 'task-err-obj',
    result: {
      valid: false,
      errors: [
        { code: 'NO_VALID_ROUTE', message: '缺少统御宝珠价格，无法评估尊崇升阶路线' },
        { code: 'UNREACHABLE_MOD', message: '目标物等不足以骰出 T1 法术伤害' }
      ],
      plans: []
    }
  })
  assert.equal(
    optimizerStore.planError,
    '缺少统御宝珠价格，无法评估尊崇升阶路线；目标物等不足以骰出 T1 法术伤害'
  )
  assert.doesNotMatch(optimizerStore.planError, /\[object Object\]/)

  // 同步返回 result 的错误格式化分支
  withCraftingApi(t, {
    startPlan: async () => ({
      result: {
        valid: false,
        errors: [{ code: 'SYNC_ERR', message: '同步校验未通过' }],
        plans: []
      }
    })
  })
  await optimizerStore.startPlanCalculation()
  assert.equal(optimizerStore.planError, '同步校验未通过')

  optimizerStore.dispose()
})

test('模板契约校验：PrimaryPageShell 独立双标签、纯只读路径卡绝无跳转手动工作台按钮且暗亮双主题就绪', () => {
  const plannerView = readFileSync(new URL('../src/domains/crafting/CraftPlannerView.vue', import.meta.url), 'utf8')
  const optimizerPanel = readFileSync(new URL('../src/domains/crafting/components/CraftOptimizerPanel.vue', import.meta.url), 'utf8')
  const compareCard = readFileSync(new URL('../src/domains/crafting/components/CraftMarketCompareCard.vue', import.meta.url), 'utf8')
  const pathCards = readFileSync(new URL('../src/domains/crafting/components/CraftOptimalPathCards.vue', import.meta.url), 'utf8')
  const priceDrawer = readFileSync(new URL('../src/domains/crafting/components/CraftPriceDrawer.vue', import.meta.url), 'utf8')

  // 1) CraftPlannerView 接入 PrimaryPageShell 原生顶部标签
  assert.match(plannerView, /<PrimaryPageShell[\s\S]*?v-model:active-tab="activePageMode"[\s\S]*?:tabs="PAGE_TABS"/)
  assert.match(plannerView, /name:\s*'simulator',\s*label:\s*'手动模拟'/)
  assert.match(plannerView, /name:\s*'optimizer',\s*label:\s*'最优路径试算'/)
  assert.match(plannerView, /v-if="optimizerActivated"\s+v-show="activePageMode === 'optimizer'"/, '打开手动模拟 Tab 时按需懒挂载规划面板，不触发行情与市集请求')

  // 2) 市集对比卡标题栏已移除「仅可立即购买（一口价）」与「严格同底材」标签，并将「同类底材」开关迁入官方市集面板
  assert.doesNotMatch(compareCard, /class="instant-badge"|仅可立即购买（一口价）/, '买成品 vs 自己做标题旁不得再显示「仅可立即购买（一口价）」标签')
  assert.doesNotMatch(compareCard, /class="scope-badge"/, '买成品 vs 自己做标题旁不得再显示「严格同底材」标签')
  assert.doesNotMatch(compareCard, /切换同装备类别/, '顶部操作栏不得残留旧版「切换同装备类别」按钮')
  assert.match(compareCard, /data-testid="market-class-scope-switch"[\s\S]*?同类底材/, '官方市集面板内应提供「同类底材」开关')
  assert.match(compareCard, /放宽至同装备类别重查/)
  assert.doesNotMatch(plannerView, /粘贴装备试算|耗材与底材行情/, '最优路径试算页顶栏右上角不应再显示重复按钮')
  assert.match(optimizerPanel, /data-testid="optimizer-context-meta"/, '左侧卡片头部应承接服务器/赛季/版本状态')
  assert.match(optimizerPanel, /data-testid="optimizer-preset-strip"/, '左侧卡片应提供目标设定预设入口')

  // 3) 严格校验四个新规划组件完全不引用 useCraftingStore，也绝无任何“跳转/导入到手动模拟工作台”按钮
  for (const [name, source] of [
    ['CraftOptimizerPanel.vue', optimizerPanel],
    ['CraftMarketCompareCard.vue', compareCard],
    ['CraftOptimalPathCards.vue', pathCards],
    ['CraftPriceDrawer.vue', priceDrawer]
  ]) {
    assert.doesNotMatch(source, /useCraftingStore/, `${name} 不得耦合手动模拟 Store`)
    assert.doesNotMatch(source, /createManualSession|importClipboardSession|applyManual/, `${name} 不得调用手动模拟变更接口`)
    assert.doesNotMatch(source, /导入到工作台|跳转工作台|发送到工作台|载入工作台|导入手动模拟|前往手动模拟/, `${name} 必须保持纯只读，严禁添加跳转手动工作台按钮`)
  }

  // 4) 校验路线卡采用分步列表展示、备选路线默认收起且支持按需展开，无裸 plan.name 文本墙
  assert.match(pathCards, /const alternativesExpanded = ref\(Boolean\(props\.defaultAlternativesExpanded\)\)/)
  assert.match(pathCards, /defaultAlternativesExpanded:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
  assert.match(pathCards, /route-steps-list/)
  assert.match(pathCards, /alternatives-vertical-list/)
  assert.doesNotMatch(pathCards, /\{\{\s*(?:plan|primaryPlan|altPlan|topPlan)\.name\s*\}\}/, '严禁直接输出箭头拼接的整段 plan.name 文本墙')
  assert.doesNotMatch(compareCard, /\{\{\s*topPlan\.name\s*\}\}/, '市集对比卡亦不得拼接整段 topPlan.name 箭头文本墙')
})

async function withViteServer(t) {
  const { createServer } = await import('vite')
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
    ssr: { noExternal: ['element-plus'] }
  })
  t.after(() => server.close())
  return server
}

test('全部新增 Vue 组件通过 Vite 编译转换，且打开手动模拟 Tab 时零触发耗材行情或市集查价请求', async (t) => {
  const server = await withViteServer(t)
  const [
    plannerMod,
    panelMod,
    compareMod,
    pathsMod,
    drawerMod,
    { electronApi: viteApi }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/CraftPlannerView.vue'),
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimizerPanel.vue'),
    server.ssrLoadModule('/src/domains/crafting/components/CraftMarketCompareCard.vue'),
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimalPathCards.vue'),
    server.ssrLoadModule('/src/domains/crafting/components/CraftPriceDrawer.vue'),
    server.ssrLoadModule('/src/api/electron.js')
  ])

  assert.ok(plannerMod.default)
  assert.ok(panelMod.default)
  assert.ok(compareMod.default)
  assert.ok(pathsMod.default)
  assert.ok(drawerMod.default)

  let priceFetchCount = 0
  let marketQuoteCount = 0
  const origCrafting = { ...viteApi.crafting }
  t.after(() => Object.assign(viteApi.crafting, origCrafting))
  Object.assign(viteApi.crafting, {
    getStatus: async () => ({ source: 'builtin', league: 'Covens of Umbra', patch: '3.30.0' }),
    listCategories: async () => [],
    searchBases: async () => ({ items: [], total: 0 }),
    onUpdateProgress: () => () => {},
    getPrices: async () => { priceFetchCount += 1; return { records: [], overrides: {} } },
    refreshPrices: async () => { priceFetchCount += 1; return { records: [], overrides: {} } },
    quoteOptimizerMarket: async () => { marketQuoteCount += 1; return { ok: true, quoteStatus: 'empty', listings: [] } }
  })

  const [
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  const mountSsr = (component) => {
    const ssrPinia = createSsrPinia()
    setSsrPinia(ssrPinia)
    const app = createSSRApp({ render: () => h(component) })
    app.use(ssrPinia)
    app.provide(ID_INJECTION_KEY, { prefix: 1024, current: 0 })
    app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
    return { app, ssrPinia }
  }

  withStorage(t, { 'crafting.activePageMode': 'simulator' })
  const { app } = mountSsr(plannerMod.default)
  const html = await renderToString(app)

  assert.match(html, /手动模拟/)
  assert.match(html, /最优路径试算/)
  assert.equal(priceFetchCount, 0, '默认打开手动模拟 Tab 绝不触发耗材行情请求')
  assert.equal(marketQuoteCount, 0, '默认打开手动模拟 Tab 绝不触发官方市集查询')

  // 切换到 optimizer Tab 并注入完整试算方案与市集一口价数据，验证纯只读渲染无异常
  withStorage(t, { 'crafting.activePageMode': 'optimizer' })
  const { app: optApp } = mountSsr(plannerMod.default)
  const { useCraftOptimizerStore: useViteOptimizerStore } = await server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js')
  const optStore = useViteOptimizerStore()
  optStore.draft = {
    ...sampleParsedDraft(),
    itemClass: 'Gloves',
    variantMode: 'auto',
    eldritchTargets: {
      exarch: { enabled: true, familyId: 'exarch:max-cold-res', tier: 5, minTier: 5, tierLabel: '精美', tierId: 'exarch:t5', text: '+2% 冰霜抗性上限' },
      eater: null
    },
    unmappedLines: normalizeParsedTargetDraft({
      ...sampleParsedDraft(),
      unmappedLines: [{ text: '特殊腐化词缀占位', affixType: 'implicit', reason: 'unmapped' }]
    }).unmappedLines
  }
  optStore.marketQuote = {
    ok: true,
    quoteStatus: 'ok',
    statusMode: 'instant',
    exactBase: true,
    league: 'Covens of Umbra',
    matchedTotal: 9,
    referenceChaos: 3600,
    referenceDivine: 20,
    dcRate: 180,
    sampleCount: 5,
    listings: [{ id: 'l1', chaosValue: 3600, priceAmount: 20, priceCurrency: 'divine', accountName: 'exile', summaryLines: ['+1 法术'] }],
    tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/abc'
  }
  optStore.planResult = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    datasetVersion: '3.30.0',
    dcRate: 180,
    candidatesEvaluated: 18,
    plans: [
      {
        candidateId: 'cand-1',
        rank: 1,
        name: '市集直购破裂【T1 天选的 效果区域扩大 # 范围伤害提高 #】 → 改造 + 秽生富豪 → 工艺【# 敏捷】',
        summaryTag: '直购破裂底 · 秽生 · 部分锁',
        startingVariant: { kind: 'fractured', label: '现成破裂底（T1 天选的 效果区域扩大 # 范围伤害提高 #）' },
        expectedChaos: 2160,
        expectedDivine: 12,
        p50Chaos: 1800,
        p90Chaos: 3420,
        expectedChaosConfidence95: [2080, 2240],
        baseCostChaos: 720,
        craftCostChaos: 1440,
        reliable: true,
        stages: [
          {
            stageId: 's0',
            stageIndex: 1,
            title: '阶段 1：起手胚子获取',
            methodLabel: '市集直购破裂【T1 天选的 效果区域扩大 # 范围伤害提高 #】',
            actionSummary: '购买带破裂词缀的底材',
            hitProbability: 1,
            expectedAttempts: 1,
            expectedChaos: 720,
            p50Chaos: 720,
            p90Chaos: 720,
            costsPerAttempt: []
          },
          {
            stageId: 's1',
            stageIndex: 2,
            title: '阶段 2：前缀成型',
            methodLabel: '改造 + 秽生富豪',
            actionSummary: '洗出 +1 全法术后使用奇美拉拓印并点秽生富豪石',
            blockingTip: '揭露前先在工艺台附魔高权重阻塞词缀',
            successCondition: '同时拥有 T1 法伤与 +1 全法术前缀',
            failureFallback: '若富豪出杂词且剥离失败，使用拓印回退重来',
            hitProbability: 0.085,
            expectedAttempts: 11.8,
            expectedChaos: 1440,
            p50Chaos: 900,
            p90Chaos: 2700,
            costsPerAttempt: [{ resourceId: 'currency:foulborn-regal', resourceName: '秽生富豪石', amount: 1 }]
          }
        ],
        shoppingList: [{
          resourceId: 'currency:foulborn-regal',
          resourceName: '秽生富豪石',
          category: 'currency',
          expectedAmount: 11.8,
          unitChaos: 45,
          subtotalChaos: 531,
          priceSource: 'snapshot'
        }],
        breakEvenNotes: [{
          kind: 'fractured-base',
          label: 'T1 法术伤害破裂底盈亏平衡价',
          thresholdChaos: 1260,
          thresholdDivine: 7,
          explanation: '低于 7 D 时优先直购现成破裂底，高于 7 D 时改用 1/4 破溃宝珠自敲'
        }],
        scopeNotice: '基于 POE1 3.30.0 词缀权重池与分级锁词规则计算'
      },
      {
        candidateId: 'cand-2',
        rank: 2,
        name: '备选二号路线箭头拼接名 A → B',
        summaryTag: '破空精华 · 花园速度',
        startingVariant: { kind: 'fractured', label: '现成破裂底' },
        expectedChaos: 2340,
        p50Chaos: 1980,
        p90Chaos: 3780,
        stages: [
          { stageId: 'c2-s1', stageIndex: 1, title: '阶段 1：精华重铸', methodLabel: '【轻视之破空精华】重铸', hitProbability: 0.05, expectedAttempts: 20, expectedChaos: 2340 }
        ],
        shoppingList: [],
        breakEvenNotes: []
      },
      {
        candidateId: 'cand-3',
        rank: 3,
        name: '备选三号路线箭头拼接名 C → D',
        summaryTag: '1/4 破溃自敲 · 花园攻击',
        startingVariant: { kind: 'self-fracture', label: '白底 + 1/4 破溃宝珠自敲' },
        expectedChaos: 2520,
        p50Chaos: 2160,
        p90Chaos: 4140,
        stages: [
          { stageId: 'c3-s1', stageIndex: 1, title: '阶段 1：自敲破溃', methodLabel: '1/4 破溃宝珠自敲破裂底', hitProbability: 0.25, expectedAttempts: 4, expectedChaos: 2520 }
        ],
        shoppingList: [],
        breakEvenNotes: []
      }
    ],
    unpriced: [
      {
        candidateId: 'cand-unpriced-1',
        name: '统御升阶候选',
        missingPrices: [
          { resourceId: 'influence:orb-of-dominance', resourceName: '统御宝珠' },
          { resourceId: 'beast:wild-bristle-matron', resourceName: '荒野鬃毛母兽' }
        ]
      },
      {
        candidateId: 'cand-unpriced-2',
        name: '重复缺失项测试',
        missingPrices: [
          { resourceId: 'influence:orb-of-dominance', resourceName: '统御宝珠' }
        ]
      }
    ]
  }
  optStore.selectedCandidateId = 'cand-1'

  const ssrCtx = {}
  const optHtml = await renderToString(optApp, ssrCtx)
  const fullOptRendered = optHtml + Object.values(ssrCtx.teleports || {}).join('')
  assert.doesNotMatch(fullOptRendered, /\[object Object\]/, 'SSR 渲染结果严禁出现 [object Object]')
  assert.doesNotMatch(fullOptRendered, /效果区域扩大 # 范围伤害提高 #/, '裸 # 词缀模板占位符必须被清洗')
  assert.match(optHtml, /效果区域扩大 · 范围伤害提高/, '清洗后的分步说明清晰可读')
  assert.match(fullOptRendered, /T5 精美/, '古灵 T5 门槛文案须显示为「精美」')
  assert.doesNotMatch(fullOptRendered, /精良/, '严禁残留旧版「精良」T5 文案')
  assert.match(optHtml, /data-affix-module="prefix"/, '前缀模块独立内聚渲染')
  assert.match(optHtml, /data-affix-module="suffix"/, '后缀模块独立内聚渲染')
  assert.match(optHtml, /data-eldritch-slot="exarch"/, '古灵隐式固定展示焚界者槽位')
  assert.match(optHtml, /data-eldritch-slot="eater"/, '古灵隐式固定展示灭界者槽位')
  assert.match(fullOptRendered, /\+2% 冰霜抗性上限/, '剪贴板粘贴/已有古灵隐式回填至固定槽位时须展示中文词缀文案')
  assert.doesNotMatch(optHtml, /手动搜索添加显式目标词缀|添加防具古灵隐式目标|暂无前缀目标|暂无后缀目标/, '严禁残留底部外部添加区或啰嗦空态说明')
  assert.match(optHtml, /route-steps-list/, '最优 #1 卡片按有序步骤逐行渲染')
  assert.match(optHtml, /备选路线（共 2 条）/, '显示备选路线折叠汇总条')
  assert.match(optHtml, /aria-expanded="false"/, '备选路线默认处于收起状态')
  assert.match(optHtml, /展开备选路线 \(2\)/)
  assert.doesNotMatch(optHtml, /备选 #2/, '默认收起时不渲染备选 #2 卡片内容')
  assert.doesNotMatch(optHtml, /备选 #3/, '默认收起时不渲染备选 #3 卡片内容')
  assert.doesNotMatch(optHtml, /仅可立即购买（一口价）/, '市集卡片标题旁不应再渲染「仅可立即购买（一口价）」标签')
  assert.match(optHtml, /data-testid="market-class-scope-switch"/, '官方市集面板内应渲染同类底材开关')
  assert.match(optHtml, /同类底材/)
  assert.match(optHtml, /data-testid="optimizer-preset-strip"/, '左侧设定卡片应渲染预设栏')
  assert.match(optHtml, /推荐自己做/)
  assert.match(optHtml, /前置阻塞技巧/)
  assert.match(optHtml, /失败回退/)
  assert.match(optHtml, /秽生富豪石/)
  assert.match(optHtml, /行情快照/)
  assert.match(optHtml, /特殊腐化词缀占位/)
  assert.match(optHtml, /统御宝珠、荒野鬃毛母兽/)

  // 验证展开备选路线后：全宽纵向单列逐张卡片分步渲染备选 #2 与备选 #3
  const expandedPinia = createSsrPinia()
  setSsrPinia(expandedPinia)
  const expApp2 = createSSRApp({
    render: () => h(pathsMod.default, { defaultAlternativesExpanded: true })
  })
  expApp2.use(expandedPinia)
  expApp2.provide(ID_INJECTION_KEY, { prefix: 2048, current: 0 })
  expApp2.provide(ZINDEX_INJECTION_KEY, { current: 0 })
  const expStore = useViteOptimizerStore()
  expStore.planResult = optStore.planResult
  expStore.selectedCandidateId = 'cand-2'

  const expandedHtml = await renderToString(expApp2)
  assert.match(expandedHtml, /aria-expanded="true"/)
  assert.match(expandedHtml, /收起备选路线/)
  assert.match(expandedHtml, /当前正查看：备选 #2/)
  assert.match(expandedHtml, /alternatives-vertical-list/)
  assert.match(expandedHtml, /备选 #2/)
  assert.match(expandedHtml, /备选 #3/)
  assert.match(expandedHtml, /【轻视之破空精华】重铸/)
  assert.match(expandedHtml, /1\/4 破溃宝珠自敲破裂底/)
  assert.doesNotMatch(expandedHtml, /备选二号路线箭头拼接名/, '展开后备选卡片同样按阶段分步展示而非拼接箭头名')

  // P1-1 回归：dcRate 未就绪导致 referenceChaos 为 null、仅 referenceDivine > 0 时，市集卡片仍正常展示「211 D」而不落入空状态
  const pureDivPinia = createSsrPinia()
  setSsrPinia(pureDivPinia)
  const pureDivApp = createSSRApp({ render: () => h(compareMod.default) })
  pureDivApp.use(pureDivPinia)
  pureDivApp.provide(ID_INJECTION_KEY, { prefix: 3072, current: 0 })
  pureDivApp.provide(ZINDEX_INJECTION_KEY, { current: 0 })
  const pureDivStore = useViteOptimizerStore()
  pureDivStore.marketQuote = {
    ok: true,
    quoteStatus: 'ok',
    statusMode: 'instant',
    exactBase: true,
    league: 'Covens of Umbra',
    matchedTotal: 4,
    referenceChaos: null,
    referenceDivine: 211,
    dcRate: null,
    sampleCount: 4,
    listings: [{ id: 'd1', chaosValue: null, priceAmount: 211, priceCurrency: 'divine', accountName: 'ABBIDAGA#0902', summaryLines: ['召唤生物的伤害提高 94%'] }],
    tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/purediv'
  }
  const pureDivHtml = await renderToString(pureDivApp)
  assert.match(pureDivHtml, /211 D/, '纯神圣石降级态必须正常渲染 211 D 主报价')
  assert.match(pureDivHtml, /最低可直购价/, '纯神圣石降级态必须停留在有效报价视图')
  assert.doesNotMatch(pureDivHtml, /≈ 0 C/, 'referenceChaos 为 null 时不得渲染伪造的 ≈ 0 C')
  assert.doesNotMatch(pureDivHtml, /粘贴成品装备或选定目标词缀后，将在此自动查询/, '市集报价面板不得误落入空状态提示')
})

test('实机回归（Item 447/448/449/450）：默认浏览器安全外链校验、挂单明细防 [object Object]、国际服 79 级召集法杖零英文词缀/底材/繁体', async (t) => {
  const fs = (await import('node:fs')).default
  const { validateSafeExternalUrl } = await import('../electron/modules/window/externalLinks.js')
  const { normalizeCraftingDataset } = await import('../electron/modules/crafting/model.js')
  const { parseFinishedItemTarget } = await import('../electron/modules/crafting/planner/targetParser.js')
  const { optimizeFinishedEquipment } = await import('../electron/modules/crafting/planner/stagedOptimizer.js')
  const {
    assertSafeHttpUrl,
    formatMarketListingSummaryLine,
    normalizeMarketQuoteListings
  } = await import('../src/domains/crafting/craftOptimizerStore.js')

  // 1. Item 447：主进程与前端安全外链校验（仅放行 http/https，严拒 file:/javascript:/data:）
  assert.equal(
    validateSafeExternalUrl('https://www.pathofexile.com/trade/search/Covens/abc123'),
    'https://www.pathofexile.com/trade/search/Covens/abc123'
  )
  assert.equal(
    assertSafeHttpUrl('https://poe.game.qq.com/trade/search/S31/xyz'),
    'https://poe.game.qq.com/trade/search/S31/xyz'
  )
  for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'ftp://example.com', 'not-a-url']) {
    assert.throws(() => validateSafeExternalUrl(bad), /不允许打开不安全协议|链接格式无效/)
    assert.throws(() => assertSafeHttpUrl(bad), /不允许打开不安全协议|链接格式无效/)
  }

  // 验证 createServices.js 与 registerAllIpc.js 均不再向面向用户的市集外跳服务注入内置 openTradeWindow
  const createServicesSrc = fs.readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const registerIpcSrc = fs.readFileSync(new URL('../electron/bootstrap/registerAllIpc.js', import.meta.url), 'utf8')
  const preloadSrc = fs.readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const systemIpcSrc = fs.readFileSync(new URL('../electron/modules/ipc/system.js', import.meta.url), 'utf8')
  assert.match(systemIpcSrc, /ipcMain\.handle\('system-open-external'/, '主进程必须注册 system-open-external 安全外链 IPC')
  assert.match(systemIpcSrc, /shell\.openExternal\(safeUrl\)/, '主进程必须通过 shell.openExternal 调用系统默认浏览器')
  assert.match(preloadSrc, /openExternal:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('system-open-external',\s*url\)/)
  assert.match(registerIpcSrc, /openTradeWindow:\s*null/, 'PoB 市集外跳必须使用默认浏览器而非内置弹窗')
  assert.equal((createServicesSrc.match(/openTradeWindow:\s*null/g) || []).length >= 2, true, '查价与高价底材市集外跳必须使用默认浏览器')

  // 验证 openOfficialTradeUrl 拒绝危险协议且在 Electron 环境下不退化为 window.open
  const prevOpenExternal = electronApi.openExternal
  const prevWindow = globalThis.window
  t.after(() => {
    if (prevOpenExternal === undefined) delete electronApi.openExternal
    else electronApi.openExternal = prevOpenExternal
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })
  await assert.rejects(() => openOfficialTradeUrl('javascript:alert(1)'), /不允许打开不安全协议/)
  delete electronApi.openExternal
  let windowOpenCalled = false
  globalThis.window = {
    electronAPI: {},
    open: () => { windowOpenCalled = true }
  }
  await assert.rejects(() => openOfficialTradeUrl('https://www.pathofexile.com/trade/search/Covens/abc'), /默认浏览器外链接口|仅 Electron/)
  assert.equal(windowOpenCalled, false, 'Electron 桌面环境下绝不可退化到 window.open 弹内置子窗')

  // 2. Item 448 & 450：前端 Store 挂单明细对象归一化 + 最低可直购价文案核验
  const normalizedListings = normalizeMarketQuoteListings([
    {
      id: 'l-obj',
      priceAmount: 211,
      priceCurrency: 'divine',
      summaryLines: [
        { description: '召唤生物的伤害提高 94%', flags: { fractured: true } },
        { text: '所有法术主动技能石等级 +1' },
        '[object Object]',
        { unknownKey: 123 },
        '召唤生物的攻击和施法速度加快 22%'
      ]
    }
  ])
  assert.deepEqual(normalizedListings[0].summaryLines, [
    '[破裂] 召唤生物的伤害提高 94%',
    '所有法术主动技能石等级 +1',
    '召唤生物的攻击和施法速度加快 22%'
  ])
  assert.equal(formatMarketListingSummaryLine({ description: '触发插入法术', domain: 'crafted' }), '[工艺] 触发插入法术')
  const marketCardSrc = fs.readFileSync(new URL('../src/domains/crafting/components/CraftMarketCompareCard.vue', import.meta.url), 'utf8')
  assert.match(marketCardSrc, /最低可直购价/, '立即一口价卡片必须标注最低可直购价')
  assert.doesNotMatch(marketCardSrc, /防钓鱼锚点价/, '不得残留误导性的防钓鱼锚点价文案')

  // 3. Item 449：国际服 79 级召集法杖（Convoking Wand）全链路零英文词缀/修饰词/底材名/繁体字
  const intlRaw = JSON.parse(fs.readFileSync(new URL('../electron/assets/crafting-data-international/dataset.json', import.meta.url), 'utf8'))
  const intlDataset = normalizeCraftingDataset(intlRaw)
  const rawConvokingWand = [
    'Item Class: Wands',
    'Rarity: Rare',
    'Dragon Branch',
    'Convoking Wand',
    '--------',
    'Item Level: 79',
    '--------',
    'Minions deal 30% increased Damage (implicit)',
    '--------',
    'Minions deal 93% increased Damage',
    '+1 to Level of all Spell Skill Gems',
    '+1 to Level of all Minion Skill Gems',
    'Minions have 21% increased Attack and Cast Speed'
  ].join('\n')

  // 模拟国际服汉化词典返回台服繁体「增加 93% 召喚物所造成的傷害」的场景，验证左侧列表强制归一为简体中文
  const fakeTwLocCtx = {
    translateBaseName: () => '召集法杖',
    translateAffix: (text) => (text.includes('93%') ? '增加 93% 召喚物所造成的傷害' : ''),
    translateModName: (text) => text,
    translateTierName: (text) => text
  }
  const parsed = parseFinishedItemTarget(intlDataset, rawConvokingWand, fakeTwLocCtx)
  assert.equal(parsed.displayBaseName, '召集法杖')
  assert.equal(parsed.explicitTargets.length, 4)
  for (const tgt of parsed.explicitTargets) {
    assert.doesNotMatch(tgt.text, /召喚物|傷害|Minions|Skill Gems/, `左侧词缀应为纯简体中文：${tgt.text}`)
    assert.doesNotMatch(tgt.tierName, /Queen's|Magister's|Martinet's|of the/i, `阶级标签不得含英文修饰词：${tgt.tierName}`)
    assert.doesNotMatch(tgt.name, /Minions deal|Skill Gems|Attack and Cast/i, `目标名不得残留英文：${tgt.name}`)
  }
  assert.equal(parsed.explicitTargets[0].text, '召唤生物的伤害提高 93%')

  const priceMap = {
    'currency:chaos': 1, 'currency:divine': 229, 'currency:exalted': 15,
    'currency:alteration': 0.25, 'currency:augmentation': 0.1, 'currency:regal': 0.5,
    'currency:alchemy': 0.2, 'currency:scouring': 0.5, 'currency:transmutation': 0.1,
    'currency:annulment': 8, 'currency:fracturing': 1500, 'currency:sacred': 30, 'currency:blessed': 0.5,
    'currency:foulborn-augmentation': 2, 'currency:foulborn-regal': 15, 'currency:foulborn-exalted': 40,
    'currency:veiled-chaos-orb': 12, 'currency:veiled-exalted-orb': 600,
    'resource:harvest:wild-crystallised-lifeforce': 0.025,
    'resource:harvest:vivid-crystallised-lifeforce': 0.03,
    'resource:harvest:primal-crystallised-lifeforce': 0.025,
    'resource:harvest:sacred-crystallised-lifeforce': 200,
    'fossil:corroded': 8, 'fossil:metallic': 3, 'fossil:shuddering': 10, 'fossil:bound': 3,
    'fossil:jagged': 2, 'fossil:aberrant': 2, 'fossil:aetheric': 2, 'fossil:dense': 2,
    'fossil:frigid': 2, 'fossil:lucent': 2, 'fossil:prismatic': 5, 'fossil:scorched': 2,
    'fossil:serrated': 5, 'fossil:pristine': 2, 'fossil:deft': 3, 'fossil:fundamental': 3,
    'fossil:faceted': 180, 'fossil:glyphic': 120, 'fossil:sanctified': 40, 'fossil:hollow': 20,
    'resonator:primitive': 2, 'resonator:potent': 3, 'resonator:powerful': 6, 'resonator:prime': 45,
    'beast:wild-bristle-matron': 120, 'beast:craicic-chimeral': 140
  }
  for (const m of intlDataset.modifiers) {
    if (m.source === 'essence') {
      for (const tier of m.tiers || []) {
        if (tier.sourceItem?.id) priceMap[`essence:${tier.sourceItem.id}`] = 4
      }
    }
  }

  const planRes = await optimizeFinishedEquipment({
    baseId: parsed.baseId,
    itemLevel: 79,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: parsed.explicitTargets
  }, intlDataset, priceMap, { dcRate: 229 })

  assert.equal(planRes.valid, true)
  assert.ok(planRes.plans.length > 0)
  const serializedPlans = JSON.stringify(planRes.plans.map((p) => ({
    name: p.name,
    summaryTag: p.summaryTag,
    startingVariant: p.startingVariant?.label,
    stages: (p.stages || []).map((st) => ({
      title: st.title,
      methodLabel: st.methodLabel,
      actionSummary: st.actionSummary,
      blockingTip: st.blockingTip,
      successCondition: st.successCondition,
      failureFallback: st.failureFallback,
      costsPerAttempt: (st.costsPerAttempt || []).map((c) => c.resourceName),
      stageResources: (st.stageResources || []).map((c) => c.resourceName)
    })),
    breakEvenNotes: (p.breakEvenNotes || []).map((n) => ({ label: n.label, explanation: n.explanation })),
    shoppingList: (p.shoppingList || []).map((s) => s.resourceName)
  })))

  const forbiddenEnPatterns = [
    /Convoking Wand/i,
    /Minions deal/i,
    /Skill Gems/i,
    /Queen's/i,
    /Magister's/i,
    /Martinet's/i,
    /of the Order/i,
    /increased Damage/i,
    /Attack and Cast/i,
    /Essence of /i,
    /召喚物|傷害/
  ]
  for (const pat of forbiddenEnPatterns) {
    assert.doesNotMatch(serializedPlans, pat, `步骤详单与起手胚子中不得残留英文或繁体匹配 ${pat}`)
  }
  assert.match(serializedPlans, /召集法杖/, '步骤详单中的底材名必须展示为简体中文「召集法杖」')
  assert.match(serializedPlans, /召唤生物的伤害提高/, '步骤详单必须展示简体中文词缀效果描述')
  assert.match(serializedPlans, /所有法术主动技能石等级 \+1/)
  assert.match(serializedPlans, /所有召唤生物主动技能石等级 \+1/)

  // 4. 红队盲审闭环回归（P1-2 / P2-2 / P2-3 / P2-4）
  // P1-2：前端挂单行双保险把残留换行转为 ' · '
  assert.equal(
    formatMarketListingSummaryLine('品质不提高物理伤害\n每 2% 品质使元素伤害提高 1%'),
    '品质不提高物理伤害 · 每 2% 品质使元素伤害提高 1%'
  )
  assert.equal(
    formatMarketListingSummaryLine({ description: '子句一\r\n\r\n子句二', domain: 'enchant' }),
    '[附魔] 子句一 · 子句二'
  )

  // P2-2：openExternal 返回 undefined 或 IPC_UNAVAILABLE 时绝不假装成功
  electronApi.openExternal = async () => undefined
  globalThis.window = { electronAPI: {}, open: () => { windowOpenCalled = true } }
  await assert.rejects(
    () => openOfficialTradeUrl('https://www.pathofexile.com/trade/search/Covens/missing-bridge'),
    /默认浏览器外链接口|仅 Electron/
  )
  assert.equal(windowOpenCalled, false)

  electronApi.openExternal = async () => ({
    opened: false,
    success: false,
    error: { code: 'IPC_UNAVAILABLE', message: '缺少外链接口' }
  })
  await assert.rejects(
    () => openOfficialTradeUrl('https://www.pathofexile.com/trade/search/Covens/ipc-unavailable'),
    /默认浏览器外链接口|仅 Electron/
  )

  const electronApiSrc = fs.readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  const toolsViewSrc = fs.readFileSync(new URL('../src/domains/tools/ToolsView.vue', import.meta.url), 'utf8')
  assert.match(electronApiSrc, /typeof window\.electronAPI\.openExternal !== 'function'/, 'electronApi.openExternal 必须校验桥接方法存在性')
  assert.match(toolsViewSrc, /res\?\.opened === true/, 'ToolsView.vue 必须校验 openExternal 返回的 opened 状态')

  // P2-3：createServices.js 已移除无引用的死代码局部变量 openTradeWindow
  assert.doesNotMatch(createServicesSrc, /const openTradeWindow\s*=/, 'createServices.js 不得残留死代码局部变量 openTradeWindow')

  // P2-4：离线兜底补齐全部 48 个药剂底材简中名 + 12% increased Minion Damage + 3.30 哀恸精华攻施速词缀
  const { translateBaseNameToCn } = await import('../electron/modules/crafting/planner/displayLocalizer.js')
  const { translateAffixFallback } = await import('../electron/modules/crafting/manualLocalization.js')
  const flaskBases = intlDataset.bases.filter((b) => /Flask$/i.test(b.itemClass))
  assert.equal(flaskBases.length, 48)
  for (const flaskBase of flaskBases) {
    const cnName = translateBaseNameToCn(flaskBase)
    assert.match(cnName, /[\u3400-\u9fff]/u, `药剂底材 ${flaskBase.name} 应具备离线简中名，实际：${cnName}`)
    assert.doesNotMatch(cnName, /[A-Za-z]/, `药剂底材 ${flaskBase.name} 不得残留英文：${cnName}`)
  }
  assert.equal(translateBaseNameToCn('Quicksilver Flask'), '水银药剂')
  assert.equal(translateBaseNameToCn('Divine Life Flask'), '不朽生命药剂')
  assert.equal(translateAffixFallback('12% increased Minion Damage'), '召唤生物伤害提高 12%')
  assert.equal(
    translateAffixFallback('5% increased Attack and Cast Speed for each Enemy within 6 metres, up to a maximum of 30%'),
    '6 米范围内每有一个敌人，攻击和施法速度提高 5%，最多提高上限为 30%'
  )
  assert.equal(
    translateAffixFallback('5% increased Movement Speed for each Enemy within 6 metres, up to a maximum of 50%'),
    '6 米范围内每有一个敌人，移动速度提高 5%，最多提高上限为 50%'
  )
})

test('CraftOptimalPathCards / useCraftOptimizerStore 严禁在 plans 为空或报错时显示绿色「精算已收敛」与初始引导空态', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  let planListener = null
  withCraftingApi(t, {
    parseOptimizerTarget: async () => sampleParsedDraft(),
    startPlan: async () => ({ taskId: 'diag-task-1' }),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: (cb) => { planListener = cb; return () => { planListener = null } },
    quoteOptimizerMarket: async () => ({ ok: true, quoteStatus: 'empty', exactBase: true, matchedTotal: 0, listings: [] })
  })

  const store = useCraftOptimizerStore()
  assert.equal(store.planStatus, 'idle')

  await store.parseTargetFromText('稀 有 度: 稀有\n亵渎法杖', { autoRun: true })
  assert.equal(store.planStatus, 'running')

  // 场景 1：全部候选因耗材缺价进入 unpriced，plans 为空
  planListener?.({
    type: 'complete',
    taskId: 'diag-task-1',
    result: {
      valid: true,
      phase: 'refined',
      candidatesEvaluated: 0,
      plans: [],
      unpriced: [
        { candidateId: 'c1', name: '锁前加密混沌', missingPrices: [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石' }] }
      ]
    }
  })
  assert.equal(store.planStatus, 'unpriced')
  assert.deepEqual(store.planMissingPriceLabels, ['加密混沌石'])
  assert.equal(store.marketVerdict.kind, 'plan_unpriced')
  assert.equal(store.marketVerdict.badge, '耗材缺价')

  // 场景 2：无报错且无缺价但 0 路线（empty）
  await store.startPlanCalculation()
  planListener?.({
    type: 'complete',
    taskId: 'diag-task-1',
    result: {
      valid: true,
      phase: 'refined',
      candidatesEvaluated: 0,
      plans: [],
      unpriced: []
    }
  })
  assert.equal(store.planStatus, 'empty')
  assert.equal(store.marketVerdict.kind, 'plan_empty')
  assert.equal(store.marketVerdict.badge, '暂无可行路线')

  // 场景 3：校验失败（如物等不足）
  await store.startPlanCalculation()
  planListener?.({
    type: 'complete',
    taskId: 'diag-task-1',
    result: {
      valid: false,
      phase: 'validation',
      errors: [{ code: 'tier_unavailable', message: '目标词缀至少需要物品等级 86' }],
      plans: [],
      unpriced: []
    }
  })
  assert.equal(store.planStatus, 'error')
  assert.match(store.planError, /物品等级 86/)
  assert.equal(store.marketVerdict.kind, 'plan_error')
  assert.equal(store.marketVerdict.badge, '试算受阻')

  // 场景 4：正常产出路线 -> ready
  await store.startPlanCalculation()
  planListener?.({
    type: 'complete',
    taskId: 'diag-task-1',
    result: {
      valid: true,
      phase: 'refined',
      candidatesEvaluated: 51,
      plans: [{ candidateId: 'ok-1', rank: 1, expectedChaos: 17657, p50Chaos: 15500, p90Chaos: 29000, stages: [], shoppingList: [] }],
      unpriced: []
    }
  })
  assert.equal(store.planStatus, 'ready')

  // 源码级守护：CraftOptimalPathCards.vue 的状态徽章必须基于 statusBadge/planStatus，且区分 error/unpriced/empty 空态
  const cardsSrc = readFileSync(new URL('../src/domains/crafting/components/CraftOptimalPathCards.vue', import.meta.url), 'utf8')
  assert.match(cardsSrc, /v-if="statusBadge"/, '顶部状态徽章必须通过 statusBadge 精准控制')
  assert.match(cardsSrc, /planStatus === 'unpriced'/, '必须渲染缺价专属提示卡片与补价入口')
  assert.match(cardsSrc, /planStatus === 'empty'/, '必须渲染无可行路线提示卡片，严禁落回初始点击引导文案')
  assert.match(cardsSrc, /planStatus === 'error'/, '必须渲染试算受阻提示卡片')
  assert.match(cardsSrc, /open-price-drawer/, '缺价态应支持一键打开行情与覆盖抽屉')

  const compareSrc = readFileSync(new URL('../src/domains/crafting/components/CraftMarketCompareCard.vue', import.meta.url), 'utf8')
  assert.match(compareSrc, /planStatus === 'unpriced'/, '成本分布面板必须区分缺价态与未试算态')
  assert.match(compareSrc, /planStatus === 'empty'/, '成本分布面板必须区分暂无可行路线态与未试算态')

  store.dispose()
})

test('各词缀模块内聚管理：前缀/后缀严格按侧过滤与去重、古灵双槽独立交互回填、非古灵底材隐藏古灵模块', async (t) => {
  const {
    buildEldritchSlotOptions,
    buildSideCatalogOptions
  } = await import('../src/domains/crafting/optimizerAffixCatalog.js')

  const mockCatalog = {
    groups: [
      {
        id: 'base',
        label: '基础',
        prefix: [
          {
            id: 'fam-life:base',
            familyId: 'fam-life',
            groupId: 'IncreasedLife',
            name: 'Maximum Life',
            displayName: '最大生命',
            affixType: 'prefix',
            tiers: [
              { id: 'tier:life-t1', modifierId: 'mod:life', goalId: 'goal:life', tier: 1, name: 'T1', displayText: '最大生命 +(80—89)', requiredLevel: 81, available: true },
              { id: 'tier:life-t2', modifierId: 'mod:life', goalId: 'goal:life', tier: 2, name: 'T2', displayText: '最大生命 +(70—79)', requiredLevel: 64, available: true }
            ]
          },
          {
            id: 'fam-es:base',
            familyId: 'fam-es',
            groupId: 'LocalEnergyShield',
            name: 'Energy Shield',
            displayName: '能量护盾',
            affixType: 'prefix',
            tiers: [
              { id: 'tier:es-t1', modifierId: 'mod:es', goalId: 'goal:es', tier: 1, name: 'T1', displayText: '能量护盾提高 (92—100)%', requiredLevel: 86, available: true },
              { id: 'tier:es-unavailable', modifierId: 'mod:es', goalId: 'goal:es', tier: 0, name: 'T0', displayText: '不可用阶', requiredLevel: 100, available: false }
            ]
          }
        ],
        suffix: [
          {
            id: 'fam-cold-res:base',
            familyId: 'fam-cold-res',
            groupId: 'ColdResistance',
            name: 'Cold Resistance',
            displayName: '冰霜抗性',
            affixType: 'suffix',
            tiers: [
              { id: 'tier:cres-t1', modifierId: 'mod:cres', goalId: 'goal:cres', tier: 1, name: 'T1', displayText: '冰霜抗性 +(46—48)%', requiredLevel: 84, available: true }
            ]
          }
        ]
      },
      {
        id: 'essence',
        label: '精华',
        prefix: [],
        suffix: [
          {
            id: 'fam-ess-as:essence',
            familyId: 'fam-ess-as',
            groupId: 'AttackSpeed',
            name: 'Attack Speed',
            displayName: '攻击速度',
            affixType: 'suffix',
            tiers: [
              { id: 'tier:ess-as-t1', modifierId: 'mod:ess-as', goalId: 'goal:ess-as', tier: 1, name: '贪婪精华', displayText: '攻击速度加快 (18—20)%', requiredLevel: 1, available: true }
            ]
          }
        ]
      },
      {
        id: 'veiled',
        label: '隐匿',
        prefix: [
          {
            id: 'fam-veiled-ms:veiled',
            familyId: 'fam-veiled-ms',
            groupId: 'MovementVelocity',
            name: 'Movement Speed',
            displayName: '移动速度',
            affixType: 'prefix',
            tiers: [
              { id: 'tier:veiled-ms', modifierId: 'mod:veiled-ms', goalId: 'goal:veiled-ms', tier: 1, name: '隐匿', displayText: '移动速度提高 (25—30)%', requiredLevel: 60, available: true }
            ]
          }
        ],
        suffix: [
          {
            id: 'fam-veiled-chaos:veiled',
            familyId: 'fam-veiled-chaos',
            groupId: 'ChaosAndEleRes',
            name: 'Chaos Res',
            displayName: '火焰与混沌抗性',
            affixType: 'suffix',
            tiers: [
              { id: 'tier:veiled-chaos', modifierId: 'mod:veiled-chaos', goalId: 'goal:veiled-chaos', tier: 1, name: '隐匿', displayText: '火焰与混沌抗性 +(16—20)%', requiredLevel: 60, available: true }
            ]
          }
        ]
      },
      {
        id: 'delve',
        label: '地心探险',
        prefix: [],
        suffix: [
          {
            id: 'fam-delve-res:delve',
            familyId: 'fam-delve-res',
            groupId: 'DelveMaxRes',
            name: 'Delve Res',
            displayName: '地心抗性',
            affixType: 'suffix',
            tiers: [
              { id: 'tier:delve-1', modifierId: 'mod:delve-res', goalId: 'goal:delve-res', tier: 1, name: '地心', displayText: '承受物理伤害的 5% 转为火焰伤害', requiredLevel: 68, available: true }
            ]
          }
        ]
      },
      {
        id: 'crafted',
        label: '工艺台',
        prefix: [],
        suffix: [
          {
            id: 'fam-craft-attr:crafted',
            familyId: 'fam-craft-attr',
            groupId: 'CraftedAttributes',
            name: 'Attributes',
            displayName: '力量与智慧',
            affixType: 'suffix',
            tiers: [
              { id: 'tier:craft-attr', modifierId: 'mod:craft-attr', goalId: 'goal:craft-attr', tier: 1, name: '工艺', displayText: '力量和智慧 +(16—20)', requiredLevel: 1, available: true }
            ]
          }
        ]
      }
    ]
  }

  // ① 前缀候选仅含前缀，显示最高可用阶数并过滤已有 groupId / modifierId
  const prefixOptsAll = buildSideCatalogOptions({
    catalogResult: mockCatalog,
    side: 'prefix',
    existingTargets: [],
    itemClass: 'Gloves'
  })
  assert.equal(prefixOptsAll.every((opt) => opt.affixType === 'prefix'), true, '前缀选择器仅可列出前缀候选')
  assert.deepEqual(
    prefixOptsAll.map((opt) => opt.modifierId),
    ['mod:life', 'mod:es', 'mod:veiled-ms'],
    '每个前缀家族折叠为一条代表项并保留全部合法来源'
  )
  assert.equal(prefixOptsAll[0].minTierId, 'tier:life-t1', '默认选中最高可用阶 T1')
  assert.equal(prefixOptsAll[0].availableTiers.length, 2, '同时携带全部可用 T 级供行内微调')

  const prefixOptsDedup = buildSideCatalogOptions({
    catalogResult: mockCatalog,
    side: 'prefix',
    existingTargets: [{ modifierId: 'mod:other', groupId: 'IncreasedLife', goalId: 'goal:other' }],
    itemClass: 'Gloves'
  })
  assert.equal(prefixOptsDedup.some((opt) => opt.groupId === 'IncreasedLife'), false, '已添加同 groupId 前缀须自动过滤避免重复')

  // ② 后缀候选仅含后缀，覆盖自然、精华、隐匿、地心、工艺台与野兽之势（且药剂/珠宝不附带野兽之势）
  const suffixOptsGloves = buildSideCatalogOptions({
    catalogResult: mockCatalog,
    side: 'suffix',
    existingTargets: [],
    itemClass: 'Gloves'
  })
  assert.equal(suffixOptsGloves.every((opt) => opt.affixType === 'suffix'), true, '后缀选择器仅可列出后缀候选')
  const suffixSources = new Set(suffixOptsGloves.map((opt) => opt.source))
  for (const requiredSource of ['natural', 'essence', 'veiled', 'delve', 'crafted', 'beast']) {
    assert.equal(suffixSources.has(requiredSource), true, `后缀候选池必须覆盖 ${requiredSource} 来源`)
  }
  const suffixOptsFlask = buildSideCatalogOptions({
    catalogResult: mockCatalog,
    side: 'suffix',
    existingTargets: [],
    itemClass: 'UtilityFlask'
  })
  assert.equal(suffixOptsFlask.some((opt) => opt.source === 'beast'), false, '药剂底材不应附带野兽之势后缀')

  // 若已选一条野兽之势，其余同 groupId='beast-aspect' 的势技能应一并去重过滤
  const suffixOptsAfterBeast = buildSideCatalogOptions({
    catalogResult: mockCatalog,
    side: 'suffix',
    existingTargets: [{ modifierId: 'beast-aspect:cat:20', groupId: 'beast-aspect', goalId: 'beast-aspect:cat:20' }],
    itemClass: 'Gloves'
  })
  assert.equal(suffixOptsAfterBeast.some((opt) => opt.groupId === 'beast-aspect'), false, '已有野兽之势时须过滤互斥势技能')

  // ③ Store 与古灵隐式双槽逻辑：添加前缀/后缀、古灵选择/改阶/勾选/清空与剪贴板回填
  withStorage(t)
  setActivePinia(createPinia())
  withCraftingApi(t, {
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: () => () => {}
  })
  const store = useCraftOptimizerStore()
  store.setBaseSelection({ id: 'base:raw-hide-gloves', name: 'Raw Hide Gloves', displayName: '生皮手套', itemClass: 'Gloves', requiredLevel: 1 }, { itemLevel: 86 })

  const lifeOpt = prefixOptsAll[0]
  store.addManualExplicitTarget({ ...lifeOpt, tierNumber: lifeOpt.tier })
  assert.equal(store.prefixTargets.length, 1)
  assert.equal(store.prefixTargets[0].groupId, 'IncreasedLife')

  const catOpt = suffixOptsGloves.find((o) => o.modifierId === 'beast-aspect:cat:20')
  store.addManualExplicitTarget({ ...catOpt, tierNumber: catOpt.tier })
  assert.equal(store.suffixTargets.length, 1)
  assert.equal(store.suffixTargets[0].source, 'beast')

  // 古灵隐式槽位：焚界者选定 -> 改阶 T6 -> 取消勾选 -> 清空
  store.setEldritchTarget('exarch', { enabled: true, familyId: 'exarch:fire-exposure', tier: 4, text: '击中时施加火焰曝露' })
  assert.equal(store.draft.eldritchTargets.exarch.tier, 4)
  assert.equal(store.draft.eldritchTargets.exarch.enabled, true)
  store.setEldritchTarget('exarch', { tier: 6 })
  assert.equal(store.draft.eldritchTargets.exarch.tier, 6)
  assert.equal(store.draft.eldritchTargets.exarch.tierLabel, '完美')
  store.setEldritchTarget('exarch', { enabled: false })
  assert.equal(store.activeEldritchTargets.exarch, null, '取消勾选后该阵营古灵不参与做装试算')
  assert.equal(store.draft.eldritchTargets.exarch.familyId, 'exarch:fire-exposure', '取消勾选保留槽位回填内容便于随时重新勾选')
  store.setEldritchTarget('exarch', null)
  assert.equal(store.draft.eldritchTargets.exarch, null, '清空下拉框即移除该阵营古灵目标')

  // 古灵选项构造：按底材部位过滤，且未加载建议列表时为已粘贴回填的词缀保留中文展示项
  const backfilledOpts = buildEldritchSlotOptions({
    suggestions: [
      { familyId: 'eater:helm-only', displayName: '头盔专用', exampleText: '头盔专用', source: 'eater', itemClasses: ['Helmet'], applicableLabel: '头盔' },
      { familyId: 'eater:gloves-supp', displayName: '法术伤害压制率 +10%', exampleText: '法术伤害压制率 +10%', source: 'eater', itemClasses: ['Gloves'], applicableLabel: '手套' }
    ],
    activeTarget: { familyId: 'eater:pasted-cold', tier: 5, enabled: false, text: '冰霜穿透 +8%' },
    side: 'eater',
    itemClass: 'Gloves'
  })
  assert.deepEqual(
    backfilledOpts.map((o) => o.familyId),
    ['eater:pasted-cold', 'eater:gloves-supp'],
    '须保留粘贴回填项并仅展示当前底材合法的同阵营古灵候选'
  )

  // ④ SSR 校验：非古灵底材（法杖/戒指）不渲染古灵隐式模块；防具底材（手套）固定渲染焚界者与灭界者双槽
  const server = await withViteServer(t)
  const [
    panelMod,
    { useCraftOptimizerStore: useViteOptStore },
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimizerPanel.vue'),
    server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js'),
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  const renderPanelWithDraft = async (draftPatch) => {
    const p = createSsrPinia()
    setSsrPinia(p)
    const app = createSSRApp({ render: () => h(panelMod.default) })
    app.use(p)
    app.provide(ID_INJECTION_KEY, { prefix: 4096, current: 0 })
    app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
    const s = useViteOptStore()
    Object.assign(s.draft, draftPatch)
    const ctx = {}
    const html = await renderToString(app, ctx)
    return html + Object.values(ctx.teleports || {}).join('')
  }

  const glovesHtml = await renderPanelWithDraft({
    baseId: 'base:raw-hide-gloves',
    baseName: 'Raw Hide Gloves',
    displayBaseName: '生皮手套',
    itemClass: 'Gloves',
    itemLevel: 86,
    explicitTargets: [],
    eldritchTargets: { exarch: null, eater: null }
  })
  assert.match(glovesHtml, /data-affix-module="prefix"/)
  assert.match(glovesHtml, /data-affix-module="suffix"/)
  assert.match(glovesHtml, /data-affix-module="eldritch"/)
  assert.match(glovesHtml, /data-eldritch-slot="exarch"/)
  assert.match(glovesHtml, /data-eldritch-slot="eater"/)
  assert.match(glovesHtml, /焚界者/)
  assert.match(glovesHtml, /灭界者/)
  assert.match(glovesHtml, /搜索古灵隐式效果/)
  assert.match(glovesHtml, /data-testid="prefix-add-trigger"/)
  assert.match(glovesHtml, /data-testid="suffix-add-trigger"/)
  assert.doesNotMatch(glovesHtml, /手动搜索添加显式目标词缀|添加防具古灵隐式目标|暂无前缀目标|暂无后缀目标/)

  for (const nonEldritch of [
    { baseId: 'base:profane-wand', displayBaseName: '亵渎法杖', itemClass: 'Wand' },
    { baseId: 'base:amethyst-ring', displayBaseName: '紫晶戒指', itemClass: 'Ring' }
  ]) {
    const html = await renderPanelWithDraft({
      ...nonEldritch,
      itemLevel: 86,
      explicitTargets: [],
      eldritchTargets: { exarch: null, eater: null }
    })
    assert.doesNotMatch(html, /data-affix-module="eldritch"/, `${nonEldritch.itemClass} 不得展示古灵隐式模块`)
    assert.doesNotMatch(html, /data-eldritch-slot="exarch"/)
  }

  // 源码级契约：彻底移除底部独立添加栏与空态废话
  const panelSource = readFileSync(new URL('../src/domains/crafting/components/CraftOptimizerPanel.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(panelSource, /manual-add-box|manual-eldritch-adder|affix-empty-hint/)
  assert.doesNotMatch(panelSource, /手动搜索添加显式目标词缀|添加防具古灵隐式目标/)

  store.dispose()
})

test('盲审闭环回归（P0-1/P0-2/P1-1/P1-2/P2-1~P2-4）：跨模块古灵可选 itemClass、双服 5 底材全词缀保真、工艺去重、精华倒序修正与边界状态机', async (t) => {
  const { CraftingDataRepository, DEFAULT_INTERNATIONAL_BUILTIN_ROOT } = await import('../electron/modules/crafting/dataRepository.js')
  const {
    buildSideCatalogOptions,
    formatEssenceTierLabel,
    formatTargetTierSelectLabel
  } = await import('../src/domains/crafting/optimizerAffixCatalog.js')

  // P0-1：ipc/crafting.js 对可选 itemClass 使用 safeOptionalId，未传/空串调用均正常返回
  const craftingIpcSrc = readFileSync(new URL('../electron/modules/ipc/crafting.js', import.meta.url), 'utf8')
  assert.match(
    craftingIpcSrc,
    /crafting-search-eldritch-implicit-suggestions[\s\S]*?itemClass:\s*safeOptionalId\(input\.itemClass\)/,
    'crafting-search-eldritch-implicit-suggestions 必须使用 safeOptionalId 处理可选 itemClass'
  )

  const repoCn = new CraftingDataRepository()
  await repoCn.initialize()
  const repoIntl = new CraftingDataRepository({
    builtinRoot: DEFAULT_INTERNATIONAL_BUILTIN_ROOT,
    server: { id: 'international', language: 'en' }
  })
  await repoIntl.initialize()

  // 模拟 ModuleEldritch / CraftItemEditorPanel 不传 itemClass 或传空串调用
  const eldNoClass = await repoCn.searchEldritchImplicitSuggestions({ source: 'exarch', tier: 4, query: '', limit: 50 })
  const eldEmptyClass = await repoCn.searchEldritchImplicitSuggestions({ source: 'eater', tier: 6, itemClass: '', query: '', limit: 50 })
  assert.ok(eldNoClass.items.length > 0, '不传 itemClass 时须正常返回全防具古灵建议')
  assert.ok(eldEmptyClass.items.length > 0, 'itemClass 为空串且 tier=6 时须正常返回古灵建议')
  assert.ok(Array.isArray(eldNoClass.items[0].tiers) && eldNoClass.items[0].tiers.length >= 4, '古灵建议须附带各阶 tierId 与文案以便切阶同步')

  // P0-2 / P1-1 / P1-2：双服 5 底材真实数据探针
  for (const [tag, repo, basesCfg] of [
    ['CN', repoCn, {
      wand: '召集法杖',
      gloves: '生皮手套',
      ring: '紫晶戒指',
      chest: '神圣锁甲',
      jewel: '苍白之凝珠宝',
      qSpell: '法术伤害',
      qFireGem: '火焰法术',
      qManaCost: '非吟唱',
      qColdRes: '冰霜抗性'
    }],
    ['INTL', repoIntl, {
      wand: 'Convoking Wand',
      gloves: 'Rawhide Gloves',
      ring: 'Amethyst Ring',
      chest: 'Sacred Chainmail',
      jewel: 'Ghastly Eye Jewel',
      qSpell: 'Spell Damage',
      qFireGem: 'Fire Spell',
      qManaCost: 'Non-Channelling',
      qColdRes: 'Cold Resistance'
    }]
  ]) {
    // 1) 召集法杖：保留 5 条法伤/召唤/元素伤、6 条元素/召唤 +1 技能石、4 条持续伤害加成，且关键词精准过滤无“搜 A 给 B”
    const wand = repo.searchBases({ query: basesCfg.wand }).items[0]
    assert.ok(wand, `${tag} 应找到 ${basesCfg.wand}`)
    const wandCat = repo.searchModifierCatalog({ baseId: wand.id, itemLevel: 86, query: '' })
    const wandPre = buildSideCatalogOptions({ catalogResult: wandCat, side: 'prefix', itemClass: wand.itemClass })
    const wandSuf = buildSideCatalogOptions({ catalogResult: wandCat, side: 'suffix', itemClass: wand.itemClass })
    const casterMods = wandPre.filter((o) => o.groupId === 'WeaponCasterDamagePrefix' && o.source === 'natural')
    const gemMods = wandPre.filter((o) => o.groupId === 'IncreaseSpecificSocketedGemLevel' && o.source === 'natural')
    const dotMods = wandSuf.filter((o) => o.groupId === 'DamageOverTimeMultiplier' && o.source === 'natural')
    assert.equal(casterMods.length, 5, `${tag} 召集法杖须保留全部 5 条法伤/召唤/元素伤害前缀`)
    assert.equal(gemMods.length, 6, `${tag} 召集法杖须保留全部 6 条 +1 法术/召唤技能石前缀`)
    assert.equal(dotMods.length, 4, `${tag} 召集法杖须保留全部 4 条持续伤害加成后缀`)

    const wandSpellSearch = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: wand.id, itemLevel: 86, query: basesCfg.qSpell }),
      side: 'prefix',
      itemClass: wand.itemClass,
      query: basesCfg.qSpell
    })
    assert.ok(wandSpellSearch.length > 0 && wandSpellSearch[0].text.toLowerCase().includes(basesCfg.qSpell.toLowerCase()), `${tag} 搜「${basesCfg.qSpell}」首位须命中法术伤害而非冰伤`)

    const wandFireGemSearch = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: wand.id, itemLevel: 86, query: basesCfg.qFireGem }),
      side: 'prefix',
      itemClass: wand.itemClass,
      query: basesCfg.qFireGem
    })
    assert.equal(wandFireGemSearch.length, 1, `${tag} 搜「${basesCfg.qFireGem}」须精准命中火焰法术技能石，不得混入召唤生物`)
    assert.match(wandFireGemSearch[0].text, /火焰|Fire/i)

    // 2) 紫晶戒指：保留非引导 -7..-6 魔力消耗且默认最高强度档，且过滤全部元工艺
    const ring = repo.searchBases({ query: basesCfg.ring }).items[0]
    const ringManaSearch = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: ring.id, itemLevel: 86, query: basesCfg.qManaCost }),
      side: 'prefix',
      itemClass: ring.itemClass,
      query: basesCfg.qManaCost
    })
    assert.equal(ringManaSearch.length, 1, `${tag} 紫晶戒指须保留非引导减魔力消耗工艺词缀`)
    assert.match(ringManaSearch[0].text, /-7/, `${tag} 非引导减魔力消耗默认须选中最高档 (-7—-6) 而非 -4`)

    const ringAllSuf = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: ring.id, itemLevel: 86, query: '' }),
      side: 'suffix',
      itemClass: ring.itemClass
    })
    assert.equal(
      ringAllSuf.some((o) => /cannot be changed|cannot roll|up to 3 crafted|不能改变|无法骰出|最多 3 个工艺/i.test(o.text)),
      false,
      `${tag} 紫晶戒指后缀工艺池不得混入元工艺`
    )

    // 3) 生皮手套：无 37 份重复工艺、空查询可见 6 大势力 + 野兽之势、低级单阶点伤仍折叠、精华默认 T7 破空
    const gloves = repo.searchBases({ query: basesCfg.gloves }).items[0]
    const glovesCat = repo.searchModifierCatalog({ baseId: gloves.id, itemLevel: 86, query: '' })
    const glovesPre = buildSideCatalogOptions({ catalogResult: glovesCat, side: 'prefix', itemClass: gloves.itemClass })
    const glovesSuf = buildSideCatalogOptions({ catalogResult: glovesCat, side: 'suffix', itemClass: gloves.itemClass })
    const glovesSufSources = new Set(glovesSuf.map((o) => o.source))
    for (const reqSource of ['natural', 'essence', 'veiled', 'delve', 'beast', 'shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord', 'crafted']) {
      assert.equal(glovesSufSources.has(reqSource), true, `${tag} 生皮手套空查询后缀必须包含 ${reqSource}，不可被重复工艺截断`)
    }
    const glovesPhys = glovesPre.filter((o) => o.groupId === 'PhysicalDamage' && o.source === 'natural')
    assert.equal(glovesPhys.length, 1, `${tag} 同效果低级点伤变体须合并为一条主词缀`)
    assert.doesNotMatch(glovesPhys[0].text, /\b1\s*-\s*2\b/, `${tag} 合并后须保留高等级主词缀而非 1-2 低级变体`)

    const glovesColdCrafted = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: gloves.id, itemLevel: 86, query: basesCfg.qColdRes }),
      side: 'suffix',
      itemClass: gloves.itemClass,
      query: basesCfg.qColdRes
    }).filter((o) => o.source === 'crafted')
    assert.ok(glovesColdCrafted.length >= 1 && glovesColdCrafted.length <= 4, `${tag} 生皮手套搜冰霜抗性工艺词应去重至 1~4 条，实际 ${glovesColdCrafted.length}`)

    const essLife = glovesPre.find((o) => o.source === 'essence' && o.groupId === 'IncreasedLife')
    assert.ok(essLife, `${tag} 生皮手套前缀应包含精华生命词缀`)
    assert.equal(essLife.tier, 7, `${tag} 精华词缀默认必须选中最强 T7 破空精华`)
    assert.equal(essLife.tierBadge, 'T7 破空')
    assert.equal(essLife.availableTiers[0].tier, 7, `${tag} 精华 availableTiers 首位必须为 T7 破空`)
    assert.equal(essLife.availableTiers[essLife.availableTiers.length - 1].tier, 1, `${tag} 精华 availableTiers 末位应为 T1 低语`)
    assert.equal(formatEssenceTierLabel(essLife.availableTiers[0]), 'T7 破空')
    assert.equal(formatTargetTierSelectLabel(essLife, essLife.availableTiers[0]), '≥ T7 破空')

    // 4) 神圣锁甲与苍白之凝珠宝：独立多词家族完整保留
    const chest = repo.searchBases({ query: basesCfg.chest }).items[0]
    const chestPre = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: chest.id, itemLevel: 86, query: '' }),
      side: 'prefix',
      itemClass: chest.itemClass
    })
    assert.ok(chestPre.filter((o) => o.groupId === 'BaseLocalDefencesAndLife' && o.source === 'natural').length >= 2, `${tag} 神圣锁甲混合防御生命词缀不可被误折叠`)

    const jewel = repo.searchBases({ query: basesCfg.jewel }).items[0]
    const jewelSuf = buildSideCatalogOptions({
      catalogResult: repo.searchModifierCatalog({ baseId: jewel.id, itemLevel: 86, query: '' }),
      side: 'suffix',
      itemClass: jewel.itemClass
    })
    assert.ok(jewelSuf.filter((o) => o.groupId === 'AbyssMinionAilmentOnHitChance' && o.source === 'natural').length >= 3, `${tag} 苍白之凝珠宝召唤异常词缀须全部保留`)
  }

  // P1-2 (Store 归一化)、P2-2、P2-3、P2-4 状态机回归
  withStorage(t)
  setActivePinia(createPinia())
  withCraftingApi(t, {
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: () => () => {}
  })
  const store = useCraftOptimizerStore()
  const glovesCn = repoCn.searchBases({ query: '生皮手套' }).items[0]
  store.setBaseSelection(glovesCn, { itemLevel: 86 })

  // P1-2：addManualExplicitTarget 经 normalizeAvailableTiers 后精华仍保持 T7 破空首位
  const glovesCatCn = repoCn.searchModifierCatalog({ baseId: glovesCn.id, itemLevel: 86, query: '' })
  const essLifeCn = buildSideCatalogOptions({ catalogResult: glovesCatCn, side: 'prefix', itemClass: glovesCn.itemClass })
    .find((o) => o.source === 'essence' && o.groupId === 'IncreasedLife')
  const addedEss = store.addManualExplicitTarget({ ...essLifeCn, tierNumber: essLifeCn.tier })
  assert.equal(addedEss.tierNumber, 7)
  assert.equal(addedEss.availableTiers[0].tier, 7, 'normalizeAvailableTiers 不可将精华倒排回 T1 低语')

  // P2-3：取消勾选（enabled: false）的词缀不得屏蔽同 groupId 新词缀候选，且可直接添加同组替代词
  store.toggleExplicitTarget(addedEss.id, false, { autoSync: false })
  const preAfterDisable = buildSideCatalogOptions({
    catalogResult: glovesCatCn,
    side: 'prefix',
    existingTargets: store.prefixTargets,
    itemClass: glovesCn.itemClass
  })
  assert.equal(
    preAfterDisable.some((o) => o.groupId === 'IncreasedLife' && o.source === 'natural'),
    true,
    '取消勾选后的同 groupId 词缀须允许在下拉中重新搜到替代词'
  )
  const natLife = preAfterDisable.find((o) => o.groupId === 'IncreasedLife' && o.source === 'natural')
  store.addManualExplicitTarget({ ...natLife, tierNumber: natLife.tier })
  assert.equal(store.prefixTargets.filter((x) => x.enabled).length, 1)
  assert.equal(store.prefixTargets.find((x) => x.enabled).source, 'natural')

  // P2-4：切换古灵等阶 T2 -> T6 同步更新 tierId 与对应阶文案，不残留旧 T2 tierId
  const exarchSample = eldNoClass.items.find((it) => it.tiers?.some((x) => x.tier === 2) && it.tiers?.some((x) => x.tier === 6))
  const t2 = exarchSample.tiers.find((x) => x.tier === 2)
  const t6 = exarchSample.tiers.find((x) => x.tier === 6)
  store.setEldritchTarget('exarch', {
    enabled: true,
    familyId: exarchSample.familyId,
    tier: 2,
    tierId: t2.tierId,
    text: t2.text,
    tiers: exarchSample.tiers
  })
  assert.equal(store.draft.eldritchTargets.exarch.tierId, t2.tierId)
  store.setEldritchTarget('exarch', { tier: 6 })
  assert.equal(store.draft.eldritchTargets.exarch.tier, 6)
  assert.equal(store.draft.eldritchTargets.exarch.tierId, t6.tierId, '切阶至 T6 必须同步更新为 T6 tierId')
  assert.equal(store.draft.eldritchTargets.exarch.text, t6.text, '切阶至 T6 必须同步更新为 T6 文案')

  // 无 tiers 元数据时切阶也必须清理旧 tierId
  store.setEldritchTarget('eater', { enabled: true, familyId: 'eater:custom', tier: 2, tierId: 'old-t2-id', text: '旧文案' })
  store.setEldritchTarget('eater', { tier: 5 })
  assert.notEqual(store.draft.eldritchTargets.eater.tierId, 'old-t2-id', '无 tiers 缓存时切阶也不得残留旧阶 tierId')
  assert.match(store.draft.eldritchTargets.eater.tierId, /:t5$/)

  // P2-2：锁定起手变体切至势力底或追忆底时清空古灵隐式目标，绝不同时发送冲突的 variant 与 eldritchTargets
  store.setVariantConfig({ kind: 'influenced', influences: ['shaper'] })
  assert.equal(store.draft.eldritchTargets.exarch, null, '切换为势力底必须清空焚界者古灵目标')
  assert.equal(store.draft.eldritchTargets.eater, null, '切换为势力底必须清空灭界者古灵目标')
  assert.deepEqual(store.buildPlanRequestPayload().eldritchTargets, { exarch: null, eater: null })
  assert.deepEqual(store.buildMarketQuoteRequestPayload().eldritchTargets, { exarch: null, eater: null })

  // 即使外部直接写入，activeEldritchTargets 对追忆/势力底也有兜底拦截
  store.setVariantConfig({ kind: 'synthesized', implicits: ['imp:1'] })
  store.draft.eldritchTargets.exarch = { source: 'exarch', enabled: true, familyId: 'exarch:leak', tier: 4, text: 'leak' }
  assert.deepEqual(store.activeEldritchTargets, { exarch: null, eater: null })
  assert.deepEqual(store.buildPlanRequestPayload().eldritchTargets, { exarch: null, eater: null })

  // P2-1：CraftOptimizerPanel.vue 具备 lastQuery 恢复完整古灵列表与切换/重置清理定时器并递增请求序号
  const panelSrc = readFileSync(new URL('../src/domains/crafting/components/CraftOptimizerPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /eldritchUi\[side\]\.lastQuery !== ''/, '古灵聚焦时若上次带关键词过滤必须恢复完整列表')
  assert.match(panelSrc, /function resetEldritchRequests[\s\S]*clearTimeout\(eldritchSearchTimers\[side\]\)[\s\S]*eldritchReqSeqs\[side\] \+= 1/)
  assert.match(panelSrc, /function resetCatalogRequests[\s\S]*clearTimeout\(catalogSearchTimer\)[\s\S]*catalogReqSeq \+= 1/)

  store.dispose()
})

test('目标词缀匹配池前端与 IPC 全链路：默认单池 3/3→3/4、悬浮钉子不减K、多分组增删、同池互斥放宽、珠宝 2/2、官中元工艺拦截与 SSR 卡片渲染', async (t) => {
  const {
    buildSideCatalogOptions,
    isMetaCraftOption
  } = await import('../src/domains/crafting/optimizerAffixCatalog.js')
  const craftingIpcSrc = readFileSync(new URL('../electron/modules/ipc/crafting.js', import.meta.url), 'utf8')
  assert.match(craftingIpcSrc, /function sanitizeTargetPoolsPayload/)
  assert.match(craftingIpcSrc, /function sanitizeExplicitTargetsPoolFields/)
  assert.match(craftingIpcSrc, /crafting-quote-optimizer-market[\s\S]*?targetPools:\s*sanitizedPools/)
  assert.match(craftingIpcSrc, /crafting-start-plan[\s\S]*?targetPools:\s*sanitizedPools/)

  // 1) Item 456 P2 收口：通过 groupId 正则彻底拦截 5 类元工艺（即便国服官中文案与正则不同）
  for (const metaGroup of [
    'ItemGenerationCanHaveMultipleCraftedMods',
    'ItemGenerationCannotChangePrefixes',
    'ItemGenerationCannotChangeSuffixes',
    'ItemGenerationCannotRollAttackAffixes',
    'ItemGenerationCannotRollCasterAffixes'
  ]) {
    assert.equal(
      isMetaCraftOption({ groupId: metaGroup, tier: { text: '官中特殊表述占位文本' } }),
      true,
      `元工艺 groupId=${metaGroup} 必须被 isMetaCraftOption 精准拦截`
    )
  }
  assert.equal(
    isMetaCraftOption({ groupId: 'IncreasedLife', tier: { text: '+55 最大生命' } }),
    false,
    '普通工艺词缀不得被误杀'
  )

  // 2) 同池放宽 groupId：允许同池添加共享 groupId 的不同 modifierId，仅拦截同池重复 modifierId 与已钉必选词 groupId 冲突
  const sameGroupCatalog = {
    groups: [{
      id: 'base',
      label: '基础',
      prefix: [{
        id: 'fam-gem:base',
        familyId: 'fam-gem',
        groupId: 'IncreaseSpecificSocketedGemLevel',
        name: '+1 Gem',
        displayName: '+1 技能石',
        affixType: 'prefix',
        tiers: [
          { id: 't:fire-gem', modifierId: 'mod:fire-gem', goalId: 'g:fire-gem', tier: 1, name: 'T1', displayText: '+1 所有火焰法术技能石等级', requiredLevel: 2, available: true },
          { id: 't:cold-gem', modifierId: 'mod:cold-gem', goalId: 'g:cold-gem', tier: 1, name: 'T1', displayText: '+1 所有冰霜法术技能石等级', requiredLevel: 2, available: true },
          { id: 't:light-gem', modifierId: 'mod:light-gem', goalId: 'g:light-gem', tier: 1, name: 'T1', displayText: '+1 所有闪电法术技能石等级', requiredLevel: 2, available: true }
        ]
      }],
      suffix: []
    }]
  }
  const poolOptsUnpinned = buildSideCatalogOptions({
    catalogResult: sameGroupCatalog,
    side: 'prefix',
    targetPoolId: 'prefix-pool-1',
    allowSameGroupInPool: true,
    existingTargets: [{
      modifierId: 'mod:fire-gem',
      goalId: 'g:fire-gem',
      groupId: 'IncreaseSpecificSocketedGemLevel',
      poolId: 'prefix-pool-1',
      pinned: false,
      enabled: true
    }]
  })
  assert.deepEqual(
    poolOptsUnpinned.map((o) => o.modifierId),
    ['mod:cold-gem', 'mod:light-gem'],
    '同池未钉状态下允许继续选择共享同一 groupId 的其他互斥词缀，仅拦截重复 modifierId'
  )

  const poolOptsPinned = buildSideCatalogOptions({
    catalogResult: sameGroupCatalog,
    side: 'prefix',
    targetPoolId: 'prefix-pool-1',
    allowSameGroupInPool: true,
    existingTargets: [{
      modifierId: 'mod:fire-gem',
      goalId: 'g:fire-gem',
      groupId: 'IncreaseSpecificSocketedGemLevel',
      poolId: 'prefix-pool-1',
      pinned: true,
      enabled: true
    }]
  })
  assert.equal(poolOptsPinned.length, 0, '一旦同 groupId 词缀被钉为必选，其余同组互斥词须立即拦截')

  // 3) Store 默认单池 3/3 → 加第 4 词自动 3/4 → 悬浮钉子切换必选不减 K → 必选冲突拦截
  withStorage(t)
  setActivePinia(createPinia())
  withCraftingApi(t, {
    parseOptimizerTarget: async () => ({
      baseId: 'base:royal-plate',
      baseName: 'Royal Plate',
      displayBaseName: '皇家板甲',
      itemClass: 'BodyArmour',
      itemLevel: 86,
      rarity: 'rare',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        { id: 'p-life', goalId: 'g:life', modifierId: 'm:life', groupId: 'IncreasedLife', minTierId: 't:life1', tierNumber: 1, affixType: 'prefix', name: '最大生命', text: '+120 最大生命', source: 'natural', enabled: true, availableTiers: [{ tierId: 't:life1', tier: 1, text: '+120 最大生命' }] },
        { id: 'p-arm-pct', goalId: 'g:armpct', modifierId: 'm:armpct', groupId: 'DefencesPercent', minTierId: 't:ap1', tierNumber: 1, affixType: 'prefix', name: '护甲提高', text: '护甲提高 100%', source: 'natural', enabled: true, availableTiers: [{ tierId: 't:ap1', tier: 1, text: '护甲提高 100%' }] },
        { id: 'p-arm-flat', goalId: 'g:armflat', modifierId: 'm:armflat', groupId: 'BaseLocalDefences', minTierId: 't:af1', tierNumber: 1, affixType: 'prefix', name: '点护甲', text: '+400 护甲', source: 'natural', enabled: true, availableTiers: [{ tierId: 't:af1', tier: 1, text: '+400 护甲' }] }
      ],
      eldritchTargets: { exarch: null, eater: null },
      unmappedLines: []
    }),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: () => () => {}
  })

  const store = useCraftOptimizerStore()
  await store.parseTargetFromText('稀 有 度: 稀有\n皇家板甲', { autoRun: false })
  assert.equal(store.prefixPools.length, 1, '默认单侧仅初始化 1 个池')
  assert.equal(store.prefixPools[0].targetCount, 3, '粘贴 3 条前缀默认自动 3/3')
  assert.equal(store.prefixPools[0].enabledCount, 3)
  assert.equal(store.prefixTargets.every((x) => x.pinned === false), true, '所有词条默认 pinned: false 归属默认池')

  // 加第 4 条前缀 -> 自动保持 3/4（受单侧上限 3 约束）
  store.addManualExplicitTarget({
    id: 'p-hybrid',
    goalId: 'g:hyb',
    modifierId: 'm:hyb',
    groupId: 'DefencesPercentAndStunRecovery',
    minTierId: 't:hyb1',
    tierNumber: 1,
    affixType: 'prefix',
    name: '复合护甲',
    text: '护甲提高 40% / 眩晕回复提高 15%',
    source: 'natural',
    availableTiers: [{ tierId: 't:hyb1', tier: 1, text: '护甲提高 40% / 眩晕回复提高 15%' }]
  }, { autoSync: false })
  assert.equal(store.prefixPools[0].targetCount, 3, '加第 4 词自动维持 3/4')
  assert.equal(store.prefixPools[0].enabledCount, 4)

  // 钉住 1 条必选 -> targetCount 保持 3 不减 K，自动转为 1 必选 + 3 选 2
  const pinRes = store.toggleTargetPinned('p-life', true, { autoSync: false })
  assert.equal(pinRes.ok, true)
  assert.equal(store.prefixPools[0].targetCount, 3, '钉住 1 条必选后无需手动减 K')
  assert.equal(store.prefixPools[0].pinnedCount, 1)
  assert.equal(store.prefixPools[0].optionalMinCount, 2)

  // 添加一条与未钉词共享 groupId 的互斥词入同池 -> 合法；但若尝试把两条同 groupId 都钉为必选则拦截
  store.addManualExplicitTarget({
    id: 'p-arm-pct-alt',
    goalId: 'g:armpct2',
    modifierId: 'm:armpct2',
    groupId: 'DefencesPercent',
    minTierId: 't:ap2',
    tierNumber: 1,
    affixType: 'prefix',
    name: '护甲变体',
    text: '护甲提高 95%',
    source: 'delve',
    availableTiers: [{ tierId: 't:ap2', tier: 1, text: '护甲提高 95%' }]
  }, { autoSync: false })
  assert.equal(store.prefixTargets.length, 5, '同池应允许加入同 groupId 的不同 modifierId')
  assert.equal(store.toggleTargetPinned('p-arm-pct', true, { autoSync: false }).ok, true)
  const conflictPin = store.toggleTargetPinned('p-arm-pct-alt', true, { autoSync: false })
  assert.equal(conflictPin.ok, false, '同 groupId 第二条词缀设为必选必须被拦截')
  assert.match(conflictPin.reason, /互斥词缀组/)

  // 4) 多分组创建与删除（后缀拆 2 组：三抗选 1 + 攻速/暴伤选 1）
  const createRes = store.createSidePool('suffix')
  assert.equal(createRes.ok, true)
  assert.equal(store.suffixPools.length, 2)
  const sPool1Id = store.suffixPools[0].id
  const sPool2Id = store.suffixPools[1].id

  for (const [id, gid, name] of [['s-fire', 'FireResistance', '火焰抗性'], ['s-cold', 'ColdResistance', '冰霜抗性'], ['s-light', 'LightningResistance', '闪电抗性']]) {
    store.addManualExplicitTarget({
      id, goalId: `g:${id}`, modifierId: `m:${id}`, groupId: gid, minTierId: `t:${id}`,
      tierNumber: 1, affixType: 'suffix', name, text: `+46% ${name}`, source: 'natural',
      availableTiers: [{ tierId: `t:${id}`, tier: 1, text: `+46% ${name}` }]
    }, { autoSync: false, poolId: sPool1Id })
  }
  assert.equal(store.setPoolTargetCount(sPool1Id, 1, { autoSync: false }).ok, true)

  for (const [id, gid, name] of [['s-ias', 'AttackSpeed', '攻击速度'], ['s-crit', 'CritMulti', '暴击伤害加成']]) {
    store.addManualExplicitTarget({
      id, goalId: `g:${id}`, modifierId: `m:${id}`, groupId: gid, minTierId: `t:${id}`,
      tierNumber: 1, affixType: 'suffix', name, text: `${name} +15%`, source: 'natural',
      availableTiers: [{ tierId: `t:${id}`, tier: 1, text: `${name} +15%` }]
    }, { autoSync: false, poolId: sPool2Id })
  }
  assert.equal(store.setPoolTargetCount(sPool2Id, 1, { autoSync: false }).ok, true)
  assert.equal(store.suffixRequiredSlots, 2)
  assert.equal(store.targetValidationWarning, '')

  // 验证 Payload 完整保留 targetPools 与 explicitTargets[].poolId / pinned
  const planPayload = store.buildPlanRequestPayload()
  const quotePayload = store.buildMarketQuoteRequestPayload()
  assert.equal(planPayload.targetPools.length, 3, '应透传 1 个前缀池 + 2 个后缀池')
  assert.equal(quotePayload.targetPools.length, 3)
  assert.deepEqual(planPayload.targetPools.map((p) => p.targetCount), [3, 1, 1])
  assert.equal(planPayload.explicitTargets.find((x) => x.id === 'p-life').pinned, true)
  assert.equal(planPayload.explicitTargets.find((x) => x.id === 's-ias').poolId, sPool2Id)
  assert.equal(quotePayload.explicitTargets.find((x) => x.id === 'p-life').pinned, true)
  assert.equal(quotePayload.explicitTargets.find((x) => x.id === 's-ias').poolId, sPool2Id)

  // 删除后缀第 2 分组 -> 词条合并回主池且自动合法
  assert.equal(store.removeSidePool(sPool2Id, { autoSync: false }).ok, true)
  assert.equal(store.suffixPools.length, 1)
  assert.equal(store.suffixPools[0].enabledCount, 5)

  // 5) 珠宝 2/2 容量上限校验
  store.setBaseSelection({
    id: 'base:crimson-jewel',
    name: 'Crimson Jewel',
    displayName: '赤红珠宝',
    itemClass: 'Jewel',
    maxAffixes: { prefix: 2, suffix: 2 },
    requiredLevel: 1
  })
  assert.deepEqual(store.sideMaxAffixes, { prefix: 2, suffix: 2 })
  for (let i = 1; i <= 3; i += 1) {
    store.addManualExplicitTarget({
      id: `jp-${i}`, goalId: `g:jp-${i}`, modifierId: `m:jp-${i}`, groupId: `JG_${i}`,
      minTierId: `t:jp-${i}`, tierNumber: 1, affixType: 'prefix', name: `珠宝词${i}`, text: `最大生命提高 ${5 + i}%`,
      source: 'natural', availableTiers: [{ tierId: `t:jp-${i}`, tier: 1, text: `最大生命提高 ${5 + i}%` }]
    }, { autoSync: false })
  }
  assert.equal(store.prefixPools[0].targetCount, 2, '珠宝加第 3 词应自动钳在 2/3')
  assert.equal(store.setPoolTargetCount(store.prefixPools[0].id, 3, { autoSync: false }).ok, false, '珠宝单池不可设为 3')
  // 若外部强行写入 targetCount=3，targetValidationWarning 必须拦截
  store.draft.targetPools[0].targetCount = 3
  assert.match(store.targetValidationWarning, /超过当前底材上限 2 条/)
  assert.equal(store.canStartOptimization, false)

  // 6) SSR 渲染验收：单池/多池/钉子/右侧动态 OR + 化石跳过 + 市集 poolFilterWarnings
  const server = await withViteServer(t)
  const [
    panelMod,
    { useCraftOptimizerStore: useViteOptStore },
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimizerPanel.vue'),
    server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js'),
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  const ssrPinia = createSsrPinia()
  setSsrPinia(ssrPinia)
  const app = createSSRApp({ render: () => h(panelMod.default) })
  app.use(ssrPinia)
  app.provide(ID_INJECTION_KEY, { prefix: 8192, current: 0 })
  app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
  const s = useViteOptStore()
  s.setBaseSelection({ id: 'base:royal-plate', name: 'Royal Plate', displayName: '皇家板甲', itemClass: 'BodyArmour', maxAffixes: { prefix: 3, suffix: 3 }, requiredLevel: 84 })
  s.addManualExplicitTarget({ id: 'p1', goalId: 'g:p1', modifierId: 'm:p1', groupId: 'IncreasedLife', minTierId: 't:p1', tierNumber: 1, affixType: 'prefix', name: '最大生命', text: '+120 最大生命', pinned: true, source: 'natural', availableTiers: [{ tierId: 't:p1', tier: 1, text: '+120 最大生命' }] }, { autoSync: false })
  s.addManualExplicitTarget({ id: 'p2', goalId: 'g:p2', modifierId: 'm:p2', groupId: 'DefencesPercent', minTierId: 't:p2', tierNumber: 1, affixType: 'prefix', name: '护甲提高', text: '护甲提高 100%', pinned: false, source: 'natural', availableTiers: [{ tierId: 't:p2', tier: 1, text: '护甲提高 100%' }] }, { autoSync: false })
  s.createSidePool('suffix')
  s.marketQuote = {
    ok: true,
    quoteStatus: 'ok',
    statusMode: 'instant',
    exactBase: true,
    league: 'S31赛季',
    matchedTotal: 5,
    referenceChaos: 1800,
    referenceDivine: 10,
    dcRate: 180,
    sampleCount: 3,
    listings: [],
    tradeUrl: 'https://poe.game.qq.com/trade/search/S31/pool-ok',
    poolFilterWarnings: [{ code: 'composite_mod_approximated', message: '复合词缀已去重仅保留主词条参与 COUNT 筛选' }]
  }
  s.planResult = {
    valid: true,
    phase: 'refined',
    dcRate: 180,
    candidatesEvaluated: 12,
    plans: [{
      candidateId: 'mp-plan-1',
      rank: 1,
      name: '致密化石洗前缀',
      summaryTag: '匹配池 · 化石弃车保帅',
      startingVariant: { kind: 'normal', label: '普通白底' },
      expectedChaos: 900,
      p50Chaos: 720,
      p90Chaos: 1620,
      poolSummary: {
        required: ['≥T1 最大生命'],
        pools: [{ label: '前缀池', side: 'prefix', optionalMinCount: 2, items: ['≥T1 护甲提高', '≥T1 点护甲', '≥T1 复合护甲'] }]
      },
      stages: [{
        stageId: 'st-1',
        stageIndex: 1,
        title: '阶段 1：前缀成型',
        methodLabel: '致密化石重铸',
        actionSummary: '使用致密化石循环重铸前缀',
        poolSkipNotice: '本方案跳过池内【最大生命】，专攻其余 2 条高协同护甲池词',
        dynamicBenchCandidates: ['+(121—150) 护甲', '护甲提高 (75—85)%'],
        successCondition: '必选 + 前缀池 3 选 2 任中即停',
        hitProbability: 0.12,
        expectedAttempts: 8.3,
        expectedChaos: 900
      }],
      shoppingList: [],
      breakEvenNotes: []
    }]
  }
  s.selectedCandidateId = 'mp-plan-1'

  const html = await renderToString(app)
  assert.match(html, /data-testid="prefix-pool-stepper"/, '单池前缀须渲染头部步进器')
  assert.match(html, /data-testid="pin-btn-p1"[\s\S]*?aria-pressed="true"/, '激活态钉子按钮须带 aria-pressed=true')
  assert.match(html, /data-pool-id="suffix-pool-1"/, '后缀多分组态须渲染匹配池 1 子块')
  assert.match(html, /data-testid="plan-pool-summary"/, '右侧详单须展示动态 OR 达标摘要')
  assert.match(html, /data-testid="stage-pool-skip-notice"/, '右侧步骤卡须展示化石跳过池词提示')
  assert.match(html, /本方案跳过池内【最大生命】/)
  assert.match(html, /data-testid="stage-dynamic-bench-notice"/, '右侧步骤卡须展示动态工艺补位清单')
  assert.match(html, /data-testid="market-pool-warnings"/, '市集卡片有告警时须按需展示轻量降级提示')

  store.dispose()
})

test('红队复审 E2E 回归（P0-2 / P1-1 / P1-2 / P2-1 / P2-2 / P2-3）：真实后端输出直连前端 SSR + IPC 恶意清洗 + 合并去重', async (t) => {
  // 1) P1-2: 直接执行真实 sanitizeExplicitTargetsPoolFields / sanitizeTargetPoolsPayload，严防恶意 poolId 逃逸
  const { sanitizeExplicitTargetsPoolFields, sanitizeTargetPoolsPayload } = await import('../electron/modules/ipc/craftingSanitizers.js')
  const sanitizedTargets = sanitizeExplicitTargetsPoolFields([
    { modifierId: 'm1', poolId: '<script>alert(1)</script>', pinned: 'yes' },
    { modifierId: 'm2', poolId: '../../../etc/passwd', pinned: 0 },
    { modifierId: 'm3', poolId: 'prefix-pool-1', pinned: true }
  ])
  assert.equal(sanitizedTargets.length, 3)
  assert.equal('poolId' in sanitizedTargets[0], false, 'XSS 恶意 poolId 必须被彻底剥离，不得经 ...t 逃逸')
  assert.equal(sanitizedTargets[0].pinned, true)
  assert.equal('poolId' in sanitizedTargets[1], false, '路径穿越恶意 poolId 必须被彻底剥离')
  assert.equal(sanitizedTargets[1].pinned, false)
  assert.equal(sanitizedTargets[2].poolId, 'prefix-pool-1')
  assert.equal(sanitizedTargets[2].pinned, true)

  const sanitizedPools = sanitizeTargetPoolsPayload([
    { id: '<img onerror=1>', side: 'prefix', label: '池1', targetCount: 2 }
  ])
  assert.equal(sanitizedPools.length, 1)
  assert.equal(sanitizedPools[0].id, 'prefix-pool-1', '非法 pool.id 应回退安全默认 ID')

  // 2) P2-2: removeSidePool 合并模式必须按 modifierId 去重并保留 pinned=true，同时正确同步分母
  setActivePinia(createPinia())
  const store = useCraftOptimizerStore()
  store.setBaseSelection({
    id: 'base:royal-plate',
    name: 'Royal Plate',
    displayName: '皇家板甲',
    itemClass: 'BodyArmour',
    maxAffixes: { prefix: 3, suffix: 3 },
    requiredLevel: 84
  })
  const s1Id = store.suffixPools[0].id
  const s2Created = store.createSidePool('suffix')
  assert.equal(s2Created.ok, true)
  const s2Id = s2Created.pool.id
  store.addManualExplicitTarget({
    id: 'dup-1', goalId: 'g:fire', modifierId: 'm:fire-res', groupId: 'FireResistance',
    minTierId: 't:fire1', tierNumber: 1, affixType: 'suffix', name: '火焰抗性', text: '+46% 火焰抗性',
    pinned: false, source: 'natural', availableTiers: [{ tierId: 't:fire1', tier: 1, text: '+46% 火焰抗性' }]
  }, { autoSync: false, poolId: s1Id })
  store.addManualExplicitTarget({
    id: 'dup-2', goalId: 'g:fire', modifierId: 'm:fire-res', groupId: 'FireResistance',
    minTierId: 't:fire1', tierNumber: 1, affixType: 'suffix', name: '火焰抗性', text: '+46% 火焰抗性',
    pinned: true, source: 'natural', availableTiers: [{ tierId: 't:fire1', tier: 1, text: '+46% 火焰抗性' }]
  }, { autoSync: false, poolId: s2Id })
  store.addManualExplicitTarget({
    id: 'cold-1', goalId: 'g:cold', modifierId: 'm:cold-res', groupId: 'ColdResistance',
    minTierId: 't:cold1', tierNumber: 1, affixType: 'suffix', name: '冰霜抗性', text: '+46% 冰霜抗性',
    pinned: false, source: 'natural', availableTiers: [{ tierId: 't:cold1', tier: 1, text: '+46% 冰霜抗性' }]
  }, { autoSync: false, poolId: s2Id })
  assert.equal(store.removeSidePool(s2Id, { autoSync: false }).ok, true)
  const mergedFireRows = store.draft.explicitTargets.filter((x) => x.modifierId === 'm:fire-res')
  assert.equal(mergedFireRows.length, 1, '合并分组时相同 modifierId 必须去重')
  assert.equal(mergedFireRows[0].pinned, true, '去重后应保留任一侧的 pinned=true')
  assert.equal(store.suffixPools[0].enabledCount, 2, '去重后分母应精确为 2 而非 3')
  store.dispose()

  // 3) P0-2 / P1-1 / P2-1 / P2-3: 直接调用真实 optimizeFinishedEquipment（零手工改写字段）直连 Vue SSR 渲染！
  const [
    { normalizeCraftingDataset },
    { buildExplicitTargetEntry },
    { optimizeFinishedEquipment },
    { eligibleModifierTiers }
  ] = await Promise.all([
    import('../electron/modules/crafting/model.js'),
    import('../electron/modules/crafting/planner/targetParser.js'),
    import('../electron/modules/crafting/planner/stagedOptimizer.js'),
    import('../electron/modules/crafting/craftState.js')
  ])
  const dataset = normalizeCraftingDataset(
    JSON.parse(readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8'))
  )
  const priceMap = {
    'currency:chaos': 1, 'currency:divine': 180, 'currency:exalted': 14, 'currency:annulment': 8,
    'currency:alteration': 0.15, 'currency:augmentation': 0.05, 'currency:transmutation': 0.02,
    'currency:regal': 0.6, 'currency:alchemy': 0.15, 'currency:scouring': 0.45, 'currency:fracturing': 650,
    'currency:veiled-chaos-orb': 45, 'currency:eldritch-chaos': 32, 'currency:eldritch-exalted': 18,
    'currency:eldritch-annulment': 22, 'currency:lesser-eldritch-ember': 0.6, 'currency:lesser-eldritch-ichor': 0.6,
    'resource:harvest:wild-crystallised-lifeforce': 0.015, 'resource:harvest:vivid-crystallised-lifeforce': 0.018,
    'resource:harvest:primal-crystallised-lifeforce': 0.015, 'resonator:primitive': 1.5,
    'resonator:potent': 3, 'resonator:powerful': 8, 'fossil:dense': 3, 'fossil:pristine': 3
  }
  for (const m of dataset.modifiers) {
    if (m.source === 'essence') {
      for (const tier of m.tiers) {
        if (tier.sourceItem?.id) priceMap[`essence:${tier.sourceItem.id}`] = tier.sourceItem.tier >= 7 ? 4 : 2
      }
    }
  }
  const chest = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags?.includes('str_armour'))
  const natEntries = eligibleModifierTiers(
    dataset, chest, 86,
    { kind: 'normal', influences: [] },
    { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} },
    { sources: ['natural'], affixType: 'prefix' }
  )
  const byM = new Map()
  for (const e of natEntries) {
    if (!byM.has(e.modifier.id)) byM.set(e.modifier.id, { modifier: e.modifier, tiers: [] })
    byM.get(e.modifier.id).tiers.push(e.tier)
  }
  for (const v of byM.values()) v.tiers.sort((a, b) => a.tier - b.tier)
  const mods = [...byM.values()]
  const lifeMod = mods.find((x) => /最大生命/.test(x.tiers[0].text) && !/护甲|闪避|能量护盾|魔力/.test(x.tiers[0].text))
  const armPct = mods.find((x) => /护甲提高/.test(x.tiers[0].text) && !/晕眩|生命|闪避|护盾/.test(x.tiers[0].text))
  const flatArm = mods.find((x) => /\+\(\d+/.test(x.tiers[0].text) && /护甲/.test(x.tiers[0].text) && !/生命|闪避|护盾|%/.test(x.tiers[0].text))
  const hybArm = mods.find((x) => /护甲/.test(x.tiers[0].text) && /晕眩/.test(x.tiers[0].text))
  assert.ok(lifeMod && armPct && flatArm && hybArm)

  // 3a) T4 4选3 防御前缀：自然触发动态 OR poolSummary + 动态工艺补位（dynamicBenchCandidates）
  const mkReal = (entry, idx, tierIdx) => {
    const tier = entry.tiers[Math.min(tierIdx, entry.tiers.length - 1)]
    return {
      ...buildExplicitTargetEntry(dataset, chest, 86, {
        index: idx, modifier: entry.modifier, modifierId: entry.modifier.id, goalId: entry.modifier.goalId,
        minTierId: tier.id, rolledText: tier.text, source: 'natural', enabled: true
      }),
      poolId: 'prefix-pool-1',
      pinned: false
    }
  }
  const realPlanResult = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: chest.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [mkReal(lifeMod, 0, 3), mkReal(armPct, 1, 3), mkReal(flatArm, 2, 3), mkReal(hybArm, 3, 3)],
    targetPools: [{ id: 'prefix-pool-1', side: 'prefix', label: '防御前缀池', targetCount: 3 }]
  }, dataset, priceMap)
  assert.equal(realPlanResult.valid, true)
  assert.ok(realPlanResult.poolSummary?.pools?.length === 1)

  const planWithDynBench = realPlanResult.plans.find((p) => (p.stages || []).some((st) => Array.isArray(st.dynamicBenchCandidates) && st.dynamicBenchCandidates.length > 0))
  assert.ok(planWithDynBench, '真实后端必须产出带 dynamicBenchCandidates 的动态工艺补位方案（P1-1）')

  // 3b) T1 4选3 防御前缀：自然触发致密化石跳过生命（poolSkipNotice）且绝不重复塞入 blockingTip（P2-1）
  const realFossilResult = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: chest.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [mkReal(lifeMod, 0, 0), mkReal(armPct, 1, 0), mkReal(flatArm, 2, 0), mkReal(hybArm, 3, 0)],
    targetPools: [{ id: 'prefix-pool-1', side: 'prefix', label: '防御前缀池', targetCount: 3 }]
  }, dataset, priceMap)
  assert.equal(realFossilResult.valid, true)
  const planWithFossilSkip = realFossilResult.plans.find((p) => (p.stages || []).some((st) => Boolean(st.poolSkipNotice)))
  assert.ok(planWithFossilSkip, '真实后端必须产出带 poolSkipNotice 的致密化石弃车保帅方案')
  const fossilSkipStage = planWithFossilSkip.stages.find((st) => Boolean(st.poolSkipNotice))
  assert.notEqual(fossilSkipStage.blockingTip, fossilSkipStage.poolSkipNotice, 'P2-1: 化石跳过提示不得同时重复塞入 blockingTip')

  const server = await withViteServer(t)
  const [
    panelMod,
    { useCraftOptimizerStore: useViteOptStore },
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimizerPanel.vue'),
    server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js'),
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  const renderRealPlan = async (fullRes, targetPlan, { stripPlanPoolSummary = false } = {}) => {
    const ssrPinia = createSsrPinia()
    setSsrPinia(ssrPinia)
    const app = createSSRApp({ render: () => h(panelMod.default) })
    app.use(ssrPinia)
    app.provide(ID_INJECTION_KEY, { prefix: 9100, current: 0 })
    app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
    const s = useViteOptStore()
    s.setBaseSelection(chest)
    const payload = stripPlanPoolSummary
      ? { ...fullRes, plans: fullRes.plans.map(({ poolSummary: _drop, ...rest }) => rest) }
      : fullRes
    s.planResult = payload
    s.selectedCandidateId = targetPlan.candidateId
    s.marketQuote = {
      ok: true, quoteStatus: 'ok', statusMode: 'instant', exactBase: true, league: 'S31赛季',
      matchedTotal: 4, referenceChaos: 1200, referenceDivine: 6.7, dcRate: 180, sampleCount: 4,
      listings: [], tradeUrl: 'https://poe.game.qq.com/trade/search/S31/real-e2e',
      poolFilterWarnings: [
        { code: 'composite_mod_approximated', message: '复合词缀「护甲提高 / 晕眩回复」已去重仅保留主词条参与 COUNT 筛选' },
        { code: 'unmapped_pool_mod', message: '匹配池内 1 条特殊词缀无法映射至官方市集，已自动忽略' }
      ]
    }
    const html = await renderToString(app)
    s.dispose()
    return html
  }

  // 验证 P0-2（含仅顶层 planResult.poolSummary 回退）+ P1-1 动态工艺补位真实渲染
  const htmlDyn = await renderRealPlan(realPlanResult, planWithDynBench, { stripPlanPoolSummary: true })
  assert.match(htmlDyn, /data-testid="plan-pool-summary"/, 'P0-2: 真实后端 poolSummary（requiredLabels/candidateLabels）在顶层回退时须真实渲染')
  assert.match(htmlDyn, /4 选 3 任中即停/, 'P0-2: 动态 OR 摘要文案须包含真实后端的「4 选 3 任中即停」')
  assert.match(htmlDyn, /data-testid="stage-dynamic-bench-notice"/, 'P1-1: 真实后端动态工艺补位阶段须真实渲染补位提示条')
  assert.match(htmlDyn, /data-testid="market-pool-warnings"/, 'P2-3: 市集多条告警须真实渲染')
  assert.match(htmlDyn, /共 2 项/, 'P2-3: 多条市集告警须标明共 2 项并支持悬浮查看全部')

  // 验证 P2-1：化石跳过提示仅出现 1 次，且不误标为「前置阻塞技巧」
  const htmlSkip = await renderRealPlan(realFossilResult, planWithFossilSkip)
  assert.match(htmlSkip, /data-testid="stage-pool-skip-notice"/, '真实化石弃车保帅方案须渲染化石取舍提示')
  const skipMatches = htmlSkip.match(/本方案跳过池内【/g) || []
  assert.equal(skipMatches.length, 1, `P2-1: 化石跳过提示应仅渲染 1 次，实际出现 ${skipMatches.length} 次`)
})

test('红队 P1-1：loadPrices(refreshIfEmpty) 排除 vendor-fallback 防止屏蔽首次行情刷新', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())
  let refreshCalled = 0
  withCraftingApi(t, {
    getPrices: async () => ({
      fetchedAt: 0,
      serverId: 'cn',
      isolated: false,
      league: 'S31',
      dcRate: null,
      records: [
        { resourceId: 'currency:chaos', chaosValue: 1, valid: true, source: 'fixed-chaos' },
        { resourceId: 'currency:blessed', chaosValue: 0.3, valid: true, source: 'vendor-fallback', priceSource: 'vendor-fallback' }
      ],
      overrides: {},
      overrideAnomalies: [],
      warning: ''
    }),
    refreshPrices: async () => {
      refreshCalled += 1
      return {
        fetchedAt: Date.now(),
        serverId: 'cn',
        isolated: false,
        league: 'S31',
        dcRate: 350,
        records: [
          { resourceId: 'currency:chaos', chaosValue: 1, valid: true, source: 'fixed-chaos' },
          { resourceId: 'currency:divine', chaosValue: 350, valid: true, source: 'remote' }
        ],
        overrides: {},
        overrideAnomalies: [],
        warning: ''
      }
    }
  })

  const store = useCraftOptimizerStore()
  const snap = await store.loadPrices({ refreshIfEmpty: true })
  assert.equal(refreshCalled, 1, '仅含 fixed-chaos 与 vendor-fallback 时必须仍触发首次行情刷新')
  assert.equal(snap.dcRate, 350)
  store.dispose()
})

test('目标成品设定预设：保存/加载/覆盖/重命名/删除与重启后本地持久化完整保真', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  const store = useCraftOptimizerStore()
  await store.parseTargetFromText('Rarity: Rare\nProfane Wand', { autoRun: false }).catch(() => {})
  store.draft = normalizeParsedTargetDraft(sampleParsedDraft())
  store.setItemLevel(85, { autoSync: false })
  store.setVariantMode('locked', { autoSync: false })
  store.setVariantConfig({ kind: 'fractured', fracturedTierId: 'tier:spell-dmg-1' }, { autoSync: false })
  store.toggleTargetPinned('t-all-spell', true, { autoSync: false })
  store.createSidePool('suffix', { label: '功能后缀池' })
  store.setPoolTargetCount('suffix-pool-1', 1, { autoSync: false })
  store.setEldritchTarget('exarch', {
    enabled: true,
    familyId: 'exarch:max-cold-res',
    tier: 5,
    tierId: 'exarch:t5',
    text: '+2% 冰霜抗性上限'
  }, { autoSync: false })
  store.setBaseCostInput('clean', { amount: 25, unit: 'C' }, { autoSync: false })
  store.setBaseCostInput('fractured', { amount: 4.5, unit: 'D' }, { autoSync: false })
  store.setBaseCostInput('dustPer10k', { amount: 12, unit: 'C' }, { autoSync: false })

  // 1) 保存为命名预设
  const saved = store.savePreset('亵渎法杖 · 召魔毕业')
  assert.equal(saved.ok, true)
  assert.equal(saved.preset.name, '亵渎法杖 · 召魔毕业')
  assert.equal(store.presets.length, 1)
  assert.equal(store.activePresetId, saved.preset.id)

  // 2) 模拟重启：清空当前状态并重建全新 Pinia 实例，验证从本地持久化恢复列表且绝不产生幽灵 activePresetId（P1-1）
  store.dispose()
  setActivePinia(createPinia())
  const restartedStore = useCraftOptimizerStore()
  assert.equal(restartedStore.presets.length, 1, '重启后应保留已保存预设列表')
  assert.equal(restartedStore.presets[0].name, '亵渎法杖 · 召魔毕业')
  assert.equal(restartedStore.draft.baseId, '', '重启冷启动时 draft 为空')
  assert.equal(restartedStore.activePresetId, '', 'P1-1 回归：冷启动 draft 为空时 activePresetId 必须为空，严禁幽灵选中态导致单预设无法点击加载或误覆盖')

  const loaded = await restartedStore.applyPreset(saved.preset.id)
  assert.equal(loaded.ok, true)
  assert.equal(restartedStore.activePresetId, saved.preset.id, '显式加载预设后 activePresetId 才与当前 draft 对齐')
  assert.equal(restartedStore.draft.baseId, 'base:profane-wand')
  assert.equal(restartedStore.draft.itemLevel, 85)
  assert.equal(restartedStore.draft.variantMode, 'locked')
  assert.equal(restartedStore.draft.variant.kind, 'fractured')
  assert.equal(restartedStore.draft.variant.fracturedTierId, 'tier:spell-dmg-1')
  assert.equal(restartedStore.draft.explicitTargets.find((x) => x.id === 't-all-spell')?.pinned, true)
  assert.equal(restartedStore.draft.targetPools.some((p) => p.label === '功能后缀池'), true)
  assert.equal(restartedStore.draft.eldritchTargets.exarch?.tier, 5)
  assert.equal(restartedStore.baseCostInputs.clean.amount, 25)
  assert.equal(restartedStore.baseCostInputs.fractured.amount, 4.5)
  assert.equal(restartedStore.baseCostInputs.fractured.unit, 'D')
  assert.equal(restartedStore.baseCostInputs.dustPer10k.amount, 12)
  assert.equal(restartedStore.bases.some((b) => b.id === 'base:profane-wand'), true, '加载预设后底材下拉应包含该底材')

  // 2b) P2-1 回归：本地存储写入失败（如 QuotaExceededError）时 savePreset / renamePreset / deletePreset 必须返回失败并完整回滚内存态
  const failingStorage = {
    available: () => true,
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError') },
    removeItem: () => {}
  }
  const failSave = restartedStore.savePreset('写入失败新预设', { storage: failingStorage })
  assert.equal(failSave.ok, false, '新建预设写入失败应返回 ok: false')
  assert.equal(restartedStore.presets.length, 1, '新建写入失败后 presets 必须回滚')
  assert.equal(restartedStore.activePresetId, saved.preset.id, '新建写入失败后 activePresetId 必须回滚')

  const failOverwrite = restartedStore.savePreset('写入失败覆盖名', { overwriteId: saved.preset.id, storage: failingStorage })
  assert.equal(failOverwrite.ok, false, '覆盖预设写入失败应返回 ok: false')
  assert.equal(restartedStore.presets[0].name, '亵渎法杖 · 召魔毕业', '覆盖写入失败后原预设名必须回滚')

  const failRename = restartedStore.renamePreset(saved.preset.id, '写入失败重命名', { storage: failingStorage })
  assert.equal(failRename.ok, false, '重命名写入失败应返回 ok: false')
  assert.equal(restartedStore.presets[0].name, '亵渎法杖 · 召魔毕业', '重命名写入失败后原预设名必须回滚')

  const failDelete = restartedStore.deletePreset(saved.preset.id, { storage: failingStorage })
  assert.equal(failDelete.ok, false, '删除写入失败应返回 ok: false')
  assert.equal(restartedStore.presets.length, 1, '删除写入失败后预设列表必须回滚')
  assert.equal(restartedStore.activePresetId, saved.preset.id, '删除写入失败后 activePresetId 必须回滚')

  // 2c) P2-4 回归：势力底材快照无论传入何种 variantMode 必须强制归一化为 locked；且性价比模式开关随预设保存还原
  restartedStore.setValueMode(true, { autoSync: false })
  restartedStore.setVariantConfig({ kind: 'influenced', influences: ['shaper'] }, { autoSync: false })
  restartedStore.draft.variantMode = 'auto'
  const infSaved = restartedStore.savePreset('塑界势力性价比预设')
  assert.equal(infSaved.ok, true)
  assert.equal(infSaved.preset.snapshot.draft.variantMode, 'locked', 'P2-4 回归：influenced 变体快照必须强制锁定 variantMode=locked')
  assert.equal(infSaved.preset.snapshot.valueMode, true, '性价比模式开关应随预设快照持久化')
  restartedStore.setValueMode(false, { autoSync: false })
  await restartedStore.applyPreset(infSaved.preset.id)
  assert.equal(restartedStore.valueMode, true, '加载预设后应准确还原性价比模式开关')
  restartedStore.deletePreset(infSaved.preset.id)
  await restartedStore.applyPreset(saved.preset.id)
  assert.equal(restartedStore.valueMode, false, '切换回普通预设后应还原 valueMode=false')

  // 3) 覆盖更新与重命名
  restartedStore.setItemLevel(86, { autoSync: false })
  const overwritten = restartedStore.savePreset('', { overwriteId: saved.preset.id })
  assert.equal(overwritten.ok, true)
  assert.equal(overwritten.preset.snapshot.draft.itemLevel, 86)

  const renamed = restartedStore.renamePreset(saved.preset.id, '亵渎法杖 · iLvl86 终版')
  assert.equal(renamed.ok, true)
  assert.equal(restartedStore.presets[0].name, '亵渎法杖 · iLvl86 终版')

  // 4) 删除并验证持久化同步移除
  const deleted = restartedStore.deletePreset(saved.preset.id)
  assert.equal(deleted.ok, true)
  assert.equal(restartedStore.presets.length, 0)
  assert.equal(restartedStore.activePresetId, '')
  restartedStore.dispose()

  setActivePinia(createPinia())
  const afterDeleteStore = useCraftOptimizerStore()
  assert.equal(afterDeleteStore.presets.length, 0, '删除预设后重启不应再出现')
  afterDeleteStore.dispose()
})

test('步骤详单多步说明（①②③…）拆行解析与 SSR 逐行列表渲染', async (t) => {
  const parsedSteps = splitStageStepLines('① 胚子 A：改造洗出 +1 全法术；② 胚子 B：洗出召唤伤害；③ 放入君锋镇重铸台随机合成')
  assert.equal(parsedSteps.lead, '')
  assert.deepEqual(parsedSteps.steps, [
    { marker: '①', text: '胚子 A：改造洗出 +1 全法术' },
    { marker: '②', text: '胚子 B：洗出召唤伤害' },
    { marker: '③', text: '放入君锋镇重铸台随机合成' }
  ])

  const parsedWithLead = splitStageStepLines('为保护非破裂后缀，严禁使用加密混沌石：① 先上锁前花园重铸；② 满前缀后点加密崇高石')
  assert.equal(parsedWithLead.lead, '为保护非破裂后缀，严禁使用加密混沌石：')
  assert.equal(parsedWithLead.steps.length, 2)
  assert.equal(parsedWithLead.steps[0].marker, '①')
  assert.equal(parsedWithLead.steps[1].marker, '②')

  const singleLine = splitStageStepLines('使用改造石循环洗出目标词缀')
  assert.equal(singleLine.steps.length, 0)
  assert.equal(singleLine.plain, '使用改造石循环洗出目标词缀')

  const server = await withViteServer(t)
  const [
    pathsMod,
    { useCraftOptimizerStore: useViteOptimizerStore },
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/components/CraftOptimalPathCards.vue'),
    server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js'),
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  const pinia = createSsrPinia()
  setSsrPinia(pinia)
  const store = useViteOptimizerStore()
  store.planResult = {
    valid: true,
    phase: 'refined',
    dcRate: 180,
    plans: [{
      candidateId: 'multi-step-plan',
      rank: 1,
      expectedChaos: 1200,
      p50Chaos: 900,
      p90Chaos: 2200,
      stages: [{
        stageId: 'recomb-1',
        stageIndex: 1,
        title: '阶段 1：重铸台合成',
        methodLabel: '君锋镇重铸台',
        actionSummary: '① 胚子 A：准备纯净 3 前缀；② 胚子 B：准备破裂底材；③ 放入重铸台执行随机合成',
        successCondition: '① 保留全部 3 条前缀；② 空出 1 条后缀用于工艺收尾',
        failureFallback: '① 选中破裂底未齐 3 前：降蓝重洗；② 选中白底但保住 3 前：补购破裂底复用',
        expectedChaos: 1200,
        hitProbability: 0.15,
        expectedAttempts: 6.67,
        costsPerAttempt: []
      }],
      shoppingList: [],
      breakEvenNotes: []
    }]
  }
  store.selectedCandidateId = 'multi-step-plan'

  const app = createSSRApp({ render: () => h(pathsMod.default) })
  app.use(pinia)
  app.provide(ID_INJECTION_KEY, { prefix: 4096, current: 0 })
  app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
  const html = await renderToString(app)

  assert.match(html, /data-testid="stage-action-steps"/, '操作说明多步 ①②③ 应渲染为独立分步列表')
  assert.match(html, /data-testid="stage-success-steps"/, '达标推进多步 ①② 应渲染为独立分步列表')
  assert.match(html, /data-testid="stage-fallback-steps"/, '失败回退多步 ①② 应渲染为独立分步列表')
  assert.equal((html.match(/class="stage-substep-item"/g) || []).length, 7, '3 步操作 + 2 步达标 + 2 步回退 = 7 个独立分行条目')
})
