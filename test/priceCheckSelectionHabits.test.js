import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyInternationalPseudoRules, loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { PriceCheckSelectionHabitStore } from '../electron/modules/priceCheck/selectionHabits.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import {
  buildOfficialTradeQuery,
  createPriceCheckModel,
  sanitizePriceCheckModel
} from '../electron/modules/priceCheck/query.js'
import {
  HABIT_PIN_MODES,
  HABIT_SOURCES,
  makeRarityHabitKey,
  makeStateHabitKey
} from '../shared/priceCheckSelectionHabits.js'

const cnCatalogPath = path.resolve('electron/modules/priceCheck/catalog.json')
const intlCatalogPath = path.resolve('electron/modules/priceCheck/catalog.international.json')

const [{ catalog: cnCatalog }, { catalog: rawIntlCatalog }] = await Promise.all([
  loadTradeCatalog(cnCatalogPath),
  loadTradeCatalog(intlCatalogPath)
])
const intlCatalog = applyInternationalPseudoRules(structuredClone(rawIntlCatalog), cnCatalog)

function createRareMapItem({
  name = '幽暗雕刻',
  extraMods = [],
  implicitMods = [],
  enchantMods = [],
  corrupted = false,
  moreMaps = 0,
  moreScarabs = 0,
  itemQuantity = 75,
  monsterPackSize = 28
} = {}) {
  return {
    category: '地图',
    rarity: '稀有',
    name,
    baseName: '地图（16阶）',
    mapTier: 16,
    level: 84,
    itemQuantity,
    monsterPackSize,
    moreMaps,
    moreScarabs,
    isCorrupted: corrupted,
    modifiers: [
      ...implicitMods.map((text) => ({ type: 'implicit', text })),
      ...enchantMods.map((text) => ({ type: 'enchant', text })),
      ...extraMods.map((text) => ({ type: 'explicit', text }))
    ]
  }
}

test('地图特定词缀（稀有怪物分裂 / 沙海幻境）连续 2 次确认后自动勾选，单次偶发不污染', () => {
  const store = new PriceCheckSelectionHabitStore()
  const item = createRareMapItem({
    extraMods: [
      '稀有怪物被击败时有 25% 的几率分裂',
      '区域内有一个沙海幻境',
      '怪物击中时致盲'
    ]
  })

  // 第 1 次查价：默认都不勾
  const first = createPriceCheckModel(item, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const fracture1 = first.stats.find((s) => s.text.includes('分裂'))
  const mirage1 = first.stats.find((s) => s.text.includes('沙海幻境'))
  assert.equal(fracture1?.enabled, false)
  assert.equal(mirage1?.enabled, false)

  // 第 1 次搜索：用户勾上分裂与沙海幻境
  fracture1.enabled = true
  mirage1.enabled = true
  store.recordSearch({ sessionId: 'map-1', model: first, options: { initialSelection: 'auto' } })

  // 第 2 张地图：只确认 1 次还不会自动勾，避免偶发污染
  const second = createPriceCheckModel(item, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const fracture2 = second.stats.find((s) => s.text.includes('分裂'))
  const mirage2 = second.stats.find((s) => s.text.includes('沙海幻境'))
  assert.equal(fracture2?.enabled, false)
  assert.equal(mirage2?.enabled, false)

  // 第 2 次搜索：用户再次勾上分裂与沙海幻境
  fracture2.enabled = true
  mirage2.enabled = true
  store.recordSearch({ sessionId: 'map-2', model: second, options: { initialSelection: 'auto' } })

  // 第 3 张地图：自动勾选并标记为 learned
  const third = createPriceCheckModel(item, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const fracture3 = third.stats.find((s) => s.text.includes('分裂'))
  const mirage3 = third.stats.find((s) => s.text.includes('沙海幻境'))
  const blind3 = third.stats.find((s) => s.text.includes('致盲'))
  assert.equal(fracture3?.enabled, true)
  assert.equal(fracture3?.autoSelection?.source, HABIT_SOURCES.LEARNED)
  assert.equal(mirage3?.enabled, true)
  assert.equal(mirage3?.autoSelection?.source, HABIT_SOURCES.LEARNED)
  assert.equal(blind3?.enabled, false)

  // 用户改主意：连续取消后平滑回退
  fracture3.enabled = false
  store.recordSearch({ sessionId: 'map-3', model: third, options: { initialSelection: 'auto' } })
  const fourth = createPriceCheckModel(item, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(fourth.stats.find((s) => s.text.includes('分裂'))?.enabled, false)
})

test('词缀来源类型倾向学习与整类固定（地图附魔 / 地图额外奖励 / 基底），且混选不误学整类', () => {
  const store = new PriceCheckSelectionHabitStore()
  const mapWithRewards = createRareMapItem({
    moreMaps: 105,
    moreScarabs: 60,
    enchantMods: ['区域内有一个沙海幻境']
  })

  // 第 1 次混选地图奖励（只勾更多地图，不勾更多圣甲虫）不应触发整类学习
  const m1 = createPriceCheckModel(mapWithRewards, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  m1.stats.find((s) => s.id === 'pseudo.pseudo_map_more_map_drops').enabled = true
  store.recordSearch({ sessionId: 'mix-1', model: m1, options: { initialSelection: 'auto' } })
  const snapAfterMix = store.getSnapshot()
  const mapScope = snapAfterMix.scopes.find((s) => s.scopeKey === 'map:regular')
  assert.equal(mapScope?.learned.some((item) => item.kind === 'statType' && item.key === 'pseudo:map-reward'), false)

  // 连续 2 次全勾所有地图奖励与所有附魔
  const m2 = createPriceCheckModel(mapWithRewards, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  for (const s of m2.stats) {
    if (s.id.startsWith('pseudo.pseudo_map_more_') || s.type === 'enchant') s.enabled = true
  }
  store.recordSearch({ sessionId: 'all-1', model: m2, options: { initialSelection: 'auto' } })

  const m3 = createPriceCheckModel(mapWithRewards, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  for (const s of m3.stats) {
    if (s.id.startsWith('pseudo.pseudo_map_more_') || s.type === 'enchant') s.enabled = true
  }
  store.recordSearch({ sessionId: 'all-2', model: m3, options: { initialSelection: 'auto' } })

  // 第 3 张带“更多通货”（之前从未见过的奖励类型）的地图也应自动勾上！
  const newRewardMap = createRareMapItem({
    moreMaps: 80,
    moreScarabs: 40,
    enchantMods: ['区域内有一个沙海幻境']
  })
  newRewardMap.moreCurrency = 90
  const m4 = createPriceCheckModel(newRewardMap, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(m4.stats.find((s) => s.id === 'pseudo.pseudo_map_more_currency_drops')?.enabled, true)
  assert.equal(m4.stats.find((s) => s.id === 'pseudo.pseudo_map_more_currency_drops')?.autoSelection?.source, HABIT_SOURCES.LEARNED)
  assert.equal(m4.stats.find((s) => s.type === 'enchant')?.enabled, true)
})

test('优先级矩阵：单条固定 > 类型固定 > 单条习惯 > 类型习惯 > 系统默认', () => {
  const store = new PriceCheckSelectionHabitStore()
  const item = createRareMapItem({
    moreMaps: 100,
    moreScarabs: 80,
    extraMods: ['稀有怪物被击败时有 25% 的几率分裂']
  })

  // 1) 类型固定：地图额外奖励全部总是勾选
  store.setPin({
    scopeKey: 'map:regular',
    kind: 'statType',
    key: 'pseudo:map-reward',
    mode: HABIT_PIN_MODES.ALWAYS,
    label: '地图额外奖励'
  })
  // 2) 单条固定：更多圣甲虫固定为总是不选（应压过类型固定）
  store.setPin({
    scopeKey: 'map:regular',
    kind: 'stat',
    key: 'pseudo:pseudo_map_more_scarab_drops',
    mode: HABIT_PIN_MODES.NEVER,
    label: '更多圣甲虫'
  })

  const model = createPriceCheckModel(item, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const moreMaps = model.stats.find((s) => s.id === 'pseudo.pseudo_map_more_map_drops')
  const moreScarabs = model.stats.find((s) => s.id === 'pseudo.pseudo_map_more_scarab_drops')
  assert.equal(moreMaps?.enabled, true)
  assert.equal(moreMaps?.autoSelection?.source, HABIT_SOURCES.PINNED)
  assert.equal(moreMaps?.autoSelection?.pinScope, 'statType')

  assert.equal(moreScarabs?.enabled, false)
  assert.equal(moreScarabs?.autoSelection?.source, HABIT_SOURCES.PINNED)
  assert.equal(moreScarabs?.autoSelection?.pinScope, 'item')
  assert.equal(moreScarabs?.autoSelection?.pinMode, HABIT_PIN_MODES.NEVER)
})

test('手动固定与习得词缀不受 4 项上限截断，且不被综合词缀/属性吸收覆盖', () => {
  const store = new PriceCheckSelectionHabitStore()
  const bootsItem = {
    category: '鞋子',
    rarity: '稀有',
    name: '极品鞋',
    baseName: '异色鞋',
    level: 86,
    modifiers: [
      { type: 'prefix', tier: 1, text: '移动速度提高 35%' },
      { type: 'prefix', tier: 1, text: '+95 最大生命' },
      { type: 'suffix', tier: 1, text: '法术伤害压制率 +14%' },
      { type: 'suffix', tier: 1, text: '+35% 混沌抗性' },
      { type: 'suffix', tier: 1, text: '+48% 火焰抗性' },
      { type: 'suffix', tier: 1, text: '+48% 冰霜抗性' },
      { type: 'suffix', tier: 1, text: '照亮范围扩大 15%' }
    ]
  }
  const baseModel = createPriceCheckModel(bootsItem, cnCatalog, { initialSelection: 'auto' })
  const lightStat = baseModel.stats.find((s) => s.text.includes('照亮范围'))
  const rawLifeStat = baseModel.stats.find((s) => s.type === 'explicit' && s.text.includes('最大生命'))
  assert.equal(lightStat?.enabled, false)

  // 固定“照亮范围”和原始“+最大生命”
  store.setPin({
    scopeKey: 'armour.boots:regular',
    kind: 'stat',
    key: lightStat.autoSelection.habitKey,
    mode: HABIT_PIN_MODES.ALWAYS,
    label: '照亮范围扩大 #%'
  })
  store.setPin({
    scopeKey: 'armour.boots:regular',
    kind: 'stat',
    key: rawLifeStat.autoSelection.habitKey,
    mode: HABIT_PIN_MODES.ALWAYS,
    label: '+# 最大生命'
  })

  const model = createPriceCheckModel(bootsItem, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const enabled = model.stats.filter((s) => s.enabled)
  // 2 条固定词缀 + 4 条系统高价值词缀 = 6 条（不受 4 项上限截断）
  assert.ok(enabled.length >= 5)
  assert.equal(model.stats.find((s) => s.text.includes('照亮范围'))?.enabled, true)
  assert.equal(model.stats.find((s) => s.type === 'explicit' && s.text.includes('最大生命'))?.enabled, true)
  // 因为原始最大生命已被用户固定直接选中，综合最大生命不应重复选中
  assert.equal(model.stats.find((s) => s.id === 'pseudo.pseudo_total_life')?.enabled, false)
})

test('物品属性、底材名称开关、状态过滤（按物品事实区分）与传奇/非传奇作用域隔离', () => {
  const store = new PriceCheckSelectionHabitStore()

  // 1) 未腐化地图固定 state:corrupted:0 = 'false'（不应影响已腐化地图）
  store.setPin({
    scopeKey: 'map:regular',
    kind: 'state',
    key: makeStateHabitKey('corrupted', false),
    mode: HABIT_PIN_MODES.VALUE,
    value: 'false'
  })
  // 2) 地图属性固定 map.iiq = always
  store.setPin({
    scopeKey: 'map:regular',
    kind: 'property',
    key: 'map.iiq',
    mode: HABIT_PIN_MODES.ALWAYS,
    label: '物品数量'
  })

  const cleanMap = createPriceCheckModel(createRareMapItem({ corrupted: false }), cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(cleanMap.stateFilters.corrupted, 'false')
  assert.equal(cleanMap.stateFiltersAutoSelection.corrupted.source, HABIT_SOURCES.PINNED)
  assert.equal(cleanMap.properties.find((p) => p.id === 'map.iiq')?.enabled, true)

  const corruptedMap = createPriceCheckModel(createRareMapItem({ corrupted: true }), cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(corruptedMap.stateFilters.corrupted, 'true') // 未被 corrupted:0 误覆盖

  // 3) 传奇地图与普通/稀有地图隔离
  const uniqueMap = createPriceCheckModel({
    category: '地图',
    rarity: '传奇',
    name: '亡者之财',
    baseName: '地图（12阶）',
    mapTier: 12,
    itemQuantity: 150
  }, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(uniqueMap.habitScope.key, 'map:unique')
  assert.equal(uniqueMap.properties.find((p) => p.id === 'map.iiq')?.enabled, false)

  // 4) 普通稀有鞋子底材名称开关固定为保留
  store.setPin({
    scopeKey: 'armour.boots:regular',
    kind: 'identity',
    key: 'nameEnabled',
    mode: HABIT_PIN_MODES.ALWAYS,
    label: '保留具体底材名称'
  })
  const rareBoots = createPriceCheckModel({
    category: '鞋子', rarity: '稀有', name: '测试鞋', baseName: '术士长靴', level: 84
  }, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(rareBoots.identity.nameEnabled, true)
  assert.equal(rareBoots.identityAutoSelection?.source, HABIT_SOURCES.PINNED)
})

test('国服与国际服跨服共享同一习惯库，且非 auto 模式忽略习惯、官方查询不泄露元数据', () => {
  const store = new PriceCheckSelectionHabitStore()
  const cnMap = createRareMapItem({ extraMods: ['稀有怪物被击败时有 25% 的几率分裂'] })

  // 在国服地图上连续 2 次勾选“稀有怪物分裂”
  for (const sessionId of ['cn-1', 'cn-2']) {
    const model = createPriceCheckModel(cnMap, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    model.stats.find((s) => s.text.includes('分裂')).enabled = true
    store.recordSearch({ sessionId, model, options: { initialSelection: 'auto' } })
  }

  // 在国际服英文地图上无需重新学习，直接命中同一核心 statId 自动勾选
  const intlMapItem = {
    category: '地图',
    rarity: '稀有',
    name: 'Dread Map',
    baseName: 'Map (Tier 16)',
    mapTier: 16,
    level: 84,
    modifiers: [{ type: 'explicit', text: '25% chance for Rare Monsters to Fracture on death' }]
  }
  const intlModel = createPriceCheckModel(intlMapItem, intlCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  const intlFracture = intlModel.stats.find((s) => s.text.includes('Fracture on death'))
  assert.equal(intlFracture?.enabled, true)
  assert.equal(intlFracture?.autoSelection?.source, HABIT_SOURCES.LEARNED)

  // 'none' 模式不应用习惯
  const noneModel = createPriceCheckModel(intlMapItem, intlCatalog, { initialSelection: 'none' }, null, store.getProfile())
  assert.equal(noneModel.stats.find((s) => s.text.includes('Fracture on death'))?.enabled, false)

  // 关闭自动学习时，learned 暂停生效，但手动固定依然生效
  store.setLearningEnabled(false)
  const pausedModel = createPriceCheckModel(intlMapItem, intlCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(pausedModel.stats.find((s) => s.text.includes('Fracture on death'))?.enabled, false)

  store.setPin({
    scopeKey: 'map:regular',
    kind: 'stat',
    key: intlFracture.autoSelection.habitKey,
    mode: HABIT_PIN_MODES.ALWAYS
  })
  const pinnedWhilePaused = createPriceCheckModel(intlMapItem, intlCatalog, { initialSelection: 'auto' }, null, store.getProfile())
  assert.equal(pinnedWhilePaused.stats.find((s) => s.text.includes('Fracture on death'))?.enabled, true)

  // 官方查询载荷绝不泄露内部习惯元数据
  const sanitized = sanitizePriceCheckModel(pinnedWhilePaused, intlCatalog, pinnedWhilePaused.facts, pinnedWhilePaused.item.category, pinnedWhilePaused)
  const queryJson = JSON.stringify(buildOfficialTradeQuery(sanitized))
  assert.equal(queryJson.includes('autoSelection'), false)
  assert.equal(queryJson.includes('habitScope'), false)
  assert.equal(queryJson.includes('stateFiltersAutoSelection'), false)
})

test('PriceCheckService 会话去重：同件物品连点多次搜索只计 1 次样本，跨物品第 2 次生效', async () => {
  const habitsStore = new PriceCheckSelectionHabitStore()
  const searchCalls = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      async search(_league, query) {
        searchCalls.push(query)
        return { id: 'q-1', total: 1, result: ['id-1'] }
      },
      async fetch() {
        return { result: [] }
      }
    },
    catalog: cnCatalog,
    catalogStatus: { provider: 'bundled', gameVersion: '3.30.0', counts: { stats: cnCatalog.stats.length } },
    selectionHabits: habitsStore,
    allowManualQueries: true
  })
  service.updateRuntime({ enabled: true, league: 'Standard', options: { initialSelection: 'auto' } })

  const mapText = [
    '物品类别: 地图',
    '稀 有 度: 稀有',
    '幽暗雕刻',
    '地图（16阶）',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 前缀属性 }',
    '稀有怪物被击败时有 25% 的几率分裂'
  ].join('\n')

  // 物品 1：进入浮窗（不立即查价），连续点 3 次搜索
  const firstOpen = await service.check({ text: mapText, league: 'Standard', execute: false, queryImmediately: false })
  const firstModel = structuredClone(firstOpen.model)
  firstModel.stats.find((s) => s.text.includes('分裂')).enabled = true
  await service.rerun({ league: 'Standard', model: firstModel, options: { initialSelection: 'auto' } })
  await service.rerun({ league: 'Standard', model: firstModel, options: { initialSelection: 'auto' } })
  await service.rerun({ league: 'Standard', model: firstModel, options: { initialSelection: 'auto' } })

  // 同一物品连点 3 次只应计 1 次，所以新捕获物品 2 时仍未生效
  const secondOpen = await service.check({ text: mapText, league: 'Standard', execute: false, queryImmediately: false })
  assert.equal(secondOpen.model.stats.find((s) => s.text.includes('分裂'))?.enabled, false)

  // 物品 2 再勾选并搜索一次 -> 达到 2 次不同物品确认
  const secondModel = structuredClone(secondOpen.model)
  secondModel.stats.find((s) => s.text.includes('分裂')).enabled = true
  await service.rerun({ league: 'Standard', model: secondModel, options: { initialSelection: 'auto' } })

  // 物品 3 自动预选生效
  const thirdOpen = await service.check({ text: mapText, league: 'Standard', execute: false, queryImmediately: false })
  const stat3 = thirdOpen.model.stats.find((s) => s.text.includes('分裂'))
  assert.equal(stat3?.enabled, true)
  assert.equal(stat3?.autoSelection?.source, HABIT_SOURCES.LEARNED)
  assert.ok(searchCalls.length >= 4)
})

test('习惯库文件持久化与损坏 JSON 容错降级', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-habits-'))
  const filePath = path.join(dir, 'price-check-selection-habits.json')
  try {
    const store1 = new PriceCheckSelectionHabitStore({ filePath })
    store1.setPin({
      scopeKey: 'map:regular',
      kind: 'statType',
      key: 'enchant',
      mode: HABIT_PIN_MODES.ALWAYS,
      label: '附魔词缀'
    })
    assert.equal(fs.existsSync(filePath), true)

    const store2 = new PriceCheckSelectionHabitStore({ filePath })
    const snap = store2.getSnapshot()
    assert.equal(snap.totalPins, 1)
    assert.equal(snap.scopes[0].pins[0].key, 'enchant')

    // 写入损坏文件后重启降级为空库不抛异常
    fs.writeFileSync(filePath, '{ broken json', 'utf8')
    const store3 = new PriceCheckSelectionHabitStore({ filePath })
    assert.equal(store3.getSnapshot().totalPins, 0)
    assert.equal(store3.getSnapshot().learningEnabled, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('稀有度筛选支持右键固定、按物品原稀有度隔离学习以及旧文件加载兼容', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-rarity-habits-'))
  const filePath = path.join(dir, 'price-check-selection-habits.json')
  try {
    const store = new PriceCheckSelectionHabitStore({ filePath })
    const magicFlask = {
      category: '药剂',
      rarity: '魔法',
      name: '水银药剂',
      baseName: '水银药剂',
      level: 85,
      modifiers: []
    }
    const normalFlask = {
      category: '药剂',
      rarity: '普通',
      name: '水银药剂',
      baseName: '水银药剂',
      level: 85,
      modifiers: []
    }

    // 第 1 次：魔法药剂默认 nonunique，改为 magic 搜索 1 次不立即生效
    const m1 = createPriceCheckModel(magicFlask, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    assert.equal(m1.rarityFilter, 'nonunique')
    m1.rarityFilter = 'magic'
    store.recordSearch({ sessionId: 'flask-1', model: m1, options: { initialSelection: 'auto' } })

    const m2 = createPriceCheckModel(magicFlask, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    assert.equal(m2.rarityFilter, 'nonunique')
    m2.rarityFilter = 'magic'
    store.recordSearch({ sessionId: 'flask-2', model: m2, options: { initialSelection: 'auto' } })

    // 第 3 次：魔法药剂自动预选 magic，但普通药剂不受影响仍为 nonunique
    const m3 = createPriceCheckModel(magicFlask, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    assert.equal(m3.rarityFilter, 'magic')
    assert.equal(m3.rarityFilterAutoSelection?.source, HABIT_SOURCES.LEARNED)
    assert.equal(buildOfficialTradeQuery(m3).query.filters.type_filters.filters.rarity.option, 'magic')

    const n1 = createPriceCheckModel(normalFlask, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    assert.equal(n1.rarityFilter, 'nonunique')
    assert.equal(n1.rarityFilterAutoSelection?.source, HABIT_SOURCES.SYSTEM)

    // 手动固定优先级高于学习习惯
    const magicKey = makeRarityHabitKey('魔法')
    store.setPin({
      scopeKey: 'flask:regular',
      kind: 'rarity',
      key: magicKey,
      mode: HABIT_PIN_MODES.VALUE,
      value: 'any'
    })
    const m4 = createPriceCheckModel(magicFlask, cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())
    assert.equal(m4.rarityFilter, 'any')
    assert.equal(m4.rarityFilterAutoSelection?.source, HABIT_SOURCES.PINNED)
    assert.equal(buildOfficialTradeQuery(m4).query.filters.type_filters.filters.rarity, undefined)

    // 持久化重载后完整保留，且兼容缺少 rarity 字段的旧习惯文件
    const reloaded = new PriceCheckSelectionHabitStore({ filePath })
    const snap = reloaded.getSnapshot()
    const flaskScope = snap.scopes.find((s) => s.scopeKey === 'flask:regular')
    assert.equal(flaskScope?.pins.some((p) => p.kind === 'rarity' && p.key === magicKey && p.value === 'any'), true)

    const legacyJson = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    delete legacyJson.scopes['flask:regular'].pins.rarity
    delete legacyJson.scopes['flask:regular'].learned.rarity
    fs.writeFileSync(filePath, JSON.stringify(legacyJson), 'utf8')
    const legacyStore = new PriceCheckSelectionHabitStore({ filePath })
    assert.equal(legacyStore.getSnapshot().totalPins, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
