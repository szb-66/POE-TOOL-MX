import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import { buildAtlasGraph } from '../src/utils/atlasTree/index.js'
import {
  buildChallengeGuidePlan,
  createLockedPlanSnapshot,
  EXPANDABLE_OPTIONAL_CHALLENGE_INDICES,
  resolveExpandableOptionalSubItems
} from '../shared/challengePlanner.js'
import {
  BOSS_TICKET_EXCHANGE_SLUGS,
  CH28_LEAGUE_BOSSES,
  CH34_PINNACLE_BOSSES,
  CH39_UBER_BOSSES,
  OLROTH_LOGBOOK_BOSS_STAT_ID,
  buildBossTicketQueryPayload,
  formatChallengePickItemPrice,
  formatChallengeBossTicketPrice,
  getCurrencyExchangeFallbackTooltip
} from '../shared/challengeMarketSpecs.js'
import { ChallengeMarketQueryService } from '../electron/modules/challenges/marketQueryService.js'
import { useAtlasTreeStore } from '../src/stores/atlasTree.js'
import { CHALLENGES_STORAGE_KEY, useChallengesStore } from '../src/stores/challenges.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8')
)
const RULES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8')
)
const ATLAS_GRAPH = buildAtlasGraph(
  JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
)

const BASE_THREAD_PRICES = {
  ritual: { chaosValue: 2 },
  ultimatum: { chaosValue: 5 },
  incursion: { chaosValue: 1.5 },
  expedition: { chaosValue: 2 },
  breach: { chaosValue: 3 },
  legion: { chaosValue: 3 },
  betrayal: { chaosValue: 1.5 },
  blight: { chaosValue: 1.5 },
  bestiary: { chaosValue: 4 },
  abyss: { chaosValue: 2.5 }
}

function createMemoryStorage(initial = null) {
  const map = new Map()
  if (initial) map.set(CHALLENGES_STORAGE_KEY, JSON.stringify(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear()
  }
}

function makeBaseDoneExcept(openIndices) {
  const openSet = new Set(openIndices)
  const map = {}
  for (const ch of CATALOG.challenges) {
    if (openSet.has(ch.index)) continue
    map[String(ch.index)] = {
      completed: true,
      current: ch.requiredCount,
      target: ch.requiredCount
    }
  }
  return map
}

function makeListingEntry(id, amount, currency = 'chaos', { seller = `seller_${id}`, itemName = '测试物品' } = {}) {
  return {
    id,
    item: { name: itemName, typeLine: '底材' },
    listing: {
      method: 'securable',
      indexed: '2027-01-01T12:00:00Z',
      hideout_token: `ht_${id}`,
      whisper_token: `wt_${id}`,
      whisper: `@${seller} buy`,
      account: { name: seller, lastCharacterName: `${seller}_char` },
      price: { amount, currency }
    }
  }
}

function captureLockedFingerprint(plan) {
  return {
    boardGroups: (plan.boardGroups || []).map((g) => ({
      id: g.id,
      order: g.order,
      waveIds: [...(g.waveIds || [])],
      nodeIds: g.atlasPlan ? [...g.atlasPlan.allocatedNodeIds] : null
    })),
    waves: (plan.waves || []).map((w) => ({
      id: w.id,
      order: w.order,
      mappingOrder: w.mappingOrder,
      targetedOrder: w.targetedOrder,
      boardGroupId: w.boardGroupId,
      targets: (w.targets || []).map((t) => ({
        challengeIndex: t.challengeIndex,
        role: t.role,
        subIds: (t.subItems || []).map((s) => s.id)
      }))
    }))
  }
}

test('Item 853-1: L1 价格感知选优覆盖 #28 / #21 / #23 / #34 / #39 / #22 / #15，彻底防天价萨瑞斯硬绑', () => {
  // 1. 静态规则校验：28.11 与 21.6 难度上调，文案不再把漆黑巴雅写成便宜门票
  const rule28 = RULES.rules.find((r) => r.index === 28)
  const rule21 = RULES.rules.find((r) => r.index === 21)
  assert.equal(rule28.subRules.find((s) => s.subId === '28.11')?.difficulty, 4)
  assert.equal(rule28.subRules.find((s) => s.subId === '28.10')?.difficulty, 2)
  assert.equal(rule28.subRules.find((s) => s.subId === '28.9')?.difficulty, 3)
  assert.equal(rule21.subRules.find((s) => s.subId === '21.6')?.difficulty, 4)
  assert.doesNotMatch(rule28.tipCn, /法瑞尔、欧莱娜、卡塔莉娜、迷雾之王、萨瑞斯/)
  assert.doesNotMatch(rule21.tipCn, /买「漆黑巴雅」击败萨瑞斯\(同步 #28\.11\)最快/)

  // 2. 无 L1 价格兜底（离线）：#28 不选 28.11 萨瑞斯，#21 优先免费愿景/印记不选 21.6，#23 不盲目跳过 23.16 阿尔伦神柱
  const offlinePlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_THREAD_PRICES,
    subItemPrices: null,
    atlasBudget: 150,
    lang: 'zh'
  })
  assert.equal(offlinePlan.selectedChoices[28].includes('28.11'), false, '离线兜底 #28 绝不可选天价 28.11 萨瑞斯')
  assert.equal(offlinePlan.selectedChoices[21].includes('21.6'), false, '离线兜底 #21 必须优先零成本免费愿景/印记，绝不强塞 21.6')
  assert.equal(offlinePlan.selectedChoices[23].includes('23.16'), true, '离线兜底 #23 不应盲目跳过 23.16 阿尔伦神柱')
  assert.equal(offlinePlan.selectedChoices[23].includes('23.17'), false, '离线兜底 #23 应避开 23.17 多里亚尼迷城')
  assert.equal(offlinePlan.selectedChoices[23].includes('23.18'), false, '离线兜底 #23 应避开 23.18 宗师大厅')

  // 3. 接入真实 L1 价格：#28 4/7 场景下自动剔除 ~4945 C 萨瑞斯并选出最便宜的 28.8 / 28.10 / 28.9 / 28.3
  const subItemPrices = {
    // #28 & #21.6
    '21.6': 4945,
    '28.11': 4945,
    '28.8': 18,
    '28.10': 20.9,
    '28.9': 35,
    '28.3': 40,
    '28.4': 65,
    '28.2': 120,
    '28.12': 240,
    // #23: 让 23.11 / 23.13 / 23.15 昂贵，23.16 阿尔伦神柱仅 4 C
    '23.1': 3, '23.2': 4, '23.3': 5, '23.4': 4, '23.5': 6,
    '23.6': 5, '23.7': 8, '23.8': 5, '23.9': 6, '23.10': 4,
    '23.11': 110, '23.12': 6, '23.13': 95, '23.14': 5, '23.15': 85,
    '23.16': 4, '23.17': 15, '23.18': 20,
    // #39: 让三化形 39.8/39.9/39.10 便宜 (40~50 C)，裂界/脑层/塑界很贵 (420~500 C)
    '39.1': 260, '39.2': 450, '39.3': 380, '39.4': 220, '39.5': 240,
    '39.6': 480, '39.7': 420, '39.8': 40, '39.9': 45, '39.10': 50,
    // #34: 让 34.1/34.4 最便宜，34.2/34.6/34.7 很贵
    '34.1': 25, '34.2': 260, '34.3': 220, '34.4': 30, '34.5': 190,
    '34.6': 300, '34.7': 280, '34.8': 60, '34.9': 70, '34.10': 75,
    // #22: 让征服者头颅 22.9~22.12 与梦魇内脏 22.13~22.16 极便宜 (2 C)，塑界/裂界头颅偏贵 (35 C)
    '22.1': 35, '22.2': 36, '22.3': 37, '22.4': 38,
    '22.5': 35, '22.6': 36, '22.7': 37, '22.8': 38,
    '22.9': 2, '22.10': 2, '22.11': 2, '22.12': 2,
    '22.13': 1.5, '22.14': 1.5, '22.15': 1.5, '22.16': 1.5, '22.17': 60,
    // #15: 15.1~15.12 极便宜，15.13~15.17 很贵（其中故意把 15.12 设贵、15.13 设便宜验证价格主导）
    '15.1': 0.1, '15.2': 0.2, '15.3': 0.3, '15.4': 0.2, '15.5': 0.1,
    '15.6': 0.5, '15.7': 2, '15.8': 0.4, '15.9': 1, '15.10': 4,
    '15.11': 0.5, '15.12': 300, '15.13': 3, '15.14': 400, '15.15': 500,
    '15.16': 2000, '15.17': 50000
  }

  const pricedPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([15, 21, 22, 23, 28, 34, 39]),
          '28': { completed: false, current: 4, target: 7 }
        },
        subItems: {
          '28.1': { completed: true, current: 1, target: 1 },
          '28.2': { completed: true, current: 1, target: 1 },
          '28.4': { completed: true, current: 1, target: 1 },
          '28.7': { completed: true, current: 1, target: 1 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_THREAD_PRICES,
    subItemPrices,
    atlasBudget: 150,
    lang: 'zh'
  })

  // #28 剩余需选 3 个：应选最便宜的 28.8(18C) / 28.10(20.9C) / 28.3(40C) 或 28.9(35C)，绝不选 28.11(4945C)
  const sel28 = pricedPlan.selectedChoices[28]
  assert.equal(sel28.length, 3)
  assert.equal(sel28.includes('28.11'), false, '#28 接入 L1 价格后 4945C 萨瑞斯必须掉队')
  assert.equal(sel28.includes('28.10'), true, '#28 应选中仅 20.9C 的 28.10 秽生托沃与秽生艾许')
  assert.equal(sel28.includes('28.8'), true, '#28 应选中仅 18C 的 28.8 法瑞尔')

  // #21 绝不把 4945C 的 21.6 压过免费愿景/印记
  const sel21 = pricedPlan.selectedChoices[21]
  assert.equal(sel21.length, 3)
  assert.equal(sel21.includes('21.6'), false, '#21 绝不可让 4945C 的 21.6 压过零成本免费愿景/印记')

  // #23 应选中 4C 的 23.16 阿尔伦神柱，并自动跳过最贵的 3 张 (23.11 / 23.13 / 23.15)
  const sel23 = pricedPlan.selectedChoices[23]
  assert.equal(sel23.length, 15)
  assert.equal(sel23.includes('23.16'), true, '#23 应选中便宜的 23.16 阿尔伦神柱')
  assert.equal(sel23.includes('23.11'), false, '#23 应跳过昂贵的 23.11 维克塔广场')
  assert.equal(sel23.includes('23.13'), false, '#23 应跳过昂贵的 23.13 幽秘博物馆')
  assert.equal(sel23.includes('23.15'), false, '#23 应跳过昂贵的 23.15 暮光古庙')

  // #39 应选最便宜的三化形 (39.8/39.9/39.10)，#34 应自动免费承接这 3 项 + 最便宜的 2 项 (34.1/34.4)
  assert.deepEqual([...pricedPlan.selectedChoices[39]].sort(), ['39.10', '39.8', '39.9'])
  assert.deepEqual([...pricedPlan.selectedChoices[34]].sort(), ['34.1', '34.10', '34.4', '34.8', '34.9'])

  // #22 应选最便宜的 4 个征服者头颅 (22.9~22.12) 与 4 个廉价梦魇内脏 (22.13~22.16)
  assert.deepEqual(
    [...pricedPlan.selectedChoices[22]].sort(),
    ['22.10', '22.11', '22.12', '22.13', '22.14', '22.15', '22.16', '22.9']
  )

  // #15 应选便宜的 15.13(3C) 而跳过异常涨价的 15.12(300C)
  assert.equal(pricedPlan.selectedChoices[15].includes('15.13'), true)
  assert.equal(pricedPlan.selectedChoices[15].includes('15.12'), false)
})

test('Item 853-2: getL1Overview(plannerSubItemPrices) 零官服请求，Store 严守 lockedPlan 不变量且离线零报错', async () => {
  let searchCallCount = 0
  const mockTradeClient = {
    async search() {
      searchCallCount += 1
      throw new Error('严禁自动触发官服查价请求')
    }
  }
  const makeCatalog = (exactByName, uniqueMaps) => ({
    provider: 'test-l1',
    chaosPerDivine: 150,
    updatedAt: '2027-01-02T00:00:00Z',
    indexes: { exactByName, uniques: {}, uniqueMaps, maps: {}, gems: {} }
  })

  // 双服 L1 规划器子项价格提取均 0 官服请求
  const cnSvc = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: mockTradeClient,
    cnPriceDbProvider: {
      getCachedCatalogSync: () => makeCatalog(
        { '虫脑腺体': { chaosValue: 20.9 }, '漆黑巴雅': { chaosValue: 4945 }, '神圣之花': { chaosValue: 40 }, '先祖秘藏日志': { chaosValue: 15 } },
        { '阿尔伦神柱': [{ name: '阿尔伦神柱', chaosValue: 4, corrupted: false }] }
      )
    }
  })
  const cnL1 = await cnSvc.getL1Overview({ plannerSubItemPrices: true })
  assert.equal(cnL1.ok, true)
  assert.equal(cnL1.subItemPrices['28.10'], 20.9)
  assert.equal(cnL1.subItemPrices['28.11'], 4945)
  assert.equal(cnL1.subItemPrices['21.6'], 4945)
  assert.equal(cnL1.subItemPrices['23.16'], 4)
  assert.equal(cnL1.subItemPrices['28.6'], undefined, '28.6 欧罗什有首领词缀过滤，不可误把白板日志价 15C 当 L1 价')
  assert.equal(searchCallCount, 0)

  const intlSvc = new ChallengeMarketQueryService({
    server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
    tradeClient: mockTradeClient,
    poeNinjaPriceProvider: {
      getCachedCatalogSync: () => makeCatalog(
        { 'hivebrain gland': { chaosValue: 19 }, 'the black barya': { chaosValue: 4100 } },
        { 'pillars of arun': [{ name: 'Pillars of Arun', chaosValue: 3, corrupted: false }] }
      )
    }
  })
  const intlL1 = await intlSvc.getL1Overview({ plannerSubItemPrices: true, lang: 'en' })
  assert.equal(intlL1.ok, true)
  assert.equal(intlL1.subItemPrices['28.10'], 19)
  assert.equal(intlL1.subItemPrices['21.6'], 4100)
  assert.equal(intlL1.subItemPrices['23.16'], 3)
  assert.equal(searchCallCount, 0)

  // Store 锁定红线验证：已有 lockedPlan 时刷新 L1 价格 / 勾选展开子项直到完成 7/7 绝不改动锁定计划；
  // 离线 L1 报错时优雅回退零异常；用户二次确认「重排顺序」才用新 L1 价格重新选优
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  // 构造旧锁定快照（故意将 #28 固化为 28.3 / 28.8 / 28.11，模拟老用户锁定快照）
  const basePlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([28, 34]),
          '28': { completed: false, current: 4, target: 7 }
        },
        subItems: {
          '28.1': { completed: true, current: 1, target: 1 },
          '28.2': { completed: true, current: 1, target: 1 },
          '28.4': { completed: true, current: 1, target: 1 },
          '28.7': { completed: true, current: 1, target: 1 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_THREAD_PRICES,
    atlasBudget: 150
  })
  const oldSnapshot = createLockedPlanSnapshot(basePlan)
  const wave6 = oldSnapshot.waves.find((w) => w.id === 'wave_unique_and_league_bosses')
  const t28 = wave6.targets.find((t) => t.challengeIndex === 28)
  t28.subIds = ['28.3', '28.8', '28.11']

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage({
      schemaVersion: 1,
      syncedData: {
        challenges: {
          ...makeBaseDoneExcept([28, 34]),
          '28': { completed: false, current: 4, target: 7 }
        },
        subItems: {
          '28.1': { completed: true, current: 1, target: 1 },
          '28.2': { completed: true, current: 1, target: 1 },
          '28.4': { completed: true, current: 1, target: 1 },
          '28.7': { completed: true, current: 1, target: 1 }
        },
        atlasPoints: 150
      },
      manualOverrides: { challenges: {}, subItems: {} },
      lockedPlan: oldSnapshot
    }),
    skipAutoMarketLoad: true
  })

  const fpBefore = captureLockedFingerprint(store.plan)
  assert.deepEqual(
    store.plan.waves.find((w) => w.id === 'wave_unique_and_league_bosses').targets.find((t) => t.challengeIndex === 28).subItems.map((s) => s.id),
    ['28.3', '28.8', '28.11']
  )

  // 1) 离线/报错时 loadSubItemL1Prices 零报错回退
  await store.loadSubItemL1Prices({
    force: true,
    l1Impl: async () => { throw new Error('offline') }
  })
  assert.deepEqual(captureLockedFingerprint(store.plan), fpBefore)

  // 2) 成功刷新 L1 价格时绝不改动 lockedPlan
  await store.loadSubItemL1Prices({
    force: true,
    l1Impl: async () => ({
      ok: true,
      subItemPrices: { '28.10': 20.9, '28.9': 35, '28.3': 40, '28.8': 18, '28.11': 4945 }
    })
  })
  assert.equal(store.subItemL1Prices['28.10'], 20.9)
  assert.deepEqual(captureLockedFingerprint(store.plan), fpBefore, '刷新 L1 价格绝不可改动已锁定计划')

  // 3) 用户在展开区勾选其余 3 个便宜首领 (28.10 / 28.9 / 28.6) -> #28 自动达到 7/7 完成，且 lockedPlan 纹丝不动
  store.toggleSubItem(28, '28.10', true)
  store.toggleSubItem(28, '28.9', true)
  store.toggleSubItem(28, '28.6', true)
  assert.equal(store.challenges.find((c) => c.index === 28)?.completed, true, '勾满 7/7 应自动完成 #28')
  assert.equal(
    store.plan.waves.find((w) => w.id === 'wave_unique_and_league_bosses').targets.find((t) => t.challengeIndex === 28).completed,
    true,
    'Wave 6 中的 #28 目标应同步变为已完成'
  )
  assert.deepEqual(captureLockedFingerprint(store.plan), fpBefore, '勾选展开区子项绝不可重排或改写 lockedPlan')

  // 4) 取消勾选 3 项，验证取消「重排顺序」不变，确认「重排顺序」才启用 L1 选优剔除 28.11
  store.toggleSubItem(28, '28.10', false)
  store.toggleSubItem(28, '28.9', false)
  store.toggleSubItem(28, '28.6', false)
  const cancelRes = await store.requestReplanOrder({ confirmImpl: async () => false })
  assert.equal(cancelRes.cancelled, true)
  assert.deepEqual(captureLockedFingerprint(store.plan), fpBefore)

  const confirmRes = await store.requestReplanOrder({ confirmImpl: async () => true })
  assert.equal(confirmRes.replanned, true)
  const new28SubIds = store.plan.waves
    .find((w) => w.id === 'wave_unique_and_league_bosses')
    .targets.find((t) => t.challengeIndex === 28)
    .subItems.map((s) => s.id)
  assert.equal(new28SubIds.includes('28.11'), false, '确认重排后应按 L1 价格剔除 4945C 萨瑞斯')
  assert.equal(new28SubIds.includes('28.10'), true, '确认重排后应选入 20.9C 的 28.10')
})

test('Item 853-3: 卡片展开其余可选子项逻辑（L1 升序、跨波次去重、#21 免费优先与组件契约）', () => {
  for (const idx of [15, 21, 22, 23, 28, 34, 39]) {
    assert.equal(EXPANDABLE_OPTIONAL_CHALLENGE_INDICES.has(idx), true)
  }

  // 构造 #28 跨波次场景：Wave 3 贪婪丝线波次含 28.1，Wave 6 含 [28.3, 28.8, 28.11]，已完成 [28.2, 28.4, 28.7]
  const ch28Cat = CATALOG.challenges.find((c) => c.index === 28)
  const doneSet = new Set(['28.2', '28.4', '28.7'])
  const ch28 = {
    index: 28,
    completed: false,
    current: 3,
    target: 7,
    subItems: ch28Cat.subItems.map((s) => ({
      ...s,
      current: doneSet.has(s.id) ? 1 : 0,
      target: 1,
      remaining: doneSet.has(s.id) ? 0 : 1,
      completed: doneSet.has(s.id)
    }))
  }
  const wave3 = {
    id: 'wave_thread_combo:ultimatum',
    waveKind: 'mapping',
    completed: false,
    targets: [{ challengeIndex: 28, role: 'primary', subItems: [{ id: '28.1' }] }]
  }
  const wave6Target28 = {
    challengeIndex: 28,
    role: 'primary',
    completed: false,
    subItems: [{ id: '28.3' }, { id: '28.8' }, { id: '28.11' }]
  }
  const wave6 = {
    id: 'wave_unique_and_league_bosses',
    waveKind: 'targeted',
    completed: false,
    targets: [wave6Target28]
  }
  const allWaves = [wave3, wave6]
  const subPrices = { '28.10': 20.9, '28.9': 35, '28.12': 240 }

  // 1) Wave 3（刷图波次）不重复渲染 #28 其余可选首领抽屉
  assert.deepEqual(
    resolveExpandableOptionalSubItems({
      challenge: ch28,
      target: wave3.targets[0],
      currentWave: wave3,
      allWaves,
      subItemPrices: subPrices,
      rules: RULES
    }),
    []
  )

  // 2) Wave 6 返回其余未完成首领，排除已在 Wave 3 的 28.1，并按 L1 价格升序排列（28.10 -> 28.9 -> 28.12 -> 28.6 -> 28.5）
  const extra28 = resolveExpandableOptionalSubItems({
    challenge: ch28,
    target: wave6Target28,
    currentWave: wave6,
    allWaves,
    subItemPrices: subPrices,
    rules: RULES
  })
  assert.deepEqual(
    extra28.map((s) => s.id),
    ['28.10', '28.9', '28.12', '28.6', '28.5'],
    '应按 L1 价升序（20.9 -> 35 -> 240 -> 未定价 28.6 -> 无门票 28.5），且排除已分配到 Wave 3 的 28.1'
  )

  // 3) 展开会话内保留刚刚勾选的条目（keepSubIds）以支持误点撤销，收起后不再返回已完成项
  ch28.subItems.find((s) => s.id === '28.10').completed = true
  const whileOpen = resolveExpandableOptionalSubItems({
    challenge: ch28,
    target: wave6Target28,
    currentWave: wave6,
    allWaves,
    subItemPrices: subPrices,
    keepSubIds: ['28.10']
  })
  assert.equal(whileOpen.some((s) => s.id === '28.10' && s.completed === true), true)
  const afterClose = resolveExpandableOptionalSubItems({
    challenge: ch28,
    target: wave6Target28,
    currentWave: wave6,
    allWaves,
    subItemPrices: subPrices
  })
  assert.equal(afterClose.some((s) => s.id === '28.10'), false)

  // 4) #21 免费愿景/印记 (21.4, 21.5) 应排在付费门票 21.6 (4945 C) 之前
  const ch21Cat = CATALOG.challenges.find((c) => c.index === 21)
  const ch21 = {
    index: 21,
    completed: false,
    current: 0,
    target: 3,
    subItems: ch21Cat.subItems.map((s) => ({ ...s, current: 0, target: 1, remaining: 1, completed: false }))
  }
  const extra21 = resolveExpandableOptionalSubItems({
    challenge: ch21,
    target: { challengeIndex: 21, role: 'primary', completed: false, subItems: [{ id: '21.1' }, { id: '21.2' }, { id: '21.3' }] },
    subItemPrices: { '21.6': 4945 }
  })
  assert.deepEqual(extra21.map((s) => s.id), ['21.4', '21.5', '21.6'])

  // 5) 组件设计红线与挂载契约校验
  for (const rel of [
    'src/domains/challenges/components/ChallengeWaveCard.vue',
    'src/domains/challenges/components/ChallengeQuickStepList.vue'
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8')
    assert.match(src, /resolveExpandableOptionalSubItems/, `${rel} 应复用 resolveExpandableOptionalSubItems`)
    assert.match(src, /展开其余/, `${rel} 应包含极简中性「展开其余 N 个可选」切换`)
    assert.doesNotMatch(src, /<button[\s>]/i, `${rel} 应统一使用 Element Plus el-button`)
    assert.doesNotMatch(src, /<input[^>]+type=["']checkbox["']/i, `${rel} 应统一使用 Element Plus el-checkbox`)
  }
})

test('Item 853-4A: 浮士德通货交易所碎片父子行口径统一与便宜队列排序 + 非通货/无L1真无货统一暂无挂单', async () => {
  // 1. 静态核对所有 BOSS_TICKET_EXCHANGE_SLUGS 均存在双服 catalog.currencyLabels，且非通货交易所门票不误标
  const cnCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
  const intlCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))
  for (const [itemKey, slug] of Object.entries(BOSS_TICKET_EXCHANGE_SLUGS)) {
    assert.ok(cnCatalog.currencyLabels?.[slug], `国服 currencyLabels 缺少 ${itemKey} -> ${slug}`)
    assert.ok(intlCatalog.currencyLabels?.[slug], `国际服 currencyLabels 缺少 ${itemKey} -> ${slug}`)
  }
  for (const subId of ['28.2', '28.3', '28.4', '28.9', '28.10', '28.11', '28.12']) {
    const boss = CH28_LEAGUE_BOSSES.find((b) => b.subId === subId)
    assert.ok(boss.tickets.every((t) => Boolean(t.exchangeSlug) && t.isCurrencyExchange === true), `#${subId} 应标注浮士德通货交易所属性`)
  }
  for (const subId of ['28.6', '28.7', '28.8']) {
    const boss = CH28_LEAGUE_BOSSES.find((b) => b.subId === subId)
    assert.ok(boss.tickets.every((t) => !t.isCurrencyExchange), `#${subId} 非通货交易所门票不应误标 isCurrencyExchange`)
  }
  assert.equal(CH34_PINNACLE_BOSSES.find((b) => b.subId === '34.6')?.tickets?.[0]?.isCurrencyExchange, undefined, '脑层传奇图不应误标通货交易所')
  assert.ok(CH39_UBER_BOSSES.every((b) => b.tickets.every((t) => Boolean(t.exchangeSlug) && t.isCurrencyExchange === true)))

  // 2. 端到端 _runBossTicketStrategy 行为校验（覆盖 4 种情况）：
  // - 28.10 虫脑腺体 (通货交易所 + L1 20.9 C + 网页 0 挂单) -> 通货市集 ~20.9 C，排第 1，保留 /trade/exchange/ 链接
  // - 28.3 神圣之花 (通货交易所 + L1 40 C + 网页 0 挂单) -> 通货市集 ~40 C，排第 2，保留 /trade/exchange/ 链接
  // - 28.7 禁域典籍 (非通货交易所 + L1 25 C + 网页 0 挂单) -> 真无货，父子行均 暂无挂单，排到底部
  // - 28.2 谒王之约 (网页有真实挂单 80 C) -> 80 C，排在 20.9 C 与 40 C 之后、真无货之前
  const l1Catalog = {
    provider: 'cn-price-db',
    chaosPerDivine: 150,
    indexes: {
      exactByName: {
        '虫脑腺体': { chaosValue: 20.9 },
        '禁域典籍': { chaosValue: 25 },
        '神圣之花': { chaosValue: 40 },
        '谒王之约': { chaosValue: 80 },
        '漆黑巴雅': { chaosValue: 4945 }
      },
      uniques: {},
      uniqueMaps: {},
      maps: {},
      gems: {}
    }
  }
  const tradeClient = {
    getRecommendedDelayMs: () => 0,
    async search(_league, payload) {
      const type = payload?.query?.type
      if (type === '谒王之约') {
        return { id: 'q_king', total: 5, result: ['k1', 'k2', 'k3', 'k4', 'k5'] }
      }
      // 虫脑腺体 / 禁域典籍 / 神圣之花均返回网页直购 0 挂单
      return { id: `q_empty_${type}`, total: 0, result: [] }
    },
    async fetch(queryId) {
      if (queryId === 'q_king') {
        return { result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`k${n}`, 80, 'chaos', { itemName: '谒王之约' })) }
      }
      return { result: [] }
    }
  }
  const svc = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => l1Catalog },
    waitImpl: async () => {}
  })

  const completedOthers = CH28_LEAGUE_BOSSES
    .filter((b) => !['28.10', '28.7', '28.3', '28.2', '28.4'].includes(b.subId))
    .map((b) => b.subId)

  // topK=5 覆盖 28.10(通货+L1), 28.7(非通货+L1), 28.3(通货+L1), 28.2(实查80C), 28.4(通货无L1)
  const res = await svc.runMarketQuery({
    strategyId: 'ch28_league_boss',
    completedSubItemIds: completedOthers,
    topK: 5,
    forceRefresh: true
  })
  assert.equal(res.ok, true)

  // 排序核验：28.10 (通货 ~20.9C) -> 28.3 (通货 ~40C) -> 28.2 (实查 80C) -> 28.7 & 28.4 (真无货沉底)
  assert.deepEqual(res.items.slice(0, 3).map((i) => i.subId), ['28.10', '28.3', '28.2'])

  const b2810 = res.items.find((i) => i.subId === '28.10')
  assert.equal(b2810.currencyExchangeFallback, true)
  assert.equal(b2810.currencyExchangeChaos, 20.9)
  assert.equal(b2810.noListings, false)
  assert.match(b2810.tickets[0].tradeUrl, /\/trade\/exchange\//, '浮士德碎片 0 直购单时市集链接应保留 /trade/exchange/')
  assert.equal(formatChallengePickItemPrice(b2810, { isEn: false, resultTier: 'L2' }), '通货市集 ~20.9 C')
  assert.equal(formatChallengeBossTicketPrice(b2810.tickets[0], { parentVerified: true, isEn: false }), '通货市集 ~20.9 C')
  assert.equal(formatChallengePickItemPrice(b2810, { isEn: true, resultTier: 'L2' }), 'Currency Exch ~20.9 C')
  assert.equal(formatChallengeBossTicketPrice(b2810.tickets[0], { parentVerified: true, isEn: true }), 'Currency Exch ~20.9 C')

  const b283 = res.items.find((i) => i.subId === '28.3')
  assert.equal(formatChallengePickItemPrice(b283, { isEn: false, resultTier: 'L2' }), '通货市集 ~40 C')
  assert.equal(formatChallengeBossTicketPrice(b283.tickets[0], { parentVerified: true, isEn: false }), '通货市集 ~40 C')

  // 非通货交易所且网页 0 挂单（28.7 禁域典籍）：即使有 L1=25C，父子行也必须统一显示「暂无挂单」，绝不打架
  const b287 = res.items.find((i) => i.subId === '28.7')
  assert.equal(b287.currencyExchangeFallback, false)
  assert.equal(b287.noListings, true)
  assert.equal(formatChallengePickItemPrice(b287, { isEn: false, resultTier: 'L2' }), '暂无挂单')
  assert.equal(formatChallengeBossTicketPrice(b287.tickets[0], { parentVerified: true, isEn: false }), '暂无挂单')

  // 通货交易所但无 L1 价格（28.4 辛迪加徽章）：同样统一显示「暂无挂单」
  const b284 = res.items.find((i) => i.subId === '28.4')
  assert.equal(b284.currencyExchangeFallback, false)
  assert.equal(b284.noListings, true)
  assert.equal(formatChallengePickItemPrice(b284, { isEn: false, resultTier: 'L2' }), '暂无挂单')
  assert.equal(formatChallengeBossTicketPrice(b284.tickets[0], { parentVerified: true, isEn: false }), '暂无挂单')

  // tooltip 文案与组件挂载校验
  assert.match(getCurrencyExchangeFallbackTooltip({ isEn: false }), /游戏内通货交易所/)
  const panelSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeMarketResultPanel.vue'),
    'utf8'
  )
  assert.match(panelSrc, /formatChallengeBossTicketPrice/)
  assert.match(panelSrc, /getCurrencyExchangeFallbackTooltip/)
})

test('Item 853-4B: #28.6 欧罗什先祖秘藏日志首领基底词缀过滤（双服目录校验 + L0/L2 端到端载荷）', async () => {
  const cnCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
  const intlCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))

  const cnOlrothStat = cnCatalog.stats.find((s) => s.ids?.implicit === OLROTH_LOGBOOK_BOSS_STAT_ID)
  const intlOlrothStat = intlCatalog.stats.find((s) => s.ids?.implicit === OLROTH_LOGBOOK_BOSS_STAT_ID)
  assert.equal(OLROTH_LOGBOOK_BOSS_STAT_ID, 'implicit.stat_3159649981|4')
  assert.equal(cnOlrothStat?.label, '区域内有堕落之源欧罗什')
  assert.equal(intlOlrothStat?.label, 'Area contains Olroth, Origin of the Fall')

  const boss286 = CH28_LEAGUE_BOSSES.find((b) => b.subId === '28.6')
  assert.ok(boss286.noteCn.includes('区域内有堕落之源欧罗什'), '#28.6 noteCn 应使用国服官方精确词缀译名')
  assert.ok(boss286.noteEn.includes('Area contains Olroth, Origin of the Fall'), '#28.6 noteEn 应使用国际服官方精确词缀译名')
  assert.equal(boss286.tickets[0].areaLevelMin, 81)
  assert.equal(boss286.tickets[0].statGroups?.[0]?.filters?.[0]?.id, 'implicit.stat_3159649981|4')

  const other28SubIds = CH28_LEAGUE_BOSSES.filter((b) => b.subId !== '28.6').map((b) => b.subId)

  for (const cfg of [
    {
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      league: 'S30巫会赛季',
      expectedStatus: 'securable',
      expectedType: '先祖秘藏日志'
    },
    {
      server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
      league: 'Covens',
      expectedStatus: 'available',
      expectedType: 'Expedition Logbook'
    }
  ]) {
    const sentPayloads = []
    const tradeClient = {
      getRecommendedDelayMs: () => 0,
      async search(_league, query) {
        sentPayloads.push(query)
        return { id: `q_olroth_${cfg.server.id}`, total: 5, result: ['o1', 'o2', 'o3', 'o4', 'o5'] }
      },
      async fetch() {
        return {
          result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`o${n}`, 120 + n, 'chaos', { itemName: cfg.expectedType }))
        }
      }
    }
    const svc = new ChallengeMarketQueryService({
      server: cfg.server,
      tradeClient,
      auth: { getStatus: () => ({ authenticated: true, league: cfg.league, accountName: '' }) },
      cnPriceDbProvider: cfg.server.id === 'cn'
        ? { getCachedCatalogSync: () => ({ indexes: { exactByName: { '先祖秘藏日志': { chaosValue: 15 } } } }) }
        : null,
      poeNinjaPriceProvider: cfg.server.id === 'international'
        ? { getCachedCatalogSync: () => ({ indexes: { exactByName: { 'expedition logbook': { chaosValue: 15 } } } }) }
        : null,
      waitImpl: async () => {}
    })

    // 1) L0/L1 直达链接必须带 81+ 区域等级 + 欧罗什基底词缀，且不把普通白板日志 15C 误标为欧罗什 L1 价
    const l1 = await svc.getL1Overview({ strategyId: 'ch28_league_boss', completedSubItemIds: other28SubIds })
    assert.equal(l1.ok, true)
    assert.equal(l1.items[0].subId, '28.6')
    assert.equal(l1.items[0].l1TotalChaos, null, '有欧罗什词缀筛选时不可把普通白板日志价格误标为 L1 价')
    const decodedUrl = decodeURIComponent(l1.items[0].tickets[0].tradeUrl)
    assert.ok(decodedUrl.includes('implicit.stat_3159649981|4'), `${cfg.server.id} L0 直达链接必须带欧罗什基底词缀`)
    assert.ok(decodedUrl.includes('"area_level":{"min":81}'), `${cfg.server.id} L0 直达链接必须保留 81+ 区域等级`)

    // 2) L2 实查载荷必须带 81+ 区域等级 + 欧罗什基底词缀
    const l2 = await svc.runMarketQuery({
      strategyId: 'ch28_league_boss',
      completedSubItemIds: other28SubIds,
      topK: 1,
      forceRefresh: true
    })
    assert.equal(l2.ok, true)
    assert.equal(sentPayloads.length, 1)
    const sent = sentPayloads[0]
    assert.equal(sent.query.status.option, cfg.expectedStatus)
    assert.equal(sent.query.type, cfg.expectedType)
    assert.equal(sent.query.filters.map_filters.filters.area_level.min, 81)
    assert.equal(sent.query.stats[0].filters[0].id, 'implicit.stat_3159649981|4')
    assert.deepEqual(sent, buildBossTicketQueryPayload({ serverId: cfg.server.id, ticket: boss286.tickets[0] }))
  }
})
