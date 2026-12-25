import {
  BENCH_META_CRAFTS,
  addRandomAffix,
  bucketModifierFamilies,
  foulbornTierFilter,
  pickWeighted,
  rebuildMetaState,
  rollAffixCount,
  rolledAffix
} from '../actionProviders.js'
import {
  clearMutableAffixes,
  createEligibleModifierTierResolver,
  effectiveLockedCount,
  eligibleModifierTiers,
  mutableAffixes,
  removeAffix,
  resolveProtectedAffixSet
} from '../craftState.js'
import { findTierById } from '../datasetIndex.js'
import { ELDRITCH_ITEM_CLASSES } from '../eldritchRules.js'
import { translateAffixTextToCn } from './displayLocalizer.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { BENCH_SUPPORTED_ITEM_CLASSES, craftedOptionMatchesBase } from '../variantRules.js'
import {
  affixSatisfiesTargetSpec,
  createFastRng,
  entrySatisfiesTargetSpec,
  evaluateResistanceSwapOption,
  exactVeiledThreeChoiceProbability,
  findOptimalBenchBlockForSlam,
  findOptimalBenchBlockForUnveil,
  priceCostList,
  resolve330MetaCraftCost,
  resolveUnitChaos,
  scaleCosts,
  solveLinearSystem,
  solveOptimalAnnulmentRescue,
  sumCosts
} from './stageEvaluators.js'
import {
  EXACT_DP_CROSS_SIDE_LIMIT,
  EXACT_DP_SINGLE_SIDE_LIMIT,
  hasActiveOptionalPools,
  reduceGoalSpecByAffixes
} from './goalSpec.js'

const encodeStateKey = (mask, s, p) => mask * 64 + s * 8 + p
const decodeP = (key) => key % 8
const decodeS = (key) => Math.floor(key / 8) % 8
const decodeMask = (key) => Math.floor(key / 64)

/**
 * Checks whether a base item supports Crafting Bench explicit/meta modifiers.
 * Jewels and Abyss Jewels do NOT support bench crafts or meta-mods in PoE 1.
 */
export function baseSupportsBenchCrafts(base) {
  if (!base) return false
  return craftedOptionMatchesBase({ itemClasses: BENCH_SUPPORTED_ITEM_CLASSES }, base)
}

export function baseSupportsEldritch(base, variant) {
  if (!base || !ELDRITCH_ITEM_CLASSES.includes(base.itemClass)) return false
  if (variant?.kind === 'influenced' || variant?.kind === 'synthesized') return false
  if (variant?.influences?.length) return false
  return true
}

/**
 * Exact PoE 1 affix-count distribution for rare items.
 * 6-mod equipment: 4 (8/12), 5 (3/12), 6 (1/12).
 * 4-mod jewels:    3 (0.65), 4 (0.35).
 */
export function rareAffixCountDistribution(maxTotal) {
  if (maxTotal <= 4) {
    return [
      { count: 3, prob: 0.65 },
      { count: 4, prob: 0.35 }
    ]
  }
  return [
    { count: 4, prob: 8 / 12 },
    { count: 5, prob: 3 / 12 },
    { count: 6, prob: 1 / 12 }
  ]
}

/**
 * Computes exact expected remaining non-target weight E[W_rem(k)] after drawing
 * k = 0, 1, ..., maxK non-target ModGroups sequentially without replacement
 * (size-biased Wallenius sampling: P(pick i) = w_i / W_remaining).
 *
 * - Exact O(n) closed form for k = 0, 1, 2 (covers all prefix/suffix draw states on PoE 1 3P/3S items).
 * - Exact O(n^2) closed form for k = 3 (n <= 64) with Wallenius exponential-tilting fallback for larger k/n.
 * - Strictly conserved within [sum of smallest (n - k) groups, sum of largest (n - k) groups],
 *   preventing heavy-tail linear-subtraction underflow to zero when non-target groups remain.
 */
export function computeExactRemainingJunkWeights(groupWeights = [], maxDraws = 6) {
  const sorted = groupWeights.filter((w) => Number.isFinite(w) && w > 0).sort((a, b) => b - a)
  const n = sorted.length
  if (n === 0) return [0]

  const maxK = Math.min(n, Math.max(1, maxDraws))
  const remW = new Array(maxK + 1).fill(0)

  let sumW = 0
  let sumW2 = 0
  for (let i = 0; i < n; i += 1) {
    const w = sorted[i]
    sumW += w
    sumW2 += w * w
  }

  const prefixSum = new Array(n + 1).fill(0)
  for (let i = 0; i < n; i += 1) {
    prefixSum[i + 1] = prefixSum[i] + sorted[i]
  }
  const minRemFor = (k) => (k >= n ? 0 : sumW - prefixSum[k])
  const maxRemFor = (k) => (k >= n ? 0 : prefixSum[n - k])

  remW[0] = sumW

  if (maxK >= 1) {
    if (n <= 1) {
      remW[1] = 0
    } else {
      const e1 = sumW - sumW2 / sumW
      remW[1] = Math.max(minRemFor(1), Math.min(maxRemFor(1), e1))
    }
  }

  if (maxK >= 2) {
    if (n <= 2) {
      remW[2] = 0
    } else {
      let e2 = 0
      for (let i = 0; i < n; i += 1) {
        const wi = sorted[i]
        const s1 = sumW - wi
        if (!(s1 > 0)) continue
        const remAfter2 = s1 - (sumW2 - wi * wi) / s1
        e2 += (wi / sumW) * remAfter2
      }
      remW[2] = Math.max(minRemFor(2), Math.min(maxRemFor(2), e2))
    }
  }

  for (let k = 3; k <= maxK; k += 1) {
    if (k >= n) {
      remW[k] = 0
      continue
    }
    const minRem = minRemFor(k)
    const maxRem = maxRemFor(k)
    if (k === 3 && n <= 64) {
      let e3 = 0
      for (let i = 0; i < n; i += 1) {
        const wi = sorted[i]
        const s1 = sumW - wi
        if (!(s1 > 0)) continue
        const pi = wi / sumW
        const s2After1 = sumW2 - wi * wi
        for (let j = 0; j < n; j += 1) {
          if (j === i) continue
          const wj = sorted[j]
          const s2 = s1 - wj
          if (!(s2 > 0)) continue
          const remAfter3 = s2 - (s2After1 - wj * wj) / s2
          e3 += pi * (wj / s1) * remAfter3
        }
      }
      remW[3] = Math.max(minRem, Math.min(maxRem, e3))
    } else {
      let lo = 0
      let hi = 1 / Math.max(1e-12, sorted[n - 1])
      while (hi < 1e12) {
        let drawn = 0
        for (let i = 0; i < n; i += 1) drawn += 1 - Math.exp(-hi * sorted[i])
        if (drawn >= k) break
        hi *= 2
      }
      for (let iter = 0; iter < 40; iter += 1) {
        const mid = 0.5 * (lo + hi)
        let drawn = 0
        for (let i = 0; i < n; i += 1) drawn += 1 - Math.exp(-mid * sorted[i])
        if (drawn < k) lo = mid
        else hi = mid
      }
      const t = 0.5 * (lo + hi)
      let eRem = 0
      for (let i = 0; i < n; i += 1) eRem += sorted[i] * Math.exp(-t * sorted[i])
      remW[k] = Math.max(minRem, Math.min(maxRem, eRem))
    }
  }

  return remW
}

function remainingJunkWeight(poolStats, side, junkCount) {
  const table = poolStats.remJunkW[side]
  if (!table || junkCount < 0 || junkCount >= table.length) return 0
  return table[junkCount]
}

/**
 * Summarizes a raw eligible pool into per-side total weights, group counts,
 * exact without-replacement remaining non-target weight tables (heavy-tail safe),
 * and exact target-group & target-hit weights.
 */
function analyzePoolForTargets(rawPool, targetSpecs, occupiedGroups, resSwapPlan = null) {
  const k = targetSpecs.length
  const groupInfo = new Map()

  for (const entry of rawPool) {
    const w = Math.max(0, Number(entry.weight) || 0)
    if (!(w > 0)) continue
    const gid = entry.modifier.groupId
    if (occupiedGroups.has(gid)) continue
    const side = entry.modifier.affixType === 'prefix' ? 0 : 1
    let info = groupInfo.get(gid)
    if (!info) {
      info = {
        groupId: gid,
        side,
        totalW: 0,
        targetIdx: -1,
        hitW: 0,
        swapElement: null
      }
      groupInfo.set(gid, info)
    }
    info.totalW += w

    for (let i = 0; i < k; i += 1) {
      const spec = targetSpecs[i]
      if (entry.modifier.affixType !== spec.affixType) continue
      if (entry.modifier.groupId === spec.groupId) {
        info.targetIdx = i
        if (entrySatisfiesTargetSpec(entry.modifier, entry.tier, spec)) {
          info.hitW += w
        }
      } else if (resSwapPlan?.applicable && resSwapPlan.targetSpec === spec) {
        const sib = resSwapPlan.siblings.find((s) => s.modifier.groupId === gid)
        if (sib) {
          info.targetIdx = i
          info.swapElement = sib.element
          if (sib.eligibleTierIds.has(entry.tier.id)) {
            info.hitW += w
          }
        }
      }
    }
  }

  // Group weights per side
  let totalPrefixW = 0
  let totalSuffixW = 0
  let nonTargetPrefixW = 0
  let nonTargetSuffixW = 0
  let nonTargetPrefixW2 = 0
  let nonTargetSuffixW2 = 0
  const nonTargetPrefixWeights = []
  const nonTargetSuffixWeights = []

  // Per target index: list of matching groups (1 normally, or up to 3 when resSwapPlan pools fire/cold/lightning!)
  const targetGroups = Array.from({ length: k }, () => [])

  for (const info of groupInfo.values()) {
    if (info.side === 0) totalPrefixW += info.totalW
    else totalSuffixW += info.totalW

    if (info.targetIdx >= 0) {
      targetGroups[info.targetIdx].push(info)
    } else {
      if (info.side === 0) {
        nonTargetPrefixW += info.totalW
        nonTargetPrefixW2 += info.totalW * info.totalW
        nonTargetPrefixWeights.push(info.totalW)
      } else {
        nonTargetSuffixW += info.totalW
        nonTargetSuffixW2 += info.totalW * info.totalW
        nonTargetSuffixWeights.push(info.totalW)
      }
    }
  }

  const nonTargetPrefixCount = nonTargetPrefixWeights.length
  const nonTargetSuffixCount = nonTargetSuffixWeights.length

  // Expected weight of first randomly drawn non-target group (kept for diagnostics)
  const expectedJunkGroupW = [
    nonTargetPrefixW > 0 ? nonTargetPrefixW2 / nonTargetPrefixW : 0,
    nonTargetSuffixW > 0 ? nonTargetSuffixW2 / nonTargetSuffixW : 0
  ]

  // Exact heavy-tail conserved remaining non-target weights after k = 0, 1, 2, ... draws without replacement
  const remJunkW = [
    computeExactRemainingJunkWeights(nonTargetPrefixWeights),
    computeExactRemainingJunkWeights(nonTargetSuffixWeights)
  ]

  // Summarize each target index:
  // If resSwapPlan pools 3 resistance groups, separate target's own ModGroup from sibling ModGroups
  // so low-tier own resistance permanently blocks Harvest conversion (strict PoE 1 rule!).
  const targetMeta = targetSpecs.map((spec, i) => {
    const groups = targetGroups[i]
    const ownGroups = groups.filter((g) => !g.swapElement)
    const sibGroups = groups.filter((g) => Boolean(g.swapElement))
    const totalGroupW = groups.reduce((s, g) => s + g.totalW, 0)
    const totalHitW = groups.reduce((s, g) => s + g.hitW, 0)
    const ownGroupW = ownGroups.reduce((s, g) => s + g.totalW, 0)
    const ownHitW = ownGroups.reduce((s, g) => s + g.hitW, 0)
    const sibTotalW = sibGroups.reduce((s, g) => s + g.totalW, 0)
    const sibHitW = sibGroups.reduce((s, g) => s + g.hitW, 0)
    const swapHitByElement = new Map()
    for (const g of sibGroups) {
      if (g.hitW > 0) {
        swapHitByElement.set(g.swapElement, (swapHitByElement.get(g.swapElement) || 0) + g.hitW)
      }
    }
    const avgGroupW = totalGroupW > 0
      ? groups.reduce((s, g) => s + g.totalW * g.totalW, 0) / totalGroupW
      : 0
    return {
      side: spec.affixType === 'prefix' ? 0 : 1,
      groupCount: groups.length,
      totalGroupW,
      totalHitW,
      ownGroupW,
      ownHitW,
      directHitW: ownHitW,
      sibCount: sibGroups.length,
      sibTotalW,
      sibHitW,
      swapHitByElement,
      avgGroupW,
      isPooled: sibGroups.length > 0
    }
  })

  return {
    totalW: [totalPrefixW, totalSuffixW],
    nonTargetW: [nonTargetPrefixW, nonTargetSuffixW],
    nonTargetCount: [nonTargetPrefixCount, nonTargetSuffixCount],
    expectedJunkGroupW,
    remJunkW,
    targetMeta
  }
}

/**
 * Exact analytical forward DP for rolling a rare item with 4/5/6 (or 3/4 for jewels) affixes,
 * accounting for:
 * - Fixed (fractured / locked / guaranteed) prefixes & suffixes
 * - Optional Harvest guaranteed-tag first draw (`tagPool`)
 * - Combined prefix+suffix pool when both sides have open slots, single-side pool when one side is full
 * - Without-replacement ModGroup removal (exact for target groups, size-biased mean for junk groups)
 * - Optional resistance swap pooling (fire/cold/lightning merged)
 *
 * Returns exact:
 * - pHitClean: probability of hitting all targets AND meeting (reqOpenP, reqOpenS)
 * - blockedOutcomes: array of { prob, lackingSide, helpfulJunk, neutralJunk, vulnerableTargets }
 * - hitSideCounts: exact distribution of { p, s, prob } conditioned on hitting all targets (critical for Stage 1 -> Stage 2!)
 * - fullSecondSideMissProb: probability of missing targets AND filling the target side (critical for Stage 2 lock bricking!)
 */
export function computeExactRareRollDistribution({
  basePrefixes = [],
  baseSuffixes = [],
  maxP = 3,
  maxS = 3,
  mainPool = [],
  targetSpecs = [],
  goalSpec = null,
  guaranteedAffix = null,
  tagPool = null,
  reqOpenP = 0,
  reqOpenS = 0,
  resSwapPlan = null,
  benchSpecs = [],
  opportunisticBenchSpecs = []
}) {
  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    return computeExactPoolRareRollDistribution({
      basePrefixes,
      baseSuffixes,
      maxP,
      maxS,
      mainPool,
      goalSpec,
      guaranteedAffix,
      tagPool,
      reqOpenP,
      reqOpenS,
      resSwapPlan,
      benchSpecs,
      opportunisticBenchSpecs
    })
  }
  if (!targetSpecs?.length && goalSpec?.requiredSpecs?.length) {
    targetSpecs = goalSpec.requiredSpecs
  }
  const initP = basePrefixes.length + (guaranteedAffix?.affixType === 'prefix' ? 1 : 0)
  const initS = baseSuffixes.length + (guaranteedAffix?.affixType === 'suffix' ? 1 : 0)
  if (initP > maxP || initS > maxS) {
    return {
      pHitClean: 0,
      pHitTotal: 0,
      blockedOutcomes: [],
      hitSlotDist: [],
      missFullPProb: 0,
      missFullSProb: 0,
      missBothFullProb: 0,
      swapSharesByElement: new Map()
    }
  }

  const occupied = new Set()
  for (const a of basePrefixes) occupied.add(a.groupId)
  for (const a of baseSuffixes) occupied.add(a.groupId)
  if (guaranteedAffix) {
    if (occupied.has(guaranteedAffix.groupId)) {
      return {
        pHitClean: 0,
        pHitTotal: 0,
        blockedOutcomes: [],
        hitSlotDist: [],
        missFullPProb: 0,
        missFullSProb: 0,
        swapSharesByElement: new Map()
      }
    }
    occupied.add(guaranteedAffix.groupId)
  }

  // Separate targets already satisfied by basePrefixes/baseSuffixes/guaranteedAffix vs still needed
  const remainingTargets = []
  const preHitFixedP = []
  const preHitFixedS = []

  const existingAll = [
    ...basePrefixes.map((a) => ({ ...a, _isFrac: Boolean(a.fractured) })),
    ...baseSuffixes.map((a) => ({ ...a, _isFrac: Boolean(a.fractured) })),
    ...(guaranteedAffix ? [{ ...guaranteedAffix, _isFrac: false }] : [])
  ]

  for (const spec of targetSpecs) {
    const matched = existingAll.find((a) => {
      if (a._modifier && a._tier) return entrySatisfiesTargetSpec(a._modifier, a._tier, spec)
      return a.goalId === spec.goalId && a.affixType === spec.affixType
    })
    if (matched) {
      if (spec.affixType === 'prefix') preHitFixedP.push(matched)
      else preHitFixedS.push(matched)
    } else {
      remainingTargets.push(spec)
    }
  }

  const k = remainingTargets.length
  const fullMask = (1 << k) - 1
  const mainStats = analyzePoolForTargets(mainPool, remainingTargets, occupied, resSwapPlan)
  const tagStats = tagPool ? analyzePoolForTargets(tagPool, remainingTargets, occupied, resSwapPlan) : null

  // Check feasibility: every non-opportunistic target must have positive hit weight,
  // and at most 1 opportunistic bench-craftable target may have 0 roll weight (it will be bench-crafted!).
  const oppBenchSet = new Set(opportunisticBenchSpecs || [])
  let unrollableOppCount = 0
  for (let i = 0; i < k; i += 1) {
    const canMain = mainStats.targetMeta[i].totalHitW > 0
    const canTag = tagStats ? tagStats.targetMeta[i].totalHitW > 0 : false
    if (!canMain && !canTag) {
      if (oppBenchSet.has(remainingTargets[i])) {
        unrollableOppCount += 1
        if (unrollableOppCount <= 1) continue
      }
      return {
        pHitClean: 0,
        pHitTotal: 0,
        blockedOutcomes: [],
        hitSlotDist: [],
        missFullPProb: 0,
        missFullSProb: 0,
        swapSharesByElement: new Map(),
        benchFinishShares: new Map()
      }
    }
  }

  // Mixed-radix state encoding per target:
  // - Non-pooled target i (radix 3): 0 = unseen, 1 = hit, 2 = burned (low tier occupies ModGroup)
  // - Pooled resistance target swapIdx (radix 15 = ownState * 5 + sibCode):
  //     ownState: 0 = own unseen, 1 = own HIT (forever satisfied, 0 swap cost), 2 = own BURNED (forever blocks Harvest conversion!)
  //     sibCode:  0 = (used 0, hit 0), 1 = (used 1, hit 0), 2 = (used 2, hit 0), 3 = (used 1, hit 1), 4 = (used 2, hit 1)
  const swapIdx = resSwapPlan?.applicable
    ? remainingTargets.findIndex((s) => s === resSwapPlan.targetSpec)
    : -1
  const pooledTargetIdx = (swapIdx >= 0 && (mainStats.targetMeta[swapIdx].isPooled || tagStats?.targetMeta[swapIdx]?.isPooled))
    ? swapIdx
    : -1
  const maxSibCount = pooledTargetIdx >= 0
    ? Math.max(mainStats.targetMeta[pooledTargetIdx].sibCount, tagStats?.targetMeta[pooledTargetIdx]?.sibCount || 0)
    : 0

  const radices = remainingTargets.map((_, i) => (i === pooledTargetIdx ? 15 : 3))
  const strides = [1]
  for (let i = 0; i < k; i += 1) strides.push(strides[i] * radices[i])

  const getDigit = (mask, i) => Math.floor(mask / strides[i]) % radices[i]
  const setDigit = (mask, i, val) => mask + (val - getDigit(mask, i)) * strides[i]

  const SIB_USED = [0, 1, 2, 1, 2]
  const SIB_HIT = [0, 0, 0, 1, 1]
  const SIB_ADD_MISS = [1, 2, 2, 4, 4]
  const SIB_ADD_HIT = [3, 4, 4, 4, 4]

  const isTargetSatisfiedDigit = (i, d) => {
    if (i !== pooledTargetIdx) return d === 1
    const ownState = Math.floor(d / 5)
    const sibCode = d % 5
    return ownState === 1 || (ownState === 0 && SIB_HIT[sibCode] === 1)
  }

  const isTargetOpenForBench = (i, d) => {
    if (i !== pooledTargetIdx) return d === 0
    return Math.floor(d / 5) === 0
  }

  // Evaluates whether `mask` satisfies all targets (either all naturally, or missing at most 1 open opportunistic bench target!).
  // Returns { ok, benchIdx: -1 (natural all-hit) | j (bench craft remainingTargets[j]) }
  const evalMaskGoal = (mask) => {
    let missingIdx = -1
    for (let i = 0; i < k; i += 1) {
      const d = getDigit(mask, i)
      if (!isTargetSatisfiedDigit(i, d)) {
        if (missingIdx >= 0) return { ok: false, benchIdx: -1 }
        if (!oppBenchSet.has(remainingTargets[i]) || !isTargetOpenForBench(i, d)) {
          return { ok: false, benchIdx: -1 }
        }
        missingIdx = i
      }
    }
    return { ok: true, benchIdx: missingIdx }
  }

  const isAllHit = (mask) => evalMaskGoal(mask).ok

  // Helper to perform 1 random draw from `poolStats`
  const stepDraw = (distMap, poolStats) => {
    const next = new Map()
    const addProb = (key, p) => {
      if (!(p > 1e-18)) return
      next.set(key, (next.get(key) || 0) + p)
    }

    for (const [key, prob] of distMap) {
      const p = decodeP(key)
      const s = decodeS(key)
      const mask = decodeMask(key)
      const canP = p < maxP
      const canS = s < maxS
      if (!canP && !canS) {
        addProb(key, prob)
        continue
      }

      // Compute exact count of drawn target-group affixes on each side
      let targetDrawnP = 0
      let targetDrawnS = 0
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        if (d === 0) continue
        const tm = poolStats.targetMeta[i]
        const drawnCount = i === pooledTargetIdx
          ? ((Math.floor(d / 5) > 0 ? 1 : 0) + SIB_USED[d % 5])
          : 1
        if (tm.side === 0) targetDrawnP += drawnCount
        else targetDrawnS += drawnCount
      }

      const junkP = Math.max(0, (p - initP) - targetDrawnP)
      const junkS = Math.max(0, (s - initS) - targetDrawnS)

      // Remaining available non-target junk weight per side (heavy-tail conserved exact without-replacement expectation!)
      const remJunkP = canP ? remainingJunkWeight(poolStats, 0, junkP) : 0
      const remJunkS = canS ? remainingJunkWeight(poolStats, 1, junkS) : 0

      // Remaining active target-pool weights (exact for own vs remaining siblings)
      let remTargetP = 0
      let remTargetS = 0
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        const tm = poolStats.targetMeta[i]
        if (tm.side === 0 && !canP) continue
        if (tm.side === 1 && !canS) continue
        let wAdd = 0
        if (i !== pooledTargetIdx) {
          if (d === 0) wAdd = tm.totalGroupW
        } else {
          const ownState = Math.floor(d / 5)
          const sibUsed = SIB_USED[d % 5]
          if (ownState === 0) wAdd += tm.ownGroupW
          if (tm.sibCount > 0 && tm.sibTotalW > 0) {
            const remSibs = Math.max(0, tm.sibCount - sibUsed)
            if (remSibs > 0) wAdd += tm.sibTotalW * (remSibs / tm.sibCount)
          }
        }
        if (tm.side === 0) remTargetP += wAdd
        else remTargetS += wAdd
      }

      const totalRemW = remJunkP + remJunkS + remTargetP + remTargetS
      if (!(totalRemW > 0)) {
        addProb(key, prob)
        continue
      }

      // 1) Pure non-target junk transitions
      if (canP && remJunkP > 0) {
        addProb(encodeStateKey(mask, s, p + 1), prob * (remJunkP / totalRemW))
      }
      if (canS && remJunkS > 0) {
        addProb(encodeStateKey(mask, s + 1, p), prob * (remJunkS / totalRemW))
      }

      // 2) Target-group transitions
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        const tm = poolStats.targetMeta[i]
        if (tm.side === 0 && !canP) continue
        if (tm.side === 1 && !canS) continue
        const nextP = tm.side === 0 ? p + 1 : p
        const nextS = tm.side === 1 ? s + 1 : s

        if (i !== pooledTargetIdx) {
          if (d !== 0 || !(tm.totalGroupW > 0)) continue
          const hitW = tm.totalHitW
          const missW = Math.max(0, tm.totalGroupW - hitW)
          if (hitW > 0) {
            const nextMask = setDigit(mask, i, 1)
            addProb(encodeStateKey(nextMask, nextS, nextP), prob * (hitW / totalRemW))
          }
          if (missW > 0) {
            const nextMask = setDigit(mask, i, 2)
            addProb(encodeStateKey(nextMask, nextS, nextP), prob * (missW / totalRemW))
          }
          continue
        }

        // Pooled resistance target i (strict PoE 1 own-group occupation semantics!)
        const ownState = Math.floor(d / 5)
        const sibCode = d % 5
        const sibUsed = SIB_USED[sibCode]

        // 2a) Drawing target's OWN resistance group (possible whenever ownState === 0)
        if (ownState === 0 && tm.ownGroupW > 0) {
          const ownHitW = tm.ownHitW
          const ownMissW = Math.max(0, tm.ownGroupW - ownHitW)
          if (ownHitW > 0) {
            const nextMask = setDigit(mask, i, 1 * 5 + sibCode)
            addProb(encodeStateKey(nextMask, nextS, nextP), prob * (ownHitW / totalRemW))
          }
          if (ownMissW > 0) {
            // Low-tier own resistance permanently occupies target's ModGroup -> blocks ALL sibling conversions!
            const nextMask = setDigit(mask, i, 2 * 5 + sibCode)
            addProb(encodeStateKey(nextMask, nextS, nextP), prob * (ownMissW / totalRemW))
          }
        }

        // 2b) Drawing one of the remaining sibling resistance groups
        if (tm.sibCount > 0 && tm.sibTotalW > 0) {
          const remSibs = Math.max(0, tm.sibCount - sibUsed)
          if (remSibs > 0) {
            const scale = remSibs / tm.sibCount
            const curSibW = tm.sibTotalW * scale
            if (ownState === 0 && SIB_HIT[sibCode] === 0) {
              const curSibHitW = tm.sibHitW * scale
              const curSibMissW = Math.max(0, curSibW - curSibHitW)
              if (curSibHitW > 0) {
                const nextMask = setDigit(mask, i, 0 * 5 + SIB_ADD_HIT[sibCode])
                addProb(encodeStateKey(nextMask, nextS, nextP), prob * (curSibHitW / totalRemW))
              }
              if (curSibMissW > 0) {
                const nextMask = setDigit(mask, i, 0 * 5 + SIB_ADD_MISS[sibCode])
                addProb(encodeStateKey(nextMask, nextS, nextP), prob * (curSibMissW / totalRemW))
              }
            } else {
              // Own already hit/burned, or already have a qualifying sibling: drawing another sibling only consumes a sibling slot
              const nextSibCode = SIB_ADD_MISS[sibCode]
              const nextMask = setDigit(mask, i, ownState * 5 + nextSibCode)
              addProb(encodeStateKey(nextMask, nextS, nextP), prob * (curSibW / totalRemW))
            }
          }
        }
      }
    }
    return next
  }

  // Initial state before random draws
  let currentDist = new Map()
  currentDist.set(encodeStateKey(0, initS, initP), 1)

  // If Harvest guaranteed tagPool exists, perform 1 guaranteed tag draw first
  let tagSwapHitDist = null
  if (tagStats) {
    currentDist = stepDraw(currentDist, tagStats)
    if (pooledTargetIdx >= 0 && tagStats.targetMeta[pooledTargetIdx].sibHitW > 0) {
      tagSwapHitDist = new Map()
      const remDist = new Map()
      for (const [key, prob] of currentDist) {
        const d = getDigit(decodeMask(key), pooledTargetIdx)
        if (Math.floor(d / 5) === 0 && SIB_HIT[d % 5] === 1) tagSwapHitDist.set(key, prob)
        else remDist.set(key, prob)
      }
      currentDist = remDist
    }
  }

  // Accumulate final distribution weighted by PoE's 4/5/6 (or 3/4) target affix count distribution
  const countDist = rareAffixCountDistribution(maxP + maxS)
  const finalDist = new Map()
  const finalTagSwapHitDist = tagSwapHitDist ? new Map() : null
  const maxTargetCount = Math.max(...countDist.map((c) => c.count))
  const startTotal = initP + initS + (tagStats ? 1 : 0)

  const addToMap = (targetMap, dist, weight) => {
    for (const [key, prob] of dist) {
      const wProb = prob * weight
      if (wProb > 1e-18) {
        targetMap.set(key, (targetMap.get(key) || 0) + wProb)
      }
    }
  }

  for (const entry of countDist) {
    if (entry.count <= startTotal) {
      addToMap(finalDist, currentDist, entry.prob)
      if (tagSwapHitDist) {
        addToMap(finalDist, tagSwapHitDist, entry.prob)
        addToMap(finalTagSwapHitDist, tagSwapHitDist, entry.prob)
      }
    }
  }

  for (let total = startTotal + 1; total <= maxTargetCount; total += 1) {
    currentDist = stepDraw(currentDist, mainStats)
    if (tagSwapHitDist) tagSwapHitDist = stepDraw(tagSwapHitDist, mainStats)
    const matched = countDist.find((c) => c.count === total)
    if (matched) {
      addToMap(finalDist, currentDist, matched.prob)
      if (tagSwapHitDist) {
        addToMap(finalDist, tagSwapHitDist, matched.prob)
        addToMap(finalTagSwapHitDist, tagSwapHitDist, matched.prob)
      }
    }
  }

  // Aggregate exact metrics from finalDist (isAllHit already defined above with strict P0-1 own-resistance semantics!)
  const targetPCount = targetSpecs.filter((s) => s.affixType === 'prefix').length
  const targetSCount = targetSpecs.filter((s) => s.affixType === 'suffix').length
  const fracPCount = basePrefixes.filter((a) => a.fractured).length
  const fracSCount = baseSuffixes.filter((a) => a.fractured).length
  const fracTargetPCount = preHitFixedP.filter((a) => a._isFrac).length
  const fracTargetSCount = preHitFixedS.filter((a) => a._isFrac).length
  const preHitFixedPGroupSet = new Set(preHitFixedP.map((a) => a.groupId))
  const preHitFixedSGroupSet = new Set(preHitFixedS.map((a) => a.groupId))
  // Locked Stage-1 non-fractured targets passed via basePrefixes/baseSuffixes (NOT removable junk!)
  const lockedBaseNonFracP = basePrefixes.filter((a) => !a.fractured && !preHitFixedPGroupSet.has(a.groupId)).length
  const lockedBaseNonFracS = baseSuffixes.filter((a) => !a.fractured && !preHitFixedSGroupSet.has(a.groupId)).length

  // Precompute natural low-tier ModGroup conflict statistics for finish bench crafts
  // (Rolling a lower-tier natural mod in a bench craft's ModGroup blocks finishing on the bench!)
  const benchConflictInfos = []
  if (benchSpecs?.length) {
    const targetGroupSet = new Set(targetSpecs.map((s) => s.groupId))
    for (const bs of benchSpecs) {
      if (!bs?.groupId || occupied.has(bs.groupId) || targetGroupSet.has(bs.groupId)) continue
      const side = bs.affixType === 'prefix' ? 0 : 1
      let grpW = 0
      let lowW = 0
      for (const entry of mainPool) {
        if (entry.modifier.groupId !== bs.groupId) continue
        if ((entry.modifier.affixType === 'prefix' ? 0 : 1) !== side) continue
        const w = Math.max(0, Number(entry.weight) || 0)
        if (!(w > 0)) continue
        grpW += w
        if (!entrySatisfiesTargetSpec(entry.modifier, entry.tier, bs)) {
          lowW += w
        }
      }
      if (grpW > 0 && lowW > 0) {
        benchConflictInfos.push({ side, grpW, lowRatio: lowW / grpW })
      }
    }
  }

  const probNoBenchConflict = (junkP, junkS) => {
    if (!benchConflictInfos.length) return 1
    let ok = 1
    for (const info of benchConflictInfos) {
      const m = info.side === 0 ? junkP : junkS
      if (m <= 0) continue
      if (!(mainStats.nonTargetW[info.side] > 0)) continue
      let pNotDrawn = 1
      for (let j = 0; j < m; j += 1) {
        const remW = remainingJunkWeight(mainStats, info.side, j)
        if (!(remW > 0)) break
        const denom = Math.max(info.grpW, remW)
        pNotDrawn *= Math.max(0, 1 - info.grpW / denom)
      }
      const pConflict = (1 - pNotDrawn) * info.lowRatio
      ok *= Math.max(0, 1 - pConflict)
    }
    return ok
  }

  let pHitClean = 0
  let pHitTotal = 0
  let missFullPProb = 0
  let missFullSProb = 0
  let missBothFullProb = 0
  let missNeedOpenPProb = 0
  let missNeedOpenSProb = 0
  let missFullPAndNeedOpenSProb = 0
  let missFullSAndNeedOpenPProb = 0
  const blockedMap = new Map()
  const hitSlotMap = new Map()
  const benchFinishWeightByIdx = new Map()

  for (const [key, prob] of finalDist) {
    const p = decodeP(key)
    const s = decodeS(key)
    const mask = decodeMask(key)

    const goal = evalMaskGoal(mask)
    if (!goal.ok) {
      const fullP = p >= maxP
      const fullS = s >= maxS
      const lackOpenP = reqOpenP > 0 && (maxP - p) < reqOpenP
      const lackOpenS = reqOpenS > 0 && (maxS - s) < reqOpenS
      if (fullP) missFullPProb += prob
      if (fullS) missFullSProb += prob
      if (fullP && fullS) missBothFullProb += prob
      if (lackOpenP) missNeedOpenPProb += prob
      if (lackOpenS) missNeedOpenSProb += prob
      if (fullP && lackOpenS) missFullPAndNeedOpenSProb += prob
      if (fullS && lackOpenP) missFullSAndNeedOpenPProb += prob
      continue
    }

    const benchSpec = goal.benchIdx >= 0 ? remainingTargets[goal.benchIdx] : null
    const natHitTargetP = targetPCount - (benchSpec?.affixType === 'prefix' ? 1 : 0)
    const natHitTargetS = targetSCount - (benchSpec?.affixType === 'suffix' ? 1 : 0)

    const junkPForConflict = Math.max(0, p - natHitTargetP - lockedBaseNonFracP - Math.max(0, fracPCount - fracTargetPCount))
    const junkSForConflict = Math.max(0, s - natHitTargetS - lockedBaseNonFracS - Math.max(0, fracSCount - fracTargetSCount))
    const effProb = prob * probNoBenchConflict(junkPForConflict, junkSForConflict)
    if (!(effProb > 1e-18)) continue

    pHitTotal += effProb
    if (goal.benchIdx >= 0) {
      benchFinishWeightByIdx.set(goal.benchIdx, (benchFinishWeightByIdx.get(goal.benchIdx) || 0) + effProb)
    }
    const slotKey = `${p}:${s}`
    hitSlotMap.set(slotKey, (hitSlotMap.get(slotKey) || 0) + effProb)

    const effReqOpenP = reqOpenP + (benchSpec?.affixType === 'prefix' ? 1 : 0)
    const effReqOpenS = reqOpenS + (benchSpec?.affixType === 'suffix' ? 1 : 0)
    const openP = maxP - p
    const openS = maxS - s
    if (openP >= effReqOpenP && openS >= effReqOpenS) {
      pHitClean += effProb
      continue
    }

    // Blocked by missing open slot(s)
    const needP = openP < effReqOpenP
    const needS = openS < effReqOpenS
    if (needP && needS) continue

    const lackingSide = needP ? 'prefix' : 'suffix'
    const vulnOnP = Math.max(0, natHitTargetP - fracTargetPCount) + lockedBaseNonFracP
    const vulnOnS = Math.max(0, natHitTargetS - fracTargetSCount) + lockedBaseNonFracS
    const nonFracP = Math.max(0, p - fracPCount)
    const nonFracS = Math.max(0, s - fracSCount)
    const junkOnP = Math.max(0, nonFracP - vulnOnP)
    const junkOnS = Math.max(0, nonFracS - vulnOnS)

    const helpfulJunk = lackingSide === 'prefix' ? junkOnP : junkOnS
    const neutralJunk = lackingSide === 'prefix' ? junkOnS : junkOnP
    const vulnLacking = lackingSide === 'prefix' ? vulnOnP : vulnOnS
    const vulnOther = lackingSide === 'prefix' ? vulnOnS : vulnOnP
    const neededRemovals = lackingSide === 'prefix' ? (effReqOpenP - openP) : (effReqOpenS - openS)
    if (helpfulJunk < neededRemovals || neededRemovals <= 0) continue

    const bKey = `${lackingSide}:${helpfulJunk}:${neutralJunk}:${vulnLacking}:${vulnOther}:${neededRemovals}`
    const prev = blockedMap.get(bKey)
    if (prev) {
      prev.prob += effProb
    } else {
      blockedMap.set(bKey, {
        prob: effProb,
        lackingSide,
        helpfulJunk,
        neutralJunk,
        vulnerableLacking: vulnLacking,
        vulnerableTargets: vulnLacking + vulnOther,
        neededRemovals
      })
    }
  }

  // Exact conditional swap share when resSwapPlan is active:
  // ONLY outcomes where ownState === 0 && sibHit === 1 require Harvest conversion (ownState === 1 is a direct hit with 0 swap cost!).
  const swapSharesByElement = new Map()
  if (pooledTargetIdx >= 0 && pHitTotal > 0) {
    const tm = mainStats.targetMeta[pooledTargetIdx]
    const tagTm = tagStats?.targetMeta[pooledTargetIdx]
    let pHitAllRaw = 0
    let pHitSwapAll = 0
    let pHitSwapFromTag = 0
    for (const [key, prob] of finalDist) {
      const mask = decodeMask(key)
      if (!isAllHit(mask)) continue
      pHitAllRaw += prob
      const d = getDigit(mask, pooledTargetIdx)
      if (Math.floor(d / 5) === 0 && SIB_HIT[d % 5] === 1) {
        pHitSwapAll += prob
      }
    }
    if (finalTagSwapHitDist) {
      for (const [key, prob] of finalTagSwapHitDist) {
        const mask = decodeMask(key)
        if (!isAllHit(mask)) continue
        const d = getDigit(mask, pooledTargetIdx)
        if (Math.floor(d / 5) === 0 && SIB_HIT[d % 5] === 1) {
          pHitSwapFromTag += prob
        }
      }
    }
    const fracSwapTotal = pHitAllRaw > 0 ? Math.max(0, Math.min(1, pHitSwapAll / pHitAllRaw)) : 0
    if (fracSwapTotal > 1e-12) {
      const fracSwapTag = pHitSwapAll > 0 ? Math.max(0, Math.min(1, pHitSwapFromTag / pHitSwapAll)) : 0
      const fracSwapMain = 1 - fracSwapTag
      const allEls = new Set([
        ...(tagTm ? tagTm.swapHitByElement.keys() : []),
        ...tm.swapHitByElement.keys()
      ])
      for (const el of allEls) {
        const tagShare = tagTm && tagTm.sibHitW > 0 ? (tagTm.swapHitByElement.get(el) || 0) / tagTm.sibHitW : 0
        const mainShare = tm.sibHitW > 0 ? (tm.swapHitByElement.get(el) || 0) / tm.sibHitW : 0
        const combined = fracSwapTotal * (fracSwapTag * tagShare + fracSwapMain * mainShare)
        if (combined > 1e-12) {
          swapSharesByElement.set(el, combined)
        }
      }
    }
  }

  const hitSlotDist = [...hitSlotMap.entries()].map(([slotKey, prob]) => {
    const [p, s] = slotKey.split(':').map(Number)
    return { p, s, prob, condProb: pHitTotal > 0 ? prob / pHitTotal : 0 }
  })

  const benchFinishShares = new Map()
  if (pHitTotal > 0) {
    for (const [idx, w] of benchFinishWeightByIdx.entries()) {
      const spec = remainingTargets[idx]
      if (spec) benchFinishShares.set(spec, w / pHitTotal)
    }
  }

  return {
    pHitClean,
    pHitTotal,
    blockedOutcomes: [...blockedMap.values()],
    hitSlotDist,
    missFullPProb,
    missFullSProb,
    missBothFullProb,
    missNeedOpenPProb,
    missNeedOpenSProb,
    missFullPAndNeedOpenSProb,
    missFullSAndNeedOpenPProb,
    swapSharesByElement,
    benchFinishShares
  }
}

/**
 * Computes exact (u=0,1,2) and Wallenius exponential-tilted (u>=3) remaining total & hit weights
 * for a bucket of ModGroups drawn without replacement with size-biased probabilities P(i) = W_i / sum(W).
 */
function computeWalleniusBucketTables(items = [], maxDraws = 6) {
  const valid = items.filter((x) => Number(x.totalW) > 0)
  const m = valid.length
  if (m === 0) return { remTotalW: [0], remHitW: [0], size: 0 }

  const maxU = Math.min(m, Math.max(1, maxDraws))
  const weights = valid.map((x) => Number(x.totalW))
  const hits = valid.map((x) => Math.min(Number(x.totalW), Math.max(0, Number(x.hitW) || 0)))
  const remTotalW = computeExactRemainingJunkWeights(weights, maxU)
  const remHitW = new Array(maxU + 1).fill(0)

  let sumW = 0
  let sumH = 0
  for (let i = 0; i < m; i += 1) {
    sumW += weights[i]
    sumH += hits[i]
  }
  remHitW[0] = sumH

  if (maxU >= 1) {
    if (m <= 1) {
      remHitW[1] = 0
    } else {
      let e1 = 0
      for (let i = 0; i < m; i += 1) {
        e1 += (weights[i] / sumW) * (sumH - hits[i])
      }
      remHitW[1] = Math.max(0, Math.min(remTotalW[1], e1))
    }
  }

  if (maxU >= 2) {
    if (m <= 2) {
      remHitW[2] = 0
    } else {
      let e2 = 0
      for (let i = 0; i < m; i += 1) {
        const wi = weights[i]
        const s1 = sumW - wi
        if (!(s1 > 0)) continue
        const pi = wi / sumW
        const hAfter1 = sumH - hits[i]
        for (let j = 0; j < m; j += 1) {
          if (j === i) continue
          e2 += pi * (weights[j] / s1) * (hAfter1 - hits[j])
        }
      }
      remHitW[2] = Math.max(0, Math.min(remTotalW[2], e2))
    }
  }

  for (let u = 3; u <= maxU; u += 1) {
    if (u >= m) {
      remHitW[u] = 0
      continue
    }
    const minW = Math.min(...weights)
    let lo = 0
    let hi = 1 / Math.max(1e-12, minW)
    while (hi < 1e12) {
      let drawn = 0
      for (let i = 0; i < m; i += 1) drawn += 1 - Math.exp(-hi * weights[i])
      if (drawn >= u) break
      hi *= 2
    }
    for (let iter = 0; iter < 40; iter += 1) {
      const mid = 0.5 * (lo + hi)
      let drawn = 0
      for (let i = 0; i < m; i += 1) drawn += 1 - Math.exp(-mid * weights[i])
      if (drawn < u) lo = mid
      else hi = mid
    }
    const t = 0.5 * (lo + hi)
    let eH = 0
    for (let i = 0; i < m; i += 1) eH += hits[i] * Math.exp(-t * weights[i])
    remHitW[u] = Math.max(0, Math.min(remTotalW[u], eH))
  }

  return { remTotalW, remHitW, size: m }
}

/**
 * Partitions a large pool (N = 9..12) into 2~3 homogeneous buckets by (hitRatio, log(groupW)),
 * eliminating heterogeneous-weight single-state compression bias!
 */
function partitionPoolIntoWalleniusBuckets(slotList, maxBuckets = 3) {
  const rollable = slotList.filter((s) => s.totalW > 0)
  const unrollable = slotList.filter((s) => !(s.totalW > 0))
  const n = rollable.length
  if (n === 0) return unrollable.length ? [unrollable] : []

  // Allow up to `maxBuckets` (default 3) whenever n >= 2 so small/medium pools with
  // sharp fossil/tier weight heterogeneity (e.g. 10x Lucent Mana vs 1x Life) never get
  // forced into a single mixed bucket!
  const B = Math.min(maxBuckets, n)
  if (B <= 1) {
    return unrollable.length ? [rollable, unrollable] : [rollable]
  }

  // Sort by hitRatio ascending, tie-break by log(totalW) descending
  const sorted = [...rollable].sort((a, b) => {
    const qa = a.totalW > 0 ? a.hitW / a.totalW : 0
    const qb = b.totalW > 0 ? b.hitW / b.totalW : 0
    if (Math.abs(qa - qb) > 1e-6) return qa - qb
    return b.totalW - a.totalW
  })

  // Feature vector per slot: weighted (hitRatio, scaled log10 weight)
  const logWs = sorted.map((s) => Math.log10(Math.max(1, s.totalW)))
  const minLogW = Math.min(...logWs)
  const maxLogW = Math.max(...logWs)
  const logSpan = Math.max(1e-6, maxLogW - minLogW)
  const feats = sorted.map((s, idx) => ({
    q: s.totalW > 0 ? s.hitW / s.totalW : 0,
    lw: (logWs[idx] - minLogW) / logSpan
  }))

  const sse = (start, end) => {
    const len = end - start
    if (len <= 1) return 0
    let mq = 0
    let mlw = 0
    for (let i = start; i < end; i += 1) {
      mq += feats[i].q
      mlw += feats[i].lw
    }
    mq /= len
    mlw /= len
    let err = 0
    for (let i = start; i < end; i += 1) {
      const dq = feats[i].q - mq
      const dlw = feats[i].lw - mlw
      err += dq * dq + 0.35 * dlw * dlw
    }
    return err
  }

  let bestBuckets = null
  let bestCost = Infinity

  if (B === 2) {
    for (let s1 = 1; s1 < n; s1 += 1) {
      const cost = sse(0, s1) + sse(s1, n)
      if (cost < bestCost) {
        bestCost = cost
        bestBuckets = [sorted.slice(0, s1), sorted.slice(s1)]
      }
    }
  } else {
    for (let s1 = 1; s1 < n - 1; s1 += 1) {
      const c1 = sse(0, s1)
      for (let s2 = s1 + 1; s2 < n; s2 += 1) {
        const cost = c1 + sse(s1, s2) + sse(s2, n)
        if (cost < bestCost) {
          bestCost = cost
          bestBuckets = [sorted.slice(0, s1), sorted.slice(s1, s2), sorted.slice(s2)]
        }
      }
    }
  }

  const out = bestBuckets || [sorted]
  if (unrollable.length) out.push(unrollable)
  return out
}

/**
 * Exact / High-Precision Wallenius-Bucketed Rare Roll Distribution for Match-Pool `goalSpec`.
 * - Merges same-groupId specs inside a pool into a single ModGroup slot (union `hitW`, zero double counting).
 * - Uses 100% exact without-replacement sparse DP + pool absorption folding when remaining `r + N <= 8` (single-side) or `<= 7` (cross-side).
 * - Uses 2~3 bucket Wallenius size-biased exact compression for larger pools (`9..12`).
 * - Supports multi-pool, dynamic bench completion ("缺什么补什么" with exact `benchFinishShares`), and annul/eldritch rescue!
 */
export function computeExactPoolRareRollDistribution({
  basePrefixes = [],
  baseSuffixes = [],
  maxP = 3,
  maxS = 3,
  mainPool = [],
  goalSpec,
  guaranteedAffix = null,
  tagPool = null,
  reqOpenP = 0,
  reqOpenS = 0,
  resSwapPlan = null,
  benchSpecs = [],
  opportunisticBenchSpecs = []
}) {
  const emptyResult = () => ({
    pHitClean: 0,
    pHitTotal: 0,
    blockedOutcomes: [],
    hitSlotDist: [],
    missFullPProb: 0,
    missFullSProb: 0,
    missBothFullProb: 0,
    missNeedOpenPProb: 0,
    missNeedOpenSProb: 0,
    missFullPAndNeedOpenSProb: 0,
    missFullSAndNeedOpenPProb: 0,
    swapSharesByElement: new Map(),
    swapSharesByPair: new Map(),
    benchFinishShares: new Map(),
    usedWalleniusBuckets: false
  })

  const initP = basePrefixes.length + (guaranteedAffix?.affixType === 'prefix' ? 1 : 0)
  const initS = baseSuffixes.length + (guaranteedAffix?.affixType === 'suffix' ? 1 : 0)
  if (initP > maxP || initS > maxS) return emptyResult()

  const occupied = new Set()
  for (const a of basePrefixes) occupied.add(a.groupId)
  for (const a of baseSuffixes) occupied.add(a.groupId)
  if (guaranteedAffix) {
    if (occupied.has(guaranteedAffix.groupId)) return emptyResult()
    occupied.add(guaranteedAffix.groupId)
  }

  const existingAll = [
    ...basePrefixes.map((a) => ({ ...a, _isFrac: Boolean(a.fractured) })),
    ...baseSuffixes.map((a) => ({ ...a, _isFrac: Boolean(a.fractured) })),
    ...(guaranteedAffix ? [{ ...guaranteedAffix, _isFrac: false }] : [])
  ]

  const reduced = reduceGoalSpecByAffixes(goalSpec, existingAll)
  if (!reduced.feasible || !reduced.remainingGoalSpec) return emptyResult()

  const remGoal = reduced.remainingGoalSpec
  const remRequired = remGoal.requiredSpecs || []
  const activePools = (remGoal.pools || []).filter((p) => Number(p?.optionalMinCount) > 0)

  // If pre-satisfied affixes already fulfilled all optional pools, delegate to exact non-pool DP!
  // IMPORTANT: Include every target spec already satisfied by `existingAll` (especially non-fractured `guaranteedAffix`
  // like Essence!) so `computeExactRareRollDistribution` accurately counts them in `vulnerableTargets` during Annul rescue!
  if (activePools.length === 0) {
    const satisfiedPreSpecs = []
    const usedForPreMatch = new Set()
    const matchesExisting = (a, sp) => (
      a._modifier && a._tier
        ? entrySatisfiesTargetSpec(a._modifier, a._tier, sp)
        : (a.goalId === sp.goalId && a.affixType === sp.affixType)
    )
    for (const req of goalSpec.requiredSpecs || []) {
      const hit = existingAll.find((a) => !usedForPreMatch.has(a) && matchesExisting(a, req))
      if (hit) {
        usedForPreMatch.add(hit)
        satisfiedPreSpecs.push(req)
      }
    }
    for (const pool of goalSpec.pools || []) {
      let need = Math.max(0, Number(pool.optionalMinCount) || 0)
      const matchedGids = new Set()
      for (const a of existingAll) {
        if (need <= 0 || usedForPreMatch.has(a)) continue
        if (a.affixType && a.affixType !== pool.side) continue
        if (matchedGids.has(a.groupId)) continue
        const sp = (pool.specs || []).find((s) => matchesExisting(a, s))
        if (sp) {
          usedForPreMatch.add(a)
          matchedGids.add(a.groupId)
          satisfiedPreSpecs.push(sp)
          need -= 1
        }
      }
    }
    return computeExactRareRollDistribution({
      basePrefixes,
      baseSuffixes,
      maxP,
      maxS,
      mainPool,
      targetSpecs: [...remRequired, ...satisfiedPreSpecs],
      guaranteedAffix,
      tagPool,
      reqOpenP,
      reqOpenS,
      resSwapPlan,
      benchSpecs,
      opportunisticBenchSpecs
    })
  }

  const oppBenchSet = new Set(opportunisticBenchSpecs || [])

  // Build unique ModGroup slots: first `r` required slots, then deduplicated optional pool group slots
  const slots = []
  const r = remRequired.length
  for (let i = 0; i < r; i += 1) {
    const sp = remRequired[i]
    slots.push({
      kind: 'req',
      side: sp.affixType === 'prefix' ? 0 : 1,
      groupId: sp.groupId,
      specs: [sp],
      poolIndices: [],
      benchSpecs: oppBenchSet.has(sp) && sp.qualifyingBenchOption ? [sp] : []
    })
  }

  const poolSlotKeyToIdx = new Map()
  const poolSlotIdxs = activePools.map(() => [])
  let hasCrossPoolOverlap = false

  for (let pi = 0; pi < activePools.length; pi += 1) {
    const pool = activePools[pi]
    const sideNum = pool.side === 'prefix' ? 0 : 1
    for (const sp of pool.specs || []) {
      const slotKey = `${sideNum}:${sp.groupId}`
      let si = poolSlotKeyToIdx.get(slotKey)
      if (si === undefined) {
        si = slots.length
        poolSlotKeyToIdx.set(slotKey, si)
        slots.push({
          kind: 'pool',
          side: sideNum,
          groupId: sp.groupId,
          specs: [sp],
          poolIndices: [pi],
          benchSpecs: oppBenchSet.has(sp) && sp.qualifyingBenchOption ? [sp] : []
        })
        poolSlotIdxs[pi].push(si)
      } else {
        const existingSlot = slots[si]
        if (!existingSlot.specs.includes(sp)) existingSlot.specs.push(sp)
        if (!existingSlot.poolIndices.includes(pi)) {
          existingSlot.poolIndices.push(pi)
          poolSlotIdxs[pi].push(si)
          hasCrossPoolOverlap = true
        }
        if (oppBenchSet.has(sp) && sp.qualifyingBenchOption && !existingSlot.benchSpecs.includes(sp)) {
          existingSlot.benchSpecs.push(sp)
          existingSlot.benchSpecs.sort(
            (a, b) => (a.qualifyingBenchOption?.chaosCost ?? Infinity) - (b.qualifyingBenchOption?.chaosCost ?? Infinity)
          )
        }
      }
    }
  }

  const numBaseSlots = slots.length
  // P1-7#4: 匹配池语义层接入花园抗性互换（将未在池内的外部兄弟元素抗性作为独立追踪槽位）
  const activePoolResSwap = (() => {
    if (!resSwapPlan?.applicable || !Array.isArray(resSwapPlan.siblings) || !resSwapPlan.siblings.length) return null
    const swapTargetSpecs = Array.isArray(resSwapPlan.targetSpecs) && resSwapPlan.targetSpecs.length
      ? resSwapPlan.targetSpecs
      : (resSwapPlan.targetSpec ? [resSwapPlan.targetSpec] : [])
    const targetSlotEntries = []
    for (let si = 0; si < numBaseSlots; si += 1) {
      for (const sp of swapTargetSpecs) {
        if (slots[si].specs.includes(sp)) {
          targetSlotEntries.push({ slotIdx: si, spec: sp })
          break
        }
      }
    }
    if (!targetSlotEntries.length) return null
    const existingKeys = new Set(slots.map((s) => `${s.side}:${s.groupId}`))
    const validSiblings = []
    for (const sib of resSwapPlan.siblings) {
      if (!sib?.modifier?.groupId || occupied.has(sib.modifier.groupId)) continue
      const sideNum = sib.modifier.affixType === 'prefix' ? 0 : 1
      const gKey = `${sideNum}:${sib.modifier.groupId}`
      if (existingKeys.has(gKey)) continue
      const targetsForSib = targetSlotEntries
        .map(({ slotIdx, spec }) => {
          const tInfo = Array.isArray(sib.targets)
            ? sib.targets.find((t) => t.targetSpec === spec)
            : (resSwapPlan.targetSpec === spec ? sib : null)
          if (!tInfo) return null
          return {
            targetSlotIdx: slotIdx,
            targetSpec: spec,
            targetElement: tInfo.targetElement || resSwapPlan.targetElement || '',
            eligibleTierIds: new Set(tInfo.eligibleTierIds || sib.eligibleTierIds || []),
            convertCostChaos: Number(tInfo.convertCostChaos ?? sib.convertCostChaos) || 0
          }
        })
        .filter(Boolean)
        .sort((a, b) => a.convertCostChaos - b.convertCostChaos)
      if (targetsForSib.length > 0) {
        // 混合阶级门槛检测（如 T1 火抗 + T4 冰抗）：严禁用并集将 T4 兄弟越权转入 T1 目标！
        // 计算所有关联目标的阶级交集（strictTierIds：可转任意目标）与仅满足低阶目标的差集（looseOnlyTierIds）。
        const unionTierIds = new Set()
        for (const t of targetsForSib) {
          for (const tid of t.eligibleTierIds) unionTierIds.add(tid)
        }
        let strictTierIds = new Set(targetsForSib[0].eligibleTierIds)
        for (let ti = 1; ti < targetsForSib.length; ti += 1) {
          const nextSet = new Set()
          for (const tid of strictTierIds) {
            if (targetsForSib[ti].eligibleTierIds.has(tid)) nextSet.add(tid)
          }
          strictTierIds = nextSet
        }
        const looseOnlyTierIds = new Set()
        for (const tid of unionTierIds) {
          if (!strictTierIds.has(tid)) looseOnlyTierIds.add(tid)
        }
        const hasSplitTiers = targetsForSib.length > 1 && looseOnlyTierIds.size > 0
        for (const t of targetsForSib) {
          t.requiresStrictTier = hasSplitTiers && ![...looseOnlyTierIds].some((tid) => t.eligibleTierIds.has(tid))
        }
        validSiblings.push({ sib, sideNum, targetsForSib, unionTierIds, strictTierIds, looseOnlyTierIds, hasSplitTiers })
      }
    }
    if (!validSiblings.length) return null
    const distinctWithSwap = new Set([...slots.map((s) => s.side), ...validSiblings.map((v) => v.sideNum)])
    const limit = distinctWithSwap.size <= 1 ? EXACT_DP_SINGLE_SIDE_LIMIT : EXACT_DP_CROSS_SIDE_LIMIT
    if (numBaseSlots + validSiblings.length > limit) return null
    const sibSlotEntries = []
    for (const vs of validSiblings) {
      const si = slots.length
      slots.push({
        kind: 'res-swap-sib',
        side: vs.sideNum,
        groupId: vs.sib.modifier.groupId,
        specs: [],
        poolIndices: [],
        benchSpecs: [],
        sibling: vs.sib,
        swapTargets: vs.targetsForSib,
        unionTierIds: vs.unionTierIds,
        strictTierIds: vs.strictTierIds,
        looseOnlyTierIds: vs.looseOnlyTierIds,
        hasSplitTiers: vs.hasSplitTiers
      })
      sibSlotEntries.push({ slotIdx: si, element: vs.sib.element, targets: vs.targetsForSib, hasSplitTiers: vs.hasSplitTiers })
    }
    return { sibSlotEntries, targetSlotEntries }
  })()

  const numSlots = slots.length
  const slotByKey = new Map()
  for (let si = 0; si < numSlots; si += 1) {
    slotByKey.set(`${slots[si].side}:${slots[si].groupId}`, si)
  }

  const analyzePoolForSlots = (rawPool) => {
    const groupInfo = new Map()
    for (const entry of rawPool) {
      const w = Math.max(0, Number(entry.weight) || 0)
      if (!(w > 0)) continue
      const gid = entry.modifier.groupId
      if (occupied.has(gid)) continue
      const side = entry.modifier.affixType === 'prefix' ? 0 : 1
      const gKey = `${side}:${gid}`
      let info = groupInfo.get(gKey)
      if (!info) {
        const si = slotByKey.has(gKey) ? slotByKey.get(gKey) : -1
        info = { groupId: gid, side, totalW: 0, slotIdx: si, hitW: 0, lowHitW: 0 }
        groupInfo.set(gKey, info)
      }
      info.totalW += w
      if (info.slotIdx >= 0) {
        const slot = slots[info.slotIdx]
        if (slot.kind === 'res-swap-sib') {
          if (slot.hasSplitTiers) {
            if (slot.strictTierIds?.has(entry.tier.id)) info.hitW += w
            else if (slot.looseOnlyTierIds?.has(entry.tier.id)) info.lowHitW += w
          } else if (slot.unionTierIds?.has(entry.tier.id)) {
            info.hitW += w
          }
        } else if (slot.specs.some((sp) => entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
          info.hitW += w
        }
      }
    }

    const nonTargetWeights = [[], []]
    const slotMeta = slots.map((s) => ({ side: s.side, totalW: 0, hitW: 0, lowHitW: 0 }))
    for (const info of groupInfo.values()) {
      if (info.slotIdx >= 0) {
        slotMeta[info.slotIdx].totalW += info.totalW
        slotMeta[info.slotIdx].hitW += info.hitW
        slotMeta[info.slotIdx].lowHitW += info.lowHitW
      } else {
        nonTargetWeights[info.side].push(info.totalW)
      }
    }

    const nonTargetW = [
      nonTargetWeights[0].reduce((a, b) => a + b, 0),
      nonTargetWeights[1].reduce((a, b) => a + b, 0)
    ]
    const remJunkW = [
      computeExactRemainingJunkWeights(nonTargetWeights[0]),
      computeExactRemainingJunkWeights(nonTargetWeights[1])
    ]
    return { slotMeta, nonTargetW, remJunkW }
  }

  const mainStats = analyzePoolForSlots(mainPool)
  const tagStats = tagPool ? analyzePoolForSlots(tagPool) : null

  // Feasibility check (allowing at most 1 unrollable opportunistic bench shortfall total)
  const slotCanHitViaSwap = (slotIdx) => {
    if (!activePoolResSwap) return false
    return activePoolResSwap.sibSlotEntries.some((se) => {
      const target = se.targets.find((t) => t.targetSlotIdx === slotIdx)
      if (!target) return false
      const mainMeta = mainStats.slotMeta[se.slotIdx]
      const tagMeta = tagStats ? tagStats.slotMeta[se.slotIdx] : null
      const strictHit = (mainMeta.hitW > 0) || Boolean(tagMeta && tagMeta.hitW > 0)
      if (strictHit) return true
      if (!target.requiresStrictTier) {
        return (mainMeta.lowHitW > 0) || Boolean(tagMeta && tagMeta.lowHitW > 0)
      }
      return false
    })
  }
  let unrollableDeficit = 0
  for (let i = 0; i < r; i += 1) {
    const canRoll = mainStats.slotMeta[i].hitW > 0 || (tagStats ? tagStats.slotMeta[i].hitW > 0 : false) || slotCanHitViaSwap(i)
    if (!canRoll) {
      if (slots[i].benchSpecs.length > 0 && unrollableDeficit === 0) {
        unrollableDeficit += 1
      } else {
        return emptyResult()
      }
    }
  }
  for (let pi = 0; pi < activePools.length; pi += 1) {
    const pool = activePools[pi]
    let rollableCnt = 0
    let benchOnlyCnt = 0
    for (const si of poolSlotIdxs[pi]) {
      const canRoll = mainStats.slotMeta[si].hitW > 0 || (tagStats ? tagStats.slotMeta[si].hitW > 0 : false) || slotCanHitViaSwap(si)
      if (canRoll) rollableCnt += 1
      else if (slots[si].benchSpecs.length > 0) benchOnlyCnt += 1
    }
    if (rollableCnt < pool.optionalMinCount) {
      const needBench = pool.optionalMinCount - rollableCnt
      if (needBench === 1 && benchOnlyCnt >= 1 && unrollableDeficit === 0) {
        unrollableDeficit += 1
      } else {
        return emptyResult()
      }
    }
  }

  // Precompute bench conflict probability for fixed `benchSpecs`
  const benchConflictInfos = []
  if (benchSpecs?.length) {
    const trackedGroupSet = new Set(slots.map((s) => s.groupId))
    for (const bs of benchSpecs) {
      if (!bs?.groupId || occupied.has(bs.groupId) || trackedGroupSet.has(bs.groupId)) continue
      const side = bs.affixType === 'prefix' ? 0 : 1
      let grpW = 0
      let lowW = 0
      for (const entry of mainPool) {
        if (entry.modifier.groupId !== bs.groupId) continue
        if ((entry.modifier.affixType === 'prefix' ? 0 : 1) !== side) continue
        const w = Math.max(0, Number(entry.weight) || 0)
        if (!(w > 0)) continue
        grpW += w
        if (!entrySatisfiesTargetSpec(entry.modifier, entry.tier, bs)) lowW += w
      }
      if (grpW > 0 && lowW > 0) {
        benchConflictInfos.push({ side, grpW, lowRatio: lowW / grpW })
      }
    }
  }
  const probNoBenchConflict = (junkP, junkS) => {
    if (!benchConflictInfos.length) return 1
    let ok = 1
    for (const info of benchConflictInfos) {
      const m = info.side === 0 ? junkP : junkS
      if (m <= 0 || !(mainStats.nonTargetW[info.side] > 0)) continue
      let pNotDrawn = 1
      for (let j = 0; j < m; j += 1) {
        const remW = remainingJunkWeight(mainStats, info.side, j)
        if (!(remW > 0)) break
        const denom = Math.max(info.grpW, remW)
        pNotDrawn *= Math.max(0, 1 - info.grpW / denom)
      }
      ok *= Math.max(0, 1 - (1 - pNotDrawn) * info.lowRatio)
    }
    return ok
  }

  const fracPCount = basePrefixes.filter((a) => a.fractured).length
  const fracSCount = baseSuffixes.filter((a) => a.fractured).length
  const preSatP = existingAll.filter((a) => a.affixType === 'prefix' && (goalSpec.requiredSpecs || []).concat(goalSpec.pools.flatMap((p) => p.specs)).some((sp) => (a._modifier && a._tier ? entrySatisfiesTargetSpec(a._modifier, a._tier, sp) : a.goalId === sp.goalId)))
  const preSatS = existingAll.filter((a) => a.affixType === 'suffix' && (goalSpec.requiredSpecs || []).concat(goalSpec.pools.flatMap((p) => p.specs)).some((sp) => (a._modifier && a._tier ? entrySatisfiesTargetSpec(a._modifier, a._tier, sp) : a.goalId === sp.goalId)))
  const fracTargetPCount = preSatP.filter((a) => a._isFrac).length
  const fracTargetSCount = preSatS.filter((a) => a._isFrac).length
  const preSatPGroupSet = new Set(preSatP.map((a) => a.groupId))
  const preSatSGroupSet = new Set(preSatS.map((a) => a.groupId))
  const lockedBaseNonFracP = basePrefixes.filter((a) => !a.fractured && !preSatPGroupSet.has(a.groupId)).length
  const lockedBaseNonFracS = baseSuffixes.filter((a) => !a.fractured && !preSatSGroupSet.has(a.groupId)).length
  const targetSideSlotsP = goalSpec.sideRequiredSlots?.prefix ?? 0
  const targetSideSlotsS = goalSpec.sideRequiredSlots?.suffix ?? 0

  const countDist = rareAffixCountDistribution(maxP + maxS)
  const maxTargetCount = Math.max(...countDist.map((c) => c.count))
  const startTotal = initP + initS + (tagStats ? 1 : 0)

  const distinctSides = new Set(slots.map((s) => s.side))
  const isSingleSide = distinctSides.size <= 1
  const useExactSparseDP = (isSingleSide && numSlots <= EXACT_DP_SINGLE_SIDE_LIMIT)
    || (!isSingleSide && numSlots <= EXACT_DP_CROSS_SIDE_LIMIT)

  // =========================================================================
  // PATH A: 100% Exact Without-Replacement Sparse DP + Pool Absorption Folding
  // =========================================================================
  if (useExactSparseDP) {
    const slotRadices = slots.map((s) => (s.hasSplitTiers ? 4 : 3))
    const strides = [1]
    for (let i = 0; i < numSlots; i += 1) strides.push(strides[i] * slotRadices[i])
    const getDigit = (mask, i) => Math.floor(mask / strides[i]) % slotRadices[i]
    const setDigit = (mask, i, val) => mask + (val - getDigit(mask, i)) * strides[i]

    // Precompute Wallenius remaining group weights for each pool (used ONLY after pool is absorbed!)
    // 当启用匹配池转抗时禁用池折叠，严格保留目标抗性槽位 0(未出现) 与 2(低阶同组阻塞转抗) 的区别
    const canFoldPool = !hasCrossPoolOverlap && !activePoolResSwap
    const poolRemGroupWMain = activePools.map((_, pi) => {
      const ws = poolSlotIdxs[pi].map((si) => mainStats.slotMeta[si].totalW).filter((w) => w > 0)
      return computeExactRemainingJunkWeights(ws, ws.length)
    })
    const poolRemGroupWTag = tagStats
      ? activePools.map((_, pi) => {
          const ws = poolSlotIdxs[pi].map((si) => tagStats.slotMeta[si].totalW).filter((w) => w > 0)
          return computeExactRemainingJunkWeights(ws, ws.length)
        })
      : null

    // Fold any satisfied pool (hits >= K) into canonical [1..1 (K), 2..2 (used-K), 0..0] to collapse permutations!
    const canonicalizeMask = (mask) => {
      if (!canFoldPool) return mask
      let m = mask
      for (let pi = 0; pi < activePools.length; pi += 1) {
        const idxs = poolSlotIdxs[pi]
        const needK = activePools[pi].optionalMinCount
        let hits = 0
        let used = 0
        for (let k = 0; k < idxs.length; k += 1) {
          const d = getDigit(m, idxs[k])
          if (d === 1) {
            hits += 1
            used += 1
          } else if (d === 2) {
            used += 1
          }
        }
        if (hits >= needK) {
          const canonicalOnes = needK
          const canonicalTwos = Math.max(0, used - needK)
          for (let k = 0; k < idxs.length; k += 1) {
            const targetDigit = k < canonicalOnes ? 1 : (k < canonicalOnes + canonicalTwos ? 2 : 0)
            m = setDigit(m, idxs[k], targetDigit)
          }
        }
      }
      return m
    }

    // Evaluate multi-pool goal & dynamic bench completion on `mask` (direct match without resistance swap)
    const evalDirectMaskGoal = (mask) => {
      let missingReqIdx = -1
      for (let i = 0; i < r; i += 1) {
        const d = getDigit(mask, i)
        if (d !== 1) {
          if (missingReqIdx >= 0) return { ok: false, benchSpec: null }
          if (d !== 0 || !slots[i].benchSpecs.length) return { ok: false, benchSpec: null }
          missingReqIdx = i
        }
      }

      if (!hasCrossPoolOverlap) {
        let lackingPoolIdx = -1
        for (let pi = 0; pi < activePools.length; pi += 1) {
          const idxs = poolSlotIdxs[pi]
          let hits = 0
          for (let k = 0; k < idxs.length; k += 1) {
            if (getDigit(mask, idxs[k]) === 1) hits += 1
          }
          const def = Math.max(0, activePools[pi].optionalMinCount - hits)
          if (def === 0) continue
          if (def > 1 || missingReqIdx >= 0 || lackingPoolIdx >= 0) {
            return { ok: false, benchSpec: null }
          }
          lackingPoolIdx = pi
        }

        if (missingReqIdx < 0 && lackingPoolIdx < 0) {
          return { ok: true, benchSpec: null }
        }
        if (missingReqIdx >= 0) {
          return { ok: true, benchSpec: slots[missingReqIdx].benchSpecs[0] || null }
        }
        // Pick cheapest open (digit === 0) bench-craftable spec in lackingPoolIdx
        let bestBench = null
        for (const si of poolSlotIdxs[lackingPoolIdx]) {
          if (getDigit(mask, si) !== 0) continue
          const cand = slots[si].benchSpecs[0]
          if (!cand) continue
          if (!bestBench || (cand.qualifyingBenchOption?.chaosCost ?? Infinity) < (bestBench.qualifyingBenchOption?.chaosCost ?? Infinity)) {
            bestBench = cand
          }
        }
        return bestBench ? { ok: true, benchSpec: bestBench } : { ok: false, benchSpec: null }
      }

      // Cross-pool overlap case: exact tiny bipartite matching over hit pool slots (<= 3 per side)
      const hitPoolSlots = []
      for (let si = r; si < numBaseSlots; si += 1) {
        if (getDigit(mask, si) === 1) hitPoolSlots.push(si)
      }
      const reqK = activePools.map((p) => p.optionalMinCount)
      const counts = new Array(activePools.length).fill(0)
      let bestDef = Infinity
      let bestLackingPi = -1
      const dfsAssign = (pos) => {
        if (pos === hitPoolSlots.length) {
          let def = 0
          let lackPi = -1
          for (let pi = 0; pi < activePools.length; pi += 1) {
            const d = Math.max(0, reqK[pi] - counts[pi])
            def += d
            if (d > 0) lackPi = pi
          }
          if (def < bestDef) {
            bestDef = def
            bestLackingPi = lackPi
          }
          return
        }
        const si = hitPoolSlots[pos]
        for (const pi of slots[si].poolIndices) {
          if (counts[pi] >= reqK[pi]) continue
          counts[pi] += 1
          dfsAssign(pos + 1)
          counts[pi] -= 1
        }
        dfsAssign(pos + 1)
      }
      dfsAssign(0)
      const totalDef = (missingReqIdx >= 0 ? 1 : 0) + bestDef
      if (totalDef === 0) return { ok: true, benchSpec: null }
      if (totalDef > 1) return { ok: false, benchSpec: null }
      if (missingReqIdx >= 0) return { ok: true, benchSpec: slots[missingReqIdx].benchSpecs[0] || null }
      let bestBench = null
      for (const si of poolSlotIdxs[bestLackingPi]) {
        if (getDigit(mask, si) !== 0) continue
        const cand = slots[si].benchSpecs[0]
        if (!cand) continue
        if (!bestBench || (cand.qualifyingBenchOption?.chaosCost ?? Infinity) < (bestBench.qualifyingBenchOption?.chaosCost ?? Infinity)) {
          bestBench = cand
        }
      }
      return bestBench ? { ok: true, benchSpec: bestBench } : { ok: false, benchSpec: null }
    }

    const evalMaskGoal = (mask) => {
      const direct = evalDirectMaskGoal(mask)
      if (direct.ok && !direct.benchSpec) {
        return { ...direct, swapElement: null }
      }
      if (!activePoolResSwap) {
        return { ...direct, swapElement: null }
      }
      // 优先评估无工艺补位但只需 1 次花园转抗即可达标的组合（与 evaluateGoalSpec 语义严格对齐）
      // 当存在混合阶级门槛（hasSplitTiers）时：digit=1 可转任意目标，digit=3 严禁越权转入高阶目标！
      let bestSwapNoBench = null
      let bestSwapWithBench = null
      for (const se of activePoolResSwap.sibSlotEntries) {
        const dSib = getDigit(mask, se.slotIdx)
        if (dSib !== 1 && dSib !== 3) continue
        for (const t of se.targets) {
          if (dSib === 3 && t.requiresStrictTier) continue
          // 严格 PoE 1 规则：目标抗性词缀组必须为 0(未出现)，若为 2(低阶同组占位) 严禁转抗！
          if (getDigit(mask, t.targetSlotIdx) !== 0) continue
          const swappedMask = setDigit(mask, t.targetSlotIdx, 1)
          const res = evalDirectMaskGoal(swappedMask)
          if (!res.ok) continue
          const swapPair = t.targetElement ? `${se.element}->${t.targetElement}` : ''
          if (!res.benchSpec) {
            if (!bestSwapNoBench || t.convertCostChaos < bestSwapNoBench.cost) {
              bestSwapNoBench = { ok: true, benchSpec: null, swapElement: se.element, swapPair, cost: t.convertCostChaos }
            }
          } else if (!bestSwapWithBench || t.convertCostChaos < bestSwapWithBench.cost) {
            bestSwapWithBench = { ok: true, benchSpec: res.benchSpec, swapElement: se.element, swapPair, cost: t.convertCostChaos }
          }
        }
      }
      if (bestSwapNoBench) return { ok: true, benchSpec: null, swapElement: bestSwapNoBench.swapElement, swapPair: bestSwapNoBench.swapPair }
      if (direct.ok) return { ...direct, swapElement: null, swapPair: null }
      if (bestSwapWithBench) return { ok: true, benchSpec: bestSwapWithBench.benchSpec, swapElement: bestSwapWithBench.swapElement, swapPair: bestSwapWithBench.swapPair }
      return { ok: false, benchSpec: null, swapElement: null, swapPair: null }
    }

    const stepDraw = (distMap, poolStats, poolRemWTable) => {
      const next = new Map()
      const addProb = (key, p) => {
        if (!(p > 1e-18)) return
        next.set(key, (next.get(key) || 0) + p)
      }

      for (const [key, prob] of distMap) {
        const p = decodeP(key)
        const s = decodeS(key)
        const mask = decodeMask(key)
        const canP = p < maxP
        const canS = s < maxS
        if (!canP && !canS) {
          addProb(key, prob)
          continue
        }

        let targetDrawnP = 0
        let targetDrawnS = 0
        for (let si = 0; si < numSlots; si += 1) {
          if (getDigit(mask, si) === 0) continue
          if (slots[si].side === 0) targetDrawnP += 1
          else targetDrawnS += 1
        }

        const junkP = Math.max(0, (p - initP) - targetDrawnP)
        const junkS = Math.max(0, (s - initS) - targetDrawnS)
        const remJunkP = canP ? remainingJunkWeight(poolStats, 0, junkP) : 0
        const remJunkS = canS ? remainingJunkWeight(poolStats, 1, junkS) : 0

        // Check per-pool absorbed status
        const poolAbsorbed = new Array(activePools.length).fill(false)
        const poolUsedCnt = new Array(activePools.length).fill(0)
        if (canFoldPool) {
          for (let pi = 0; pi < activePools.length; pi += 1) {
            const idxs = poolSlotIdxs[pi]
            let hits = 0
            let used = 0
            for (let k = 0; k < idxs.length; k += 1) {
              const d = getDigit(mask, idxs[k])
              if (d === 1) { hits += 1; used += 1 }
              else if (d === 2) { used += 1 }
            }
            poolUsedCnt[pi] = used
            if (hits >= activePools[pi].optionalMinCount) poolAbsorbed[pi] = true
          }
        }

        let remTargetP = 0
        let remTargetS = 0
        // Required slots
        for (let i = 0; i < r; i += 1) {
          if (getDigit(mask, i) !== 0) continue
          const sm = poolStats.slotMeta[i]
          if (sm.side === 0 && !canP) continue
          if (sm.side === 1 && !canS) continue
          if (sm.side === 0) remTargetP += sm.totalW
          else remTargetS += sm.totalW
        }
        // Pool slots
        if (canFoldPool) {
          for (let pi = 0; pi < activePools.length; pi += 1) {
            const sideNum = activePools[pi].side === 'prefix' ? 0 : 1
            if ((sideNum === 0 && !canP) || (sideNum === 1 && !canS)) continue
            if (poolAbsorbed[pi]) {
              const tbl = poolRemWTable[pi]
              const used = poolUsedCnt[pi]
              const rw = (tbl && used < tbl.length) ? tbl[used] : 0
              if (sideNum === 0) remTargetP += rw
              else remTargetS += rw
            } else {
              for (const si of poolSlotIdxs[pi]) {
                if (getDigit(mask, si) !== 0) continue
                const w = poolStats.slotMeta[si].totalW
                if (sideNum === 0) remTargetP += w
                else remTargetS += w
              }
            }
          }
        } else {
          for (let si = r; si < numSlots; si += 1) {
            if (getDigit(mask, si) !== 0) continue
            const sm = poolStats.slotMeta[si]
            if (sm.side === 0 && !canP) continue
            if (sm.side === 1 && !canS) continue
            if (sm.side === 0) remTargetP += sm.totalW
            else remTargetS += sm.totalW
          }
        }

        const totalRemW = remJunkP + remJunkS + remTargetP + remTargetS
        if (!(totalRemW > 0)) {
          addProb(key, prob)
          continue
        }

        // 1) Junk transitions
        if (canP && remJunkP > 0) {
          addProb(encodeStateKey(mask, s, p + 1), prob * (remJunkP / totalRemW))
        }
        if (canS && remJunkS > 0) {
          addProb(encodeStateKey(mask, s + 1, p), prob * (remJunkS / totalRemW))
        }

        // 2) Required slot transitions
        for (let i = 0; i < r; i += 1) {
          if (getDigit(mask, i) !== 0) continue
          const sm = poolStats.slotMeta[i]
          if ((sm.side === 0 && !canP) || (sm.side === 1 && !canS) || !(sm.totalW > 0)) continue
          const nextP = sm.side === 0 ? p + 1 : p
          const nextS = sm.side === 1 ? s + 1 : s
          const hitW = sm.hitW
          const missW = Math.max(0, sm.totalW - hitW)
          if (hitW > 0) addProb(encodeStateKey(setDigit(mask, i, 1), nextS, nextP), prob * (hitW / totalRemW))
          if (missW > 0) addProb(encodeStateKey(setDigit(mask, i, 2), nextS, nextP), prob * (missW / totalRemW))
        }

        // 3) Pool slot transitions (with absorption folding once hits >= K)
        if (canFoldPool) {
          for (let pi = 0; pi < activePools.length; pi += 1) {
            const sideNum = activePools[pi].side === 'prefix' ? 0 : 1
            if ((sideNum === 0 && !canP) || (sideNum === 1 && !canS)) continue
            const nextP = sideNum === 0 ? p + 1 : p
            const nextS = sideNum === 1 ? s + 1 : s
            if (poolAbsorbed[pi]) {
              const tbl = poolRemWTable[pi]
              const used = poolUsedCnt[pi]
              const rw = (tbl && used < tbl.length) ? tbl[used] : 0
              if (rw > 0) {
                // Consume 1 unseen slot in canonicalized absorbed pool (set next 0 digit to 2)
                const idxs = poolSlotIdxs[pi]
                let nextMask = mask
                for (let k = 0; k < idxs.length; k += 1) {
                  if (getDigit(mask, idxs[k]) === 0) {
                    nextMask = setDigit(mask, idxs[k], 2)
                    break
                  }
                }
                addProb(encodeStateKey(nextMask, nextS, nextP), prob * (rw / totalRemW))
              }
            } else {
              for (const si of poolSlotIdxs[pi]) {
                if (getDigit(mask, si) !== 0) continue
                const sm = poolStats.slotMeta[si]
                if (!(sm.totalW > 0)) continue
                const hitW = sm.hitW
                const missW = Math.max(0, sm.totalW - hitW)
                if (hitW > 0) {
                  const nextMask = canonicalizeMask(setDigit(mask, si, 1))
                  addProb(encodeStateKey(nextMask, nextS, nextP), prob * (hitW / totalRemW))
                }
                if (missW > 0) {
                  const nextMask = setDigit(mask, si, 2)
                  addProb(encodeStateKey(nextMask, nextS, nextP), prob * (missW / totalRemW))
                }
              }
            }
          }
        } else {
          for (let si = r; si < numSlots; si += 1) {
            if (getDigit(mask, si) !== 0) continue
            const sm = poolStats.slotMeta[si]
            if ((sm.side === 0 && !canP) || (sm.side === 1 && !canS) || !(sm.totalW > 0)) continue
            const nextP = sm.side === 0 ? p + 1 : p
            const nextS = sm.side === 1 ? s + 1 : s
            const hitW = sm.hitW
            const lowHitW = sm.lowHitW || 0
            const missW = Math.max(0, sm.totalW - hitW - lowHitW)
            if (hitW > 0) addProb(encodeStateKey(setDigit(mask, si, 1), nextS, nextP), prob * (hitW / totalRemW))
            if (lowHitW > 0) addProb(encodeStateKey(setDigit(mask, si, 3), nextS, nextP), prob * (lowHitW / totalRemW))
            if (missW > 0) addProb(encodeStateKey(setDigit(mask, si, 2), nextS, nextP), prob * (missW / totalRemW))
          }
        }
      }
      return next
    }

    let currentDist = new Map()
    currentDist.set(encodeStateKey(0, initS, initP), 1)
    if (tagStats) {
      currentDist = stepDraw(currentDist, tagStats, poolRemGroupWTag)
    }

    const finalDist = new Map()
    const addToFinal = (dist, weight) => {
      for (const [key, prob] of dist) {
        const wProb = prob * weight
        if (wProb > 1e-18) finalDist.set(key, (finalDist.get(key) || 0) + wProb)
      }
    }
    for (const entry of countDist) {
      if (entry.count <= startTotal) addToFinal(currentDist, entry.prob)
    }
    for (let total = startTotal + 1; total <= maxTargetCount; total += 1) {
      currentDist = stepDraw(currentDist, mainStats, poolRemGroupWMain)
      const matched = countDist.find((c) => c.count === total)
      if (matched) addToFinal(currentDist, matched.prob)
    }

    let pHitClean = 0
    let pHitTotal = 0
    let missFullPProb = 0
    let missFullSProb = 0
    let missBothFullProb = 0
    let missNeedOpenPProb = 0
    let missNeedOpenSProb = 0
    let missFullPAndNeedOpenSProb = 0
    let missFullSAndNeedOpenPProb = 0
    const blockedMap = new Map()
    const hitSlotMap = new Map()
    const benchFinishWeightBySpec = new Map()
    const swapWeightByElement = new Map()
    const swapWeightByPair = new Map()

    for (const [key, prob] of finalDist) {
      const p = decodeP(key)
      const s = decodeS(key)
      const mask = decodeMask(key)
      const goal = evalMaskGoal(mask)
      if (!goal.ok) {
        const fullP = p >= maxP
        const fullS = s >= maxS
        const lackOpenP = reqOpenP > 0 && (maxP - p) < reqOpenP
        const lackOpenS = reqOpenS > 0 && (maxS - s) < reqOpenS
        if (fullP) missFullPProb += prob
        if (fullS) missFullSProb += prob
        if (fullP && fullS) missBothFullProb += prob
        if (lackOpenP) missNeedOpenPProb += prob
        if (lackOpenS) missNeedOpenSProb += prob
        if (fullP && lackOpenS) missFullPAndNeedOpenSProb += prob
        if (fullS && lackOpenP) missFullSAndNeedOpenPProb += prob
        continue
      }

      const benchSpec = goal.benchSpec
      const natHitTargetP = Math.max(0, targetSideSlotsP - (benchSpec?.affixType === 'prefix' ? 1 : 0))
      const natHitTargetS = Math.max(0, targetSideSlotsS - (benchSpec?.affixType === 'suffix' ? 1 : 0))
      const junkPForConflict = Math.max(0, p - natHitTargetP - lockedBaseNonFracP - Math.max(0, fracPCount - fracTargetPCount))
      const junkSForConflict = Math.max(0, s - natHitTargetS - lockedBaseNonFracS - Math.max(0, fracSCount - fracTargetSCount))
      const effProb = prob * probNoBenchConflict(junkPForConflict, junkSForConflict)
      if (!(effProb > 1e-18)) continue

      pHitTotal += effProb
      if (goal.swapElement) {
        swapWeightByElement.set(goal.swapElement, (swapWeightByElement.get(goal.swapElement) || 0) + effProb)
      }
      if (goal.swapPair) {
        swapWeightByPair.set(goal.swapPair, (swapWeightByPair.get(goal.swapPair) || 0) + effProb)
      }
      if (benchSpec) {
        benchFinishWeightBySpec.set(benchSpec, (benchFinishWeightBySpec.get(benchSpec) || 0) + effProb)
      }
      const slotKey = `${p}:${s}`
      hitSlotMap.set(slotKey, (hitSlotMap.get(slotKey) || 0) + effProb)

      const effReqOpenP = reqOpenP + (benchSpec?.affixType === 'prefix' ? 1 : 0)
      const effReqOpenS = reqOpenS + (benchSpec?.affixType === 'suffix' ? 1 : 0)
      const openP = maxP - p
      const openS = maxS - s
      if (openP >= effReqOpenP && openS >= effReqOpenS) {
        pHitClean += effProb
        continue
      }

      const needP = openP < effReqOpenP
      const needS = openS < effReqOpenS
      if (needP && needS) continue

      const lackingSide = needP ? 'prefix' : 'suffix'
      const vulnOnP = Math.max(0, natHitTargetP - fracTargetPCount) + lockedBaseNonFracP
      const vulnOnS = Math.max(0, natHitTargetS - fracTargetSCount) + lockedBaseNonFracS
      const nonFracP = Math.max(0, p - fracPCount)
      const nonFracS = Math.max(0, s - fracSCount)
      const junkOnP = Math.max(0, nonFracP - vulnOnP)
      const junkOnS = Math.max(0, nonFracS - vulnOnS)
      const helpfulJunk = lackingSide === 'prefix' ? junkOnP : junkOnS
      const neutralJunk = lackingSide === 'prefix' ? junkOnS : junkOnP
      const vulnLacking = lackingSide === 'prefix' ? vulnOnP : vulnOnS
      const vulnOther = lackingSide === 'prefix' ? vulnOnS : vulnOnP
      const neededRemovals = lackingSide === 'prefix' ? (effReqOpenP - openP) : (effReqOpenS - openS)
      if (helpfulJunk < neededRemovals || neededRemovals <= 0) continue

      const bKey = `${lackingSide}:${helpfulJunk}:${neutralJunk}:${vulnLacking}:${vulnOther}:${neededRemovals}`
      const prev = blockedMap.get(bKey)
      if (prev) prev.prob += effProb
      else {
        blockedMap.set(bKey, {
          prob: effProb,
          lackingSide,
          helpfulJunk,
          neutralJunk,
          vulnerableLacking: vulnLacking,
          vulnerableTargets: vulnLacking + vulnOther,
          neededRemovals
        })
      }
    }

    const hitSlotDist = [...hitSlotMap.entries()].map(([slotKey, prob]) => {
      const [p, s] = slotKey.split(':').map(Number)
      return { p, s, prob, condProb: pHitTotal > 0 ? prob / pHitTotal : 0 }
    })
    const benchFinishShares = new Map()
    if (pHitTotal > 0) {
      for (const [sp, w] of benchFinishWeightBySpec.entries()) {
        benchFinishShares.set(sp, w / pHitTotal)
      }
    }
    const swapSharesByElement = new Map()
    const swapSharesByPair = new Map()
    if (pHitTotal > 0) {
      for (const [el, w] of swapWeightByElement.entries()) {
        swapSharesByElement.set(el, w / pHitTotal)
      }
      for (const [pairKey, w] of swapWeightByPair.entries()) {
        swapSharesByPair.set(pairKey, w / pHitTotal)
      }
    }
    return {
      pHitClean,
      pHitTotal,
      blockedOutcomes: [...blockedMap.values()],
      hitSlotDist,
      missFullPProb,
      missFullSProb,
      missBothFullProb,
      missNeedOpenPProb,
      missNeedOpenSProb,
      missFullPAndNeedOpenSProb,
      missFullSAndNeedOpenPProb,
      swapSharesByElement,
      swapSharesByPair,
      benchFinishShares,
      usedWalleniusBuckets: false
    }
  }

  // =========================================================================
  // PATH B: 2~3 Bucket Wallenius Size-Biased Exact Compression (N = 9..12)
  // =========================================================================
  // When tagStats is present (e.g. Harvest Reforge Tag), strictly split each pool's
  // slots into mutually exclusive `tagged` (tagStats.totalW > 0) vs `untagged` (=== 0)
  // subsets BEFORE Wallenius clustering so the guaranteed first tag draw never pollutes
  // mainPool's remaining-weight lookup table!
  const poolBucketPartitions = activePools.map((_pool, pi) => {
    const slotObjsMain = poolSlotIdxs[pi].map((si) => ({
      si,
      totalW: mainStats.slotMeta[si].totalW,
      hitW: mainStats.slotMeta[si].hitW,
      benchSpec: slots[si].benchSpecs[0] || null
    }))
    if (!tagStats) {
      return partitionPoolIntoWalleniusBuckets(slotObjsMain, 3)
    }
    const tagged = slotObjsMain.filter((s) => tagStats.slotMeta[s.si].totalW > 0)
    const untagged = slotObjsMain.filter((s) => !(tagStats.slotMeta[s.si].totalW > 0))
    if (!tagged.length || !untagged.length) {
      return partitionPoolIntoWalleniusBuckets(slotObjsMain, 3)
    }
    const maxTaggedB = tagged.length <= 2 ? 1 : 2
    const maxUntaggedB = untagged.length <= 2 ? 1 : 2
    return [
      ...partitionPoolIntoWalleniusBuckets(tagged, maxTaggedB),
      ...partitionPoolIntoWalleniusBuckets(untagged, maxUntaggedB)
    ]
  })

  const buildBucketModelsFromPartitions = (poolStats) => activePools.map((pool, pi) => {
    const groups = poolBucketPartitions[pi]
    const buckets = groups.map((grp) => {
      const statsItems = grp.map((x) => ({
        totalW: poolStats.slotMeta[x.si].totalW,
        hitW: poolStats.slotMeta[x.si].hitW
      }))
      const tbl = computeWalleniusBucketTables(statsItems, Math.min(grp.length, 4))
      const benchCands = grp.map((x) => x.benchSpec).filter(Boolean)
        .sort((a, b) => (a.qualifyingBenchOption?.chaosCost ?? Infinity) - (b.qualifyingBenchOption?.chaosCost ?? Infinity))
      return {
        size: grp.length,
        remTotalW: tbl.remTotalW,
        remHitW: tbl.remHitW,
        benchCount: benchCands.length,
        bestBenchSpec: benchCands[0] || null
      }
    })
    return {
      poolIdx: pi,
      side: pool.side === 'prefix' ? 0 : 1,
      minK: pool.optionalMinCount,
      buckets
    }
  })

  const mainBucketModels = buildBucketModelsFromPartitions(mainStats)
  const tagBucketModels = tagStats ? buildBucketModelsFromPartitions(tagStats) : null

  const encodeBucketState = (p, s, reqArr, poolArr) =>
    `${p}:${s}|${reqArr.join('')}|${poolArr.map((x) => x.join(',')).join(';')}`
  const decodeBucketState = (key) => {
    const [ps, reqStr, poolStr] = key.split('|')
    const [p, s] = ps.split(':').map(Number)
    const reqArr = reqStr ? reqStr.split('').map(Number) : []
    const poolArr = poolStr ? poolStr.split(';').map((seg) => seg.split(',').map(Number)) : []
    return { p, s, reqArr, poolArr }
  }

  const stepBucketDraw = (distMap, poolStats, bucketModels) => {
    const next = new Map()
    const addProb = (key, pr) => {
      if (!(pr > 1e-18)) return
      next.set(key, (next.get(key) || 0) + pr)
    }

    for (const [key, prob] of distMap) {
      const { p, s, reqArr, poolArr } = decodeBucketState(key)
      const canP = p < maxP
      const canS = s < maxS
      if (!canP && !canS) {
        addProb(key, prob)
        continue
      }

      let targetDrawnP = 0
      let targetDrawnS = 0
      for (let i = 0; i < r; i += 1) {
        if (reqArr[i] !== 0) {
          if (slots[i].side === 0) targetDrawnP += 1
          else targetDrawnS += 1
        }
      }
      for (let pi = 0; pi < bucketModels.length; pi += 1) {
        const bm = bucketModels[pi]
        const st = poolArr[pi]
        let usedInPool = 0
        for (let bi = 0; bi < bm.buckets.length; bi += 1) usedInPool += st[1 + bi]
        if (bm.side === 0) targetDrawnP += usedInPool
        else targetDrawnS += usedInPool
      }

      const junkP = Math.max(0, (p - initP) - targetDrawnP)
      const junkS = Math.max(0, (s - initS) - targetDrawnS)
      const remJunkP = canP ? remainingJunkWeight(poolStats, 0, junkP) : 0
      const remJunkS = canS ? remainingJunkWeight(poolStats, 1, junkS) : 0

      let remTargetP = 0
      let remTargetS = 0
      for (let i = 0; i < r; i += 1) {
        if (reqArr[i] !== 0) continue
        const sm = poolStats.slotMeta[i]
        if (sm.side === 0 && canP) remTargetP += sm.totalW
        if (sm.side === 1 && canS) remTargetS += sm.totalW
      }
      for (let pi = 0; pi < bucketModels.length; pi += 1) {
        const bm = bucketModels[pi]
        if ((bm.side === 0 && !canP) || (bm.side === 1 && !canS)) continue
        const st = poolArr[pi]
        for (let bi = 0; bi < bm.buckets.length; bi += 1) {
          const bk = bm.buckets[bi]
          const u = st[1 + bi]
          const rw = (u < bk.remTotalW.length) ? bk.remTotalW[u] : 0
          if (bm.side === 0) remTargetP += rw
          else remTargetS += rw
        }
      }

      const totalRemW = remJunkP + remJunkS + remTargetP + remTargetS
      if (!(totalRemW > 0)) {
        addProb(key, prob)
        continue
      }

      if (canP && remJunkP > 0) {
        addProb(encodeBucketState(p + 1, s, reqArr, poolArr), prob * (remJunkP / totalRemW))
      }
      if (canS && remJunkS > 0) {
        addProb(encodeBucketState(p, s + 1, reqArr, poolArr), prob * (remJunkS / totalRemW))
      }

      for (let i = 0; i < r; i += 1) {
        if (reqArr[i] !== 0) continue
        const sm = poolStats.slotMeta[i]
        if ((sm.side === 0 && !canP) || (sm.side === 1 && !canS) || !(sm.totalW > 0)) continue
        const nextP = sm.side === 0 ? p + 1 : p
        const nextS = sm.side === 1 ? s + 1 : s
        const hitW = sm.hitW
        const missW = Math.max(0, sm.totalW - hitW)
        if (hitW > 0) {
          const nr = reqArr.slice()
          nr[i] = 1
          addProb(encodeBucketState(nextP, nextS, nr, poolArr), prob * (hitW / totalRemW))
        }
        if (missW > 0) {
          const nr = reqArr.slice()
          nr[i] = 2
          addProb(encodeBucketState(nextP, nextS, nr, poolArr), prob * (missW / totalRemW))
        }
      }

      for (let pi = 0; pi < bucketModels.length; pi += 1) {
        const bm = bucketModels[pi]
        if ((bm.side === 0 && !canP) || (bm.side === 1 && !canS)) continue
        const nextP = bm.side === 0 ? p + 1 : p
        const nextS = bm.side === 1 ? s + 1 : s
        const st = poolArr[pi]
        const curHits = st[0]
        const alreadySat = curHits >= bm.minK

        for (let bi = 0; bi < bm.buckets.length; bi += 1) {
          const bk = bm.buckets[bi]
          const u = st[1 + bi]
          if (u >= bk.size) continue
          const rw = (u < bk.remTotalW.length) ? bk.remTotalW[u] : 0
          if (!(rw > 0)) continue
          if (alreadySat) {
            const np = poolArr.map((arr, idx) => {
              if (idx !== pi) return arr
              const copy = arr.slice()
              copy[1 + bi] += 1
              return copy
            })
            addProb(encodeBucketState(nextP, nextS, reqArr, np), prob * (rw / totalRemW))
          } else {
            const rh = Math.min(rw, (u < bk.remHitW.length) ? bk.remHitW[u] : 0)
            const rm = Math.max(0, rw - rh)
            if (rh > 0) {
              const np = poolArr.map((arr, idx) => {
                if (idx !== pi) return arr
                const copy = arr.slice()
                copy[0] = Math.min(bm.minK, copy[0] + 1)
                copy[1 + bi] += 1
                return copy
              })
              addProb(encodeBucketState(nextP, nextS, reqArr, np), prob * (rh / totalRemW))
            }
            if (rm > 0) {
              const np = poolArr.map((arr, idx) => {
                if (idx !== pi) return arr
                const copy = arr.slice()
                copy[1 + bi] += 1
                return copy
              })
              addProb(encodeBucketState(nextP, nextS, reqArr, np), prob * (rm / totalRemW))
            }
          }
        }
      }
    }
    return next
  }

  let curB = new Map()
  const initReqArr = new Array(r).fill(0)
  const initPoolArr = mainBucketModels.map((bm) => [0, ...bm.buckets.map(() => 0)])
  curB.set(encodeBucketState(initP, initS, initReqArr, initPoolArr), 1)
  if (tagStats && tagBucketModels) {
    curB = stepBucketDraw(curB, tagStats, tagBucketModels)
  }

  const finalB = new Map()
  const addBFinal = (dist, weight) => {
    for (const [key, pr] of dist) {
      const wp = pr * weight
      if (wp > 1e-18) finalB.set(key, (finalB.get(key) || 0) + wp)
    }
  }
  for (const entry of countDist) {
    if (entry.count <= startTotal) addBFinal(curB, entry.prob)
  }
  for (let total = startTotal + 1; total <= maxTargetCount; total += 1) {
    curB = stepBucketDraw(curB, mainStats, mainBucketModels)
    const matched = countDist.find((c) => c.count === total)
    if (matched) addBFinal(curB, matched.prob)
  }

  let pHitClean = 0
  let pHitTotal = 0
  let missFullPProb = 0
  let missFullSProb = 0
  let missBothFullProb = 0
  let missNeedOpenPProb = 0
  let missNeedOpenSProb = 0
  let missFullPAndNeedOpenSProb = 0
  let missFullSAndNeedOpenPProb = 0
  const blockedMap = new Map()
  const hitSlotMap = new Map()
  const benchFinishWeightBySpec = new Map()

  for (const [key, prob] of finalB) {
    const { p, s, reqArr, poolArr } = decodeBucketState(key)
    let missingReqIdx = -1
    let bad = false
    for (let i = 0; i < r; i += 1) {
      if (reqArr[i] !== 1) {
        if (missingReqIdx >= 0 || reqArr[i] !== 0 || !slots[i].benchSpecs.length) {
          bad = true
          break
        }
        missingReqIdx = i
      }
    }
    let lackingPi = -1
    if (!bad) {
      for (let pi = 0; pi < mainBucketModels.length; pi += 1) {
        const def = Math.max(0, mainBucketModels[pi].minK - poolArr[pi][0])
        if (def === 0) continue
        if (def > 1 || missingReqIdx >= 0 || lackingPi >= 0) {
          bad = true
          break
        }
        lackingPi = pi
      }
    }

    let benchSpec = null
    let benchOpenProb = 1
    if (!bad && missingReqIdx >= 0) {
      benchSpec = slots[missingReqIdx].benchSpecs[0]
    } else if (!bad && lackingPi >= 0) {
      const bm = mainBucketModels[lackingPi]
      const st = poolArr[lackingPi]
      let bestCand = null
      for (let bi = 0; bi < bm.buckets.length; bi += 1) {
        const bk = bm.buckets[bi]
        const u = st[1 + bi]
        if (bk.bestBenchSpec && u < bk.size) {
          if (!bestCand || (bk.bestBenchSpec.qualifyingBenchOption?.chaosCost ?? Infinity) < (bestCand.spec.qualifyingBenchOption?.chaosCost ?? Infinity)) {
            // Prob at least 1 bench slot in this bucket is still unseen
            const pOpen = u < bk.benchCount ? 1 : Math.max(0, 1 - (u / bk.size))
            if (pOpen > 0) bestCand = { spec: bk.bestBenchSpec, pOpen }
          }
        }
      }
      if (!bestCand) bad = true
      else {
        benchSpec = bestCand.spec
        benchOpenProb = bestCand.pOpen
      }
    }

    if (bad) {
      const fullP = p >= maxP
      const fullS = s >= maxS
      const lackOpenP = reqOpenP > 0 && (maxP - p) < reqOpenP
      const lackOpenS = reqOpenS > 0 && (maxS - s) < reqOpenS
      if (fullP) missFullPProb += prob
      if (fullS) missFullSProb += prob
      if (fullP && fullS) missBothFullProb += prob
      if (lackOpenP) missNeedOpenPProb += prob
      if (lackOpenS) missNeedOpenSProb += prob
      if (fullP && lackOpenS) missFullPAndNeedOpenSProb += prob
      if (fullS && lackOpenP) missFullSAndNeedOpenPProb += prob
      continue
    }

    const natHitTargetP = Math.max(0, targetSideSlotsP - (benchSpec?.affixType === 'prefix' ? 1 : 0))
    const natHitTargetS = Math.max(0, targetSideSlotsS - (benchSpec?.affixType === 'suffix' ? 1 : 0))
    const junkPForConflict = Math.max(0, p - natHitTargetP - lockedBaseNonFracP - Math.max(0, fracPCount - fracTargetPCount))
    const junkSForConflict = Math.max(0, s - natHitTargetS - lockedBaseNonFracS - Math.max(0, fracSCount - fracTargetSCount))
    const effProb = prob * benchOpenProb * probNoBenchConflict(junkPForConflict, junkSForConflict)
    if (!(effProb > 1e-18)) continue

    pHitTotal += effProb
    if (benchSpec) {
      benchFinishWeightBySpec.set(benchSpec, (benchFinishWeightBySpec.get(benchSpec) || 0) + effProb)
    }
    const slotKey = `${p}:${s}`
    hitSlotMap.set(slotKey, (hitSlotMap.get(slotKey) || 0) + effProb)

    const effReqOpenP = reqOpenP + (benchSpec?.affixType === 'prefix' ? 1 : 0)
    const effReqOpenS = reqOpenS + (benchSpec?.affixType === 'suffix' ? 1 : 0)
    const openP = maxP - p
    const openS = maxS - s
    if (openP >= effReqOpenP && openS >= effReqOpenS) {
      pHitClean += effProb
      continue
    }
    const needP = openP < effReqOpenP
    const needS = openS < effReqOpenS
    if (needP && needS) continue

    const lackingSide = needP ? 'prefix' : 'suffix'
    const vulnOnP = Math.max(0, natHitTargetP - fracTargetPCount) + lockedBaseNonFracP
    const vulnOnS = Math.max(0, natHitTargetS - fracTargetSCount) + lockedBaseNonFracS
    const nonFracP = Math.max(0, p - fracPCount)
    const nonFracS = Math.max(0, s - fracSCount)
    const helpfulJunk = lackingSide === 'prefix' ? Math.max(0, nonFracP - vulnOnP) : Math.max(0, nonFracS - vulnOnS)
    const neutralJunk = lackingSide === 'prefix' ? Math.max(0, nonFracS - vulnOnS) : Math.max(0, nonFracP - vulnOnP)
    const vulnLacking = lackingSide === 'prefix' ? vulnOnP : vulnOnS
    const vulnOther = lackingSide === 'prefix' ? vulnOnS : vulnOnP
    const neededRemovals = lackingSide === 'prefix' ? (effReqOpenP - openP) : (effReqOpenS - openS)
    if (helpfulJunk < neededRemovals || neededRemovals <= 0) continue

    const bKey = `${lackingSide}:${helpfulJunk}:${neutralJunk}:${vulnLacking}:${vulnOther}:${neededRemovals}`
    const prev = blockedMap.get(bKey)
    if (prev) prev.prob += effProb
    else {
      blockedMap.set(bKey, {
        prob: effProb,
        lackingSide,
        helpfulJunk,
        neutralJunk,
        vulnerableLacking: vulnLacking,
        vulnerableTargets: vulnLacking + vulnOther,
        neededRemovals
      })
    }
  }

  const hitSlotDist = [...hitSlotMap.entries()].map(([slotKey, prob]) => {
    const [p, s] = slotKey.split(':').map(Number)
    return { p, s, prob, condProb: pHitTotal > 0 ? prob / pHitTotal : 0 }
  })
  const benchFinishShares = new Map()
  if (pHitTotal > 0) {
    for (const [sp, w] of benchFinishWeightBySpec.entries()) {
      benchFinishShares.set(sp, w / pHitTotal)
    }
  }
  return {
    pHitClean,
    pHitTotal,
    blockedOutcomes: [...blockedMap.values()],
    hitSlotDist,
    missFullPProb,
    missFullSProb,
    missBothFullProb,
    missNeedOpenPProb,
    missNeedOpenSProb,
    missFullPAndNeedOpenSProb,
    missFullSAndNeedOpenPProb,
    swapSharesByElement: new Map(),
    benchFinishShares,
    usedWalleniusBuckets: true
  }
}

/**
 * Exact analytical evaluation for Alteration + Augmentation (1-mod or cross-side 2-mod magic roll),
 * supporting both fixed targets and match-pool `N选1` linear superposition!
 */
export function computeExactMagicAltAug({
  dataset,
  base,
  itemLevel,
  variant,
  targetSpecs = [],
  goalSpec = null,
  priceMap,
  useFoulbornAug = false,
  requireRegal = false,
  useFoulbornRegal = false,
  reqOpenP = 0,
  reqOpenS = 0,
  isolateCleanRare = false
}) {
  if (variant?.kind === 'fractured') return { valid: false }

  const isPoolGoal = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
  let prefixCands = []
  let suffixCands = []
  if (isPoolGoal) {
    const needP = goalSpec.sideRequiredSlots?.prefix || 0
    const needS = goalSpec.sideRequiredSlots?.suffix || 0
    if (needP > 1 || needS > 1 || (needP + needS < 1)) return { valid: false }
    if (needP === 1) {
      prefixCands = [
        ...(goalSpec.requiredSpecs || []).filter((s) => s.affixType === 'prefix'),
        ...(goalSpec.pools || []).filter((p) => p.side === 'prefix' && p.optionalMinCount > 0).flatMap((p) => p.specs || [])
      ]
    }
    if (needS === 1) {
      suffixCands = [
        ...(goalSpec.requiredSpecs || []).filter((s) => s.affixType === 'suffix'),
        ...(goalSpec.pools || []).filter((p) => p.side === 'suffix' && p.optionalMinCount > 0).flatMap((p) => p.specs || [])
      ]
    }
    if ((needP === 1 && !prefixCands.length) || (needS === 1 && !suffixCands.length)) return { valid: false }
  } else {
    const resolvedTargets = targetSpecs?.length ? targetSpecs : (goalSpec?.requiredSpecs || [])
    if (!resolvedTargets.length || resolvedTargets.length > 2) return { valid: false }
    prefixCands = resolvedTargets.filter((s) => s.affixType === 'prefix')
    suffixCands = resolvedTargets.filter((s) => s.affixType === 'suffix')
    if (prefixCands.length > 1 || suffixCands.length > 1) return { valid: false }
  }

  const needPrefix = prefixCands.length > 0
  const needSuffix = suffixCands.length > 0
  const totalSlotsNeeded = (needPrefix ? 1 : 0) + (needSuffix ? 1 : 0)

  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyState = { rarity: 'magic', prefixes: [], suffixes: [], influences: variant?.influences ?? [], meta: {} }
  const pool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  const pPool = pool.filter((e) => e.modifier.affixType === 'prefix')
  const sPool = pool.filter((e) => e.modifier.affixType === 'suffix')
  const totalW = pool.reduce((s, e) => s + e.weight, 0)
  const pW = pPool.reduce((s, e) => s + e.weight, 0)
  const sW = sPool.reduce((s, e) => s + e.weight, 0)
  if (!(totalW > 0)) return { valid: false }

  const altP = resolveUnitChaos('currency:alteration', '改造石', priceMap)
  const augP = resolveUnitChaos('currency:augmentation', '增幅石', priceMap)
  const foulAugP = resolveUnitChaos('currency:foulborn-augmentation', '秽生增幅石', priceMap)
  const transP = resolveUnitChaos('currency:transmutation', '蜕变石', priceMap)
  const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
  const foulRegalP = resolveUnitChaos('currency:foulborn-regal', '秽生富豪石', priceMap)
  const annulP = resolveUnitChaos('currency:annulment', '剥离石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)

  if (!altP.valid || !augP.valid || !transP.valid) {
    const missingPrices = [
      ...(!transP.valid ? [{ resourceId: 'currency:transmutation', resourceName: '蜕变石' }] : []),
      ...(!altP.valid ? [{ resourceId: 'currency:alteration', resourceName: '改造石' }] : []),
      ...(!augP.valid ? [{ resourceId: 'currency:augmentation', resourceName: '增幅石' }] : [])
    ]
    return { valid: false, missingPrices }
  }
  if (useFoulbornAug && !foulAugP.valid) return { valid: false }
  if (requireRegal && !(useFoulbornRegal ? foulRegalP.valid : regalP.valid)) return { valid: false }

  const augPoolP = useFoulbornAug ? foulbornTierFilter(pPool) : pPool
  const augPoolS = useFoulbornAug ? foulbornTierFilter(sPool) : sPool
  const augPW = augPoolP.reduce((s, e) => s + e.weight, 0)
  const augSW = augPoolS.reduce((s, e) => s + e.weight, 0)
  const augResId = useFoulbornAug ? 'currency:foulborn-augmentation' : 'currency:augmentation'
  const augResName = useFoulbornAug ? '秽生增幅石' : '增幅石'

  const matchSum = (entries, cands) => entries
    .filter((e) => cands.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp)))
    .reduce((s, e) => s + e.weight, 0)

  let pCycleHit = 0
  let augRatePerAlt = 0
  let condTwoModMagicProb = 0

  if (totalSlotsNeeded === 1) {
    const isP = needPrefix
    const cands = isP ? prefixCands : suffixCands
    const sidePool = isP ? pPool : sPool
    const sideW = isP ? pW : sW
    const oppW = isP ? sW : pW
    const hitW = matchSum(sidePool, cands)
    if (!(hitW > 0) || !(sideW > 0)) return { valid: false }

    const augSidePool = isP ? augPoolP : augPoolS
    const augSideW = isP ? augPW : augSW
    const augHitW = matchSum(augSidePool, cands)
    const augShare = augSideW > 0 ? augHitW / augSideW : 0

    const p1Hit = 0.5 * (hitW / totalW)
    const p1Opp = 0.5 * (oppW / totalW)
    const pAugHit = p1Opp * augShare
    const p2Hit = 0.5 * ((hitW / totalW) + (oppW / totalW) * (hitW / sideW))

    const useAug = augShare > 0 && ((useFoulbornAug ? foulAugP.unitChaos : augP.unitChaos) / augShare) < (altP.unitChaos / Math.max(1e-12, p1Hit + p2Hit))
    if (useAug) {
      pCycleHit = p1Hit + p2Hit + pAugHit
      augRatePerAlt = p1Opp
      condTwoModMagicProb = (p2Hit + pAugHit) / pCycleHit
    } else {
      pCycleHit = p1Hit + p2Hit
      augRatePerAlt = 0
      condTwoModMagicProb = p2Hit / pCycleHit
    }
  } else {
    const hitPW = matchSum(pPool, prefixCands)
    const hitSW = matchSum(sPool, suffixCands)
    if (!(hitPW > 0) || !(hitSW > 0) || !(pW > 0) || !(sW > 0)) return { valid: false }

    const augHitPW = matchSum(augPoolP, prefixCands)
    const augHitSW = matchSum(augPoolS, suffixCands)
    const augShareP = augPW > 0 ? augHitPW / augPW : 0
    const augShareS = augSW > 0 ? augHitSW / augSW : 0

    const p1P = 0.5 * (hitPW / totalW)
    const p1S = 0.5 * (hitSW / totalW)
    const p2Both = 0.5 * ((hitPW / totalW) * (hitSW / sW) + (hitSW / totalW) * (hitPW / pW))

    pCycleHit = p2Both + p1P * augShareS + p1S * augShareP
    augRatePerAlt = p1P + p1S
    condTwoModMagicProb = 1
  }

  if (!(pCycleHit > 0)) return { valid: false }

  const altsPerMagicHit = 1 / pCycleHit
  const augsPerMagicHit = altsPerMagicHit * augRatePerAlt
  const magicHitCosts = sumCosts([[
    { resourceId: 'currency:alteration', resourceName: '改造石', amount: altsPerMagicHit },
    ...(augsPerMagicHit > 0 ? [{ resourceId: augResId, resourceName: augResName, amount: augsPerMagicHit }] : [])
  ]])
  const magicPriced = priceCostList(magicHitCosts, priceMap)
  if (!magicPriced.valid) return { valid: false }

  const transCost = [{ resourceId: 'currency:transmutation', resourceName: '蜕变石', amount: 1 }]
  const transChaos = transP.unitChaos

  if (!requireRegal) {
    const totalRes = sumCosts([transCost, magicHitCosts])
    return {
      valid: true,
      hitProbability: pCycleHit,
      expectedAttempts: altsPerMagicHit,
      expectedChaos: transChaos + magicPriced.totalChaos,
      totalResources: totalRes,
      condTwoModMagicProb,
      usedAug: augRatePerAlt > 0,
      postRegalSlotDist: null
    }
  }

  // Upgrade Magic -> Rare with Regal (or Foulborn Regal), computing exact slot distribution & optional Annulment cleanup!
  const regalId = useFoulbornRegal ? 'currency:foulborn-regal' : 'currency:regal'
  const regalName = useFoulbornRegal ? '秽生富豪石' : '富豪石'
  const regalUnit = useFoulbornRegal ? foulRegalP.unitChaos : regalP.unitChaos
  const regalPool = useFoulbornRegal ? foulbornTierFilter(pool) : pool
  const regPW = regalPool.filter((e) => e.modifier.affixType === 'prefix').reduce((s, e) => s + e.weight, 0)
  const regSW = regalPool.filter((e) => e.modifier.affixType === 'suffix').reduce((s, e) => s + e.weight, 0)
  const pRegalPrefix = (regPW + regSW) > 0 ? regPW / (regPW + regSW) : 0.5
  const pRegalSuffix = 1 - pRegalPrefix

  // Exact post-Regal (p, s) distribution:
  // If 1 target on prefix:
  //   (1 - condTwoMod): starts (1, 0) -> Regal adds P => (2, 0) [pRegalPrefix], or S => (1, 1) [pRegalSuffix]
  //   condTwoMod:       starts (1, 1) -> Regal adds P => (2, 1) [pRegalPrefix], or S => (1, 2) [pRegalSuffix]
  // Note: If isolateCleanRare === true (need ONLY target mod(s) on their side, or need reqOpenP/reqOpenS):
  const slotDist = []
  const pushSlot = (p, s, prob) => {
    if (!(prob > 1e-12)) return
    const existing = slotDist.find((x) => x.p === p && x.s === s)
    if (existing) existing.prob += prob
    else slotDist.push({ p, s, prob })
  }

  if (totalSlotsNeeded === 2) {
    // Always starts (1, 1) -> Regal produces (2, 1) or (1, 2)
    pushSlot(2, 1, pRegalPrefix)
    pushSlot(1, 2, pRegalSuffix)
  } else {
    const isP = needPrefix
    const p1 = 1 - condTwoModMagicProb
    const p2 = condTwoModMagicProb
    if (isP) {
      pushSlot(2, 0, p1 * pRegalPrefix)
      pushSlot(1, 1, p1 * pRegalSuffix)
      pushSlot(2, 1, p2 * pRegalPrefix)
      pushSlot(1, 2, p2 * pRegalSuffix)
    } else {
      pushSlot(0, 2, p1 * pRegalSuffix)
      pushSlot(1, 1, p1 * pRegalPrefix)
      pushSlot(1, 2, p2 * pRegalSuffix)
      pushSlot(2, 1, p2 * pRegalPrefix)
    }
  }

  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix

  // Check if every post-Regal state already meets (reqOpenP, reqOpenS) AND isolateCleanRare
  const targetPCount = needPrefix ? 1 : 0
  const targetSCount = needSuffix ? 1 : 0

  const needsCleanup = (st) => {
    if ((maxP - st.p) < reqOpenP || (maxS - st.s) < reqOpenS) return true
    if (isolateCleanRare && (st.p > targetPCount || st.s > targetSCount)) return true
    return false
  }

  const anyCleanupNeeded = slotDist.some(needsCleanup)
  if (!anyCleanupNeeded) {
    const totalRes = sumCosts([
      transCost,
      magicHitCosts,
      [{ resourceId: regalId, resourceName: regalName, amount: 1 }]
    ])
    return {
      valid: true,
      hitProbability: pCycleHit,
      expectedAttempts: altsPerMagicHit,
      expectedChaos: transChaos + magicPriced.totalChaos + regalUnit,
      totalResources: totalRes,
      condTwoModMagicProb,
      usedAug: augRatePerAlt > 0,
      postRegalSlotDist: slotDist,
      usesAnnulCleanup: false
    }
  }

  // Exact Markov evaluation when Regal + Annulment cleanup is required to satisfy slot / isolation constraints!
  // On failure (annul removes a target mod), Scour + Transmute + restart Alt+Aug!
  if (!annulP.valid || !scourP.valid) return { valid: false }

  const cycleBaseChaos = transChaos + magicPriced.totalChaos + regalUnit
  const cycleBaseRes = sumCosts([
    transCost,
    magicHitCosts,
    [{ resourceId: regalId, resourceName: regalName, amount: 1 }]
  ])

  // Recursive exact probability & expected annuls from state (p, s) with (targetPCount, targetSCount) targets
  const evalAnnulState = (p, s) => {
    if (!needsCleanup({ p, s })) return { winProb: 1, expAnnuls: 0 }
    const totalMods = p + s
    const targetMods = targetPCount + targetSCount
    const junkP = p - targetPCount
    const junkS = s - targetSCount
    if (junkP + junkS <= 0 || totalMods <= targetMods) return { winProb: 0, expAnnuls: 0 }

    let winProb = 0
    let expAnnuls = 1
    if (junkP > 0) {
      const sub = evalAnnulState(p - 1, s)
      winProb += (junkP / totalMods) * sub.winProb
      expAnnuls += (junkP / totalMods) * sub.expAnnuls
    }
    if (junkS > 0) {
      const sub = evalAnnulState(p, s - 1)
      winProb += (junkS / totalMods) * sub.winProb
      expAnnuls += (junkS / totalMods) * sub.expAnnuls
    }
    return { winProb, expAnnuls }
  }

  let totalWinProb = 0
  let expAnnulsPerCycle = 0
  for (const st of slotDist) {
    const res = evalAnnulState(st.p, st.s)
    totalWinProb += st.prob * res.winProb
    expAnnulsPerCycle += st.prob * res.expAnnuls
  }

  if (!(totalWinProb > 0)) return { valid: false }
  const cycles = 1 / totalWinProb
  const failScours = Math.max(0, cycles - 1)
  const totalAnnuls = cycles * expAnnulsPerCycle

  const totalRes = sumCosts([
    scaleCosts(cycleBaseRes, cycles),
    ...(totalAnnuls > 0 ? [[{ resourceId: 'currency:annulment', resourceName: '剥离石', amount: totalAnnuls }]] : []),
    ...(failScours > 0 ? [[{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: failScours }]] : [])
  ])
  const pricedTotal = priceCostList(totalRes, priceMap)
  if (!pricedTotal.valid) return { valid: false }

  return {
    valid: true,
    hitProbability: pCycleHit * totalWinProb,
    expectedAttempts: altsPerMagicHit * cycles,
    expectedCycles: cycles,
    expectedChaos: pricedTotal.totalChaos,
    totalResources: totalRes,
    condTwoModMagicProb,
    usedAug: augRatePerAlt > 0,
    postRegalSlotDist: [{ p: targetPCount, s: targetSCount, prob: 1 }],
    usesAnnulCleanup: true,
    annulWinProb: totalWinProb
  }
}

/**
 * Exact O(N) conditional-expectation solver for same-side 2-mod Alt -> (Imprint) -> Regal in Match-Pool mode:
 * Supports:
 * - `0 required + pool N选2` (Alt hits ANY pool group G_i -> Regal hits ANY OTHER pool group G_j != G_i)
 * - `1 required R + pool N选1` (Alt hits R -> Regal hits ANY in pool; or Alt hits ANY in pool -> Regal hits R)
 * - `pool1 (N1选1) + pool2 (N2选1)` on the same side
 */
export function computeExactSameSidePoolAltRegal({
  dataset,
  base,
  itemLevel,
  variant,
  side,
  goalSpec,
  priceMap,
  useFoulbornAug = false,
  useFoulbornRegal = false,
  useImprint = false,
  reqOpenP = 0,
  reqOpenS = 0
}) {
  if (variant?.kind === 'fractured' || !goalSpec) return { valid: false }
  const sideNeed = goalSpec.sideRequiredSlots?.[side] || 0
  const otherSide = side === 'prefix' ? 'suffix' : 'prefix'
  if (sideNeed !== 2 || (goalSpec.sideRequiredSlots?.[otherSide] || 0) !== 0) return { valid: false }
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix
  if ((side === 'prefix' ? (maxP - 2 < reqOpenP) : (maxS - 2 < reqOpenS))) return { valid: false }

  const altP = resolveUnitChaos('currency:alteration', '改造石', priceMap)
  const augP = resolveUnitChaos('currency:augmentation', '增幅石', priceMap)
  const foulAugP = resolveUnitChaos('currency:foulborn-augmentation', '秽生增幅石', priceMap)
  const transP = resolveUnitChaos('currency:transmutation', '蜕变石', priceMap)
  const regalP = resolveUnitChaos('currency:regal', '富豪石', priceMap)
  const foulRegalP = resolveUnitChaos('currency:foulborn-regal', '秽生富豪石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const chimeralP = resolveUnitChaos('beast:craicic-chimeral', '深海奇美拉', priceMap)
  if (!altP.valid || !augP.valid || !scourP.valid) return { valid: false }
  if (useFoulbornAug && !foulAugP.valid) return { valid: false }
  const activeRegalP = useFoulbornRegal ? foulRegalP : regalP
  if (!activeRegalP.valid) return { valid: false }
  if (useImprint && !chimeralP.valid) return { valid: false }

  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyState = { rarity: 'magic', prefixes: [], suffixes: [], influences: variant?.influences ?? [], meta: {} }
  const pool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  const sidePool = pool.filter((e) => e.modifier.affixType === side)
  const oppPool = pool.filter((e) => e.modifier.affixType === otherSide)
  const totalW = pool.reduce((s, e) => s + e.weight, 0)
  const sideW = sidePool.reduce((s, e) => s + e.weight, 0)
  const oppW = oppPool.reduce((s, e) => s + e.weight, 0)
  if (!(totalW > 0) || !(sideW > 0)) return { valid: false }

  const augSidePool = useFoulbornAug ? foulbornTierFilter(sidePool) : sidePool
  const augSideW = augSidePool.reduce((s, e) => s + e.weight, 0)
  const regalPool = useFoulbornRegal ? foulbornTierFilter(pool) : pool
  const regalTotalW = regalPool.reduce((s, e) => s + e.weight, 0)
  if (!(regalTotalW > 0)) return { valid: false }

  // Group weights & hit weights on `side` for every unique groupId in goalSpec
  const reqOnSide = (goalSpec.requiredSpecs || []).filter((s) => s.affixType === side)
  const poolsOnSide = (goalSpec.pools || []).filter((p) => p.side === side && p.optionalMinCount > 0)

  const buildGroupInfo = (specList) => {
    const byG = new Map()
    for (const sp of specList) {
      if (!byG.has(sp.groupId)) byG.set(sp.groupId, { groupId: sp.groupId, specs: [] })
      byG.get(sp.groupId).specs.push(sp)
    }
    const out = []
    for (const { groupId, specs } of byG.values()) {
      let sideHitW = 0
      let augHitW = 0
      let regGroupW = 0
      let regHitW = 0
      for (const e of sidePool) {
        if (e.modifier.groupId === groupId && specs.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp))) {
          sideHitW += e.weight
        }
      }
      for (const e of augSidePool) {
        if (e.modifier.groupId === groupId && specs.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp))) {
          augHitW += e.weight
        }
      }
      for (const e of regalPool) {
        if (e.modifier.affixType !== side) continue
        if (e.modifier.groupId === groupId) {
          regGroupW += e.weight
          if (specs.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp))) {
            regHitW += e.weight
          }
        }
      }
      if (sideHitW > 0 || regHitW > 0) {
        out.push({ groupId, specs, sideHitW, augHitW, regGroupW, regHitW })
      }
    }
    return out
  }

  // Determine Alt-stage stopping group set A and conditional Regal-stage complementary set B(i) for each i in A
  const evaluateBranch = (altGroups, getRegalGroupsForAltIdx) => {
    const rollableAlt = altGroups.filter((g) => g.sideHitW > 0)
    if (!rollableAlt.length) return null

    const sumHitW = rollableAlt.reduce((s, g) => s + g.sideHitW, 0)
    const sumAugHitW = rollableAlt.reduce((s, g) => s + g.augHitW, 0)
    const augShare = augSideW > 0 ? sumAugHitW / augSideW : 0
    const p1Hit = 0.5 * (sumHitW / totalW)
    const p1Opp = 0.5 * (oppW / totalW)
    const pAugHit = p1Opp * augShare
    const p2Hit = 0.5 * ((sumHitW / totalW) + (oppW / totalW) * (sumHitW / sideW))
    const augUnit = useFoulbornAug ? foulAugP.unitChaos : augP.unitChaos
    const useAug = augShare > 0 && (augUnit / augShare) < (altP.unitChaos / Math.max(1e-12, p1Hit + p2Hit))
    const pAltCycle = useAug ? (p1Hit + p2Hit + pAugHit) : (p1Hit + p2Hit)
    if (!(pAltCycle > 0)) return null

    const condTwoMod = useAug ? ((p2Hit + pAugHit) / pAltCycle) : (p2Hit / pAltCycle)
    const altsPerHit = 1 / pAltCycle
    const augsPerHit = useAug ? (altsPerHit * p1Opp) : 0
    const augId = useFoulbornAug ? 'currency:foulborn-augmentation' : 'currency:augmentation'
    const augName = useFoulbornAug ? '秽生增幅石' : '增幅石'
    const regalId = useFoulbornRegal ? 'currency:foulborn-regal' : 'currency:regal'
    const regalName = useFoulbornRegal ? '秽生富豪石' : '富豪石'

    // Expected opp group weight removed on 2-mod magic item
    const oppGrpMap = new Map()
    for (const e of regalPool) {
      if (e.modifier.affixType !== otherSide) continue
      oppGrpMap.set(e.modifier.groupId, (oppGrpMap.get(e.modifier.groupId) || 0) + e.weight)
    }
    let oW = 0
    let oW2 = 0
    for (const w of oppGrpMap.values()) { oW += w; oW2 += w * w }
    const avgOppRegalW = oW > 0 ? oW2 / oW : 0

    // O(N) exact conditional expectation over which group `g` in `rollableAlt` was hit by Alt+Aug!
    let pRegalCondTotal = 0
    let expImprintRegals = 0
    let validImprint = true

    for (let idx = 0; idx < rollableAlt.length; idx += 1) {
      const g = rollableAlt[idx]
      const p1i = 0.5 * (g.sideHitW / totalW)
      const p2i = 0.5 * ((g.sideHitW / totalW) + (oppW / totalW) * (g.sideHitW / sideW))
      const pAugi = useAug ? (p1Opp * (augSideW > 0 ? g.augHitW / augSideW : 0)) : 0
      const qi = (p1i + p2i + pAugi) / pAltCycle

      const compGroups = getRegalGroupsForAltIdx(g)
      const compHitW = compGroups.reduce((s, cg) => s + cg.regHitW, 0)
      const denom1Mod = Math.max(compHitW, regalTotalW - g.regGroupW)
      const denom2Mod = Math.max(compHitW, regalTotalW - g.regGroupW - avgOppRegalW)
      const pReg1 = denom1Mod > 0 ? compHitW / denom1Mod : 0
      const pReg2 = denom2Mod > 0 ? compHitW / denom2Mod : 0
      const pRegGivenI = (1 - condTwoMod) * pReg1 + condTwoMod * pReg2

      pRegalCondTotal += qi * pRegGivenI
      if (useImprint) {
        if (!(pRegGivenI > 1e-9)) {
          validImprint = false
        } else {
          expImprintRegals += qi * (1 / pRegGivenI)
        }
      }
    }

    if (!(pRegalCondTotal > 1e-9)) return null

    const transCost = transP.valid ? [{ resourceId: 'currency:transmutation', resourceName: '蜕变石', amount: 1 }] : []
    const altOnceRes = sumCosts([
      transCost,
      [{ resourceId: 'currency:alteration', resourceName: '改造石', amount: altsPerHit }],
      augsPerHit > 0 ? [{ resourceId: augId, resourceName: augName, amount: augsPerHit }] : []
    ])

    let totalResources
    let expectedAttempts
    let hitProbability
    if (useImprint) {
      if (!validImprint) return null
      totalResources = sumCosts([
        altOnceRes,
        [{ resourceId: 'beast:craicic-chimeral', resourceName: '深海奇美拉', amount: expImprintRegals }],
        [{ resourceId: regalId, resourceName: regalName, amount: expImprintRegals }]
      ])
      expectedAttempts = expImprintRegals
      hitProbability = 1 / expImprintRegals
    } else {
      const cycles = 1 / pRegalCondTotal
      const failScours = Math.max(0, cycles - 1)
      totalResources = sumCosts([
        scaleCosts(altOnceRes, cycles),
        [{ resourceId: regalId, resourceName: regalName, amount: cycles }],
        failScours > 0 ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: failScours }] : []
      ])
      expectedAttempts = altsPerHit * cycles
      hitProbability = pAltCycle * pRegalCondTotal
    }

    const priced = priceCostList(totalResources, priceMap)
    if (!priced.valid) return null

    const oppCount1 = 0
    const oppCount2 = 1
    const slotDist = [
      { p: side === 'prefix' ? 2 : oppCount1, s: side === 'suffix' ? 2 : oppCount1, prob: 1 - condTwoMod, condProb: 1 - condTwoMod },
      { p: side === 'prefix' ? 2 : oppCount2, s: side === 'suffix' ? 2 : oppCount2, prob: condTwoMod, condProb: condTwoMod }
    ].filter((x) => x.prob > 1e-6)

    return {
      valid: true,
      hitProbability,
      pRegalCondTotal,
      expectedAttempts,
      expectedChaos: priced.totalChaos,
      totalResources,
      usedAug: useAug,
      useImprint,
      altTargetSpecs: rollableAlt.flatMap((g) => g.specs),
      postRegalSlotDist: slotDist
    }
  }

  let best = null
  const consider = (res) => {
    if (res && (!best || res.expectedChaos < best.expectedChaos)) best = res
  }

  if (reqOnSide.length === 1 && poolsOnSide.length === 1 && poolsOnSide[0].optionalMinCount === 1) {
    const reqG = buildGroupInfo([reqOnSide[0]])
    const poolG = buildGroupInfo(poolsOnSide[0].specs)
    consider(evaluateBranch(reqG, () => poolG))
    consider(evaluateBranch(poolG, () => reqG))
  } else if (reqOnSide.length === 0 && poolsOnSide.length === 1 && poolsOnSide[0].optionalMinCount === 2) {
    const poolG = buildGroupInfo(poolsOnSide[0].specs)
    if (poolG.length >= 2) {
      consider(evaluateBranch(poolG, (g) => poolG.filter((x) => x.groupId !== g.groupId)))
    }
  } else if (reqOnSide.length === 0 && poolsOnSide.length === 2 && poolsOnSide[0].optionalMinCount === 1 && poolsOnSide[1].optionalMinCount === 1) {
    const g1 = buildGroupInfo(poolsOnSide[0].specs)
    const g2 = buildGroupInfo(poolsOnSide[1].specs)
    consider(evaluateBranch(g1, (g) => g2.filter((x) => x.groupId !== g.groupId)))
    consider(evaluateBranch(g2, (g) => g1.filter((x) => x.groupId !== g.groupId)))
  }

  return best || { valid: false }
}

/**
 * Exact absorbing-Markov MDP solver for Eldritch-dominated second side on 4-slot uninfluenced armour!
 * Optimally combines:
 *   - Eldritch Chaos Orb (rerolls dominated side completely, respecting fractured mods)
 *   - Optimal Bench Block + Eldritch Exalted Orb (1 or 2 consecutive slams!)
 *   - Remove Crafted Mods (1 Scouring) + Eldritch Orb of Annulment (100% safe removal of junk without hitting bench block!)
 *   - Direct Eldritch Orb of Annulment (when no bench block is present)
 *
 * Solves exact optimal policy & expected resource vector for achieving 1 natural target mod (+ required open slots)
 * on the dominated side without ever touching the completed opposite side!
 */
export function solveEldritchSecondSideMDP({
  dataset,
  base,
  itemLevel,
  variant,
  secondSide,
  oppFixedCount,
  targetSpec = null,
  targetSpecs = null,
  reqOpenAfter = 0,
  priceMap,
  hasFracturedOnSecondSide = false,
  benchSpecs = []
}) {
  if (!baseSupportsEldritch(base, variant)) return { valid: false }
  const maxSide = base.maxAffixes[secondSide]
  const fracCount = hasFracturedOnSecondSide ? 1 : 0
  if (fracCount + 1 + reqOpenAfter > maxSide) return { valid: false }

  const activeTargetList = Array.isArray(targetSpecs) && targetSpecs.length > 0
    ? targetSpecs.filter(Boolean)
    : (targetSpec ? [targetSpec] : [])
  if (!activeTargetList.length) return { valid: false }

  const domOrb = secondSide === 'prefix'
    ? { id: 'currency:lesser-eldritch-ember', name: '次级古灵余烬' }
    : { id: 'currency:lesser-eldritch-ichor', name: '次级古灵溶液' }
  const domP = resolveUnitChaos(domOrb.id, domOrb.name, priceMap)
  const ecP = resolveUnitChaos('currency:eldritch-chaos', '古灵混沌石', priceMap)
  const eeP = resolveUnitChaos('currency:eldritch-exalted', '古灵崇高石', priceMap)
  const eaP = resolveUnitChaos('currency:eldritch-annulment', '古灵无效石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  if (!domP.valid || (!ecP.valid && !(eeP.valid && eaP.valid))) return { valid: false }

  const emptyState = {
    rarity: 'rare',
    prefixes: [],
    suffixes: [],
    influences: [],
    meta: {}
  }
  if (variant?.kind === 'fractured' && variant.fracturedTierId) {
    const fracLoc = findTierById(dataset, variant.fracturedTierId)
    if (fracLoc?.modifier && fracLoc.modifier.affixType === secondSide) {
      const sideKey = secondSide === 'prefix' ? 'prefixes' : 'suffixes'
      emptyState[sideKey].push({
        goalId: fracLoc.modifier.goalId,
        modifierId: fracLoc.modifier.id,
        tierId: fracLoc.tier.id,
        groupId: fracLoc.modifier.groupId,
        affixType: secondSide,
        source: fracLoc.modifier.source || 'natural',
        fractured: true
      })
    }
  }
  const sidePool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, {
    sources: ['natural'],
    affixType: secondSide
  })
  const totalW = sidePool.reduce((s, e) => s + e.weight, 0)

  // Group target specs by unique groupId (supports both single target M=1 and N选1 pool M>=2!)
  const targetGroupMap = new Map()
  for (const sp of activeTargetList) {
    if (!targetGroupMap.has(sp.groupId)) targetGroupMap.set(sp.groupId, { groupId: sp.groupId, specs: [], totalW: 0, hitW: 0, missW: 0 })
    targetGroupMap.get(sp.groupId).specs.push(sp)
  }
  const targetGroupIds = new Set(targetGroupMap.keys())
  for (const e of sidePool) {
    const g = targetGroupMap.get(e.modifier.groupId)
    if (!g) continue
    g.totalW += e.weight
    if (g.specs.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp))) {
      g.hitW += e.weight
    }
  }
  const poolGroups = [...targetGroupMap.values()].filter((g) => g.totalW > 0).map((g) => ({
    ...g,
    missW: Math.max(0, g.totalW - g.hitW)
  }))
  const hitW = poolGroups.reduce((s, g) => s + g.hitW, 0)
  const targetModGroupW = poolGroups.reduce((s, g) => s + g.totalW, 0)
  const targetMissGroupW = Math.max(0, targetModGroupW - hitW)
  const poolGroupCount = poolGroups.length
  if (!(totalW > 0) || !(hitW > 0) || poolGroupCount === 0) return { valid: false }

  // Precompute exact Wallenius remaining (hitW, missW, totalW) after `b` distinct target groups are burned!
  // For M=1: b=0 -> (hitW, missW, targetModGroupW), b=1 -> (0, 0, 0) (100% identical to legacy!)
  // For M>=2: burning 1 pool group ONLY subtracts that burned group's weight instead of blocking the entire pool!
  const maxNonFrac = maxSide - fracCount
  const maxBurned = Math.min(poolGroupCount, maxNonFrac)
  const remPoolHitByBurn = new Array(maxBurned + 1).fill(0)
  const remPoolMissByBurn = new Array(maxBurned + 1).fill(0)
  const remPoolGroupWByBurn = new Array(maxBurned + 1).fill(0)
  remPoolHitByBurn[0] = hitW
  remPoolMissByBurn[0] = targetMissGroupW
  remPoolGroupWByBurn[0] = targetModGroupW

  if (poolGroupCount >= 2 && targetMissGroupW > 0) {
    const burnable = poolGroups.filter((g) => g.missW > 0)
    const bm = burnable.length
    const sumMiss = burnable.reduce((s, g) => s + g.missW, 0)
    if (maxBurned >= 1 && bm >= 1 && sumMiss > 0) {
      let eHit1 = 0
      let eMiss1 = 0
      let eTot1 = 0
      for (const g of burnable) {
        const p = g.missW / sumMiss
        eHit1 += p * (hitW - g.hitW)
        eMiss1 += p * (targetMissGroupW - g.missW)
        eTot1 += p * (targetModGroupW - g.totalW)
      }
      remPoolHitByBurn[1] = Math.max(0, eHit1)
      remPoolMissByBurn[1] = Math.max(0, eMiss1)
      remPoolGroupWByBurn[1] = Math.max(0, eTot1)
    }
    if (maxBurned >= 2 && bm >= 2 && sumMiss > 0) {
      let eHit2 = 0
      let eMiss2 = 0
      let eTot2 = 0
      for (let i = 0; i < bm; i += 1) {
        const gi = burnable[i]
        const s1 = sumMiss - gi.missW
        if (!(s1 > 0)) continue
        const pi = gi.missW / sumMiss
        for (let j = 0; j < bm; j += 1) {
          if (j === i) continue
          const gj = burnable[j]
          const pij = pi * (gj.missW / s1)
          eHit2 += pij * (hitW - gi.hitW - gj.hitW)
          eMiss2 += pij * (targetMissGroupW - gi.missW - gj.missW)
          eTot2 += pij * (targetModGroupW - gi.totalW - gj.totalW)
        }
      }
      remPoolHitByBurn[2] = Math.max(0, eHit2)
      remPoolMissByBurn[2] = Math.max(0, eMiss2)
      remPoolGroupWByBurn[2] = Math.max(0, eTot2)
    }
    if (maxBurned >= 3) {
      const ratio = poolGroupCount > 3 ? (poolGroupCount - 3) / poolGroupCount : 0
      remPoolHitByBurn[3] = hitW * ratio
      remPoolMissByBurn[3] = targetMissGroupW * ratio
      remPoolGroupWByBurn[3] = targetModGroupW * ratio
    }
  }

  // Find best bench block on secondSide for slamming targetSpec(s) (avoids ALL pool groupIds!)
  const slamBlockOpt = findOptimalBenchBlockForSlam(
    dataset,
    base,
    itemLevel,
    variant,
    emptyState,
    activeTargetList.length === 1 ? activeTargetList[0] : activeTargetList,
    priceMap,
    {
      slamCost: eeP.valid ? [{ resourceId: 'currency:eldritch-exalted', resourceName: '古灵崇高石', amount: 1 }] : [],
      forcedType: secondSide,
      sources: ['natural'],
      removeBlockAfter: false
    }
  )
  const blockCraft = slamBlockOpt.blockCraft
  const blockW = blockCraft
    ? sidePool.filter((e) => e.modifier.groupId === blockCraft.groupId).reduce((s, e) => s + e.weight, 0)
    : 0
  const blockCost = blockCraft ? blockCraft.cost : []
  const blockChaos = blockCraft ? blockCraft.chaosCost : 0

  // Average non-target group weight on secondSide for accurate 2nd-slam without-replacement probability
  const grpWeights = new Map()
  for (const e of sidePool) {
    if (targetGroupIds.has(e.modifier.groupId) || (blockCraft && e.modifier.groupId === blockCraft.groupId)) continue
    grpWeights.set(e.modifier.groupId, (grpWeights.get(e.modifier.groupId) || 0) + e.weight)
  }
  const junkGroupWeights = [...grpWeights.values()]
  const remJunkWByCount = computeExactRemainingJunkWeights(junkGroupWeights, maxNonFrac)
  const totalPureJunkW = junkGroupWeights.reduce((s, w) => s + w, 0)
  const avgOneTargetGroupW = poolGroupCount > 0 ? targetModGroupW / poolGroupCount : 0
  const removedJunkW = (count) => {
    const c = Math.max(0, Math.min(maxNonFrac, Math.round(Number(count) || 0)))
    return Math.max(0, totalPureJunkW - (remJunkWByCount[c] ?? 0))
  }

  // P0-2 & Opportunistic Finish: Track same-side finish bench target in {0:unseen, 1:low-tier conflict, 2:natural-hit >= required!}
  const sameSideBenchSpecs = (benchSpecs || []).filter(
    (bs) => bs && bs.affixType === secondSide && bs.groupId && !targetGroupIds.has(bs.groupId)
  )
  const finishGroupSet = new Set(sameSideBenchSpecs.map((bs) => bs.groupId))
  let finishConflictW = 0
  let finishQualW = 0
  let finishTotalGroupW = 0
  for (const e of sidePool) {
    if (!finishGroupSet.has(e.modifier.groupId)) continue
    finishTotalGroupW += e.weight
    const matchedBs = sameSideBenchSpecs.find((bs) => bs.groupId === e.modifier.groupId)
    if (matchedBs) {
      if (entrySatisfiesTargetSpec(e.modifier, e.tier, matchedBs)) finishQualW += e.weight
      else finishConflictW += e.weight
    }
  }
  const hasSingleNaturalFinishBench = sameSideBenchSpecs.length === 1 && finishQualW > 0
  const hasFinishModel = finishConflictW > 0 || hasSingleNaturalFinishBench
  const maxBState = hasSingleNaturalFinishBench ? 2 : (finishConflictW > 0 ? 1 : 0)
  const blockMatchesFinish = Boolean(blockCraft && finishGroupSet.has(blockCraft.groupId))

  const slamProbs = (junkCount, blocked, burnedCount, bState = 0) => {
    const bIdx = Math.min(maxBurned, Math.max(0, Number(burnedCount) || 0))
    const curHitW = remPoolHitByBurn[bIdx] || 0
    const curMissW = remPoolMissByBurn[bIdx] || 0
    const removedBurnedW = Math.max(0, targetModGroupW - (remPoolGroupWByBurn[bIdx] || 0))
    const removedBlockW = blocked ? blockW : 0
    const removedFinishW = (bState > 0 && !blockMatchesFinish) ? finishTotalGroupW : 0
    const denom = Math.max(
      curHitW + curMissW > 0 ? (curHitW + curMissW) : 1,
      totalW - removedBurnedW - removedBlockW - removedFinishW - removedJunkW(junkCount)
    )
    const pHit = curHitW > 0 ? Math.min(1, curHitW / denom) : 0
    const pBurn = curMissW > 0 ? Math.min(1 - pHit, curMissW / denom) : 0
    const canRollFinish = hasFinishModel && bState === 0 && !(blocked && blockMatchesFinish)
    const pFConf = canRollFinish ? Math.min(1 - pHit - pBurn, finishConflictW / denom) : 0
    const pFNatHit = (canRollFinish && hasSingleNaturalFinishBench)
      ? Math.min(1 - pHit - pBurn - pFConf, finishQualW / denom)
      : 0
    const pJunk = Math.max(0, 1 - pHit - pBurn - pFConf - pFNatHit)
    return { pHit, pBurn, pFConf, pFNatHit, pJunk }
  }

  // P1-5 UNIFIED: Exact Eldritch Chaos outcome distribution matching manual/eldritch.js & groundTruthEvaluator.js:
  // targetCount = Math.max(1, Math.min(maxSide, total - oppFixedCount)), keeping any fractured mod in place!
  const chaosCountDist = new Map()
  for (const { count: tot, prob } of rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)) {
    const c = Math.max(fracCount, Math.max(1, Math.min(maxSide, tot - oppFixedCount)))
    chaosCountDist.set(c, (chaosCountDist.get(c) || 0) + prob)
  }

  const chaosTransitions = []
  for (const [sideCount, cProb] of chaosCountDist.entries()) {
    const draws = Math.max(0, sideCount - fracCount)
    // Exact forward DP over (hit in {0,1}, burned in 0..maxBurned, bState in 0..maxBState)
    let dist = new Map()
    dist.set('0:0:0', 1)
    for (let d = 0; d < draws; d += 1) {
      const next = new Map()
      const addP = (k, v) => { if (v > 1e-18) next.set(k, (next.get(k) || 0) + v) }
      for (const [k, prob] of dist) {
        const [hSt, burnSt, bSt] = k.split(':').map(Number)
        const drawnSpecial = hSt + burnSt + (bSt > 0 ? 1 : 0)
        const junkDrawn = Math.max(0, d - drawnSpecial)
        const curRemTargetW = hSt === 0 ? (remPoolGroupWByBurn[Math.min(maxBurned, burnSt)] || 0) : 0
        const curHitW = hSt === 0 ? (remPoolHitByBurn[Math.min(maxBurned, burnSt)] || 0) : 0
        const curMissW = hSt === 0 ? (remPoolMissByBurn[Math.min(maxBurned, burnSt)] || 0) : 0
        const remFinishW = (hasFinishModel && bSt === 0) ? finishTotalGroupW : 0
        // 匹配池（poolGroupCount >= 2）命中 1 条目标词进入 hSt=1 后，其余未抽中的匹配池词组仍属于可抽词池（归为杂词分母），不可白白抹除！
        const remOtherPoolW = (hSt === 1 && poolGroupCount >= 2)
          ? Math.max(0, (remPoolGroupWByBurn[Math.min(maxBurned, burnSt)] || 0) - avgOneTargetGroupW)
          : 0
        const remJunkW = Math.max(
          0,
          totalW - targetModGroupW - (hasFinishModel ? finishTotalGroupW : 0) - removedJunkW(junkDrawn) + remOtherPoolW
        )
        const denom0 = curRemTargetW + remFinishW + remJunkW
        if (!(denom0 > 0)) {
          addP(k, prob)
          continue
        }
        if (hSt === 0) {
          if (curHitW > 0) addP(`1:${burnSt}:${bSt}`, prob * (curHitW / denom0))
          if (curMissW > 0 && burnSt < maxBurned) addP(`0:${burnSt + 1}:${bSt}`, prob * (curMissW / denom0))
        }
        if (hasFinishModel && bSt === 0) {
          if (finishConflictW > 0) addP(`${hSt}:${burnSt}:1`, prob * (finishConflictW / denom0))
          if (finishQualW > 0) addP(`${hSt}:${burnSt}:${hasSingleNaturalFinishBench ? 2 : 0}`, prob * (finishQualW / denom0))
        }
        if (remJunkW > 0) addP(`${hSt}:${burnSt}:${bSt}`, prob * (remJunkW / denom0))
      }
      dist = next
    }
    for (const [k, prob] of dist) {
      const [hit, burned, bSt] = k.split(':').map(Number)
      const bSlot = bSt > 0 ? 1 : 0
      const junk = Math.max(0, draws - hit - burned - bSlot)
      chaosTransitions.push({ hit, burned, bState: bSt, junk, blocked: 0, prob: cProb * prob })
    }
  }

  // State space: (hit in {0, 1}, burned in 0..maxBurned, bState in 0..maxBState, junk in 0..maxNonFrac, blocked in {0, 1})
  const states = []
  const stateMap = new Map()
  for (let hit = 0; hit <= 1; hit += 1) {
    for (let burned = 0; burned <= maxBurned; burned += 1) {
      if (hit && burned && poolGroupCount === 1) continue
      if (hit + burned > maxNonFrac) continue
      for (let bState = 0; bState <= maxBState; bState += 1) {
        const bSlot = bState > 0 ? 1 : 0
        for (let junk = 0; junk <= maxNonFrac; junk += 1) {
          for (let blocked = 0; blocked <= 1; blocked += 1) {
            if (hit + burned + bSlot + junk + blocked > maxNonFrac) continue
            const key = `${hit}:${burned}:${bState}:${junk}:${blocked}`
            stateMap.set(key, states.length)
            states.push({ hit, burned, bState, junk, blocked, key })
          }
        }
      }
    }
  }

  const isGoal = (st) => {
    if (st.hit !== 1 || st.blocked === 1 || st.bState === 1) return false
    const bSlot = st.bState > 0 ? 1 : 0
    const open = maxNonFrac - st.hit - st.burned - bSlot - st.junk
    const effReqOpen = st.bState === 2 ? Math.max(0, reqOpenAfter - 1) : reqOpenAfter
    return open >= effReqOpen
  }

  const idxOf = (hit, burned, junk, blocked, bState = 0) => stateMap.get(`${hit}:${burned}:${bState}:${junk}:${blocked}`)

  const actionsByState = states.map((st, sIdx) => {
    if (isGoal(st)) {
      return [{ kind: 'goal', cost: 0, resources: [], transitions: [{ next: sIdx, prob: 1 }] }]
    }
    const acts = []
    const bSlot = st.bState > 0 ? 1 : 0
    const totalUsed = st.hit + st.burned + bSlot + st.junk + st.blocked
    const canStillHitPool = st.hit === 0 && (remPoolHitByBurn[Math.min(maxBurned, st.burned)] || 0) > 0

    // 1. Remove Crafted Mod (if blocked === 1) -> costs 1 Scouring!
    if (st.blocked === 1 && scourP.valid) {
      acts.push({
        kind: 'remove-block',
        label: '移除工艺挡词',
        cost: scourP.unitChaos,
        resources: [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }],
        transitions: [{ next: idxOf(st.hit, st.burned, st.junk, 0, st.bState), prob: 1 }]
      })
    }

    // 2. Apply Bench Block (if canStillHitPool && blocked === 0 && room for block + slam!)
    if (
      canStillHitPool
      && st.blocked === 0
      && blockCraft
      && !(bSlot > 0 && blockMatchesFinish)
      && totalUsed + 2 <= maxNonFrac
      && scourP.valid
    ) {
      const blockLabelText = String(
        translateAffixTextToCn(blockCraft.displayText || blockCraft.text || blockCraft.name || '')
        || blockCraft.displayText
        || blockCraft.text
        || blockCraft.name
        || ''
      ).replace(/\r?\n/g, ' / ')
      acts.push({
        kind: 'apply-block',
        label: `工艺台挡词【${blockLabelText}】`,
        cost: blockChaos,
        resources: blockCost,
        transitions: [{ next: idxOf(0, st.burned, st.junk, 1, st.bState), prob: 1 }]
      })
    }

    // 3. Eldritch Exalted Orb (whenever pool still has positive remaining hitW & open slot!)
    if (canStillHitPool && eeP.valid && totalUsed < maxNonFrac) {
      const { pHit, pBurn, pFConf, pFNatHit, pJunk } = slamProbs(st.junk, st.blocked === 1, st.burned, st.bState)
      const transitions = []
      if (pHit > 0) transitions.push({ next: idxOf(1, st.burned, st.junk, st.blocked, st.bState), prob: pHit })
      if (pBurn > 0 && st.burned < maxBurned) transitions.push({ next: idxOf(0, st.burned + 1, st.junk, st.blocked, st.bState), prob: pBurn })
      if (pFConf > 0) transitions.push({ next: idxOf(0, st.burned, st.junk, st.blocked, 1), prob: pFConf })
      if (pFNatHit > 0) transitions.push({ next: idxOf(0, st.burned, st.junk, st.blocked, 2), prob: pFNatHit })
      if (pJunk > 0) transitions.push({ next: idxOf(0, st.burned, st.junk + 1, st.blocked, st.bState), prob: pJunk })
      acts.push({
        kind: 'eldritch-exalt',
        label: st.blocked ? '挡词后古灵崇高石' : '古灵崇高石',
        cost: eeP.unitChaos,
        resources: [{ resourceId: 'currency:eldritch-exalted', resourceName: '古灵崇高石', amount: 1 }],
        transitions
      })
    }

    // 4. Eldritch Orb of Annulment (if any non-fractured mod exists on secondSide!)
    if (eaP.valid && totalUsed > 0) {
      const transitions = []
      if (st.hit > 0) transitions.push({ next: idxOf(0, st.burned, st.junk, st.blocked, st.bState), prob: st.hit / totalUsed })
      if (st.burned > 0) transitions.push({ next: idxOf(st.hit, st.burned - 1, st.junk, st.blocked, st.bState), prob: st.burned / totalUsed })
      if (bSlot > 0) transitions.push({ next: idxOf(st.hit, st.burned, st.junk, st.blocked, 0), prob: 1 / totalUsed })
      if (st.junk > 0) transitions.push({ next: idxOf(st.hit, st.burned, st.junk - 1, st.blocked, st.bState), prob: st.junk / totalUsed })
      if (st.blocked > 0) transitions.push({ next: idxOf(st.hit, st.burned, st.junk, 0, st.bState), prob: st.blocked / totalUsed })
      acts.push({
        kind: 'eldritch-annul',
        label: '古灵无效石',
        cost: eaP.unitChaos,
        resources: [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: 1 }],
        transitions
      })
    }

    // 5. Eldritch Chaos Orb (rerolls entire secondSide, removes bench block & finish conflict too!)
    if (ecP.valid && (st.hit === 0 || st.bState === 1)) {
      const merged = new Map()
      for (const tr of chaosTransitions) {
        const nextIdx = idxOf(tr.hit, tr.burned, tr.junk, tr.blocked, tr.bState)
        if (nextIdx != null) merged.set(nextIdx, (merged.get(nextIdx) || 0) + tr.prob)
      }
      acts.push({
        kind: 'eldritch-chaos',
        label: '古灵混沌石',
        cost: ecP.unitChaos,
        resources: [{ resourceId: 'currency:eldritch-chaos', resourceName: '古灵混沌石', amount: 1 }],
        transitions: [...merged.entries()].map(([next, prob]) => ({ next, prob }))
      })
    }

    return acts
  })

  // Value Iteration + Exact Policy Iteration via Gaussian Elimination
  const n = states.length
  const V = new Array(n).fill(1e12)
  const policy = new Array(n).fill(0)
  for (let i = 0; i < n; i += 1) {
    if (isGoal(states[i])) V[i] = 0
  }

  for (let iter = 0; iter < 400; iter += 1) {
    let maxDiff = 0
    for (let i = 0; i < n; i += 1) {
      if (isGoal(states[i])) continue
      const acts = actionsByState[i]
      let bestV = 1e12
      let bestK = 0
      for (let k = 0; k < acts.length; k += 1) {
        let q = acts[k].cost
        for (const tr of acts[k].transitions) q += tr.prob * V[tr.next]
        if (q < bestV) {
          bestV = q
          bestK = k
        }
      }
      const diff = Math.abs(bestV - V[i])
      if (diff > maxDiff) maxDiff = diff
      V[i] = bestV
      policy[i] = bestK
    }
    if (maxDiff < 1e-10) break
  }

  // Exact policy iteration
  for (let pIter = 0; pIter < 12; pIter += 1) {
    const M = Array.from({ length: n }, (_, r) => {
      const row = new Array(n).fill(0)
      row[r] = 1
      return row
    })
    const rhs = new Array(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      if (isGoal(states[i])) continue
      const act = actionsByState[i][policy[i]]
      if (!act || V[i] >= 1e11) continue
      rhs[i] = act.cost
      for (const tr of act.transitions) M[i][tr.next] -= tr.prob
    }
    const exactV = solveLinearSystem(M, rhs)
    if (!exactV) break
    for (let i = 0; i < n; i += 1) {
      if (Number.isFinite(exactV[i]) && exactV[i] >= 0) V[i] = exactV[i]
    }
    let improved = false
    for (let i = 0; i < n; i += 1) {
      if (isGoal(states[i])) continue
      const acts = actionsByState[i]
      let bestV = V[i]
      let bestK = policy[i]
      for (let k = 0; k < acts.length; k += 1) {
        let q = acts[k].cost
        for (const tr of acts[k].transitions) q += tr.prob * V[tr.next]
        if (q < bestV - 1e-10) {
          bestV = q
          bestK = k
        }
      }
      if (bestK !== policy[i]) {
        policy[i] = bestK
        improved = true
      }
    }
    if (!improved) break
  }

  // Starting state from Stage 1
  const startStateIdx = idxOf(0, 0, Math.min(maxNonFrac, 1), 0) ?? idxOf(0, 0, 0, 0)
  if (startStateIdx == null || !(V[startStateIdx] < 1e11)) return { valid: false }

  // Exact expected resources from every state (solve per resource)
  const resIds = new Set()
  const resNames = new Map()
  for (let i = 0; i < n; i += 1) {
    const act = actionsByState[i][policy[i]]
    for (const r of act?.resources ?? []) {
      resIds.add(r.resourceId)
      resNames.set(r.resourceId, r.resourceName)
    }
  }

  const solveExpectedResourcesFrom = (initDist) => {
    const resources = [{ resourceId: domOrb.id, resourceName: domOrb.name, amount: 1 }]
    for (const resId of resIds) {
      const M = Array.from({ length: n }, (_, r) => {
        const row = new Array(n).fill(0)
        row[r] = 1
        return row
      })
      const rhs = new Array(n).fill(0)
      for (let i = 0; i < n; i += 1) {
        if (isGoal(states[i]) || V[i] >= 1e11) continue
        const act = actionsByState[i][policy[i]]
        if (!act) continue
        for (const r of act.resources) {
          if (r.resourceId === resId) rhs[i] += r.amount
        }
        for (const tr of act.transitions) M[i][tr.next] -= tr.prob
      }
      const sol = solveLinearSystem(M, rhs)
      if (sol) {
        let amt = 0
        for (const { idx, prob } of initDist) amt += prob * (sol[idx] || 0)
        if (amt > 1e-9) {
          resources.push({ resourceId: resId, resourceName: resNames.get(resId) || resId, amount: amt })
        }
      }
    }
    return sumCosts([resources])
  }

  const expectedCostFromDist = (initDist) => {
    let total = domP.unitChaos
    for (const { idx, prob } of initDist) total += prob * V[idx]
    return total
  }

  const solveTerminalJunkProbFrom = (initDist) => {
    const M = Array.from({ length: n }, (_, r) => {
      const row = new Array(n).fill(0)
      row[r] = 1
      return row
    })
    const rhs = new Array(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      if (isGoal(states[i])) {
        rhs[i] = states[i].junk > 0 ? 1 : 0
        continue
      }
      if (V[i] >= 1e11) continue
      const act = actionsByState[i][policy[i]]
      if (!act) continue
      for (const tr of act.transitions) M[i][tr.next] -= tr.prob
    }
    const sol = solveLinearSystem(M, rhs)
    if (!sol) return null
    let total = 0
    for (const { idx, prob } of initDist) total += prob * (sol[idx] || 0)
    return Math.max(0, Math.min(1, total))
  }

  // Export clean action policy map keyed by "hit:burned:bState:junk:blocked" (plus 4-tuple alias when bState === 0)
  const policyTable = {}
  let usesExalt = false
  let usesChaos = false
  let usesBlock = false
  for (let i = 0; i < n; i += 1) {
    const act = actionsByState[i][policy[i]]
    const kind = act ? act.kind : 'goal'
    policyTable[states[i].key] = kind
    if (states[i].bState === 0) {
      policyTable[`${states[i].hit}:${states[i].burned}:${states[i].junk}:${states[i].blocked}`] = kind
    }
    if (act?.kind === 'eldritch-exalt') usesExalt = true
    if (act?.kind === 'eldritch-chaos') usesChaos = true
    if (act?.kind === 'apply-block') usesBlock = true
  }

  return {
    valid: true,
    domOrb,
    domOrbChaos: domP.unitChaos,
    blockCraft,
    hasFinishConflictModel: hasFinishModel,
    hasSingleNaturalFinishBench,
    states,
    idxOf,
    V,
    policyTable,
    usesExalt,
    usesChaos,
    usesBlock,
    expectedCostFromDist,
    solveExpectedResourcesFrom,
    solveTerminalJunkProbFrom,
    slamHitProbUnblocked: slamProbs(0, false, false, 0).pHit,
    slamHitProbBlocked: slamProbs(0, true, false, 0).pHit,
    pBurnPerJunkDraw: totalW > 0 ? targetMissGroupW / totalW : 0,
    pHitPerJunkDraw: totalW > 0 ? hitW / totalW : 0,
    pFConfPerJunkDraw: totalW > 0 ? finishConflictW / totalW : 0,
    pFNatHitPerJunkDraw: totalW > 0 ? finishQualW / totalW : 0
  }
}

/**
 * Exact absorbing-Markov evaluation for Stage 1 (completed first side with cost E1) followed by
 * Stage 2 locked reroll (Harvest Reforge Tag or Veiled Chaos) that can fill all 3 slots on secondSide!
 *
 * Models the REAL PoE failure loop:
 *   S_ready (open slot on secondSide):
 *     Apply Lock + Reroll (cost C_attempt)
 *     - pHitClean -> DONE!
 *     - pHitBlocked (hit target but filled reqOpenAfter) -> Optimal Annul / Eldritch Annul rescue:
 *         if annul succeeds -> DONE!
 *         if annul bricks firstSide -> BACK TO STAGE 1 (pay E1)!
 *         if annul bricks secondSide target -> S_ready!
 *     - pMissOpen (missed target, still has >=1 open slot on secondSide) -> stay in S_ready!
 *     - pMissFull (missed target AND filled all 3 slots on secondSide -> CANNOT craft Lock!):
 *         if Eldritch Armour: pay Eldritch Annul (+ domOrb once) -> 100% safe back to S_ready!
 *         else (non-Eldritch): pay 1 Orb of Annulment ->
 *           pSave = removableSecond / totalRemovable -> back to S_ready!
 *           pBrick = 1 - pSave -> bricked firstSide -> BACK TO STAGE 1 (pay E1)!
 *
 * Returns exact closed-form Stage 1 restart multiplier & total expected cost!
 */
export function solveLockedRerollWithFullBrickMarkov({
  stage1Chaos,
  stage1RestartResetChaos = 0,
  attemptChaos,
  pHitClean,
  pHitRescued = 0,
  annulsPerHitRescueAttempt = 0,
  pHitRescueBrickStage1 = 0,
  pDirectBrickStage1 = 0,
  pMissFull,
  pMissFullFirst = 0,
  pMissBothFull = 0,
  firstFullJunkCount = 1,
  annulCostChaos,
  eldritchSafeAnnulCostChaos = null,
  nonFracFirstCount = 3,
  nonFracFirstJunkCount = 0,
  nonFracSecondFullCount = 3
}) {
  const pSuccess = pHitClean + pHitRescued
  if (!(pSuccess > 0)) return { valid: false }

  const useEldritchUnbrick = Number.isFinite(eldritchSafeAnnulCostChaos) && eldritchSafeAnnulCostChaos >= 0
  let unbrickAnnulCostPerTry = 0
  let pUnbrickBrickStage1 = 0
  let unbrickAnnulsPerTry = 0

  const pBoth = Math.max(0, Math.min(pMissFull || 0, pMissFullFirst || 0, pMissBothFull || 0))
  const pSecondOnly = Math.max(0, (pMissFull || 0) - pBoth)
  const pFirstOnly = Math.max(0, (pMissFullFirst || 0) - pBoth)

  const T = Math.max(0, nonFracFirstCount)
  const J = Math.max(0, nonFracFirstJunkCount)
  const J1 = Math.max(1, firstFullJunkCount)
  const S = Math.max(0, nonFracSecondFullCount)
  const SAvg = Math.max(1, Math.min(S, 1.5))

  if (pSecondOnly > 0) {
    if (useEldritchUnbrick) {
      unbrickAnnulCostPerTry += pSecondOnly * eldritchSafeAnnulCostChaos
      unbrickAnnulsPerTry += pSecondOnly
    } else if (Number.isFinite(annulCostChaos) && annulCostChaos >= 0) {
      // P1-1 EXACT ABSORBING MARKOV FOR MULTI-STEP FULL-SLOT ANNULMENT WITH FIRST-SIDE JUNK:
      // T = vulnerable non-fractured first-side TARGETS, J = non-fractured first-side JUNK, S = non-fractured second-side mods.
      // By symmetry: pBrick = T / (T + S), and E[annuls] = 1 + J / (T + S + 1)!
      const pBrickGivenFull = (T + S) > 0 ? T / (T + S) : 1
      const annulsPerFull = (T + S + 1) > 0 ? 1 + (J / (T + S + 1)) : 1
      unbrickAnnulCostPerTry += pSecondOnly * annulsPerFull * annulCostChaos
      unbrickAnnulsPerTry += pSecondOnly * annulsPerFull
      pUnbrickBrickStage1 += pSecondOnly * pBrickGivenFull
    } else {
      pUnbrickBrickStage1 += pSecondOnly
    }
  }

  // P0-1: Unbricking protected firstSide when reqOpenFirstAfter > 0 was filled by a junk mod on miss
  if (pFirstOnly > 0) {
    if (useEldritchUnbrick) {
      const pBrickFirst = (T + J1) > 0 ? T / (T + J1) : 1
      unbrickAnnulCostPerTry += pFirstOnly * eldritchSafeAnnulCostChaos
      unbrickAnnulsPerTry += pFirstOnly
      pUnbrickBrickStage1 += pFirstOnly * pBrickFirst
    } else if (Number.isFinite(annulCostChaos) && annulCostChaos >= 0) {
      const pBrickFirst = (T + J1) > 0 ? T / (T + J1) : 1
      const annulsPerFirst = (T + J1 + 1) > 0 ? 1 + (SAvg / (T + J1 + 1)) : 1
      unbrickAnnulCostPerTry += pFirstOnly * annulsPerFirst * annulCostChaos
      unbrickAnnulsPerTry += pFirstOnly * annulsPerFirst
      pUnbrickBrickStage1 += pFirstOnly * pBrickFirst
    } else {
      pUnbrickBrickStage1 += pFirstOnly
    }
  }

  // P0-1: Both firstSide (need open slot) and secondSide (full) blocked on miss
  if (pBoth > 0) {
    if (useEldritchUnbrick) {
      const pBrickFirst = (T + J1) > 0 ? T / (T + J1) : 1
      const annulsBoth = 1 + (1 - pBrickFirst)
      unbrickAnnulCostPerTry += pBoth * annulsBoth * eldritchSafeAnnulCostChaos
      unbrickAnnulsPerTry += pBoth * annulsBoth
      pUnbrickBrickStage1 += pBoth * pBrickFirst
    } else if (Number.isFinite(annulCostChaos) && annulCostChaos >= 0) {
      // Exact absorbing expectation when BOTH firstSide (J1 junk) and secondSide (S mods) need >=1 annulment:
      // Step 1 draws uniformly from (T + J1 + S):
      //   - Hit T (T/tot): immediate brick, 1 annul used.
      //   - Hit J1 (J1/tot): firstSide cleared; now need >=1 from S while (J1-1) neutral mods remain ->
      //       pSurvive = S / (T + S), extra annuls = 1 + max(0, J1 - 1) / (T + S + 1).
      //   - Hit S (S/tot): secondSide cleared; now need >=1 from J1 while (S-1) neutral mods remain ->
      //       pSurvive = J1 / (T + J1), extra annuls = 1 + max(0, S - 1) / (T + J1 + 1).
      const tot = T + J1 + S
      const pSurviveBoth = tot > 0
        ? ((J1 / tot) * ((T + S) > 0 ? S / (T + S) : 0)) + ((S / tot) * ((T + J1) > 0 ? J1 / (T + J1) : 0))
        : 0
      const pBrickBoth = Math.max(0, 1 - pSurviveBoth)
      const extraAfterJ1 = (T + S + 1) > 0 ? 1 + (Math.max(0, J1 - 1) / (T + S + 1)) : 1
      const extraAfterS = (T + J1 + 1) > 0 ? 1 + (Math.max(0, S - 1) / (T + J1 + 1)) : 1
      const annulsBoth = tot > 0
        ? 1 + (J1 / tot) * extraAfterJ1 + (S / tot) * extraAfterS
        : 1
      unbrickAnnulCostPerTry += pBoth * annulsBoth * annulCostChaos
      unbrickAnnulsPerTry += pBoth * annulsBoth
      pUnbrickBrickStage1 += pBoth * pBrickBoth
    } else {
      pUnbrickBrickStage1 += pBoth
    }
  }

  const pBrickTotal = pHitRescueBrickStage1 + pUnbrickBrickStage1 + Math.max(0, Number(pDirectBrickStage1) || 0)

  // Exact absorbing Markov chain (including state-reset cost c_reset when restarting Stage 1 from Rare):
  // E_total = E_stage1 + (pBrickTotal / pSuccess) * (E_stage1 + c_reset) + (c_att + c_unbrick + c_rescue) / pSuccess
  const expectedAttempts = 1 / pSuccess
  const expectedStage1Restarts = pBrickTotal / pSuccess
  const stage1Multiplier = 1 + expectedStage1Restarts
  const expectedUnbrickAnnuls = unbrickAnnulsPerTry * expectedAttempts
  const expectedRescueAnnuls = annulsPerHitRescueAttempt * expectedAttempts
  const rescueAnnulCost = Number.isFinite(annulCostChaos) ? annulsPerHitRescueAttempt * annulCostChaos : 0
  const restartResetChaos = expectedStage1Restarts * Math.max(0, Number(stage1RestartResetChaos) || 0)
  const stage2DirectChaos = expectedAttempts * (attemptChaos + unbrickAnnulCostPerTry + rescueAnnulCost) + restartResetChaos
  const totalChaos = stage1Multiplier * stage1Chaos + stage2DirectChaos

  return {
    valid: true,
    pSuccess,
    expectedAttempts,
    expectedStage1Restarts,
    stage1Multiplier,
    expectedUnbrickAnnuls,
    expectedRescueAnnuls,
    usedEldritchUnbrick: useEldritchUnbrick && ((pMissFull || 0) > 0 || (pMissFullFirst || 0) > 0),
    restartResetChaos,
    stage2DirectChaos,
    totalChaos
  }
}

/**
 * Exact Veiled Chaos Orb outcome probabilities (NO magic numbers like 0.92 / 0.72 / 0.78!).
 * Computes exact probabilities over PoE's 4/5/6 affix-count distribution when rolling a locked item.
 */
export function computeExactVeiledChaosMetrics({
  dataset,
  base,
  itemLevel,
  variant,
  firstSide,
  firstSideCount,
  secondSideFracCount = 0,
  veiledTarget,
  reqOpenFirstAfter = 0,
  reqOpenSecondAfter = 0,
  priceMap,
  benchSpecs = []
}) {
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix
  const maxFirst = base.maxAffixes[firstSide]
  const maxSecond = base.maxAffixes[secondSide]

  const openFirst = maxFirst - firstSideCount
  const openSecondInit = maxSecond - secondSideFracCount
  if (openSecondInit < 1) return { valid: false }

  // When Veiled Chaos clears unlocked mods, availableVeiledPositions checks both sides for open slots & >=3 families
  const sidePlacementProb = openFirst <= 0 ? 1 : 0.5
  // P0-4: Explicit probability that Veiled mod lands on firstSide and pollutes it when openFirst > 0!
  const pFirstSidePollute = 1 - sidePlacementProb

  // Build state with pending veil on secondSide to find optimal bench block & exact 3-choice unveil prob
  const stateWithVeil = {
    rarity: 'rare',
    prefixes: [],
    suffixes: [],
    influences: variant?.influences ?? [],
    meta: {}
  }
  stateWithVeil[secondSide === 'prefix' ? 'prefixes' : 'suffixes'].push({
    goalId: `veiled-pending:${secondSide}`,
    modifierId: `veiled-pending:${secondSide}`,
    tierId: `veiled-pending:${secondSide}`,
    groupId: `veiled-pending:${secondSide}`,
    affixType: secondSide,
    source: 'veiled-pending',
    veiled: true
  })

  const unveilOpt = findOptimalBenchBlockForUnveil(
    dataset,
    base,
    itemLevel,
    variant,
    stateWithVeil,
    secondSide,
    veiledTarget,
    priceMap
  )
  if (!(unveilOpt.unblockedProbability > 0) && !(unveilOpt.probability > 0)) {
    return { valid: false }
  }

  // Compute exact distribution of how many mods land on secondSide after Veiled Chaos (including the veiled mod + fractured)
  // Note: when firstSide is FULL (openFirst === 0), ALL remaining mods (total - firstSideCount) land on secondSide!
  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyPool = eligibleModifierTiers(dataset, base, itemLevel, variant, { prefixes: [], suffixes: [] }, { sources })
  const firstPoolW = emptyPool.filter((e) => e.modifier.affixType === firstSide).reduce((s, e) => s + e.weight, 0)
  const secondPoolW = emptyPool.filter((e) => e.modifier.affixType === secondSide).reduce((s, e) => s + e.weight, 0)
  const pExtraOnSecond = (firstPoolW + secondPoolW) > 0 ? secondPoolW / (firstPoolW + secondPoolW) : 0.5

  // Forward DP for extra random draws after placing 1 veiled mod on secondSide (tracks BOTH c1 and c2 for P0-1 fractured-only!)
  const countDist = rareAffixCountDistribution(maxP + maxS)
  const secondCountProb = new Map() // secondCount -> prob (conditioned on veiled mod landing on secondSide)
  const jointCountProb = new Map() // `${c1}:${c2}` -> prob

  for (const { count: targetTotal, prob: cProb } of countDist) {
    let dist = new Map()
    dist.set(`${firstSideCount}:${secondSideFracCount + 1}`, 1)
    const startTotal = firstSideCount + secondSideFracCount + 1
    for (let step = startTotal; step < targetTotal; step += 1) {
      const next = new Map()
      for (const [k, p] of dist) {
        const [c1, c2] = k.split(':').map(Number)
        const can1 = c1 < maxFirst
        const can2 = c2 < maxSecond
        if (!can1 && !can2) {
          next.set(k, (next.get(k) || 0) + p)
        } else if (can1 && !can2) {
          next.set(`${c1 + 1}:${c2}`, (next.get(`${c1 + 1}:${c2}`) || 0) + p)
        } else if (!can1 && can2) {
          next.set(`${c1}:${c2 + 1}`, (next.get(`${c1}:${c2 + 1}`) || 0) + p)
        } else {
          next.set(`${c1 + 1}:${c2}`, (next.get(`${c1 + 1}:${c2}`) || 0) + p * (1 - pExtraOnSecond))
          next.set(`${c1}:${c2 + 1}`, (next.get(`${c1}:${c2 + 1}`) || 0) + p * pExtraOnSecond)
        }
      }
      dist = next
    }
    for (const [k, p] of dist) {
      const c2 = Number(k.split(':')[1])
      secondCountProb.set(c2, (secondCountProb.get(c2) || 0) + cProb * p)
      jointCountProb.set(k, (jointCountProb.get(k) || 0) + cProb * p)
    }
  }

  // Precompute low-tier finish bench conflict probability for extra random draws on BOTH sides (handles fractured-only!)
  const secondSideBench = (benchSpecs || []).filter((bs) => bs && bs.affixType === secondSide && bs.groupId)
  const firstSideBench = (benchSpecs || []).filter((bs) => bs && bs.affixType === firstSide && bs.groupId)
  const secondPoolEntries = emptyPool.filter((e) => e.modifier.affixType === secondSide)
  const firstPoolEntries = emptyPool.filter((e) => e.modifier.affixType === firstSide)
  let finishLowSecondW = 0
  for (const bs of secondSideBench) {
    for (const e of secondPoolEntries) {
      if (e.modifier.groupId === bs.groupId && !entrySatisfiesTargetSpec(e.modifier, e.tier, bs)) {
        finishLowSecondW += e.weight
      }
    }
  }
  let finishLowFirstW = 0
  for (const bs of firstSideBench) {
    for (const e of firstPoolEntries) {
      if (e.modifier.groupId === bs.groupId && !entrySatisfiesTargetSpec(e.modifier, e.tier, bs)) {
        finishLowFirstW += e.weight
      }
    }
  }
  const pSingleExtraSecondConflict = secondPoolW > 0 ? Math.min(1, finishLowSecondW / secondPoolW) : 0
  const pSingleExtraFirstConflict = firstPoolW > 0 ? Math.min(1, finishLowFirstW / firstPoolW) : 0

  // Now evaluate exact probabilities over joint (c1, c2) outcomes:
  let pHitClean = 0
  let pHitFullBlocked = 0
  let pHitFirstBlocked = 0
  let pMissFull = 0
  let pMissFullFirst = 0
  let pMissBothFull = 0
  let pMissFirstGrewClean = 0
  let pMissFirstGrewFull = 0
  let pMissFirstStayedFull = 0
  let pPolluteFullSecond = 0
  let pBlockApplied = 0
  let pBlockRemovedAfterHit = 0

  if (pFirstSidePollute > 0) {
    // When veiled mod lands on firstSide (filling c1 -> firstSideCount + 1), compute exact prob that secondSide ends up full!
    for (const { count: targetTotal, prob: cProb } of countDist) {
      let distPol = new Map()
      distPol.set(`${Math.min(maxFirst, firstSideCount + 1)}:${secondSideFracCount}`, 1)
      const startTotal = Math.min(maxFirst, firstSideCount + 1) + secondSideFracCount
      for (let step = startTotal; step < targetTotal; step += 1) {
        const next = new Map()
        for (const [k, p] of distPol) {
          const [c1, c2] = k.split(':').map(Number)
          const can1 = c1 < maxFirst
          const can2 = c2 < maxSecond
          if (!can1 && !can2) next.set(k, (next.get(k) || 0) + p)
          else if (can1 && !can2) next.set(`${c1 + 1}:${c2}`, (next.get(`${c1 + 1}:${c2}`) || 0) + p)
          else if (!can1 && can2) next.set(`${c1}:${c2 + 1}`, (next.get(`${c1}:${c2 + 1}`) || 0) + p)
          else {
            next.set(`${c1 + 1}:${c2}`, (next.get(`${c1 + 1}:${c2}`) || 0) + p * (1 - pExtraOnSecond))
            next.set(`${c1}:${c2 + 1}`, (next.get(`${c1}:${c2 + 1}`) || 0) + p * pExtraOnSecond)
          }
        }
        distPol = next
      }
      for (const [k, p] of distPol) {
        const c2 = Number(k.split(':')[1])
        if (c2 >= maxSecond) {
          pPolluteFullSecond += pFirstSidePollute * cProb * p
        }
      }
    }
  }

  for (const [k, prob] of jointCountProb.entries()) {
    const [c1, c2] = k.split(':').map(Number)
    const canBlock = c2 < maxSecond && Boolean(unveilOpt.blockCraft)
    const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability
    const pState = sidePlacementProb * prob
    const extraSecondRandom = Math.max(0, c2 - secondSideFracCount - 1)
    const extraFirstRandom = Math.max(0, c1 - firstSideCount)
    const pNoFinishConflict = Math.pow(Math.max(0, 1 - pSingleExtraSecondConflict), extraSecondRandom)
      * Math.pow(Math.max(0, 1 - pSingleExtraFirstConflict), extraFirstRandom)

    if (canBlock) {
      pBlockApplied += pState
    }

    const openFirstAfter = maxFirst - c1
    const openSecondAfter = maxSecond - c2
    if (openFirstAfter >= reqOpenFirstAfter && openSecondAfter >= reqOpenSecondAfter) {
      pHitClean += pState * pUnveil * pNoFinishConflict
      if (canBlock) pBlockRemovedAfterHit += pState * pUnveil
    } else if (openFirstAfter >= reqOpenFirstAfter && c2 >= maxSecond) {
      pHitFullBlocked += pState * pUnveil * pNoFinishConflict
    } else if (openFirstAfter < reqOpenFirstAfter && openSecondAfter >= reqOpenSecondAfter && extraFirstRandom > 0) {
      pHitFirstBlocked += pState * pUnveil * pNoFinishConflict
    }

    // Miss on a full secondSide or filled firstSide -> must unbrick before next lock!
    const missProb = pState * (1 - pUnveil * pNoFinishConflict)
    const missSecondFull = c2 >= maxSecond
    const missFirstFull = reqOpenFirstAfter > 0 && openFirstAfter < reqOpenFirstAfter
    if (missSecondFull) {
      pMissFull += missProb
    }
    if (missFirstFull) {
      pMissFullFirst += missProb
    }
    if (missSecondFull && missFirstFull) {
      pMissBothFull += missProb
    }
    if (c1 >= maxFirst && c1 > firstSideCount) {
      if (missSecondFull) pMissFirstGrewFull += missProb
      else pMissFirstGrewClean += missProb
    } else if (missSecondFull) {
      pMissFirstStayedFull += missProb
    }
  }

  return {
    valid: pHitClean + pHitFullBlocked + pHitFirstBlocked > 0,
    sidePlacementProb,
    pFirstSidePollute,
    pPolluteFullSecond,
    unveilOpt,
    secondCountProb,
    pHitClean,
    pHitFullBlocked,
    pHitFirstBlocked,
    pMissFull,
    pMissFullFirst,
    pMissBothFull,
    pMissFirstGrewClean,
    pMissFirstGrewFull,
    pMissFirstStayedFull,
    pBlockApplied,
    pBlockRemovedAfterHit,
    effectiveUnveilProb: pHitClean + pHitFullBlocked + pHitFirstBlocked
  }
}
