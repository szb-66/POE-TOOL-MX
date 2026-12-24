import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers, valuesMeetThreshold } from '../electron/modules/crafting/craftState.js'
import { craftedOptionMatchesBase } from '../electron/modules/crafting/variantRules.js'
import { FOSSIL_DEFINITIONS, CHAOTIC_RESONATORS, createFossilPoolTransform } from '../electron/modules/crafting/fossilRules.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { executeManualHarvestCraft } from '../electron/modules/crafting/manual/harvest.js'
import { rolledAffix } from '../electron/modules/crafting/actionProviders.js'
import { createSeededRandom } from '../electron/modules/crafting/optimizer.js'
import {
  entrySatisfiesTargetSpec,
  evaluateResistanceSwapOption,
  findOptimalBenchBlockForUnveil,
  priceCostList,
  resolve330MetaCraftCost,
  resolveExplicitTargetSpec,
  scaleCosts,
  sumCosts
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  computeExactMagicAltAug,
  computeExactRareRollDistribution,
  computeExactVeiledChaosMetrics,
  solveLockedRerollWithFullBrickMarkov
} from '../electron/modules/crafting/planner/exactRollMath.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildRealisticPriceMap() {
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

const prices = buildRealisticPriceMap()

function findHarvestReforge(tag) {
  return dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === 'reforge_tag' && c.params?.tag === tag)
}

function findHarvestAug(tag) {
  return dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === 'remove_add_tag' && c.params?.tag === tag)
}

function findCraftedOptionForBase(base, pred) {
  const scoped = dataset.modifiers.filter((m) => m.modifierProfileId === base.modifierProfileId && m.craftedOptions?.length > 0)
  for (const list of [scoped, dataset.modifiers]) {
    const mod = list.find((m) => m.craftedOptions?.some((o) => craftedOptionMatchesBase(o, base)) && pred(m))
    if (mod) {
      const opt = mod.craftedOptions.find((o) => craftedOptionMatchesBase(o, base))
      return { modifier: mod, option: opt }
    }
  }
  throw new Error(`找不到底材 ${base.name} 的工艺词缀`)
}

function buildSpecs(base, itemLevel, targets) {
  return targets.map((t) => resolveExplicitTargetSpec(dataset, base, itemLevel, t, prices))
}

function calcBenchmarkJointRollExact({
  base, itemLevel, variant, targetSpecs, benchFinishSpecs = [], usesMultimod = false,
  rollKind, essence = null, fossilCombo = null, harvestTag = null, harvestCost = null,
  reqOpenP = 0, reqOpenS = 0, resSwapPlan = null
}) {
  const emptyState = { prefixes: [], suffixes: [] }
  const baseP = []
  const baseS = []
  if (variant.kind === 'fractured' && variant.fracturedTierId) {
    const fSpec = targetSpecs.find((s) => s.isFracturedOnSource)
    if (fSpec) {
      const fObj = { groupId: fSpec.groupId, fractured: true, affixType: fSpec.affixType, _modifier: fSpec.modifier, _tier: fSpec.requiredTier }
      if (fSpec.affixType === 'prefix') baseP.push(fObj)
      else baseS.push(fObj)
    }
  }
  let mainPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural'] })
  let tagPool = null
  let guaranteedAffix = null
  let attemptCosts = []
  let setupChaos = 0

  if (rollKind === 'essence') {
    attemptCosts = essence.cost
    guaranteedAffix = { groupId: essence.modifier.groupId, affixType: essence.modifier.affixType, _modifier: essence.modifier, _tier: essence.tier }
  } else if (rollKind === 'harvest-reforge') {
    attemptCosts = harvestCost
    tagPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural'], tag: harvestTag })
    setupChaos = variant.kind === 'fractured' ? 0 : prices['currency:alchemy']
  } else if (rollKind === 'fossil') {
    attemptCosts = fossilCombo.costs
    const { createFossilPoolTransform } = fossilCombo._transformHelper
    mainPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural'], poolTransform: createFossilPoolTransform(fossilCombo.fossils) })
    setupChaos = variant.kind === 'fractured' ? 0 : prices['currency:alchemy']
  }

  const coreTargets = targetSpecs.filter((s) => !benchFinishSpecs.includes(s))
  const dist = computeExactRareRollDistribution({
    basePrefixes: baseP,
    baseSuffixes: baseS,
    maxP: base.maxAffixes.prefix,
    maxS: base.maxAffixes.suffix,
    mainPool,
    tagPool,
    guaranteedAffix,
    targetSpecs: coreTargets,
    reqOpenP,
    reqOpenS,
    resSwapPlan,
    benchSpecs: benchFinishSpecs
  })
  const attChaos = priceCostList(attemptCosts, prices).totalChaos
  let swapChaos = 0
  if (resSwapPlan?.applicable) {
    for (const sib of resSwapPlan.siblings) {
      swapChaos += (dist.swapSharesByElement.get(sib.element) || 0) * sib.convertCostChaos
    }
  }
  let finishChaos = usesMultimod ? priceCostList(resolve330MetaCraftCost('multimod', base), prices).totalChaos : 0
  for (const bs of benchFinishSpecs) finishChaos += bs.qualifyingBenchOption.chaosCost

  return setupChaos + (1 / dist.pHitClean) * attChaos + swapChaos + finishChaos
}

/**
 * 12 Mature Community PoE 1 Crafting Benchmark Cases (Maxroll / Craft of Exile / Reddit standard workflows)
 */
async function buildTwelveMatureBenchmarks() {
  const fossilHelper = await import('../electron/modules/crafting/fossilRules.js')
  const benchmarks = []

  // =========================================================================
  // Case 1: Early-Game 2-Mod + Bench Finish Ring
  // =========================================================================
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fireRes = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const lightResCraft = findCraftedOptionForBase(ring, (m) => m.tags.includes('lightning') && m.tags.includes('resistance') && /闪电抗性/.test(m.effectKey))
    const targets = [
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: fireRes, minTierId: fireRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: lightResCraft.modifier, minTierId: lightResCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(ring, 84, targets)
    const hFire = findHarvestReforge('fire')
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: ring, itemLevel: 84, variant, targetSpecs: specs, benchFinishSpecs: [specs[2]],
      rollKind: 'harvest-reforge', harvestTag: 'fire', harvestCost: hFire.cost, reqOpenS: 1
    })
    benchmarks.push({
      id: 'BM-01',
      name: '前期低成本双词+工艺收尾戒指（T2生命 + T2火抗 + 工艺电抗）',
      benchmarkLabel: '花园火焰重铸出双词(留空后) + 工艺电抗',
      base: ring, itemLevel: 84, variant, targets, specs,
      trials: 800,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'fire', harvestCost: hFire.cost,
        targetSpecs: [specs[0], specs[1]], reqOpenP: 0, reqOpenS: 1,
        finish: { benchSpecs: [specs[2]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 2: 3-Mod Ring (Life + Fire Res + Chaos Res) via Harvest Chaos + Res Swap
  // =========================================================================
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fireRes = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const chaosRes = rMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const targets = [
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: fireRes, minTierId: fireRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 84, { modifier: chaosRes, minTierId: chaosRes.tiers[2].id })
    ]
    const specs = buildSpecs(ring, 84, targets)
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const hChaos = findHarvestReforge('chaos')
    const swapOpt = evaluateResistanceSwapOption(dataset, ring, 84, variant, specs[1], new Set([specs[0].groupId, specs[2].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[1] }
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: ring, itemLevel: 84, variant, targetSpecs: specs,
      rollKind: 'harvest-reforge', harvestTag: 'chaos', harvestCost: hChaos.cost, resSwapPlan
    })
    benchmarks.push({
      id: 'BM-02',
      name: '经典三词首饰戒指（T2生命 + T2火抗 + T3混沌抗）',
      benchmarkLabel: '花园混沌重铸 + 三系抗性转换合并池',
      base: ring, itemLevel: 84, variant, targets, specs,
      trials: 500,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'chaos', harvestCost: hChaos.cost,
        targetSpecs: specs, resSwapPlan
      }
    })
  }

  // =========================================================================
  // Case 3: Fractured Base + Essence Spam + Bench Finish Gloves
  // =========================================================================
  {
    const gloves = dataset.bases.find((b) => b.itemClass === 'Gloves' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const gMods = dataset.modifiers.filter((m) => m.modifierProfileId === gloves.modifierProfileId)
    const ias = gMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
    const chaosRes = gMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fireRes = gMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const lifeCraft = findCraftedOptionForBase(gloves, (m) => m.effectKey === '+# 最大生命')
    const variant = { kind: 'fractured', influences: [], fracturedTierId: ias.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: ias, minTierId: ias.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: chaosRes, minTierId: chaosRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: fireRes, minTierId: fireRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: lifeCraft.modifier, minTierId: lifeCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(gloves, 86, targets)
    const essEnvy = specs[1].matchingEssences.find((e) => e.canReforgeRare)
    const swapOpt = evaluateResistanceSwapOption(dataset, gloves, 86, variant, specs[2], new Set([specs[0].groupId, specs[1].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[2] }
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: gloves, itemLevel: 86, variant, targetSpecs: specs, benchFinishSpecs: [specs[3]],
      rollKind: 'essence', essence: essEnvy, reqOpenP: 1, resSwapPlan
    })
    benchmarks.push({
      id: 'BM-03',
      name: '破裂底+精华锁后缀+工艺收尾手套（破裂T1攻速 + T2混沌抗 + T2火抗 + 工艺生命）',
      benchmarkLabel: '尖啸忌妒精华 + 转抗(留空前) + 工艺生命',
      base: gloves, itemLevel: 86, variant, targets, specs,
      trials: 800,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'joint-roll', rollKind: 'essence', essence: essEnvy,
        targetSpecs: [specs[0], specs[1], specs[2]], reqOpenP: 1, reqOpenS: 0, resSwapPlan,
        finish: { benchSpecs: [specs[3]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 4: Eldritch Armour Two-Side Split (Fractured T1 Suppress Dex Body Armour)
  // =========================================================================
  {
    const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === body.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const chaosRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fireRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const lifePctCraft = findCraftedOptionForBase(body, (m) => m.affixType === 'prefix' && /生命上限提高/.test(m.effectKey))
    const variant = { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, body, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, body, 86, { modifier: chaosRes, minTierId: chaosRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, body, 86, { modifier: fireRes, minTierId: fireRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, body, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, body, 86, { modifier: lifePctCraft.modifier, minTierId: lifePctCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(body, 86, targets)
    const essEnvy = specs[1].matchingEssences.find((e) => e.canReforgeRare)
    const swapOpt = evaluateResistanceSwapOption(dataset, body, 86, variant, specs[2], new Set([specs[0].groupId, specs[1].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[2] }
    const s1Exact = calcBenchmarkJointRollExact({
      base: body, itemLevel: 86, variant, targetSpecs: [specs[0], specs[1], specs[2]],
      rollKind: 'essence', essence: essEnvy, resSwapPlan
    })
    // Mature community baseline: Eldritch Chaos spam for T2+ Life with open prefix + bench craft %Evasion!
    const prefPool = eligibleModifierTiers(dataset, body, 86, variant, { prefixes: [], suffixes: [] }, { sources: ['natural'], affixType: 'prefix' })
    const eldDist = computeExactRareRollDistribution({
      baseSuffixes: [
        { groupId: specs[0].groupId, fractured: true, affixType: 'suffix' },
        { groupId: specs[1].groupId, fractured: false, affixType: 'suffix' },
        { groupId: specs[2].groupId, fractured: false, affixType: 'suffix' }
      ],
      maxP: 3, maxS: 3, mainPool: prefPool, targetSpecs: [specs[3]], reqOpenP: 1
    })
    const benchmarkExact = s1Exact + prices['currency:lesser-eldritch-ember'] + (1 / eldDist.pHitClean) * prices['currency:eldritch-chaos'] + specs[4].qualifyingBenchOption.chaosCost
    benchmarks.push({
      id: 'BM-04',
      name: '古灵护甲前后分离敏捷胸甲（破裂T1法压 + T2混沌 + T2火抗 + T2生命 + 工艺%生命魔力）',
      benchmarkLabel: '尖啸忌妒精华+转抗做好后缀 → 古灵混沌石洗生命 → 工艺%生命魔力',
      base: body, itemLevel: 86, variant, targets, specs,
      trials: 500,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [specs[0], specs[1], specs[2]],
        stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: essEnvy, targetSpecs: [specs[0], specs[1], specs[2]], resSwapPlan },
        stage2: { mode: 'eldritch-chaos', targetSpecs: [specs[3]], reqOpenAfter: 1, useEldritchRescue: true },
        finish: { benchSpecs: [specs[4]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 5: Classic +3 DoT Bow (Essence of Dread + Cannot Roll Attack + Exalted Orb = 100% +1 Gems!)
  // =========================================================================
  {
    const bow = dataset.bases.find((b) => b.itemClass === 'Bow' && b.allowedVariants.includes('normal'))
    const bowMods = dataset.modifiers.filter((m) => m.modifierProfileId === bow.modifierProfileId)
    const plus1 = bowMods.find((m) => m.source === 'natural' && /此物品上装备的技能石等级/.test(m.effectKey))
    const plus2 = bowMods.find((m) => m.source === 'natural' && /此物品上装备的弓技能石等级/.test(m.effectKey))
    const dotMulti = bowMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && /持续伤害加成/.test(m.effectKey))
    const iasCraft = findCraftedOptionForBase(bow, (m) => m.effectKey === '攻击速度加快 #%')
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: plus1, minTierId: plus1.tiers[0].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: plus2, minTierId: plus2.tiers[0].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: dotMulti, minTierId: dotMulti.tiers[1].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: iasCraft.modifier, minTierId: iasCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(bow, 84, targets)
    const essDread = specs[1].matchingEssences.find((e) => e.canReforgeRare)
    const prepExact = calcBenchmarkJointRollExact({
      base: bow, itemLevel: 84, variant, targetSpecs: [specs[1], specs[2]],
      rollKind: 'essence', essence: essDread, reqOpenP: 1, reqOpenS: 1
    })
    // Cannot Roll Attack (1D) + Exalted Orb (14c) + Remove Crafted (0.45c) + Craft IAS
    const benchmarkExact = prepExact + prices['currency:divine'] + prices['currency:exalted'] + prices['currency:scouring'] + specs[3].qualifyingBenchOption.chaosCost
    benchmarks.push({
      id: 'BM-05',
      name: '经典 +3 持续伤害弓（+1宝石 + +2弓宝石 + T2持续伤害加成 + 工艺攻速）',
      benchmarkLabel: '忌惮精华出+2弓+T2持续伤害 → 无法骰出攻击(1D)+崇高石(100% +1) → 工艺攻速',
      base: bow, itemLevel: 84, variant, targets, specs,
      trials: 500,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'deterministic-add',
        prepPolicy: { kind: 'joint-roll', rollKind: 'essence', essence: essDread, targetSpecs: [specs[1], specs[2]], reqOpenP: 1, reqOpenS: 1 },
        prepTargets: [specs[1], specs[2]],
        addSpec: specs[0],
        addActionKind: 'exalted',
        metaBlockId: 'cannot-roll-attack',
        useMultimodProtection: false,
        finish: { benchSpecs: [specs[3]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 6: Classic +2 Physical Amulet (Alt+Regal+Annul -> Multimod + 2-Lock + Cannot Roll Attack + Harvest Aug Phys)
  // =========================================================================
  {
    const amulet = dataset.bases.find((b) => b.itemClass === 'Amulet' && !b.tags.includes('talisman'))
    const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === amulet.modifierProfileId)
    const allGems = aMods.find((m) => m.source === 'natural' && m.effectKey === '所有主动技能石等级 #')
    const physGems = aMods.find((m) => m.source === 'natural' && m.effectKey === '所有物理主动技能石等级 #')
    const lifeCraft = findCraftedOptionForBase(amulet, (m) => m.effectKey === '+# 最大生命')
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, amulet, 86, { modifier: allGems, minTierId: allGems.tiers[0].id }),
      buildExplicitTargetEntry(dataset, amulet, 86, { modifier: physGems, minTierId: physGems.tiers[0].id }),
      buildExplicitTargetEntry(dataset, amulet, 86, { modifier: lifeCraft.modifier, minTierId: lifeCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(amulet, 86, targets)
    const altIso = computeExactMagicAltAug({
      dataset, base: amulet, itemLevel: 86, variant, targetSpecs: [specs[0]], priceMap: prices,
      requireRegal: true, reqOpenP: 2, reqOpenS: 3, isolateCleanRare: true
    })
    const augPhys = findHarvestAug('physical')
    const step2Chaos = priceCostList(sumCosts([
      resolve330MetaCraftCost('multimod', amulet),
      resolve330MetaCraftCost('lock-2-prefixes', amulet),
      resolve330MetaCraftCost('cannot-roll-attack', amulet),
      augPhys.cost,
      [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]
    ]), prices).totalChaos
    const benchmarkExact = altIso.expectedChaos + step2Chaos + specs[2].qualifyingBenchOption.chaosCost
    benchmarks.push({
      id: 'BM-06',
      name: '经典 +2 物理法术项链（+1全技能 + +1物理技能 + 工艺生命）',
      benchmarkLabel: '改造洗+1全→富豪剥离清净 → 多大师+2锁前+无法攻击+花园物理增删 → 工艺生命',
      base: amulet, itemLevel: 86, variant, targets, specs,
      trials: 120,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'deterministic-add',
        prepPolicy: {
          kind: 'alt-aug-regal', targetSpecs: [specs[0]], useAug: true, requireRegal: true,
          reqOpenP: 2, reqOpenS: 3, isolateCleanRare: true
        },
        prepTargets: [specs[0]],
        addSpec: specs[1],
        addActionKind: 'harvest-remove-add-tag',
        metaBlockId: 'cannot-roll-attack',
        useMultimodProtection: true,
        lockPrefixMetaId: 'lock-2-prefixes',
        harvestTag: 'physical',
        harvestCost: augPhys.cost,
        finish: { benchSpecs: [specs[2]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 7: Veiled Movement Speed Boots (Fractured Suppress + Essence + Matron Lock + Veiled Chaos + Block Unveil + Bench Life)
  // =========================================================================
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const chaosRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fireRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const veiledMs = bMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度加快/.test(m.effectKey) && /猛攻/.test(m.effectKey))
    const lifeCraft = findCraftedOptionForBase(boots, (m) => m.effectKey === '+# 最大生命')
    const variant = { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaosRes, minTierId: chaosRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: fireRes, minTierId: fireRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: veiledMs, minTierId: veiledMs.tiers[0].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: lifeCraft.modifier, minTierId: lifeCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(boots, 86, targets)
    const essEnvy = specs[1].matchingEssences.find((e) => e.canReforgeRare)
    const swapOpt = evaluateResistanceSwapOption(dataset, boots, 86, variant, specs[2], new Set([specs[0].groupId, specs[1].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[2] }
    const s1Exact = calcBenchmarkJointRollExact({
      base: boots, itemLevel: 86, variant, targetSpecs: [specs[0], specs[1], specs[2]],
      rollKind: 'essence', essence: essEnvy, resSwapPlan
    })
    const vcMetrics = computeExactVeiledChaosMetrics({
      dataset, base: boots, itemLevel: 86, variant, firstSide: 'suffix', firstSideCount: 3,
      secondSideFracCount: 0, veiledTarget: specs[3], reqOpenSecondAfter: 1, priceMap: prices,
      benchSpecs: [specs[4]]
    })
    // PoE 1 3.30.0: 满 3 后缀（含 1 破裂 + 2 非破裂）荒野鬃毛母兽仅 1/3 概率出全量锁后，且单工艺上限要求阻塞后无论命中/未命中均需 1 重铸石移除
    const matronLockChaos = 3 * prices['beast:wild-bristle-matron'] + 2 * prices['currency:scouring']
    const attChaos = matronLockChaos + prices['currency:veiled-chaos-orb']
      + vcMetrics.pBlockApplied * (vcMetrics.unveilOpt.blockCraft?.chaosCost || 0)
      + vcMetrics.pBlockApplied * prices['currency:scouring']
    const mk = solveLockedRerollWithFullBrickMarkov({
      stage1Chaos: s1Exact, attemptChaos: attChaos,
      pHitClean: vcMetrics.pHitClean, pHitRescued: vcMetrics.pHitFullBlocked * (2 / 3),
      annulsPerHitRescueAttempt: vcMetrics.pHitFullBlocked,
      pMissFull: vcMetrics.pMissFull,
      annulCostChaos: prices['currency:eldritch-annulment'],
      eldritchSafeAnnulCostChaos: prices['currency:eldritch-annulment']
    })
    const benchmarkExact = mk.totalChaos + prices['currency:lesser-eldritch-ember'] + specs[4].qualifyingBenchOption.chaosCost
    benchmarks.push({
      id: 'BM-07',
      name: '锁后加密混沌+挡词揭隐匿移速敏捷靴（破裂法压 + 混沌抗 + 火抗 + 隐匿移速猛攻 + 工艺生命）',
      benchmarkLabel: '忌妒精华+转抗 → 荒野鬃毛母兽锁后+加密混沌+工艺挡词三选一揭露+古灵清满位 → 工艺生命',
      base: boots, itemLevel: 86, variant, targets, specs,
      trials: 500,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [specs[0], specs[1], specs[2]],
        stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: essEnvy, targetSpecs: [specs[0], specs[1], specs[2]], resSwapPlan },
        stage2: {
          mode: 'locked-veiled-chaos', lockKind: 'matron-lock', requiredMinLock: 3,
          veiledTarget: specs[3], blockCraft: vcMetrics.unveilOpt.blockCraft,
          reqOpenAfter: 1, useEldritchUnbrick: true
        },
        finish: { benchSpecs: [specs[4]], usesMultimod: false }
      }
    })
  }

  // =========================================================================
  // Case 8: Dense Fossil High-ES Int Shield
  // =========================================================================
  {
    const shield = dataset.bases.find((b) => b.itemClass === 'Shield' && b.tags.includes('int_shield'))
    const sMods = dataset.modifiers.filter((m) => m.modifierProfileId === shield.modifierProfileId)
    const flatEs = sMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大能量护盾')
    const pctEs = sMods.find((m) => m.source === 'natural' && m.effectKey === '该装备的能量护盾提高 #%')
    const hybEs = sMods.find((m) => m.source === 'natural' && /能量护盾提高/.test(m.effectKey) && /晕眩/.test(m.effectKey))
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: flatEs, minTierId: flatEs.tiers[1].id }),
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: pctEs, minTierId: pctEs.tiers[1].id }),
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: hybEs, minTierId: hybEs.tiers[1].id })
    ]
    const specs = buildSpecs(shield, 86, targets)
    const denseFossil = FOSSIL_DEFINITIONS.find((f) => f.id === 'dense')
    const primRes = CHAOTIC_RESONATORS.find((r) => r.sockets === 1)
    const fossilCombo = {
      resonator: primRes,
      fossils: [denseFossil],
      costs: [
        { resourceId: `resonator:${primRes.id}`, resourceName: primRes.name, amount: 1 },
        { resourceId: `fossil:${denseFossil.id}`, resourceName: denseFossil.name, amount: 1 }
      ],
      _transformHelper: fossilHelper
    }
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: shield, itemLevel: 86, variant, targetSpecs: specs,
      rollKind: 'fossil', fossilCombo
    })
    benchmarks.push({
      id: 'BM-08',
      name: '致密化石屏蔽生命池高能盾魔盾（T2数值ES + T2百分比ES + T2复合ES）',
      benchmarkLabel: '原始混乱共振器（单致密化石）屏蔽生命池重铸',
      base: shield, itemLevel: 86, variant, targets, specs,
      trials: 300,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'joint-roll', rollKind: 'fossil', fossilCombo, targetSpecs: specs
      }
    })
  }

  // =========================================================================
  // Case 9: Harvest Unique-Tag Reforge Chaos Belt (Chaos Res + Life + Ele Res)
  // =========================================================================
  {
    const belt = dataset.bases.find((b) => b.itemClass === 'Belt' && b.allowedVariants.includes('normal'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === belt.modifierProfileId)
    const chaosRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fireRes = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: chaosRes, minTierId: chaosRes.tiers[1].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: fireRes, minTierId: fireRes.tiers[1].id })
    ]
    const specs = buildSpecs(belt, 86, targets)
    const hChaos = findHarvestReforge('chaos')
    const swapOpt = evaluateResistanceSwapOption(dataset, belt, 86, variant, specs[2], new Set([specs[0].groupId, specs[1].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[2] }
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: belt, itemLevel: 86, variant, targetSpecs: specs,
      rollKind: 'harvest-reforge', harvestTag: 'chaos', harvestCost: hChaos.cost, resSwapPlan
    })
    benchmarks.push({
      id: 'BM-09',
      name: '庄园混沌必出起手腰带（T2混沌抗 + T2最大生命 + T2火抗）',
      benchmarkLabel: '庄园混沌标签重铸(100%必出混沌抗) + 三系抗性转换',
      base: belt, itemLevel: 86, variant, targets, specs,
      trials: 500,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'chaos', harvestCost: hChaos.cost,
        targetSpecs: specs, resSwapPlan
      }
    })
  }

  // =========================================================================
  // Case 10: Multimod Finish +1 All Spell Skill Gems Wand
  // =========================================================================
  {
    const wand = dataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const wMods = dataset.modifiers.filter((m) => m.modifierProfileId === wand.modifierProfileId)
    const plus1Spell = wMods.find((m) => m.source === 'natural' && m.effectKey === '所有法术主动技能石等级 #')
    const spellDmgCraft = findCraftedOptionForBase(wand, (m) => m.effectKey === '法术伤害提高 #%')
    const castSpdCraft = findCraftedOptionForBase(wand, (m) => m.effectKey === '施法速度加快 #%')
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, wand, 84, { modifier: plus1Spell, minTierId: plus1Spell.tiers[0].id }),
      buildExplicitTargetEntry(dataset, wand, 84, { modifier: spellDmgCraft.modifier, minTierId: spellDmgCraft.option.id, isCraftedOnSource: true }),
      buildExplicitTargetEntry(dataset, wand, 84, { modifier: castSpdCraft.modifier, minTierId: castSpdCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(wand, 84, targets)
    const altRes = computeExactMagicAltAug({
      dataset, base: wand, itemLevel: 84, variant, targetSpecs: [specs[0]], priceMap: prices,
      requireRegal: true, reqOpenP: 1, reqOpenS: 2
    })
    const multiChaos = priceCostList(resolve330MetaCraftCost('multimod', wand), prices).totalChaos
    const benchmarkExact = altRes.expectedChaos + multiChaos + specs[1].qualifyingBenchOption.chaosCost + specs[2].qualifyingBenchOption.chaosCost
    benchmarks.push({
      id: 'BM-10',
      name: '多大师双工艺毕业法杖（+1全法术技能石 + 工艺法伤 + 工艺施法速度）',
      benchmarkLabel: '改造增幅洗+1全法术 → 富豪(剥离留空) → 多大师(2D) + 工艺法伤 + 工艺施法速度',
      base: wand, itemLevel: 84, variant, targets, specs,
      trials: 180,
      benchmarkExact,
      benchmarkPolicy: {
        kind: 'alt-aug-regal', targetSpecs: [specs[0]], useAug: true, requireRegal: true,
        reqOpenP: 1, reqOpenS: 2,
        finish: { benchSpecs: [specs[1], specs[2]], usesMultimod: true }
      }
    })
  }

  // =========================================================================
  // Case 11: Abyss Jewel (No Bench Crafts / No Metamods allowed!)
  // =========================================================================
  {
    const jewel = dataset.bases.find((b) => b.itemClass === 'AbyssJewel' && b.modifierProfileId === 'Hypnotic_Eye_Jewel')
    const jPool = eligibleModifierTiers(dataset, jewel, 84, { kind: 'normal' }, { prefixes: [], suffixes: [] })
    const jMods = [...new Map(jPool.map((e) => [e.modifier.id, e.modifier])).values()]
    const jLife = jMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
    const jFire = jMods.find((m) => m.affixType === 'suffix' && m.tags.includes('fire') && m.tags.includes('resistance'))
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, jewel, 84, { modifier: jLife, minTierId: jLife.tiers[1].id }),
      buildExplicitTargetEntry(dataset, jewel, 84, { modifier: jFire, minTierId: jFire.tiers[0].id })
    ]
    const specs = buildSpecs(jewel, 84, targets)
    const altRes = computeExactMagicAltAug({
      dataset, base: jewel, itemLevel: 84, variant, targetSpecs: specs, priceMap: prices, requireRegal: false
    })
    benchmarks.push({
      id: 'BM-11',
      name: '深渊珠宝无工艺台直做（安睡之凝珠宝：T2生命 + 火焰抗性）',
      benchmarkLabel: '改造 + 增幅直接双词成型（严禁工艺台与元工艺锁词）',
      base: jewel, itemLevel: 84, variant, targets, specs,
      trials: 800,
      benchmarkExact: altRes.expectedChaos,
      benchmarkPolicy: {
        kind: 'alt-aug-regal', targetSpecs: specs, useAug: true, requireRegal: false
      }
    })
  }

  // =========================================================================
  // Case 12: Fractured Quiver (Non-Eldritch slot: Fractured Bow Dmg + Essence + Bench)
  // =========================================================================
  {
    const quiver = dataset.bases.find((b) => b.itemClass === 'Quiver' && b.allowedVariants.includes('fractured'))
    const qMods = dataset.modifiers.filter((m) => m.modifierProfileId === quiver.modifierProfileId)
    const bowDmg = qMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && /弓类技能伤害提高/.test(m.effectKey))
    const life = qMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const ias = qMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
    const critCraft = findCraftedOptionForBase(quiver, (m) => m.affixType === 'suffix' && /全域暴击率提高/.test(m.effectKey) && m.groupId !== ias.groupId)
    const variant = { kind: 'fractured', influences: [], fracturedTierId: bowDmg.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, quiver, 86, { modifier: bowDmg, minTierId: bowDmg.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, quiver, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, quiver, 86, { modifier: ias, minTierId: ias.tiers[1].id }),
      buildExplicitTargetEntry(dataset, quiver, 86, { modifier: critCraft.modifier, minTierId: critCraft.option.id, isCraftedOnSource: true })
    ]
    const specs = buildSpecs(quiver, 86, targets)
    const essForQuiver = specs[2].matchingEssences.find((e) => e.canReforgeRare)
    const hLifeQ = findHarvestReforge('life')
    const useEssQ = Boolean(essForQuiver)
    const benchmarkExact = calcBenchmarkJointRollExact({
      base: quiver, itemLevel: 86, variant, targetSpecs: specs, benchFinishSpecs: [specs[3]],
      rollKind: useEssQ ? 'essence' : 'harvest-reforge',
      essence: useEssQ ? essForQuiver : null,
      harvestTag: useEssQ ? null : 'life',
      harvestCost: useEssQ ? null : hLifeQ.cost,
      reqOpenS: 1
    })
    benchmarks.push({
      id: 'BM-12',
      name: '非古灵破裂箭袋（破裂T1弓伤 + T2生命 + T2攻速 + 工艺暴击率）',
      benchmarkLabel: useEssQ ? '热情精华洗出T2生命(留空后) + 工艺暴击率' : '花园生命重铸出T2生命+T2攻速(留空后) + 工艺暴击率',
      base: quiver, itemLevel: 86, variant, targets, specs,
      trials: 800,
      benchmarkExact,
      benchmarkPolicy: useEssQ
        ? {
            kind: 'joint-roll', rollKind: 'essence', essence: essForQuiver,
            targetSpecs: [specs[0], specs[1], specs[2]], reqOpenP: 0, reqOpenS: 1,
            finish: { benchSpecs: [specs[3]], usesMultimod: false }
          }
        : {
            kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'life', harvestCost: hLifeQ.cost,
            targetSpecs: [specs[0], specs[1], specs[2]], reqOpenP: 0, reqOpenS: 1,
            finish: { benchSpecs: [specs[3]], usesMultimod: false }
          }
    })
  }

  return benchmarks
}

test('12 组网上成熟 PoE 1 做装策略权威验证组：自动最优策略 100% 合法、解析与独立蒙特卡洛一致、且全部不劣于成熟策略', async () => {
  const benchmarks = await buildTwelveMatureBenchmarks()
  assert.equal(benchmarks.length, 12)

  const summaryRows = []

  for (const bm of benchmarks) {
    // 1. Verify benchmark strategy itself via independent Ground-Truth Monte Carlo
    const bmLegality = validatePolicyLegality(bm.benchmarkPolicy, dataset, bm.base, bm.itemLevel, bm.variant)
    assert.equal(bmLegality.legal, true, `[${bm.id}] 成熟验证策略自身必须合法: ${bmLegality.violations.join('; ')}`)

    const bmMc = simulatePolicyMonteCarlo(bm.benchmarkPolicy, {
      dataset, base: bm.base, itemLevel: bm.itemLevel, variant: bm.variant,
      targetSpecs: bm.specs, priceMap: prices, trials: bm.trials, seed: 1000 + benchmarks.indexOf(bm) * 37
    })
    assert.equal(bmMc.valid, true, `[${bm.id}] 成熟策略独立 MC 模拟失败: ${bmMc.error || ''}`)
    assert.equal(bmMc.illegalCount, 0, `[${bm.id}] 成熟策略独立 MC 出现非法动作`)
    assert.equal(bmMc.successRate, 1, `[${bm.id}] 成熟策略成品达标率必须为 100%`)

    // 2. Run Auto Optimal Path Solver (locked to same starting base variant for apples-to-apples comparison)
    const autoRes = await optimizeFinishedEquipment({
      mode: 'finished-item',
      baseId: bm.base.id,
      itemLevel: bm.itemLevel,
      variantMode: 'locked',
      variant: bm.variant,
      explicitTargets: bm.targets
    }, dataset, prices, { includePolicy: true, seed: 2026330 })

    assert.equal(autoRes.valid, true, `[${bm.id}] 自动求解器返回非法: ${JSON.stringify(autoRes.errors)}`)
    assert.ok(autoRes.plans.length >= 1, `[${bm.id}] 自动求解器未产出方案`)
    for (const plan of autoRes.plans) {
      assert.ok(plan.policy, `[${bm.id}] 禁止 policy: null 逃避校验 (方案: ${plan.name})`)
    }

    const topPlan = autoRes.plans[0]

    // 3. Validate legality & run INDEPENDENT Ground-Truth Monte Carlo on Auto Top-1 Strategy!
    const autoLegality = validatePolicyLegality(topPlan.policy, dataset, bm.base, bm.itemLevel, bm.variant)
    assert.equal(autoLegality.legal, true, `[${bm.id}] 自动最优策略违反 PoE1 规则: ${autoLegality.violations.join('; ')}`)

    const autoMc = simulatePolicyMonteCarlo(topPlan.policy, {
      dataset, base: bm.base, itemLevel: bm.itemLevel, variant: bm.variant,
      targetSpecs: bm.specs, priceMap: prices, trials: bm.trials, seed: 5000 + benchmarks.indexOf(bm) * 41
    })
    assert.equal(autoMc.valid, true, `[${bm.id}] 自动最优策略独立 MC 模拟失败: ${autoMc.error || ''}`)
    assert.equal(autoMc.illegalCount, 0, `[${bm.id}] 自动最优策略存在非法动作`)
    assert.equal(autoMc.successRate, 1, `[${bm.id}] 自动最优策略成品达标率必须为 100%`)

    // 4. Ground-Truth Consistency Check: Solver Exact Expected Cost MUST agree with Independent Monte Carlo!
    const mcTolerance = Math.max(3.5 * autoMc.stdErrChaos, autoMc.meanChaos * 0.12, 5)
    const exactVsMcDiff = Math.abs(topPlan.expectedChaos - autoMc.meanChaos)
    assert.ok(
      exactVsMcDiff <= mcTolerance,
      `[${bm.id}] 自动策略解析成本 (${topPlan.expectedChaos.toFixed(1)}c) 与独立 MC 均值 (${autoMc.meanChaos.toFixed(1)}c ± ${(1.96 * autoMc.stdErrChaos).toFixed(1)}c) 偏差过大！`
    )

    // 5. HARD DOMINANCE CONSTRAINT: Auto Strategy <= Mature Benchmark Strategy on Ground Truth!
    assert.ok(
      topPlan.expectedChaos <= bm.benchmarkExact * (1 + 1e-6),
      `[${bm.id}] 自动策略解析真值 (${topPlan.expectedChaos.toFixed(2)}c) 劣于成熟验证策略 (${bm.benchmarkExact.toFixed(2)}c)！自动: ${topPlan.name} vs 成熟: ${bm.benchmarkLabel}`
    )

    const combinedSe = Math.sqrt(autoMc.stdErrChaos ** 2 + bmMc.stdErrChaos ** 2)
    assert.ok(
      autoMc.meanChaos <= bmMc.meanChaos + Math.max(3 * combinedSe, bmMc.meanChaos * 0.05),
      `[${bm.id}] 自动策略 MC 实测 (${autoMc.meanChaos.toFixed(1)}c) 显著劣于成熟策略 MC (${bmMc.meanChaos.toFixed(1)}c)！`
    )

    const savingPct = ((bm.benchmarkExact - topPlan.expectedChaos) / Math.max(1e-6, bm.benchmarkExact)) * 100
    summaryRows.push({
      id: bm.id,
      name: bm.name,
      bmExact: bm.benchmarkExact.toFixed(1),
      bmMc: `${bmMc.meanChaos.toFixed(1)}±${(1.96 * bmMc.stdErrChaos).toFixed(1)}`,
      autoExact: topPlan.expectedChaos.toFixed(1),
      autoMc: `${autoMc.meanChaos.toFixed(1)}±${(1.96 * autoMc.stdErrChaos).toFixed(1)}`,
      saving: savingPct > 0.05 ? `-${savingPct.toFixed(1)}%` : '持平(0%)',
      autoRoute: topPlan.name
    })
  }

  console.log('\n================ 12 组成熟做装策略验证组 · 真值对比总表 ================')
  for (const r of summaryRows) {
    console.log(
      `${r.id} | 成熟解析=${r.bmExact}c (MC=${r.bmMc}c) | 自动解析=${r.autoExact}c (MC=${r.autoMc}c) | 优幅=${r.saving} | ${r.name}\n      自动路线: ${r.autoRoute}`
    )
  }
  console.log('=========================================================================\n')
})

// =========================================================================
// 10 组样本外盲测回归套件（FZ-01 .. FZ-10，含 FZ-08A/B）
// 强断言：全部返回方案 policy !== null、静态合法性通过、独立 MC 0 非法 100% 达标！
// =========================================================================
test('10 组盲审样本外回归（FZ-01..FZ-10）：零 policy:null、100% 合法可执行、物等前置拦截与双势力底价下界', async () => {
  const fzSummary = []

  const assertAllPlansValidAndMc = async (id, label, req, { priceMap = prices, trials = 300, skipMc = false, customAssert = null } = {}) => {
    const t0 = Date.now()
    const res = await optimizeFinishedEquipment(req, dataset, priceMap, { includePolicy: true, seed: 2026330 })
    const elapsed = Date.now() - t0
    assert.equal(res.valid, true, `[${id}] 求解失败: ${JSON.stringify(res.errors)}`)
    assert.ok(res.plans.length >= 1, `[${id}] 未产出任何方案`)
    for (const p of res.plans) {
      assert.ok(p.policy, `[${id}] 禁止 policy: null (方案: ${p.name})`)
    }
    const top = res.plans[0]
    const base = dataset.bases.find((b) => b.id === req.baseId)
    const evalVariant = top.startingVariant || req.variant || { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const leg = validatePolicyLegality(top.policy, dataset, base, req.itemLevel, evalVariant)
    assert.equal(leg.legal, true, `[${id}] Top-1 静态合法性失败: ${leg.violations.join('; ')}`)

    let mcText = 'skip'
    if (!skipMc) {
      const specs = req.explicitTargets.map((t) => resolveExplicitTargetSpec(dataset, base, req.itemLevel, t, priceMap))
      const mc = simulatePolicyMonteCarlo(top.policy, {
        dataset,
        base,
        itemLevel: req.itemLevel,
        variant: evalVariant,
        targetSpecs: specs,
        priceMap,
        baseCostChaos: top.baseCostChaos || 0,
        trials,
        seed: 9000 + fzSummary.length * 53
      })
      assert.equal(mc.valid, true, `[${id}] 独立 MC 失败: ${mc.error || JSON.stringify(mc.sampleErrors)}`)
      assert.equal(mc.illegalCount, 0, `[${id}] 独立 MC 非法动作数必须为 0: ${JSON.stringify(mc.sampleErrors)}`)
      assert.equal(mc.successRate, 1, `[${id}] 独立 MC 达标率必须为 100%`)
      const tol = Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.16, 8)
      assert.ok(
        Math.abs(top.expectedChaos - mc.meanChaos) <= tol,
        `[${id}] 解析 (${top.expectedChaos.toFixed(1)}c) 与 MC (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 偏差过大`
      )
      mcText = `${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c`
    }
    if (customAssert) customAssert(res, top)
    fzSummary.push(`${id} | ${elapsed}ms | 解析=${top.expectedChaos.toFixed(1)}c | MC=${mcText} | ${label} => ${top.name}`)
  }

  // FZ-01: 4-mod Ring (T2 Life + T2 Fire + T2 Cold + T3 Chaos)
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fire = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const cold = rMods.find((m) => m.source === 'natural' && m.tags.includes('cold') && m.tags.includes('resistance') && /冰霜抗性/.test(m.effectKey))
    const chaos = rMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    await assertAllPlansValidAndMc('FZ-01', '4词戒指(双抗+生命+混抗)', {
      mode: 'finished-item', baseId: ring.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[1].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: cold, minTierId: cold.tiers[1].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: chaos, minTierId: chaos.tiers[2].id })
      ]
    }, { trials: 300 })
  }

  // FZ-02: Shaper Body Armour (Shaper suffix + T2 Life + T2 Fire Res) — MUST forbid Eldritch & Harvest Aug!
  {
    const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('str_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === body.modifierProfileId)
    const shaperMod = bMods.find((m) => m.source === 'natural' && m.influences?.includes('shaper') && m.affixType === 'suffix' && m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0))
    const shaperTier = shaperMod.tiers.find((t) => t.requiredLevel <= 86 && t.weight > 0)
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fire = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    await assertAllPlansValidAndMc('FZ-02', '塑界势力胸甲(严禁古灵/增删)', {
      mode: 'finished-item', baseId: body.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, body, 86, { modifier: shaperMod, minTierId: shaperTier.id }),
        buildExplicitTargetEntry(dataset, body, 86, { modifier: life, minTierId: life.tiers[1].id }),
        buildExplicitTargetEntry(dataset, body, 86, { modifier: fire, minTierId: fire.tiers[1].id })
      ]
    }, {
      trials: 250,
      customAssert: (res) => {
        for (const p of res.plans) {
          assert.ok(!/古灵|先加后删/.test(p.name), `[FZ-02] 塑界装备绝不允许古灵或花园先加后删: ${p.name}`)
        }
      }
    })
  }

  // FZ-03: 6-mod Full Ring — P1-1 ilvl 84 MUST return valid:false code:'tier_unavailable', ilvl 86 MUST succeed!
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const mana = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大魔力')
    const es = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大能量护盾')
    const fire = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const cold = rMods.find((m) => m.source === 'natural' && m.tags.includes('cold') && m.tags.includes('resistance') && /冰霜抗性/.test(m.effectKey))
    const chaos = rMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const highReqMod = [life, mana, es, fire, cold, chaos].find((m) => m.tiers[0].requiredLevel > 82)
    const lowIlvl = Math.max(60, highReqMod.tiers[0].requiredLevel - 2)
    const targets6 = [life, mana, es, fire, cold, chaos].map((m) => buildExplicitTargetEntry(dataset, ring, 86, { modifier: m, minTierId: m.tiers[0].id }))

    const lowRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: ring.id, itemLevel: lowIlvl, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: targets6
    }, dataset, prices, { includePolicy: true })
    assert.equal(lowRes.valid, false, `[FZ-03] ilvl ${lowIlvl} 选高于物等的 T1 词缀必须返回 valid: false`)
    assert.ok(lowRes.errors.some((e) => e.code === 'tier_unavailable'), `[FZ-03] 必须返回 code: 'tier_unavailable'，实得: ${JSON.stringify(lowRes.errors)}`)

    await assertAllPlansValidAndMc('FZ-03', '6词全满T1戒指(ilvl86)', {
      mode: 'finished-item', baseId: ring.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: targets6
    }, { skipMc: true }) // 6x T1 natural hit rate ~1e-8, static legality & non-null policy verified!
  }

  // FZ-04: High-PDPS 1H Axe (T2 %Phys + T2 Hybrid Phys + T2 Flat Phys)
  {
    const axe = dataset.bases.find((b) => b.itemClass === 'OneHandAxe' && b.allowedVariants.includes('normal'))
    const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === axe.modifierProfileId)
    const pctPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '物理伤害提高 #%')
    const hybPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey.includes('物理伤害提高 #%') && m.effectKey.includes('命中值'))
    const flatPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && /附加 # - # 基础物理伤害/.test(m.effectKey))
    await assertAllPlansValidAndMc('FZ-04', '物理大伤单手斧(3前缀)', {
      mode: 'finished-item', baseId: axe.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, axe, 86, { modifier: pctPhys, minTierId: pctPhys.tiers[1].id }),
        buildExplicitTargetEntry(dataset, axe, 86, { modifier: hybPhys, minTierId: hybPhys.tiers[1].id }),
        buildExplicitTargetEntry(dataset, axe, 86, { modifier: flatPhys, minTierId: flatPhys.tiers[1].id })
      ]
    }, { skipMc: true }) // ~1e-5 joint hit rate; static legality & non-null policy verified
  }

  // FZ-05: Large Cluster Jewel 2-mod (No bench/metacraft allowed!)
  {
    const cluster = dataset.bases.find((b) => b.itemClass === 'Jewel' && /星团/.test(b.name))
      || dataset.bases.find((b) => b.itemClass === 'Jewel')
    const cMods = dataset.modifiers.filter((m) => m.modifierProfileId === cluster.modifierProfileId && m.source === 'natural' && m.tiers.some((t) => t.requiredLevel <= 84 && t.weight > 0))
    const pMod = cMods.find((m) => m.affixType === 'prefix')
    const sMod = cMods.find((m) => m.affixType === 'suffix' && m.groupId !== pMod.groupId)
    await assertAllPlansValidAndMc('FZ-05', '星团/普通珠宝2词(禁工艺/元工艺)', {
      mode: 'finished-item', baseId: cluster.id, itemLevel: 84, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, cluster, 84, { modifier: pMod, minTierId: pMod.tiers.find((t) => t.requiredLevel <= 84 && t.weight > 0).id }),
        buildExplicitTargetEntry(dataset, cluster, 84, { modifier: sMod, minTierId: sMod.tiers.find((t) => t.requiredLevel <= 84 && t.weight > 0).id })
      ]
    }, {
      trials: 400,
      customAssert: (res) => {
        for (const p of res.plans) {
          assert.ok(!/工艺|多大师|锁前|锁后/.test(p.name), `[FZ-05] 珠宝绝不允许工艺台/元工艺: ${p.name}`)
        }
      }
    })
  }

  // FZ-06: +2 Fire Wand (+1 All Spell + +1 Fire Spell)
  {
    const wand = dataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const wMods = dataset.modifiers.filter((m) => m.modifierProfileId === wand.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix')
    const allSpell = wMods.find((m) => /所有法术.*技能石等级/.test(m.effectKey))
    const fireSpell = wMods.find((m) => /所有火焰法术.*技能石等级/.test(m.effectKey))
    await assertAllPlansValidAndMc('FZ-06', '双+1火焰法杖', {
      mode: 'finished-item', baseId: wand.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, wand, 86, { modifier: allSpell, minTierId: allSpell.tiers[0].id }),
        buildExplicitTargetEntry(dataset, wand, 86, { modifier: fireSpell, minTierId: fireSpell.tiers[0].id })
      ]
    }, { trials: 120 })
  }

  // FZ-07: P0-3 REGRESSION! 5-mod Dex Boots (30% MS + T2 Life + T1 Suppress + Fire Res + Chaos Res)
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const ms = bMods.find((m) => m.source === 'natural' && m.effectKey === '移动速度加快 #%')
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const fire = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const chaos = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const ms30 = ms.tiers.find((t) => t.values?.[0]?.min === 30) || ms.tiers[1]
    await assertAllPlansValidAndMc('FZ-07', 'P0-3回归:5词敏捷鞋(30%移速+T2生命+T1法压+双抗)', {
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: ms, minTierId: ms30.id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: life, minTierId: life.tiers[1].id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id })
      ]
    }, { trials: 180 })
  }

  // FZ-08A & FZ-08B: D/C Sensitivity Toggle (Bench 2D Lock vs Wild Bristle Matron)
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const chaos = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fire = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const veiledMs = bMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度加快/.test(m.effectKey) && /猛攻/.test(m.effectKey))
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const lifeT5 = life.tiers.find((t) => t.tier === 5) || life.tiers[4]
    const req = {
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: veiledMs, minTierId: veiledMs.tiers[0].id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: life, minTierId: lifeT5.id })
      ]
    }
    const pCheapDiv = { ...prices, 'currency:divine': 100, 'beast:wild-bristle-matron': 160 }
    await assertAllPlansValidAndMc('FZ-08A', 'D/C敏感性(1D=100C,母兽=160C→2D工艺锁)', req, {
      priceMap: pCheapDiv, trials: 250,
      customAssert: (_res, top) => assert.ok(!/母兽/.test(top.name), `[FZ-08A] 廉价神圣石下应切回工艺台锁而非母兽: ${top.name}`)
    })
    const pExpDiv = { ...prices, 'currency:divine': 250, 'beast:wild-bristle-matron': 75 }
    await assertAllPlansValidAndMc('FZ-08B', 'D/C敏感性(1D=250C,母兽=75C→母兽锁后)', req, {
      priceMap: pExpDiv, trials: 250,
      customAssert: (_res, top) => assert.ok(/母兽/.test(top.name), `[FZ-08B] 高价神圣石下应自动切荒野鬃毛母兽锁后: ${top.name}`)
    })
  }

  // FZ-09: Synthesised ES Body Armour (MUST forbid Eldritch!)
  {
    const esBody = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.tags.includes('int_armour') && !b.tags.includes('str_armour') && !b.tags.includes('dex_armour'))
    const eMods = dataset.modifiers.filter((m) => m.modifierProfileId === esBody.modifierProfileId)
    const flatEs = eMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大能量护盾')
    const pctEs = eMods.find((m) => m.source === 'natural' && m.effectKey === '该装备的能量护盾提高 #%')
    const intMod = eMods.find((m) => m.source === 'natural' && m.effectKey === '+# 智慧')
    await assertAllPlansValidAndMc('FZ-09', '追忆智甲(严禁古灵)', {
      mode: 'finished-item', baseId: esBody.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'synthesized', influences: [], fracturedTierId: null, implicits: ['能量护盾上限提高 8%'] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, esBody, 86, { modifier: flatEs, minTierId: flatEs.tiers[1].id }),
        buildExplicitTargetEntry(dataset, esBody, 86, { modifier: pctEs, minTierId: pctEs.tiers[1].id }),
        buildExplicitTargetEntry(dataset, esBody, 86, { modifier: intMod, minTierId: intMod.tiers[1].id })
      ]
    }, {
      trials: 250,
      customAssert: (res) => {
        for (const p of res.plans) {
          assert.ok(!/古灵/.test(p.name), `[FZ-09] 追忆装备绝不允许使用古灵通货: ${p.name}`)
        }
      }
    })
  }

  // FZ-10: P1-3 REGRESSION! Dual-Influence Boots (Hunter Tailwind + Redeemer Elusive) — MUST NOT get beaten by 0C free dual base!
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const tailwind = bMods.find((m) => m.influences?.includes('hunter') && /提速尾流/.test(m.effectKey) && m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0))
    const elusive = bMods.find((m) => m.influences?.includes('redeemer') && /灵巧/.test(m.effectKey) && m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0))
    const twTier = tailwind.tiers.find((t) => t.requiredLevel <= 86 && t.weight > 0)
    const elTier = elusive.tiers.find((t) => t.requiredLevel <= 86 && t.weight > 0)
    await assertAllPlansValidAndMc('FZ-10', 'P1-3回归:双势力觉醒鞋(尾流+灵巧)', {
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'auto',
      variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: tailwind, minTierId: twTier.id }),
        buildExplicitTargetEntry(dataset, boots, 86, { modifier: elusive, minTierId: elTier.id })
      ]
    }, {
      trials: 250,
      customAssert: (_res, top) => {
        assert.ok(
          top.expectedChaos >= prices['currency:awakeners-orb'],
          `[FZ-10] 未手填底材价时双势力鞋总价 (${top.expectedChaos.toFixed(1)}c) 不得低于觉醒者之石底价 (${prices['currency:awakeners-orb']}c)`
        )
      }
    })
  }

  console.log('\n================ 10 组样本外盲测回归 (FZ-01..FZ-10) ================')
  for (const line of fzSummary) console.log(line)
  console.log('===================================================================\n')
})

// =========================================================================
// 3 组盲审定向攻防探针（Probe A / Probe B / Probe C）+ P1-4 珠宝手动花园回归
// =========================================================================
test('3 组盲审定向攻防探针（P0-1 占坑拦截 / P0-4 加密污染重启 / P0-2 古灵收尾冲突）与 P1-4 珠宝手动花园', async () => {
  // Probe A (P0-1): 50,000-trial strict PoE 1 Harvest Fire Reforge + Res Swap MC on BM-01 Ring
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fire = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const specs = buildSpecs(ring, 86, [
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: fire, minTierId: fire.tiers[1].id })
    ])
    const swapOpt = evaluateResistanceSwapOption(dataset, ring, 86, variant, specs[1], new Set([specs[0].groupId]), prices)
    const resSwapPlan = { ...swapOpt, targetSpec: specs[1] }
    const empty = { prefixes: [], suffixes: [] }
    const mainPool = eligibleModifierTiers(dataset, ring, 86, variant, empty, { sources: ['natural'] })
    const firePool = eligibleModifierTiers(dataset, ring, 86, variant, empty, { sources: ['natural'], tag: 'fire' })
    const dp = computeExactRareRollDistribution({
      maxP: 3, maxS: 3, mainPool, tagPool: firePool,
      targetSpecs: specs, reqOpenP: 0, reqOpenS: 1, resSwapPlan
    })
    const hFire = findHarvestReforge('fire')
    const probePolicy = {
      kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'fire', harvestCost: hFire.cost,
      targetSpecs: specs, reqOpenP: 0, reqOpenS: 1, resSwapPlan
    }
    const mc = simulatePolicyMonteCarlo(probePolicy, {
      dataset, base: ring, itemLevel: 86, variant, targetSpecs: specs, priceMap: prices, trials: 1200, seed: 202601
    })
    assert.equal(mc.illegalCount, 0, '[Probe A] 严格 PoE1 转抗 MC 非法双火抗必须为 0')
    assert.equal(mc.successRate, 1)
    const dpAttempts = 1 / dp.pHitClean
    const hCost = priceCostList(hFire.cost, prices).totalChaos
    const swapCost = priceCostList(swapOpt.siblings[0].convertCost, prices).totalChaos
    const swapShare = [...(dp.swapSharesByElement?.values?.() ?? [])].reduce((a, b) => a + b, 0)
    const dpChaos = prices['currency:alchemy'] + dpAttempts * hCost + swapShare * swapCost
    assert.ok(
      Math.abs(dpChaos - mc.meanChaos) <= Math.max(3.5 * mc.stdErrChaos, dpChaos * 0.08),
      `[Probe A] P0-1 严格转抗 DP (${dpChaos.toFixed(1)}c) 必须与严格 MC (${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c) 一致`
    )
    console.log(`[Probe A · P0-1] 严格占坑拦截 DP=${dpChaos.toFixed(1)}c vs MC=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c, 非法双火抗=0`)
  }

  // Probe B (P0-4): 2-suffix Fractured Boots + Locked Veiled Chaos (openFirst > 0 -> 50% firstSide pollute + zero restart crashes!)
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const chaos = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const veiledMs = bMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度加快/.test(m.effectKey) && /猛攻/.test(m.effectKey))
    const variant = { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: veiledMs, minTierId: veiledMs.tiers[0].id })
    ]
    const specs = buildSpecs(boots, 86, targets)
    const vcMetrics = computeExactVeiledChaosMetrics({
      dataset, base: boots, itemLevel: 86, variant, firstSide: 'suffix', firstSideCount: 2,
      secondSideFracCount: 0, veiledTarget: specs[2], reqOpenSecondAfter: 0, priceMap: prices
    })
    assert.equal(vcMetrics.pFirstSidePollute, 0.5, '[Probe B] openFirst > 0 时 pFirstSidePollute 必须精确为 0.5')

    const essEnvy = specs[1].matchingEssences.find((e) => e.canReforgeRare)
    const policy = {
      kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [specs[0], specs[1]],
      stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: essEnvy, targetSpecs: [specs[0], specs[1]] },
      stage2: {
        mode: 'locked-veiled-chaos', lockKind: 'bench-lock', lockMetaId: 'lock-2-suffixes',
        veiledTarget: specs[2], blockCraft: vcMetrics.unveilOpt.blockCraft, reqOpenAfter: 0, useEldritchUnbrick: true
      }
    }
    const mc = simulatePolicyMonteCarlo(policy, {
      dataset, base: boots, itemLevel: 86, variant, targetSpecs: specs, priceMap: prices, trials: 400, seed: 202604
    })
    assert.equal(mc.illegalCount, 0, `[Probe B] 破裂底外层重启绝不能降魔法报错: ${JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.successRate, 1)
    console.log(`[Probe B · P0-4] openFirst>0 pFirstSidePollute=0.5, 400次闭环重启MC=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c, illegalCount=0`)
  }

  // Probe C (P0-2): Eldritch Dex Gloves (Fractured T1 IAS + T2 Chaos + T2 Fire + T2 Evasion% + Bench Life) -> 500-trial MC 0 conflicts!
  {
    const gloves = dataset.bases.find((b) => b.itemClass === 'Gloves' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const gMods = dataset.modifiers.filter((m) => m.modifierProfileId === gloves.modifierProfileId)
    const ias = gMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
    const chaos = gMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fire = gMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const pctEv = gMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && /该装备的闪避值提高 #%/.test(m.effectKey) && !/晕眩|生命/.test(m.effectKey))
    const life = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const lifeBenchTier = life.tiers.find((t) => t.values?.[0]?.max <= 70 && t.values?.[0]?.min >= 50) || life.tiers[4]
    const variant = { kind: 'fractured', influences: [], fracturedTierId: ias.tiers[0].id, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: ias, minTierId: ias.tiers[0].id, isFracturedOnSource: true }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: pctEv, minTierId: pctEv.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: life, minTierId: lifeBenchTier.id })
    ]
    const res = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: gloves.id, itemLevel: 86, variantMode: 'locked', variant, explicitTargets: targets
    }, dataset, prices, { includePolicy: true, seed: 2026330 })
    assert.equal(res.valid, true)
    assert.ok(res.plans.length >= 1 && res.plans[0].policy)
    const specs = buildSpecs(gloves, 86, targets)
    const mc = simulatePolicyMonteCarlo(res.plans[0].policy, {
      dataset, base: gloves, itemLevel: 86, variant, targetSpecs: specs, priceMap: prices, trials: 500, seed: 202602
    })
    assert.equal(mc.illegalCount, 0, `[Probe C] 古灵 Stage 2 + 工艺生命收尾绝不能发生 ModGroup 冲突: ${JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.successRate, 1)
    console.log(`[Probe C · P0-2] 古灵手套收尾冲突根治: 解析=${res.plans[0].expectedChaos.toFixed(1)}c vs 500次MC=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c, illegalCount=0`)
  }

  // P1-4: Manual Harvest on AbyssJewel MUST allow reforge_tag & convert_resistance, while blocking quality_enchant / reforge_influence
  {
    const abyss = dataset.bases.find((b) => b.itemClass === 'AbyssJewel')
    const session = createManualSession(dataset, { baseId: abyss.id, itemLevel: 84, rarity: 'rare', seed: 202614 })
    const rng = createSeededRandom(202614)
    const reforgeLife = findHarvestReforge('life')
    const r1 = executeManualHarvestCraft(dataset, session, reforgeLife.id)
    assert.ok(r1?.session?.state?.prefixes?.length + r1?.session?.state?.suffixes?.length >= 3, '[P1-4] 手动模拟应对深渊珠宝放行花园标签重铸')

    const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === abyss.modifierProfileId)
    const fireMod = aMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const sessionRes = structuredClone(session)
    sessionRes.state.prefixes = []
    sessionRes.state.suffixes = [rolledAffix(fireMod, fireMod.tiers[0], rng)]
    const convertF2C = dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === 'convert_resistance' && c.params?.fromTag === 'fire' && c.params?.toTag === 'cold')
    const r2 = executeManualHarvestCraft(dataset, sessionRes, convertF2C.id)
    assert.ok(r2?.session?.state?.suffixes?.some((a) => a.groupId === 'ColdResistance'), '[P1-4] 手动模拟应对深渊珠宝放行花园元素转抗')

    const qualCraft = dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === 'quality_enchant')
    if (qualCraft) {
      assert.throws(() => executeManualHarvestCraft(dataset, session, qualCraft.id), '[P1-4] 深渊珠宝仍应禁止品质附魔')
    }
  }
})

// =========================================================================
// 主人三大核心架构原则专项回归：
//   E1: 剪贴板工艺词转普通 + 双行隐匿移速猛攻合并 (P2-4 + 纠偏1)
//   E2: 多可工艺目标「缺什么补什么」动态收尾严格优于锁定单一工艺词
//   E3: 破裂词缀平等参与全成本PK（更贵不用破裂 vs 更省自动1/4破溃宝珠自敲闭环MC）
//   E4: 全来源解耦·只认效果（剥离冗余势力解锁白底/精华/古灵 + 单槽双抗工艺收尾）
// =========================================================================
test('主人顶层原则专项验证（工艺转普通+缺什么补什么+破裂全成本PK+全来源解耦只认效果）', async () => {
  // E1: Pasting CN 86 Slink Boots with {crafted} +65 Life + two-line Veiled MS/Onslaught + Fractured Suppress
  {
    const cnBootsText = [
      '物品类别: 鞋子',
      '稀 有 度: 稀有',
      '魔魂 迷踪',
      '迷踪短靴',
      '--------',
      '闪避值: 246',
      '--------',
      '物品等级: 86',
      '--------',
      '法术伤害压制率 +14% (fractured)',
      '移动速度加快 30%',
      '近期内你若击杀敌人，则有 30% 的几率获得猛攻',
      '+44% 火焰抗性',
      '+30% 混沌抗性',
      '+65 最大生命 (crafted)'
    ].join('\n')

    const parsed = parseFinishedItemTarget(dataset, cnBootsText)
    assert.equal(parsed.unmappedLines.length, 0, `[E1] 双行隐匿移速猛攻必须合并匹配且 0 未映射行，实得: ${JSON.stringify(parsed.unmappedLines)}`)
    const veiledTarget = parsed.explicitTargets.find((t) => /猛攻/.test(t.text) && /移动速度/.test(t.text))
    assert.ok(veiledTarget, '[E1] 必须合并识别双行隐匿移速猛攻词缀')
    const lifeTarget = parsed.explicitTargets.find((t) => /最大生命/.test(t.text))
    assert.ok(lifeTarget, '[E1] 必须识别最大生命目标')
    assert.equal(lifeTarget.source, 'natural', '[E1] 粘贴的 {crafted} +65 最大生命应转为普通自然基础词缀')
    assert.equal(lifeTarget.isCraftedOnSource, false, '[E1] 普通可工艺词缀不得锁死 isCraftedOnSource')
    assert.equal(lifeTarget.canBenchCraft, true, '[E1] 当前阈值下应标记可工艺收尾')
    assert.ok(lifeTarget.tierNumber <= 6, `[E1] 应匹配真实自然 T5/T6 而非伪 T10，实得 T${lifeTarget.tierNumber}`)
    console.log(`[E1] 剪贴板迷踪短靴: unmapped=0, 生命映射为自然 ${lifeTarget.tierName}(canBenchCraft=true), 隐匿双行合并成功`)
  }

  // E2: Multi-benchable "缺什么补什么" strictly dominates locking a single bench mod + matches MC!
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fire = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const cold = rMods.find((m) => m.source === 'natural' && m.tags.includes('cold') && m.tags.includes('resistance') && /冰霜抗性/.test(m.effectKey))
    // Pick tiers all satisfiable by Ring bench craft (Life <=55 -> T5 40-54; Fire/Cold <=28% -> T6 18-23%)
    const lifeBenchT = life.tiers.find((t) => t.values?.[0]?.max <= 55 && t.values?.[0]?.min >= 35) || life.tiers[4]
    const fireBenchT = fire.tiers.find((t) => t.values?.[0]?.max <= 28 && t.values?.[0]?.min >= 18) || fire.tiers[5]
    const coldBenchT = cold.tiers.find((t) => t.values?.[0]?.max <= 28 && t.values?.[0]?.min >= 18) || cold.tiers[5]
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: lifeBenchT.id }),
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: fire, minTierId: fireBenchT.id }),
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: cold, minTierId: coldBenchT.id })
    ]
    const specs = buildSpecs(ring, 86, targets)
    assert.ok(specs.every((s) => s.qualifyingBenchOption?.pricedValid), '[E2] 三条目标词缀均应满足工艺台收尾门槛')

    // Compare best fixed-single-bench Harvest Life vs dynamic opportunistic Harvest Life
    const hLife = findHarvestReforge('life')
    const fixedCosts = [0, 1, 2].map((bIdx) => {
      const core = specs.filter((_, idx) => idx !== bIdx)
      const bench = specs[bIdx]
      return calcBenchmarkJointRollExact({
        base: ring, itemLevel: 86, variant, targetSpecs: specs, benchFinishSpecs: [bench],
        rollKind: 'harvest-reforge', harvestTag: 'life', harvestCost: hLife.cost,
        reqOpenP: bench.affixType === 'prefix' ? 1 : 0,
        reqOpenS: bench.affixType === 'suffix' ? 1 : 0
      })
    })
    const bestFixedHarvest = Math.min(...fixedCosts)

    const autoRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: ring.id, itemLevel: 86, variantMode: 'locked', variant, explicitTargets: targets
    }, dataset, prices, { includePolicy: true, seed: 2026330 })
    assert.equal(autoRes.valid, true)
    const top = autoRes.plans[0]
    assert.ok(top.policy, '[E2] 动态收尾最优方案必须含可执行 policy')
    assert.ok(
      top.expectedChaos < bestFixedHarvest,
      `[E2] 缺什么补什么动态收尾 (${top.expectedChaos.toFixed(2)}c) 必须严格优于锁死单一工艺词的固定路线 (${bestFixedHarvest.toFixed(2)}c)`
    )
    const mc = simulatePolicyMonteCarlo(top.policy, {
      dataset, base: ring, itemLevel: 86, variant, targetSpecs: specs, priceMap: prices, trials: 1500, seed: 202622
    })
    assert.equal(mc.illegalCount, 0)
    assert.equal(mc.successRate, 1)
    assert.ok(
      Math.abs(top.expectedChaos - mc.meanChaos) <= Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.1, 2),
      `[E2] 动态收尾解析 (${top.expectedChaos.toFixed(2)}c) 与 MC (${mc.meanChaos.toFixed(2)}±${(1.96 * mc.stdErrChaos).toFixed(2)}c) 必须一致`
    )
    console.log(`[E2 · 缺什么补什么] 动态自动=${top.expectedChaos.toFixed(2)}c (MC=${mc.meanChaos.toFixed(2)}±${(1.96 * mc.stdErrChaos).toFixed(2)}c) vs 锁死单工艺=${bestFixedHarvest.toFixed(2)}c (${top.name})`)
  }

  // E3a: Medium-difficulty item with {fractured} in auto mode (NO free fractured base) -> MUST reject expensive 4x Fracturing Orb and pick Clean Base!
  {
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('fractured'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fire = rMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const chaos = rMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const res = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: ring.id, itemLevel: 86, variantMode: 'auto',
      variant: { kind: 'fractured', influences: [], fracturedTierId: life.tiers[1].id, implicits: [] },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[1].id, isFracturedOnSource: true }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: chaos, minTierId: chaos.tiers[2].id })
      ]
    }, dataset, prices, { includePolicy: true })
    assert.equal(res.valid, true)
    assert.equal(res.plans[0].startingVariant.kind, 'normal', `[E3a] 破裂更贵时必须自动放弃破裂走普通白底起手，实得: ${res.plans[0].startingVariant.kind} (${res.plans[0].name})`)
    assert.ok(
      ['clean', 'recombine-unpredictable', 'recombine-predictable'].includes(res.plans[0].startingVariant.acquisitionMode),
      `[E3a] 破裂更贵时必须自动放弃破裂走白底直做或白底重铸台，实得: ${res.plans[0].startingVariant.acquisitionMode} (${res.plans[0].name})`
    )
    console.log(`[E3a · 破裂更贵不用破裂] 自动选择白底起手=${res.plans[0].expectedChaos.toFixed(1)}c (< 4x破溃宝珠 ${4 * prices['currency:fracturing']}c, ${res.plans[0].name})`)
  }

  // E3b: Hard multi-mod item where clean roll is MUCH more expensive than 4x Fracturing Orb -> MUST auto-select 1/4 Self-Fracture + match full-loop MC!
  {
    const axe = dataset.bases.find((b) => b.itemClass === 'OneHandAxe' && b.allowedVariants.includes('fractured'))
    const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === axe.modifierProfileId)
    const pctPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '物理伤害提高 #%')
    const hybPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey.includes('物理伤害提高 #%') && m.effectKey.includes('命中值'))
    const flatPhys = aMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && /附加 # - # 基础物理伤害/.test(m.effectKey))
    const targets = [
      buildExplicitTargetEntry(dataset, axe, 86, { modifier: pctPhys, minTierId: pctPhys.tiers[1].id }),
      buildExplicitTargetEntry(dataset, axe, 86, { modifier: hybPhys, minTierId: hybPhys.tiers[1].id }),
      buildExplicitTargetEntry(dataset, axe, 86, { modifier: flatPhys, minTierId: flatPhys.tiers[1].id })
    ]
    const res = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: axe.id, itemLevel: 86, variantMode: 'auto',
      baseCostOverrides: { cleanBaseChaos: 20 },
      explicitTargets: targets
    }, dataset, prices, { includePolicy: true })
    assert.equal(res.valid, true)
    const specs = buildSpecs(axe, 86, targets)
    // 低白底价 (20C) 下：拓扑 1 的 3P 2+2 递归重铸台合法击败 1/4 自敲破溃，同时验证 600 次独立 MC 0 非法且成本收敛，原 self-fracture 仍位于候选前列且严格优于白底直做
    const lowBaseTop = res.plans[0]
    assert.equal(lowBaseTop.startingVariant.acquisitionMode, 'recombine-unpredictable', `[E3b-低白底价] 20C 白底时 3P 递归重铸应自动夺冠，实得: ${lowBaseTop.startingVariant.acquisitionMode} (${lowBaseTop.name})`)
    const lowBaseLeg = validatePolicyLegality(lowBaseTop.policy, dataset, axe, 86, lowBaseTop.startingVariant)
    assert.equal(lowBaseLeg.legal, true, `[E3b-低白底价] 递归重铸 Top-1 合法性失败: ${lowBaseLeg.violations.join('; ')}`)
    const lowBaseMc = simulatePolicyMonteCarlo(lowBaseTop.policy, {
      dataset, base: axe, itemLevel: 86, variant: lowBaseTop.startingVariant, targetSpecs: specs, priceMap: prices, baseCostChaos: lowBaseTop.baseCostChaos, trials: 600, seed: 202631
    })
    assert.equal(lowBaseMc.illegalCount, 0)
    assert.equal(lowBaseMc.successRate, 1)
    assert.ok(
      Math.abs(lowBaseTop.expectedChaos - lowBaseMc.meanChaos) <= Math.max(3.5 * lowBaseMc.stdErrChaos, lowBaseMc.meanChaos * 0.1, 2),
      `[E3b-低白底价] 递归重铸解析 (${lowBaseTop.expectedChaos.toFixed(1)}c) 与 MC (${lowBaseMc.meanChaos.toFixed(1)}±${(1.96 * lowBaseMc.stdErrChaos).toFixed(1)}c) 必须一致`
    )
    const lowBaseSf = res.plans.find((p) => p.startingVariant?.acquisitionMode === 'self-fracture')
    assert.ok(lowBaseSf, '[E3b-低白底价] 原 1/4 破溃自敲路线仍应保留在候选前列')
    assert.ok(lowBaseTop.expectedChaos < lowBaseSf.expectedChaos, '[E3b-低白底价] 递归重铸 Top-1 必须严格便宜于 1/4 自敲破溃')

    // 高白底价 (150C) 下：重铸台多底材损耗放大，求解器必须严格自动选择 1/4 破溃自敲路线夺冠
    const highBaseRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: axe.id, itemLevel: 86, variantMode: 'auto',
      baseCostOverrides: { cleanBaseChaos: 150 },
      explicitTargets: targets
    }, dataset, prices, { includePolicy: true })
    assert.equal(highBaseRes.valid, true)
    const top = highBaseRes.plans[0]
    assert.equal(top.startingVariant.acquisitionMode, 'self-fracture', `[E3b-高白底价] 高白底价 3 前缀物理斧应自动发现 1/4 破溃自敲路线，实得: ${top.startingVariant.acquisitionMode} (${top.name})`)
    assert.equal(top.policy?.kind, 'self-fracture', '[E3b] 自制破溃方案必须带有完整 self-fracture 可执行 policy')
    const leg = validatePolicyLegality(top.policy, dataset, axe, 86, top.startingVariant)
    assert.equal(leg.legal, true, `[E3b] self-fracture 合法性失败: ${leg.violations.join('; ')}`)
    const cleanBest = highBaseRes.plans.find((p) => p.startingVariant?.acquisitionMode === 'clean')
    assert.ok(!cleanBest || top.expectedChaos < cleanBest.expectedChaos, '[E3b] 自敲破溃总成本必须严格低于白底直做')
    // Verify self-fracture Stage 0 + post-fracture full closed-loop MC on a fast 2-mod self-fracture scenario (so 400 trials run in <2s!)
    const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('fractured'))
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
    const life = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const chaos = rMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const cheapFracPrices = { ...prices, 'currency:fracturing': 25 }
    const sfRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: ring.id, itemLevel: 86, variantMode: 'auto',
      baseCostOverrides: { cleanBaseChaos: 5 },
      explicitTargets: [
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[0].id }),
        buildExplicitTargetEntry(dataset, ring, 86, { modifier: chaos, minTierId: chaos.tiers[0].id })
      ]
    }, dataset, cheapFracPrices, { includePolicy: true })
    const sfPlan = sfRes.plans.find((p) => p.policy?.kind === 'self-fracture')
    assert.ok(sfPlan, '[E3b] 应产出可闭环 MC 校验的 self-fracture 方案')
    const sfSpecs = buildSpecs(ring, 86, [
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: life, minTierId: life.tiers[0].id }),
      buildExplicitTargetEntry(dataset, ring, 86, { modifier: chaos, minTierId: chaos.tiers[0].id })
    ])
    const sfMc = simulatePolicyMonteCarlo(sfPlan.policy, {
      dataset, base: ring, itemLevel: 86, variant: sfPlan.startingVariant,
      targetSpecs: sfSpecs, priceMap: cheapFracPrices, trials: 400, seed: 202633
    })
    assert.equal(sfMc.illegalCount, 0, `[E3b] 自制破溃闭环 MC 非法动作必须为 0: ${JSON.stringify(sfMc.sampleErrors)}`)
    assert.equal(sfMc.successRate, 1)
    assert.ok(
      Math.abs(sfPlan.expectedChaos - sfMc.meanChaos) <= Math.max(3.5 * sfMc.stdErrChaos, sfMc.meanChaos * 0.14, 10),
      `[E3b] 自制破溃解析 (${sfPlan.expectedChaos.toFixed(1)}c) 必须与含 75% 毁胚重开闭环 MC (${sfMc.meanChaos.toFixed(1)}±${(1.96 * sfMc.stdErrChaos).toFixed(1)}c) 一致`
    )
    console.log(`[E3b · 自制破溃闭环] 高难斧自动选自敲=${top.expectedChaos.toFixed(0)}c; 闭环校验解析=${sfPlan.expectedChaos.toFixed(1)}c vs 75%毁胚MC=${sfMc.meanChaos.toFixed(1)}±${(1.96 * sfMc.stdErrChaos).toFixed(1)}c`)
  }

  // E4: Effect-First, Source-Agnostic Unification!
  // E4a-1: Redundant Shaper base stripped -> unlocks Normal + Eldritch currency (strictly cheaper than Locked Shaper!)
  // E4a-2: Multi-source Avoid Elemental Ailments 32% (Essence of Loathing on Normal vs Shaper natural pool) -> Auto ALWAYS <= min(Normal, Shaper)!
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const chaos = bMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fire = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const ms = bMods.find((m) => m.source === 'natural' && m.effectKey === '移动速度加快 #%')
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const ms30 = ms.tiers.find((t) => t.values?.[0]?.min === 30) || ms.tiers[1]
    const lifeT5 = life.tiers.find((t) => t.tier === 5) || life.tiers[4]

    // E4a-1: Pasted Shaper boots where all checked targets are normal effects -> MUST strip Shaper and unlock Eldritch!
    const redundantTargets = [
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: ms, minTierId: ms30.id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: life, minTierId: lifeT5.id })
    ]
    const autoCleanRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'auto',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: redundantTargets
    }, dataset, prices, { includePolicy: true })
    const lockedShaperRes = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: redundantTargets
    }, dataset, prices, { includePolicy: true })
    assert.equal(autoCleanRes.valid, true)
    assert.equal(lockedShaperRes.valid, true)
    assert.equal(autoCleanRes.plans[0].startingVariant.influences.length, 0, '[E4a-1] 冗余塑界势力必须自动剥离以解锁白底/古灵/破溃体系')
    assert.ok(
      autoCleanRes.plans[0].expectedChaos < lockedShaperRes.plans[0].expectedChaos,
      `[E4a-1] 剥离冗余势力后 (${autoCleanRes.plans[0].expectedChaos.toFixed(1)}c) 必须严格优于死锁塑界底 (${lockedShaperRes.plans[0].expectedChaos.toFixed(1)}c)`
    )

    // E4a-2: Multi-source Avoid Elemental Ailments 32% (Shaper vs Normal Essence of Loathing):
    //   - When Shaper base costs 150c, Auto strips Shaper and picks Normal+Loathing+Eldritch!
    //   - When Shaper base costs 0c, Auto compares BOTH Normal and Shaper and achieves <= min(Normal, Shaper)!
    const shaperAvoid = bMods.find((m) => m.influences?.includes('shaper') && m.groupId === 'AvoidElementalStatusAilments')
    const shaperT2Avoid = shaperAvoid.tiers.find((t) => t.values?.[0]?.min <= 35 && t.values?.[0]?.min >= 31) || shaperAvoid.tiers[1]
    const avoidTargets = [
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: shaperAvoid, minTierId: shaperT2Avoid.id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: ms, minTierId: ms30.id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: life, minTierId: lifeT5.id })
    ]
    const autoExpShaper = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'auto',
      baseCostOverrides: { influencedBaseByInfluence: { shaper: 150 } },
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: avoidTargets
    }, dataset, prices, { includePolicy: true })
    assert.equal(autoExpShaper.valid, true)
    assert.equal(autoExpShaper.plans[0].startingVariant.influences.length, 0, '[E4a-2] 塑界底较贵(150c)时自动剥离塑界，改用白底+厌恶精华+古灵通货！')

    const autoFreeShaper = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'auto',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: avoidTargets
    }, dataset, prices, { includePolicy: true })
    const lockedFreeShaper = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'locked',
      variant: { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] },
      explicitTargets: avoidTargets
    }, dataset, prices, { includePolicy: true })
    assert.ok(
      autoFreeShaper.plans[0].expectedChaos <= lockedFreeShaper.plans[0].expectedChaos * (1 + 1e-6),
      `[E4a-2] 全自动寻优 (${autoFreeShaper.plans[0].expectedChaos.toFixed(1)}c) 必须永远 <= 锁定塑界 (${lockedFreeShaper.plans[0].expectedChaos.toFixed(1)}c)`
    )

    const specs = buildSpecs(boots, 86, avoidTargets)
    const mc = simulatePolicyMonteCarlo(autoExpShaper.plans[0].policy, {
      dataset, base: boots, itemLevel: 86, variant: autoExpShaper.plans[0].startingVariant,
      targetSpecs: specs, priceMap: prices, trials: 300, seed: 202641
    })
    assert.equal(mc.illegalCount, 0, `[E4a] 全来源解耦方案独立 MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
    assert.equal(mc.successRate, 1)
    console.log(`[E4a · 全来源解耦] 剥离冗余势力: 自动=${autoCleanRes.plans[0].expectedChaos.toFixed(1)}c << 死锁塑界=${lockedShaperRes.plans[0].expectedChaos.toFixed(1)}c | 免异常自动切换(底150c去势力)=${autoExpShaper.plans[0].expectedChaos.toFixed(1)}c (MC=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c)`)
  }

  // E4b: Dual-stat single-slot bench craft ("+(13-15)% 火焰与混沌抗性" covers BOTH Fire Res >=13% AND Chaos Res >=13% in 1 suffix slot!)
  {
    const gloves = dataset.bases.find((b) => b.itemClass === 'Gloves' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const gMods = dataset.modifiers.filter((m) => m.modifierProfileId === gloves.modifierProfileId)
    const life = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const ias = gMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
    const fire = gMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const chaos = gMods.find((m) => m.source === 'natural' && m.tags.includes('chaos') && m.tags.includes('resistance'))
    const fireLow = [...fire.tiers].reverse().find((t) => t.values?.[0]?.max <= 15 && t.values?.[0]?.min >= 10) || fire.tiers[fire.tiers.length - 1]
    const chaosLow = [...chaos.tiers].reverse().find((t) => t.values?.[0]?.max <= 15 && t.values?.[0]?.min >= 10) || chaos.tiers[chaos.tiers.length - 1]
    const variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const targets = [
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: ias, minTierId: ias.tiers[1].id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: fire, minTierId: fireLow.id }),
      buildExplicitTargetEntry(dataset, gloves, 86, { modifier: chaos, minTierId: chaosLow.id })
    ]
    const res = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: gloves.id, itemLevel: 86, variantMode: 'locked', variant, explicitTargets: targets
    }, dataset, prices, { includePolicy: true })
    assert.equal(res.valid, true)
    const top = res.plans[0]
    assert.ok(top.policy)
    assert.ok(/火焰与混沌抗性/.test(top.name), `[E4b] 应自动发现单槽双抗工艺收尾（无需多大师），实得: ${top.name}`)
    const specs = buildSpecs(gloves, 86, targets)
    const mc = simulatePolicyMonteCarlo(top.policy, {
      dataset, base: gloves, itemLevel: 86, variant, targetSpecs: specs, priceMap: prices, trials: 400, seed: 202642
    })
    assert.equal(mc.illegalCount, 0)
    assert.equal(mc.successRate, 1)
    console.log(`[E4b · 单槽双抗工艺] 发现双抗单槽收尾=${top.expectedChaos.toFixed(1)}c (MC=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c): ${top.name}`)
  }

  // E5: Rollback / State-Reset Cost Precision (Deferred Conqueror base replacement + Rare->Normal Scour reset!)
  {
    const mkNoReset = solveLockedRerollWithFullBrickMarkov({
      stage1Chaos: 100, stage1RestartResetChaos: 0, attemptChaos: 50,
      pHitClean: 0.25, pMissFull: 0.5, annulCostChaos: 8, nonFracFirstCount: 3, nonFracSecondFullCount: 3
    })
    const mkWithReset = solveLockedRerollWithFullBrickMarkov({
      stage1Chaos: 100, stage1RestartResetChaos: 0.45, attemptChaos: 50,
      pHitClean: 0.25, pMissFull: 0.5, annulCostChaos: 8, nonFracFirstCount: 3, nonFracSecondFullCount: 3
    })
    // pBrickTotal = 0.5 * (3/6) = 0.25, expectedStage1Restarts = 0.25 / 0.25 = 1.0 -> exact diff = 0.45c!
    assert.ok(Math.abs(mkWithReset.expectedStage1Restarts - 1.0) < 1e-9)
    assert.ok(Math.abs((mkWithReset.totalChaos - mkNoReset.totalChaos) - 0.45) < 1e-9, '[E5] 吸收态马尔可夫重启必须精确计入每轮重启还原成本')

    // Deferred Conqueror Exalt with cleanBaseChaos = 150c: analytical cost MUST match MC including base replacement on failed slams!
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const elusive = bMods.find((m) => m.influences?.includes('redeemer') && /灵巧/.test(m.effectKey) && m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0))
    const elTier = elusive.tiers.find((t) => t.requiredLevel <= 86 && t.weight > 0)
    const fire = bMods.find((m) => m.source === 'natural' && m.tags.includes('fire') && m.tags.includes('resistance') && /火焰抗性/.test(m.effectKey))
    const targets = [
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, boots, 86, { modifier: elusive, minTierId: elTier.id })
    ]
    const resConq = await optimizeFinishedEquipment({
      mode: 'finished-item', baseId: boots.id, itemLevel: 86, variantMode: 'auto',
      baseCostOverrides: { cleanBaseChaos: 150, influencedBaseByInfluence: { redeemer: 50000 } },
      explicitTargets: targets
    }, dataset, prices, { includePolicy: true })
    assert.equal(resConq.valid, true)
    const conqPlan = resConq.plans.find((p) => p.startingVariant?.acquisitionMode === 'conqueror-exalt')
    assert.ok(conqPlan?.policy, '[E5] 应产出白底+救赎者崇高石方案')
    const conqStage = conqPlan.stages.find((s) => /救赎者的崇高石/.test(s.methodLabel))
    assert.ok(conqStage.expectedAttempts > 1.2, '[E5] 救赎灵巧并非 100% 必中，必然存在失败报废换新底')
    const conqSpecs = buildSpecs(boots, 86, targets)
    const conqMc = simulatePolicyMonteCarlo(conqPlan.policy, {
      dataset, base: boots, itemLevel: 86, variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
      targetSpecs: conqSpecs, priceMap: prices, baseCostChaos: 150, trials: 180, seed: 202655
    })
    assert.equal(conqMc.illegalCount, 0)
    assert.equal(conqMc.successRate, 1)
    assert.ok(
      Math.abs(conqPlan.expectedChaos - conqMc.meanChaos) <= Math.max(3.5 * conqMc.stdErrChaos, conqMc.meanChaos * 0.14, 30),
      `[E5] 征服者崇高失败换新底解析 (${conqPlan.expectedChaos.toFixed(1)}c) 必须与含报废重买白底 MC (${conqMc.meanChaos.toFixed(1)}±${(1.96 * conqMc.stdErrChaos).toFixed(1)}c) 一致`
    )
    console.log(`[E5 · 重试还原成本] 征服者崇高含失败报废换底(150c/件): 解析=${conqPlan.expectedChaos.toFixed(1)}c vs MC=${conqMc.meanChaos.toFixed(1)}±${(1.96 * conqMc.stdErrChaos).toFixed(1)}c (期望 ${conqStage.expectedAttempts.toFixed(2)} 件白底)`)
  }
})

// =========================================================================
// 第二批训练回归组（原第一轮盲测 HO-01..HO-08 晋升，与 BM-01..BM-12 组成 20 组成熟对照）
// =========================================================================
test('第二批成熟对照回归组（HO-01..HO-08 晋升）：8/8 自动策略 <= 成熟攻略、0 policy:null、0 非法且解析与 MC 一致', async () => {
  const prices = buildRealisticPriceMap()
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const findBase = (name) => dataset.bases.find((b) => b.name.includes(name))
  const buildSpecs = (base, ilvl, targets) => targets.map((t) => resolveExplicitTargetSpec(dataset, base, ilvl, t, prices))
  const findCraft = (kind, tag) =>
    dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === kind && c.params?.tag === tag)
  const findEssence = (spec, minTier = 6) =>
    spec.matchingEssences.find((e) => e.canReforgeRare && e.essenceTier >= minTier) || spec.matchingEssences.find((e) => e.canReforgeRare)

  const summaryRows = []

  const runHoCase = async ({
    id,
    title,
    base,
    itemLevel = 86,
    request,
    targets,
    matureEval,
    autoTrials = 500,
    matureTrials = 400,
    extraAssert = null
  }) => {
    const specs = buildSpecs(base, itemLevel, targets)
    const mature = await matureEval(specs)
    assert.ok(Number.isFinite(mature.expectedChaos) && mature.expectedChaos > 0, `[${id}] 成熟对照解析成本必须为有限正数，实得 ${mature.expectedChaos}`)
    const matureMc = simulatePolicyMonteCarlo(mature.policy, {
      dataset, base, itemLevel,
      variant: mature.variant || normalVariant,
      targetSpecs: specs, priceMap: prices,
      baseCostChaos: mature.baseCostChaos || 0,
      trials: matureTrials,
      seed: 202680 + summaryRows.length * 19
    })
    assert.equal(matureMc.illegalCount, 0, `[${id}] 成熟对照策略本身必须 0 非法: ${JSON.stringify(matureMc.sampleErrors)}`)
    assert.equal(matureMc.successRate, 1, `[${id}] 成熟对照策略必须 100% 达标`)
    const matureMcTol = Math.max(4.0 * matureMc.stdErrChaos, matureMc.meanChaos * 0.22, 30)
    assert.ok(
      Math.abs(mature.expectedChaos - matureMc.meanChaos) <= matureMcTol,
      `[${id}] 成熟对照解析 (${mature.expectedChaos.toFixed(1)}c) 与 MC (${matureMc.meanChaos.toFixed(1)}±${(1.96 * matureMc.stdErrChaos).toFixed(1)}c) 偏差过大`
    )

    const autoRes = await optimizeFinishedEquipment(request, dataset, prices, { includePolicy: true, seed: 202690 + summaryRows.length })
    assert.equal(autoRes.valid, true, `[${id}] 自动求解器必须返回有效方案`)
    assert.ok(autoRes.plans.length >= 1, `[${id}] 至少返回 1 个方案`)
    for (const plan of autoRes.plans) {
      assert.ok(plan.policy && typeof plan.policy === 'object', `[${id}] 禁止 policy: null 逃避真值校验: ${plan.name}`)
      const leg = validatePolicyLegality(plan.policy, dataset, base, itemLevel, plan.startingVariant)
      assert.equal(leg.legal, true, `[${id}] 候选方案静态合法性校验失败: ${leg.violations?.join('; ')}`)
    }

    const top = autoRes.plans[0]
    const autoMc = simulatePolicyMonteCarlo(top.policy, {
      dataset, base, itemLevel,
      variant: top.startingVariant,
      targetSpecs: specs, priceMap: prices,
      baseCostChaos: top.baseCostChaos || 0,
      trials: autoTrials,
      seed: 202695 + summaryRows.length * 23
    })
    assert.equal(autoMc.illegalCount, 0, `[${id}] 自动 Top-1 必须 0 非法: ${JSON.stringify(autoMc.sampleErrors)}`)
    assert.equal(autoMc.successRate, 1, `[${id}] 自动 Top-1 必须 100% 达标`)

    const autoMcTol = Math.max(4.0 * autoMc.stdErrChaos, autoMc.meanChaos * 0.18, 25)
    assert.ok(
      Math.abs(top.expectedChaos - autoMc.meanChaos) <= autoMcTol,
      `[${id}] 自动解析 (${top.expectedChaos.toFixed(1)}c) 与 MC (${autoMc.meanChaos.toFixed(1)}±${(1.96 * autoMc.stdErrChaos).toFixed(1)}c) 偏差过大`
    )

    assert.ok(
      top.expectedChaos <= mature.expectedChaos * (1 + 1e-6),
      `[${id}] 红线违背！自动解析 (${top.expectedChaos.toFixed(1)}c) 劣于成熟策略 (${mature.expectedChaos.toFixed(1)}c)`
    )

    if (extraAssert) extraAssert({ autoRes, top, specs, autoMc, mature, matureMc })

    const pct = ((top.expectedChaos - mature.expectedChaos) / Math.max(1e-9, mature.expectedChaos)) * 100
    summaryRows.push({
      id, title,
      matureA: mature.expectedChaos, matureMc,
      autoA: top.expectedChaos, autoMc,
      pct, route: top.name
    })
  }

  // HO-01: 帝国战爪 双元素点伤 + T2攻速 + >=T3/工艺暴击率 (Maxroll Claw Guide)
  {
    const claw = findBase('帝国战爪')
    const cMods = dataset.modifiers.filter((m) => m.modifierProfileId === claw.modifierProfileId && m.source === 'natural')
    const flatFire = cMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备附加 # - # 基础火焰伤害')
    const flatLight = cMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备附加 # - # 基础闪电伤害')
    const ias = cMods.find((m) => m.affixType === 'suffix' && m.effectKey === '攻击速度加快 #%')
    const crit = cMods.find((m) => m.affixType === 'suffix' && m.effectKey === '该装备的攻击暴击率提高 #%')
    const critT3 = crit.tiers.find((t) => t.tier === 3) || crit.tiers[2]
    const targets = [
      buildExplicitTargetEntry(dataset, claw, 86, { modifier: flatFire, minTierId: flatFire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, claw, 86, { modifier: flatLight, minTierId: flatLight.tiers[1].id }),
      buildExplicitTargetEntry(dataset, claw, 86, { modifier: ias, minTierId: ias.tiers[1].id }),
      buildExplicitTargetEntry(dataset, claw, 86, { modifier: crit, minTierId: critT3.id })
    ]
    await runHoCase({
      id: 'HO-01', title: '帝国战爪（双元素点伤+T2攻速+暴击率）', base: claw, itemLevel: 86,
      request: { mode: 'finished-item', baseId: claw.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 300, matureTrials: 300,
      matureEval: (specs) => {
        // Mature: Wrath/Anger Essence for dual flat ele prefixes (open suffix) -> Lock Prefixes (4D full lock) + Harvest Reforge Speed -> Bench Crit
        const [sFire, sLight, sIas, sCrit] = specs
        const ess = findEssence(sFire, 6)
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const mainPool = eligibleModifierTiers(dataset, claw, 86, normalVariant, emptySt, { sources: ['natural'] })
        const gAffix = { _modifier: ess.modifier, _tier: ess.tier, goalId: ess.modifier.goalId, modifierId: ess.modifier.id, tierId: ess.tier.id, groupId: ess.modifier.groupId, affixType: 'prefix', fractured: false, valueRanges: ess.tier.values }
        const d1 = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, guaranteedAffix: gAffix, targetSpecs: [sFire, sLight], reqOpenP: 0, reqOpenS: 1 })
        const s1Chaos = (1 / d1.pHitClean) * ess.chaosCost
        const baseP = [
          { goalId: sFire.goalId, modifierId: sFire.modifierId, tierId: sFire.minTierId, groupId: sFire.groupId, affixType: 'prefix', fractured: false },
          { goalId: sLight.goalId, modifierId: sLight.modifierId, tierId: sLight.minTierId, groupId: sLight.groupId, affixType: 'prefix', fractured: false }
        ]
        const speedCraft = findCraft('reforge_tag', 'speed')
        const tagPool = eligibleModifierTiers(dataset, claw, 86, normalVariant, emptySt, { sources: ['natural'], tag: 'speed' })
        const d2 = computeExactRareRollDistribution({ basePrefixes: baseP, baseSuffixes: [], maxP: 3, maxS: 3, mainPool, tagPool, targetSpecs: [sIas], reqOpenP: 0, reqOpenS: 1, benchSpecs: [sCrit] })
        const lockCost = resolve330MetaCraftCost('lock-prefixes', claw)
        const attChaos = priceCostList(sumCosts([lockCost, speedCraft.cost]), prices).totalChaos
        const avgFirstJunk = d1.hitSlotDist.reduce((acc, sl) => acc + Math.max(0, sl.p - 2) * sl.condProb, 0)
        const mk = solveLockedRerollWithFullBrickMarkov({
          stage1Chaos: s1Chaos, attemptChaos: attChaos, pHitClean: d2.pHitClean, pMissFull: d2.missFullSProb,
          annulCostChaos: prices['currency:annulment'], nonFracFirstCount: 2, nonFracFirstJunkCount: avgFirstJunk, nonFracSecondFullCount: 3
        })
        return {
          expectedChaos: mk.totalChaos + sCrit.qualifyingBenchOption.chaosCost,
          policy: {
            kind: 'two-side-staged', firstSide: 'prefix', firstSideSpecs: [sFire, sLight],
            stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: ess, targetSpecs: [sFire, sLight], reqOpenP: 0, reqOpenS: 1 },
            stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-prefixes', harvestTag: 'speed', harvestCost: speedCraft.cost, targetSpecs: [sIas], reqOpenAfter: 1 },
            finish: { benchSpecs: [sCrit], aspectSpec: null, usesMultimod: false }
          }
        }
      }
    })
  }

  // HO-02: 召集法杖 +1全法术 + +1全召唤 + 工艺触发法术 (GhazzyTV 4-Socket Blocking Fossil!)
  {
    const wand = findBase('召集法杖')
    const mAllSpell = dataset.modifiers.find((m) => m.modifierProfileId === wand.modifierProfileId && m.affixType === 'prefix' && m.tiers?.some((t) => t.text.includes('所有法术') && t.text.includes('+1')))
    const mAllMinion = dataset.modifiers.find((m) => m.modifierProfileId === wand.modifierProfileId && m.affixType === 'prefix' && m.tiers?.some((t) => t.text.includes('所有召唤生物') && t.text.includes('+1')))
    const mTrigger = dataset.modifiers.find((m) => m.affixType === 'suffix' && m.craftedOptions?.some((o) => o.text.includes('触发') && o.text.includes('法术')))
    const targets = [
      buildExplicitTargetEntry(dataset, wand, 86, { modifier: mAllSpell, minTierId: mAllSpell.tiers[0].id }),
      buildExplicitTargetEntry(dataset, wand, 86, { modifier: mAllMinion, minTierId: mAllMinion.tiers[0].id }),
      buildExplicitTargetEntry(dataset, wand, 86, { modifier: mTrigger, minTierId: mTrigger.craftedOptions[0].id })
    ]
    await runHoCase({
      id: 'HO-02', title: '召集法杖（+1全法术++1全召唤+工艺触发）', base: wand, itemLevel: 86,
      request: { mode: 'finished-item', baseId: wand.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 800, matureTrials: 800,
      matureEval: (specs) => {
        // GhazzyTV classic 4-socket: Corroded + Jagged + Metallic + Shuddering + Annul Rescue + Bench Trigger
        const [sSpell, sMinion, sTrig] = specs
        const fossilIds = ['corroded', 'jagged', 'metallic', 'shuddering']
        const fossils = fossilIds.map((id) => FOSSIL_DEFINITIONS.find((f) => f.id === id))
        const res = CHAOTIC_RESONATORS.find((r) => r.sockets === 4)
        const costs = [
          { resourceId: `resonator:${res.id}`, resourceName: res.name, amount: 1 },
          ...fossils.map((f) => ({ resourceId: `fossil:${f.id}`, resourceName: f.name, amount: 1 }))
        ]
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const fossilPool = eligibleModifierTiers(dataset, wand, 86, normalVariant, emptySt, {
          sources: ['natural'],
          poolTransform: createFossilPoolTransform(fossils)
        })
        const dist = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool: fossilPool, targetSpecs: [sSpell, sMinion], reqOpenP: 0, reqOpenS: 1, benchSpecs: [sTrig] })
        const attChaos = priceCostList(costs, prices).totalChaos
        let pRescued = 0
        let annulsPerTry = 0
        for (const b of dist.blockedOutcomes) {
          const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets
          if (tot > 0) {
            pRescued += b.prob * (b.helpfulJunk / tot)
            annulsPerTry += b.prob
          }
        }
        const pEff = dist.pHitClean + pRescued
        const expectedChaos = prices['currency:alchemy'] + (1 / pEff) * (attChaos + annulsPerTry * prices['currency:annulment']) + sTrig.qualifyingBenchOption.chaosCost
        return {
          expectedChaos,
          policy: {
            kind: 'joint-roll', rollKind: 'fossil', fossilCombo: { resonator: res, fossils, costs },
            targetSpecs: [sSpell, sMinion], reqOpenP: 0, reqOpenS: 1, rescueKind: 'regular-annul',
            finish: { benchSpecs: [sTrig], aspectSpec: null, usesMultimod: false }
          }
        }
      },
      extraAssert: ({ top }) => {
        assert.ok(top.expectedChaos <= 1050, `[HO-02] P0-2 修复后必须自动发现 4 洞阻塞化石 (~1038c)，实得 ${top.expectedChaos.toFixed(1)}c`)
      }
    })
  }

  // HO-03: 虚影短杖 +1火焰 + T2持续伤害加成 + >=T5火持续 + >=T5火伤 (Pohx RF Sceptre, P0-1 regression!)
  {
    const scep = findBase('虚影短杖')
    const mFireGem = dataset.modifiers.find((m) => m.modifierProfileId === scep.modifierProfileId && m.affixType === 'prefix' && m.tiers?.some((t) => t.text.includes('火焰法术') && t.text.includes('+1')))
    const mDot = dataset.modifiers.find((m) => m.modifierProfileId === scep.modifierProfileId && m.affixType === 'suffix' && m.tiers?.some((t) => t.text.includes('持续伤害加成') && !t.text.includes('火焰') && !t.text.includes('冰霜') && !t.text.includes('混沌') && !t.text.includes('物理')))
    const mFireDot = dataset.modifiers.find((m) => m.modifierProfileId === scep.modifierProfileId && m.affixType === 'suffix' && m.tiers?.some((t) => t.text.includes('持续火焰伤害加成') || t.text.includes('火焰持续伤害加成')))
    const mFireDmg = dataset.modifiers.find((m) => m.modifierProfileId === scep.modifierProfileId && m.affixType === 'prefix' && m.source === 'natural' && m.tiers?.some((t) => /^火焰伤害提高/.test(t.text)))
    const targets = [
      buildExplicitTargetEntry(dataset, scep, 86, { modifier: mFireGem, minTierId: mFireGem.tiers[0].id }),
      buildExplicitTargetEntry(dataset, scep, 86, { modifier: mDot, minTierId: (mDot.tiers.find((t) => t.tier === 2) || mDot.tiers[0]).id }),
      buildExplicitTargetEntry(dataset, scep, 86, { modifier: mFireDot, minTierId: (mFireDot.tiers.find((t) => t.tier === 5) || mFireDot.tiers[mFireDot.tiers.length - 1]).id }),
      buildExplicitTargetEntry(dataset, scep, 86, { modifier: mFireDmg, minTierId: (mFireDmg.tiers.find((t) => t.tier === 5) || mFireDmg.tiers[mFireDmg.tiers.length - 1]).id })
    ]
    await runHoCase({
      id: 'HO-03', title: '虚影短杖（+1火+T2持续伤害+多大师双火工艺）', base: scep, itemLevel: 86,
      request: { mode: 'finished-item', baseId: scep.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 20, matureTrials: 20,
      matureEval: (specs) => {
        // Pohx classic: Alt + Aug + Regal + Annul isolate (+1 Fire + T2 DoT Multi) -> Multimod + Fire DoT + Fire Dmg
        const [sFireGem, sDot, sFireDot, sFireDmg] = specs
        const alt = computeExactMagicAltAug({
          dataset, base: scep, itemLevel: 86, variant: normalVariant, targetSpecs: [sFireGem, sDot],
          priceMap: prices, requireRegal: true, isolateCleanRare: true, reqOpenP: 1, reqOpenS: 2
        })
        const mmCost = priceCostList(sumCosts([resolve330MetaCraftCost('multimod', scep), sFireDot.qualifyingBenchOption.cost, sFireDmg.qualifyingBenchOption.cost]), prices).totalChaos
        return {
          expectedChaos: alt.expectedChaos + mmCost,
          policy: {
            kind: 'alt-aug-regal', targetSpecs: [sFireGem, sDot], useAug: alt.usedAug, requireRegal: true, isolateCleanRare: true, reqOpenP: 1, reqOpenS: 2,
            finish: { benchSpecs: [sFireDot, sFireDmg], aspectSpec: null, usesMultimod: true }
          }
        }
      }
    })
  }

  // HO-04: 幽魂之甲 T2平闪避ES + T2%闪避ES + T2法压 + T2智慧 (Maxroll Trickster Necrotic Armour)
  {
    const chest = findBase('幽魂之甲')
    const chMods = dataset.modifiers.filter((m) => m.modifierProfileId === chest.modifierProfileId && m.source === 'natural')
    const flatEvEs = chMods.find((m) => m.affixType === 'prefix' && m.effectKey.includes('闪避值') && m.effectKey.includes('最大能量护盾'))
    const pctEvEs = chMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备的闪避与能量护盾提高 #%')
    const supp = chMods.find((m) => m.affixType === 'suffix' && /法术伤害压制率/.test(m.effectKey))
    const intel = chMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+# 智慧')
    const targets = [
      buildExplicitTargetEntry(dataset, chest, 86, { modifier: flatEvEs, minTierId: flatEvEs.tiers[1].id }),
      buildExplicitTargetEntry(dataset, chest, 86, { modifier: pctEvEs, minTierId: pctEvEs.tiers[1].id }),
      buildExplicitTargetEntry(dataset, chest, 86, { modifier: supp, minTierId: supp.tiers[1].id }),
      buildExplicitTargetEntry(dataset, chest, 86, { modifier: intel, minTierId: intel.tiers[1].id })
    ]
    await runHoCase({
      id: 'HO-04', title: '幽魂之甲（双T2闪避ES+T2法压+T2智慧）', base: chest, itemLevel: 86,
      request: { mode: 'finished-item', baseId: chest.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 120, matureTrials: 60,
      matureEval: (specs) => {
        // Traditional: Spite Essence for T2 Int + T2 Supp -> Eldritch Chaos spam prefixes for flat+pct Ev/ES
        const [sFlat, sPct, sSupp, sInt] = specs
        const ess = findEssence(sInt, 6)
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const mainPool = eligibleModifierTiers(dataset, chest, 86, normalVariant, emptySt, { sources: ['natural'] })
        const gAffix = { _modifier: ess.modifier, _tier: ess.tier, goalId: ess.modifier.goalId, modifierId: ess.modifier.id, tierId: ess.tier.id, groupId: ess.modifier.groupId, affixType: 'suffix', fractured: false, valueRanges: ess.tier.values }
        const d1 = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, guaranteedAffix: gAffix, targetSpecs: [sInt, sSupp] })
        const s1Chaos = (1 / d1.pHitClean) * ess.chaosCost
        const prefPool = eligibleModifierTiers(dataset, chest, 86, normalVariant, emptySt, { sources: ['natural'], affixType: 'prefix' })
        const baseS2 = [
          { goalId: sInt.goalId, modifierId: sInt.modifierId, tierId: sInt.minTierId, groupId: sInt.groupId, affixType: 'suffix', fractured: false },
          { goalId: sSupp.goalId, modifierId: sSupp.modifierId, tierId: sSupp.minTierId, groupId: sSupp.groupId, affixType: 'suffix', fractured: false }
        ]
        const baseS3 = [...baseS2, { goalId: 'junk:s3', modifierId: 'junk:s3', tierId: 'junk:s3', groupId: 'junk:s3', affixType: 'suffix', fractured: false }]
        const d2s2 = computeExactRareRollDistribution({ basePrefixes: [], baseSuffixes: baseS2, maxP: 3, maxS: 3, mainPool: prefPool, targetSpecs: [sFlat, sPct], rollKind: 'eldritch-chaos' })
        const d2s3 = computeExactRareRollDistribution({ basePrefixes: [], baseSuffixes: baseS3, maxP: 3, maxS: 3, mainPool: prefPool, targetSpecs: [sFlat, sPct], rollKind: 'eldritch-chaos' })
        const pS2 = d1.hitSlotDist.filter((sl) => sl.s === 2).reduce((acc, sl) => acc + sl.condProb, 0)
        const pS3 = d1.hitSlotDist.filter((sl) => sl.s >= 3).reduce((acc, sl) => acc + sl.condProb, 0)
        const s2Chaos = prices['currency:lesser-eldritch-ember'] + (pS2 / d2s2.pHitClean + pS3 / d2s3.pHitClean) * prices['currency:eldritch-chaos']
        return {
          expectedChaos: s1Chaos + s2Chaos,
          policy: {
            kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sInt, sSupp],
            stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: ess, targetSpecs: [sInt, sSupp], reqOpenP: 0, reqOpenS: 0 },
            stage2: { mode: 'eldritch-chaos', targetSpecs: [sFlat, sPct], reqOpenAfter: 0, useEldritchRescue: true }
          }
        }
      }
    })
  }

  // HO-05: 深渊腰带 5词含3条可工艺 (T2生命 + T2混抗 + >=T5火抗 + >=T5冰抗 + 攻元伤)
  {
    const belt = findBase('深渊腰带')
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === belt.modifierProfileId && m.source === 'natural')
    const life = bMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
    const wed = bMods.find((m) => m.affixType === 'prefix' && m.effectKey === '攻击技能的元素伤害提高 #%')
    const chaos = bMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 混沌抗性')
    const fire = bMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 火焰抗性')
    const cold = bMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 冰霜抗性')
    const wedBenchId = wed.craftedOptions?.[0]?.id || wed.tiers[wed.tiers.length - 1].id
    const targets = [
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: fire, minTierId: fire.tiers[4].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: cold, minTierId: cold.tiers[4].id }),
      buildExplicitTargetEntry(dataset, belt, 86, { modifier: wed, minTierId: wedBenchId })
    ]
    await runHoCase({
      id: 'HO-05', title: '深渊腰带（5词含3条可工艺动态收尾）', base: belt, itemLevel: 86,
      request: { mode: 'finished-item', baseId: belt.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 300, matureTrials: 200,
      matureEval: (specs) => {
        // Traditional: Envy Essence for Chaos+Fire+Cold -> Lock Suffixes (4D full lock) + Harvest Reforge Life -> Bench WED
        const [sLife, sChaos, sFire, sCold, sWed] = specs
        const ess = findEssence(sChaos, 6)
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const mainPool = eligibleModifierTiers(dataset, belt, 86, normalVariant, emptySt, { sources: ['natural'] })
        const gAffix = { _modifier: ess.modifier, _tier: ess.tier, goalId: ess.modifier.goalId, modifierId: ess.modifier.id, tierId: ess.tier.id, groupId: ess.modifier.groupId, affixType: 'suffix', fractured: false, valueRanges: ess.tier.values }
        const d1 = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, guaranteedAffix: gAffix, targetSpecs: [sChaos, sFire, sCold], reqOpenP: 1, reqOpenS: 0 })
        const s1Chaos = (1 / d1.pHitClean) * ess.chaosCost
        const baseS = [sChaos, sFire, sCold].map((sp) => ({ goalId: sp.goalId, modifierId: sp.modifierId, tierId: sp.minTierId, groupId: sp.groupId, affixType: 'suffix', fractured: false }))
        const lifeCraft = findCraft('reforge_tag', 'life')
        const tagPool = eligibleModifierTiers(dataset, belt, 86, normalVariant, emptySt, { sources: ['natural'], tag: 'life' })
        const d2 = computeExactRareRollDistribution({ basePrefixes: [], baseSuffixes: baseS, maxP: 3, maxS: 3, mainPool, tagPool, targetSpecs: [sLife], reqOpenP: 1, reqOpenS: 0, benchSpecs: [sWed] })
        const lockCost = resolve330MetaCraftCost('lock-suffixes', belt)
        const attChaos = priceCostList(sumCosts([lockCost, lifeCraft.cost]), prices).totalChaos
        const mk = solveLockedRerollWithFullBrickMarkov({
          stage1Chaos: s1Chaos, attemptChaos: attChaos, pHitClean: d2.pHitClean, pMissFull: d2.missFullPProb,
          annulCostChaos: prices['currency:annulment'], nonFracFirstCount: 3, nonFracSecondFullCount: 3
        })
        return {
          expectedChaos: mk.totalChaos + sWed.qualifyingBenchOption.chaosCost,
          policy: {
            kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sChaos, sFire, sCold],
            stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: ess, targetSpecs: [sChaos, sFire, sCold], reqOpenP: 1, reqOpenS: 0 },
            stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'life', harvestCost: lifeCraft.cost, targetSpecs: [sLife], reqOpenAfter: 1 },
            finish: { benchSpecs: [sWed], aspectSpec: null, usesMultimod: false }
          }
        }
      }
    })
  }

  // HO-06: 玛瑙护身符 T2生命 + T2暴伤 + T2火抗 + 纯工艺 -7 非吟唱魔耗 (P0-3 负值严格门槛!)
  {
    const amu = findBase('玛瑙护身符')
    const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === amu.modifierProfileId && m.source === 'natural')
    const life = aMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
    const critM = aMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 全域暴击伤害加成')
    const fire = aMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 火焰抗性')
    const manaCost = dataset.modifiers.find((m) => m.affixType === 'prefix' && m.craftedOptions?.some((o) => o.text.includes('非吟唱技能的总魔力消耗')))
    const optMinus7 = manaCost.craftedOptions.find((o) => o.values?.[0]?.min === -7)
    const targets = [
      buildExplicitTargetEntry(dataset, amu, 86, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, amu, 86, { modifier: critM, minTierId: critM.tiers[1].id }),
      buildExplicitTargetEntry(dataset, amu, 86, { modifier: fire, minTierId: fire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, amu, 86, { modifier: manaCost, minTierId: optMinus7.id })
    ]
    // Verify P0-3 availableTiers order & dedup!
    const tierTexts = targets[3].availableTiers.map((t) => t.text)
    assert.equal(tierTexts.length, 3, '[HO-06] 负值魔耗档位应严格去重为 3 档 (-7, -5, -4)')
    assert.ok(tierTexts[0].includes('-7'), `[HO-06] T1 (-7—-6) 必须排首位，实得: ${tierTexts.join(' | ')}`)
    assert.ok(tierTexts[2].includes('-4'), `[HO-06] T3 (-4) 必须排末位，实得: ${tierTexts.join(' | ')}`)

    await runHoCase({
      id: 'HO-06', title: '玛瑙护身符（T2生命+T2暴伤+T2火抗+纯工艺-7魔耗）', base: amu, itemLevel: 86,
      request: { mode: 'finished-item', baseId: amu.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 300, matureTrials: 200,
      matureEval: (specs) => {
        // Traditional: Scorn Essence for Crit Multi + Fire Res -> Lock Suffixes (4D full lock) + Harvest Reforge Life -> Bench -7 Mana Cost
        const [sLife, sCritM, sFire, sMana] = specs
        const ess = findEssence(sCritM, 6)
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const mainPool = eligibleModifierTiers(dataset, amu, 86, normalVariant, emptySt, { sources: ['natural'] })
        const gAffix = { _modifier: ess.modifier, _tier: ess.tier, goalId: ess.modifier.goalId, modifierId: ess.modifier.id, tierId: ess.tier.id, groupId: ess.modifier.groupId, affixType: 'suffix', fractured: false, valueRanges: ess.tier.values }
        const d1 = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, guaranteedAffix: gAffix, targetSpecs: [sCritM, sFire], reqOpenP: 1, reqOpenS: 0 })
        const s1Chaos = (1 / d1.pHitClean) * ess.chaosCost
        const baseS2 = [sCritM, sFire].map((sp) => ({ goalId: sp.goalId, modifierId: sp.modifierId, tierId: sp.minTierId, groupId: sp.groupId, affixType: 'suffix', fractured: false }))
        const baseS3 = [...baseS2, { goalId: 'junk:s3', modifierId: 'junk:s3', tierId: 'junk:s3', groupId: 'junk:s3', affixType: 'suffix', fractured: false }]
        const lifeCraft = findCraft('reforge_tag', 'life')
        const tagPool = eligibleModifierTiers(dataset, amu, 86, normalVariant, emptySt, { sources: ['natural'], tag: 'life' })
        const lockCost = resolve330MetaCraftCost('lock-suffixes', amu)
        const attChaos = priceCostList(sumCosts([lockCost, lifeCraft.cost]), prices).totalChaos
        const pS2 = d1.hitSlotDist.filter((sl) => sl.s === 2).reduce((acc, sl) => acc + sl.condProb, 0)
        const pS3 = d1.hitSlotDist.filter((sl) => sl.s >= 3).reduce((acc, sl) => acc + sl.condProb, 0)
        const evalDistForS = (bS, jCount) => {
          const d2 = computeExactRareRollDistribution({ basePrefixes: [], baseSuffixes: bS, maxP: 3, maxS: 3, mainPool, tagPool, targetSpecs: [sLife], reqOpenP: 1, reqOpenS: 0, benchSpecs: [sMana] })
          let pRescued = 0
          let annulsPerRescue = 0
          let pRescueBrick = 0
          for (const b of d2.blockedOutcomes) {
            const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + 2 + jCount
            if (tot > 0) {
              pRescued += b.prob * (b.helpfulJunk / tot)
              pRescueBrick += b.prob * (2 / tot)
              annulsPerRescue += b.prob
            }
          }
          return solveLockedRerollWithFullBrickMarkov({
            stage1Chaos: s1Chaos, attemptChaos: attChaos, pHitClean: d2.pHitClean,
            pHitRescued: pRescued, annulsPerHitRescueAttempt: annulsPerRescue, pHitRescueBrickStage1: pRescueBrick,
            pMissFull: d2.missFullPProb, annulCostChaos: prices['currency:annulment'],
            nonFracFirstCount: 2, nonFracFirstJunkCount: jCount, nonFracSecondFullCount: 3
          }).totalChaos
        }
        const totalMature = pS2 * evalDistForS(baseS2, 0) + pS3 * evalDistForS(baseS3, 1)
        return {
          expectedChaos: totalMature + sMana.qualifyingBenchOption.chaosCost,
          policy: {
            kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sCritM, sFire],
            stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: ess, targetSpecs: [sCritM, sFire], reqOpenP: 1, reqOpenS: 0 },
            stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'life', harvestCost: lifeCraft.cost, targetSpecs: [sLife], reqOpenAfter: 1 },
            finish: { benchSpecs: [sMana], aspectSpec: null, usesMultimod: false }
          }
        }
      },
      extraAssert: ({ specs }) => {
        assert.ok(specs[3].qualifyingBenchOption?.option?.text?.includes('-7'), `[HO-06] 必须严格选中 T1 (-7—-6) 工艺，严禁降档为 -4/-5！实得: ${specs[3].qualifyingBenchOption?.option?.text}`)
      }
    })
  }

  // HO-07: 原矢箭袋 +1额外箭矢 + T1弓伤 + T1生命 + T1弓暴伤 (P1-1 满槽循环剥离回归!)
  {
    const quiv = findBase('原矢箭袋')
    const qMods = dataset.modifiers.filter((m) => m.modifierProfileId === quiv.modifierProfileId && m.source === 'natural')
    const arrow = qMods.find((m) => m.affixType === 'suffix' && m.effectKey === '弓类攻击发射 # 支额外箭矢')
    const bowDmg = qMods.find((m) => m.affixType === 'prefix' && m.effectKey === '弓类技能伤害提高 #%')
    const life = qMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
    const bowCritM = qMods.find((m) => m.affixType === 'suffix' && m.effectKey === '弓类攻击 +#% 暴击伤害加成')
    const targets = [
      buildExplicitTargetEntry(dataset, quiv, 86, { modifier: arrow, minTierId: arrow.tiers[0].id }),
      buildExplicitTargetEntry(dataset, quiv, 86, { modifier: bowDmg, minTierId: bowDmg.tiers[0].id }),
      buildExplicitTargetEntry(dataset, quiv, 86, { modifier: life, minTierId: life.tiers[0].id }),
      buildExplicitTargetEntry(dataset, quiv, 86, { modifier: bowCritM, minTierId: bowCritM.tiers[0].id })
    ]
    await runHoCase({
      id: 'HO-07', title: '原矢箭袋（+1箭矢+T1弓伤+T1生命+T1弓暴伤）', base: quiv, itemLevel: 86,
      request: { mode: 'finished-item', baseId: quiv.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 120, matureTrials: 80,
      matureEval: (specs) => {
        // Traditional: Harvest Reforge Crit for +1 Arrow + T1 Bow Crit Multi -> Lock Suffixes (full) + Harvest Reforge Life for T1 Life + T1 Bow Dmg
        const [sArrow, sBowDmg, sLife, sCritM] = specs
        const emptySt = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
        const mainPool = eligibleModifierTiers(dataset, quiv, 86, normalVariant, emptySt, { sources: ['natural'] })
        const critCraft = findCraft('reforge_tag', 'critical')
        const critPool = eligibleModifierTiers(dataset, quiv, 86, normalVariant, emptySt, { sources: ['natural'], tag: 'critical' })
        const d1 = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, tagPool: critPool, targetSpecs: [sArrow, sCritM], reqOpenP: 1, reqOpenS: 0 })
        const s1Chaos = prices['currency:alchemy'] + (1 / d1.pHitClean) * priceCostList(critCraft.cost, prices).totalChaos
        const baseS = [sArrow, sCritM].map((sp) => ({ goalId: sp.goalId, modifierId: sp.modifierId, tierId: sp.minTierId, groupId: sp.groupId, affixType: 'suffix', fractured: false }))
        const lifeCraft = findCraft('reforge_tag', 'life')
        const lifePool = eligibleModifierTiers(dataset, quiv, 86, normalVariant, emptySt, { sources: ['natural'], tag: 'life' })
        const d2 = computeExactRareRollDistribution({ basePrefixes: [], baseSuffixes: baseS, maxP: 3, maxS: 3, mainPool, tagPool: lifePool, targetSpecs: [sLife, sBowDmg] })
        const lockCost = resolve330MetaCraftCost('lock-suffixes', quiv)
        const attChaos = priceCostList(sumCosts([lockCost, lifeCraft.cost]), prices).totalChaos
        const avgFirstJunk = d1.hitSlotDist.reduce((acc, sl) => acc + Math.max(0, sl.s - 2) * sl.condProb, 0)
        const mk = solveLockedRerollWithFullBrickMarkov({
          stage1Chaos: s1Chaos, attemptChaos: attChaos, pHitClean: d2.pHitClean, pMissFull: d2.missFullPProb,
          annulCostChaos: prices['currency:annulment'], nonFracFirstCount: 2, nonFracFirstJunkCount: avgFirstJunk, nonFracSecondFullCount: 3
        })
        return {
          expectedChaos: mk.totalChaos,
          policy: {
            kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sArrow, sCritM],
            stage1Policy: { kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'critical', harvestCost: critCraft.cost, targetSpecs: [sArrow, sCritM], reqOpenP: 1, reqOpenS: 0 },
            stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'life', harvestCost: lifeCraft.cost, targetSpecs: [sLife, sBowDmg], reqOpenAfter: 0 }
          }
        }
      }
    })
  }

  // HO-08: 「来源陷阱」威武皮盔 剪贴板粘贴（含 圣战者物品 + fractured + 精华档混抗 + crafted生命）
  {
    const trapHelmetText = [
      '物品类别: 头部',
      '稀 有 度: 稀有',
      '末日面具',
      '威武皮盔',
      '--------',
      '物品等级: 86',
      '--------',
      '法术伤害压制率 +14% (fractured)',
      '+34% 混沌抗性',
      '+44% 火焰抗性',
      '+65 最大生命 (crafted)',
      '--------',
      '圣战者物品'
    ].join('\n')
    const parsed = parseFinishedItemTarget(dataset, trapHelmetText)
    assert.ok(parsed.baseId && parsed.explicitTargets.length === 4, '[HO-08] 剪贴板解析必须成功并识别 4 条目标词缀')
    assert.equal(parsed.unmappedLines.length, 0, `[HO-08] 不应出现未映射词条: ${JSON.stringify(parsed.unmappedLines)}`)
    const helm = dataset.bases.find((b) => b.id === parsed.baseId)
    const crusaderVar = { kind: 'influenced', influences: ['crusader'], fracturedTierId: null, implicits: [] }

    await runHoCase({
      id: 'HO-08', title: '「来源陷阱」威武皮盔（自动剥离冗余圣战势力+工艺转普通）', base: helm, itemLevel: 86,
      request: { mode: 'finished-item', baseId: helm.id, itemLevel: 86, variantMode: 'auto', variant: parsed.variant, explicitTargets: parsed.explicitTargets },
      targets: parsed.explicitTargets, autoTrials: 300, matureTrials: 300,
      matureEval: async () => {
        // Naive locked-Crusader strategy (refuses to drop redundant Crusader influence -> blocks Eldritch & Fracture!)
        const lockedRes = await optimizeFinishedEquipment({
          mode: 'finished-item', baseId: helm.id, itemLevel: 86, variantMode: 'locked', variant: crusaderVar, explicitTargets: parsed.explicitTargets
        }, dataset, prices, { includePolicy: true })
        assert.equal(lockedRes.valid, true)
        return {
          expectedChaos: lockedRes.plans[0].expectedChaos,
          variant: crusaderVar,
          policy: lockedRes.plans[0].policy
        }
      },
      extraAssert: ({ top }) => {
        assert.equal(top.startingVariant.influences.length, 0, '[HO-08] 自动模式必须彻底剥离冗余圣战势力！')
      }
    })
  }

  console.log('\n================ 第二批成熟对照回归组（HO-01..HO-08）· 真值对比总表 ================')
  for (const r of summaryRows) {
    const deltaStr = Math.abs(r.pct) < 0.05 ? '持平(0%)' : `${r.pct.toFixed(1)}%`
    console.log(
      `${r.id} | 成熟解析=${r.matureA.toFixed(1)}c (MC=${r.matureMc.meanChaos.toFixed(1)}±${(1.96 * r.matureMc.stdErrChaos).toFixed(1)}c) | `
      + `自动解析=${r.autoA.toFixed(1)}c (MC=${r.autoMc.meanChaos.toFixed(1)}±${(1.96 * r.autoMc.stdErrChaos).toFixed(1)}c) | `
      + `优幅=${deltaStr} | ${r.title}\n      自动路线: ${r.route}`
    )
  }
  console.log('==================================================================================\n')
})

// =========================================================================
// E6: 第一轮盲测 7 项通用机制修复专项回归（P0-4 / P0-3 / P1-1 / P1-3c）
// =========================================================================
test('E6 · 盲测 7 项通用机制专项回归（加密崇高闭环 / 负值门槛 / 满槽循环剥离 / 同组双行拆分等效）', async () => {
  const prices = buildRealisticPriceMap()
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  // E6-1 (P0-3): Direct negative-benefit threshold unit assertions
  assert.equal(valuesMeetThreshold([{ min: -4, max: -4 }], [{ min: -7, max: -6 }]), false, '[E6-1] -4 绝不可满足 -7..-6 负值门槛')
  assert.equal(valuesMeetThreshold([{ min: -5, max: -5 }], [{ min: -7, max: -6 }]), false, '[E6-1] -5 绝不可满足 -7..-6 负值门槛')
  assert.equal(valuesMeetThreshold([{ min: -7, max: -6 }], [{ min: -7, max: -6 }]), true, '[E6-1] -7..-6 必须满足 -7..-6 门槛')
  assert.equal(valuesMeetThreshold([{ min: -8, max: -7 }], [{ min: -7, max: -6 }]), true, '[E6-1] 更负的 -8..-7 必须满足 -7..-6 门槛')

  // E6-2 (P0-4): Veiled Exalted Orb closed-loop MC (both locked-veiled-exalt AND two-step-second-side veiled-exalt!)
  {
    const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.tags.includes('dex_armour') && !b.tags.includes('str_armour') && !b.tags.includes('int_armour'))
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)
    const supp = bMods.find((m) => m.source === 'natural' && /法术伤害压制率/.test(m.effectKey))
    const fire = bMods.find((m) => m.source === 'natural' && m.effectKey === '+#% 火焰抗性')
    const chaos = bMods.find((m) => m.source === 'natural' && m.effectKey === '+#% 混沌抗性')
    const veiledMs = bMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /移动速度加快/.test(m.effectKey) && /猛攻/.test(m.effectKey))
    const life = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
    const fracVar = { kind: 'fractured', influences: [], fracturedTierId: supp.tiers[0].id, implicits: [] }

    const sSupp = resolveExplicitTargetSpec(dataset, boots, 86, buildExplicitTargetEntry(dataset, boots, 86, { modifier: supp, minTierId: supp.tiers[0].id, isFracturedOnSource: true }), prices)
    const sFire = resolveExplicitTargetSpec(dataset, boots, 86, buildExplicitTargetEntry(dataset, boots, 86, { modifier: fire, minTierId: fire.tiers[1].id }), prices)
    const sChaos = resolveExplicitTargetSpec(dataset, boots, 86, buildExplicitTargetEntry(dataset, boots, 86, { modifier: chaos, minTierId: chaos.tiers[1].id }), prices)
    const sVeil = resolveExplicitTargetSpec(dataset, boots, 86, buildExplicitTargetEntry(dataset, boots, 86, { modifier: veiledMs, minTierId: veiledMs.tiers[0].id }), prices)
    const sLife = resolveExplicitTargetSpec(dataset, boots, 86, buildExplicitTargetEntry(dataset, boots, 86, { modifier: life, minTierId: life.tiers[1].id }), prices)
    const envyEss = sChaos.matchingEssences.find((e) => e.canReforgeRare && e.essenceTier >= 6)

    // Mode A: locked-veiled-exalt (满 3 后缀含 1 破裂在 3.30.0 必须用全量锁后缀)
    const polVe1 = {
      kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sSupp, sChaos, sFire],
      stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: envyEss, targetSpecs: [sChaos, sFire], reqOpenP: 1, reqOpenS: 0 },
      stage2: { mode: 'locked-veiled-exalt', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', veiledTarget: sVeil, blockCraft: null, reqOpenAfter: 0, useEldritchUnbrick: true }
    }
    const mcVe1 = simulatePolicyMonteCarlo(polVe1, {
      dataset, base: boots, itemLevel: 86, variant: fracVar, targetSpecs: [sSupp, sChaos, sFire, sVeil], priceMap: prices, trials: 120, seed: 202661
    })
    assert.equal(mcVe1.illegalCount, 0, `[E6-2a] locked-veiled-exalt 必须 0 非法零崩溃: ${JSON.stringify(mcVe1.sampleErrors)}`)
    assert.equal(mcVe1.successRate, 1)

    // Mode B: two-step-second-side with step2b.kind === 'veiled-exalt'
    const polVe2 = {
      kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sSupp, sChaos, sFire],
      stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: envyEss, targetSpecs: [sChaos, sFire], reqOpenP: 1, reqOpenS: 0 },
      stage2: {
        mode: 'two-step-second-side',
        step2a: { mode: 'eldritch-chaos', targetSpecs: [sLife], reqOpenAfter: 2, useEldritchRescue: true },
        step2b: { kind: 'veiled-exalt', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', specA: sLife, specB: sVeil, blockCraft: null, reqOpenAfter: 0 }
      }
    }
    const mcVe2 = simulatePolicyMonteCarlo(polVe2, {
      dataset, base: boots, itemLevel: 86, variant: fracVar, targetSpecs: [sSupp, sChaos, sFire, sLife, sVeil], priceMap: prices, trials: 60, seed: 202662
    })
    assert.equal(mcVe2.illegalCount, 0, `[E6-2b] two-step veiled-exalt 必须 0 非法零崩溃: ${JSON.stringify(mcVe2.sampleErrors)}`)
    assert.equal(mcVe2.successRate, 1)
    console.log(`[E6-2 · P0-4 加密崇高闭环] locked-veiled-exalt MC=${mcVe1.meanChaos.toFixed(1)}c (0非法), two-step veiled-exalt MC=${mcVe2.meanChaos.toFixed(1)}c (0非法)`)
  }

  // E6-3 (P1-1): Multi-step full-slot annulment Markov exact formula vs closed-loop MC (T=2, J=1, S=3)
  {
    const mk = solveLockedRerollWithFullBrickMarkov({
      stage1Chaos: 100, attemptChaos: 50, pHitClean: 0.25, pMissFull: 0.5,
      annulCostChaos: 8, nonFracFirstCount: 2, nonFracFirstJunkCount: 1, nonFracSecondFullCount: 3
    })
    // Closed form check: pBrickGivenFull = T/(T+S) = 2/5 = 0.4; annulsPerFullMiss = 1 + J/(T+S+1) = 1 + 1/6 = 7/6
    // expectedAttempts = 1/0.25 = 4; expectedUnbrickAnnuls = 4 * 0.5 * (7/6) = 7/3; expectedStage1Restarts = 4 * 0.5 * 0.4 = 0.8
    assert.ok(Math.abs(mk.expectedUnbrickAnnuls - (7 / 3)) < 1e-9, `[E6-3] 期望多步剥离石应为 7/3，实得 ${mk.expectedUnbrickAnnuls}`)
    assert.ok(Math.abs(mk.expectedStage1Restarts - 0.8) < 1e-9, `[E6-3] 期望重启次数应为 0.8，实得 ${mk.expectedStage1Restarts}`)
  }

  // E6-4 (P1-3c): Same-group split 2-line crafted vs merged 1-line natural (MinionAttackSpeedAndCastSpeed)
  {
    const wand = dataset.bases.find((b) => b.name.includes('召集法杖'))
    const natMinionSpd = dataset.modifiers.find((m) => m.modifierProfileId === wand.modifierProfileId && m.source === 'natural' && m.groupId === 'MinionAttackSpeedAndCastSpeed')
    const craftMinionSpd = dataset.modifiers.find((m) => m.source === 'crafted' && m.groupId === 'MinionAttackSpeedAndCastSpeed' && m.craftedOptions?.length)
    assert.ok(natMinionSpd && craftMinionSpd, '[E6-4] 召集法杖应存在自然单行与工艺双行 MinionAttackSpeedAndCastSpeed')
    const optTop = craftMinionSpd.craftedOptions[0]
    const specFromCraft = resolveExplicitTargetSpec(dataset, wand, 86, buildExplicitTargetEntry(dataset, wand, 86, { modifier: craftMinionSpd, minTierId: optTop.id }), prices)
    assert.equal(specFromCraft.hasNaturalRoll, true, '[E6-4] 双行工艺召唤攻施速应识别到自然单行合并词缀池')
    assert.equal(entrySatisfiesTargetSpec(natMinionSpd, natMinionSpd.tiers[0], specFromCraft), true, '[E6-4] 自然 T1 单行合并召唤攻施速必须满足双行工艺门槛')
    assert.equal(entrySatisfiesTargetSpec(natMinionSpd, natMinionSpd.tiers[natMinionSpd.tiers.length - 1], specFromCraft), false, '[E6-4] 自然低阶单行召唤攻施速不可满足高阶双行工艺门槛')
    console.log('[E6-4 · P1-3c 同组双行拆分等效] MinionAttackSpeedAndCastSpeed 自然 T1 ↔ 工艺双行 双向映射验证通过')
  }
})
