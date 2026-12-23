import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { craftedOptionMatchesBase } from '../electron/modules/crafting/variantRules.js'
import { FOSSIL_DEFINITIONS, CHAOTIC_RESONATORS } from '../electron/modules/crafting/fossilRules.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { executeManualHarvestCraft } from '../electron/modules/crafting/manual/harvest.js'
import { rolledAffix } from '../electron/modules/crafting/actionProviders.js'
import { createSeededRandom } from '../electron/modules/crafting/optimizer.js'
import {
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
    const matronLockChaos = 1.5 * prices['beast:wild-bristle-matron'] + 0.5 * prices['currency:scouring']
    const attChaos = matronLockChaos + prices['currency:veiled-chaos-orb']
      + vcMetrics.pBlockApplied * (vcMetrics.unveilOpt.blockCraft?.chaosCost || 0)
      + vcMetrics.pBlockRemovedAfterHit * prices['currency:scouring']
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
          mode: 'locked-veiled-chaos', lockKind: 'matron-lock', requiredMinLock: 2,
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
    assert.equal(res.plans[0].startingVariant.acquisitionMode, 'clean', `[E3a] 破裂更贵时必须自动放弃破裂走白底直做，实得: ${res.plans[0].startingVariant.acquisitionMode} (${res.plans[0].name})`)
    console.log(`[E3a · 破裂更贵不用破裂] 自动选择白底直做=${res.plans[0].expectedChaos.toFixed(1)}c (< 4x破溃宝珠 ${4 * prices['currency:fracturing']}c)`)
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
    const top = res.plans[0]
    assert.equal(top.startingVariant.acquisitionMode, 'self-fracture', `[E3b] 高难3前缀物理斧应自动发现 1/4 破溃自敲路线，实得: ${top.startingVariant.acquisitionMode} (${top.name})`)
    assert.equal(top.policy?.kind, 'self-fracture', '[E3b] 自制破溃方案必须带有完整 self-fracture 可执行 policy')
    const specs = buildSpecs(axe, 86, targets)
    const leg = validatePolicyLegality(top.policy, dataset, axe, 86, top.startingVariant)
    assert.equal(leg.legal, true, `[E3b] self-fracture 合法性失败: ${leg.violations.join('; ')}`)
    const cleanBest = res.plans.find((p) => p.startingVariant?.acquisitionMode === 'clean')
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
