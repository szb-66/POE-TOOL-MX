import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import {
  evaluateGoalSpec,
  hasActiveOptionalPools,
  normalizeGoalSpec
} from '../electron/modules/crafting/planner/goalSpec.js'
import { normalizeParsedTargetDraft } from '../src/domains/crafting/craftOptimizerStore.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { generateRecombinatorStageCandidates } from '../electron/modules/crafting/planner/recombinatorPlanner.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildPriceMap() {
  const map = {
    'currency:chaos': 1,
    'currency:divine': 180,
    'currency:exalted': 14,
    'currency:foulborn-exalted': 42,
    'currency:foulborn-regal': 15,
    'currency:foulborn-augmentation': 8,
    'currency:annulment': 8,
    'currency:alteration': 0.15,
    'currency:augmentation': 0.05,
    'currency:transmutation': 0.02,
    'currency:regal': 0.6,
    'currency:alchemy': 0.15,
    'currency:scouring': 0.45,
    'currency:blessed': 0.5,
    'currency:sacred': 55,
    'currency:fracturing': 650,
    'currency:veiled-chaos-orb': 45,
    'currency:veiled-exalted-orb': 900,
    'currency:orb-of-dominance': 320,
    'currency:awakeners-orb': 260,
    'currency:orb-of-conflict': 95,
    'currency:eldritch-chaos': 32,
    'currency:eldritch-exalted': 18,
    'currency:eldritch-annulment': 22,
    'currency:lesser-eldritch-ember': 0.6,
    'currency:greater-eldritch-ember': 1.8,
    'currency:grand-eldritch-ember': 7,
    'currency:exceptional-eldritch-ember': 45,
    'currency:lesser-eldritch-ichor': 0.6,
    'currency:greater-eldritch-ichor': 1.8,
    'currency:grand-eldritch-ichor': 7,
    'currency:exceptional-eldritch-ichor': 45,
    'currency:crusader-exalted': 120,
    'currency:redeemer-exalted': 110,
    'currency:hunter-exalted': 180,
    'currency:warlord-exalted': 115,
    'resource:harvest:wild-crystallised-lifeforce': 0.015,
    'resource:harvest:vivid-crystallised-lifeforce': 0.018,
    'resource:harvest:primal-crystallised-lifeforce': 0.015,
    'resource:harvest:sacred-crystallised-lifeforce': 130,
    'beast:wild-bristle-matron': 75,
    'beast:craicic-chimeral': 95,
    'beast:farric-wolf-alpha': 55,
    'beast:farric-lynx-alpha': 40,
    'resonator:primitive': 1.5,
    'resonator:potent': 3,
    'resonator:powerful': 8,
    'resonator:prime': 35
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          map[`essence:${tier.sourceItem.id}`] = t >= 8 ? 35 : t === 7 ? 8 : t === 6 ? 2.5 : 1
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in map)) {
          map[c.resourceId] = c.resourceId === 'fossil:faceted' ? 140 : 4
        }
      }
    }
  }
  return map
}

const prices = buildPriceMap()

function findBaseByProfile(itemClass, profileRegex) {
  const b = dataset.bases.find(
    (x) => x.itemClass === itemClass && (!profileRegex || profileRegex.test(x.modifierProfileId))
  )
  assert.ok(b, `找不到底材: ${itemClass} / ${profileRegex}`)
  return b
}

function findMod(base, pred) {
  const m = dataset.modifiers.find((x) => x.modifierProfileId === base.modifierProfileId && pred(x))
  assert.ok(m, `在底材 ${base.name}(${base.modifierProfileId}) 上找不到词缀`)
  return m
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
  assert.ok(entry, `buildExplicitTargetEntry 失败: ${mod.name}`)
  if (poolId != null) entry.poolId = poolId
  entry.pinned = pinned
  return entry
}

function verifyPlanWithIndependentMC(label, plan, request, base, itemLevel, {
  trials = 1500,
  seed = 20261224,
  customPrices = prices,
  baseCostOverrides = null,
  maxRelErr = 0.15
} = {}) {
  const origNorm = normalizeGoalSpec(request, dataset, { base, itemLevel, priceMap: customPrices })
  assert.equal(origNorm.valid, true, `[${label}] 原始请求归一化失败: ${JSON.stringify(origNorm.errors)}`)
  const origGoalSpec = origNorm.goalSpec

  assert.ok(plan?.policy && typeof plan.policy === 'object', `[${label}] 严禁 policy: null 逃避真值校验`)
  const leg = validatePolicyLegality(plan.policy, dataset, base, itemLevel, plan.startingVariant, origGoalSpec)
  assert.equal(leg.legal, true, `[${label}] 策略静态合法性失败: ${leg.violations?.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(plan.policy, {
    dataset,
    base,
    itemLevel,
    variant: plan.startingVariant,
    goalSpec: origGoalSpec, // 防同谋铁律：强制用用户原始完整 goalSpec 验收！
    priceMap: customPrices,
    baseCostChaos: plan.baseCostChaos || 0,
    baseCostOverrides,
    trials,
    seed
  })
  assert.equal(mc.illegalCount, 0, `[${label}] MC 非法动作必须为 0: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1, `[${label}] MC 最终达标率必须 100%: ${JSON.stringify(mc.sampleErrors)}`)

  const diff = Math.abs(plan.expectedChaos - mc.meanChaos)
  const relErr = mc.meanChaos > 0 ? diff / mc.meanChaos : 0
  const tol = Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * maxRelErr, 15)
  console.log(
    `[${label}] route="${plan.name}" | analytic=${plan.expectedChaos.toFixed(1)}c vs MC(${trials})=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | relErr=${(relErr * 100).toFixed(2)}% | illegal=${mc.illegalCount} | success=${(mc.successRate * 100).toFixed(1)}%`
  )
  assert.ok(
    diff <= tol,
    `[${label}] 解析成本 (${plan.expectedChaos.toFixed(1)}c) 与独立 MC (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 偏差超限 (tol=${tol.toFixed(1)}c)`
  )
  return { mc, origGoalSpec, relErr }
}

test('防同谋三大不变量: 物理槽位去重、同池 groupId 去重与 validatePolicyLegality 违规拦截', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86

  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const hybridLifeArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefencesAndLife' && m.source === 'natural')
  const fireRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const hunterMod = dataset.modifiers.find((m) => {
    if (m.modifierProfileId !== strBody.modifierProfileId || m.affixType !== 'suffix') return false
    if (!(m.influences?.includes('hunter')) || !m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0)) return false
    const entry = makeTarget(strBody, 86, m, { tierIdx: 0, pinned: true })
    return resolveExplicitTargetSpec(dataset, strBody, 86, entry, prices).influences?.includes('hunter')
  })
  assert.ok(hunterMod)

  // 1. 物理槽位去重：单个物理词缀绝不能同时满足必选与池、或同池内计 2 分
  const normSlot = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTarget(strBody, itemLevel, hybridLifeArmour, { tierIdx: 0, poolId: 'p-hyb', pinned: false, index: 0 }),
        makeTarget(strBody, itemLevel, hybridLifeArmour, { tierIdx: 2, poolId: 'p-hyb', pinned: false, index: 1 }),
        makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 0, poolId: 'p-hyb', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 'p-hyb', side: 'prefix', label: '复合词槽位测试', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(normSlot.valid, true)
  const singleHybridState = {
    rarity: 'rare',
    prefixes: [{ groupId: hybridLifeArmour.groupId, affixType: 'prefix', _modifier: hybridLifeArmour, _tier: hybridLifeArmour.tiers[0] }],
    suffixes: []
  }
  assert.equal(
    evaluateGoalSpec(singleHybridState, normSlot.goalSpec, dataset, { allowOpportunisticBench: false }).matched,
    false,
    '单条复合词缀绝不可计 2 分'
  )

  // 2. validatePolicyLegality 拦截白底偷用猎人势力池词
  const normInf = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTarget(strBody, itemLevel, fireRes, { tierIdx: 0, poolId: 's-inf', pinned: false, index: 0 }),
        makeTarget(strBody, itemLevel, hunterMod, { tierIdx: 0, poolId: 's-inf', pinned: false, index: 1 })
      ],
      targetPools: [{ id: 's-inf', side: 'suffix', label: '猎人必出池', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(normInf.valid, true)
  const illegalWhitePolicy = {
    kind: 'joint-roll',
    rollKind: 'chaos',
    goalSpec: normInf.goalSpec, // 未投影剔除猎人词就直接跑在白底上！
    reqOpenP: 0,
    reqOpenS: 0
  }
  const whiteVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const legWhite = validatePolicyLegality(illegalWhitePolicy, dataset, strBody, itemLevel, whiteVar, normInf.goalSpec)
  assert.equal(legWhite.legal, false, '白底策略若引用猎人势力池词必须被 validatePolicyLegality 拦截')

  // 3. validatePolicyLegality 拦截无多大师时的单工艺互斥违规（固定工艺 + 动态工艺同时存在）
  const sFire = resolveExplicitTargetSpec(dataset, strBody, itemLevel, makeTarget(strBody, itemLevel, fireRes, { tierIdx: 4 }), prices)
  const sCold = resolveExplicitTargetSpec(dataset, strBody, itemLevel, makeTarget(strBody, itemLevel, coldRes, { tierIdx: 4 }), prices)
  const illegalMutexPolicy = {
    kind: 'joint-roll',
    rollKind: 'chaos',
    targetSpecs: [resolveExplicitTargetSpec(dataset, strBody, itemLevel, makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0 }), prices)],
    finish: {
      benchSpecs: [sFire],
      opportunisticBenchSpecs: [sCold],
      usesMultimod: false
    }
  }
  const legMutex = validatePolicyLegality(illegalMutexPolicy, dataset, strBody, itemLevel, whiteVar)
  assert.equal(legMutex.legal, false, '无多大师时同时存在固定工艺与动态工艺补位必须被 validatePolicyLegality 拦截')
})

test('MP-01: 经典 4 选 3（护甲胸甲 1 必选生命 + 3 选 2 防御前缀），1,500 次独立 MC 零非法 100% 达标', async () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86

  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const pctArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const hybridArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercentAndStunRecovery' && m.source === 'natural')

  const request = {
    mode: 'finished-item',
    baseId: strBody.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 1, pinned: true, index: 0 }),
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 1, poolId: 'mp01-p', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 1, poolId: 'mp01-p', pinned: false, index: 2 }),
      makeTarget(strBody, itemLevel, hybridArmour, { tierIdx: 1, poolId: 'mp01-p', pinned: false, index: 3 })
    ],
    targetPools: [{ id: 'mp01-p', side: 'prefix', label: '护甲防御池', targetCount: 2 }]
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202601 })
  assert.equal(res.valid, true, `MP-01 优化失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  // 对比固定单组合（生命 + %护甲 + 点护甲），验证匹配池动态 OR 显著更省
  const fixedReq = {
    mode: 'finished-item',
    baseId: strBody.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 1, pinned: true, index: 0 }),
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 1, pinned: true, index: 1 }),
      makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 1, pinned: true, index: 2 })
    ]
  }
  const fixedRes = await optimizeFinishedEquipment(fixedReq, dataset, prices, { includePolicy: true, seed: 202601 })
  assert.equal(fixedRes.valid, true)
  assert.ok(
    res.plans[0].expectedChaos < fixedRes.plans[0].expectedChaos * 0.85,
    `MP-01 匹配池方案 (${res.plans[0].expectedChaos.toFixed(1)}c) 应显著低于固定组合 (${fixedRes.plans[0].expectedChaos.toFixed(1)}c)`
  )

  verifyPlanWithIndependentMC('MP-01', res.plans[0], request, strBody, itemLevel, { trials: 1500, seed: 30101 })
})

test('MP-02: 同侧双独立池（戒指后缀：四抗选 1 + 攻速/属性/命中选 1），1,500 次独立 MC 零重计数', async () => {
  const ring = findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86

  const fireRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')
  const chaosRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ChaosResistance' && m.source === 'natural')

  const ias = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'IncreasedAttackSpeed' && m.source === 'natural')
  const str = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'Strength' && m.source === 'natural')
  const allAttr = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'AllAttributes' && m.source === 'natural')

  const request = {
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(ring, itemLevel, fireRes, { tierIdx: 1, poolId: 'res-pool', pinned: false, index: 0 }),
      makeTarget(ring, itemLevel, coldRes, { tierIdx: 1, poolId: 'res-pool', pinned: false, index: 1 }),
      makeTarget(ring, itemLevel, lightRes, { tierIdx: 1, poolId: 'res-pool', pinned: false, index: 2 }),
      makeTarget(ring, itemLevel, chaosRes, { tierIdx: 1, poolId: 'res-pool', pinned: false, index: 3 }),
      makeTarget(ring, itemLevel, ias, { tierIdx: 1, poolId: 'atk-pool', pinned: false, index: 4 }),
      makeTarget(ring, itemLevel, str, { tierIdx: 1, poolId: 'atk-pool', pinned: false, index: 5 }),
      makeTarget(ring, itemLevel, allAttr, { tierIdx: 1, poolId: 'atk-pool', pinned: false, index: 6 })
    ],
    targetPools: [
      { id: 'res-pool', side: 'suffix', label: '抗性池', targetCount: 1 },
      { id: 'atk-pool', side: 'suffix', label: '攻速属性池', targetCount: 1 }
    ]
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202602 })
  assert.equal(res.valid, true, `MP-02 优化失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  verifyPlanWithIndependentMC('MP-02', res.plans[0], request, ring, itemLevel, { trials: 1500, seed: 30102 })
})

test('MP-03: 池含猎人势力词 vs 普通白底含古灵资格同台比价，1,500 次独立 MC 验收', async () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86

  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const fireRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const hunterMod = dataset.modifiers.find((m) => {
    if (m.modifierProfileId !== strBody.modifierProfileId || m.affixType !== 'suffix') return false
    if (!(m.influences?.includes('hunter')) || !m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0)) return false
    const entry = makeTarget(strBody, 86, m, { tierIdx: 0, pinned: true })
    return resolveExplicitTargetSpec(dataset, strBody, 86, entry, prices).influences?.includes('hunter')
  })
  assert.ok(hunterMod, '应存在护甲胸甲专属猎人后缀词')

  const request = {
    mode: 'finished-item',
    baseId: strBody.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 1, pinned: true, index: 0 }),
      makeTarget(strBody, itemLevel, fireRes, { tierIdx: 0, poolId: 'mp03-s', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, coldRes, { tierIdx: 0, poolId: 'mp03-s', pinned: false, index: 2 }),
      makeTarget(strBody, itemLevel, hunterMod, { tierIdx: 0, poolId: 'mp03-s', pinned: false, index: 3 })
    ],
    targetPools: [{ id: 'mp03-s', side: 'suffix', label: '抗性或猎人池', targetCount: 2 }]
  }

  // 场景 A：默认市场价下同台寻优（白底可保留古灵后缀洗练资格，猎人底可多出第 3 个池词）
  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202603 })
  assert.equal(res.valid, true, `MP-03 优化失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  // 验证 Top 方案池或评估过程中白底和势力底均合法（且 Top-1 严格取最低期望成本）
  const kindsSeen = new Set(res.plans.map((p) => p.startingVariant?.kind))
  console.log(`[MP-03] 方案覆盖变体类型: ${[...kindsSeen].join(', ')} | Top-1=${res.plans[0].name} (${res.plans[0].startingVariant?.kind}, ${res.plans[0].expectedChaos.toFixed(1)}c)`)
  for (let i = 1; i < res.plans.length; i += 1) {
    assert.ok(res.plans[i].expectedChaos >= res.plans[i - 1].expectedChaos - 1e-6, '方案必须按真实期望总成本严格升序')
  }

  verifyPlanWithIndependentMC('MP-03', res.plans[0], request, strBody, itemLevel, { trials: 1500, seed: 30103 })
})

test('MP-04: 化石弃车保帅 + 动态工艺补位 + 全简体中文案与结构化字段，1,500 次独立 MC', async () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86

  const pctArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const hybridArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercentAndStunRecovery' && m.source === 'natural')
  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')

  // 前缀必选 %护甲 + 池 3 选 2 [点护甲(可工艺), 复合护甲, 最大生命(会被致密化石弃车保帅屏蔽)]
  const request = {
    mode: 'finished-item',
    baseId: strBody.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 0, pinned: true, index: 0 }),
      makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 4, poolId: 'mp04-p', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, hybridArmour, { tierIdx: 1, poolId: 'mp04-p', pinned: false, index: 2 }),
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'mp04-p', pinned: false, index: 3 })
    ],
    targetPools: [{ id: 'mp04-p', side: 'prefix', label: '护甲防御池', targetCount: 2 }]
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202604 })
  assert.equal(res.valid, true, `MP-04 优化失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  // 验证简体中文文案（严禁裸英文占位/乱码）与结构化字段（poolSummary / skippedPoolModLabels）
  const top = res.plans[0]
  assert.ok(Array.isArray(top.stages) && top.stages.length >= 1)
  for (const st of top.stages) {
    assert.ok(st.actionSummary && /[\u4e00-\u9fa5]/.test(st.actionSummary), `步骤文案应为简体中文: ${st.actionSummary}`)
    assert.ok(st.successCondition && /[\u4e00-\u9fa5]/.test(st.successCondition), `停手条件应为简体中文: ${st.successCondition}`)
  }

  // 检查是否产出了致密化石弃车保帅方案（或在 Top 方案中存在 skippedPoolModLabels/poolSkipNotice）
  const fossilSkipPlan = res.plans.find((p) => (p.skippedPoolModLabels?.length || 0) > 0 || p.poolSkipNotice)
  if (fossilSkipPlan) {
    assert.ok(fossilSkipPlan.poolSkipNotice.includes('跳过池内'), `化石弃车保帅提示应包含「跳过池内」: ${fossilSkipPlan.poolSkipNotice}`)
    console.log(`[MP-04 化石弃车保帅提示] ${fossilSkipPlan.poolSkipNotice}`)
  }

  verifyPlanWithIndependentMC('MP-04', top, request, strBody, itemLevel, { trials: 1500, seed: 30104 })
})

test('MP-05: 重铸台不可预测与可预测动态 OR，1,500 次独立 MC 验收', async () => {
  const ring = findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  const lifeMod = findMod(ring, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const fireRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')
  const chaosRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ChaosResistance' && m.source === 'natural')

  // 1 必选 T1 生命 + 后缀 4 选 2 抗性池（合计 3 词，恰好满足重铸台 sideRequiredSlots=3 触发条件）
  const request = {
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(ring, itemLevel, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
      makeTarget(ring, itemLevel, fireRes, { tierIdx: 0, poolId: 'mp05-s', pinned: false, index: 1 }),
      makeTarget(ring, itemLevel, coldRes, { tierIdx: 0, poolId: 'mp05-s', pinned: false, index: 2 }),
      makeTarget(ring, itemLevel, lightRes, { tierIdx: 0, poolId: 'mp05-s', pinned: false, index: 3 }),
      makeTarget(ring, itemLevel, chaosRes, { tierIdx: 0, poolId: 'mp05-s', pinned: false, index: 4 })
    ],
    targetPools: [{ id: 'mp05-s', side: 'suffix', label: '四抗池', targetCount: 2 }]
  }

  const norm = normalizeGoalSpec(request, dataset, { base: ring, itemLevel, priceMap: prices })
  assert.equal(norm.valid, true)

  const recombCands = generateRecombinatorStageCandidates({
    dataset,
    base: ring,
    itemLevel,
    variant: normalVariant,
    targetSpecs: norm.goalSpec.allSpecs,
    goalSpec: norm.goalSpec,
    priceMap: prices,
    baseCostOverrides: { cleanBaseChaos: 2 },
    reqOpenP: 0,
    reqOpenS: 0,
    benchSpecs: []
  })
  const unpredCand = recombCands.find((c) => c.policy?.kind === 'recombine-unpredictable')
  const predCand = recombCands.find((c) => c.policy?.kind === 'recombine-predictable')
  assert.ok(unpredCand, 'MP-05 重铸台应生成不可预测动态 OR 候选方案')
  assert.ok(predCand, 'MP-05 重铸台应生成可预测启发式 Top-K 合法候选方案')

  // 分别对不可预测动态 OR 与可预测 Top-K 方案进行 1,500 次独立 MC 验收
  for (const [tag, cand, seed] of [
    ['MP-05-不可预测', unpredCand, 30105],
    ['MP-05-可预测', predCand, 30106]
  ]) {
    const wrappedPlan = {
      name: cand.methodLabel || tag,
      expectedChaos: cand.expectedChaos,
      baseCostChaos: 0,
      startingVariant: normalVariant,
      policy: cand.policy
    }
    verifyPlanWithIndependentMC(tag, wrappedPlan, request, ring, itemLevel, {
      trials: 1500,
      seed,
      baseCostOverrides: { cleanBaseChaos: 2 },
      maxRelErr: 0.16
    })
  }
})

test('OOS-MP-1 (P0-1 回归): 2/2 深渊珠宝 P5选2 + S4选2 — 严禁魔法物品进自敲破裂，全方案 1,500 次 MC 零非法', async () => {
  const jewel = dataset.bases.find((b) => (
    b.itemClass === 'AbyssJewel'
    && b.maxAffixes?.prefix === 2
    && b.maxAffixes?.suffix === 2
    && /凶残之凝|Murderous/i.test(`${b.name} ${b.displayName || ''}`)
  )) || dataset.bases.find((b) => b.itemClass === 'AbyssJewel' && b.maxAffixes?.prefix === 2 && b.maxAffixes?.suffix === 2)
  assert.ok(jewel, '应能找到 2/2 深渊珠宝底材')
  const itemLevel = 84

  // 1) 静态验证：validatePolicyLegality 必须拦截魔法 prepPolicy 送入 self-fracture
  const emptyState = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
  const natPAll = eligibleModifierTiers(dataset, jewel, itemLevel, { kind: 'normal', influences: [] }, emptyState, { sources: ['natural'], affixType: 'prefix' })
  const natSAll = eligibleModifierTiers(dataset, jewel, itemLevel, { kind: 'normal', influences: [] }, emptyState, { sources: ['natural'], affixType: 'suffix' })
  const uniqByGroup = (entries) => {
    const seenG = new Set()
    const out = []
    for (const e of entries) {
      if (seenG.has(e.modifier.groupId)) continue
      seenG.add(e.modifier.groupId)
      out.push(e.modifier)
    }
    return out
  }
  const pMods = uniqByGroup(natPAll).slice(0, 5)
  const sMods = uniqByGroup(natSAll).slice(0, 4)
  assert.ok(pMods.length >= 5 && sMods.length >= 4, '深渊珠宝应具备 >=5 前缀与 >=4 后缀自然词缀')

  const badLegality = validatePolicyLegality({
    kind: 'self-fracture',
    exactFourModRare: false,
    prepPolicy: {
      kind: 'alt-aug-regal',
      targetSpecs: [],
      requireRegal: false,
      allowMagicStop: true
    },
    postFracturePolicy: { kind: 'finish-only' }
  }, dataset, jewel, itemLevel, { kind: 'normal', influences: [] })
  assert.equal(badLegality.legal, false, 'validatePolicyLegality 必须拦截魔法制备策略进入 self-fracture')
  assert.ok(badLegality.violations.some((v) => /破溃宝珠|稀有/.test(v)))

  // 2) 全链路优化 + 全方案合法性与 1,500 次独立 MC 验收
  const request = {
    mode: 'finished-item',
    baseId: jewel.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      ...pMods.map((m, idx) => makeTarget(jewel, itemLevel, m, { tierIdx: 2, poolId: 'j-p', pinned: false, index: idx })),
      ...sMods.map((m, idx) => makeTarget(jewel, itemLevel, m, { tierIdx: 2, poolId: 'j-s', pinned: false, index: 5 + idx }))
    ],
    targetPools: [
      { id: 'j-p', side: 'prefix', label: '珠宝前缀5选2', targetCount: 2 },
      { id: 'j-s', side: 'suffix', label: '珠宝后缀4选2', targetCount: 2 }
    ]
  }
  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true })
  assert.equal(res.valid, true, `OOS-MP-1 优化失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  for (let i = 0; i < res.plans.length; i += 1) {
    const plan = res.plans[i]
    const norm = normalizeGoalSpec(request, dataset, { base: jewel, itemLevel, priceMap: prices })
    const leg = validatePolicyLegality(plan.policy, dataset, jewel, itemLevel, plan.startingVariant, norm.goalSpec)
    assert.equal(leg.legal, true, `OOS-MP-1 Plan #${i + 1} (${plan.name}) 非法: ${JSON.stringify(leg.violations)}`)
  }

  for (let i = 0; i < Math.min(2, res.plans.length); i += 1) {
    verifyPlanWithIndependentMC(`OOS-MP-1-#${i + 1}`, res.plans[i], request, jewel, itemLevel, {
      trials: 1500,
      seed: 31100 + i,
      maxRelErr: 0.14
    })
  }
})

test('OOS-MP-3 (P1-4 回归): 花园物理标签重铸 + Path B Wallenius 分桶防混桶 — 1,500 次 MC 误差收敛', async () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && /紫晶|Amethyst|双玉|Two-Stone|潜能|Vermilion/i.test(`${b.name} ${b.displayName || ''}`))
    || findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86
  const emptyState = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
  const natP = eligibleModifierTiers(dataset, ring, itemLevel, { kind: 'normal', influences: [] }, emptyState, { sources: ['natural'], affixType: 'prefix' })
  const essP = eligibleModifierTiers(dataset, ring, itemLevel, { kind: 'normal', influences: [] }, emptyState, { sources: ['essence'], affixType: 'prefix' })
  const natS = eligibleModifierTiers(dataset, ring, itemLevel, { kind: 'normal', influences: [] }, emptyState, { sources: ['natural'], affixType: 'suffix' })

  const byMod = (entries) => {
    const m = new Map()
    for (const e of entries) {
      if (!m.has(e.modifier.id)) m.set(e.modifier.id, { modifier: e.modifier, tiers: [] })
      m.get(e.modifier.id).tiers.push(e.tier)
    }
    for (const v of m.values()) v.tiers.sort((a, b) => a.tier - b.tier)
    return [...m.values()]
  }
  const natPList = byMod(natP)
  const essPList = byMod(essP)
  const natSList = byMod(natS)

  const byG = new Map()
  for (const x of [...natPList, ...essPList]) {
    if (!byG.has(x.modifier.groupId)) byG.set(x.modifier.groupId, [])
    byG.get(x.modifier.groupId).push(x)
  }
  const physGroup = byG.get('PhysicalDamage') || [...byG.values()].find((arr) => arr.length >= 2)
  assert.ok(physGroup && physGroup.length >= 2)
  const sameGrpA = physGroup[0]
  const sameGrpB = physGroup[1]
  const manaP = natPList.find((x) => x.modifier.groupId === 'IncreasedMana')
    || natPList.find((x) => x.modifier.groupId !== sameGrpA.modifier.groupId && !(x.modifier.tags || []).includes('physical'))
  const fireRes = natSList.find((x) => x.modifier.groupId === 'FireResistance')
  const coldRes = natSList.find((x) => x.modifier.groupId === 'ColdResistance')
  const lightRes = natSList.find((x) => x.modifier.groupId === 'LightningResistance')
  const allAttr = natSList.find((x) => /全属性/.test(x.tiers[0]?.text || ''))
  const atkSpd = natSList.find((x) => /攻击速度/.test(x.tiers[0]?.text || '') && !/施法/.test(x.tiers[0]?.text || ''))
  const castSpd = natSList.find((x) => /施法速度/.test(x.tiers[0]?.text || '') && !/攻击/.test(x.tiers[0]?.text || ''))
  assert.ok(manaP && fireRes && coldRes && lightRes && allAttr && atkSpd && castSpd)

  const request = {
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel,
    variantMode: 'auto',
    explicitTargets: [
      makeTarget(ring, itemLevel, sameGrpA.modifier, { tierIdx: 1, poolId: 'p-samegrp', pinned: false, index: 0 }),
      makeTarget(ring, itemLevel, sameGrpB.modifier, { tierIdx: 1, poolId: 'p-samegrp', pinned: false, index: 1 }),
      makeTarget(ring, itemLevel, manaP.modifier, { tierIdx: 1, poolId: 'p-samegrp', pinned: false, index: 2 }),
      makeTarget(ring, itemLevel, fireRes.modifier, { tierIdx: 1, poolId: 's-res', pinned: false, index: 3 }),
      makeTarget(ring, itemLevel, coldRes.modifier, { tierIdx: 1, poolId: 's-res', pinned: false, index: 4 }),
      makeTarget(ring, itemLevel, lightRes.modifier, { tierIdx: 1, poolId: 's-res', pinned: false, index: 5 }),
      makeTarget(ring, itemLevel, allAttr.modifier, { tierIdx: 1, poolId: 's-util', pinned: false, index: 6 }),
      makeTarget(ring, itemLevel, atkSpd.modifier, { tierIdx: 1, poolId: 's-util', pinned: false, index: 7 }),
      makeTarget(ring, itemLevel, castSpd.modifier, { tierIdx: 1, poolId: 's-util', pinned: false, index: 8 })
    ],
    targetPools: [
      { id: 'p-samegrp', side: 'prefix', label: '含同组互斥前缀池', targetCount: 2 },
      { id: 's-res', side: 'suffix', label: '抗性池', targetCount: 1 },
      { id: 's-util', side: 'suffix', label: '攻速属性池', targetCount: 1 }
    ]
  }
  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true })
  assert.equal(res.valid, true, `OOS-MP-3 优化失败: ${JSON.stringify(res.errors)}`)

  const harvestPlan = res.plans.find((p) => p.policy?.kind === 'joint-roll' && p.policy?.rollKind === 'harvest-reforge') || res.plans[0]
  assert.ok(harvestPlan, 'OOS-MP-3 应生成花园标签重铸方案')
  // P1-4 修复前此处相对误差高达 -28.95%，修复后应严格收敛至 < 12%
  verifyPlanWithIndependentMC('OOS-MP-3-HarvestPathB', harvestPlan, request, ring, itemLevel, {
    trials: 1500,
    seed: 31301,
    maxRelErr: 0.12
  })
})

const CN_SACRED_CHAINMAIL_ILVL85_TEXT = [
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
  '法术伤害的暴击伤害加成 +23% (implicit)',
  '7% 攻击伤害格挡率 (implicit)',
  '--------',
  '9% 攻击伤害格挡率',
  '+375 护甲',
  '+78 最大能量护盾',
  '+173 最大生命',
  '+34% 混沌抗性',
  '+47% 冰霜抗性',
  '5% 额外物理伤害减免',
  '--------',
  '焚界者物品',
  '灭界者物品'
].join('\n')

test('回归 1（截图原样复现）: 国服 iLvl 85 神圣锁甲未钉 3/3 前缀(含隐匿格挡) + 2/2 后缀自动满额折叠，告别 0 候选并过 1,500 次 MC', async () => {
  const parsed = parseFinishedItemTarget(dataset, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const draft = normalizeParsedTargetDraft(parsed, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const base = dataset.bases.find((b) => b.id === draft.baseId)
  assert.ok(base)

  for (const t of draft.explicitTargets) {
    t.pinned = false
    if (t.text.includes('物理伤害减免')) t.enabled = false
  }
  const activeExplicit = draft.explicitTargets.filter((t) => t.enabled !== false)
  assert.equal(activeExplicit.length, 5)

  const request = {
    mode: 'finished-item',
    baseId: draft.baseId,
    itemLevel: 85,
    variantMode: 'auto',
    variant: draft.variant,
    explicitTargets: activeExplicit,
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 3 },
      { id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 2 }
    ],
    eldritchTargets: { exarch: null, eater: null },
    baseCostOverrides: {}
  }

  const norm = normalizeGoalSpec(request, dataset, { base, itemLevel: 85, priceMap: prices })
  assert.equal(norm.valid, true, `满额池归一化失败: ${JSON.stringify(norm.errors)}`)
  assert.equal(norm.goalSpec.isPoolMode, false, '3/3 与 2/2 满额单选池折叠后 isPoolMode 必须为 false')
  assert.equal(hasActiveOptionalPools(norm.goalSpec), false, '满额单选池折叠后不应残留未折叠可选池')
  assert.equal(norm.goalSpec.requiredSpecs.length, 5, '全部 5 条词缀应提升至 requiredSpecs')

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202641 })
  assert.equal(res.valid, true)
  assert.equal(res.isPoolMode, false, '折叠后应无缝走经典求解器并返回 isPoolMode === false')
  assert.ok(res.candidatesEvaluated > 0, `candidatesEvaluated 必须 > 0，实际 ${res.candidatesEvaluated}`)
  assert.ok(res.plans.length >= 1, '必须产出可行做装路线')

  verifyPlanWithIndependentMC('REG-1-SacredChainmail-3of3-2of2', res.plans[0], request, base, 85, {
    trials: 1500,
    seed: 32001,
    maxRelErr: 0.12
  })
})

test('回归 2（真匹配池 + 未钉隐匿词）: 神圣锁甲 4 选 3 前缀(含未钉隐匿格挡) + 3 选 2 后缀，同台比价并过 1,500 次 MC', async () => {
  const parsed = parseFinishedItemTarget(dataset, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const draft = normalizeParsedTargetDraft(parsed, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const base = dataset.bases.find((b) => b.id === draft.baseId)
  assert.ok(base)

  const pctDefMod = findMod(base, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const t2Idx = pctDefMod.tiers.findIndex((t) => t.requiredLevel <= 85)
  assert.ok(t2Idx >= 0, '神圣锁甲 iLvl 85 应存在可用的百分比护甲能量护盾前缀阶级')
  const pctDefTarget = makeTarget(base, 85, pctDefMod, { tierIdx: t2Idx, poolId: 'prefix-pool-1', pinned: false, index: 6 })

  const explicitTargets = draft.explicitTargets.map((t) => ({ ...t, enabled: true, pinned: false }))
  explicitTargets.push(pctDefTarget)

  const request = {
    mode: 'finished-item',
    baseId: base.id,
    itemLevel: 85,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets,
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '前缀 4 选 3 含隐匿池', targetCount: 3 },
      { id: 'suffix-pool-1', side: 'suffix', label: '后缀 3 选 2 抗性池', targetCount: 2 }
    ],
    eldritchTargets: { exarch: null, eater: null },
    baseCostOverrides: {}
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202642 })
  assert.equal(res.valid, true, `回归 2 求解失败: ${JSON.stringify(res.errors)}`)
  assert.equal(res.isPoolMode, true)
  assert.ok(res.candidatesEvaluated > 0)
  assert.ok(res.plans.length >= 1, '4 选 3 含未钉隐匿池必须产出可行最优路径')

  // 验证 Top-1 以及白底同侧隐匿方案（若出现在 Top 5 中）均通过 1,500 次独立 MC 验收
  verifyPlanWithIndependentMC('REG-2-Pool4of3-UnpinnedVeiled-Top1', res.plans[0], request, base, 85, {
    trials: 1500,
    seed: 32002,
    maxRelErr: 0.14
  })
  const cleanVeiledPlan = res.plans.find((p) => p !== res.plans[0] && p.policy?.stage1Policy?.kind === 'same-side-veiled')
  if (cleanVeiledPlan) {
    verifyPlanWithIndependentMC('REG-2-Pool4of3-CleanSameSideVeiled', cleanVeiledPlan, request, base, 85, {
      trials: 1500,
      seed: 32003,
      maxRelErr: 0.14
    })
  }
})

test('回归 3（真匹配池 + 必选钉选隐匿词）: 1 必选隐匿格挡 + 3 选 2 自然前缀 + 3 选 2 后缀，1,500 次独立 MC 零非法 100% 达标', async () => {
  const parsed = parseFinishedItemTarget(dataset, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const draft = normalizeParsedTargetDraft(parsed, CN_SACRED_CHAINMAIL_ILVL85_TEXT)
  const base = dataset.bases.find((b) => b.id === draft.baseId)
  assert.ok(base)

  const pctDefMod = findMod(base, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const t2Idx = pctDefMod.tiers.findIndex((t) => t.requiredLevel <= 85)
  const pctDefTarget = makeTarget(base, 85, pctDefMod, { tierIdx: t2Idx, poolId: 'prefix-pool-1', pinned: false, index: 6 })

  const explicitTargets = draft.explicitTargets.map((t) => ({
    ...t,
    enabled: true,
    pinned: t.text.includes('格挡率')
  }))
  explicitTargets.push(pctDefTarget)

  const request = {
    mode: 'finished-item',
    baseId: base.id,
    itemLevel: 85,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets,
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '1 必选隐匿 + 3 选 2 自然前缀', targetCount: 3 },
      { id: 'suffix-pool-1', side: 'suffix', label: '后缀 3 选 2 抗性池', targetCount: 2 }
    ],
    eldritchTargets: { exarch: null, eater: null },
    baseCostOverrides: {}
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202643 })
  assert.equal(res.valid, true, `回归 3 求解失败: ${JSON.stringify(res.errors)}`)
  assert.equal(res.isPoolMode, true)
  assert.ok(res.candidatesEvaluated > 0, '1 必选隐匿 + 3 选 2 自然前缀必须能求解出同侧隐匿路径')
  assert.ok(res.plans.length >= 1)

  verifyPlanWithIndependentMC('REG-3-Pool-PinnedVeiled-Top1', res.plans[0], request, base, 85, {
    trials: 1500,
    seed: 32004,
    maxRelErr: 0.14
  })
})

test('回归 4（同 groupId 多选一保护）: 2 条共享同一 groupId 词缀配 targetCount=1 绝不可被误折叠为必选词', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86
  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')

  const norm = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'same-grp-1', pinned: false, index: 0 }),
        makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 2, poolId: 'same-grp-1', pinned: false, index: 1 })
      ],
      targetPools: [{ id: 'same-grp-1', side: 'prefix', label: '同组二选一生命池', targetCount: 1 }]
    },
    dataset,
    { base: strBody, itemLevel, priceMap: prices }
  )

  assert.equal(norm.valid, true, `同组二选一应合法: ${JSON.stringify(norm.errors)}`)
  assert.equal(norm.goalSpec.requiredSpecs.length, 0, '同 groupId 2 条候选配 targetCount=1 绝不可折叠进 requiredSpecs')
  assert.equal(norm.goalSpec.pools.length, 1)
  assert.equal(norm.goalSpec.pools[0].optionalMinCount, 1)
  assert.equal(norm.goalSpec.pools[0].specs.length, 2)
  assert.equal(norm.goalSpec.pools[0].uniqueGroupIds.length, 1)
  assert.equal(norm.goalSpec.isPoolMode, true)
  assert.equal(hasActiveOptionalPools(norm.goalSpec), true)
})

test('红队回归 [P1-1] Probe P4b: 满额池级联折叠抽空兄弟池必须立即报 pool_insufficient_groups（严禁静默 valid:true + 0 方案）', async () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86
  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const pctArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const hybridArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercentAndStunRecovery' && m.source === 'natural')

  const req = {
    mode: 'finished-item',
    baseId: strBody.id,
    itemLevel,
    explicitTargets: [
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'pool-1', pinned: false, index: 0 }),
      makeTarget(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'pool-2', pinned: false, index: 1 }),
      makeTarget(strBody, itemLevel, flatArmour, { tierIdx: 0, poolId: 'pool-3', pinned: false, index: 2 }),
      makeTarget(strBody, itemLevel, pctArmour, { tierIdx: 0, poolId: 'pool-3', pinned: false, index: 3 }),
      makeTarget(strBody, itemLevel, hybridArmour, { tierIdx: 0, poolId: 'pool-3', pinned: false, index: 4 })
    ],
    targetPools: [
      { id: 'pool-1', side: 'prefix', label: '池1', targetCount: 1 },
      { id: 'pool-2', side: 'prefix', label: '池2', targetCount: 1 },
      { id: 'pool-3', side: 'prefix', label: '池3', targetCount: 1 }
    ]
  }

  const norm = normalizeGoalSpec(req, dataset, { base: strBody, itemLevel, priceMap: prices })
  assert.equal(norm.valid, false, '级联折叠抽空兄弟池必须判为非法')
  assert.ok(
    norm.errors.some((e) => e.code === 'pool_insufficient_groups'),
    `必须返回 pool_insufficient_groups 错误，实际: ${JSON.stringify(norm.errors)}`
  )

  const res = await optimizeFinishedEquipment(req, dataset, prices)
  assert.equal(res.valid, false, '求解器不得静默返回 valid: true 与 0 方案')
  assert.ok(
    (res.errors || []).some((e) => e.code === 'pool_insufficient_groups'),
    `求解器必须透出 pool_insufficient_groups，实际: ${JSON.stringify(res.errors)}`
  )
})

test('红队回归 [P1-2 & P1-3] Probe P7e: 非古灵戒指对侧破裂 + 精华必出 ES + 生命挡词揭露隐匿魔力吸纳，1,500 次 MC 误差 < 10%', async () => {
  const ring = findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86
  const lifeMod = findMod(ring, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const esMod = findMod(ring, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedEnergyShield' && m.source === 'natural')
  const veiledMana = findMod(ring, (m) => m.affixType === 'prefix' && m.source === 'veiled' && /魔力|Mana/i.test(m.name + (m.tiers[0]?.text || '')))
  const fireRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')

  const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fireRes.tiers[0].id, implicits: [] }
  const request = {
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel,
    variantMode: 'locked',
    variant: fracVariant,
    explicitTargets: [
      makeTarget(ring, itemLevel, veiledMana, { tierIdx: 0, poolId: 'p7e-p', pinned: true, index: 0 }),
      makeTarget(ring, itemLevel, lifeMod, { tierIdx: 0, poolId: 'p7e-p', pinned: false, index: 1 }),
      makeTarget(ring, itemLevel, esMod, { tierIdx: 0, poolId: 'p7e-p', pinned: false, index: 2 }),
      makeTarget(ring, itemLevel, fireRes, { tierIdx: 0, poolId: 'p7e-s', pinned: false, index: 3 }),
      makeTarget(ring, itemLevel, coldRes, { tierIdx: 0, poolId: 'p7e-s', pinned: false, index: 4 }),
      makeTarget(ring, itemLevel, lightRes, { tierIdx: 0, poolId: 'p7e-s', pinned: false, index: 5 })
    ],
    targetPools: [
      { id: 'p7e-p', side: 'prefix', label: '戒指前缀隐匿池', targetCount: 2 },
      { id: 'p7e-s', side: 'suffix', label: '戒指三抗池', targetCount: 2 }
    ]
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202675 })
  assert.equal(res.valid, true, `P7e 求解失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)
  const top1 = res.plans[0]
  assert.equal(top1.policy?.stage1Policy?.kind, 'same-side-veiled')
  assert.equal(
    top1.policy?.stage1Policy?.blockCraft?.groupId,
    'IncreasedLife',
    `悲痛精华必出 ES 时，应利用高权重 IncreasedLife 做揭露挡词，实际: ${top1.policy?.stage1Policy?.blockCraft?.groupId}`
  )

  verifyPlanWithIndependentMC('RT-P7e-Ring-OppFrac-EssenceVeiled', top1, request, ring, itemLevel, {
    trials: 1500,
    seed: 70701,
    maxRelErr: 0.10
  })
})

test('红队回归 [P2-1] Probe P7d: 非古灵朽木塔盾 2 词同侧隐匿衔接 Stage 2 锁前花园重铸两状态漂移收敛', async () => {
  const shield = findBaseByProfile('Shield', /Shields_str$/)
  const itemLevel = 86
  const lifeMod = findMod(shield, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const armMod = findMod(shield, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const veiledPref = findMod(shield, (m) => m.affixType === 'prefix' && m.source === 'veiled')
  const fireRes = findMod(shield, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(shield, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(shield, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')

  const request = {
    mode: 'finished-item',
    baseId: shield.id,
    itemLevel,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      makeTarget(shield, itemLevel, veiledPref, { tierIdx: 0, poolId: 'p7d-p', pinned: true, index: 0 }),
      makeTarget(shield, itemLevel, lifeMod, { tierIdx: 0, poolId: 'p7d-p', pinned: false, index: 1 }),
      makeTarget(shield, itemLevel, armMod, { tierIdx: 0, poolId: 'p7d-p', pinned: false, index: 2 }),
      makeTarget(shield, itemLevel, fireRes, { tierIdx: 0, poolId: 'p7d-s', pinned: false, index: 3 }),
      makeTarget(shield, itemLevel, coldRes, { tierIdx: 0, poolId: 'p7d-s', pinned: false, index: 4 }),
      makeTarget(shield, itemLevel, lightRes, { tierIdx: 0, poolId: 'p7d-s', pinned: false, index: 5 })
    ],
    targetPools: [
      { id: 'p7d-p', side: 'prefix', label: '盾牌前缀隐匿池', targetCount: 2 },
      { id: 'p7d-s', side: 'suffix', label: '盾牌后缀抗性池', targetCount: 2 }
    ]
  }

  const res = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202674 })
  assert.equal(res.valid, true, `P7d 求解失败: ${JSON.stringify(res.errors)}`)
  assert.ok(res.plans.length >= 1)

  verifyPlanWithIndependentMC('RT-P7d-TowerShield-TwoStateDrift', res.plans[0], request, shield, itemLevel, {
    trials: 500,
    seed: 70704,
    maxRelErr: 0.14
  })
})
