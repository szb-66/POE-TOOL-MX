import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { createSeededRng } from '../electron/modules/crafting/manual/sessionState.js'
import { ManualSessionManager } from '../electron/modules/crafting/manualSessionManager.js'
import { rolledAffix } from '../electron/modules/crafting/actionProviders.js'
import {
  RECOMBINATOR_RESOURCE_IDS,
  analyzeUnpredictableRecombine,
  buildAffixKey,
  computePredictableSuccessModel,
  estimateRecombinatorFee,
  executePredictableRecombine,
  executeUnpredictableRecombine,
  isExclusiveAffix,
  validatePredictableSelection,
  validateRecombinatorInputs
} from '../electron/modules/crafting/recombinatorEngine.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  generateRecombinatorStageCandidates,
  resolveRecombinatorBaseUnitChaos
} from '../electron/modules/crafting/planner/recombinatorPlanner.js'
import { buildExplicitTargetEntry } from '../electron/modules/crafting/planner/targetParser.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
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
    'beast:farrul-first-of-the-plains': 60,
    'beast:fenumus-first-of-the-night': 55,
    'beast:saqawal-first-of-the-sky': 35,
    'beast:craiceann-first-of-the-deep': 30,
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

function makeItem(base, {
  itemLevel = 86,
  rarity = 'rare',
  corrupted = false,
  mirrored = false,
  split = false,
  influences = [],
  prefixes = [],
  suffixes = []
} = {}) {
  const hasFrac = [...prefixes, ...suffixes].find((a) => a.fractured)
  const variant = influences.length
    ? { kind: 'influenced', influences, fracturedTierId: null, implicits: [] }
    : hasFrac
      ? { kind: 'fractured', influences: [], fracturedTierId: hasFrac.tierId || null, implicits: [] }
      : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  return {
    baseId: base.id,
    base,
    itemLevel,
    variant,
    state: {
      rarity,
      corrupted,
      mirrored,
      split,
      influences: [...influences],
      implicits: [],
      eldritchImplicits: { exarch: null, eater: null },
      prefixes,
      suffixes,
      meta: {}
    }
  }
}

function makeAffix(mod, tierIdx = 0, extra = {}) {
  const tier = mod.tiers[Math.min(tierIdx, mod.tiers.length - 1)]
  return rolledAffix(mod, tier, createSeededRng(101), extra)
}

// =========================================================================
// 1. 3.30.0 物理引擎规则测试
// =========================================================================
test('3.30.0 重铸台输入校验：禁白装/腐化/镜像/异类底材，支持分裂与破裂约束', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const amulet = dataset.bases.find((b) => b.itemClass === 'Amulet' && b.allowedVariants.includes('normal'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural')
  const p1 = makeAffix(rMods.find((m) => m.affixType === 'prefix'))
  const s1 = makeAffix(rMods.find((m) => m.affixType === 'suffix'))

  const validA = makeItem(ring, { prefixes: [p1] })
  const validB = makeItem(ring, { suffixes: [s1] })
  assert.equal(validateRecombinatorInputs(dataset, validA, validB).valid, true)

  // 禁止普通白装
  assert.equal(validateRecombinatorInputs(dataset, makeItem(ring, { rarity: 'normal' }), validB).valid, false)
  // 禁止已腐化（3.30.0 明确全面禁止）
  assert.equal(validateRecombinatorInputs(dataset, makeItem(ring, { corrupted: true, prefixes: [p1] }), validB).valid, false)
  // 禁止已镜像
  assert.equal(validateRecombinatorInputs(dataset, validA, makeItem(ring, { mirrored: true, suffixes: [s1] })).valid, false)
  // 禁止传奇
  assert.equal(validateRecombinatorInputs(dataset, makeItem(ring, { rarity: 'unique', prefixes: [p1] }), validB).valid, false)
  // 禁止异 itemClass
  assert.equal(validateRecombinatorInputs(dataset, validA, makeItem(amulet, { suffixes: [s1] })).valid, false)

  // 允许分裂：选中分裂底材时继承 split
  const splitA = makeItem(ring, { split: true, prefixes: [p1] })
  const rng = createSeededRng(42)
  let sawSplitTrue = false
  let sawSplitFalse = false
  for (let i = 0; i < 60; i += 1) {
    const out = executeUnpredictableRecombine(dataset, splitA, validB, rng)
    assert.equal(out.ok, true)
    if (out.chosenSide === 'A') {
      assert.equal(out.state.split, true)
      sawSplitTrue = true
    } else {
      assert.equal(out.state.split, false)
      sawSplitFalse = true
    }
  }
  assert.ok(sawSplitTrue && sawSplitFalse, '50/50 选底应分别继承各底材的分裂标记')

  // 破裂词缀绑定所属底材：双破裂无法合并到同一成品
  const p2Mod = rMods.find((m) => m.affixType === 'prefix' && m.groupId !== p1.groupId)
  const fracA = makeItem(ring, { prefixes: [makeAffix(rMods.find((m) => m.affixType === 'prefix'), 0, { fractured: true })] })
  const fracB = makeItem(ring, { prefixes: [makeAffix(p2Mod, 0, { fractured: true })] })
  for (let i = 0; i < 40; i += 1) {
    const out = executeUnpredictableRecombine(dataset, fracA, fracB, rng)
    assert.equal(out.ok, true)
    const fracs = [...out.state.prefixes, ...out.state.suffixes].filter((a) => a.fractured)
    assert.equal(fracs.length, 1, '双破裂重铸成品只能保留被选底材上的 1 条破裂词')
    if (out.chosenSide === 'A') {
      assert.equal(fracs[0].groupId, fracA.state.prefixes[0].groupId)
    } else {
      assert.equal(fracs[0].groupId, fracB.state.prefixes[0].groupId)
    }
  }
})

test('3.30.0 核心铁律：彻底移除物等平摊、独占词整装唯一、NNN 异势力过滤', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
  const natPrefixes = rMods.filter((m) => m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
  const essMod = rMods.find((m) => m.source === 'essence' && m.affixType === 'prefix')
  const shaperMod = rMods.find((m) => m.source === 'natural' && m.influences.includes('shaper') && m.tiers.some((t) => t.weight > 0))

  // 1) 无物等平摊：iLvl 86 与 iLvl 68 合成，成品只能是 86 或 68，绝不会出现 79！
  const hi = makeItem(ring, { itemLevel: 86, prefixes: [makeAffix(natPrefixes[0])] })
  const lo = makeItem(ring, { itemLevel: 68, prefixes: [makeAffix(natPrefixes[1])] })
  const rng = createSeededRng(33001)
  let c86 = 0
  let c68 = 0
  for (let i = 0; i < 400; i += 1) {
    const out = executeUnpredictableRecombine(dataset, hi, lo, rng)
    assert.ok(out.itemLevel === 86 || out.itemLevel === 68, `3.30 不得平摊物等，实得 iLvl ${out.itemLevel}`)
    if (out.itemLevel === 86) c86 += 1
    else c68 += 1
  }
  assert.ok(c86 > 150 && c68 > 150, `应近似 50/50 选底 (86:${c86}, 68:${c68})`)

  // 2) 独占词整装唯一（3.30 现行规则：精华/辛迪加解锁工艺属独占，普通工艺单抗/基础生命非独占）
  const ordinaryCraftAffix = {
    goalId: 'crafted:res',
    modifierId: 'crafted:res',
    tierId: 'crafted:res:t1',
    groupId: 'FireResistance',
    affixType: 'suffix',
    source: 'crafted',
    name: '普通工艺火抗',
    tierName: 'T1',
    text: '+20% 火焰抗性',
    rolledText: '+20% 火焰抗性',
    weight: 1000
  }
  const veiledCraftAffix = {
    goalId: 'crafted:jun-test-a',
    modifierId: 'crafted:jun-test-a',
    tierId: 'crafted:jun-test-a:t1',
    groupId: 'CraftedJunTestA',
    affixType: 'suffix',
    source: 'crafted',
    hover: '?s=Data%5CMods%2FJunMaster2ModChaosResistanceAndFireResistance',
    name: '辛迪加双抗工艺',
    tierName: 'T1',
    text: '+(11-12)% 火焰与混沌抗性',
    rolledText: '+(11-12)% 火焰与混沌抗性',
    weight: 1000
  }
  const essAffix = makeAffix(essMod, 0, { source: 'essence' })
  assert.equal(isExclusiveAffix(essAffix, dataset), true)
  assert.equal(isExclusiveAffix(veiledCraftAffix, dataset), true)
  assert.equal(isExclusiveAffix(ordinaryCraftAffix, dataset), false)

  const itemExA = makeItem(ring, {
    prefixes: [essAffix, makeAffix(natPrefixes[0]), makeAffix(natPrefixes[1])],
    suffixes: [veiledCraftAffix]
  })
  const itemExB = makeItem(ring, {
    prefixes: [makeAffix(natPrefixes[2]), makeAffix(natPrefixes[3])],
    suffixes: [{
      ...veiledCraftAffix,
      goalId: 'crafted:jun-test-b',
      modifierId: 'crafted:jun-test-b',
      groupId: 'CraftedJunTestB',
      tierId: 'crafted:jun-test-b:t1',
      hover: '?s=Data%5CMods%2FJunMaster2ModColdAndChaosResistance',
      text: '+(11-12)% 冰霜与混沌抗性'
    }]
  })
  for (let i = 0; i < 600; i += 1) {
    const out = executeUnpredictableRecombine(dataset, itemExA, itemExB, rng)
    const all = [...out.state.prefixes, ...out.state.suffixes]
    const exclCount = all.filter((a) => isExclusiveAffix(a, dataset)).length
    assert.ok(exclCount <= 1, `3.30 独占词缀整装最多 1 条，实得 ${exclCount} 条`)
  }

  // 3) NNN 异势力过滤：塑界词在无势力成品底材上 100% 剔除
  if (shaperMod) {
    const shaperTier = shaperMod.tiers.find((t) => t.weight > 0)
    const shaperAf = rolledAffix(shaperMod, shaperTier, rng, { source: 'shaper' })
    const shaperItem = makeItem(ring, {
      influences: ['shaper'],
      prefixes: shaperMod.affixType === 'prefix' ? [shaperAf] : [makeAffix(natPrefixes[0])],
      suffixes: shaperMod.affixType === 'suffix' ? [shaperAf] : []
    })
    const plainItem = makeItem(ring, { prefixes: [makeAffix(natPrefixes[1])] })
    for (let i = 0; i < 200; i += 1) {
      const out = executeUnpredictableRecombine(dataset, shaperItem, plainItem, rng)
      if (out.chosenSide === 'B') {
        const all = [...out.state.prefixes, ...out.state.suffixes]
        assert.equal(all.some((a) => a.groupId === shaperMod.groupId), false, '普通底材绝不能保留异势力塑界词缀')
      }
    }
  }
})

test('3.30.0 抽槽概率表：1~3 词小池暴跌 vs 4~6 词大池高留存率（2000 次采样对齐）', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const natPrefixes = dataset.modifiers
    .filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    .reduce((acc, m) => {
      if (!acc.some((x) => x.groupId === m.groupId)) acc.push(m)
      return acc
    }, [])

  assert.ok(natPrefixes.length >= 6)
  const rng = createSeededRng(20260330)

  // 2 词池（1+1）应约 4.2% 出 2 词、81.4% 出 1 词
  const a1 = makeItem(ring, { prefixes: [makeAffix(natPrefixes[0])] })
  const b1 = makeItem(ring, { prefixes: [makeAffix(natPrefixes[1])] })
  let cnt2 = 0
  let cnt1 = 0
  const N = 2500
  for (let i = 0; i < N; i += 1) {
    const out = executeUnpredictableRecombine(dataset, a1, b1, rng)
    if (out.state.prefixes.length === 2) cnt2 += 1
    if (out.state.prefixes.length === 1) cnt1 += 1
  }
  assert.ok(Math.abs(cnt2 / N - 0.042) < 0.015, `2 词池出 2 词率应逼近 4.2%，实得 ${(cnt2 / N * 100).toFixed(2)}%`)
  assert.ok(Math.abs(cnt1 / N - 0.814) < 0.025, `2 词池出 1 词率应逼近 81.4%，实得 ${(cnt1 / N * 100).toFixed(2)}%`)

  // 3 词池（2+1）按 PoE 1 3.30 实测表：0 词 0%、1 词 ~51.3%、2 词 ~42.7%、3 词 ~6.0%
  const a2 = makeItem(ring, { prefixes: [makeAffix(natPrefixes[0]), makeAffix(natPrefixes[1])] })
  const b1c = makeItem(ring, { prefixes: [makeAffix(natPrefixes[2])] })
  let pool3Got0 = 0
  let pool3Got2 = 0
  let pool3Got3 = 0
  for (let i = 0; i < N; i += 1) {
    const out = executeUnpredictableRecombine(dataset, a2, b1c, rng)
    if (out.state.prefixes.length === 0) pool3Got0 += 1
    if (out.state.prefixes.length === 2) pool3Got2 += 1
    if (out.state.prefixes.length === 3) pool3Got3 += 1
  }
  assert.equal(pool3Got0, 0, '3.30.0 3 词池出 0 词概率必须为 0%')
  assert.ok(Math.abs(pool3Got2 / N - 0.427) < 0.03, `3 词池出 2 词率应逼近 42.7%，实得 ${(pool3Got2 / N * 100).toFixed(2)}%`)
  assert.ok(Math.abs(pool3Got3 / N - 0.06) < 0.015, `3 词池出 3 词率应逼近 6.0%，实得 ${(pool3Got3 / N * 100).toFixed(2)}%`)

  // 6 词池（3+3）出 3 词率应逼近 70%
  const a3 = makeItem(ring, { prefixes: [makeAffix(natPrefixes[0]), makeAffix(natPrefixes[1]), makeAffix(natPrefixes[2])] })
  const b3 = makeItem(ring, { prefixes: [makeAffix(natPrefixes[3]), makeAffix(natPrefixes[4]), makeAffix(natPrefixes[5])] })
  let pool6Got3 = 0
  for (let i = 0; i < N; i += 1) {
    const out = executeUnpredictableRecombine(dataset, a3, b3, rng)
    if (out.state.prefixes.length === 3) pool6Got3 += 1
  }
  assert.ok(Math.abs(pool6Got3 / N - 0.70) < 0.03, `6 词池出 3 词率应逼近 70%，实得 ${(pool6Got3 / N * 100).toFixed(2)}%`)
})

test('3.30.0 可预测模式：成功率单调性、独占惩罚、失败双毁与金币粉尘估算', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const natPrefixes = dataset.modifiers
    .filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    .reduce((acc, m) => {
      if (!acc.some((x) => x.groupId === m.groupId) && m.tiers.some((t) => t.weight > 0)) acc.push(m)
      return acc
    }, [])
  const sortedByW = [...natPrefixes].sort((a, b) => (b.tiers[0].weight || 0) - (a.tiers[0].weight || 0))
  const highWMod = sortedByW[0]
  const lowWMod1 = sortedByW[sortedByW.length - 1]
  const lowWMod2 = sortedByW[sortedByW.length - 2]
  const lowWMod3 = sortedByW[sortedByW.length - 3]

  const itemA = makeItem(ring, { prefixes: [makeAffix(lowWMod1, 0), makeAffix(lowWMod2, 0)] })
  const itemB = makeItem(ring, { prefixes: [makeAffix(highWMod, 0), makeAffix(lowWMod3, 0)] })

  const kLow1 = buildAffixKey('A', 'prefix', 0, itemA.state.prefixes[0])
  const kLow2 = buildAffixKey('A', 'prefix', 1, itemA.state.prefixes[1])
  const kHigh = buildAffixKey('B', 'prefix', 0, itemB.state.prefixes[0])
  const kLow3 = buildAffixKey('B', 'prefix', 1, itemB.state.prefixes[1])

  const mHigh1 = computePredictableSuccessModel(dataset, itemA, itemB, [kHigh])
  const mLow1 = computePredictableSuccessModel(dataset, itemA, itemB, [kLow1])
  const mLow2 = computePredictableSuccessModel(dataset, itemA, itemB, [kLow1, kLow3])
  const mLow3 = computePredictableSuccessModel(dataset, itemA, itemB, [kLow1, kLow2, kLow3])

  assert.equal(mHigh1.valid && mLow1.valid && mLow2.valid && mLow3.valid, true)
  assert.ok(mHigh1.successProbability >= mLow1.successProbability, '高权重词成功率应 >= 低权重 T1 词')
  assert.ok(mLow1.successProbability > mLow2.successProbability, '1 条低权重 T1 成功率应 > 2 条低权重 T1')
  assert.ok(mLow2.successProbability > mLow3.successProbability, '2 条低权重 T1 成功率应 > 3 条低权重 T1')
  assert.ok(mLow3.successProbability >= 0.001 && mHigh1.successProbability <= 0.99)

  // 失败双毁验证
  const rng = createSeededRng(777)
  let okCount = 0
  let destroyedCount = 0
  for (let i = 0; i < 400; i += 1) {
    const out = executePredictableRecombine(dataset, itemA, itemB, [kLow1, kLow3], rng)
    assert.equal(out.ok, true)
    if (out.succeeded) {
      okCount += 1
      assert.equal(out.destroyed, false)
      assert.equal(out.state.prefixes.length, 2)
      assert.equal(out.state.suffixes.length, 0)
    } else {
      destroyedCount += 1
      assert.equal(out.destroyed, true)
      assert.equal(out.state, null)
    }
  }
  assert.ok(okCount > 0 && destroyedCount > 0, `可预测模式应同时触发成功(${okCount})与失败双毁(${destroyedCount})`)

  // 金币/粉尘正整数单调估算
  const feeLow = estimateRecombinatorFee(dataset, makeItem(ring, { itemLevel: 60, prefixes: [makeAffix(highWMod, highWMod.tiers.length - 1)] }), makeItem(ring, { itemLevel: 60, prefixes: [makeAffix(lowWMod1, lowWMod1.tiers.length - 1)] }), { mode: 'unpredictable' })
  const feeHigh = estimateRecombinatorFee(dataset, itemA, itemB, { mode: 'predictable', selectedAffixes: mLow3.selectedEntries })
  assert.ok(Number.isInteger(feeLow.gold) && feeLow.gold > 0)
  assert.ok(Number.isInteger(feeLow.dust) && feeLow.dust > 0)
  assert.ok(feeHigh.dust > feeLow.dust && feeHigh.gold > feeLow.gold)
})

// =========================================================================
// 2. 手动模拟「重铸台」双胚子工作流 + Undo 完整回滚测试
// =========================================================================
test('手动模拟重铸台：存入供体 B、互换、快速构造、双模式执行与失败双毁一键 Undo 恢复', () => {
  const manager = new ManualSessionManager({ dataset })
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const natPrefixes = dataset.modifiers
    .filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    .reduce((acc, m) => {
      if (!acc.some((x) => x.groupId === m.groupId) && m.tiers.some((t) => t.weight > 0)) acc.push(m)
      return acc
    }, [])

  const created = manager.createSession({ baseId: ring.id, itemLevel: 86, rarity: 'rare', seed: 12345, activeTab: 'recombinator' })
  const sid = created.sessionId

  // 给主工作台（胚子 A）加 2 条前缀
  manager.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[0].id, tierId: natPrefixes[0].tiers[0].id })
  const vAfterA = manager.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[1].id, tierId: natPrefixes[1].tiers[0].id })
  assert.equal(vAfterA.state.prefixes.length, 2)

  // 一键存入胚子 B 并重置主工作台继续做新胚子 A
  const vStashed = manager.applyAction(sid, { domain: 'recombinator', actionId: 'recombinator:stash-to-partner', payload: { resetMain: true }, activeTab: 'recombinator' })
  assert.equal(vStashed.state.prefixes.length, 0)
  assert.equal(vStashed.recombinatorPartner.state.prefixes.length, 2)

  // 给新胚子 A 点金并加 2 条前缀
  manager.applyEdit(sid, { type: 'setRarity', rarity: 'rare' })
  manager.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[2].id, tierId: natPrefixes[2].tiers[0].id })
  const vReady = manager.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[3].id, tierId: natPrefixes[3].tiers[0].id })
  assert.equal(vReady.tabCatalog.inputValidation.valid, true)
  assert.equal(vReady.tabCatalog.unpredictable.valid, true)
  assert.ok(vReady.tabCatalog.unpredictable.fee.gold > 0)
  assert.ok(vReady.tabCatalog.unpredictable.fee.dust > 0)

  // 互换 A ↔ B
  const vSwapped = manager.applyAction(sid, { domain: 'recombinator', actionId: 'recombinator:swap', activeTab: 'recombinator' })
  assert.equal(vSwapped.state.prefixes[0].groupId, natPrefixes[0].groupId)
  assert.equal(vSwapped.recombinatorPartner.state.prefixes[0].groupId, natPrefixes[2].groupId)

  // 执行随机模式重铸合成，再 Undo 完整还原双胚子
  const vUnpred = manager.applyAction(sid, { domain: 'recombinator', actionId: 'recombinator:execute-unpredictable', activeTab: 'recombinator' })
  assert.equal(vUnpred.recombinatorPartner, null)
  assert.ok(vUnpred.costTotals.some((c) => c.resourceId === RECOMBINATOR_RESOURCE_IDS.gold && c.amount > 0))
  assert.ok(vUnpred.costTotals.some((c) => c.resourceId === RECOMBINATOR_RESOURCE_IDS.dust && c.amount > 0))

  const vUndoneUnpred = manager.undo(sid, { activeTab: 'recombinator' })
  assert.ok(vUndoneUnpred.recombinatorPartner, 'Undo 必须恢复已消耗的胚子 B')
  assert.equal(vUndoneUnpred.state.prefixes.length, 2)
  assert.equal(vUndoneUnpred.recombinatorPartner.state.prefixes.length, 2)

  // 测试可预测模式预览 + 触发失败双毁 + Undo 100% 恢复双胚子
  const cat = manager.getTabCatalog(sid, 'recombinator')
  const keys3 = [
    cat.tabCatalog.itemA.affixes[0].key,
    cat.tabCatalog.itemA.affixes[1].key,
    cat.tabCatalog.itemB.affixes[0].key
  ]
  const predCat = manager.getTabCatalog(sid, 'recombinator', { selectedKeys: keys3 })
  assert.equal(predCat.tabCatalog.predictable.valid, true)
  assert.ok(predCat.tabCatalog.predictable.successProbability > 0 && predCat.tabCatalog.predictable.successProbability < 0.5)

  // 反复尝试不同 seed 直到触发一次可预测失败双毁，验证 destroyed 阻断与 Undo 恢复
  let triggeredDestroyed = false
  for (let s = 1; s <= 30; s += 1) {
    const m2 = new ManualSessionManager({ dataset })
    const c2 = m2.createSession({ baseId: ring.id, itemLevel: 86, rarity: 'rare', seed: 9000 + s, activeTab: 'recombinator' })
    m2.applyEdit(c2.sessionId, { type: 'addAffix', modifierId: natPrefixes[0].id, tierId: natPrefixes[0].tiers[0].id })
    m2.applyEdit(c2.sessionId, { type: 'addAffix', modifierId: natPrefixes[1].id, tierId: natPrefixes[1].tiers[0].id })
    m2.applyAction(c2.sessionId, {
      domain: 'recombinator',
      actionId: 'recombinator:create-partner',
      payload: { baseId: ring.id, itemLevel: 84, rarity: 'rare', affixes: [{ tierId: natPrefixes[2].tiers[0].id }] },
      activeTab: 'recombinator'
    })
    const tCat = m2.getTabCatalog(c2.sessionId, 'recombinator').tabCatalog
    const selKeys = [tCat.itemA.affixes[0].key, tCat.itemA.affixes[1].key, tCat.itemB.affixes[0].key]
    const vRes = m2.applyAction(c2.sessionId, {
      domain: 'recombinator',
      actionId: 'recombinator:execute-predictable',
      payload: { selectedKeys: selKeys },
      activeTab: 'recombinator'
    })
    if (vRes.recombinatorDestroyed) {
      triggeredDestroyed = true
      // 其他操作应被阻断
      assert.throws(() => m2.applyAction(c2.sessionId, { domain: 'currency', actionId: 'currency:chaos' }), /损毁/)
      // Undo 完整恢复双胚子（含胚子 B 物等 84 与全部词缀）
      const vBack = m2.undo(c2.sessionId, { activeTab: 'recombinator' })
      assert.equal(vBack.recombinatorDestroyed, false)
      assert.equal(vBack.state.prefixes.length, 2)
      assert.equal(vBack.recombinatorPartner.itemLevel, 84)
      assert.equal(vBack.recombinatorPartner.state.prefixes.length, 1)
      // Redo 回到双毁态后再测试 recover-destroyed 一键重新开胚
      m2.redo(c2.sessionId, { activeTab: 'recombinator' })
      const vRec = m2.applyAction(c2.sessionId, { domain: 'recombinator', actionId: 'recombinator:recover-destroyed', activeTab: 'recombinator' })
      assert.equal(vRec.recombinatorDestroyed, false)
      assert.equal(vRec.state.rarity, 'normal')
      break
    }
  }
  assert.equal(triggeredDestroyed, true, '应能触发可预测合成失败双毁并验证完整撤销恢复')
})

// =========================================================================
// 3. 最优路径试算：粉尘/金币默认 0 C + 自定义折算动态重排 + 3 组重铸题型 2000 次 MC 真值一致性
// =========================================================================
test('最优路径试算：无开关门控自动接入双模式、粉尘/金币默认 0 C 及自定义折算动态计入总价', async () => {
  const axe = dataset.bases.find((b) => b.itemClass === 'OneHandAxe' && b.allowedVariants.includes('normal'))
  const axeMods = dataset.modifiers.filter((m) => m.modifierProfileId === axe.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
  const physPct = axeMods.find((m) => m.groupId === 'LocalPhysicalDamagePercent')
  const hybridPhys = axeMods.find((m) => m.groupId === 'LocalIncreasedPhysicalDamagePercentAndAccuracyRating')
  assert.ok(physPct && hybridPhys)

  const targets = [
    buildExplicitTargetEntry(dataset, axe, 86, { modifier: physPct, minTierId: physPct.tiers[0].id }),
    buildExplicitTargetEntry(dataset, axe, 86, { modifier: hybridPhys, minTierId: hybridPhys.tiers[0].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, axe, 86, t, prices))

  // 直接验证 recombinatorPlanner 同时产出随机模式 + 可预测模式候选，且未填白底价时计入保底废底单价
  const recombDefault = generateRecombinatorStageCandidates({
    dataset,
    base: axe,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    targetSpecs: specs,
    priceMap: prices,
    baseCostOverrides: {},
    topN: 4
  })
  assert.ok(recombDefault.some((s) => s.recombinatorMode === 'unpredictable'), '应默认生成不可预测随机重铸方案')
  assert.ok(recombDefault.some((s) => s.recombinatorMode === 'predictable'), '应默认生成可预测定向重铸方案')
  for (const st of recombDefault) {
    assert.ok(st.policy, '严禁出现 policy: null')
    assert.equal(st.recombinatorFee.goldChaos, 0, '默认金币不折入 C 总价')
    assert.equal(st.recombinatorFee.dustChaos, 0, '默认奇术之尘不折入 C 总价')
    assert.ok(st.recombinatorFee.expectedGold > 0 && st.recombinatorFee.expectedDust > 0)
    // 检查白底未填时依然有非零白底保底成本，严禁 0 C 无限白嫖
    const baseEntry = st.totalResources.find((r) => String(r.resourceId).startsWith('base:'))
    assert.ok(baseEntry && baseEntry.fixedUnitChaos > 0 && baseEntry.amount > 2, '白底未手填时必须计入保底白底成本')
  }

  // 自定义每万奇术之尘 30 C、每万金币 10 C 后，总期望 C 精确上升
  const recombWithFee = generateRecombinatorStageCandidates({
    dataset,
    base: axe,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    targetSpecs: specs,
    priceMap: prices,
    baseCostOverrides: { dustPer10kChaos: 30, goldPer10kChaos: 10 },
    topN: 4
  })
  const defUnpred = recombDefault.find((s) => s.recombinatorMode === 'unpredictable')
  const feeUnpred = recombWithFee.find((s) => s.recombinatorMode === 'unpredictable')
  assert.ok(feeUnpred.recombinatorFee.dustChaos > 0 && feeUnpred.recombinatorFee.goldChaos > 0)
  const expectedDelta = (defUnpred.recombinatorFee.expectedDust / 10000) * 30 + (defUnpred.recombinatorFee.expectedGold / 10000) * 10
  assert.ok(
    Math.abs((feeUnpred.expectedChaos - defUnpred.expectedChaos) - expectedDelta) < 2,
    `自定义折算单价应精确计入总 C 成本（实际差 ${(feeUnpred.expectedChaos - defUnpred.expectedChaos).toFixed(2)} vs 理论 ${expectedDelta.toFixed(2)}）`
  )

  // 端到端调用 optimizeFinishedEquipment：无需开关，重铸台直接参与比价且全简体中文无英文裸露
  const optRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: axe.id,
    itemLevel: 86,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: targets
  }, dataset, prices, { includePolicy: true, seed: 2026330 })
  assert.equal(optRes.valid, true)
  assert.ok(optRes.plans.length >= 1)
  for (const plan of optRes.plans) {
    assert.ok(plan.policy, `方案 ${plan.name} 不允许 policy: null`)
    for (const st of plan.stages) {
      const joined = `${st.title} ${st.methodLabel} ${st.actionSummary} ${st.successCondition} ${st.failureFallback}`
      assert.equal(/#[+-]?|[+-]#/.test(joined), false, `禁止残留 # 占位符: ${joined}`)
      assert.equal(/\b(Increased|Local|Maximum|Physical|Damage|Resistance)\b/.test(joined), false, `禁止裸露英文词缀: ${joined}`)
    }
  }
})

test('3 组重铸台优势纯自然多 T1 题型：解析解 vs 2000 次独立蒙特卡洛真值一致性校验（0 非法、100% 达标）', async () => {
  const resultsLog = []

  const verifyCase = (caseId, label, { base, itemLevel, targets, modeFilter = null, finishBench = null }) => {
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, base, itemLevel, t, prices))
    const coreSpecs = finishBench ? specs.filter((s) => s !== finishBench) : specs
    const reqOpenP = finishBench?.affixType === 'prefix' ? 1 : 0
    const reqOpenS = finishBench?.affixType === 'suffix' ? 1 : 0

    const cands = generateRecombinatorStageCandidates({
      dataset,
      base,
      itemLevel,
      variant,
      targetSpecs: coreSpecs,
      reqOpenP,
      reqOpenS,
      priceMap: prices,
      baseCostOverrides: { cleanBaseChaos: 5, dustPer10kChaos: 0, goldPer10kChaos: 0 },
      topN: 4
    })
    assert.ok(cands.length >= 1, `[${caseId}] 应生成重铸台候选方案`)

    const chosen = modeFilter ? cands.find((c) => c.recombinatorMode === modeFilter) : cands[0]
    assert.ok(chosen, `[${caseId}] 未找到模式 ${modeFilter || 'any'} 的候选方案`)

    const policy = finishBench
      ? { ...chosen.policy, finish: { benchSpecs: [finishBench], usesMultimod: false } }
      : chosen.policy

    const leg = validatePolicyLegality(policy, dataset, base, itemLevel, variant)
    assert.equal(leg.legal, true, `[${caseId}] 静态合法性失败: ${leg.violations.join('; ')}`)

    const finishChaos = finishBench?.qualifyingBenchOption?.chaosCost || 0
    const expectedTotalChaos = chosen.expectedChaos + finishChaos

    const mc = simulatePolicyMonteCarlo(policy, {
      dataset,
      base,
      itemLevel,
      variant,
      targetSpecs: specs,
      priceMap: prices,
      baseCostChaos: 0,
      trials: 2000,
      seed: 2026330 + resultsLog.length * 97
    })
    assert.equal(mc.valid, true, `[${caseId}] MC 失败: ${mc.error || JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.illegalCount, 0, `[${caseId}] MC 非法动作数必须为 0: ${JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.successRate, 1, `[${caseId}] MC 达标率必须为 100%`)
    assert.ok(mc.meanGold > 0 && mc.meanDust > 0, `[${caseId}] MC 应真实累计金币与奇术之尘`)

    const tol = Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.16, 12)
    assert.ok(
      Math.abs(expectedTotalChaos - mc.meanChaos) <= tol,
      `[${caseId}] 解析 (${expectedTotalChaos.toFixed(1)}c) 与 2000 次 MC (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 偏差过大（允许 ±${tol.toFixed(1)}c）`
    )

    resultsLog.push(
      `${caseId} [${chosen.recombinatorMode}] | 解析=${expectedTotalChaos.toFixed(1)}c | MC(2000)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 金币=${Math.round(mc.meanGold)} | 粉尘=${Math.round(mc.meanDust)} | ${label}`
    )
  }

  // 题型 1：纯护盾胸甲双 T1 纯自然前缀（T1 护盾% + T1 点护盾）— 不可预测随机大池模式
  {
    const esChest = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('int_armour') && !b.tags.includes('str_armour') && !b.tags.includes('dex_armour') && b.allowedVariants.includes('normal'))
    const mods = dataset.modifiers.filter((m) => m.modifierProfileId === esChest.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    const esPct = mods.find((m) => m.groupId === 'DefencesPercent')
    const esFlat = mods.find((m) => m.groupId === 'BaseLocalDefences')
    verifyCase('REC-01', '纯护盾胸甲 T1 护盾% + T1 点护盾（随机大池）', {
      base: esChest,
      itemLevel: 86,
      targets: [
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esPct, minTierId: esPct.tiers[0].id }),
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esFlat, minTierId: esFlat.tiers[0].id })
      ],
      modeFilter: 'unpredictable'
    })
  }

  // 题型 2：纯护盾胸甲双 T1 纯自然前缀 — 可预测指定模式（含失败双毁重制全流程）
  {
    const esChest = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('int_armour') && !b.tags.includes('str_armour') && !b.tags.includes('dex_armour') && b.allowedVariants.includes('normal'))
    const mods = dataset.modifiers.filter((m) => m.modifierProfileId === esChest.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    const esPct = mods.find((m) => m.groupId === 'DefencesPercent')
    const esFlat = mods.find((m) => m.groupId === 'BaseLocalDefences')
    verifyCase('REC-02', '纯护盾胸甲 T1 护盾% + T1 点护盾（可预测定向）', {
      base: esChest,
      itemLevel: 86,
      targets: [
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esPct, minTierId: esPct.tiers[0].id }),
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esFlat, minTierId: esFlat.tiers[0].id })
      ],
      modeFilter: 'predictable'
    })
  }

  // 题型 3：智慧护盾胸甲 3 高阶纯自然防御前缀（T2+ 护盾% + T2+ 点护盾 + T2+ 复合护盾）— 3.30 大池强合
  {
    const esChest = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('int_armour') && !b.tags.includes('str_armour') && !b.tags.includes('dex_armour') && b.allowedVariants.includes('normal'))
    const mods = dataset.modifiers.filter((m) => m.modifierProfileId === esChest.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
    const esPct = mods.find((m) => m.groupId === 'DefencesPercent')
    const esFlat = mods.find((m) => m.groupId === 'BaseLocalDefences')
    const esHyb = mods.find((m) => m.groupId === 'DefencesPercentAndStunRecovery')
    assert.ok(esChest && esPct && esFlat && esHyb, '应找到纯智慧护盾胸甲与 3 条防御前缀')
    verifyCase('REC-03', '纯护盾胸甲 3x T2+ 防御前缀（随机大池强合）', {
      base: esChest,
      itemLevel: 86,
      targets: [
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esPct, minTierId: esPct.tiers[1].id }),
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esFlat, minTierId: esFlat.tiers[1].id }),
        buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esHyb, minTierId: esHyb.tiers[1].id })
      ],
      modeFilter: 'unpredictable'
    })
  }

  // 题型 4：戒指跨侧双 T1（最大生命 + 火焰抗性）+ 工艺台收尾（可预测纯净成品直出）
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.influences.length === 0)
    const life = rMods.find((m) => m.effectKey === '+# 最大生命')
    const fire = rMods.find((m) => m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const cold = rMods.find((m) => m.tags.includes('cold') && m.tags.includes('resistance') && /冰霜抗性/.test(m.effectKey))
    const t3 = buildExplicitTargetEntry(dataset, ring, 86, { modifier: cold, minTierId: cold.tiers[cold.tiers.length - 1].id })
    const s3 = resolveExplicitTargetSpec(dataset, ring, 86, t3, prices)
    verifyCase('REC-04', '戒指 T1 生命 + T1 火抗 + 工艺冰抗（可预测纯净收尾）', {
      base: ring,
      itemLevel: 86,
      targets: [
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[0].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: fire, minTierId: fire.tiers[0].id }),
        t3
      ],
      modeFilter: 'predictable',
      finishBench: s3.qualifyingBenchOption ? s3 : null
    })
  }

  console.log('\n================ 重铸台解析解 vs 2000 次独立 MC 真值对比 ================')
  for (const line of resultsLog) console.log(line)
  console.log('=========================================================================\n')
})

// =========================================================================
// 4. 红队盲审回归（OOS-2 单势力 200C 防白嫖 + 双毁态 freeEdit/beast 拦截 + OOS-5 古灵混沌加权）
// =========================================================================
test('红队回归 OOS-2（P0）：单势力 200C 塑界底重铸台严禁 5C 白嫖，且 MC 独立计价消除同谋盲区', async () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('influenced'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
  const shaperMod = rMods.find(
    (m) => m.source === 'natural' && m.influences?.includes('shaper') && m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0)
  )
  const lifeMod = rMods.find((m) => m.source === 'natural' && m.influences.length === 0 && m.effectKey === '+# 最大生命')
  assert.ok(ring && shaperMod && lifeMod)

  const shaperTier = shaperMod.tiers.find((t) => t.requiredLevel <= 86 && t.weight > 0)
  const variant = { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  const overrides = { cleanBaseChaos: 5, influencedBaseByInfluence: { shaper: 200 } }

  // 1) 单势力底价解析：有 influencedBaseByInfluence 时必须严格取 200C；未填时必须启用势力底保底价 (>=25C)，绝不取 5C
  const pricedExplicit = resolveRecombinatorBaseUnitChaos(ring, 86, overrides, variant)
  assert.equal(pricedExplicit.unitChaos, 200)
  assert.equal(pricedExplicit.influence, 'shaper')
  const pricedFallback = resolveRecombinatorBaseUnitChaos(ring, 86, { cleanBaseChaos: 5 }, variant)
  assert.ok(pricedFallback.unitChaos >= 25, `单势力未填价保底应 >=25C，实得 ${pricedFallback.unitChaos}C`)

  // 2) 重铸台候选按 200C/件 如实计费并标注「塑界者」底材名（严禁标成「白底」）
  const targets = [
    buildExplicitTargetEntry(dataset, ring, 86, { modifier: shaperMod, minTierId: shaperTier.id }),
    buildExplicitTargetEntry(dataset, ring, 86, { modifier: lifeMod, minTierId: lifeMod.tiers[0].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, ring, 86, t, prices))
  const recombCands = generateRecombinatorStageCandidates({
    dataset,
    base: ring,
    itemLevel: 86,
    variant,
    targetSpecs: specs,
    priceMap: prices,
    baseCostOverrides: overrides,
    topN: 4
  })
  assert.ok(recombCands.length >= 1)
  for (const cand of recombCands) {
    assert.equal(cand.policy.baseChaosPerDonor, 200, '每件塑界供体必须按 200C 计价')
    assert.ok(cand.expectedChaos > 600, `200C 塑界底多胚子重铸期望 (${cand.expectedChaos.toFixed(1)}c) 绝不可能仅 ~60C`)
    const baseRes = cand.totalResources.find((r) => String(r.resourceId).includes(':shaper:recomb-donor'))
    assert.ok(baseRes && /塑界者/.test(baseRes.resourceName) && !/白底/.test(baseRes.resourceName), `资源名应如实标注塑界者底材: ${baseRes?.resourceName}`)
  }

  // 3) 全局优化器锁定塑界底（200C）时，重铸台绝不得虚假击败单件底材直洗路线！
  const optRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant,
    explicitTargets: targets,
    baseCostOverrides: overrides
  }, dataset, prices, { includePolicy: true, seed: 2026331 })
  assert.equal(optRes.valid, true)
  const topPlan = optRes.plans[0]
  assert.ok(!/重铸台/.test(topPlan.name), `200C 高价塑界底时重铸台不应虚假排第 1，当前第 1: ${topPlan.name} (${topPlan.expectedChaos.toFixed(1)}c)`)

  // 4) MC 独立计价防同谋验证：即使人为篡改 policy.baseChaosPerDonor = 5，传入 baseCostOverrides 的 MC 仍按 200C/件 独立扣费！
  const predCand = recombCands.find((c) => c.recombinatorMode === 'predictable') || recombCands[0]
  const tamperedPolicy = { ...predCand.policy, baseChaosPerDonor: 5 }
  const mc = simulatePolicyMonteCarlo(tamperedPolicy, {
    dataset,
    base: ring,
    itemLevel: 86,
    variant,
    targetSpecs: specs,
    priceMap: prices,
    baseCostChaos: 0,
    baseCostOverrides: overrides,
    trials: 300,
    seed: 2026332
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  assert.ok(
    Math.abs(predCand.expectedChaos - mc.meanChaos) <= Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.15),
    `MC 独立计价 (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 应与真实 200C 解析 (${predCand.expectedChaos.toFixed(1)}c) 吻合而非同谋 5C`
  )
})

test('红队回归 P1-1：手动模拟可预测失败双毁后彻底拦截 freeEdit 与 beastcraft 并清理势力/拓印，Undo 完整还原', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('influenced'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural')
  const natPrefixes = rMods
    .filter((m) => m.affixType === 'prefix' && m.influences.length === 0 && m.tiers.some((t) => t.weight > 0))
    .reduce((acc, m) => {
      if (!acc.some((x) => x.groupId === m.groupId)) acc.push(m)
      return acc
    }, [])
  assert.ok(ring && natPrefixes.length >= 3)

  let verified = false
  for (let s = 1; s <= 40; s += 1) {
    const mgr = new ManualSessionManager({ dataset })
    const created = mgr.createSession({
      baseId: ring.id,
      itemLevel: 86,
      rarity: 'rare',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      seed: 12000 + s,
      activeTab: 'recombinator'
    })
    const sid = created.sessionId
    mgr.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[0].id, tierId: natPrefixes[0].tiers[0].id })
    mgr.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[1].id, tierId: natPrefixes[1].tiers[0].id })
    mgr.applyAction(sid, {
      domain: 'recombinator',
      actionId: 'recombinator:create-partner',
      payload: { baseId: ring.id, itemLevel: 86, rarity: 'rare', affixes: [{ tierId: natPrefixes[2].tiers[0].id }] },
      activeTab: 'recombinator'
    })
    const cat = mgr.getTabCatalog(sid, 'recombinator').tabCatalog
    const selKeys = [cat.itemA.affixes[0].key, cat.itemA.affixes[1].key, cat.itemB.affixes[0].key]
    const vRes = mgr.applyAction(sid, {
      domain: 'recombinator',
      actionId: 'recombinator:execute-predictable',
      payload: { selectedKeys: selKeys },
      activeTab: 'recombinator'
    })
    if (!vRes.recombinatorDestroyed) continue

    verified = true
    // 1) 双毁时残留势力与拓印必须同步清空
    assert.deepEqual(vRes.state.influences, [], '双毁后残留势力必须清空')
    assert.equal(vRes.variant.kind, 'normal', '双毁后变体应重置为 normal')
    assert.equal(vRes.imprint, null, '双毁后拓印应清空')

    // 2) freeEdit 全部操作必须被拦截
    assert.throws(() => mgr.applyEdit(sid, { type: 'setRarity', rarity: 'rare' }), /损毁/)
    assert.throws(() => mgr.applyEdit(sid, { type: 'addAffix', modifierId: natPrefixes[0].id, tierId: natPrefixes[0].tiers[0].id }), /损毁/)
    assert.throws(() => mgr.applyEdit(sid, { type: 'setItemLevel', itemLevel: 85 }), /损毁/)

    // 3) beastcraft 全部配方均不可用且执行报错
    const beastCat = mgr.getTabCatalog(sid, 'beast').tabCatalog
    assert.equal(beastCat.executableCount, 0, '双毁后野兽工艺可执行数必须为 0')
    assert.throws(() => mgr.applyAction(sid, { domain: 'beast', actionId: 'beast:add-shaper-mod' }), /损毁/)

    // 4) Undo 完整还原塑界者势力、词缀与胚子 B
    const vUndo = mgr.undo(sid, { activeTab: 'recombinator' })
    assert.equal(vUndo.recombinatorDestroyed, false)
    assert.deepEqual(vUndo.state.influences, ['shaper'], 'Undo 必须完整恢复塑界者势力')
    assert.equal(vUndo.state.prefixes.length, 2)
    assert.equal(vUndo.recombinatorPartner.state.prefixes.length, 1)
    break
  }
  assert.equal(verified, true, '应触发塑界戒指可预测双毁并验证 freeEdit/beastcraft 拦截与 Undo 恢复')
})

test('红队回归 OOS-5（P1-2）：随机重铸大池 → 古灵混沌石按 hitSlotDist 第一侧槽位加权，1000 次 MC 收敛到 95% CI 内', async () => {
  const esChest = dataset.bases.find(
    (b) => b.itemClass === 'BodyArmour' && b.tags.includes('int_armour') && !b.tags.includes('str_armour') && !b.tags.includes('dex_armour') && b.allowedVariants.includes('normal')
  )
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === esChest.modifierProfileId && m.source === 'natural' && m.influences.length === 0)
  const esPct = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent')
  const esFlat = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences')
  const intMod = mods.find((m) => m.affixType === 'suffix' && /智慧/.test(m.effectKey))
  const fireRes = mods.find((m) => m.affixType === 'suffix' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
  assert.ok(esChest && esPct && esFlat && intMod && fireRes)

  const targets = [
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esPct, minTierId: esPct.tiers[0].id }),
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: esFlat, minTierId: esFlat.tiers[0].id }),
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: intMod, minTierId: intMod.tiers[0].id }),
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: fireRes, minTierId: fireRes.tiers[fireRes.tiers.length - 1].id })
  ]
  const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, esChest, 86, t, prices))

  const optRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: esChest.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant,
    explicitTargets: targets,
    baseCostOverrides: { cleanBaseChaos: 5 }
  }, dataset, prices, { includePolicy: true, seed: 2026335 })
  assert.equal(optRes.valid, true)

  const unpredEldPlan = optRes.plans.find(
    (p) => p.policy?.kind === 'two-side-staged'
      && p.policy?.stage1Policy?.kind === 'recombine-unpredictable'
      && (p.policy?.stage2?.mode === 'eldritch-chaos' || p.policy?.stage2?.mode === 'eldritch-mdp')
  )
  assert.ok(unpredEldPlan, '候选方案中应包含「随机重铸大池 → 古灵第二侧」两阶段路线')

  const mc = simulatePolicyMonteCarlo(unpredEldPlan.policy, {
    dataset,
    base: esChest,
    itemLevel: 86,
    variant,
    targetSpecs: specs,
    priceMap: prices,
    baseCostChaos: 0,
    baseCostOverrides: { cleanBaseChaos: 5 },
    trials: 1000,
    seed: 2026336
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)

  const relErr = Math.abs(unpredEldPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  const ciHalf = 2.5 * mc.stdErrChaos
  console.log(
    `[OOS-5 随机大池→古灵混沌] 解析=${unpredEldPlan.expectedChaos.toFixed(1)}c | MC(1000)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${((unpredEldPlan.expectedChaos - mc.meanChaos) / mc.meanChaos * 100).toFixed(1)}%`
  )
  assert.ok(
    Math.abs(unpredEldPlan.expectedChaos - mc.meanChaos) <= Math.max(ciHalf, mc.meanChaos * 0.08),
    `OOS-5 随机大池→古灵混沌解析 (${unpredEldPlan.expectedChaos.toFixed(1)}c) 应与 1000 次 MC (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 高度收敛（relErr=${(relErr * 100).toFixed(1)}%）`
  )
})
