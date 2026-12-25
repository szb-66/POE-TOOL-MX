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
import { parseItemInfo } from '../electron/modules/item/parser.js'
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

test('盲审回归 P1-1：真实剪贴板工艺台词缀 (crafted) 槽位计数、双行合并、跨源 ModGroup 占坑与元工艺限制（国服+国际服）', async () => {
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

  // 1. 盲审原复现样本：真实紫晶戒指含工艺台 +50 最大生命 (crafted) + T1 火抗 + T1 冰抗
  const cnCraftedLifeRing = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '工艺生命测试戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 基底属性 — 混沌, 抗性 }',
    '+23(17-23)% 混沌抗性 (implicit)',
    '--------',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 后缀属性 "冰川的" (等阶：1) — 元素, 冰霜, 抗性 }',
    '+47(46-48)% 冰霜抗性',
    '{ 已大师工艺 前缀属性 "升级的" — 生命 }',
    '+50(36-55) 最大生命 (crafted)'
  ].join('\n')

  // 路径 B：仅传 parseItemInfo(text)（不传 clipboardText）
  const parsedCraftedLife = parseItemInfo(cnCraftedLifeRing)
  const planNoRaw = evaluateSmartExaltedPlan(parsedCraftedLife, [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(planNoRaw.openPrefixes, 2)
  assert.equal(planNoRaw.openSuffixes, 1)
  assert.equal(planNoRaw.shouldExalted, false)

  // 路径 A：经 evaluateClipboardItem（带原始剪贴板文本）
  const clipEval = evaluateClipboardItem({
    clipboardText: cnCraftedLifeRing,
    config: {
      moduleTwo: {
        enabled: true,
        mode: 'alchemy',
        enableAlchemyExalted: true,
        affixGroups: [threeT1Group]
      }
    },
    crafting: {
      getSmartExaltedContext: () => ({ dataset }),
      evaluateSmartExaltedPlan: (info, targets, opts) => evaluateSmartExaltedPlan(info, targets, opts)
    }
  })
  assert.equal(clipEval.result.exaltedPlan.openPrefixes, 2)
  assert.equal(clipEval.result.exaltedPlan.shouldExalted, false)

  // 2. 3 前缀已满（2 自然前缀 + 1 工艺前缀）+ 1 后缀，目标缺 1 条前缀 -> 必拦截，绝不空烧崇高
  const cnThreePrefixWithCrafted = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '满前工艺戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 前缀属性 "蓝宝石的" (等阶：2) — 魔力 }',
    '+65(60-68) 最大魔力',
    '{ 已大师工艺 前缀属性 "微光的" — 防御, 能量护盾 }',
    '+22(18-24) 最大能量护盾 (crafted)',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性'
  ].join('\n')
  const needEsPrefixGroup = {
    id: 'g-es',
    name: '生命+火抗+电伤',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'l' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('攻击附加 # - # 点火焰伤害', { affixType: 'prefix', minTier: 2, id: 'afd' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const fullPrefixWithCraftedPlan = evaluateSmartExaltedPlan(parseItemInfo(cnThreePrefixWithCrafted), [needEsPrefixGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(fullPrefixWithCraftedPlan.openPrefixes, 0)
  assert.equal(fullPrefixWithCraftedPlan.shouldExalted, false)
  assert.equal(fullPrefixWithCraftedPlan.reason, 'no_open_slot_for_target')

  // 3. 6 词满位（5 自然 + 1 工艺后缀）-> 必须判定 affixes_full
  const cnFullSixWithCrafted = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '六词工艺戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 前缀属性 "蓝宝石的" (等阶：2) — 魔力 }',
    '+65(60-68) 最大魔力',
    '{ 前缀属性 "微光的" (等阶：2) — 防御, 能量护盾 }',
    '+40(38-42) 最大能量护盾',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 后缀属性 "雷鸣的" (等阶：2) — 元素, 闪电, 抗性 }',
    '+40(36-41)% 闪电抗性',
    '{ 已大师工艺 后缀属性 "工艺的" — 属性 }',
    '+25(21-25) 力量 (crafted)'
  ].join('\n')
  const fullSixCraftedPlan = evaluateSmartExaltedPlan(parseItemInfo(cnFullSixWithCrafted), [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(fullSixCraftedPlan.shouldExalted, false)
  assert.equal(fullSixCraftedPlan.reason, 'affixes_full')

  // 4. 双行工艺前缀（+45 最大生命 / 每秒再生 4 魔力）只占 1 个前缀槽，且跨源占用 IncreasedLife ModGroup
  const cnMultiLineCrafted = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '双行工艺戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 已大师工艺 前缀属性 "升级的" — 生命, 魔力 }',
    '+45(41-45) 最大生命 (crafted)',
    '每秒再生 4 魔力 (crafted)',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 后缀属性 "冰川的" (等阶：1) — 元素, 冰霜, 抗性 }',
    '+47(46-48)% 冰霜抗性'
  ].join('\n')
  const multiLinePlanNoRaw = evaluateSmartExaltedPlan(parseItemInfo(cnMultiLineCrafted), [threeT1Group], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(multiLinePlanNoRaw.openPrefixes, 2)
  assert.equal(multiLinePlanNoRaw.openSuffixes, 1)
  assert.equal(multiLinePlanNoRaw.shouldExalted, false)
  assert.equal(multiLinePlanNoRaw.reason, 'target_unrollable_by_exalted')

  // 5. 跨源 ModGroup：工艺 "+20 力量和敏捷" 占用 Strength 组，目标缺 T1 "+# 力量" 必须拦截
  const cnCrossSourceStrDex = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '双属性工艺戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 已大师工艺 后缀属性 "工艺的" — 属性 }',
    '+20(16-20) 力量和敏捷 (crafted)'
  ].join('\n')
  const needStrGroup = {
    id: 'g-str',
    name: '生命+力量',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'l' }),
      catalogCondition('+# 力量', { affixType: 'suffix', minTier: 1, id: 'str' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const crossSourceStrPlan = evaluateSmartExaltedPlan(parseItemInfo(cnCrossSourceStrDex), [needStrGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(crossSourceStrPlan.openSuffixes, 2)
  assert.equal(crossSourceStrPlan.shouldExalted, false)
  assert.equal(crossSourceStrPlan.reason, 'target_unrollable_by_exalted')

  // 6. 元工艺「无法骰出攻击词缀」在真实剪贴板中必须生效拦截攻击词缀目标
  const cnMetaCannotRollAttack = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '元工艺测试戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 已大师工艺 后缀属性 "大师的" }',
    '无法骰出攻击词缀 (crafted)'
  ].join('\n')
  const metaAttackBlockedPlan = evaluateSmartExaltedPlan(parseItemInfo(cnMetaCannotRollAttack), [needEsPrefixGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(metaAttackBlockedPlan.openPrefixes, 2)
  assert.equal(metaAttackBlockedPlan.openSuffixes, 1)
  assert.equal(metaAttackBlockedPlan.shouldExalted, false)
  assert.equal(metaAttackBlockedPlan.reason, 'target_unrollable_by_exalted')

  // 7. 国际服英文真实剪贴板：Master Crafted +55 to maximum Life (crafted) 占坑与槽位计数
  const enCraftedRing = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Crafted Test Loop',
    'Amethyst Ring',
    '--------',
    'Item Level: 86',
    '--------',
    '{ Implicit Modifier — Chaos, Resistance }',
    '+23(17-23)% to Chaos Resistance (implicit)',
    '--------',
    '{ Suffix Modifier "of the Volcano" (Tier: 1) — Elemental, Fire, Resistance }',
    '+46(46-48)% to Fire Resistance',
    '{ Suffix Modifier "of the Glacier" (Tier: 1) — Elemental, Cold, Resistance }',
    '+47(46-48)% to Cold Resistance',
    '{ Master Crafted Prefix Modifier "Upgraded" — Life }',
    '+55(36-55) to maximum Life (crafted)'
  ].join('\n')
  const enCraftedEval = evaluateClipboardItem({
    clipboardText: enCraftedRing,
    config: {
      moduleTwo: {
        enabled: true,
        mode: 'alchemy',
        enableAlchemyExalted: true,
        affixGroups: [threeT1Group]
      }
    },
    crafting: {
      getSmartExaltedContext: () => ({ dataset }),
      evaluateSmartExaltedPlan: (info, targets, opts) => evaluateSmartExaltedPlan(info, targets, opts)
    }
  })
  assert.equal(enCraftedEval.result.exaltedPlan.openPrefixes, 2)
  assert.equal(enCraftedEval.result.exaltedPlan.openSuffixes, 1)
  assert.equal(enCraftedEval.result.exaltedPlan.shouldExalted, false)
})

test('盲审回归 P1-2 & 全词缀来源：隐匿/地心/破裂/势力计槽，普通隐式/古灵隐式/附魔不计槽（国服+国际服）', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const dataset = repo.getDataset()

  // 1. 盲审原复现样本：2 自然前缀 + 1 影匿前缀（3 前缀已满）+ 1 后缀，缺最大能量护盾前缀 -> 拦截
  const cnVeiledPrefixFull = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '影匿满前戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 前缀属性 "蓝宝石的" (等阶：3) — 魔力 }',
    '+55(52-59) 最大魔力',
    '{ 影匿前缀 "选民之" — 生命, 魔力 }',
    '+55(55-60) 最大生命',
    '每秒再生 4 魔力',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性'
  ].join('\n')
  const needEsGroup = {
    id: 'g-veiled',
    name: '生命+火抗+护盾',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'l' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('+# 最大能量护盾', { affixType: 'prefix', minTier: 2, id: 'es' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const veiledNoRaw = evaluateSmartExaltedPlan(parseItemInfo(cnVeiledPrefixFull), [needEsGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(veiledNoRaw.openPrefixes, 0)
  assert.equal(veiledNoRaw.shouldExalted, false)
  assert.equal(veiledNoRaw.reason, 'no_open_slot_for_target')

  const veiledWithRaw = evaluateSmartExaltedPlan(parseItemInfo(cnVeiledPrefixFull), [needEsGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: cnVeiledPrefixFull
  })
  assert.equal(veiledWithRaw.openPrefixes, 0)
  assert.equal(veiledWithRaw.shouldExalted, false)

  // 2. 地心后缀占满第 3 后缀位 -> 缺闪电抗性后缀必拦截
  const cnDelveSuffixFull = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '地心满后戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 后缀属性 "冰川的" (等阶：1) — 元素, 冰霜, 抗性 }',
    '+47(46-48)% 冰霜抗性',
    '{ 地心后缀 "地下之" — 元素, 抗性 }',
    '+16(14-16)% 所有元素抗性'
  ].join('\n')
  const needLightResGroup = {
    id: 'g-delve',
    name: '三抗戒指',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'c' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'l' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const delvePlan = evaluateSmartExaltedPlan(parseItemInfo(cnDelveSuffixFull), [needLightResGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: cnDelveSuffixFull
  })
  assert.equal(delvePlan.openSuffixes, 0)
  assert.equal(delvePlan.shouldExalted, false)
  assert.equal(delvePlan.reason, 'no_open_slot_for_target')

  // 3. 国际服英文真实胸甲：双古灵隐式（焚界者 + 灭界者）+ 附魔不计显式槽；1 自然前缀 + 1 工艺前缀 + 1 破裂后缀 + 1 隐匿后缀 = 2P2S -> 还有 1P1S 空槽，差 1 后缀放行！
  const enEldritchChest = [
    'Item Class: Body Armours',
    'Rarity: Rare',
    'Eldritch Test Plate',
    'Astral Plate',
    '--------',
    'Item Level: 86',
    '--------',
    '{ Enchantment Modifier }',
    'Defence Modifiers have 8% increased effect (enchant)',
    '--------',
    '{ Searing Exarch Implicit Modifier (Tier: 1) }',
    '+1% to maximum Fire Resistance (implicit)',
    '{ Eater of Worlds Implicit Modifier (Tier: 1) }',
    '10% increased Aura Effect (implicit)',
    '--------',
    '{ Prefix Modifier "Prime" (Tier: 1) — Life }',
    '+120(110-129) to maximum Life',
    '{ Master Crafted Prefix Modifier "Upgraded" — Defences }',
    '+30(25-35) to maximum Energy Shield (crafted)',
    '{ Fractured Suffix Modifier "of the Volcano" (Tier: 1) — Elemental, Fire, Resistance }',
    '+46(46-48)% to Fire Resistance (fractured)',
    '{ Veiled Suffix "of the Order" — Attribute }',
    '+20(18-24) to Strength and Intelligence',
    '--------',
    'Searing Exarch Item',
    'Eater of Worlds Item',
    'Fractured Item'
  ].join('\n')
  const chestGroup = {
    id: 'g-chest',
    name: '生命+电抗',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'life' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'light' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const enEldritchPlan = evaluateSmartExaltedPlan(parseItemInfo(enEldritchChest), [chestGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: enEldritchChest
  })
  assert.equal(enEldritchPlan.openPrefixes, 1)
  assert.equal(enEldritchPlan.openSuffixes, 1)
  assert.equal(enEldritchPlan.shouldExalted, true)
  assert.equal(enEldritchPlan.reason, 'exalted_one_away')

  // 4. 国际服英文胸甲再加 1 条自然后缀（变 2P3S，后缀满）但仍带双古灵隐式 -> 后缀满必拦截，且 openPrefixes 仍为 1
  const enEldritchSuffixFull = enEldritchChest.replace(
    '--------\nSearing Exarch Item',
    '{ Suffix Modifier "of the Glacier" (Tier: 1) — Elemental, Cold, Resistance }\n+47(46-48)% to Cold Resistance\n--------\nSearing Exarch Item'
  )
  const enEldritchFullPlan = evaluateSmartExaltedPlan(parseItemInfo(enEldritchSuffixFull), [chestGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: enEldritchSuffixFull
  })
  assert.equal(enEldritchFullPlan.openPrefixes, 1)
  assert.equal(enEldritchFullPlan.openSuffixes, 0)
  assert.equal(enEldritchFullPlan.shouldExalted, false)
  assert.equal(enEldritchFullPlan.reason, 'no_open_slot_for_target')

  // 5. 塑界势力戒指（含基底隐式 + 1 破裂前缀 + 1 塑界后缀 + 1 自然后缀 = 1P2S）-> 隐式不计，放行补第 3 后缀
  const cnShaperRing = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '塑界测试戒',
    '紫晶戒指',
    '--------',
    '物品等级: 86',
    '--------',
    '{ 基底属性 — 混沌, 抗性 }',
    '+23(17-23)% 混沌抗性 (implicit)',
    '--------',
    '{ 破碎的 前缀属性 "坚毅的" (等阶：1) — 生命 }',
    '+78(70-79) 最大生命 (fractured)',
    '{ 后缀属性 "火山的" (等阶：1) — 元素, 火焰, 抗性 }',
    '+46(46-48)% 火焰抗性',
    '{ 后缀属性 "塑界的" (等阶：1) — 施法, 速度 }',
    '施法速度提高 12(10-12)%',
    '--------',
    '塑界之物',
    '破裂物品'
  ].join('\n')
  const shaperGroup = {
    id: 'g-shaper',
    name: '火抗+冰抗',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'c' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const shaperPlan = evaluateSmartExaltedPlan(parseItemInfo(cnShaperRing), [shaperGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: cnShaperRing
  })
  assert.equal(shaperPlan.openPrefixes, 2)
  assert.equal(shaperPlan.openSuffixes, 1)
  assert.equal(shaperPlan.shouldExalted, true)
  assert.equal(shaperPlan.reason, 'exalted_one_away')
})

test('盲审回归 P1-3：真实星团珠宝剪贴板（category 为「珠宝」/「Jewels」）正确豁免并按 2P2S 判定', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const dataset = repo.getDataset()

  const cnClusterText = [
    '物品类别: 珠宝',
    '稀 有 度: 稀有',
    '星辰之核',
    '大型星团珠宝',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 附魔 }',
    '增加 8 个天赋技能 (enchant)',
    '增加的小天赋给予：攻击伤害提高 10% (enchant)',
    '--------',
    '{ 前缀属性 "显著的" — 攻击 }',
    '其中 1 个增加的天赋为【充能备战】',
    '{ 后缀属性 "防御的" }',
    '增加的小天赋还给予：+4% 全元素抗性',
    '--------',
    '放入天赋树上配置好的大型珠宝槽。增加的天赋跟珠宝范围无关。可以右键点击从插槽中移除。'
  ].join('\n')

  const clusterGroup = {
    id: 'g-cluster',
    name: '双核心星团',
    enabled: true,
    requiredAffixes: [
      catalogCondition('其中 1 个增加的天赋为【充能备战】', { affixType: 'prefix', id: 'n1' }),
      catalogCondition('其中 1 个增加的天赋为【毁灭者】', { affixType: 'prefix', id: 'n2' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }

  const cnClusterPlan = evaluateSmartExaltedPlan(parseItemInfo(cnClusterText), [clusterGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: cnClusterText
  })
  assert.equal(cnClusterPlan.maxPrefixes, 2)
  assert.equal(cnClusterPlan.maxSuffixes, 2)
  assert.equal(cnClusterPlan.openPrefixes, 1)
  assert.equal(cnClusterPlan.openSuffixes, 1)
  assert.equal(cnClusterPlan.shouldExalted, true)
  assert.equal(cnClusterPlan.reason, 'exalted_one_away')

  // 国际服真实星团珠宝（2 前缀已满，缺第 3 条前缀）-> 按 2P2S 拦截
  const enClusterFullPrefix = [
    'Item Class: Jewels',
    'Rarity: Rare',
    'Storm Core',
    'Large Cluster Jewel',
    '--------',
    'Item Level: 84',
    '--------',
    '{ Enchantment Modifier }',
    'Adds 8 Passive Skills (enchant)',
    '--------',
    '{ Prefix Modifier "Notable" }',
    '1 Added Passive Skill is Fuel the Fight',
    '{ Prefix Modifier "Notable" }',
    '1 Added Passive Skill is Feed the Fury',
    '{ Suffix Modifier "of Resistance" }',
    'Added Small Passive Skills also grant: +4% to All Elemental Resistances'
  ].join('\n')
  const enClusterGroup = {
    id: 'g-en-cluster',
    name: '3 prefix impossible',
    enabled: true,
    requiredAffixes: [
      catalogCondition('1 Added Passive Skill is Fuel the Fight', { affixType: 'prefix', id: 'n1' }),
      catalogCondition('1 Added Passive Skill is Martial Prowess', { affixType: 'prefix', id: 'n2' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const enClusterPlan = evaluateSmartExaltedPlan(parseItemInfo(enClusterFullPrefix), [enClusterGroup], {
    mode: 'alchemy',
    enableExalted: true,
    dataset,
    clipboardText: enClusterFullPrefix
  })
  assert.equal(enClusterPlan.maxPrefixes, 2)
  assert.equal(enClusterPlan.openPrefixes, 0)
  assert.equal(enClusterPlan.shouldExalted, false)
  assert.equal(enClusterPlan.reason, 'no_open_slot_for_target')
})

test('盲审回归 P1-4 & P2-1/2/3：魔法态富豪桥接容量与 ModGroup 冲突校验、物等缺失保守跳过、配置归一化与开关统一', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const dataset = repo.getDataset()

  // 1. P1-4 盲审原复现样本：魔法赤红珠宝（2P2S，已命中 1 后缀，openSuffixes=1），目标 3 后缀 -> 严禁桥接！
  const threeSuffixGroup = {
    id: 'g-3s',
    name: '三抗珠宝',
    enabled: true,
    requiredAffixes: [
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'c' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'l' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const magicCrimsonJewel = makeItem({
    category: '珠宝',
    baseName: '赤红珠宝',
    rarity: '魔法',
    level: 86,
    modifiers: [{ type: 'suffix', affixType: 'suffix', tier: 1, text: '+15% 火焰抗性' }]
  })
  const jewelBridgePlan = evaluateSmartExaltedPlan(magicCrimsonJewel, [threeSuffixGroup], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(jewelBridgePlan.maxPrefixes, 2)
  assert.equal(jewelBridgePlan.maxSuffixes, 2)
  assert.equal(jewelBridgePlan.openSuffixes, 1)
  assert.equal(jewelBridgePlan.shouldRegalBridge, false)
  assert.equal(jewelBridgePlan.reason, 'no_open_slot_for_target')

  // 2. 魔法赤红珠宝 4 目标（2P2S）：已命中 1P+1S，缺 1P+1S（openP=1, openS=1, openTotal=2）-> 可合法桥接！
  const fourAffixJewelGroup = {
    id: 'g-4j',
    name: '2P2S珠宝',
    enabled: true,
    requiredAffixes: [
      catalogCondition('生命上限提高 #%', { affixType: 'prefix', minTier: 1, id: 'hp' }),
      catalogCondition('剑类伤害提高 #%', { affixType: 'prefix', minTier: 1, id: 'sword' }),
      catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
      catalogCondition('+#% 闪电抗性', { affixType: 'suffix', minTier: 1, id: 'l' })
    ],
    selectedAffixes: [],
    selectedCount: 1
  }
  const magicTwoHitJewel = makeItem({
    category: '珠宝',
    baseName: '赤红珠宝',
    rarity: '魔法',
    level: 86,
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '生命上限提高 7%' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+15% 火焰抗性' }
    ]
  })
  const legalJewelBridge = evaluateSmartExaltedPlan(magicTwoHitJewel, [fourAffixJewelGroup], {
    mode: 'alteration',
    enableExalted: true,
    enableRegal: true,
    dataset
  })
  assert.equal(legalJewelBridge.openPrefixes, 1)
  assert.equal(legalJewelBridge.openSuffixes, 1)
  assert.equal(legalJewelBridge.shouldRegalBridge, true)
  assert.equal(legalJewelBridge.reason, 'regal_bridge_required')

  // 3. P1-4 缺失 2 词同属互斥 ModGroup（如戒指上两条同为 FireResistance / 或两个同 ModGroup 后缀）-> 拦截桥接
  const ringMods = dataset.modifiers.filter((m) => m.modifierProfileId === 'Rings' && m.source === 'natural' && m.affixType === 'prefix')
  const groupCounts = new Map()
  for (const mod of ringMods) {
    if (!mod.groupId) continue
    const list = groupCounts.get(mod.groupId) || []
    if (!list.some((entry) => entry.effectKey === mod.effectKey)) list.push(mod)
    groupCounts.set(mod.groupId, list)
  }
  const conflictPair = [...groupCounts.values()].find((list) => list.length >= 2)
  if (conflictPair) {
    const conflictBridgeGroup = {
      id: 'g-conflict',
      name: '同组互斥桥接',
      enabled: true,
      requiredAffixes: [
        catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'hp' }),
        catalogCondition(conflictPair[0].effectKey, { affixType: 'prefix', id: 'c1' }),
        catalogCondition(conflictPair[1].effectKey, { affixType: 'prefix', id: 'c2' })
      ],
      selectedAffixes: [],
      selectedCount: 1
    }
    const magicRingConflict = makeItem({
      rarity: '魔法',
      level: 86,
      modifiers: [{ type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' }]
    })
    const conflictPlan = evaluateSmartExaltedPlan(magicRingConflict, [conflictBridgeGroup], {
      mode: 'alteration',
      enableExalted: true,
      enableRegal: true,
      dataset
    })
    assert.equal(conflictPlan.shouldRegalBridge, false)
    assert.equal(conflictPlan.reason, 'target_unrollable_by_exalted')
  }

  // 4. P2-2：物品等级缺失（level = 0）必须保守跳过，不得默认按 86 物等放行
  const unknownIlvlRing = makeItem({
    level: 0,
    modifiers: [
      { type: 'prefix', affixType: 'prefix', tier: 1, text: '+78 最大生命' },
      { type: 'suffix', affixType: 'suffix', tier: 1, text: '+46% 火焰抗性' }
    ]
  })
  const unknownIlvlPlan = evaluateSmartExaltedPlan(unknownIlvlRing, [
    {
      id: 'g-lvl',
      name: '三T1',
      enabled: true,
      requiredAffixes: [
        catalogCondition('+# 最大生命', { affixType: 'prefix', minTier: 1, id: 'l' }),
        catalogCondition('+#% 火焰抗性', { affixType: 'suffix', minTier: 1, id: 'f' }),
        catalogCondition('+#% 冰霜抗性', { affixType: 'suffix', minTier: 1, id: 'c' })
      ],
      selectedAffixes: [],
      selectedCount: 1
    }
  ], {
    mode: 'alchemy',
    enableExalted: true,
    dataset
  })
  assert.equal(unknownIlvlPlan.shouldExalted, false)
  assert.equal(unknownIlvlPlan.reason, 'item_level_unknown')

  // 5. P2-1 & P2-3：normalizeModuleTwo 自动联动 enableAlterationExalted => enableRegal，且 isSmartExaltedEnabled 严格校验 enabled === true
  const normalized = normalizeModuleTwo({
    enabled: true,
    mode: 'alteration',
    enableRegal: false,
    enableAlterationExalted: true
  })
  assert.equal(normalized.enableAlterationExalted, true)
  assert.equal(normalized.enableRegal, true)

  const rawPreset = {
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableRegal: false,
      enableAlterationExalted: true,
      affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
    }
  }
  assert.ok(buildCraftingCurrencyPreflight(rawPreset).includes('regal'))
  const runtimeCfg = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'F12' },
    currencyPositions: { wisdom: { x: 1, y: 1 }, transmutation: { x: 2, y: 2 }, scouring: { x: 3, y: 3 }, alteration: { x: 4, y: 4 }, regal: { x: 5, y: 5 }, exalted: { x: 6, y: 6 } },
    itemPosition: { x: 100, y: 100 },
    preset: rawPreset
  })
  assert.equal(runtimeCfg.crafting.affix.enableRegal, true)
  assert.equal(isSmartExaltedEnabled({ mode: 'alchemy', enableAlchemyExalted: true }), false)
  assert.equal(isSmartExaltedEnabled({ enabled: true, mode: 'alchemy', enableAlchemyExalted: true }), true)
})

test('盲审回归 P1-5：Python 预检急停/失焦拦截、AdaptiveHoverController 空槽标志兼容与用完降级竞态闭环', () => {
  const buildConfig = ({ mode = 'alchemy', enableAlterationExalted = false, enableAlchemyExalted = false, timingMode = 'fixed' } = {}) => buildCraftingRuntimeConfig({
    serverId: 'cn',
    language: 'zh-CN',
    timingMode,
    globalShortcuts: { end: 'F12' },
    currencyPositions: {
      wisdom: { x: 1, y: 1 },
      transmutation: { x: 2, y: 2 },
      alteration: { x: 3, y: 3 },
      augmentation: { x: 4, y: 4 },
      scouring: { x: 5, y: 5 },
      regal: { x: 6, y: 6 },
      alchemy: { x: 7, y: 7 },
      exalted: { x: 9, y: 9 }
    },
    itemPosition: { x: 100, y: 100 },
    preset: {
      checkInitialItem: true,
      moduleTwo: {
        enabled: true,
        mode,
        enableRegal: mode === 'alteration',
        enableAlterationExalted,
        enableAlchemyExalted,
        affixGroups: [{ id: 'g1', name: '目标', requiredAffixes: ['最大生命'], selectedAffixes: [], selectedCount: 1 }]
      }
    }
  })

  const probe = runPython(`
import json, sys, io, contextlib
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import crafting_template as mod

# 1. 预检至 exalted 时触发失焦/急停（is_running=False 且 send_copy_command 返回 False）
def test_preflight_stop_on_exalted():
    cfg = json.loads(r'''${JSON.stringify(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }))}''')
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.verified_currency_types.clear()
    mod.currency_remaining_counts.clear()
    seq = [10]
    cur_pos = [None]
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
            # 模拟失焦或急停
            mod.is_running = False
            return False
        return False
    mod.send_copy_command = fake_copy
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        ok = mod.preflight_required_currencies()
    out = buf.getvalue()
    return {
        "ok": bool(ok),
        "is_running": bool(mod.is_running),
        "unavailable": mod.smart_exalted_unavailable_reason,
        "emitted_succeeded": "currency-preflight-succeeded" in out,
        "emitted_fallback": "EXALTED_MISSING_FALLBACK" in out
    }

# 2. AdaptiveHoverController 兼容：可选崇高石预检与 verify_currency_available 空槽探测均置 _clipboard_copy_expected_non_empty=False 且不记录 clipboard-timeout 异常
def test_adaptive_empty_exalted_no_anomaly():
    cfg = json.loads(r'''${JSON.stringify(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true, timingMode: 'adaptive' }))}''')
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.verified_currency_types.clear()
    mod.currency_remaining_counts.clear()
    anomalies = []
    orig_record = mod._adaptive_hover_controller.record_anomaly
    def spy_anomaly(kind, *args, **kwargs):
        anomalies.append(kind)
        return orig_record(kind, *args, **kwargs)
    mod._adaptive_hover_controller.record_anomaly = spy_anomaly

    seen_flags = {}
    seq = [20]
    cur_pos = [None]
    mod.GetClipboardSequenceNumber = lambda: seq[0]
    mod.pyperclip = type("P", (), {"paste": staticmethod(lambda: "")})()
    mod.move_mouse = lambda x, y: (cur_pos.__setitem__(0, (x, y)), True)[1]
    mod.require_game_foreground = lambda: True

    def fake_copy(before_seq, before_text, allow_unchanged_text=False):
        pos = cur_pos[0]
        flag = bool(mod.__dict__.get("_clipboard_copy_expected_non_empty", True))
        if pos == (1, 1):
            seen_flags["wisdom"] = flag
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40 / 40"
        if pos == (5, 5):
            seen_flags["scouring"] = flag
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n重铸石\\n--------\\n堆叠数量: 30 / 30"
        if pos == (7, 7):
            seen_flags["alchemy"] = flag
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 20 / 20"
        if pos == (9, 9):
            seen_flags["exalted_preflight"] = flag
            # 直接经由真实 wait_for_clipboard_change 模拟超时空槽
            res = mod.wait_for_clipboard_change(before_seq, before_text, 0.01, allow_unchanged_text=True)
            return res
        return False

    mod.send_copy_command = fake_copy
    orig_wait_seq = mod.wait_for_clipboard_sequence_change
    mod.wait_for_clipboard_sequence_change = lambda *a, **kw: None
    try:
        preflight_ok = mod.preflight_required_currencies()
        flag_after_preflight = bool(mod.__dict__.get("_clipboard_copy_expected_non_empty", True))

        # 再测 verify_currency_available("exalted") 空槽
        def fake_copy_verify(before_seq, before_text, allow_unchanged_text=False):
            seen_flags["exalted_verify"] = bool(mod.__dict__.get("_clipboard_copy_expected_non_empty", True))
            return mod.wait_for_clipboard_change(before_seq, before_text, 0.01, allow_unchanged_text=True)
        mod.send_copy_command = fake_copy_verify
        verify_status = mod.verify_currency_available("exalted")
        flag_after_verify = bool(mod.__dict__.get("_clipboard_copy_expected_non_empty", True))
    finally:
        mod.wait_for_clipboard_sequence_change = orig_wait_seq

    return {
        "preflight_ok": bool(preflight_ok),
        "seen_flags": seen_flags,
        "flag_after_preflight": flag_after_preflight,
        "flag_after_verify": flag_after_verify,
        "verify_depleted": bool(verify_status.get("depleted")),
        "anomalies": anomalies
    }

# 3. 用完降级竞态闭环：_check_smart_exalted_stock_before_apply 遇 uncertain 放行后，ensure_currency_available 查出 depleted -> 走优雅降级而非 fail_currency_depleted
def test_depletion_race_graceful_fallback():
    cfg = json.loads(r'''${JSON.stringify(buildConfig({ mode: 'alchemy', enableAlchemyExalted: true }))}''')
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    mod.verified_currency_types = {"wisdom", "scouring", "alchemy", "exalted"}
    mod.currency_remaining_counts = {"exalted": 0}
    calls = [0]
    def flaky_verifier(currency):
        calls[0] += 1
        if calls[0] == 1:
            return {"available": True, "depleted": False, "uncertain": True}
        return {"available": False, "depleted": True, "remaining": 0}
    mod.verify_currency_available = flaky_verifier
    mod.move_mouse = lambda x, y: True
    mod.click_mouse = lambda button="left": True
    sample_res = {
        "rarity": "稀有",
        "affixMatch": False,
        "exaltedPlan": {"shouldExalted": True, "actionReason": "测试竞态补崇高"}
    }
    ok, final_res = mod.exalted_rare_item_if_needed(sample_res)
    return {
        "ok": bool(ok),
        "is_running": bool(mod.is_running),
        "fatal": mod.fatal_error_reason,
        "last_currency_error": mod.last_currency_error,
        "unavailable": mod.smart_exalted_unavailable_reason,
        "verify_calls": calls[0],
        "exalted_verified_after": "exalted" in mod.verified_currency_types
    }

print(json.dumps({
    "preflightStop": test_preflight_stop_on_exalted(),
    "adaptiveEmpty": test_adaptive_empty_exalted_no_anomaly(),
    "raceFallback": test_depletion_race_graceful_fallback()
}, ensure_ascii=False))
`)

  assert.deepEqual(probe.preflightStop, {
    ok: false,
    is_running: false,
    unavailable: '',
    emitted_succeeded: false,
    emitted_fallback: false
  })

  assert.equal(probe.adaptiveEmpty.preflight_ok, true)
  assert.equal(probe.adaptiveEmpty.seen_flags.wisdom, true)
  assert.equal(probe.adaptiveEmpty.seen_flags.scouring, true)
  assert.equal(probe.adaptiveEmpty.seen_flags.alchemy, true)
  assert.equal(probe.adaptiveEmpty.seen_flags.exalted_preflight, false)
  assert.equal(probe.adaptiveEmpty.seen_flags.exalted_verify, false)
  assert.equal(probe.adaptiveEmpty.flag_after_preflight, true)
  assert.equal(probe.adaptiveEmpty.flag_after_verify, true)
  assert.equal(probe.adaptiveEmpty.verify_depleted, true)
  assert.deepEqual(probe.adaptiveEmpty.anomalies, [])

  assert.deepEqual(probe.raceFallback, {
    ok: true,
    is_running: true,
    fatal: null,
    last_currency_error: null,
    unavailable: '崇高石已用完',
    verify_calls: 2,
    exalted_verified_after: false
  })
})
