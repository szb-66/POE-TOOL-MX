import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { normalizeModuleTwo, isSmartExaltedEnabled } from '../shared/affixConfig.js'
import { buildCraftingCurrencyPreflight } from '../shared/currencyPreflight.js'
import { buildCraftingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { normalizeItemPreset } from '../src/utils/itemPreset.js'
import { collectCraftingConfigurationIssues } from '../src/domains/configurationGuide/configurationIssues.js'
import { CraftingDataRepository } from '../electron/modules/crafting/dataRepository.js'
import { evaluateSmartExaltedPlan } from '../electron/modules/crafting/exaltedAdvisor.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { pythonPath } from './helpers/python.js'

const SCRIPTS_DIR = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))

function runPython(script) {
  const executed = spawnSync(pythonPath, ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(executed.status, 0, executed.stderr || executed.stdout)
  return JSON.parse(executed.stdout.trim().split(/\r?\n/).at(-1))
}

function catalogCondition(effectPattern, { affixType = '', minTier = null, id = 'c' } = {}) {
  return {
    id,
    enabled: true,
    kind: 'catalog',
    keyword: effectPattern,
    displayName: effectPattern,
    effectPattern,
    affixType,
    minTier,
    tiers: []
  }
}

function keywordCondition(keyword, id = 'k') {
  return {
    id,
    enabled: true,
    kind: 'keyword',
    keyword,
    displayName: keyword,
    effectPattern: '',
    affixType: '',
    minTier: null,
    tiers: []
  }
}

function makeItem({
  category = '戒指',
  rarity = '稀有',
  baseName = '紫晶戒指',
  name = '测试物品',
  level = 86,
  modifiers = [],
  influences = [],
  isCorrupted = false,
  isMirrored = false,
  isLegendary = false
} = {}) {
  return {
    category,
    rarity,
    baseName,
    name,
    level,
    modifiers,
    detailedMods: modifiers,
    explicitMods: modifiers.map((entry) => entry.text),
    influences,
    isCorrupted,
    isMirrored,
    isLegendary
  }
}

test('旧预设迁移默认不勾选改造/点金崇高石，且不误继承混沌模式 enableExalted', () => {
  const legacyAlt = normalizeItemPreset({
    id: 'legacy-alt',
    name: '老改造预设',
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableAugmentation: true,
      enableRegal: true,
      enableExalted: true,
      affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
    }
  })
  assert.equal(legacyAlt.moduleTwo.enableAlterationExalted, false)
  assert.equal(legacyAlt.moduleTwo.enableAlchemyExalted, false)
  assert.equal(isSmartExaltedEnabled(legacyAlt.moduleTwo), false)
  assert.ok(!buildCraftingCurrencyPreflight(legacyAlt).includes('exalted'))

  const legacyAlch = normalizeItemPreset({
    id: 'legacy-alch',
    name: '老点金预设',
    moduleTwo: {
      enabled: true,
      mode: 'alchemy',
      enableExalted: true,
      affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
    }
  })
  assert.equal(legacyAlch.moduleTwo.enableAlchemyExalted, false)
  assert.equal(isSmartExaltedEnabled(legacyAlch.moduleTwo), false)
  assert.ok(!buildCraftingCurrencyPreflight(legacyAlch).includes('exalted'))

  const legacyChaos = normalizeModuleTwo({
    enabled: true,
    mode: 'chaos',
    enableExalted: true
  })
  assert.equal(legacyChaos.enableExalted, true)
  assert.equal(isSmartExaltedEnabled(legacyChaos), false)
  assert.deepEqual(
    buildCraftingCurrencyPreflight({ moduleTwo: legacyChaos, moduleThree: { enabled: false } }),
    ['wisdom', 'alchemy', 'scouring', 'chaos', 'exalted']
  )

  const newAltPreset = normalizeItemPreset({
    id: 'new-alt',
    name: '改造崇高',
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableAugmentation: true,
      enableRegal: true,
      enableAlterationExalted: true,
      affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
    }
  })
  assert.equal(isSmartExaltedEnabled(newAltPreset.moduleTwo), true)
  assert.deepEqual(
    buildCraftingCurrencyPreflight(newAltPreset),
    ['wisdom', 'transmutation', 'scouring', 'alteration', 'augmentation', 'regal', 'exalted']
  )

  const newAlchPreset = normalizeItemPreset({
    id: 'new-alch',
    name: '点金崇高',
    moduleTwo: {
      enabled: true,
      mode: 'alchemy',
      enableAlchemyExalted: true,
      affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
    }
  })
  assert.equal(isSmartExaltedEnabled(newAlchPreset.moduleTwo), true)
  assert.deepEqual(
    buildCraftingCurrencyPreflight(newAlchPreset),
    ['wisdom', 'scouring', 'alchemy', 'exalted']
  )

  const missingExaltCheck = collectCraftingConfigurationIssues({
    itemPosition: { x: 100, y: 100 },
    currencyPositions: {
      wisdom: { x: 1, y: 1 },
      scouring: { x: 2, y: 2 },
      alchemy: { x: 3, y: 3 }
    },
    preset: newAlchPreset
  })
  assert.equal(missingExaltCheck.ok, false)
  assert.ok(missingExaltCheck.issues.some((entry) => entry.id === 'currency.exalted'))
})

test('evaluateSmartExaltedPlan 严格遵守 3.30 硬规则（稀有度、6词/珠宝4词上限、药剂、槽位匹配、低T占坑、0命中防空烧）', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const dataset = repo.getDataset()

  const threeT1Group = {
    id: 'g-3t1',
    name: '三T1戒指',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'life' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'fire' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'cold' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }

  // 1. 魔法物品不可直接补崇高
  const magicRing = makeItem({
    rarity: '魔法',
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ]
  })
  const magicPlan = evaluateSmartExaltedPlan(magicRing, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(magicPlan.shouldExalted, false)
  assert.equal(magicPlan.reason, 'not_rare')

  // 2. 药剂不可使用崇高石
  const flask = makeItem({
    category: '功能药剂',
    baseName: '水银药剂',
    rarity: '稀有',
    modifiers: [{ type: 'prefix', affixType: 'prefix', tier: 1, text: '持续时间延长 35%' }]
  })
  const flaskPlan = evaluateSmartExaltedPlan(flask, [threeT1Group], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(flaskPlan.shouldExalted, false)
  assert.equal(flaskPlan.reason, 'flask_unsupported')

  // 3. 普通装备 6 词缀满位（3P+3S）不可使用崇高石
  const fullSixModRing = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'prefix', affixType: 'prefix', tier: 2, text: '+65 最大魔力' },
      { type: 'prefix', affixType: 'prefix', tier: 2, text: '+40 最大能量护盾' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 2, text: '+40% 闪电抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 2, text: '+45 力量' }
    ]
  })
  const fullRingPlan = evaluateSmartExaltedPlan(fullSixModRing, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(fullRingPlan.shouldExalted, false)
  assert.equal(fullRingPlan.reason, 'affixes_full')

  // 4. 珠宝 4 词缀满位（2P+2S）不可使用崇高石
  const fullJewel = makeItem({
    category: '珠宝',
    baseName: '赤红珠宝',
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '最大生命提高 7%' },
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '物理伤害提高 12%' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+12% 火焰抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+12% 闪电抗性' }
    ]
  })
  const jewelGoal = {
    id: 'g-jewel',
    name: '三词珠宝',
    enabled: true,
    requiredAffixes: [
      catalogCondition('最大生命提高 #%', { affixType: 'prefix', minTier: 1, id: 'jl' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'jf' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'jc' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const fullJewelPlan = evaluateSmartExaltedPlan(fullJewel, [jewelGoal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(fullJewelPlan.shouldExalted, false)
  assert.equal(fullJewelPlan.reason, 'affixes_full')
  assert.equal(fullJewelPlan.maxPrefixes, 2)
  assert.equal(fullJewelPlan.maxSuffixes, 2)

  // 5. 后缀已满（3S）、仅剩空前缀，但缺失的是后缀目标 -> 跳过崇高
  const suffixFullRing = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 2, text: '+40% 闪电抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 2, text: '+45 力量' }
    ]
  })
  const suffixFullPlan = evaluateSmartExaltedPlan(suffixFullRing, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(suffixFullPlan.shouldExalted, false)
  assert.equal(suffixFullPlan.reason, 'no_open_slot_for_target')

  // 6. 低 T 同词缀占坑 -> 跳过崇高
  const lowTierBlockedRing = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 5, text: '+18% 冰霜抗性' }
    ]
  })
  const blockedPlan = evaluateSmartExaltedPlan(lowTierBlockedRing, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(blockedPlan.shouldExalted, false)
  assert.equal(blockedPlan.reason, 'blocked')

  // 7. 单目标词缀但当前 0 命中（虽然只差 1 条，但尚未命中任何目标）-> 保守跳过防空烧
  const singleModGoal = {
    id: 'g-single',
    name: '单生命目标',
    enabled: true,
    requiredAffixes: [catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'life1' })],
    selectedAffixes: [],
    selectedCount: 1
  }
  const zeroHitRare = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 3, text: '+40 最大魔力' },
      { type: 'suffix', affixType: 'suffix', tier: 3, text: '+25 力量' },
      { type: 'suffix', affixType: 'suffix', tier: 4, text: '+20 敏捷' },
      { type: 'suffix', affixType: 'suffix', tier: 4, text: '+20 智慧' }
    ]
  })
  const zeroHitPlan = evaluateSmartExaltedPlan(zeroHitRare, [singleModGoal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(zeroHitPlan.shouldExalted, false)
  assert.equal(zeroHitPlan.reason, 'no_matched_progress')

  // 8. 物品等级不足以自然掷出所选最低 T 级 -> 跳过崇高
  const lowIlvlRing = makeItem({
    level: 20,
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
      { type: 'prefix', affixType: 'prefix', tier: 4, text: '+20 最大魔力' }
    ]
  })
  const lowIlvlPlan = evaluateSmartExaltedPlan(lowIlvlRing, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(lowIlvlPlan.shouldExalted, false)
  assert.equal(lowIlvlPlan.reason, 'target_unrollable_by_exalted')
})

test('evaluateSmartExaltedPlan 纯基于达标条件判断（不依赖价格：点金/改造、匹配池、3同侧富豪桥接、自定义关键词与剪贴板联调）', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const dataset = repo.getDataset()

  const threeT1Goal = {
    id: 'g-3t1',
    name: '三T1戒指',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'life1' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'fire1' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'cold1' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }

  // 1. 点金模式：已命中 2/3 目标、仅差 1 条 T1 冰抗且有空后缀 -> 无需任何价格快照直接触发补崇高
  const fourModTwoT1 = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'prefix', affixType: 'prefix', tier: 3, text: '+40 最大魔力' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
      { type: 'suffix', affixType: 'suffix', tier: 3, text: '+25 力量' }
    ]
  })
  const alchOneAway = evaluateSmartExaltedPlan(fourModTwoT1, [threeT1Goal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(alchOneAway.shouldExalted, true)
  assert.equal(alchOneAway.reason, 'exalted_one_away')
  assert.ok(alchOneAway.hitProbability > 0)

  // 2. 点金模式：距离达标仍缺 2 条 -> 保守跳过补崇高
  const fourModOneT1 = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'prefix', affixType: 'prefix', tier: 3, text: '+40 最大魔力' },
      { type: 'suffix', affixType: 'suffix', tier: 3, text: '+25 力量' },
      { type: 'suffix', affixType: 'suffix', tier: 4, text: '+20 敏捷' }
    ]
  })
  const alchTwoAway = evaluateSmartExaltedPlan(fourModOneT1, [threeT1Goal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(alchTwoAway.shouldExalted, false)
  assert.equal(alchTwoAway.reason, 'too_many_missing')

  // 3. 匹配池（selectedAffixes + selectedCount）：必选 T1 生命 + 3选2 T1 元素抗性 -> 命中率大于单抗性并触发补崇高
  const poolGoal = {
    id: 'g-pool',
    name: 'T1生命+双T1抗池',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'life1' })
    ],
    selectedAffixes: [
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'fire1' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'cold1' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'light1' })
    ],
    selectedCount: 2
  }
  const poolPlan = evaluateSmartExaltedPlan(fourModTwoT1, [poolGoal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(poolPlan.shouldExalted, true)
  assert.ok(poolPlan.hitProbability > alchOneAway.hitProbability, '匹配池 2 选 1 补词命中率应高于单目标')

  // 4. 改造模式：魔法命中 2 条 -> 富豪歪出无关前缀变 3 词稀有（仍差 1 条、有空后缀）-> 触发补崇高
  const postRegalRare = makeItem({
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'prefix', affixType: 'prefix', tier: 4, text: '+30 最大魔力' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ]
  })
  const altExaltPlan = evaluateSmartExaltedPlan(postRegalRare, [threeT1Goal], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(altExaltPlan.shouldExalted, true)
  assert.equal(altExaltPlan.reason, 'exalted_one_away')

  // 5. 改造模式富豪桥接：3 条同侧后缀目标（魔法最多 1 条后缀，永远凑不到差 1 条），已命中 1 条 -> 触发 shouldRegalBridge
  const threeSuffixGoal = {
    id: 'g-3s',
    name: '三T1抗性戒指',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f1' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'c1' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'l1' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const magicOneSuffixHit = makeItem({
    rarity: '魔法',
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 3, text: '+40 最大魔力' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ]
  })
  const bridgePlan = evaluateSmartExaltedPlan(magicOneSuffixHit, [threeSuffixGoal], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(bridgePlan.shouldExalted, false)
  assert.equal(bridgePlan.shouldRegalBridge, true)
  assert.equal(bridgePlan.reason, 'regal_bridge_required')

  // 对比：1前+2后目标（魔法态可以洗出 1前+1后 达到差 1 条），魔法仅命中 1 条时不提前桥接富豪
  const noPrematureBridge = evaluateSmartExaltedPlan(magicOneSuffixHit, [threeT1Goal], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(noPrematureBridge.shouldRegalBridge, false)

  // 6. 自定义关键词：已命中 1 条、差 1 条、有空位 -> 放行补崇高
  const keywordGoal = {
    id: 'g-kw',
    name: '双关键词',
    enabled: true,
    requiredAffixes: [keywordCondition('最大生命', 'k1'), keywordCondition('火焰抗性', 'k2')],
    selectedAffixes: [],
    selectedCount: 1
  }
  const kwPlan = evaluateSmartExaltedPlan(fourModOneT1, [keywordGoal], {
    mode: 'alchemy',
    enableExalted: true,
    dataset: null
  })
  assert.equal(kwPlan.shouldExalted, true)

  // 7. evaluateClipboardItem 端到端联调：勾选点金崇高石时产出 exaltedPlan（无需价格），未勾选时不产出
  const clipboardText = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '魔灵 缠绕',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "极雄之" (等阶：1) — 生命 }',
    '+78 最大生命',
    '{ 前缀属性 "微光之" (等阶：3) — 魔力 }',
    '+40 最大魔力',
    '{ 后缀属性 "熔岩之" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46% 火焰抗性',
    '{ 后缀属性 "巨熊之" (等阶：3) — 属性 }',
    '+25 力量'
  ].join('\n')

  const craftingStub = {
    resolveCatalogAffixType: (cond) => repo.resolveCatalogAffixType(cond),
    getSmartExaltedContext: () => ({ dataset })
  }
  const withSmartExalt = evaluateClipboardItem({
    clipboardText,
    config: {
      moduleTwo: {
        enabled: true,
        mode: 'alchemy',
        enableAlchemyExalted: true,
        affixGroups: [threeT1Goal]
      }
    },
    crafting: craftingStub
  })
  assert.equal(withSmartExalt.result.affixMatch, false)
  assert.equal(withSmartExalt.result.exaltedPlan.shouldExalted, true)

  const withoutSmartExalt = evaluateClipboardItem({
    clipboardText,
    config: {
      moduleTwo: {
        enabled: true,
        mode: 'alchemy',
        enableAlchemyExalted: false,
        affixGroups: [threeT1Goal]
      }
    },
    crafting: craftingStub
  })
  assert.equal(withoutSmartExalt.result.exaltedPlan, undefined)
})

test('Python 脚本执行路径：改造/点金智能补崇高、富豪桥接、未达标安全回退、缺货/用完优雅降级与防空烧', () => {
  const buildConfig = ({
    mode = 'alteration',
    enableAugmentation = true,
    enableRegal = true,
    enableExalted = false,
    enableAlterationExalted = false,
    enableAlchemyExalted = false
  } = {}) => buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: {
      wisdom: { x: 1, y: 1 },
      alteration: { x: 2, y: 2 },
      augmentation: { x: 3, y: 3 },
      regal: { x: 6, y: 6 },
      transmutation: { x: 4, y: 4 },
      scouring: { x: 5, y: 5 },
      alchemy: { x: 7, y: 7 },
      chaos: { x: 8, y: 8 },
      exalted: { x: 9, y: 9 }
    },
    operationDelayMs: 50,
    fixedTiming: {},
    itemPosition: { x: 30, y: 40 },
    preset: {
      checkInitialItem: true,
      moduleTwo: {
        enabled: true,
        mode,
        enableAugmentation,
        enableRegal,
        enableExalted,
        enableAlterationExalted,
        enableAlchemyExalted,
        affixGroups: [{ id: 'goal', name: '目标', requiredAffixes: ['生命'], selectedAffixes: [], selectedCount: 1 }]
      },
      moduleThree: { enabled: false },
      moduleEldritch: { enabled: false }
    },
    filePaths: { itemInfoFile: 'item.txt', itemInfoResultFile: 'result.json' },
    stashTabSelection: { enabled: false }
  })

  const runScenario = (runtimeConfig, initial, queue, extraSetup = '') => runPython(`
import json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import crafting_template as mod
mod.apply_runtime_config(json.loads(r'''${JSON.stringify(runtimeConfig)}'''))
mod.is_running = True
applied = []
fatal = []
queue = json.loads(r'''${JSON.stringify(queue)}''')
def fail_item_runtime(reason, code="ITEM_READ_FAILED", skippable=False):
    fatal.append({"reason": reason, "code": code})
    mod.is_running = False
    return False
def apply_currency(currency):
    applied.append(currency)
    mod.record_currency_usage(currency)
    return True
def read_current_item(*_args, **_kwargs):
    return queue.pop(0) if queue else {"error": "queue_empty"}
mod.fail_item_runtime = fail_item_runtime
mod.apply_currency = apply_currency
mod.read_current_item = read_current_item
mod.time.sleep = lambda _seconds: None
${extraSetup}
success = mod.craft_affixes(json.loads(r'''${JSON.stringify(initial)}'''))
print(json.dumps({
    "success": bool(success),
    "applied": applied,
    "fatal": fatal,
    "remaining": len(queue),
    "unavailable": mod.smart_exalted_unavailable_reason
}, ensure_ascii=False))
`)

  // 场景 1：改造模式 富豪未命中变稀有 -> 智能补崇高命中达标
  const s1 = runScenario(buildConfig({ mode: 'alteration', enableRegal: true, enableAlterationExalted: true }), {
    rarity: '魔法',
    affixMatch: false,
    modifiers: [
      { type: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ],
    alterationPlan: { shouldAugment: false, shouldRegal: true }
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [
        { type: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'prefix', tier: 3, text: '+40 最大魔力' },
        { type: 'suffix', tier: 1, text: '+46% 火焰抗性' }
      ],
      exaltedPlan: { shouldExalted: true, actionReason: '已命中 2 词且差 1 词达标' }
    },
    {
      rarity: '稀有',
      affixMatch: true,
      matchedGroupName: '三T1戒指',
      modifiers: [
        { type: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'prefix', tier: 3, text: '+40 最大魔力' },
        { type: 'suffix', tier: 1, text: '+46% 火焰抗性' },
        { type: 'suffix', tier: 1, text: '+46% 冰霜抗性' }
      ]
    }
  ])
  assert.deepEqual(s1, { success: true, applied: ['regal', 'exalted'], fatal: [], remaining: 0, unavailable: '' })

  // 场景 2：改造模式 3 同侧词缀富豪桥接（shouldRegalBridge）-> 富豪命中第 2 条 -> 崇高命中第 3 条
  const s2Bridge = runScenario(buildConfig({ mode: 'alteration', enableRegal: true, enableAlterationExalted: true }), {
    rarity: '魔法',
    affixMatch: false,
    modifiers: [
      { type: 'prefix', tier: 3, text: '+40 最大魔力' },
      { type: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ],
    alterationPlan: { shouldAugment: false, shouldRegal: false },
    exaltedPlan: { shouldExalted: false, shouldRegalBridge: true, actionReason: '魔法已达上限进度，先点富豪升级' }
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [
        { type: 'prefix', tier: 3, text: '+40 最大魔力' },
        { type: 'suffix', tier: 1, text: '+46% 火焰抗性' },
        { type: 'suffix', tier: 1, text: '+46% 冰霜抗性' }
      ],
      exaltedPlan: { shouldExalted: true, actionReason: '差 1 条闪电抗性' }
    },
    {
      rarity: '稀有',
      affixMatch: true,
      matchedGroupName: '三T1抗性戒指',
      modifiers: [
        { type: 'prefix', tier: 3, text: '+40 最大魔力' },
        { type: 'suffix', tier: 1, text: '+46% 火焰抗性' },
        { type: 'suffix', tier: 1, text: '+46% 冰霜抗性' },
        { type: 'suffix', tier: 1, text: '+46% 闪电抗性' }
      ]
    }
  ])
  assert.deepEqual(s2Bridge, { success: true, applied: ['regal', 'exalted'], fatal: [], remaining: 0, unavailable: '' })

  // 场景 3：改造模式 富豪歪 -> 崇高也歪 -> 安全重铸回普通 -> 蜕变 -> 达标（不卡死、不空烧）
  const s3 = runScenario(buildConfig({ mode: 'alteration', enableRegal: true, enableAlterationExalted: true }), {
    rarity: '魔法',
    affixMatch: false,
    modifiers: [
      { type: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ],
    alterationPlan: { shouldAugment: false, shouldRegal: true }
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: true, actionReason: '差 1 词达标' }
    },
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: false, reason: 'no_open_slot_for_target', skipExaltedReason: '无空后缀' }
    },
    { rarity: '普通', affixMatch: false, modifiers: [] },
    {
      rarity: '魔法',
      affixMatch: true,
      matchedGroupName: '目标',
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }]
    }
  ])
  assert.deepEqual(s3, { success: true, applied: ['regal', 'exalted', 'scouring', 'transmutation'], fatal: [], remaining: 0, unavailable: '' })

  // 场景 4：改造模式单破碎物品 崇高未命中 -> 重铸直接回单破碎魔法（不蜕变）-> 改造命中
  const s4 = runScenario(buildConfig({ mode: 'alteration', enableAugmentation: false, enableRegal: true, enableAlterationExalted: true }), {
    rarity: '魔法',
    affixMatch: false,
    modifiers: [
      { type: 'fractured', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ],
    alterationPlan: { shouldAugment: false, shouldRegal: true }
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [
        { type: 'fractured', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
        { type: 'suffix', affixType: 'suffix', tier: 5, text: '+10 力量' }
      ],
      exaltedPlan: { shouldExalted: true, actionReason: '差 1 词达标' }
    },
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [
        { type: 'fractured', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' },
        { type: 'suffix', affixType: 'suffix', tier: 5, text: '+10 力量' },
        { type: 'suffix', affixType: 'suffix', tier: 5, text: '+10 敏捷' }
      ],
      exaltedPlan: { shouldExalted: false, reason: 'no_open_slot_for_target' }
    },
    {
      rarity: '魔法',
      affixMatch: false,
      modifiers: [{ type: 'fractured', affixType: 'prefix', tier: 1, text: '+78 最大生命' }],
      alterationPlan: { shouldAugment: false, shouldRegal: false }
    },
    {
      rarity: '魔法',
      affixMatch: true,
      matchedGroupName: '目标',
      modifiers: [
        { type: 'fractured', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 冰霜抗性' }
      ]
    }
  ])
  assert.deepEqual(s4, { success: true, applied: ['regal', 'exalted', 'scouring', 'alteration'], fatal: [], remaining: 0, unavailable: '' })

  // 场景 5：点金模式 第 1 轮缺多条跳过崇高 -> 重铸+点金 -> 第 2 轮差 1 词补崇高并命中
  const s5 = runScenario(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }), {
    rarity: '普通',
    affixMatch: false,
    modifiers: []
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 4, text: '+20 最大魔力' }],
      exaltedPlan: { shouldExalted: false, reason: 'too_many_missing', skipExaltedReason: '缺多条' }
    },
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: true, actionReason: '差 1 词达标' }
    },
    {
      rarity: '稀有',
      affixMatch: true,
      matchedGroupName: '目标',
      modifiers: [
        { type: 'prefix', tier: 1, text: '+78 最大生命' },
        { type: 'suffix', tier: 1, text: '+46% 冰霜抗性' }
      ]
    }
  ])
  assert.deepEqual(s5, { success: true, applied: ['alchemy', 'scouring', 'alchemy', 'exalted'], fatal: [], remaining: 0, unavailable: '' })

  // 场景 6：点金模式崇高石中途用完 -> 不停机，优雅降级跳过后续补崇高并继续重铸+点金至达标
  const s6 = runScenario(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }), {
    rarity: '普通',
    affixMatch: false,
    modifiers: []
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: true, actionReason: '第 1 次补崇高' }
    },
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: true, actionReason: '第 2 次补崇高但已无库存' }
    },
    {
      rarity: '稀有',
      affixMatch: true,
      matchedGroupName: '目标',
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }]
    }
  ], `
mod.currency_remaining_counts["exalted"] = 1
mod.verify_currency_available = lambda c: {"available": False, "depleted": True, "remaining": 0} if c == "exalted" else {"available": True, "depleted": False, "remaining": 10}
`)
  assert.deepEqual(s6, {
    success: true,
    applied: ['alchemy', 'exalted', 'scouring', 'alchemy'],
    fatal: [],
    remaining: 0,
    unavailable: '崇高石已用完'
  })

  // 场景 7：崇高点击后剪贴板文本未变化（非耗尽）-> 立即结束本轮补崇高防空烧，继续重铸+点金
  const s7 = runScenario(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }), {
    rarity: '普通',
    affixMatch: false,
    modifiers: []
  }, [
    {
      rarity: '稀有',
      affixMatch: false,
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }],
      exaltedPlan: { shouldExalted: true, actionReason: '尝试补崇高' }
    },
    { unchanged: true },
    {
      rarity: '稀有',
      affixMatch: true,
      matchedGroupName: '目标',
      modifiers: [{ type: 'prefix', tier: 1, text: '+78 最大生命' }]
    }
  ], `
mod.verify_currency_available = lambda _c: {"available": True, "depleted": False, "remaining": 5}
`)
  assert.deepEqual(s7, {
    success: true,
    applied: ['alchemy', 'exalted', 'scouring', 'alchemy'],
    fatal: [],
    remaining: 0,
    unavailable: ''
  })

  // 场景 8：启动预检时崇高石格为空（无库存）-> 智能崇高优雅降级，不阻断启动；放错通货（神圣石）-> 仍然严格报错拦截
  const preflightResult = runPython(`
import json, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import crafting_template as mod

def run_preflight(exalt_mode):
    cfg = json.loads(r'''${JSON.stringify(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }))}''')
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.verified_currency_types.clear()
    mod.currency_remaining_counts.clear()
    seq = [100]
    cur_pos = [None]
    failures = []
    mod.GetClipboardSequenceNumber = lambda: seq[0]
    mod.pyperclip = type("P", (), {"paste": staticmethod(lambda: "")})()
    mod.move_mouse = lambda x, y: (cur_pos.__setitem__(0, (x, y)), True)[1]
    def fake_copy(before_seq, before_text, allow_unchanged_text=False):
        pos = cur_pos[0]
        if pos == (1, 1):
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40 / 40"
        if pos == (5, 5):
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n重铸石\\n--------\\n堆叠数量: 30 / 30"
        if pos == (7, 7):
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 20 / 20"
        if pos == (9, 9):
            if exalt_mode == "empty":
                return ""
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n--------\\n堆叠数量: 5 / 20"
        return ""
    def fake_fail(currency, reason, actual="未检测到物品", failure_code="CONFIGURATION_MISSING"):
        failures.append({"currency": currency, "code": failure_code, "reason": reason})
        mod.is_running = False
        return False
    mod.send_copy_command = fake_copy
    mod.fail_currency_preflight = fake_fail
    ok = mod.preflight_required_currencies()
    return {
        "ok": bool(ok),
        "verified": sorted(mod.verified_currency_types),
        "unavailable": mod.smart_exalted_unavailable_reason,
        "failures": failures
    }

print(json.dumps({
    "emptyExalt": run_preflight("empty"),
    "wrongCurrency": run_preflight("wrong")
}, ensure_ascii=False))
`)
  assert.equal(preflightResult.emptyExalt.ok, true)
  assert.deepEqual(preflightResult.emptyExalt.verified, ['alchemy', 'scouring', 'wisdom'])
  assert.equal(preflightResult.emptyExalt.unavailable, '仓库中暂无崇高石')
  assert.equal(preflightResult.emptyExalt.failures.length, 0)

  assert.equal(preflightResult.wrongCurrency.ok, false)
  assert.equal(preflightResult.wrongCurrency.failures[0].currency, 'exalted')
  assert.equal(preflightResult.wrongCurrency.failures[0].code, 'CURRENCY_TYPE_MISMATCH')
})
