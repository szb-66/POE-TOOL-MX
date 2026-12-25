import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { createSeededRandom } from '../electron/modules/crafting/optimizer.js'
import { rolledAffix } from '../electron/modules/crafting/actionProviders.js'
import { qualifyingCraftedOptions } from '../electron/modules/crafting/craftState.js'
import { craftedOptionMatchesBase, modifierMatchesBase } from '../electron/modules/crafting/variantRules.js'
import {
  resolveDominancePreElevation,
  resolveDominanceUpgradeTarget
} from '../electron/modules/crafting/influenceRules.js'
import { isSyndicateMemberVeiledEntry } from '../electron/modules/crafting/veiledRules.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { executeManualBeastcraft, listManualBeastcrafts } from '../electron/modules/crafting/manual/beastcraft.js'
import { executeManualInfluenceCraft } from '../electron/modules/crafting/manual/influence.js'
import { listManualFossils } from '../electron/modules/crafting/manual/fossil.js'
import { listManualVeiledCrafts } from '../electron/modules/crafting/manual/veiled.js'
import { UNPREDICTABLE_COUNT_TABLE, executeUnpredictableRecombine } from '../electron/modules/crafting/recombinatorEngine.js'
import {
  listCandidateBlockingBenchCrafts,
  resolveExplicitTargetSpec,
  solveEldritchImplicits
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  computeExactVeiledChaosMetrics,
  solveEldritchSecondSideMDP,
  solveLockedRerollWithFullBrickMarkov
} from '../electron/modules/crafting/planner/exactRollMath.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const rawDataset = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(rawDataset)

function buildPrices() {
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
    'resonator:primitive': 1.5,
    'resonator:potent': 3,
    'resonator:powerful': 8,
    'resonator:prime': 35
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const t of mod.tiers) {
        if (t.sourceItem?.id) {
          const lv = t.sourceItem.tier
          map[`essence:${t.sourceItem.id}`] = lv >= 8 ? 35 : lv === 7 ? 8 : lv === 6 ? 2.5 : 1
        }
      }
    }
  }
  for (const c of dataset.crafts) {
    if (c.provider === 'fossil') {
      for (const cost of c.cost) {
        if (cost.resourceId.startsWith('fossil:') && !(cost.resourceId in map)) {
          map[cost.resourceId] = cost.resourceId === 'fossil:faceted' ? 140 : 4
        }
      }
    }
  }
  return map
}

const prices = buildPrices()
const mkAffix = (mod, tierIdx = 0) => rolledAffix(mod, mod.tiers[tierIdx], () => 0.5)

test('P0-1: 重铸台随机模式 3 词池概率表对齐 3.30 实测（0词 0% / 1词 51.3% / 2词 42.7% / 3词 6.0%）', () => {
  assert.deepEqual(UNPREDICTABLE_COUNT_TABLE[3], [[3, 0.06], [2, 0.427], [1, 0.513], [0, 0.0]])
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const pMods = []
  for (const m of dataset.modifiers) {
    if (m.modifierProfileId !== ring.modifierProfileId || m.source !== 'natural' || m.affixType !== 'prefix' || m.influences.length) continue
    if (!pMods.some((x) => x.groupId === m.groupId)) pMods.push(m)
    if (pMods.length >= 3) break
  }
  const itemA = { baseId: ring.id, base: ring, itemLevel: 86, variant: { kind: 'normal', influences: [] }, state: { rarity: 'rare', prefixes: [mkAffix(pMods[0]), mkAffix(pMods[1])], suffixes: [], influences: [], meta: {} } }
  const itemB = { baseId: ring.id, base: ring, itemLevel: 86, variant: { kind: 'normal', influences: [] }, state: { rarity: 'magic', prefixes: [mkAffix(pMods[2])], suffixes: [], influences: [], meta: {} } }
  const rng = createSeededRandom(20263301)
  const counts = { 0: 0, 1: 0, 2: 0, 3: 0 }
  const N = 8000
  for (let i = 0; i < N; i += 1) {
    const out = executeUnpredictableRecombine(dataset, itemA, itemB, rng)
    counts[out.state.prefixes.length] += 1
  }
  assert.equal(counts[0], 0, '3 词池保留 0 词必须严格为 0%')
  assert.ok(Math.abs(counts[1] / N - 0.513) < 0.02, `1 词率应逼近 51.3%，实得 ${(counts[1] / N * 100).toFixed(2)}%`)
  assert.ok(Math.abs(counts[2] / N - 0.427) < 0.02, `2 词率应逼近 42.7%，实得 ${(counts[2] / N * 100).toFixed(2)}%`)
  assert.ok(Math.abs(counts[3] / N - 0.06) < 0.01, `3 词率应逼近 6.0%，实得 ${(counts[3] / N * 100).toFixed(2)}%`)
})

test('P0-2: 双侧古灵隐式严格拦截不可达的 T6+T5 与 T6+T6，合法 T5+T5 与 T6+T4 正常求解', () => {
  const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour'))
  const exFam = dataset.eldritchImplicitFamilies.find((f) => f.source === 'exarch' && f.itemClasses.includes('BodyArmour') && f.tiers.some((t) => t.tier === 6))
  const eaFam = dataset.eldritchImplicitFamilies.find((f) => f.source === 'eater' && f.itemClasses.includes('BodyArmour') && f.tiers.some((t) => t.tier === 6))

  const r65 = solveEldritchImplicits(dataset, body, 86, {
    exarch: { enabled: true, familyId: exFam.id, minTier: 6 },
    eater: { enabled: true, familyId: eaFam.id, minTier: 5 }
  }, prices)
  assert.equal(r65.valid, false, 'T6 + T5 违反 a + b <= 10 不变量，必须拒绝')
  assert.match(r65.error || '', /≤ 10|T6 \+ T5/)

  const r56 = solveEldritchImplicits(dataset, body, 86, {
    exarch: { enabled: true, familyId: exFam.id, minTier: 5 },
    eater: { enabled: true, familyId: eaFam.id, minTier: 6 }
  }, prices)
  assert.equal(r56.valid, false, 'T5 + T6 同样违反 a + b <= 10 不变量，必须拒绝')

  const r55 = solveEldritchImplicits(dataset, body, 86, {
    exarch: { enabled: true, familyId: exFam.id, minTier: 5 },
    eater: { enabled: true, familyId: eaFam.id, minTier: 5 }
  }, prices)
  assert.equal(r55.valid, true, 'T5 + T5 合法可达，必须成功求解')

  const r64 = solveEldritchImplicits(dataset, body, 86, {
    exarch: { enabled: true, familyId: exFam.id, minTier: 6 },
    eater: { enabled: true, familyId: eaFam.id, minTier: 4 }
  }, prices)
  assert.equal(r64.valid, true, 'T6 + T4 合法可达，必须成功求解')
})

test('P0-3: 古灵支配切换严格追踪 { exarch, eater } 阶级（禁止 T1 无限互切，二次切侧必须消耗 T2 高级通货）', () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour'))
  const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
  const bLife = bMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
  const bVeilMs = bMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度/.test(m.effectKey))
  const sLife = resolveExplicitTargetSpec(dataset, boots, 86, { goalId: bLife.goalId, modifierId: bLife.id, minTierId: bLife.tiers[0].id, affixType: 'prefix' }, prices)
  const sVeil = resolveExplicitTargetSpec(dataset, boots, 86, { goalId: bVeilMs.goalId, modifierId: bVeilMs.id, minTierId: bVeilMs.tiers[0].id, affixType: 'prefix' }, prices)

  // 构造强制触发双侧交替古灵无效石的策略（目标侧救援 + 对侧满槽清理）
  const dualFlipPolicy = {
    kind: 'same-side-veiled',
    targetSide: 'prefix',
    natTargets: [sLife],
    veiledTarget: sVeil,
    prepPolicy: { kind: 'alt-aug-regal', targetSpecs: [sLife], useAug: true, requireRegal: true, reqOpenP: 2, reqOpenS: 1, isolateCleanRare: true },
    lockKind: 'bench-lock',
    lockMetaId: 'lock-1-prefix',
    blockCraft: null,
    reqOpenTargetAfter: 0,
    reqOpenOppAfter: 0,
    useEldritchOppUnbrick: true,
    useEldritchTargetRescue: true
  }

  const mc = simulatePolicyMonteCarlo(dualFlipPolicy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    targetSpecs: [sLife, sVeil],
    priceMap: prices,
    trials: 200,
    seed: 20263303
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  const usedGreater = (mc.avgResources['currency:greater-eldritch-ember'] || 0) + (mc.avgResources['currency:greater-eldritch-ichor'] || 0)
  assert.ok(usedGreater > 0, `双侧切古灵支配时必须消耗 T2 高级余烬/溶液压过 T1 平阶，实得 usedGreater=${usedGreater}`)

  // 若故意移除 T2 高级古灵通货价格，MC 切侧必须报缺价而非静默用 T1 顶替
  const noT2Prices = { ...prices }
  delete noT2Prices['currency:greater-eldritch-ember']
  delete noT2Prices['currency:greater-eldritch-ichor']
  const mcNoT2 = simulatePolicyMonteCarlo(dualFlipPolicy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    targetSpecs: [sLife, sVeil],
    priceMap: noT2Prices,
    trials: 80,
    seed: 20263304
  })
  assert.ok(mcNoT2.illegalCount > 0, '缺失 T2 高级古灵通货价格时双侧交替切支配不可静默用 T1 顶替')
})

test('P0-4: 野兽工艺添加势力词严格校验稀有度/槽位上限且从全词池抽词；拓印恢复严禁用于腐化/镜像物品', () => {
  const shaperBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('influenced'))
  const natMods = dataset.modifiers.filter((m) => m.modifierProfileId === shaperBody.modifierProfileId && m.source === 'natural' && m.influences.length === 0)
  const natP = []
  const natS = []
  for (const m of natMods) {
    if (m.affixType === 'prefix' && !natP.some((x) => x.groupId === m.groupId)) natP.push(m)
    if (m.affixType === 'suffix' && !natS.some((x) => x.groupId === m.groupId)) natS.push(m)
  }

  // 1) 满 3P+3S 稀有装严禁添加第 7 条词缀
  const fullSess = createManualSession(dataset, {
    baseId: shaperBody.id, itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  })
  fullSess.state.rarity = 'rare'
  fullSess.state.prefixes = natP.slice(0, 3).map((m) => mkAffix(m))
  fullSess.state.suffixes = natS.slice(0, 3).map((m) => mkAffix(m))
  const fullList = listManualBeastcrafts(dataset, fullSess)
  const addShaperFull = fullList.items.find((i) => i.id === 'add-shaper-mod')
  assert.equal(addShaperFull.canApply, false, '满 6 词稀有装严禁使用 add-shaper-mod')
  assert.match(addShaperFull.unavailableReason, /已满/)

  // 2) 非稀有（普通/魔法）装备严禁使用 add-shaper-mod
  const magicSess = createManualSession(dataset, {
    baseId: shaperBody.id, itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  })
  magicSess.state.rarity = 'magic'
  magicSess.state.prefixes = [mkAffix(natP[0])]
  const magicAdd = listManualBeastcrafts(dataset, magicSess).items.find((i) => i.id === 'add-shaper-mod')
  assert.equal(magicAdd.canApply, false, '魔法装严禁使用 add-shaper-mod')

  // 3) 合法 2 词稀有塑界装多次执行应从常规+势力全词池抽取（绝非 100% 必出势力词缀）
  const rareSess = createManualSession(dataset, {
    baseId: shaperBody.id, itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  })
  rareSess.state.rarity = 'rare'
  rareSess.state.prefixes = [mkAffix(natP[0])]
  rareSess.state.suffixes = [mkAffix(natS[0])]
  let nonInfluenceAdded = 0
  for (let i = 0; i < 60; i += 1) {
    const copy = structuredClone(rareSess)
    copy.rngState = 100 + i
    const res = executeManualBeastcraft(dataset, copy, 'add-shaper-mod')
    const added = res.event.addedModifier
    const total = res.session.state.prefixes.length + res.session.state.suffixes.length
    assert.equal(total, 3)
    if (!added.source || added.source === 'natural') nonInfluenceAdded += 1
  }
  assert.ok(nonInfluenceAdded > 0, 'PoE 1 Add a Mod to a Shaper Item 等同普通崇高，应能抽到普通自然词缀而非 100% 必出势力词')

  // 4) 拓印恢复严禁用于已腐化或镜像物品
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const rP = dataset.modifiers.find((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix')
  const impSess = createManualSession(dataset, { baseId: ring.id, itemLevel: 86 })
  impSess.state.rarity = 'magic'
  impSess.state.prefixes = [mkAffix(rP)]
  const impReady = executeManualBeastcraft(dataset, impSess, 'create-imprint').session

  const corruptedCopy = structuredClone(impReady)
  corruptedCopy.state.corrupted = true
  const corruptRestore = listManualBeastcrafts(dataset, corruptedCopy).items.find((i) => i.id === 'restore-imprint')
  assert.equal(corruptRestore.canApply, false, '已腐化物品严禁恢复拓印')
  assert.throws(() => executeManualBeastcraft(dataset, corruptedCopy, 'restore-imprint'), /腐化/)

  const mirroredCopy = structuredClone(impReady)
  mirroredCopy.state.mirrored = true
  const mirrorRestore = listManualBeastcrafts(dataset, mirroredCopy).items.find((i) => i.id === 'restore-imprint')
  assert.equal(mirrorRestore.canApply, false, '镜像物品严禁恢复拓印')
})

test('P1-1: 统御宝珠手动模拟传入 rng，3.30 部分锁词保护生效（前缀被移率收敛至 33.3% 而非 100%）', () => {
  const shaperBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('influenced'))
  const shNatP = dataset.modifiers.find((m) => m.modifierProfileId === shaperBody.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0)
  const shInfMods = dataset.modifiers.filter((m) => m.modifierProfileId === shaperBody.modifierProfileId && m.influences?.includes('shaper') && m.tiers.length >= 2)
  const shInfP = shInfMods.filter((m) => m.affixType === 'prefix')
  const shInfS = shInfMods.filter((m) => m.affixType === 'suffix')

  const domSess = createManualSession(dataset, {
    baseId: shaperBody.id, itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  })
  domSess.state.rarity = 'rare'
  domSess.state.prefixes = [mkAffix(shInfP[0], 1), mkAffix(shInfP[1], 1), mkAffix(shNatP, 0)]
  domSess.state.suffixes = [
    mkAffix(shInfS[0], 1),
    {
      goalId: 'bench-meta:lock-2-prefixes', modifierId: 'bench-meta:lock-2-prefixes',
      optionId: 'bench:lock-2-prefixes', tierId: 'bench:lock-2-prefixes', tierName: '工艺',
      groupId: 'MetaLockPrefixes', affixType: 'suffix', name: '2 个前缀不能改变',
      text: '2 个前缀不能改变', rolledText: '2 个前缀不能改变',
      source: 'crafted', metaCraft: true, fractured: false, tags: [], valueRanges: [], rolledValues: []
    }
  ]
  domSess.state.meta = { prefixesLocked: false, suffixesLocked: false, lockedPrefixCount: 2, lockedSuffixCount: 0 }

  let remPrefix = 0
  let remSuffix = 0
  const N = 1200
  for (let i = 0; i < N; i += 1) {
    const sCopy = structuredClone(domSess)
    sCopy.rngState = 500 + i
    const out = executeManualInfluenceCraft(dataset, sCopy, 'influence:orb-of-dominance')
    if (out.event.removedModifier?.affixType === 'prefix') remPrefix += 1
    else if (out.event.removedModifier?.affixType === 'suffix') remSuffix += 1
  }
  assert.ok(remSuffix > 0, '部分锁保护生效时，1/3 概率双塑界前缀全锁，必须移除后缀塑界词')
  const pRate = remPrefix / N
  assert.ok(pRate < 0.85, `部分锁保护生效后前缀被移率应显著低于未保护态，实得 ${(pRate * 100).toFixed(1)}%`)
})

test('P1-2: 统御宝珠升尊崇 T0 精确建模（含锁侧花园补第 2 势力词）并通过独立 MC 验真', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('influenced'))
  const elevMod = dataset.modifiers.find(
    (m) => m.modifierProfileId === boots.modifierProfileId
      && m.influences?.length === 1
      && m.tiers.some((t) => t.tier === 1 && Number(t.weight) === 0)
      && m.tiers.some((t) => t.tier === 2 && Number(t.weight) > 0)
  )
  assert.ok(elevMod, '鞋子应存在可通过统御宝珠从 T2 升阶到尊崇 T0 的势力词缀')
  const t0 = elevMod.tiers.find((t) => t.tier === 1 && Number(t.weight) === 0)
  const target = { goalId: elevMod.goalId, modifierId: elevMod.id, minTierId: t0.id, affixType: elevMod.affixType }
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'auto',
    explicitTargets: [target]
  }, dataset, prices, { includePolicy: true })

  assert.equal(res.valid, true)
  const domPlan = res.plans.find((p) => p.policy?.kind === 'dominance-elevation')
  assert.ok(domPlan, '尊崇 T0 目标应输出带可执行 dominance-elevation policy 的方案')
  const leg = validatePolicyLegality(domPlan.policy, dataset, boots, 86, domPlan.startingVariant)
  assert.equal(leg.legal, true, `合法性检查失败: ${leg.violations.join('; ')}`)

  const spec = resolveExplicitTargetSpec(dataset, boots, 86, target, prices)
  const mc = simulatePolicyMonteCarlo(domPlan.policy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: domPlan.startingVariant,
    targetSpecs: [spec],
    priceMap: prices,
    trials: 60,
    seed: 20263312
  })
  assert.equal(mc.illegalCount, 0, `尊崇 T0 MC 不得出现非法动作: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1)
})

test('P1-3: 确定性添加 B1（无法骰出攻击/法术 + 崇高石）严格遵守 reqOpenP/reqOpenS 预留空位并通过 MC 验真', async () => {
  const bow = dataset.bases.find((b) => b.itemClass === 'Bow' && b.allowedVariants.includes('normal'))
  const bowMods = dataset.modifiers.filter((m) => m.modifierProfileId === bow.modifierProfileId)
  const plus1 = bowMods.find((m) => m.source === 'natural' && /此物品上装备的技能石等级/.test(m.effectKey))
  const plus2 = bowMods.find((m) => m.source === 'natural' && /此物品上装备的弓技能石等级/.test(m.effectKey))
  const dotMulti = bowMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && /持续伤害加成/.test(m.effectKey))
  const prefixCraft = dataset.modifiers.find((m) => m.affixType === 'prefix' && m.craftedOptions?.some((o) => craftedOptionMatchesBase(o, bow) && /持续伤害/.test(o.text)))
  assert.ok(plus1 && plus2 && dotMulti && prefixCraft)
  const craftOpt = prefixCraft.craftedOptions.find((o) => craftedOptionMatchesBase(o, bow) && /持续伤害/.test(o.text))

  // 目标：+1 宝石(前) + T2 持续伤害加成(后) + 工艺混沌持续伤害加成(前, 要求留 1 空前!)
  const targets = [
    { goalId: plus1.goalId, modifierId: plus1.id, minTierId: plus1.tiers[0].id, affixType: 'prefix' },
    { goalId: dotMulti.goalId, modifierId: dotMulti.id, minTierId: dotMulti.tiers[1].id, affixType: 'suffix' },
    { goalId: prefixCraft.goalId, modifierId: prefixCraft.id, minTierId: craftOpt.id, affixType: 'prefix', source: 'crafted', isCraftedOnSource: true }
  ]
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: bow.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: targets
  }, dataset, prices, { includePolicy: true })

  assert.equal(res.valid, true)
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, bow, 84, t, prices))
  for (const plan of res.plans.filter((p) => p.policy?.kind === 'deterministic-add')) {
    assert.equal(plan.policy.reqOpenP, 1, '带前缀工艺收尾的 B1 策略必须透传 reqOpenP = 1')
    const mc = simulatePolicyMonteCarlo(plan.policy, {
      dataset,
      base: bow,
      itemLevel: 84,
      variant: plan.startingVariant,
      targetSpecs: specs,
      priceMap: prices,
      trials: 80,
      seed: 20263313
    })
    assert.equal(mc.illegalCount, 0, `B1 策略 MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.successRate, 1)
  }
})

test('P1-4: 工艺台附魔在 craftState 与优化器中均不受低 itemLevel 限制（对齐 PoE 1 规则）', () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const highReqBenchMod = dataset.modifiers.find(
    (m) => m.modifierProfileId === ring.modifierProfileId && (m.craftedOptions || []).some((o) => Number(o.requiredLevel) > 50)
  )
  assert.ok(highReqBenchMod)
  const highOpt = highReqBenchMod.craftedOptions.find((o) => Number(o.requiredLevel) > 50)

  const qualLowIlvl = qualifyingCraftedOptions(highReqBenchMod, highOpt, ring, 10)
  assert.ok(qualLowIlvl.length > 0, 'craftState.qualifyingCraftedOptions 不可因 itemLevel=10 过滤工艺台选项')

  const specLow = resolveExplicitTargetSpec(dataset, ring, 10, {
    goalId: highReqBenchMod.goalId,
    modifierId: highReqBenchMod.id,
    minTierId: highOpt.id,
    affixType: highReqBenchMod.affixType,
    source: 'crafted'
  }, prices)
  assert.ok(specLow?.qualifyingBenchOption, 'stageEvaluators.resolveExplicitTargetSpec 在低 itemLevel=10 下必须保留合法工艺台选项')

  const blocksLow = listCandidateBlockingBenchCrafts(dataset, ring, 10, new Set(), prices)
  const blocksHigh = listCandidateBlockingBenchCrafts(dataset, ring, 86, new Set(), prices)
  assert.equal(blocksLow.length, blocksHigh.length, '工艺挡词候选列表不应受 itemLevel 截断')
})

test('P1-5: 加密崇高石放行普通工艺台词缀（Einhar/Helena），仅拦截辛迪加隐匿工艺版本（JunMaster）', () => {
  const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour'))
  const dexMod = dataset.modifiers.find((m) => m.modifierProfileId === body.modifierProfileId && m.groupId === 'Dexterity' && m.craftedOptions?.some((o) => /Einhar/.test(o.hover || '')))
  const junMod = dataset.modifiers.find((m) => m.modifierProfileId === body.modifierProfileId && m.craftedOptions?.some((o) => /JunMaster/.test(o.hover || '')))
  const lifeNat = dataset.modifiers.find((m) => m.modifierProfileId === body.modifierProfileId && m.source === 'natural' && m.effectKey === '+# 最大生命')
  assert.ok(dexMod && junMod && lifeNat)
  const normalOpt = dexMod.craftedOptions.find((o) => /Einhar/.test(o.hover || ''))
  const junOpt = junMod.craftedOptions.find((o) => /JunMaster/.test(o.hover || ''))

  // 附魔普通工艺台 +敏捷（虽然与隐匿词共享 Dexterity groupId，但来自 EinharMaster）-> 必须允许使用加密崇高石！
  const sessNormalCraft = createManualSession(dataset, { baseId: body.id, itemLevel: 86 })
  sessNormalCraft.state.rarity = 'rare'
  sessNormalCraft.state.prefixes = [mkAffix(lifeNat)]
  sessNormalCraft.state.suffixes = [{
    goalId: dexMod.goalId, modifierId: dexMod.id, optionId: normalOpt.optionId, tierId: normalOpt.id,
    groupId: dexMod.groupId, affixType: 'suffix', name: dexMod.name, tierName: normalOpt.name,
    text: normalOpt.text, rolledText: normalOpt.text, source: 'crafted', metaCraft: false, fractured: false,
    tags: [], valueRanges: normalOpt.values, rolledValues: normalOpt.values.map((v) => v.min)
  }]
  const vListNormal = listManualVeiledCrafts(dataset, sessNormalCraft)
  const veNormal = vListNormal.items.find((i) => i.id === 'veiled:exalted')
  assert.equal(veNormal.canApply, true, `普通工艺台词缀(${normalOpt.text})不应误阻断加密崇高石，原因: ${veNormal.unavailableReason}`)

  // 附魔辛迪加隐匿解锁的工艺版本（JunMaster）-> 必须拦截加密崇高石！
  const sessJunCraft = createManualSession(dataset, { baseId: body.id, itemLevel: 86 })
  sessJunCraft.state.rarity = 'rare'
  sessJunCraft.state.prefixes = [mkAffix(lifeNat)]
  sessJunCraft.state[junMod.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push({
    goalId: junMod.goalId, modifierId: junMod.id, optionId: junOpt.optionId, tierId: junOpt.id,
    groupId: junMod.groupId, affixType: junMod.affixType, name: junMod.name, tierName: junOpt.name,
    text: junOpt.text, rolledText: junOpt.text, source: 'crafted', metaCraft: false, fractured: false,
    tags: [], valueRanges: junOpt.values, rolledValues: junOpt.values.map((v) => v.min)
  })
  const vListJun = listManualVeiledCrafts(dataset, sessJunCraft)
  const veJun = vListJun.items.find((i) => i.id === 'veiled:exalted')
  assert.equal(veJun.canApply, false, `辛迪加隐匿工艺版本(${junOpt.text})必须阻断加密崇高石`)
})

test('P1-6: 手动模拟器允许对普通珠宝与深渊珠宝使用化石与共振器', () => {
  for (const itemClass of ['Jewel', 'AbyssJewel']) {
    const jewel = dataset.bases.find((b) => b.itemClass === itemClass)
    assert.ok(jewel, `应存在 ${itemClass} 底材`)
    const sess = createManualSession(dataset, { baseId: jewel.id, itemLevel: 84 })
    sess.state.rarity = 'rare'
    const fList = listManualFossils(dataset, sess)
    const dense = fList.items.find((i) => i.id === 'dense') || fList.items.find((i) => i.id === 'pristine')
    assert.equal(dense.canApply, true, `${itemClass} 应允许使用化石共振器，实得拦截原因: ${dense.unavailableReason}`)
  }
})

test('P1-7: exactRollMath 双满剥离精确期望（1.9167）、古灵 MDP 匹配池分母与加密混沌 pMissFull 口径', () => {
  // 1) 双满剥离 (T=2, J1=1, S=3): 精确值 = 1 + (1/6)*1 + (3/6)*(1 + 2/4) = 23/12 = 1.916667
  const mkBoth = solveLockedRerollWithFullBrickMarkov({
    stage1Chaos: 100, attemptChaos: 50, pHitClean: 0.25,
    pMissFull: 0.5, pMissFullFirst: 0.5, pMissBothFull: 0.5,
    firstFullJunkCount: 1, annulCostChaos: 8, nonFracFirstCount: 2, nonFracFirstJunkCount: 0, nonFracSecondFullCount: 3
  })
  const perEvent = mkBoth.expectedUnbrickAnnuls / (mkBoth.expectedAttempts * 0.5)
  assert.ok(Math.abs(perEvent - (23 / 12)) < 1e-9, `双满剥离期望次数应精确等于 23/12 (1.9167)，实得 ${perEvent}`)

  // 2) 古灵 MDP 2 词匹配池求解稳定有效
  const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour'))
  const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === body.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix')
  const pLife = bMods.find((m) => m.effectKey === '+# 最大生命')
  const pEva = bMods.find((m) => /闪避值提高/.test(m.effectKey) && !/晕眩/.test(m.effectKey))
  const sLife = resolveExplicitTargetSpec(dataset, body, 86, { goalId: pLife.goalId, modifierId: pLife.id, minTierId: pLife.tiers[0].id, affixType: 'prefix' }, prices)
  const sEva = resolveExplicitTargetSpec(dataset, body, 86, { goalId: pEva.goalId, modifierId: pEva.id, minTierId: pEva.tiers[0].id, affixType: 'prefix' }, prices)
  const mdp = solveEldritchSecondSideMDP({
    dataset, base: body, itemLevel: 86, variant: { kind: 'normal', influences: [] },
    secondSide: 'prefix', oppFixedCount: 3, targetSpecs: [sLife, sEva], reqOpenAfter: 1, priceMap: prices
  })
  assert.equal(mdp.valid, true)
  const c0 = mdp.expectedCostFromDist([{ idx: mdp.idxOf(0, 0, 0, 0, 0), prob: 1 }])
  assert.ok(Number.isFinite(c0) && c0 > 0)

  // 3) 加密混沌石存在收尾工艺组冲突时，pMissFull 应包含收尾冲突分支（>= 无收尾冲突时）
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour'))
  const btMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
  const vMs = btMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度/.test(m.effectKey))
  const lifeBenchMod = btMods.find((m) => m.affixType === 'prefix' && m.craftedOptions?.some((o) => /最大生命/.test(o.text)))
  const sVms = resolveExplicitTargetSpec(dataset, boots, 86, { goalId: vMs.goalId, modifierId: vMs.id, minTierId: vMs.tiers[0].id, affixType: 'prefix' }, prices)
  const sLifeBench = resolveExplicitTargetSpec(dataset, boots, 86, { goalId: lifeBenchMod.goalId, modifierId: lifeBenchMod.id, minTierId: lifeBenchMod.craftedOptions[0].id, affixType: 'prefix', source: 'crafted' }, prices)
  const vcNoConf = computeExactVeiledChaosMetrics({
    dataset, base: boots, itemLevel: 86, variant: { kind: 'normal', influences: [] },
    firstSide: 'suffix', firstSideCount: 3, secondSideFracCount: 0, veiledTarget: sVms, reqOpenSecondAfter: 1, priceMap: prices, benchSpecs: []
  })
  const vcWithConf = computeExactVeiledChaosMetrics({
    dataset, base: boots, itemLevel: 86, variant: { kind: 'normal', influences: [] },
    firstSide: 'suffix', firstSideCount: 3, secondSideFracCount: 0, veiledTarget: sVms, reqOpenSecondAfter: 1, priceMap: prices, benchSpecs: [sLifeBench]
  })
  assert.ok(vcWithConf.pMissFull >= vcNoConf.pMissFull - 1e-12, '存在收尾冲突时满槽未命中概率 pMissFull 必须计入冲突分支')
})

test('P1-8: 非古灵装备同侧隐匿支持普通剥离石救援并经 MC 验真 0 非法收敛', async () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
  const rLife = rMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
  const rVeil = rMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix')
  assert.ok(rLife && rVeil)
  const targets = [
    { goalId: rLife.goalId, modifierId: rLife.id, minTierId: rLife.tiers[0].id, affixType: 'prefix' },
    { goalId: rVeil.goalId, modifierId: rVeil.id, minTierId: rVeil.tiers[0].id, affixType: 'prefix' }
  ]
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: targets
  }, dataset, prices, { includePolicy: true })
  assert.equal(res.valid, true)
  const svRing = res.plans.find((p) => p.policy?.kind === 'same-side-veiled')
  assert.ok(svRing, '非古灵戒指应能求解同侧隐匿路线')
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, ring, 86, t, prices))
  const mc = simulatePolicyMonteCarlo(svRing.policy, {
    dataset,
    base: ring,
    itemLevel: 86,
    variant: svRing.startingVariant,
    targetSpecs: specs,
    priceMap: prices,
    trials: 150,
    seed: 20263318
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
})

test('盲审 P0-1 & P1-1: 多目标尊崇 T0 + 第二侧目标剥砖正确冒泡重启、拒绝破坏性后置且解析/MC 对齐', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('influenced'))
  const vElder = { kind: 'influenced', influences: ['elder'], fracturedTierId: null, implicits: [] }
  const stunMod = dataset.modifiers.find(
    (m) => m.affixType === 'suffix'
      && m.influences?.includes('elder')
      && modifierMatchesBase(m, boots, vElder)
      && /晕眩/.test(m.tiers?.[0]?.text || '')
      && m.tiers.some((t) => t.tier === 1 && Number(t.weight) === 0)
      && m.tiers.some((t) => t.tier === 2 && Number(t.weight) > 0)
  )
  const lifeMod = dataset.modifiers.find(
    (m) => m.source === 'natural' && m.groupId === 'IncreasedLife' && m.affixType === 'prefix' && modifierMatchesBase(m, boots, vElder)
  )
  assert.ok(boots && stunMod && lifeMod)
  const t0 = stunMod.tiers.find((t) => t.tier === 1 && Number(t.weight) === 0)
  const lifeT1 = lifeMod.tiers.find((t) => t.tier === 1)
  const targets = [
    { goalId: stunMod.goalId, modifierId: stunMod.id, groupId: stunMod.groupId, minTierId: t0.id, affixType: 'suffix', source: 'elder' },
    { goalId: lifeMod.goalId, modifierId: lifeMod.id, groupId: lifeMod.groupId, minTierId: lifeT1.id, affixType: 'prefix', source: 'natural' }
  ]
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vElder,
    explicitTargets: targets
  }, dataset, prices, { includePolicy: true })

  assert.equal(res.valid, true)
  const plan = res.plans.find((p) => p.policy?.kind === 'dominance-elevation')
  assert.ok(plan, '多目标尊崇 T0 + 第二侧词缀应产出 dominance-elevation 方案')
  assert.ok(plan.stages[0].expectedAttempts > 2.05, `Stage 0 应乘以剥砖回退倍率 (>2.05)，实得 ${plan.stages[0].expectedAttempts}`)

  const leg = validatePolicyLegality(plan.policy, dataset, boots, 86, vElder)
  assert.equal(leg.legal, true, `合法性校验不得报错: ${leg.violations.join('; ')}`)

  // 校验非法破坏性 postElevationPolicy 必须被 validatePolicyLegality 拦截
  const illegalLeg = validatePolicyLegality(
    { ...plan.policy, postElevationPolicy: { kind: 'joint-roll', rollKind: 'alch-scour', targetSpecs: [] } },
    dataset, boots, 86, vElder
  )
  assert.equal(illegalLeg.legal, false, 'dominance-elevation 后接破坏性全装重铸必须被合法性守卫拦截')
  assert.ok(illegalLeg.violations.length > 0, 'dominance-elevation 后接破坏性全装重铸必须输出违规说明')

  const mc = simulatePolicyMonteCarlo(plan.policy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: vElder,
    targetSpecs: res.resolvedTargetSpecs,
    priceMap: prices,
    trials: 250,
    seed: 20263401
  })
  assert.equal(mc.illegalCount, 0, `多目标尊崇 T0 MC 不得死循环或非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(mc.meanChaos - plan.expectedChaos) / plan.expectedChaos
  assert.ok(relErr <= 0.12, `多目标尊崇 T0 解析(${plan.expectedChaos.toFixed(1)}C) vs MC(${mc.meanChaos.toFixed(1)}C) 误差 ${(relErr * 100).toFixed(1)}% 超过 12%`)
})

test('盲审 P0-2: 统御宝珠允许单阶势力词缀参与升阶，MC 统御消耗收敛至 ~2.0 颗（真实 50/50 胜率）', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('influenced'))
  const vElder = { kind: 'influenced', influences: ['elder'], fracturedTierId: null, implicits: [] }
  const durMod = dataset.modifiers.find(
    (m) => m.affixType === 'suffix'
      && m.influences?.includes('elder')
      && modifierMatchesBase(m, boots, vElder)
      && /持续时间/.test(m.tiers?.[0]?.text || '')
      && m.tiers.some((t) => t.tier === 1 && Number(t.weight) === 0)
      && m.tiers.some((t) => t.tier === 2 && Number(t.weight) > 0)
  )
  assert.ok(boots && durMod)
  const t0 = durMod.tiers.find((t) => t.tier === 1 && Number(t.weight) === 0)
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vElder,
    explicitTargets: [{ goalId: durMod.goalId, modifierId: durMod.id, groupId: durMod.groupId, minTierId: t0.id, affixType: 'suffix', source: 'elder' }]
  }, dataset, prices, { includePolicy: true })

  assert.equal(res.valid, true)
  const plan = res.plans[0]
  const mc = simulatePolicyMonteCarlo(plan.policy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: vElder,
    targetSpecs: res.resolvedTargetSpecs,
    priceMap: prices,
    trials: 400,
    seed: 20263402
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  const domOrbs = mc.avgResources['currency:orb-of-dominance'] || 0
  assert.ok(domOrbs >= 1.75 && domOrbs <= 2.35, `统御宝珠均值应落在 [1.75, 2.35]（真实 50/50 胜率），实得 ${domOrbs.toFixed(2)}`)
  const relErr = Math.abs(mc.meanChaos - plan.expectedChaos) / plan.expectedChaos
  assert.ok(relErr <= 0.12, `单目标尊崇 T0 解析(${plan.expectedChaos.toFixed(1)}C) vs MC(${mc.meanChaos.toFixed(1)}C) 误差 ${(relErr * 100).toFixed(1)}% 超过 12%`)
})

test('盲审 P1-2a & P1-2b: 同侧隐匿双侧古灵精确马尔可夫（含 T4/冲突石）与非古灵戒指同侧隐匿解析/MC 对齐', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('normal'))
  const vNorm = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const lifeBoots = dataset.modifiers.find((m) => m.source === 'natural' && m.groupId === 'IncreasedLife' && m.affixType === 'prefix' && modifierMatchesBase(m, boots, vNorm))
  const veilMs = dataset.modifiers.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && modifierMatchesBase(m, boots, vNorm) && /移动速度/.test(m.tiers?.[0]?.text || '') && m.tiers.some((t) => t.weight > 0 && !isSyndicateMemberVeiledEntry(m, t)))
  assert.ok(boots && lifeBoots && veilMs)
  const veilMsT = veilMs.tiers.find((t) => t.weight > 0 && !isSyndicateMemberVeiledEntry(veilMs, t))

  // 场景 A：鞋子 T1 生命 + 隐匿移速（高价改造促使进入古灵双侧切换 + 冲突石路径，校验解析与 MC 一致）
  const eldPrices = { ...prices, 'currency:alteration': 5.0, 'currency:eldritch-annulment': 15, 'currency:orb-of-conflict': 40 }
  const bootsRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vNorm,
    explicitTargets: [
      { goalId: lifeBoots.goalId, modifierId: lifeBoots.id, groupId: lifeBoots.groupId, minTierId: lifeBoots.tiers.find((t) => t.tier === 1).id, affixType: 'prefix', source: 'natural' },
      { goalId: veilMs.goalId, modifierId: veilMs.id, groupId: veilMs.groupId, minTierId: veilMsT.id, affixType: 'prefix', source: 'veiled' }
    ]
  }, dataset, eldPrices, { includePolicy: true })
  assert.equal(bootsRes.valid, true)
  const eldRescuePlan = bootsRes.plans.find((p) => p.policy?.kind === 'same-side-veiled' && p.policy?.useEldritchTargetRescue)
    || bootsRes.plans.find((p) => p.policy?.kind === 'same-side-veiled')
  assert.ok(eldRescuePlan, '鞋子应产出同侧隐匿方案')
  const mcBoots = simulatePolicyMonteCarlo(eldRescuePlan.policy, {
    dataset, base: boots, itemLevel: 86, variant: vNorm, targetSpecs: bootsRes.resolvedTargetSpecs, priceMap: eldPrices, trials: 400, seed: 20263403
  })
  assert.equal(mcBoots.illegalCount, 0)
  assert.equal(mcBoots.successRate, 1)
  const bootsErr = Math.abs(mcBoots.meanChaos - eldRescuePlan.expectedChaos) / eldRescuePlan.expectedChaos
  assert.ok(bootsErr <= 0.12, `鞋子同侧隐匿古灵切侧解析(${eldRescuePlan.expectedChaos.toFixed(1)}C) vs MC(${mcBoots.meanChaos.toFixed(1)}C) 误差 ${(bootsErr * 100).toFixed(1)}% 超过 12%`)

  // 场景 B：非古灵戒指 T1 生命 + 同组高权重隐匿前缀（验证自然池排重与隐匿组冲突 + 普通剥离救援精确对齐）
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const lifeRing = dataset.modifiers.find((m) => m.source === 'natural' && m.groupId === 'IncreasedLife' && m.affixType === 'prefix' && modifierMatchesBase(m, ring, vNorm))
  const veilRing = dataset.modifiers.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && modifierMatchesBase(m, ring, vNorm) && m.groupId !== lifeRing.groupId && m.tiers.some((t) => t.weight > 0 && !isSyndicateMemberVeiledEntry(m, t)))
  assert.ok(ring && lifeRing && veilRing)
  const veilRingT = veilRing.tiers.find((t) => t.weight > 0 && !isSyndicateMemberVeiledEntry(veilRing, t))
  const ringRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vNorm,
    explicitTargets: [
      { goalId: lifeRing.goalId, modifierId: lifeRing.id, groupId: lifeRing.groupId, minTierId: lifeRing.tiers.find((t) => t.tier === 1).id, affixType: 'prefix', source: 'natural' },
      { goalId: veilRing.goalId, modifierId: veilRing.id, groupId: veilRing.groupId, minTierId: veilRingT.id, affixType: 'prefix', source: 'veiled' }
    ]
  }, dataset, prices, { includePolicy: true })
  assert.equal(ringRes.valid, true)
  const ringPlans = ringRes.plans.filter((p) => p.policy?.kind === 'same-side-veiled').slice(0, 2)
  assert.ok(ringPlans.length >= 1)
  for (const rp of ringPlans) {
    const mcRing = simulatePolicyMonteCarlo(rp.policy, {
      dataset, base: ring, itemLevel: 86, variant: vNorm, targetSpecs: ringRes.resolvedTargetSpecs, priceMap: prices, trials: 400, seed: 20263404
    })
    assert.equal(mcRing.illegalCount, 0)
    assert.equal(mcRing.successRate, 1)
    const ringErr = Math.abs(mcRing.meanChaos - rp.expectedChaos) / rp.expectedChaos
    assert.ok(ringErr <= 0.12, `戒指同侧隐匿(${rp.name})解析(${rp.expectedChaos.toFixed(1)}C) vs MC(${mcRing.meanChaos.toFixed(1)}C) 误差 ${(ringErr * 100).toFixed(1)}% 超过 12%`)
  }
})

test('盲审 P1-2c: 尊崇 rare-harvest 路线点金仅计 1 次、重铸石为 0 且条件概率/MC 对齐', async () => {
  const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('influenced'))
  const vHunter = { kind: 'influenced', influences: ['hunter'], fracturedTierId: null, implicits: [] }
  const pctLife = dataset.modifiers.find(
    (m) => m.influences?.includes('hunter')
      && modifierMatchesBase(m, body, vHunter)
      && /最大生命提高|生命上限提高/.test(m.tiers?.[0]?.text || '')
      && m.tiers.some((t) => t.tier === 1 && Number(t.weight) === 0)
  )
  assert.ok(body && pctLife)
  const t0 = pctLife.tiers.find((t) => t.tier === 1 && Number(t.weight) === 0)
  const rareHPrices = { ...prices, 'currency:alteration': 5.0, 'currency:augmentation': 0.5 }
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: body.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vHunter,
    explicitTargets: [{ goalId: pctLife.goalId, modifierId: pctLife.id, groupId: pctLife.groupId, minTierId: t0.id, affixType: pctLife.affixType, source: 'hunter' }]
  }, dataset, rareHPrices, { includePolicy: true })

  assert.equal(res.valid, true)
  const plan = res.plans[0]
  assert.equal(plan.policy?.kind, 'dominance-elevation')
  assert.equal(plan.policy?.prepMode, 'rare-harvest')

  const mc = simulatePolicyMonteCarlo(plan.policy, {
    dataset, base: body, itemLevel: 86, variant: vHunter, targetSpecs: res.resolvedTargetSpecs, priceMap: rareHPrices, trials: 400, seed: 20263405
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  assert.equal(mc.avgResources['currency:alchemy'], 1, 'rare-harvest 仅应消耗 1 颗点金石')
  assert.equal(mc.avgResources['currency:scouring'] || 0, 0, 'rare-harvest 重试无需重铸石')
  assert.ok((mc.avgResources['currency:orb-of-dominance'] || 0) >= 1.75, '统御宝珠期望不得因单阶词误判虚低')
  const relErr = Math.abs(mc.meanChaos - plan.expectedChaos) / plan.expectedChaos
  assert.ok(relErr <= 0.12, `rare-harvest 解析(${plan.expectedChaos.toFixed(1)}C) vs MC(${mc.meanChaos.toFixed(1)}C) 误差 ${(relErr * 100).toFixed(1)}% 超过 12%`)
})

test('盲审 P1-3: 全防具 108 条单阶独立尊崇词往返映射无漏，且狩猎者鞋子「尊崇提速尾流 + T1 生命」求解 + MC 验真', async () => {
  // 1) 验证 4 大防具类别所有单阶独立尊崇词缀均能精确往返映射
  let totalStandalone = 0
  for (const cls of ['Boots', 'Helmet', 'Gloves', 'BodyArmour']) {
    const b = dataset.bases.find((entry) => entry.itemClass === cls && entry.allowedVariants.includes('influenced'))
    for (const inf of ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']) {
      const v = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
      const mods = dataset.modifiers.filter((m) => m.influences?.includes(inf) && modifierMatchesBase(m, b, v))
      for (const m of mods) {
        if (m.tiers.length === 1 && m.tiers[0].tier === 1 && Number(m.tiers[0].weight) === 0) {
          totalStandalone += 1
          const pre = resolveDominancePreElevation(dataset, b, v, m)
          assert.ok(pre, `缺少前置普通词映射: ${cls}/${inf}/${m.tiers[0].text}`)
          const upg = resolveDominanceUpgradeTarget(dataset, b, v, pre.modifier, pre.tier)
          assert.equal(upg?.modifier?.id, m.id, `往返升阶未回到原尊崇词: ${cls}/${inf}/${m.tiers[0].text}`)
        }
      }
    }
  }
  assert.ok(totalStandalone >= 100, `应覆盖 100+ 条防具单阶独立尊崇词，实得 ${totalStandalone}`)

  // 2) 狩猎者鞋子「尊崇提速尾流 + T1 最大生命」端到端寻优 + 独立 MC 验真
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('influenced'))
  const vHunter = { kind: 'influenced', influences: ['hunter'], fracturedTierId: null, implicits: [] }
  const elevTw = dataset.modifiers.find(
    (m) => m.influences?.includes('hunter') && modifierMatchesBase(m, boots, vHunter) && /提速尾流效果提高/.test(m.tiers?.[0]?.text || '')
  )
  const lifeBoots = dataset.modifiers.find(
    (m) => m.source === 'natural' && m.groupId === 'IncreasedLife' && m.affixType === 'prefix' && modifierMatchesBase(m, boots, vHunter)
  )
  assert.ok(boots && elevTw && lifeBoots)
  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: vHunter,
    explicitTargets: [
      { goalId: elevTw.goalId, modifierId: elevTw.id, groupId: elevTw.groupId, minTierId: elevTw.tiers[0].id, affixType: 'suffix', source: 'hunter' },
      { goalId: lifeBoots.goalId, modifierId: lifeBoots.id, groupId: lifeBoots.groupId, minTierId: lifeBoots.tiers.find((t) => t.tier === 1).id, affixType: 'prefix', source: 'natural' }
    ]
  }, dataset, prices, { includePolicy: true })
  assert.equal(res.valid, true)
  const plan = res.plans.find((p) => p.policy?.kind === 'dominance-elevation')
  assert.ok(plan, '尊崇提速尾流 + T1 生命必须产出 dominance-elevation 方案')
  const leg = validatePolicyLegality(plan.policy, dataset, boots, 86, vHunter)
  assert.equal(leg.legal, true, `合法性校验失败: ${leg.violations.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(plan.policy, {
    dataset, base: boots, itemLevel: 86, variant: vHunter, targetSpecs: res.resolvedTargetSpecs, priceMap: prices, trials: 250, seed: 20263406
  })
  assert.equal(mc.illegalCount, 0, `尊崇提速尾流 + 生命 MC 出现非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(mc.meanChaos - plan.expectedChaos) / plan.expectedChaos
  assert.ok(relErr <= 0.12, `尊崇提速尾流 + 生命解析(${plan.expectedChaos.toFixed(1)}C) vs MC(${mc.meanChaos.toFixed(1)}C) 误差 ${(relErr * 100).toFixed(1)}% 超过 12%`)
})
