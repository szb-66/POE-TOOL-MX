import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { craftedOptionMatchesBase } from '../electron/modules/crafting/variantRules.js'
import { FOSSIL_DEFINITIONS, CHAOTIC_RESONATORS } from '../electron/modules/crafting/fossilRules.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { buildExplicitTargetEntry } from '../electron/modules/crafting/planner/targetParser.js'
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
      secondSideFracCount: 0, veiledTarget: specs[3], reqOpenSecondAfter: 1, priceMap: prices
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

    const topPlan = autoRes.plans[0]
    assert.ok(topPlan.policy, `[${bm.id}] 自动最优方案必须包含可执行策略 IR 供独立真值校验`)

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
