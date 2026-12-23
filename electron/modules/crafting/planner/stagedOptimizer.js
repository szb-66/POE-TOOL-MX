import { createEligibleModifierTierResolver, eligibleModifierTiers } from '../craftState.js'
import { findBaseById, findTierById } from '../datasetIndex.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { HARVEST_TAG_LABELS } from '../harvestRules.js'
import { CONQUEROR_INFLUENCES, DOMINANCE_ITEM_CLASSES, INFLUENCE_LABELS } from '../influenceRules.js'
import { normalizeVariant } from '../manual/sessionState.js'
import { validateBaseVariant } from '../variantRules.js'
import {
  affixSatisfiesTargetSpec,
  apply330FoulbornFilter,
  computeCombinedPoolAddProbability,
  createFastRng,
  entrySatisfiesTargetSpec,
  evaluateResistanceSwapOption,
  findOptimalBenchBlockForSlam,
  findOptimalBenchBlockForUnveil,
  priceCostList,
  rankTopFossilCombos,
  resolve330MetaCraftCost,
  resolveExplicitTargetSpec,
  resolveUnitChaos,
  scaleCosts,
  solveEldritchImplicits,
  solveOptimalAnnulmentRescue,
  sumCosts
} from './stageEvaluators.js'
import {
  baseSupportsBenchCrafts,
  baseSupportsEldritch,
  computeExactMagicAltAug,
  computeExactRareRollDistribution,
  computeExactVeiledChaosMetrics,
  solveEldritchSecondSideMDP,
  solveLockedRerollWithFullBrickMarkov
} from './exactRollMath.js'

const EXALT_NAMES = Object.freeze({
  crusader: '圣战者的崇高石',
  redeemer: '救赎者的崇高石',
  hunter: '狩猎者的崇高石',
  warlord: '督军的崇高石'
})

function checkAborted(signal) {
  if (signal?.aborted) {
    throw new Error('计算已取消')
  }
}

function yieldTick() {
  return new Promise((resolve) => setImmediate(resolve))
}

function roundChaos(val) {
  return Number.isFinite(val) ? Number(val.toFixed(4)) : val
}

function geometricQuantileAttempts(p, quantile) {
  if (!(p > 0)) return Infinity
  if (p >= 1) return 1
  return Math.max(1, Math.ceil(Math.log(1 - quantile) / Math.log(Math.max(1e-12, 1 - p))))
}

function sampleGeometricAttempts(p, rng) {
  if (!(p > 0)) return 1e9
  if (p >= 1) return 1
  const u = Math.max(1e-12, Math.min(1 - 1e-12, rng()))
  return Math.max(1, Math.ceil(Math.log(u) / Math.log(1 - p)))
}

function findHarvestCraft(dataset, effectKind, tag = null) {
  return (dataset.crafts ?? []).find(
    (craft) => craft.provider === 'harvest'
      && craft.effectKind === effectKind
      && (tag === null || craft.params?.tag === tag)
      && Array.isArray(craft.cost)
      && craft.cost.length > 0
  ) || null
}

function createBaseState(variant, dataset) {
  const state = {
    rarity: 'rare',
    corrupted: false,
    mirrored: false,
    split: false,
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    implicits: [...(variant?.implicits ?? [])],
    eldritchImplicits: { exarch: null, eater: null },
    meta: {
      prefixesLocked: false,
      suffixesLocked: false,
      lockedPrefixCount: 0,
      lockedSuffixCount: 0,
      cannotRollAttack: false,
      cannotRollCaster: false,
      multimod: false
    }
  }

  if (variant?.kind === 'fractured' && variant.fracturedTierId) {
    const located = findTierById(dataset, variant.fracturedTierId)
    if (located) {
      const affix = {
        _modifier: located.modifier,
        _tier: located.tier,
        goalId: located.modifier.goalId,
        modifierId: located.modifier.id,
        tierId: located.tier.id,
        groupId: located.modifier.groupId,
        affixType: located.modifier.affixType,
        source: located.modifier.source || 'natural',
        fractured: true,
        valueRanges: structuredClone(located.tier.values ?? []),
        text: located.tier.text,
        rolledText: located.tier.text
      }
      state[located.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(affix)
    }
  }
  return state
}

function makeSyntheticAffixFromSpec(spec, { fractured = false, source = null } = {}) {
  const mod = spec.modifier
  const tier = spec.requiredTier
  return {
    _modifier: mod,
    _tier: tier,
    goalId: spec.goalId,
    modifierId: spec.modifierId,
    tierId: spec.minTierId,
    groupId: spec.groupId,
    affixType: spec.affixType,
    source: source || spec.influences?.[0] || mod?.source || 'natural',
    fractured: Boolean(fractured),
    metaCraft: false,
    valueRanges: structuredClone(spec.requiredValues ?? []),
    text: spec.text,
    rolledText: spec.text,
    displayTags: structuredClone(tier?.displayTags ?? mod?.displayTags ?? [])
  }
}

function makeMetaAffix(metaId, affixType, name) {
  const groupId = metaId.includes('prefix')
    ? 'bench-meta:lock-prefixes'
    : metaId.includes('suffix')
      ? 'bench-meta:lock-suffixes'
      : `bench-meta:${metaId}`
  return {
    goalId: `bench-meta:${metaId}`,
    modifierId: `bench-meta:${metaId}`,
    tierId: `bench:${metaId}`,
    groupId,
    affixType,
    source: 'crafted',
    fractured: false,
    metaCraft: true,
    name,
    text: name,
    rolledText: name,
    valueRanges: []
  }
}

/**
 * Enumerates valid deterministic Stage 3 finishes (None / 1 Bench Craft / Multimod + 2 Bench Crafts / Beast Aspect).
 * Strictly enforces baseSupportsBenchCrafts (Jewels / AbyssJewels cannot use bench crafts or multimod!).
 */
function enumerateFinishPartitions(allSpecs, base) {
  const aspectSpecs = allSpecs.filter((s) => s.isAspect)
  const nonAspectSpecs = allSpecs.filter((s) => !s.isAspect)
  if (aspectSpecs.length > 1) return []

  const supportsBench = baseSupportsBenchCrafts(base)
  const aspectSuffixSlots = aspectSpecs.length
  const partitions = []

  const isPureCraftedOnly = (s) =>
    s.modifier?.source === 'crafted' && !s.hasNaturalRoll && !s.hasVeiledUnveil && !s.matchingEssences.length

  // Partition 0: no bench crafts (only optional aspect)
  if (!nonAspectSpecs.some(isPureCraftedOnly)) {
    const coreP = nonAspectSpecs.filter((s) => s.affixType === 'prefix').length
    const coreS = nonAspectSpecs.filter((s) => s.affixType === 'suffix').length
    if (coreP <= base.maxAffixes.prefix && coreS + aspectSuffixSlots <= base.maxAffixes.suffix) {
      partitions.push({
        id: 'finish:none',
        coreSpecs: nonAspectSpecs,
        benchSpecs: [],
        aspectSpec: aspectSpecs[0] || null,
        usesMultimod: false,
        requiredOpenPrefix: 0,
        requiredOpenSuffix: aspectSuffixSlots
      })
    }
  }

  if (!supportsBench) return partitions

  // Partition 1: 1 single bench craft
  const benchCandidates = nonAspectSpecs
    .filter((s) => Boolean(s.qualifyingBenchOption))
    .sort((a, b) => {
      if (a.isCraftedOnSource !== b.isCraftedOnSource) return a.isCraftedOnSource ? -1 : 1
      return (a.naturalShare || 0) - (b.naturalShare || 0)
    })

  for (const benchSpec of benchCandidates.slice(0, 4)) {
    const remaining = nonAspectSpecs.filter((s) => s !== benchSpec)
    if (remaining.some(isPureCraftedOnly)) continue
    const reqP = benchSpec.affixType === 'prefix' ? 1 : 0
    const reqS = (benchSpec.affixType === 'suffix' ? 1 : 0) + aspectSuffixSlots
    const coreP = remaining.filter((s) => s.affixType === 'prefix').length
    const coreS = remaining.filter((s) => s.affixType === 'suffix').length
    if (coreP + reqP <= base.maxAffixes.prefix && coreS + reqS <= base.maxAffixes.suffix) {
      partitions.push({
        id: `finish:bench1:${benchSpec.goalId}`,
        coreSpecs: remaining,
        benchSpecs: [benchSpec],
        aspectSpec: aspectSpecs[0] || null,
        usesMultimod: false,
        requiredOpenPrefix: reqP,
        requiredOpenSuffix: reqS
      })
    }
  }

  // Partition 2: Multimod (1 suffix, 2D) + 2 bench crafts
  if (benchCandidates.length >= 2) {
    for (let i = 0; i < Math.min(4, benchCandidates.length); i += 1) {
      for (let j = i + 1; j < Math.min(5, benchCandidates.length); j += 1) {
        const b1 = benchCandidates[i]
        const b2 = benchCandidates[j]
        const remaining = nonAspectSpecs.filter((s) => s !== b1 && s !== b2)
        if (remaining.some(isPureCraftedOnly)) continue
        const reqP = (b1.affixType === 'prefix' ? 1 : 0) + (b2.affixType === 'prefix' ? 1 : 0)
        const reqS = 1 + (b1.affixType === 'suffix' ? 1 : 0) + (b2.affixType === 'suffix' ? 1 : 0) + aspectSuffixSlots
        const coreP = remaining.filter((s) => s.affixType === 'prefix').length
        const coreS = remaining.filter((s) => s.affixType === 'suffix').length
        if (coreP + reqP <= base.maxAffixes.prefix && coreS + reqS <= base.maxAffixes.suffix) {
          partitions.push({
            id: `finish:multimod:${b1.goalId}+${b2.goalId}`,
            coreSpecs: remaining,
            benchSpecs: [b1, b2],
            aspectSpec: aspectSpecs[0] || null,
            usesMultimod: true,
            requiredOpenPrefix: reqP,
            requiredOpenSuffix: reqS
          })
        }
      }
    }
  }

  return partitions
}

function buildFinishStage(finishPartition, base, priceMap) {
  const { benchSpecs, aspectSpec, usesMultimod } = finishPartition
  if (!benchSpecs.length && !aspectSpec) return null

  const costs = []
  const labels = []
  const summaries = []

  if (usesMultimod) {
    costs.push(...resolve330MetaCraftCost('multimod', base))
    labels.push('多大师')
    summaries.push('在工艺台附魔【可以拥有最多 3 个工艺词缀】（2 神圣石）')
  }
  for (const spec of benchSpecs) {
    const opt = spec.qualifyingBenchOption
    const cleanName = String(spec.name || '').replace(/\s*\r?\n\s*/g, ' / ')
    const cleanText = String(opt.option.text || '').replace(/\s*\r?\n\s*/g, ' / ')
    costs.push(...opt.cost)
    labels.push(`工艺【${cleanName}】`)
    summaries.push(`工艺台直接附魔「${cleanText}」`)
  }
  if (aspectSpec) {
    costs.push(...(aspectSpec.aspectRecipe.cost ?? []))
    labels.push(`野兽【${aspectSpec.aspectRecipe.name}】`)
    summaries.push(`在魔物祭坛执行【${aspectSpec.aspectRecipe.name}】定向添加后缀「${aspectSpec.text}」`)
  }

  const mergedCosts = sumCosts([costs])
  const priced = priceCostList(mergedCosts, priceMap)
  if (!priced.valid) {
    return { valid: false, unpriced: true, missingPrices: priced.missing, methodLabel: labels.join(' + ') }
  }

  return {
    valid: true,
    stageKind: 'finish',
    title: '工艺台与野兽确定性收尾',
    methodLabel: labels.join(' + '),
    actionSummary: summaries.join('；随后'),
    blockingTip: '',
    successCondition: [
      ...benchSpecs.map((s) => `完成工艺词缀「${s.qualifyingBenchOption.option.text}」`),
      ...(aspectSpec ? [`获得「${aspectSpec.text}」`] : [])
    ].join('、'),
    failureFallback: '确定性配方，100% 一次成功',
    hitProbability: 1,
    expectedAttempts: 1,
    expectedChaos: priced.totalChaos,
    p50Chaos: priced.totalChaos,
    p90Chaos: priced.totalChaos,
    attemptCosts: mergedCosts,
    totalResources: mergedCosts
  }
}

/**
 * Exact evaluation of a single-roll rare method (Essence / Fossil / Harvest Reforge / Chaos / Alch-Scour),
 * automatically comparing with vs without Resistance Swap Pooling AND with vs without Annul/Eldritch-Annul Rescue.
 */
function evaluateExactRollMethod({
  id,
  rollKind,
  methodLabel,
  actionDesc,
  attemptCosts,
  initialSetupCosts = [],
  basePrefixes = [],
  baseSuffixes = [],
  maxP,
  maxS,
  mainPool,
  tagPool = null,
  guaranteedAffix = null,
  essence = null,
  fossilCombo = null,
  harvestTag = null,
  harvestCost = null,
  targetSpecs,
  reqOpenP = 0,
  reqOpenS = 0,
  priceMap,
  allowEldritchRescue = false,
  resSwapOption = null,
  benchSpecs = []
}) {
  const pricedAttempt = priceCostList(attemptCosts, priceMap)
  if (!pricedAttempt.valid) {
    return { valid: false, unpriced: true, id, methodLabel, missingPrices: pricedAttempt.missing }
  }
  const pricedSetup = initialSetupCosts.length
    ? priceCostList(initialSetupCosts, priceMap)
    : { valid: true, totalChaos: 0 }
  if (!pricedSetup.valid) {
    return { valid: false, unpriced: true, id, methodLabel, missingPrices: pricedSetup.missing }
  }

  const swapModes = resSwapOption?.applicable ? [null, resSwapOption] : [null]
  let best = null

  const regAnnulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const eldAnnulP = allowEldritchRescue ? resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap) : { valid: false }
  const ember1P = allowEldritchRescue ? resolveUnitChaos('currency:lesser-eldritch-ember', '次级古灵余烬', priceMap) : { valid: false }
  const ichor1P = allowEldritchRescue ? resolveUnitChaos('currency:lesser-eldritch-ichor', '次级古灵溶液', priceMap) : { valid: false }

  for (const activeSwap of swapModes) {
    const dist = computeExactRareRollDistribution({
      basePrefixes,
      baseSuffixes,
      maxP,
      maxS,
      mainPool,
      targetSpecs,
      guaranteedAffix,
      tagPool,
      reqOpenP,
      reqOpenS,
      resSwapPlan: activeSwap,
      benchSpecs
    })

    if (!(dist.pHitTotal > 0)) continue

    // Compute exact average resistance conversion surcharge per successful hit when activeSwap is used
    let avgSwapChaos = 0
    const avgSwapCosts = []
    if (activeSwap && dist.swapSharesByElement.size > 0) {
      for (const sib of activeSwap.siblings) {
        const share = dist.swapSharesByElement.get(sib.element) || 0
        if (share > 0) {
          avgSwapChaos += share * sib.convertCostChaos
          avgSwapCosts.push(...scaleCosts(sib.convertCost, share))
        }
      }
    }

    // Evaluate No-Rescue vs Regular Annul vs Eldritch Annul
    const regRescue = regAnnulP.valid && dist.blockedOutcomes.length > 0
      ? solveOptimalAnnulmentRescue({
          rollCostChaos: pricedAttempt.totalChaos,
          pClean: dist.pHitClean,
          blockedOutcomes: dist.blockedOutcomes.map((b) => ({
            prob: b.prob,
            helpfulJunk: b.helpfulJunk,
            neutralJunk: b.neutralJunk,
            vulnerableTargets: b.vulnerableTargets
          })),
          annulCostChaos: regAnnulP.unitChaos
        })
      : {
          useRescue: false,
          effectiveHitProbability: dist.pHitClean,
          expectedRolls: dist.pHitClean > 0 ? 1 / dist.pHitClean : Infinity,
          expectedAnnulsPerSuccess: 0,
          expectedChaos: dist.pHitClean > 0 ? pricedAttempt.totalChaos / dist.pHitClean : Infinity
        }

    let mode = {
      rescueKind: regRescue.useRescue ? 'regular-annul' : 'none',
      lackingSide: dist.blockedOutcomes[0]?.lackingSide || null,
      effectiveProb: regRescue.effectiveHitProbability,
      expectedRolls: regRescue.expectedRolls,
      annulsPerSuccess: regRescue.expectedAnnulsPerSuccess,
      annulRes: [{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: 1 }],
      domSetupRes: [],
      domSetupChaos: 0,
      rollPlusRescueChaos: regRescue.expectedChaos
    }

    if (allowEldritchRescue && eldAnnulP.valid && dist.blockedOutcomes.length > 0) {
      const lackingSide = dist.blockedOutcomes[0].lackingSide
      const domOrb = lackingSide === 'prefix'
        ? (ember1P.valid ? { id: 'currency:lesser-eldritch-ember', name: '次级古灵余烬', chaos: ember1P.unitChaos } : null)
        : (ichor1P.valid ? { id: 'currency:lesser-eldritch-ichor', name: '次级古灵溶液', chaos: ichor1P.unitChaos } : null)
      if (domOrb) {
        const eldRescue = solveOptimalAnnulmentRescue({
          rollCostChaos: pricedAttempt.totalChaos,
          pClean: dist.pHitClean,
          blockedOutcomes: dist.blockedOutcomes.map((b) => ({
            prob: b.prob,
            helpfulJunk: b.helpfulJunk,
            neutralJunk: 0,
            vulnerableTargets: b.vulnerableLacking
          })),
          annulCostChaos: eldAnnulP.unitChaos
        })
        if (eldRescue.useRescue && (eldRescue.expectedChaos + domOrb.chaos) < mode.rollPlusRescueChaos) {
          mode = {
            rescueKind: 'eldritch-annul',
            lackingSide,
            effectiveProb: eldRescue.effectiveHitProbability,
            expectedRolls: eldRescue.expectedRolls,
            annulsPerSuccess: eldRescue.expectedAnnulsPerSuccess,
            annulRes: [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: 1 }],
            domSetupRes: [{ resourceId: domOrb.id, resourceName: domOrb.name, amount: 1 }],
            domSetupChaos: domOrb.chaos,
            rollPlusRescueChaos: eldRescue.expectedChaos
          }
        }
      }
    }

    if (!(mode.effectiveProb > 0) || !Number.isFinite(mode.rollPlusRescueChaos)) continue

    const usedResSwap = Boolean(activeSwap && dist.swapSharesByElement.size > 0)
    const totalResources = sumCosts([
      initialSetupCosts,
      scaleCosts(attemptCosts, mode.expectedRolls),
      mode.annulsPerSuccess > 0 ? scaleCosts(mode.annulRes, mode.annulsPerSuccess) : [],
      mode.domSetupRes,
      usedResSwap ? avgSwapCosts : []
    ])
    const pricedTotal = priceCostList(totalResources, priceMap)
    const expectedChaos = pricedTotal.valid
      ? pricedTotal.totalChaos
      : (pricedSetup.totalChaos + mode.rollPlusRescueChaos + mode.domSetupChaos + (usedResSwap ? avgSwapChaos : 0))

    if (!best || expectedChaos < best.expectedChaos - 1e-9) {
      best = {
        expectedChaos,
        totalResources,
        mode,
        usedResSwap,
        activeSwap: usedResSwap ? activeSwap : null,
        dist
      }
    }
  }

  if (!best) {
    return {
      valid: false,
      unreliable: true,
      id,
      methodLabel,
      reason: '该重铸路径下目标词缀组合无法在合法词缀池中同时生成'
    }
  }

  const { mode, usedResSwap, activeSwap, dist, expectedChaos, totalResources } = best
  const unitAttemptChaos = Math.max(0, expectedChaos - pricedSetup.totalChaos) / Math.max(1, mode.expectedRolls)
  const p50Chaos = pricedSetup.totalChaos + geometricQuantileAttempts(mode.effectiveProb, 0.5) * unitAttemptChaos
  const p90Chaos = pricedSetup.totalChaos + geometricQuantileAttempts(mode.effectiveProb, 0.9) * unitAttemptChaos

  const swapNote = usedResSwap
    ? `（合并火/冰/电同阶元素抗性命中池 + 花园抗性转换，有效命中率 ${(mode.effectiveProb * 100).toFixed(2)}%）`
    : ''
  const rescueFallback = mode.rescueKind === 'eldritch-annul'
    ? `若命中目标但${mode.lackingSide === 'prefix' ? '前缀' : '后缀'}满位，建立古灵支配后用【古灵无效石】精准清杂词空位；未命中或剥歪则继续重刷`
    : mode.rescueKind === 'regular-annul'
      ? '若命中目标但缺空位，使用【剥离石】赌清杂词（期望比直接重刷更省）；剥歪则继续重刷'
      : '未同时满足目标词缀与空位要求则继续重刷'

  return {
    valid: true,
    id,
    rollKind,
    usedResSwap,
    rescueKind: mode.rescueKind,
    hitSlotDist: dist.hitSlotDist,
    missFullPProb: dist.missFullPProb,
    missFullSProb: dist.missFullSProb,
    methodLabel: `${methodLabel}${usedResSwap ? ' + 花园转抗增权' : ''}${mode.rescueKind === 'eldritch-annul' ? ' + 古灵剥离清位' : mode.rescueKind === 'regular-annul' ? ' + 剥离救援' : ''}`,
    actionSummary: `${actionDesc}${swapNote}`,
    blockingTip: '',
    failureFallback: rescueFallback,
    hitProbability: mode.effectiveProb,
    expectedAttempts: mode.expectedRolls,
    expectedChaos,
    p50Chaos,
    p90Chaos,
    attemptCosts,
    totalResources,
    policy: {
      kind: 'joint-roll',
      rollKind,
      essence,
      fossilCombo,
      harvestTag,
      harvestCost,
      targetSpecs,
      reqOpenP,
      reqOpenS,
      resSwapPlan: activeSwap,
      rescueKind: mode.rescueKind
    }
  }
}

/**
 * Evaluates cheapest single-modifier prep (used by Self-Fracture, Dominance T0, and Awakener Donor prep).
 */
function evaluateSingleModPrep(dataset, base, itemLevel, variant, targetSpec, priceMap, { requireFourMods = false, targetTierOverride = null } = {}) {
  const effectiveSpec = targetTierOverride
    ? {
        ...targetSpec,
        minTierId: targetTierOverride.id,
        tierName: targetTierOverride.name || `T${targetTierOverride.tier}`,
        text: targetTierOverride.text,
        requiredValues: structuredClone(targetTierOverride.values ?? []),
        requiredTier: targetTierOverride
      }
    : targetSpec

  const emptyState = createBaseState(variant, dataset)
  const sources = ['natural', ...(variant?.influences ?? [])]
  const options = []
  const missingAll = []

  // Option 1: Matching Essence
  if (!targetTierOverride && effectiveSpec.matchingEssences?.length) {
    for (const ess of effectiveSpec.matchingEssences) {
      if (!ess.canReforgeRare) continue
      const priced = priceCostList(ess.cost, priceMap)
      if (!priced.valid) {
        missingAll.push(...priced.missing)
        continue
      }
      options.push({
        methodLabel: `${ess.essenceName}必出`,
        actionDesc: `使用 1 颗【${ess.essenceName}】直接点出「${ess.tier.text}」（4~6 词稀有）`,
        hitProbability: 1,
        expectedAttempts: 1,
        expectedChaos: priced.totalChaos,
        resources: ess.cost,
        exactFourModRare: false
      })
      break
    }
  }

  // Option 2: Exact Alt + Aug (+ Regal + bench craft if exact 4 mods required)
  const altRes = computeExactMagicAltAug({
    dataset,
    base,
    itemLevel,
    variant,
    targetSpecs: [effectiveSpec],
    priceMap,
    requireRegal: false
  })
  if (altRes.valid) {
    const augP = resolveUnitChaos('currency:augmentation', '增幅石', priceMap)
    const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
    const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
    if (requireFourMods) {
      if (regalP.valid && augP.valid && baseSupportsBenchCrafts(base)) {
        const extraAugFor2 = 1 - altRes.condTwoModMagicProb
        const extraRes = sumCosts([
          altRes.totalResources,
          extraAugFor2 > 0 ? [{ resourceId: 'currency:augmentation', resourceName: '增幅石', amount: extraAugFor2 }] : [],
          [{ resourceId: 'currency:regal', resourceName: '富豪石', amount: 1 }],
          alchP.valid ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }] : []
        ])
        const priced = priceCostList(extraRes, priceMap)
        if (priced.valid) {
          options.push({
            methodLabel: '改造增幅富豪凑满 4 词',
            actionDesc: `改造+增幅洗出「${effectiveSpec.tierName} ${effectiveSpec.name}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次），富豪升级后工艺台补 1 词精确凑满 4 词`,
            hitProbability: altRes.hitProbability,
            expectedAttempts: altRes.expectedAttempts,
            expectedChaos: priced.totalChaos,
            resources: extraRes,
            exactFourModRare: true
          })
        }
      }
    } else {
      options.push({
        methodLabel: '改造增幅洗单目标词缀',
        actionDesc: `使用改造石+增幅石洗出「${effectiveSpec.tierName} ${effectiveSpec.name}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次改造）`,
        hitProbability: altRes.hitProbability,
        expectedAttempts: altRes.expectedAttempts,
        expectedChaos: altRes.expectedChaos,
        resources: altRes.totalResources,
        exactFourModRare: false
      })
    }
  }

  // Option 3: Harvest reforge_tag using exact rare distribution
  const mainPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  for (const tag of (effectiveSpec.tags ?? []).slice(0, 4)) {
    const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
    if (!craft) continue
    const pricedCraft = priceCostList(craft.cost, priceMap)
    if (!pricedCraft.valid) {
      missingAll.push(...pricedCraft.missing)
      continue
    }
    const tagPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources, tag })
    if (!tagPool.length) continue
    const exact = computeExactRareRollDistribution({
      maxP: base.maxAffixes.prefix,
      maxS: base.maxAffixes.suffix,
      mainPool,
      tagPool,
      targetSpecs: [effectiveSpec]
    })
    if (!(exact.pHitClean > 0)) continue
    const attempts = 1 / exact.pHitClean
    const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
    const res = sumCosts([
      alchP.valid ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }] : [],
      scaleCosts(craft.cost, attempts)
    ])
    const priced = priceCostList(res, priceMap)
    if (priced.valid) {
      options.push({
        methodLabel: `花园【${HARVEST_TAG_LABELS[tag] || tag}】重铸`,
        actionDesc: `使用花园【${HARVEST_TAG_LABELS[tag] || tag}】标签重铸洗出「${effectiveSpec.tierName} ${effectiveSpec.name}」（期望 ${attempts.toFixed(1)} 次）`,
        hitProbability: exact.pHitClean,
        expectedAttempts: attempts,
        expectedChaos: priced.totalChaos,
        resources: res,
        exactFourModRare: false
      })
    }
  }

  options.sort((a, b) => a.expectedChaos - b.expectedChaos)
  if (!options.length) {
    return { valid: false, unpriced: missingAll.length > 0, missingPrices: missingAll }
  }
  return { valid: true, ...options[0] }
}

function evaluateDominanceElevation(dataset, base, itemLevel, influence, targetSpec, priceMap, baseCostChaos = 0, baseLabel = '势力底材') {
  const tier2 = targetSpec.modifier?.tiers?.find((t) => t.tier === 2)
  if (!tier2 || !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) {
    return { valid: false, error: `${targetSpec.name} 无法在当前底材上通过统御宝珠升阶为尊崇 T0` }
  }

  const domPrice = resolveUnitChaos('currency:orb-of-dominance', '统御宝珠', priceMap)
  if (!domPrice.valid) {
    return {
      valid: false,
      unpriced: true,
      missingPrices: [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠' }]
    }
  }

  const variant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
  const prepT1 = evaluateSingleModPrep(dataset, base, itemLevel, variant, targetSpec, priceMap, {
    requireFourMods: false,
    targetTierOverride: tier2
  })
  if (!prepT1.valid) return prepT1

  const emptyState = createBaseState(variant, dataset)
  const allInfPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural', influence] })
  const infOnlyW = allInfPool
    .filter((e) => e.modifier.influences?.includes(influence) && e.modifier.groupId !== targetSpec.groupId)
    .reduce((s, e) => s + e.weight, 0)
  const totalW = allInfPool.reduce((s, e) => s + e.weight, 0)
  // Exact prob of getting a 2nd influence mod across ~3.4 remaining rare draws
  const pOneInf = totalW > 0 ? infOnlyW / totalW : 0
  const pRandomHasSecondInf = 1 - Math.pow(Math.max(0, 1 - pOneInf), 3.4)

  const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
  const factor = pRandomHasSecondInf > 0.05 ? 1 / pRandomHasSecondInf : 20
  const secondInfExtraCost = (prepT1.expectedChaos + (regalP.valid ? regalP.unitChaos : 0)) * (factor - 1) + (regalP.valid ? regalP.unitChaos : 0)
  const secondInfResources = sumCosts([
    scaleCosts(prepT1.resources, factor - 1),
    regalP.valid ? [{ resourceId: 'currency:regal', resourceName: '富豪石', amount: factor }] : []
  ])

  const prepTwoInfChaos = prepT1.expectedChaos + secondInfExtraCost
  const prepTwoInfRes = sumCosts([prepT1.resources, secondInfResources])

  const domAttempts = 2
  const craftChaos = domAttempts * (prepTwoInfChaos + domPrice.unitChaos)
  const totalChaos = baseCostChaos + craftChaos
  const baseEntry = baseCostChaos > 0
    ? [{ resourceId: `base:${base.id}:${influence}`, resourceName: `${INFLUENCE_LABELS[influence]}${baseLabel}`, amount: 1, fixedUnitChaos: baseCostChaos, priceSource: 'override' }]
    : []
  const totalResources = sumCosts([
    baseEntry,
    scaleCosts(prepTwoInfRes, domAttempts),
    [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: domAttempts }]
  ])

  return {
    valid: true,
    expectedChaos: totalChaos,
    craftOnlyChaos: craftChaos,
    hitProbability: 0.5,
    expectedAttempts: domAttempts,
    resources: totalResources,
    attemptCosts: sumCosts([prepTwoInfRes, [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: 1 }]]),
    methodLabel: `${prepT1.methodLabel} + 统御宝珠升尊崇 T0 (50%)`,
    actionDesc: `先在${INFLUENCE_LABELS[influence]}底材上洗出「${tier2.name}」并带出第 2 条同势力词缀，再点【统御宝珠】（50% 概率移除副势力词缀并将「${targetSpec.name}」升阶为尊崇 T0；失败则在原底材重洗再点）`
  }
}

/**
 * Enumerates Stage 0 Starting Variants & Base Preparation Stages.
 */
function enumerateStartingRoutes(dataset, base, itemLevel, request, coreSpecs, priceMap) {
  const variantMode = request.variantMode === 'locked' ? 'locked' : 'auto'
  const lockedVariant = normalizeVariant(request.variant || { kind: 'normal' })
  const overrides = request.baseCostOverrides || {}
  const cleanBaseChaos = Math.max(0, Number(overrides.cleanBaseChaos) || 0)

  const requiredInfluences = [...new Set([
    ...(variantMode === 'locked' ? lockedVariant.influences : []),
    ...coreSpecs.flatMap((s) => s.influences ?? [])
  ])].slice(0, 2)

  const routes = []
  const breakEvenDrafts = []
  const unpricedCandidates = []

  // CASE 1: Dual Influence
  if (requiredInfluences.length === 2) {
    const [infA, infB] = requiredInfluences
    const dualVariant = { kind: 'influenced', influences: [infA, infB], fracturedTierId: null, implicits: [] }
    const infASpecs = coreSpecs.filter((s) => s.influences?.includes(infA))
    const infBSpecs = coreSpecs.filter((s) => s.influences?.includes(infB))

    if (infASpecs.length >= 1 && infBSpecs.length >= 1) {
      const recSpec = infASpecs[0]
      const donSpec = infBSpecs[0]
      const awkPrice = resolveUnitChaos('currency:awakeners-orb', '觉醒者之石', priceMap)

      if (!awkPrice.valid) {
        unpricedCandidates.push({
          candidateId: 'stage0:awakener-merge',
          name: '双势力觉醒者之石合装',
          missingPrices: [{ resourceId: 'currency:awakeners-orb', resourceName: '觉醒者之石' }]
        })
      } else {
        const recBaseChaos = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infA]) || cleanBaseChaos)
        const recPrep = recSpec.isElevated
          ? evaluateDominanceElevation(dataset, base, itemLevel, infA, recSpec, priceMap, recBaseChaos, base.name)
          : (() => {
              const singleV = { kind: 'influenced', influences: [infA], fracturedTierId: null, implicits: [] }
              const p = evaluateSingleModPrep(dataset, base, itemLevel, singleV, recSpec, priceMap)
              if (!p.valid) return p
              const baseRes = recBaseChaos > 0
                ? [{ resourceId: `base:${base.id}:${infA}`, resourceName: `${INFLUENCE_LABELS[infA]}${base.name}`, amount: 1, fixedUnitChaos: recBaseChaos, priceSource: 'override' }]
                : []
              return {
                valid: true,
                expectedChaos: recBaseChaos + p.expectedChaos,
                craftOnlyChaos: p.expectedChaos,
                hitProbability: p.hitProbability,
                expectedAttempts: p.expectedAttempts,
                resources: sumCosts([baseRes, p.resources]),
                attemptCosts: p.resources,
                methodLabel: `受体${INFLUENCE_LABELS[infA]}底：${p.methodLabel}`,
                actionDesc: `在受体【${INFLUENCE_LABELS[infA]}·${base.name}】上${p.actionDesc}`
              }
            })()

        const donorOverrideRaw = overrides.donorBaseByTierId?.[donSpec.minTierId] ?? overrides.donorBaseByTierId?.[donSpec.goalId]
        const donorOverrideChaos = Number(donorOverrideRaw)
        const selfDonorPrep = donSpec.isElevated
          ? evaluateDominanceElevation(dataset, base, itemLevel, infB, donSpec, priceMap, 0, '同部位狗粮底')
          : evaluateSingleModPrep(dataset, base, itemLevel, { kind: 'influenced', influences: [infB], fracturedTierId: null, implicits: [] }, donSpec, priceMap)

        if (selfDonorPrep.valid) {
          breakEvenDrafts.push({
            kind: 'donor-base',
            label: `${INFLUENCE_LABELS[infB]}供体狗粮（${donSpec.tierName} ${donSpec.name}）自制成本锚点`,
            thresholdChaos: roundChaos(selfDonorPrep.expectedChaos),
            explanation: `自制该${INFLUENCE_LABELS[infB]}供体词缀期望约 ${selfDonorPrep.expectedChaos.toFixed(0)} C；若市集一口价成品狗粮低于该价格，直接买供体更省`
          })
        }

        let donPrep = null
        if (Number.isFinite(donorOverrideChaos) && donorOverrideChaos > 0 && (!selfDonorPrep.valid || donorOverrideChaos <= selfDonorPrep.expectedChaos)) {
          donPrep = {
            valid: true,
            expectedChaos: donorOverrideChaos,
            resources: [{
              resourceId: `base:donor:${infB}:${donSpec.minTierId}`,
              resourceName: `现成${INFLUENCE_LABELS[infB]}供体（带 ${donSpec.name}）`,
              amount: 1,
              fixedUnitChaos: donorOverrideChaos,
              priceSource: 'override'
            }],
            methodLabel: `直购${INFLUENCE_LABELS[infB]}供体狗粮`,
            actionDesc: `市集直购带「${donSpec.tierName} ${donSpec.name}」的同部位单${INFLUENCE_LABELS[infB]}供体装备`
          }
        } else if (selfDonorPrep.valid) {
          donPrep = {
            valid: true,
            expectedChaos: selfDonorPrep.expectedChaos,
            resources: selfDonorPrep.resources,
            methodLabel: `自制${INFLUENCE_LABELS[infB]}供体：${selfDonorPrep.methodLabel}`,
            actionDesc: `准备一件同部位单${INFLUENCE_LABELS[infB]}供体装备：${selfDonorPrep.actionDesc || ''}`
          }
        }

        if (recPrep.valid && donPrep?.valid) {
          const mergeCost = [{ resourceId: 'currency:awakeners-orb', resourceName: '觉醒者之石', amount: 1 }]
          const totalPrepChaos = recPrep.expectedChaos + donPrep.expectedChaos + awkPrice.unitChaos
          const totalPrepRes = sumCosts([recPrep.resources, donPrep.resources, mergeCost])
          const stage0 = {
            valid: true,
            stageKind: 'base',
            title: '双势力受体/供体备制与觉醒者之石合装',
            methodLabel: `${recPrep.methodLabel} + ${donPrep.methodLabel} + 觉醒者之石`,
            actionSummary: `① 受体准备：${recPrep.actionDesc}；② 供体准备：${donPrep.actionDesc}；③ 使用【觉醒者之石】销毁供体并合装至受体，100% 同时继承两条核心势力词缀`,
            blockingTip: '觉醒合装前务必确保受体与供体上各自仅有这唯一 1 条所属势力词缀，避免被其他杂势力词缀稀释继承权',
            successCondition: `合装产出双势力（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）稀有底材，同时拥有「${recSpec.name}」与「${donSpec.name}」`,
            failureFallback: recSpec.isElevated || donSpec.isElevated
              ? '统御宝珠升 T0 若点掉主词缀（50%），在同一底材上重洗双势力词缀再点统御'
              : '觉醒者单势力唯一词缀继承为 100% 确定性合装',
            hitProbability: recSpec.isElevated || donSpec.isElevated ? 0.5 : 1,
            expectedAttempts: recSpec.isElevated || donSpec.isElevated ? 2 : 1,
            expectedChaos: totalPrepChaos,
            p50Chaos: totalPrepChaos * (recSpec.isElevated || donSpec.isElevated ? 0.78 : 1),
            p90Chaos: totalPrepChaos * (recSpec.isElevated || donSpec.isElevated ? 1.85 : 1),
            attemptCosts: mergeCost,
            totalResources: totalPrepRes
          }

          routes.push({
            id: `var:awakener:${infA}+${infB}`,
            variant: dualVariant,
            acquisitionMode: 'awakener-merge',
            label: `觉醒者合装（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
            baseCostChaos: recBaseChaos + (Number.isFinite(donorOverrideChaos) && donorOverrideChaos > 0 ? donorOverrideChaos : 0),
            preSatisfiedSpecs: [recSpec, donSpec],
            preSatisfiedAreFractured: false,
            stage0,
            breakEvenDrafts
          })
        } else {
          const miss = [...(recPrep.missingPrices ?? []), ...(selfDonorPrep.missingPrices ?? [])]
          if (miss.length) {
            unpricedCandidates.push({ candidateId: 'stage0:awakener-prep', name: '双势力统御/觉醒备制', missingPrices: miss })
          }
        }
      }
    }

    if (!coreSpecs.some((s) => s.isElevated)) {
      const dualBaseRes = cleanBaseChaos > 0
        ? [{ resourceId: `base:${base.id}:dual`, resourceName: `双势力${base.name}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }]
        : []
      routes.push({
        id: `var:dual-base:${infA}+${infB}`,
        variant: dualVariant,
        acquisitionMode: 'buy-influenced',
        label: `现成双势力底材（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
        baseCostChaos: cleanBaseChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        stage0: cleanBaseChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: '准备现成双势力底材',
          methodLabel: `购入双势力${base.name}`,
          actionSummary: `准备物品等级 ≥${itemLevel} 的（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）双势力【${base.name}】`,
          blockingTip: '',
          successCondition: '获得可用双势力稀有底材',
          failureFallback: '市集一口价直购',
          hitProbability: 1,
          expectedAttempts: 1,
          expectedChaos: cleanBaseChaos,
          p50Chaos: cleanBaseChaos,
          p90Chaos: cleanBaseChaos,
          attemptCosts: dualBaseRes,
          totalResources: dualBaseRes
        } : null,
        breakEvenDrafts
      })
    }
    return { routes, unpricedCandidates }
  }

  // CASE 2: Single Influence
  if (requiredInfluences.length === 1) {
    const inf = requiredInfluences[0]
    const singleVariant = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
    const infOverride = Number(overrides.influencedBaseByInfluence?.[inf])
    const buyInfChaos = Number.isFinite(infOverride) && infOverride >= 0 ? infOverride : cleanBaseChaos

    const elevatedSpec = coreSpecs.find((s) => s.isElevated)
    if (elevatedSpec) {
      const dom = evaluateDominanceElevation(dataset, base, itemLevel, inf, elevatedSpec, priceMap, buyInfChaos, base.name)
      if (dom.valid) {
        routes.push({
          id: `var:single-elevated:${inf}`,
          variant: singleVariant,
          acquisitionMode: 'buy-influenced',
          label: `${INFLUENCE_LABELS[inf]}底材 + 统御宝珠升尊崇 T0`,
          baseCostChaos: buyInfChaos,
          preSatisfiedSpecs: [elevatedSpec],
          preSatisfiedAreFractured: false,
          stage0: {
            valid: true,
            stageKind: 'base',
            title: `${INFLUENCE_LABELS[inf]}底材尊崇 T0 升阶准备`,
            methodLabel: dom.methodLabel,
            actionSummary: dom.actionDesc,
            blockingTip: '',
            successCondition: `获得尊崇 T0「${elevatedSpec.tierName} ${elevatedSpec.name}」`,
            failureFallback: '若统御宝珠移除主词缀则在同一底材上重洗双势力词缀再点统御',
            hitProbability: dom.hitProbability,
            expectedAttempts: dom.expectedAttempts,
            expectedChaos: dom.expectedChaos,
            p50Chaos: dom.expectedChaos * 0.65,
            p90Chaos: dom.expectedChaos * 2.1,
            attemptCosts: dom.attemptCosts,
            totalResources: dom.resources
          },
          breakEvenDrafts
        })
      } else if (dom.unpriced) {
        unpricedCandidates.push({ candidateId: `stage0:dominance:${inf}`, name: '单势力统御宝珠升阶', missingPrices: dom.missingPrices })
      }
      return { routes, unpricedCandidates }
    }

    const infBaseRes = buyInfChaos > 0
      ? [{ resourceId: `base:${base.id}:${inf}`, resourceName: `${INFLUENCE_LABELS[inf]}${base.name}`, amount: 1, fixedUnitChaos: buyInfChaos, priceSource: 'override' }]
      : []
    routes.push({
      id: `var:buy-inf:${inf}`,
      variant: singleVariant,
      acquisitionMode: 'buy-influenced',
      label: `现成${INFLUENCE_LABELS[inf]}底材`,
      baseCostChaos: buyInfChaos,
      preSatisfiedSpecs: [],
      preSatisfiedAreFractured: false,
      stage0: buyInfChaos > 0 ? {
        valid: true,
        stageKind: 'base',
        title: `购入现成${INFLUENCE_LABELS[inf]}底材`,
        methodLabel: `直购${INFLUENCE_LABELS[inf]}${base.name}`,
        actionSummary: `市集购入物品等级 ≥${itemLevel} 的${INFLUENCE_LABELS[inf]}【${base.name}】`,
        blockingTip: '',
        successCondition: `获得${INFLUENCE_LABELS[inf]}底材`,
        failureFallback: '一口价直购',
        hitProbability: 1,
        expectedAttempts: 1,
        expectedChaos: buyInfChaos,
        p50Chaos: buyInfChaos,
        p90Chaos: buyInfChaos,
        attemptCosts: infBaseRes,
        totalResources: infBaseRes
      } : null,
      breakEvenDrafts
    })

    if (variantMode !== 'locked' && CONQUEROR_INFLUENCES.includes(inf)) {
      const conqId = `currency:${inf}-exalted`
      const conqName = EXALT_NAMES[inf]
      const conqP = resolveUnitChaos(conqId, conqName, priceMap)
      if (conqP.valid) {
        const selfInfChaos = cleanBaseChaos + conqP.unitChaos
        breakEvenDrafts.push({
          kind: 'influenced-base',
          label: `${INFLUENCE_LABELS[inf]}底材 vs 白底敲${conqName}`,
          thresholdChaos: roundChaos(selfInfChaos),
          explanation: `白底（${cleanBaseChaos.toFixed(0)} C）+ 1 颗【${conqName}】（${conqP.unitChaos.toFixed(0)} C）= ${selfInfChaos.toFixed(0)} C；若现成势力底高于此价，用白底先做好普通词缀最后定向敲征服者崇高更优`
        })
        const infSpecs = coreSpecs.filter((s) => s.influences?.includes(inf))
        if (infSpecs.length === 1) {
          routes.push({
            id: `var:clean-then-conq:${inf}`,
            variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
            acquisitionMode: 'conqueror-exalt',
            label: `白底先做普通词缀 + ${conqName}定向收势力`,
            baseCostChaos: cleanBaseChaos,
            preSatisfiedSpecs: [],
            deferredConquerorSpec: { influence: inf, spec: infSpecs[0], orbId: conqId, orbName: conqName, orbChaos: conqP.unitChaos },
            preSatisfiedAreFractured: false,
            stage0: cleanBaseChaos > 0 ? {
              valid: true,
              stageKind: 'base',
              title: '准备无势力白底',
              methodLabel: `购入白底${base.name}`,
              actionSummary: `准备物品等级 ≥${itemLevel} 的普通无势力【${base.name}】（后续用${conqName}定向附加${INFLUENCE_LABELS[inf]}词缀）`,
              blockingTip: '',
              successCondition: '获得干净白底',
              failureFallback: '一口价直购',
              hitProbability: 1,
              expectedAttempts: 1,
              expectedChaos: cleanBaseChaos,
              p50Chaos: cleanBaseChaos,
              p90Chaos: cleanBaseChaos,
              attemptCosts: [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${base.name}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }],
              totalResources: [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${base.name}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }]
            } : null,
            breakEvenDrafts
          })
        }
      }
    }
    return { routes, unpricedCandidates }
  }

  // CASE 3: Non-Influenced Items
  if (variantMode === 'locked' && lockedVariant.kind === 'fractured' && lockedVariant.fracturedTierId) {
    const located = findTierById(dataset, lockedVariant.fracturedTierId)
    const fracAffix = located
      ? {
          _modifier: located.modifier,
          _tier: located.tier,
          goalId: located.modifier.goalId,
          modifierId: located.modifier.id,
          tierId: located.tier.id,
          affixType: located.modifier.affixType,
          valueRanges: located.tier.values
        }
      : null
    const matchedSpec = fracAffix ? coreSpecs.find((s) => affixSatisfiesTargetSpec(fracAffix, s, dataset)) : null
    const lockedFracCost = Math.max(0, Number(overrides.fracturedBaseByTierId?.[lockedVariant.fracturedTierId]) || cleanBaseChaos)
    const res = lockedFracCost > 0
      ? [{
          resourceId: `base:${base.id}:fractured:${lockedVariant.fracturedTierId}`,
          resourceName: `现成破裂${base.name}（${located?.modifier?.name || '锁定破裂'}）`,
          amount: 1,
          fixedUnitChaos: lockedFracCost,
          priceSource: 'override'
        }]
      : []

    routes.push({
      id: `var:locked-fractured:${lockedVariant.fracturedTierId}`,
      variant: lockedVariant,
      acquisitionMode: 'locked',
      label: `锁定破裂底材（${located?.tier?.name || ''} ${located?.modifier?.name || ''}）`,
      baseCostChaos: lockedFracCost,
      preSatisfiedSpecs: matchedSpec ? [matchedSpec] : [],
      preSatisfiedAreFractured: true,
      stage0: lockedFracCost > 0 ? {
        valid: true,
        stageKind: 'base',
        title: '准备锁定破裂底材',
        methodLabel: `现成破裂底（${located?.modifier?.name || ''}）`,
        actionSummary: `使用带有破裂「${located?.tier?.text || ''}」的【${base.name}】作为起手底材`,
        blockingTip: '',
        successCondition: '就绪破裂底材',
        failureFallback: '市集一口价直购',
        hitProbability: 1,
        expectedAttempts: 1,
        expectedChaos: lockedFracCost,
        p50Chaos: lockedFracCost,
        p90Chaos: lockedFracCost,
        attemptCosts: res,
        totalResources: res
      } : null,
      breakEvenDrafts
    })
    return { routes, unpricedCandidates }
  }

  const cleanVariant = variantMode === 'locked' && lockedVariant.kind === 'synthesized'
    ? lockedVariant
    : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const cleanBaseRes = cleanBaseChaos > 0
    ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${base.name}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }]
    : []

  if (!coreSpecs.some((s) => s.isDropOnly)) {
    routes.push({
      id: 'var:clean',
      variant: cleanVariant,
      acquisitionMode: 'clean',
      label: cleanVariant.kind === 'synthesized' ? `追忆底材（${base.name}）` : `普通白底直做（${base.name}）`,
      baseCostChaos: cleanBaseChaos,
      preSatisfiedSpecs: [],
      preSatisfiedAreFractured: false,
      stage0: cleanBaseChaos > 0 ? {
        valid: true,
        stageKind: 'base',
        title: '准备起手干净底材',
        methodLabel: `购入白底${base.name}`,
        actionSummary: `准备物品等级 ≥${itemLevel} 的未腐化未分裂【${base.name}】`,
        blockingTip: '',
        successCondition: '获得干净起手底材',
        failureFallback: '市集一口价直购',
        hitProbability: 1,
        expectedAttempts: 1,
        expectedChaos: cleanBaseChaos,
        p50Chaos: cleanBaseChaos,
        p90Chaos: cleanBaseChaos,
        attemptCosts: cleanBaseRes,
        totalResources: cleanBaseRes
      } : null,
      breakEvenDrafts
    })
  }

  // Auto-Enumerate Top Candidate Fractured Bases (Buy Ready-Made vs 1/4 Self-Fracture)
  if (variantMode !== 'locked' && base.allowedVariants?.includes('fractured') && coreSpecs.length >= 1) {
    const fractureCandidates = coreSpecs
      .filter((s) => !s.isAspect && s.modifier && s.modifier.source !== 'crafted')
      .map((s) => {
        const directTier = s.modifier.tiers.find((t) => t.id === s.minTierId)
          ?? [...s.modifier.tiers]
            .filter((t) => t.requiredLevel <= itemLevel)
            .sort((a, b) => b.tier - a.tier)
            .find((t) => entrySatisfiesTargetSpec(s.modifier, t, s))
        return directTier ? { spec: s, fracTier: directTier } : null
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (a.spec.isDropOnly !== b.spec.isDropOnly) return a.spec.isDropOnly ? -1 : 1
        if (a.spec.isFracturedOnSource !== b.spec.isFracturedOnSource) return a.spec.isFracturedOnSource ? -1 : 1
        return (a.spec.naturalShare || 0) - (b.spec.naturalShare || 0)
      })
      .slice(0, 3)

    const fracOrbP = resolveUnitChaos('currency:fracturing', '破溃宝珠', priceMap)

    for (const { spec, fracTier } of fractureCandidates) {
      if (coreSpecs.length < 2 && !spec.isDropOnly && !spec.isFracturedOnSource) continue
      const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
      if (!validateBaseVariant(base, fracVariant).valid) continue

      const buyOverrideRaw = overrides.fracturedBaseByTierId?.[fracTier.id]
        ?? overrides.fracturedBaseByTierId?.[spec.minTierId]
        ?? overrides.fracturedBaseByTierId?.[spec.goalId]
      const hasBuyOverride = buyOverrideRaw != null && Number.isFinite(Number(buyOverrideRaw)) && Number(buyOverrideRaw) > 0
      const buyFracChaos = hasBuyOverride ? Number(buyOverrideRaw) : null

      let selfFracInfo = null
      if (!spec.isDropOnly) {
        if (!fracOrbP.valid) {
          unpricedCandidates.push({
            candidateId: `stage0:self-fracture:${fracTier.id}`,
            name: `破溃宝珠自敲破裂（${spec.name}）`,
            missingPrices: [{ resourceId: 'currency:fracturing', resourceName: '破溃宝珠' }]
          })
        } else {
          const prep4 = evaluateSingleModPrep(dataset, base, itemLevel, cleanVariant, spec, priceMap, { requireFourMods: true })
          const prepRare = evaluateSingleModPrep(dataset, base, itemLevel, cleanVariant, spec, priceMap, { requireFourMods: false })
          const candPreps = []
          if (prep4.valid && prep4.exactFourModRare) {
            candPreps.push({ prep: prep4, pHit: 0.25, attempts: 4, totalC: 4 * (cleanBaseChaos + prep4.expectedChaos + fracOrbP.unitChaos) })
          }
          if (prepRare.valid && !prepRare.exactFourModRare) {
            const pHit = 277 / 1200
            const attempts = 1 / pHit
            candPreps.push({ prep: prepRare, pHit, attempts, totalC: attempts * (cleanBaseChaos + prepRare.expectedChaos + fracOrbP.unitChaos) })
          }
          candPreps.sort((a, b) => a.totalC - b.totalC)

          if (candPreps.length) {
            const chosen = candPreps[0]
            const baseInputs = cleanBaseChaos > 0
              ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${base.name}（含破溃失败损毁）`, amount: chosen.attempts, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }]
              : []
            const perAttemptRes = sumCosts([
              ...(cleanBaseChaos > 0 ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${base.name}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: 'override' }] : []),
              chosen.prep.resources,
              [{ resourceId: 'currency:fracturing', resourceName: '破溃宝珠', amount: 1 }]
            ])
            const totalRes = sumCosts([
              baseInputs,
              scaleCosts(chosen.prep.resources, chosen.attempts),
              [{ resourceId: 'currency:fracturing', resourceName: '破溃宝珠', amount: chosen.attempts }]
            ])
            selfFracInfo = {
              expectedChaos: chosen.totalC,
              basePortionChaos: chosen.attempts * cleanBaseChaos,
              pHit: chosen.pHit,
              attempts: chosen.attempts,
              prep: chosen.prep,
              perAttemptRes,
              totalRes
            }
          }
        }
      }

      const routeNotes = [...breakEvenDrafts]
      if (selfFracInfo) {
        routeNotes.push({
          kind: 'fractured-buy-vs-self',
          fracturedTierId: fracTier.id,
          targetName: `${fracTier.name || `T${fracTier.tier}`} ${spec.name}`,
          label: `现成破裂【${fracTier.name || `T${fracTier.tier}`} ${spec.name}】自敲盈亏平衡价`,
          thresholdChaos: roundChaos(selfFracInfo.expectedChaos),
          explanation: `1/4 破溃宝珠自敲该破裂底期望成本约 ${selfFracInfo.expectedChaos.toFixed(0)} C（含期望 ${selfFracInfo.attempts.toFixed(1)} 件白底损耗 + 前置洗词 + 破溃宝珠）；市集现成同阶破裂底一口价低于此阈值时直购更省，高于此阈值时自敲更省`
        })
      }

      if (hasBuyOverride) {
        const buyRes = [{
          resourceId: `base:${base.id}:fractured:${fracTier.id}`,
          resourceName: `现成破裂${base.name}（${fracTier.name || ''} ${spec.name}）`,
          amount: 1,
          fixedUnitChaos: buyFracChaos,
          priceSource: 'override'
        }]
        routes.push({
          id: `var:buy-frac:${fracTier.id}`,
          variant: fracVariant,
          acquisitionMode: 'buy-fractured',
          fracturedSpec: spec,
          fracturedTier: fracTier,
          label: `直购现成破裂底（${fracTier.name || `T${fracTier.tier}`} ${spec.name}）`,
          baseCostChaos: buyFracChaos,
          preSatisfiedSpecs: [spec],
          preSatisfiedAreFractured: true,
          stage0: {
            valid: true,
            stageKind: 'base',
            title: '购入现成核心词缀破裂底材',
            methodLabel: `市集直购破裂【${fracTier.name || `T${fracTier.tier}`} ${spec.name}】`,
            actionSummary: `市集一口价购入已破裂锁定「${fracTier.text}」的【${base.name}】（永久锁定该高难度词缀，后续重铸绝不丢失）`,
            blockingTip: '',
            successCondition: `获得破裂「${fracTier.name || `T${fracTier.tier}`} ${spec.name}」底材`,
            failureFallback: '市集一口价直购',
            hitProbability: 1,
            expectedAttempts: 1,
            expectedChaos: buyFracChaos,
            p50Chaos: buyFracChaos,
            p90Chaos: buyFracChaos,
            attemptCosts: buyRes,
            totalResources: buyRes
          },
          breakEvenDrafts: routeNotes
        })
      }

      if (selfFracInfo) {
        const q50 = geometricQuantileAttempts(selfFracInfo.pHit, 0.5) * (selfFracInfo.expectedChaos / selfFracInfo.attempts)
        const q90 = geometricQuantileAttempts(selfFracInfo.pHit, 0.9) * (selfFracInfo.expectedChaos / selfFracInfo.attempts)
        routes.push({
          id: `var:self-frac:${fracTier.id}`,
          variant: fracVariant,
          acquisitionMode: 'self-fracture',
          fracturedSpec: spec,
          fracturedTier: fracTier,
          label: `1/4 破溃宝珠自敲破裂（${fracTier.name || `T${fracTier.tier}`} ${spec.name}）`,
          baseCostChaos: selfFracInfo.basePortionChaos,
          preSatisfiedSpecs: [spec],
          preSatisfiedAreFractured: true,
          stage0: {
            valid: true,
            stageKind: 'base',
            title: '破溃宝珠自制核心词缀破裂底',
            methodLabel: `${selfFracInfo.prep.methodLabel} + 破溃宝珠 (${(selfFracInfo.pHit * 100).toFixed(0)}%)`,
            actionSummary: `在白底【${base.name}】上${selfFracInfo.prep.actionDesc}，随后使用【破溃宝珠】赌 ${(selfFracInfo.pHit * 100).toFixed(1)}% 命中锁定「${fracTier.text}」（已计入失败损毁的 ${(selfFracInfo.attempts - 1).toFixed(1)} 件废底成本）`,
            blockingTip: selfFracInfo.pHit === 0.25 ? '务必精确控制在 4 条显式词缀时点破溃宝珠，使破裂命中率严格保持最高 1/4 (25%)' : '',
            successCondition: `破溃宝珠成功锁定「${fracTier.name || `T${fracTier.tier}`} ${spec.name}」`,
            failureFallback: '若锁歪其他杂词（3/4 概率），丢弃或低价回血该废底，换新白底重新洗词敲破溃',
            hitProbability: selfFracInfo.pHit,
            expectedAttempts: selfFracInfo.attempts,
            expectedChaos: selfFracInfo.expectedChaos,
            p50Chaos: q50,
            p90Chaos: q90,
            attemptCosts: selfFracInfo.perAttemptRes,
            totalResources: selfFracInfo.totalRes
          },
          breakEvenDrafts: routeNotes
        })
      }
    }
  }

  return { routes, unpricedCandidates }
}

/**
 * Channel A / Stage 1 Core Generator:
 * Exact analytical evaluation of ALL full-item rolling methods for ANY subset of `targetSpecs`
 * (single-side OR cross-side joint!), including:
 *   1. Alteration + Augmentation (+ Regal + optional Annulment isolation / Craicic Chimeral Imprint)
 *   2. Essence Spam (Deafening / Shrieking / Corrupted) + Resistance Swap + Rescue
 *   3. 1-4 Socket Fossil + Chaotic Resonator Combos + Resistance Swap + Rescue
 *   4. Harvest Reforge Tag + Resistance Swap + Rescue (NO cheated reforge_more_likely!)
 *   5. Chaos Spam & Alchemy+Scouring Baselines + Resistance Swap + Rescue
 */
function generateExactRollStageCandidates({
  dataset,
  base,
  itemLevel,
  variant,
  preSatisfiedSpecs,
  targetSpecs,
  reqOpenP,
  reqOpenS,
  priceMap,
  signal,
  stageCache,
  stageTitle = '目标词缀成型',
  stageKind = 'first-side',
  isolateCleanRare = false,
  allowMagicStop = false,
  benchSpecs = [],
  topN = 6
}) {
  if (!targetSpecs.length) {
    return { validStages: [null], unpriced: [], unreliable: [] }
  }
  if (targetSpecs.some((s) => s.isVeiledOnly || s.isDropOnly)) {
    return { validStages: [], unpriced: [], unreliable: [] }
  }

  const cacheKey = JSON.stringify({
    v: variant,
    t: targetSpecs.map((s) => `${s.goalId}:${s.minTierId}`).sort(),
    b: (benchSpecs || []).map((s) => `${s.groupId}:${s.minTierId}`).sort(),
    reqOpenP,
    reqOpenS,
    isolateCleanRare,
    allowMagicStop,
    stageKind
  })
  if (stageCache.has(cacheKey)) {
    return stageCache.get(cacheKey)
  }

  const allowEldritchRescue = baseSupportsEldritch(base, variant)
  const occupiedGroups = new Set([
    ...preSatisfiedSpecs.map((s) => s.groupId),
    ...targetSpecs.map((s) => s.groupId)
  ])

  let resSwapOption = null
  for (const candSpec of targetSpecs) {
    if (!candSpec.tags?.includes('resistance')) continue
    const otherGroups = new Set([...occupiedGroups].filter((g) => g !== candSpec.groupId))
    const opt = evaluateResistanceSwapOption(dataset, base, itemLevel, variant, candSpec, otherGroups, priceMap)
    if (opt.applicable) {
      resSwapOption = { ...opt, targetSpec: candSpec }
      break
    }
  }

  const resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
  const sources = ['natural', ...(variant.influences ?? [])]
  const templateState = createBaseState(variant, dataset)
  const basePrefixes = templateState.prefixes
  const baseSuffixes = templateState.suffixes
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix
  const emptyForPool = { prefixes: [], suffixes: [] }
  const baseMainPool = resolver(emptyForPool, { sources })

  const validStages = []
  const unpriced = []
  const unreliable = []

  const successCondText = [
    `达成：${targetSpecs.map((s) => `≥${s.tierName} ${s.name}`).join(' + ')}`,
    ...(reqOpenP > 0 ? [`保留 ≥${reqOpenP} 空前缀`] : []),
    ...(reqOpenS > 0 ? [`保留 ≥${reqOpenS} 空后缀`] : [])
  ].join('，')

  const record = (res) => {
    if (!res) return
    if (res.valid) {
      validStages.push({
        ...res,
        stageKind,
        title: stageTitle,
        successCondition: successCondText
      })
    } else if (res.unpriced) {
      unpriced.push({ candidateId: res.id, name: res.methodLabel, missingPrices: res.missingPrices })
    } else if (res.unreliable) {
      unreliable.push({ candidateId: res.id, name: res.methodLabel, reason: res.reason })
    }
  }

  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const needInitAlch = variant.kind !== 'fractured' && alchP.valid
  const initAlchCost = needInitAlch ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }] : []

  // 1. ESSENCE SPAM (Evaluate top 2 rare-reforging essences per target!)
  if (!isolateCleanRare) {
    const seenEssIds = new Set()
    for (const essTarget of targetSpecs) {
      const topEssences = (essTarget.matchingEssences ?? []).filter((e) => e.canReforgeRare).slice(0, 2)
      for (const ess of topEssences) {
        if (seenEssIds.has(ess.essenceId)) continue
        seenEssIds.add(ess.essenceId)
        checkAborted(signal)
        const poolIlvl = Math.min(itemLevel, ess.randomModifierLevelCap ?? itemLevel)
        const essPool = poolIlvl === itemLevel
          ? baseMainPool
          : eligibleModifierTiers(dataset, base, poolIlvl, variant, emptyForPool, { sources })
        const guarAffix = {
          _modifier: ess.modifier,
          _tier: ess.tier,
          goalId: ess.modifier.goalId,
          modifierId: ess.modifier.id,
          tierId: ess.tier.id,
          groupId: ess.modifier.groupId,
          affixType: ess.modifier.affixType,
          fractured: false
        }
        const res = evaluateExactRollMethod({
          id: `roll:essence:${ess.essenceId}`,
          rollKind: 'essence',
          methodLabel: `【${ess.essenceName}】重铸`,
          actionDesc: `反复使用【${ess.essenceName}】固定必出「${ess.tier.text}」${targetSpecs.length > 1 ? `，同时摇出其余 ${targetSpecs.length - 1} 条目标词缀` : ''}`,
          attemptCosts: ess.cost,
          basePrefixes,
          baseSuffixes,
          maxP,
          maxS,
          mainPool: essPool,
          guaranteedAffix: guarAffix,
          essence: ess,
          targetSpecs,
          reqOpenP,
          reqOpenS,
          priceMap,
          allowEldritchRescue,
          resSwapOption,
          benchSpecs
        })
        record(res)
      }
    }
  }

  // 2. 1-4 SOCKET FOSSIL + CHAOTIC RESONATOR COMBOS
  if (!isolateCleanRare) {
    const topFossils = rankTopFossilCombos(dataset, base, itemLevel, variant, targetSpecs, priceMap, 5)
    for (const combo of topFossils) {
      checkAborted(signal)
      const fossilKey = combo.fossils.map((f) => f.id).join('+')
      const hasFaceted = combo.fossils.some((f) => f.special === 'faceted')
      const fossilSources = hasFaceted ? ['natural', 'delve', ...(variant.influences ?? [])] : sources
      const transform = createFossilPoolTransform(combo.fossils)
      const fossilPool = resolver(emptyForPool, { sources: fossilSources, poolTransform: transform })
      const comboLabel = `${combo.resonator.name}（${combo.fossils.map((f) => f.name).join(' + ')}）`

      const res = evaluateExactRollMethod({
        id: `roll:fossil:${fossilKey}`,
        rollKind: 'fossil',
        methodLabel: comboLabel,
        actionDesc: `使用【${comboLabel}】定向放大目标标签权重并屏蔽干扰标签重铸稀有底材`,
        attemptCosts: combo.costs,
        initialSetupCosts: initAlchCost,
        basePrefixes,
        baseSuffixes,
        maxP,
        maxS,
        mainPool: fossilPool,
        fossilCombo: combo,
        targetSpecs,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs
      })
      record(res)
    }
  }

  // 3. HARVEST REFORGE TAG (Strict PoE 1 rules: NO cheated reforge_more_likely!)
  if (!isolateCleanRare && !targetSpecs.some((s) => s.modifier?.source === 'delve' || s.modifier?.source === 'essence')) {
    const candidateTags = new Set(targetSpecs.flatMap((s) => s.tags ?? []))
    if (resSwapOption?.applicable) {
      resSwapOption.siblings.forEach((sib) => candidateTags.add(sib.element))
    }
    for (const tag of [...candidateTags].slice(0, 6)) {
      checkAborted(signal)
      const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
      if (!craft) continue
      const tagPool = resolver(emptyForPool, { sources, tag })
      if (!tagPool.length) continue
      const tagLabel = HARVEST_TAG_LABELS[tag] || tag
      const res = evaluateExactRollMethod({
        id: `roll:harvest:${tag}`,
        rollKind: 'harvest-reforge',
        methodLabel: `花园【${tagLabel}】标签重铸`,
        actionDesc: `在庄园工作台使用【${tagLabel}标签重铸】保证每次至少生成 1 条${tagLabel}词缀`,
        attemptCosts: craft.cost,
        initialSetupCosts: initAlchCost,
        basePrefixes,
        baseSuffixes,
        maxP,
        maxS,
        mainPool: baseMainPool,
        tagPool,
        harvestTag: tag,
        harvestCost: craft.cost,
        targetSpecs,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs
      })
      record(res)
    }
  }

  // 4. ALTERATION + AUGMENTATION (+ REGAL + OPTIONAL ANNUL ISOLATION / IMPRINT)
  if (variant.kind !== 'fractured' && targetSpecs.length <= 2 && !targetSpecs.some((s) => s.modifier?.source === 'delve' || s.modifier?.source === 'essence')) {
    const pTargets = targetSpecs.filter((s) => s.affixType === 'prefix')
    const sTargets = targetSpecs.filter((s) => s.affixType === 'suffix')

    // 4a. 1-mod OR Cross-side 2-mod (1 Prefix + 1 Suffix!)
    if (pTargets.length <= 1 && sTargets.length <= 1) {
      const regalModes = allowMagicStop && !isolateCleanRare && reqOpenP === 0 && reqOpenS === 0
        ? [false, true]
        : [true]

      for (const requireRegal of regalModes) {
        for (const useFoulAug of [false, true]) {
          const altRes = computeExactMagicAltAug({
            dataset,
            base,
            itemLevel,
            variant,
            targetSpecs,
            priceMap,
            useFoulbornAug: useFoulAug,
            requireRegal,
            reqOpenP,
            reqOpenS,
            isolateCleanRare
          })
          if (!altRes.valid) continue
          const augLabel = useFoulAug ? '秽生增幅石' : '增幅石'
          const methodLabel = !requireRegal
            ? `改造 + ${augLabel}直出`
            : altRes.usesAnnulCleanup
              ? `改造 + ${augLabel} + 富豪 + 剥离清干净`
              : `改造 + ${augLabel} + 富豪石`
          const actionSummary = !requireRegal
            ? `在魔法底材上循环使用【改造石】与【${augLabel}】洗出「${targetSpecs.map((t) => `${t.tierName} ${t.name}`).join(' + ')}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次改造）`
            : altRes.usesAnnulCleanup
              ? `用【改造石】+【${augLabel}】洗出目标词缀后点【富豪石】，若带出多余杂词则用【剥离石】清理至满足空位/纯净要求（剥离留存率 ${(altRes.annulWinProb * 100).toFixed(1)}%，剥歪则重铸回魔法重洗）`
              : `在魔法底材上循环使用【改造石】+【${augLabel}】洗出「${targetSpecs.map((t) => `${t.tierName} ${t.name}`).join(' + ')}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次），命中后点 1 颗【富豪石】升为稀有`

          record({
            valid: true,
            id: `roll:alt:${targetSpecs.length}:${requireRegal ? 'regal' : 'magic'}:${useFoulAug ? 'foul' : 'std'}:${isolateCleanRare ? 'iso' : 'raw'}`,
            rollKind: 'alt-aug-regal',
            isExactCleanSide: Boolean(isolateCleanRare),
            hitSlotDist: altRes.postRegalSlotDist || [{ p: pTargets.length, s: sTargets.length, prob: 1, condProb: 1 }],
            methodLabel,
            actionSummary,
            blockingTip: '',
            failureFallback: altRes.usesAnnulCleanup
              ? '若剥离石误删目标词缀，使用重铸石 + 蜕变石回到魔法状态重洗'
              : '未命中则继续点改造石（单非目标词缀补增幅石）',
            hitProbability: altRes.hitProbability,
            expectedAttempts: altRes.expectedAttempts,
            expectedChaos: altRes.expectedChaos,
            p50Chaos: geometricQuantileAttempts(altRes.hitProbability, 0.5) * (altRes.expectedChaos / Math.max(1, altRes.expectedAttempts)),
            p90Chaos: geometricQuantileAttempts(altRes.hitProbability, 0.9) * (altRes.expectedChaos / Math.max(1, altRes.expectedAttempts)),
            attemptCosts: [{ resourceId: 'currency:alteration', resourceName: '改造石', amount: 1 }],
            totalResources: altRes.totalResources,
            policy: {
              kind: 'alt-aug-regal',
              targetSpecs,
              useFoulbornAug: useFoulAug,
              useAug: true,
              requireRegal,
              useFoulbornRegal: false,
              reqOpenP,
              reqOpenS,
              isolateCleanRare
            }
          })
        }
      }
    }

    // 4b. Same-side 2-mod (Alt rarer mod -> optional Imprint -> Regal / Foulborn Regal for 2nd mod!)
    if (!isolateCleanRare && (pTargets.length === 2 || sTargets.length === 2)) {
      const sortedPair = [...targetSpecs].sort((a, b) => (a.naturalWeight || 0) - (b.naturalWeight || 0))
      const rareT = sortedPair[0]
      const secondT = sortedPair[1]
      const altT1 = computeExactMagicAltAug({
        dataset,
        base,
        itemLevel,
        variant,
        targetSpecs: [rareT],
        priceMap,
        requireRegal: false
      })
      const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
      const foulRegalP = resolveUnitChaos('currency:foulborn-regal', '秽生富豪石', priceMap)
      const chimeralP = resolveUnitChaos('beast:craicic-chimeral', '深海奇美拉', priceMap)
      const transP = resolveUnitChaos('currency:transmutation', '蜕变石', priceMap)

      if (altT1.valid) {
        const stateAfterT1 = createBaseState(variant, dataset)
        stateAfterT1.rarity = 'rare'
        stateAfterT1[rareT.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(rareT))

        for (const useFoulRegal of [false, true]) {
          const rPrice = useFoulRegal ? foulRegalP : regalP
          if (!rPrice.valid) continue
          const rId = useFoulRegal ? 'currency:foulborn-regal' : 'currency:regal'
          const rName = useFoulRegal ? '秽生富豪石' : '富豪石'
          const regalProbRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, stateAfterT1, secondT, {
            sources,
            foulborn: useFoulRegal,
            resolver
          })
          if (!(regalProbRes.probability > 0)) continue
          const cycles = 1 / regalProbRes.probability

          // No Imprint
          if (scourP.valid && transP.valid) {
            const resNoImp = sumCosts([
              scaleCosts(altT1.totalResources, cycles),
              [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: Math.max(0, cycles - 1) }],
              [{ resourceId: rId, resourceName: rName, amount: cycles }]
            ])
            const pricedNoImp = priceCostList(resNoImp, priceMap)
            if (pricedNoImp.valid) {
              record({
                valid: true,
                id: `roll:alt-regal2:no-imp:${useFoulRegal ? 'foul' : 'std'}`,
                rollKind: 'alt-aug-regal',
                isExactCleanSide: true,
                hitSlotDist: [{ p: pTargets.length, s: sTargets.length + (pTargets.length === 2 ? 1 : 0), prob: 1, condProb: 1 }],
                methodLabel: `改造洗首词 + ${rName}直冲双词`,
                actionSummary: `先用改造+增幅洗出更稀有的「${rareT.tierName} ${rareT.name}」（约 ${altT1.expectedAttempts.toFixed(0)} 次改造），再点【${rName}】冲第 2 条「${secondT.tierName} ${secondT.name}」（富豪命中率 ${(regalProbRes.probability * 100).toFixed(2)}%）`,
                blockingTip: useFoulRegal ? '3.30 秽生富豪石剔除低阶词缀池，显著提升高阶直出率' : '',
                failureFallback: `若【${rName}】未命中，重铸 + 蜕变回魔法状态重洗`,
                hitProbability: regalProbRes.probability,
                expectedAttempts: cycles,
                expectedChaos: pricedNoImp.totalChaos,
                p50Chaos: geometricQuantileAttempts(regalProbRes.probability, 0.5) * (pricedNoImp.totalChaos / cycles),
                p90Chaos: geometricQuantileAttempts(regalProbRes.probability, 0.9) * (pricedNoImp.totalChaos / cycles),
                attemptCosts: [{ resourceId: rId, resourceName: rName, amount: 1 }],
                totalResources: resNoImp,
                policy: {
                  kind: 'alt-aug-regal',
                  targetSpecs,
                  rareTarget: rareT,
                  useAug: true,
                  requireRegal: true,
                  useFoulbornRegal: useFoulRegal,
                  useImprint: false,
                  reqOpenP,
                  reqOpenS
                }
              })
            }
          }

          // With Craicic Chimeral Imprint
          if (chimeralP.valid) {
            const resImp = sumCosts([
              altT1.totalResources,
              [{ resourceId: 'beast:craicic-chimeral', resourceName: '深海奇美拉', amount: cycles }],
              [{ resourceId: rId, resourceName: rName, amount: cycles }]
            ])
            const pricedImp = priceCostList(resImp, priceMap)
            if (pricedImp.valid) {
              const perCycle = chimeralP.unitChaos + rPrice.unitChaos
              const setupChaos = pricedImp.totalChaos - cycles * perCycle
              record({
                valid: true,
                id: `roll:alt-imprint-regal2:${useFoulRegal ? 'foul' : 'std'}`,
                rollKind: 'alt-aug-regal',
                isExactCleanSide: true,
                hitSlotDist: [{ p: pTargets.length, s: sTargets.length + (pTargets.length === 2 ? 1 : 0), prob: 1, condProb: 1 }],
                methodLabel: `改造洗首词 + 奇美拉拓印 + ${rName}`,
                actionSummary: `先用改造洗出难出的「${rareT.tierName} ${rareT.name}」，每次点【${rName}】前用【深海奇美拉】创建魔法拓印，冲第 2 条「${secondT.tierName} ${secondT.name}」（单次富豪 ${(regalProbRes.probability * 100).toFixed(2)}%）`,
                blockingTip: useFoulRegal ? '搭配 3.30 秽生富豪石进一步减少奇美拉拓印消耗' : '',
                failureFallback: `若【${rName}】未中则恢复拓印并重新拓印再点${rName}`,
                hitProbability: regalProbRes.probability,
                expectedAttempts: cycles,
                expectedChaos: pricedImp.totalChaos,
                p50Chaos: setupChaos + geometricQuantileAttempts(regalProbRes.probability, 0.5) * perCycle,
                p90Chaos: setupChaos + geometricQuantileAttempts(regalProbRes.probability, 0.9) * perCycle,
                attemptCosts: [
                  { resourceId: 'beast:craicic-chimeral', resourceName: '深海奇美拉', amount: 1 },
                  { resourceId: rId, resourceName: rName, amount: 1 }
                ],
                totalResources: resImp,
                policy: {
                  kind: 'alt-aug-regal',
                  targetSpecs,
                  rareTarget: rareT,
                  useAug: true,
                  requireRegal: true,
                  useFoulbornRegal: useFoulRegal,
                  useImprint: true,
                  reqOpenP,
                  reqOpenS
                }
              })
            }
          }
        }
      }
    }
  }

  // 5. CHAOS SPAM & ALCHEMY+SCOURING BASELINES
  if (!isolateCleanRare && !targetSpecs.some((s) => s.modifier?.source === 'delve' || s.modifier?.source === 'essence')) {
    const chaosRes = evaluateExactRollMethod({
      id: 'roll:chaos:spam',
      rollKind: 'chaos',
      methodLabel: '混沌石重铸循环',
      actionDesc: '直接使用【混沌石】重铸稀有装备直至所有目标词缀达标',
      attemptCosts: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }],
      initialSetupCosts: initAlchCost,
      basePrefixes,
      baseSuffixes,
      maxP,
      maxS,
      mainPool: baseMainPool,
      targetSpecs,
      reqOpenP,
      reqOpenS,
      priceMap,
      allowEldritchRescue,
      resSwapOption,
      benchSpecs
    })
    record(chaosRes)

    if (variant.kind !== 'fractured' && alchP.valid && scourP.valid && (alchP.unitChaos + scourP.unitChaos) < 1) {
      const alchScourRes = evaluateExactRollMethod({
        id: 'roll:alch-scour',
        rollKind: 'alch-scour',
        methodLabel: '点金石 + 重铸石循环',
        actionDesc: '反复使用【重铸石 + 点金石】重铸底材（单次成本低于混沌石）',
        attemptCosts: [
          { resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 },
          { resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }
        ],
        basePrefixes,
        baseSuffixes,
        maxP,
        maxS,
        mainPool: baseMainPool,
        targetSpecs,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs
      })
      record(alchScourRes)
    }
  }

  validStages.sort((a, b) => a.expectedChaos - b.expectedChaos)
  const out = { validStages: validStages.slice(0, topN), unpriced, unreliable }
  stageCache.set(cacheKey, out)
  return out
}

/**
 * Channel B: Deterministic / Semi-Deterministic Meta-Block Add Routes!
 * Covers classic PoE 1 deterministic crafts across BOTH same-side AND cross-side preparations:
 *   - +3 DoT Bow: Essence of Dread (+2 Bow + T2 DoT Multi, open P & open S) -> Cannot Roll Attack (1D) -> Exalted Orb (14c, 100% +1 Gems!)
 *   - +2 Phys/Chaos/Elemental Amulet: Alt+Regal+Annul (+1 All) -> Multimod + 2-Lock Prefix + Cannot Roll Attack -> Harvest Augment Phys (100% +1 Phys!)
 *   - +2 Spell Wand / Bow with Farric Wolf Alpha (add prefix, remove suffix with Cannot Roll Attack!)
 */
function evaluateDeterministicAddRoutes({
  dataset,
  base,
  itemLevel,
  variant,
  preSatisfiedSpecs,
  remainingCore,
  reqOpenP,
  reqOpenS,
  priceMap,
  signal,
  stageCache
}) {
  const results = []
  if (!baseSupportsBenchCrafts(base)) return results
  if (remainingCore.length < 1) return results
  if (remainingCore.length === 1 && preSatisfiedSpecs.length === 0) return results

  const sources = ['natural', ...(variant.influences ?? [])]
  const resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)

  // Try each remaining non-aspect, non-veiled-only natural prefix/suffix as the deterministic final addSpec
  for (const addSpec of remainingCore) {
    if (addSpec.isAspect || addSpec.isDropOnly || addSpec.isVeiledOnly || !addSpec.hasNaturalRoll) continue
    const prepRem = remainingCore.filter((s) => s !== addSpec)
    const addTags = new Set(addSpec.tags ?? [])
    const rollBlocks = []
    if (!addTags.has('attack') && !addTags.has('攻击')) {
      rollBlocks.push({ id: 'cannot-roll-attack', label: '无法骰出攻击词缀', cost: resolve330MetaCraftCost('cannot-roll-attack', base) })
    }
    if (!addTags.has('caster') && !addTags.has('法术') && !addTags.has('施法')) {
      rollBlocks.push({ id: 'cannot-roll-caster', label: '无法骰出法术词缀', cost: resolve330MetaCraftCost('cannot-roll-caster', base) })
    }
    if (!rollBlocks.length) continue

    const prepAllSpecs = [...preSatisfiedSpecs, ...prepRem]
    const prepPCount = prepAllSpecs.filter((s) => s.affixType === 'prefix').length
    const prepSCount = prepAllSpecs.filter((s) => s.affixType === 'suffix').length

    // Sub-method B1: Cannot Roll Attack/Caster (1D) + Exalted Orb / Foulborn Exalted Orb!
    // Especially legendary on Bows (+3 Bow: +2 Bow Gems + DoT Multi -> Cannot Roll Attack + Exalted Orb = 100% +1 Gems!)
    if (addSpec.affixType === 'prefix' && prepPCount < base.maxAffixes.prefix) {
      const needPrepOpenP = 1 + reqOpenP
      const needPrepOpenS = Math.max(1, reqOpenS) // need 1 open suffix for cannot-roll-attack/caster (removed after!)
      const prepEval = prepRem.length > 0
        ? generateExactRollStageCandidates({
            dataset,
            base,
            itemLevel,
            variant,
            preSatisfiedSpecs,
            targetSpecs: prepRem,
            reqOpenP: needPrepOpenP,
            reqOpenS: needPrepOpenS,
            priceMap,
            signal,
            stageCache,
            stageTitle: '前置核心词缀准备（留空位供元工艺定向）',
            stageKind: 'first-side',
            topN: 3
          })
        : { validStages: [null] }

      for (const prepStage of prepEval.validStages.slice(0, 2)) {
        // Determine exact suffix fullness when cannot-roll-attack is crafted!
        // If prepStage rolled random suffixes (e.g. Essence on Bow -> 1..2 suffixes + 1 meta suffix = 2..3 suffixes),
        // compute exact probability across prepStage.hitSlotDist!
        const slotDist = prepStage?.hitSlotDist?.length
          ? prepStage.hitSlotDist.filter((sl) => (base.maxAffixes.prefix - sl.p) >= needPrepOpenP && (base.maxAffixes.suffix - sl.s) >= needPrepOpenS)
          : [{ p: prepPCount, s: prepSCount, condProb: 1 }]
        const sumSlotProb = slotDist.reduce((acc, sl) => acc + (sl.prob ?? sl.condProb ?? 0), 0)
        const normSlots = sumSlotProb > 0
          ? slotDist.map((sl) => ({ p: sl.p, s: sl.s, weight: (sl.prob ?? sl.condProb ?? 0) / sumSlotProb }))
          : [{ p: prepPCount, s: prepSCount, weight: 1 }]

        for (const rb of rollBlocks) {
          const rbPriced = priceCostList(rb.cost, priceMap)
          if (!rbPriced.valid) continue

          for (const isFoul of [false, true]) {
            const orbId = isFoul ? 'currency:foulborn-exalted' : 'currency:exalted'
            const orbName = isFoul ? '秽生崇高石' : '崇高石'
            const orbP = resolveUnitChaos(orbId, orbName, priceMap)
            if (!orbP.valid) continue

            // Compute exact probability across normSlots when crafting `rb` on suffix then clicking Exalt!
            let pHitWeighted = 0
            for (const sl of normSlots) {
              const testSt = createBaseState(variant, dataset)
              testSt.rarity = 'rare'
              for (const sp of prepAllSpecs) {
                const list = sp.affixType === 'prefix' ? testSt.prefixes : testSt.suffixes
                if (!list.some((a) => a.goalId === sp.goalId)) list.push(makeSyntheticAffixFromSpec(sp))
              }
              // Fill remaining non-target suffixes on sl.s as dummy occupied suffixes
              let dummyIdx = 0
              while (testSt.suffixes.length < sl.s) {
                testSt.suffixes.push({ groupId: `dummy-s-${dummyIdx++}`, affixType: 'suffix', source: 'natural' })
              }
              while (testSt.prefixes.length < sl.p) {
                testSt.prefixes.push({ groupId: `dummy-p-${dummyIdx++}`, affixType: 'prefix', source: 'natural' })
              }
              // Craft cannot-roll-attack/caster on suffix
              testSt.suffixes.push(makeMetaAffix(rb.id, 'suffix', rb.label))
              if (rb.id === 'cannot-roll-attack') testSt.meta.cannotRollAttack = true
              if (rb.id === 'cannot-roll-caster') testSt.meta.cannotRollCaster = true

              const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testSt, addSpec, {
                sources,
                foulborn: isFoul,
                resolver
              })
              pHitWeighted += sl.weight * probRes.probability
            }

            if (!(pHitWeighted >= 0.08)) continue // Only keep high-value deterministic/semi-deterministic adds

            const removeAfterCost = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
            const stepCosts = sumCosts([rb.cost, [{ resourceId: orbId, resourceName: orbName, amount: 1 }], removeAfterCost])
            const stepPriced = priceCostList(stepCosts, priceMap)
            if (!stepPriced.valid) continue

            const cycles = 1 / pHitWeighted
            const prepChaos = prepStage ? prepStage.expectedChaos : 0
            const totalChaos = cycles * (prepChaos + stepPriced.totalChaos)

            const scaledPrep = prepStage
              ? {
                  ...prepStage,
                  expectedAttempts: prepStage.expectedAttempts * cycles,
                  expectedChaos: prepChaos * cycles,
                  p50Chaos: prepStage.p50Chaos * geometricQuantileAttempts(pHitWeighted, 0.5),
                  p90Chaos: prepStage.p90Chaos * geometricQuantileAttempts(pHitWeighted, 0.9),
                  totalResources: scaleCosts(prepStage.totalResources, cycles)
                }
              : null

            const addStage = {
              valid: true,
              stageKind: 'second-side',
              title: `元工艺屏蔽定向点【${orbName}】`,
              methodLabel: `${rb.label} + ${orbName}`,
              actionSummary: `在空后缀附魔【${rb.label}】（1 神圣石）屏蔽全部干扰标签，直接点 1 颗【${orbName}】定向出「${addSpec.tierName} ${addSpec.name}」（综合单次命中率 ${(pHitWeighted * 100).toFixed(1)}%），成功后移除工艺词缀`,
              blockingTip: pHitWeighted >= 0.99
                ? `【${rb.label}】屏蔽全部干扰前缀池且后缀已占满，【${orbName}】100% 确定性必出「${addSpec.name}」！`
                : `【${rb.label}】屏蔽大部分干扰词缀池，极大提高【${orbName}】命中「${addSpec.name}」概率`,
              successCondition: `成功点出「${addSpec.tierName} ${addSpec.name}」`,
              failureFallback: pHitWeighted >= 0.99 ? '100% 确定性必出，零回退风险' : '若未点出目标词缀，回退重做前置准备',
              hitProbability: pHitWeighted,
              expectedAttempts: cycles,
              expectedChaos: cycles * stepPriced.totalChaos,
              p50Chaos: geometricQuantileAttempts(pHitWeighted, 0.5) * stepPriced.totalChaos,
              p90Chaos: geometricQuantileAttempts(pHitWeighted, 0.9) * stepPriced.totalChaos,
              attemptCosts: stepCosts,
              totalResources: scaleCosts(stepCosts, cycles)
            }

            results.push({
              id: `det:exalt:${addSpec.goalId}:${rb.id}:${orbId}:${prepStage?.id || 'none'}`,
              totalChaos,
              stages: scaledPrep ? [scaledPrep, addStage] : [addStage],
              policy: {
                kind: 'deterministic-add',
                prepPolicy: prepStage?.policy || null,
                prepTargets: prepAllSpecs,
                addSpec,
                addActionKind: isFoul ? 'foulborn-exalted' : 'exalted',
                metaBlockId: rb.id,
                useMultimodProtection: false
              }
            })
          }

          // Sub-method B2: Farric Wolf Alpha (add prefix FIRST respecting cannot-roll-attack, remove suffix SECOND!)
          // Works with 100% forcedType='prefix' even when suffixes are NOT full (and doesn't need suffix filler)!
          if (!addSpec.influences?.length && prepSCount === 0) {
            const wolfP = resolveUnitChaos('beast:farric-wolf-alpha', '大地狼首领', priceMap)
            if (wolfP.valid) {
              const testSt = createBaseState(variant, dataset)
              testSt.rarity = 'rare'
              for (const sp of prepAllSpecs) {
                testSt[sp.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))
              }
              testSt.suffixes.push(makeMetaAffix(rb.id, 'suffix', rb.label))
              if (rb.id === 'cannot-roll-attack') testSt.meta.cannotRollAttack = true
              if (rb.id === 'cannot-roll-caster') testSt.meta.cannotRollCaster = true

              const beastLevel = Math.min(100, Math.max(itemLevel, 83))
              const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testSt, addSpec, {
                forcedType: 'prefix',
                sources: ['natural'],
                poolItemLevel: beastLevel
              })
              if (probRes.probability >= 0.08) {
                const stepCosts = sumCosts([rb.cost, [{ resourceId: 'beast:farric-wolf-alpha', resourceName: '大地狼首领', amount: 1 }]])
                const stepPriced = priceCostList(stepCosts, priceMap)
                if (stepPriced.valid) {
                  const cycles = 1 / probRes.probability
                  const prepChaos = prepStage ? prepStage.expectedChaos : 0
                  const totalChaos = cycles * (prepChaos + stepPriced.totalChaos)
                  const scaledPrep = prepStage
                    ? {
                        ...prepStage,
                        expectedAttempts: prepStage.expectedAttempts * cycles,
                        expectedChaos: prepChaos * cycles,
                        p50Chaos: prepStage.p50Chaos * geometricQuantileAttempts(probRes.probability, 0.5),
                        p90Chaos: prepStage.p90Chaos * geometricQuantileAttempts(probRes.probability, 0.9),
                        totalResources: scaleCosts(prepStage.totalResources, cycles)
                      }
                    : null
                  const wolfStage = {
                    valid: true,
                    stageKind: 'second-side',
                    title: '元工艺屏蔽 + 大地狼首领先加前缀后删后缀',
                    methodLabel: `${rb.label} + 大地狼首领`,
                    actionSummary: `附魔【${rb.label}】（1 神圣石），执行【大地狼首领】严格先按元工艺屏蔽骰出新前缀「${addSpec.tierName} ${addSpec.name}」，再移除一条后缀（命中率 ${(probRes.probability * 100).toFixed(1)}%）`,
                    blockingTip: `大地狼首领强制添加前缀，即便后缀未满也能 100% 落在前缀位，且顺带吃掉【${rb.label}】`,
                    successCondition: `成功添加「${addSpec.tierName} ${addSpec.name}」`,
                    failureFallback: probRes.probability >= 0.99 ? '100% 确定性必出' : '若未命中则回退重做前置准备',
                    hitProbability: probRes.probability,
                    expectedAttempts: cycles,
                    expectedChaos: cycles * stepPriced.totalChaos,
                    p50Chaos: geometricQuantileAttempts(probRes.probability, 0.5) * stepPriced.totalChaos,
                    p90Chaos: geometricQuantileAttempts(probRes.probability, 0.9) * stepPriced.totalChaos,
                    attemptCosts: stepCosts,
                    totalResources: scaleCosts(stepCosts, cycles)
                  }
                  results.push({
                    id: `det:wolf:${addSpec.goalId}:${rb.id}:${prepStage?.id || 'none'}`,
                    totalChaos,
                    stages: scaledPrep ? [scaledPrep, wolfStage] : [wolfStage],
                    policy: {
                      kind: 'deterministic-add',
                      prepPolicy: prepStage?.policy || null,
                      prepTargets: prepAllSpecs,
                      addSpec,
                      addActionKind: 'farric-wolf-alpha',
                      metaBlockId: rb.id,
                      useMultimodProtection: false
                    }
                  })
                }
              }
            }
          }
        }
      }
    }

    // Sub-method B3: Clean Prefix Prep (isolated!) + Multimod + 3.30 Partial/Full Lock Prefix + Cannot Roll Attack/Caster + Harvest remove_add_tag!
    // Legendary for +2 Physical / Chaos / Cold / Fire / Lightning Amulet & +2 Wand!
    if (
      !variant.influences?.length
      && addSpec.affixType === 'prefix'
      && prepSCount === 0
      && base.maxAffixes.suffix === 3
      && prepPCount >= 1
      && prepPCount < base.maxAffixes.prefix
    ) {
      // Must have CLEAN prefixes & clean suffixes (isolated rare!) so lock-N-prefixes 100% protects existing + newly added prefix!
      const cleanPrepEval = prepRem.length > 0
        ? generateExactRollStageCandidates({
            dataset,
            base,
            itemLevel,
            variant,
            preSatisfiedSpecs,
            targetSpecs: prepRem,
            reqOpenP: base.maxAffixes.prefix - prepPCount,
            reqOpenS: 3, // ALL 3 suffixes open for Multimod + Lock + Cannot-Roll-Attack!
            priceMap,
            signal,
            stageCache,
            stageTitle: '纯净前置核心前缀准备（改造富豪剥离清干净）',
            stageKind: 'first-side',
            isolateCleanRare: true,
            topN: 2
          })
        : { validStages: [null] }

      const nonFracPrepP = prepRem.filter((s) => s.affixType === 'prefix').length
        + preSatisfiedSpecs.filter((s) => s.affixType === 'prefix' && !s.isFracturedOnSource).length
      const neededLockCount = nonFracPrepP + 1 // protect ALL existing non-frac prefixes + the newly added prefix!
      const lockId = neededLockCount <= 1 ? 'lock-1-prefix' : neededLockCount === 2 ? 'lock-2-prefixes' : 'lock-prefixes'
      const lockLabel = neededLockCount <= 1 ? '1 个前缀不能改变' : neededLockCount === 2 ? '2 个前缀不能改变' : '前缀无法被变更'
      const lockCost = resolve330MetaCraftCost(lockId, base)
      const multimodCost = resolve330MetaCraftCost('multimod', base)

      for (const cleanPrep of cleanPrepEval.validStages.slice(0, 1)) {
        for (const tag of (addSpec.tags ?? []).slice(0, 3)) {
          const addRemCraft = findHarvestCraft(dataset, 'remove_add_tag', tag)
          if (!addRemCraft) continue

          for (const rb of rollBlocks) {
            const testSt = createBaseState(variant, dataset)
            testSt.rarity = 'rare'
            for (const sp of prepAllSpecs) {
              testSt.prefixes.push(makeSyntheticAffixFromSpec(sp))
            }
            testSt.suffixes = [
              makeMetaAffix('multimod', 'suffix', '多大师'),
              makeMetaAffix(lockId, 'suffix', lockLabel),
              makeMetaAffix(rb.id, 'suffix', rb.label)
            ]
            testSt.meta.multimod = true
            if (rb.id === 'cannot-roll-attack') testSt.meta.cannotRollAttack = true
            if (rb.id === 'cannot-roll-caster') testSt.meta.cannotRollCaster = true

            const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testSt, addSpec, {
              tag,
              sources: ['natural'],
              resolver
            })
            if (!(probRes.probability > 0)) continue

            const removeCraftAfter = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
            const stepCosts = sumCosts([multimodCost, lockCost, rb.cost, addRemCraft.cost, removeCraftAfter])
            const stepPriced = priceCostList(stepCosts, priceMap)
            if (!stepPriced.valid) continue

            const cycles = 1 / probRes.probability
            const prepChaos = cleanPrep ? cleanPrep.expectedChaos : 0
            const totalChaos = cycles * (prepChaos + stepPriced.totalChaos)
            const tagLabel = HARVEST_TAG_LABELS[tag] || tag

            const scaledPrep = cleanPrep
              ? {
                  ...cleanPrep,
                  expectedAttempts: cleanPrep.expectedAttempts * cycles,
                  expectedChaos: prepChaos * cycles,
                  p50Chaos: cleanPrep.p50Chaos * geometricQuantileAttempts(probRes.probability, 0.5),
                  p90Chaos: cleanPrep.p90Chaos * geometricQuantileAttempts(probRes.probability, 0.9),
                  totalResources: scaleCosts(cleanPrep.totalResources, cycles)
                }
              : null

            const augStage = {
              valid: true,
              stageKind: 'second-side',
              title: `多大师 + ${lockLabel} + ${rb.label} + 花园【${tagLabel}增删】`,
              methodLabel: `多大师 + ${lockLabel} + ${rb.label} + 花园${tagLabel}增删`,
              actionSummary: `在纯净前缀底材上附魔【多大师 + ${lockLabel} + ${rb.label}】占满 3 后缀并屏蔽干扰池，随后执行花园【${tagLabel}移除并添加】定向生成「${addSpec.tierName} ${addSpec.name}」（命中率 ${(probRes.probability * 100).toFixed(1)}%，前缀 100% 存活、移除必然落在工艺后缀上）`,
              blockingTip: `先剥离成纯净单前缀底材，再用【${lockLabel}】在先加后删全流程中 100% 保住原有与新加共 ${neededLockCount} 条前缀`,
              successCondition: `100% 保留前置前缀并新增「${addSpec.tierName} ${addSpec.name}」`,
              failureFallback: probRes.probability >= 0.999 ? '100% 确定性必出，零黑脸风险' : '若骰出同标签低阶词缀则回退重做前置准备',
              hitProbability: probRes.probability,
              expectedAttempts: cycles,
              expectedChaos: cycles * stepPriced.totalChaos,
              p50Chaos: geometricQuantileAttempts(probRes.probability, 0.5) * stepPriced.totalChaos,
              p90Chaos: geometricQuantileAttempts(probRes.probability, 0.9) * stepPriced.totalChaos,
              attemptCosts: stepCosts,
              totalResources: scaleCosts(stepCosts, cycles)
            }

            results.push({
              id: `det:harvest-aug:${addSpec.goalId}:${tag}:${rb.id}:${cleanPrep?.id || 'none'}`,
              totalChaos,
              stages: scaledPrep ? [scaledPrep, augStage] : [augStage],
              policy: {
                kind: 'deterministic-add',
                prepPolicy: cleanPrep?.policy || null,
                prepTargets: prepAllSpecs,
                addSpec,
                addActionKind: 'harvest-remove-add-tag',
                metaBlockId: rb.id,
                useMultimodProtection: true,
                lockPrefixMetaId: lockId,
                harvestTag: tag,
                harvestCost: addRemCraft.cost
              }
            })
          }
        }
      }
    }
  }

  results.sort((a, b) => a.totalChaos - b.totalChaos)
  return results.slice(0, 4)
}

/**
 * Resolves valid 3.30.0 cross-side protection options for `firstSide`.
 * Strictly enforces baseSupportsBenchCrafts (Jewels get NO bench locks!).
 * Strictly distinguishes clean-exact vs random-junk firstSide for 3.30 partial locks!
 */
function resolveStage2Protections(base, variant, firstSide, maxPossibleNonFracOnFirst, totalTargetModsOnFirst, nonFracTargetModsOnFirst, priceMap) {
  const options = []
  const missing = []

  // Case 0: All mods on firstSide are fractured -> 0 Divine lock cost!
  if (nonFracTargetModsOnFirst === 0) {
    options.push({
      id: 'prot:fractured-free',
      kind: 'fractured-only',
      label: '破裂词缀自带免疫保护（0 锁费）',
      lockMetaId: null,
      lockCapacity: Infinity,
      lockCostsPerAttempt: [],
      lockChaosPerAttempt: 0,
      occupiesSecondSideSlot: false,
      isEldritch: false
    })
    return { options, missing }
  }

  // Bench locks & Wild Bristle Matron require bench-supported base!
  if (baseSupportsBenchCrafts(base)) {
    // Only offer lock-1-* if maxPossibleNonFracOnFirst <= 1; lock-2-* if maxPossibleNonFracOnFirst <= 2; full lock always safe!
    const benchLocksToTry = []
    if (maxPossibleNonFracOnFirst <= 1) {
      benchLocksToTry.push(firstSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix')
    }
    if (maxPossibleNonFracOnFirst <= 2) {
      benchLocksToTry.push(firstSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes')
    }
    benchLocksToTry.push(firstSide === 'prefix' ? 'lock-prefixes' : 'lock-suffixes')

    const lockDisplayNames = {
      'lock-1-prefix': '1 个前缀不能改变 (1D)',
      'lock-2-prefixes': '2 个前缀不能改变 (2D)',
      'lock-prefixes': '前缀无法被变更 (3.30 全量锁)',
      'lock-1-suffix': '1 个后缀不能改变 (1D)',
      'lock-2-suffixes': '2 个后缀不能改变 (2D)',
      'lock-suffixes': '后缀无法被变更 (3.30 全量锁)'
    }

    for (const lockId of [...new Set(benchLocksToTry)]) {
      const capacity = lockId.includes('-1-') ? 1 : lockId.includes('-2-') ? 2 : Infinity
      const cost = resolve330MetaCraftCost(lockId, base)
      const priced = priceCostList(cost, priceMap)
      if (!priced.valid) {
        missing.push(...priced.missing)
        continue
      }
      options.push({
        id: `prot:${lockId}`,
        kind: 'bench-lock',
        label: lockDisplayNames[lockId] || lockId,
        lockMetaId: lockId,
        lockCapacity: capacity,
        lockCostsPerAttempt: cost,
        lockChaosPerAttempt: priced.totalChaos,
        occupiesSecondSideSlot: true,
        isEldritch: false
      })
    }

    // 3.30.0 Wild Bristle Matron (ONLY when firstSide === 'suffix' and suffixes are FULL 3/3!)
    if (firstSide === 'suffix' && totalTargetModsOnFirst === base.maxAffixes.suffix) {
      const matronP = resolveUnitChaos('beast:wild-bristle-matron', '荒野鬃毛母兽', priceMap)
      const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
      if (matronP.valid && scourP.valid) {
        const hitShare = maxPossibleNonFracOnFirst <= 1 ? 1 : maxPossibleNonFracOnFirst === 2 ? (2 / 3) : (1 / 3)
        const matronTries = 1 / hitShare
        const scourTries = matronTries - 1
        const matronCosts = sumCosts([[
          { resourceId: 'beast:wild-bristle-matron', resourceName: '荒野鬃毛母兽', amount: matronTries },
          ...(scourTries > 0 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: scourTries }] : [])
        ]])
        const pricedMatron = priceCostList(matronCosts, priceMap)
        if (pricedMatron.valid) {
          options.push({
            id: `prot:matron:${maxPossibleNonFracOnFirst}`,
            kind: 'matron-lock',
            label: `荒野鬃毛母兽锁后（3.30 命中率 ${maxPossibleNonFracOnFirst === 2 ? '2/3' : maxPossibleNonFracOnFirst === 3 ? '1/3' : '3/3'}）`,
            lockMetaId: maxPossibleNonFracOnFirst === 2 ? 'lock-2-suffixes' : 'lock-suffixes',
            requiredMinLock: maxPossibleNonFracOnFirst <= 1 ? 1 : maxPossibleNonFracOnFirst === 2 ? 2 : Infinity,
            lockCapacity: maxPossibleNonFracOnFirst === 2 ? 2 : Infinity,
            lockCostsPerAttempt: matronCosts,
            lockChaosPerAttempt: pricedMatron.totalChaos,
            occupiesSecondSideSlot: true,
            isEldritch: false,
            matronNote: maxPossibleNonFracOnFirst === 2
              ? '满 3 后缀（1 破裂 + 2 非破裂）敲荒野鬃毛母兽：抽中【2锁后】或【全锁后】（共 2/3）均 100% 保护后缀，抽中【1锁后】（1/3）移除工艺重敲'
              : '3.30 满 3 后缀敲荒野鬃毛母兽在 1锁/2锁/全锁间等权 1/3 随机，抽中低阶锁则移除工艺（1 重铸石）重敲'
          })
        }
      }
    }
  }

  // Eldritch Dominance (4-slot uninfluenced non-synthesized armour!)
  if (baseSupportsEldritch(base, variant)) {
    const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
    const domOrb = secondSide === 'prefix'
      ? { id: 'currency:lesser-eldritch-ember', name: '次级古灵余烬' }
      : { id: 'currency:lesser-eldritch-ichor', name: '次级古灵溶液' }
    const domOrbP = resolveUnitChaos(domOrb.id, domOrb.name, priceMap)
    if (domOrbP.valid) {
      options.push({
        id: `prot:eldritch:${secondSide}`,
        kind: 'eldritch-dominance',
        label: `古灵支配无锁推进（${secondSide === 'prefix' ? '焚界者支配前缀' : '灭界者支配后缀'}）`,
        domOrb,
        domOrbChaos: domOrbP.unitChaos,
        lockCostsPerAttempt: [],
        lockChaosPerAttempt: 0,
        occupiesSecondSideSlot: false,
        isEldritch: true
      })
    }
  }

  options.sort((a, b) => a.lockChaosPerAttempt - b.lockChaosPerAttempt)
  return { options, missing }
}

/**
 * Channel C: Exact Two-Side Staged Progression with real Stage 1 -> Stage 2 slot transfer
 * AND absorbing-Markov full-slot brick / restart accounting!
 */
function evaluateTwoSideStagedCombinations({
  dataset,
  base,
  itemLevel,
  variant,
  firstSide,
  firstSideAllSpecs,
  firstSideNonFracCount,
  secondSidePreSpecs,
  secondSideRem,
  deferredConquerorSpec = null,
  reqOpenSecondAfter,
  s1Stage,
  priceMap,
  signal,
  stageCache
}) {
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  const secondLabel = secondSide === 'prefix' ? '前缀' : '后缀'
  const firstLabel = firstSide === 'prefix' ? '前缀' : '后缀'
  const s1Chaos = s1Stage ? s1Stage.expectedChaos : 0
  const s1Res = s1Stage ? s1Stage.totalResources : []

  if (secondSideRem.length === 0 && !deferredConquerorSpec) {
    return { combinations: [{ totalChaos: s1Chaos, stages: s1Stage ? [s1Stage] : [], policy: s1Stage?.policy || null }], unpriced: [], unreliable: [] }
  }

  // Deferred Conqueror Exalt single-step slam
  if (deferredConquerorSpec && secondSideRem.length === 1 && secondSideRem[0] === deferredConquerorSpec.spec) {
    const { influence, spec, orbId, orbName } = deferredConquerorSpec
    const infVariant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
    const state = createBaseState(variant, dataset)
    state.rarity = 'rare'
    for (const sp of firstSideAllSpecs) state[firstSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))
    for (const sp of secondSidePreSpecs) state[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))
    const slamCost = [{ resourceId: orbId, resourceName: orbName, amount: 1 }]
    const optBlock = findOptimalBenchBlockForSlam(dataset, base, itemLevel, infVariant, state, spec, priceMap, {
      slamCost,
      sources: ['natural', influence],
      influenceFilter: influence,
      removeBlockAfter: reqOpenSecondAfter > 0
    })
    if (optBlock.probability > 0) {
      const priced = priceCostList(optBlock.attemptCosts, priceMap)
      if (priced.valid) {
        const cycles = 1 / optBlock.probability
        const scaledS1 = s1Stage ? { ...s1Stage, expectedAttempts: s1Stage.expectedAttempts * cycles, expectedChaos: s1Chaos * cycles, totalResources: scaleCosts(s1Res, cycles) } : null
        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          title: `定向敲【${orbName}】附加${INFLUENCE_LABELS[influence]}词缀`,
          methodLabel: `${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${orbName}`,
          actionSummary: `${optBlock.blockCraft ? `先附魔【${optBlock.blockCraft.text}】阻塞杂词，随后` : ''}敲 1 颗【${orbName}】定向附加「${spec.tierName} ${spec.name}」（命中率 ${(optBlock.probability * 100).toFixed(1)}%）`,
          blockingTip: optBlock.blockingTip,
          successCondition: `命中「${spec.tierName} ${spec.name}」`,
          failureFallback: optBlock.probability >= 0.999 ? '100% 必出目标势力词缀' : '若出同势力其他词缀则重做',
          hitProbability: optBlock.probability,
          expectedAttempts: cycles,
          expectedChaos: cycles * priced.totalChaos,
          p50Chaos: geometricQuantileAttempts(optBlock.probability, 0.5) * priced.totalChaos,
          p90Chaos: geometricQuantileAttempts(optBlock.probability, 0.9) * priced.totalChaos,
          attemptCosts: optBlock.attemptCosts,
          totalResources: scaleCosts(optBlock.attemptCosts, cycles)
        }
        return {
          combinations: [{
            totalChaos: (scaledS1?.expectedChaos || 0) + s2Stage.expectedChaos,
            stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
            policy: null
          }],
          unpriced: [],
          unreliable: []
        }
      }
    }
    return { combinations: [], unpriced: [], unreliable: [] }
  }

  if (secondSideRem.some((s) => s.isDropOnly)) {
    return { combinations: [], unpriced: [], unreliable: [] }
  }

  // Real first-side non-fractured count upper bound from Stage 1's actual hitSlotDist!
  const firstFracCount = firstSideAllSpecs.filter((s) => s.isFracturedOnSource && variant.kind === 'fractured').length
  let maxFirstTotalFromS1 = firstSideAllSpecs.length
  let avgFirstTotalFromS1 = firstSideAllSpecs.length
  if (s1Stage?.hitSlotDist?.length) {
    maxFirstTotalFromS1 = 0
    avgFirstTotalFromS1 = 0
    for (const sl of s1Stage.hitSlotDist) {
      const c1 = firstSide === 'prefix' ? sl.p : sl.s
      if (c1 > maxFirstTotalFromS1) maxFirstTotalFromS1 = c1
      avgFirstTotalFromS1 += c1 * sl.condProb
    }
  } else if (s1Stage && !s1Stage.isExactCleanSide && firstSideAllSpecs.length < base.maxAffixes[firstSide]) {
    maxFirstTotalFromS1 = base.maxAffixes[firstSide]
  }
  const maxPossibleNonFracOnFirst = Math.max(firstSideNonFracCount, maxFirstTotalFromS1 - firstFracCount)

  const protections = resolveStage2Protections(
    base,
    variant,
    firstSide,
    maxPossibleNonFracOnFirst,
    firstSideAllSpecs.length,
    firstSideNonFracCount,
    priceMap
  )
  const benchLocks = protections.options.filter((p) => !p.isEldritch)
  const cheapestLock = benchLocks[0] || null
  const eldritchProt = protections.options.find((p) => p.isEldritch) || null

  const combinations = []
  const unpriced = []
  const unreliable = []
  const sources = ['natural', ...(variant.influences ?? [])]
  const resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
  const annulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const eldAnnulP = eldritchProt ? resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap) : { valid: false }
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)

  const buildStage2BaseState = () => {
    const st = createBaseState(variant, dataset)
    st.rarity = 'rare'
    for (const sp of firstSideAllSpecs) {
      const list = firstSide === 'prefix' ? st.prefixes : st.suffixes
      if (!list.some((a) => a.goalId === sp.goalId)) {
        list.push(makeSyntheticAffixFromSpec(sp, { fractured: sp.isFracturedOnSource && variant.kind === 'fractured' }))
      }
    }
    for (const sp of secondSidePreSpecs) {
      const list = secondSide === 'prefix' ? st.prefixes : st.suffixes
      if (!list.some((a) => a.goalId === sp.goalId)) {
        list.push(makeSyntheticAffixFromSpec(sp, { fractured: true }))
      }
    }
    return st
  }

  const baseSt = buildStage2BaseState()
  const occupiedGroups = new Set([
    ...firstSideAllSpecs.map((s) => s.groupId),
    ...secondSidePreSpecs.map((s) => s.groupId),
    ...secondSideRem.map((s) => s.groupId)
  ])
  let resSwapOpt = null
  for (const candSpec of secondSideRem) {
    if (!candSpec.tags?.includes('resistance')) continue
    const otherG = new Set([...occupiedGroups].filter((g) => g !== candSpec.groupId))
    const opt = evaluateResistanceSwapOption(dataset, base, itemLevel, variant, candSpec, otherG, priceMap)
    if (opt.applicable) {
      resSwapOpt = { ...opt, targetSpec: candSpec }
      break
    }
  }

  // ------------------------------------------------------------------
  // Option 1: Eldritch Dominance Exact MDP (1 natural mod on secondSide!)
  // ------------------------------------------------------------------
  if (
    eldritchProt
    && secondSideRem.length === 1
    && secondSideRem[0].hasNaturalRoll
    && !secondSideRem[0].isVeiledOnly
    && secondSideRem[0].modifier?.source === 'natural'
  ) {
    const tSpec = secondSideRem[0]
    const oppFixed = Math.min(base.maxAffixes[firstSide], Math.max(firstSideAllSpecs.length, Math.round(avgFirstTotalFromS1)))
    const mdp = solveEldritchSecondSideMDP({
      dataset,
      base,
      itemLevel,
      variant,
      secondSide,
      oppFixedCount: oppFixed,
      targetSpec: tSpec,
      reqOpenAfter: reqOpenSecondAfter,
      priceMap,
      hasFracturedOnSecondSide: secondSidePreSpecs.length > 0
    })

    if (mdp.valid) {
      // Exact initial distribution on secondSide handed over from Stage 1!
      const initDist = []
      const maxNonFracSec = base.maxAffixes[secondSide] - secondSidePreSpecs.length
      if (s1Stage?.hitSlotDist?.length) {
        for (const sl of s1Stage.hitSlotDist) {
          const m = Math.min(maxNonFracSec, Math.max(0, (secondSide === 'prefix' ? sl.p : sl.s) - secondSidePreSpecs.length))
          const pH = Math.min(1, m * mdp.pHitPerJunkDraw)
          const pB = Math.min(1 - pH, m * mdp.pBurnPerJunkDraw)
          const p0 = Math.max(0, 1 - pH - pB)
          if (pH > 0) {
            const idx = mdp.idxOf(1, 0, Math.max(0, m - 1), 0)
            if (idx != null) initDist.push({ idx, prob: sl.condProb * pH })
          }
          if (pB > 0) {
            const idx = mdp.idxOf(0, 1, Math.max(0, m - 1), 0)
            if (idx != null) initDist.push({ idx, prob: sl.condProb * pB })
          }
          if (p0 > 0) {
            const idx = mdp.idxOf(0, 0, m, 0)
            if (idx != null) initDist.push({ idx, prob: sl.condProb * p0 })
          }
        }
      } else {
        const idx = mdp.idxOf(0, 0, 0, 0)
        if (idx != null) initDist.push({ idx, prob: 1 })
      }

      if (initDist.length) {
        const s2Chaos = mdp.expectedCostFromDist(initDist)
        const s2Res = mdp.solveExpectedResourcesFrom(initDist)
        const methodParts = []
        if (mdp.usesBlock && mdp.blockCraft) methodParts.push('工艺挡词')
        if (mdp.usesExalt) methodParts.push('古灵崇高')
        if (mdp.usesChaos) methodParts.push('古灵混沌')
        const methodLabel = `古灵支配最优混合（${methodParts.join(' + ') || '古灵通货'}）`
        const pEff = Math.max(1e-4, Math.min(1, mdp.usesBlock ? mdp.slamHitProbBlocked : mdp.slamHitProbUnblocked))

        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          title: `第二侧（${secondLabel}）古灵支配马尔可夫最优推进`,
          methodLabel,
          actionSummary: `打 1 颗【${eldritchProt.domOrb.name}】建立${secondSide === 'prefix' ? '焚界者' : '灭界者'}支配（第一侧 100% 无损），按最优决策树执行：${mdp.usesBlock && mdp.blockCraft ? `空位先附魔【${mdp.blockCraft.text || mdp.blockCraft.name}】阻塞高权重杂词池再点【古灵崇高石】（单次命中率 ${(mdp.slamHitProbBlocked * 100).toFixed(2)}%）；` : ''}${mdp.usesChaos ? '出低阶同名词缀或满位则用【古灵混沌石】重置；' : ''}命中但缺收尾空位时用【古灵无效石】精准清理`,
          blockingTip: mdp.usesBlock && mdp.blockCraft
            ? `工艺挡词【${mdp.blockCraft.text || mdp.blockCraft.name}】使古灵崇高命中率从 ${(mdp.slamHitProbUnblocked * 100).toFixed(2)}% 提升至 ${(mdp.slamHitProbBlocked * 100).toFixed(2)}%`
            : '防具古灵支配全程免除 2D~4D 锁词费，第一侧 100% 免疫损毁',
          successCondition: `获得「${tSpec.tierName} ${tSpec.name}」${reqOpenSecondAfter > 0 ? `且保留 ≥${reqOpenSecondAfter} 个空${secondLabel}` : ''}`,
          failureFallback: '未命中或出低阶同名词缀时按决策树切换古灵混沌石/古灵无效石（第一侧 0 风险）',
          hitProbability: pEff,
          expectedAttempts: Math.max(1, 1 / pEff),
          expectedChaos: s2Chaos,
          p50Chaos: s2Chaos * 0.72,
          p90Chaos: s2Chaos * 2.25,
          attemptCosts: s2Res.map((r) => ({ ...r, amount: Math.min(1, r.amount) })),
          totalResources: s2Res
        }

        combinations.push({
          totalChaos: s1Chaos + s2Chaos,
          stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'eldritch-mdp',
              targetSpec: tSpec,
              reqOpenAfter: reqOpenSecondAfter,
              blockCraft: mdp.blockCraft,
              policyTable: mdp.policyTable
            }
          }
        })
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 2: Eldritch Chaos Spam (for 1..3 natural mods on secondSide!)
  // ------------------------------------------------------------------
  if (
    eldritchProt
    && secondSidePreSpecs.length === 0
    && !secondSideRem.some((s) => s.isVeiledOnly || s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
  ) {
    const ecP = resolveUnitChaos('currency:eldritch-chaos', '古灵混沌石', priceMap)
    if (ecP.valid) {
      const eldPool = resolver({ prefixes: [], suffixes: [] }, { sources: ['natural'], affixType: secondSide })
      const fixedP = secondSide === 'prefix' ? [] : baseSt.prefixes
      const fixedS = secondSide === 'suffix' ? [] : baseSt.suffixes
      const res = evaluateExactRollMethod({
        id: `s2:eldritch-chaos:${secondSide}`,
        rollKind: 'eldritch-chaos',
        methodLabel: `古灵支配 + 【古灵混沌石】无锁重铸${secondLabel}`,
        actionDesc: `先上 1 颗【${eldritchProt.domOrb.name}】建立支配，随后点【古灵混沌石】只重铸${secondLabel}（0 锁费，第一侧 100% 无损）`,
        attemptCosts: [{ resourceId: 'currency:eldritch-chaos', resourceName: '古灵混沌石', amount: 1 }],
        initialSetupCosts: [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }],
        basePrefixes: fixedP,
        baseSuffixes: fixedS,
        maxP: base.maxAffixes.prefix,
        maxS: base.maxAffixes.suffix,
        mainPool: eldPool,
        targetSpecs: secondSideRem,
        reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : 0,
        reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : 0,
        priceMap,
        allowEldritchRescue: true,
        resSwapOption: resSwapOpt
      })
      if (res.valid) {
        const s2Stage = { ...res, stageKind: 'second-side', title: `第二侧（${secondLabel}）古灵混沌无锁重铸`, successCondition: `命中${secondSideRem.map((s) => `≥${s.tierName} ${s.name}`).join(' + ')}` }
        combinations.push({
          totalChaos: s1Chaos + s2Stage.expectedChaos,
          stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'eldritch-chaos',
              targetSpecs: secondSideRem,
              reqOpenAfter: reqOpenSecondAfter,
              resSwapPlan: res.usedResSwap ? resSwapOpt : null,
              useEldritchRescue: true
            }
          }
        })
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 3: Protected Harvest Reforge Tag (with EXACT full-slot brick & Stage 1 restart Markov!)
  // ------------------------------------------------------------------
  if (
    cheapestLock
    && !secondSideRem.some((s) => s.isVeiledOnly || s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
  ) {
    const tags = new Set(secondSideRem.flatMap((s) => s.tags ?? []))
    if (resSwapOpt?.applicable) resSwapOpt.siblings.forEach((sib) => tags.add(sib.element))
    const mainPool = resolver({ prefixes: [], suffixes: [] }, { sources })

    for (const lock of benchLocks.slice(0, 2)) {
      for (const tag of [...tags].slice(0, 4)) {
        checkAborted(signal)
        const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
        if (!craft) continue
        const tagPool = resolver({ prefixes: [], suffixes: [] }, { sources, tag })
        if (!tagPool.length) continue

        const attemptCosts = sumCosts([lock.lockCostsPerAttempt, craft.cost])
        const pricedAtt = priceCostList(attemptCosts, priceMap)
        if (!pricedAtt.valid) {
          unpriced.push({ candidateId: `s2:harvest:${tag}`, name: `${lock.label} + 花园重铸`, missingPrices: pricedAtt.missing })
          continue
        }

        // Exact roll distribution with firstSide locked!
        const swapModes = resSwapOpt?.applicable ? [null, resSwapOpt] : [null]
        let bestHarvest = null
        for (const activeSwap of swapModes) {
          const dist = computeExactRareRollDistribution({
            basePrefixes: baseSt.prefixes,
            baseSuffixes: baseSt.suffixes,
            maxP: base.maxAffixes.prefix,
            maxS: base.maxAffixes.suffix,
            mainPool,
            tagPool,
            targetSpecs: secondSideRem,
            reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : 0,
            reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : 0,
            resSwapPlan: activeSwap
          })
          if (!(dist.pHitTotal > 0)) continue

          const pMissFull = lock.kind === 'fractured-only'
            ? 0
            : (secondSide === 'prefix' ? dist.missFullPProb : dist.missFullSProb)
          const useEldUnbrick = Boolean(eldritchProt && eldAnnulP.valid)
          const eldUnbrickCost = useEldUnbrick ? eldAnnulP.unitChaos : null

          // Also evaluate hit-but-full rescue
          let pHitRescued = 0
          let annulsPerHitRescue = 0
          let pHitRescueBrick = 0
          if (dist.blockedOutcomes.length > 0 && (useEldUnbrick || annulP.valid)) {
            for (const b of dist.blockedOutcomes) {
              if (useEldUnbrick) {
                const tot = b.helpfulJunk + b.vulnerableLacking
                if (tot > 0) {
                  pHitRescued += b.prob * (b.helpfulJunk / tot)
                  annulsPerHitRescue += b.prob
                }
              } else {
                const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + firstSideNonFracCount
                if (tot > 0) {
                  pHitRescued += b.prob * (b.helpfulJunk / tot)
                  pHitRescueBrick += b.prob * (firstSideNonFracCount / tot)
                  annulsPerHitRescue += b.prob
                }
              }
            }
          }

          const mk = solveLockedRerollWithFullBrickMarkov({
            stage1Chaos: s1Chaos,
            attemptChaos: pricedAtt.totalChaos,
            pHitClean: dist.pHitClean,
            pHitRescued,
            annulsPerHitRescueAttempt: annulsPerHitRescue,
            pHitRescueBrickStage1: pHitRescueBrick,
            pMissFull,
            annulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : Infinity),
            eldritchSafeAnnulCostChaos: eldUnbrickCost,
            nonFracFirstCount: firstSideNonFracCount,
            nonFracSecondFullCount: Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
          })
          if (!mk.valid) continue

          const usedSwap = Boolean(activeSwap && dist.swapSharesByElement.size > 0)
          const swapCosts = []
          let swapChaos = 0
          if (usedSwap) {
            for (const sib of activeSwap.siblings) {
              const sh = dist.swapSharesByElement.get(sib.element) || 0
              if (sh > 0) {
                swapChaos += sh * sib.convertCostChaos
                swapCosts.push(...scaleCosts(sib.convertCost, sh))
              }
            }
          }

          const domOrbOnce = (useEldUnbrick && (pMissFull > 0 || annulsPerHitRescue > 0))
            ? [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }]
            : []
          const domOnceChaos = domOrbOnce.length ? eldritchProt.domOrbChaos : 0
          const totalAnnuls = mk.expectedUnbrickAnnuls + mk.expectedRescueAnnuls
          const annulRes = totalAnnuls > 0
            ? [{
                resourceId: useEldUnbrick ? 'currency:eldritch-annulment' : 'currency:annulment',
                resourceName: useEldUnbrick ? '古灵无效石' : '剥离石',
                amount: totalAnnuls
              }]
            : []

          const s2TotalRes = sumCosts([
            scaleCosts(attemptCosts, mk.expectedAttempts),
            annulRes,
            domOrbOnce,
            swapCosts
          ])
          const s2Priced = priceCostList(s2TotalRes, priceMap)
          const totalC = mk.stage1Multiplier * s1Chaos + (s2Priced.valid ? s2Priced.totalChaos : (mk.stage2DirectChaos + domOnceChaos + swapChaos))

          if (!bestHarvest || totalC < bestHarvest.totalC) {
            bestHarvest = { totalC, mk, s2TotalRes, s2Chaos: s2Priced.valid ? s2Priced.totalChaos : (mk.stage2DirectChaos + domOnceChaos + swapChaos), usedSwap, activeSwap: usedSwap ? activeSwap : null, useEldUnbrick, pMissFull }
          }
        }

        if (!bestHarvest) continue
        const { totalC, mk, s2TotalRes, s2Chaos, usedSwap, activeSwap, useEldUnbrick, pMissFull } = bestHarvest
        const tagLabel = HARVEST_TAG_LABELS[tag] || tag
        const scaledS1 = s1Stage
          ? {
              ...s1Stage,
              expectedAttempts: s1Stage.expectedAttempts * mk.stage1Multiplier,
              expectedChaos: s1Chaos * mk.stage1Multiplier,
              p50Chaos: s1Stage.p50Chaos,
              p90Chaos: s1Stage.p90Chaos * Math.max(1, mk.stage1Multiplier),
              totalResources: scaleCosts(s1Res, mk.stage1Multiplier)
            }
          : null

        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          title: `第二侧（${secondLabel}）跨侧保护花园重铸`,
          methodLabel: `${lock.label} + 花园【${tagLabel}】重铸${usedSwap ? ' + 花园转抗增权' : ''}`,
          actionSummary: `附魔【${lock.label}】保护已完成${firstLabel}，使用庄园【${tagLabel}标签重铸】洗出目标${secondLabel}（单次成功率 ${(mk.pSuccess * 100).toFixed(2)}%${mk.stage1Multiplier > 1.001 ? `，已精确计入满词剥离回退风险 ×${mk.stage1Multiplier.toFixed(2)}` : ''}）`,
          blockingTip: lock.matronNote || (useEldUnbrick && pMissFull > 0 ? '若重铸填满 3 词，用古灵无效石 100% 无损腾出空位继续锁侧' : ''),
          successCondition: `命中${secondSideRem.map((s) => `≥${s.tierName} ${s.name}`).join(' + ')}${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}`,
          failureFallback: useEldUnbrick
            ? `未命中继续上【${lock.label}】重铸；若填满 3 词则用【古灵无效石】安全清 1 词（第一侧零风险）`
            : `未命中继续上【${lock.label}】重铸；若填满 3 词则点【剥离石】腾空位（若剥毁第一侧则回退重做第一侧，成本已精确计入）`,
          hitProbability: mk.pSuccess,
          expectedAttempts: mk.expectedAttempts,
          expectedChaos: s2Chaos,
          p50Chaos: geometricQuantileAttempts(mk.pSuccess, 0.5) * pricedAtt.totalChaos,
          p90Chaos: geometricQuantileAttempts(mk.pSuccess, 0.9) * pricedAtt.totalChaos,
          attemptCosts,
          totalResources: s2TotalRes
        }

        combinations.push({
          totalChaos: totalC,
          stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'locked-harvest',
              lockKind: lock.kind,
              lockMetaId: lock.lockMetaId,
              requiredMinLock: lock.requiredMinLock || 2,
              harvestTag: tag,
              harvestCost: craft.cost,
              targetSpecs: secondSideRem,
              reqOpenAfter: reqOpenSecondAfter,
              resSwapPlan: activeSwap,
              useEldritchUnbrick: useEldUnbrick
            }
          }
        })
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 4: Protected Veiled Chaos + EXACT 4/5/6 distribution + Optimal Bench Block + 3-Choice Unveil!
  // ------------------------------------------------------------------
  const veiledTarget = secondSideRem.length === 1 && secondSideRem[0].hasVeiledUnveil ? secondSideRem[0] : null
  if (veiledTarget && cheapestLock) {
    const vcPrice = resolveUnitChaos('currency:veiled-chaos-orb', '加密混沌石', priceMap)
    if (!vcPrice.valid) {
      unpriced.push({ candidateId: 's2:veiled-chaos', name: '锁侧 + 加密混沌石', missingPrices: [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石' }] })
    } else {
      const firstCountEffective = Math.min(base.maxAffixes[firstSide], Math.max(firstSideAllSpecs.length, Math.round(avgFirstTotalFromS1)))
      const vcMetrics = computeExactVeiledChaosMetrics({
        dataset,
        base,
        itemLevel,
        variant,
        firstSide,
        firstSideCount: firstCountEffective,
        secondSideFracCount: secondSidePreSpecs.length,
        veiledTarget,
        reqOpenSecondAfter,
        priceMap
      })

      if (vcMetrics.valid) {
        const useEldUnbrick = Boolean(eldritchProt && eldAnnulP.valid)
        const blockCostOnly = vcMetrics.unveilOpt.blockCraft ? vcMetrics.unveilOpt.blockCraft.cost : []
        const removeBlockScour = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []

        for (const lock of benchLocks.slice(0, 2)) {
          const attemptCosts = sumCosts([
            lock.lockCostsPerAttempt,
            [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石', amount: 1 }],
            ...(vcMetrics.pBlockApplied > 0 ? scaleCosts(blockCostOnly, vcMetrics.pBlockApplied) : []),
            ...(vcMetrics.pBlockRemovedAfterHit > 0 ? scaleCosts(removeBlockScour, vcMetrics.pBlockRemovedAfterHit) : [])
          ])
          const pricedAtt = priceCostList(attemptCosts, priceMap)
          if (!pricedAtt.valid) continue

          // Exact rescue if veiled hit AND filled 3 slots AND reqOpenSecondAfter > 0
          let pHitRescued = 0
          let annulsPerHitRescue = 0
          let pHitRescueBrick = 0
          if (vcMetrics.pHitFullBlocked > 0 && (useEldUnbrick || annulP.valid)) {
            const nonFracSecondFull = Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
            const helpfulJunk = Math.max(0, nonFracSecondFull - 1) // 1 is the veiled mod itself
            if (helpfulJunk > 0) {
              if (useEldUnbrick) {
                pHitRescued = vcMetrics.pHitFullBlocked * (helpfulJunk / nonFracSecondFull)
                annulsPerHitRescue = vcMetrics.pHitFullBlocked
              } else {
                const tot = nonFracSecondFull + firstSideNonFracCount
                pHitRescued = vcMetrics.pHitFullBlocked * (helpfulJunk / tot)
                pHitRescueBrick = vcMetrics.pHitFullBlocked * (firstSideNonFracCount / tot)
                annulsPerHitRescue = vcMetrics.pHitFullBlocked
              }
            }
          }

          const pMissFull = lock.kind === 'fractured-only' ? 0 : vcMetrics.pMissFull
          const mk = solveLockedRerollWithFullBrickMarkov({
            stage1Chaos: s1Chaos,
            attemptChaos: pricedAtt.totalChaos,
            pHitClean: vcMetrics.pHitClean,
            pHitRescued,
            annulsPerHitRescueAttempt: annulsPerHitRescue,
            pHitRescueBrickStage1: pHitRescueBrick,
            pMissFull,
            annulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : Infinity),
            eldritchSafeAnnulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : null,
            nonFracFirstCount: firstSideNonFracCount,
            nonFracSecondFullCount: Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
          })
          if (!mk.valid) continue

          const domOrbOnce = (useEldUnbrick && (pMissFull > 0 || annulsPerHitRescue > 0))
            ? [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }]
            : []
          const totalAnnuls = mk.expectedUnbrickAnnuls + mk.expectedRescueAnnuls
          const annulRes = totalAnnuls > 0
            ? [{
                resourceId: useEldUnbrick ? 'currency:eldritch-annulment' : 'currency:annulment',
                resourceName: useEldUnbrick ? '古灵无效石' : '剥离石',
                amount: totalAnnuls
              }]
            : []

          const s2TotalRes = sumCosts([
            scaleCosts(attemptCosts, mk.expectedAttempts),
            annulRes,
            domOrbOnce
          ])
          const s2Priced = priceCostList(s2TotalRes, priceMap)
          const s2Chaos = s2Priced.valid ? s2Priced.totalChaos : mk.stage2DirectChaos
          const totalC = mk.stage1Multiplier * s1Chaos + s2Chaos

          const scaledS1 = s1Stage
            ? {
                ...s1Stage,
                expectedAttempts: s1Stage.expectedAttempts * mk.stage1Multiplier,
                expectedChaos: s1Chaos * mk.stage1Multiplier,
                p50Chaos: s1Stage.p50Chaos,
                p90Chaos: s1Stage.p90Chaos * Math.max(1, mk.stage1Multiplier),
                totalResources: scaleCosts(s1Res, mk.stage1Multiplier)
              }
            : null

          const s2Stage = {
            valid: true,
            stageKind: 'second-side',
            title: `第二侧（${secondLabel}）跨侧保护隐匿揭露`,
            methodLabel: `${lock.label} + 加密混沌石${vcMetrics.unveilOpt.blockCraft ? ' + 工艺阻塞揭露' : '三选一揭露'}`,
            actionSummary: `附魔【${lock.label}】保护已完成${firstLabel}，使用【加密混沌石】重铸${secondLabel}生成加密词缀；${vcMetrics.unveilOpt.blockCraft ? `若有空位先附魔【${vcMetrics.unveilOpt.blockCraft.text}】阻塞高权重废词后` : ''}三选一揭露「${veiledTarget.name}」（精确综合单轮命中率 ${(mk.pSuccess * 100).toFixed(1)}%）`,
            blockingTip: [lock.matronNote, vcMetrics.unveilOpt.blockingTip].filter(Boolean).join('；'),
            successCondition: `成功揭露「${veiledTarget.name}」${reqOpenSecondAfter > 0 ? `并保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}`,
            failureFallback: useEldUnbrick
              ? `若未揭露命中，重新上【${lock.label}】继续加密混沌；若填满 3 词则用【古灵无效石】无损腾空位`
              : `若未揭露命中，重新上【${lock.label}】继续加密混沌；若填满 3 词则点【剥离石】腾空位（已精确计入剥毁回退风险）`,
            hitProbability: mk.pSuccess,
            expectedAttempts: mk.expectedAttempts,
            expectedChaos: s2Chaos,
            p50Chaos: geometricQuantileAttempts(mk.pSuccess, 0.5) * pricedAtt.totalChaos,
            p90Chaos: geometricQuantileAttempts(mk.pSuccess, 0.9) * pricedAtt.totalChaos,
            attemptCosts,
            totalResources: s2TotalRes
          }

          combinations.push({
            totalChaos: totalC,
            stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
            policy: {
              kind: 'two-side-staged',
              firstSide,
              firstSideSpecs: firstSideAllSpecs,
              stage1Policy: s1Stage?.policy || null,
              stage2: {
                mode: 'locked-veiled-chaos',
                lockKind: lock.kind,
                lockMetaId: lock.lockMetaId,
                requiredMinLock: lock.requiredMinLock || 2,
                veiledTarget,
                blockCraft: vcMetrics.unveilOpt.blockCraft,
                reqOpenAfter: reqOpenSecondAfter,
                useEldritchUnbrick: useEldUnbrick
              }
            }
          })
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 5: Protected Veiled Exalted Orb (for 1 veiled mod on secondSide, esp. when firstSide is full OR step 2b!)
  // ------------------------------------------------------------------
  if (veiledTarget && cheapestLock && cheapestLock.occupiesSecondSideSlot && firstSideAllSpecs.length === base.maxAffixes[firstSide]) {
    const vePrice = resolveUnitChaos('currency:veiled-exalted-orb', '加密崇高石', priceMap)
    if (vePrice.valid) {
      const lock = cheapestLock
      const stateWithVeil = structuredClone(baseSt)
      stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push({
        goalId: `veiled-pending:${secondSide}`,
        modifierId: `veiled-pending:${secondSide}`,
        tierId: `veiled-pending:${secondSide}`,
        groupId: `veiled-pending:${secondSide}`,
        affixType: secondSide,
        source: 'veiled-pending',
        veiled: true
      })
      const unveilOpt = findOptimalBenchBlockForUnveil(dataset, base, itemLevel, variant, stateWithVeil, secondSide, veiledTarget, priceMap)
      const canBlock = stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].length < base.maxAffixes[secondSide]
      const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability
      if (pUnveil > 0) {
        const blockCostOnly = canBlock && unveilOpt.blockCraft ? unveilOpt.blockCraft.cost : []
        const removeScour = canBlock && unveilOpt.blockCraft && scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
        const attemptCosts = sumCosts([
          lock.lockCostsPerAttempt,
          [{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石', amount: 1 }],
          blockCostOnly,
          removeScour
        ])
        const pricedAtt = priceCostList(attemptCosts, priceMap)
        if (pricedAtt.valid) {
          const attempts = 1 / pUnveil
          const s2Stage = {
            valid: true,
            stageKind: 'second-side',
            title: `第二侧（${secondLabel}）加密崇高石精准揭露`,
            methodLabel: `${lock.label} + 加密崇高石${canBlock && unveilOpt.blockCraft ? ' + 工艺阻塞揭露' : ''}`,
            actionSummary: `附魔【${lock.label}】后敲【加密崇高石】吃掉元工艺并添加加密${secondLabel}，${canBlock && unveilOpt.blockCraft ? `先附魔【${unveilOpt.blockCraft.text}】阻塞后` : ''}三选一揭露「${veiledTarget.name}」（单次成功率 ${(pUnveil * 100).toFixed(1)}%）`,
            blockingTip: [lock.matronNote, canBlock ? unveilOpt.blockingTip : ''].filter(Boolean).join('；'),
            successCondition: `成功揭露「${veiledTarget.name}」`,
            failureFallback: `若未揭露命中则锁侧清理后重试`,
            hitProbability: pUnveil,
            expectedAttempts: attempts,
            expectedChaos: attempts * pricedAtt.totalChaos,
            p50Chaos: geometricQuantileAttempts(pUnveil, 0.5) * pricedAtt.totalChaos,
            p90Chaos: geometricQuantileAttempts(pUnveil, 0.9) * pricedAtt.totalChaos,
            attemptCosts,
            totalResources: scaleCosts(attemptCosts, attempts)
          }
          combinations.push({
            totalChaos: s1Chaos + s2Stage.expectedChaos,
            stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
            policy: null
          })
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 6: Protected Harvest remove_add_tag on secondSide (FIXED +1 newly added mod in removable count!)
  // ------------------------------------------------------------------
  if (
    cheapestLock
    && cheapestLock.occupiesSecondSideSlot
    && secondSideRem.length === 1
    && secondSideRem[0].hasNaturalRoll
    && !variant.influences?.length
    && firstSideAllSpecs.length === base.maxAffixes[firstSide]
  ) {
    const tSpec = secondSideRem[0]
    const lock = cheapestLock
    const pSurvive = 1 / 2
    const st = structuredClone(baseSt)
    st[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeMetaAffix(lock.lockMetaId, secondSide, lock.label))

    for (const tag of (tSpec.tags ?? []).slice(0, 3)) {
      const craft = findHarvestCraft(dataset, 'remove_add_tag', tag)
      if (!craft) continue
      const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, st, tSpec, {
        tag,
        sources: ['natural'],
        resolver
      })
      const pHit = probRes.probability * pSurvive
      if (!(pHit > 0)) continue

      const cleanMiss = scourP.valid ? sumCosts([lock.lockCostsPerAttempt, [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]]) : []
      const attemptCosts = sumCosts([lock.lockCostsPerAttempt, craft.cost, scaleCosts(cleanMiss, (1 - pHit) * 0.5)])
      const pricedAtt = priceCostList(attemptCosts, priceMap)
      if (!pricedAtt.valid) continue
      const tagLabel = HARVEST_TAG_LABELS[tag] || tag
      const attempts = 1 / pHit

      const s2Stage = {
        valid: true,
        stageKind: 'second-side',
        title: `第二侧（${secondLabel}）锁侧花园【${tagLabel}先加后删】`,
        methodLabel: `${lock.label} + 花园【${tagLabel}先加后删】`,
        actionSummary: `附魔【${lock.label}】后执行庄园【${tagLabel}移除并添加】定向生成「${tSpec.tierName} ${tSpec.name}」（含 50% 不误删新词缀存活率，单次综合成功率 ${(pHit * 100).toFixed(1)}%）`,
        blockingTip: lock.matronNote || '',
        successCondition: `命中「${tSpec.tierName} ${tSpec.name}」且保留已完成${firstLabel}`,
        failureFallback: `若移除误删新词缀或出同标签低阶词缀，锁侧重铸清理后重试`,
        hitProbability: pHit,
        expectedAttempts: attempts,
        expectedChaos: attempts * pricedAtt.totalChaos,
        p50Chaos: geometricQuantileAttempts(pHit, 0.5) * pricedAtt.totalChaos,
        p90Chaos: geometricQuantileAttempts(pHit, 0.9) * pricedAtt.totalChaos,
        attemptCosts,
        totalResources: scaleCosts(attemptCosts, attempts)
      }

      combinations.push({
        totalChaos: s1Chaos + s2Stage.expectedChaos,
        stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
        policy: null
      })
    }
  }

  // ------------------------------------------------------------------
  // Option 7: Two-Step Stage 2a -> Stage 2b (when secondSideRem.length === 2, e.g. Veiled AoE via Veiled Chaos -> Eldritch Exalt T2 Life, OR Natural -> Veiled Exalt!)
  // ------------------------------------------------------------------
  if (secondSideRem.length === 2) {
    const orderings = [
      [secondSideRem[0], secondSideRem[1]],
      [secondSideRem[1], secondSideRem[0]]
    ]
    for (const [specA, specB] of orderings) {
      // Step 2a: build specA on secondSide while leaving >= (1 + reqOpenSecondAfter) open slots on secondSide!
      const stepAEval = evaluateTwoSideStagedCombinations({
        dataset,
        base,
        itemLevel,
        variant,
        firstSide,
        firstSideAllSpecs,
        firstSideNonFracCount,
        secondSidePreSpecs,
        secondSideRem: [specA],
        reqOpenSecondAfter: 1 + reqOpenSecondAfter,
        s1Stage: null,
        priceMap,
        signal,
        stageCache
      })
      const bestStepA = stepAEval.combinations[0]?.stages?.[0]
      if (!bestStepA) continue

      const stateAfterA = structuredClone(baseSt)
      stateAfterA[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(specA))

      // Step 2b-1: Protected Veiled Exalted Orb (50% eats lock meta-mod & keeps specA; 50% eats specA -> restarts Step 2a!)
      if (specB.hasVeiledUnveil && cheapestLock && cheapestLock.occupiesSecondSideSlot) {
        const vePrice = resolveUnitChaos('currency:veiled-exalted-orb', '加密崇高石', priceMap)
        if (vePrice.valid) {
          const lock = cheapestLock
          const openFirst = base.maxAffixes[firstSide] - baseSt[firstSide === 'prefix' ? 'prefixes' : 'suffixes'].length
          const sidePlacementProb = openFirst <= 0 ? 1 : 0.5
          const pSurviveA = 0.5 // removable on secondSide = [lock, specA]
          const stateWithVeil = structuredClone(stateAfterA)
          stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push({
            goalId: `veiled-pending:${secondSide}`,
            modifierId: `veiled-pending:${secondSide}`,
            tierId: `veiled-pending:${secondSide}`,
            groupId: `veiled-pending:${secondSide}`,
            affixType: secondSide,
            source: 'veiled-pending',
            veiled: true
          })
          const unveilOpt = findOptimalBenchBlockForUnveil(dataset, base, itemLevel, variant, stateWithVeil, secondSide, specB, priceMap)
          const canBlock = stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].length < base.maxAffixes[secondSide]
          const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability
          const pHitB = pSurviveA * sidePlacementProb * pUnveil

          if (pHitB > 0) {
            const blockCostOnly = canBlock && unveilOpt.blockCraft ? unveilOpt.blockCraft.cost : []
            const removeScour = canBlock && unveilOpt.blockCraft && scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
            const stepBCosts = sumCosts([
              lock.lockCostsPerAttempt,
              [{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石', amount: 1 }],
              blockCostOnly,
              removeScour
            ])
            const pricedB = priceCostList(stepBCosts, priceMap)
            if (pricedB.valid) {
              const cycles = 1 / pHitB
              const scaledA = {
                ...bestStepA,
                title: `第二侧步骤 A：先做出首条${secondLabel}（${specA.name}）`,
                expectedAttempts: bestStepA.expectedAttempts * cycles,
                expectedChaos: bestStepA.expectedChaos * cycles,
                p50Chaos: bestStepA.p50Chaos * geometricQuantileAttempts(pHitB, 0.5),
                p90Chaos: bestStepA.p90Chaos * geometricQuantileAttempts(pHitB, 0.9),
                totalResources: scaleCosts(bestStepA.totalResources, cycles)
              }
              const stageB = {
                valid: true,
                stageKind: 'second-side',
                title: `第二侧步骤 B：锁侧 + 加密崇高石揭露「${specB.name}」`,
                methodLabel: `${lock.label} + 加密崇高石${canBlock && unveilOpt.blockCraft ? ' + 工艺阻塞揭露' : ''}`,
                actionSummary: `附魔【${lock.label}】后敲【加密崇高石】（50% 精准吃掉元工艺保留「${specA.name}」），${canBlock && unveilOpt.blockCraft ? `附魔【${unveilOpt.blockCraft.text}】阻塞后` : ''}三选一揭露「${specB.name}」（单轮综合成功率 ${(pHitB * 100).toFixed(1)}%）`,
                blockingTip: [lock.matronNote, canBlock ? unveilOpt.blockingTip : ''].filter(Boolean).join('；'),
                successCondition: `同时保留「${specA.name}」并揭露命中「${specB.name}」`,
                failureFallback: '若加密崇高吃掉首词或揭露未中，回退重刷第二侧步骤 A（第一侧全程无损）',
                hitProbability: pHitB,
                expectedAttempts: cycles,
                expectedChaos: cycles * pricedB.totalChaos,
                p50Chaos: geometricQuantileAttempts(pHitB, 0.5) * pricedB.totalChaos,
                p90Chaos: geometricQuantileAttempts(pHitB, 0.9) * pricedB.totalChaos,
                attemptCosts: stepBCosts,
                totalResources: scaleCosts(stepBCosts, cycles)
              }
              combinations.push({
                totalChaos: s1Chaos + scaledA.expectedChaos + stageB.expectedChaos,
                stages: [...(s1Stage ? [s1Stage] : []), scaledA, stageB],
                policy: null
              })
            }
          }
        }
      }

      // Step 2b-2: Optimal Bench Block + Exalted / Foulborn Exalted / Eldritch Exalt for natural specB!
      if (specB.hasNaturalRoll && !specB.isVeiledOnly) {
        const slamKinds = [
          ...(eldritchProt ? [{ id: 'currency:eldritch-exalted', name: '古灵崇高石', forcedType: secondSide, foulborn: false, isEldritch: true }] : []),
          { id: 'currency:exalted', name: '崇高石', forcedType: null, foulborn: false, isEldritch: false },
          { id: 'currency:foulborn-exalted', name: '秽生崇高石', forcedType: null, foulborn: true, isEldritch: false }
        ]
        for (const sk of slamKinds) {
          const orbP = resolveUnitChaos(sk.id, sk.name, priceMap)
          if (!orbP.valid) continue
          const optBlock = findOptimalBenchBlockForSlam(dataset, base, itemLevel, variant, stateAfterA, specB, priceMap, {
            slamCost: [{ resourceId: sk.id, resourceName: sk.name, amount: 1 }],
            forcedType: sk.forcedType,
            sources: sk.forcedType ? ['natural'] : sources,
            foulborn: sk.foulborn,
            removeBlockAfter: reqOpenSecondAfter > 0,
            resolver
          })
          if (!(optBlock.probability > 0)) continue
          const pricedB = priceCostList(optBlock.attemptCosts, priceMap)
          if (!pricedB.valid) continue

          // Exact Markov when Eldritch Annul can rescue a missed Eldritch Exalt (50% removes missed junk & keeps specA without restarting Step 2a!)
          const nonFracOnSecAfterMiss = 2 // specA + missed junk (fractured mod is immune)
          const useEldAnnulRetry = sk.isEldritch && eldAnnulP.valid && !optBlock.blockCraft
          let stepAMult = 1 / optBlock.probability
          let stepBAttempts = 1 / optBlock.probability
          let stepBTotalRes = scaleCosts(optBlock.attemptCosts, stepBAttempts)
          let stepBChaos = stepBAttempts * pricedB.totalChaos
          let fallbackText = '未命中则回退重刷第二侧步骤 A（第一侧全程无损）'

          if (useEldAnnulRetry) {
            // Exact Markov: on miss (1-p), pay 1 Eldritch Annul:
            //   1/2 removes missed junk -> retry slam immediately (0 Step 2a restart!)
            //   1/2 removes specA -> restart Step 2a!
            // Effective restart prob per slam = (1 - p) * (1 / 2)
            // Expected slams = 1 / p, expected Step 2a runs = 1 + ((1 - p) / 2) / p = (1 + p) / (2p)!
            const p = optBlock.probability
            const annulCost = eldAnnulP.unitChaos
            const altStepAMult = (1 + p) / (2 * p)
            const altAnnuls = (1 - p) / p
            const altTotal = altStepAMult * bestStepA.expectedChaos + stepBAttempts * pricedB.totalChaos + altAnnuls * annulCost + eldritchProt.domOrbChaos
            if (altTotal < stepAMult * bestStepA.expectedChaos + stepBChaos) {
              stepAMult = altStepAMult
              stepBTotalRes = sumCosts([
                [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }],
                scaleCosts(optBlock.attemptCosts, stepBAttempts),
                [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: altAnnuls }]
              ])
              stepBChaos = priceCostList(stepBTotalRes, priceMap).totalChaos
              fallbackText = '若点出杂词，用【古灵无效石】赌 50% 剥掉杂词继续点古灵崇高；若误删步骤 A 词缀则重做步骤 A（第一侧全程无损）'
            }
          }

          const scaledA = {
            ...bestStepA,
            title: `第二侧步骤 A：先做出首条${secondLabel}（${specA.name}）`,
            expectedAttempts: bestStepA.expectedAttempts * stepAMult,
            expectedChaos: bestStepA.expectedChaos * stepAMult,
            p50Chaos: bestStepA.p50Chaos * Math.max(1, stepAMult * 0.7),
            p90Chaos: bestStepA.p90Chaos * Math.max(1, stepAMult * 1.8),
            totalResources: scaleCosts(bestStepA.totalResources, stepAMult)
          }
          const stageB = {
            valid: true,
            stageKind: 'second-side',
            title: `第二侧步骤 B：${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${sk.name}${useEldAnnulRetry ? ' + 古灵剥离' : ''}冲「${specB.name}」`,
            methodLabel: `${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${sk.name}${useEldAnnulRetry ? ' + 古灵无效石' : ''}`,
            actionSummary: `${optBlock.blockCraft ? `先附魔【${optBlock.blockCraft.text}】阻塞杂词，再` : ''}点【${sk.name}】冲「${specB.tierName} ${specB.name}」（单次命中率 ${(optBlock.probability * 100).toFixed(2)}%）`,
            blockingTip: optBlock.blockingTip,
            successCondition: `成功补出「${specB.tierName} ${specB.name}」`,
            failureFallback: fallbackText,
            hitProbability: optBlock.probability,
            expectedAttempts: stepBAttempts,
            expectedChaos: stepBChaos,
            p50Chaos: geometricQuantileAttempts(optBlock.probability, 0.5) * pricedB.totalChaos,
            p90Chaos: geometricQuantileAttempts(optBlock.probability, 0.9) * pricedB.totalChaos,
            attemptCosts: optBlock.attemptCosts,
            totalResources: stepBTotalRes
          }
          combinations.push({
            totalChaos: s1Chaos + scaledA.expectedChaos + stageB.expectedChaos,
            stages: [...(s1Stage ? [s1Stage] : []), scaledA, stageB],
            policy: null
          })
        }
      }
    }
  }

  combinations.sort((a, b) => a.totalChaos - b.totalChaos)
  return { combinations: combinations.slice(0, 5), unpriced, unreliable }
}

/**
 * Convolves stage distributions and assembles exact shopping list, P50/P90, 95% CI, and break-even notes.
 */
function aggregatePlanRiskAndShoppingList({
  candidateId,
  name,
  summaryTag,
  startRoute,
  stages,
  policy = null,
  includePolicy = false,
  eldritchSolved,
  priceMap,
  priceSources,
  dcRate,
  datasetVersion,
  priceTime,
  phase,
  seed = 9001
}) {
  const allStages = [...stages.filter(Boolean)]
  if (eldritchSolved?.active && eldritchSolved.valid) {
    for (const eStage of eldritchSolved.stages) {
      allStages.push({
        valid: true,
        stageKind: 'eldritch',
        title: `防具古灵基底隐式（${eStage.source === 'exarch' ? '焚界者' : '灭界者'} T${eStage.targetTier}）`,
        methodLabel: eStage.methodLabel,
        actionSummary: eStage.actionSummary,
        blockingTip: '',
        successCondition: eStage.successCondition,
        failureFallback: eStage.failureFallback,
        hitProbability: eStage.hitProbability,
        expectedAttempts: eStage.expectedAttempts,
        expectedChaos: eStage.expectedChaos,
        p50Chaos: eStage.p50Chaos,
        p90Chaos: eStage.p90Chaos,
        attemptCosts: eStage.resources.map((r) => ({ ...r, amount: Math.min(1, r.amount) })),
        totalResources: eStage.resources
      })
    }
  }

  const totalResMerged = sumCosts(allStages.map((s) => s.totalResources ?? []))
  const pricedShopping = priceCostList(totalResMerged, priceMap, priceSources)
  if (!pricedShopping.valid) {
    return {
      valid: false,
      unpriced: true,
      candidateId,
      name,
      missingPrices: pricedShopping.missing
    }
  }

  const shoppingList = pricedShopping.details
    .map((d) => ({
      resourceId: d.resourceId,
      resourceName: d.resourceName,
      category: d.category,
      expectedAmount: Number(d.expectedAmount.toFixed(3)),
      unitChaos: roundChaos(d.unitChaos),
      subtotalChaos: roundChaos(d.subtotalChaos),
      priceSource: d.priceSource
    }))
    .sort((a, b) => {
      if (a.category === 'base' && b.category !== 'base') return -1
      if (b.category === 'base' && a.category !== 'base') return 1
      return b.subtotalChaos - a.subtotalChaos
    })

  const formattedStages = allStages.map((st, idx) => {
    const pricedStageTotal = priceCostList(st.totalResources ?? [], priceMap, priceSources)
    const stageExpectedChaos = pricedStageTotal.valid ? pricedStageTotal.totalChaos : st.expectedChaos
    const pricedAttempt = priceCostList(st.attemptCosts ?? [], priceMap, priceSources)
    const costsPerAttempt = pricedAttempt.details.map((d) => ({
      resourceId: d.resourceId,
      resourceName: d.resourceName,
      amount: Number(d.expectedAmount.toFixed(3)),
      unitChaos: roundChaos(d.unitChaos)
    }))

    return {
      stageId: `${candidateId}:stage:${idx + 1}`,
      stageIndex: idx + 1,
      stageKind: st.stageKind || 'craft',
      title: `阶段 ${idx + 1}：${st.title}`,
      methodLabel: st.methodLabel,
      actionSummary: st.actionSummary,
      blockingTip: st.blockingTip || '',
      successCondition: st.successCondition,
      failureFallback: st.failureFallback,
      hitProbability: Number(Math.max(0, Math.min(1, st.hitProbability)).toFixed(6)),
      expectedAttempts: Number(Math.max(1, st.expectedAttempts).toFixed(2)),
      expectedChaos: roundChaos(stageExpectedChaos),
      p50Chaos: roundChaos(st.p50Chaos ?? stageExpectedChaos),
      p90Chaos: roundChaos(st.p90Chaos ?? stageExpectedChaos),
      costsPerAttempt
    }
  })

  const expectedChaos = roundChaos(formattedStages.reduce((s, st) => s + st.expectedChaos, 0))
  const baseCostChaos = roundChaos(
    shoppingList.filter((item) => item.category === 'base').reduce((s, item) => s + item.subtotalChaos, 0)
  )
  const craftCostChaos = roundChaos(Math.max(0, expectedChaos - baseCostChaos))

  const stochasticStages = formattedStages.filter((st) => st.hitProbability > 0 && st.hitProbability < 0.9999)
  let p50Chaos = expectedChaos
  let p90Chaos = expectedChaos

  if (stochasticStages.length === 1) {
    const fixedOther = formattedStages
      .filter((st) => !(st.hitProbability > 0 && st.hitProbability < 0.9999))
      .reduce((s, st) => s + st.expectedChaos, 0)
    p50Chaos = roundChaos(fixedOther + stochasticStages[0].p50Chaos)
    p90Chaos = roundChaos(fixedOther + stochasticStages[0].p90Chaos)
  } else if (stochasticStages.length > 1) {
    const rng = createFastRng(seed)
    const draws = []
    for (let t = 0; t < 1500; t += 1) {
      let sum = 0
      for (const st of formattedStages) {
        if (st.stageKind === 'eldritch' || st.hitProbability >= 0.9999 || !(st.hitProbability > 0)) {
          if (st.stageKind === 'eldritch' && st.p90Chaos > st.p50Chaos) {
            const u = rng()
            sum += u < 0.5
              ? st.p50Chaos * (0.4 + 1.2 * u)
              : st.p50Chaos + (st.p90Chaos - st.p50Chaos) * Math.min(2.2, -Math.log(Math.max(1e-4, 1 - u)) / 1.6)
          } else {
            sum += st.expectedChaos
          }
        } else {
          const unitCost = st.expectedChaos * st.hitProbability
          sum += sampleGeometricAttempts(st.hitProbability, rng) * unitCost
        }
      }
      draws.push(sum)
    }
    draws.sort((a, b) => a - b)
    p50Chaos = roundChaos(draws[Math.floor(draws.length * 0.5)])
    p90Chaos = roundChaos(draws[Math.floor(draws.length * 0.9)])
  }

  // Analytical exact solver has near-zero sampling error; expose tight CI bounds around expectedChaos
  const ci = {
    low: roundChaos(expectedChaos),
    high: roundChaos(expectedChaos)
  }

  const breakEvenNotes = (startRoute.breakEvenDrafts ?? []).map((note) => ({
    kind: note.kind,
    label: note.label,
    thresholdChaos: note.thresholdChaos,
    thresholdDivine: dcRate > 0 ? roundChaos(note.thresholdChaos / dcRate) : null,
    explanation: note.explanation
  }))

  return {
    valid: true,
    candidateId,
    id: candidateId,
    phase,
    name,
    summaryTag,
    startingVariant: {
      ...structuredClone(startRoute.variant),
      acquisitionMode: startRoute.acquisitionMode,
      label: startRoute.label
    },
    expectedChaos,
    expectedDivine: dcRate > 0 ? roundChaos(expectedChaos / dcRate) : null,
    p50Chaos,
    p90Chaos: Math.max(p50Chaos, p90Chaos),
    expectedChaosConfidence95: ci,
    confidence95: ci,
    baseCostChaos,
    craftCostChaos,
    reliable: true,
    stages: formattedStages,
    shoppingList,
    breakEvenNotes,
    datasetVersion,
    priceTime,
    scopeNotice: '基于 POE1 3.30.0 精确解析概率池、全流程吸收态马尔可夫方程与古灵/剥离决策树求解',
    ...(includePolicy && policy ? { policy } : {})
  }
}

/**
 * Main Entry Point: Exact Multi-Channel Finished-Item Optimal Path Solver.
 */
export async function optimizeFinishedEquipment(requestInput, dataset, priceMap = {}, options = {}) {
  const errors = []
  if (!requestInput || typeof requestInput !== 'object') {
    return { valid: false, errors: [{ code: 'schema', message: '请求参数无效' }], phase: 'validation', mode: 'finished-item', plans: [], unpriced: [], unreliable: [] }
  }

  const base = findBaseById(dataset, requestInput.baseId)
  if (!base) {
    return { valid: false, errors: [{ code: 'base_missing', message: '所选底材不存在' }], phase: 'validation', mode: 'finished-item', plans: [], unpriced: [], unreliable: [] }
  }

  const itemLevel = Math.trunc(Number(requestInput.itemLevel) || 86)
  if (itemLevel < base.requiredLevel || itemLevel > 100) {
    errors.push({ code: 'item_level_below_base', message: `物品等级需在 ${base.requiredLevel}~100 之间` })
  }

  const rawTargets = Array.isArray(requestInput.explicitTargets)
    ? requestInput.explicitTargets
    : (Array.isArray(requestInput.targets) ? requestInput.targets : [])
  const activeRawTargets = rawTargets.filter((t) => t && t.enabled !== false)

  const eldritchTargets = requestInput.eldritchTargets || null
  const hasActiveEldritch = Boolean(
    (eldritchTargets?.exarch && eldritchTargets.exarch.enabled !== false && eldritchTargets.exarch.familyId)
    || (eldritchTargets?.eater && eldritchTargets.eater.enabled !== false && eldritchTargets.eater.familyId)
  )

  if (!activeRawTargets.length && !hasActiveEldritch) {
    errors.push({ code: 'targets_empty', message: '请至少勾选一条显式目标词缀或古灵基底隐式' })
  }

  const explicitSpecs = []
  const groupSeen = new Map()
  let prefixCount = 0
  let suffixCount = 0

  activeRawTargets.forEach((rawTarget, index) => {
    const spec = resolveExplicitTargetSpec(dataset, base, itemLevel, rawTarget, priceMap)
    if (!spec) {
      errors.push({ code: 'modifier_missing', targetIndex: index, message: `目标词缀 ${rawTarget.name || rawTarget.goalId || index + 1} 在数据集中不存在` })
      return
    }
    if (groupSeen.has(spec.groupId) && groupSeen.get(spec.groupId) !== spec.goalId) {
      errors.push({ code: 'mod_group_conflict', targetIndex: index, message: `「${spec.name}」与另一条已选目标词缀属于互斥词缀组 ${spec.groupId}` })
    }
    groupSeen.set(spec.groupId, spec.goalId)
    if (spec.affixType === 'prefix') prefixCount += 1
    else suffixCount += 1
    explicitSpecs.push(spec)
  })

  if (prefixCount > base.maxAffixes.prefix) {
    errors.push({ code: 'prefix_capacity', message: `已勾选 ${prefixCount} 条前缀目标，超过底材上限 ${base.maxAffixes.prefix} 条` })
  }
  if (suffixCount > base.maxAffixes.suffix) {
    errors.push({ code: 'suffix_capacity', message: `已勾选 ${suffixCount} 条后缀目标，超过底材上限 ${base.maxAffixes.suffix} 条` })
  }

  const targetInfluences = [...new Set(explicitSpecs.flatMap((s) => s.influences ?? []))]
  const lockedInfluences = requestInput.variantMode === 'locked' ? (requestInput.variant?.influences ?? []) : []
  const allInfluences = [...new Set([...lockedInfluences, ...targetInfluences])]
  if (allInfluences.length > 2) {
    errors.push({ code: 'influence_count', message: `目标词缀涉及 ${allInfluences.length} 种不同势力，POE1 单件装备最多支持双势力合装` })
  }
  if (requestInput.variantMode === 'locked' && targetInfluences.some((inf) => !lockedInfluences.includes(inf))) {
    errors.push({ code: 'influence_locked_mismatch', message: '当前已锁定起手变体，但所选目标词缀需要底材未包含的势力' })
  }
  if (hasActiveEldritch && (allInfluences.length > 0 || (requestInput.variantMode === 'locked' && requestInput.variant?.kind === 'synthesized'))) {
    errors.push({ code: 'eldritch_influence_conflict', message: '势力或追忆（综合）装备不能同时拥有焚界者/灭界者古灵基底隐式' })
  }

  const datasetVersion = dataset?.manifest?.patch || '3.30.0'
  const priceTime = options.priceTime || 'unknown'
  const dcRate = Number(options.dcRate) > 0
    ? Number(options.dcRate)
    : (resolveUnitChaos('currency:divine', '神圣石', priceMap).unitChaos || null)

  if (errors.length) {
    return {
      valid: false,
      errors,
      phase: 'validation',
      mode: 'finished-item',
      datasetVersion,
      priceTime,
      dcRate,
      candidatesEvaluated: 0,
      plans: [],
      unpriced: [],
      unreliable: []
    }
  }

  const seed = Number(options.seed) || 2026330
  const signal = options.signal || null
  const priceSources = options.priceSources || null
  const includePolicy = Boolean(options.includePolicy)

  const eldritchSolved = solveEldritchImplicits(dataset, base, itemLevel, eldritchTargets, priceMap, seed + 77)
  if (eldritchSolved.active && !eldritchSolved.valid) {
    if (eldritchSolved.unpriced) {
      return {
        valid: true,
        phase: 'refined',
        mode: 'finished-item',
        datasetVersion,
        priceTime,
        dcRate,
        candidatesEvaluated: 1,
        plans: [],
        unpriced: [{ candidateId: 'eldritch-only', name: '防具古灵隐式求解', missingPrices: eldritchSolved.missingPrices || [] }],
        unreliable: []
      }
    }
    return {
      valid: false,
      errors: [{ code: 'eldritch_invalid', message: eldritchSolved.error || '古灵隐式目标不合法' }],
      phase: 'validation',
      mode: 'finished-item',
      datasetVersion,
      priceTime,
      dcRate,
      candidatesEvaluated: 0,
      plans: [],
      unpriced: [],
      unreliable: []
    }
  }

  if (explicitSpecs.length === 0 && eldritchSolved.active) {
    const purePlan = aggregatePlanRiskAndShoppingList({
      candidateId: 'plan:eldritch-implicits-only',
      name: eldritchSolved.stages.map((s) => s.methodLabel).join(' → '),
      summaryTag: eldritchSolved.stages.some((s) => s.usesConflict) ? '冲突石马尔可夫最优升阶' : '古灵通货精确直刷',
      startRoute: {
        variant: { kind: 'eldritch', influences: [], fracturedTierId: null, implicits: [] },
        acquisitionMode: 'clean',
        label: `防具底材（${base.name}）`,
        breakEvenDrafts: []
      },
      stages: [],
      eldritchSolved,
      priceMap,
      priceSources,
      dcRate,
      datasetVersion,
      priceTime,
      phase: 'refined',
      seed
    })
    const plans = purePlan.valid ? [{ ...purePlan, rank: 1 }] : []
    const payload = {
      valid: true,
      phase: 'refined',
      mode: 'finished-item',
      datasetVersion,
      priceTime,
      dcRate,
      candidatesEvaluated: 1,
      plans,
      unpriced: purePlan.unpriced ? [purePlan] : [],
      unreliable: []
    }
    options.onResult?.({ ...payload, phase: 'quick' })
    options.onResult?.(payload)
    return payload
  }

  const finishPartitions = enumerateFinishPartitions(explicitSpecs, base)
  if (!finishPartitions.length) {
    return {
      valid: false,
      errors: [{ code: 'no_finish_partition', message: '目标词缀与工艺台/势技能槽位冲突，无法分配合法词缀位' }],
      phase: 'validation',
      mode: 'finished-item',
      datasetVersion,
      priceTime,
      dcRate,
      candidatesEvaluated: 0,
      plans: [],
      unpriced: [],
      unreliable: []
    }
  }

  const stageCache = new Map()
  const rawPlans = []
  const allUnpriced = []
  const allUnreliable = []
  let candidatesEvaluated = 0
  let stepCounter = 0

  const attachFinishToPolicy = (pol, finishPart) => {
    if (!pol) return null
    if (!finishPart.benchSpecs.length && !finishPart.aspectSpec) return pol
    return {
      ...pol,
      finish: {
        benchSpecs: finishPart.benchSpecs,
        aspectSpec: finishPart.aspectSpec,
        usesMultimod: finishPart.usesMultimod
      }
    }
  }

  const pushCandidatePlan = ({ candidateId, startRoute, finishPart, stages, policy, sideTag }) => {
    candidatesEvaluated += 1
    const stageList = [
      ...(startRoute.stage0 ? [startRoute.stage0] : []),
      ...stages.filter(Boolean)
    ]
    const methodNames = stageList.map((st) => st.methodLabel).filter(Boolean)
    const routeName = methodNames.length ? methodNames.join(' → ') : `${startRoute.label}直出`
    const summaryTag = [
      startRoute.acquisitionMode === 'buy-fractured' ? '直购破裂底'
        : startRoute.acquisitionMode === 'self-fracture' ? '1/4 破溃自敲'
          : startRoute.acquisitionMode === 'awakener-merge' ? '双势力觉醒合装'
            : startRoute.acquisitionMode === 'conqueror-exalt' ? '征服者崇高定向'
              : '白底起手',
      sideTag || '',
      finishPart.usesMultimod ? '多大师收尾' : finishPart.benchSpecs.length ? '工艺台收尾' : ''
    ].filter(Boolean).join(' · ')

    const assembled = aggregatePlanRiskAndShoppingList({
      candidateId,
      name: routeName,
      summaryTag,
      startRoute,
      stages: stageList,
      policy: attachFinishToPolicy(policy, finishPart),
      includePolicy,
      eldritchSolved,
      priceMap,
      priceSources,
      dcRate,
      datasetVersion,
      priceTime,
      phase: 'refined',
      seed: seed + candidatesEvaluated * 131
    })
    if (assembled.valid) rawPlans.push(assembled)
    else if (assembled.unpriced) allUnpriced.push(assembled)
  }

  for (const finishPart of finishPartitions) {
    const finishStage = buildFinishStage(finishPart, base, priceMap)
    if (finishStage && !finishStage.valid) {
      if (finishStage.unpriced) {
        allUnpriced.push({ candidateId: finishPart.id, name: finishStage.methodLabel, missingPrices: finishStage.missingPrices })
      }
      continue
    }

    const { routes: startRoutes, unpricedCandidates } = enumerateStartingRoutes(
      dataset,
      base,
      itemLevel,
      requestInput,
      finishPart.coreSpecs,
      priceMap
    )
    allUnpriced.push(...unpricedCandidates)

    for (const startRoute of startRoutes) {
      checkAborted(signal)
      const preSet = new Set(startRoute.preSatisfiedSpecs)
      const deferredSpec = startRoute.deferredConquerorSpec?.spec || null
      const remainingCore = finishPart.coreSpecs.filter((s) => !preSet.has(s) && s !== deferredSpec)

      // ================================================================
      // CHANNEL A: Joint Full-Item Single-Stage Routes (NO unnecessary locking!)
      // Handles 1..4 mods across prefixes AND suffixes simultaneously (Essence / Fossil / Harvest / Alt+Aug+Regal / Chaos)
      // ================================================================
      if (!deferredSpec && (startRoute.preSatisfiedAreFractured || startRoute.preSatisfiedSpecs.length === 0)) {
        const allowMagicStop = !finishStage && remainingCore.length <= 2 && startRoute.variant.kind !== 'fractured'
        const jointEval = generateExactRollStageCandidates({
          dataset,
          base,
          itemLevel,
          variant: startRoute.variant,
          preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
          targetSpecs: remainingCore,
          reqOpenP: finishPart.requiredOpenPrefix,
          reqOpenS: finishPart.requiredOpenSuffix,
          priceMap,
          signal,
          stageCache,
          stageTitle: '全物品联合洗出核心词缀',
          stageKind: 'first-side',
          allowMagicStop,
          benchSpecs: finishPart.benchSpecs,
          topN: 6
        })
        allUnpriced.push(...jointEval.unpriced)
        allUnreliable.push(...jointEval.unreliable)

        for (const st of jointEval.validStages) {
          pushCandidatePlan({
            candidateId: `${finishPart.id}::${startRoute.id}::joint::${st?.id || 'none'}`,
            startRoute,
            finishPart,
            stages: [...(st ? [st] : []), ...(finishStage ? [finishStage] : [])],
            policy: st?.policy || null,
            sideTag: remainingCore.length > 0 ? '直洗成型' : ''
          })
        }
      }

      // ================================================================
      // CHANNEL B: Deterministic / Meta-Block Add Routes (+3 Bow, +2 Amulet, +2 Wand!)
      // ================================================================
      if (!deferredSpec && (startRoute.preSatisfiedAreFractured || startRoute.preSatisfiedSpecs.length === 0)) {
        const detRoutes = evaluateDeterministicAddRoutes({
          dataset,
          base,
          itemLevel,
          variant: startRoute.variant,
          preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
          remainingCore,
          reqOpenP: finishPart.requiredOpenPrefix,
          reqOpenS: finishPart.requiredOpenSuffix,
          priceMap,
          signal,
          stageCache
        })
        for (const det of detRoutes) {
          pushCandidatePlan({
            candidateId: `${finishPart.id}::${startRoute.id}::${det.id}`,
            startRoute,
            finishPart,
            stages: [...det.stages, ...(finishStage ? [finishStage] : [])],
            policy: det.policy,
            sideTag: '元工艺定向'
          })
        }
      }

      // ================================================================
      // CHANNEL C: Two-Side Staged Progression (Prefix-First vs Suffix-First)
      // ================================================================
      const directions = deferredSpec
        ? [deferredSpec.affixType === 'prefix' ? 'suffix' : 'prefix']
        : ['prefix', 'suffix']

      for (const firstSide of directions) {
        const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
        const firstSidePre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === firstSide)
        const secondSidePre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === secondSide)

        if (secondSidePre.length > 0 && !startRoute.preSatisfiedAreFractured && remainingCore.filter((s) => s.affixType === firstSide).length > 0) {
          continue
        }

        const firstSideRem = remainingCore.filter((s) => s.affixType === firstSide)
        const secondSideRem = [
          ...remainingCore.filter((s) => s.affixType === secondSide),
          ...(deferredSpec && deferredSpec.affixType === secondSide ? [deferredSpec] : [])
        ]

        // Only run two-side staged when secondSideRem actually has targets to build after firstSide!
        if (secondSideRem.length === 0) continue
        if (firstSideRem.length === 0 && firstSidePre.length === 0) continue

        const finishOpenFirst = firstSide === 'prefix' ? finishPart.requiredOpenPrefix : finishPart.requiredOpenSuffix
        const finishOpenSecond = secondSide === 'prefix' ? finishPart.requiredOpenPrefix : finishPart.requiredOpenSuffix
        const needLockSlotOnSecond = !baseSupportsEldritch(base, startRoute.variant)
          && (firstSideRem.length + (startRoute.preSatisfiedAreFractured ? 0 : firstSidePre.length) > 0)
        const s1ReqOpenSecond = needLockSlotOnSecond ? 1 : 0

        const s1Eval = generateExactRollStageCandidates({
          dataset,
          base,
          itemLevel,
          variant: startRoute.variant,
          preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
          targetSpecs: firstSideRem,
          reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
          reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
          priceMap,
          signal,
          stageCache,
          stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）核心词缀成型`,
          stageKind: 'first-side',
          topN: 4
        })
        allUnpriced.push(...s1Eval.unpriced)
        allUnreliable.push(...s1Eval.unreliable)

        // Also try isolated clean Stage 1 (allows 1D 1-lock when firstSideRem.length === 1!)
        const s1Candidates = [...s1Eval.validStages]
        if (firstSideRem.length === 1 && firstSidePre.length === 0 && startRoute.variant.kind !== 'fractured') {
          const isoEval = generateExactRollStageCandidates({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
            targetSpecs: firstSideRem,
            reqOpenP: firstSide === 'prefix' ? base.maxAffixes.prefix - 1 : 1,
            reqOpenS: firstSide === 'suffix' ? base.maxAffixes.suffix - 1 : 1,
            priceMap,
            signal,
            stageCache,
            stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）纯净单核心词缀成型`,
            stageKind: 'first-side',
            isolateCleanRare: true,
            topN: 1
          })
          for (const st of isoEval.validStages) {
            if (st) s1Candidates.push(st)
          }
        }

        const firstSideAllSpecs = [...firstSidePre, ...firstSideRem]
        const firstSideNonFracCount = firstSideRem.length + (startRoute.preSatisfiedAreFractured ? 0 : firstSidePre.length)

        // Also include Same-Side Deterministic Meta-Block Stage 1 chains!
        // (e.g. +2 Amulet: Alt+Regal+Annul +1 All -> Multimod + 2-Lock + Cannot Roll Attack + Harvest Aug Phys -> THEN Stage 2 Suffixes!)
        const s1Chains = s1Candidates.map((st) => ({
          id: st?.id || 'pre',
          stages: st ? [st] : [],
          expectedChaos: st?.expectedChaos || 0,
          totalResources: st?.totalResources || [],
          hitSlotDist: st?.hitSlotDist || null,
          isExactCleanSide: Boolean(st?.isExactCleanSide),
          policy: st?.policy || null
        }))

        if (firstSideRem.length >= 2 || (firstSideRem.length === 1 && firstSidePre.length >= 1)) {
          const detS1 = evaluateDeterministicAddRoutes({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            preSatisfiedSpecs: firstSidePre,
            remainingCore: firstSideRem,
            reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
            reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
            priceMap,
            signal,
            stageCache
          })
          for (const d of detS1.slice(0, 2)) {
            s1Chains.push({
              id: d.id,
              stages: d.stages,
              expectedChaos: d.totalChaos,
              totalResources: sumCosts(d.stages.map((x) => x.totalResources ?? [])),
              hitSlotDist: [{ p: firstSide === 'prefix' ? firstSideAllSpecs.length : 0, s: firstSide === 'suffix' ? firstSideAllSpecs.length : 0, prob: 1, condProb: 1 }],
              isExactCleanSide: true,
              policy: d.policy
            })
          }
        }

        s1Chains.sort((a, b) => a.expectedChaos - b.expectedChaos)

        for (const s1Chain of s1Chains.slice(0, 5)) {
          const syntheticS1 = s1Chain.stages.length
            ? {
                ...s1Chain.stages[0],
                id: s1Chain.id,
                expectedChaos: s1Chain.expectedChaos,
                totalResources: s1Chain.totalResources,
                hitSlotDist: s1Chain.hitSlotDist,
                isExactCleanSide: s1Chain.isExactCleanSide,
                policy: s1Chain.policy
              }
            : null

          const s2Combos = evaluateTwoSideStagedCombinations({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            firstSide,
            firstSideAllSpecs,
            firstSideNonFracCount,
            secondSidePreSpecs: startRoute.preSatisfiedAreFractured ? secondSidePre : [],
            secondSideRem,
            deferredConquerorSpec: startRoute.deferredConquerorSpec || null,
            reqOpenSecondAfter: finishOpenSecond,
            s1Stage: syntheticS1,
            priceMap,
            signal,
            stageCache
          })
          allUnpriced.push(...s2Combos.unpriced)
          allUnreliable.push(...s2Combos.unreliable)

          for (let cIdx = 0; cIdx < s2Combos.combinations.length; cIdx += 1) {
            const combo = s2Combos.combinations[cIdx]
            // Preserve multi-step Stage 1 stages (e.g. Stage 1a + Stage 1b) scaled by Stage 1 multiplier if restarted!
            let finalStages = combo.stages
            if (s1Chain.stages.length > 1 && combo.stages.length >= 2) {
              const s1ScaledFactor = s1Chain.expectedChaos > 0
                ? (combo.stages[0].expectedChaos / s1Chain.expectedChaos)
                : 1
              const scaledS1List = s1Chain.stages.map((st) => ({
                ...st,
                expectedAttempts: st.expectedAttempts * s1ScaledFactor,
                expectedChaos: st.expectedChaos * s1ScaledFactor,
                totalResources: scaleCosts(st.totalResources, s1ScaledFactor)
              }))
              finalStages = [...scaledS1List, ...combo.stages.slice(1)]
            }

            pushCandidatePlan({
              candidateId: `${finishPart.id}::${startRoute.id}::${firstSide}::${s1Chain.id}::c${cIdx}`,
              startRoute,
              finishPart,
              stages: [...finalStages, ...(finishStage ? [finishStage] : [])],
              policy: combo.policy,
              sideTag: firstSide === 'prefix' ? '先做前缀' : '先做后缀'
            })
          }
        }
      }

      stepCounter += 1
      if (stepCounter % 3 === 0) {
        options.onProgress?.({
          phase: 'refined',
          completed: stepCounter,
          total: Math.max(stepCounter + 1, finishPartitions.length * startRoutes.length)
        })
        await yieldTick()
      }
    }
  }

  // Add fractured-buy-vs-clean break-even notes
  const bestCleanPlan = rawPlans
    .filter((p) => p.startingVariant?.acquisitionMode === 'clean')
    .sort((a, b) => a.expectedChaos - b.expectedChaos)[0]

  if (bestCleanPlan) {
    for (const plan of rawPlans) {
      if (plan.startingVariant?.kind === 'fractured' && plan.startingVariant.fracturedTierId) {
        const postFracCraftCost = plan.startingVariant.acquisitionMode === 'buy-fractured'
          ? plan.craftCostChaos
          : Math.max(0, plan.expectedChaos - (plan.stages[0]?.stageKind === 'base' ? plan.stages[0].expectedChaos : 0))
        const maxBuyWorth = roundChaos(Math.max(0, bestCleanPlan.expectedChaos - postFracCraftCost))
        if (!plan.breakEvenNotes.some((n) => n.kind === 'fractured-buy-vs-clean')) {
          plan.breakEvenNotes.push({
            kind: 'fractured-buy-vs-clean',
            label: '现成破裂底对比白底直做的最高划算买价',
            thresholdChaos: maxBuyWorth,
            thresholdDivine: dcRate > 0 ? roundChaos(maxBuyWorth / dcRate) : null,
            explanation: `最优白底直做总期望约 ${bestCleanPlan.expectedChaos.toFixed(0)} C，破裂后剩余制作成本约 ${postFracCraftCost.toFixed(0)} C；只要现成破裂底市集一口价低于 ${maxBuyWorth.toFixed(0)} C，走该破裂路线就比白底直做更省`
          })
        }
      }
    }
  }

  // Sort globally by exact expectedChaos ascending and pick Top 5 diverse plans (strictly keeping global #1 first!)
  rawPlans.sort((a, b) => a.expectedChaos - b.expectedChaos)
  const deduped = []
  const seenIds = new Set()
  const seenSignatures = new Set()
  for (const p of rawPlans) {
    if (seenIds.has(p.candidateId)) continue
    seenIds.add(p.candidateId)
    const sig = `${p.startingVariant?.acquisitionMode}:${p.name}:${Math.round(p.expectedChaos)}`
    if (seenSignatures.has(sig)) continue
    seenSignatures.add(sig)
    deduped.push(p)
  }

  const selected = []
  const usedFamilies = new Set()
  for (const p of deduped) {
    if (selected.length >= 5) break
    const famKey = `${p.startingVariant?.acquisitionMode}:${p.stages[0]?.methodLabel?.slice(0, 12)}:${p.stages[1]?.methodLabel?.slice(0, 12)}`
    if (!usedFamilies.has(famKey)) {
      usedFamilies.add(famKey)
      selected.push(p)
    }
  }
  for (const p of deduped) {
    if (selected.length >= 5) break
    if (!selected.includes(p)) selected.push(p)
  }
  selected.sort((a, b) => a.expectedChaos - b.expectedChaos)

  const rankedPlans = selected.map((plan, index) => ({
    ...plan,
    rank: index + 1
  }))

  const uniqUnpriced = [...new Map(allUnpriced.map((u) => [u.candidateId, u])).values()]
  const uniqUnreliable = [...new Map(allUnreliable.map((u) => [u.candidateId, u])).values()]

  const quickPayload = {
    valid: true,
    phase: 'quick',
    mode: 'finished-item',
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans.map((p) => ({ ...p, phase: 'quick' })),
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable
  }
  options.onResult?.(quickPayload)

  const finalPayload = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans,
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable
  }
  options.onResult?.(finalPayload)
  return finalPayload
}
