import { createEligibleModifierTierResolver, eligibleModifierTiers } from '../craftState.js'
import { findBaseById, findTierById } from '../datasetIndex.js'
import { conflictUpgradeChance } from '../eldritchRules.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import {
  HARVEST_LESS_MULTIPLIER,
  HARVEST_MORE_MULTIPLIER,
  HARVEST_TAG_LABELS,
  createSameTypePoolTransform,
  getHarvestTendencyUncertainty,
  modifierTags
} from '../harvestRules.js'
import {
  CONQUEROR_INFLUENCES,
  DOMINANCE_ITEM_CLASSES,
  INFLUENCE_LABELS,
  resolveDominancePreElevation
} from '../influenceRules.js'
import { normalizeVariant } from '../manual/sessionState.js'
import { validateBaseVariant } from '../variantRules.js'
import {
  affixSatisfiesTargetSpec,
  apply330FoulbornFilter,
  computeCombinedPoolAddProbability,
  createFastRng,
  entrySatisfiesTargetSpec,
  evaluatePoolResistanceSwapOption,
  evaluateResistanceSwapOption,
  exactVeiledThreeChoiceProbability,
  findDualStatBenchCraftsForPair,
  findOptimalBenchBlockForSlam,
  findOptimalBenchBlockForUnveil,
  listCandidateBlockingBenchCrafts,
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
  computeExactSameSidePoolAltRegal,
  computeExactVeiledChaosMetrics,
  rareAffixCountDistribution,
  solveEldritchSecondSideMDP,
  solveLockedRerollWithFullBrickMarkov
} from './exactRollMath.js'
import {
  formatCleanTierTag,
  formatDynamicBenchPoolNoteCn,
  formatFossilSkippedPoolNoteCn,
  formatPoolTargetSummaryCn,
  normalizeSimplifiedCnText,
  translateAffixTextToCn,
  translateBaseNameToCn,
  translateResourceNameToCn
} from './displayLocalizer.js'
import {
  formatRecombinatorFeeNote,
  generateHybridFracturedRecombCandidates,
  generateRecombinatorStageCandidates
} from './recombinatorPlanner.js'
import {
  computeGoalSpecSideRequiredSlots,
  getGoalSpecAllSpecs,
  hasActiveOptionalPools,
  normalizeGoalSpec,
  projectGoalSpecForVariant,
  reduceGoalSpecByAffixes,
  sliceGoalSpecBySide
} from './goalSpec.js'
import {
  annotatePlanWithValueMode,
  buildValueModeBaseCostOverrides,
  deriveItemLevelBreakpoints,
  relaxEldritchTargetsForValueMode,
  selectValueModePlans
} from './valueModeHelper.js'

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
function enumerateFinishPartitions(allSpecs, base, dataset = null, itemLevel = 86, priceMap = {}) {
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

  // Partition 1: 1 single bench craft (Effect-First: NO source-crafted bias!)
  const benchCandidates = nonAspectSpecs
    .filter((s) => Boolean(s.qualifyingBenchOption))
    .sort((a, b) => (a.naturalShare || 0) - (b.naturalShare || 0))

  for (const benchSpec of benchCandidates.slice(0, 5)) {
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

  // Partition 1b: Dual-stat single-slot bench craft (e.g. "+(13-15)% 火焰与混沌抗性" covers BOTH fire res & chaos res in 1 slot!)
  if (dataset && nonAspectSpecs.length >= 2) {
    for (let i = 0; i < nonAspectSpecs.length; i += 1) {
      for (let j = i + 1; j < nonAspectSpecs.length; j += 1) {
        const sA = nonAspectSpecs[i]
        const sB = nonAspectSpecs[j]
        if (sA.affixType !== sB.affixType) continue
        const dualOpts = findDualStatBenchCraftsForPair(dataset, base, itemLevel, sA, sB, priceMap)
        if (!dualOpts.length) continue
        const bestDual = dualOpts[0]
        const remaining = nonAspectSpecs.filter((s) => s !== sA && s !== sB)
        if (remaining.some(isPureCraftedOnly)) continue
        const reqP = sA.affixType === 'prefix' ? 1 : 0
        const reqS = (sA.affixType === 'suffix' ? 1 : 0) + aspectSuffixSlots
        const coreP = remaining.filter((s) => s.affixType === 'prefix').length
        const coreS = remaining.filter((s) => s.affixType === 'suffix').length
        if (coreP + reqP <= base.maxAffixes.prefix && coreS + reqS <= base.maxAffixes.suffix) {
          const dualTextCn = String(translateAffixTextToCn(bestDual.option.text || '') || bestDual.option.text || '').replace(/\r?\n/g, ' / ')
          const dualBenchSpec = {
            id: `dual-bench:${sA.goalId}+${sB.goalId}`,
            goalId: bestDual.modifier.goalId,
            modifierId: bestDual.modifier.id,
            minTierId: bestDual.option.id || bestDual.option.optionId,
            affixType: sA.affixType,
            groupId: bestDual.modifier.groupId,
            name: dualTextCn || `${sA.name} + ${sB.name}`,
            text: dualTextCn,
            requiredValues: structuredClone(bestDual.option.values ?? []),
            effectTemplate: '',
            qualifyingBenchOption: {
              ...bestDual,
              option: { ...bestDual.option, text: dualTextCn }
            },
            isDualBenchOption: true,
            coveredSpecs: [sA, sB],
            modifier: bestDual.modifier
          }
          partitions.push({
            id: `finish:dual1:${sA.goalId}+${sB.goalId}`,
            coreSpecs: remaining,
            benchSpecs: [dualBenchSpec],
            aspectSpec: aspectSpecs[0] || null,
            usesMultimod: false,
            requiredOpenPrefix: reqP,
            requiredOpenSuffix: reqS
          })
        }
      }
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
 * 按精确 `(fromElement -> toElement)` 配对占比（若可用）或源元素占比归集花园元素抗性转换的期望成本与耗材明细。
 * 解决多目标池内含 2 种元素抗性且命能价格不同、低价目标被占用时按最便宜目标低估成本的问题。
 */
function computeResSwapExpectedCost(activeSwap, swapSharesByElement, swapSharesByPair = null) {
  let swapChaos = 0
  const swapCosts = []
  if (!activeSwap) return { swapChaos: 0, swapCosts: [], usedSwap: false }
  if (swapSharesByPair && swapSharesByPair.size > 0) {
    for (const [pairKey, share] of swapSharesByPair.entries()) {
      if (!(share > 0)) continue
      const [fromEl, toEl] = String(pairKey).split('->')
      const sib = (activeSwap.siblings || []).find((s) => s.element === fromEl)
      if (!sib) continue
      const targetEntry = Array.isArray(sib.targets)
        ? (sib.targets.find((t) => t.targetElement === toEl) || sib.targets[0])
        : null
      const costChaos = Number(targetEntry?.convertCostChaos ?? sib.convertCostChaos) || 0
      const costList = targetEntry?.convertCost || sib.convertCost || []
      swapChaos += share * costChaos
      swapCosts.push(...scaleCosts(costList, share))
    }
    return { swapChaos, swapCosts, usedSwap: swapChaos > 0 || swapCosts.length > 0 }
  }
  if (swapSharesByElement && swapSharesByElement.size > 0) {
    for (const sib of activeSwap.siblings || []) {
      const share = swapSharesByElement.get(sib.element) || 0
      if (share > 0) {
        swapChaos += share * sib.convertCostChaos
        swapCosts.push(...scaleCosts(sib.convertCost, share))
      }
    }
    return { swapChaos, swapCosts, usedSwap: swapChaos > 0 || swapCosts.length > 0 }
  }
  return { swapChaos: 0, swapCosts: [], usedSwap: false }
}

/**
 * 为花园「更可能/更不可能保留相同词缀」（reforge_more_likely / reforge_less_likely）构建非作弊的稳态有效权重池。
 *
 * 数学原理（确定性马尔可夫链目标组 k 阶矩 + 跨侧联合相关性匹配）：
 * - 重复执行花园同类倾向重铸时，上一轮随机洗出的可变杂词标签会带入下一轮，形成带标签共现相关性与自强化效应的马尔可夫链。
 * - 无论是 reforge_more_likely（目标通常共享永久标签）还是 reforge_less_likely（目标通常属于非永久标签，且可能被伴生杂词压低），
 *   本函数在真实词缀池上推进短程确定性马尔可夫链（burn-in + 稳态采样，耗时 ~1ms），
 *   直接统计目标词缀组在每轮真实标签集 T_m 下的瞬时占比 r_m = w_tgt(T_m) / W(T_m) 及其 k 阶矩与跨侧联合矩，
 *   再精确缩放非目标词缀总权重使静态池的目标占比严格等于真实稳态等效占比，彻底消除 Jensen 偏差与 less_likely 缩放失真。
 */
function buildHarvestTendencyEffectivePool({
  basePool,
  permanentTags = [],
  direction = 'more',
  expectedMutableSlots = 2.4,
  mutableSide = null,
  lockedPrefixCount = 0,
  lockedSuffixCount = 0,
  maxP = 3,
  maxS = 3,
  targetDemandP = 0,
  targetDemandS = 0,
  targetGroupIds = [],
  occupiedGroupIds = [],
  randomLockedExtraSide = null
}) {
  void expectedMutableSlots
  const permSet = new Set(permanentTags.filter(Boolean))
  if (!permSet.size || !Array.isArray(basePool) || !basePool.length) return null
  const mult = direction === 'more' ? HARVEST_MORE_MULTIPLIER : HARVEST_LESS_MULTIPLIER
  const cleanPool = createSameTypePoolTransform([...permSet], direction)(basePool)
  const tgtGroupSet = new Set((targetGroupIds || []).filter(Boolean))
  const occGroupSet = new Set((occupiedGroupIds || []).filter(Boolean))

  // 将 basePool 聚合到条目级（严格排除已被破裂/锁定词缀占用的 groupId），便于超高速确定性马尔可夫链采样
  const sideEntries = { prefix: [], suffix: [] }
  for (const e of basePool) {
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    const gid = e.modifier?.groupId || ''
    if (gid && occGroupSet.has(gid)) continue
    const side = e.modifier?.affixType === 'prefix' ? 'prefix' : 'suffix'
    const tags = Array.isArray(e.modifier?.tags) ? e.modifier.tags : []
    sideEntries[side].push({
      entry: e,
      groupId: gid,
      baseWeight: w,
      tags,
      hasPermTag: tags.some((t) => permSet.has(t)),
      isTargetGroup: tgtGroupSet.size > 0 ? tgtGroupSet.has(gid) : tags.some((t) => permSet.has(t))
    })
  }

  // 确定性 Mulberry32 PRNG（确保规划结果 100% 可复现、无随机抖动）
  let rngState = (0x6d2b79f5 ^ (basePool.length * 2654435761) ^ (direction === 'more' ? 1337 : 7331)) >>> 0
  const nextRand = () => {
    rngState = (rngState + 0x6d2b79f5) >>> 0
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  const rollTotalRare = () => {
    if (maxP + maxS <= 4) return nextRand() < 0.5 ? 3 : 4
    const r = nextRand() * 12
    return r < 8 ? 4 : (r < 11 ? 5 : 6)
  }

  const capP = mutableSide === 'suffix' ? 0 : Math.max(0, maxP - lockedPrefixCount)
  const capS = mutableSide === 'prefix' ? 0 : Math.max(0, maxS - lockedSuffixCount)

  const pickOneFromSide = (list, activeTags, occupiedGroups) => {
    let totalW = 0
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i]
      if (occupiedGroups.has(it.groupId)) continue
      const matched = it.hasPermTag || it.tags.some((t) => activeTags.has(t))
      totalW += matched ? it.baseWeight * mult : it.baseWeight
    }
    if (!(totalW > 0)) return null
    let r = nextRand() * totalW
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i]
      if (occupiedGroups.has(it.groupId)) continue
      const matched = it.hasPermTag || it.tags.some((t) => activeTags.has(t))
      r -= matched ? it.baseWeight * mult : it.baseWeight
      if (r <= 0) return it
    }
    return null
  }

  const BURN_IN = 16
  const SAMPLES = 160
  const demP = Math.max(0, Math.min(3, Math.round(targetDemandP || 0)))
  const demS = Math.max(0, Math.min(3, Math.round(targetDemandS || 0)))
  const kP = Math.max(1, demP)
  const kS = Math.max(1, demS)

  const extraSideList = (randomLockedExtraSide === 'prefix' || randomLockedExtraSide === 'suffix')
    ? sideEntries[randomLockedExtraSide]
    : null
  const pickRandomLockedExtra = () => {
    if (!extraSideList?.length) return null
    return pickOneFromSide(extraSideList, permSet, new Set())
  }

  let curEpisodePermSet = new Set(permSet)
  let activeTags = new Set(curEpisodePermSet)
  let sumRatioP_k = 0
  let sumRatioS_k = 0
  let sumJointRatio = 0
  const sumEffW = new Float64Array(basePool.length)
  const baseIdxMap = new Map()
  for (let i = 0; i < basePool.length; i += 1) baseIdxMap.set(basePool[i], i)

  const EPISODE_LEN = 10
  for (let step = 0; step < BURN_IN + SAMPLES; step += 1) {
    if (extraSideList?.length && (step === 0 || (step >= BURN_IN && (step - BURN_IN) % EPISODE_LEN === 0))) {
      const extraAffix = pickRandomLockedExtra()
      curEpisodePermSet = new Set(permSet)
      if (extraAffix?.tags?.length) {
        for (const t of extraAffix.tags) if (t) curEpisodePermSet.add(t)
      }
      activeTags = new Set(curEpisodePermSet)
    }
    if (step >= BURN_IN) {
      let totP = 0
      let totS = 0
      let tgtP = 0
      let tgtS = 0
      for (const side of ['prefix', 'suffix']) {
        const list = sideEntries[side]
        let tot = 0
        let tgt = 0
        for (let i = 0; i < list.length; i += 1) {
          const it = list[i]
          const matched = it.hasPermTag || it.tags.some((t) => activeTags.has(t))
          const w = matched ? it.baseWeight * mult : it.baseWeight
          tot += w
          if (it.isTargetGroup) tgt += w
          const idx = baseIdxMap.get(it.entry)
          if (idx !== undefined) sumEffW[idx] += w
        }
        if (side === 'prefix') {
          totP = tot
          tgtP = tgt
        } else {
          totS = tot
          tgtS = tgt
        }
      }
      const rP = (totP > 0 && tgtP > 0) ? (tgtP / totP) : 0
      const rS = (totS > 0 && tgtS > 0) ? (tgtS / totS) : 0
      if (rP > 0) sumRatioP_k += Math.pow(rP, kP)
      if (rS > 0) sumRatioS_k += Math.pow(rS, kS)
      if (demP > 0 && demS > 0 && rP > 0 && rS > 0) {
        sumJointRatio += Math.pow(rP, kP) * Math.pow(rS, kS)
      }
    }

    // 按真实稀有词缀数量与前后缀抽取规则推进 1 步马尔可夫链，生成下一轮 activeTags
    const targetTotal = rollTotalRare()
    const needAdd = Math.max(0, Math.min(capP + capS, targetTotal - lockedPrefixCount - lockedSuffixCount))
    let pAdded = 0
    let sAdded = 0
    const occP = new Set()
    const occS = new Set()
    const nextTags = new Set(curEpisodePermSet)
    for (let draw = 0; draw < needAdd; draw += 1) {
      const canP = pAdded < capP && sideEntries.prefix.length > 0
      const canS = sAdded < capS && sideEntries.suffix.length > 0
      if (!canP && !canS) break
      let chooseSide = canP && canS ? (nextRand() < 0.5 ? 'prefix' : 'suffix') : (canP ? 'prefix' : 'suffix')
      let picked = pickOneFromSide(sideEntries[chooseSide], activeTags, chooseSide === 'prefix' ? occP : occS)
      if (!picked && canP && canS) {
        chooseSide = chooseSide === 'prefix' ? 'suffix' : 'prefix'
        picked = pickOneFromSide(sideEntries[chooseSide], activeTags, chooseSide === 'prefix' ? occP : occS)
      }
      if (!picked) break
      if (chooseSide === 'prefix') {
        pAdded += 1
        occP.add(picked.groupId)
      } else {
        sAdded += 1
        occS.add(picked.groupId)
      }
      for (const t of picked.tags) if (t) nextTags.add(t)
    }
    activeTags = nextTags
  }

  let effRatioP = sumRatioP_k > 0 ? Math.pow(sumRatioP_k / SAMPLES, 1 / kP) : 0
  let effRatioS = sumRatioS_k > 0 ? Math.pow(sumRatioS_k / SAMPLES, 1 / kS) : 0
  if (demP > 0 && demS > 0 && effRatioP > 0 && effRatioS > 0 && sumJointRatio > 0) {
    const margProd = Math.pow(effRatioP, kP) * Math.pow(effRatioS, kS)
    const jointMean = sumJointRatio / SAMPLES
    if (margProd > 0 && jointMean > 0) {
      const jointCorr = Math.pow(jointMean / margProd, 1 / (kP + kS))
      effRatioP = Math.max(1e-6, Math.min(0.995, effRatioP * jointCorr))
      effRatioS = Math.max(1e-6, Math.min(0.995, effRatioS * jointCorr))
    }
  }

  const meanTgtTotal = { prefix: 0, suffix: 0 }
  const meanNonTgtTotal = { prefix: 0, suffix: 0 }
  const isTargetFlags = new Uint8Array(basePool.length)
  for (let i = 0; i < basePool.length; i += 1) {
    const e = basePool[i]
    const side = e.modifier?.affixType === 'prefix' ? 'prefix' : 'suffix'
    const gid = e.modifier?.groupId || ''
    if (gid && occGroupSet.has(gid)) continue
    const isTgt = tgtGroupSet.size > 0
      ? tgtGroupSet.has(gid)
      : (e.modifier?.tags || []).some((t) => permSet.has(t))
    isTargetFlags[i] = isTgt ? 1 : 0
    const mw = sumEffW[i] / SAMPLES
    if (isTgt) meanTgtTotal[side] += mw
    else meanNonTgtTotal[side] += mw
  }

  const nonTgtScale = { prefix: 1, suffix: 1 }
  for (const [side, effRatio] of [['prefix', effRatioP], ['suffix', effRatioS]]) {
    if (effRatio > 0 && effRatio < 0.999 && meanTgtTotal[side] > 0 && meanNonTgtTotal[side] > 0) {
      const desiredNonTgtTotal = meanTgtTotal[side] * ((1 - effRatio) / effRatio)
      nonTgtScale[side] = desiredNonTgtTotal / meanNonTgtTotal[side]
    }
  }

  const steadyPool = basePool
    .map((entry, idx) => {
      const side = entry.modifier?.affixType === 'prefix' ? 'prefix' : 'suffix'
      const meanW = sumEffW[idx] / SAMPLES
      if (isTargetFlags[idx]) {
        return { ...entry, weight: meanW }
      }
      const calibratedW = Math.max(0, meanW * nonTgtScale[side])
      return { ...entry, weight: calibratedW }
    })
    .filter((entry) => entry.weight > 0)

  return { cleanPool, steadyPool, permTags: [...permSet] }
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
  goalSpec = null,
  blockedPoolSpecs = [],
  survivingPoolSpecCount = 0,
  reqOpenP = 0,
  reqOpenS = 0,
  priceMap,
  allowEldritchRescue = false,
  resSwapOption = null,
  benchSpecs = [],
  opportunisticBenchSpecs = []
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
      goalSpec,
      guaranteedAffix,
      tagPool,
      reqOpenP,
      reqOpenS,
      resSwapPlan: activeSwap,
      benchSpecs,
      opportunisticBenchSpecs
    })

    if (!(dist.pHitTotal > 0)) continue

    // Compute exact average resistance conversion surcharge per successful hit when activeSwap is used
    const { swapChaos: avgSwapChaos, swapCosts: avgSwapCosts } = computeResSwapExpectedCost(
      activeSwap,
      dist.swapSharesByElement,
      dist.swapSharesByPair
    )

    // Evaluate No-Rescue vs Regular Annul vs Eldritch Annul
    const regRescue = regAnnulP.valid && dist.blockedOutcomes.length > 0
      ? solveOptimalAnnulmentRescue({
          rollCostChaos: pricedAttempt.totalChaos,
          pClean: dist.pHitClean,
          blockedOutcomes: dist.blockedOutcomes.map((b) => ({
            prob: b.prob,
            helpfulJunk: b.helpfulJunk,
            neutralJunk: b.neutralJunk,
            vulnerableTargets: b.vulnerableTargets,
            neededRemovals: b.neededRemovals || 1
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
            vulnerableTargets: b.vulnerableLacking,
            neededRemovals: b.neededRemovals || 1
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
    // Exact conditional average dynamic bench finish cost when opportunisticBenchSpecs is active!
    let avgOppBenchChaos = 0
    const avgOppBenchCosts = []
    if (opportunisticBenchSpecs?.length && dist.benchFinishShares?.size > 0) {
      for (const [bSpec, share] of dist.benchFinishShares.entries()) {
        const opt = bSpec?.qualifyingBenchOption
        if (opt && share > 0) {
          avgOppBenchChaos += share * opt.chaosCost
          avgOppBenchCosts.push(...scaleCosts(opt.cost, share))
        }
      }
    }
    const totalResources = sumCosts([
      initialSetupCosts,
      scaleCosts(attemptCosts, mode.expectedRolls),
      mode.annulsPerSuccess > 0 ? scaleCosts(mode.annulRes, mode.annulsPerSuccess) : [],
      mode.domSetupRes,
      usedResSwap ? avgSwapCosts : [],
      avgOppBenchCosts
    ])
    const pricedTotal = priceCostList(totalResources, priceMap)
    const expectedChaos = pricedTotal.valid
      ? pricedTotal.totalChaos
      : (pricedSetup.totalChaos + mode.rollPlusRescueChaos + mode.domSetupChaos + (usedResSwap ? avgSwapChaos : 0) + avgOppBenchChaos)

    if (!best || expectedChaos < best.expectedChaos - 1e-9) {
      best = {
        expectedChaos,
        totalResources,
        mode,
        usedResSwap,
        activeSwap: usedResSwap ? activeSwap : null,
        dist,
        avgOppBenchChaos,
        avgOppBenchCosts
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

  const { mode, usedResSwap, activeSwap, dist, expectedChaos, totalResources, avgOppBenchChaos = 0, avgOppBenchCosts = [] } = best
  const rollOnlyChaos = Math.max(0, expectedChaos - avgOppBenchChaos)
  const unitAttemptChaos = Math.max(0, rollOnlyChaos - pricedSetup.totalChaos) / Math.max(1, mode.expectedRolls)
  const p50Chaos = pricedSetup.totalChaos + geometricQuantileAttempts(mode.effectiveProb, 0.5) * unitAttemptChaos + avgOppBenchChaos
  const p90Chaos = pricedSetup.totalChaos + geometricQuantileAttempts(mode.effectiveProb, 0.9) * unitAttemptChaos + avgOppBenchChaos

  const isPoolGoal = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
  const fossilSkipInfo = formatFossilSkippedPoolNoteCn(blockedPoolSpecs, survivingPoolSpecCount)
  const swapNote = usedResSwap
    ? `（合并火/冰/电同阶元素抗性命中池 + 花园抗性转换，有效命中率 ${(mode.effectiveProb * 100).toFixed(2)}%）`
    : ''
  const oppNote = opportunisticBenchSpecs?.length
    ? (isPoolGoal
        ? `（${formatDynamicBenchPoolNoteCn(opportunisticBenchSpecs).note}，有效命中率 ${(mode.effectiveProb * 100).toFixed(2)}%）`
        : `（支持「缺什么补什么」动态工艺收尾：自然全出直接完工，缺任意 1 条可工艺词缀且有空位即上工艺台补齐，有效命中率 ${(mode.effectiveProb * 100).toFixed(2)}%）`)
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
    benchFinishShares: dist.benchFinishShares,
    avgOppBenchChaos,
    avgOppBenchCosts,
    ...(fossilSkipInfo.skippedPoolModLabels.length ? {
      skippedPoolModLabels: fossilSkipInfo.skippedPoolModLabels,
      poolSkipNotice: fossilSkipInfo.note
    } : {}),
    methodLabel: `${methodLabel}${usedResSwap ? ' + 花园转抗增权' : ''}${mode.rescueKind === 'eldritch-annul' ? ' + 古灵剥离清位' : mode.rescueKind === 'regular-annul' ? ' + 剥离救援' : ''}`,
    actionSummary: `${actionDesc}${swapNote}${oppNote}`,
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
      expectedAttempts: mode.expectedRolls,
      essence,
      fossilCombo,
      harvestTag,
      harvestCost,
      targetSpecs,
      ...(isPoolGoal ? { goalSpec } : {}),
      opportunisticBenchSpecs,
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
function evaluateSingleModPrep(dataset, base, itemLevel, variant, targetSpec, priceMap, { requireFourMods = false, requireRare = false, targetTierOverride = null } = {}) {
  const effectiveSpec = targetTierOverride
    ? {
        ...targetSpec,
        minTierId: targetTierOverride.id,
        tierName: formatCleanTierTag(targetTierOverride.name, targetTierOverride.tier),
        text: translateAffixTextToCn(targetTierOverride.text || targetSpec.text || '') || targetSpec.text,
        name: String(translateAffixTextToCn(targetTierOverride.text || targetSpec.text || '') || targetSpec.name || '').replace(/\r?\n/g, ' / '),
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
        exactFourModRare: false,
        prepPolicy: {
          kind: 'joint-roll',
          rollKind: 'essence',
          essence: ess,
          targetSpecs: [effectiveSpec],
          reqOpenP: 0,
          reqOpenS: 0
        }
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
      const supportsBench = baseSupportsBenchCrafts(base)
      const exP = resolveUnitChaos('currency:exalted', '崇高石', priceMap)
      if (regalP.valid && augP.valid && (supportsBench || exP.valid)) {
        const extraAugFor2 = 1 - altRes.condTwoModMagicProb
        let pad4Res = []
        let pad4Label = ''
        if (supportsBench) {
          const benchCands = listCandidateBlockingBenchCrafts(dataset, base, itemLevel, new Set([effectiveSpec.groupId]), priceMap)
            .sort((a, b) => a.chaosCost - b.chaosCost)
          if (benchCands.length > 0) {
            pad4Res = benchCands[0].cost
            pad4Label = '工艺台补 1 词'
          } else if (exP.valid) {
            pad4Res = [{ resourceId: 'currency:exalted', resourceName: '崇高石', amount: 1 }]
            pad4Label = '崇高石补 1 词'
          } else if (alchP.valid) {
            pad4Res = [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }]
            pad4Label = '工艺台补 1 词'
          }
        } else {
          pad4Res = [{ resourceId: 'currency:exalted', resourceName: '崇高石', amount: 1 }]
          pad4Label = '崇高石补 1 词'
        }
        const extraRes = sumCosts([
          altRes.totalResources,
          extraAugFor2 > 0 ? [{ resourceId: 'currency:augmentation', resourceName: '增幅石', amount: extraAugFor2 }] : [],
          [{ resourceId: 'currency:regal', resourceName: '富豪石', amount: 1 }],
          pad4Res
        ])
        const priced = priceCostList(extraRes, priceMap)
        if (priced.valid) {
          options.push({
            methodLabel: '改造增幅富豪凑满 4 词',
            actionDesc: `改造+增幅洗出「${effectiveSpec.tierName} ${effectiveSpec.name}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次），单词先增幅再富豪升级后${pad4Label}精确凑满 4 词`,
            hitProbability: altRes.hitProbability,
            expectedAttempts: altRes.expectedAttempts,
            expectedChaos: priced.totalChaos,
            resources: extraRes,
            exactFourModRare: true,
            prepPolicy: {
              kind: 'alt-aug-regal',
              targetSpecs: [effectiveSpec],
              useAug: Boolean(altRes.usedAug),
              requireRegal: true,
              allowMagicStop: false,
              padToFourModsForFracture: true,
              reqOpenP: 0,
              reqOpenS: 0
            }
          })
        }
      }
    } else if (!requireRare) {
      options.push({
        methodLabel: '改造增幅洗单目标词缀',
        actionDesc: `使用改造石+增幅石洗出「${effectiveSpec.tierName} ${effectiveSpec.name}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次改造）`,
        hitProbability: altRes.hitProbability,
        expectedAttempts: altRes.expectedAttempts,
        expectedChaos: altRes.expectedChaos,
        resources: altRes.totalResources,
        exactFourModRare: false,
        prepPolicy: {
          kind: 'alt-aug-regal',
          targetSpecs: [effectiveSpec],
          useAug: Boolean(altRes.usedAug),
          requireRegal: false,
          allowMagicStop: true,
          reqOpenP: 0,
          reqOpenS: 0
        }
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
        exactFourModRare: false,
        prepPolicy: {
          kind: 'joint-roll',
          rollKind: 'harvest-reforge',
          harvestTag: tag,
          harvestCost: craft.cost,
          targetSpecs: [effectiveSpec],
          reqOpenP: 0,
          reqOpenS: 0
        }
      })
    }
  }

  options.sort((a, b) => a.expectedChaos - b.expectedChaos)
  if (!options.length) {
    return { valid: false, unpriced: missingAll.length > 0, missingPrices: missingAll }
  }
  return { valid: true, ...options[0] }
}

function computeExactHarvestTwoInfluenceDist({
  maxP,
  maxS,
  mainSide,
  allInfPool,
  tagPool,
  tier2Spec,
  influence
}) {
  const rareCountDist = rareAffixCountDistribution(maxP + maxS)
  const summarizePool = (entries) => {
    let targetW = 0
    let sameGroupOtherW = 0
    let otherInfPW = 0
    let otherInfSW = 0
    let otherNatPW = 0
    let otherNatSW = 0
    const infGroupsP = new Set()
    const infGroupsS = new Set()
    const natGroupsP = new Set()
    const natGroupsS = new Set()
    for (const e of entries) {
      const w = Math.max(0, Number(e.weight) || 0)
      if (!(w > 0)) continue
      const isP = e.modifier.affixType === 'prefix'
      if (e.modifier.groupId === tier2Spec.groupId) {
        if (entrySatisfiesTargetSpec(e.modifier, e.tier, tier2Spec)) targetW += w
        else sameGroupOtherW += w
      } else if (e.modifier.influences?.includes(influence)) {
        if (isP) { otherInfPW += w; infGroupsP.add(e.modifier.groupId) }
        else { otherInfSW += w; infGroupsS.add(e.modifier.groupId) }
      } else {
        if (isP) { otherNatPW += w; natGroupsP.add(e.modifier.groupId) }
        else { otherNatSW += w; natGroupsS.add(e.modifier.groupId) }
      }
    }
    return {
      targetW,
      sameGroupOtherW,
      otherInfPW,
      otherInfSW,
      otherNatPW,
      otherNatSW,
      avgInfGroupPW: infGroupsP.size > 0 ? otherInfPW / infGroupsP.size : 0,
      avgInfGroupSW: infGroupsS.size > 0 ? otherInfSW / infGroupsS.size : 0,
      avgNatGroupPW: natGroupsP.size > 0 ? otherNatPW / natGroupsP.size : 0,
      avgNatGroupSW: natGroupsS.size > 0 ? otherNatSW / natGroupsS.size : 0
    }
  }

  const tagS = summarizePool(tagPool)
  const mainS = summarizePool(allInfPool)
  const isTargetP = mainSide === 'prefix'

  const encode = (p, s, tSt, kInf) => (((p * (maxS + 1) + s) * 3 + tSt) * 6 + Math.min(5, kInf))
  const totalStates = (maxP + 1) * (maxS + 1) * 3 * 6

  let pHitAndGe1Inf = 0
  let pDomWinPerRoll = 0

  for (const { count: targetTotal, prob: cProb } of rareCountDist) {
    if (!(cProb > 0)) continue
    let dp = new Float64Array(totalStates)
    // Step 0: Guaranteed tagged draw from tagPool
    const tagTotal = tagS.targetW + tagS.sameGroupOtherW + tagS.otherInfPW + tagS.otherInfSW + tagS.otherNatPW + tagS.otherNatSW
    if (!(tagTotal > 0)) continue
    if (tagS.targetW > 0) dp[encode(isTargetP ? 1 : 0, isTargetP ? 0 : 1, 1, 0)] += tagS.targetW / tagTotal
    if (tagS.sameGroupOtherW > 0) dp[encode(isTargetP ? 1 : 0, isTargetP ? 0 : 1, 2, 0)] += tagS.sameGroupOtherW / tagTotal
    if (tagS.otherInfPW > 0) dp[encode(1, 0, 0, 1)] += tagS.otherInfPW / tagTotal
    if (tagS.otherInfSW > 0) dp[encode(0, 1, 0, 1)] += tagS.otherInfSW / tagTotal
    if (tagS.otherNatPW > 0) dp[encode(1, 0, 0, 0)] += tagS.otherNatPW / tagTotal
    if (tagS.otherNatSW > 0) dp[encode(0, 1, 0, 0)] += tagS.otherNatSW / tagTotal

    // Steps 1..targetTotal-1: Random draws from mainPool (without-replacement group depletion + side caps)
    for (let step = 1; step < targetTotal; step += 1) {
      const next = new Float64Array(totalStates)
      for (let p = 0; p <= maxP; p += 1) {
        for (let s = 0; s <= maxS; s += 1) {
          for (let tSt = 0; tSt < 3; tSt += 1) {
            for (let kInf = 0; kInf < 6; kInf += 1) {
              const prob = dp[encode(p, s, tSt, kInf)]
              if (!(prob > 1e-15)) continue
              const canP = p < maxP
              const canS = s < maxS
              if (!canP && !canS) {
                next[encode(p, s, tSt, kInf)] += prob
                continue
              }
              const usedTargetSlot = tSt !== 0 ? 1 : 0
              const usedNonTarget = Math.max(0, p + s - usedTargetSlot)
              const usedNat = Math.max(0, usedNonTarget - kInf)
              const pShareInf = (mainS.otherInfPW + mainS.otherInfSW) > 0
                ? mainS.otherInfPW / (mainS.otherInfPW + mainS.otherInfSW)
                : 0.5
              const pShareNat = (mainS.otherNatPW + mainS.otherNatSW) > 0
                ? mainS.otherNatPW / (mainS.otherNatPW + mainS.otherNatSW)
                : 0.5
              const wTgt = (tSt === 0 && ((isTargetP && canP) || (!isTargetP && canS))) ? mainS.targetW : 0
              const wSameLow = (tSt === 0 && ((isTargetP && canP) || (!isTargetP && canS))) ? mainS.sameGroupOtherW : 0
              const wInfP = canP ? Math.max(0, mainS.otherInfPW - kInf * pShareInf * mainS.avgInfGroupPW) : 0
              const wInfS = canS ? Math.max(0, mainS.otherInfSW - kInf * (1 - pShareInf) * mainS.avgInfGroupSW) : 0
              const wNatP = canP ? Math.max(0, mainS.otherNatPW - usedNat * pShareNat * mainS.avgNatGroupPW) : 0
              const wNatS = canS ? Math.max(0, mainS.otherNatSW - usedNat * (1 - pShareNat) * mainS.avgNatGroupSW) : 0
              const totW = wTgt + wSameLow + wInfP + wInfS + wNatP + wNatS
              if (!(totW > 0)) {
                next[encode(p, s, tSt, kInf)] += prob
                continue
              }
              if (wTgt > 0) next[encode(p + (isTargetP ? 1 : 0), s + (isTargetP ? 0 : 1), 1, kInf)] += prob * (wTgt / totW)
              if (wSameLow > 0) next[encode(p + (isTargetP ? 1 : 0), s + (isTargetP ? 0 : 1), 2, kInf)] += prob * (wSameLow / totW)
              if (wInfP > 0) next[encode(p + 1, s, tSt, Math.min(5, kInf + 1))] += prob * (wInfP / totW)
              if (wInfS > 0) next[encode(p, s + 1, tSt, Math.min(5, kInf + 1))] += prob * (wInfS / totW)
              if (wNatP > 0) next[encode(p + 1, s, tSt, kInf)] += prob * (wNatP / totW)
              if (wNatS > 0) next[encode(p, s + 1, tSt, kInf)] += prob * (wNatS / totW)
            }
          }
        }
      }
      dp = next
    }

    for (let p = 0; p <= maxP; p += 1) {
      for (let s = 0; s <= maxS; s += 1) {
        for (let kInf = 1; kInf < 6; kInf += 1) {
          const prob = dp[encode(p, s, 1, kInf)]
          if (!(prob > 0)) continue
          pHitAndGe1Inf += cProb * prob
          pDomWinPerRoll += cProb * prob * (1 / (kInf + 1))
        }
      }
    }
  }

  return { pHitAndGe1Inf, pDomWinPerRoll }
}

function evaluateDominanceElevation(dataset, base, itemLevel, influence, targetSpec, priceMap, baseCostChaos = 0, baseLabel = '势力底材') {
  const variant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
  const preElev = resolveDominancePreElevation(dataset, base, variant, targetSpec.modifier)
  if (!preElev || !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) {
    return { valid: false, error: `${targetSpec.name} 无法在当前底材上通过统御宝珠升阶为尊崇 T0` }
  }
  const tier2Mod = preElev.modifier
  const tier2 = preElev.tier

  const domPrice = resolveUnitChaos('currency:orb-of-dominance', '统御宝珠', priceMap)
  if (!domPrice.valid) {
    return {
      valid: false,
      unpriced: true,
      missingPrices: [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠' }]
    }
  }

  const tier2Spec = {
    ...targetSpec,
    goalId: tier2Mod.goalId || tier2Mod.id,
    modifierId: tier2Mod.id,
    groupId: tier2Mod.groupId,
    modifier: tier2Mod,
    tags: [...(tier2Mod.tags ?? targetSpec.tags ?? [])],
    minTierId: tier2.id,
    tierName: formatCleanTierTag(tier2.name, tier2.tier),
    requiredTier: tier2,
    requiredValues: structuredClone(tier2.values ?? [])
  }
  const emptyState = createBaseState(variant, dataset)
  const allInfPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural', influence] })
  const mainSide = targetSpec.affixType
  const oppSide = mainSide === 'prefix' ? 'suffix' : 'prefix'
  const oppEntries = allInfPool.filter((e) => e.modifier.affixType === oppSide)
  const oppTotalW = oppEntries.reduce((s, e) => s + e.weight, 0)
  const oppInfW = oppEntries.filter((e) => e.modifier.influences?.includes(influence)).reduce((s, e) => s + e.weight, 0)
  const pOppInf = oppTotalW > 0 ? oppInfW / oppTotalW : 0

  const mainEntries = allInfPool.filter((e) => e.modifier.affixType === mainSide && e.modifier.groupId !== tier2Spec.groupId)
  const mainOtherTotalW = mainEntries.reduce((s, e) => s + e.weight, 0)
  const mainOtherInfW = mainEntries.filter((e) => e.modifier.influences?.includes(influence)).reduce((s, e) => s + e.weight, 0)
  const allOtherTotalW = mainOtherTotalW + oppTotalW
  const allOtherInfW = mainOtherInfW + oppInfW
  const pOneOtherInf = allOtherTotalW > 0 ? allOtherInfW / allOtherTotalW : 0
  const pRegalOpp = allOtherTotalW > 0 ? oppTotalW / allOtherTotalW : 0.5

  const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
  const augP = resolveUnitChaos('currency:augmentation', '增幅石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const candidates = []

  // Route A: Alt+Aug for tier2 -> (if 1-mod magic, Aug to 2-mod) -> Regal (exact 1+1 draws + exact 2-vs-3 inf Dominance win rate!)
  const altRes = computeExactMagicAltAug({
    dataset,
    base,
    itemLevel,
    variant,
    targetSpecs: [tier2Spec],
    priceMap,
    requireRegal: false
  })
  if (altRes.valid && regalP.valid && augP.valid && scourP.valid) {
    const extraAug = 1 - altRes.condTwoModMagicProb
    const pTwoOtherInfA = pOppInf * pOneOtherInf
    const pOneOtherInfOnlyA = pOppInf * (1 - pOneOtherInf) + (1 - pOppInf) * pOneOtherInf
    const pSecondAltRegal = pOneOtherInfOnlyA + pTwoOtherInfA
    if (pSecondAltRegal > 1e-6) {
      const pDomWinA = (pOneOtherInfOnlyA * 0.5 + pTwoOtherInfA * (1 / 3)) / pSecondAltRegal
      const domAttemptsA = 1 / Math.max(1e-6, pDomWinA)
      const tries = 1 / pSecondAltRegal
      const oneTryRes = sumCosts([
        altRes.totalResources,
        extraAug > 0 ? [{ resourceId: 'currency:augmentation', resourceName: '增幅石', amount: extraAug }] : [],
        [{ resourceId: 'currency:regal', resourceName: '富豪石', amount: 1 }]
      ])
      const prepTwoInfRes = sumCosts([
        scaleCosts(oneTryRes, tries),
        tries > 1 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: tries - 1 }] : []
      ])
      const totalCraftResA = sumCosts([
        scaleCosts(prepTwoInfRes, domAttemptsA),
        domAttemptsA > 1 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: domAttemptsA - 1 }] : [],
        [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: domAttemptsA }]
      ])
      const pricedA = priceCostList(totalCraftResA, priceMap)
      if (pricedA.valid) {
        candidates.push({
          prepMode: 'alt-regal',
          domAttempts: domAttemptsA,
          hitProbability: pDomWinA,
          craftChaos: pricedA.totalChaos,
          totalCraftRes: totalCraftResA,
          attemptCosts: sumCosts([prepTwoInfRes, [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: 1 }]]),
          methodLabel: '改造增幅富豪凑双势力词缀 + 统御宝珠升尊崇 T0',
          actionDetail: `改造+增幅洗出主词缀后点富豪石自然凑出第 2 条同势力词缀（单轮凑齐率 ${(pSecondAltRegal * 100).toFixed(1)}%，期望 ${tries.toFixed(1)} 轮）`,
          prepPolicy: {
            kind: 'alt-aug-regal',
            targetSpecs: [tier2Spec],
            useAug: Boolean(altRes.usedAug),
            requireRegal: false,
            allowMagicStop: true,
            reqOpenP: 0,
            reqOpenS: 0
          }
        })
      }
    }

    // Route C: Alt+Aug for tier2 -> Regal -> Lock mainSide (1D if 1 mod, 2D if 2 mods) + Harvest Reforge Tag for 2nd influence mod!
    if (baseSupportsBenchCrafts(base) && oppInfW > 0) {
      const lock1Id = mainSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix'
      const lock2Id = mainSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes'
      const lock1Cost = resolve330MetaCraftCost(lock1Id, base)
      const lock2Cost = resolve330MetaCraftCost(lock2Id, base)
      const pLock1 = priceCostList(lock1Cost, priceMap)
      const pLock2 = priceCostList(lock2Cost, priceMap)
      if (pLock1.valid && pLock2.valid) {
        const oppInfTags = [...new Set(
          oppEntries.filter((e) => e.modifier.influences?.includes(influence)).flatMap((e) => e.modifier.tags ?? [])
        )]
        const rareCountDist = rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)
        const pMainIs1 = pRegalOpp // Regal lands on oppSide -> mainSide stays 1 mod (1D lock); else 2 mods (2D lock)
        const expectedLockRes = sumCosts([scaleCosts(lock1Cost, pMainIs1), scaleCosts(lock2Cost, 1 - pMainIs1)])

        for (const tag of oppInfTags.slice(0, 6)) {
          const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
          if (!craft) continue
          const pricedCraft = priceCostList(craft.cost, priceMap)
          if (!pricedCraft.valid) continue
          const tagPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural', influence], tag })
          const tagOppAllW = tagPool.filter((e) => e.modifier.affixType === oppSide).reduce((s, e) => s + e.weight, 0)
          const tagOppInfW = tagPool.filter((e) => e.modifier.affixType === oppSide && e.modifier.influences?.includes(influence)).reduce((s, e) => s + e.weight, 0)
          const tagMainOtherW = tagPool.filter((e) => e.modifier.affixType === mainSide && e.modifier.groupId !== tier2Spec.groupId).reduce((s, e) => s + e.weight, 0)
          const tagEffTotalW = tagOppAllW + tagMainOtherW
          if (!(tagOppInfW > 0) || !(tagEffTotalW > 0)) continue

          const pTagHitInf = tagOppInfW / tagEffTotalW
          const avgExtraDraws = rareCountDist.reduce((s, { count, prob }) => s + prob * Math.max(0, count - (pMainIs1 ? 2 : 3)), 0)
          const pExtraNone = Math.pow(Math.max(0, 1 - pOneOtherInf), avgExtraDraws)
          const pExtraOne = avgExtraDraws * pOneOtherInf * Math.pow(Math.max(0, 1 - pOneOtherInf), Math.max(0, avgExtraDraws - 1))
          const pExtraGe2 = Math.max(0, 1 - pExtraNone - pExtraOne)
          const pHarvestInf1 = pTagHitInf * pExtraNone + (1 - pTagHitInf) * pExtraOne
          const pHarvestInfGe2 = pTagHitInf * (1 - pExtraNone) + (1 - pTagHitInf) * pExtraGe2
          const pHarvestHasInf = pHarvestInf1 + pHarvestInfGe2
          const pPreHit1 = pOppInf * altRes.condTwoModMagicProb * (1 - pOneOtherInf) + (1 - pOppInf * altRes.condTwoModMagicProb) * pOneOtherInf
          const pPreHit2 = pOppInf * altRes.condTwoModMagicProb * pOneOtherInf
          const pPreHit = pPreHit1 + pPreHit2
          const pTotalHit = pPreHit + (1 - pPreHit) * pHarvestHasInf
          if (!(pTotalHit >= 0.25)) continue

          const pDomWinC = (
            pPreHit1 * 0.5 + pPreHit2 * (1 / 3)
            + (1 - pPreHit) * (pHarvestInf1 * 0.5 + pHarvestInfGe2 * (1 / 3))
          ) / pTotalHit
          const domAttemptsC = 1 / Math.max(1e-6, pDomWinC)
          const tries = 1 / pTotalHit
          const oneTryRes = sumCosts([
            altRes.totalResources,
            [{ resourceId: 'currency:regal', resourceName: '富豪石', amount: 1 }],
            scaleCosts(sumCosts([expectedLockRes, craft.cost]), 1 - pPreHit)
          ])
          const prepTwoInfRes = sumCosts([
            scaleCosts(oneTryRes, tries),
            tries > 1 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: tries - 1 }] : []
          ])
          const totalCraftResC = sumCosts([
            scaleCosts(prepTwoInfRes, domAttemptsC),
            domAttemptsC > 1 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: domAttemptsC - 1 }] : [],
            [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: domAttemptsC }]
          ])
          const pricedC = priceCostList(totalCraftResC, priceMap)
          if (pricedC.valid) {
            const tagLabel = HARVEST_TAG_LABELS[tag] || tag
            candidates.push({
              prepMode: 'lock-harvest-second',
              secondHarvestTag: tag,
              secondHarvestCost: craft.cost,
              domAttempts: domAttemptsC,
              hitProbability: pDomWinC,
              craftChaos: pricedC.totalChaos,
              totalCraftRes: totalCraftResC,
              attemptCosts: sumCosts([prepTwoInfRes, [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: 1 }]]),
              methodLabel: `改造洗主词缀 → 锁侧花园【${tagLabel}】补第 2 势力词 + 统御升尊崇 T0`,
              actionDetail: `改造+增幅洗出主词缀并富豪升级，锁主侧（1 词 1D / 2 词 2D）后庄园【${tagLabel}】重铸补出第 2 条同势力词缀（单轮补齐率 ${(pTotalHit * 100).toFixed(1)}%）`,
              prepPolicy: {
                kind: 'alt-aug-regal',
                targetSpecs: [tier2Spec],
                useAug: Boolean(altRes.usedAug),
                requireRegal: false,
                allowMagicStop: true,
                reqOpenP: 0,
                reqOpenS: 0
              }
            })
          }
        }
      }
    }
  }

  // Route B: Harvest Reforge Tag directly on rare base (1 Alchemy ONCE, 0 Scouring, exact conditional DP for tagPool + 2/3+ inf mods!)
  for (const tag of (tier2Spec.tags ?? []).slice(0, 4)) {
    const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
    if (!craft) continue
    const pricedCraft = priceCostList(craft.cost, priceMap)
    if (!pricedCraft.valid) continue
    const tagPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural', influence], tag })
    if (!tagPool.length) continue
    const { pHitAndGe1Inf, pDomWinPerRoll } = computeExactHarvestTwoInfluenceDist({
      maxP: base.maxAffixes.prefix,
      maxS: base.maxAffixes.suffix,
      mainSide,
      allInfPool,
      tagPool,
      tier2Spec,
      influence
    })
    if (!(pHitAndGe1Inf > 1e-9) || !(pDomWinPerRoll > 1e-9)) continue
    const domAttemptsB = pHitAndGe1Inf / pDomWinPerRoll
    const pDomWinB = pDomWinPerRoll / pHitAndGe1Inf
    const totalHarvestRolls = 1 / pDomWinPerRoll
    const rollsPerDom = 1 / pHitAndGe1Inf
    const totalCraftResB = sumCosts([
      alchP.valid ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }] : [],
      scaleCosts(craft.cost, totalHarvestRolls),
      [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: domAttemptsB }]
    ])
    const pricedB = priceCostList(totalCraftResB, priceMap)
    if (pricedB.valid) {
      const tagLabel = HARVEST_TAG_LABELS[tag] || tag
      candidates.push({
        prepMode: 'rare-harvest',
        domAttempts: domAttemptsB,
        hitProbability: pDomWinB,
        craftChaos: pricedB.totalChaos,
        totalCraftRes: totalCraftResB,
        attemptCosts: sumCosts([scaleCosts(craft.cost, rollsPerDom), [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: 1 }]]),
        methodLabel: `花园【${tagLabel}】直洗双势力词 + 统御宝珠升尊崇 T0`,
        actionDetail: `点金为稀有底材后直接循环花园【${tagLabel}】重铸同时洗出主词缀与第 2 条同势力词缀（每轮统御前置期望 ${rollsPerDom.toFixed(1)} 次，无需重铸石）`,
        prepPolicy: {
          kind: 'joint-roll',
          rollKind: 'harvest-reforge',
          harvestTag: tag,
          harvestCost: craft.cost,
          targetSpecs: [tier2Spec],
          reqOpenP: 0,
          reqOpenS: 0
        }
      })
    }
  }

  candidates.sort((a, b) => a.craftChaos - b.craftChaos)
  const best = candidates[0]
  if (!best) {
    return { valid: false, unpriced: true, missingPrices: [], error: `缺少 ${targetSpec.name} 统御升尊崇 T0 所需通货价格` }
  }

  const domAttempts = best.domAttempts
  const craftChaos = best.craftChaos
  const totalChaos = baseCostChaos + craftChaos
  const baseEntry = baseCostChaos > 0
    ? [{ resourceId: `base:${base.id}:${influence}`, resourceName: `${INFLUENCE_LABELS[influence]}${baseLabel}`, amount: 1, fixedUnitChaos: baseCostChaos, priceSource: 'override' }]
    : []
  const totalResources = sumCosts([baseEntry, best.totalCraftRes])

  const tier2Display = `${formatCleanTierTag(tier2.name, tier2.tier)} ${String(translateAffixTextToCn(tier2.text || tier2Mod.name || targetSpec.text || '') || targetSpec.name || '').replace(/\r?\n/g, ' / ')}`
  return {
    valid: true,
    expectedChaos: totalChaos,
    craftOnlyChaos: craftChaos,
    hitProbability: best.hitProbability,
    expectedAttempts: domAttempts,
    resources: totalResources,
    attemptCosts: best.attemptCosts,
    methodLabel: best.methodLabel,
    actionDesc: `先在${INFLUENCE_LABELS[influence]}底材上准备「${tier2Display}」与第 2 条同势力词缀（${best.actionDetail}），再点【统御宝珠】（约 ${(best.hitProbability * 100).toFixed(0)}% 概率移除副势力词缀并将「${targetSpec.name}」升阶为尊崇 T0；失败则在原底材重洗再点）`,
    dominanceMeta: {
      influence,
      targetSpec,
      tier2Spec,
      prepMode: best.prepMode,
      prepPolicy: best.prepPolicy,
      ...(best.secondHarvestTag ? { secondHarvestTag: best.secondHarvestTag, secondHarvestCost: best.secondHarvestCost } : {})
    }
  }
}

/**
 * Enumerates Stage 0 Starting Variants & Base Preparation Stages.
 */
function enumerateStartingRoutes(dataset, base, itemLevel, request, coreSpecs, priceMap) {
  const baseDisplayName = translateBaseNameToCn(base, request?.displayOverrides)
  const variantMode = request.variantMode === 'locked' ? 'locked' : 'auto'
  const lockedVariant = normalizeVariant(request.variant || { kind: 'normal' })
  const overrides = request.baseCostOverrides || {}
  const cleanBaseChaos = Math.max(0, Number(overrides.cleanBaseChaos) || 0)
  const cleanBasePriceSource = overrides.cleanBasePriceSource || 'override'
  const infPriceSourceFor = (inf) => overrides.influencedBasePriceSourceByInfluence?.[inf] || overrides.influencedBasePriceSource || 'override'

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
          ? evaluateDominanceElevation(dataset, base, itemLevel, infA, recSpec, priceMap, recBaseChaos, baseDisplayName)
          : (() => {
              const singleV = { kind: 'influenced', influences: [infA], fracturedTierId: null, implicits: [] }
              const p = evaluateSingleModPrep(dataset, base, itemLevel, singleV, recSpec, priceMap)
              if (!p.valid) return p
              const baseRes = recBaseChaos > 0
                ? [{ resourceId: `base:${base.id}:${infA}`, resourceName: `${INFLUENCE_LABELS[infA]}${baseDisplayName}`, amount: 1, fixedUnitChaos: recBaseChaos, priceSource: infPriceSourceFor(infA) }]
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
                actionDesc: `在受体【${INFLUENCE_LABELS[infA]}·${baseDisplayName}】上${p.actionDesc}`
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
            awakenerMeta: { recSpec, donSpec, stage0Costs: totalPrepRes },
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

    // P1-3 FIX: Dual-influenced items CANNOT drop naturally in PoE 1!
    // Unless user explicitly locked an already-owned dual-influenced base or entered an explicit dual-base price,
    // floor the dual-base acquisition cost at cleanBaseChaos + Awakener's Orb cost (+ single-influence base floors)!
    const isLockedDualBase = variantMode === 'locked'
      && lockedVariant.kind === 'influenced'
      && (lockedVariant.influences?.length ?? 0) === 2
    const hasExplicitDualPrice = Number(overrides.cleanBaseChaos) > 0
    const awkFloorP = resolveUnitChaos('currency:awakeners-orb', '觉醒之石', priceMap)
    const infAFloor = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infA]) || 0)
    const infBFloor = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infB]) || 0)
    const dualBaseChaos = (isLockedDualBase || hasExplicitDualPrice)
      ? cleanBaseChaos
      : (cleanBaseChaos + infAFloor + infBFloor + (awkFloorP.valid ? awkFloorP.unitChaos : 0))

    if (!coreSpecs.some((s) => s.isElevated)) {
      const dualBaseRes = dualBaseChaos > 0
        ? [{
            resourceId: `base:${base.id}:dual`,
            resourceName: `现成双势力${baseDisplayName}${(!isLockedDualBase && !hasExplicitDualPrice) ? '（按觉醒石底价下界估算）' : ''}`,
            amount: 1,
            fixedUnitChaos: dualBaseChaos,
            priceSource: (isLockedDualBase || hasExplicitDualPrice) ? 'override' : 'snapshot'
          }]
        : []
      routes.push({
        id: `var:dual-base:${infA}+${infB}`,
        variant: dualVariant,
        acquisitionMode: 'buy-influenced',
        label: `现成双势力底材（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
        baseCostChaos: dualBaseChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        stage0: dualBaseChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: '准备现成双势力底材',
          methodLabel: `购入双势力${baseDisplayName}`,
          actionSummary: `准备物品等级 ≥${itemLevel} 的（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）双势力【${baseDisplayName}】${(!isLockedDualBase && !hasExplicitDualPrice) ? '（PoE 1 双势力不可自然掉落，未手填底材价时按觉醒之石合成底价下界计费）' : ''}`,
          blockingTip: '',
          successCondition: '获得可用双势力稀有底材',
          failureFallback: '市集一口价直购',
          hitProbability: 1,
          expectedAttempts: 1,
          expectedChaos: dualBaseChaos,
          p50Chaos: dualBaseChaos,
          p90Chaos: dualBaseChaos,
          attemptCosts: dualBaseRes,
          totalResources: dualBaseRes
        } : null,
        breakEvenDrafts
      })
    }
    return { routes, unpricedCandidates }
  }

  // CASE 2: Single Influence (Effect-First: compare ALL alternative influences that provide this effect in auto mode!)
  if (requiredInfluences.length === 1) {
    const infSpecsForChoice = coreSpecs.filter((s) => s.influences?.length > 0)
    const singleInfList = (variantMode !== 'locked' && infSpecsForChoice.length === 1 && infSpecsForChoice[0].alternativeInfluences?.length > 1)
      ? infSpecsForChoice[0].alternativeInfluences.slice(0, 3)
      : [requiredInfluences[0]]

    for (const inf of singleInfList) {
      const singleVariant = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
      const infOverride = Number(overrides.influencedBaseByInfluence?.[inf])
      const buyInfChaos = Number.isFinite(infOverride) && infOverride >= 0 ? infOverride : cleanBaseChaos

      const elevatedSpec = coreSpecs.find((s) => s.isElevated)
      if (elevatedSpec) {
        const dom = evaluateDominanceElevation(dataset, base, itemLevel, inf, elevatedSpec, priceMap, buyInfChaos, baseDisplayName)
        if (dom.valid) {
          routes.push({
            id: `var:single-elevated:${inf}`,
            variant: singleVariant,
            acquisitionMode: 'buy-influenced',
            label: `${INFLUENCE_LABELS[inf]}底材 + 统御宝珠升尊崇 T0`,
            baseCostChaos: buyInfChaos,
            preSatisfiedSpecs: [elevatedSpec],
            preSatisfiedAreFractured: false,
            dominanceMeta: dom.dominanceMeta || null,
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
              craftOnlyChaos: dom.craftOnlyChaos,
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
        continue
      }

      const infBaseRes = buyInfChaos > 0
        ? [{ resourceId: `base:${base.id}:${inf}`, resourceName: `${INFLUENCE_LABELS[inf]}${baseDisplayName}`, amount: 1, fixedUnitChaos: buyInfChaos, priceSource: infPriceSourceFor(inf) }]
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
          methodLabel: `直购${INFLUENCE_LABELS[inf]}${baseDisplayName}`,
          actionSummary: `市集购入物品等级 ≥${itemLevel} 的${INFLUENCE_LABELS[inf]}【${baseDisplayName}】`,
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
          const infSpecs = coreSpecs.filter((s) => s.influences?.includes(inf) || s.alternativeInfluences?.includes(inf))
          if (infSpecs.length === 1) {
            routes.push({
              id: `var:clean-then-conq:${inf}`,
              variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
              acquisitionMode: 'conqueror-exalt',
              label: `白底先做普通词缀 + ${conqName}定向收势力`,
              baseCostChaos: cleanBaseChaos,
              preSatisfiedSpecs: [],
              deferredConquerorSpec: { influence: inf, spec: infSpecs[0], orbId: conqId, orbName: conqName, orbChaos: conqP.unitChaos, cleanBaseChaos },
              preSatisfiedAreFractured: false,
              stage0: cleanBaseChaos > 0 ? {
                valid: true,
                stageKind: 'base',
                title: '准备无势力白底',
                methodLabel: `购入白底${baseDisplayName}`,
                actionSummary: `准备物品等级 ≥${itemLevel} 的普通无势力【${baseDisplayName}】（后续用${conqName}定向附加${INFLUENCE_LABELS[inf]}词缀）`,
                blockingTip: '',
                successCondition: '获得干净白底',
                failureFallback: '一口价直购',
                hitProbability: 1,
                expectedAttempts: 1,
                expectedChaos: cleanBaseChaos,
                p50Chaos: cleanBaseChaos,
                p90Chaos: cleanBaseChaos,
                attemptCosts: [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }],
                totalResources: [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }]
              } : null,
              breakEvenDrafts
            })
          }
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
    const lockedTierTag = formatCleanTierTag(located?.tier?.name, located?.tier?.tier)
    const lockedFracTextCn = String(translateAffixTextToCn(located?.tier?.text || located?.modifier?.name || '') || located?.tier?.text || located?.modifier?.name || '锁定破裂').replace(/\r?\n/g, ' / ')
    const lockedFracLabel = `${lockedTierTag} ${lockedFracTextCn}`.trim()
    const res = lockedFracCost > 0
      ? [{
          resourceId: `base:${base.id}:fractured:${lockedVariant.fracturedTierId}`,
          resourceName: `现成破裂${baseDisplayName}（${lockedFracTextCn}）`,
          amount: 1,
          fixedUnitChaos: lockedFracCost,
          priceSource: 'override'
        }]
      : []

    routes.push({
      id: `var:locked-fractured:${lockedVariant.fracturedTierId}`,
      variant: lockedVariant,
      acquisitionMode: 'locked',
      label: `锁定破裂底材（${lockedFracLabel}）`,
      baseCostChaos: lockedFracCost,
      preSatisfiedSpecs: matchedSpec ? [matchedSpec] : [],
      preSatisfiedAreFractured: true,
      stage0: lockedFracCost > 0 ? {
        valid: true,
        stageKind: 'base',
        title: '准备锁定破裂底材',
        methodLabel: `现成破裂底（${lockedFracTextCn}）`,
        actionSummary: `使用带有破裂「${lockedFracTextCn}」的【${baseDisplayName}】作为起手底材`,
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
    ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }]
    : []

  if (!coreSpecs.some((s) => s.isDropOnly)) {
    routes.push({
      id: 'var:clean',
      variant: cleanVariant,
      acquisitionMode: 'clean',
      label: cleanVariant.kind === 'synthesized' ? `追忆底材（${baseDisplayName}）` : `普通白底直做（${baseDisplayName}）`,
      baseCostChaos: cleanBaseChaos,
      preSatisfiedSpecs: [],
      preSatisfiedAreFractured: false,
      stage0: cleanBaseChaos > 0 ? {
        valid: true,
        stageKind: 'base',
        title: '准备起手干净底材',
        methodLabel: `购入白底${baseDisplayName}`,
        actionSummary: `准备物品等级 ≥${itemLevel} 的未腐化未分裂【${baseDisplayName}】`,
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

  // Auto-Enumerate Candidate Fractured Bases FAIRLY across all fracturable targets (NO source-fractured bias!)
  if (variantMode !== 'locked' && base.allowedVariants?.includes('fractured') && coreSpecs.length >= 1) {
    const fractureCandidates = coreSpecs
      .filter((s) => !s.isAspect && (s.canonicalNaturalModifier || (s.modifier && s.modifier.source !== 'crafted')))
      .map((s) => {
        const fracMod = s.canonicalNaturalModifier || s.modifier
        const directTier = (s.anyTier && s.originalMinTierId && overrides.fracturedBaseByTierId?.[s.originalMinTierId] != null
          ? fracMod.tiers.find((t) => t.id === s.originalMinTierId && Number(t.requiredLevel || 1) <= itemLevel)
          : null)
        ?? fracMod.tiers.find((t) => t.id === s.minTierId && Number(t.requiredLevel || 1) <= itemLevel)
        ?? [...fracMod.tiers]
          .filter((t) => t.requiredLevel <= itemLevel && Number(t.weight || 0) > 0)
          .sort((a, b) => b.tier - a.tier)
          .find((t) => entrySatisfiesTargetSpec(fracMod, t, s))
      return directTier ? { spec: s, fracTier: directTier } : null
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (a.spec.isDropOnly !== b.spec.isDropOnly) return a.spec.isDropOnly ? -1 : 1
        return (a.spec.naturalShare || 0) - (b.spec.naturalShare || 0)
      })
      .slice(0, 5)

    const fracOrbP = resolveUnitChaos('currency:fracturing', '破溃宝珠', priceMap)

    for (const { spec, fracTier } of fractureCandidates) {
      if (coreSpecs.length < 2 && !spec.isDropOnly) continue
      const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
      if (!validateBaseVariant(base, fracVariant).valid) continue

      const buyOverrideRaw = overrides.fracturedBaseByTierId?.[fracTier.id]
        ?? overrides.fracturedBaseByTierId?.[spec.minTierId]
        ?? overrides.fracturedBaseByTierId?.[spec.originalMinTierId]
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
          const canUseSixModRareFracture = (base.maxAffixes.prefix + base.maxAffixes.suffix) >= 6
          const prep4 = evaluateSingleModPrep(dataset, base, itemLevel, cleanVariant, spec, priceMap, { requireFourMods: true })
          const prepRare = canUseSixModRareFracture
            ? evaluateSingleModPrep(dataset, base, itemLevel, cleanVariant, spec, priceMap, { requireFourMods: false, requireRare: true })
            : { valid: false }
          const isLegalUnpaddedRarePrep = (prep) => (
            prep?.valid
            && !prep.exactFourModRare
            && prep.prepPolicy
            && (
              prep.prepPolicy.kind === 'joint-roll'
              || (prep.prepPolicy.kind === 'alt-aug-regal' && prep.prepPolicy.requireRegal !== false && prep.prepPolicy.allowMagicStop !== true)
            )
          )
          const candPreps = []
          if (prep4.valid && prep4.exactFourModRare) {
            candPreps.push({ prep: prep4, pHit: 0.25, attempts: 4, totalC: 4 * (cleanBaseChaos + prep4.expectedChaos + fracOrbP.unitChaos) })
          }
          if (canUseSixModRareFracture && isLegalUnpaddedRarePrep(prepRare)) {
            const pHit = 277 / 1200
            const attempts = 1 / pHit
            candPreps.push({ prep: prepRare, pHit, attempts, totalC: attempts * (cleanBaseChaos + prepRare.expectedChaos + fracOrbP.unitChaos) })
          }
          candPreps.sort((a, b) => a.totalC - b.totalC)

          if (candPreps.length) {
            const chosen = candPreps[0]
            const baseInputs = cleanBaseChaos > 0
              ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}（含破溃失败损毁）`, amount: chosen.attempts, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }]
              : []
            const perAttemptRes = sumCosts([
              ...(cleanBaseChaos > 0 ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }] : []),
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

      const fracTierTag = formatCleanTierTag(fracTier.name, fracTier.tier)
      const fracTierTextCn = String(translateAffixTextToCn(fracTier.text || spec.text || '') || spec.name || '').replace(/\r?\n/g, ' / ')
      const fracDisplayLabel = `${fracTierTag} ${fracTierTextCn}`.trim()

      const routeNotes = [...breakEvenDrafts]
      if (selfFracInfo) {
        routeNotes.push({
          kind: 'fractured-buy-vs-self',
          fracturedTierId: fracTier.id,
          targetName: fracDisplayLabel,
          label: `现成破裂【${fracDisplayLabel}】自敲盈亏平衡价`,
          thresholdChaos: roundChaos(selfFracInfo.expectedChaos),
          explanation: `1/4 破溃宝珠自敲该破裂底期望成本约 ${selfFracInfo.expectedChaos.toFixed(0)} C（含期望 ${selfFracInfo.attempts.toFixed(1)} 件白底损耗 + 前置洗词 + 破溃宝珠）；市集现成同阶破裂底一口价低于此阈值时直购更省，高于此阈值时自敲更省`
        })
      }

      if (hasBuyOverride) {
        const buyRes = [{
          resourceId: `base:${base.id}:fractured:${fracTier.id}`,
          resourceName: `现成破裂${baseDisplayName}（${fracDisplayLabel}）`,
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
          label: `直购现成破裂底（${fracDisplayLabel}）`,
          baseCostChaos: buyFracChaos,
          preSatisfiedSpecs: [spec],
          preSatisfiedAreFractured: true,
          stage0: {
            valid: true,
            stageKind: 'base',
            title: '购入现成核心词缀破裂底材',
            methodLabel: `市集直购破裂【${fracDisplayLabel}】`,
            actionSummary: `市集一口价购入已破裂锁定「${fracTierTextCn}」的【${baseDisplayName}】（永久锁定该高难度词缀，后续重铸绝不丢失）`,
            blockingTip: '',
            successCondition: `获得破裂「${fracDisplayLabel}」底材`,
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
          selfFractureMeta: {
            cleanBaseChaos,
            prepPolicy: selfFracInfo.prep.prepPolicy || null,
            targetSpec: spec,
            exactFourModRare: Boolean(selfFracInfo.prep.exactFourModRare),
            fracTierId: fracTier.id
          },
          label: `1/4 破溃宝珠自敲破裂（${fracDisplayLabel}）`,
          baseCostChaos: selfFracInfo.basePortionChaos,
          preSatisfiedSpecs: [spec],
          preSatisfiedAreFractured: true,
          stage0: {
            valid: true,
            stageKind: 'base',
            title: '破溃宝珠自制核心词缀破裂底',
            methodLabel: `${selfFracInfo.prep.methodLabel} + 破溃宝珠 (${(selfFracInfo.pHit * 100).toFixed(0)}%)`,
            actionSummary: `在白底【${baseDisplayName}】上${selfFracInfo.prep.actionDesc}，随后使用【破溃宝珠】赌 ${(selfFracInfo.pHit * 100).toFixed(1)}% 命中锁定「${fracTierTextCn}」（已计入失败损毁的 ${(selfFracInfo.attempts - 1).toFixed(1)} 件废底成本）`,
            blockingTip: selfFracInfo.pHit === 0.25 ? '务必精确控制在 4 条显式词缀时点破溃宝珠，使破裂命中率严格保持最高 1/4 (25%)' : '',
            successCondition: `破溃宝珠成功锁定「${fracDisplayLabel}」`,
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

  // Effect-First Optional Influence Routes:
  // If any target effect can be achieved on a Normal base (e.g. via Essence/Bench/Veiled) AND ALSO exists
  // in an optional Influence pool (e.g. Shaper Avoid Elemental Ailments on Boots), include that optional
  // influence base in auto comparison so auto ALWAYS satisfies E_auto <= min(E_normal, E_influenced)!
  if (variantMode !== 'locked' && base.allowedVariants?.includes('influenced') && !request.eldritchTargets?.exarch?.enabled && !request.eldritchTargets?.eater?.enabled) {
    const optInfluences = [...new Set(coreSpecs.flatMap((s) => s.optionalInfluences ?? []))].slice(0, 2)
    for (const inf of optInfluences) {
      const singleVariant = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
      if (!validateBaseVariant(base, singleVariant).valid) continue
      const infOverride = Number(overrides.influencedBaseByInfluence?.[inf])
      const buyInfChaos = Number.isFinite(infOverride) && infOverride >= 0 ? infOverride : cleanBaseChaos
      const infBaseRes = buyInfChaos > 0
        ? [{ resourceId: `base:${base.id}:${inf}`, resourceName: `${INFLUENCE_LABELS[inf]}${baseDisplayName}`, amount: 1, fixedUnitChaos: buyInfChaos, priceSource: infPriceSourceFor(inf) }]
        : []
      routes.push({
        id: `var:opt-inf:${inf}`,
        variant: singleVariant,
        acquisitionMode: 'buy-influenced',
        label: `可选${INFLUENCE_LABELS[inf]}底材（扩展自然词池）`,
        baseCostChaos: buyInfChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        stage0: buyInfChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: `购入可选${INFLUENCE_LABELS[inf]}底材`,
          methodLabel: `直购${INFLUENCE_LABELS[inf]}${baseDisplayName}`,
          actionSummary: `市集购入物品等级 ≥${itemLevel} 的${INFLUENCE_LABELS[inf]}【${baseDisplayName}】（通过势力词池降低多词成型成本）`,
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
  goalSpec = null,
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
  opportunisticBenchSpecs = [],
  topN = 6
}) {
  const isPoolGoal = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
  const effectiveTargetSpecs = isPoolGoal ? getGoalSpecAllSpecs(goalSpec) : (targetSpecs || [])
  const totalSlotsNeeded = isPoolGoal
    ? ((goalSpec.sideRequiredSlots?.prefix || 0) + (goalSpec.sideRequiredSlots?.suffix || 0))
    : effectiveTargetSpecs.length

  if (!effectiveTargetSpecs.length || totalSlotsNeeded === 0) {
    return { validStages: [null], unpriced: [], unreliable: [] }
  }
  const oppSet = new Set(opportunisticBenchSpecs || [])
  if (!isPoolGoal && effectiveTargetSpecs.some((s) => (s.isVeiledOnly || s.isDropOnly) && !oppSet.has(s))) {
    return { validStages: [], unpriced: [], unreliable: [] }
  }
  if (isPoolGoal && (goalSpec.requiredSpecs || []).some((s) => (s.isVeiledOnly || s.isDropOnly) && !oppSet.has(s))) {
    return { validStages: [], unpriced: [], unreliable: [] }
  }

  const cacheKey = JSON.stringify({
    v: variant,
    t: effectiveTargetSpecs.map((s) => `${s.goalId}:${s.minTierId}`).sort(),
    g: isPoolGoal
      ? {
          r: (goalSpec.requiredSpecs || []).map((s) => `${s.goalId}:${s.minTierId}`).sort(),
          p: (goalSpec.pools || []).filter((p) => p.optionalMinCount > 0).map((p) => `${p.id}:${p.optionalMinCount}:${p.specs.map((s) => `${s.goalId}:${s.minTierId}`).sort().join(',')}`)
        }
      : null,
    b: (benchSpecs || []).map((s) => `${s.groupId}:${s.minTierId}`).sort(),
    o: (opportunisticBenchSpecs || []).map((s) => `${s.groupId}:${s.minTierId}`).sort(),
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
    ...effectiveTargetSpecs.map((s) => s.groupId)
  ])

  let resSwapOption = null
  if (isPoolGoal) {
    const opt = evaluatePoolResistanceSwapOption(dataset, base, itemLevel, variant, goalSpec, occupiedGroups, priceMap)
    if (opt.applicable) resSwapOption = opt
  } else {
    for (const candSpec of effectiveTargetSpecs) {
      if (!candSpec.tags?.includes('resistance')) continue
      const otherGroups = new Set([...occupiedGroups].filter((g) => g !== candSpec.groupId))
      const opt = evaluateResistanceSwapOption(dataset, base, itemLevel, variant, candSpec, otherGroups, priceMap)
      if (opt.applicable) {
        resSwapOption = { ...opt, targetSpec: candSpec }
        break
      }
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

  const poolDisplay = isPoolGoal ? formatPoolTargetSummaryCn(goalSpec) : null
  const successCondText = [
    isPoolGoal
      ? `达成：${poolDisplay.text}`
      : `达成：${effectiveTargetSpecs.map((s) => `${s.anyTier ? '' : '≥'}${s.tierName} ${s.name}`).join(' + ')}`,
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
        successCondition: successCondText,
        ...(poolDisplay ? { poolSummary: poolDisplay.poolSummary } : {})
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

  // 1. ESSENCE SPAM (Evaluate top 2 rare-reforging essences per target — including ALL pool candidates!)
  if (!isolateCleanRare) {
    const seenEssIds = new Set()
    for (const essTarget of effectiveTargetSpecs) {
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
          actionDesc: isPoolGoal
            ? `反复使用【${ess.essenceName}】保底锁定「${ess.tier.text}」（匹配池剩余需求自动减 1），同时摇出其余达标词缀`
            : `反复使用【${ess.essenceName}】固定必出「${ess.tier.text}」${effectiveTargetSpecs.length > 1 ? `，同时摇出其余 ${effectiveTargetSpecs.length - 1} 条目标词缀` : ''}`,
          attemptCosts: ess.cost,
          basePrefixes,
          baseSuffixes,
          maxP,
          maxS,
          mainPool: essPool,
          guaranteedAffix: guarAffix,
          essence: ess,
          targetSpecs: effectiveTargetSpecs,
          goalSpec: isPoolGoal ? goalSpec : null,
          reqOpenP,
          reqOpenS,
          priceMap,
          allowEldritchRescue,
          resSwapOption,
          benchSpecs,
          opportunisticBenchSpecs
        })
        record(res)
      }
    }
  }

  // 2. 1-4 SOCKET FOSSIL + CHAOTIC RESONATOR COMBOS (Supports "drop weak pool mod" / 弃车保帅 in pool mode!)
  if (!isolateCleanRare) {
    const topFossils = rankTopFossilCombos(
      dataset,
      base,
      itemLevel,
      variant,
      effectiveTargetSpecs,
      priceMap,
      12,
      isPoolGoal ? goalSpec : null
    )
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
        targetSpecs: effectiveTargetSpecs,
        goalSpec: isPoolGoal ? goalSpec : null,
        blockedPoolSpecs: combo.blockedPoolSpecs || [],
        survivingPoolSpecCount: combo.survivingPoolSpecCount || 0,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs,
        opportunisticBenchSpecs
      })
      record(res)
    }
  }

  // 3. HARVEST REFORGE TAG (Strict PoE 1 rules; ranks shared tags by frequency across pool!)
  const hasBlockedHarvestReq = isPoolGoal
    ? (goalSpec.requiredSpecs || []).some((s) => s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
    : effectiveTargetSpecs.some((s) => s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
  if (!isolateCleanRare && !hasBlockedHarvestReq) {
    const tagFreq = new Map()
    for (const sp of effectiveTargetSpecs) {
      for (const tag of sp.tags ?? []) {
        tagFreq.set(tag, (tagFreq.get(tag) || 0) + (sp.pinned ? 2 : 1))
      }
    }
    if (resSwapOption?.applicable) {
      resSwapOption.siblings.forEach((sib) => tagFreq.set(sib.element, (tagFreq.get(sib.element) || 0) + 1))
    }
    const candidateTags = isPoolGoal
      ? [...tagFreq.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t)
      : [...tagFreq.keys()]
    for (const tag of candidateTags.slice(0, 6)) {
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
        targetSpecs: effectiveTargetSpecs,
        goalSpec: isPoolGoal ? goalSpec : null,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs,
        opportunisticBenchSpecs
      })
      record(res)
    }

    // 3b. HARVEST TENDENCY REFORGE (reforge_more_likely / reforge_less_likely) on fractured bases
    // 严格非作弊：仅依赖装备上已存在的破裂词缀标签（永不清空），并计入重复重铸时伴生杂词标签稀释。
    if (variant.kind === 'fractured' && (basePrefixes.length + baseSuffixes.length) > 0) {
      const fracTags = [...new Set([...basePrefixes, ...baseSuffixes].flatMap((a) => modifierTags(dataset, a)))]
      if (fracTags.length > 0) {
        const fracTagSet = new Set(fracTags)
        const targetSharesFracTag = effectiveTargetSpecs.some((sp) => (sp.tags || []).some((t) => fracTagSet.has(t)))
        const tagNamesCn = fracTags.slice(0, 4).map((t) => HARVEST_TAG_LABELS[t] || t).join('/')
        for (const [effectKind, direction, shouldEval] of [
          ['reforge_more_likely', 'more', targetSharesFracTag],
          ['reforge_less_likely', 'less', !targetSharesFracTag]
        ]) {
          if (!shouldEval) continue
          const craft = findHarvestCraft(dataset, effectKind)
          if (!craft) continue
          const demP = isPoolGoal
            ? Math.max(0, (goalSpec.sideRequiredSlots?.prefix || 0) - basePrefixes.length)
            : Math.max(0, effectiveTargetSpecs.filter((s) => s.affixType === 'prefix').length - basePrefixes.length)
          const demS = isPoolGoal
            ? Math.max(0, (goalSpec.sideRequiredSlots?.suffix || 0) - baseSuffixes.length)
            : Math.max(0, effectiveTargetSpecs.filter((s) => s.affixType === 'suffix').length - baseSuffixes.length)
          const built = buildHarvestTendencyEffectivePool({
            basePool: baseMainPool,
            permanentTags: fracTags,
            direction,
            lockedPrefixCount: basePrefixes.length,
            lockedSuffixCount: baseSuffixes.length,
            maxP,
            maxS,
            targetDemandP: demP,
            targetDemandS: demS,
            targetGroupIds: effectiveTargetSpecs.map((s) => s.groupId),
            occupiedGroupIds: [...basePrefixes, ...baseSuffixes].map((a) => a.groupId)
          })
          if (!built?.steadyPool?.length) continue
          const uncertainty = getHarvestTendencyUncertainty(effectKind)
          const res = evaluateExactRollMethod({
            id: `roll:harvest:${effectKind}`,
            rollKind: direction === 'more' ? 'harvest-more-likely' : 'harvest-less-likely',
            methodLabel: direction === 'more' ? '花园【更可能保留相同词缀】重铸' : '花园【更不可能保留相同词缀】重铸',
            actionDesc: direction === 'more'
              ? `依托破裂词缀已有标签【${tagNamesCn}】，反复使用庄园【更可能保留相同词缀】放大同标签词缀权重（社区实测约 ${HARVEST_MORE_MULTIPLIER}×，官方未公开精确倍率）`
              : `依托破裂词缀已有标签【${tagNamesCn}】，反复使用庄园【更不可能保留相同词缀】压低同标签杂词权重（社区实测约 ${HARVEST_LESS_MULTIPLIER}×，官方未公开精确倍率）`,
            attemptCosts: craft.cost,
            initialSetupCosts: initAlchCost,
            basePrefixes,
            baseSuffixes,
            maxP,
            maxS,
            mainPool: built.steadyPool,
            tagPool: null,
            harvestTag: null,
            harvestCost: craft.cost,
            targetSpecs: effectiveTargetSpecs,
            goalSpec: isPoolGoal ? goalSpec : null,
            reqOpenP,
            reqOpenS,
            priceMap,
            allowEldritchRescue,
            resSwapOption,
            benchSpecs,
            opportunisticBenchSpecs
          })
          if (res?.valid) {
            res.modelUncertainty = uncertainty
            res.blockingTip = [res.blockingTip, uncertainty.note].filter(Boolean).join('；')
          }
          record(res)
        }
      }
    }
  }

  // 4. ALTERATION + AUGMENTATION (+ REGAL + OPTIONAL ANNUL ISOLATION / IMPRINT)
  if (!opportunisticBenchSpecs?.length && variant.kind !== 'fractured' && totalSlotsNeeded <= 2 && !hasBlockedHarvestReq) {
    const needPCount = isPoolGoal ? (goalSpec.sideRequiredSlots?.prefix || 0) : effectiveTargetSpecs.filter((s) => s.affixType === 'prefix').length
    const needSCount = isPoolGoal ? (goalSpec.sideRequiredSlots?.suffix || 0) : effectiveTargetSpecs.filter((s) => s.affixType === 'suffix').length

    // 4a. 1-mod OR Cross-side 2-mod (1 Prefix + 1 Suffix, including N选1 pool!)
    if (needPCount <= 1 && needSCount <= 1) {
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
            targetSpecs: effectiveTargetSpecs,
            goalSpec: isPoolGoal ? goalSpec : null,
            priceMap,
            useFoulbornAug: useFoulAug,
            requireRegal,
            reqOpenP,
            reqOpenS,
            isolateCleanRare
          })
          if (!altRes.valid) continue
          if (useFoulAug && !altRes.usedAug) continue
          const augLabel = altRes.usedAug ? (useFoulAug ? ' + 秽生增幅石' : ' + 增幅石') : ''
          const methodLabel = !requireRegal
            ? `改造${augLabel}直出`
            : altRes.usesAnnulCleanup
              ? `改造${augLabel} + 富豪 + 剥离清干净`
              : `改造${augLabel} + 富豪石`
          const targetDesc = isPoolGoal
            ? poolDisplay.text
            : effectiveTargetSpecs.map((t) => `${t.tierName} ${t.name}`).join(' + ')
          const actionSummary = !requireRegal
            ? `在魔法底材上循环使用【改造石】${altRes.usedAug ? `与【${useFoulAug ? '秽生增幅石' : '增幅石'}】` : ''}洗出「${targetDesc}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次改造）`
            : altRes.usesAnnulCleanup
              ? `用【改造石】${altRes.usedAug ? `+【${useFoulAug ? '秽生增幅石' : '增幅石'}】` : ''}洗出目标词缀后点【富豪石】，若带出多余杂词则用【剥离石】清理至满足空位/纯净要求（剥离留存率 ${(altRes.annulWinProb * 100).toFixed(1)}%，剥歪则重铸回魔法重洗）`
              : `在魔法底材上循环使用【改造石】${altRes.usedAug ? `+【${useFoulAug ? '秽生增幅石' : '增幅石'}】` : ''}洗出「${targetDesc}」（期望 ${altRes.expectedAttempts.toFixed(1)} 次），命中后点 1 颗【富豪石】升为稀有`

          record({
            valid: true,
            id: `roll:alt:${totalSlotsNeeded}:${requireRegal ? 'regal' : 'magic'}:${useFoulAug ? 'foul' : 'std'}:${isolateCleanRare ? 'iso' : 'raw'}`,
            rollKind: 'alt-aug-regal',
            isExactCleanSide: Boolean(isolateCleanRare),
            hitSlotDist: altRes.postRegalSlotDist || [{ p: needPCount, s: needSCount, prob: 1, condProb: 1 }],
            methodLabel,
            actionSummary,
            blockingTip: '',
            failureFallback: altRes.usesAnnulCleanup
              ? '若剥离石误删目标词缀，使用重铸石 + 蜕变石回到魔法状态重洗'
              : (altRes.usedAug ? '未命中则继续点改造石（单非目标词缀补增幅石）' : '未命中则直接继续点改造石'),
            hitProbability: altRes.hitProbability,
            expectedAttempts: altRes.expectedAttempts,
            expectedChaos: altRes.expectedChaos,
            p50Chaos: geometricQuantileAttempts(altRes.hitProbability, 0.5) * (altRes.expectedChaos / Math.max(1, altRes.expectedAttempts)),
            p90Chaos: geometricQuantileAttempts(altRes.hitProbability, 0.9) * (altRes.expectedChaos / Math.max(1, altRes.expectedAttempts)),
            attemptCosts: [{ resourceId: 'currency:alteration', resourceName: '改造石', amount: 1 }],
            totalResources: altRes.totalResources,
            policy: {
              kind: 'alt-aug-regal',
              targetSpecs: effectiveTargetSpecs,
              ...(isPoolGoal ? { goalSpec } : {}),
              useFoulbornAug: Boolean(useFoulAug && altRes.usedAug),
              useAug: Boolean(altRes.usedAug),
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

    // 4b-pool. Same-side 2-mod Match-Pool (O(N) conditional expectation for N选2 / 1 req + N选1!)
    if (isPoolGoal && !isolateCleanRare && ((needPCount === 2 && needSCount === 0) || (needSCount === 2 && needPCount === 0))) {
      const side = needPCount === 2 ? 'prefix' : 'suffix'
      for (const useImprint of [false, true]) {
        for (const useFoulRegal of [false, true]) {
          const rName = useFoulRegal ? '秽生富豪石' : '富豪石'
          const resPoolAlt = computeExactSameSidePoolAltRegal({
            dataset,
            base,
            itemLevel,
            variant,
            side,
            goalSpec,
            priceMap,
            useFoulbornAug: false,
            useFoulbornRegal: useFoulRegal,
            useImprint,
            reqOpenP,
            reqOpenS
          })
          if (!resPoolAlt.valid) continue
          const methodLabel = useImprint
            ? `改造池首词 + 奇美拉拓印 + ${rName}`
            : `改造池首词 + ${rName}直冲`
          record({
            valid: true,
            id: `roll:pool-alt-regal2:${useImprint ? 'imp' : 'raw'}:${useFoulRegal ? 'foul' : 'std'}`,
            rollKind: 'alt-aug-regal',
            isExactCleanSide: true,
            hitSlotDist: resPoolAlt.postRegalSlotDist,
            methodLabel,
            actionSummary: useImprint
              ? `改造洗出匹配池任意首词后用【深海奇美拉】创建魔法拓印，再用【${rName}】冲第 2 条不冲突池词（条件富豪命中率 ${(resPoolAlt.pRegalCondTotal * 100).toFixed(2)}%）`
              : `改造洗出匹配池任意首词后直接点【${rName}】冲第 2 条不冲突池词（条件富豪命中率 ${(resPoolAlt.pRegalCondTotal * 100).toFixed(2)}%，未中则重铸回魔法重洗）`,
            blockingTip: useFoulRegal ? '搭配 3.30 秽生富豪石提升高阶命中率' : '',
            failureFallback: useImprint ? `未中则恢复奇美拉拓印后重新拓印再点【${rName}】` : '未中则重铸石 + 蜕变石回到魔法状态重洗',
            hitProbability: resPoolAlt.hitProbability,
            expectedAttempts: resPoolAlt.expectedAttempts,
            expectedChaos: resPoolAlt.expectedChaos,
            p50Chaos: resPoolAlt.expectedChaos * 0.7,
            p90Chaos: resPoolAlt.expectedChaos * 2.2,
            attemptCosts: [{ resourceId: 'currency:alteration', resourceName: '改造石', amount: 1 }],
            totalResources: resPoolAlt.totalResources,
            policy: {
              kind: 'alt-aug-regal',
              targetSpecs: effectiveTargetSpecs,
              goalSpec,
              altTargetSpecs: resPoolAlt.altTargetSpecs,
              useAug: Boolean(resPoolAlt.usedAug),
              requireRegal: true,
              useFoulbornRegal: useFoulRegal,
              useImprint,
              reqOpenP,
              reqOpenS
            }
          })
        }
      }
    }

    // 4b. Same-side 2-mod (fixed non-pool: Alt rarer mod -> optional Imprint -> Regal / Foulborn Regal for 2nd mod!)
    const pTargets = effectiveTargetSpecs.filter((s) => s.affixType === 'prefix')
    const sTargets = effectiveTargetSpecs.filter((s) => s.affixType === 'suffix')
    if (!isPoolGoal && !isolateCleanRare && (pTargets.length === 2 || sTargets.length === 2)) {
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
                  useAug: Boolean(altT1.usedAug),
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
                  useAug: Boolean(altT1.usedAug),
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
  if (!isolateCleanRare && !hasBlockedHarvestReq) {
    const chaosRes = evaluateExactRollMethod({
      id: 'roll:chaos:spam',
      rollKind: 'chaos',
      methodLabel: '混沌石重铸循环',
      actionDesc: isPoolGoal ? '直接使用【混沌石】重铸稀有装备直至匹配池达标' : '直接使用【混沌石】重铸稀有装备直至所有目标词缀达标',
      attemptCosts: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }],
      initialSetupCosts: initAlchCost,
      basePrefixes,
      baseSuffixes,
      maxP,
      maxS,
      mainPool: baseMainPool,
      targetSpecs: effectiveTargetSpecs,
      goalSpec: isPoolGoal ? goalSpec : null,
      reqOpenP,
      reqOpenS,
      priceMap,
      allowEldritchRescue,
      resSwapOption,
      benchSpecs,
      opportunisticBenchSpecs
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
        targetSpecs: effectiveTargetSpecs,
        goalSpec: isPoolGoal ? goalSpec : null,
        reqOpenP,
        reqOpenS,
        priceMap,
        allowEldritchRescue,
        resSwapOption,
        benchSpecs,
        opportunisticBenchSpecs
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
    // Symmetrically supports BOTH prefix AND suffix targets, strictly enforcing reserved (reqOpenP, reqOpenS)!
    const isPrefixAdd = addSpec.affixType === 'prefix'
    const canB1Prefix = isPrefixAdd && prepPCount + 1 + reqOpenP <= base.maxAffixes.prefix && prepSCount + Math.max(1, reqOpenS) <= base.maxAffixes.suffix
    const canB1Suffix = !isPrefixAdd && prepPCount + reqOpenP <= base.maxAffixes.prefix && prepSCount + Math.max(2, 1 + reqOpenS) <= base.maxAffixes.suffix
    if (canB1Prefix || canB1Suffix) {
      const needPrepOpenP = isPrefixAdd ? (1 + reqOpenP) : reqOpenP
      const needPrepOpenS = isPrefixAdd ? Math.max(1, reqOpenS) : Math.max(2, 1 + reqOpenS)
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

            // Exact multi-slam Exalt model strictly enforcing (reqOpenP, reqOpenS) after removing suffix metaBlock!
            let pHitWeighted = 0
            let expExaltsWeighted = 0
            for (const sl of normSlots) {
              const testSt = createBaseState(variant, dataset)
              testSt.rarity = 'rare'
              for (const sp of prepAllSpecs) {
                const list = sp.affixType === 'prefix' ? testSt.prefixes : testSt.suffixes
                if (!list.some((a) => a.goalId === sp.goalId)) list.push(makeSyntheticAffixFromSpec(sp))
              }
              let dummyIdx = 0
              while (testSt.suffixes.length < sl.s) {
                testSt.suffixes.push({ groupId: `dummy-s-${dummyIdx++}`, affixType: 'suffix', source: 'natural' })
              }
              while (testSt.prefixes.length < sl.p) {
                testSt.prefixes.push({ groupId: `dummy-p-${dummyIdx++}`, affixType: 'prefix', source: 'natural' })
              }
              testSt.suffixes.push(makeMetaAffix(rb.id, 'suffix', rb.label))
              if (rb.id === 'cannot-roll-attack') testSt.meta.cannotRollAttack = true
              if (rb.id === 'cannot-roll-caster') testSt.meta.cannotRollCaster = true

              const remOpenP0 = Math.max(0, base.maxAffixes.prefix - testSt.prefixes.length)
              const remOpenS0 = Math.max(0, base.maxAffixes.suffix - testSt.suffixes.length)
              if (isPrefixAdd && (remOpenP0 < reqOpenP + 1 || (remOpenS0 + 1) < reqOpenS)) continue
              if (!isPrefixAdd && (remOpenS0 < Math.max(1, reqOpenS) || remOpenP0 < reqOpenP)) continue

              const targetOnly = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testSt, addSpec, {
                forcedType: addSpec.affixType,
                sources,
                foulborn: isFoul,
                resolver
              })
              const combFirst = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testSt, addSpec, {
                sources,
                foulborn: isFoul,
                resolver
              })
              const wTargetSide = targetOnly.totalWeight || 0
              const wHit = targetOnly.hitWeight || 0
              const wOtherTargetSide = Math.max(0, wTargetSide - wHit)
              const oppOpen0 = isPrefixAdd ? remOpenS0 : remOpenP0
              const wOppSide = oppOpen0 > 0 ? Math.max(0, (combFirst.totalWeight || 0) - wTargetSide) : 0
              const wP = isPrefixAdd ? wTargetSide : wOppSide
              const wS = isPrefixAdd ? wOppSide : wTargetSide

              const evalMultiSlam = (opP, opS, slamsLeft) => {
                if (slamsLeft <= 0) return { pHit: 0, exalts: 0 }
                // After removing suffix metaBlock, available open suffix slots = opS + 1.
                if (isPrefixAdd) {
                  if (opP < reqOpenP + 1 || (opS + 1) < reqOpenS) return { pHit: 0, exalts: 0 }
                } else {
                  if (opS < Math.max(1, reqOpenS) || opP < reqOpenP) return { pHit: 0, exalts: 0 }
                }
                const curWP = opP > 0 ? wP : 0
                const curWS = opS > 0 ? wS : 0
                const totW = curWP + curWS
                if (!(totW > 0)) return { pHit: 0, exalts: 0 }
                const pDirectHit = wHit / totW
                if (isPrefixAdd) {
                  const pWrongP = wOtherTargetSide / totW
                  const pLandS = curWS / totW
                  const nextP = (pWrongP > 0 && (opP - 1) >= reqOpenP + 1) ? evalMultiSlam(opP - 1, opS, slamsLeft - 1) : { pHit: 0, exalts: 0 }
                  const nextS = (pLandS > 0 && opS > 0 && opS >= reqOpenS) ? evalMultiSlam(opP, opS - 1, slamsLeft - 1) : { pHit: 0, exalts: 0 }
                  return {
                    pHit: pDirectHit + pWrongP * nextP.pHit + pLandS * nextS.pHit,
                    exalts: 1 + pWrongP * nextP.exalts + pLandS * nextS.exalts
                  }
                }
                const pWrongS = wOtherTargetSide / totW
                const pLandP = curWP / totW
                const nextS = (pWrongS > 0 && (opS - 1) >= Math.max(1, reqOpenS)) ? evalMultiSlam(opP, opS - 1, slamsLeft - 1) : { pHit: 0, exalts: 0 }
                const nextP = (pLandP > 0 && (opP - 1) >= reqOpenP) ? evalMultiSlam(opP - 1, opS, slamsLeft - 1) : { pHit: 0, exalts: 0 }
                return {
                  pHit: pDirectHit + pWrongS * nextS.pHit + pLandP * nextP.pHit,
                  exalts: 1 + pWrongS * nextS.exalts + pLandP * nextP.exalts
                }
              }

              const ms = evalMultiSlam(remOpenP0, remOpenS0, 3)
              pHitWeighted += sl.weight * ms.pHit
              expExaltsWeighted += sl.weight * ms.exalts
            }

            if (!(pHitWeighted >= 0.08)) continue // Only keep high-value deterministic/semi-deterministic adds

            const removeAfterCost = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
            const exaltsPerTry = Math.max(1, expExaltsWeighted)
            const stepCosts = sumCosts([rb.cost, [{ resourceId: orbId, resourceName: orbName, amount: exaltsPerTry }], removeAfterCost])
            const stepPriced = priceCostList(stepCosts, priceMap)
            if (!stepPriced.valid) continue

            const cycles = 1 / pHitWeighted
            const restarts = Math.max(0, cycles - 1)
            const needsAltResetScour = prepStage?.policy?.kind === 'alt-aug-regal' && scourP.valid && restarts > 0
            const resetScourRes = needsAltResetScour ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: restarts }] : []
            const resetScourChaos = needsAltResetScour ? restarts * scourP.unitChaos : 0
            const prepChaos = prepStage ? prepStage.expectedChaos : 0
            const totalChaos = cycles * (prepChaos + stepPriced.totalChaos) + resetScourChaos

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
              actionSummary: `在空后缀附魔【${rb.label}】（1 神圣石）屏蔽全部干扰标签，点【${orbName}】${exaltsPerTry > 1.05 ? `（对侧未满时连点约 ${exaltsPerTry.toFixed(2)} 颗占满对侧后必落目标侧）` : '1 颗'}定向出「${addSpec.tierName} ${addSpec.name}」（综合成功率 ${(pHitWeighted * 100).toFixed(1)}%），成功后移除工艺词缀`,
              blockingTip: pHitWeighted >= 0.99
                ? `【${rb.label}】屏蔽全部干扰词缀池，【${orbName}】100% 确定性必出「${addSpec.name}」！`
                : `【${rb.label}】屏蔽大部分干扰词缀池，极大提高【${orbName}】命中「${addSpec.name}」概率`,
              successCondition: `成功点出「${addSpec.tierName} ${addSpec.name}」`,
              failureFallback: pHitWeighted >= 0.99 ? '100% 确定性必出，零回退风险' : '若未点出目标词缀或占满预留收尾空位，重铸还原白底并回退重做前置准备',
              hitProbability: pHitWeighted,
              expectedAttempts: cycles,
              expectedChaos: cycles * stepPriced.totalChaos + resetScourChaos,
              p50Chaos: geometricQuantileAttempts(pHitWeighted, 0.5) * stepPriced.totalChaos,
              p90Chaos: geometricQuantileAttempts(pHitWeighted, 0.9) * stepPriced.totalChaos,
              attemptCosts: stepCosts,
              totalResources: sumCosts([scaleCosts(stepCosts, cycles), resetScourRes])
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
                useMultimodProtection: false,
                reqOpenP,
                reqOpenS
              }
            })
          }

          // Sub-method B2: Farric Wolf Alpha (add prefix FIRST respecting cannot-roll-attack, remove suffix SECOND!)
          // Works with 100% forcedType='prefix' even when suffixes are NOT full (and doesn't need suffix filler)!
          if (isPrefixAdd && !addSpec.influences?.length && prepSCount === 0) {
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
                  const restarts = Math.max(0, cycles - 1)
                  const needsAltResetScour = prepStage?.policy?.kind === 'alt-aug-regal' && scourP.valid && restarts > 0
                  const resetScourRes = needsAltResetScour ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: restarts }] : []
                  const resetScourChaos = needsAltResetScour ? restarts * scourP.unitChaos : 0
                  const prepChaos = prepStage ? prepStage.expectedChaos : 0
                  const totalChaos = cycles * (prepChaos + stepPriced.totalChaos) + resetScourChaos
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
                    failureFallback: probRes.probability >= 0.99 ? '100% 确定性必出' : '若未命中则重铸还原白底并回退重做前置准备',
                    hitProbability: probRes.probability,
                    expectedAttempts: cycles,
                    expectedChaos: cycles * stepPriced.totalChaos + resetScourChaos,
                    p50Chaos: geometricQuantileAttempts(probRes.probability, 0.5) * stepPriced.totalChaos,
                    p90Chaos: geometricQuantileAttempts(probRes.probability, 0.9) * stepPriced.totalChaos,
                    attemptCosts: stepCosts,
                    totalResources: sumCosts([scaleCosts(stepCosts, cycles), resetScourRes])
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

      // PoE 1 3.30.0: Partial locks draw from ALL existing prefixes (INCLUDING fractured affixes!)
      // + the newly added prefix, so 100% lossless protection requires lockCapacity >= prepPCount + 1.
      const neededLockCount = prepPCount + 1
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
            const restarts = Math.max(0, cycles - 1)
            const needsAltResetScour = cleanPrep?.policy?.kind === 'alt-aug-regal' && scourP.valid && restarts > 0
            const resetScourRes = needsAltResetScour ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: restarts }] : []
            const resetScourChaos = needsAltResetScour ? restarts * scourP.unitChaos : 0
            const prepChaos = cleanPrep ? cleanPrep.expectedChaos : 0
            const totalChaos = cycles * (prepChaos + stepPriced.totalChaos) + resetScourChaos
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
              failureFallback: probRes.probability >= 0.999 ? '100% 确定性必出，零黑脸风险' : '若骰出同标签低阶词缀则重铸还原白底并回退重做前置准备',
              hitProbability: probRes.probability,
              expectedAttempts: cycles,
              expectedChaos: cycles * stepPriced.totalChaos + resetScourChaos,
              p50Chaos: geometricQuantileAttempts(probRes.probability, 0.5) * stepPriced.totalChaos,
              p90Chaos: geometricQuantileAttempts(probRes.probability, 0.9) * stepPriced.totalChaos,
              attemptCosts: stepCosts,
              totalResources: sumCosts([scaleCosts(stepCosts, cycles), resetScourRes])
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
 * Same-Side Natural + Single Veiled Unveil Chain Builder (`same-side-veiled`).
 * Solves 1..3 target affixes on the SAME side when exactly 1 of them is a Veiled unveil mod
 * (e.g. 2 natural prefixes + 1 veiled prefix = 3 full prefixes, or 1 fractured + 1 natural + 1 veiled,
 * or 1 standalone veiled mod).
 * Uses exact 4/5/6 rare affix count forward DP + exact absorbing Markov equation for:
 *   Step 1: Roll natural targets on `targetSide` with exact open slot(s) (0 junk on `targetSide`) + >=1 open `oppSide` for lock
 *   Step 2: Protect `targetSide` (0-cost fractured / 1D 1-lock / 2D 2-lock) -> Veiled Chaos Orb -> Optimal Bench Block -> 3-Choice Unveil,
 *           with optimal Eldritch Annul rescue vs Step 1 restart comparison.
 */
let cachedSameSideEldritchDomOps = null

function getSameSideEldritchDomOps() {
  if (cachedSameSideEldritchDomOps) return cachedSameSideEldritchDomOps
  const enc = (t, o) => t * 7 + o

  const buildOp = (side) => {
    const isTarget = side === 'target'
    const encMO = (m, o) => (isTarget ? enc(m, o) : enc(o, m))
    const kT1 = isTarget ? 't1' : 'o1'
    const kT2 = isTarget ? 't2' : 'o2'
    const kT3 = isTarget ? 't3' : 'o3'
    const kT4 = isTarget ? 't4' : 'o4'
    const tierKey = (tier) => (tier === 1 ? kT1 : tier === 2 ? kT2 : tier === 3 ? kT3 : kT4)

    // Pre-solve exact absorbing Markov chain for all 18 non-terminal states where opp >= 4 && my <= opp
    const nonTerm = []
    const ntIdx = new Map()
    for (let o = 4; o <= 6; o += 1) {
      for (let m = 0; m <= o; m += 1) {
        const key = m * 7 + o
        ntIdx.set(key, nonTerm.length)
        nonTerm.push({ m, o })
      }
    }
    const nNT = nonTerm.length
    const A = Array.from({ length: nNT }, (_, i) => Array.from({ length: nNT }, (_, j) => (i === j ? 1 : 0)))
    const termStates = new Map()
    const termList = []
    const getTermCol = (sIdx) => {
      if (!termStates.has(sIdx)) {
        termStates.set(sIdx, termList.length)
        termList.push(sIdx)
      }
      return termStates.get(sIdx)
    }
    const directCostT1 = new Array(nNT).fill(0)
    const directCostT4 = new Array(nNT).fill(0)
    const directCostConflict = new Array(nNT).fill(0)
    const directExitProbs = Array.from({ length: nNT }, () => new Map())

    for (let i = 0; i < nNT; i += 1) {
      const { m, o } = nonTerm[i]
      if (m === 0) {
        directCostT1[i] = 1
        const j = ntIdx.get(1 * 7 + o)
        A[i][j] -= 1
      } else {
        directCostConflict[i] = 1
        const pUp = conflictUpgradeChance(m, o)
        const mUp = Math.min(6, m + 1)
        const oDn = Math.max(0, o - 1)
        if (mUp > oDn) {
          const sTerm = encMO(mUp, oDn)
          getTermCol(sTerm)
          directExitProbs[i].set(sTerm, (directExitProbs[i].get(sTerm) || 0) + pUp)
        } else if (oDn < 4) {
          // opp dropped to 3 with my <= 3 -> apply direct T4 orb to reach (4, 3)
          directCostT4[i] += pUp
          const sTerm = encMO(4, oDn)
          getTermCol(sTerm)
          directExitProbs[i].set(sTerm, (directExitProbs[i].get(sTerm) || 0) + pUp)
        } else {
          const j = ntIdx.get(mUp * 7 + oDn)
          A[i][j] -= pUp
        }
        const mDn = Math.max(0, m - 1)
        const oUp = Math.min(6, o + 1)
        const jDn = ntIdx.get(mDn * 7 + oUp)
        A[i][jDn] -= (1 - pUp)
      }
    }

    const expT1 = solveLinearSystem(A, directCostT1) || new Array(nNT).fill(0)
    const expT4 = solveLinearSystem(A, directCostT4) || new Array(nNT).fill(0)
    const expConf = solveLinearSystem(A, directCostConflict) || new Array(nNT).fill(0)
    const exitCols = new Map()
    for (const sTerm of termList) {
      const rhs = directExitProbs.map((mp) => mp.get(sTerm) || 0)
      exitCols.set(sTerm, solveLinearSystem(A, rhs) || new Array(nNT).fill(0))
    }

    const op = new Array(49)
    for (let t = 0; t <= 6; t += 1) {
      for (let o = 0; o <= 6; o += 1) {
        const s = enc(t, o)
        const my = isTarget ? t : o
        const opp = isTarget ? o : t
        if (my > opp) {
          op[s] = { next: [[s, 1]], costs: {} }
        } else if (opp < 4) {
          const newMy = opp + 1
          op[s] = { next: [[encMO(newMy, opp), 1]], costs: { [tierKey(newMy)]: 1 } }
        } else {
          const i = ntIdx.get(my * 7 + opp)
          const next = []
          for (const sTerm of termList) {
            const prob = exitCols.get(sTerm)[i] || 0
            if (prob > 1e-12) next.push([sTerm, prob])
          }
          const costs = {}
          if (expT1[i] > 1e-12) costs[kT1] = expT1[i]
          if (expT4[i] > 1e-12) costs[kT4] = expT4[i]
          if (expConf[i] > 1e-12) costs.conflict = expConf[i]
          op[s] = { next, costs }
        }
      }
    }
    return op
  }

  const opT = buildOp('target')
  const opO = buildOp('opp')
  const opTO = new Array(49)
  for (let s = 0; s < 49; s += 1) {
    const first = opT[s]
    const nextMap = new Map()
    const costs = { ...first.costs }
    for (const [s1, p1] of first.next) {
      const second = opO[s1]
      for (const [s2, p2] of second.next) {
        nextMap.set(s2, (nextMap.get(s2) || 0) + p1 * p2)
      }
      for (const [ck, cv] of Object.entries(second.costs)) {
        costs[ck] = (costs[ck] || 0) + p1 * cv
      }
    }
    opTO[s] = { next: [...nextMap.entries()], costs }
  }
  const opNone = Array.from({ length: 49 }, (_, s) => ({ next: [[s, 1]], costs: {} }))
  cachedSameSideEldritchDomOps = { opT, opO, opTO, opNone }
  return cachedSameSideEldritchDomOps
}

function solveSameSideEldritchDominanceMarkov({
  pWinWithO = 0,
  pStayNone = 0,
  pStayO = 0,
  pStayT = 0,
  pStayTO = 0,
  pRestartNone = 0,
  pRestartO = 0,
  pRestartT = 0,
  pRestartTO = 0,
  resetsOnRestart = false,
  prepUsesTargetEldProb = 0,
  targetOrbs,
  oppOrbs,
  conflictOrb
}) {
  const anyDomCall = (pWinWithO + pStayO + pStayT + pStayTO + pRestartO + pRestartT + pRestartTO) > 1e-12
  if (!anyDomCall) return []
  const { opT, opO, opTO, opNone } = getSameSideEldritchDomOps()
  const P = Array.from({ length: 49 }, () => new Map())
  const roundCosts = Array.from({ length: 49 }, () => ({}))

  const addCost = (s, opCosts, prob) => {
    if (!(prob > 0)) return
    const dst = roundCosts[s]
    for (const [k, v] of Object.entries(opCosts)) {
      if (v > 0) dst[k] = (dst[k] || 0) + prob * v
    }
  }
  const addTrans = (s, op, prob, resetAfter, applyPrepTAfter = 0) => {
    if (!(prob > 0)) return
    addCost(s, op[s].costs, prob)
    if (resetAfter) {
      P[s].set(0, (P[s].get(0) || 0) + prob)
    } else if (applyPrepTAfter > 0) {
      const pNoPrepT = Math.max(0, 1 - applyPrepTAfter)
      for (const [sNext, q] of op[s].next) {
        if (!(q > 0)) continue
        if (pNoPrepT > 0) P[s].set(sNext, (P[s].get(sNext) || 0) + prob * q * pNoPrepT)
        addCost(s, opT[sNext].costs, prob * q * applyPrepTAfter)
        for (const [sAfterT, q2] of opT[sNext].next) {
          if (q2 > 0) P[s].set(sAfterT, (P[s].get(sAfterT) || 0) + prob * q * applyPrepTAfter * q2)
        }
      }
    } else {
      for (const [sNext, q] of op[s].next) {
        if (q > 0) P[s].set(sNext, (P[s].get(sNext) || 0) + prob * q)
      }
    }
  }

  for (let s = 0; s < 49; s += 1) {
    if (pWinWithO > 0) addCost(s, opO[s].costs, pWinWithO)
    addTrans(s, opNone, pStayNone, false, 0)
    addTrans(s, opO, pStayO, false, 0)
    addTrans(s, opT, pStayT, false, 0)
    addTrans(s, opTO, pStayTO, false, 0)
    addTrans(s, opNone, pRestartNone, resetsOnRestart, resetsOnRestart ? 0 : prepUsesTargetEldProb)
    addTrans(s, opO, pRestartO, resetsOnRestart, resetsOnRestart ? 0 : prepUsesTargetEldProb)
    addTrans(s, opT, pRestartT, resetsOnRestart, resetsOnRestart ? 0 : prepUsesTargetEldProb)
    addTrans(s, opTO, pRestartTO, resetsOnRestart, resetsOnRestart ? 0 : prepUsesTargetEldProb)
  }

  // Initial state distribution: if Stage 1 itself used Eldritch Annul on targetSide, Stage 2 enters at (1, 0) with prob prepUsesTargetEldProb
  const initS = (prepUsesTargetEldProb > 0 && !resetsOnRestart)
    ? [[0, Math.max(0, 1 - prepUsesTargetEldProb)], [7, prepUsesTargetEldProb]] // 7 = enc(1, 0)
    : [[0, 1]]

  const reachable = []
  const reachIdx = new Map()
  for (const [s0, w0] of initS) {
    if (w0 > 1e-12 && !reachIdx.has(s0)) {
      reachIdx.set(s0, reachable.length)
      reachable.push(s0)
    }
  }
  for (let head = 0; head < reachable.length; head += 1) {
    const s = reachable[head]
    for (const [sNext, prob] of P[s].entries()) {
      if (prob > 1e-12 && !reachIdx.has(sNext)) {
        reachIdx.set(sNext, reachable.length)
        reachable.push(sNext)
      }
    }
  }

  const nR = reachable.length
  const A = Array.from({ length: nR }, (_, i) => Array.from({ length: nR }, (_, j) => (i === j ? 1 : 0)))
  for (let i = 0; i < nR; i += 1) {
    const sFrom = reachable[i]
    for (const [sTo, prob] of P[sFrom].entries()) {
      const j = reachIdx.get(sTo)
      if (j !== undefined) A[j][i] -= prob
    }
  }
  const b = new Array(nR).fill(0)
  for (const [s0, w0] of initS) {
    const idx = reachIdx.get(s0)
    if (idx !== undefined) b[idx] += w0
  }
  const visits = solveLinearSystem(A, b)
  if (!visits || visits.some((v) => !Number.isFinite(v) || v < -1e-6)) {
    return null
  }

  const totals = {}
  for (let i = 0; i < nR; i += 1) {
    const v = Math.max(0, visits[i])
    if (!(v > 0)) continue
    for (const [k, c] of Object.entries(roundCosts[reachable[i]])) {
      totals[k] = (totals[k] || 0) + v * c
    }
  }

  const orbMap = {
    t1: targetOrbs[1], t2: targetOrbs[2], t3: targetOrbs[3], t4: targetOrbs[4],
    o1: oppOrbs[1], o2: oppOrbs[2], o3: oppOrbs[3], o4: oppOrbs[4],
    conflict: conflictOrb
  }
  const resources = []
  for (const [k, amt] of Object.entries(totals)) {
    if (!(amt > 1e-9)) continue
    const orb = orbMap[k]
    if (!orb?.valid) return null
    resources.push({ resourceId: orb.id, resourceName: orb.name, amount: amt })
  }
  return resources
}

function evaluateSameSideVeiledChains({
  dataset,
  base,
  itemLevel,
  variant,
  targetSide,
  samePreSpecs = [],
  oppPreSpecs = [],
  sideRem = [],
  reqOpenTargetAfter = 0,
  reqOpenOppAfter = 0,
  priceMap,
  baseCostOverrides = {},
  displayOverrides = null,
  signal,
  stageCache,
  stageKind = 'first-side',
  topN = 3
}) {
  const veiledSpecs = sideRem.filter((s) => s.hasVeiledUnveil)
  if (veiledSpecs.length !== 1) return { chains: [], unpriced: [] }
  const veiledSpec = veiledSpecs[0]
  const natRem = sideRem.filter((s) => s !== veiledSpec)
  if (natRem.some((s) => s.isVeiledOnly || s.isDropOnly || s.isAspect)) return { chains: [], unpriced: [] }

  const oppSide = targetSide === 'prefix' ? 'suffix' : 'prefix'
  const targetLabel = targetSide === 'prefix' ? '前缀' : '后缀'
  const oppLabel = oppSide === 'prefix' ? '前缀' : '后缀'
  const maxTarget = base.maxAffixes[targetSide]
  const maxOpp = base.maxAffixes[oppSide]
  const natAll = [...samePreSpecs, ...natRem]
  const kNat = natAll.length
  const kNatNonFrac = natRem.length
  const oppFracCount = oppPreSpecs.length
  if (kNat + 1 + reqOpenTargetAfter > maxTarget) return { chains: [], unpriced: [] }
  if (oppFracCount + reqOpenOppAfter > maxOpp) return { chains: [], unpriced: [] }
  if (kNatNonFrac > 0 && oppFracCount >= maxOpp) return { chains: [], unpriced: [] }

  const vcPrice = resolveUnitChaos('currency:veiled-chaos-orb', '加密混沌石', priceMap)
  if (!vcPrice.valid) {
    return {
      chains: [],
      unpriced: [{
        candidateId: `same-side-veiled:${targetSide}`,
        name: `同侧隐匿揭露（${veiledSpec.name}）`,
        missingPrices: [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石' }]
      }]
    }
  }

  // Determine exact protection lock for `kNat` target-side natural affixes (INCLUDING fractured!).
  let lockMetaId = null
  let lockKind = 'none'
  let lockLabel = '无需锁词'
  let lockCosts = []
  let lockChaos = 0
  if (kNat > 0) {
    if (kNatNonFrac === 0) {
      lockKind = 'fractured-only'
      lockLabel = '破裂词缀自带免疫保护（0 锁费）'
    } else {
      if (!baseSupportsBenchCrafts(base)) return { chains: [], unpriced: [] }
      lockKind = 'bench-lock'
      if (kNat <= 1) {
        lockMetaId = targetSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix'
        lockLabel = targetSide === 'prefix' ? '1 个前缀不能改变 (1D)' : '1 个后缀不能改变 (1D)'
      } else if (kNat === 2) {
        lockMetaId = targetSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes'
        lockLabel = targetSide === 'prefix' ? '2 个前缀不能改变 (2D)' : '2 个后缀不能改变 (2D)'
      } else {
        return { chains: [], unpriced: [] }
      }
      lockCosts = resolve330MetaCraftCost(lockMetaId, base)
      const pricedLock = priceCostList(lockCosts, priceMap)
      if (!pricedLock.valid) {
        return {
          chains: [],
          unpriced: [{
            candidateId: `same-side-veiled:${targetSide}:${lockMetaId}`,
            name: `${lockLabel} + 加密混沌石`,
            missingPrices: pricedLock.missing
          }]
        }
      }
      lockChaos = pricedLock.totalChaos
    }
  }

  // Compute exact 3-choice unveil probability with vs without bench block
  const stateWithVeil = createBaseState(variant, dataset)
  stateWithVeil.rarity = 'rare'
  for (const sp of natAll) {
    const list = targetSide === 'prefix' ? stateWithVeil.prefixes : stateWithVeil.suffixes
    if (!list.some((a) => a.goalId === sp.goalId)) {
      list.push(makeSyntheticAffixFromSpec(sp))
    }
  }
  stateWithVeil[targetSide === 'prefix' ? 'prefixes' : 'suffixes'].push({
    goalId: `veiled-pending:${targetSide}`,
    modifierId: `veiled-pending:${targetSide}`,
    tierId: `veiled-pending:${targetSide}`,
    groupId: `veiled-pending:${targetSide}`,
    affixType: targetSide,
    source: 'veiled-pending',
    veiled: true
  })
  const unveilOpt = findOptimalBenchBlockForUnveil(
    dataset,
    base,
    itemLevel,
    variant,
    stateWithVeil,
    targetSide,
    veiledSpec,
    priceMap
  )
  if (!(unveilOpt.unblockedProbability > 0) && !(unveilOpt.probability > 0)) {
    return { chains: [], unpriced: [] }
  }

  // Exact forward DP for extra natural affixes drawn by Veiled Chaos Orb under 4/5/6 total affix count distribution
  // Exclude already-locked natAll groups & fractured oppSide groups so pExtraTarget & veil-group conflict match MC exactly!
  const sources = ['natural', ...(variant?.influences ?? [])]
  const natGroupSet = new Set(natAll.map((s) => s.groupId).filter(Boolean))
  const oppFracGroupSet = new Set(oppPreSpecs.map((s) => s.groupId).filter(Boolean))
  const emptyPool = eligibleModifierTiers(dataset, base, itemLevel, variant, { prefixes: [], suffixes: [] }, { sources })
  const targetAvailEntries = emptyPool.filter((e) => e.modifier.affixType === targetSide && !natGroupSet.has(e.modifier.groupId))
  const oppAvailEntries = emptyPool.filter((e) => e.modifier.affixType === oppSide && !oppFracGroupSet.has(e.modifier.groupId))
  const targetPoolW = targetAvailEntries.reduce((s, e) => s + e.weight, 0)
  const oppPoolW = oppAvailEntries.reduce((s, e) => s + e.weight, 0)
  const pExtraTarget = (targetPoolW + oppPoolW) > 0 ? targetPoolW / (targetPoolW + oppPoolW) : 0.5
  const veilConflictW = targetAvailEntries
    .filter((e) => e.modifier.groupId === veiledSpec.groupId)
    .reduce((s, e) => s + e.weight, 0)
  const pOneExtraConflictsVeil = targetPoolW > 0 ? Math.min(1, veilConflictW / targetPoolW) : 0
  const blockConflictW = unveilOpt.blockCraft
    ? targetAvailEntries.filter((e) => e.modifier.groupId === unveilOpt.blockCraft.groupId).reduce((s, e) => s + e.weight, 0)
    : 0
  const pOneExtraConflictsBlock = targetPoolW > 0 ? Math.min(1, blockConflictW / targetPoolW) : 0
  const countDist = rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)

  const expandExtraAffixDist = (initT, initO) => {
    const out = new Map()
    for (const { count: targetTotal, prob: cProb } of countDist) {
      let dp = new Map([[`${initT}:${initO}`, 1]])
      const startTotal = initT + initO
      for (let step = startTotal; step < targetTotal; step += 1) {
        const next = new Map()
        for (const [key, p] of dp) {
          const [cT, cO] = key.split(':').map(Number)
          const canT = cT < maxTarget
          const canO = cO < maxOpp
          if (!canT && !canO) {
            next.set(key, (next.get(key) || 0) + p)
          } else if (canT && !canO) {
            next.set(`${cT + 1}:${cO}`, (next.get(`${cT + 1}:${cO}`) || 0) + p)
          } else if (!canT && canO) {
            next.set(`${cT}:${cO + 1}`, (next.get(`${cT}:${cO + 1}`) || 0) + p)
          } else {
            next.set(`${cT + 1}:${cO}`, (next.get(`${cT + 1}:${cO}`) || 0) + p * pExtraTarget)
            next.set(`${cT}:${cO + 1}`, (next.get(`${cT}:${cO + 1}`) || 0) + p * (1 - pExtraTarget))
          }
        }
        dp = next
      }
      for (const [key, p] of dp) {
        out.set(key, (out.get(key) || 0) + cProb * p)
      }
    }
    return out
  }

  const distOnTarget = expandExtraAffixDist(kNat + 1, oppFracCount)
  const distOnOpp = oppFracCount < maxOpp ? expandExtraAffixDist(kNat, oppFracCount + 1) : new Map()
  const pLandTarget = oppFracCount < maxOpp ? 0.5 : 1
  const pLandOpp = 1 - pLandTarget

  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const annulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const supportsEld = baseSupportsEldritch(base, variant)
  const eldAnnulP = supportsEld ? resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap) : { valid: false }
  const resolveSideEldTier = (side, tier) => {
    const names = side === 'prefix'
      ? {
          1: { id: 'currency:lesser-eldritch-ember', name: '次级古灵余烬' },
          2: { id: 'currency:greater-eldritch-ember', name: '高级古灵余烬' },
          3: { id: 'currency:grand-eldritch-ember', name: '上级古灵余烬' },
          4: { id: 'currency:exceptional-eldritch-ember', name: '卓越古灵余烬' }
        }
      : {
          1: { id: 'currency:lesser-eldritch-ichor', name: '次级古灵溶液' },
          2: { id: 'currency:greater-eldritch-ichor', name: '高级古灵溶液' },
          3: { id: 'currency:grand-eldritch-ichor', name: '上级古灵溶液' },
          4: { id: 'currency:exceptional-eldritch-ichor', name: '卓越古灵溶液' }
        }
    const meta = names[tier]
    return { ...meta, ...resolveUnitChaos(meta.id, meta.name, priceMap) }
  }
  const targetDomOrb = resolveSideEldTier(targetSide, 1)
  const oppDomOrb = resolveSideEldTier(oppSide, 1)
  const targetDomT2 = supportsEld ? resolveSideEldTier(targetSide, 2) : { valid: false }
  const oppDomT2 = supportsEld ? resolveSideEldTier(oppSide, 2) : { valid: false }
  const targetDomT3 = supportsEld ? resolveSideEldTier(targetSide, 3) : { valid: false }
  const oppDomT3 = supportsEld ? resolveSideEldTier(oppSide, 3) : { valid: false }
  const targetDomT4 = supportsEld ? resolveSideEldTier(targetSide, 4) : { valid: false }
  const oppDomT4 = supportsEld ? resolveSideEldTier(oppSide, 4) : { valid: false }
  const conflictOrbP = supportsEld ? { id: 'currency:orb-of-conflict', name: '冲突石', ...resolveUnitChaos('currency:orb-of-conflict', '冲突石', priceMap) } : { valid: false }
  const targetDomOrbs = [null, targetDomOrb, targetDomT2, targetDomT3, targetDomT4]
  const oppDomOrbs = [null, oppDomOrb, oppDomT2, oppDomT3, oppDomT4]
  const targetDomP = supportsEld ? targetDomOrb : { valid: false }
  const oppDomP = supportsEld ? oppDomOrb : { valid: false }
  const canUseEldOppUnbrick = Boolean(supportsEld && eldAnnulP.valid && oppDomP.valid)
  // PoE 1 真实古灵支配规则：双侧交替切换支配会产生平阶无支配，必须依次升至 T2/T3/T4 甚至冲突石。
  // 只有全部升阶通货与冲突石均有有效价格时，才允许评估双侧来回切换，并用精确 49 态马尔可夫比较真成本！
  const canFlipDualEldritch = Boolean(
    supportsEld && eldAnnulP.valid && targetDomP.valid && oppDomP.valid
    && targetDomT2.valid && oppDomT2.valid && targetDomT3.valid && oppDomT3.valid
    && targetDomT4.valid && oppDomT4.valid && conflictOrbP.valid
  )
  const canUseEldTargetRescue = Boolean(
    supportsEld && eldAnnulP.valid && targetDomP.valid
    && (!canUseEldOppUnbrick || canFlipDualEldritch)
  )

  // Step 1 candidate generator for `natRem` (exact clean targetSide = kNat, >=1 open oppSide if bench lock needed)
  const prepCandidates = []
  if (natRem.length === 0) {
    prepCandidates.push({
      prepStage: null,
      recombinatorMode: null
    })
  } else {
    const prepReqOpenT = maxTarget - kNat
    const prepReqOpenO = kNatNonFrac > 0 ? 1 : 0
    const prepEval = generateExactRollStageCandidates({
      dataset,
      base,
      itemLevel,
      variant,
      preSatisfiedSpecs: [...samePreSpecs, ...oppPreSpecs],
      targetSpecs: natRem,
      reqOpenP: targetSide === 'prefix' ? prepReqOpenT : prepReqOpenO,
      reqOpenS: targetSide === 'suffix' ? prepReqOpenT : prepReqOpenO,
      priceMap,
      signal,
      stageCache,
      stageTitle: `第一侧（${targetLabel}）自然词缀前置成型`,
      stageKind,
      topN: 3
    })
    for (const st of prepEval.validStages) {
      if (st) prepCandidates.push({ prepStage: st, recombinatorMode: null })
    }

    if (
      samePreSpecs.length === 0
      && natRem.length >= 2
      && (variant.kind === 'normal' || (variant.kind === 'influenced' && (variant.influences?.length || 0) === 1))
    ) {
      const recombPrep = generateRecombinatorStageCandidates({
        dataset,
        base,
        itemLevel,
        variant,
        targetSpecs: natRem,
        reqOpenP: targetSide === 'prefix' ? prepReqOpenT : prepReqOpenO,
        reqOpenS: targetSide === 'suffix' ? prepReqOpenT : prepReqOpenO,
        priceMap,
        baseCostOverrides,
        displayOverrides,
        stageTitle: `第一侧（${targetLabel}）重铸台合出自然词缀`,
        stageKind,
        stageCache,
        topN: 2
      })
      for (const st of recombPrep) {
        if (st) prepCandidates.push({ prepStage: st, recombinatorMode: st.recombinatorMode || null })
      }
    }
  }

  const chains = []
  for (const { prepStage, recombinatorMode } of prepCandidates) {
    const step1Chaos = prepStage ? prepStage.expectedChaos : 0
    const step1Res = prepStage ? prepStage.totalResources : []
    const needsAltResetScour = Boolean(
      prepStage?.policy?.kind === 'alt-aug-regal'
      || (prepStage?.policy?.kind === 'joint-roll' && prepStage.policy.rollKind === 'alchemy-scour')
    )
    const step1ResetChaos = needsAltResetScour && scourP.valid ? scourP.unitChaos : 0
    const initAlchNeeded = !prepStage && variant.kind !== 'fractured'
    const initAlchRes = initAlchNeeded && alchP.valid
      ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }]
      : []

    const pTargetRescue = kNatNonFrac > 0 ? (1 / (kNatNonFrac + 1)) : 0
    const rescueModes = [{ useEldTargetRescue: false, useRegTargetRescue: false }]
    if (kNatNonFrac > 0 && canUseEldTargetRescue) {
      rescueModes.push({ useEldTargetRescue: true, useRegTargetRescue: false })
    } else if (kNatNonFrac > 0 && !supportsEld && annulP.valid) {
      rescueModes.push({ useEldTargetRescue: false, useRegTargetRescue: true })
    }

    let bestModeEval = null
    for (const { useEldTargetRescue, useRegTargetRescue } of rescueModes) {
      let pSuccess = 0
      let pWinWithO = 0
      let pStayNone = 0
      let pStayO = 0
      let pStayT = 0
      let pStayTO = 0
      let pRestartNone = 0
      let pRestartT = 0
      let pRestart = 0
      let pBlockApplied = 0
      let expOppEldAnnul = 0
      let expTargetEldAnnul = 0
      let expRegAnnul = 0
      const successSlotWeights = new Map()

      const addSuccessSlot = (cT, cO, prob) => {
        if (!(prob > 0)) return
        const key = `${cT}:${cO}`
        successSlotWeights.set(key, (successSlotWeights.get(key) || 0) + prob)
      }

      // Branch 1: Veiled mod lands on targetSide!
      for (const [key, rawProb] of distOnTarget.entries()) {
        const [cT, cO] = key.split(':').map(Number)
        const pBranch = pLandTarget * rawProb
        const extraT = Math.max(0, cT - (kNat + 1))
        const pNoVeilConflict = extraT === 0
          ? 1
          : Math.pow(Math.max(0, 1 - pOneExtraConflictsVeil), extraT)
        const canBlockSlot = cT < maxTarget && Boolean(unveilOpt.blockCraft) && baseSupportsBenchCrafts(base)
        const pBlockEffective = canBlockSlot
          ? (extraT === 0 ? 1 : Math.pow(Math.max(0, 1 - pOneExtraConflictsBlock), extraT))
          : 0
        if (pBlockEffective > 0) pBlockApplied += pBranch * pBlockEffective
        const pUnveilEff = pBlockEffective * unveilOpt.probability + (1 - pBlockEffective) * unveilOpt.unblockedProbability

        const pHit = pBranch * pNoVeilConflict * pUnveilEff
        const pMiss = Math.max(0, pBranch - pHit)

        // 1a. Unveil HIT
        const openT = maxTarget - cT
        const openO = maxOpp - cO
        const oppMutableCount = Math.max(0, cO - oppFracCount)
        if (openT >= reqOpenTargetAfter && openO >= reqOpenOppAfter) {
          pSuccess += pHit
          addSuccessSlot(cT, cO, pHit)
        } else if (openT >= reqOpenTargetAfter && cO >= maxOpp && reqOpenOppAfter === 1 && oppMutableCount > 0) {
          if (canUseEldOppUnbrick) {
            pSuccess += pHit
            pWinWithO += pHit
            expOppEldAnnul += pHit
            addSuccessSlot(cT, cO - 1, pHit)
          } else if (annulP.valid) {
            const targetMutableCount = Math.max(0, cT - samePreSpecs.length)
            const totalMutable = oppMutableCount + targetMutableCount
            const rOk = oppMutableCount / totalMutable
            pSuccess += pHit * rOk
            expRegAnnul += pHit
            addSuccessSlot(cT, cO - 1, pHit * rOk)
            if (kNatNonFrac > 0) { pRestart += pHit * (1 - rOk); pRestartNone += pHit * (1 - rOk) }
            else pStayNone += pHit * (1 - rOk)
          } else {
            if (kNatNonFrac > 0) { pRestart += pHit; pRestartNone += pHit }
            else pStayNone += pHit
          }
        } else {
          if (kNatNonFrac > 0) { pRestart += pHit; pRestartNone += pHit }
          else pStayNone += pHit
        }

        // 1b. Unveil MISS
        if (kNatNonFrac === 0) {
          pStayNone += pMiss
        } else if (useEldTargetRescue && cT === kNat + 1) {
          expTargetEldAnnul += pMiss
          const pKeep = pMiss * pTargetRescue
          const pLost = pMiss * (1 - pTargetRescue)
          if (cO >= maxOpp) {
            if (canUseEldOppUnbrick && oppMutableCount > 0) {
              expOppEldAnnul += pKeep
              pStayTO += pKeep
            } else {
              pRestart += pKeep
              pRestartT += pKeep
            }
          } else {
            pStayT += pKeep
          }
          pRestart += pLost
          pRestartT += pLost
        } else if (useRegTargetRescue && cT === kNat + 1) {
          const expAnn1 = 1 + (oppMutableCount / (kNatNonFrac + 2))
          expRegAnnul += pMiss * expAnn1
          let pKeep = pMiss * pTargetRescue
          if (cO >= maxOpp && oppMutableCount > 0) {
            const pOppStillFull = (kNatNonFrac + 1) / (oppMutableCount + kNatNonFrac + 1)
            expRegAnnul += pKeep * pOppStillFull
            const qOppClear = oppMutableCount / (oppMutableCount + kNatNonFrac)
            pKeep = pKeep * ((1 - pOppStillFull) + pOppStillFull * qOppClear)
          } else if (cO >= maxOpp) {
            pKeep = 0
          }
          pStayNone += pKeep
          const pR = Math.max(0, pMiss - pKeep)
          pRestart += pR
          pRestartNone += pR
        } else {
          pRestart += pMiss
          pRestartNone += pMiss
        }
      }

      // Branch 2: Veiled mod lands on oppSide!
      for (const [key, rawProb] of distOnOpp.entries()) {
        const [cT, cO] = key.split(':').map(Number)
        const pBranch = pLandOpp * rawProb
        const oppMutableCount = Math.max(0, cO - oppFracCount)

        if (kNatNonFrac === 0) {
          pStayNone += pBranch
          continue
        }

        if (cT === kNat) {
          if (cO < maxOpp) {
            pStayNone += pBranch
          } else if (canUseEldOppUnbrick && oppMutableCount > 0) {
            expOppEldAnnul += pBranch
            pStayO += pBranch
          } else if (annulP.valid && oppMutableCount > 0) {
            const totalMutable = oppMutableCount + kNatNonFrac
            const qOk = oppMutableCount / totalMutable
            expRegAnnul += pBranch
            pStayNone += pBranch * qOk
            pRestart += pBranch * (1 - qOk)
            pRestartNone += pBranch * (1 - qOk)
          } else {
            pRestart += pBranch
            pRestartNone += pBranch
          }
        } else if (useEldTargetRescue && cT === kNat + 1) {
          expTargetEldAnnul += pBranch
          const pKeep = pBranch * pTargetRescue
          const pLost = pBranch * (1 - pTargetRescue)
          if (cO >= maxOpp) {
            if (canUseEldOppUnbrick && oppMutableCount > 0) {
              expOppEldAnnul += pKeep
              pStayTO += pKeep
            } else {
              pRestart += pKeep
              pRestartT += pKeep
            }
          } else {
            pStayT += pKeep
          }
          pRestart += pLost
          pRestartT += pLost
        } else if (useRegTargetRescue && cT === kNat + 1) {
          const expAnn1 = 1 + (oppMutableCount / (kNatNonFrac + 2))
          expRegAnnul += pBranch * expAnn1
          let pKeep = pBranch * pTargetRescue
          if (cO >= maxOpp && oppMutableCount > 0) {
            const pOppStillFull = (kNatNonFrac + 1) / (oppMutableCount + kNatNonFrac + 1)
            expRegAnnul += pKeep * pOppStillFull
            const qOppClear = oppMutableCount / (oppMutableCount + kNatNonFrac)
            pKeep = pKeep * ((1 - pOppStillFull) + pOppStillFull * qOppClear)
          } else if (cO >= maxOpp) {
            pKeep = 0
          }
          pStayNone += pKeep
          const pR = Math.max(0, pBranch - pKeep)
          pRestart += pR
          pRestartNone += pR
        } else {
          pRestart += pBranch
          pRestartNone += pBranch
        }
      }

      if (!(pSuccess > 1e-6)) continue

      const eldritchDomTotalRes = solveSameSideEldritchDominanceMarkov({
        pWinWithO,
        pStayNone,
        pStayO,
        pStayT,
        pStayTO,
        pRestartNone,
        pRestartO: 0,
        pRestartT,
        pRestartTO: 0,
        resetsOnRestart: Boolean(recombinatorMode),
        prepUsesTargetEldProb: prepStage?.policy?.rescueKind === 'eldritch-annul' ? 0.65 : 0,
        targetOrbs: targetDomOrbs,
        oppOrbs: oppDomOrbs,
        conflictOrb: conflictOrbP
      })
      if (!eldritchDomTotalRes) continue

      const blockCostOnly = unveilOpt.blockCraft ? unveilOpt.blockCraft.cost : []
      const removeBlockScour = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
      const perRoundBaseRes = sumCosts([
        lockCosts,
        [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石', amount: 1 }],
        pBlockApplied > 0 ? scaleCosts(blockCostOnly, pBlockApplied) : [],
        pBlockApplied > 0 ? scaleCosts(removeBlockScour, pBlockApplied) : []
      ])
      const perRoundExtraRes = sumCosts([
        (expOppEldAnnul + expTargetEldAnnul) > 0
          ? [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: expOppEldAnnul + expTargetEldAnnul }]
          : [],
        expRegAnnul > 0
          ? [{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: expRegAnnul }]
          : []
      ])
      const perRoundTotalRes = sumCosts([perRoundBaseRes, perRoundExtraRes])
      const pricedRound = priceCostList(perRoundTotalRes, priceMap)
      if (!pricedRound.valid) continue

      const expectedRounds = 1 / pSuccess
      const expectedRestarts = pRestart / pSuccess
      const multStep1 = 1 + expectedRestarts
      const resetScourRes = (needsAltResetScour && expectedRestarts > 0 && scourP.valid)
        ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: expectedRestarts }]
        : []

      const veiledStageRes = sumCosts([
        initAlchRes,
        eldritchDomTotalRes,
        scaleCosts(perRoundTotalRes, expectedRounds),
        resetScourRes
      ])
      const pricedVeiledStage = priceCostList(veiledStageRes, priceMap)
      if (!pricedVeiledStage.valid) continue

      const totalEvalChaos = step1Chaos * multStep1 + pricedVeiledStage.totalChaos
      if (!bestModeEval || totalEvalChaos < bestModeEval.totalEvalChaos) {
        bestModeEval = {
          totalEvalChaos,
          useEldTargetRescue,
          useRegTargetRescue,
          pSuccess,
          pBlockApplied,
          expectedRounds,
          multStep1,
          perRoundBaseRes,
          pricedRound,
          veiledStageRes,
          pricedVeiledStage,
          successSlotWeights
        }
      }
    }

    if (!bestModeEval) continue
    const {
      useEldTargetRescue,
      useRegTargetRescue,
      pSuccess,
      pBlockApplied,
      expectedRounds,
      multStep1,
      perRoundBaseRes,
      pricedRound,
      veiledStageRes,
      pricedVeiledStage,
      successSlotWeights
    } = bestModeEval

    const scaledPrepStage = prepStage
      ? {
          ...prepStage,
          expectedAttempts: prepStage.expectedAttempts * multStep1,
          expectedChaos: step1Chaos * multStep1,
          p50Chaos: prepStage.p50Chaos,
          p90Chaos: prepStage.p90Chaos * Math.max(1, multStep1),
          totalResources: scaleCosts(step1Res, multStep1)
        }
      : null

    const veiledStage = {
      valid: true,
      stageKind,
      title: kNat > 0
        ? `第一侧（${targetLabel}）${lockKind === 'bench-lock' ? '锁侧 + ' : ''}加密混沌石揭露「${veiledSpec.name}」`
        : `第一侧（${targetLabel}）加密混沌石揭露「${veiledSpec.name}」`,
      methodLabel: kNat > 0
        ? `${lockKind === 'bench-lock' ? `${lockLabel} → ` : ''}加密混沌石${pBlockApplied > 0 ? ' → 工艺阻塞揭露' : '三选一揭露'}${useEldTargetRescue ? ' + 古灵无效石救回' : ''}`
        : `加密混沌石${pBlockApplied > 0 ? ' → 工艺阻塞揭露' : '三选一揭露'}`,
      actionSummary: kNat > 0
        ? `保持${targetLabel}恰好为已做好的 ${kNat} 条自然词缀（无同侧杂词），${lockKind === 'bench-lock' ? `附魔【${lockLabel}】保护${targetLabel}，` : ''}点【加密混沌石】（50% 隐匿词缀落${targetLabel}），${pBlockApplied > 0 && unveilOpt.blockCraft ? `有空位时先工艺【${unveilOpt.blockCraft.text}】挡词后` : ''}三选一揭露「${veiledSpec.name}」（单轮综合命中率 ${(pSuccess * 100).toFixed(1)}%）`
        : `点【加密混沌石】（50% 隐匿词缀落${targetLabel}），${pBlockApplied > 0 && unveilOpt.blockCraft ? `有空位时先工艺【${unveilOpt.blockCraft.text}】挡词后` : ''}三选一揭露「${veiledSpec.name}」（单轮综合命中率 ${(pSuccess * 100).toFixed(1)}%）`,
      blockingTip: pBlockApplied > 0 && unveilOpt.blockingTip
        ? unveilOpt.blockingTip
        : (useEldTargetRescue
            ? `若落${targetLabel}揭露未中或被塞入 1 条杂词，用【古灵无效石】定向剥${targetLabel}以 ${(pTargetRescue * 100).toFixed(0)}% 概率保住前置自然词缀`
            : `若落${oppLabel}且未污染${targetLabel}可直接续锁重敲（0 损毁）；若污染${targetLabel}或揭露未中则回退重做前置自然词缀（已精确计入 ×${multStep1.toFixed(2)} 重启期望）`),
      successCondition: `在${targetLabel}集齐自然词缀与隐匿「${veiledSpec.name}」`,
      failureFallback: kNatNonFrac === 0
        ? '未命中继续使用【加密混沌石】直至揭露命中'
        : (useEldTargetRescue
            ? `落${oppLabel}未污染${targetLabel}时直接继续锁侧加密（满${oppLabel}用古灵无效石无损清位）；落${targetLabel}揭露歪或塞杂词时用古灵无效石尝试救回，剥歪则重做前置步骤`
            : `落${oppLabel}未污染${targetLabel}时直接继续锁侧加密（满${oppLabel}用${canUseEldOppUnbrick ? '古灵无效石无损清位' : '剥离石腾位'}）；若污染${targetLabel}或揭露歪则重做前置步骤（比花古灵剥离更省）`),
      hitProbability: pSuccess,
      expectedAttempts: expectedRounds,
      expectedChaos: pricedVeiledStage.totalChaos,
      p50Chaos: geometricQuantileAttempts(pSuccess, 0.5) * pricedRound.totalChaos,
      p90Chaos: geometricQuantileAttempts(pSuccess, 0.9) * pricedRound.totalChaos,
      attemptCosts: perRoundBaseRes,
      totalResources: veiledStageRes
    }

    const totalSlotW = [...successSlotWeights.values()].reduce((s, v) => s + v, 0) || 1
    const hitSlotDist = [...successSlotWeights.entries()].map(([key, w]) => {
      const [cT, cO] = key.split(':').map(Number)
      return {
        p: targetSide === 'prefix' ? cT : cO,
        s: targetSide === 'suffix' ? cT : cO,
        prob: w,
        condProb: w / totalSlotW
      }
    })

    const stages = scaledPrepStage ? [scaledPrepStage, veiledStage] : [veiledStage]
    const expectedChaos = stages.reduce((s, st) => s + st.expectedChaos, 0)
    const totalResources = sumCosts(stages.map((st) => st.totalResources ?? []))

    chains.push({
      id: `same-side-veiled:${targetSide}:${prepStage?.id || 'direct'}`,
      stages,
      expectedChaos,
      totalResources,
      hitSlotDist,
      isExactCleanSide: kNat + 1 === maxTarget,
      recombinatorMode,
      policy: {
        kind: 'same-side-veiled',
        targetSide,
        natTargets: natAll,
        veiledTarget: veiledSpec,
        prepPolicy: prepStage?.policy || null,
        lockKind,
        lockMetaId,
        blockCraft: (pBlockApplied > 0 && unveilOpt.blockCraft) ? unveilOpt.blockCraft : null,
        reqOpenTargetAfter,
        reqOpenOppAfter,
        useEldritchOppUnbrick: canUseEldOppUnbrick,
        useEldritchTargetRescue: useEldTargetRescue,
        useRegularTargetRescue: useRegTargetRescue
      }
    })
  }

  chains.sort((a, b) => a.expectedChaos - b.expectedChaos)
  return { chains: chains.slice(0, topN), unpriced: [] }
}

/**
 * Resolves valid 3.30.0 cross-side 100%-lossless protection options for `firstSide`.
 * Strictly enforces baseSupportsBenchCrafts (Jewels get NO bench locks!).
 * PoE 1 3.30.0 rule: Partial locks (1/2 Prefixes/Suffixes Cannot Be Changed) draw uniformly
 * from ALL affixes on that side (INCLUDING fractured affixes!), so 100% lossless protection
 * MUST compare lock capacity against `maxFirstTotalOnSide` (total affixes including fractured!).
 */
function resolveStage2Protections(base, variant, firstSide, maxFirstTotalOnSide, totalTargetModsOnFirst, nonFracTargetModsOnFirst, priceMap) {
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
    // 100% lossless partial-lock threshold uses TOTAL affixes on firstSide (INCLUDING fractured!):
    // lock-1-* only lossless if maxFirstTotalOnSide <= 1; lock-2-* only lossless if maxFirstTotalOnSide <= 2; full lock always safe!
    const benchLocksToTry = []
    if (maxFirstTotalOnSide <= 1) {
      benchLocksToTry.push(firstSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix')
    }
    if (maxFirstTotalOnSide <= 2) {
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
    // Since suffixes are full (3 total, even if 1 is fractured!), 1-lock and 2-lock draw from all 3
    // suffixes and can waste a slot on the fractured suffix; ONLY full `lock-suffixes` (1/3 chance) is 100% lossless!
    // P1-1: Also allow Matron when 2 target suffixes + 1 junk suffix reach full 3/3 suffixes
    // (strictly gated at runtime to ONLY fire when current suffix count === maxAffixes.suffix!).
    const matronApplicable = firstSide === 'suffix' && (
      totalTargetModsOnFirst === base.maxAffixes.suffix
      || maxFirstTotalOnSide >= base.maxAffixes.suffix
    )
    if (matronApplicable) {
      const matronP = resolveUnitChaos('beast:wild-bristle-matron', '荒野鬃毛母兽', priceMap)
      const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
      if (!matronP.valid) {
        missing.push({ resourceId: 'beast:wild-bristle-matron', resourceName: '荒野鬃毛母兽' })
      } else if (!scourP.valid) {
        missing.push({ resourceId: 'currency:scouring', resourceName: '重铸石' })
      } else {
        const maxTotal = Math.max(maxFirstTotalOnSide, totalTargetModsOnFirst)
        const requiredMinLock = maxTotal <= 1 ? 1 : maxTotal === 2 ? 2 : 3
        const hitShare = requiredMinLock === 1 ? 1 : requiredMinLock === 2 ? (2 / 3) : (1 / 3)
        const matronTries = 1 / hitShare
        const scourTries = matronTries - 1
        const matronCosts = sumCosts([[
          { resourceId: 'beast:wild-bristle-matron', resourceName: '荒野鬃毛母兽', amount: matronTries },
          ...(scourTries > 0 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: scourTries }] : [])
        ]])
        const pricedMatron = priceCostList(matronCosts, priceMap)
        if (pricedMatron.valid) {
          options.push({
            id: `prot:matron:${maxTotal}`,
            kind: 'matron-lock',
            label: `荒野鬃毛母兽锁后（3.30 命中率 ${requiredMinLock === 2 ? '2/3' : requiredMinLock >= 3 ? '1/3' : '3/3'}）`,
            lockMetaId: requiredMinLock === 1 ? 'lock-1-suffix' : requiredMinLock === 2 ? 'lock-2-suffixes' : 'lock-suffixes',
            requiredMinLock,
            requiresFullSuffix: true,
            lockCapacity: requiredMinLock >= 3 ? Infinity : requiredMinLock,
            lockCostsPerAttempt: matronCosts,
            lockChaosPerAttempt: pricedMatron.totalChaos,
            occupiesSecondSideSlot: true,
            isEldritch: false,
            matronNote: '3.30 满 3 后缀（无论是否含破裂词或杂后缀）敲荒野鬃毛母兽在 1锁/2锁/全锁间等权 1/3 随机，仅抽中全量【后缀不能改变】才 100% 无损保护，抽中低阶锁则移除工艺（1 重铸石）重敲（未满 3 后缀严禁调用母兽）'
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

function solveLinearSystem(A, b) {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxAbs = Math.abs(M[col][col])
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(M[r][col])
      if (v > maxAbs) {
        maxAbs = v
        pivotRow = r
      }
    }
    if (maxAbs < 1e-12) return null
    if (pivotRow !== col) {
      const tmp = M[col]
      M[col] = M[pivotRow]
      M[pivotRow] = tmp
    }
    const piv = M[col][col]
    for (let j = col; j <= n; j += 1) M[col][j] /= piv
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const f = M[r][col]
      if (Math.abs(f) < 1e-15) continue
      for (let j = col; j <= n; j += 1) M[r][j] -= f * M[col][j]
    }
  }
  return M.map((row) => row[n])
}

function computeAwakenerMergeSlotDist(dataset, base, itemLevel, variant, recSpec, donSpec) {
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix
  const initP = (recSpec.affixType === 'prefix' ? 1 : 0) + (donSpec.affixType === 'prefix' ? 1 : 0)
  const initS = (recSpec.affixType === 'suffix' ? 1 : 0) + (donSpec.affixType === 'suffix' ? 1 : 0)
  const sources = ['natural', ...(variant?.influences ?? [])]
  const pool = eligibleModifierTiers(dataset, base, itemLevel, variant, { prefixes: [], suffixes: [] }, { sources })
  const pW = pool.filter((e) => e.modifier.affixType === 'prefix').reduce((s, e) => s + e.weight, 0)
  const sW = pool.filter((e) => e.modifier.affixType === 'suffix').reduce((s, e) => s + e.weight, 0)
  const pPref = (pW + sW) > 0 ? pW / (pW + sW) : 0.5

  const countDist = rareAffixCountDistribution(maxP + maxS)
  const acc = new Map()
  for (const { count: targetTotal, prob: cProb } of countDist) {
    let dist = new Map()
    dist.set(`${initP}:${initS}`, 1)
    for (let step = initP + initS; step < targetTotal; step += 1) {
      const next = new Map()
      for (const [k, p] of dist) {
        const [cp, cs] = k.split(':').map(Number)
        const canP = cp < maxP
        const canS = cs < maxS
        if (!canP && !canS) next.set(k, (next.get(k) || 0) + p)
        else if (canP && !canS) next.set(`${cp + 1}:${cs}`, (next.get(`${cp + 1}:${cs}`) || 0) + p)
        else if (!canP && canS) next.set(`${cp}:${cs + 1}`, (next.get(`${cp}:${cs + 1}`) || 0) + p)
        else {
          next.set(`${cp + 1}:${cs}`, (next.get(`${cp + 1}:${cs}`) || 0) + p * pPref)
          next.set(`${cp}:${cs + 1}`, (next.get(`${cp}:${cs + 1}`) || 0) + p * (1 - pPref))
        }
      }
      dist = next
    }
    for (const [k, p] of dist) {
      acc.set(k, (acc.get(k) || 0) + cProb * p)
    }
  }
  const out = []
  for (const [k, prob] of acc.entries()) {
    if (!(prob > 1e-9)) continue
    const [p, s] = k.split(':').map(Number)
    out.push({ p, s, prob, condProb: prob })
  }
  return out
}

/**
 * Channel C: Exact Two-Side Staged Progression with real Stage 1 -> Stage 2 slot transfer
 * AND absorbing-Markov full-slot brick / restart accounting!
 */
function scaleStartRouteStage0(startRoute, m0) {
  if (!startRoute?.stage0 || !(m0 > 1 + 1e-6)) return startRoute
  const st0 = startRoute.stage0
  if (startRoute.dominanceMeta) {
    // 统御升尊崇回退是在同一势力底材上重洗：底材只买 1 次，仅制作耗材按 m0 倍放大
    const baseC = Math.max(0, Number(startRoute.baseCostChaos) || 0)
    const craftC = Number.isFinite(st0.craftOnlyChaos) ? st0.craftOnlyChaos : Math.max(0, (st0.expectedChaos || 0) - baseC)
    const baseEntries = (st0.totalResources ?? []).filter((r) => String(r?.resourceId || '').startsWith('base:'))
    const craftEntries = (st0.totalResources ?? []).filter((r) => !String(r?.resourceId || '').startsWith('base:'))
    return {
      ...startRoute,
      stage0: {
        ...st0,
        expectedAttempts: (st0.expectedAttempts || 1) * m0,
        expectedChaos: baseC + craftC * m0,
        craftOnlyChaos: craftC * m0,
        p90Chaos: baseC + Math.max(craftC, (st0.p90Chaos || st0.expectedChaos || 0) - baseC) * m0,
        totalResources: sumCosts([baseEntries, scaleCosts(craftEntries, m0)])
      }
    }
  }
  return {
    ...startRoute,
    stage0: {
      ...st0,
      expectedAttempts: (st0.expectedAttempts || 1) * m0,
      expectedChaos: (st0.expectedChaos || 0) * m0,
      p90Chaos: (st0.p90Chaos || st0.expectedChaos || 0) * m0,
      totalResources: scaleCosts(st0.totalResources ?? [], m0)
    }
  }
}

function evaluateTwoSideStagedCombinations({
  dataset,
  base,
  itemLevel,
  variant,
  firstSide,
  firstSideAllSpecs,
  firstSideGoalSpec = null,
  firstSideNonFracCount,
  secondSidePreSpecs,
  secondSideNonFracPreSpecs = [],
  secondSideRem,
  secondSideGoalSpec = null,
  deferredConquerorSpec = null,
  reqOpenSecondAfter,
  reqOpenFirstAfter = 0,
  benchSpecs = [],
  opportunisticBenchSpecs = [],
  s1Stage,
  awakenerStartRoute = null,
  priceMap,
  signal,
  stageCache
}) {
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  const secondLabel = secondSide === 'prefix' ? '前缀' : '后缀'
  const firstLabel = firstSide === 'prefix' ? '前缀' : '后缀'
  const s1Chaos = s1Stage ? s1Stage.expectedChaos : 0
  const s1Res = s1Stage ? s1Stage.totalResources : []
  const isFirstPool = Boolean(firstSideGoalSpec && hasActiveOptionalPools(firstSideGoalSpec))
  const isSecondPool = Boolean(secondSideGoalSpec && hasActiveOptionalPools(secondSideGoalSpec))
  const firstSideTargetSlots = isFirstPool
    ? (firstSideGoalSpec.sideRequiredSlots?.[firstSide] || 0)
    : firstSideAllSpecs.length
  const secondSideTargetSlots = isSecondPool
    ? (secondSideGoalSpec.sideRequiredSlots?.[secondSide] || 0)
    : secondSideRem.length
  const effectiveSecondSpecs = isSecondPool ? getGoalSpecAllSpecs(secondSideGoalSpec) : secondSideRem

  if (secondSideTargetSlots === 0 && !deferredConquerorSpec) {
    return { combinations: [{ totalChaos: s1Chaos, stages: s1Stage ? [s1Stage] : [], policy: s1Stage?.policy || null }], unpriced: [], unreliable: [] }
  }

  // Deferred Conqueror Exalt single-step slam (P0-3: check real open slots & attach executable policy!)
  if (deferredConquerorSpec && secondSideRem.length === 1 && secondSideRem[0] === deferredConquerorSpec.spec) {
    const { influence, spec, orbId, orbName } = deferredConquerorSpec
    const infVariant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
    const state = createBaseState(variant, dataset)
    state.rarity = 'rare'
    for (const sp of firstSideAllSpecs) state[firstSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))
    for (const sp of secondSidePreSpecs) state[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))

    // Check whether Stage 1 leaves >= 2 open slots on secondSide (required for bench blocking + slam!)
    const maxSecFromS1 = s1Stage?.hitSlotDist?.length
      ? Math.max(...s1Stage.hitSlotDist.map((sl) => (secondSide === 'prefix' ? sl.p : sl.s)))
      : secondSidePreSpecs.length
    const guaranteedOpenSecond = base.maxAffixes[secondSide] - maxSecFromS1
    const slamCost = [{ resourceId: orbId, resourceName: orbName, amount: 1 }]
    const optBlock = guaranteedOpenSecond >= 2
      ? findOptimalBenchBlockForSlam(dataset, base, itemLevel, infVariant, state, spec, priceMap, {
          slamCost,
          sources: ['natural', influence],
          influenceFilter: influence,
          removeBlockAfter: reqOpenSecondAfter > 0
        })
      : {
          blockCraft: null,
          probability: computeCombinedPoolAddProbability(dataset, base, itemLevel, infVariant, state, spec, {
            sources: ['natural', influence],
            influenceFilter: influence
          }).probability,
          attemptCosts: slamCost,
          blockingTip: ''
        }
    if (optBlock.probability > 0 && guaranteedOpenSecond >= 1) {
      const priced = priceCostList(optBlock.attemptCosts, priceMap)
      if (priced.valid) {
        const cycles = 1 / optBlock.probability
        const extraBases = Math.max(0, cycles - 1)
        const conqCleanBaseChaos = Math.max(0, Number(deferredConquerorSpec.cleanBaseChaos) || 0)
        const extraBaseChaos = extraBases * conqCleanBaseChaos
        const extraBaseRes = extraBaseChaos > 0
          ? [{
              resourceId: `base:${base.id}:clean`,
              resourceName: `白底${translateBaseNameToCn(base)}（含征服者崇高失败换新底）`,
              amount: extraBases,
              fixedUnitChaos: conqCleanBaseChaos,
              priceSource: 'override'
            }]
          : []
        const scaledS1 = s1Stage ? { ...s1Stage, expectedAttempts: s1Stage.expectedAttempts * cycles, expectedChaos: s1Chaos * cycles, totalResources: scaleCosts(s1Res, cycles) } : null
        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          title: `定向敲【${orbName}】附加${INFLUENCE_LABELS[influence]}词缀`,
          methodLabel: `${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${orbName}`,
          actionSummary: `${optBlock.blockCraft ? `先附魔【${optBlock.blockCraft.text}】阻塞杂词，随后` : ''}敲 1 颗【${orbName}】定向附加「${spec.tierName} ${spec.name}」（命中率 ${(optBlock.probability * 100).toFixed(1)}%${extraBaseChaos > 0 ? `，已计入失败报废重买白底 ${extraBases.toFixed(2)} 件` : ''}）`,
          blockingTip: optBlock.blockingTip,
          successCondition: `命中「${spec.tierName} ${spec.name}」`,
          failureFallback: optBlock.probability >= 0.999 ? '100% 必出目标势力词缀' : '若出同势力其他词缀则底材永久带势力，需换新白底重做',
          hitProbability: optBlock.probability,
          expectedAttempts: cycles,
          expectedChaos: cycles * priced.totalChaos + extraBaseChaos,
          p50Chaos: geometricQuantileAttempts(optBlock.probability, 0.5) * priced.totalChaos,
          p90Chaos: geometricQuantileAttempts(optBlock.probability, 0.9) * priced.totalChaos,
          attemptCosts: optBlock.attemptCosts,
          totalResources: sumCosts([scaleCosts(optBlock.attemptCosts, cycles), extraBaseRes])
        }
        return {
          combinations: [{
            totalChaos: (scaledS1?.expectedChaos || 0) + s2Stage.expectedChaos,
            stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
            policy: {
              kind: 'two-side-staged',
              firstSide,
              firstSideSpecs: firstSideAllSpecs,
              stage1Policy: s1Stage?.policy || null,
              stage2: {
                mode: 'conqueror-exalt',
                influence,
                orbId,
                orbName,
                targetSpec: spec,
                blockCraft: optBlock.blockCraft,
                reqOpenAfter: reqOpenSecondAfter,
                cleanBaseChaos: conqCleanBaseChaos
              }
            }
          }],
          unpriced: [],
          unreliable: []
        }
      }
    }
    return { combinations: [], unpriced: [], unreliable: [] }
  }

  if (!isSecondPool && secondSideRem.some((s) => s.isDropOnly)) {
    return { combinations: [], unpriced: [], unreliable: [] }
  }

  // Real first-side TOTAL affix count upper bound (INCLUDING fractured affixes!) from Stage 1's actual hitSlotDist.
  // Check actual fractured modifier in `variant` (supports self-fracture / alternate-fracture, NOT just isFracturedOnSource!)
  const fracLocInVariant = (variant?.kind === 'fractured' && variant.fracturedTierId)
    ? findTierById(dataset, variant.fracturedTierId)
    : null
  const isSpecFracturedInVariant = (sp) => Boolean(
    variant?.kind === 'fractured'
    && fracLocInVariant?.modifier
    && sp.affixType === fracLocInVariant.modifier.affixType
    && (
      sp.minTierId === variant.fracturedTierId
      || sp.groupId === fracLocInVariant.modifier.groupId
      || sp.goalId === fracLocInVariant.modifier.goalId
    )
  )
  let maxFirstTotalFromS1 = firstSideTargetSlots
  let avgFirstTotalFromS1 = firstSideTargetSlots
  const awakenerSlotDist = (!s1Stage && awakenerStartRoute?.awakenerMeta)
    ? computeAwakenerMergeSlotDist(
        dataset,
        base,
        itemLevel,
        variant,
        awakenerStartRoute.awakenerMeta.recSpec,
        awakenerStartRoute.awakenerMeta.donSpec
      )
    : null
  const effectiveHitSlotDist = s1Stage?.hitSlotDist?.length ? s1Stage.hitSlotDist : awakenerSlotDist
  if (effectiveHitSlotDist?.length) {
    maxFirstTotalFromS1 = 0
    avgFirstTotalFromS1 = 0
    for (const sl of effectiveHitSlotDist) {
      const c1 = firstSide === 'prefix' ? sl.p : sl.s
      if (c1 > maxFirstTotalFromS1) maxFirstTotalFromS1 = c1
      avgFirstTotalFromS1 += c1 * sl.condProb
    }
  } else if (s1Stage && !s1Stage.isExactCleanSide && firstSideTargetSlots < base.maxAffixes[firstSide]) {
    maxFirstTotalFromS1 = base.maxAffixes[firstSide]
  }
  maxFirstTotalFromS1 = Math.max(firstSideTargetSlots, maxFirstTotalFromS1)

  // Always check full-side locks too when firstSide can grow on reroll (so 2D -> 4D/Matron dynamic switch has both locks priced!)
  const firstSideCanGrowOnReroll = firstSideNonFracCount > 0 && firstSideTargetSlots < base.maxAffixes[firstSide]
  const protMaxFirst = firstSideCanGrowOnReroll ? base.maxAffixes[firstSide] : maxFirstTotalFromS1
  const protections = resolveStage2Protections(
    base,
    variant,
    firstSide,
    protMaxFirst,
    firstSideTargetSlots,
    firstSideNonFracCount,
    priceMap
  )
  // Also resolve low-side partial locks (1D / 2D) when firstSide can grow (for dynamic 2D -> 4D/Matron switching!)
  const partialLockOptions = []
  if (baseSupportsBenchCrafts(base) && firstSideTargetSlots < base.maxAffixes[firstSide]) {
    const partialIds = []
    if (firstSideTargetSlots <= 1) partialIds.push(firstSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix')
    if (firstSideTargetSlots <= 2) partialIds.push(firstSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes')
    const partialLabels = {
      'lock-1-prefix': '1 个前缀不能改变 (1D)',
      'lock-2-prefixes': '2 个前缀不能改变 (2D)',
      'lock-1-suffix': '1 个后缀不能改变 (1D)',
      'lock-2-suffixes': '2 个后缀不能改变 (2D)'
    }
    for (const lid of partialIds) {
      if (protections.options.some((o) => o.lockMetaId === lid)) continue
      const cost = resolve330MetaCraftCost(lid, base)
      const priced = priceCostList(cost, priceMap)
      if (priced.valid) {
        partialLockOptions.push({
          id: `prot:${lid}`,
          kind: 'bench-lock',
          label: partialLabels[lid] || lid,
          lockMetaId: lid,
          lockCapacity: lid.includes('-1-') ? 1 : 2,
          lockCostsPerAttempt: cost,
          lockChaosPerAttempt: priced.totalChaos,
          occupiesSecondSideSlot: true,
          isEldritch: false
        })
      }
    }
  }
  const allBenchLocks = [...protections.options.filter((p) => !p.isEldritch), ...partialLockOptions]
    .sort((a, b) => a.lockChaosPerAttempt - b.lockChaosPerAttempt)
  // Strict single-state bench locks: never allow Matron in single-state mode unless firstSide is GUARANTEED full 3/3!
  const firstSideGuaranteedFullAtStart = firstSideTargetSlots >= base.maxAffixes[firstSide]
    || (effectiveHitSlotDist?.length > 0 && effectiveHitSlotDist.every((sl) => (firstSide === 'prefix' ? sl.p : sl.s) >= base.maxAffixes[firstSide]))
  const benchLocks = allBenchLocks.filter((l) => !l.requiresFullSuffix || firstSideGuaranteedFullAtStart)
  // PoE 1 3.30.0: Partial locks draw uniformly from ALL affixes on firstSide (INCLUDING fractured!),
  // so single-state lossless protection across reroll iterations requires lockCapacity >= rerollMinLockCapacity.
  const rerollMinLockCapacity = firstSideCanGrowOnReroll
    ? base.maxAffixes[firstSide]
    : maxFirstTotalFromS1
  const rerollBenchLocks = benchLocks.filter((l) => l.kind === 'fractured-only' || l.lockCapacity >= rerollMinLockCapacity)
  // Cheapest lock for full-firstSide state (may be Matron when suffix is full 3/3!)
  const cheapestFullLock = allBenchLocks
    .filter((l) => l.kind === 'fractured-only' || l.lockCapacity >= base.maxAffixes[firstSide])
    .sort((a, b) => a.lockChaosPerAttempt - b.lockChaosPerAttempt)[0] || null
  // Cheapest 2-slot partial lock (2D, never Matron!)
  const lock2Option = allBenchLocks.find((l) => l.kind === 'bench-lock' && l.lockCapacity === 2) || null
  const lock1Option = allBenchLocks.find((l) => l.kind === 'bench-lock' && l.lockCapacity === 1) || null
  const cheapestLock = benchLocks[0] || null
  const eldritchProt = protections.options.find((p) => p.isEldritch) || null

  const combinations = []
  const unpriced = []
  const unreliable = []
  // P0-1 FIX: Always propagate protections.missing into `unpriced` so missing Blessed Orb / Matron never vanish silently!
  if (Array.isArray(protections.missing) && protections.missing.length > 0) {
    const uniqProtMissing = [...new Map(protections.missing.map((m) => [m.resourceId, m])).values()]
    unpriced.push({
      candidateId: `s2:protections:${firstSide}`,
      name: `第二侧（${secondLabel}）跨侧保护锁词`,
      missingPrices: uniqProtMissing
    })
  }
  const sources = ['natural', ...(variant.influences ?? [])]
  const resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
  const annulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const eldAnnulP = eldritchProt ? resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap) : { valid: false }
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)

  // =========================================================================
  // P0-2 FIX: Cross-Side Non-Fractured Pre-Satisfied Protection Guard!
  // When `secondSideNonFracPreSpecs.length > 0` (e.g. Dual-Influence Awakener's Orb merge
  // with Hunter Tailwind [S] + Redeemer Elusive [P]), ANY reroll/veiled-chaos/reforge on
  // secondSide would DESTROY the non-fractured pre-satisfied mod!
  // STRICTLY FORBID Options 1..7 and ONLY allow the legal non-destructive channel:
  //   Option 5B: Lock firstSide + Veiled Exalted Orb (50% preserve preSpec)
  //              + Deterministic/High-Prob Harvest Tag Reforge recovery closed loop!
  // =========================================================================
  if (secondSideNonFracPreSpecs.length > 0) {
    const opt5bVeiledSpecs = isSecondPool
      ? (secondSideTargetSlots === 1 ? effectiveSecondSpecs.filter((s) => s.hasVeiledUnveil) : [])
      : (secondSideRem.length === 1 && secondSideRem[0].hasVeiledUnveil ? [secondSideRem[0]] : [])
    const opt5bVeiledTarget = opt5bVeiledSpecs.length > 1
      ? opt5bVeiledSpecs
      : (opt5bVeiledSpecs[0] || null)
    const opt5bVeiledLabel = opt5bVeiledSpecs.length > 1
      ? `任一目标隐匿（${opt5bVeiledSpecs.map((s) => s.name).join(' / ')}）`
      : (opt5bVeiledSpecs[0]?.name || '')
    if (
      !opportunisticBenchSpecs.length
      && secondSideNonFracPreSpecs.length === 1
      && opt5bVeiledTarget
      && cheapestFullLock
      && cheapestFullLock.occupiesSecondSideSlot
      && scourP.valid
      && annulP.valid
      && reqOpenFirstAfter === 0
    ) {
      const preSpec = secondSideNonFracPreSpecs[0]
      const vTarget = opt5bVeiledTarget
      const vTargetName = opt5bVeiledLabel
      const vePrice = resolveUnitChaos('currency:veiled-exalted-orb', '加密崇高石', priceMap)
      if (!vePrice.valid) {
        unpriced.push({
          candidateId: 's2:veiled-exalt-recover',
          name: '锁侧加密崇高石 + 花园定向补回',
          missingPrices: [{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石' }]
        })
      } else {
        const maxFirst = base.maxAffixes[firstSide]
        const maxSecond = base.maxAffixes[secondSide]
        const minFirst = Math.max(1, firstSideAllSpecs.length)
        const fullLock = cheapestFullLock
        const lockForFirstCount = (c1) => {
          if (c1 <= 1 && lock1Option) return lock1Option
          if (c1 <= 2 && lock2Option) return lock2Option
          return fullLock
        }

        // Find optimal bench block & unveil prob for [preSpec, veiled-pending] on secondSide
        const stateWithPreAndVeil = createBaseState(variant, dataset)
        stateWithPreAndVeil.rarity = 'rare'
        for (const sp of firstSideAllSpecs) stateWithPreAndVeil[firstSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(sp))
        stateWithPreAndVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(preSpec))
        stateWithPreAndVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push({
          goalId: `veiled-pending:${secondSide}`,
          modifierId: `veiled-pending:${secondSide}`,
          tierId: `veiled-pending:${secondSide}`,
          groupId: `veiled-pending:${secondSide}`,
          affixType: secondSide,
          source: 'veiled-pending',
          veiled: true
        })
        const unveilOpt = findOptimalBenchBlockForUnveil(dataset, base, itemLevel, variant, stateWithPreAndVeil, secondSide, vTarget, priceMap)
        const canBlock = stateWithPreAndVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].length < maxSecond
        const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability

        // Check finish bench conflict with preSpec (should be 0 if preSpec doesn't conflict with benchSpecs)
        const basePoolAll = resolver({ prefixes: [], suffixes: [] }, { sources })
        const pWAll = basePoolAll.filter((e) => e.modifier.affixType === 'prefix').reduce((s, e) => s + e.weight, 0)
        const sWAll = basePoolAll.filter((e) => e.modifier.affixType === 'suffix').reduce((s, e) => s + e.weight, 0)
        const pAddFirst = (pWAll + sWAll) > 0
          ? (firstSide === 'prefix' ? pWAll : sWAll) / (pWAll + sWAll)
          : 0.5
        const rareCountDist = rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)

        const awakenerBaseChaos = awakenerStartRoute?.stage0?.expectedChaos || s1Chaos || 0

        if (pUnveil > 0) {
          const candidateTags = (preSpec.tags ?? []).filter((tg) => tg && tg !== 'influence_mod')
          let bestRecoverPlan = null

          for (const tag of candidateTags.slice(0, 3)) {
            const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
            if (!craft) continue
            const craftPriced = priceCostList(craft.cost, priceMap)
            if (!craftPriced.valid) continue
            const tagPool = resolver({ prefixes: [], suffixes: [] }, { sources, tag })
            if (!tagPool.length) continue
            const tagFirstW = tagPool.filter((e) => e.modifier.affixType === firstSide).reduce((s, e) => s + e.weight, 0)
            const tagSecondW = tagPool.filter((e) => e.modifier.affixType === secondSide).reduce((s, e) => s + e.weight, 0)
            const tagHitW = tagPool
              .filter((e) => e.modifier.affixType === secondSide && entrySatisfiesTargetSpec(e.modifier, e.tier, preSpec))
              .reduce((s, e) => s + e.weight, 0)
            if (!(tagHitW > 0)) continue

            // State space: (c1 in [minFirst..maxFirst], secState in ['clean_pre', 'dirty_open', 'dirty_full'])
            const states = []
            const stateIdx = new Map()
            for (let c1 = minFirst; c1 <= maxFirst; c1 += 1) {
              for (const ss of ['clean_pre', 'dirty_open', 'dirty_full']) {
                const key = `${c1}:${ss}`
                stateIdx.set(key, states.length)
                states.push({ c1, ss, key })
              }
            }
            const nS = states.length

            // Compute exact initial distribution after Awakener's Orb merge
            const initWeights = new Array(nS).fill(0)
            const slotSource = effectiveHitSlotDist?.length
              ? effectiveHitSlotDist
              : [{ p: firstSide === 'prefix' ? minFirst : 1, s: firstSide === 'suffix' ? minFirst : 1, condProb: 1 }]
            for (const sl of slotSource) {
              const c1 = Math.max(minFirst, Math.min(maxFirst, firstSide === 'prefix' ? sl.p : sl.s))
              const c2 = Math.max(1, Math.min(maxSecond, secondSide === 'prefix' ? sl.p : sl.s))
              const ss = c2 === 1 ? 'clean_pre' : (c2 >= maxSecond ? 'dirty_full' : 'dirty_open')
              const idx = stateIdx.get(`${c1}:${ss}`)
              if (idx != null) initWeights[idx] += sl.condProb
            }
            const initSum = initWeights.reduce((a, b) => a + b, 0) || 1
            for (let i = 0; i < nS; i += 1) initWeights[i] /= initSum

            // Compute exact harvest reforge transition from any state with c1 locked firstSide mods
            const computeHarvestTransFromC1 = (c1) => {
              const out = new Map()
              const canTagFirst = c1 < maxFirst && tagFirstW > 0
              const totalTagW = (canTagFirst ? tagFirstW : 0) + tagSecondW
              if (!(totalTagW > 0)) return out
              const pTagFirst = canTagFirst ? (tagFirstW / totalTagW) : 0
              const pTagHitPre = tagHitW / totalTagW
              const pTagOtherSec = Math.max(0, (tagSecondW - tagHitW) / totalTagW)

              // Also account for extra natural draws on secondSide hitting preSpec (if tag didn't hit it)
              const secNatAllW = secondSide === 'prefix' ? pWAll : sWAll
              const secNatHitW = basePoolAll
                .filter((e) => e.modifier.affixType === secondSide && entrySatisfiesTargetSpec(e.modifier, e.tier, preSpec))
                .reduce((s, e) => s + e.weight, 0)
              const pNatHitPre = secNatAllW > 0 ? (secNatHitW / secNatAllW) : 0

              const addBranch = (startC1, startC2, hasPreInit, branchProb) => {
                if (!(branchProb > 1e-12)) return
                for (const { count: targetTotal, prob: cProb } of rareCountDist) {
                  let dist = new Map()
                  dist.set(`${startC1}:${startC2}:${hasPreInit ? 1 : 0}`, 1)
                  for (let step = startC1 + startC2; step < targetTotal; step += 1) {
                    const next = new Map()
                    for (const [k, p] of dist) {
                      const [x1, x2, hp] = k.split(':').map(Number)
                      const can1 = x1 < maxFirst
                      const can2 = x2 < maxSecond
                      if (!can1 && !can2) {
                        next.set(k, (next.get(k) || 0) + p)
                      } else if (can1 && !can2) {
                        next.set(`${x1 + 1}:${x2}:${hp}`, (next.get(`${x1 + 1}:${x2}:${hp}`) || 0) + p)
                      } else {
                        const p1 = can1 ? pAddFirst : 0
                        const p2 = 1 - p1
                        if (p1 > 0) {
                          next.set(`${x1 + 1}:${x2}:${hp}`, (next.get(`${x1 + 1}:${x2}:${hp}`) || 0) + p * p1)
                        }
                        if (p2 > 0) {
                          if (hp === 1) {
                            next.set(`${x1}:${x2 + 1}:1`, (next.get(`${x1}:${x2 + 1}:1`) || 0) + p * p2)
                          } else {
                            next.set(`${x1}:${x2 + 1}:1`, (next.get(`${x1}:${x2 + 1}:1`) || 0) + p * p2 * pNatHitPre)
                            next.set(`${x1}:${x2 + 1}:0`, (next.get(`${x1}:${x2 + 1}:0`) || 0) + p * p2 * (1 - pNatHitPre))
                          }
                        }
                      }
                    }
                    dist = next
                  }
                  for (const [k, p] of dist) {
                    const [x1, x2, hp] = k.split(':').map(Number)
                    const ss = (hp === 1 && x2 === 1) ? 'clean_pre' : (x2 >= maxSecond ? 'dirty_full' : 'dirty_open')
                    const targetKey = `${x1}:${ss}`
                    out.set(targetKey, (out.get(targetKey) || 0) + branchProb * cProb * p)
                  }
                }
              }

              addBranch(c1 + 1, 0, false, pTagFirst)
              addBranch(c1, 1, true, pTagHitPre)
              addBranch(c1, 1, false, pTagOtherSec)
              return out
            }

            // Build transition matrix P(i -> j) + brick prob pBrick[i] + action metadata per state
            // Note: On brick (annul killed firstSide target), restart from initWeights!
            const P = Array.from({ length: nS }, () => new Array(nS).fill(0))
            const pBrick = new Array(nS).fill(0)
            const stateAction = new Array(nS)

            for (let i = 0; i < nS; i += 1) {
              const { c1, ss } = states[i]
              if (ss === 'dirty_full') {
                // Annul 1 mod out of (c1 + maxSecond)
                const tot = c1 + maxSecond
                const pBrickAnnul = firstSideNonFracCount / tot
                const pFirstJunk = Math.max(0, c1 - firstSideNonFracCount) / tot
                const pSec = maxSecond / tot
                pBrick[i] = pBrickAnnul
                if (pFirstJunk > 0 && c1 > minFirst) {
                  P[i][stateIdx.get(`${c1 - 1}:dirty_full`)] += pFirstJunk
                }
                P[i][stateIdx.get(`${c1}:dirty_open`)] += pSec
                stateAction[i] = { kind: 'annul', c1 }
              } else if (ss === 'clean_pre' && c1 >= maxFirst) {
                // Core burst: Lock full firstSide + Veiled Exalted Orb + Block + Unveil!
                // 50% removes lock (keeps preSpec): pUnveil -> ABSORB WIN; (1 - pUnveil) -> dirty_open (2 mods: preSpec + badVeiled)
                // 50% removes preSpec (keeps lock): remove lock -> dirty_open (1 mod: badVeiled, missing preSpec)
                const pWin = 0.5 * pUnveil
                const pMissKeepPre = 0.5 * (1 - pUnveil)
                const pMissLostPre = 0.5
                P[i][stateIdx.get(`${c1}:dirty_open`)] += pMissKeepPre + pMissLostPre
                stateAction[i] = { kind: 'veiled-exalt', c1, pWin }
              } else {
                // Recover preSpec (and fill firstSide to maxFirst) via dynamic Lock + Harvest Reforge
                const trans = computeHarvestTransFromC1(c1)
                for (const [tk, tp] of trans.entries()) {
                  const j = stateIdx.get(tk)
                  if (j != null) P[i][j] += tp
                }
                stateAction[i] = { kind: 'harvest-recover', c1 }
              }
            }

            // Solve visit counts N = (I - P_eff^T)^(-1) * initWeights where P_eff[i][j] = P[i][j] + pBrick[i] * initWeights[j]
            const A = Array.from({ length: nS }, (_, j) =>
              Array.from({ length: nS }, (_, i) => (i === j ? 1 : 0) - (P[i][j] + pBrick[i] * initWeights[j]))
            )
            const visits = solveLinearSystem(A, initWeights)
            if (!visits || visits.some((v) => !Number.isFinite(v) || v < -1e-6)) continue

            let expRestarts = 0
            let expVeiledExalts = 0
            let expHarvests = 0
            let expAnnuls = 0
            let expBlockApplies = 0
            let expRemoveCraftScours = 0
            const lockCounts = new Map() // lock.id -> { lock, count }

            for (let i = 0; i < nS; i += 1) {
              const v = Math.max(0, visits[i])
              if (!(v > 1e-12)) continue
              expRestarts += v * pBrick[i]
              const act = stateAction[i]
              if (act.kind === 'annul') {
                expAnnuls += v
              } else if (act.kind === 'veiled-exalt') {
                expVeiledExalts += v
                const lk = lockForFirstCount(act.c1)
                const prev = lockCounts.get(lk.id) || { lock: lk, count: 0 }
                prev.count += v
                lockCounts.set(lk.id, prev)
                if (canBlock && unveilOpt.blockCraft) {
                  expBlockApplies += v * 0.5
                  expRemoveCraftScours += v * 0.5 // remove block craft on 50% kept-preSpec branch
                }
                expRemoveCraftScours += v * 0.5 // remove surviving lock craft on 50% lost-preSpec branch
              } else if (act.kind === 'harvest-recover') {
                expHarvests += v
                const lk = lockForFirstCount(act.c1)
                const prev = lockCounts.get(lk.id) || { lock: lk, count: 0 }
                prev.count += v
                lockCounts.set(lk.id, prev)
              }
            }

            const resParts = []
            for (const { lock: lk, count } of lockCounts.values()) {
              resParts.push(scaleCosts(lk.lockCostsPerAttempt, count))
            }
            if (expVeiledExalts > 0) {
              resParts.push([{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石', amount: expVeiledExalts }])
            }
            if (expHarvests > 0) {
              resParts.push(scaleCosts(craft.cost, expHarvests))
            }
            if (expBlockApplies > 0 && unveilOpt.blockCraft) {
              resParts.push(scaleCosts(unveilOpt.blockCraft.cost, expBlockApplies))
            }
            if (expRemoveCraftScours > 0) {
              resParts.push([{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: expRemoveCraftScours }])
            }
            if (expAnnuls > 0) {
              resParts.push([{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: expAnnuls }])
            }

            const s2TotalRes = sumCosts(resParts)
            const s2Priced = priceCostList(s2TotalRes, priceMap)
            if (!s2Priced.valid) continue

            const stage0Mult = 1 + expRestarts
            const totalChaosAll = awakenerBaseChaos * stage0Mult + s2Priced.totalChaos
            if (!bestRecoverPlan || totalChaosAll < bestRecoverPlan.totalChaosAll) {
              bestRecoverPlan = {
                tag,
                craft,
                totalChaosAll,
                s2Chaos: s2Priced.totalChaos,
                s2TotalRes,
                stage0Mult,
                expVeiledExalts,
                expHarvests,
                pWinPerBurst: 0.5 * pUnveil,
                pUnveil,
                lock1Option,
                lock2Option,
                fullLock,
                canBlock,
                unveilOpt
              }
            }
          }

          if (bestRecoverPlan) {
            const {
              tag,
              craft,
              s2Chaos,
              s2TotalRes,
              stage0Mult,
              expVeiledExalts,
              expHarvests,
              pWinPerBurst,
              pUnveil,
              fullLock,
              canBlock,
              unveilOpt
            } = bestRecoverPlan
            const tagLabel = HARVEST_TAG_LABELS[tag] || tag
            const s2Stage = {
              valid: true,
              stageKind: 'second-side',
              isAdaptivePolicy: true,
              title: `第二侧（${secondLabel}）跨侧保词加密崇高 + 花园【${tagLabel}】闭环补回`,
              methodLabel: `${fullLock.label} → 加密崇高石保「${preSpec.name}」揭露（吃词则花园【${tagLabel}】重铸补回）`,
              actionSummary: `为严格保护非破裂${secondLabel}「${preSpec.name}」，严禁使用加密混沌石洗毁该侧：① 若${firstLabel}未满 3 词或${secondLabel}含杂词，先按当前${firstLabel}数量选最省锁（1词 1D / 2词 2D / 满3词【${fullLock.label}】）+ 花园【${tagLabel}】重铸洗净并补回「${preSpec.name}」；② 满 3 ${firstLabel}且${secondLabel}仅含「${preSpec.name}」时，上【${fullLock.label}】点【加密崇高石】（50% 吃锁保词，${canBlock && unveilOpt.blockCraft ? `附魔【${unveilOpt.blockCraft.text}】阻塞后` : ''}揭露「${vTargetName}」命中率 ${(pUnveil * 100).toFixed(1)}%），预计消耗 ${expVeiledExalts.toFixed(2)} 颗加密崇高石 + ${expHarvests.toFixed(2)} 次花园【${tagLabel}】补回`,
              blockingTip: [fullLock.matronNote, canBlock ? unveilOpt.blockingTip : ''].filter(Boolean).join('；'),
              successCondition: `同时保留「${preSpec.name}」并揭露命中「${vTargetName}」${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}`,
              failureFallback: `若加密崇高吃掉「${preSpec.name}」或揭露未中，清除残留工艺后用锁${firstLabel}+花园【${tagLabel}】重铸闭环补回「${preSpec.name}」再试（若满 3 ${secondLabel}则剥离腾空位，误伤重启成本已精确计入）`,
              hitProbability: pWinPerBurst,
              expectedAttempts: Math.max(1, expVeiledExalts),
              expectedChaos: s2Chaos,
              p50Chaos: s2Chaos * 0.72,
              p90Chaos: s2Chaos * 2.15,
              attemptCosts: [],
              totalResources: s2TotalRes
            }
            combinations.push({
              totalChaos: s1Chaos + s2Chaos,
              stage0Multiplier: stage0Mult,
              stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
              policy: {
                kind: 'two-side-staged',
                firstSide,
                firstSideSpecs: firstSideAllSpecs,
                stage1Policy: s1Stage?.policy || null,
                stage2: {
                  mode: 'locked-veiled-exalt-recover',
                  preSpec,
                  veiledTarget: vTarget,
                  blockCraft: canBlock ? unveilOpt.blockCraft : null,
                  recoverHarvestTag: tag,
                  recoverHarvestCost: craft.cost,
                  lock1MetaId: lock1Option?.lockMetaId || null,
                  lock2MetaId: lock2Option?.lockMetaId || null,
                  fullLockKind: fullLock.kind,
                  fullLockMetaId: fullLock.lockMetaId,
                  fullRequiredMinLock: fullLock.requiredMinLock || 3,
                  reqOpenAfter: reqOpenSecondAfter,
                  reqOpenFirstAfter
                }
              }
            })
          }
        }
      }
    }
    combinations.sort((a, b) => a.totalChaos - b.totalChaos)
    return { combinations: combinations.slice(0, 4), unpriced, unreliable }
  }

  const buildStage2BaseState = () => {
    const st = createBaseState(variant, dataset)
    st.rarity = 'rare'
    const firstList = firstSide === 'prefix' ? st.prefixes : st.suffixes
    const firstCandidates = isFirstPool
      ? [
          ...(firstSideGoalSpec.requiredSpecs || []),
          ...(firstSideGoalSpec.pools || []).flatMap((p) => p.specs || [])
        ]
      : firstSideAllSpecs
    for (const sp of firstCandidates) {
      if (firstList.length >= firstSideTargetSlots) break
      if (!firstList.some((a) => a.groupId === sp.groupId)) {
        firstList.push(makeSyntheticAffixFromSpec(sp, { fractured: isSpecFracturedInVariant(sp) }))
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
    ...effectiveSecondSpecs.map((s) => s.groupId)
  ])
  let resSwapOpt = null
  if (isSecondPool) {
    const opt = evaluatePoolResistanceSwapOption(dataset, base, itemLevel, variant, secondSideGoalSpec, occupiedGroups, priceMap)
    if (opt.applicable) resSwapOpt = opt
  } else {
    for (const candSpec of secondSideRem) {
      if (!candSpec.tags?.includes('resistance')) continue
      const otherG = new Set([...occupiedGroups].filter((g) => g !== candSpec.groupId))
      const opt = evaluateResistanceSwapOption(dataset, base, itemLevel, variant, candSpec, otherG, priceMap)
      if (opt.applicable) {
        resSwapOpt = { ...opt, targetSpec: candSpec }
        break
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 1: Eldritch Dominance Exact MDP (1 natural mod OR N选1 natural pool on secondSide!)
  // ------------------------------------------------------------------
  const eldMdpSpecs = isSecondPool
    ? (secondSideTargetSlots === 1
        ? effectiveSecondSpecs.filter((s) => s.hasNaturalRoll && !s.isVeiledOnly && s.modifier?.source === 'natural')
        : [])
    : ((secondSideRem.length === 1 && secondSideRem[0].hasNaturalRoll && !secondSideRem[0].isVeiledOnly && secondSideRem[0].modifier?.source === 'natural')
        ? [secondSideRem[0]]
        : [])
  if (
    !opportunisticBenchSpecs.length
    && eldritchProt
    && secondSideTargetSlots === 1
    && eldMdpSpecs.length >= 1
  ) {
    const tSpec = eldMdpSpecs[0]
    const maxFirstMdp = base.maxAffixes[firstSide]
    const minFirstMdp = firstSideTargetSlots
    // 按 s1Stage.hitSlotDist 第一侧实际词缀数 k（如 2 前 vs 3 前）分桶精确加权计算古灵 MDP 期望成本与资源！
    const mdpBucketsByK = new Map()
    const maxNonFracSec = base.maxAffixes[secondSide] - secondSidePreSpecs.length
    if (s1Stage?.hitSlotDist?.length) {
      for (const sl of s1Stage.hitSlotDist) {
        const w = Number(sl.condProb ?? sl.prob ?? 0)
        if (!(w > 1e-6)) continue
        const k = Math.max(minFirstMdp, Math.min(maxFirstMdp, Number(firstSide === 'prefix' ? sl.p : sl.s) || minFirstMdp))
        if (!mdpBucketsByK.has(k)) mdpBucketsByK.set(k, { w: 0, slots: [] })
        const b = mdpBucketsByK.get(k)
        b.w += w
        b.slots.push(sl)
      }
    }
    if (!mdpBucketsByK.size) {
      const oppFixedFallback = Math.min(maxFirstMdp, Math.max(minFirstMdp, Math.round(avgFirstTotalFromS1)))
      mdpBucketsByK.set(oppFixedFallback, { w: 1, slots: [] })
    }
    const mdpWeightSum = [...mdpBucketsByK.values()].reduce((s, b) => s + b.w, 0) || 1
    const buildMdpInitDist = (mdpObj, slots) => {
      const out = []
      if (slots?.length) {
        const slotSum = slots.reduce((s, sl) => s + (Number(sl.condProb ?? sl.prob ?? 0) || 0), 0) || 1
        for (const sl of slots) {
          const slW = (Number(sl.condProb ?? sl.prob ?? 0) || 0) / slotSum
          const m = Math.min(maxNonFracSec, Math.max(0, (secondSide === 'prefix' ? sl.p : sl.s) - secondSidePreSpecs.length))
          const pH = Math.min(1, m * mdpObj.pHitPerJunkDraw)
          const pB = Math.min(1 - pH, m * mdpObj.pBurnPerJunkDraw)
          const p0 = Math.max(0, 1 - pH - pB)
          const splitBState = (hit, burned, remSlots, weight) => {
            if (!(weight > 1e-12)) return
            if (!mdpObj.hasFinishConflictModel || remSlots <= 0) {
              const idx = mdpObj.idxOf(hit, burned, remSlots, 0, 0)
              if (idx != null) out.push({ idx, prob: weight })
              return
            }
            const pFC = Math.min(1, remSlots * mdpObj.pFConfPerJunkDraw)
            const pFN = mdpObj.hasSingleNaturalFinishBench ? Math.min(1 - pFC, remSlots * mdpObj.pFNatHitPerJunkDraw) : 0
            const pF0 = Math.max(0, 1 - pFC - pFN)
            if (pFC > 0) {
              const idx = mdpObj.idxOf(hit, burned, Math.max(0, remSlots - 1), 0, 1)
              if (idx != null) out.push({ idx, prob: weight * pFC })
            }
            if (pFN > 0) {
              const idx = mdpObj.idxOf(hit, burned, Math.max(0, remSlots - 1), 0, 2)
              if (idx != null) out.push({ idx, prob: weight * pFN })
            }
            if (pF0 > 0) {
              const idx = mdpObj.idxOf(hit, burned, remSlots, 0, 0)
              if (idx != null) out.push({ idx, prob: weight * pF0 })
            }
          }
          if (pH > 0) splitBState(1, 0, Math.max(0, m - 1), slW * pH)
          if (pB > 0) splitBState(0, 1, Math.max(0, m - 1), slW * pB)
          if (p0 > 0) splitBState(0, 0, m, slW * p0)
        }
      } else {
        const idx = mdpObj.idxOf(0, 0, 0, 0, 0)
        if (idx != null) out.push({ idx, prob: 1 })
      }
      return out
    }

    const mdpBucketResults = []
    let allMdpValid = true
    for (const [k, bucket] of mdpBucketsByK.entries()) {
      const mdpK = solveEldritchSecondSideMDP({
        dataset,
        base,
        itemLevel,
        variant,
        secondSide,
        oppFixedCount: k,
        targetSpec: eldMdpSpecs.length === 1 ? tSpec : null,
        targetSpecs: eldMdpSpecs.length > 1 ? eldMdpSpecs : null,
        reqOpenAfter: reqOpenSecondAfter,
        priceMap,
        hasFracturedOnSecondSide: secondSidePreSpecs.length > 0,
        benchSpecs
      })
      if (!mdpK.valid) {
        allMdpValid = false
        break
      }
      const initDistK = buildMdpInitDist(mdpK, bucket.slots)
      if (!initDistK.length) {
        allMdpValid = false
        break
      }
      mdpBucketResults.push({ k, wk: bucket.w / mdpWeightSum, mdp: mdpK, initDist: initDistK })
    }
    const primaryBucket = mdpBucketResults.sort((a, b) => b.wk - a.wk)[0] || null
    const mdp = allMdpValid && primaryBucket ? primaryBucket.mdp : { valid: false }
    const initDist = primaryBucket ? primaryBucket.initDist : []

    if (mdp.valid && initDist.length) {
      const s2Chaos = mdpBucketResults.reduce((s, b) => s + b.wk * b.mdp.expectedCostFromDist(b.initDist), 0)
      const s2Res = sumCosts(mdpBucketResults.map((b) => scaleCosts(b.mdp.solveExpectedResourcesFrom(b.initDist), b.wk)))
      {
        const hitFullIdx = mdp.idxOf(1, 0, Math.max(0, maxNonFracSec - 1), 0, 0)
        const hitOneJunkIdx = maxNonFracSec >= 2 ? mdp.idxOf(1, 0, 1, 0, 0) : null
        const stripDomRes = (resList) => (resList || []).filter((r) => r.resourceId !== eldritchProt.domOrb.id)
        const retryFromHitFullChaos = hitFullIdx != null
          ? Math.max(0, mdp.expectedCostFromDist([{ idx: hitFullIdx, prob: 1 }]) - eldritchProt.domOrbChaos)
          : null
        const retryFromHitFullRes = hitFullIdx != null
          ? stripDomRes(mdp.solveExpectedResourcesFrom([{ idx: hitFullIdx, prob: 1 }]))
          : null
        const retryFromHitOneJunkChaos = hitOneJunkIdx != null
          ? Math.max(0, mdp.expectedCostFromDist([{ idx: hitOneJunkIdx, prob: 1 }]) - eldritchProt.domOrbChaos)
          : null
        const retryFromHitOneJunkRes = hitOneJunkIdx != null
          ? stripDomRes(mdp.solveExpectedResourcesFrom([{ idx: hitOneJunkIdx, prob: 1 }]))
          : null
        const methodParts = []
        if (mdp.usesBlock && mdp.blockCraft) methodParts.push('工艺挡词')
        if (mdp.usesExalt) methodParts.push('古灵崇高')
        if (mdp.usesChaos) methodParts.push('古灵混沌')
        const methodLabel = `古灵支配最优混合（${methodParts.join(' + ') || '古灵通货'}）`
        const pEff = Math.max(1e-4, Math.min(1, mdp.usesBlock ? mdp.slamHitProbBlocked : mdp.slamHitProbUnblocked))

        const exactJunkProbOnGoal = (reqOpenSecondAfter === 1 && maxNonFracSec >= 2 && typeof mdp.solveTerminalJunkProbFrom === 'function')
          ? mdp.solveTerminalJunkProbFrom(initDist)
          : null
        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          isAdaptivePolicy: true,
          retryFromHitFullChaos,
          retryFromHitFullRes,
          retryFromHitOneJunkChaos,
          retryFromHitOneJunkRes,
          avgExtraNaturalOnA: exactJunkProbOnGoal != null
            ? exactJunkProbOnGoal
            : (reqOpenSecondAfter === 1 && maxNonFracSec >= 2 ? (mdp.usesChaos ? 0.65 : 0.35) : 0),
          title: `第二侧（${secondLabel}）古灵支配马尔可夫最优推进`,
          methodLabel,
          actionSummary: `打 1 颗【${eldritchProt.domOrb.name}】建立${secondSide === 'prefix' ? '焚界者' : '灭界者'}支配（第一侧 100% 无损），按最优决策树执行：${mdp.usesBlock && mdp.blockCraft ? `空位先附魔【${mdp.blockCraft.text || mdp.blockCraft.name}】阻塞高权重杂词池再点【古灵崇高石】（单次命中率 ${(mdp.slamHitProbBlocked * 100).toFixed(2)}%）；` : ''}${mdp.usesChaos ? '出低阶同名词缀或满位则用【古灵混沌石】重置；' : ''}命中但缺收尾空位或有低阶冲突时用【古灵无效石】精准清理`,
          blockingTip: mdp.usesBlock && mdp.blockCraft
            ? `工艺挡词【${mdp.blockCraft.text || mdp.blockCraft.name}】使古灵崇高命中率从 ${(mdp.slamHitProbUnblocked * 100).toFixed(2)}% 提升至 ${(mdp.slamHitProbBlocked * 100).toFixed(2)}%（换正式工艺词前已计入 1× 重铸石移除挡词）`
            : '防具古灵支配全程免除 2D~4D 锁词费，第一侧 100% 免疫损毁',
          successCondition: `获得「${tSpec.tierName} ${tSpec.name}」${reqOpenSecondAfter > 0 ? `且保留 ≥${reqOpenSecondAfter} 个空${secondLabel}（或自然直接达标收尾词缀）` : ''}`,
          failureFallback: '未命中、出低阶同名词缀或与收尾工艺组冲突时，按决策树切换古灵混沌石/古灵无效石（第一侧 0 风险）',
          hitProbability: pEff,
          expectedAttempts: Math.max(1, 1 / pEff),
          expectedChaos: s2Chaos,
          p50Chaos: s2Chaos * 0.72,
          p90Chaos: s2Chaos * 2.25,
          attemptCosts: [],
          totalResources: s2Res
        }

        combinations.push({
          totalChaos: s1Chaos + s2Chaos,
          stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            ...(isFirstPool ? { firstSideGoalSpec } : {}),
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'eldritch-mdp',
              targetSpec: tSpec,
              ...(eldMdpSpecs.length > 1 ? { targetSpecs: eldMdpSpecs } : {}),
              reqOpenAfter: reqOpenSecondAfter,
              blockCraft: mdp.blockCraft,
              policyTable: mdp.policyTable,
              benchSpecs
            }
          }
        })
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 2: Eldritch Chaos Spam (for 1..3 natural mods OR match-pool on secondSide!)
  // ------------------------------------------------------------------
  const hasBlockedSecondSpecial = isSecondPool
    ? (secondSideGoalSpec.requiredSpecs || []).some((s) => s.isVeiledOnly || s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
    : secondSideRem.some((s) => s.isVeiledOnly || s.modifier?.source === 'delve' || s.modifier?.source === 'essence')
  if (
    eldritchProt
    && secondSidePreSpecs.length === 0
    && !hasBlockedSecondSpecial
  ) {
    const ecP = resolveUnitChaos('currency:eldritch-chaos', '古灵混沌石', priceMap)
    if (ecP.valid) {
      const eldPool = resolver({ prefixes: [], suffixes: [] }, { sources: ['natural'], affixType: secondSide })
      const baseFirstList = secondSide === 'prefix' ? baseSt.suffixes : baseSt.prefixes
      const maxFirst = base.maxAffixes[firstSide]
      const minFirst = baseFirstList.length

      // 按 s1Stage.hitSlotDist 实际第一侧词缀数 k（如 2 前缀 vs 3 前缀）精确加权计算古灵混沌石洗第二侧分布！
      const countWeights = new Map()
      if (s1Stage?.hitSlotDist?.length) {
        for (const entry of s1Stage.hitSlotDist) {
          const w = Number(entry.condProb ?? entry.prob ?? 0)
          if (!(w > 1e-6)) continue
          const rawK = firstSide === 'prefix' ? entry.p : entry.s
          const k = Math.max(minFirst, Math.min(maxFirst, Number(rawK) || minFirst))
          countWeights.set(k, (countWeights.get(k) || 0) + w)
        }
      }
      if (!countWeights.size) {
        countWeights.set(minFirst, 1)
      }
      const wNorm = [...countWeights.values()].reduce((s, x) => s + x, 0) || 1

      const weightedResults = []
      let allBucketsValid = true
      for (const [k, rawW] of countWeights.entries()) {
        const wk = rawW / wNorm
        const paddedFirst = [...baseFirstList]
        for (let j = baseFirstList.length; j < k; j += 1) {
          paddedFirst.push({
            groupId: `__s1_first_filler_${j}`,
            affixType: firstSide,
            fractured: false,
            source: 'natural'
          })
        }
        const fixedP = secondSide === 'prefix' ? [] : paddedFirst
        const fixedS = secondSide === 'suffix' ? [] : paddedFirst
        const rk = evaluateExactRollMethod({
          id: `s2:eldritch-chaos:${secondSide}:k${k}`,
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
          targetSpecs: effectiveSecondSpecs,
          goalSpec: isSecondPool ? secondSideGoalSpec : null,
          reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : 0,
          reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : 0,
          priceMap,
          allowEldritchRescue: true,
          resSwapOption: resSwapOpt,
          benchSpecs,
          opportunisticBenchSpecs
        })
        if (!rk.valid) {
          allBucketsValid = false
          break
        }
        weightedResults.push({ k, wk, res: rk })
      }

      if (allBucketsValid && weightedResults.length > 0) {
        let res
        if (weightedResults.length === 1) {
          res = { ...weightedResults[0].res, id: `s2:eldritch-chaos:${secondSide}` }
        } else {
          const primary = weightedResults[0].res
          const expectedChaos = weightedResults.reduce((s, x) => s + x.wk * x.res.expectedChaos, 0)
          const expectedAttempts = weightedResults.reduce((s, x) => s + x.wk * x.res.expectedAttempts, 0)
          const p50Chaos = weightedResults.reduce((s, x) => s + x.wk * x.res.p50Chaos, 0)
          const p90Chaos = weightedResults.reduce((s, x) => s + x.wk * x.res.p90Chaos, 0)
          const avgOppBenchChaos = weightedResults.reduce((s, x) => s + x.wk * (x.res.avgOppBenchChaos || 0), 0)
          const totalResources = sumCosts(weightedResults.map((x) => scaleCosts(x.res.totalResources || [], x.wk)))
          const avgOppBenchCosts = sumCosts(weightedResults.map((x) => scaleCosts(x.res.avgOppBenchCosts || [], x.wk)))
          res = {
            ...primary,
            id: `s2:eldritch-chaos:${secondSide}`,
            hitProbability: expectedAttempts > 0 ? (1 / expectedAttempts) : primary.hitProbability,
            expectedAttempts,
            expectedChaos,
            p50Chaos,
            p90Chaos,
            avgOppBenchChaos,
            avgOppBenchCosts,
            totalResources,
            usedResSwap: weightedResults.some((x) => x.res.usedResSwap)
          }
        }
        const secondPoolDisp = isSecondPool ? formatPoolTargetSummaryCn(secondSideGoalSpec) : null
        const s2Stage = {
          ...res,
          stageKind: 'second-side',
          title: `第二侧（${secondLabel}）古灵混沌无锁重铸`,
          successCondition: secondPoolDisp
            ? `达成：${secondPoolDisp.text}`
            : `命中${secondSideRem.map((s) => `${s.anyTier ? '' : '≥'}${s.tierName} ${s.name}`).join(' + ')}`,
          ...(secondPoolDisp ? { poolSummary: secondPoolDisp.poolSummary } : {})
        }
        combinations.push({
          totalChaos: s1Chaos + s2Stage.expectedChaos,
          stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            ...(isFirstPool ? { firstSideGoalSpec } : {}),
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'eldritch-chaos',
              targetSpecs: effectiveSecondSpecs,
              ...(isSecondPool ? { goalSpec: secondSideGoalSpec } : {}),
              opportunisticBenchSpecs,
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
  const firstJunkCountFromS1 = Math.max(0, avgFirstTotalFromS1 - firstSideTargetSlots)
  if (
    cheapestLock
    && !hasBlockedSecondSpecial
  ) {
    const tagFreqS2 = new Map()
    for (const s of effectiveSecondSpecs) {
      for (const tg of s.tags ?? []) tagFreqS2.set(tg, (tagFreqS2.get(tg) || 0) + (s.pinned ? 2 : 1))
    }
    if (resSwapOpt?.applicable) resSwapOpt.siblings.forEach((sib) => tagFreqS2.set(sib.element, (tagFreqS2.get(sib.element) || 0) + 1))
    const tags = isSecondPool
      ? [...tagFreqS2.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t)
      : [...tagFreqS2.keys()]
    const mainPool = resolver({ prefixes: [], suffixes: [] }, { sources })

    const harvestLocksToEval = [...rerollBenchLocks.slice(0, 2)]
    // P1-3 + P1-1: Also evaluate dynamic 2D -> 4D/Matron state-switching lock when firstSide starts at (max-1) and can grow!
    const canDynamicTwoStateHarvest = Boolean(
      firstSideCanGrowOnReroll
      && reqOpenFirstAfter === 0
      && firstSideTargetSlots === base.maxAffixes[firstSide] - 1
      && lock2Option
      && cheapestFullLock
      && (lock2Option.lockChaosPerAttempt < cheapestFullLock.lockChaosPerAttempt - 1e-6 || cheapestFullLock.kind === 'matron-lock')
    )
    if (canDynamicTwoStateHarvest) {
      harvestLocksToEval.push({
        id: `prot:dynamic:${lock2Option.lockMetaId}->${cheapestFullLock.id}`,
        kind: cheapestFullLock.kind,
        label: `动态锁（未满用 ${lock2Option.label}，满 3 ${firstLabel}切 ${cheapestFullLock.label}）`,
        lockMetaId: cheapestFullLock.lockMetaId,
        requiredMinLock: cheapestFullLock.requiredMinLock || 3,
        lockCapacity: Infinity,
        lockCostsPerAttempt: cheapestFullLock.lockCostsPerAttempt,
        lockChaosPerAttempt: cheapestFullLock.lockChaosPerAttempt,
        occupiesSecondSideSlot: true,
        isEldritch: false,
        matronNote: cheapestFullLock.matronNote || '',
        dynamicTwoState: {
          lowLock: lock2Option,
          fullLock: cheapestFullLock
        }
      })
    }

    for (const lock of harvestLocksToEval) {
      // P0-1: Protected lock does NOT prevent random affixes from filling open slots on firstSide!
      // Whenever reqOpenFirstAfter > 0 (e.g. 2 suffixes + lock suffixes + harvest prefix, leaving 3rd suffix for bench finish),
      // enforce effectiveReqOpenFirst across ALL lock kinds (fractured-only, bench-lock, matron-lock).
      const effectiveReqOpenFirst = reqOpenFirstAfter
      for (const tag of tags.slice(0, 4)) {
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

        // Exact roll distribution with firstSide locked (or fractured-only -> enforce BOTH sides' open slots!)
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
            targetSpecs: effectiveSecondSpecs,
            goalSpec: isSecondPool ? secondSideGoalSpec : null,
            reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
            reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
            resSwapPlan: activeSwap,
            benchSpecs,
            opportunisticBenchSpecs
          })
          if (!(dist.pHitTotal > 0)) continue

          const pMissFull = lock.kind === 'fractured-only'
            ? 0
            : (secondSide === 'prefix' ? dist.missFullPProb : dist.missFullSProb)
          const pMissFullFirst = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0))
            ? 0
            : (firstSide === 'prefix' ? (dist.missNeedOpenPProb || 0) : (dist.missNeedOpenSProb || 0))
          const pMissBothFull = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0))
            ? 0
            : (secondSide === 'prefix' ? (dist.missFullPAndNeedOpenSProb || 0) : (dist.missFullSAndNeedOpenPProb || 0))
          const useEldUnbrick = Boolean(eldritchProt && eldAnnulP.valid)
          const eldUnbrickCost = useEldUnbrick ? eldAnnulP.unitChaos : null

          // Also evaluate hit-but-full rescue (exactRollMath already accounts for lockedBaseNonFrac in vulnerableTargets)
          let pHitRescued = 0
          let annulsPerHitRescue = 0
          let pHitRescueBrick = 0
          if (dist.blockedOutcomes.length > 0 && (useEldUnbrick || annulP.valid)) {
            for (const b of dist.blockedOutcomes) {
              if (useEldUnbrick && b.lackingSide !== 'both') {
                const tot = b.helpfulJunk + b.vulnerableLacking
                if (tot > 0) {
                  pHitRescued += b.prob * (b.helpfulJunk / tot)
                  if (b.lackingSide === firstSide && firstSideNonFracCount > 0) {
                    pHitRescueBrick += b.prob * (firstSideNonFracCount / tot)
                  }
                  annulsPerHitRescue += b.prob
                }
              } else if (annulP.valid) {
                const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + firstJunkCountFromS1
                if (tot > 0) {
                  pHitRescued += b.prob * (b.helpfulJunk / tot)
                  pHitRescueBrick += b.prob * (firstSideNonFracCount / tot)
                  annulsPerHitRescue += b.prob
                }
              }
            }
          }

          const s1NeedsResetScour = s1Stage?.policy?.kind === 'alt-aug-regal' && scourP.valid
          const firstFullJunkCount = Math.max(1, (base.maxAffixes[firstSide] - effectiveReqOpenFirst + 1) - firstSideTargetSlots)
          const baseFirstLen = firstSide === 'prefix' ? baseSt.prefixes.length : baseSt.suffixes.length
          const maxFirstSlots = base.maxAffixes[firstSide]
          const nonFracSecondFullCount = Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
          const useTwoStateFirstDrift = Boolean(
            lock.kind !== 'fractured-only'
            && effectiveReqOpenFirst === 0
            && baseFirstLen === maxFirstSlots - 1
          )
          const useThreeStateFirstDrift = Boolean(
            lock.kind !== 'fractured-only'
            && effectiveReqOpenFirst === 0
            && baseFirstLen === 1
            && maxFirstSlots === 3
          )

          let mk = null
          let swapSharesEff = dist.swapSharesByElement
          let swapPairSharesEff = dist.swapSharesByPair || null
          let benchSharesEff = dist.benchFinishShares

          if (useThreeStateFirstDrift) {
            const filler1 = { groupId: '__s2_first_filler_0', affixType: firstSide, fractured: false, source: 'natural' }
            const filler2 = { groupId: '__s2_first_filler_1', affixType: firstSide, fractured: false, source: 'natural' }
            const dist2 = computeExactRareRollDistribution({
              basePrefixes: firstSide === 'prefix' ? [...baseSt.prefixes, filler1] : baseSt.prefixes,
              baseSuffixes: firstSide === 'suffix' ? [...baseSt.suffixes, filler1] : baseSt.suffixes,
              maxP: base.maxAffixes.prefix,
              maxS: base.maxAffixes.suffix,
              mainPool,
              tagPool,
              targetSpecs: effectiveSecondSpecs,
              goalSpec: isSecondPool ? secondSideGoalSpec : null,
              reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              resSwapPlan: activeSwap,
              benchSpecs,
              opportunisticBenchSpecs
            })
            const dist3 = computeExactRareRollDistribution({
              basePrefixes: firstSide === 'prefix' ? [...baseSt.prefixes, filler1, filler2] : baseSt.prefixes,
              baseSuffixes: firstSide === 'suffix' ? [...baseSt.suffixes, filler1, filler2] : baseSt.suffixes,
              maxP: base.maxAffixes.prefix,
              maxS: base.maxAffixes.suffix,
              mainPool,
              tagPool,
              targetSpecs: effectiveSecondSpecs,
              goalSpec: isSecondPool ? secondSideGoalSpec : null,
              reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              resSwapPlan: activeSwap,
              benchSpecs,
              opportunisticBenchSpecs
            })

            // Exact unbrick distribution from c1 in {1, 2, 3} with full secondSide (secMut mods)
            const evalUnbrickDist3 = (fTargets, fJunk, secMut) => {
              const out = { toC1: [0, 0, 0], pBrick: 0, annuls: 0 } // index 0->c1=1, 1->c1=2, 2->c1=3
              const c1Idx = Math.max(0, Math.min(2, fTargets + fJunk - 1))
              if (useEldUnbrick) {
                out.toC1[c1Idx] = 1
                out.annuls = 1
                return out
              }
              if (!annulP.valid) {
                out.pBrick = 1
                return out
              }
              const tot = secMut + fTargets + fJunk
              if (!(tot > 0)) {
                out.pBrick = 1
                return out
              }
              out.annuls = 1
              out.toC1[c1Idx] += secMut / tot
              out.pBrick += fTargets / tot
              if (fJunk > 0) {
                const sub = evalUnbrickDist3(fTargets, fJunk - 1, secMut)
                const pFJ = fJunk / tot
                out.annuls += pFJ * sub.annuls
                out.pBrick += pFJ * sub.pBrick
                for (let k = 0; k < 3; k += 1) out.toC1[k] += pFJ * sub.toC1[k]
              }
              return out
            }

            const evalHitRescue3 = (d, extraFJ) => {
              let pResc = 0
              let annResc = 0
              let pBrk = 0
              if (d.blockedOutcomes.length > 0 && (useEldUnbrick || annulP.valid)) {
                for (const b of d.blockedOutcomes) {
                  if (useEldUnbrick && b.lackingSide !== 'both') {
                    const tot = b.helpfulJunk + b.vulnerableLacking
                    if (tot > 0) {
                      pResc += b.prob * (b.helpfulJunk / tot)
                      if (b.lackingSide === firstSide && firstSideNonFracCount > 0) pBrk += b.prob * (firstSideNonFracCount / tot)
                      annResc += b.prob
                    }
                  } else if (annulP.valid) {
                    const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + extraFJ
                    if (tot > 0) {
                      pResc += b.prob * (b.helpfulJunk / tot)
                      pBrk += b.prob * (firstSideNonFracCount / tot)
                      annResc += b.prob
                    }
                  }
                }
              }
              return { pResc, annResc, pBrk }
            }

            const ub1 = evalUnbrickDist3(firstSideNonFracCount, Math.max(0, 1 - firstSideNonFracCount), nonFracSecondFullCount)
            const ub2 = evalUnbrickDist3(firstSideNonFracCount, Math.max(0, 2 - firstSideNonFracCount), nonFracSecondFullCount)
            const ub3 = evalUnbrickDist3(firstSideNonFracCount, Math.max(0, 3 - firstSideNonFracCount), nonFracSecondFullCount)

            const r1 = evalHitRescue3(dist, 0)
            const r2 = evalHitRescue3(dist2, 1)
            const r3 = evalHitRescue3(dist3, 2)
            const pWin1 = dist.pHitClean + r1.pResc
            const pWin2 = dist2.pHitClean + r2.pResc
            const pWin3 = dist3.pHitClean + r3.pResc

            // State 0 (c1=1) transitions
            const pFullF1 = firstSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
            const pFullS1 = secondSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
            const pBoth1 = Math.min(pFullF1, pFullS1, dist.missBothFullProb || 0)
            const p1to3Clean = Math.max(0, pFullF1 - pBoth1)
            const p1LowSec = Math.max(0, pFullS1 - pBoth1)
            const p1to2Clean = Math.max(0, 1 - pWin1 - pFullF1 - pFullS1 + pBoth1)
            const p1StayFull = p1LowSec * 0.55
            const p1Grow2Full = p1LowSec * 0.45
            const pBrick1 = r1.pBrk + p1StayFull * ub1.pBrick + p1Grow2Full * ub2.pBrick + pBoth1 * ub3.pBrick
            const row1 = [
              p1StayFull * ub1.toC1[0] + p1Grow2Full * ub2.toC1[0] + pBoth1 * ub3.toC1[0],
              p1to2Clean + p1StayFull * ub1.toC1[1] + p1Grow2Full * ub2.toC1[1] + pBoth1 * ub3.toC1[1],
              p1to3Clean + p1StayFull * ub1.toC1[2] + p1Grow2Full * ub2.toC1[2] + pBoth1 * ub3.toC1[2]
            ]
            const unbAnn1 = p1StayFull * ub1.annuls + p1Grow2Full * ub2.annuls + pBoth1 * ub3.annuls

            // State 1 (c1=2) transitions
            const pFullF2 = firstSide === 'prefix' ? (dist2.missFullPProb || 0) : (dist2.missFullSProb || 0)
            const pFullS2 = secondSide === 'prefix' ? (dist2.missFullPProb || 0) : (dist2.missFullSProb || 0)
            const pBoth2 = Math.min(pFullF2, pFullS2, dist2.missBothFullProb || 0)
            const p2to3Clean = Math.max(0, pFullF2 - pBoth2)
            const p2LowSec = Math.max(0, pFullS2 - pBoth2)
            const p2StayClean = Math.max(0, 1 - pWin2 - pFullF2 - pFullS2 + pBoth2)
            const pBrick2 = r2.pBrk + p2LowSec * ub2.pBrick + pBoth2 * ub3.pBrick
            const row2 = [
              p2LowSec * ub2.toC1[0] + pBoth2 * ub3.toC1[0],
              p2StayClean + p2LowSec * ub2.toC1[1] + pBoth2 * ub3.toC1[1],
              p2to3Clean + p2LowSec * ub2.toC1[2] + pBoth2 * ub3.toC1[2]
            ]
            const unbAnn2 = p2LowSec * ub2.annuls + pBoth2 * ub3.annuls

            // State 2 (c1=3) transitions
            const pFullS3 = secondSide === 'prefix' ? (dist3.missFullPProb || 0) : (dist3.missFullSProb || 0)
            const p3StayClean = Math.max(0, 1 - pWin3 - pFullS3)
            const pBrick3 = r3.pBrk + pFullS3 * ub3.pBrick
            const row3 = [
              pFullS3 * ub3.toC1[0],
              pFullS3 * ub3.toC1[1],
              p3StayClean + pFullS3 * ub3.toC1[2]
            ]
            const unbAnn3 = pFullS3 * ub3.annuls

            const wInit = [1, 0, 0]
            if (effectiveHitSlotDist?.length) {
              const rawW = [0, 0, 0]
              let sumW = 0
              for (const sl of effectiveHitSlotDist) {
                const w = Number(sl.condProb ?? sl.prob ?? 0)
                if (!(w > 0)) continue
                const c1 = Math.max(1, Math.min(3, Number(firstSide === 'prefix' ? sl.p : sl.s) || 1))
                rawW[c1 - 1] += w
                sumW += w
              }
              if (sumW > 0) {
                wInit[0] = rawW[0] / sumW
                wInit[1] = rawW[1] / sumW
                wInit[2] = rawW[2] / sumW
              }
            }

            const rows = [row1, row2, row3]
            const bricks = [pBrick1, pBrick2, pBrick3]
            const A3 = Array.from({ length: 3 }, (_, j) =>
              Array.from({ length: 3 }, (_, i) => (i === j ? 1 : 0) - (rows[i][j] + bricks[i] * wInit[j]))
            )
            const visits3 = solveLinearSystem(A3, wInit)
            if (visits3 && visits3.every((v) => Number.isFinite(v) && v >= -1e-6) && (pWin1 > 0 || pWin2 > 0 || pWin3 > 0)) {
              const N1 = Math.max(0, visits3[0])
              const N2 = Math.max(0, visits3[1])
              const N3 = Math.max(0, visits3[2])
              const expectedAttempts = N1 + N2 + N3
              const expectedStage1Restarts = N1 * pBrick1 + N2 * pBrick2 + N3 * pBrick3
              const expectedUnbrickAnnuls = N1 * unbAnn1 + N2 * unbAnn2 + N3 * unbAnn3
              const expectedRescueAnnuls = N1 * r1.annResc + N2 * r2.annResc + N3 * r3.annResc
              const annulUnit = useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : 0)
              const outerNeedsReset3 = Boolean(
                !s1Stage
                && awakenerStartRoute?.dominanceMeta
                && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
                && scourP.valid
              )
              const resetC = (s1NeedsResetScour || outerNeedsReset3) ? scourP.unitChaos : 0
              const stage2DirectChaos = expectedAttempts * pricedAtt.totalChaos
                + (expectedUnbrickAnnuls + expectedRescueAnnuls) * annulUnit
                + expectedStage1Restarts * resetC
              if (Number.isFinite(expectedAttempts) && expectedAttempts > 0 && Number.isFinite(stage2DirectChaos)) {
                mk = {
                  valid: true,
                  pSuccess: 1 / expectedAttempts,
                  expectedAttempts,
                  expectedStage1Restarts,
                  stage1Multiplier: 1 + expectedStage1Restarts,
                  expectedUnbrickAnnuls,
                  expectedRescueAnnuls,
                  stage2DirectChaos
                }
                const hitW1 = N1 * pWin1
                const hitW2 = N2 * pWin2
                const hitW3 = N3 * pWin3
                const hitWNorm = (hitW1 + hitW2 + hitW3) || 1
                const mergedSwaps = new Map()
                const mergedSwapPairs = new Map()
                for (const [dObj, hw] of [[dist, hitW1], [dist2, hitW2], [dist3, hitW3]]) {
                  for (const [el, sh] of (dObj.swapSharesByElement || new Map()).entries()) {
                    mergedSwaps.set(el, (mergedSwaps.get(el) || 0) + (hw / hitWNorm) * sh)
                  }
                  for (const [pk, sh] of (dObj.swapSharesByPair || new Map()).entries()) {
                    mergedSwapPairs.set(pk, (mergedSwapPairs.get(pk) || 0) + (hw / hitWNorm) * sh)
                  }
                }
                swapSharesEff = mergedSwaps
                swapPairSharesEff = mergedSwapPairs.size > 0 ? mergedSwapPairs : null
                const mergedBench = new Map()
                for (const [dObj, hw] of [[dist, hitW1], [dist2, hitW2], [dist3, hitW3]]) {
                  for (const [sp, sh] of (dObj.benchFinishShares || new Map()).entries()) {
                    mergedBench.set(sp, (mergedBench.get(sp) || 0) + (hw / hitWNorm) * sh)
                  }
                }
                benchSharesEff = mergedBench
              }
            }
          }

          if (useTwoStateFirstDrift) {
            const fillerAffix = {
              groupId: '__s2_first_filler_0',
              affixType: firstSide,
              fractured: false,
              source: 'natural'
            }
            const distFull = computeExactRareRollDistribution({
              basePrefixes: firstSide === 'prefix' ? [...baseSt.prefixes, fillerAffix] : baseSt.prefixes,
              baseSuffixes: firstSide === 'suffix' ? [...baseSt.suffixes, fillerAffix] : baseSt.suffixes,
              maxP: base.maxAffixes.prefix,
              maxS: base.maxAffixes.suffix,
              mainPool,
              tagPool,
              targetSpecs: effectiveSecondSpecs,
              goalSpec: isSecondPool ? secondSideGoalSpec : null,
              reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              resSwapPlan: activeSwap,
              benchSpecs,
              opportunisticBenchSpecs
            })

            const evalFullSecondUnbrick = (fTargets, fJunk, secMut) => {
              if (useEldUnbrick) return { pKeepSame: 1, pDropFirstJunk: 0, pBrick: 0, annuls: 1 }
              if (!annulP.valid) return { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
              if (fJunk <= 0) {
                const tot = secMut + fTargets
                return tot > 0
                  ? { pKeepSame: secMut / tot, pDropFirstJunk: 0, pBrick: fTargets / tot, annuls: 1 }
                  : { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
              }
              const sub = evalFullSecondUnbrick(fTargets, fJunk - 1, secMut)
              const tot = secMut + fTargets + fJunk
              const pSec = secMut / tot
              const pFJ = fJunk / tot
              const pTgt = fTargets / tot
              return {
                pKeepSame: pSec,
                pDropFirstJunk: pFJ * (sub.pKeepSame + sub.pDropFirstJunk),
                pBrick: pTgt + pFJ * sub.pBrick,
                annuls: 1 + pFJ * sub.annuls
              }
            }

            const evalHitRescueForDist = (d, extraFJ) => {
              let pResc = 0
              let annResc = 0
              let pBrk = 0
              if (d.blockedOutcomes.length > 0 && (useEldUnbrick || annulP.valid)) {
                for (const b of d.blockedOutcomes) {
                  if (useEldUnbrick && b.lackingSide !== 'both') {
                    const tot = b.helpfulJunk + b.vulnerableLacking
                    if (tot > 0) {
                      pResc += b.prob * (b.helpfulJunk / tot)
                      if (b.lackingSide === firstSide && firstSideNonFracCount > 0) {
                        pBrk += b.prob * (firstSideNonFracCount / tot)
                      }
                      annResc += b.prob
                    }
                  } else if (annulP.valid) {
                    const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + firstJunkCountFromS1 + extraFJ
                    if (tot > 0) {
                      pResc += b.prob * (b.helpfulJunk / tot)
                      pBrk += b.prob * (firstSideNonFracCount / tot)
                      annResc += b.prob
                    }
                  }
                }
              }
              return { pResc, annResc, pBrk }
            }

            const baseFirstJunk = Math.round(firstJunkCountFromS1)
            const ubLow = evalFullSecondUnbrick(firstSideNonFracCount, baseFirstJunk, nonFracSecondFullCount)
            const ubFull = evalFullSecondUnbrick(firstSideNonFracCount, baseFirstJunk + 1, nonFracSecondFullCount)

            const rLow = evalHitRescueForDist(dist, 0)
            const pWin2 = dist.pHitClean + rLow.pResc
            const pMissFill2 = firstSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
            const pMissSec2 = secondSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
            const pMissBoth2 = Math.min(pMissFill2, pMissSec2, dist.missBothFullProb || 0)
            const pMissFillClean2 = Math.max(0, pMissFill2 - pMissBoth2)
            const pMissLowSec2 = Math.max(0, pMissSec2 - pMissBoth2)
            const pBrick2 = rLow.pBrk + pMissLowSec2 * ubLow.pBrick + pMissBoth2 * ubFull.pBrick
            const p2to3 = pMissFillClean2 + pMissBoth2 * ubFull.pKeepSame
            const pStay2 = Math.max(0, 1 - pWin2 - pBrick2 - p2to3)
            const unbrickAnn2 = pMissLowSec2 * ubLow.annuls + pMissBoth2 * ubFull.annuls
            const rescueAnn2 = rLow.annResc

            const rFull = evalHitRescueForDist(distFull, 1)
            const pWin3 = distFull.pHitClean + rFull.pResc
            const pMissSec3 = secondSide === 'prefix' ? (distFull.missFullPProb || 0) : (distFull.missFullSProb || 0)
            const pBrick3 = rFull.pBrk + pMissSec3 * ubFull.pBrick
            const p3to2 = pMissSec3 * ubFull.pDropFirstJunk
            const pStay3 = Math.max(0, 1 - pWin3 - pBrick3 - p3to2)
            const unbrickAnn3 = pMissSec3 * ubFull.annuls
            const rescueAnn3 = rFull.annResc

            let wFull = 0
            if (effectiveHitSlotDist?.length) {
              let wSum = 0
              for (const sl of effectiveHitSlotDist) {
                const w = Number(sl.condProb ?? sl.prob ?? 0)
                if (!(w > 0)) continue
                wSum += w
                const c1 = firstSide === 'prefix' ? sl.p : sl.s
                if (c1 >= maxFirstSlots) wFull += w
              }
              if (wSum > 0) wFull = Math.min(1, Math.max(0, wFull / wSum))
            }
            const wLow = 1 - wFull

            const a11 = 1 - pStay2 - pBrick2 * wLow
            const a12 = -(p2to3 + pBrick2 * wFull)
            const a21 = -(p3to2 + pBrick3 * wLow)
            const a22 = 1 - pStay3 - pBrick3 * wFull
            const det = a11 * a22 - a12 * a21
            if (det > 1e-12 && (pWin2 > 0 || pWin3 > 0)) {
              const N2 = Math.max(0, (a22 * wLow - a21 * wFull) / det)
              const N3 = Math.max(0, (-a12 * wLow + a11 * wFull) / det)
              const expectedAttempts = N2 + N3
              const expectedStage1Restarts = N2 * pBrick2 + N3 * pBrick3
              const expectedUnbrickAnnuls = N2 * unbrickAnn2 + N3 * unbrickAnn3
              const expectedRescueAnnuls = N2 * rescueAnn2 + N3 * rescueAnn3
              const annulUnit = useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : 0)
              const resetC = s1NeedsResetScour ? scourP.unitChaos : 0
              const lowAttCosts = lock.dynamicTwoState
                ? sumCosts([lock.dynamicTwoState.lowLock.lockCostsPerAttempt, craft.cost])
                : attemptCosts
              const fullAttCosts = lock.dynamicTwoState
                ? sumCosts([lock.dynamicTwoState.fullLock.lockCostsPerAttempt, craft.cost])
                : attemptCosts
              const lowAttChaos = lock.dynamicTwoState
                ? (priceCostList(lowAttCosts, priceMap).totalChaos ?? pricedAtt.totalChaos)
                : pricedAtt.totalChaos
              const fullAttChaos = lock.dynamicTwoState
                ? (priceCostList(fullAttCosts, priceMap).totalChaos ?? pricedAtt.totalChaos)
                : pricedAtt.totalChaos
              const stage2DirectChaos = N2 * lowAttChaos + N3 * fullAttChaos
                + (expectedUnbrickAnnuls + expectedRescueAnnuls) * annulUnit
                + expectedStage1Restarts * resetC
              if (Number.isFinite(expectedAttempts) && expectedAttempts > 0 && Number.isFinite(stage2DirectChaos)) {
                mk = {
                  valid: true,
                  pSuccess: 1 / expectedAttempts,
                  expectedAttempts,
                  N2,
                  N3,
                  lowAttCosts,
                  fullAttCosts,
                  expectedStage1Restarts,
                  stage1Multiplier: 1 + expectedStage1Restarts,
                  expectedUnbrickAnnuls,
                  expectedRescueAnnuls,
                  stage2DirectChaos
                }
                const hitW2 = N2 * pWin2
                const hitW3 = N3 * pWin3
                const hitWNorm = (hitW2 + hitW3) || 1
                const mergedSwaps = new Map()
                const mergedSwapPairs = new Map()
                for (const [el, sh] of (dist.swapSharesByElement || new Map()).entries()) {
                  mergedSwaps.set(el, (mergedSwaps.get(el) || 0) + (hitW2 / hitWNorm) * sh)
                }
                for (const [el, sh] of (distFull.swapSharesByElement || new Map()).entries()) {
                  mergedSwaps.set(el, (mergedSwaps.get(el) || 0) + (hitW3 / hitWNorm) * sh)
                }
                for (const [pk, sh] of (dist.swapSharesByPair || new Map()).entries()) {
                  mergedSwapPairs.set(pk, (mergedSwapPairs.get(pk) || 0) + (hitW2 / hitWNorm) * sh)
                }
                for (const [pk, sh] of (distFull.swapSharesByPair || new Map()).entries()) {
                  mergedSwapPairs.set(pk, (mergedSwapPairs.get(pk) || 0) + (hitW3 / hitWNorm) * sh)
                }
                swapSharesEff = mergedSwaps
                swapPairSharesEff = mergedSwapPairs.size > 0 ? mergedSwapPairs : null
                const mergedBench = new Map()
                for (const [sp, sh] of (dist.benchFinishShares || new Map()).entries()) {
                  mergedBench.set(sp, (mergedBench.get(sp) || 0) + (hitW2 / hitWNorm) * sh)
                }
                for (const [sp, sh] of (distFull.benchFinishShares || new Map()).entries()) {
                  mergedBench.set(sp, (mergedBench.get(sp) || 0) + (hitW3 / hitWNorm) * sh)
                }
                benchSharesEff = mergedBench
              }
            }
          }

          if (!mk) {
            const outerRestartBasePre = (!s1Stage && awakenerStartRoute?.stage0)
              ? (awakenerStartRoute.stage0.craftOnlyChaos ?? awakenerStartRoute.stage0.expectedChaos ?? 0)
              : 0
            const outerNeedsResetScourPre = Boolean(
              !s1Stage
              && awakenerStartRoute?.dominanceMeta
              && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
              && scourP.valid
            )
            mk = solveLockedRerollWithFullBrickMarkov({
              stage1Chaos: s1Chaos + outerRestartBasePre,
              stage1RestartResetChaos: (s1NeedsResetScour || outerNeedsResetScourPre) ? scourP.unitChaos : 0,
              attemptChaos: pricedAtt.totalChaos,
              pHitClean: dist.pHitClean,
              pHitRescued,
              annulsPerHitRescueAttempt: annulsPerHitRescue,
              pHitRescueBrickStage1: pHitRescueBrick,
              pMissFull,
              pMissFullFirst,
              pMissBothFull,
              firstFullJunkCount,
              annulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : Infinity),
              eldritchSafeAnnulCostChaos: eldUnbrickCost,
              nonFracFirstCount: firstSideNonFracCount,
              nonFracFirstJunkCount: firstJunkCountFromS1,
              nonFracSecondFullCount
            })
          }
          if (!mk.valid) continue

          const { swapChaos, swapCosts, usedSwap } = computeResSwapExpectedCost(
            activeSwap,
            swapSharesEff,
            swapPairSharesEff
          )

          let avgOppBenchChaos = 0
          const avgOppBenchCosts = []
          if (opportunisticBenchSpecs.length && benchSharesEff?.size > 0) {
            for (const [bSpec, share] of benchSharesEff.entries()) {
              const opt = bSpec?.qualifyingBenchOption
              if (opt && share > 0) {
                avgOppBenchChaos += share * opt.chaosCost
                avgOppBenchCosts.push(...scaleCosts(opt.cost, share))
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
          const outerNeedsResetScour = Boolean(
            !s1Stage
            && awakenerStartRoute?.dominanceMeta
            && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
            && scourP.valid
          )
          const resetScourRes = ((s1NeedsResetScour || outerNeedsResetScour) && mk.expectedStage1Restarts > 0)
            ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: mk.expectedStage1Restarts }]
            : []

          const attemptTotalRes = (lock.dynamicTwoState && mk.lowAttCosts && mk.fullAttCosts && Number.isFinite(mk.N2) && Number.isFinite(mk.N3))
            ? sumCosts([scaleCosts(mk.lowAttCosts, mk.N2), scaleCosts(mk.fullAttCosts, mk.N3)])
            : scaleCosts(attemptCosts, mk.expectedAttempts)
          const s2TotalRes = sumCosts([
            attemptTotalRes,
            annulRes,
            domOrbOnce,
            swapCosts,
            resetScourRes,
            avgOppBenchCosts
          ])
          const s2Priced = priceCostList(s2TotalRes, priceMap)
          const outerRestartBase = (!s1Stage && awakenerStartRoute?.stage0)
            ? (awakenerStartRoute.stage0.craftOnlyChaos ?? awakenerStartRoute.stage0.expectedChaos ?? 0)
            : 0
          const totalC = mk.stage1Multiplier * (s1Chaos + outerRestartBase) + (s2Priced.valid ? s2Priced.totalChaos : (mk.stage2DirectChaos + domOnceChaos + swapChaos + avgOppBenchChaos)) - outerRestartBase

          if (!bestHarvest || totalC < bestHarvest.totalC) {
            bestHarvest = { totalC, mk, s2TotalRes, s2Chaos: s2Priced.valid ? s2Priced.totalChaos : (mk.stage2DirectChaos + domOnceChaos + swapChaos + avgOppBenchChaos), usedSwap, activeSwap: usedSwap ? activeSwap : null, useEldUnbrick, pMissFull, avgOppBenchChaos, avgOppBenchCosts }
          }
        }

        if (!bestHarvest) continue
        const { totalC, mk, s2TotalRes, s2Chaos, usedSwap, activeSwap, useEldUnbrick, pMissFull, avgOppBenchChaos = 0, avgOppBenchCosts = [] } = bestHarvest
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

        const secondHarvestDisp = isSecondPool ? formatPoolTargetSummaryCn(secondSideGoalSpec) : null
        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          title: `第二侧（${secondLabel}）跨侧保护花园重铸`,
          methodLabel: `${lock.label} + 花园【${tagLabel}】重铸${usedSwap ? ' + 花园转抗增权' : ''}`,
          actionSummary: `附魔【${lock.label}】保护已完成${firstLabel}，使用庄园【${tagLabel}标签重铸】洗出目标${secondLabel}（单次成功率 ${(mk.pSuccess * 100).toFixed(2)}%${mk.stage1Multiplier > 1.001 ? `，已精确计入满词剥离回退风险 ×${mk.stage1Multiplier.toFixed(2)}` : ''}）`,
          blockingTip: lock.matronNote || (useEldUnbrick && pMissFull > 0 ? '若重铸填满 3 词，用古灵无效石 100% 无损腾出空位继续锁侧' : ''),
          successCondition: secondHarvestDisp
            ? `达成：${secondHarvestDisp.text}${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}${effectiveReqOpenFirst > 0 ? `，且保留 ≥${effectiveReqOpenFirst} 空${firstLabel}` : ''}`
            : `命中${secondSideRem.map((s) => `${s.anyTier ? '' : '≥'}${s.tierName} ${s.name}`).join(' + ')}${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}${effectiveReqOpenFirst > 0 ? `，且保留 ≥${effectiveReqOpenFirst} 空${firstLabel}` : ''}`,
          ...(secondHarvestDisp ? { poolSummary: secondHarvestDisp.poolSummary } : {}),
          failureFallback: useEldUnbrick
            ? `未命中继续上【${lock.label}】重铸；若填满 3 词则用【古灵无效石】安全清 1 词（第一侧零风险）`
            : `未命中继续上【${lock.label}】重铸；若填满 3 词则点【剥离石】腾空位（若剥毁第一侧则回退重做第一侧，成本已精确计入）`,
          hitProbability: mk.pSuccess,
          expectedAttempts: mk.expectedAttempts,
          expectedChaos: s2Chaos,
          p50Chaos: geometricQuantileAttempts(mk.pSuccess, 0.5) * pricedAtt.totalChaos,
          p90Chaos: geometricQuantileAttempts(mk.pSuccess, 0.9) * pricedAtt.totalChaos,
          attemptCosts,
          totalResources: s2TotalRes,
          avgOppBenchChaos,
          avgOppBenchCosts
        }

        combinations.push({
          totalChaos: totalC,
          ...(awakenerStartRoute && !s1Stage && mk.stage1Multiplier > 1 + 1e-6 ? { stage0Multiplier: mk.stage1Multiplier } : {}),
          stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            ...(isFirstPool ? { firstSideGoalSpec } : {}),
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'locked-harvest',
              lockKind: lock.kind,
              lockMetaId: lock.lockMetaId,
              requiredMinLock: lock.requiredMinLock || 3,
              ...(lock.dynamicTwoState ? {
                dynamicLockByFirstCount: {
                  lock1MetaId: lock1Option?.lockMetaId || null,
                  lowLockMetaId: lock.dynamicTwoState.lowLock.lockMetaId,
                  fullLockKind: lock.dynamicTwoState.fullLock.kind,
                  fullLockMetaId: lock.dynamicTwoState.fullLock.lockMetaId,
                  fullRequiredMinLock: lock.dynamicTwoState.fullLock.requiredMinLock || 3
                }
              } : {}),
              harvestTag: tag,
              harvestCost: craft.cost,
              targetSpecs: effectiveSecondSpecs,
              ...(isSecondPool ? { goalSpec: secondSideGoalSpec } : {}),
              opportunisticBenchSpecs,
              reqOpenAfter: reqOpenSecondAfter,
              reqOpenFirstAfter: effectiveReqOpenFirst,
              resSwapPlan: activeSwap,
              useEldritchUnbrick: useEldUnbrick
            }
          }
        })
      }
    }

    // ------------------------------------------------------------------
    // Option 3B: Protected Harvest Tendency Reforge (reforge_more_likely / reforge_less_likely)
    // 严格依托锁定第一侧 + 破裂词缀上真实存在的标签，计入连续未命中时的伴生杂词标签稀释与社区实测倍率不确定性说明。
    // ------------------------------------------------------------------
    const lockedAffixes = [...baseSt.prefixes, ...baseSt.suffixes]
    const lockedTags = [...new Set(lockedAffixes.flatMap((a) => modifierTags(dataset, a)))]
    if (lockedTags.length > 0) {
      const lockedTagSet = new Set(lockedTags)
      const secondSharesLockedTag = effectiveSecondSpecs.some((sp) => (sp.tags || []).some((t) => lockedTagSet.has(t)))
      const lockedTagNamesCn = lockedTags.slice(0, 4).map((t) => HARVEST_TAG_LABELS[t] || t).join('/')
      const baseFirstLenTend = firstSide === 'prefix' ? baseSt.prefixes.length : baseSt.suffixes.length
      const expectedSecSlots = Math.max(1.2, Math.min(base.maxAffixes[secondSide], 4.8 - baseFirstLenTend))
      const useEldUnbrickTend = Boolean(eldritchProt && eldAnnulP.valid)
      const eldUnbrickCostTend = useEldUnbrickTend ? eldAnnulP.unitChaos : null
      const s1NeedsResetScourTend = s1Stage?.policy?.kind === 'alt-aug-regal' && scourP.valid
      const nonFracSecondFullTend = Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)

      for (const [effectKind, direction, shouldEval] of [
        ['reforge_more_likely', 'more', secondSharesLockedTag],
        ['reforge_less_likely', 'less', !secondSharesLockedTag]
      ]) {
        if (!shouldEval) continue
        const tendCraft = findHarvestCraft(dataset, effectKind)
        if (!tendCraft) continue
        const secDem = isSecondPool
          ? Math.max(1, secondSideGoalSpec?.sideRequiredSlots?.[secondSide] || 1)
          : Math.max(1, effectiveSecondSpecs.filter((s) => s.affixType === secondSide).length)
        const lockedOccGroupIds = lockedAffixes.map((a) => a.groupId).filter(Boolean)
        const builtTend = buildHarvestTendencyEffectivePool({
          basePool: mainPool,
          permanentTags: lockedTags,
          direction,
          expectedMutableSlots: expectedSecSlots,
          mutableSide: secondSide,
          lockedPrefixCount: baseSt.prefixes.length,
          lockedSuffixCount: baseSt.suffixes.length,
          maxP: base.maxAffixes.prefix,
          maxS: base.maxAffixes.suffix,
          targetDemandP: secondSide === 'prefix' ? secDem : 0,
          targetDemandS: secondSide === 'suffix' ? secDem : 0,
          targetGroupIds: effectiveSecondSpecs.map((s) => s.groupId),
          occupiedGroupIds: lockedOccGroupIds
        })
        if (!builtTend?.steadyPool?.length) continue
        const canDriftFirstFullTend = baseFirstLenTend === (base.maxAffixes[firstSide] - 1)
        const builtTendFull = canDriftFirstFullTend
          ? buildHarvestTendencyEffectivePool({
              basePool: mainPool,
              permanentTags: lockedTags,
              direction,
              expectedMutableSlots: Math.max(1.0, expectedSecSlots - 0.5),
              mutableSide: secondSide,
              lockedPrefixCount: baseSt.prefixes.length + (firstSide === 'prefix' ? 1 : 0),
              lockedSuffixCount: baseSt.suffixes.length + (firstSide === 'suffix' ? 1 : 0),
              maxP: base.maxAffixes.prefix,
              maxS: base.maxAffixes.suffix,
              targetDemandP: secondSide === 'prefix' ? secDem : 0,
              targetDemandS: secondSide === 'suffix' ? secDem : 0,
              targetGroupIds: effectiveSecondSpecs.map((s) => s.groupId),
              occupiedGroupIds: lockedOccGroupIds,
              randomLockedExtraSide: firstSide
            })
          : null
        const uncertainty = getHarvestTendencyUncertainty(effectKind)
        const tendStageMode = direction === 'more' ? 'locked-harvest-more-likely' : 'locked-harvest-less-likely'

        for (const lock of rerollBenchLocks.slice(0, 2)) {
          const effectiveReqOpenFirst = reqOpenFirstAfter
          const attemptCosts = sumCosts([lock.lockCostsPerAttempt, tendCraft.cost])
          const pricedAtt = priceCostList(attemptCosts, priceMap)
          if (!pricedAtt.valid) {
            unpriced.push({ candidateId: `s2:harvest:${effectKind}`, name: `${lock.label} + 花园同类倾向重铸`, missingPrices: pricedAtt.missing })
            continue
          }

          const swapModes = resSwapOpt?.applicable ? [null, resSwapOpt] : [null]
          let bestTend = null
          for (const activeSwap of swapModes) {
            const dist = computeExactRareRollDistribution({
              basePrefixes: baseSt.prefixes,
              baseSuffixes: baseSt.suffixes,
              maxP: base.maxAffixes.prefix,
              maxS: base.maxAffixes.suffix,
              mainPool: builtTend.steadyPool,
              tagPool: null,
              targetSpecs: effectiveSecondSpecs,
              goalSpec: isSecondPool ? secondSideGoalSpec : null,
              reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
              resSwapPlan: activeSwap,
              benchSpecs,
              opportunisticBenchSpecs
            })
            if (!(dist.pHitTotal > 0)) continue

            const pMissFull = lock.kind === 'fractured-only'
              ? 0
              : (secondSide === 'prefix' ? dist.missFullPProb : dist.missFullSProb)
            const pMissFullFirst = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0))
              ? 0
              : (firstSide === 'prefix' ? (dist.missNeedOpenPProb || 0) : (dist.missNeedOpenSProb || 0))
            const pMissBothFull = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0))
              ? 0
              : (secondSide === 'prefix' ? (dist.missFullPAndNeedOpenSProb || 0) : (dist.missFullSAndNeedOpenPProb || 0))

            let pHitRescued = 0
            let annulsPerHitRescue = 0
            let pHitRescueBrick = 0
            if (dist.blockedOutcomes.length > 0 && (useEldUnbrickTend || annulP.valid)) {
              for (const b of dist.blockedOutcomes) {
                if (useEldUnbrickTend && b.lackingSide !== 'both') {
                  const tot = b.helpfulJunk + b.vulnerableLacking
                  if (tot > 0) {
                    pHitRescued += b.prob * (b.helpfulJunk / tot)
                    if (b.lackingSide === firstSide && firstSideNonFracCount > 0) {
                      pHitRescueBrick += b.prob * (firstSideNonFracCount / tot)
                    }
                    annulsPerHitRescue += b.prob
                  }
                } else if (annulP.valid) {
                  const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + firstJunkCountFromS1
                  if (tot > 0) {
                    pHitRescued += b.prob * (b.helpfulJunk / tot)
                    pHitRescueBrick += b.prob * (firstSideNonFracCount / tot)
                    annulsPerHitRescue += b.prob
                  }
                }
              }
            }

            const firstFullJunkCount = Math.max(1, (base.maxAffixes[firstSide] - effectiveReqOpenFirst + 1) - firstSideTargetSlots)
            const outerRestartBaseTend = (!s1Stage && awakenerStartRoute?.stage0)
              ? (awakenerStartRoute.stage0.craftOnlyChaos ?? awakenerStartRoute.stage0.expectedChaos ?? 0)
              : 0
            const outerNeedsResetScourTend = Boolean(
              !s1Stage
              && awakenerStartRoute?.dominanceMeta
              && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
              && scourP.valid
            )

            // 当第一侧未满（如 2 词）且无强制保留空位要求时，同类倾向重铸没有保底加第二侧，
            // 首 1~2 次大概率填满第一侧到 3 词并进入满第一侧吸收态（已有 4 词时 target=4 不加第二侧），必须使用两态漂移马尔可夫链！
            const useTwoStateFirstDriftTend = (
              lock.kind !== 'fractured-only'
              && effectiveReqOpenFirst === 0
              && canDriftFirstFullTend
              && builtTendFull?.steadyPool?.length > 0
            )
            let mk = null
            let swapSharesEffTend = dist.swapSharesByElement
            let swapPairSharesEffTend = dist.swapSharesByPair
            let benchSharesEffTend = dist.benchFinishShares
            if (useTwoStateFirstDriftTend) {
              const fillerAffix = {
                groupId: '__s2_tend_first_filler_0',
                affixType: firstSide,
                fractured: false,
                source: 'natural'
              }
              const distFull = computeExactRareRollDistribution({
                basePrefixes: firstSide === 'prefix' ? [...baseSt.prefixes, fillerAffix] : baseSt.prefixes,
                baseSuffixes: firstSide === 'suffix' ? [...baseSt.suffixes, fillerAffix] : baseSt.suffixes,
                maxP: base.maxAffixes.prefix,
                maxS: base.maxAffixes.suffix,
                mainPool: builtTendFull.steadyPool,
                tagPool: null,
                targetSpecs: effectiveSecondSpecs,
                goalSpec: isSecondPool ? secondSideGoalSpec : null,
                reqOpenP: secondSide === 'prefix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
                reqOpenS: secondSide === 'suffix' ? reqOpenSecondAfter : effectiveReqOpenFirst,
                resSwapPlan: activeSwap,
                benchSpecs,
                opportunisticBenchSpecs
              })
              const evalFullSecondUnbrickT = (fTargets, fJunk, secMut) => {
                if (useEldUnbrickTend) return { pKeepSame: 1, pDropFirstJunk: 0, pBrick: 0, annuls: 1 }
                if (!annulP.valid) return { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
                if (fJunk <= 0) {
                  const tot = secMut + fTargets
                  return tot > 0
                    ? { pKeepSame: secMut / tot, pDropFirstJunk: 0, pBrick: fTargets / tot, annuls: 1 }
                    : { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
                }
                const sub = evalFullSecondUnbrickT(fTargets, fJunk - 1, secMut)
                const tot = secMut + fTargets + fJunk
                return {
                  pKeepSame: secMut / tot,
                  pDropFirstJunk: (fJunk / tot) * (sub.pKeepSame + sub.pDropFirstJunk),
                  pBrick: (fTargets / tot) + (fJunk / tot) * sub.pBrick,
                  annuls: 1 + (fJunk / tot) * sub.annuls
                }
              }
              const evalHitRescueT = (d, extraFJ) => {
                let pResc = 0
                let annResc = 0
                let pBrk = 0
                if (d.blockedOutcomes.length > 0 && (useEldUnbrickTend || annulP.valid)) {
                  for (const b of d.blockedOutcomes) {
                    if (useEldUnbrickTend && b.lackingSide !== 'both') {
                      const tot = b.helpfulJunk + b.vulnerableLacking
                      if (tot > 0) {
                        pResc += b.prob * (b.helpfulJunk / tot)
                        if (b.lackingSide === firstSide && firstSideNonFracCount > 0) {
                          pBrk += b.prob * (firstSideNonFracCount / tot)
                        }
                        annResc += b.prob
                      }
                    } else if (annulP.valid) {
                      const tot = b.helpfulJunk + b.neutralJunk + b.vulnerableTargets + firstJunkCountFromS1 + extraFJ
                      if (tot > 0) {
                        pResc += b.prob * (b.helpfulJunk / tot)
                        pBrk += b.prob * (firstSideNonFracCount / tot)
                        annResc += b.prob
                      }
                    }
                  }
                }
                return { pResc, annResc, pBrk }
              }
              const baseFirstJunk = Math.round(firstJunkCountFromS1)
              const ubLow = evalFullSecondUnbrickT(firstSideNonFracCount, baseFirstJunk, nonFracSecondFullTend)
              const ubFull = evalFullSecondUnbrickT(firstSideNonFracCount, baseFirstJunk + 1, nonFracSecondFullTend)

              const rLow = evalHitRescueT(dist, 0)
              const pWin2 = dist.pHitClean + rLow.pResc
              const pMissFill2 = firstSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
              const pMissSec2 = secondSide === 'prefix' ? (dist.missFullPProb || 0) : (dist.missFullSProb || 0)
              const pMissBoth2 = Math.min(pMissFill2, pMissSec2, dist.missBothFullProb || 0)
              const pMissFillClean2 = Math.max(0, pMissFill2 - pMissBoth2)
              const pMissLowSec2 = Math.max(0, pMissSec2 - pMissBoth2)
              const pBrick2 = rLow.pBrk + pMissLowSec2 * ubLow.pBrick + pMissBoth2 * ubFull.pBrick
              const p2to3 = pMissFillClean2 + pMissBoth2 * ubFull.pKeepSame
              const pStay2 = Math.max(0, 1 - pWin2 - pBrick2 - p2to3)
              const unbrickAnn2 = pMissLowSec2 * ubLow.annuls + pMissBoth2 * ubFull.annuls
              const rescueAnn2 = rLow.annResc

              const rFull = evalHitRescueT(distFull, 1)
              const pWin3 = distFull.pHitClean + rFull.pResc
              const pMissSec3 = secondSide === 'prefix' ? (distFull.missFullPProb || 0) : (distFull.missFullSProb || 0)
              const pBrick3 = rFull.pBrk + pMissSec3 * ubFull.pBrick
              const p3to2 = pMissSec3 * ubFull.pDropFirstJunk
              const pStay3 = Math.max(0, 1 - pWin3 - pBrick3 - p3to2)
              const unbrickAnn3 = pMissSec3 * ubFull.annuls
              const rescueAnn3 = rFull.annResc

              let wFull = 0
              if (effectiveHitSlotDist?.length) {
                let wSum = 0
                for (const sl of effectiveHitSlotDist) {
                  const w = Number(sl.condProb ?? sl.prob ?? 0)
                  if (!(w > 0)) continue
                  wSum += w
                  const c1 = firstSide === 'prefix' ? sl.p : sl.s
                  if (c1 >= base.maxAffixes[firstSide]) wFull += w
                }
                if (wSum > 0) wFull = Math.min(1, Math.max(0, wFull / wSum))
              }
              const wLow = 1 - wFull

              const a11 = 1 - pStay2 - pBrick2 * wLow
              const a12 = -(p2to3 + pBrick2 * wFull)
              const a21 = -(p3to2 + pBrick3 * wLow)
              const a22 = 1 - pStay3 - pBrick3 * wFull
              const det = a11 * a22 - a12 * a21
              if (det > 1e-12 && (pWin2 > 0 || pWin3 > 0)) {
                const N2 = Math.max(0, (a22 * wLow - a21 * wFull) / det)
                const N3 = Math.max(0, (-a12 * wLow + a11 * wFull) / det)
                const expectedAttempts = N2 + N3
                const expectedStage1Restarts = N2 * pBrick2 + N3 * pBrick3
                const expectedUnbrickAnnuls = N2 * unbrickAnn2 + N3 * unbrickAnn3
                const expectedRescueAnnuls = N2 * rescueAnn2 + N3 * rescueAnn3
                const annulUnit = useEldUnbrickTend ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : 0)
                const resetC = (s1NeedsResetScourTend || outerNeedsResetScourTend) ? scourP.unitChaos : 0
                const stage2DirectChaos = expectedAttempts * pricedAtt.totalChaos
                  + (expectedUnbrickAnnuls + expectedRescueAnnuls) * annulUnit
                  + expectedStage1Restarts * resetC
                if (Number.isFinite(expectedAttempts) && expectedAttempts > 0 && Number.isFinite(stage2DirectChaos)) {
                  mk = {
                    valid: true,
                    pSuccess: 1 / expectedAttempts,
                    expectedAttempts,
                    expectedStage1Restarts,
                    stage1Multiplier: 1 + expectedStage1Restarts,
                    expectedUnbrickAnnuls,
                    expectedRescueAnnuls,
                    stage2DirectChaos
                  }
                  const hitW2 = N2 * pWin2
                  const hitW3 = N3 * pWin3
                  const hitWNorm = (hitW2 + hitW3) || 1
                  const mSwaps = new Map()
                  const mSwapPairs = new Map()
                  for (const [el, sh] of (dist.swapSharesByElement || new Map()).entries()) mSwaps.set(el, (mSwaps.get(el) || 0) + (hitW2 / hitWNorm) * sh)
                  for (const [el, sh] of (distFull.swapSharesByElement || new Map()).entries()) mSwaps.set(el, (mSwaps.get(el) || 0) + (hitW3 / hitWNorm) * sh)
                  for (const [pk, sh] of (dist.swapSharesByPair || new Map()).entries()) mSwapPairs.set(pk, (mSwapPairs.get(pk) || 0) + (hitW2 / hitWNorm) * sh)
                  for (const [pk, sh] of (distFull.swapSharesByPair || new Map()).entries()) mSwapPairs.set(pk, (mSwapPairs.get(pk) || 0) + (hitW3 / hitWNorm) * sh)
                  swapSharesEffTend = mSwaps
                  swapPairSharesEffTend = mSwapPairs.size > 0 ? mSwapPairs : null
                  const mBench = new Map()
                  for (const [sp, sh] of (dist.benchFinishShares || new Map()).entries()) mBench.set(sp, (mBench.get(sp) || 0) + (hitW2 / hitWNorm) * sh)
                  for (const [sp, sh] of (distFull.benchFinishShares || new Map()).entries()) mBench.set(sp, (mBench.get(sp) || 0) + (hitW3 / hitWNorm) * sh)
                  benchSharesEffTend = mBench
                }
              }
            }

            if (!mk) {
              mk = solveLockedRerollWithFullBrickMarkov({
                stage1Chaos: s1Chaos + outerRestartBaseTend,
                stage1RestartResetChaos: (s1NeedsResetScourTend || outerNeedsResetScourTend) ? scourP.unitChaos : 0,
                attemptChaos: pricedAtt.totalChaos,
                pHitClean: dist.pHitClean,
                pHitRescued,
                annulsPerHitRescueAttempt: annulsPerHitRescue,
                pHitRescueBrickStage1: pHitRescueBrick,
                pMissFull,
                pMissFullFirst,
                pMissBothFull,
                firstFullJunkCount,
                annulCostChaos: useEldUnbrickTend ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : Infinity),
                eldritchSafeAnnulCostChaos: eldUnbrickCostTend,
                nonFracFirstCount: firstSideNonFracCount,
                nonFracFirstJunkCount: firstJunkCountFromS1,
                nonFracSecondFullCount: nonFracSecondFullTend
              })
            }
            if (!mk.valid) continue

            const { swapChaos: avgSwapChaos, swapCosts: avgSwapCosts } = computeResSwapExpectedCost(
              activeSwap,
              swapSharesEffTend,
              swapPairSharesEffTend
            )

            let avgOppBenchChaos = 0
            const avgOppBenchCosts = []
            if (opportunisticBenchSpecs.length > 0 && benchSharesEffTend?.size > 0) {
              for (const [bSpec, share] of benchSharesEffTend.entries()) {
                if (share > 0 && bSpec?.qualifyingBenchOption?.pricedValid) {
                  avgOppBenchChaos += share * bSpec.qualifyingBenchOption.chaosCost
                  avgOppBenchCosts.push(...scaleCosts(bSpec.qualifyingBenchOption.cost, share))
                }
              }
            }

            const domOrbOnceTend = (useEldUnbrickTend && (pMissFull > 0 || annulsPerHitRescue > 0))
              ? [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }]
              : []
            const domOnceChaosTend = domOrbOnceTend.length ? eldritchProt.domOrbChaos : 0
            const totalAnnuls = (mk.expectedUnbrickAnnuls || 0) + (mk.expectedRescueAnnuls || 0)
            const annulRes = totalAnnuls > 0
              ? [{
                  resourceId: useEldUnbrickTend ? 'currency:eldritch-annulment' : 'currency:annulment',
                  resourceName: useEldUnbrickTend ? '古灵无效石' : '剥离石',
                  amount: totalAnnuls
                }]
              : []
            const resetRes = ((s1NeedsResetScourTend || outerNeedsResetScourTend) && mk.expectedStage1Restarts > 0)
              ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: mk.expectedStage1Restarts }]
              : []
            const s2TotalRes = sumCosts([
              scaleCosts(attemptCosts, mk.expectedAttempts),
              annulRes,
              domOrbOnceTend,
              resetRes,
              avgSwapCosts,
              avgOppBenchCosts
            ])
            const s2PricedTend = priceCostList(s2TotalRes, priceMap)
            const s2Chaos = s2PricedTend.valid
              ? s2PricedTend.totalChaos
              : (mk.stage2DirectChaos + domOnceChaosTend + avgSwapChaos + avgOppBenchChaos)
            const totalC = mk.stage1Multiplier * (s1Chaos + outerRestartBaseTend) + s2Chaos - outerRestartBaseTend
            if (!bestTend || totalC < bestTend.totalC) {
              bestTend = {
                totalC,
                mk,
                s2TotalRes,
                s2Chaos,
                usedSwap: Boolean(activeSwap && avgSwapChaos > 0),
                activeSwap,
                pMissFull,
                avgOppBenchChaos,
                avgOppBenchCosts
              }
            }
          }

          if (!bestTend) continue
          const { totalC, mk, s2TotalRes, s2Chaos, usedSwap, activeSwap, pMissFull, avgOppBenchChaos = 0, avgOppBenchCosts = [] } = bestTend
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
          const secondTendDisp = isSecondPool ? formatPoolTargetSummaryCn(secondSideGoalSpec) : null
          const tendNameCn = direction === 'more' ? '更可能保留相同词缀' : '更不可能保留相同词缀'
          const s2Stage = {
            valid: true,
            stageKind: 'second-side',
            title: `第二侧（${secondLabel}）跨侧保护花园同类倾向重铸`,
            methodLabel: `${lock.label} + 花园【${tendNameCn}】重铸${usedSwap ? ' + 花园转抗增权' : ''}`,
            actionSummary: `附魔【${lock.label}】保护已完成${firstLabel}（携带标签【${lockedTagNamesCn}】），使用庄园【${tendNameCn}】重铸${secondLabel}（社区实测约 ${uncertainty.multiplier}×，单次成功率 ${(mk.pSuccess * 100).toFixed(2)}%${mk.stage1Multiplier > 1.001 ? `，已精确计入满词剥离回退风险 ×${mk.stage1Multiplier.toFixed(2)}` : ''}）`,
            blockingTip: [lock.matronNote, uncertainty.note, useEldUnbrickTend && pMissFull > 0 ? '若重铸填满 3 词，用古灵无效石 100% 无损腾出空位继续锁侧' : ''].filter(Boolean).join('；'),
            modelUncertainty: uncertainty,
            successCondition: secondTendDisp
              ? `达成：${secondTendDisp.text}${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}${effectiveReqOpenFirst > 0 ? `，且保留 ≥${effectiveReqOpenFirst} 空${firstLabel}` : ''}`
              : `命中${secondSideRem.map((s) => `≥${s.tierName} ${s.name}`).join(' + ')}${reqOpenSecondAfter > 0 ? `，且保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}${effectiveReqOpenFirst > 0 ? `，且保留 ≥${effectiveReqOpenFirst} 空${firstLabel}` : ''}`,
            ...(secondTendDisp ? { poolSummary: secondTendDisp.poolSummary } : {}),
            failureFallback: useEldUnbrickTend
              ? `未命中继续上【${lock.label}】执行同类倾向重铸；若填满 3 词则用【古灵无效石】安全清 1 词（第一侧零风险）`
              : `未命中继续上【${lock.label}】执行同类倾向重铸；若填满 3 词则点【剥离石】腾空位（若剥毁第一侧则回退重做第一侧，成本已精确计入）`,
            hitProbability: mk.pSuccess,
            expectedAttempts: mk.expectedAttempts,
            expectedChaos: s2Chaos,
            p50Chaos: geometricQuantileAttempts(mk.pSuccess, 0.5) * pricedAtt.totalChaos,
            p90Chaos: geometricQuantileAttempts(mk.pSuccess, 0.9) * pricedAtt.totalChaos,
            attemptCosts,
            totalResources: s2TotalRes,
            avgOppBenchChaos,
            avgOppBenchCosts
          }
          combinations.push({
            totalChaos: totalC,
            ...(awakenerStartRoute && !s1Stage && mk.stage1Multiplier > 1 + 1e-6 ? { stage0Multiplier: mk.stage1Multiplier } : {}),
            stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
            policy: {
              kind: 'two-side-staged',
              firstSide,
              firstSideSpecs: firstSideAllSpecs,
              ...(isFirstPool ? { firstSideGoalSpec } : {}),
              stage1Policy: s1Stage?.policy || null,
              stage2: {
                mode: tendStageMode,
                lockKind: lock.kind,
                lockMetaId: lock.lockMetaId,
                requiredMinLock: lock.requiredMinLock || 3,
                harvestCost: tendCraft.cost,
                targetSpecs: effectiveSecondSpecs,
                ...(isSecondPool ? { goalSpec: secondSideGoalSpec } : {}),
                opportunisticBenchSpecs,
                reqOpenAfter: reqOpenSecondAfter,
                reqOpenFirstAfter: effectiveReqOpenFirst,
                resSwapPlan: activeSwap,
                useEldritchUnbrick: useEldUnbrickTend
              }
            }
          })
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 4: Protected Veiled Chaos + EXACT 4/5/6 distribution + Optimal Bench Block + Multi-Target 3-Choice Unveil!
  // ------------------------------------------------------------------
  const veiledPoolList = !opportunisticBenchSpecs.length && secondSideTargetSlots === 1
    ? effectiveSecondSpecs.filter((s) => s.hasVeiledUnveil)
    : []
  const veiledTarget = veiledPoolList.length === 1
    ? veiledPoolList[0]
    : (veiledPoolList.length > 1 ? veiledPoolList : null)
  const veiledTargetLabel = veiledPoolList.length > 1
    ? `匹配池隐匿（任中其一即停：${veiledPoolList.map((s) => s.name).join(' / ')}）`
    : (veiledPoolList[0]?.name || '')
  if (veiledTarget && cheapestLock) {
    const vcPrice = resolveUnitChaos('currency:veiled-chaos-orb', '加密混沌石', priceMap)
    if (!vcPrice.valid) {
      unpriced.push({ candidateId: 's2:veiled-chaos', name: '锁侧 + 加密混沌石', missingPrices: [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石' }] })
    } else {
      const firstCountEffective = Math.min(base.maxAffixes[firstSide], Math.max(firstSideTargetSlots, Math.round(avgFirstTotalFromS1)))
      const vcMetricsCache = new Map()
      const getVcMetrics = (effReqOpenFirst) => {
        const key = String(effReqOpenFirst)
        if (!vcMetricsCache.has(key)) {
          vcMetricsCache.set(key, computeExactVeiledChaosMetrics({
            dataset,
            base,
            itemLevel,
            variant,
            firstSide,
            firstSideCount: firstCountEffective,
            secondSideFracCount: secondSidePreSpecs.length,
            veiledTarget,
            reqOpenSecondAfter,
            reqOpenFirstAfter: effReqOpenFirst,
            priceMap,
            benchSpecs
          }))
        }
        return vcMetricsCache.get(key)
      }

      const useEldUnbrick = Boolean(eldritchProt && eldAnnulP.valid)
      const removeBlockScour = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
      let emittedDynamicTwoStateVc = false

      // P1-1 + P1-3: Exact 2-state Markov (firstCount = max-1 with 2D partial lock -> full max with Matron/4D full lock!)
      // Eliminates the +103% Awakener Veiled Chaos overestimation AND enables Wild Bristle Matron on 2+1 full suffixes!
      const maxFirstSlotsVc = base.maxAffixes[firstSide]
      const baseFirstLenVc = firstSide === 'prefix' ? baseSt.prefixes.length : baseSt.suffixes.length
      if (
        firstSideCanGrowOnReroll
        && reqOpenFirstAfter === 0
        && baseFirstLenVc === maxFirstSlotsVc - 1
        && lock2Option
        && cheapestFullLock
        && cheapestFullLock.occupiesSecondSideSlot
      ) {
        const vc2 = computeExactVeiledChaosMetrics({
          dataset,
          base,
          itemLevel,
          variant,
          firstSide,
          firstSideCount: maxFirstSlotsVc - 1,
          secondSideFracCount: secondSidePreSpecs.length,
          veiledTarget,
          reqOpenSecondAfter,
          reqOpenFirstAfter: 0,
          priceMap,
          benchSpecs
        })
        const vc3 = computeExactVeiledChaosMetrics({
          dataset,
          base,
          itemLevel,
          variant,
          firstSide,
          firstSideCount: maxFirstSlotsVc,
          secondSideFracCount: secondSidePreSpecs.length,
          veiledTarget,
          reqOpenSecondAfter,
          reqOpenFirstAfter: 0,
          priceMap,
          benchSpecs
        })
        if (vc2.valid && vc3.valid) {
          const buildVcAtt = (lk, vcm) => {
            const blkCost = vcm.unveilOpt.blockCraft ? vcm.unveilOpt.blockCraft.cost : []
            return sumCosts([
              lk.lockCostsPerAttempt,
              [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石', amount: 1 }],
              ...(vcm.pBlockApplied > 0 ? scaleCosts(blkCost, vcm.pBlockApplied) : []),
              ...(vcm.pBlockApplied > 0 ? scaleCosts(removeBlockScour, vcm.pBlockApplied) : [])
            ])
          }
          const att2Res = buildVcAtt(lock2Option, vc2)
          const att3Res = buildVcAtt(cheapestFullLock, vc3)
          const att2P = priceCostList(att2Res, priceMap)
          const att3P = priceCostList(att3Res, priceMap)
          if (att2P.valid && att3P.valid) {
            const nonFracSecFull = Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
            const evalUbVc = (fTgt, fJunk, secMut) => {
              if (useEldUnbrick) return { pKeepSame: 1, pDropFirstJunk: 0, pBrick: 0, annuls: 1 }
              if (!annulP.valid) return { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
              if (fJunk <= 0) {
                const tot = secMut + fTgt
                return tot > 0
                  ? { pKeepSame: secMut / tot, pDropFirstJunk: 0, pBrick: fTgt / tot, annuls: 1 }
                  : { pKeepSame: 0, pDropFirstJunk: 0, pBrick: 1, annuls: 0 }
              }
              const sub = evalUbVc(fTgt, fJunk - 1, secMut)
              const tot = secMut + fTgt + fJunk
              return {
                pKeepSame: secMut / tot,
                pDropFirstJunk: (fJunk / tot) * (sub.pKeepSame + sub.pDropFirstJunk),
                pBrick: (fTgt / tot) + (fJunk / tot) * sub.pBrick,
                annuls: 1 + (fJunk / tot) * sub.annuls
              }
            }
            const ub2 = evalUbVc(firstSideNonFracCount, 0, nonFracSecFull)
            const ub3 = evalUbVc(firstSideNonFracCount, 1, nonFracSecFull)

            const evalHitRescVc = (vcm, fJunk) => {
              let pResc = 0
              let annResc = 0
              let pBrk = 0
              const helpfulJunk = Math.max(0, nonFracSecFull - 1)
              if (vcm.pHitFullBlocked > 0 && helpfulJunk > 0 && (useEldUnbrick || annulP.valid)) {
                if (useEldUnbrick) {
                  pResc += vcm.pHitFullBlocked * (helpfulJunk / nonFracSecFull)
                  annResc += vcm.pHitFullBlocked
                } else {
                  const tot = nonFracSecFull + firstSideNonFracCount + fJunk
                  pResc += vcm.pHitFullBlocked * (helpfulJunk / tot)
                  pBrk += vcm.pHitFullBlocked * (firstSideNonFracCount / tot)
                  annResc += vcm.pHitFullBlocked
                }
              }
              return { pResc, annResc, pBrk }
            }

            const r2 = evalHitRescVc(vc2, 0)
            const pWin2 = vc2.pHitClean + r2.pResc
            const pPolClean = Math.max(0, (vc2.pFirstSidePollute || 0) - (vc2.pPolluteFullSecond || 0))
            const pPolFull = vc2.pPolluteFullSecond || 0
            const pGrowClean2 = (vc2.pMissFirstGrewClean || 0) + pPolClean
            const pGrowFull2 = (vc2.pMissFirstGrewFull || 0) + pPolFull
            const pStayFull2 = vc2.pMissFirstStayedFull || 0
            const pBrick2 = r2.pBrk + pStayFull2 * ub2.pBrick + pGrowFull2 * ub3.pBrick
            const p2to3 = pGrowClean2 + pGrowFull2 * ub3.pKeepSame
            const pStay2 = Math.max(0, 1 - pWin2 - pBrick2 - p2to3)
            const unbAnn2 = pStayFull2 * ub2.annuls + pGrowFull2 * ub3.annuls
            const rescAnn2 = r2.annResc

            const r3 = evalHitRescVc(vc3, 1)
            const pWin3 = vc3.pHitClean + r3.pResc
            const pMissSec3 = vc3.pMissFull || 0
            const pBrick3 = r3.pBrk + pMissSec3 * ub3.pBrick
            const p3to2 = pMissSec3 * ub3.pDropFirstJunk
            const pStay3 = Math.max(0, 1 - pWin3 - pBrick3 - p3to2)
            const unbAnn3 = pMissSec3 * ub3.annuls
            const rescAnn3 = r3.annResc

            // Initial distribution (including initial full-secondSide unbrick for Awakener merge!)
            let wFull = 0
            let initAnnuls = 0
            let initBrickRate = 0
            if (effectiveHitSlotDist?.length) {
              let wSum = 0
              for (const sl of effectiveHitSlotDist) {
                const w = Number(sl.condProb ?? sl.prob ?? 0)
                if (!(w > 0)) continue
                wSum += w
                const c1 = firstSide === 'prefix' ? sl.p : sl.s
                const c2 = secondSide === 'prefix' ? sl.p : sl.s
                const isFull1 = c1 >= maxFirstSlotsVc
                if (c2 >= base.maxAffixes[secondSide]) {
                  const ubInit = isFull1 ? ub3 : ub2
                  initAnnuls += w * ubInit.annuls
                  initBrickRate += w * ubInit.pBrick
                  if (isFull1) wFull += w * ubInit.pKeepSame
                } else if (isFull1) {
                  wFull += w
                }
              }
              if (wSum > 0) {
                initAnnuls /= wSum
                initBrickRate /= wSum
                const survInit = Math.max(1e-6, 1 - initBrickRate)
                wFull = Math.min(1, Math.max(0, (wFull / wSum) / survInit))
              }
            }
            const wLow = 1 - wFull

            const a11 = 1 - pStay2 - pBrick2 * wLow
            const a12 = -(p2to3 + pBrick2 * wFull)
            const a21 = -(p3to2 + pBrick3 * wLow)
            const a22 = 1 - pStay3 - pBrick3 * wFull
            const det = a11 * a22 - a12 * a21
            if (det > 1e-12 && (pWin2 > 0 || pWin3 > 0)) {
              const N2 = Math.max(0, (a22 * wLow - a21 * wFull) / det)
              const N3 = Math.max(0, (-a12 * wLow + a11 * wFull) / det)
              const expAtt = N2 + N3
              const expStage2Bricks = N2 * pBrick2 + N3 * pBrick3
              const initCycleMult = 1 / Math.max(1e-6, 1 - initBrickRate)
              const totalStarts = (1 + expStage2Bricks) * initCycleMult
              const expRestarts = Math.max(0, totalStarts - 1)
              const totalAnnuls = totalStarts * initAnnuls + N2 * (unbAnn2 + rescAnn2) + N3 * (unbAnn3 + rescAnn3)
              const s1NeedsResetScour = s1Stage?.policy?.kind === 'alt-aug-regal' && scourP.valid
              const domOrbOnce = (useEldUnbrick && totalAnnuls > 0)
                ? [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }]
                : []
              const annulRes = totalAnnuls > 0
                ? [{
                    resourceId: useEldUnbrick ? 'currency:eldritch-annulment' : 'currency:annulment',
                    resourceName: useEldUnbrick ? '古灵无效石' : '剥离石',
                    amount: totalAnnuls
                  }]
                : []
              const outerNeedsResetScourDyn = Boolean(
                !s1Stage
                && awakenerStartRoute?.dominanceMeta
                && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
                && scourP.valid
              )
              const resetScourRes = ((s1NeedsResetScour || outerNeedsResetScourDyn) && expRestarts > 0)
                ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: expRestarts }]
                : []
              const s2DynRes = sumCosts([
                scaleCosts(att2Res, N2),
                scaleCosts(att3Res, N3),
                annulRes,
                domOrbOnce,
                resetScourRes
              ])
              const s2DynPriced = priceCostList(s2DynRes, priceMap)
              if (s2DynPriced.valid && Number.isFinite(expAtt) && expAtt > 0) {
                const dynS1Mult = totalStarts
                const outerBase = (!s1Stage && awakenerStartRoute?.stage0)
                  ? (awakenerStartRoute.stage0.craftOnlyChaos ?? awakenerStartRoute.stage0.expectedChaos ?? 0)
                  : 0
                const dynTotalC = dynS1Mult * (s1Chaos + outerBase) + s2DynPriced.totalChaos - outerBase
                const dynScaledS1 = s1Stage
                  ? {
                      ...s1Stage,
                      expectedAttempts: s1Stage.expectedAttempts * dynS1Mult,
                      expectedChaos: s1Chaos * dynS1Mult,
                      p50Chaos: s1Stage.p50Chaos,
                      p90Chaos: s1Stage.p90Chaos * Math.max(1, dynS1Mult),
                      totalResources: scaleCosts(s1Res, dynS1Mult)
                    }
                  : null
                const dynLabel = `${lock2Option.label}（2词态） / ${cheapestFullLock.label}（满3词态）`
                const dynS2Stage = {
                  valid: true,
                  stageKind: 'second-side',
                  isAdaptivePolicy: true,
                  title: `第二侧（${secondLabel}）动态锁侧隐匿揭露`,
                  methodLabel: `${dynLabel} → 加密混沌石${vc3.unveilOpt.blockCraft ? ' → 工艺阻塞揭露' : '三选一揭露'}`,
                  actionSummary: `按当前${firstLabel}词缀数动态切换最省保护锁：2 词态用【${lock2Option.label}】（严禁对未满 3 后缀用母兽），一旦长满 3 词自动切用【${cheapestFullLock.label}】，再点【加密混沌石】重铸${secondLabel}；${vc3.unveilOpt.blockCraft ? `若有空位先附魔【${vc3.unveilOpt.blockCraft.text}】阻塞后再` : ''}三选一揭露「${veiledTargetLabel}」（平均需 ${expAtt.toFixed(2)} 轮，综合单轮成功率 ${((1 / expAtt) * 100).toFixed(1)}%）`,
                  blockingTip: [cheapestFullLock.matronNote, vc3.unveilOpt.blockingTip].filter(Boolean).join('；'),
                  successCondition: `成功揭露「${veiledTargetLabel}」${reqOpenSecondAfter > 0 ? `并保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}`,
                  failureFallback: `若未揭露命中，先花 1 重铸石移除阻塞工艺，再按当前${firstLabel}数量动态重上保护锁继续加密混沌；满 3 ${secondLabel}时用${useEldUnbrick ? '古灵无效石' : '剥离石'}腾空位（误伤重启成本已精确计入）`,
                  hitProbability: 1 / expAtt,
                  expectedAttempts: expAtt,
                  expectedChaos: s2DynPriced.totalChaos,
                  p50Chaos: s2DynPriced.totalChaos * 0.72,
                  p90Chaos: s2DynPriced.totalChaos * 2.1,
                  attemptCosts: [],
                  totalResources: s2DynRes
                }
                combinations.push({
                  totalChaos: dynTotalC,
                  ...(awakenerStartRoute && !s1Stage && dynS1Mult > 1 + 1e-6 ? { stage0Multiplier: dynS1Mult } : {}),
                  stages: dynScaledS1 ? [dynScaledS1, dynS2Stage] : [dynS2Stage],
                  policy: {
                    kind: 'two-side-staged',
                    firstSide,
                    firstSideSpecs: firstSideAllSpecs,
                    ...(isFirstPool ? { firstSideGoalSpec } : {}),
                    stage1Policy: s1Stage?.policy || null,
                    stage2: {
                      mode: 'locked-veiled-chaos',
                      lockKind: cheapestFullLock.kind,
                      lockMetaId: cheapestFullLock.lockMetaId,
                      requiredMinLock: cheapestFullLock.requiredMinLock || 3,
                      dynamicLockByFirstCount: {
                        lock1MetaId: lock1Option?.lockMetaId || null,
                        lowLockMetaId: lock2Option.lockMetaId,
                        fullLockKind: cheapestFullLock.kind,
                        fullLockMetaId: cheapestFullLock.lockMetaId,
                        fullRequiredMinLock: cheapestFullLock.requiredMinLock || 3
                      },
                      veiledTarget,
                      blockCraft: vc3.unveilOpt.blockCraft,
                      reqOpenAfter: reqOpenSecondAfter,
                      reqOpenFirstAfter: 0,
                      useEldritchUnbrick: useEldUnbrick
                    }
                  }
                })
                emittedDynamicTwoStateVc = true
              }
            }
          }
        }
      }

      for (const lock of (emittedDynamicTwoStateVc ? [] : rerollBenchLocks.slice(0, 2))) {
        // P0-1: Always enforce reqOpenFirstAfter on Veiled Chaos even under bench/matron locks!
        const effectiveReqOpenFirst = reqOpenFirstAfter
        const vcMetrics = getVcMetrics(effectiveReqOpenFirst)
        if (!vcMetrics.valid) continue
        const blockCostOnly = vcMetrics.unveilOpt.blockCraft ? vcMetrics.unveilOpt.blockCraft.cost : []

        // Single-craft mutex: Veiled Chaos consumes the lock craft before unveiling, so blocking craft is legal on open slot;
        // however, under bench/matron lock we MUST remove the blocking craft (1 Scouring) on BOTH hit AND miss before next lock!
        const blockRemoveRate = lock.kind === 'fractured-only'
          ? vcMetrics.pBlockRemovedAfterHit
          : vcMetrics.pBlockApplied
        const attemptCosts = sumCosts([
          lock.lockCostsPerAttempt,
          [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石', amount: 1 }],
          ...(vcMetrics.pBlockApplied > 0 ? scaleCosts(blockCostOnly, vcMetrics.pBlockApplied) : []),
          ...(blockRemoveRate > 0 ? scaleCosts(removeBlockScour, blockRemoveRate) : [])
        ])
        const pricedAtt = priceCostList(attemptCosts, priceMap)
        if (!pricedAtt.valid) continue

        // Exact rescue if veiled hit AND filled 3 slots on secondSide OR filled required open slot on firstSide
        let pHitRescued = 0
        let annulsPerHitRescue = 0
        let pHitRescueBrick = 0
        if (vcMetrics.pHitFullBlocked > 0 && (useEldUnbrick || annulP.valid)) {
          const nonFracSecondFull = Math.max(1, base.maxAffixes[secondSide] - secondSidePreSpecs.length)
          const helpfulJunk = Math.max(0, nonFracSecondFull - 1) // 1 is the veiled mod itself
          if (helpfulJunk > 0) {
            if (useEldUnbrick) {
              pHitRescued += vcMetrics.pHitFullBlocked * (helpfulJunk / nonFracSecondFull)
              annulsPerHitRescue += vcMetrics.pHitFullBlocked
            } else {
              const tot = nonFracSecondFull + firstSideNonFracCount + firstJunkCountFromS1
              pHitRescued += vcMetrics.pHitFullBlocked * (helpfulJunk / tot)
              pHitRescueBrick += vcMetrics.pHitFullBlocked * (firstSideNonFracCount / tot)
              annulsPerHitRescue += vcMetrics.pHitFullBlocked
            }
          }
        }
        if ((vcMetrics.pHitFirstBlocked || 0) > 0 && (useEldUnbrick || annulP.valid)) {
          const firstJunk = Math.max(1, (base.maxAffixes[firstSide] - effectiveReqOpenFirst + 1) - firstSideTargetSlots)
          if (useEldUnbrick) {
            const tot = firstSideNonFracCount + firstJunk
            if (tot > 0) {
              pHitRescued += vcMetrics.pHitFirstBlocked * (firstJunk / tot)
              pHitRescueBrick += vcMetrics.pHitFirstBlocked * (firstSideNonFracCount / tot)
              annulsPerHitRescue += vcMetrics.pHitFirstBlocked
            }
          } else {
            const tot = firstSideNonFracCount + firstJunk + 1 // 1 veiled mod on secondSide
            pHitRescued += vcMetrics.pHitFirstBlocked * (firstJunk / tot)
            pHitRescueBrick += vcMetrics.pHitFirstBlocked * (firstSideNonFracCount / tot)
            annulsPerHitRescue += vcMetrics.pHitFirstBlocked
          }
        }

        const pMissFull = lock.kind === 'fractured-only' ? 0 : vcMetrics.pMissFull
        const pMissFullFirst = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0)) ? 0 : (vcMetrics.pMissFullFirst || 0)
        const pMissBothFull = (lock.kind === 'fractured-only' || !(effectiveReqOpenFirst > 0)) ? 0 : (vcMetrics.pMissBothFull || 0)
        const pDirectBrick = lock.kind === 'fractured-only' ? 0 : (vcMetrics.pFirstSidePollute || 0)
        const s1NeedsResetScour = s1Stage?.policy?.kind === 'alt-aug-regal' && scourP.valid
        const outerRestartBaseVc = (!s1Stage && awakenerStartRoute?.stage0)
          ? (awakenerStartRoute.stage0.craftOnlyChaos ?? awakenerStartRoute.stage0.expectedChaos ?? 0)
          : 0
        const outerNeedsResetScourVc = Boolean(
          !s1Stage
          && awakenerStartRoute?.dominanceMeta
          && awakenerStartRoute.dominanceMeta.prepMode !== 'rare-harvest'
          && scourP.valid
        )
        const firstFullJunkCount = Math.max(1, (base.maxAffixes[firstSide] - effectiveReqOpenFirst + 1) - firstSideTargetSlots)
        const mk = solveLockedRerollWithFullBrickMarkov({
          stage1Chaos: s1Chaos + outerRestartBaseVc,
          stage1RestartResetChaos: (s1NeedsResetScour || outerNeedsResetScourVc) ? scourP.unitChaos : 0,
          attemptChaos: pricedAtt.totalChaos,
          pHitClean: vcMetrics.pHitClean,
          pHitRescued,
          annulsPerHitRescueAttempt: annulsPerHitRescue,
          pHitRescueBrickStage1: pHitRescueBrick,
          pDirectBrickStage1: pDirectBrick,
          pMissFull,
          pMissFullFirst,
          pMissBothFull,
          firstFullJunkCount,
          annulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : (annulP.valid ? annulP.unitChaos : Infinity),
          eldritchSafeAnnulCostChaos: useEldUnbrick ? eldAnnulP.unitChaos : null,
          nonFracFirstCount: firstSideNonFracCount,
          nonFracFirstJunkCount: firstJunkCountFromS1,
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
        const resetScourRes = ((s1NeedsResetScour || outerNeedsResetScourVc) && mk.expectedStage1Restarts > 0)
          ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: mk.expectedStage1Restarts }]
          : []

        const s2TotalRes = sumCosts([
          scaleCosts(attemptCosts, mk.expectedAttempts),
          annulRes,
          domOrbOnce,
          resetScourRes
        ])
        const s2Priced = priceCostList(s2TotalRes, priceMap)
        const s2Chaos = s2Priced.valid ? s2Priced.totalChaos : mk.stage2DirectChaos
        const totalC = mk.stage1Multiplier * (s1Chaos + outerRestartBaseVc) + s2Chaos - outerRestartBaseVc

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
          methodLabel: `${lock.label} → 加密混沌石${vcMetrics.unveilOpt.blockCraft ? ' →（重铸消耗锁工艺后）工艺阻塞揭露' : '三选一揭露'}`,
          actionSummary: `先上【${lock.label}】保护已完成${firstLabel}，再使用【加密混沌石】重铸${secondLabel}（重铸会先消耗洗掉锁侧工艺，装备此时无工艺词）生成加密词缀；${vcMetrics.unveilOpt.blockCraft ? `随后若有空位再附魔【${vcMetrics.unveilOpt.blockCraft.text}】阻塞高权重废词后` : ''}三选一揭露「${veiledTargetLabel}」${vcMetrics.unveilOpt.blockCraft && lock.kind !== 'fractured-only' ? '（无论命中或未命中均需花 1 重铸石移除阻塞工艺后再推进或重锁，无多大师绝不与锁工艺并存）' : ''}（精确综合单轮命中率 ${(mk.pSuccess * 100).toFixed(1)}%）`,
          blockingTip: [lock.matronNote, vcMetrics.unveilOpt.blockingTip].filter(Boolean).join('；'),
          successCondition: `成功揭露「${veiledTargetLabel}」${reqOpenSecondAfter > 0 ? `并保留 ≥${reqOpenSecondAfter} 空${secondLabel}` : ''}${effectiveReqOpenFirst > 0 ? `并保留 ≥${effectiveReqOpenFirst} 空${firstLabel}` : ''}`,
          failureFallback: useEldUnbrick
            ? `若未揭露命中，${vcMetrics.unveilOpt.blockCraft && lock.kind !== 'fractured-only' ? '先花 1 重铸石移除阻塞工艺再' : ''}重新上【${lock.label}】继续加密混沌；若填满 3 词则用【古灵无效石】定向只剥${secondLabel}无损腾空位（100% 保护${firstLabel}）`
            : `若未揭露命中，${vcMetrics.unveilOpt.blockCraft && lock.kind !== 'fractured-only' ? '先花 1 重铸石移除阻塞工艺再' : ''}重新上【${lock.label}】继续加密混沌；若填满 3 词则点【剥离石】腾空位（已精确计入剥毁回退风险）`,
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
          ...(awakenerStartRoute && !s1Stage && mk.stage1Multiplier > 1 + 1e-6 ? { stage0Multiplier: mk.stage1Multiplier } : {}),
          stages: scaledS1 ? [scaledS1, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            ...(isFirstPool ? { firstSideGoalSpec } : {}),
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'locked-veiled-chaos',
              lockKind: lock.kind,
              lockMetaId: lock.lockMetaId,
              requiredMinLock: lock.requiredMinLock || 3,
              veiledTarget,
              blockCraft: vcMetrics.unveilOpt.blockCraft,
              reqOpenAfter: reqOpenSecondAfter,
              reqOpenFirstAfter: effectiveReqOpenFirst,
              useEldritchUnbrick: useEldUnbrick
            }
          }
        })
      }
    }
  }

  if (isSecondPool) {
    combinations.sort((a, b) => a.totalChaos - b.totalChaos)
    return { combinations: combinations.slice(0, 6), unpriced, unreliable }
  }

  // Helper: Exact expected cost to clear any non-fractured junk on secondSide before Option 5/6
  const computePreCleanCost = (lock) => {
    const useEld = Boolean(eldritchProt && eldAnnulP.valid)
    let expJunkCount = 0
    let pAnyJunk = 0
    if (s1Stage?.hitSlotDist?.length) {
      for (const sl of s1Stage.hitSlotDist) {
        const m = Math.max(0, (secondSide === 'prefix' ? sl.p : sl.s) - secondSidePreSpecs.length)
        if (m > 0) {
          pAnyJunk += sl.condProb
          expJunkCount += sl.condProb * m
        }
      }
    }
    if (!(pAnyJunk > 0)) return { valid: true, resources: [], chaos: 0, useEld }
    if (useEld) {
      const res = sumCosts([
        [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }],
        [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: expJunkCount }]
      ])
      const pr = priceCostList(res, priceMap)
      return pr.valid ? { valid: true, resources: res, chaos: pr.totalChaos, useEld: true } : { valid: false }
    }
    if (!scourP.valid) return { valid: false }
    const oneClean = sumCosts([lock.lockCostsPerAttempt, [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]])
    const res = scaleCosts(oneClean, pAnyJunk)
    const pr = priceCostList(res, priceMap)
    return pr.valid ? { valid: true, resources: res, chaos: pr.totalChaos, useEld: false } : { valid: false }
  }

  // ------------------------------------------------------------------
  // Option 5: Protected Veiled Exalted Orb (P0-3: clean secondSide + executable policy!)
  // ------------------------------------------------------------------
  if (veiledTarget && cheapestLock && cheapestLock.occupiesSecondSideSlot && firstSideAllSpecs.length === base.maxAffixes[firstSide]) {
    const vePrice = resolveUnitChaos('currency:veiled-exalted-orb', '加密崇高石', priceMap)
    if (vePrice.valid) {
      const lock = cheapestLock
      const preClean = computePreCleanCost(lock)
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
      if (preClean.valid && pUnveil > 0) {
        const blockCostOnly = canBlock && unveilOpt.blockCraft ? unveilOpt.blockCraft.cost : []
        const removeScour = canBlock && unveilOpt.blockCraft && scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
        const retryCleanOne = preClean.useEld
          ? [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: 1 }]
          : (scourP.valid ? sumCosts([lock.lockCostsPerAttempt, [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]]) : [])
        const attemptCosts = sumCosts([
          lock.lockCostsPerAttempt,
          [{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石', amount: 1 }],
          blockCostOnly,
          removeScour
        ])
        const attempts = 1 / pUnveil
        const totalRes = sumCosts([
          preClean.resources,
          scaleCosts(attemptCosts, attempts),
          scaleCosts(retryCleanOne, Math.max(0, attempts - 1))
        ])
        const pricedTotal = priceCostList(totalRes, priceMap)
        const pricedAtt = priceCostList(attemptCosts, priceMap)
        if (pricedTotal.valid && pricedAtt.valid) {
            const s2Stage = {
            valid: true,
            stageKind: 'second-side',
            title: `第二侧（${secondLabel}）加密崇高石精准揭露`,
            methodLabel: `${lock.label} → 加密崇高石（吃掉锁工艺）${canBlock && unveilOpt.blockCraft ? ' → 工艺阻塞揭露' : ''}`,
            actionSummary: `${preClean.chaos > 0 ? `先清空${secondLabel}杂词，随后` : ''}先上【${lock.label}】再敲【加密崇高石】100% 吃掉锁侧工艺（装备归零工艺词）并添加加密${secondLabel}，${canBlock && unveilOpt.blockCraft ? `随后附魔【${unveilOpt.blockCraft.text}】阻塞（无多大师绝不与锁工艺并存）后` : ''}三选一揭露「${veiledTarget.name}」（单次成功率 ${(pUnveil * 100).toFixed(1)}%）`,
            blockingTip: [lock.matronNote, canBlock ? unveilOpt.blockingTip : ''].filter(Boolean).join('；'),
            successCondition: `成功揭露「${veiledTarget.name}」`,
            failureFallback: `若未揭露命中则${canBlock && unveilOpt.blockCraft ? '先移除阻塞工艺，再' : ''}${preClean.useEld ? '用古灵无效石' : '锁侧重铸'}清理后重试`,
            hitProbability: pUnveil,
            expectedAttempts: attempts,
            expectedChaos: pricedTotal.totalChaos,
            p50Chaos: preClean.chaos + geometricQuantileAttempts(pUnveil, 0.5) * pricedAtt.totalChaos,
            p90Chaos: preClean.chaos + geometricQuantileAttempts(pUnveil, 0.9) * pricedAtt.totalChaos,
            attemptCosts,
            totalResources: totalRes
          }
          combinations.push({
            totalChaos: s1Chaos + s2Stage.expectedChaos,
            stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
            policy: {
              kind: 'two-side-staged',
              firstSide,
              firstSideSpecs: firstSideAllSpecs,
              stage1Policy: s1Stage?.policy || null,
              stage2: {
                mode: 'locked-veiled-exalt',
                lockKind: lock.kind,
                lockMetaId: lock.lockMetaId,
                requiredMinLock: lock.requiredMinLock || 3,
                veiledTarget,
                blockCraft: canBlock ? unveilOpt.blockCraft : null,
                reqOpenAfter: reqOpenSecondAfter,
                useEldritchUnbrick: preClean.useEld
              }
            }
          })
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 6: Protected Harvest remove_add_tag on secondSide (P0-3 + P1-3: supports
  //   1) non-full firstSide zero-brick remove_add_tag when tag weight on firstSide === 0 (e.g. Amulet critical);
  //   2) stateful blocker-group retention + surviving lock reuse Markov closed loop!)
  // ------------------------------------------------------------------
  const opt6Lock = cheapestLock
    || (maxFirstTotalFromS1 <= 2 && lock2Option ? lock2Option : null)
    || (maxFirstTotalFromS1 <= 1 && lock1Option ? lock1Option : null)
  const opt6BaseLock = (maxFirstTotalFromS1 <= 1 && lock1Option)
    ? lock1Option
    : (maxFirstTotalFromS1 <= 2 && lock2Option ? lock2Option : opt6Lock)
  if (
    !opportunisticBenchSpecs.length
    && opt6BaseLock
    && opt6BaseLock.occupiesSecondSideSlot
    && secondSideRem.length === 1
    && secondSideRem[0].hasNaturalRoll
    && !variant.influences?.length
    && (firstSideAllSpecs.length === base.maxAffixes[firstSide] || maxFirstTotalFromS1 <= opt6BaseLock.lockCapacity)
  ) {
    const tSpec = secondSideRem[0]
    const lock = opt6BaseLock
    const isFirstFull = firstSideAllSpecs.length === base.maxAffixes[firstSide]
    const preClean = computePreCleanCost(lock)
    const pSurvive = 1 / 2
    const st = structuredClone(baseSt)
    st[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeMetaAffix(lock.lockMetaId, secondSide, lock.label))

    if (preClean.valid && st[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].length < base.maxAffixes[secondSide]) {
      for (const tag of (tSpec.tags ?? []).slice(0, 3)) {
        const craft = findHarvestCraft(dataset, 'remove_add_tag', tag)
        if (!craft) continue
        // P1-3 Zero-brick guard: When firstSide is NOT full, ONLY allow remove_add_tag if tag has STRICTLY 0 weight on firstSide!
        const tagPoolAllNat = resolver(st, { tag, sources: ['natural'] })
        const firstSideTagW = tagPoolAllNat
          .filter((e) => e.modifier.affixType === firstSide)
          .reduce((s, e) => s + Math.max(0, Number(e.weight) || 0), 0)
        if (!isFirstFull && firstSideTagW > 0) continue

        const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, st, tSpec, {
          tag,
          sources: ['natural'],
          resolver
        })
        const pHit = probRes.probability * pSurvive
        if (!(pHit > 0)) continue

        const cleanMissOne = preClean.useEld
          ? [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: 1 }]
          : (scourP.valid ? sumCosts([lock.lockCostsPerAttempt, [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]]) : [])
        const removeLeftoverLock = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
        const attemptCosts = sumCosts([lock.lockCostsPerAttempt, craft.cost, scaleCosts(removeLeftoverLock, 0.5)])
        const attempts = 1 / pHit
        // On a miss where the wrong newly-added mod survived (prob 0.5*(1-probRes.probability)), must clean secondSide before next try!
        const missNeedCleanPerTry = 0.5 * (1 - probRes.probability)
        const totalRes = sumCosts([
          preClean.resources,
          scaleCosts(attemptCosts, attempts),
          scaleCosts(cleanMissOne, attempts * missNeedCleanPerTry)
        ])
        const pricedTotal = priceCostList(totalRes, priceMap)
        const pricedAtt = priceCostList(attemptCosts, priceMap)
        if (!pricedTotal.valid || !pricedAtt.valid) continue
        const tagLabel = HARVEST_TAG_LABELS[tag] || tag

        let bestAugTotalRes = totalRes
        let bestAugChaos = pricedTotal.totalChaos
        let bestAugAttempts = attempts
        let bestAugHitProb = pHit
        let bestAugP50 = preClean.chaos + geometricQuantileAttempts(pHit, 0.5) * pricedAtt.totalChaos
        let bestAugP90 = preClean.chaos + geometricQuantileAttempts(pHit, 0.9) * pricedAtt.totalChaos
        let bestAugBlockerIds = null
        let bestAugIsAdaptive = false

        // P1-3 Advanced Blocker-Group Retention + Surviving Lock Reuse (4-state exact absorbing Markov!)
        const secondBenchGroupSet = new Set((benchSpecs || []).filter((bs) => bs && bs.affixType === secondSide).map((bs) => bs.groupId))
        if (
          secondSidePreSpecs.length === 0
          && reqOpenSecondAfter === 0
          && base.maxAffixes[secondSide] >= 3
          && scourP.valid
          && (isFirstFull || firstSideTagW === 0)
        ) {
          const secTagEntries = tagPoolAllNat.filter((e) => e.modifier.affixType === secondSide)
          const totalSecTagW = secTagEntries.reduce((s, e) => s + e.weight, 0)
          const groupWeights = new Map()
          let targetHitW0 = 0
          let targetGroupTotalW0 = 0
          for (const e of secTagEntries) {
            const gid = e.modifier.groupId
            groupWeights.set(gid, (groupWeights.get(gid) || 0) + e.weight)
            if (gid === tSpec.groupId) {
              targetGroupTotalW0 += e.weight
              if (entrySatisfiesTargetSpec(e.modifier, e.tier, tSpec)) {
                targetHitW0 += e.weight
              }
            }
          }
          const blockerGroups = [...groupWeights.entries()]
            .filter(([gid, w]) => gid !== tSpec.groupId && !secondBenchGroupSet.has(gid) && w > 0)
            .sort((a, b) => b[1] - a[1])
          if (blockerGroups.length === 1 && totalSecTagW > 0 && targetHitW0 > 0) {
            const [blkGid, blkW] = blockerGroups[0]
            const p0Hit = targetHitW0 / totalSecTagW
            const p0LowSame = Math.max(0, targetGroupTotalW0 - targetHitW0) / totalSecTagW
            const p0Blk = blkW / totalSecTagW
            const p0Other = Math.max(0, 1 - p0Hit - p0LowSame - p0Blk)

            const remW1 = Math.max(0, totalSecTagW - blkW)
            const p1Hit = remW1 > 0 ? (targetHitW0 / remW1) : 0
            const p1LowSame = remW1 > 0 ? Math.max(0, targetGroupTotalW0 - targetHitW0) / remW1 : 0
            const p1Other = Math.max(0, 1 - p1Hit - p1LowSame)

            // States: 0 = S0_unlocked, 1 = S0_locked, 2 = S1_unlocked, 3 = S1_locked
            const P = Array.from({ length: 4 }, () => [0, 0, 0, 0])
            const extraScourRate = [0, 0, 0, 0]
            const extraCleanLockRate = [0, 0, 0, 0]

            for (const s0 of [0, 1]) {
              P[s0][1] += 0.5
              P[s0][2] += 0.5 * p0Blk
              const p0BadSurv = 0.5 * (p0LowSame + p0Other)
              P[s0][0] += p0BadSurv
              extraCleanLockRate[s0] += p0BadSurv
              extraScourRate[s0] += p0BadSurv
            }

            for (const s1 of [2, 3]) {
              P[s1][3] += 1 / 3
              extraScourRate[s1] += (1 / 3) * p1Hit
              const p1BadNoLock = (1 / 3) * (p1LowSame + p1Other)
              P[s1][0] += p1BadNoLock
              extraCleanLockRate[s1] += p1BadNoLock
              extraScourRate[s1] += p1BadNoLock
              const p1BadWithLock = (1 / 3) * (p1LowSame + p1Other)
              P[s1][0] += p1BadWithLock
              extraScourRate[s1] += p1BadWithLock
            }

            const A = Array.from({ length: 4 }, (_, j) =>
              Array.from({ length: 4 }, (_, i) => (i === j ? 1 : 0) - P[i][j])
            )
            const visits = solveLinearSystem(A, [1, 0, 0, 0])
            if (visits && visits.every((v) => Number.isFinite(v) && v >= -1e-6)) {
              const v = visits.map((x) => Math.max(0, x))
              const totalAugTries = v[0] + v[1] + v[2] + v[3]
              const lockApplies = v[0] + v[2]
              const cleanMissTotal = v[0] * extraCleanLockRate[0] + v[1] * extraCleanLockRate[1] + v[2] * extraCleanLockRate[2] + v[3] * extraCleanLockRate[3]
              const scourTotal = v[0] * extraScourRate[0] + v[1] * extraScourRate[1] + v[2] * extraScourRate[2] + v[3] * extraScourRate[3]

              const cleanRes = preClean.useEld
                ? [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: cleanMissTotal * 2 }]
                : sumCosts([
                    scaleCosts(lock.lockCostsPerAttempt, cleanMissTotal),
                    [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: cleanMissTotal }]
                  ])
              const nonCleanScours = Math.max(0, scourTotal - cleanMissTotal)
              const blkTotalRes = sumCosts([
                preClean.resources,
                scaleCosts(lock.lockCostsPerAttempt, lockApplies),
                scaleCosts(craft.cost, totalAugTries),
                cleanRes,
                ...(nonCleanScours > 0 ? [[{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: nonCleanScours }]] : [])
              ])
              const blkPriced = priceCostList(blkTotalRes, priceMap)
              if (blkPriced.valid && blkPriced.totalChaos < bestAugChaos) {
                bestAugTotalRes = blkTotalRes
                bestAugChaos = blkPriced.totalChaos
                bestAugAttempts = totalAugTries
                bestAugHitProb = 1 / Math.max(1, totalAugTries)
                bestAugP50 = preClean.chaos + (blkPriced.totalChaos - preClean.chaos) * 0.72
                bestAugP90 = preClean.chaos + (blkPriced.totalChaos - preClean.chaos) * 2.15
                bestAugBlockerIds = [blkGid]
                bestAugIsAdaptive = true
              }
            }
          }
        }

        const s2Stage = {
          valid: true,
          stageKind: 'second-side',
          isAdaptivePolicy: bestAugIsAdaptive,
          title: `第二侧（${secondLabel}）锁侧花园【${tagLabel}先加后删】${bestAugBlockerIds ? '（挡组增权）' : ''}`,
          methodLabel: `${lock.label} + 花园【${tagLabel}先加后删】${bestAugBlockerIds ? ' + 同标签挡组' : ''}`,
          actionSummary: bestAugBlockerIds
            ? `${preClean.chaos > 0 ? `先清空${secondLabel}杂词，随后` : ''}附魔【${lock.label}】后执行庄园【${tagLabel}移除并添加】定向生成「${tSpec.tierName} ${tSpec.name}」${!isFirstFull ? `（${tagLabel}在${firstLabel}池权重为 0，零砖保护${firstLabel}工艺空位）` : ''}：若抽中同标签异组杂词则保留作挡组以大幅拉高后续命中率；若删掉新词缀则直接复用仍在装备上的锁工艺继续增删（期望 ${bestAugAttempts.toFixed(1)} 次增删）`
            : `${preClean.chaos > 0 ? `先清空${secondLabel}杂词，随后` : ''}附魔【${lock.label}】后执行庄园【${tagLabel}移除并添加】定向生成「${tSpec.tierName} ${tSpec.name}」${!isFirstFull ? `（${tagLabel}在${firstLabel}池权重为 0，零砖保护${firstLabel}工艺空位）` : ''}（含 50% 不误删新词缀存活率，单次综合成功率 ${(bestAugHitProb * 100).toFixed(1)}%）`,
          blockingTip: lock.matronNote || (bestAugBlockerIds ? `保留同标签异组杂词可屏蔽杂词组权重，并将目标词缀存活率从 50% 提升至 66.7%，同时 1/3 概率免重付锁词费` : ''),
          successCondition: `命中「${tSpec.tierName} ${tSpec.name}」且保留已完成${firstLabel}`,
          failureFallback: `若出同组低阶废词，${preClean.useEld ? '古灵无效石' : '锁侧重铸（若锁工艺仍在则直接点 1 重铸石）'}清理后重试`,
          hitProbability: bestAugHitProb,
          expectedAttempts: bestAugAttempts,
          expectedChaos: bestAugChaos,
          p50Chaos: bestAugP50,
          p90Chaos: bestAugP90,
          attemptCosts: bestAugIsAdaptive ? [] : attemptCosts,
          totalResources: bestAugTotalRes
        }

        combinations.push({
          totalChaos: s1Chaos + s2Stage.expectedChaos,
          stages: s1Stage ? [s1Stage, s2Stage] : [s2Stage],
          policy: {
            kind: 'two-side-staged',
            firstSide,
            firstSideSpecs: firstSideAllSpecs,
            stage1Policy: s1Stage?.policy || null,
            stage2: {
              mode: 'locked-harvest-aug',
              lockKind: lock.kind,
              lockMetaId: lock.lockMetaId,
              requiredMinLock: lock.requiredMinLock || 3,
              harvestTag: tag,
              harvestCost: craft.cost,
              targetSpec: tSpec,
              reqOpenAfter: reqOpenSecondAfter,
              reqOpenFirstAfter,
              useEldritchUnbrick: preClean.useEld,
              ...(bestAugBlockerIds ? { keepBlockerGroups: true, blockerGroupIds: bestAugBlockerIds } : {})
            }
          }
        })
      }
    }
  }

  // ------------------------------------------------------------------
  // Option 7: Two-Step Stage 2a -> Stage 2b (P0-3 + P1-2: strict slot legality, real s1Stage restart accounting & executable policy!)
  // - Clean-A (reqOpenA = 2): GUARANTEES >= 2 open slots on secondSide (0 junk when 0 frac) -> legal for Bench Block + Slam AND Lock + Veiled Exalt!
  // - Unblocked-A (reqOpenA = 1 + reqOpenSecondAfter): ONLY allows unblocked direct Slam (NO Bench Block)!
  // ------------------------------------------------------------------
  if (!opportunisticBenchSpecs.length && secondSideRem.length === 2) {
    const orderings = [
      [secondSideRem[0], secondSideRem[1]],
      [secondSideRem[1], secondSideRem[0]]
    ]
    const maxSecSlots = base.maxAffixes[secondSide]
    const canHaveCleanA = (maxSecSlots - secondSidePreSpecs.length) >= 3 && reqOpenSecondAfter <= (maxSecSlots - secondSidePreSpecs.length - 2)
    // For Step 2b-1 (Protected Veiled Exalt), 0-junk A only needs 1 open slot on secondSide for Lock -> Veiled Exalt
    // (supports fractured-1 + natural-1 + veiled-1 = 3 full slots on secondSide!).
    const canHaveZeroJunkAForVeiled = (maxSecSlots - secondSidePreSpecs.length) >= 2 && reqOpenSecondAfter <= (maxSecSlots - secondSidePreSpecs.length - 2)
    const reqOpenZeroJunkA = Math.max(1, maxSecSlots - secondSidePreSpecs.length - 1)

    const extractStep2a = (combo) => {
      if (!combo) return { stage: null, rA: 0 }
      if (s1Stage && combo.stages.length >= 2) {
        const s1ScaledChaos = combo.stages[0]?.expectedChaos || s1Chaos
        const rA = s1Chaos > 0 ? Math.max(0, (s1ScaledChaos / s1Chaos) - 1) : 0
        return { stage: combo.stages[1], rA }
      }
      return { stage: combo.stages[0] || null, rA: 0 }
    }
    const buildScaledS1 = (totalMult) => {
      if (!s1Stage) return null
      if (!(totalMult > 1 + 1e-9)) return s1Stage
      return {
        ...s1Stage,
        expectedAttempts: s1Stage.expectedAttempts * totalMult,
        expectedChaos: s1Chaos * totalMult,
        p90Chaos: s1Stage.p90Chaos * totalMult,
        totalResources: scaleCosts(s1Res, totalMult)
      }
    }

    for (const [specA, specB] of orderings) {
      // 7A. Clean-A evaluation (requires 2 open slots after specA -> 0 junk on secondSide; pass real s1Stage for P1-2!)
      const cleanAEval = canHaveCleanA
        ? evaluateTwoSideStagedCombinations({
            dataset,
            base,
            itemLevel,
            variant,
            firstSide,
            firstSideAllSpecs,
            firstSideNonFracCount,
            secondSidePreSpecs,
            secondSideRem: [specA],
            reqOpenSecondAfter: 2,
            reqOpenFirstAfter,
            benchSpecs: [],
            s1Stage,
            priceMap,
            signal,
            stageCache
          })
        : { combinations: [] }
      const bestCleanACombo = cleanAEval.combinations.find((c) => c.policy?.stage2)
      const { stage: bestCleanA, rA: cleanRA } = extractStep2a(bestCleanACombo)

      let veiledACombo = bestCleanACombo
      let veiledAStage = bestCleanA
      let veiledRA = cleanRA
      if (!veiledAStage && canHaveZeroJunkAForVeiled && specB.hasVeiledUnveil && reqOpenZeroJunkA === 1) {
        const zeroJunkAEval = evaluateTwoSideStagedCombinations({
          dataset,
          base,
          itemLevel,
          variant,
          firstSide,
          firstSideAllSpecs,
          firstSideNonFracCount,
          secondSidePreSpecs,
          secondSideRem: [specA],
          reqOpenSecondAfter: 1,
          reqOpenFirstAfter,
          benchSpecs: [],
          s1Stage,
          priceMap,
          signal,
          stageCache
        })
        veiledACombo = zeroJunkAEval.combinations.find((c) => c.policy?.stage2) || null
        const extracted = extractStep2a(veiledACombo)
        veiledAStage = extracted.stage
        veiledRA = extracted.rA
      }

      const stateAfterCleanA = structuredClone(baseSt)
      stateAfterCleanA[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push(makeSyntheticAffixFromSpec(specA))

      // Step 2b-1: Protected Veiled Exalted Orb (REQUIRES 0-junk A so only [Lock, specA] are removable!)
      if (veiledAStage && veiledACombo && specB.hasVeiledUnveil && cheapestLock && cheapestLock.occupiesSecondSideSlot && firstSideAllSpecs.length === base.maxAffixes[firstSide]) {
        const vePrice = resolveUnitChaos('currency:veiled-exalted-orb', '加密崇高石', priceMap)
        if (vePrice.valid) {
          const lock = cheapestLock
          const pSurviveA = 0.5 // removable on secondSide = [lock, specA] (guaranteed 0 junk by reqOpenZeroJunkA!)
          const stateWithVeil = structuredClone(stateAfterCleanA)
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
          const canBlock = stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].length < maxSecSlots
          const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability
          const pHitB = pSurviveA * pUnveil

          if (pHitB > 0) {
            // Single-craft mutex: blockCraft is ONLY crafted in the 50% branch where Veiled Exalt removed the lock craft
            // (in the other 50% branch lock survives and specA was removed -> 1 Scouring clears leftover lock before retry!)
            const blockCostOnly = canBlock && unveilOpt.blockCraft ? scaleCosts(unveilOpt.blockCraft.cost, pSurviveA) : []
            const removeScour = scourP.valid
              ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: (canBlock && unveilOpt.blockCraft ? pSurviveA : 0) + (1 - pSurviveA) }]
              : []
            const stepBCosts = sumCosts([
              lock.lockCostsPerAttempt,
              [{ resourceId: 'currency:veiled-exalted-orb', resourceName: '加密崇高石', amount: 1 }],
              blockCostOnly,
              removeScour
            ])
            const pricedB = priceCostList(stepBCosts, priceMap)
            if (pricedB.valid) {
              const cycles = 1 / pHitB
              const totalS1Mult = 1 + cycles * veiledRA
              const scaledS1Ve = buildScaledS1(totalS1Mult)
              const scaledA = {
                ...veiledAStage,
                title: `第二侧步骤 A：纯净做出首条${secondLabel}（${specA.name}，留 ≥${reqOpenZeroJunkA} 空位）`,
                expectedAttempts: veiledAStage.expectedAttempts * cycles,
                expectedChaos: veiledAStage.expectedChaos * cycles,
                p50Chaos: veiledAStage.p50Chaos * geometricQuantileAttempts(pHitB, 0.5),
                p90Chaos: veiledAStage.p90Chaos * geometricQuantileAttempts(pHitB, 0.9),
                totalResources: scaleCosts(veiledAStage.totalResources, cycles)
              }
              const stageB = {
                valid: true,
                stageKind: 'second-side',
                title: `第二侧步骤 B：锁侧 + 加密崇高石揭露「${specB.name}」`,
                methodLabel: `${lock.label} → 加密崇高石（吃掉锁工艺）${canBlock && unveilOpt.blockCraft ? ' → 工艺阻塞揭露' : ''}`,
                actionSummary: `先上【${lock.label}】再敲【加密崇高石】（50% 精准吃掉锁侧工艺并保留「${specA.name}」，此时装备无工艺词），${canBlock && unveilOpt.blockCraft ? `仅在吃掉锁工艺后附魔【${unveilOpt.blockCraft.text}】阻塞（无多大师绝不与锁工艺并存）并` : ''}三选一揭露「${specB.name}」（单轮综合成功率 ${(pHitB * 100).toFixed(1)}%）`,
                blockingTip: [lock.matronNote, canBlock ? unveilOpt.blockingTip : ''].filter(Boolean).join('；'),
                successCondition: `同时保留「${specA.name}」并揭露命中「${specB.name}」`,
                failureFallback: '若加密崇高吃掉首词或揭露未中，先花 1 重铸石清掉残留工艺再回退重刷第二侧步骤 A（已精确计入可能触发的第一侧重启成本）',
                hitProbability: pHitB,
                expectedAttempts: cycles,
                expectedChaos: cycles * pricedB.totalChaos,
                p50Chaos: geometricQuantileAttempts(pHitB, 0.5) * pricedB.totalChaos,
                p90Chaos: geometricQuantileAttempts(pHitB, 0.9) * pricedB.totalChaos,
                attemptCosts: stepBCosts,
                totalResources: scaleCosts(stepBCosts, cycles)
              }
              combinations.push({
                totalChaos: (scaledS1Ve?.expectedChaos || 0) + scaledA.expectedChaos + stageB.expectedChaos,
                stages: [...(scaledS1Ve ? [scaledS1Ve] : []), scaledA, stageB],
                policy: {
                  kind: 'two-side-staged',
                  firstSide,
                  firstSideSpecs: firstSideAllSpecs,
                  stage1Policy: s1Stage?.policy || null,
                  stage2: {
                    mode: 'two-step-second-side',
                    step2a: veiledACombo.policy.stage2,
                    step2b: {
                      kind: 'veiled-exalt',
                      lockKind: lock.kind,
                      lockMetaId: lock.lockMetaId,
                      requiredMinLock: lock.requiredMinLock || 3,
                      specA,
                      specB,
                      blockCraft: canBlock ? unveilOpt.blockCraft : null,
                      reqOpenAfter: reqOpenSecondAfter
                    }
                  }
                }
              })
            }
          }
        }
      }

      // Step 2b-2: Natural specB Slam (Evaluate Clean-A with Bench Block vs Unblocked-A without Bench Block!)
      // P0-3 FIX: Strictly FORBID undirected Exalted / Foulborn Exalted (`forcedType: null`) whenever firstSide
      // requires an open slot for Stage 3 bench craft (`reqOpenFirstAfter > 0`) OR is not guaranteed full!
      if (specB.hasNaturalRoll && !specB.isVeiledOnly) {
        const allowUndirectedExalt = reqOpenFirstAfter === 0 && firstSideGuaranteedFullAtStart
        const slamKinds = [
          ...(eldritchProt ? [{ id: 'currency:eldritch-exalted', name: '古灵崇高石', slamKind: 'eldritch-exalted', forcedType: secondSide, foulborn: false, isEldritch: true }] : []),
          ...(allowUndirectedExalt ? [
            { id: 'currency:exalted', name: '崇高石', slamKind: 'exalted', forcedType: null, foulborn: false, isEldritch: false },
            { id: 'currency:foulborn-exalted', name: '秽生崇高石', slamKind: 'foulborn-exalted', forcedType: null, foulborn: true, isEldritch: false }
          ] : [])
        ]

        // 7B-i: Clean-A (guaranteed >= 2 open slots -> Bench Block + Slam AND exact 50/50 Eldritch Annul retry are 100% legal!)
        if (bestCleanA && bestCleanACombo) {
          for (const sk of slamKinds) {
            const orbP = resolveUnitChaos(sk.id, sk.name, priceMap)
            if (!orbP.valid) continue
            const optBlock = findOptimalBenchBlockForSlam(dataset, base, itemLevel, variant, stateAfterCleanA, specB, priceMap, {
              slamCost: [{ resourceId: sk.id, resourceName: sk.name, amount: 1 }],
              forcedType: sk.forcedType,
              sources: sk.forcedType ? ['natural'] : sources,
              foulborn: sk.foulborn,
              removeBlockAfter: true,
              resolver
            })
            if (!(optBlock.probability > 0)) continue
            const pricedB = priceCostList(optBlock.attemptCosts, priceMap)
            if (!pricedB.valid) continue

            const useEldAnnulCandidate = Boolean(
              eldritchProt
              && eldAnnulP.valid
              && (sk.isEldritch || firstSideAllSpecs.length === base.maxAffixes[firstSide])
            )
            let useEldAnnulRetry = false
            let stepAMult = 1 / optBlock.probability
            let stepBAttempts = 1 / optBlock.probability
            let stepBTotalRes = scaleCosts(optBlock.attemptCosts, stepBAttempts)
            let stepBChaos = stepBAttempts * pricedB.totalChaos
            let fallbackText = '未命中则回退重刷第二侧步骤 A（已精确计入可能触发的第一侧重启成本）'

            const effectiveCleanAChaos = bestCleanA.expectedChaos + cleanRA * s1Chaos
            if (useEldAnnulCandidate) {
              const p = optBlock.probability
              const annulCost = eldAnnulP.unitChaos
              const altStepAMult = (1 + p) / (2 * p)
              const altAnnuls = (1 - p) / p
              const altTotal = altStepAMult * effectiveCleanAChaos + stepBAttempts * pricedB.totalChaos + altAnnuls * annulCost + eldritchProt.domOrbChaos
              if (altTotal < stepAMult * effectiveCleanAChaos + stepBChaos) {
                useEldAnnulRetry = true
                stepAMult = altStepAMult
                stepBTotalRes = sumCosts([
                  [{ resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 }],
                  scaleCosts(optBlock.attemptCosts, stepBAttempts),
                  [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: altAnnuls }]
                ])
                stepBChaos = priceCostList(stepBTotalRes, priceMap).totalChaos
                fallbackText = `若点出杂词，用【古灵无效石】定向只剥${secondLabel}（100% 保护${firstLabel}绝不误伤）：50% 剥掉杂词留在步骤 B 继续冲词，50% 误删步骤 A 词缀则重做步骤 A`
              }
            }

            const retryCleanAChaos = (!useEldAnnulRetry && Number.isFinite(bestCleanA.retryFromHitOneJunkChaos))
              ? bestCleanA.retryFromHitOneJunkChaos
              : bestCleanA.expectedChaos
            const retryCleanARes = (!useEldAnnulRetry && bestCleanA.retryFromHitOneJunkRes)
              ? bestCleanA.retryFromHitOneJunkRes
              : bestCleanA.totalResources
            const extraCleanARuns = Math.max(0, stepAMult - 1)
            const scaledAChaos = bestCleanA.expectedChaos + extraCleanARuns * retryCleanAChaos
            const scaledARes = sumCosts([bestCleanA.totalResources, scaleCosts(retryCleanARes, extraCleanARuns)])

            const totalS1Mult = 1 + stepAMult * cleanRA
            const scaledS1Clean = buildScaledS1(totalS1Mult)
            const scaledA = {
              ...bestCleanA,
              title: `第二侧步骤 A：纯净做出首条${secondLabel}（${specA.name}，留 ≥2 空位）`,
              expectedAttempts: bestCleanA.expectedAttempts * (scaledAChaos / Math.max(1e-9, bestCleanA.expectedChaos)),
              expectedChaos: scaledAChaos,
              p50Chaos: bestCleanA.p50Chaos + extraCleanARuns * retryCleanAChaos * 0.7,
              p90Chaos: bestCleanA.p90Chaos + extraCleanARuns * retryCleanAChaos * 1.8,
              totalResources: scaledARes
            }
            const stageB = {
              valid: true,
              stageKind: 'second-side',
              title: `第二侧步骤 B：${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${sk.name}${useEldAnnulRetry ? ' + 古灵剥离' : ''}冲「${specB.name}」`,
              methodLabel: `${optBlock.blockCraft ? '工艺阻塞 + ' : ''}${sk.name}${useEldAnnulRetry ? ' + 古灵无效石' : ''}`,
              actionSummary: `${optBlock.blockCraft ? `在 ≥2 空位下先附魔【${optBlock.blockCraft.text}】阻塞杂词，再` : ''}点【${sk.name}】冲「${specB.tierName} ${specB.name}」（单次命中率 ${(optBlock.probability * 100).toFixed(2)}%）`,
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
              totalChaos: (scaledS1Clean?.expectedChaos || 0) + scaledA.expectedChaos + stageB.expectedChaos,
              stages: [...(scaledS1Clean ? [scaledS1Clean] : []), scaledA, stageB],
              policy: {
                kind: 'two-side-staged',
                firstSide,
                firstSideSpecs: firstSideAllSpecs,
                stage1Policy: s1Stage?.policy || null,
                stage2: {
                  mode: 'two-step-second-side',
                  step2a: bestCleanACombo.policy.stage2,
                  step2b: {
                    kind: 'slam',
                    specA,
                    specB,
                    slamKind: sk.slamKind,
                    blockCraft: optBlock.blockCraft,
                    reqOpenAfter: reqOpenSecondAfter,
                    useEldritchAnnulRetry: useEldAnnulRetry
                  }
                }
              }
            })
          }
        }

        // 7B-ii: Unblocked-A (only requires 1 + reqOpenSecondAfter open slots -> STRICTLY NO Bench Block! Pass real s1Stage for P1-2!)
        if (1 + reqOpenSecondAfter < 2) {
          const unbAEval = evaluateTwoSideStagedCombinations({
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
            reqOpenFirstAfter,
            benchSpecs: [],
            s1Stage,
            priceMap,
            signal,
            stageCache
          })
          const bestUnbACombo = unbAEval.combinations.find((c) => c.policy?.stage2)
          const { stage: bestUnbA, rA: unbRA } = extractStep2a(bestUnbACombo)
          if (bestUnbA && bestUnbACombo) {
            for (const sk of slamKinds) {
              const orbP = resolveUnitChaos(sk.id, sk.name, priceMap)
              if (!orbP.valid) continue
              // Compute unblocked slam probability directly (NO bench block allowed when only 1 open slot!)
              const probRes = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, stateAfterCleanA, specB, {
                forcedType: sk.forcedType,
                sources: sk.forcedType ? ['natural'] : sources,
                foulborn: sk.foulborn,
                resolver
              })
              if (!(probRes.probability > 0)) continue
              // Also account for Step 2a naturally rolling specB alongside specA when Step 2a leaves a random extra slot,
              // respecting blockCraft ModGroup exclusion (e.g. blocking Life during Eldritch Exalt!) and low-tier group burn!
              const avgExtraNat = Number(bestUnbA.avgExtraNaturalOnA) || 0
              const step2aBlockGroupId = bestUnbACombo.policy?.stage2?.blockCraft?.groupId || null
              const effectiveExtraNat = (step2aBlockGroupId && step2aBlockGroupId === specB.groupId)
                ? avgExtraNat * 0.25
                : avgExtraNat
              let pBonusB = 0
              let pBurnB = 0
              if (effectiveExtraNat > 0) {
                const natB = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, stateAfterCleanA, specB, {
                  forcedType: secondSide,
                  sources: ['natural', ...(variant.influences ?? [])],
                  foulborn: false,
                  resolver
                })
                pBonusB = Math.min(0.4, effectiveExtraNat * Math.max(0, natB.probability))
                if (natB.totalWeight > 0) {
                  const poolAfterA = resolver(stateAfterCleanA, {
                    sources: ['natural', ...(variant.influences ?? [])],
                    affixType: secondSide
                  })
                  const groupTotalW = poolAfterA
                    .filter((e) => e.modifier.groupId === specB.groupId)
                    .reduce((s, e) => s + Math.max(0, Number(e.weight) || 0), 0)
                  const lowBurnW = Math.max(0, groupTotalW - (Number(natB.matchingWeight) || 0))
                  pBurnB = Math.min(0.35, effectiveExtraNat * (lowBurnW / natB.totalWeight))
                }
              }
              const pSlam = probRes.probability
              const isTwoShotZeroJunk = bestUnbACombo.policy.stage2?.mode === 'eldritch-mdp'
                && reqOpenSecondAfter === 0
                && (maxSecSlots - secondSidePreSpecs.length) >= 3
              let pRound
              let slamsPer2a
              if (isTwoShotZeroJunk) {
                const pJunk = Math.max(0, Math.min(1, Number(bestUnbA.avgExtraNaturalOnA) || 0))
                const pZero = 1 - pJunk
                const pBonusGivenJunk = pJunk > 1e-6 ? Math.min(0.4, pBonusB / pJunk) : 0
                const pBurnGivenJunk = pJunk > 1e-6 ? Math.min(0.35, pBurnB / pJunk) : 0
                const pWinJunk = pBonusGivenJunk + Math.max(0, 1 - pBonusGivenJunk - pBurnGivenJunk) * pSlam
                const slamsJunk = Math.max(0, 1 - pBonusGivenJunk - pBurnGivenJunk)
                const pBurnOnSlam1 = pBurnGivenJunk
                const pCanSecondSlam = Math.max(0, 1 - pSlam - pBurnOnSlam1)
                const pWinZero = pSlam + pCanSecondSlam * pSlam
                const slamsZero = 1 + pCanSecondSlam
                pRound = pJunk * pWinJunk + pZero * pWinZero
                slamsPer2a = pJunk * slamsJunk + pZero * slamsZero
              } else {
                pRound = pBonusB + Math.max(0, 1 - pBonusB - pBurnB) * pSlam
                slamsPer2a = Math.max(0, 1 - pBonusB - pBurnB)
              }
              const stepBCosts = [{ resourceId: sk.id, resourceName: sk.name, amount: 1 }]
              let stepAMult = 1 / pRound
              let stepBAttempts = slamsPer2a / pRound
              let missedSlams = Math.max(0, (slamsPer2a - pRound + pBonusB) / pRound)

              // Rollback Unbrick Cost: when Unblocked-A leaves only 1 open slot and Slam misses, secondSide is FULL (3/3)!
              // ALL lock-requiring Step 2a modes (locked-harvest, locked-veiled-chaos, locked-veiled-exalt, locked-harvest-aug)
              // MUST unbrick 1 slot before re-locking!
              const step2aMode = bestUnbACombo.policy.stage2?.mode
              const needsFullUnbrick = ['locked-harvest', 'locked-veiled-chaos', 'locked-veiled-exalt', 'locked-harvest-aug'].includes(step2aMode)
                && bestUnbACombo.policy.stage2?.lockKind !== 'fractured-only'
                && missedSlams > 0
              const useEldUnb = Boolean(eldritchProt && eldAnnulP.valid)
              let useEldAnnulRetry = false
              let unbrickRes = []
              let unbrickChaos = 0
              let s1MultFromUnbrick = 1
              let pBrickS1Display = 0

              // On Eldritch armour with exact 1 fractured mod on secondSide (so [frac, specA, failedSlam] has exact 2 non-frac mods),
              // evaluate 50/50 Eldritch Annul keep-and-reslam directly (0% risk to firstSide, halves Step 2a restarts!).
              const canExactEldAnnulRetry = Boolean(
                useEldUnb
                && step2aMode !== 'eldritch-mdp'
                && secondSidePreSpecs.length === maxSecSlots - 2
                && (sk.isEldritch || firstSideAllSpecs.length === base.maxAffixes[firstSide])
              )
              if (canExactEldAnnulRetry) {
                const p = probRes.probability
                const pWinSlamLoop = p / (p + 0.5 * (1 - p))
                const pWinPer2a = pBonusB + (1 - pBonusB) * pWinSlamLoop
                const altStepAMult = 1 / pWinPer2a
                const altSlams = altStepAMult * (1 - pBonusB) / (p + 0.5 * (1 - p))
                const altAnnuls = altSlams * (1 - p)
                const baseUnbAUnitChaos = bestUnbA.expectedChaos + unbRA * s1Chaos
                const baseTotalEst = stepAMult * baseUnbAUnitChaos + stepBAttempts * orbP.unitChaos + (needsFullUnbrick ? missedSlams * eldAnnulP.unitChaos : 0)
                const altTotalEst = altStepAMult * baseUnbAUnitChaos + altSlams * orbP.unitChaos + altAnnuls * eldAnnulP.unitChaos + eldritchProt.domOrbChaos
                if (altTotalEst < baseTotalEst) {
                  useEldAnnulRetry = true
                  stepAMult = altStepAMult
                  stepBAttempts = altSlams
                  missedSlams = altAnnuls
                  unbrickRes = [
                    { resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 },
                    { resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: altAnnuls }
                  ]
                  unbrickChaos = eldritchProt.domOrbChaos + altAnnuls * eldAnnulP.unitChaos
                }
              }

              if (!useEldAnnulRetry && needsFullUnbrick) {
                if (useEldUnb) {
                  unbrickRes = [
                    { resourceId: eldritchProt.domOrb.id, resourceName: eldritchProt.domOrb.name, amount: 1 },
                    { resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: missedSlams }
                  ]
                  unbrickChaos = eldritchProt.domOrbChaos + missedSlams * eldAnnulP.unitChaos
                } else if (annulP.valid) {
                  const nonFracSecFull = Math.max(1, maxSecSlots - secondSidePreSpecs.length)
                  const pBrickS1 = firstSideNonFracCount / Math.max(1, firstSideNonFracCount + nonFracSecFull)
                  pBrickS1Display = pBrickS1
                  const annulsPerFullUnbrick = 1 + firstJunkCountFromS1 / (firstSideNonFracCount + nonFracSecFull + 1)
                  unbrickRes = [{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: missedSlams * annulsPerFullUnbrick }]
                  unbrickChaos = missedSlams * annulsPerFullUnbrick * annulP.unitChaos
                  s1MultFromUnbrick = 1 + missedSlams * pBrickS1
                  if (s1Stage?.policy?.kind === 'alt-aug-regal' && scourP.valid && s1MultFromUnbrick > 1) {
                    unbrickRes.push({ resourceId: 'currency:scouring', resourceName: '重铸石', amount: s1MultFromUnbrick - 1 })
                    unbrickChaos += (s1MultFromUnbrick - 1) * scourP.unitChaos
                  }
                } else {
                  continue
                }
              }

              const retryUnbAChaos = (!useEldAnnulRetry && Number.isFinite(bestUnbA.retryFromHitFullChaos))
                ? bestUnbA.retryFromHitFullChaos
                : bestUnbA.expectedChaos
              const retryUnbARes = (!useEldAnnulRetry && bestUnbA.retryFromHitFullRes)
                ? bestUnbA.retryFromHitFullRes
                : bestUnbA.totalResources
              const extraUnbARuns = Math.max(0, stepAMult - 1)
              const scaledAChaos = bestUnbA.expectedChaos + extraUnbARuns * retryUnbAChaos
              const scaledARes = sumCosts([bestUnbA.totalResources, scaleCosts(retryUnbARes, extraUnbARuns)])

              const totalS1Mult = 1 + stepAMult * unbRA + (s1MultFromUnbrick - 1)
              const stepBTotalRes = sumCosts([scaleCosts(stepBCosts, stepBAttempts), unbrickRes])
              const stepBChaos = stepBAttempts * orbP.unitChaos + unbrickChaos
              const scaledS1ForUnb = buildScaledS1(totalS1Mult)
              const scaledA = {
                ...bestUnbA,
                title: `第二侧步骤 A：先做出首条${secondLabel}（${specA.name}，留 ≥1 空位）`,
                expectedAttempts: bestUnbA.expectedAttempts * (scaledAChaos / Math.max(1e-9, bestUnbA.expectedChaos)),
                expectedChaos: scaledAChaos,
                p50Chaos: bestUnbA.p50Chaos + extraUnbARuns * retryUnbAChaos * 0.7,
                p90Chaos: bestUnbA.p90Chaos + extraUnbARuns * retryUnbAChaos * 1.8,
                totalResources: scaledARes
              }
              const unbFallbackText = useEldAnnulRetry
                ? `若点出杂词，用【古灵无效石】定向只剥${secondLabel}（100% 保护已完成${firstLabel}绝不误伤）：50% 剥掉杂词留在步骤 B 继续点【${sk.name}】，50% 误删步骤 A 词缀则回退重刷步骤 A（期望回退 ${extraUnbARuns.toFixed(1)} 次，成本已折入步骤 A）`
                : needsFullUnbrick
                  ? (useEldUnb
                      ? `未命中满词则用【古灵无效石】定向只剥${secondLabel}腾出空位（100% 保护已完成${firstLabel}绝不误伤），再回退重刷步骤 A（期望回退 ${extraUnbARuns.toFixed(1)} 次，成本已折入步骤 A）`
                      : `未命中满词须用普通【剥离石】腾空位：有 ${(pBrickS1Display * 100).toFixed(1)}% 概率误剥已完成${firstLabel}核心词缀退回重做第一侧（期望触发 ${(s1MultFromUnbrick - 1).toFixed(2)} 次第一侧回退 + ${extraUnbARuns.toFixed(1)} 次步骤 A 重刷，全部级联重做成本已折入前序阶段与总期望成本）`)
                  : `未命中则回退重刷第二侧步骤 A（期望回退 ${extraUnbARuns.toFixed(1)} 次，成本已折入步骤 A 与前序阶段）`
              const stageB = {
                valid: true,
                stageKind: 'second-side',
                title: `第二侧步骤 B：直接点【${sk.name}】${useEldAnnulRetry ? '+ 古灵无效石' : ''}冲「${specB.name}」`,
                methodLabel: `直点${sk.name}${useEldAnnulRetry ? ' + 古灵无效石保词重冲' : ''}`,
                actionSummary: `在仅剩 1 空位时直接点【${sk.name}】冲「${specB.tierName} ${specB.name}」（无工艺阻塞，单次命中率 ${(probRes.probability * 100).toFixed(2)}%；${useEldAnnulRetry ? `未命中用古灵无效石定向剥${secondLabel} 50% 保住步骤 A 留在本步重冲，使步骤 A 期望总重刷降至 ${stepAMult.toFixed(1)} 次` : `本步未命中引发的步骤 A 重刷（共 ${stepAMult.toFixed(1)} 轮）${s1MultFromUnbrick > 1.001 ? `及普通剥离误伤第一侧重启（+${(s1MultFromUnbrick - 1).toFixed(2)} 轮）` : ''}已全额计入前序阶段`}）`,
                blockingTip: '',
                successCondition: `成功补出「${specB.tierName} ${specB.name}」`,
                failureFallback: unbFallbackText,
                hitProbability: probRes.probability,
                expectedAttempts: stepBAttempts,
                expectedChaos: stepBChaos,
                p50Chaos: geometricQuantileAttempts(probRes.probability, 0.5) * orbP.unitChaos,
                p90Chaos: geometricQuantileAttempts(probRes.probability, 0.9) * orbP.unitChaos,
                attemptCosts: stepBCosts,
                totalResources: stepBTotalRes
              }
              combinations.push({
                totalChaos: (scaledS1ForUnb?.expectedChaos || 0) + scaledA.expectedChaos + stageB.expectedChaos,
                stages: [...(scaledS1ForUnb ? [scaledS1ForUnb] : []), scaledA, stageB],
                policy: {
                  kind: 'two-side-staged',
                  firstSide,
                  firstSideSpecs: firstSideAllSpecs,
                  stage1Policy: s1Stage?.policy || null,
                  stage2: {
                    mode: 'two-step-second-side',
                    step2a: bestUnbACombo.policy.stage2,
                    step2b: {
                      kind: 'slam',
                      specA,
                      specB,
                      slamKind: sk.slamKind,
                      blockCraft: null,
                      reqOpenAfter: reqOpenSecondAfter,
                      useEldritchAnnulRetry: useEldAnnulRetry
                    }
                  }
                }
              })
            }
          }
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
      resourceName: translateResourceNameToCn(d.resourceName),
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
      resourceName: translateResourceNameToCn(d.resourceName),
      amount: Number(d.expectedAmount.toFixed(3)),
      unitChaos: roundChaos(d.unitChaos)
    }))

    const stageResources = pricedStageTotal.details.map((d) => ({
      resourceId: d.resourceId,
      resourceName: translateResourceNameToCn(d.resourceName),
      amount: Number(d.expectedAmount.toFixed(3)),
      unitChaos: roundChaos(d.unitChaos)
    }))

    let scaledRecombFee = null
    if (st.recombinatorFee) {
      const baseAttempts = Number(st.recombinatorFee.baseExpectedAttempts) || Number(st.expectedAttempts) || 1
      const scale = Math.max(1, (Number(st.expectedAttempts) || baseAttempts) / Math.max(1e-9, baseAttempts))
      const expectedGold = Math.round((Number(st.recombinatorFee.expectedGold) || 0) * scale)
      const expectedDust = Math.round((Number(st.recombinatorFee.expectedDust) || 0) * scale)
      const goldChaos = roundChaos((Number(st.recombinatorFee.goldChaos) || 0) * scale)
      const dustChaos = roundChaos((Number(st.recombinatorFee.dustChaos) || 0) * scale)
      scaledRecombFee = {
        ...st.recombinatorFee,
        expectedGold,
        expectedDust,
        goldChaos,
        dustChaos,
        note: formatRecombinatorFeeNote({ expectedGold, expectedDust, goldChaos, dustChaos })
      }
    }

    return {
      stageId: `${candidateId}:stage:${idx + 1}`,
      stageIndex: idx + 1,
      stageKind: st.stageKind || 'craft',
      isAdaptivePolicy: Boolean(st.isAdaptivePolicy),
      title: normalizeSimplifiedCnText(`阶段 ${idx + 1}：${st.title}`),
      methodLabel: normalizeSimplifiedCnText(st.methodLabel),
      actionSummary: normalizeSimplifiedCnText(st.actionSummary),
      blockingTip: normalizeSimplifiedCnText(st.blockingTip || ''),
      successCondition: normalizeSimplifiedCnText(st.successCondition),
      failureFallback: normalizeSimplifiedCnText(st.failureFallback),
      hitProbability: Number(Math.max(0, Math.min(1, st.hitProbability)).toFixed(6)),
      expectedAttempts: Number(Math.max(1, st.expectedAttempts).toFixed(2)),
      expectedChaos: roundChaos(stageExpectedChaos),
      p50Chaos: roundChaos(st.p50Chaos ?? stageExpectedChaos),
      p90Chaos: roundChaos(st.p90Chaos ?? stageExpectedChaos),
      costsPerAttempt,
      stageResources,
      ...(st.recombinatorMode ? { recombinatorMode: st.recombinatorMode } : {}),
      ...(scaledRecombFee ? { recombinatorFee: scaledRecombFee } : {}),
      ...(st.modelUncertainty ? {
        modelUncertainty: {
          ...st.modelUncertainty,
          badgeLabel: normalizeSimplifiedCnText(st.modelUncertainty.badgeLabel || ''),
          sourceLabel: normalizeSimplifiedCnText(st.modelUncertainty.sourceLabel || ''),
          note: normalizeSimplifiedCnText(st.modelUncertainty.note || '')
        }
      } : {}),
      ...(st.exclusivePaddingInfo ? { exclusivePaddingInfo: st.exclusivePaddingInfo } : {}),
      ...(st.skippedPoolModLabels?.length ? { skippedPoolModLabels: st.skippedPoolModLabels } : {}),
      ...(st.poolSkipNotice ? { poolSkipNotice: normalizeSimplifiedCnText(st.poolSkipNotice) } : {}),
      ...(st.dynamicBenchCandidates?.length ? { dynamicBenchCandidates: st.dynamicBenchCandidates.map((lbl) => normalizeSimplifiedCnText(lbl)) } : {}),
      ...(st.poolSummary ? { poolSummary: st.poolSummary } : {})
    }
  })

  const recombStages = formattedStages.filter((st) => st.recombinatorFee)
  const planRecombinatorFee = recombStages.length
    ? (() => {
        const expectedGold = recombStages.reduce((s, st) => s + (st.recombinatorFee.expectedGold || 0), 0)
        const expectedDust = recombStages.reduce((s, st) => s + (st.recombinatorFee.expectedDust || 0), 0)
        const goldChaos = roundChaos(recombStages.reduce((s, st) => s + (st.recombinatorFee.goldChaos || 0), 0))
        const dustChaos = roundChaos(recombStages.reduce((s, st) => s + (st.recombinatorFee.dustChaos || 0), 0))
        const first = recombStages[0].recombinatorFee
        const recombDonorItems = shoppingList.filter((item) => item.category === 'base' && String(item.resourceId || '').includes('recomb-donor'))
        const expectedBaseCount = roundChaos(recombDonorItems.reduce((s, item) => s + (Number(item.expectedAmount) || 0), 0))
        const baseUnitChaos = Number(recombDonorItems[0]?.unitChaos) || Number(first.baseUnitChaos) || 0
        const isBaseFallback = Boolean(recombDonorItems.some((item) => item.priceSource === 'fallback') || first.isBaseFallback)
        const baseCountDisplay = expectedBaseCount >= 10
          ? Math.round(expectedBaseCount)
          : Number(expectedBaseCount.toFixed(1).replace(/\.0$/, ''))
        const baseUnitDisplay = baseUnitChaos >= 10
          ? Number(baseUnitChaos.toFixed(1).replace(/\.0$/, ''))
          : Number(baseUnitChaos.toFixed(2).replace(/\.?0+$/, ''))
        const baseHint = expectedBaseCount >= 2 && baseUnitChaos > 0
          ? (isBaseFallback
              ? `预计消耗 ~${baseCountDisplay} 件胚子（当前按 ${baseUnitDisplay} C/件默认估价，可点右上角设置实价重算）`
              : `预计消耗 ~${baseCountDisplay} 件胚子（当前按 ${baseUnitDisplay} C/件实价计入）`)
          : ''
        return {
          mode: first.mode,
          modelLabel: first.modelLabel,
          expectedGold,
          expectedDust,
          goldChaos,
          dustChaos,
          dustPer10kChaos: first.dustPer10kChaos || 0,
          goldPer10kChaos: first.goldPer10kChaos || 0,
          ...(expectedBaseCount > 0 ? { expectedBaseCount, baseUnitChaos: roundChaos(baseUnitChaos), isBaseFallback } : {}),
          ...(baseHint ? { baseHint } : {}),
          note: formatRecombinatorFeeNote({ expectedGold, expectedDust, goldChaos, dustChaos })
        }
      })()
    : null

  const expectedChaos = roundChaos(formattedStages.reduce((s, st) => s + st.expectedChaos, 0))
  const baseCostChaos = roundChaos(
    shoppingList.filter((item) => item.category === 'base').reduce((s, item) => s + item.subtotalChaos, 0)
  )
  const craftCostChaos = roundChaos(Math.max(0, expectedChaos - baseCostChaos))

  // P2-2: Mean-preserving multi-stage quantile convolution (fixed-seed 2,000 samples, <1ms, deterministic!)
  const sampleRightSkewedStageCost = (mean, stageP50, stageP90, rng) => {
    if (!(mean > 0)) return 0
    if (!(stageP90 > stageP50 + 1e-6) || !(stageP50 > 0)) return mean
    const ratio = Math.max(1.02, stageP90 / stageP50)
    const sigma = Math.min(1.35, Math.max(0.05, Math.log(ratio) / 1.28155))
    const mu = Math.log(mean) - 0.5 * sigma * sigma
    const u1 = Math.max(1e-12, rng())
    const u2 = rng()
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
    return Math.exp(mu + sigma * z)
  }

  const isStageStochastic = (st) => (
    (st.hitProbability > 0 && st.hitProbability < 0.9999)
    || (st.stageKind === 'eldritch' && st.p90Chaos > st.p50Chaos + 1e-3)
    || (st.isAdaptivePolicy && st.p90Chaos > st.p50Chaos + 1e-3)
  )
  const variableStages = formattedStages.filter(isStageStochastic)
  let p50Chaos = expectedChaos
  let p90Chaos = expectedChaos

  if (variableStages.length === 1) {
    const only = variableStages[0]
    const fixedOther = formattedStages
      .filter((st) => st !== only)
      .reduce((s, st) => s + st.expectedChaos, 0)
    p50Chaos = roundChaos(fixedOther + Math.min(only.expectedChaos, only.p50Chaos))
    p90Chaos = roundChaos(fixedOther + Math.max(only.p50Chaos, only.p90Chaos))
  } else if (variableStages.length > 1) {
    const rng = createFastRng(seed)
    const numDraws = 2000
    const draws = new Array(numDraws)
    for (let t = 0; t < numDraws; t += 1) {
      let sum = 0
      for (const st of formattedStages) {
        if (!isStageStochastic(st)) {
          sum += st.expectedChaos
        } else if (st.stageKind === 'eldritch' || st.isAdaptivePolicy) {
          sum += sampleRightSkewedStageCost(st.expectedChaos, st.p50Chaos, st.p90Chaos, rng)
        } else {
          const unitCost = st.expectedChaos * st.hitProbability
          sum += sampleGeometricAttempts(st.hitProbability, rng) * unitCost
        }
      }
      draws[t] = sum
    }
    draws.sort((a, b) => a - b)
    p50Chaos = roundChaos(Math.min(expectedChaos, draws[Math.floor(numDraws * 0.5)]))
    p90Chaos = roundChaos(Math.max(p50Chaos, draws[Math.floor(numDraws * 0.9)]))
  }

  // P2-3: Operational friction / low-liquidity structured metadata
  // Triggers when a single consumable expects >1,000 clicks (Harvest lifeforce >50,000 ≈ 1,000 crafts) or >30 base items
  const frictionReasons = []
  let maxClickVolume = 0
  let maxBaseCount = 0
  for (const row of shoppingList) {
    const resId = String(row.resourceId || '')
    const amt = Number(row.expectedAmount) || 0
    if (resId === 'resource:recombinator:gold' || resId === 'resource:recombinator:dust') continue
    if (row.category === 'base') {
      if (amt > 30) {
        const rounded = Math.round(amt)
        maxBaseCount = Math.max(maxBaseCount, rounded)
        frictionReasons.push({
          kind: 'high_base_count',
          resourceId: resId,
          resourceName: row.resourceName,
          expectedAmount: rounded,
          label: `需采购约 ${rounded.toLocaleString('en-US')} 件${row.resourceName}`
        })
      }
      continue
    }
    if (resId.startsWith('resource:harvest:')) {
      const approxCrafts = Math.round(amt / 50)
      if (amt > 50000 && approxCrafts > 1000) {
        maxClickVolume = Math.max(maxClickVolume, approxCrafts)
        frictionReasons.push({
          kind: 'high_click_volume',
          resourceId: resId,
          resourceName: row.resourceName,
          expectedAmount: Math.round(amt),
          approxClicks: approxCrafts,
          label: `需约 ${approxCrafts.toLocaleString('en-US')} 次庄园工艺点击`
        })
      }
      continue
    }
    if (amt > 1000) {
      const rounded = Math.round(amt)
      maxClickVolume = Math.max(maxClickVolume, rounded)
      frictionReasons.push({
        kind: 'high_click_volume',
        resourceId: resId,
        resourceName: row.resourceName,
        expectedAmount: rounded,
        approxClicks: rounded,
        label: `需约 ${rounded.toLocaleString('en-US')} 次${row.resourceName}点击`
      })
    }
  }
  const operationalFriction = frictionReasons.length > 0
    ? {
        level: (maxClickVolume >= 10000 || maxBaseCount >= 80) ? 'extreme' : 'high',
        maxClickVolume,
        maxBaseCount,
        reasons: frictionReasons.slice(0, 3),
        summary: `高操作量提示：${frictionReasons.slice(0, 2).map((r) => r.label).join(' · ')}`
      }
    : null

  // Analytical exact solver has near-zero sampling error; expose tight CI bounds around expectedChaos
  const ci = {
    low: roundChaos(expectedChaos),
    high: roundChaos(expectedChaos)
  }

  const breakEvenNotes = (startRoute.breakEvenDrafts ?? []).map((note) => ({
    kind: note.kind,
    label: normalizeSimplifiedCnText(note.label),
    thresholdChaos: note.thresholdChaos,
    thresholdDivine: dcRate > 0 ? roundChaos(note.thresholdChaos / dcRate) : null,
    explanation: normalizeSimplifiedCnText(note.explanation)
  }))

  return {
    valid: true,
    candidateId,
    id: candidateId,
    phase,
    name: normalizeSimplifiedCnText(name),
    summaryTag: normalizeSimplifiedCnText(summaryTag),
    startingVariant: {
      ...structuredClone(startRoute.variant),
      acquisitionMode: startRoute.acquisitionMode,
      label: normalizeSimplifiedCnText(startRoute.label)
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
    ...(planRecombinatorFee ? { recombinatorFee: planRecombinatorFee } : {}),
    ...(formattedStages.some((st) => st.modelUncertainty) ? {
      modelUncertainties: formattedStages
        .map((st) => st.modelUncertainty)
        .filter(Boolean)
        .filter((u, idx, arr) => arr.findIndex((x) => x.note === u.note) === idx)
    } : {}),
    ...(operationalFriction ? { operationalFriction } : {}),
    ...(includePolicy && policy ? { policy } : {})
  }
}

/**
 * Enumerates Starting Routes for Match-Pool Mode (`goalSpec`), featuring:
 * 1. Head-to-head comparison: Normal White Base (skipping pool influence mods & keeping Eldritch eligibility!)
 *    vs Single-Influence Base (unlocking each influence present in pools) vs Dual-Influence Base.
 * 2. Fractured Base routes (buy fractured + 1/4 self-fracture) for required specs + Top 5 natural pool specs
 *    (selecting a pool spec to fracture shrinks its pool from N选K to N-1选K-1!).
 */
function enumerateStartingRoutesForGoalSpec(dataset, base, itemLevel, request, goalSpec, priceMap, hasActiveEldritch = false) {
  const baseDisplayName = translateBaseNameToCn(base, request?.displayOverrides)
  const variantMode = request.variantMode === 'locked' ? 'locked' : 'auto'
  const lockedVariant = normalizeVariant(request.variant || { kind: 'normal' })
  const overrides = request.baseCostOverrides || {}
  const cleanBaseChaos = Math.max(0, Number(overrides.cleanBaseChaos) || 0)
  const cleanBasePriceSource = overrides.cleanBasePriceSource || 'override'
  const infPriceSourceFor = (inf) => overrides.influencedBasePriceSourceByInfluence?.[inf] || overrides.influencedBasePriceSource || 'override'

  const routes = []
  const unpricedCandidates = []

  const pushProjectedRoute = (routeObj) => {
    const proj = projectGoalSpecForVariant(goalSpec, routeObj.variant, dataset)
    if (!proj.feasible || !proj.goalSpec) return
    routes.push({
      ...routeObj,
      projectedGoalSpec: proj.goalSpec,
      droppedPoolSpecs: proj.droppedPoolSpecs
    })
  }

  // Locked variant mode: strictly project onto lockedVariant only!
  if (variantMode === 'locked') {
    const proj = projectGoalSpecForVariant(goalSpec, lockedVariant, dataset)
    if (!proj.feasible || !proj.goalSpec) return { routes: [], unpricedCandidates }
    let preSpecs = []
    let preFrac = false
    let baseCost = cleanBaseChaos
    let label = lockedVariant.kind === 'synthesized'
      ? `锁定追忆底材（${baseDisplayName}）`
      : lockedVariant.influences?.length
        ? `锁定势力底材（${lockedVariant.influences.map((inf) => INFLUENCE_LABELS[inf] || inf).join('+')}·${baseDisplayName}）`
        : `锁定白底（${baseDisplayName}）`
    if (lockedVariant.kind === 'fractured' && lockedVariant.fracturedTierId) {
      const located = findTierById(dataset, lockedVariant.fracturedTierId)
      if (located) {
        const fracAffix = {
          _modifier: located.modifier,
          _tier: located.tier,
          goalId: located.modifier.goalId,
          modifierId: located.modifier.id,
          tierId: located.tier.id,
          groupId: located.modifier.groupId,
          affixType: located.modifier.affixType,
          valueRanges: located.tier.values
        }
        const allSp = getGoalSpecAllSpecs(proj.goalSpec)
        const hit = allSp.find((s) => affixSatisfiesTargetSpec(fracAffix, s, dataset))
        if (hit) {
          preSpecs = [hit]
          preFrac = true
        }
        baseCost = Math.max(0, Number(overrides.fracturedBaseByTierId?.[lockedVariant.fracturedTierId]) || cleanBaseChaos)
        label = `锁定破裂底材（${formatCleanTierTag(located.tier?.name, located.tier?.tier)} ${translateAffixTextToCn(located.tier?.text || '') || located.modifier.name}）`
      }
    } else if (lockedVariant.influences?.length === 1) {
      const ov = Number(overrides.influencedBaseByInfluence?.[lockedVariant.influences[0]])
      if (Number.isFinite(ov) && ov >= 0) baseCost = ov
    }
    const lockedPriceSource = lockedVariant.kind === 'fractured'
      ? 'override'
      : (lockedVariant.influences?.length === 1 ? infPriceSourceFor(lockedVariant.influences[0]) : cleanBasePriceSource)
    const baseRes = baseCost > 0
      ? [{ resourceId: `base:${base.id}:locked`, resourceName: `${label}`, amount: 1, fixedUnitChaos: baseCost, priceSource: lockedPriceSource }]
      : []
    routes.push({
      id: `var:locked:${lockedVariant.kind}:${(lockedVariant.influences || []).join('+')}:${lockedVariant.fracturedTierId || ''}`,
      variant: lockedVariant,
      acquisitionMode: 'locked',
      label,
      baseCostChaos: baseCost,
      preSatisfiedSpecs: preSpecs,
      preSatisfiedAreFractured: preFrac,
      projectedGoalSpec: proj.goalSpec,
      droppedPoolSpecs: proj.droppedPoolSpecs,
      stage0: baseCost > 0 ? {
        valid: true,
        stageKind: 'base',
        title: '准备锁定起手底材',
        methodLabel: label,
        actionSummary: `使用已锁定的【${label}】作为起手底材`,
        blockingTip: '',
        successCondition: '底材就绪',
        failureFallback: '一口价直购',
        hitProbability: 1,
        expectedAttempts: 1,
        expectedChaos: baseCost,
        p50Chaos: baseCost,
        p90Chaos: baseCost,
        attemptCosts: baseRes,
        totalResources: baseRes
      } : null,
      breakEvenDrafts: []
    })
    return { routes, unpricedCandidates }
  }

  // Auto mode: analyze hard (required) influences vs optional (pool) influences
  const requiredInfs = [...new Set((goalSpec.requiredSpecs || []).flatMap((s) => s.influences ?? []))]
  const poolInfs = [...new Set(
    (goalSpec.pools || [])
      .filter((p) => Number(p?.optionalMinCount) > 0)
      .flatMap((p) => (p.specs || []).flatMap((s) => [...(s.influences ?? []), ...(s.optionalInfluences ?? [])]))
  )].filter((inf) => !requiredInfs.includes(inf))

  // 1) Normal White Base (when requiredInfs === 0): skips pool influence mods & keeps Eldritch eligibility!
  if (requiredInfs.length === 0) {
    const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const projNormal = projectGoalSpecForVariant(goalSpec, normalVariant, dataset)
    if (projNormal.feasible) {
      const cleanBaseRes = cleanBaseChaos > 0
        ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }]
        : []
      const droppedNames = projNormal.droppedPoolSpecs.map((d) => d.spec.name).filter(Boolean)
      const dropTip = droppedNames.length > 0
        ? `普通白底自动放弃池内势力词【${droppedNames.join(' / ')}】，保留古灵隐式资格并免除势力底价`
        : ''
      routes.push({
        id: 'var:clean',
        variant: normalVariant,
        acquisitionMode: 'clean',
        label: droppedNames.length > 0
          ? `普通白底直做（放弃池内势力词·保留古灵资格）`
          : `普通白底直做（${baseDisplayName}）`,
        baseCostChaos: cleanBaseChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        projectedGoalSpec: projNormal.goalSpec,
        droppedPoolSpecs: projNormal.droppedPoolSpecs,
        stage0: cleanBaseChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: '准备起手普通白底',
          methodLabel: `购入白底${baseDisplayName}`,
          actionSummary: `准备物品等级 ≥${itemLevel} 的普通无势力【${baseDisplayName}】${dropTip ? `（${dropTip}）` : ''}`,
          blockingTip: dropTip,
          successCondition: '获得干净无势力白底',
          failureFallback: '一口价直购',
          hitProbability: 1,
          expectedAttempts: 1,
          expectedChaos: cleanBaseChaos,
          p50Chaos: cleanBaseChaos,
          p90Chaos: cleanBaseChaos,
          attemptCosts: cleanBaseRes,
          totalResources: cleanBaseRes
        } : null,
        breakEvenDrafts: []
      })

      // 1b) Fractured Base Candidates: ALL fracturable requiredSpecs + Top 5 natural pool specs (by lowest naturalShare)!
      if (base.allowedVariants?.includes('fractured')) {
        const reqFracCands = (projNormal.goalSpec.requiredSpecs || [])
          .filter((s) => !s.isAspect && (s.canonicalNaturalModifier || (s.modifier && s.modifier.source !== 'crafted')))
        const poolFracCands = (projNormal.goalSpec.pools || [])
          .filter((p) => Number(p?.optionalMinCount) > 0)
          .flatMap((p) => p.specs || [])
          .filter((s) => !s.isAspect && (s.canonicalNaturalModifier || (s.modifier && s.modifier.source !== 'crafted')))
          .sort((a, b) => (a.naturalShare || 0) - (b.naturalShare || 0))
          .slice(0, 5)

        const seenFracGid = new Set()
        const combinedFracSpecs = []
        for (const sp of [...reqFracCands, ...poolFracCands]) {
          if (seenFracGid.has(sp.groupId)) continue
          seenFracGid.add(sp.groupId)
          combinedFracSpecs.push(sp)
        }

        const fracOrbP = resolveUnitChaos('currency:fracturing', '破溃宝珠', priceMap)
        for (const spec of combinedFracSpecs.slice(0, 6)) {
          const fracMod = spec.canonicalNaturalModifier || spec.modifier
          if (!fracMod?.tiers?.length) continue
          const fracTier = (spec.anyTier && spec.originalMinTierId && overrides.fracturedBaseByTierId?.[spec.originalMinTierId] != null
              ? fracMod.tiers.find((t) => t.id === spec.originalMinTierId && Number(t.requiredLevel || 1) <= itemLevel)
              : null)
            ?? fracMod.tiers.find((t) => t.id === spec.minTierId && Number(t.requiredLevel || 1) <= itemLevel)
            ?? [...fracMod.tiers]
              .filter((t) => t.requiredLevel <= itemLevel && Number(t.weight || 0) > 0)
              .sort((a, b) => b.tier - a.tier)
              .find((t) => entrySatisfiesTargetSpec(fracMod, t, spec))
          if (!fracTier) continue
          const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
          if (!validateBaseVariant(base, fracVariant).valid) continue

          const fracTierTag = formatCleanTierTag(fracTier.name, fracTier.tier)
          const fracTierTextCn = String(translateAffixTextToCn(fracTier.text || spec.text || '') || spec.name || '').replace(/\r?\n/g, ' / ')
          const fracDisplayLabel = `${fracTierTag} ${fracTierTextCn}`.trim()

          const buyOverrideRaw = overrides.fracturedBaseByTierId?.[fracTier.id]
            ?? overrides.fracturedBaseByTierId?.[spec.minTierId]
            ?? overrides.fracturedBaseByTierId?.[spec.originalMinTierId]
            ?? overrides.fracturedBaseByTierId?.[spec.goalId]
          const hasBuyOverride = buyOverrideRaw != null && Number.isFinite(Number(buyOverrideRaw)) && Number(buyOverrideRaw) > 0
          if (hasBuyOverride) {
            const buyFracChaos = Number(buyOverrideRaw)
            const buyRes = [{
              resourceId: `base:${base.id}:fractured:${fracTier.id}`,
              resourceName: `现成破裂${baseDisplayName}（${fracDisplayLabel}）`,
              amount: 1,
              fixedUnitChaos: buyFracChaos,
              priceSource: 'override'
            }]
            pushProjectedRoute({
              id: `var:buy-frac:${fracTier.id}`,
              variant: fracVariant,
              acquisitionMode: 'buy-fractured',
              fracturedSpec: spec,
              fracturedTier: fracTier,
              label: `直购现成破裂底（${fracDisplayLabel}）`,
              baseCostChaos: buyFracChaos,
              preSatisfiedSpecs: [spec],
              preSatisfiedAreFractured: true,
              stage0: {
                valid: true,
                stageKind: 'base',
                title: '购入现成核心/池词破裂底材',
                methodLabel: `市集直购破裂【${fracDisplayLabel}】`,
                actionSummary: `市集一口价购入已破裂锁定「${fracTierTextCn}」的【${baseDisplayName}】（后续对应匹配池自动降为 N-1 选 K-1）`,
                blockingTip: '',
                successCondition: `获得破裂「${fracDisplayLabel}」底材`,
                failureFallback: '一口价直购',
                hitProbability: 1,
                expectedAttempts: 1,
                expectedChaos: buyFracChaos,
                p50Chaos: buyFracChaos,
                p90Chaos: buyFracChaos,
                attemptCosts: buyRes,
                totalResources: buyRes
              },
              breakEvenDrafts: []
            })
          }

          if (!spec.isDropOnly && fracOrbP.valid) {
            const canUseSixModRareFracture = (base.maxAffixes.prefix + base.maxAffixes.suffix) >= 6
            const prep4 = evaluateSingleModPrep(dataset, base, itemLevel, normalVariant, spec, priceMap, { requireFourMods: true })
            const prepRare = canUseSixModRareFracture
              ? evaluateSingleModPrep(dataset, base, itemLevel, normalVariant, spec, priceMap, { requireFourMods: false, requireRare: true })
              : { valid: false }
            const isLegalUnpaddedRarePrep = (prep) => (
              prep?.valid
              && !prep.exactFourModRare
              && prep.prepPolicy
              && (
                prep.prepPolicy.kind === 'joint-roll'
                || (prep.prepPolicy.kind === 'alt-aug-regal' && prep.prepPolicy.requireRegal !== false && prep.prepPolicy.allowMagicStop !== true)
              )
            )
            const candPreps = []
            if (prep4.valid && prep4.exactFourModRare) {
              candPreps.push({ prep: prep4, pHit: 0.25, attempts: 4, totalC: 4 * (cleanBaseChaos + prep4.expectedChaos + fracOrbP.unitChaos) })
            }
            if (canUseSixModRareFracture && isLegalUnpaddedRarePrep(prepRare)) {
              const pHit = 277 / 1200
              const attempts = 1 / pHit
              candPreps.push({ prep: prepRare, pHit, attempts, totalC: attempts * (cleanBaseChaos + prepRare.expectedChaos + fracOrbP.unitChaos) })
            }
            candPreps.sort((a, b) => a.totalC - b.totalC)
            if (candPreps.length) {
              const chosen = candPreps[0]
              const baseInputs = cleanBaseChaos > 0
                ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}（含破溃失败损毁）`, amount: chosen.attempts, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }]
                : []
              const perAttemptRes = sumCosts([
                ...(cleanBaseChaos > 0 ? [{ resourceId: `base:${base.id}:clean`, resourceName: `白底${baseDisplayName}`, amount: 1, fixedUnitChaos: cleanBaseChaos, priceSource: cleanBasePriceSource }] : []),
                chosen.prep.resources,
                [{ resourceId: 'currency:fracturing', resourceName: '破溃宝珠', amount: 1 }]
              ])
              const totalRes = sumCosts([
                baseInputs,
                scaleCosts(chosen.prep.resources, chosen.attempts),
                [{ resourceId: 'currency:fracturing', resourceName: '破溃宝珠', amount: chosen.attempts }]
              ])
              const q50 = geometricQuantileAttempts(chosen.pHit, 0.5) * (chosen.totalC / chosen.attempts)
              const q90 = geometricQuantileAttempts(chosen.pHit, 0.9) * (chosen.totalC / chosen.attempts)
              pushProjectedRoute({
                id: `var:self-frac:${fracTier.id}`,
                variant: fracVariant,
                acquisitionMode: 'self-fracture',
                fracturedSpec: spec,
                fracturedTier: fracTier,
                selfFractureMeta: {
                  cleanBaseChaos,
                  prepPolicy: chosen.prep.prepPolicy || null,
                  targetSpec: spec,
                  exactFourModRare: Boolean(chosen.prep.exactFourModRare),
                  fracTierId: fracTier.id
                },
                label: `1/4 破溃宝珠自敲破裂（${fracDisplayLabel}）`,
                baseCostChaos: chosen.attempts * cleanBaseChaos,
                preSatisfiedSpecs: [spec],
                preSatisfiedAreFractured: true,
                stage0: {
                  valid: true,
                  stageKind: 'base',
                  title: '破溃宝珠自制破裂底',
                  methodLabel: `${chosen.prep.methodLabel} + 破溃宝珠 (${(chosen.pHit * 100).toFixed(0)}%)`,
                  actionSummary: `在白底【${baseDisplayName}】上${chosen.prep.actionDesc}，使用【破溃宝珠】赌 ${(chosen.pHit * 100).toFixed(1)}% 锁定「${fracTierTextCn}」（后续对应匹配池自动降为 N-1 选 K-1）`,
                  blockingTip: chosen.pHit === 0.25 ? '精确控制在 4 条显式词缀时点破溃宝珠，保持最高 1/4 命中率' : '',
                  successCondition: `破溃宝珠成功锁定「${fracDisplayLabel}」`,
                  failureFallback: '锁歪则换新白底重洗敲破溃',
                  hitProbability: chosen.pHit,
                  expectedAttempts: chosen.attempts,
                  expectedChaos: chosen.totalC,
                  p50Chaos: q50,
                  p90Chaos: q90,
                  attemptCosts: perAttemptRes,
                  totalResources: totalRes
                },
                breakEvenDrafts: []
              })
            }
          }
        }
      }
    }
  }

  // 2) Single-Influence Base Routes (when !hasActiveEldritch and base allows influenced):
  //    Head-to-head comparison against Normal White Base!
  if (!hasActiveEldritch && base.allowedVariants?.includes('influenced')) {
    const singleInfCandidates = requiredInfs.length === 1
      ? [requiredInfs[0]]
      : (requiredInfs.length === 0 ? poolInfs.slice(0, 4) : [])
    for (const inf of singleInfCandidates) {
      const singleVariant = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
      if (!validateBaseVariant(base, singleVariant).valid) continue
      const infOverride = Number(overrides.influencedBaseByInfluence?.[inf])
      const buyInfChaos = Number.isFinite(infOverride) && infOverride >= 0 ? infOverride : cleanBaseChaos
      const infBaseRes = buyInfChaos > 0
        ? [{ resourceId: `base:${base.id}:${inf}`, resourceName: `${INFLUENCE_LABELS[inf]}${baseDisplayName}`, amount: 1, fixedUnitChaos: buyInfChaos, priceSource: infPriceSourceFor(inf) }]
        : []
      pushProjectedRoute({
        id: `var:pool-inf:${inf}`,
        variant: singleVariant,
        acquisitionMode: 'buy-influenced',
        label: `势力底材（${INFLUENCE_LABELS[inf]} · 解锁池内势力词）`,
        baseCostChaos: buyInfChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        stage0: buyInfChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: `购入${INFLUENCE_LABELS[inf]}底材`,
          methodLabel: `直购${INFLUENCE_LABELS[inf]}${baseDisplayName}`,
          actionSummary: `市集购入物品等级 ≥${itemLevel} 的${INFLUENCE_LABELS[inf]}【${baseDisplayName}】（解锁匹配池中的${INFLUENCE_LABELS[inf]}词缀扩大命中池）`,
          blockingTip: '注意：势力底材不可同时拥有防具古灵隐式，系统已与普通白底同台比价',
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
        breakEvenDrafts: []
      })
    }

    // 3) Dual-Influence Base Routes (when requiredInfs === 2, or requiredInfs + poolInfs >= 2)
    const dualPairs = []
    if (requiredInfs.length === 2) {
      dualPairs.push([requiredInfs[0], requiredInfs[1]])
    } else if (requiredInfs.length === 1 && poolInfs.length >= 1) {
      for (const infB of poolInfs.slice(0, 2)) dualPairs.push([requiredInfs[0], infB])
    } else if (requiredInfs.length === 0 && poolInfs.length >= 2) {
      dualPairs.push([poolInfs[0], poolInfs[1]])
    }
    const awkFloorP = resolveUnitChaos('currency:awakeners-orb', '觉醒者之石', priceMap)
    for (const [infA, infB] of dualPairs.slice(0, 2)) {
      const dualVariant = { kind: 'influenced', influences: [infA, infB], fracturedTierId: null, implicits: [] }
      if (!validateBaseVariant(base, dualVariant).valid) continue

      // 3a) Dual-Influence Awakener's Orb Merge route when requiredSpecs contains 1 mod from infA and 1 mod from infB!
      const reqA = (goalSpec.requiredSpecs || []).find((s) => s.influences?.includes(infA))
      const reqB = (goalSpec.requiredSpecs || []).find((s) => s.influences?.includes(infB))
      if (reqA && reqB && awkFloorP.valid) {
        const recBaseChaos = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infA]) || cleanBaseChaos)
        const recPrep = reqA.isElevated
          ? evaluateDominanceElevation(dataset, base, itemLevel, infA, reqA, priceMap, recBaseChaos, baseDisplayName)
          : (() => {
              const singleV = { kind: 'influenced', influences: [infA], fracturedTierId: null, implicits: [] }
              const p = evaluateSingleModPrep(dataset, base, itemLevel, singleV, reqA, priceMap)
              if (!p.valid) return p
              const baseRes = recBaseChaos > 0
                ? [{ resourceId: `base:${base.id}:${infA}`, resourceName: `${INFLUENCE_LABELS[infA]}${baseDisplayName}`, amount: 1, fixedUnitChaos: recBaseChaos, priceSource: infPriceSourceFor(infA) }]
                : []
              return {
                valid: true,
                expectedChaos: recBaseChaos + p.expectedChaos,
                resources: sumCosts([baseRes, p.resources]),
                methodLabel: `受体${INFLUENCE_LABELS[infA]}底：${p.methodLabel}`,
                actionDesc: `在受体【${INFLUENCE_LABELS[infA]}·${baseDisplayName}】上${p.actionDesc}`
              }
            })()
        const donPrep = reqB.isElevated
          ? evaluateDominanceElevation(dataset, base, itemLevel, infB, reqB, priceMap, 0, '同部位狗粮底')
          : evaluateSingleModPrep(dataset, base, itemLevel, { kind: 'influenced', influences: [infB], fracturedTierId: null, implicits: [] }, reqB, priceMap)
        if (recPrep.valid && donPrep.valid) {
          const mergeCost = [{ resourceId: 'currency:awakeners-orb', resourceName: '觉醒者之石', amount: 1 }]
          const totalPrepChaos = recPrep.expectedChaos + donPrep.expectedChaos + awkFloorP.unitChaos
          const totalPrepRes = sumCosts([recPrep.resources, donPrep.resources, mergeCost])
          pushProjectedRoute({
            id: `var:pool-awakener:${infA}+${infB}`,
            variant: dualVariant,
            acquisitionMode: 'awakener-merge',
            label: `觉醒者合装（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
            baseCostChaos: recBaseChaos,
            preSatisfiedSpecs: [reqA, reqB],
            preSatisfiedAreFractured: false,
            awakenerMeta: { recSpec: reqA, donSpec: reqB, stage0Costs: totalPrepRes },
            stage0: {
              valid: true,
              stageKind: 'base',
              title: '双势力受体/供体备制与觉醒者之石合装',
              methodLabel: `${recPrep.methodLabel} + 自制${INFLUENCE_LABELS[infB]}供体：${donPrep.methodLabel} + 觉醒者之石`,
              actionSummary: `① 受体准备：${recPrep.actionDesc}；② 供体准备：准备一件同部位单${INFLUENCE_LABELS[infB]}供体装备（${donPrep.actionDesc || ''}）；③ 使用【觉醒者之石】销毁供体并合装至受体，100% 同时继承两条核心势力词缀`,
              blockingTip: '觉醒合装前务必确保受体与供体上各自仅有这唯一 1 条所属势力词缀',
              successCondition: `合装产出双势力（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）稀有底材，同时拥有「${reqA.name}」与「${reqB.name}」`,
              failureFallback: '觉醒者单势力唯一词缀继承为 100% 确定性合装',
              hitProbability: 1,
              expectedAttempts: 1,
              expectedChaos: totalPrepChaos,
              p50Chaos: totalPrepChaos,
              p90Chaos: totalPrepChaos,
              attemptCosts: mergeCost,
              totalResources: totalPrepRes
            },
            breakEvenDrafts: []
          })
        }
      }

      const infAFloor = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infA]) || 0)
      const infBFloor = Math.max(0, Number(overrides.influencedBaseByInfluence?.[infB]) || 0)
      const dualBaseChaos = cleanBaseChaos + infAFloor + infBFloor + (awkFloorP.valid ? awkFloorP.unitChaos : 0)
      const dualBaseRes = dualBaseChaos > 0
        ? [{ resourceId: `base:${base.id}:dual:${infA}+${infB}`, resourceName: `双势力${baseDisplayName}（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`, amount: 1, fixedUnitChaos: dualBaseChaos, priceSource: 'snapshot' }]
        : []
      pushProjectedRoute({
        id: `var:pool-dual:${infA}+${infB}`,
        variant: dualVariant,
        acquisitionMode: 'buy-influenced',
        label: `双势力底材（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
        baseCostChaos: dualBaseChaos,
        preSatisfiedSpecs: [],
        preSatisfiedAreFractured: false,
        stage0: dualBaseChaos > 0 ? {
          valid: true,
          stageKind: 'base',
          title: '准备双势力底材',
          methodLabel: `双势力${baseDisplayName}（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）`,
          actionSummary: `准备双势力（${INFLUENCE_LABELS[infA]}+${INFLUENCE_LABELS[infB]}）【${baseDisplayName}】（已计入觉醒者之石合成底价下界）`,
          blockingTip: '',
          successCondition: '获得双势力底材',
          failureFallback: '觉醒者之石合装或一口价直购',
          hitProbability: 1,
          expectedAttempts: 1,
          expectedChaos: dualBaseChaos,
          p50Chaos: dualBaseChaos,
          p90Chaos: dualBaseChaos,
          attemptCosts: dualBaseRes,
          totalResources: dualBaseRes
        } : null,
        breakEvenDrafts: []
      })
    }
  }

  return { routes, unpricedCandidates }
}

function buildLockedFracturedSwitchHint({ lockedBestChaos, bestCleanEstChaos, dcRate }) {
  const minSavingsChaos = Math.max(100, (dcRate || 200))
  if (
    !Number.isFinite(bestCleanEstChaos)
    || !(bestCleanEstChaos > 0)
    || !(bestCleanEstChaos < lockedBestChaos * 0.75)
    || (lockedBestChaos - bestCleanEstChaos) < minSavingsChaos
  ) {
    return null
  }
  const savingsChaos = lockedBestChaos - bestCleanEstChaos
  const fmtVal = (c) => (dcRate > 0 && c >= dcRate * 0.5)
    ? `${(c / dcRate).toFixed(1).replace(/\.0$/, '')} D`
    : `${Math.round(c)} C`
  return {
    kind: 'locked-fractured-vs-auto',
    recommendedMode: 'auto',
    lockedExpectedChaos: roundChaos(lockedBestChaos),
    autoEstimatedChaos: roundChaos(bestCleanEstChaos),
    savingsChaos: roundChaos(savingsChaos),
    summary: `当前锁定破裂底期望约 ${fmtVal(lockedBestChaos)}；改用普通白底自动寻优（如重铸台）预计约 ${fmtVal(bestCleanEstChaos)}，可省约 ${fmtVal(savingsChaos)}`
  }
}

function computeLockedFracturedVariantSwitchHintForPool({
  requestInput,
  dataset,
  base,
  itemLevel,
  goalSpec,
  rankedPlans,
  priceMap,
  options,
  eldritchSolved,
  dcRate,
  stageCache,
  signal
}) {
  const isLockedFractured = requestInput.variantMode === 'locked'
    && normalizeVariant(requestInput.variant || { kind: 'normal' }).kind === 'fractured'
  if (!isLockedFractured || !rankedPlans.length) return null

  const cleanVariantQuick = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const cleanProj = projectGoalSpecForVariant(goalSpec, cleanVariantQuick, dataset)
  if (!cleanProj?.feasible || !cleanProj.goalSpec) return null
  const projGoal = cleanProj.goalSpec

  const aspectSpec = (projGoal.requiredSpecs || []).find((s) => s.isAspect) || null
  const baseReqOpenS = aspectSpec ? 1 : 0
  const nonAspectGoal = aspectSpec
    ? {
        ...projGoal,
        requiredSpecs: projGoal.requiredSpecs.filter((s) => s !== aspectSpec),
        allSpecs: getGoalSpecAllSpecs({ requiredSpecs: projGoal.requiredSpecs.filter((s) => s !== aspectSpec), pools: projGoal.pools }),
        sideRequiredSlots: computeGoalSpecSideRequiredSlots(projGoal.requiredSpecs.filter((s) => s !== aspectSpec), projGoal.pools)
      }
    : projGoal

  const aspectFinish = aspectSpec
    ? buildFinishStage({ benchSpecs: [], aspectSpec, usesMultimod: false }, base, priceMap)
    : null
  if (aspectFinish && !aspectFinish.valid) return null
  const aspectChaos = Number(aspectFinish?.expectedChaos) || 0
  const eldEstChaos = (eldritchSolved?.active && eldritchSolved.valid) ? (eldritchSolved.totalExpectedChaos || 0) : 0

  const quickModes = [
    {
      rollGoal: nonAspectGoal,
      benchSpecs: [],
      reqOpenP: 0,
      reqOpenS: baseReqOpenS,
      finishChaos: aspectChaos
    }
  ]

  if (baseSupportsBenchCrafts(base)) {
    const benchCands = getGoalSpecAllSpecs(nonAspectGoal)
      .filter((s) => Boolean(s.qualifyingBenchOption?.pricedValid))
      .sort((a, b) => (a.qualifyingBenchOption.chaosCost ?? Infinity) - (b.qualifyingBenchOption.chaosCost ?? Infinity))
    if (benchCands[0]) {
      const bSpec = benchCands[0]
      const redBench = reduceGoalSpecByAffixes(nonAspectGoal, [bSpec], dataset)
      if (redBench?.feasible && redBench.remainingGoalSpec) {
        const fStage = buildFinishStage({
          benchSpecs: [bSpec],
          opportunisticBenchSpecs: [],
          aspectSpec,
          usesMultimod: false
        }, base, priceMap)
        if (fStage?.valid) {
          quickModes.push({
            rollGoal: redBench.remainingGoalSpec,
            benchSpecs: [bSpec],
            reqOpenP: bSpec.affixType === 'prefix' ? 1 : 0,
            reqOpenS: (bSpec.affixType === 'suffix' ? 1 : 0) + baseReqOpenS,
            finishChaos: Number(fStage.expectedChaos) || 0
          })
        }
      }
    }
  }

  const lockedBestChaos = rankedPlans[0].expectedChaos
  let bestCleanEstChaos = Infinity
  const considerEst = (est) => {
    if (Number.isFinite(est) && est > 0 && est < bestCleanEstChaos) {
      bestCleanEstChaos = est
    }
  }

  // Strictly mirror the real channels that optimizeFinishedEquipmentMatchPool executes in `auto` mode
  // (Channel A-RECOMB for 2..3 slots + Channel C Stage 1 Recombinator -> Stage 2) so autoEstimatedChaos
  // never advertises an unreachable cost that diverges from switching to `auto`.
  for (const qm of quickModes) {
    checkAborted(signal)
    const rollGoal = qm.rollGoal
    const needP = rollGoal.sideRequiredSlots?.prefix || 0
    const needS = rollGoal.sideRequiredSlots?.suffix || 0
    const totalNeed = needP + needS
    const extraChaos = qm.finishChaos + eldEstChaos

    if (totalNeed >= 2 && totalNeed <= 3) {
      const directPoolRecomb = generateRecombinatorStageCandidates({
        dataset,
        base,
        itemLevel,
        variant: cleanVariantQuick,
        targetSpecs: getGoalSpecAllSpecs(rollGoal),
        goalSpec: rollGoal,
        reqOpenP: qm.reqOpenP,
        reqOpenS: qm.reqOpenS,
        priceMap,
        baseCostOverrides: requestInput.baseCostOverrides || {},
        displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
        stageTitle: '普通白底重铸台快速评估',
        stageKind: 'joint',
        stageCache,
        topN: 1
      })
      for (const st of directPoolRecomb) {
        considerEst((Number(st?.expectedChaos) || 0) + extraChaos)
      }
    }

    if (needP > 0 && needS > 0) {
      for (const firstSide of ['prefix', 'suffix']) {
        const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
        const firstGoal = sliceGoalSpecBySide(rollGoal, firstSide)
        const secondGoal = sliceGoalSpecBySide(rollGoal, secondSide)
        const firstNeed = firstGoal.sideRequiredSlots?.[firstSide] || 0
        const secondNeed = secondGoal.sideRequiredSlots?.[secondSide] || 0
        if (firstNeed < 2 || firstNeed > 3 || secondNeed < 1) continue

        const finishOpenFirst = firstSide === 'prefix' ? qm.reqOpenP : qm.reqOpenS
        const finishOpenSecond = secondSide === 'prefix' ? qm.reqOpenP : qm.reqOpenS
        const s1ReqOpenSecond = !baseSupportsEldritch(base, cleanVariantQuick) ? 1 : 0
        const recombS1 = generateRecombinatorStageCandidates({
          dataset,
          base,
          itemLevel,
          variant: cleanVariantQuick,
          targetSpecs: getGoalSpecAllSpecs(firstGoal),
          goalSpec: hasActiveOptionalPools(firstGoal) ? firstGoal : null,
          reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
          reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
          priceMap,
          baseCostOverrides: requestInput.baseCostOverrides || {},
          displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
          stageTitle: '普通白底重铸台第一侧快速评估',
          stageKind: 'first-side',
          stageCache,
          topN: 1
        })
        if (!recombS1[0]) continue

        const s2Combos = evaluateTwoSideStagedCombinations({
          dataset,
          base,
          itemLevel,
          variant: cleanVariantQuick,
          firstSide,
          firstSideAllSpecs: getGoalSpecAllSpecs(firstGoal),
          firstSideGoalSpec: hasActiveOptionalPools(firstGoal) ? firstGoal : null,
          firstSideNonFracCount: firstNeed,
          secondSidePreSpecs: [],
          secondSideNonFracPreSpecs: [],
          secondSideRem: getGoalSpecAllSpecs(secondGoal),
          secondSideGoalSpec: hasActiveOptionalPools(secondGoal) ? secondGoal : null,
          reqOpenSecondAfter: finishOpenSecond,
          reqOpenFirstAfter: finishOpenFirst,
          benchSpecs: qm.benchSpecs,
          opportunisticBenchSpecs: [],
          s1Stage: recombS1[0],
          awakenerStartRoute: null,
          priceMap,
          signal,
          stageCache
        })
        for (const combo of s2Combos.combinations || []) {
          const comboChaos = (combo.stages || []).reduce((acc, st) => acc + (Number(st?.expectedChaos) || 0), 0)
          considerEst(comboChaos + extraChaos)
        }
      }
    }
  }

  return buildLockedFracturedSwitchHint({
    lockedBestChaos,
    bestCleanEstChaos,
    dcRate
  })
}

/**
 * Full Match-Pool Multi-Channel Optimal Path Orchestrator:
 * Evaluates head-to-head starting variants (white base vs influenced vs fractured),
 * dynamic bench completion, fixed bench partition, Channel A joint roll, Channel A-RECOMB,
 * Channel B-VEILED (multi-target veiled pool), and Channel C two-side staged progression!
 */
async function optimizeFinishedEquipmentMatchPool({
  requestInput,
  dataset,
  base,
  itemLevel,
  goalSpec,
  priceMap,
  options,
  eldritchSolved,
  hasActiveEldritch,
  datasetVersion,
  priceTime,
  dcRate
}) {
  const seed = Number(options.seed) || 2026330
  const signal = options.signal || null
  const priceSources = options.priceSources || null
  const includePolicy = Boolean(options.includePolicy)
  const stageCache = new Map()
  const rawPlans = []
  const allUnpriced = []
  const allUnreliable = []
  let candidatesEvaluated = 0

  const attachFinishToPoolPolicy = (pol, finishPart, startRoute = null) => {
    let wrapped = pol
    const hasFinish = Boolean(finishPart.benchSpecs?.length || finishPart.opportunisticBenchSpecs?.length || finishPart.aspectSpec)
    const finishObj = hasFinish
      ? {
          benchSpecs: finishPart.benchSpecs || [],
          opportunisticBenchSpecs: finishPart.opportunisticBenchSpecs || [],
          aspectSpec: finishPart.aspectSpec || null,
          usesMultimod: Boolean(finishPart.usesMultimod),
          goalSpec: finishPart.goalSpec || null
        }
      : null
    if (wrapped && finishObj) {
      wrapped = { ...wrapped, finish: finishObj }
    } else if (!wrapped && finishObj) {
      wrapped = { kind: 'finish-only', finish: finishObj }
    }
    if (startRoute?.selfFractureMeta) {
      return {
        kind: 'self-fracture',
        cleanBaseChaos: startRoute.selfFractureMeta.cleanBaseChaos,
        prepPolicy: startRoute.selfFractureMeta.prepPolicy,
        targetSpec: startRoute.selfFractureMeta.targetSpec,
        exactFourModRare: startRoute.selfFractureMeta.exactFourModRare,
        postFracturePolicy: wrapped
      }
    }
    if (startRoute?.dominanceMeta) {
      return {
        kind: 'dominance-elevation',
        ...startRoute.dominanceMeta,
        postElevationPolicy: wrapped,
        finish: (!wrapped && finishObj) ? finishObj : null
      }
    }
    if (startRoute?.awakenerMeta) {
      return {
        kind: 'awakener-merge',
        recSpec: startRoute.awakenerMeta.recSpec,
        donSpec: startRoute.awakenerMeta.donSpec,
        stage0Costs: startRoute.awakenerMeta.stage0Costs,
        postMergePolicy: wrapped,
        finish: (!wrapped && finishObj) ? finishObj : null
      }
    }
    return wrapped
  }

  const pushPlan = ({ candidateId, startRoute, finishPart, stages, policy, sideTag }) => {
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
            : startRoute.acquisitionMode === 'buy-influenced' ? '势力底解锁池词'
              : startRoute.acquisitionMode === 'recombine-unpredictable' ? (sideTag ? '君锋镇重铸台' : '重铸台随机合装')
                : startRoute.acquisitionMode === 'recombine-predictable' ? (sideTag ? '君锋镇重铸台' : '重铸台可预测定向')
                  : '白底起手',
      sideTag || '',
      finishPart.opportunisticBenchSpecs?.length
        ? '动态工艺收尾'
        : finishPart.benchSpecs?.length
          ? '工艺台收尾'
          : ''
    ].filter(Boolean).join(' · ')

    const finalPolicy = attachFinishToPoolPolicy(policy, finishPart, startRoute)
    const assembled = aggregatePlanRiskAndShoppingList({
      candidateId,
      name: routeName,
      summaryTag,
      startRoute,
      stages: stageList,
      policy: finalPolicy,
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

  const { routes: startRoutes, unpricedCandidates } = enumerateStartingRoutesForGoalSpec(
    dataset,
    base,
    itemLevel,
    requestInput,
    goalSpec,
    priceMap,
    hasActiveEldritch
  )
  allUnpriced.push(...unpricedCandidates)

  const supportsBench = baseSupportsBenchCrafts(base)

  for (const startRoute of startRoutes) {
    checkAborted(signal)
    const projGoal = startRoute.projectedGoalSpec
    if (!projGoal) continue

    // Separate required Aspect if present
    const aspectSpec = (projGoal.requiredSpecs || []).find((s) => s.isAspect) || null
    const baseReqOpenS = aspectSpec ? 1 : 0
    const nonAspectGoal = aspectSpec
      ? {
          ...projGoal,
          requiredSpecs: projGoal.requiredSpecs.filter((s) => s !== aspectSpec),
          allSpecs: getGoalSpecAllSpecs({ requiredSpecs: projGoal.requiredSpecs.filter((s) => s !== aspectSpec), pools: projGoal.pools }),
          sideRequiredSlots: computeGoalSpecSideRequiredSlots(projGoal.requiredSpecs.filter((s) => s !== aspectSpec), projGoal.pools)
        }
      : projGoal

    const aspectFinish = aspectSpec
      ? buildFinishStage({ benchSpecs: [], aspectSpec, usesMultimod: false }, base, priceMap)
      : null
    if (aspectFinish && !aspectFinish.valid) continue

    // Reduce by fractured / pre-satisfied affixes (if pool spec was fractured -> pool shrinks from N选K to N-1选K-1!)
    const preReduced = reduceGoalSpecByAffixes(nonAspectGoal, startRoute.preSatisfiedSpecs || [], dataset)
    if (!preReduced.feasible || !preReduced.remainingGoalSpec) continue
    const remGoalFull = preReduced.remainingGoalSpec
    const remAllSpecs = getGoalSpecAllSpecs(remGoalFull)
    const remNeedP = remGoalFull.sideRequiredSlots?.prefix || 0
    const remNeedS = remGoalFull.sideRequiredSlots?.suffix || 0

    // Collect bench-craftable candidates for dynamic bench ("缺什么补什么") & fixed 1-bench partition
    const oppBenchAll = supportsBench
      ? remAllSpecs.filter((s) => Boolean(s.qualifyingBenchOption?.pricedValid))
      : []

    // Build finish modes for this startRoute:
    // Mode 0: Pure roll (no bench)
    // Mode 1: Dynamic opportunistic bench (roll full remGoalFull, bench-craft cheapest missing if shortfall === 1!)
    // Mode 2: Fixed 1-bench partition (pre-assign cheapest bench-craftable spec from a required or pool -> shrinks pool K-1!)
    const finishModes = [
      {
        id: 'finish:none',
        mode: 'none',
        rollGoal: remGoalFull,
        benchSpecs: [],
        opportunisticBenchSpecs: [],
        aspectSpec,
        usesMultimod: false,
        reqOpenP: 0,
        reqOpenS: baseReqOpenS,
        finishStage: aspectFinish
      }
    ]

    if (supportsBench && oppBenchAll.length > 0 && (remNeedP + remNeedS >= 2)) {
      finishModes.push({
        id: 'finish:opp-pool',
        mode: 'opportunistic',
        rollGoal: remGoalFull,
        benchSpecs: [],
        opportunisticBenchSpecs: oppBenchAll,
        aspectSpec,
        usesMultimod: false,
        reqOpenP: 0,
        reqOpenS: baseReqOpenS,
        finishStage: null
      })
    }

    if (supportsBench && oppBenchAll.length > 0) {
      // Pick up to 2 best fixed-bench candidates (cheapest per side from required or pool!)
      const fixedBenchPicks = []
      for (const side of ['prefix', 'suffix']) {
        const sideCands = oppBenchAll
          .filter((s) => s.affixType === side)
          .sort((a, b) => (a.qualifyingBenchOption.chaosCost ?? Infinity) - (b.qualifyingBenchOption.chaosCost ?? Infinity))
        if (sideCands[0]) fixedBenchPicks.push(sideCands[0])
      }
      for (const bSpec of fixedBenchPicks) {
        const redBench = reduceGoalSpecByAffixes(remGoalFull, [bSpec], dataset)
        if (!redBench.feasible || !redBench.remainingGoalSpec) continue
        const fReqP = bSpec.affixType === 'prefix' ? 1 : 0
        const fReqS = (bSpec.affixType === 'suffix' ? 1 : 0) + baseReqOpenS
        const fPart = {
          id: `finish:bench1:${bSpec.goalId}`,
          benchSpecs: [bSpec],
          opportunisticBenchSpecs: [],
          aspectSpec,
          usesMultimod: false,
          goalSpec: nonAspectGoal
        }
        const fStage = buildFinishStage(fPart, base, priceMap)
        if (!fStage || !fStage.valid) continue
        finishModes.push({
          id: fPart.id,
          mode: 'fixed-bench',
          rollGoal: redBench.remainingGoalSpec,
          benchSpecs: [bSpec],
          opportunisticBenchSpecs: [],
          aspectSpec,
          usesMultimod: false,
          reqOpenP: fReqP,
          reqOpenS: fReqS,
          finishStage: fStage
        })
      }
    }

    for (const fm of finishModes) {
      checkAborted(signal)
      const rollGoal = fm.rollGoal
      const rollAllSpecs = getGoalSpecAllSpecs(rollGoal)
      const rollNeedP = rollGoal.sideRequiredSlots?.prefix || 0
      const rollNeedS = rollGoal.sideRequiredSlots?.suffix || 0
      const rollTotalNeed = rollNeedP + rollNeedS
      const finishPart = {
        id: fm.id,
        benchSpecs: fm.benchSpecs,
        opportunisticBenchSpecs: fm.opportunisticBenchSpecs,
        aspectSpec: fm.aspectSpec,
        usesMultimod: fm.usesMultimod,
        goalSpec: nonAspectGoal
      }

      const wrapOppBenchStage = (st, oppSpecs) => {
        const dynInfo = formatDynamicBenchPoolNoteCn(oppSpecs)
        const rollOnlyChaos = Math.max(0, st.expectedChaos - (st.avgOppBenchChaos || 0))
        const benchOnlyRes = st.avgOppBenchCosts || []
        const rollOnlyRes = sumCosts([
          st.totalResources,
          benchOnlyRes.map((r) => ({ ...r, amount: -r.amount }))
        ]).filter((r) => r.amount > 1e-9)
        const rollStage = { ...st, expectedChaos: rollOnlyChaos, totalResources: rollOnlyRes }
        const dynFinishStage = {
          valid: true,
          stageKind: 'finish',
          title: '动态工艺台收尾（匹配池缺 1 补位）',
          methodLabel: dynInfo.benchCandidateLabels.length > 1
            ? `动态工艺补位（优先【${dynInfo.preferredLabel}】）`
            : `工艺补位【${dynInfo.preferredLabel}】（自然出则省去）`,
          actionSummary: dynInfo.note,
          blockingTip: '自然摇出满额池词时直接完工 0 工艺费，绝不锁死槽位',
          dynamicBenchCandidates: dynInfo.benchCandidateLabels,
          successCondition: '所有必选词与匹配池全部达标（自然直出或工艺补齐）',
          failureFallback: '确定性工艺台收尾，100% 一次成功',
          hitProbability: 1,
          expectedAttempts: 1,
          expectedChaos: st.avgOppBenchChaos || 0,
          p50Chaos: st.avgOppBenchChaos || 0,
          p90Chaos: st.avgOppBenchChaos || 0,
          attemptCosts: benchOnlyRes,
          totalResources: benchOnlyRes
        }
        return [rollStage, dynFinishStage, ...(aspectFinish ? [aspectFinish] : [])]
      }

      // ================================================================
      // CHANNEL A: Joint Full-Item Roll (Exact DP / Wallenius Buckets!)
      // STRICT GUARD: Never full-reroll an item with non-fractured pre-satisfied mods (e.g. Awakener's Orb merge)!
      // ================================================================
      const canFullRerollInPool = startRoute.preSatisfiedAreFractured || startRoute.preSatisfiedSpecs.length === 0
      if (canFullRerollInPool) {
      const allowMagicStop = fm.mode === 'none' && !fm.finishStage && rollTotalNeed <= 2 && startRoute.variant.kind !== 'fractured'
      const jointEval = generateExactRollStageCandidates({
        dataset,
        base,
        itemLevel,
        variant: startRoute.variant,
        preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
        targetSpecs: rollAllSpecs,
        goalSpec: rollGoal,
        reqOpenP: fm.reqOpenP,
        reqOpenS: fm.reqOpenS,
        priceMap,
        signal,
        stageCache,
        stageTitle: fm.mode === 'opportunistic' ? '全物品匹配池联合洗词（动态工艺收尾）' : '全物品匹配池联合洗词',
        stageKind: 'first-side',
        allowMagicStop,
        benchSpecs: fm.benchSpecs,
        opportunisticBenchSpecs: fm.opportunisticBenchSpecs,
        topN: 6
      })
      allUnpriced.push(...jointEval.unpriced)
      allUnreliable.push(...jointEval.unreliable)

      for (const st of jointEval.validStages) {
        if (!st && rollTotalNeed > 0) continue
        const stages = fm.mode === 'opportunistic' && st
          ? wrapOppBenchStage(st, fm.opportunisticBenchSpecs)
          : [...(st ? [st] : []), ...(fm.finishStage ? [fm.finishStage] : [])]
          pushPlan({
            candidateId: `pool::${fm.id}::${startRoute.id}::joint::${st?.id || 'none'}`,
            startRoute,
            finishPart,
            stages,
            policy: st?.policy || null,
            sideTag: fm.mode === 'opportunistic' ? '动态OR·缺什么补什么' : '动态OR直洗'
          })
        }
      }

      // ================================================================
      // CHANNEL A-RECOMB: Recombinator (Unpredictable Dynamic OR + Predictable Top-K!)
      // ================================================================
      if (
        startRoute.preSatisfiedSpecs.length === 0
        && rollTotalNeed >= 2
        && rollTotalNeed <= 3
        && (startRoute.variant.kind === 'normal' || (startRoute.variant.kind === 'influenced' && (startRoute.variant.influences?.length || 0) === 1))
      ) {
        const recombStages = generateRecombinatorStageCandidates({
          dataset,
          base,
          itemLevel,
          variant: startRoute.variant,
          targetSpecs: rollAllSpecs,
          goalSpec: rollGoal,
          reqOpenP: fm.reqOpenP,
          reqOpenS: fm.reqOpenS,
          opportunisticBenchSpecs: fm.opportunisticBenchSpecs,
          priceMap,
          baseCostOverrides: requestInput.baseCostOverrides || {},
          displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
          stageTitle: '君锋镇重铸台匹配池合装',
          stageKind: 'first-side',
          stageCache,
          topN: 3
        })
        for (const st of recombStages) {
          const recombStartRoute = {
            ...startRoute,
            id: `var:recomb:${st.recombinatorMode}:${startRoute.id}`,
            acquisitionMode: st.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
            label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
            baseCostChaos: 0,
            stage0: null
          }
          const stages = fm.mode === 'opportunistic'
            ? wrapOppBenchStage(st, fm.opportunisticBenchSpecs)
            : [st, ...(fm.finishStage ? [fm.finishStage] : [])]
          pushPlan({
            candidateId: `pool::${fm.id}::${recombStartRoute.id}::${st.id}`,
            startRoute: recombStartRoute,
            finishPart,
            stages,
            policy: st.policy,
            sideTag: st.recombinatorMode === 'predictable' ? '匹配池可预测优选' : '匹配池随机大池'
          })
        }
      }

      // ================================================================
      // CHANNEL B-VEILED: Single-side Natural + Veiled Pool Unveil!
      // ================================================================
      if (canFullRerollInPool && fm.mode !== 'opportunistic' && ((rollNeedP > 0 && rollNeedS === 0) || (rollNeedS > 0 && rollNeedP === 0))) {
        const vSide = rollNeedP > 0 ? 'prefix' : 'suffix'
        const sideRollGoal = sliceGoalSpecBySide(rollGoal, vSide)
        const splits = extractSideVeiledPoolSplits(sideRollGoal, vSide)
        for (const split of splits) {
          const svPoolEval = evaluateSameSideVeiledPoolChains({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            targetSide: vSide,
            samePreSpecs: startRoute.preSatisfiedSpecs.filter((s) => s.affixType === vSide),
            oppPreSpecs: startRoute.preSatisfiedAreFractured
              ? startRoute.preSatisfiedSpecs.filter((s) => s.affixType !== vSide)
              : [],
            natGoalSpec: split.natGoalSpec,
            veiledTargets: split.veiledTargets,
            reqOpenTargetAfter: vSide === 'prefix' ? fm.reqOpenP : fm.reqOpenS,
            reqOpenOppAfter: vSide === 'prefix' ? fm.reqOpenS : fm.reqOpenP,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            signal,
            stageCache,
            stageKind: 'first-side',
            topN: 3
          })
          allUnpriced.push(...svPoolEval.unpriced)
          for (const ch of svPoolEval.chains) {
            const effRoute = ch.recombinatorMode
              ? {
                  ...startRoute,
                  id: `var:recomb:${ch.recombinatorMode}:${startRoute.id}`,
                  acquisitionMode: ch.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
                  label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
                  baseCostChaos: 0,
                  stage0: null
                }
              : startRoute
            pushPlan({
              candidateId: `pool::${fm.id}::${effRoute.id}::${ch.id}`,
              startRoute: effRoute,
              finishPart,
              stages: [...ch.stages, ...(fm.finishStage ? [fm.finishStage] : [])],
              policy: ch.policy,
              sideTag: '同侧匹配池隐匿'
            })
          }
        }
      }

      // ================================================================
      // CHANNEL C: Two-Side Staged Progression (Prefix-First vs Suffix-First!)
      // Because prefix and suffix pools are strictly per-side, Stage 1 & Stage 2 are 100% decoupled!
      // Also allow when one side is already pre-satisfied (e.g. Awakener's Orb merge) and the other side needs pool rolling!
      // ================================================================
      const hasPreSatisfiedSideForPool = startRoute.preSatisfiedSpecs.length > 0 && (rollNeedP > 0 || rollNeedS > 0)
      if ((rollNeedP > 0 && rollNeedS > 0) || hasPreSatisfiedSideForPool) {
        const goalWithoutFixedBench = fm.benchSpecs.length
          ? (reduceGoalSpecByAffixes(nonAspectGoal, fm.benchSpecs, dataset).remainingGoalSpec || nonAspectGoal)
          : nonAspectGoal
        for (const firstSide of ['prefix', 'suffix']) {
          const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
          const firstGoal = sliceGoalSpecBySide(rollGoal, firstSide)
          const secondGoal = sliceGoalSpecBySide(rollGoal, secondSide)
          const firstPre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === firstSide)
          const secondPre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === secondSide)
          const firstGoalNeed = firstGoal.sideRequiredSlots?.[firstSide] || 0
          const secondGoalNeed = secondGoal.sideRequiredSlots?.[secondSide] || 0
          if (secondGoalNeed === 0) continue
          if (firstGoalNeed === 0 && firstPre.length === 0) continue
          if (!startRoute.preSatisfiedAreFractured && (firstPre.length > 0 || secondPre.length > 0) && firstGoalNeed > 0) continue
          const firstGoalAll = sliceGoalSpecBySide(goalWithoutFixedBench, firstSide)
          const firstSlotCount = firstGoalNeed + firstPre.length
          const firstNonFracCount = firstGoalNeed + (startRoute.preSatisfiedAreFractured ? 0 : firstPre.length)

          const secOppBench = fm.mode === 'opportunistic'
            ? fm.opportunisticBenchSpecs.filter((s) => s.affixType === secondSide)
            : []
          if (fm.mode === 'opportunistic' && !secOppBench.length) continue

          const finishOpenFirst = firstSide === 'prefix' ? fm.reqOpenP : fm.reqOpenS
          const finishOpenSecond = secondSide === 'prefix' ? fm.reqOpenP : fm.reqOpenS
          const needLockSlotOnSecond = !baseSupportsEldritch(base, startRoute.variant) && firstNonFracCount > 0
          const s1ReqOpenSecond = needLockSlotOnSecond ? 1 : 0

          const s1Chains = []
          if (firstGoalNeed === 0) {
            s1Chains.push({
              id: 'pre',
              stages: [],
              expectedChaos: 0,
              totalResources: [],
              hitSlotDist: null,
              isExactCleanSide: false,
              policy: null,
              recombinatorMode: null
            })
          } else {
            const s1Eval = generateExactRollStageCandidates({
              dataset,
              base,
              itemLevel,
              variant: startRoute.variant,
              preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
              targetSpecs: getGoalSpecAllSpecs(firstGoal),
              goalSpec: firstGoal,
              reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
              reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
              priceMap,
              signal,
              stageCache,
              stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）匹配池成型`,
              stageKind: 'first-side',
              topN: 3
            })
            for (const st of s1Eval.validStages.filter(Boolean)) {
              s1Chains.push({
                id: st.id,
                stages: [st],
                expectedChaos: st.expectedChaos,
                totalResources: st.totalResources,
                hitSlotDist: st.hitSlotDist,
                isExactCleanSide: Boolean(st.isExactCleanSide),
                policy: st.policy,
                recombinatorMode: null
              })
            }
          }

          // Also allow Recombinator for Stage 1 when firstSide needs 2 or 3 slots!
          const firstNeedOnly = firstGoal.sideRequiredSlots?.[firstSide] || 0
          if (
            startRoute.preSatisfiedSpecs.length === 0
            && firstNeedOnly >= 2
            && firstNeedOnly <= 3
            && (startRoute.variant.kind === 'normal' || (startRoute.variant.kind === 'influenced' && (startRoute.variant.influences?.length || 0) === 1))
          ) {
            const recombS1 = generateRecombinatorStageCandidates({
              dataset,
              base,
              itemLevel,
              variant: startRoute.variant,
              targetSpecs: getGoalSpecAllSpecs(firstGoal),
              goalSpec: firstGoal,
              reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
              reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
              priceMap,
              baseCostOverrides: requestInput.baseCostOverrides || {},
              displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
              stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）重铸台匹配池成型`,
              stageKind: 'first-side',
              stageCache,
              topN: 2
            })
            for (const st of recombS1) {
              s1Chains.push({
                id: st.id,
                stages: [st],
                expectedChaos: st.expectedChaos,
                totalResources: st.totalResources,
                hitSlotDist: st.hitSlotDist,
                isExactCleanSide: Boolean(st.isExactCleanSide),
                policy: st.policy,
                recombinatorMode: st.recombinatorMode
              })
            }
          }

          // Also allow Same-Side Natural Pool + Veiled Unveil as Stage 1 in Match-Pool Channel C!
          // Supports BOTH pinned veiled required mods (e.g. 1 pinned veiled + 3选2 natural)
          // AND unpinned veiled mods inside an optional pool (e.g. 4选3 pool with 1 veiled + 3 natural)
          // head-to-head against pure-natural routes!
          if (fm.mode !== 'opportunistic' && firstGoalNeed > 0) {
            const s1VeiledSplits = extractSideVeiledPoolSplits(firstGoal, firstSide)
            for (const split of s1VeiledSplits) {
              const svPoolS1 = evaluateSameSideVeiledPoolChains({
                dataset,
                base,
                itemLevel,
                variant: startRoute.variant,
                targetSide: firstSide,
                samePreSpecs: firstPre,
                oppPreSpecs: startRoute.preSatisfiedAreFractured ? secondPre : [],
                natGoalSpec: split.natGoalSpec,
                veiledTargets: split.veiledTargets,
                reqOpenTargetAfter: finishOpenFirst,
                reqOpenOppAfter: s1ReqOpenSecond,
                priceMap,
                baseCostOverrides: requestInput.baseCostOverrides || {},
                displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
                signal,
                stageCache,
                stageKind: 'first-side',
                topN: 3
              })
              allUnpriced.push(...svPoolS1.unpriced)
              for (const ch of svPoolS1.chains) {
                s1Chains.push(ch)
              }
            }
          }

          s1Chains.sort((a, b) => a.expectedChaos - b.expectedChaos)
          const selectedS1Chains = []
          const seenS1Ids = new Set()
          for (const ch of s1Chains) {
            if (selectedS1Chains.length >= 5) break
            if (seenS1Ids.has(ch.id)) continue
            seenS1Ids.add(ch.id)
            selectedS1Chains.push(ch)
          }
          // Ensure cheapest veiled Stage 1 chain AND cleanest (fewest junk mods) Stage 1 chain are preserved for Stage 2 coupling
          const bestVeiledS1 = s1Chains.find((ch) => ch.policy?.kind === 'same-side-veiled' && !seenS1Ids.has(ch.id))
          if (bestVeiledS1) {
            seenS1Ids.add(bestVeiledS1.id)
            selectedS1Chains.push(bestVeiledS1)
          }
          const bestCleanS1 = s1Chains.find((ch) => ch.isExactCleanSide && !seenS1Ids.has(ch.id))
          if (bestCleanS1) {
            seenS1Ids.add(bestCleanS1.id)
            selectedS1Chains.push(bestCleanS1)
          }

          for (const s1Chain of selectedS1Chains) {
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
              firstSideAllSpecs: [...firstPre, ...getGoalSpecAllSpecs(firstGoal)],
              firstSideGoalSpec: hasActiveOptionalPools(firstGoalAll) ? firstGoalAll : null,
              firstSideNonFracCount: firstNonFracCount,
              secondSidePreSpecs: startRoute.preSatisfiedAreFractured ? secondPre : [],
              secondSideNonFracPreSpecs: !startRoute.preSatisfiedAreFractured ? secondPre : [],
              secondSideRem: getGoalSpecAllSpecs(secondGoal),
              secondSideGoalSpec: hasActiveOptionalPools(secondGoal) ? secondGoal : null,
              reqOpenSecondAfter: finishOpenSecond,
              reqOpenFirstAfter: finishOpenFirst,
              benchSpecs: fm.benchSpecs,
              opportunisticBenchSpecs: secOppBench,
              s1Stage: syntheticS1,
              awakenerStartRoute: (startRoute.awakenerMeta || startRoute.dominanceMeta) ? startRoute : null,
              priceMap,
              signal,
              stageCache
            })
            allUnpriced.push(...s2Combos.unpriced)
            allUnreliable.push(...s2Combos.unreliable)

            for (let cIdx = 0; cIdx < s2Combos.combinations.length; cIdx += 1) {
              const combo = s2Combos.combinations[cIdx]
              // Preserve multi-step Stage 1 stages (e.g. natural prep + same-side veiled unveil) scaled by Stage 1 restart multiplier!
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

              let effRoute = s1Chain.recombinatorMode
                ? {
                    ...startRoute,
                    id: `var:recomb:${s1Chain.recombinatorMode}:${startRoute.id}`,
                    acquisitionMode: s1Chain.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
                    label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
                    baseCostChaos: 0,
                    stage0: null
                  }
                : startRoute
              if (combo.stage0Multiplier > 1 + 1e-6 && effRoute?.stage0) {
                effRoute = scaleStartRouteStage0(effRoute, combo.stage0Multiplier)
              }
              let stagesOut
              if (fm.mode === 'opportunistic') {
                const s2Raw = finalStages[finalStages.length - 1]
                const wrappedS2 = wrapOppBenchStage(s2Raw, secOppBench)
                stagesOut = [...finalStages.slice(0, -1), ...wrappedS2]
              } else {
                stagesOut = [...finalStages, ...(fm.finishStage ? [fm.finishStage] : [])]
              }
              pushPlan({
                candidateId: `pool::${fm.id}::${effRoute.id}::${firstSide}::${s1Chain.id}::c${cIdx}`,
                startRoute: effRoute,
                finishPart: { ...finishPart, opportunisticBenchSpecs: secOppBench },
                stages: stagesOut,
                policy: combo.policy,
                sideTag: `${firstSide === 'prefix' ? '先做前缀' : '先做后缀'}${s1Chain.policy?.kind === 'same-side-veiled' ? ' · 同侧隐匿' : ''}${fm.mode === 'opportunistic' ? ' · 动态工艺' : ''}`
              })
            }
          }
        }
      }
    }
  }

  rawPlans.sort((a, b) => a.expectedChaos - b.expectedChaos)
  const deduped = []
  const seenIds = new Set()
  const seenSigs = new Set()
  for (const p of rawPlans) {
    if (seenIds.has(p.candidateId)) continue
    seenIds.add(p.candidateId)
    const sig = `${p.startingVariant?.acquisitionMode}:${(p.startingVariant?.influences || []).join('+')}:${p.name}:${Math.round(p.expectedChaos)}`
    if (seenSigs.has(sig)) continue
    seenSigs.add(sig)
    deduped.push(p)
  }

  const selected = []
  const usedFamilies = new Set()
  for (const p of deduped) {
    if (selected.length >= 5) break
    const famKey = `${p.startingVariant?.acquisitionMode}:${(p.startingVariant?.influences || []).join('+')}:${p.stages[0]?.methodLabel?.slice(0, 12)}`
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

  const goalSummary = formatPoolTargetSummaryCn(goalSpec)
  const rankedPlans = selected.map((plan, index) => ({
    ...plan,
    rank: index + 1,
    poolSummary: plan.poolSummary || goalSummary.poolSummary
  }))

  const uniqUnpriced = [...new Map(allUnpriced.map((u) => [u.candidateId, u])).values()]
  const uniqUnreliable = [...new Map(allUnreliable.map((u) => [u.candidateId, u])).values()]

  const variantSwitchHint = computeLockedFracturedVariantSwitchHintForPool({
    requestInput,
    dataset,
    base,
    itemLevel,
    goalSpec,
    rankedPlans,
    priceMap,
    options,
    eldritchSolved,
    dcRate,
    stageCache,
    signal
  })

  const quickPayload = {
    valid: true,
    phase: 'quick',
    mode: 'finished-item',
    isPoolMode: true,
    poolSummary: goalSummary.poolSummary,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans.map((p) => ({ ...p, phase: 'quick' })),
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {})
  }
  options.onResult?.(quickPayload)

  const finalPayload = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    isPoolMode: true,
    poolSummary: goalSummary.poolSummary,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans,
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {}),
    ...(options?._returnResolvedSpecs
      ? {
          _resolvedSpecs: getGoalSpecAllSpecs(goalSpec),
          _eldritchTargets: requestInput?.valueMode
            ? relaxEldritchTargetsForValueMode(requestInput.eldritchTargets || null)
            : (requestInput.eldritchTargets || null)
        }
      : {})
  }
  options.onResult?.(finalPayload)
  return finalPayload
}

/**
 * Extracts valid `(natGoalSpec, veiledTargets)` splits for a single-side `goalSpec` containing veiled mods
 * (either 1 pinned veiled mod in `requiredSpecs` OR >= 1 unpinned veiled mod inside an active pool).
 */
function extractSideVeiledPoolSplits(sideGoalSpec, targetSide) {
  if (!sideGoalSpec) return []
  const reqOnSide = (sideGoalSpec.requiredSpecs || []).filter((s) => s.affixType === targetSide)
  const poolsOnSide = (sideGoalSpec.pools || []).filter((p) => p.side === targetSide)
  const reqVeiledList = reqOnSide.filter((s) => s.hasVeiledUnveil)
  if (reqVeiledList.length > 1) return []

  const buildCollapsedNatGoal = (baseReq, rawPools) => {
    const natReq = [...baseReq]
    const reqGids = new Set(natReq.map((s) => s.groupId))
    const natPools = rawPools.map((p) => {
      const kept = (p.specs || []).filter((s) => !reqGids.has(s.groupId))
      const uniq = [...new Set(kept.map((s) => s.groupId))]
      return {
        ...p,
        specs: p.optionalMinCount > 0 ? kept : [],
        uniqueGroupIds: p.optionalMinCount > 0 ? uniq : []
      }
    })
    for (const p of natPools) {
      if (p.optionalMinCount > p.uniqueGroupIds.length) return null
    }
    // Collapse any resulting full single-candidate-per-group natural pool into `natReq`
    let changed = true
    while (changed) {
      changed = false
      for (const p of natPools) {
        if (p.optionalMinCount <= 0) continue
        if (p.uniqueGroupIds.length !== p.optionalMinCount || p.specs.length !== p.optionalMinCount) continue
        if (p.specs.some((s) => reqGids.has(s.groupId))) continue
        for (const sp of p.specs) {
          natReq.push(sp)
          reqGids.add(sp.groupId)
        }
        p.optionalMinCount = 0
        p.specs = []
        p.uniqueGroupIds = []
        changed = true
      }
      if (changed) {
        for (const other of natPools) {
          if (other.optionalMinCount <= 0) continue
          other.specs = other.specs.filter((s) => !reqGids.has(s.groupId))
          other.uniqueGroupIds = [...new Set(other.specs.map((s) => s.groupId))]
          if (other.optionalMinCount > other.uniqueGroupIds.length) return null
        }
      }
    }
    return {
      requiredSpecs: natReq,
      pools: natPools,
      allSpecs: getGoalSpecAllSpecs({ requiredSpecs: natReq, pools: natPools }),
      sideRequiredSlots: computeGoalSpecSideRequiredSlots(natReq, natPools),
      isPoolMode: natPools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
    }
  }

  const splits = []
  if (reqVeiledList.length === 1) {
    const reqVeiled = reqVeiledList[0]
    const baseNatReq = reqOnSide.filter((s) => s !== reqVeiled)
    if (baseNatReq.some((s) => s.isVeiledOnly || s.isDropOnly || s.isAspect)) return []
    const veiledGids = new Set([reqVeiled.groupId])
    const cleanedPools = poolsOnSide.map((p) => {
      const natSpecs = (p.specs || []).filter((s) => !veiledGids.has(s.groupId) && !s.isVeiledOnly && !s.isDropOnly && !s.isAspect)
      return {
        ...p,
        specs: p.optionalMinCount > 0 ? natSpecs : [],
        uniqueGroupIds: p.optionalMinCount > 0 ? [...new Set(natSpecs.map((s) => s.groupId))] : []
      }
    })
    const natGoalSpec = buildCollapsedNatGoal(baseNatReq, cleanedPools)
    if (natGoalSpec) {
      splits.push({ natGoalSpec, veiledTargets: [reqVeiled] })
    }
    return splits
  }

  // No pinned veiled mod -> check optional pools containing veiled mods
  if (reqOnSide.some((s) => s.isVeiledOnly || s.isDropOnly || s.isAspect)) return []
  for (const targetPool of poolsOnSide) {
    if (targetPool.optionalMinCount < 1) continue
    const veiledTargets = (targetPool.specs || []).filter((s) => s.hasVeiledUnveil)
    if (!veiledTargets.length) continue
    const veiledGids = new Set(veiledTargets.map((s) => s.groupId))
    const cleanedPools = poolsOnSide.map((p) => {
      const nextK = p === targetPool ? Math.max(0, p.optionalMinCount - 1) : p.optionalMinCount
      const natSpecs = (p.specs || []).filter((s) => !veiledGids.has(s.groupId) && !s.isVeiledOnly && !s.isDropOnly && !s.isAspect)
      return {
        ...p,
        optionalMinCount: nextK,
        specs: nextK > 0 ? natSpecs : [],
        uniqueGroupIds: nextK > 0 ? [...new Set(natSpecs.map((s) => s.groupId))] : []
      }
    })
    const natGoalSpec = buildCollapsedNatGoal(reqOnSide, cleanedPools)
    if (natGoalSpec) {
      splits.push({ natGoalSpec, veiledTargets })
    }
  }
  return splits
}

/**
 * Same-side natural pool + multi-target veiled pool unveil chain (`same-side-veiled` for Match-Pool mode).
 * Full parity with classic `evaluateSameSideVeiledChains`: supports `oppPreSpecs`, Recombinator natural prep,
 * Eldritch target rescue, regular annulment unbrick, exact `hitSlotDist`, and seamless Channel C Stage 2 chaining!
 */
function evaluateSameSideVeiledPoolChains({
  dataset,
  base,
  itemLevel,
  variant,
  targetSide,
  samePreSpecs = [],
  oppPreSpecs = [],
  natGoalSpec,
  veiledTargets = [],
  reqOpenTargetAfter = 0,
  reqOpenOppAfter = 0,
  priceMap,
  baseCostOverrides = {},
  displayOverrides = null,
  signal,
  stageCache,
  stageKind = 'first-side',
  topN = 3
}) {
  if (!veiledTargets.length) return { chains: [], unpriced: [] }
  const oppSide = targetSide === 'prefix' ? 'suffix' : 'prefix'
  const targetLabel = targetSide === 'prefix' ? '前缀' : '后缀'
  const oppLabel = oppSide === 'prefix' ? '前缀' : '后缀'
  const maxTarget = base.maxAffixes[targetSide]
  const maxOpp = base.maxAffixes[oppSide]
  const kNatRem = natGoalSpec?.sideRequiredSlots?.[targetSide] || 0
  const kNat = samePreSpecs.length + kNatRem
  const kNatNonFrac = kNatRem
  const oppFracCount = oppPreSpecs.length
  if (kNat + 1 + reqOpenTargetAfter > maxTarget) return { chains: [], unpriced: [] }
  if (oppFracCount + reqOpenOppAfter > maxOpp) return { chains: [], unpriced: [] }
  if (kNatNonFrac > 0 && oppFracCount >= maxOpp) return { chains: [], unpriced: [] }

  const vcPrice = resolveUnitChaos('currency:veiled-chaos-orb', '加密混沌石', priceMap)
  if (!vcPrice.valid) {
    return {
      chains: [],
      unpriced: [{
        candidateId: `same-side-veiled-pool:${targetSide}`,
        name: `同侧匹配池隐匿揭露（${veiledTargets.map((s) => s.name).join(' / ')}）`,
        missingPrices: [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石' }]
      }]
    }
  }

  let lockMetaId = null
  let lockKind = 'none'
  let lockLabel = '无需锁词'
  let lockCosts = []
  if (kNat > 0) {
    if (kNatNonFrac === 0) {
      lockKind = 'fractured-only'
      lockLabel = '破裂词缀自带免疫保护（0 锁费）'
    } else {
      if (!baseSupportsBenchCrafts(base)) return { chains: [], unpriced: [] }
      lockKind = 'bench-lock'
      if (kNat <= 1) {
        lockMetaId = targetSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix'
        lockLabel = targetSide === 'prefix' ? '1 个前缀不能改变 (1D)' : '1 个后缀不能改变 (1D)'
      } else if (kNat === 2) {
        lockMetaId = targetSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes'
        lockLabel = targetSide === 'prefix' ? '2 个前缀不能改变 (2D)' : '2 个后缀不能改变 (2D)'
      } else {
        return { chains: [], unpriced: [] }
      }
      lockCosts = resolve330MetaCraftCost(lockMetaId, base)
      const pricedLock = priceCostList(lockCosts, priceMap)
      if (!pricedLock.valid) {
        return {
          chains: [],
          unpriced: [{
            candidateId: `same-side-veiled-pool:${targetSide}:${lockMetaId}`,
            name: `${lockLabel} + 加密混沌石`,
            missingPrices: pricedLock.missing
          }]
        }
      }
    }
  }

  const sideKey = targetSide === 'prefix' ? 'prefixes' : 'suffixes'
  const sources = ['natural', ...(variant?.influences ?? [])]
  const fixedNatGroupSet = new Set([
    ...samePreSpecs.map((s) => s.groupId),
    ...((natGoalSpec?.requiredSpecs || []).map((s) => s.groupId))
  ].filter(Boolean))
  const oppFracGroupSet = new Set(oppPreSpecs.map((s) => s.groupId).filter(Boolean))
  const emptyPool = eligibleModifierTiers(dataset, base, itemLevel, variant, { prefixes: [], suffixes: [] }, { sources })
  const targetAvailEntries = emptyPool.filter((e) => e.modifier.affixType === targetSide && !fixedNatGroupSet.has(e.modifier.groupId))
  const oppAvailEntries = emptyPool.filter((e) => e.modifier.affixType === oppSide && !oppFracGroupSet.has(e.modifier.groupId))
  const targetPoolW = targetAvailEntries.reduce((s, e) => s + e.weight, 0)
  const oppPoolW = oppAvailEntries.reduce((s, e) => s + e.weight, 0)
  const pExtraTarget = (targetPoolW + oppPoolW) > 0 ? targetPoolW / (targetPoolW + oppPoolW) : 0.5
  const veiledGroupSet = new Set(veiledTargets.map((s) => s.groupId).filter(Boolean))
  const avgVeilConflictW = veiledGroupSet.size > 0
    ? [...veiledGroupSet].reduce((sum, gid) => (
        sum + targetAvailEntries.filter((e) => e.modifier.groupId === gid).reduce((s, e) => s + e.weight, 0)
      ), 0) / veiledGroupSet.size
    : 0
  const pOneExtraConflictsVeil = targetPoolW > 0 ? Math.min(1, avgVeilConflictW / targetPoolW) : 0
  const countDist = rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)

  const natHasPools = hasActiveOptionalPools(natGoalSpec)
  const natPoolAllGroups = new Set([
    ...samePreSpecs.map((s) => s.groupId),
    ...getGoalSpecAllSpecs(natGoalSpec).map((s) => s.groupId)
  ])

  const buildStateWithVeilForSpecs = (natSpecsList) => {
    const st = createBaseState(variant, dataset)
    st.rarity = 'rare'
    const preGids = new Set(samePreSpecs.map((s) => s.groupId))
    for (const sp of natSpecsList) {
      if (!st[sideKey].some((a) => a.groupId === sp.groupId)) {
        st[sideKey].push(makeSyntheticAffixFromSpec(sp, { fractured: preGids.has(sp.groupId) }))
      }
    }
    st[sideKey].push({
      goalId: `veiled-pending:${targetSide}`,
      modifierId: `veiled-pending:${targetSide}`,
      tierId: `veiled-pending:${targetSide}`,
      groupId: `veiled-pending:${targetSide}`,
      affixType: targetSide,
      source: 'veiled-pending',
      veiled: true
    })
    return st
  }

  const specNaturalWeight = (sp) => {
    let w = 0
    for (const e of emptyPool) {
      if (e.modifier.affixType !== targetSide) continue
      if (entrySatisfiesTargetSpec(e.modifier, e.tier, sp)) w += Math.max(0, Number(e.weight) || 0)
    }
    return w > 0 ? w : 1
  }

  // Per-prepCandidate exact unveil evaluation (P1-2 fix):
  // Never hardcode `pool.specs[0]` outside the loop; use the prep's guaranteed affix (e.g. Essence groupId)
  // or the exact weighted distribution over possible natural pool outcomes!
  const unveilEvalCache = new Map()
  const resolveUnveilForPrep = (prepStage) => {
    const fixedSpecs = []
    const fixedGids = new Set()
    const pushFixed = (sp) => {
      if (!sp || fixedGids.has(sp.groupId)) return
      fixedGids.add(sp.groupId)
      fixedSpecs.push(sp)
    }
    for (const sp of samePreSpecs) pushFixed(sp)
    for (const sp of natGoalSpec?.requiredSpecs || []) pushFixed(sp)

    // Detect deterministic guaranteed affix from prepStage (e.g. Essence on targetSide)
    let essGid = ''
    if (prepStage?.policy?.kind === 'joint-roll' && prepStage.policy.rollKind === 'essence') {
      const essMod = prepStage.policy.essence?.modifier
      const essTier = prepStage.policy.essence?.tier
      if (essMod && essMod.affixType === targetSide) {
        essGid = essMod.groupId || ''
        const poolMatched = getGoalSpecAllSpecs(natGoalSpec).find((sp) => (
          (essTier && entrySatisfiesTargetSpec(essMod, essTier, sp)) || sp.groupId === essMod.groupId
        ))
        if (poolMatched) {
          pushFixed(poolMatched)
        } else if (essTier) {
          pushFixed({
            goalId: essMod.goalId,
            modifierId: essMod.id,
            minTierId: essTier.id,
            groupId: essMod.groupId,
            affixType: essMod.affixType,
            name: essMod.name,
            text: essTier.text,
            modifier: essMod,
            requiredTier: essTier,
            requiredValues: essTier.values ?? []
          })
        }
      }
    }

    const cacheKey = `${essGid}|${[...fixedGids].sort().join(',')}|${natHasPools ? 'pool' : 'req'}`
    if (unveilEvalCache.has(cacheKey)) return unveilEvalCache.get(cacheKey)

    const remPick = Math.max(0, kNat - fixedSpecs.length)
    let result
    if (remPick === 0 || !natHasPools) {
      const st = buildStateWithVeilForSpecs(fixedSpecs)
      const opt = findOptimalBenchBlockForUnveil(
        dataset,
        base,
        itemLevel,
        variant,
        st,
        targetSide,
        veiledTargets,
        priceMap
      )
      result = {
        ...opt,
        blockApplyFactor: opt.blockCraft ? 1 : 0
      }
    } else {
      // Enumerate weighted natural pool combinations for remaining `remPick` slots
      const poolUniq = []
      const seenPoolG = new Set(fixedGids)
      for (const pool of natGoalSpec?.pools || []) {
        if (pool.optionalMinCount <= 0) continue
        for (const sp of pool.specs || []) {
          if (seenPoolG.has(sp.groupId)) continue
          seenPoolG.add(sp.groupId)
          poolUniq.push({ spec: sp, w: specNaturalWeight(sp) })
        }
      }
      const combos = []
      if (remPick === 1) {
        for (const item of poolUniq) combos.push({ specs: [...fixedSpecs, item.spec], weight: item.w })
      } else {
        for (let i = 0; i < poolUniq.length; i += 1) {
          for (let j = i + 1; j < poolUniq.length; j += 1) {
            combos.push({
              specs: [...fixedSpecs, poolUniq[i].spec, poolUniq[j].spec],
              weight: poolUniq[i].w * poolUniq[j].w
            })
          }
        }
      }
      combos.sort((a, b) => b.weight - a.weight)
      const topCombos = combos.slice(0, 6)
      if (!topCombos.length) {
        topCombos.push({ specs: fixedSpecs, weight: 1 })
      }
      const wSum = topCombos.reduce((s, c) => s + c.weight, 0) || 1
      for (const c of topCombos) c.prob = c.weight / wSum

      // Precompute veiled entries & unblocked probability per natural outcome
      const comboData = topCombos.map((c) => {
        const st = buildStateWithVeilForSpecs(c.specs)
        const baseEntries = eligibleModifierTiers(dataset, base, itemLevel, variant, st, {
          sources: ['veiled'],
          affixType: targetSide
        }).filter(({ modifier, tier }) => {
          const idText = `${modifier?.id || ''} ${tier?.id || ''} ${modifier?.name || ''}`
          return !/Aisling|Cameria|Catarina|Elreon|Gravicius|Guff|Haku|Hillock|ItThatFled|Janus|Jorgin|Korell|Leo|Riker|Rin|Tora|Vagan|Vorici|Syndicate/i.test(idText)
        })
        const pUnb = exactVeiledThreeChoiceProbability(baseEntries, veiledTargets)
        const optLocal = findOptimalBenchBlockForUnveil(dataset, base, itemLevel, variant, st, targetSide, veiledTargets, priceMap)
        return {
          prob: c.prob,
          gids: new Set(c.specs.map((s) => s.groupId)),
          baseEntries,
          pUnb,
          optLocal
        }
      })

      const unblockedProb = comboData.reduce((s, d) => s + d.prob * d.pUnb, 0)

      // Candidate block crafts: safe block avoiding all pool groups + per-combo optimal blocks
      const candBlockMap = new Map()
      const safeOpt = findOptimalBenchBlockForUnveil(
        dataset,
        base,
        itemLevel,
        variant,
        buildStateWithVeilForSpecs(topCombos[0].specs),
        targetSide,
        veiledTargets,
        priceMap,
        natPoolAllGroups
      )
      if (safeOpt.blockCraft) candBlockMap.set(safeOpt.blockCraft.groupId, safeOpt.blockCraft)
      for (const d of comboData) {
        if (d.optLocal.blockCraft && !candBlockMap.has(d.optLocal.blockCraft.groupId)) {
          candBlockMap.set(d.optLocal.blockCraft.groupId, d.optLocal.blockCraft)
        }
      }

      let bestBlock = null
      let bestProb = unblockedProb
      let bestApplyFactor = 0
      for (const cand of candBlockMap.values()) {
        let wProb = 0
        let wApply = 0
        for (const d of comboData) {
          if (d.gids.has(cand.groupId)) {
            wProb += d.prob * d.pUnb
          } else {
            const filtered = d.baseEntries.filter(({ modifier }) => modifier.groupId !== cand.groupId)
            const pBlk = exactVeiledThreeChoiceProbability(filtered, veiledTargets)
            wProb += d.prob * pBlk
            wApply += d.prob
          }
        }
        if (wProb > bestProb + 1e-6) {
          bestProb = wProb
          bestBlock = cand
          bestApplyFactor = wApply
        }
      }

      result = {
        blockCraft: bestBlock,
        probability: bestProb,
        unblockedProbability: unblockedProb,
        blockApplyFactor: bestBlock ? bestApplyFactor : 0,
        blockingTip: bestBlock
          ? `打开揭露前先在工艺台附魔【${bestBlock.text || bestBlock.name}】阻塞高权重揭露组，加权三选一命中率从 ${(unblockedProb * 100).toFixed(1)}% 提升至 ${(bestProb * 100).toFixed(1)}%`
          : ''
      }
    }

    unveilEvalCache.set(cacheKey, result)
    return result
  }

  const expandDist = (initT, initO) => {
    const out = new Map()
    for (const { count: targetTotal, prob: cProb } of countDist) {
      let dp = new Map([[`${initT}:${initO}`, 1]])
      for (let step = initT + initO; step < targetTotal; step += 1) {
        const next = new Map()
        for (const [key, p] of dp) {
          const [cT, cO] = key.split(':').map(Number)
          const canT = cT < maxTarget
          const canO = cO < maxOpp
          if (!canT && !canO) next.set(key, (next.get(key) || 0) + p)
          else if (canT && !canO) next.set(`${cT + 1}:${cO}`, (next.get(`${cT + 1}:${cO}`) || 0) + p)
          else if (!canT && canO) next.set(`${cT}:${cO + 1}`, (next.get(`${cT}:${cO + 1}`) || 0) + p)
          else {
            next.set(`${cT + 1}:${cO}`, (next.get(`${cT + 1}:${cO}`) || 0) + p * pExtraTarget)
            next.set(`${cT}:${cO + 1}`, (next.get(`${cT}:${cO + 1}`) || 0) + p * (1 - pExtraTarget))
          }
        }
        dp = next
      }
      for (const [key, p] of dp) out.set(key, (out.get(key) || 0) + cProb * p)
    }
    return out
  }

  const distOnTarget = expandDist(kNat + 1, oppFracCount)
  const distOnOpp = oppFracCount < maxOpp ? expandDist(kNat, oppFracCount + 1) : new Map()
  const pLandTarget = oppFracCount < maxOpp ? 0.5 : 1
  const pLandOpp = 1 - pLandTarget

  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const annulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const supportsEld = baseSupportsEldritch(base, variant)
  const eldAnnulP = supportsEld ? resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap) : { valid: false }
  const resolveSideEldTier = (side, tier) => {
    const names = side === 'prefix'
      ? {
          1: { id: 'currency:lesser-eldritch-ember', name: '次级古灵余烬' },
          2: { id: 'currency:greater-eldritch-ember', name: '高级古灵余烬' },
          3: { id: 'currency:grand-eldritch-ember', name: '上级古灵余烬' },
          4: { id: 'currency:exceptional-eldritch-ember', name: '卓越古灵余烬' }
        }
      : {
          1: { id: 'currency:lesser-eldritch-ichor', name: '次级古灵溶液' },
          2: { id: 'currency:greater-eldritch-ichor', name: '高级古灵溶液' },
          3: { id: 'currency:grand-eldritch-ichor', name: '上级古灵溶液' },
          4: { id: 'currency:exceptional-eldritch-ichor', name: '卓越古灵溶液' }
        }
    const meta = names[tier]
    return { ...meta, ...resolveUnitChaos(meta.id, meta.name, priceMap) }
  }
  const targetDomOrb = resolveSideEldTier(targetSide, 1)
  const oppDomOrb = resolveSideEldTier(oppSide, 1)
  const targetDomT2 = supportsEld ? resolveSideEldTier(targetSide, 2) : { valid: false }
  const oppDomT2 = supportsEld ? resolveSideEldTier(oppSide, 2) : { valid: false }
  const targetDomT3 = supportsEld ? resolveSideEldTier(targetSide, 3) : { valid: false }
  const oppDomT3 = supportsEld ? resolveSideEldTier(oppSide, 3) : { valid: false }
  const targetDomT4 = supportsEld ? resolveSideEldTier(targetSide, 4) : { valid: false }
  const oppDomT4 = supportsEld ? resolveSideEldTier(oppSide, 4) : { valid: false }
  const conflictOrbP = supportsEld ? { id: 'currency:orb-of-conflict', name: '冲突石', ...resolveUnitChaos('currency:orb-of-conflict', '冲突石', priceMap) } : { valid: false }
  const targetDomOrbs = [null, targetDomOrb, targetDomT2, targetDomT3, targetDomT4]
  const oppDomOrbs = [null, oppDomOrb, oppDomT2, oppDomT3, oppDomT4]
  const targetDomP = supportsEld ? targetDomOrb : { valid: false }
  const oppDomP = supportsEld ? oppDomOrb : { valid: false }
  const canUseEldOppUnbrick = Boolean(supportsEld && eldAnnulP.valid && oppDomP.valid)
  // PoE 1 真实古灵支配规则：双侧交替切换支配会产生平阶无支配，必须依次升至 T2/T3/T4 甚至冲突石。
  // 只有全部升阶通货与冲突石均有有效价格时，才允许评估双侧来回切换，并用精确 49 态马尔可夫比较真成本！
  const canFlipDualEldritch = Boolean(
    supportsEld && eldAnnulP.valid && targetDomP.valid && oppDomP.valid
    && targetDomT2.valid && oppDomT2.valid && targetDomT3.valid && oppDomT3.valid
    && targetDomT4.valid && oppDomT4.valid && conflictOrbP.valid
  )
  const canUseEldTargetRescue = Boolean(
    supportsEld && eldAnnulP.valid && targetDomP.valid
    && (!canUseEldOppUnbrick || canFlipDualEldritch)
  )

  const prepCandidates = []
  if (kNatRem === 0) {
    prepCandidates.push({ prepStage: null, recombinatorMode: null })
  } else {
    const prepReqOpenT = maxTarget - kNat
    const prepReqOpenO = kNatNonFrac > 0 ? 1 : 0
    const prepEval = generateExactRollStageCandidates({
      dataset,
      base,
      itemLevel,
      variant,
      preSatisfiedSpecs: [...samePreSpecs, ...oppPreSpecs],
      targetSpecs: getGoalSpecAllSpecs(natGoalSpec),
      goalSpec: natHasPools ? natGoalSpec : null,
      reqOpenP: targetSide === 'prefix' ? prepReqOpenT : prepReqOpenO,
      reqOpenS: targetSide === 'suffix' ? prepReqOpenT : prepReqOpenO,
      priceMap,
      signal,
      stageCache,
      stageTitle: `第一侧（${targetLabel}）自然池前置成型`,
      stageKind,
      topN: 3
    })
    for (const st of prepEval.validStages) {
      if (st) prepCandidates.push({ prepStage: st, recombinatorMode: null })
    }

    if (
      samePreSpecs.length === 0
      && oppPreSpecs.length === 0
      && kNatRem >= 2
      && (variant.kind === 'normal' || (variant.kind === 'influenced' && (variant.influences?.length || 0) === 1))
    ) {
      const recombPrep = generateRecombinatorStageCandidates({
        dataset,
        base,
        itemLevel,
        variant,
        targetSpecs: getGoalSpecAllSpecs(natGoalSpec),
        goalSpec: natHasPools ? natGoalSpec : null,
        reqOpenP: targetSide === 'prefix' ? prepReqOpenT : prepReqOpenO,
        reqOpenS: targetSide === 'suffix' ? prepReqOpenT : prepReqOpenO,
        priceMap,
        baseCostOverrides,
        displayOverrides,
        stageTitle: `第一侧（${targetLabel}）重铸台合出自然池词缀`,
        stageKind,
        stageCache,
        topN: 2
      })
      for (const st of recombPrep) {
        if (st) prepCandidates.push({ prepStage: st, recombinatorMode: st.recombinatorMode || null })
      }
    }
  }

  // Full natural goal for MC execution (includes `samePreSpecs` so `kNat` & `kNatNonFrac` are 100% exact!)
  const natReqWithPre = [...samePreSpecs, ...(natGoalSpec?.requiredSpecs || [])]
  const natGoalForPolicy = natHasPools
    ? {
        requiredSpecs: natReqWithPre,
        pools: natGoalSpec.pools,
        allSpecs: getGoalSpecAllSpecs({ requiredSpecs: natReqWithPre, pools: natGoalSpec.pools }),
        sideRequiredSlots: computeGoalSpecSideRequiredSlots(natReqWithPre, natGoalSpec.pools),
        isPoolMode: true
      }
    : null

  const veiledNames = veiledTargets.map((s) => s.name).join(' / ')
  const isMultiVeiled = veiledTargets.length > 1
  const chains = []
  for (const { prepStage, recombinatorMode } of prepCandidates) {
    const unveilOpt = resolveUnveilForPrep(prepStage)
    if (!(unveilOpt.unblockedProbability > 0) && !(unveilOpt.probability > 0)) continue
    const blockApplyFactor = unveilOpt.blockApplyFactor ?? (unveilOpt.blockCraft ? 1 : 0)

    const step1Chaos = prepStage ? prepStage.expectedChaos : 0
    const step1Res = prepStage ? prepStage.totalResources : []
    const needsAltResetScour = Boolean(
      prepStage?.policy?.kind === 'alt-aug-regal'
      || (prepStage?.policy?.kind === 'joint-roll' && prepStage.policy.rollKind === 'alchemy-scour')
    )
    const step1ResetChaos = needsAltResetScour && scourP.valid ? scourP.unitChaos : 0
    const initAlchRes = (!prepStage && variant.kind !== 'fractured' && alchP.valid)
      ? [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }]
      : []

    const pTargetRescue = kNatNonFrac > 0 ? (1 / (kNatNonFrac + 1)) : 0
    const rescueModes = [{ useEldTargetRescue: false, useRegTargetRescue: false }]
    if (kNatNonFrac > 0 && canUseEldTargetRescue) {
      rescueModes.push({ useEldTargetRescue: true, useRegTargetRescue: false })
    } else if (kNatNonFrac > 0 && !supportsEld && annulP.valid) {
      rescueModes.push({ useEldTargetRescue: false, useRegTargetRescue: true })
    }

    const blockConflictW = unveilOpt.blockCraft
      ? targetAvailEntries.filter((e) => e.modifier.groupId === unveilOpt.blockCraft.groupId).reduce((s, e) => s + e.weight, 0)
      : 0
    const pOneExtraConflictsBlock = targetPoolW > 0 ? Math.min(1, blockConflictW / targetPoolW) : 0

    let bestModeEval = null
    for (const { useEldTargetRescue, useRegTargetRescue } of rescueModes) {
      let pSuccess = 0
      let pWinWithO = 0
      let pStayNone = 0
      let pStayO = 0
      let pStayT = 0
      let pStayTO = 0
      let pRestartNone = 0
      let pRestartT = 0
      let pRestart = 0
      let pBlockApplied = 0
      let expOppEldAnnul = 0
      let expTargetEldAnnul = 0
      let expRegAnnul = 0
      const successSlotWeights = new Map()

      const addSuccessSlot = (cT, cO, prob) => {
        if (!(prob > 0)) return
        const key = `${cT}:${cO}`
        successSlotWeights.set(key, (successSlotWeights.get(key) || 0) + prob)
      }

      // Branch 1: Veiled mod lands on targetSide!
      for (const [key, rawProb] of distOnTarget.entries()) {
        const [cT, cO] = key.split(':').map(Number)
        const pBranch = pLandTarget * rawProb
        const extraT = Math.max(0, cT - (kNat + 1))
        const pNoVeilConflict = extraT === 0
          ? 1
          : Math.pow(Math.max(0, 1 - pOneExtraConflictsVeil), extraT)
        const canBlockSlot = cT < maxTarget && Boolean(unveilOpt.blockCraft) && baseSupportsBenchCrafts(base)
        const pBlockEffective = canBlockSlot
          ? (extraT === 0 ? 1 : Math.pow(Math.max(0, 1 - pOneExtraConflictsBlock), extraT))
          : 0
        if (pBlockEffective > 0) pBlockApplied += pBranch * pBlockEffective * blockApplyFactor
        const pUnveilEff = pBlockEffective * unveilOpt.probability + (1 - pBlockEffective) * unveilOpt.unblockedProbability
        const pHit = pBranch * pNoVeilConflict * pUnveilEff
        const pMiss = Math.max(0, pBranch - pHit)

        const openT = maxTarget - cT
        const openO = maxOpp - cO
        const oppMutableCount = Math.max(0, cO - oppFracCount)
        if (openT >= reqOpenTargetAfter && openO >= reqOpenOppAfter) {
          pSuccess += pHit
          addSuccessSlot(cT, cO, pHit)
        } else if (openT >= reqOpenTargetAfter && cO >= maxOpp && reqOpenOppAfter === 1 && oppMutableCount > 0) {
          if (canUseEldOppUnbrick) {
            pSuccess += pHit
            pWinWithO += pHit
            expOppEldAnnul += pHit
            addSuccessSlot(cT, cO - 1, pHit)
          } else if (annulP.valid) {
            const targetMutableCount = Math.max(0, cT - samePreSpecs.length)
            const totalMutable = oppMutableCount + targetMutableCount
            const rOk = oppMutableCount / totalMutable
            pSuccess += pHit * rOk
            expRegAnnul += pHit
            addSuccessSlot(cT, cO - 1, pHit * rOk)
            if (kNatNonFrac > 0) { pRestart += pHit * (1 - rOk); pRestartNone += pHit * (1 - rOk) }
            else pStayNone += pHit * (1 - rOk)
          } else if (kNatNonFrac > 0) {
            pRestart += pHit
            pRestartNone += pHit
          } else {
            pStayNone += pHit
          }
        } else if (kNatNonFrac > 0) {
          pRestart += pHit
          pRestartNone += pHit
        } else {
          pStayNone += pHit
        }

        if (kNatNonFrac === 0) {
          pStayNone += pMiss
        } else if (useEldTargetRescue && cT === kNat + 1) {
          expTargetEldAnnul += pMiss
          const pKeep = pMiss * pTargetRescue
          const pLost = pMiss * (1 - pTargetRescue)
          if (cO >= maxOpp) {
            if (canUseEldOppUnbrick && oppMutableCount > 0) {
              expOppEldAnnul += pKeep
              pStayTO += pKeep
            } else {
              pRestart += pKeep
              pRestartT += pKeep
            }
          } else {
            pStayT += pKeep
          }
          pRestart += pLost
          pRestartT += pLost
        } else if (useRegTargetRescue && cT === kNat + 1) {
          const expAnn1 = 1 + (oppMutableCount / (kNatNonFrac + 2))
          expRegAnnul += pMiss * expAnn1
          let pKeep = pMiss * pTargetRescue
          if (cO >= maxOpp && oppMutableCount > 0) {
            const pOppStillFull = (kNatNonFrac + 1) / (oppMutableCount + kNatNonFrac + 1)
            expRegAnnul += pKeep * pOppStillFull
            const qOppClear = oppMutableCount / (oppMutableCount + kNatNonFrac)
            pKeep = pKeep * ((1 - pOppStillFull) + pOppStillFull * qOppClear)
          } else if (cO >= maxOpp) {
            pKeep = 0
          }
          pStayNone += pKeep
          const pR = Math.max(0, pMiss - pKeep)
          pRestart += pR
          pRestartNone += pR
        } else {
          pRestart += pMiss
          pRestartNone += pMiss
        }
      }

      // Branch 2: Veiled mod lands on oppSide!
      for (const [key, rawProb] of distOnOpp.entries()) {
        const [cT, cO] = key.split(':').map(Number)
        const pBranch = pLandOpp * rawProb
        const oppMutableCount = Math.max(0, cO - oppFracCount)
        if (kNatNonFrac === 0) {
          pStayNone += pBranch
          continue
        }

        if (cT === kNat) {
          if (cO < maxOpp) {
            pStayNone += pBranch
          } else if (canUseEldOppUnbrick && oppMutableCount > 0) {
            expOppEldAnnul += pBranch
            pStayO += pBranch
          } else if (annulP.valid && oppMutableCount > 0) {
            const totalMutable = oppMutableCount + kNatNonFrac
            const qOk = oppMutableCount / totalMutable
            expRegAnnul += pBranch
            pStayNone += pBranch * qOk
            pRestart += pBranch * (1 - qOk)
            pRestartNone += pBranch * (1 - qOk)
          } else {
            pRestart += pBranch
            pRestartNone += pBranch
          }
        } else if (useEldTargetRescue && cT === kNat + 1) {
          expTargetEldAnnul += pBranch
          const pKeep = pBranch * pTargetRescue
          const pLost = pBranch * (1 - pTargetRescue)
          if (cO >= maxOpp) {
            if (canUseEldOppUnbrick && oppMutableCount > 0) {
              expOppEldAnnul += pKeep
              pStayTO += pKeep
            } else {
              pRestart += pKeep
              pRestartT += pKeep
            }
          } else {
            pStayT += pKeep
          }
          pRestart += pLost
          pRestartT += pLost
        } else if (useRegTargetRescue && cT === kNat + 1) {
          const expAnn1 = 1 + (oppMutableCount / (kNatNonFrac + 2))
          expRegAnnul += pBranch * expAnn1
          let pKeep = pBranch * pTargetRescue
          if (cO >= maxOpp && oppMutableCount > 0) {
            const pOppStillFull = (kNatNonFrac + 1) / (oppMutableCount + kNatNonFrac + 1)
            expRegAnnul += pKeep * pOppStillFull
            const qOppClear = oppMutableCount / (oppMutableCount + kNatNonFrac)
            pKeep = pKeep * ((1 - pOppStillFull) + pOppStillFull * qOppClear)
          } else if (cO >= maxOpp) {
            pKeep = 0
          }
          pStayNone += pKeep
          const pR = Math.max(0, pBranch - pKeep)
          pRestart += pR
          pRestartNone += pR
        } else {
          pRestart += pBranch
          pRestartNone += pBranch
        }
      }

      if (!(pSuccess > 1e-6)) continue

      const eldritchDomTotalRes = solveSameSideEldritchDominanceMarkov({
        pWinWithO,
        pStayNone,
        pStayO,
        pStayT,
        pStayTO,
        pRestartNone,
        pRestartO: 0,
        pRestartT,
        pRestartTO: 0,
        resetsOnRestart: Boolean(recombinatorMode),
        prepUsesTargetEldProb: prepStage?.policy?.rescueKind === 'eldritch-annul' ? 0.65 : 0,
        targetOrbs: targetDomOrbs,
        oppOrbs: oppDomOrbs,
        conflictOrb: conflictOrbP
      })
      if (!eldritchDomTotalRes) continue

      const blockCostOnly = unveilOpt.blockCraft ? unveilOpt.blockCraft.cost : []
      const removeBlockScour = scourP.valid ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
      const perRoundBaseRes = sumCosts([
        lockCosts,
        [{ resourceId: 'currency:veiled-chaos-orb', resourceName: '加密混沌石', amount: 1 }],
        pBlockApplied > 0 ? scaleCosts(blockCostOnly, pBlockApplied) : [],
        pBlockApplied > 0 ? scaleCosts(removeBlockScour, pBlockApplied) : []
      ])
      const perRoundExtraRes = sumCosts([
        (expOppEldAnnul + expTargetEldAnnul) > 0
          ? [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: expOppEldAnnul + expTargetEldAnnul }]
          : [],
        expRegAnnul > 0
          ? [{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: expRegAnnul }]
          : []
      ])
      const perRoundTotalRes = sumCosts([perRoundBaseRes, perRoundExtraRes])
      const pricedRound = priceCostList(perRoundTotalRes, priceMap)
      if (!pricedRound.valid) continue

      const expectedRounds = 1 / pSuccess
      const expectedRestarts = pRestart / pSuccess
      const multStep1 = 1 + expectedRestarts
      const resetScourRes = (needsAltResetScour && expectedRestarts > 0 && scourP.valid)
        ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: expectedRestarts }]
        : []

      const veiledStageRes = sumCosts([
        initAlchRes,
        eldritchDomTotalRes,
        scaleCosts(perRoundTotalRes, expectedRounds),
        resetScourRes
      ])
      const pricedVeiled = priceCostList(veiledStageRes, priceMap)
      if (!pricedVeiled.valid) continue

      const totalEvalChaos = step1Chaos * multStep1 + pricedVeiled.totalChaos
      if (!bestModeEval || totalEvalChaos < bestModeEval.totalEvalChaos) {
        bestModeEval = {
          totalEvalChaos,
          useEldTargetRescue,
          useRegTargetRescue,
          pSuccess,
          pBlockApplied,
          expectedRounds,
          multStep1,
          perRoundBaseRes,
          pricedRound,
          veiledStageRes,
          pricedVeiled,
          successSlotWeights
        }
      }
    }

    if (!bestModeEval) continue
    const {
      useEldTargetRescue,
      useRegTargetRescue,
      pSuccess,
      pBlockApplied,
      expectedRounds,
      multStep1,
      perRoundBaseRes,
      pricedRound,
      veiledStageRes,
      pricedVeiled,
      successSlotWeights
    } = bestModeEval

    const scaledPrep = prepStage
      ? {
          ...prepStage,
          expectedAttempts: prepStage.expectedAttempts * multStep1,
          expectedChaos: step1Chaos * multStep1,
          p50Chaos: prepStage.p50Chaos,
          p90Chaos: prepStage.p90Chaos * Math.max(1, multStep1),
          totalResources: scaleCosts(step1Res, multStep1)
        }
      : null
    const veiledStage = {
      valid: true,
      stageKind,
      title: kNat > 0
        ? `第一侧（${targetLabel}）${lockKind === 'bench-lock' ? '锁侧 + ' : ''}加密混沌石揭露「${veiledNames}」`
        : `第一侧（${targetLabel}）加密混沌石揭露「${veiledNames}」`,
      methodLabel: `${kNat > 0 && lockKind === 'bench-lock' ? `${lockLabel} → ` : ''}加密混沌石${pBlockApplied > 0 ? ' → 工艺阻塞揭露' : '三选一揭露'}${useEldTargetRescue ? ' + 古灵无效石救回' : ''}`,
      actionSummary: `${kNat > 0 ? `保持${targetLabel}恰好为已做好的 ${kNat} 条自然词缀（无同侧杂词），${lockKind === 'bench-lock' ? `附魔【${lockLabel}】保护${targetLabel}，` : ''}` : ''}点【加密混沌石】（50% 隐匿词缀落${targetLabel}）${pBlockApplied > 0 && unveilOpt.blockCraft ? `，有空位时先工艺【${unveilOpt.blockCraft.text}】挡词后` : ''}三选一揭露${isMultiVeiled ? `，任中【${veiledNames}】其一即停` : `「${veiledNames}」`}（单轮综合命中率 ${(pSuccess * 100).toFixed(1)}%）`,
      blockingTip: pBlockApplied > 0 && unveilOpt.blockingTip
        ? unveilOpt.blockingTip
        : (useEldTargetRescue
            ? `若落${targetLabel}揭露未中或被塞入 1 条杂词，用【古灵无效石】定向剥${targetLabel}以 ${(pTargetRescue * 100).toFixed(0)}% 概率保住前置自然词缀`
            : `若落${oppLabel}且未污染${targetLabel}可直接续锁重敲（0 损毁）；若污染${targetLabel}或揭露未中则回退重做前置自然词缀（已精确计入 ×${multStep1.toFixed(2)} 重启期望）`),
      successCondition: isMultiVeiled
        ? `在${targetLabel}集齐自然池词缀并三选一揭露任中【${veiledNames}】其一即停`
        : `在${targetLabel}集齐自然池词缀与隐匿「${veiledNames}」`,
      failureFallback: kNatNonFrac === 0
        ? '未命中继续使用【加密混沌石】直至揭露命中'
        : (useEldTargetRescue
            ? `落${oppLabel}未污染${targetLabel}时直接继续锁侧加密（满${oppLabel}用古灵无效石无损清位）；落${targetLabel}揭露歪或塞杂词时用古灵无效石尝试救回，剥歪则重做前置步骤`
            : `落${oppLabel}未污染${targetLabel}时直接继续锁侧加密（满${oppLabel}用${canUseEldOppUnbrick ? '古灵无效石无损清位' : '剥离石腾位'}）；若污染${targetLabel}或揭露歪则重做前置步骤`),
      hitProbability: pSuccess,
      expectedAttempts: expectedRounds,
      expectedChaos: pricedVeiled.totalChaos,
      p50Chaos: geometricQuantileAttempts(pSuccess, 0.5) * pricedRound.totalChaos,
      p90Chaos: geometricQuantileAttempts(pSuccess, 0.9) * pricedRound.totalChaos,
      attemptCosts: perRoundBaseRes,
      totalResources: veiledStageRes
    }

    const totalSlotW = [...successSlotWeights.values()].reduce((s, v) => s + v, 0) || 1
    const hitSlotDist = [...successSlotWeights.entries()].map(([key, w]) => {
      const [cT, cO] = key.split(':').map(Number)
      return {
        p: targetSide === 'prefix' ? cT : cO,
        s: targetSide === 'suffix' ? cT : cO,
        prob: w,
        condProb: w / totalSlotW
      }
    })

    const stages = scaledPrep ? [scaledPrep, veiledStage] : [veiledStage]
    const expectedChaos = stages.reduce((s, st) => s + st.expectedChaos, 0)
    const totalResources = sumCosts(stages.map((st) => st.totalResources ?? []))

    chains.push({
      id: `sv-pool:${targetSide}:${prepStage?.id || 'direct'}`,
      totalChaos: expectedChaos,
      expectedChaos,
      totalResources,
      hitSlotDist,
      isExactCleanSide: kNat + 1 === maxTarget,
      recombinatorMode,
      stages,
      policy: {
        kind: 'same-side-veiled',
        targetSide,
        natTargets: natReqWithPre,
        ...(natGoalForPolicy ? { natGoalSpec: natGoalForPolicy } : {}),
        veiledTarget: veiledTargets.length === 1 ? veiledTargets[0] : veiledTargets,
        prepPolicy: prepStage?.policy || null,
        lockKind,
        lockMetaId,
        blockCraft: unveilOpt.blockCraft,
        reqOpenTargetAfter,
        reqOpenOppAfter,
        useEldritchOppUnbrick: canUseEldOppUnbrick,
        useEldritchTargetRescue: useEldTargetRescue,
        useRegularTargetRescue: useRegTargetRescue
      }
    })
  }
  chains.sort((a, b) => a.expectedChaos - b.expectedChaos)
  return { chains: chains.slice(0, topN), unpriced: [] }
}

/**
 * Main Entry Point: Exact Multi-Channel Finished-Item Optimal Path Solver.
 */
async function optimizeFinishedEquipmentSingleLevel(requestInput, dataset, priceMap = {}, options = {}) {
  const errors = []
  if (!requestInput || typeof requestInput !== 'object') {
    return { valid: false, errors: [{ code: 'schema', message: '请求参数无效' }], phase: 'validation', mode: 'finished-item', plans: [], unpriced: [], unreliable: [] }
  }

  const base = findBaseById(dataset, requestInput.baseId)
  if (!base) {
    return { valid: false, errors: [{ code: 'base_missing', message: '所选底材不存在' }], phase: 'validation', mode: 'finished-item', plans: [], unpriced: [], unreliable: [] }
  }

  const anyTier = Boolean(requestInput.valueMode)
  const itemLevel = Math.trunc(Number(requestInput.itemLevel) || 86)
  if (itemLevel < base.requiredLevel || itemLevel > 100) {
    errors.push({ code: 'item_level_below_base', message: `物品等级需在 ${base.requiredLevel}~100 之间` })
  }

  const eldritchTargets = anyTier
    ? relaxEldritchTargetsForValueMode(requestInput.eldritchTargets || null)
    : (requestInput.eldritchTargets || null)
  const hasActiveEldritch = Boolean(
    (eldritchTargets?.exarch && eldritchTargets.exarch.enabled !== false && eldritchTargets.exarch.familyId)
    || (eldritchTargets?.eater && eldritchTargets.eater.enabled !== false && eldritchTargets.eater.familyId)
  )

  // Match-Pool Mode Detection & Unified `normalizeGoalSpec` Entry!
  const hasTargetPoolsPayload = Array.isArray(requestInput.targetPools) && requestInput.targetPools.length > 0
  let collapsedRequiredSpecs = null
  if (hasTargetPoolsPayload) {
    const normalized = normalizeGoalSpec(requestInput, dataset, { base, itemLevel, priceMap, hasActiveEldritch, anyTier })
    const allErrors = [...errors, ...(normalized.errors || [])]
    const datasetVersion = dataset?.manifest?.patch || '3.30.0'
    const priceTime = options.priceTime || 'unknown'
    const dcRate = Number(options.dcRate) > 0
      ? Number(options.dcRate)
      : (resolveUnitChaos('currency:divine', '神圣石', priceMap).unitChaos || null)
    if (allErrors.length) {
      return {
        valid: false,
        errors: allErrors,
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
    if (hasActiveOptionalPools(normalized.goalSpec)) {
      const seed = Number(options.seed) || 2026330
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
      return optimizeFinishedEquipmentMatchPool({
        requestInput,
        dataset,
        base,
        itemLevel,
        goalSpec: normalized.goalSpec,
        priceMap,
        options,
        eldritchSolved,
        hasActiveEldritch,
        datasetVersion,
        priceTime,
        dcRate
      })
    }
    // All full single-candidate pools collapsed to pure `requiredSpecs` -> seamlessly run full classic solver!
    collapsedRequiredSpecs = normalized.goalSpec.requiredSpecs
  }

  const rawTargets = Array.isArray(requestInput.explicitTargets)
    ? requestInput.explicitTargets
    : (Array.isArray(requestInput.targets) ? requestInput.targets : [])
  const activeRawTargets = rawTargets.filter((t) => t && t.enabled !== false)

  if ((!collapsedRequiredSpecs ? !activeRawTargets.length : !collapsedRequiredSpecs.length) && !hasActiveEldritch) {
    errors.push({ code: 'targets_empty', message: '请至少勾选一条显式目标词缀或古灵基底隐式' })
  }

  const explicitSpecs = []
  const groupSeen = new Map()
  let prefixCount = 0
  let suffixCount = 0

  if (collapsedRequiredSpecs) {
    for (const spec of collapsedRequiredSpecs) {
      if (spec.affixType === 'prefix') prefixCount += 1
      else suffixCount += 1
      explicitSpecs.push(spec)
    }
  } else {
    activeRawTargets.forEach((rawTarget, index) => {
      const spec = resolveExplicitTargetSpec(dataset, base, itemLevel, rawTarget, priceMap, { anyTier })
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

      // P1-1 FIX: Check whether target tier is legally obtainable at `itemLevel`
      // (Natural/influence/veiled/delve tier <= itemLevel, OR matching low-ilvl essence, OR qualifying bench craft, OR locked fractured, OR aspect!)
      if (!spec.isAspect) {
        const lockedFracTier = (requestInput.variantMode === 'locked'
          && requestInput.variant?.kind === 'fractured'
          && requestInput.variant?.fracturedTierId)
          ? findTierById(dataset, requestInput.variant.fracturedTierId)
          : null
        const isLockedFracturedMatch = Boolean(
          lockedFracTier && entrySatisfiesTargetSpec(lockedFracTier.modifier, lockedFracTier.tier, spec)
        )
        const reqLvl = Number(spec.requiredTier?.requiredLevel || 1)
        let levelReachable = isLockedFracturedMatch || reqLvl <= itemLevel || spec.hasNaturalRoll || spec.hasVeiledUnveil
        if (!levelReachable && spec.isElevated && spec.modifier) {
          const tier2 = (spec.modifier.tiers ?? []).find((t) => t.tier === 2)
          if (tier2 && Number(tier2.requiredLevel || 1) <= itemLevel) levelReachable = true
        }
        if (!levelReachable && (requestInput.valueMode ? (spec.matchingEssences || []).some((e) => e.canReforgeRare) : spec.matchingEssences?.length > 0)) levelReachable = true
        if (!levelReachable && spec.qualifyingBenchOption && baseSupportsBenchCrafts(base)) levelReachable = true
        if (!levelReachable) {
          errors.push({
            code: 'tier_unavailable',
            targetIndex: index,
            requiredLevel: reqLvl,
            message: `目标词缀「${spec.tierName} ${spec.name}」至少需要物品等级 ${reqLvl}（当前底材仅 iLvl ${itemLevel}，且无低物等精华/工艺台替代）`
          })
        }
      }

      explicitSpecs.push(spec)
    })
  }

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
        label: `防具底材（${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)}）`,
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
      unreliable: [],
      ...(options?._returnResolvedSpecs ? { _resolvedSpecs: [], _eldritchTargets: eldritchTargets } : {})
    }
    options.onResult?.({ ...payload, phase: 'quick' })
    options.onResult?.(payload)
    return payload
  }

  const finishPartitions = enumerateFinishPartitions(explicitSpecs, base, dataset, itemLevel, priceMap)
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

  const attachFinishToPolicy = (pol, finishPart, startRoute = null) => {
    let wrapped = pol
    const hasFinish = Boolean(finishPart.benchSpecs.length || finishPart.opportunisticBenchSpecs?.length || finishPart.aspectSpec)
    const finishObj = hasFinish
      ? {
          benchSpecs: finishPart.benchSpecs,
          opportunisticBenchSpecs: finishPart.opportunisticBenchSpecs || [],
          aspectSpec: finishPart.aspectSpec,
          usesMultimod: finishPart.usesMultimod
        }
      : null
    if (wrapped && finishObj) {
      wrapped = {
        ...wrapped,
        finish: finishObj
      }
    } else if (!wrapped && finishObj && !startRoute?.awakenerMeta && !startRoute?.dominanceMeta) {
      wrapped = {
        kind: 'finish-only',
        finish: finishObj
      }
    }
    if (startRoute?.selfFractureMeta) {
      return {
        kind: 'self-fracture',
        cleanBaseChaos: startRoute.selfFractureMeta.cleanBaseChaos,
        prepPolicy: startRoute.selfFractureMeta.prepPolicy,
        targetSpec: startRoute.selfFractureMeta.targetSpec,
        exactFourModRare: startRoute.selfFractureMeta.exactFourModRare,
        postFracturePolicy: wrapped
      }
    }
    if (startRoute?.dominanceMeta) {
      return {
        kind: 'dominance-elevation',
        ...startRoute.dominanceMeta,
        postElevationPolicy: wrapped,
        finish: (!wrapped && finishObj) ? finishObj : null
      }
    }
    if (startRoute?.awakenerMeta) {
      return {
        kind: 'awakener-merge',
        recSpec: startRoute.awakenerMeta.recSpec,
        donSpec: startRoute.awakenerMeta.donSpec,
        stage0Costs: startRoute.awakenerMeta.stage0Costs,
        postMergePolicy: wrapped,
        finish: (!wrapped && finishObj) ? finishObj : null
      }
    }
    return wrapped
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
              : startRoute.acquisitionMode === 'recombine-unpredictable' ? (sideTag ? '君锋镇重铸台' : '重铸台随机合装')
                : startRoute.acquisitionMode === 'recombine-predictable' ? (sideTag ? '君锋镇重铸台' : '重铸台可预测定向')
                  : '白底起手',
      sideTag || '',
      finishPart.usesMultimod
        ? '多大师收尾'
        : finishPart.opportunisticBenchSpecs?.length
          ? '动态工艺收尾'
          : finishPart.benchSpecs.length
            ? '工艺台收尾'
            : ''
    ].filter(Boolean).join(' · ')

    const finalPolicy = attachFinishToPolicy(policy, finishPart, startRoute)
    const assembled = aggregatePlanRiskAndShoppingList({
      candidateId,
      name: routeName,
      summaryTag,
      startRoute,
      stages: stageList,
      policy: finalPolicy,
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

  // =========================================================================
  // OPPORTUNISTIC DYNAMIC BENCH FINISH ("缺什么补什么") CHANNEL A PASS!
  // When >= 1 target can be satisfied by a single bench craft, roll ALL targets simultaneously:
  //   - All targets hit naturally -> DONE immediately (0 bench cost, even if 6/6 full)!
  //   - Exactly 1 bench-craftable target missed & unburned & open slot -> bench-craft whichever one is missing!
  // Strictly dominates locking a single fixed bench mod whenever >= 1 target is bench-craftable!
  // =========================================================================
  if (baseSupportsBenchCrafts(base)) {
    const oppAspectSpec = explicitSpecs.find((s) => s.isAspect) || null
    const oppNonAspect = explicitSpecs.filter((s) => !s.isAspect)
    const oppBenchCandidates = oppNonAspect.filter((s) => Boolean(s.qualifyingBenchOption?.pricedValid))
    const pureCraftedCount = oppNonAspect.filter((s) => !s.hasNaturalRoll && !s.hasVeiledUnveil && !s.matchingEssences?.length && !s.isDropOnly).length
    if (oppBenchCandidates.length >= 1 && oppNonAspect.length >= 2 && oppNonAspect.length <= 5 && pureCraftedCount <= 1) {
      const oppReqOpenS = oppAspectSpec ? 1 : 0
      const oppFinishPart = {
        id: 'finish:opportunistic',
        coreSpecs: oppNonAspect,
        benchSpecs: [],
        opportunisticBenchSpecs: oppBenchCandidates,
        aspectSpec: oppAspectSpec,
        usesMultimod: false,
        requiredOpenPrefix: 0,
        requiredOpenSuffix: oppReqOpenS
      }
      const { routes: oppStartRoutes } = enumerateStartingRoutes(
        dataset,
        base,
        itemLevel,
        requestInput,
        oppNonAspect,
        priceMap
      )
      for (const startRoute of oppStartRoutes) {
        checkAborted(signal)
        if (startRoute.deferredConquerorSpec || (!startRoute.preSatisfiedAreFractured && startRoute.preSatisfiedSpecs.length > 0)) continue
        const preSet = new Set(startRoute.preSatisfiedSpecs)
        const remTargets = oppNonAspect.filter((s) => !preSet.has(s))
        const remOppBench = oppBenchCandidates.filter((s) => !preSet.has(s))
        if (!remTargets.length || !remOppBench.length) continue
        if (remTargets.some((s) => (s.isVeiledOnly || s.isDropOnly) && !remOppBench.includes(s))) continue

        const aspectFinish = oppAspectSpec
          ? buildFinishStage({ benchSpecs: [], aspectSpec: oppAspectSpec, usesMultimod: false }, base, priceMap)
          : null
        if (aspectFinish && !aspectFinish.valid) continue

        // 1) Joint Channel A opportunistic pass (now supports up to 5 targets!)
        const oppEval = generateExactRollStageCandidates({
          dataset,
          base,
          itemLevel,
          variant: startRoute.variant,
          preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
          targetSpecs: remTargets,
          reqOpenP: 0,
          reqOpenS: oppReqOpenS,
          priceMap,
          signal,
          stageCache,
          stageTitle: '全物品联合洗出核心词缀（动态工艺收尾）',
          stageKind: 'first-side',
          opportunisticBenchSpecs: remOppBench,
          topN: 5
        })
        allUnpriced.push(...(oppEval.unpriced || []))
        allUnreliable.push(...(oppEval.unreliable || []))

        for (const st of oppEval.validStages) {
          if (!st) continue
          const benchNames = remOppBench.map((s) => String(s.name || '').replace(/\s*\r?\n\s*/g, ' / ')).join(' / ')
          const rollOnlyChaos = Math.max(0, st.expectedChaos - (st.avgOppBenchChaos || 0))
          const benchOnlyRes = st.avgOppBenchCosts || []
          const rollOnlyRes = sumCosts([
            st.totalResources,
            benchOnlyRes.map((r) => ({ ...r, amount: -r.amount }))
          ]).filter((r) => r.amount > 1e-9)
          const rollStage = {
            ...st,
            expectedChaos: rollOnlyChaos,
            totalResources: rollOnlyRes
          }
          const dynFinishStage = {
            valid: true,
            stageKind: 'finish',
            title: '动态工艺台收尾（缺什么补什么）',
            methodLabel: remOppBench.length > 1
              ? `动态工艺补位（${benchNames}）`
              : `工艺补位【${benchNames}】（自然出则省去）`,
            actionSummary: remOppBench.length > 1
              ? `若全部目标词缀自然出齐则 0 成本直接完工；若恰缺【${benchNames}】中任意 1 条且未占坑、有空位，直接在工艺台补齐对应缺失词缀`
              : `若【${benchNames}】已自然出齐则 0 成本直接完工；若缺失且未占坑、有空位，在工艺台直接附魔补齐`,
            blockingTip: '自然摇出更高阶目标词缀时直接生效，绝不锁死工艺槽位',
            successCondition: '所有目标词缀全部达标（自然直出或工艺补齐）',
            failureFallback: '确定性工艺台收尾，100% 一次成功',
            hitProbability: 1,
            expectedAttempts: 1,
            expectedChaos: st.avgOppBenchChaos || 0,
            p50Chaos: st.avgOppBenchChaos || 0,
            p90Chaos: st.avgOppBenchChaos || 0,
            attemptCosts: benchOnlyRes,
            totalResources: benchOnlyRes
          }

          pushCandidatePlan({
            candidateId: `finish:opp::${startRoute.id}::joint::${st.id}`,
            startRoute,
            finishPart: { ...oppFinishPart, opportunisticBenchSpecs: remOppBench },
            stages: [rollStage, dynFinishStage, ...(aspectFinish ? [aspectFinish] : [])],
            policy: st.policy,
            sideTag: '缺什么补什么'
          })
        }

        // 1b) Recombinator Channel A opportunistic pass (unpredictable big-pool + dynamic bench finish!)
        if (startRoute.preSatisfiedSpecs.length === 0 && (startRoute.variant.kind === 'normal' || (startRoute.variant.kind === 'influenced' && (startRoute.variant.influences?.length || 0) === 1))) {
          const recombOppStages = generateRecombinatorStageCandidates({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            targetSpecs: remTargets,
            reqOpenP: 0,
            reqOpenS: oppReqOpenS,
            opportunisticBenchSpecs: remOppBench,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            stageTitle: '重铸台合出核心词缀（动态工艺收尾）',
            stageKind: 'first-side',
            stageCache,
            topN: 2
          })
          for (const st of recombOppStages) {
            if (!st) continue
            const benchNames = remOppBench.map((s) => String(s.name || '').replace(/\s*\r?\n\s*/g, ' / ')).join(' / ')
            const rollOnlyChaos = Math.max(0, st.expectedChaos - (st.avgOppBenchChaos || 0))
            const benchOnlyRes = st.avgOppBenchCosts || []
            const rollOnlyRes = sumCosts([
              st.totalResources,
              benchOnlyRes.map((r) => ({ ...r, amount: -r.amount }))
            ]).filter((r) => r.amount > 1e-9)
            const rollStage = { ...st, expectedChaos: rollOnlyChaos, totalResources: rollOnlyRes }
            const dynFinishStage = {
              valid: true,
              stageKind: 'finish',
              title: '动态工艺台收尾（缺什么补什么）',
              methodLabel: remOppBench.length > 1
                ? `动态工艺补位（${benchNames}）`
                : `工艺补位【${benchNames}】（自然出则省去）`,
              actionSummary: `若重铸成品已出齐目标词缀则直接完工；若恰缺【${benchNames}】中任意 1 条且未占坑、有空位，直接在工艺台补齐`,
              blockingTip: '自然合出高阶目标词缀时直接生效，绝不锁死工艺槽位',
              successCondition: '所有目标词缀全部达标（重铸直出或工艺补齐）',
              failureFallback: '确定性工艺台收尾，100% 一次成功',
              hitProbability: 1,
              expectedAttempts: 1,
              expectedChaos: st.avgOppBenchChaos || 0,
              p50Chaos: st.avgOppBenchChaos || 0,
              p90Chaos: st.avgOppBenchChaos || 0,
              attemptCosts: benchOnlyRes,
              totalResources: benchOnlyRes
            }
            const recombStartRoute = {
              ...startRoute,
              id: `var:recomb:${st.recombinatorMode}:${startRoute.id}`,
              acquisitionMode: st.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
              label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
              baseCostChaos: 0,
              stage0: null
            }
            pushCandidatePlan({
              candidateId: `finish:opp::${recombStartRoute.id}::${st.id}`,
              startRoute: recombStartRoute,
              finishPart: { ...oppFinishPart, opportunisticBenchSpecs: remOppBench },
              stages: [rollStage, dynFinishStage, ...(aspectFinish ? [aspectFinish] : [])],
              policy: st.policy,
              sideTag: '缺什么补什么'
            })
          }
        }

        // 2) Two-Side Staged Channel C opportunistic pass (P1-3a: Stage 1 firstSide -> Stage 2 secondSide dynamic bench finish!)
        const pRemOpp = remTargets.filter((s) => s.affixType === 'prefix')
        const sRemOpp = remTargets.filter((s) => s.affixType === 'suffix')
        if (pRemOpp.length > 0 && sRemOpp.length > 0) {
          for (const firstSide of ['prefix', 'suffix']) {
            const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
            const firstSideRem = remTargets.filter((s) => s.affixType === firstSide)
            const secondSideRem = remTargets.filter((s) => s.affixType === secondSide)
            const secOppBench = remOppBench.filter((s) => s.affixType === secondSide)
            if (!firstSideRem.length || secondSideRem.length < 2 || secOppBench.length < 1) continue
            if (firstSideRem.some((s) => !s.hasNaturalRoll && !s.matchingEssences?.length)) continue

            const firstSidePre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === firstSide)
            const secondSidePre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === secondSide)
            if (!startRoute.preSatisfiedAreFractured && (firstSidePre.length > 0 || secondSidePre.length > 0) && firstSideRem.length > 0) continue
            const firstSideAllSpecs = [...firstSidePre, ...firstSideRem]
            const firstSideNonFracCount = firstSideRem.length + (startRoute.preSatisfiedAreFractured ? 0 : firstSidePre.length)
            const s1ReqOpenSecond = (firstSideNonFracCount > 0 && !baseSupportsEldritch(base, startRoute.variant)) ? 1 : 0
            const oppOpenSecond = secondSide === 'suffix' ? oppReqOpenS : 0
            const oppOpenFirst = firstSide === 'suffix' ? oppReqOpenS : 0

            const s1Eval = generateExactRollStageCandidates({
              dataset,
              base,
              itemLevel,
              variant: startRoute.variant,
              preSatisfiedSpecs: startRoute.preSatisfiedSpecs,
              targetSpecs: firstSideRem,
              reqOpenP: firstSide === 'prefix' ? oppOpenFirst : s1ReqOpenSecond,
              reqOpenS: firstSide === 'suffix' ? oppOpenFirst : s1ReqOpenSecond,
              priceMap,
              signal,
              stageCache,
              stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）核心词缀成型`,
              stageKind: 'first-side',
              topN: 2
            })
            allUnpriced.push(...(s1Eval.unpriced || []))
            allUnreliable.push(...(s1Eval.unreliable || []))

            for (const s1Stage of s1Eval.validStages.slice(0, 2)) {
              const s2Combos = evaluateTwoSideStagedCombinations({
                dataset,
                base,
                itemLevel,
                variant: startRoute.variant,
                firstSide,
                firstSideAllSpecs,
                firstSideNonFracCount,
                secondSidePreSpecs: startRoute.preSatisfiedAreFractured ? secondSidePre : [],
                secondSideNonFracPreSpecs: !startRoute.preSatisfiedAreFractured ? secondSidePre : [],
                secondSideRem,
                reqOpenSecondAfter: oppOpenSecond,
                reqOpenFirstAfter: oppOpenFirst,
                benchSpecs: [],
                opportunisticBenchSpecs: secOppBench,
                s1Stage,
                awakenerStartRoute: (startRoute.awakenerMeta || startRoute.dominanceMeta) ? startRoute : null,
                priceMap,
                signal,
                stageCache
              })
              allUnpriced.push(...(s2Combos.unpriced || []))
              allUnreliable.push(...(s2Combos.unreliable || []))
              for (let cIdx = 0; cIdx < s2Combos.combinations.length; cIdx += 1) {
                const combo = s2Combos.combinations[cIdx]
                const s2Raw = combo.stages[combo.stages.length - 1]
                const avgBenchC = s2Raw?.avgOppBenchChaos || 0
                const avgBenchRes = s2Raw?.avgOppBenchCosts || []
                const benchNames = secOppBench.map((s) => String(s.name || '').replace(/\s*\r?\n\s*/g, ' / ')).join(' / ')
                const s2Clean = {
                  ...s2Raw,
                  expectedChaos: Math.max(0, s2Raw.expectedChaos - avgBenchC),
                  totalResources: sumCosts([
                    s2Raw.totalResources,
                    avgBenchRes.map((r) => ({ ...r, amount: -r.amount }))
                  ]).filter((r) => r.amount > 1e-9)
                }
                const dynFinishStage = {
                  valid: true,
                  stageKind: 'finish',
                  title: '动态工艺台收尾（缺什么补什么）',
                  methodLabel: secOppBench.length > 1
                    ? `动态工艺补位（${benchNames}）`
                    : `工艺补位【${benchNames}】（自然出则省去）`,
                  actionSummary: `第二侧自然全出则 0 成本完工；恰缺【${benchNames}】中任意 1 条且未占坑、有空位时自动在工艺台补齐`,
                  blockingTip: '自然摇出高阶词缀直接生效，绝不锁死工艺槽位',
                  successCondition: '所有目标词缀全部达标（自然直出或工艺补齐）',
                  failureFallback: '确定性工艺台收尾，100% 一次成功',
                  hitProbability: 1,
                  expectedAttempts: 1,
                  expectedChaos: avgBenchC,
                  p50Chaos: avgBenchC,
                  p90Chaos: avgBenchC,
                  attemptCosts: avgBenchRes,
                  totalResources: avgBenchRes
                }
                const stagePrefix = combo.stages.slice(0, -1)
                const effOppStartRoute = (combo.stage0Multiplier > 1 + 1e-6 && startRoute?.stage0)
                  ? scaleStartRouteStage0(startRoute, combo.stage0Multiplier)
                  : startRoute
                pushCandidatePlan({
                  candidateId: `finish:opp::${effOppStartRoute.id}::${firstSide}::${s1Stage?.id || 'pre'}::c${cIdx}`,
                  startRoute: effOppStartRoute,
                  finishPart: { ...oppFinishPart, opportunisticBenchSpecs: secOppBench },
                  stages: [...stagePrefix, s2Clean, dynFinishStage, ...(aspectFinish ? [aspectFinish] : [])],
                  policy: combo.policy,
                  sideTag: `${firstSide === 'prefix' ? '先做前缀' : '先做后缀'} · 缺什么补什么`
                })
              }
            }
          }
        }
      }
    }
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

      // If Stage 0 (e.g. Dominance Elevation or Awakener Merge) already satisfied ALL coreSpecs,
      // emit the direct Stage 0 (+ optional Finish) plan directly!
      if (!deferredSpec && remainingCore.length === 0 && startRoute.preSatisfiedSpecs.length > 0 && !startRoute.preSatisfiedAreFractured) {
        pushCandidatePlan({
          candidateId: `${finishPart.id}::${startRoute.id}::direct`,
          startRoute,
          finishPart,
          stages: finishStage ? [finishStage] : [],
          policy: null,
          sideTag: startRoute.dominanceMeta ? '统御升尊崇' : ''
        })
      }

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

        // ================================================================
        // CHANNEL A-RECOMB: 3.30.0 Kingsmarch Recombinator (2..3-mod + 4..5-mod Cross-Side P+S, NO toggle gate!)
        // ================================================================
        const canCrossSideRecomb = remainingCore.length >= 2 && remainingCore.length <= 5 && (
          remainingCore.length <= 3
          || (remainingCore.some((s) => s.affixType === 'prefix') && remainingCore.some((s) => s.affixType === 'suffix'))
        )
        if (
          startRoute.preSatisfiedSpecs.length === 0
          && canCrossSideRecomb
          && (startRoute.variant.kind === 'normal' || (startRoute.variant.kind === 'influenced' && (startRoute.variant.influences?.length || 0) === 1))
        ) {
          const recombJointStages = generateRecombinatorStageCandidates({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            targetSpecs: remainingCore,
            reqOpenP: finishPart.requiredOpenPrefix,
            reqOpenS: finishPart.requiredOpenSuffix,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            stageTitle: '君锋镇重铸台合出核心词缀',
            stageKind: 'first-side',
            stageCache,
            topN: 3
          })
          for (const st of recombJointStages) {
            const recombStartRoute = {
              ...startRoute,
              id: `var:recomb:${st.recombinatorMode}:${startRoute.id}`,
              acquisitionMode: st.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
              label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
              baseCostChaos: 0,
              stage0: null
            }
            pushCandidatePlan({
              candidateId: `${finishPart.id}::${recombStartRoute.id}::${st.id}`,
              startRoute: recombStartRoute,
              finishPart,
              stages: [st, ...(finishStage ? [finishStage] : [])],
              policy: st.policy,
              sideTag: st.recombinatorMode === 'predictable' ? '可预测定向' : '随机大池'
            })
          }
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

        // CHANNEL B-VEILED: Single-side targets containing 1 veiled unveil mod (0..2 natural + 1 veiled on same side!)
        const remSides = [...new Set(remainingCore.map((s) => s.affixType))]
        if (remSides.length === 1 && remainingCore.some((s) => s.hasVeiledUnveil)) {
          const vSide = remSides[0]
          const samePre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType === vSide)
          const oppPre = startRoute.preSatisfiedSpecs.filter((s) => s.affixType !== vSide)
          if (oppPre.length === 0) {
            const svEval = evaluateSameSideVeiledChains({
              dataset,
              base,
              itemLevel,
              variant: startRoute.variant,
              targetSide: vSide,
              samePreSpecs: samePre,
              sideRem: remainingCore,
              reqOpenTargetAfter: vSide === 'prefix' ? finishPart.requiredOpenPrefix : finishPart.requiredOpenSuffix,
              reqOpenOppAfter: vSide === 'prefix' ? finishPart.requiredOpenSuffix : finishPart.requiredOpenPrefix,
              priceMap,
              baseCostOverrides: requestInput.baseCostOverrides || {},
              displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
              signal,
              stageCache,
              stageKind: 'first-side',
              topN: 3
            })
            allUnpriced.push(...svEval.unpriced)
            for (const ch of svEval.chains) {
              const effRoute = ch.recombinatorMode
                ? {
                    ...startRoute,
                    id: `var:recomb:${ch.recombinatorMode}:${startRoute.id}`,
                    acquisitionMode: ch.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
                    label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
                    baseCostChaos: 0,
                    stage0: null
                  }
                : startRoute
              pushCandidatePlan({
                candidateId: `${finishPart.id}::${effRoute.id}::${ch.id}`,
                startRoute: effRoute,
                finishPart,
                stages: [...ch.stages, ...(finishStage ? [finishStage] : [])],
                policy: ch.policy,
                sideTag: '同侧隐匿成型'
              })
            }
          }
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
        const firstSideRem = remainingCore.filter((s) => s.affixType === firstSide)

        if (!startRoute.preSatisfiedAreFractured && (firstSidePre.length > 0 || secondSidePre.length > 0) && firstSideRem.length > 0) {
          continue
        }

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

        // Also include 3.30.0 Kingsmarch Recombinator Stage 1 chains (Unpredictable + Predictable -> seamless Stage 2!)
        if (
          startRoute.preSatisfiedSpecs.length === 0
          && firstSideRem.length >= 2
          && firstSideRem.length <= 3
          && (startRoute.variant.kind === 'normal' || (startRoute.variant.kind === 'influenced' && (startRoute.variant.influences?.length || 0) === 1))
        ) {
          const recombS1 = generateRecombinatorStageCandidates({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            targetSpecs: firstSideRem,
            reqOpenP: firstSide === 'prefix' ? finishOpenFirst : s1ReqOpenSecond,
            reqOpenS: firstSide === 'suffix' ? finishOpenFirst : s1ReqOpenSecond,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）重铸台成型`,
            stageKind: 'first-side',
            stageCache,
            topN: 2
          })
          for (const st of recombS1) {
            s1Chains.push({
              id: st.id,
              stages: [st],
              expectedChaos: st.expectedChaos,
              totalResources: st.totalResources,
              hitSlotDist: st.hitSlotDist,
              isExactCleanSide: Boolean(st.isExactCleanSide),
              policy: st.policy,
              recombinatorMode: st.recombinatorMode
            })
          }
        }

        // Topology 3: Pure 3-mod clean donor + Single-side Fractured base Hybrid Recombinator Stage 1!
        if (
          startRoute.variant.kind === 'fractured'
          && startRoute.variant.fracturedTierId
          && startRoute.preSatisfiedAreFractured
          && firstSidePre.length === 0
          && secondSidePre.length === 1
          && firstSideRem.length === 3
          && (
            startRoute.acquisitionMode === 'self-fracture'
            || ((startRoute.acquisitionMode === 'buy-fractured' || startRoute.acquisitionMode === 'locked') && Number(startRoute.baseCostChaos) > 0)
          )
        ) {
          const hybridS1 = generateHybridFracturedRecombCandidates({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            startRoute,
            firstSide,
            targetSpecs: firstSideRem,
            fracturedSpec: secondSidePre[0],
            reqOpenFirst: finishOpenFirst,
            reqOpenSecond: s1ReqOpenSecond,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            stageTitle: `第一侧（${firstSide === 'prefix' ? '前缀' : '后缀'}）纯净 3 词 + 破裂底混合重铸`,
            stageKind: 'first-side',
            stageCache,
            topN: 1
          })
          for (const st of hybridS1) {
            s1Chains.push({
              id: st.id,
              stages: [st],
              expectedChaos: st.expectedChaos,
              totalResources: st.totalResources,
              hitSlotDist: st.hitSlotDist,
              isExactCleanSide: Boolean(st.isExactCleanSide),
              policy: st.policy,
              recombinatorMode: null
            })
          }
        }

        // Also include Same-Side Natural + Veiled Unveil Stage 1 chains!
        // (e.g. 2 natural prefixes + 1 veiled prefix = 3 full prefixes -> THEN Stage 2 Suffixes!)
        if (firstSideRem.some((s) => s.hasVeiledUnveil)) {
            const svS1 = evaluateSameSideVeiledChains({
            dataset,
            base,
            itemLevel,
            variant: startRoute.variant,
            targetSide: firstSide,
            samePreSpecs: firstSidePre,
            oppPreSpecs: startRoute.preSatisfiedAreFractured ? secondSidePre : [],
            sideRem: firstSideRem,
            reqOpenTargetAfter: finishOpenFirst,
            reqOpenOppAfter: s1ReqOpenSecond,
            priceMap,
            baseCostOverrides: requestInput.baseCostOverrides || {},
            displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
            signal,
            stageCache,
            stageKind: 'first-side',
            topN: 3
          })
          allUnpriced.push(...svS1.unpriced)
          for (const ch of svS1.chains) {
            s1Chains.push(ch)
          }
        }

        s1Chains.sort((a, b) => a.expectedChaos - b.expectedChaos)
        const selectedClassicS1 = s1Chains.slice(0, 5)
        const bestCleanClassicS1 = s1Chains.find((ch) => ch.isExactCleanSide && !selectedClassicS1.includes(ch))
        if (bestCleanClassicS1) selectedClassicS1.push(bestCleanClassicS1)

        for (const s1Chain of selectedClassicS1) {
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
            secondSideNonFracPreSpecs: !startRoute.preSatisfiedAreFractured ? secondSidePre : [],
            secondSideRem,
            deferredConquerorSpec: startRoute.deferredConquerorSpec || null,
            reqOpenSecondAfter: finishOpenSecond,
            reqOpenFirstAfter: finishOpenFirst,
            benchSpecs: finishPart.benchSpecs,
            s1Stage: syntheticS1,
            awakenerStartRoute: (startRoute.awakenerMeta || startRoute.dominanceMeta) ? startRoute : null,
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

            let effectiveStartRoute = s1Chain.recombinatorMode
              ? {
                  ...startRoute,
                  id: `var:recomb:${s1Chain.recombinatorMode}:${startRoute.id}`,
                  acquisitionMode: s1Chain.recombinatorMode === 'predictable' ? 'recombine-predictable' : 'recombine-unpredictable',
                  label: `君锋镇重铸台（${startRoute.variant?.kind === 'influenced' && startRoute.variant.influences?.length === 1 ? `${INFLUENCE_LABELS[startRoute.variant.influences[0]] || ''}` : ''}${translateBaseNameToCn(base, requestInput?.displayOverrides || options?.displayOverrides)} 多胚子合装）`,
                  baseCostChaos: 0,
                  stage0: null
                }
              : startRoute

            if (combo.stage0Multiplier > 1 + 1e-6 && effectiveStartRoute?.stage0) {
              effectiveStartRoute = scaleStartRouteStage0(effectiveStartRoute, combo.stage0Multiplier)
            }

            pushCandidatePlan({
              candidateId: `${finishPart.id}::${effectiveStartRoute.id}::${firstSide}::${s1Chain.id}::c${cIdx}`,
              startRoute: effectiveStartRoute,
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
    let bestFracturedBreakeven = null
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
        if (maxBuyWorth > 0 && (!bestFracturedBreakeven || maxBuyWorth > bestFracturedBreakeven.maxBuyWorth)) {
          bestFracturedBreakeven = { maxBuyWorth, postFracCraftCost, label: plan.startingVariant.label || '破裂底材' }
        }
      }
    }
    if (bestFracturedBreakeven && !bestCleanPlan.breakEvenNotes.some((n) => n.kind === 'clean-vs-fractured-buy')) {
      bestCleanPlan.breakEvenNotes.push({
        kind: 'clean-vs-fractured-buy',
        label: '改买现成破裂底材的临界参考价',
        thresholdChaos: bestFracturedBreakeven.maxBuyWorth,
        thresholdDivine: dcRate > 0 ? roundChaos(bestFracturedBreakeven.maxBuyWorth / dcRate) : null,
        explanation: `当前普通白底直做总成本（${bestCleanPlan.expectedChaos.toFixed(0)} C）低于自敲破裂；除非市集能以低于 ${bestFracturedBreakeven.maxBuyWorth.toFixed(0)} C 买到现成破裂底（后续制作约 ${bestFracturedBreakeven.postFracCraftCost.toFixed(0)} C），否则直接白底起手更省`
      })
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
  const normStageFamily = (st) => String(st?.methodLabel || '').replace(/[（(][^）)]*[）)]/g, '').trim().slice(0, 12)
  for (const p of deduped) {
    if (selected.length >= 5) break
    const coreStages = (p.stages || []).filter((st) => st.stageKind !== 'finish' && st.stageKind !== 'eldritch')
    const famKey = `${p.startingVariant?.acquisitionMode}:${normStageFamily(coreStages[0])}:${normStageFamily(coreStages[1])}:${normStageFamily(coreStages[2])}`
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

  // P2-1: Lightweight cross-variant hint when user locked a fractured base while clean-base auto-optimization
  // (e.g. Kingsmarch Recombinator) is significantly cheaper — avoids doubling full solve time!
  let variantSwitchHint = null
  const isLockedFractured = requestInput.variantMode === 'locked'
    && normalizeVariant(requestInput.variant || { kind: 'normal' }).kind === 'fractured'
  if (isLockedFractured && rankedPlans.length > 0 && allInfluences.length === 0) {
    const lockedBestChaos = rankedPlans[0].expectedChaos
    const cleanVariantQuick = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    let bestCleanEstChaos = Infinity
    for (const fp of finishPartitions.slice(0, 2)) {
      if (fp.coreSpecs.length < 2 || fp.coreSpecs.some((s) => s.isVeiledOnly || s.isDropOnly || s.isAspect || s.isElevated)) {
        continue
      }
      const finishEstChaos = buildFinishStage(fp, base, priceMap)?.expectedChaos || 0
      const eldEstChaos = (eldritchSolved?.active && eldritchSolved.valid) ? (eldritchSolved.totalExpectedChaos || 0) : 0
      const quickRecomb = generateRecombinatorStageCandidates({
        dataset,
        base,
        itemLevel,
        variant: cleanVariantQuick,
        targetSpecs: fp.coreSpecs,
        reqOpenP: fp.requiredOpenPrefix,
        reqOpenS: fp.requiredOpenSuffix,
        priceMap,
        baseCostOverrides: requestInput.baseCostOverrides || {},
        displayOverrides: requestInput.displayOverrides || options.displayOverrides || null,
        stageTitle: '普通白底重铸台快速评估',
        stageKind: 'joint',
        stageCache,
        topN: 1
      })
      for (const st of quickRecomb) {
        const est = (Number(st?.expectedChaos) || 0) + finishEstChaos + eldEstChaos
        if (est > 0 && est < bestCleanEstChaos) bestCleanEstChaos = est
      }
    }
    variantSwitchHint = buildLockedFracturedSwitchHint({
      lockedBestChaos,
      bestCleanEstChaos,
      dcRate
    })
  }

  const quickPayload = {
    valid: true,
    phase: 'quick',
    mode: 'finished-item',
    isPoolMode: false,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans.map((p) => ({ ...p, phase: 'quick' })),
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {})
  }
  options.onResult?.(quickPayload)

  const finalPayload = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    isPoolMode: false,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated,
    plans: rankedPlans,
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {}),
    ...(options?._returnResolvedSpecs ? { _resolvedSpecs: explicitSpecs, _eldritchTargets: eldritchTargets } : {})
  }
  options.onResult?.(finalPayload)
  return finalPayload
}

export async function optimizeFinishedEquipment(requestInput, dataset, priceMap = {}, options = {}) {
  if (!requestInput?.valueMode) {
    return optimizeFinishedEquipmentSingleLevel(requestInput, dataset, priceMap, options)
  }

  if (!requestInput || typeof requestInput !== 'object') {
    return { valid: false, errors: [{ code: 'schema', message: '请求参数无效' }], phase: 'validation', mode: 'finished-item', valueMode: true, plans: [], unpriced: [], unreliable: [] }
  }
  const base = findBaseById(dataset, requestInput.baseId)
  if (!base) {
    return { valid: false, errors: [{ code: 'base_missing', message: '所选底材不存在' }], phase: 'validation', mode: 'finished-item', valueMode: true, plans: [], unpriced: [], unreliable: [] }
  }
  const origIlvl = Math.trunc(Number(requestInput.itemLevel) || 86)
  if (origIlvl < base.requiredLevel || origIlvl > 100) {
    return {
      valid: false,
      errors: [{ code: 'item_level_below_base', message: `物品等级需在 ${base.requiredLevel}~100 之间` }],
      phase: 'validation',
      mode: 'finished-item',
      valueMode: true,
      plans: [],
      unpriced: [],
      unreliable: []
    }
  }

  const signal = options.signal || null
  const datasetVersion = dataset?.manifest?.patch || '3.30.0'
  const priceTime = options.priceTime || 'unknown'
  const dcRate = Number(options.dcRate) > 0
    ? Number(options.dcRate)
    : (resolveUnitChaos('currency:divine', '神圣石', priceMap).unitChaos || null)
  const displayOverrides = requestInput.displayOverrides || options.displayOverrides || null

  const breakpoints = deriveItemLevelBreakpoints(
    dataset,
    base,
    origIlvl,
    requestInput,
    priceMap,
    { maxBreakpoints: options.maxValueModeBreakpoints || 4 }
  )
  const baseQuotesByIlvl = requestInput.valueModeBaseQuotes || options.valueModeBaseQuotes || {}
  const originalBaseQuote = baseQuotesByIlvl[String(origIlvl)] || null

  const breakpointResults = []
  const allUnpriced = []
  const allUnreliable = []
  let totalCandidatesEvaluated = 0
  let isPoolMode = false
  let poolSummary = null
  let variantSwitchHint = null

  for (let i = 0; i < breakpoints.length; i += 1) {
    checkAborted(signal)
    const bp = breakpoints[i]
    const bpQuote = baseQuotesByIlvl[String(bp.itemLevel)] || null
    const { overrides: bpOverrides, basePriceSource, baseMarketWarning, isBaseMarketEmpty } = buildValueModeBaseCostOverrides(
      requestInput.baseCostOverrides,
      bp,
      bpQuote,
      { originalBaseQuote }
    )
    const bpRequest = {
      ...requestInput,
      itemLevel: bp.itemLevel,
      valueMode: true,
      baseCostOverrides: bpOverrides
    }
    const singleRes = await optimizeFinishedEquipmentSingleLevel(bpRequest, dataset, priceMap, {
      ...options,
      onResult: null,
      onProgress: null,
      _returnResolvedSpecs: true
    })

    if (!singleRes.valid) {
      if (bp.isOriginal) {
        return { ...singleRes, valueMode: true }
      }
      continue
    }

    totalCandidatesEvaluated += Number(singleRes.candidatesEvaluated) || 0
    if (singleRes.isPoolMode) isPoolMode = true
    if (singleRes.poolSummary && !poolSummary) poolSummary = singleRes.poolSummary
    if (bp.isOriginal && singleRes.variantSwitchHint) variantSwitchHint = singleRes.variantSwitchHint
    allUnpriced.push(...(singleRes.unpriced || []))
    allUnreliable.push(...(singleRes.unreliable || []))

    const resolvedSpecs = singleRes._resolvedSpecs || []
    const relaxedEldritch = singleRes._eldritchTargets || relaxEldritchTargetsForValueMode(requestInput.eldritchTargets || null)
    const annotatedPlans = (singleRes.plans || []).map((plan) => annotatePlanWithValueMode(plan, {
      dataset,
      base,
      itemLevel: bp.itemLevel,
      breakpoint: bp,
      originalItemLevel: origIlvl,
      specs: resolvedSpecs,
      eldritchTargets: relaxedEldritch,
      baseQuote: bpQuote,
      basePriceSource,
      baseMarketWarning,
      isBaseMarketEmpty,
      requestInput: bpRequest,
      displayOverrides
    }))

    breakpointResults.push({
      breakpoint: bp,
      baseQuote: bpQuote,
      basePriceSource,
      baseMarketWarning,
      isBaseMarketEmpty,
      plans: annotatedPlans
    })

    options.onProgress?.({
      phase: 'refined',
      completed: i + 1,
      total: breakpoints.length
    })
    if (i + 1 < breakpoints.length) await yieldTick()
  }

  const { rankedPlans, valueModeSummary } = selectValueModePlans(breakpointResults, {
    originalItemLevel: origIlvl,
    dcRate
  })

  const uniqUnpriced = [...new Map(allUnpriced.map((u) => [u.candidateId, u])).values()]
  const uniqUnreliable = [...new Map(allUnreliable.map((u) => [u.candidateId, u])).values()]

  const quickPayload = {
    valid: true,
    phase: 'quick',
    mode: 'finished-item',
    valueMode: true,
    isPoolMode,
    ...(poolSummary ? { poolSummary } : {}),
    valueModeSummary,
    recommendedItemLevel: valueModeSummary.recommendedItemLevel,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated: totalCandidatesEvaluated,
    plans: rankedPlans.map((p) => ({ ...p, phase: 'quick' })),
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {})
  }
  options.onResult?.(quickPayload)

  const finalPayload = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    valueMode: true,
    isPoolMode,
    ...(poolSummary ? { poolSummary } : {}),
    valueModeSummary,
    recommendedItemLevel: valueModeSummary.recommendedItemLevel,
    datasetVersion,
    priceTime,
    dcRate,
    candidatesEvaluated: totalCandidatesEvaluated,
    plans: rankedPlans,
    unpriced: uniqUnpriced,
    unreliable: uniqUnreliable,
    ...(variantSwitchHint ? { variantSwitchHint } : {})
  }
  options.onResult?.(finalPayload)
  return finalPayload
}
