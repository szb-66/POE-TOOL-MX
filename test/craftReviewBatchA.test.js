import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeCraftingDataset, normalizeCraftState, stableCraftingId } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { finalizePoedbBases, mergeModifierGoals } from '../electron/modules/crafting/poedbParser.js'
import { expandPriceMapAliases, resolveCraftingResource } from '../electron/modules/crafting/resourceCatalog.js'
import { normalizePoeNinjaCatalogPrices } from '../electron/modules/crafting/priceService.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { buildOfficialTradeQuery, createPriceCheckModel } from '../electron/modules/priceCheck/query.js'
import { mergeStatIntoList } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { isNegativeBeneficialStat, isTwoValueFlatDamageStat, originalValueBounds } from '../electron/modules/priceCheck/query/constants.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(dirname, '..')
const cnDatasetPath = path.join(projectRoot, 'electron/assets/crafting-data/dataset.json')
const intlDatasetPath = path.join(projectRoot, 'electron/assets/crafting-data-international/dataset.json')
const cnCatalogPath = path.join(projectRoot, 'electron/modules/priceCheck/catalog.json')
const intlCatalogPath = path.join(projectRoot, 'electron/modules/priceCheck/catalog.international.json')

const [cnRawDataset, intlRawDataset, { catalog: cnCatalog }, { catalog: intlCatalog }] = await Promise.all([
  readFile(cnDatasetPath, 'utf8').then(JSON.parse),
  readFile(intlDatasetPath, 'utf8').then(JSON.parse),
  loadTradeCatalog(cnCatalogPath),
  loadTradeCatalog(intlCatalogPath)
])

const cnDataset = normalizeCraftingDataset(cnRawDataset)
const intlDataset = normalizeCraftingDataset(intlRawDataset)

test('[P0-2] 双服基础三色珠宝词缀池完整恢复且深渊/星团珠宝零回归', () => {
  const emptyState = normalizeCraftState({ rarity: 'rare' })
  const basicJewels = [
    ['Crimson_Jewel', 'strjewel'],
    ['Viridian_Jewel', 'dexjewel'],
    ['Cobalt_Jewel', 'intjewel']
  ]
  const regressionJewels = [
    ['Murderous_Eye_Jewel', 'abyss_jewel_melee', 200],
    ['Searching_Eye_Jewel', 'abyss_jewel_ranged', 150],
    ['Hypnotic_Eye_Jewel', 'abyss_jewel_caster', 180],
    ['Ghastly_Eye_Jewel', 'abyss_jewel_summoner', 100],
    ['Large_Cluster_Jewel', 'expansion_jewel_large', 40],
    ['Medium_Cluster_Jewel', 'expansion_jewel_medium', 40],
    ['Small_Cluster_Jewel', 'expansion_jewel_small', 60]
  ]

  for (const [label, dataset] of [['cn', cnDataset], ['international', intlDataset]]) {
    for (const [sourceId, expectedTag] of basicJewels) {
      const base = dataset.bases.find((entry) => entry.sourceId === sourceId)
      assert.ok(base, `${label} 缺少基础珠宝底材 ${sourceId}`)
      assert.equal(base.modifierProfileId, sourceId, `${label} ${sourceId} 的 modifierProfileId 应为 ${sourceId}`)
      assert.ok(base.tags.includes(expectedTag), `${label} ${sourceId} 应包含色系标签 ${expectedTag}`)

      const naturalPool = eligibleModifierTiers(dataset, base, 86, { kind: 'normal' }, emptyState)
      const allPool = eligibleModifierTiers(dataset, base, 86, { kind: 'normal' }, emptyState, { sources: ['natural', 'delve'] })
      assert.ok(naturalPool.length >= 100, `${label} ${sourceId} 自然词缀池应 >= 100，实得 ${naturalPool.length}`)
      assert.ok(allPool.length >= 120, `${label} ${sourceId} 总词缀池（含地心）应 >= 120，实得 ${allPool.length}`)
    }

    for (const [sourceId, expectedTag, minCount] of regressionJewels) {
      const base = dataset.bases.find((entry) => entry.sourceId === sourceId)
      assert.ok(base, `${label} 缺少珠宝底材 ${sourceId}`)
      assert.equal(base.modifierProfileId, sourceId)
      assert.ok(base.tags.includes(expectedTag))
      const pool = eligibleModifierTiers(dataset, base, 86, { kind: 'normal' }, emptyState)
      assert.ok(pool.length >= minCount, `${label} ${sourceId} 词缀池回归：期望 >= ${minCount}，实得 ${pool.length}`)
    }
  }
})

test('[P0-2] finalizePoedbBases 与 normalizeCraftingDataset 兜底自动纠正基础三色珠宝 profile 与色系标签', () => {
  const finalized = finalizePoedbBases([
    {
      id: 'base:crimson',
      sourceId: 'Crimson_Jewel',
      name: '赤红珠宝',
      category: '珠宝',
      itemClass: 'Jewel',
      requiredLevel: 1,
      tags: ['default', 'jewel']
    },
    {
      id: 'base:viridian',
      sourceId: 'Viridian_Jewel',
      name: '翠绿珠宝',
      category: '珠宝',
      itemClass: 'Jewel',
      requiredLevel: 1,
      tags: ['default', 'jewel']
    },
    {
      id: 'base:cobalt',
      sourceId: 'Cobalt_Jewel',
      name: '钴蓝珠宝',
      category: '珠宝',
      itemClass: 'Jewel',
      requiredLevel: 1,
      tags: ['default', 'jewel']
    }
  ])
  assert.equal(finalized[0].modifierProfileId, 'Crimson_Jewel')
  assert.ok(finalized[0].tags.includes('strjewel'))
  assert.equal(finalized[1].modifierProfileId, 'Viridian_Jewel')
  assert.ok(finalized[1].tags.includes('dexjewel'))
  assert.equal(finalized[2].modifierProfileId, 'Cobalt_Jewel')
  assert.ok(finalized[2].tags.includes('intjewel'))

  // 模拟旧版 dataset.json 中 modifierProfileId 被错误写成 "Jewel" 且缺少色系标签的退化场景
  const legacyLike = structuredClone(intlRawDataset)
  for (const sourceId of ['Crimson_Jewel', 'Viridian_Jewel', 'Cobalt_Jewel']) {
    const base = legacyLike.bases.find((entry) => entry.sourceId === sourceId)
    base.modifierProfileId = 'Jewel'
    base.tags = ['default', 'jewel']
  }
  const normalized = normalizeCraftingDataset(legacyLike)
  const emptyState = normalizeCraftState({ rarity: 'rare' })
  for (const [sourceId, tag] of [['Crimson_Jewel', 'strjewel'], ['Viridian_Jewel', 'dexjewel'], ['Cobalt_Jewel', 'intjewel']]) {
    const base = normalized.bases.find((entry) => entry.sourceId === sourceId)
    assert.equal(base.modifierProfileId, sourceId)
    assert.ok(base.tags.includes(tag))
    const pool = eligibleModifierTiers(normalized, base, 86, { kind: 'normal' }, emptyState, { sources: ['natural', 'delve'] })
    assert.ok(pool.length >= 120)
  }
})

test('[P2-1b] 双服数据集与 mergeModifierGoals 均将负增益工艺词缀按越负越强排序（-7..-6 为 T1、-4 为 T3）', () => {
  for (const [label, dataset, nonChanRe, chanRe] of [
    ['cn', cnDataset, /非吟唱技能的总魔力消耗/, /^吟唱技能的总魔力消耗/],
    ['international', intlDataset, /Non-Channelling Skills have .* to Total Mana Cost/, /^Channelling Skills have .* to Total Mana Cost/]
  ]) {
    const ringNonChan = dataset.modifiers.find((m) =>
      m.modifierProfileId === 'Rings' && m.source === 'crafted' && m.tiers.some((t) => nonChanRe.test(t.text))
    )
    assert.ok(ringNonChan, `${label} 缺少戒指非引导减魔耗工艺词缀`)
    assert.deepEqual(
      ringNonChan.tiers.map((t) => [t.tier, t.values[0].min, t.values[0].max]),
      [[1, -7, -6], [2, -5, -5], [3, -4, -4]],
      `${label} 非引导减魔耗 tiers 应为 T1(-7..-6) > T2(-5) > T3(-4)`
    )
    assert.deepEqual(
      ringNonChan.craftedOptions.map((o) => [o.tier, o.values[0].min, o.values[0].max]),
      [[1, -7, -6], [2, -5, -5], [3, -4, -4]]
    )

    const ringChan = dataset.modifiers.find((m) =>
      m.modifierProfileId === 'Rings' && m.source === 'crafted' && m.tiers.some((t) => chanRe.test(t.text))
    )
    assert.ok(ringChan, `${label} 缺少戒指引导减魔耗工艺词缀`)
    assert.deepEqual(
      ringChan.tiers.map((t) => [t.tier, t.values[0].min, t.values[0].max]),
      [[1, -3, -3], [2, -2, -2], [3, -1, -1]]
    )
  }

  // 直接验证 mergeModifierGoals 构建逻辑对负增益与正增益词缀的排序
  const crafts = [
    { id: 'c1', itemClasses: ['戒指'], cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }], params: { hover: 'h-4', unlock: '' } },
    { id: 'c2', itemClasses: ['戒指'], cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 2 }], params: { hover: 'h-5', unlock: '' } },
    { id: 'c3', itemClasses: ['戒指'], cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 4 }], params: { hover: 'h-7', unlock: '' } },
    { id: 'p1', itemClasses: ['戒指'], cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }], params: { hover: 'h+20', unlock: '' } },
    { id: 'p2', itemClasses: ['戒指'], cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 4 }], params: { hover: 'h+55', unlock: '' } }
  ]
  const merged = mergeModifierGoals([
    {
      goalId: 'goal:neg-mana',
      modifierProfileId: 'Rings',
      groupId: 'NonChannellingManaCost',
      name: 'Non-Channelling Skills have # to Total Mana Cost',
      affixType: 'prefix',
      source: 'crafted',
      tiers: [
        { id: 't4', tier: 1, name: 'T1', requiredLevel: 60, weight: 0, text: 'Non-Channelling Skills have -4 to Total Mana Cost', hover: 'h-4', values: [{ min: -4, max: -4 }] },
        { id: 't5', tier: 2, name: 'T2', requiredLevel: 72, weight: 0, text: 'Non-Channelling Skills have -5 to Total Mana Cost', hover: 'h-5', values: [{ min: -5, max: -5 }] },
        { id: 't7', tier: 3, name: 'T3', requiredLevel: 81, weight: 0, text: 'Non-Channelling Skills have (-7—-6) to Total Mana Cost', hover: 'h-7', values: [{ min: -7, max: -6 }] }
      ]
    },
    {
      goalId: 'goal:pos-life',
      modifierProfileId: 'Rings',
      groupId: 'IncreasedLife',
      name: '+# to maximum Life',
      affixType: 'prefix',
      source: 'crafted',
      tiers: [
        { id: 'l1', tier: 1, name: 'T1', requiredLevel: 20, weight: 0, text: '+(20—25) to maximum Life', hover: 'h+20', values: [{ min: 20, max: 25 }] },
        { id: 'l2', tier: 2, name: 'T2', requiredLevel: 60, weight: 0, text: '+(55—65) to maximum Life', hover: 'h+55', values: [{ min: 55, max: 65 }] }
      ]
    }
  ], crafts)

  const negGoal = merged.find((g) => g.goalId === 'goal:neg-mana')
  assert.deepEqual(negGoal.tiers.map((t) => [t.tier, t.values[0].min]), [[1, -7], [2, -5], [3, -4]])
  const posGoal = merged.find((g) => g.goalId === 'goal:pos-life')
  assert.deepEqual(posGoal.tiers.map((t) => [t.tier, t.values[0].min]), [[1, 55], [2, 20]])
})

test('[P0-3] 官方市集查询负值增益词缀精确发出 { max: -6 }，负面惩罚词缀保持 { min: -X } 零回归', () => {
  // 国际服 R6 朱砂之戒：Non-Channelling Skills have -6 to Total Mana Cost (crafted)
  const intlRingText = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Optimizer Target',
    'Vermillion Ring',
    '--------',
    'Item Level: 84',
    '--------',
    '+85 to maximum Life',
    'Non-Channelling Skills have -6 to Total Mana Cost (crafted)',
    '+26% to Chaos Resistance'
  ].join('\n')
  const intlRingModel = createPriceCheckModel(parseItemInfo(intlRingText), intlCatalog, { initialSelection: 'all' })
  const intlManaStat = intlRingModel.stats.find((s) => s.id === 'explicit.stat_677564538' || s.id === 'crafted.stat_677564538')
  assert.ok(intlManaStat, '应解析出国际服非引导减魔耗词缀')
  assert.equal(intlManaStat.valueMultiplier, -1)
  assert.equal(intlManaStat.min, 6)
  assert.equal(intlManaStat.max, undefined)
  const intlManaFilter = buildOfficialTradeQuery(intlRingModel).query.stats[0].filters.find((f) => f.id === intlManaStat.id)
  assert.deepEqual(intlManaFilter.value, { min: undefined, max: -6, option: undefined })

  // 国服：非吟唱技能的总魔力消耗 -6
  const cnRingText = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '试算目标',
    '朱砂之戒',
    '--------',
    '物品等级: 84',
    '--------',
    '+85 最大生命',
    '非吟唱技能的总魔力消耗 -6 (crafted)'
  ].join('\n')
  const cnRingModel = createPriceCheckModel(parseItemInfo(cnRingText), cnCatalog, { initialSelection: 'all' })
  const cnManaStat = cnRingModel.stats.find((s) => s.id === 'explicit.stat_677564538' || s.id === 'crafted.stat_677564538')
  assert.ok(cnManaStat, '应解析出国服非引导减魔耗词缀')
  assert.equal(cnManaStat.valueMultiplier, -1)
  assert.equal(cnManaStat.min, 6)
  assert.equal(cnManaStat.max, undefined)
  const cnManaFilter = buildOfficialTradeQuery(cnRingModel).query.stats[0].filters.find((f) => f.id === cnManaStat.id)
  assert.deepEqual(cnManaFilter.value, { min: undefined, max: -6, option: undefined })

  // 其他负值增益词缀（引导减魔耗、承受物理伤害减少、减药剂充能消耗、减敌方火抗、减属性需求）
  const beneficialCases = [
    [intlCatalog, 'Rings', 'Vermillion Ring', 'Channelling Skills have -3 to Total Mana Cost', 'explicit.stat_2421446548', -3],
    [intlCatalog, 'Belts', 'Stygian Vise', '-40 Physical Damage taken from Attack Hits', 'explicit.stat_3441651621', -40],
    [cnCatalog, '腰带', '皮革腰带', '减少 15% 药剂充能使用', 'explicit.stat_644456512', -15],
    [intlCatalog, 'Body Armours', 'Royal Plate', '10% reduced Physical Damage taken', 'explicit.stat_3853018505', -10],
    [intlCatalog, 'Body Armours', 'Royal Plate', '20% reduced Attribute Requirements', 'explicit.stat_3639275092', -20],
    [cnCatalog, '头盔', '皇家坚盔', '周围敌人的火焰抗性 -9%', 'explicit.stat_3914021960', -9]
  ]
  for (const [catalog, itemClass, baseName, modLine, expectedId, expectedMax] of beneficialCases) {
    const isCn = catalog === cnCatalog
    const itemText = isCn
      ? `物品类别: ${itemClass}\n稀 有 度: 稀有\n测试\n${baseName}\n--------\n物品等级: 84\n--------\n${modLine}`
      : `Item Class: ${itemClass}\nRarity: Rare\nTest\n${baseName}\n--------\nItem Level: 84\n--------\n${modLine}`
    const model = createPriceCheckModel(parseItemInfo(itemText), catalog, { initialSelection: 'all' })
    const stat = model.stats.find((s) => s.id === expectedId)
    assert.ok(stat, `未匹配到预期词缀 ${expectedId} (${modLine})`)
    const filter = buildOfficialTradeQuery(model).query.stats[0].filters.find((f) => f.id === expectedId)
    assert.deepEqual(filter.value, { min: undefined, max: expectedMax, option: undefined }, `${modLine} 应发出 max: ${expectedMax}`)
  }

  // 反例：负面惩罚词缀（卡鲁之血回复速度减慢、卡兰德反射负属性、增加技能魔耗、减少药剂充能获取）必须保持 { min: -X, max: undefined }
  const penaltyCases = [
    [cnCatalog, '生命药剂', '圣化生命药剂', '回复速度减慢 45%', 'explicit.stat_173226756', -45],
    [intlCatalog, 'Life Flasks', 'Sanctified Life Flask', '45% reduced Recovery rate', 'explicit.stat_173226756', -45],
    [cnCatalog, '戒指', '紫晶戒指', '-35 全属性', 'explicit.stat_1379411836', -35],
    [intlCatalog, 'Rings', 'Amethyst Ring', '10% increased Mana Cost of Skills', 'explicit.stat_474294393', -10],
    [intlCatalog, 'Belts', 'Leather Belt', '15% reduced Flask Charges gained', 'explicit.stat_1452809865', -15]
  ]
  for (const [catalog, itemClass, baseName, modLine, expectedId, expectedMin] of penaltyCases) {
    const isCn = catalog === cnCatalog
    const itemText = isCn
      ? `物品类别: ${itemClass}\n稀 有 度: 稀有\n测试\n${baseName}\n--------\n物品等级: 84\n--------\n${modLine}`
      : `Item Class: ${itemClass}\nRarity: Rare\nTest\n${baseName}\n--------\nItem Level: 84\n--------\n${modLine}`
    const model = createPriceCheckModel(parseItemInfo(itemText), catalog, { initialSelection: 'all' })
    const stat = model.stats.find((s) => s.id === expectedId)
    assert.ok(stat, `未匹配到惩罚词缀 ${expectedId} (${modLine})`)
    const filter = buildOfficialTradeQuery(model).query.stats[0].filters.find((f) => f.id === expectedId)
    assert.deepEqual(filter.value, { min: expectedMin, max: undefined, option: undefined }, `惩罚词缀 ${modLine} 必须保持 min: ${expectedMin}`)
  }

  assert.equal(isNegativeBeneficialStat({ text: 'Non-Channelling Skills have -6 to Total Mana Cost' }), true)
  assert.equal(isNegativeBeneficialStat({ text: '10% increased Mana Cost of Skills' }), false)
  assert.equal(isNegativeBeneficialStat({ text: '回复速度减慢 45%' }), false)
  assert.equal(isNegativeBeneficialStat({ text: '-1% Chance to Block Attack Damage for every 200 Fire Damage taken from Hits Recently' }), false)
})

test('[P1-1] 双值点伤词缀按算术均值构造 min 门槛，单值与非点伤双数值词缀不受误伤', () => {
  // R1 国际服单手斧：Adds 19 to 39 Physical Damage -> (19 + 39) / 2 = 29
  const axeText = [
    'Item Class: One Hand Axes',
    'Rarity: Rare',
    'Optimizer Target',
    'Siege Axe',
    '--------',
    'Item Level: 84',
    '--------',
    '155% increased Physical Damage',
    'Adds 19 to 39 Physical Damage',
    '23% increased Attack Speed'
  ].join('\n')
  const axeModel = createPriceCheckModel(parseItemInfo(axeText), intlCatalog, { initialSelection: 'all' })
  const flatPhys = axeModel.stats.find((s) => s.id === 'explicit.stat_1940865751')
  assert.ok(flatPhys, '应匹配局部物理点伤 explicit.stat_1940865751')
  assert.deepEqual(flatPhys.values, [19, 39])
  assert.equal(flatPhys.min, 29)
  assert.equal(flatPhys.max, undefined)
  const axeFilter = buildOfficialTradeQuery(axeModel).query.stats[0].filters.find((f) => f.id === flatPhys.id)
  assert.deepEqual(axeFilter.value, { min: 29, max: undefined, option: undefined })

  // R8 国际服凶残之凝深渊珠宝：5 to 7 Added Physical Damage with Axe Attacks -> (5 + 7) / 2 = 6
  const jewelText = [
    'Item Class: Abyss Jewels',
    'Rarity: Rare',
    'Optimizer Target',
    'Murderous Eye Jewel',
    '--------',
    'Item Level: 84',
    '--------',
    '+31 to maximum Life',
    '5 to 7 Added Physical Damage with Axe Attacks'
  ].join('\n')
  const jewelModel = createPriceCheckModel(parseItemInfo(jewelText), intlCatalog, { initialSelection: 'all' })
  const axeAdded = jewelModel.stats.find((s) => s.id === 'explicit.stat_311030839')
  assert.ok(axeAdded, '应匹配斧攻击物理点伤 explicit.stat_311030839')
  assert.deepEqual(axeAdded.values, [5, 7])
  assert.equal(axeAdded.min, 6)
  const jewelFilter = buildOfficialTradeQuery(jewelModel).query.stats[0].filters.find((f) => f.id === axeAdded.id)
  assert.deepEqual(jewelFilter.value, { min: 6, max: undefined, option: undefined })

  // 国服单手斧：该装备附加 19 - 39 基础物理伤害 -> 29
  const cnAxeText = [
    '物品类别: 单手斧',
    '稀 有 度: 稀有',
    '测试斧',
    '破城斧',
    '--------',
    '物品等级: 84',
    '--------',
    '该装备附加 19 - 39 基础物理伤害'
  ].join('\n')
  const cnAxeModel = createPriceCheckModel(parseItemInfo(cnAxeText), cnCatalog, { initialSelection: 'all' })
  const cnFlatPhys = cnAxeModel.stats.find((s) => s.id === 'explicit.stat_1940865751')
  assert.ok(cnFlatPhys, '国服应匹配局部物理点伤 explicit.stat_1940865751')
  assert.equal(cnFlatPhys.min, 29)
  const cnAxeFilter = buildOfficialTradeQuery(cnAxeModel).query.stats[0].filters.find((f) => f.id === cnFlatPhys.id)
  assert.deepEqual(cnAxeFilter.value, { min: 29, max: undefined, option: undefined })

  // 非整数均值（5..8 -> 6.5）
  assert.deepEqual(
    originalValueBounds([5, 8], { matcher: 'Adds # to # Physical Damage', text: 'Adds 5 to 8 Physical Damage' }),
    { min: 6.5, max: undefined }
  )

  // 反例：普通单值与非点伤双数值词缀（如几率+秒数、双独立属性、持续伤害+秒数）绝不取算术均值
  assert.deepEqual(
    originalValueBounds([85], { matcher: '+# to maximum Life', text: '+85 to maximum Life' }),
    { min: 85, max: undefined }
  )
  assert.equal(
    isTwoValueFlatDamageStat([10, 4], { matcher: '#% chance to gain Phasing for # seconds', text: '10% chance to gain Phasing for 4 seconds' }),
    false
  )
  assert.deepEqual(
    originalValueBounds([10, 4], { matcher: '#% chance to gain Phasing for # seconds', text: '10% chance to gain Phasing for 4 seconds' }),
    { min: 4, max: undefined }
  )
  assert.equal(
    isTwoValueFlatDamageStat([100, 3], { matcher: 'You take # Chaos Damage per second for # seconds on Kill', text: 'You take 100 Chaos Damage per second for 3 seconds on Kill' }),
    false
  )
  assert.deepEqual(
    originalValueBounds([100, 3], { matcher: 'You take # Chaos Damage per second for # seconds on Kill', text: 'You take 100 Chaos Damage per second for 3 seconds on Kill' }),
    { min: 3, max: undefined }
  )
  assert.equal(
    isTwoValueFlatDamageStat([2, 6], { matcher: '+# to maximum number of Sacred Wisps +# to number of Sacred Wisps Summoned' }),
    false
  )
  assert.deepEqual(
    originalValueBounds([2, 6], { matcher: '+# to maximum number of Sacred Wisps +# to number of Sacred Wisps Summoned' }),
    { min: 2, max: undefined }
  )
})

test('[P1-2] 3.30.0 拓印野兽改名 Craicic Croaker / 深海鸣蛙 正确映射到 beast:craicic-chimeral 且与深海裂齿兽解耦', () => {
  for (const alias of ['Craicic Croaker', '深海鸣蛙', 'Craicic Chimeral', '深海奇美拉', 'beast:craicic-croaker', 'beast:craicic-chimeral']) {
    const resolved = resolveCraftingResource(alias)
    assert.equal(resolved?.resourceId, 'beast:craicic-chimeral', `${alias} 应映射到 beast:craicic-chimeral`)
  }
  for (const alias of ['Craicic Maw', '深海巨口', '深海裂齿兽', 'beast:craicic-maw']) {
    const resolved = resolveCraftingResource(alias)
    assert.equal(resolved?.resourceId, 'beast:craicic-maw', `${alias} 应映射到 beast:craicic-maw（不再与奇美拉串价）`)
  }
  assert.equal(resolveCraftingResource('大地针背兽')?.resourceId, 'beast:farric-goliath')
  assert.equal(resolveCraftingResource('暗夜收割者')?.resourceId, 'beast:fenumal-scrabbler')

  // 模拟 poe.ninja 3.30.0 行情快照包含 Craicic Croaker 与 Craicic Maw
  const normalized = normalizePoeNinjaCatalogPrices({
    updatedAt: '2026-12-23T13:44:33.967Z',
    indexes: {
      exactByName: {
        'craicic croaker': { name: 'Craicic Croaker', chaosValue: 228.9, source: 'poe.ninja:stash:Beast' },
        'craicic maw': { name: 'Craicic Maw', chaosValue: 2, source: 'poe.ninja:stash:Beast' }
      }
    }
  })
  const chimeralRecord = normalized.find((r) => r.resourceId === 'beast:craicic-chimeral')
  const mawRecord = normalized.find((r) => r.resourceId === 'beast:craicic-maw')
  assert.equal(chimeralRecord?.sellAverage, 228.9)
  assert.equal(mawRecord?.sellAverage, 2)

  // 验证 expandPriceMapAliases 双向镜像全部别名与历史 hash ID
  const expandedFromCroakerId = expandPriceMapAliases({
    'beast:craicic-croaker': 228.9,
    'beast:craicic-maw': 2
  })
  assert.equal(expandedFromCroakerId['beast:craicic-chimeral'], 228.9)
  assert.equal(expandedFromCroakerId[stableCraftingId('resource', 'Craicic Croaker')], 228.9)
  assert.equal(expandedFromCroakerId[stableCraftingId('resource', '深海鸣蛙')], 228.9)
  assert.equal(expandedFromCroakerId[stableCraftingId('resource', 'Craicic Chimeral')], 228.9)
  assert.equal(expandedFromCroakerId['beast:craicic-maw'], 2)
  assert.equal(expandedFromCroakerId[stableCraftingId('resource', '深海裂齿兽')], 2)

  const expandedFromHash = expandPriceMapAliases({
    [stableCraftingId('resource', 'Craicic Croaker')]: 228.9
  })
  assert.equal(expandedFromHash['beast:craicic-chimeral'], 228.9)
})

test('[盲审 P1-1 & P1-2] 负增益极性精确区分效率/敌方减伤惩罚与高频药剂充能/法伤减免/less消耗', () => {
  // P1-1 反例：Mana Cost Efficiency 降低、敌方减伤、跨子句输出降伤均为负面惩罚 -> 必须保持 { min: -X }
  const p1PenaltyCases = [
    [intlCatalog, 'Rings', 'Amethyst Ring', '10% reduced Mana Cost Efficiency', 'explicit.stat_4101445926', -10],
    [cnCatalog, '戒指', '紫晶戒指', '减少 10% 魔力消耗效用', 'explicit.stat_4101445926', -10],
    [intlCatalog, 'Body Armours', 'Royal Plate', 'Consecrated Ground you create applies 5% reduced Damage taken to Enemies', 'explicit.stat_2474564741', -5],
    [cnCatalog, '胸甲', '皇家板甲', '你创造的奉献地面可以使敌人受到的伤害降低 5%', 'explicit.stat_2474564741', -5],
    [cnCatalog, '胸甲', '皇家板甲', '敌人每受到一种元素异常状态影响， 击中和异常状态造成的元素伤害降低 10%', 'explicit.stat_2605663324', -10],
    [cnCatalog, '头盔', '皇家坚盔', '周围敌人受到的物理伤害降低 8%', 'explicit.stat_415837237', -8]
  ]
  for (const [catalog, itemClass, baseName, modLine, expectedId, expectedMin] of p1PenaltyCases) {
    const isCn = catalog === cnCatalog
    const itemText = isCn
      ? `物品类别: ${itemClass}\n稀 有 度: 稀有\n测试\n${baseName}\n--------\n物品等级: 84\n--------\n${modLine}`
      : `Item Class: ${itemClass}\nRarity: Rare\nTest\n${baseName}\n--------\nItem Level: 84\n--------\n${modLine}`
    const model = createPriceCheckModel(parseItemInfo(itemText), catalog, { initialSelection: 'all' })
    const stat = model.stats.find((s) => s.id === expectedId)
    assert.ok(stat, `未匹配到惩罚词缀 ${expectedId} (${modLine})`)
    const filter = buildOfficialTradeQuery(model).query.stats[0].filters.find((f) => f.id === expectedId)
    assert.deepEqual(filter.value, { min: expectedMin, max: undefined, option: undefined }, `P1-1 惩罚词缀 ${modLine} 必须保持 min: ${expectedMin}`)
  }

  // 额外跨逗号/守卫/巡逻队敌方减伤惩罚均返回 false，而玩家自身减免来自敌人伤害返回 true
  assert.equal(isNegativeBeneficialStat({ text: '在虚无玉范围内的敌人，根据和虚无玉的距离最多减少承受 6% 伤害' }), false)
  assert.equal(isNegativeBeneficialStat({ text: '巡守群减少承受 5% 伤害' }), false)
  assert.equal(isNegativeBeneficialStat({ text: '守卫减少 5% 承受伤害' }), false)
  assert.equal(isNegativeBeneficialStat({ text: '你减少承受 20% 来自中毒敌人暴击的额外伤害' }), true)

  // P1-2 正例：药剂减充能（双服）、低魔法术承伤降低、低血生命技能消耗总降 -> 必须发出 { max: -X }
  const p1BeneficialCases = [
    [intlCatalog, 'Utility Flasks', 'Quicksilver Flask', '25% reduced Charges per use', 'explicit.stat_388617051', -25],
    [cnCatalog, '功能药剂', '水银药剂', '每次使用减少 25% 充能', 'explicit.stat_388617051', -25],
    [intlCatalog, 'Body Armours', 'Royal Plate', '15% reduced Spell Damage taken when on Low Mana', 'explicit.stat_3557561376', -15],
    [intlCatalog, 'Body Armours', 'Royal Plate', '10% less Life cost of Skills while on Low Life', 'explicit.stat_3452986510', -10]
  ]
  for (const [catalog, itemClass, baseName, modLine, expectedId, expectedMax] of p1BeneficialCases) {
    const isCn = catalog === cnCatalog
    const itemText = isCn
      ? `物品类别: ${itemClass}\n稀 有 度: 稀有\n测试\n${baseName}\n--------\n物品等级: 84\n--------\n${modLine}`
      : `Item Class: ${itemClass}\nRarity: Rare\nTest\n${baseName}\n--------\nItem Level: 84\n--------\n${modLine}`
    const model = createPriceCheckModel(parseItemInfo(itemText), catalog, { initialSelection: 'all' })
    const stat = model.stats.find((s) => s.id === expectedId)
    assert.ok(stat, `未匹配到正面负增益词缀 ${expectedId} (${modLine})`)
    const filter = buildOfficialTradeQuery(model).query.stats[0].filters.find((f) => f.id === expectedId)
    assert.deepEqual(filter.value, { min: undefined, max: expectedMax, option: undefined }, `P1-2 负增益词缀 ${modLine} 必须发出 max: ${expectedMax}`)
  }
})

test('[盲审 P2-1] mergeStatIntoList 正负词缀合并翻转符号时同步更新 existing.matcher', () => {
  const stats = []
  mergeStatIntoList(stats, {
    id: 'explicit.stat_3853018505',
    type: 'explicit',
    label: '数值% increased Physical Damage taken',
    text: '5% increased Physical Damage taken',
    matcher: '#% increased Physical Damage taken',
    refs: ['#% increased Physical Damage taken'],
    values: [5],
    valueMultiplier: 1,
    min: 5,
    max: undefined,
    enabled: true,
    sources: [{ key: 's1', values: [5], valueMultiplier: 1 }]
  })
  mergeStatIntoList(stats, {
    id: 'explicit.stat_3853018505',
    type: 'explicit',
    label: '数值% increased Physical Damage taken',
    text: '20% reduced Physical Damage taken',
    matcher: '#% reduced Physical Damage taken',
    refs: ['#% increased Physical Damage taken'],
    values: [-20],
    valueMultiplier: -1,
    min: 20,
    max: undefined,
    enabled: true,
    sources: [{ key: 's2', values: [-20], valueMultiplier: -1 }]
  })
  assert.equal(stats.length, 1)
  assert.deepEqual(stats[0].values, [-15])
  assert.equal(stats[0].valueMultiplier, -1)
  assert.equal(stats[0].matcher, '#% reduced Physical Damage taken')
  assert.equal(stats[0].min, 15)
  assert.equal(stats[0].max, undefined)
})

test('[盲审 P2-2] isTwoValueFlatDamageStat 优先 matcher 模板且文本回退先剥离 Alt 括号区间', () => {
  // 含 Alt 括号区间与非点伤双数值时，无论是否提供 matcher 均不得误判
  assert.equal(
    isTwoValueFlatDamageStat([10, 4], {
      matcher: '#% chance to deal Double Damage for # seconds',
      text: '10(8-12)% chance to deal Double Damage for 4(3-5) seconds'
    }),
    false
  )
  assert.equal(
    isTwoValueFlatDamageStat([10, 4], {
      text: '10(8-12)% chance to deal Double Damage for 4(3-5) seconds'
    }),
    false
  )
  assert.equal(
    isTwoValueFlatDamageStat([10, 4], {
      text: '10(8-12)% chance to deal Double Damage and 4(3-5)% increased Attack Speed'
    }),
    false
  )
  // 真实双值点伤即使带 Alt 括号区间，剥离后仍精确命中均值
  assert.equal(
    isTwoValueFlatDamageStat([19, 39], {
      text: 'Adds 19(17-22) to 39(36-42) Physical Damage'
    }),
    true
  )
  assert.deepEqual(
    originalValueBounds([19, 39], {
      text: 'Adds 19(17-22) to 39(36-42) Physical Damage'
    }),
    { min: 29, max: undefined }
  )
})
