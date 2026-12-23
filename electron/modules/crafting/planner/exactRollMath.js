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
import { ELDRITCH_ITEM_CLASSES } from '../eldritchRules.js'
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
 * Summarizes a raw eligible pool into per-side total weights, group counts,
 * average non-target group weights (for accurate without-replacement subtraction),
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
  let nonTargetPrefixCount = 0
  let nonTargetSuffixCount = 0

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
        nonTargetPrefixCount += 1
      } else {
        nonTargetSuffixW += info.totalW
        nonTargetSuffixW2 += info.totalW * info.totalW
        nonTargetSuffixCount += 1
      }
    }
  }

  // Expected weight of a randomly drawn non-target group (size-biased expectation E[W_chosen] = sum(w^2) / sum(w))
  const expectedJunkGroupW = [
    nonTargetPrefixW > 0 ? nonTargetPrefixW2 / nonTargetPrefixW : 0,
    nonTargetSuffixW > 0 ? nonTargetSuffixW2 / nonTargetSuffixW : 0
  ]

  // Summarize each target index:
  // If resSwapPlan pools 3 resistance groups, hitting ANY 1 of them satisfies target i,
  // and once hit, that group is removed; hitting a failed tier of a target group also removes that group.
  const targetMeta = targetSpecs.map((spec, i) => {
    const groups = targetGroups[i]
    const totalGroupW = groups.reduce((s, g) => s + g.totalW, 0)
    const totalHitW = groups.reduce((s, g) => s + g.hitW, 0)
    const directHitW = groups.filter((g) => !g.swapElement).reduce((s, g) => s + g.hitW, 0)
    const swapHitByElement = new Map()
    for (const g of groups) {
      if (g.swapElement && g.hitW > 0) {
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
      directHitW,
      swapHitByElement,
      avgGroupW,
      isPooled: groups.length > 1
    }
  })

  return {
    totalW: [totalPrefixW, totalSuffixW],
    nonTargetW: [nonTargetPrefixW, nonTargetSuffixW],
    nonTargetCount: [nonTargetPrefixCount, nonTargetSuffixCount],
    expectedJunkGroupW,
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
  guaranteedAffix = null,
  tagPool = null,
  reqOpenP = 0,
  reqOpenS = 0,
  resSwapPlan = null,
  benchSpecs = []
}) {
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

  // Check feasibility: every remaining target must have positive hit weight in mainPool or tagPool
  for (let i = 0; i < k; i += 1) {
    const canMain = mainStats.targetMeta[i].totalHitW > 0
    const canTag = tagStats ? tagStats.targetMeta[i].totalHitW > 0 : false
    if (!canMain && !canTag) {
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
  }

  // For each target i, track 3 states in base-3 (or 2 bits if k<=3):
  // 0 = not yet drawn, 1 = hit (target satisfied!), 2 = missed-tier (group permanently burned -> can never hit if non-pooled!)
  // Wait: if a non-pooled target rolls a lower tier (missed-tier), its ModGroup is occupied so it CANNOT be rolled again in this rare roll!
  // Tracking 3^k states: for k<=3, 3^3 = 27 states; for k=4, 3^4 = 81 states! Super tiny and 100% exact!
  const pow3 = [1]
  for (let i = 0; i < k; i += 1) pow3.push(pow3[i] * 3)
  const numMasks = pow3[k]

  const getDigit = (mask, i) => Math.floor(mask / pow3[i]) % 3
  const setDigit = (mask, i, val) => mask + (val - getDigit(mask, i)) * pow3[i]

  // Helper to perform 1 random draw from `poolStats`
  const stepDraw = (distMap, poolStats) => {
    const next = new Map()
    const addProb = (key, p) => {
      if (!(p > 1e-18)) return
      next.set(key, (next.get(key) || 0) + p)
    }

    for (const [key, prob] of distMap) {
      const p = key & 7
      const s = (key >> 3) & 7
      const mask = key >> 6
      const canP = p < maxP
      const canS = s < maxS
      if (!canP && !canS) {
        addProb(key, prob)
        continue
      }

      // Compute how many non-target junk mods were already drawn on each side
      let targetDrawnP = 0
      let targetDrawnS = 0
      let removedTargetW_P = 0
      let removedTargetW_S = 0
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        if (d > 0) {
          const tm = poolStats.targetMeta[i]
          if (tm.side === 0) {
            targetDrawnP += 1
            removedTargetW_P += tm.isPooled ? tm.avgGroupW : tm.totalGroupW
          } else {
            targetDrawnS += 1
            removedTargetW_S += tm.isPooled ? tm.avgGroupW : tm.totalGroupW
          }
        }
      }

      const junkP = Math.max(0, (p - initP) - targetDrawnP)
      const junkS = Math.max(0, (s - initS) - targetDrawnS)

      // Remaining available weight per side
      const remJunkP = canP ? Math.max(0, poolStats.nonTargetW[0] - junkP * poolStats.expectedJunkGroupW[0]) : 0
      const remJunkS = canS ? Math.max(0, poolStats.nonTargetW[1] - junkS * poolStats.expectedJunkGroupW[1]) : 0

      // Remaining active target weights
      let remTargetP = 0
      let remTargetS = 0
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        const tm = poolStats.targetMeta[i]
        if (d === 0) {
          if (tm.side === 0 && canP) remTargetP += tm.totalGroupW
          if (tm.side === 1 && canS) remTargetS += tm.totalGroupW
        } else if (d === 2 && tm.isPooled) {
          // Pooled resistance: 1 sibling burned as low tier, remaining siblings still in pool!
          const remW = Math.max(0, tm.totalGroupW - tm.avgGroupW)
          if (tm.side === 0 && canP) remTargetP += remW
          if (tm.side === 1 && canS) remTargetS += remW
        } else if (d === 1 && tm.isPooled) {
          // Already satisfied via 1 element, other sibling elements still act as junk weight in pool
          const remW = Math.max(0, tm.totalGroupW - tm.avgGroupW)
          if (tm.side === 0 && canP) remTargetP += remW
          if (tm.side === 1 && canS) remTargetS += remW
        }
      }

      const totalRemW = remJunkP + remJunkS + remTargetP + remTargetS
      if (!(totalRemW > 0)) {
        addProb(key, prob)
        continue
      }

      // 1) Junk transitions (including already-satisfied pooled sibling groups)
      let extraJunkP = remJunkP
      let extraJunkS = remJunkS
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        const tm = poolStats.targetMeta[i]
        if (d === 1 && tm.isPooled) {
          const remW = Math.max(0, tm.totalGroupW - tm.avgGroupW)
          if (tm.side === 0 && canP) extraJunkP += remW
          if (tm.side === 1 && canS) extraJunkS += remW
        }
      }
      if (canP && extraJunkP > 0) {
        addProb(((mask << 6) | (s << 3) | (p + 1)), prob * (extraJunkP / totalRemW))
      }
      if (canS && extraJunkS > 0) {
        addProb(((mask << 6) | ((s + 1) << 3) | p), prob * (extraJunkS / totalRemW))
      }

      // 2) Active target transitions
      for (let i = 0; i < k; i += 1) {
        const d = getDigit(mask, i)
        if (d === 1) continue
        const tm = poolStats.targetMeta[i]
        if (tm.side === 0 && !canP) continue
        if (tm.side === 1 && !canS) continue

        let grpW = 0
        let hitW = 0
        if (d === 0) {
          grpW = tm.totalGroupW
          hitW = tm.totalHitW
        } else if (d === 2 && tm.isPooled) {
          const scale = Math.max(0, (tm.groupCount - 1) / tm.groupCount)
          grpW = tm.totalGroupW * scale
          hitW = tm.totalHitW * scale
        }
        if (!(grpW > 0)) continue

        const missW = Math.max(0, grpW - hitW)
        const nextP = tm.side === 0 ? p + 1 : p
        const nextS = tm.side === 1 ? s + 1 : s

        if (hitW > 0) {
          const nextMask = setDigit(mask, i, 1)
          addProb(((nextMask << 6) | (nextS << 3) | nextP), prob * (hitW / totalRemW))
        }
        if (missW > 0) {
          const nextMask = d === 0 ? setDigit(mask, i, 2) : mask
          addProb(((nextMask << 6) | (nextS << 3) | nextP), prob * (missW / totalRemW))
        }
      }
    }
    return next
  }

  // Initial state before random draws
  let currentDist = new Map()
  currentDist.set(((0 << 6) | (initS << 3) | initP), 1)

  const swapIdx = resSwapPlan?.applicable
    ? remainingTargets.findIndex((s) => s === resSwapPlan.targetSpec)
    : -1

  // If Harvest guaranteed tagPool exists, perform 1 guaranteed tag draw first
  let tagHitDist = null
  if (tagStats) {
    currentDist = stepDraw(currentDist, tagStats)
    if (swapIdx >= 0) {
      tagHitDist = new Map()
      const remDist = new Map()
      for (const [key, prob] of currentDist) {
        if (getDigit(key >> 6, swapIdx) === 1) tagHitDist.set(key, prob)
        else remDist.set(key, prob)
      }
      currentDist = remDist
    }
  }

  // Accumulate final distribution weighted by PoE's 4/5/6 (or 3/4) target affix count distribution
  const countDist = rareAffixCountDistribution(maxP + maxS)
  const finalDist = new Map()
  const finalTagHitDist = tagHitDist ? new Map() : null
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
      if (tagHitDist) {
        addToMap(finalDist, tagHitDist, entry.prob)
        addToMap(finalTagHitDist, tagHitDist, entry.prob)
      }
    }
  }

  for (let total = startTotal + 1; total <= maxTargetCount; total += 1) {
    currentDist = stepDraw(currentDist, mainStats)
    if (tagHitDist) tagHitDist = stepDraw(tagHitDist, mainStats)
    const matched = countDist.find((c) => c.count === total)
    if (matched) {
      addToMap(finalDist, currentDist, matched.prob)
      if (tagHitDist) {
        addToMap(finalDist, tagHitDist, matched.prob)
        addToMap(finalTagHitDist, tagHitDist, matched.prob)
      }
    }
  }

  // Aggregate exact metrics from finalDist
  let allHitMask = 0
  for (let i = 0; i < k; i += 1) allHitMask += pow3[i] // every digit === 1

  const isAllHit = (mask) => mask === allHitMask

  const targetPCount = targetSpecs.filter((s) => s.affixType === 'prefix').length
  const targetSCount = targetSpecs.filter((s) => s.affixType === 'suffix').length
  const fracPCount = basePrefixes.filter((a) => a.fractured).length
  const fracSCount = baseSuffixes.filter((a) => a.fractured).length
  const fracTargetPCount = preHitFixedP.filter((a) => a._isFrac).length
  const fracTargetSCount = preHitFixedS.filter((a) => a._isFrac).length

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
      const baseW = mainStats.nonTargetW[info.side]
      const avgW = mainStats.expectedJunkGroupW[info.side]
      if (!(baseW > 0)) continue
      let pNotDrawn = 1
      for (let j = 0; j < m; j += 1) {
        const remW = Math.max(info.grpW, baseW - j * avgW)
        pNotDrawn *= Math.max(0, 1 - info.grpW / remW)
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
  const blockedMap = new Map()
  const hitSlotMap = new Map()

  for (const [key, prob] of finalDist) {
    const p = key & 7
    const s = (key >> 3) & 7
    const mask = key >> 6

    if (!isAllHit(mask)) {
      if (p >= maxP) missFullPProb += prob
      if (s >= maxS) missFullSProb += prob
      continue
    }

    const junkPForConflict = Math.max(0, p - targetPCount - Math.max(0, fracPCount - fracTargetPCount))
    const junkSForConflict = Math.max(0, s - targetSCount - Math.max(0, fracSCount - fracTargetSCount))
    const effProb = prob * probNoBenchConflict(junkPForConflict, junkSForConflict)
    if (!(effProb > 1e-18)) continue

    pHitTotal += effProb
    const slotKey = `${p}:${s}`
    hitSlotMap.set(slotKey, (hitSlotMap.get(slotKey) || 0) + effProb)

    const openP = maxP - p
    const openS = maxS - s
    if (openP >= reqOpenP && openS >= reqOpenS) {
      pHitClean += effProb
      continue
    }

    // Blocked by missing open slot(s)
    const needP = openP < reqOpenP
    const needS = openS < reqOpenS
    if (needP && needS) continue

    const lackingSide = needP ? 'prefix' : 'suffix'
    const vulnOnP = Math.max(0, targetPCount - fracTargetPCount)
    const vulnOnS = Math.max(0, targetSCount - fracTargetSCount)
    const nonFracP = Math.max(0, p - fracPCount)
    const nonFracS = Math.max(0, s - fracSCount)
    const junkOnP = Math.max(0, nonFracP - vulnOnP)
    const junkOnS = Math.max(0, nonFracS - vulnOnS)

    const helpfulJunk = lackingSide === 'prefix' ? junkOnP : junkOnS
    const neutralJunk = lackingSide === 'prefix' ? junkOnS : junkOnP
    const vulnLacking = lackingSide === 'prefix' ? vulnOnP : vulnOnS
    const vulnOther = lackingSide === 'prefix' ? vulnOnS : vulnOnP
    if (helpfulJunk <= 0) continue

    const bKey = `${lackingSide}:${helpfulJunk}:${neutralJunk}:${vulnLacking}:${vulnOther}`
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
        vulnerableTargets: vulnLacking + vulnOther
      })
    }
  }

  // Exact conditional swap share when resSwapPlan is active (blending tagPool draw vs mainPool draws!)
  const swapSharesByElement = new Map()
  if (swapIdx >= 0 && pHitTotal > 0) {
    const tm = mainStats.targetMeta[swapIdx]
    const tagTm = tagStats?.targetMeta[swapIdx]
    let pHitFromTag = 0
    if (finalTagHitDist) {
      for (const [key, prob] of finalTagHitDist) {
        if (isAllHit(key >> 6)) pHitFromTag += prob
      }
    }
    const fracFromTag = Math.max(0, Math.min(1, pHitFromTag / pHitTotal))
    const fracFromMain = 1 - fracFromTag

    const allEls = new Set([
      ...(tagTm ? tagTm.swapHitByElement.keys() : []),
      ...tm.swapHitByElement.keys()
    ])
    for (const el of allEls) {
      const tagShare = tagTm && tagTm.totalHitW > 0 ? (tagTm.swapHitByElement.get(el) || 0) / tagTm.totalHitW : 0
      const mainShare = tm.totalHitW > 0 ? (tm.swapHitByElement.get(el) || 0) / tm.totalHitW : 0
      const combined = fracFromTag * tagShare + fracFromMain * mainShare
      if (combined > 1e-12) {
        swapSharesByElement.set(el, combined)
      }
    }
  }

  const hitSlotDist = [...hitSlotMap.entries()].map(([slotKey, prob]) => {
    const [p, s] = slotKey.split(':').map(Number)
    return { p, s, prob, condProb: pHitTotal > 0 ? prob / pHitTotal : 0 }
  })

  return {
    pHitClean,
    pHitTotal,
    blockedOutcomes: [...blockedMap.values()],
    hitSlotDist,
    missFullPProb,
    missFullSProb,
    swapSharesByElement
  }
}

/**
 * Exact analytical evaluation for Alteration + Augmentation (1-mod or cross-side 2-mod magic roll).
 */
export function computeExactMagicAltAug({
  dataset,
  base,
  itemLevel,
  variant,
  targetSpecs,
  priceMap,
  useFoulbornAug = false,
  requireRegal = false,
  useFoulbornRegal = false,
  reqOpenP = 0,
  reqOpenS = 0,
  isolateCleanRare = false
}) {
  if (variant?.kind === 'fractured') return { valid: false }
  if (!targetSpecs?.length || targetSpecs.length > 2) return { valid: false }

  const prefixes = targetSpecs.filter((s) => s.affixType === 'prefix')
  const suffixes = targetSpecs.filter((s) => s.affixType === 'suffix')
  if (prefixes.length > 1 || suffixes.length > 1) return { valid: false }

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

  if (!altP.valid || !augP.valid) return { valid: false }
  if (useFoulbornAug && !foulAugP.valid) return { valid: false }
  if (requireRegal && !(useFoulbornRegal ? foulRegalP.valid : regalP.valid)) return { valid: false }

  const augPoolP = useFoulbornAug ? foulbornTierFilter(pPool) : pPool
  const augPoolS = useFoulbornAug ? foulbornTierFilter(sPool) : sPool
  const augPW = augPoolP.reduce((s, e) => s + e.weight, 0)
  const augSW = augPoolS.reduce((s, e) => s + e.weight, 0)
  const augResId = useFoulbornAug ? 'currency:foulborn-augmentation' : 'currency:augmentation'
  const augResName = useFoulbornAug ? '秽生增幅石' : '增幅石'

  let pCycleHit = 0
  let augRatePerAlt = 0
  let condTwoModMagicProb = 0 // conditioned on magic hit, prob it has 2 mods (1P+1S) vs 1 mod

  if (targetSpecs.length === 1) {
    const t = targetSpecs[0]
    const isP = t.affixType === 'prefix'
    const sidePool = isP ? pPool : sPool
    const sideW = isP ? pW : sW
    const oppW = isP ? sW : pW
    const hitW = sidePool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, t)).reduce((s, e) => s + e.weight, 0)
    if (!(hitW > 0) || !(sideW > 0)) return { valid: false }

    const augSidePool = isP ? augPoolP : augPoolS
    const augSideW = isP ? augPW : augSW
    const augHitW = augSidePool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, t)).reduce((s, e) => s + e.weight, 0)
    const augShare = augSideW > 0 ? augHitW / augSideW : 0

    // 1-mod magic: 0.5 * hitW/totalW (target alone -> 1-mod hit), 0.5 * oppW/totalW (opposite alone -> click Aug!)
    const p1Hit = 0.5 * (hitW / totalW)
    const p1Opp = 0.5 * (oppW / totalW)
    const pAugHit = p1Opp * augShare
    // 2-mod magic: 1st mod on target side & hits OR 1st mod on opp side & 2nd mod hits
    const p2Hit = 0.5 * ((hitW / totalW) + (oppW / totalW) * (hitW / sideW))

    // Optimization: only click Aug on 1-mod-opp if cheaper per hit than clicking Alt!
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
    // Cross-side 2-mod target: 1 Prefix (tP) + 1 Suffix (tS) simultaneously on Magic item!
    const tP = prefixes[0]
    const tS = suffixes[0]
    const hitPW = pPool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, tP)).reduce((s, e) => s + e.weight, 0)
    const hitSW = sPool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, tS)).reduce((s, e) => s + e.weight, 0)
    if (!(hitPW > 0) || !(hitSW > 0) || !(pW > 0) || !(sW > 0)) return { valid: false }

    const augHitPW = augPoolP.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, tP)).reduce((s, e) => s + e.weight, 0)
    const augHitSW = augPoolS.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, tS)).reduce((s, e) => s + e.weight, 0)
    const augShareP = augPW > 0 ? augHitPW / augPW : 0
    const augShareS = augSW > 0 ? augHitSW / augSW : 0

    // 1-mod magic hits tP -> Aug for tS; 1-mod magic hits tS -> Aug for tP
    const p1P = 0.5 * (hitPW / totalW)
    const p1S = 0.5 * (hitSW / totalW)
    // 2-mod magic hits both (tP first then tS, OR tS first then tP)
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

  const transCost = transP.valid ? [{ resourceId: 'currency:transmutation', resourceName: '蜕变石', amount: 1 }] : []
  const transChaos = transP.valid ? transP.unitChaos : 0

  if (!requireRegal) {
    const totalRes = sumCosts([transCost, magicHitCosts])
    return {
      valid: true,
      hitProbability: pCycleHit,
      expectedAttempts: altsPerMagicHit,
      expectedChaos: transChaos + magicPriced.totalChaos,
      totalResources: totalRes,
      condTwoModMagicProb,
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

  if (targetSpecs.length === 2) {
    // Always starts (1, 1) -> Regal produces (2, 1) or (1, 2)
    pushSlot(2, 1, pRegalPrefix)
    pushSlot(1, 2, pRegalSuffix)
  } else {
    const isP = targetSpecs[0].affixType === 'prefix'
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
  const targetPCount = prefixes.length
  const targetSCount = suffixes.length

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
    postRegalSlotDist: [{ p: targetPCount, s: targetSCount, prob: 1 }],
    usesAnnulCleanup: true,
    annulWinProb: totalWinProb
  }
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
  targetSpec,
  reqOpenAfter = 0,
  priceMap,
  hasFracturedOnSecondSide = false
}) {
  if (!baseSupportsEldritch(base, variant)) return { valid: false }
  const maxSide = base.maxAffixes[secondSide]
  const fracCount = hasFracturedOnSecondSide ? 1 : 0
  if (fracCount + 1 + reqOpenAfter > maxSide) return { valid: false }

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
  const sidePool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, {
    sources: ['natural'],
    affixType: secondSide
  })
  const totalW = sidePool.reduce((s, e) => s + e.weight, 0)
  const hitW = sidePool
    .filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, targetSpec))
    .reduce((s, e) => s + e.weight, 0)
  if (!(totalW > 0) || !(hitW > 0)) return { valid: false }

  // Find best bench block on secondSide for slamming targetSpec
  const slamBlockOpt = findOptimalBenchBlockForSlam(dataset, base, itemLevel, variant, emptyState, targetSpec, priceMap, {
    slamCost: eeP.valid ? [{ resourceId: 'currency:eldritch-exalted', resourceName: '古灵崇高石', amount: 1 }] : [],
    forcedType: secondSide,
    sources: ['natural'],
    removeBlockAfter: false
  })
  const blockCraft = slamBlockOpt.blockCraft
  const blockW = blockCraft
    ? sidePool.filter((e) => e.modifier.groupId === blockCraft.groupId).reduce((s, e) => s + e.weight, 0)
    : 0
  const blockCost = blockCraft ? blockCraft.cost : []
  const blockChaos = blockCraft ? blockCraft.chaosCost : 0

  // Average non-target group weight on secondSide for accurate 2nd-slam without-replacement probability
  const grpWeights = new Map()
  for (const e of sidePool) {
    if (e.modifier.groupId === targetSpec.groupId || (blockCraft && e.modifier.groupId === blockCraft.groupId)) continue
    grpWeights.set(e.modifier.groupId, (grpWeights.get(e.modifier.groupId) || 0) + e.weight)
  }
  let sumW = 0
  let sumW2 = 0
  for (const w of grpWeights.values()) {
    sumW += w
    sumW2 += w * w
  }
  const avgJunkW = sumW > 0 ? sumW2 / sumW : 0

  const targetModGroupW = sidePool
    .filter((e) => e.modifier.groupId === targetSpec.groupId)
    .reduce((s, e) => s + e.weight, 0)
  const targetMissGroupW = Math.max(0, targetModGroupW - hitW)

  const slamProbs = (junkCount, blocked, burned) => {
    if (burned) {
      // Target ModGroup already occupied by a low tier -> 0% chance to hit target!
      return { pHit: 0, pBurn: 0, pJunk: 1 }
    }
    const denom = Math.max(targetModGroupW, totalW - (blocked ? blockW : 0) - junkCount * avgJunkW)
    const pHit = Math.min(1, hitW / denom)
    const pBurn = Math.min(1 - pHit, targetMissGroupW / denom)
    const pJunk = Math.max(0, 1 - pHit - pBurn)
    return { pHit, pBurn, pJunk }
  }

  // Exact Eldritch Chaos outcome distribution for count = max(1, min(maxSide, total - oppFixedCount))
  const chaosCountDist = new Map()
  for (const { count: tot, prob } of rareAffixCountDistribution(base.maxAffixes.prefix + base.maxAffixes.suffix)) {
    const c = Math.max(1 + fracCount, Math.min(maxSide, tot - oppFixedCount))
    chaosCountDist.set(c, (chaosCountDist.get(c) || 0) + prob)
  }

  const chaosTransitions = []
  for (const [sideCount, cProb] of chaosCountDist.entries()) {
    const draws = sideCount - fracCount
    // Exact 3-state (0=unseen, 1=hit, 2=burned by low tier of target group)
    let p0 = 1
    let p1 = 0
    let p2 = 0
    for (let d = 0; d < draws; d += 1) {
      const remJunk = Math.max(0, totalW - targetModGroupW - d * avgJunkW)
      const denom0 = remJunk + targetModGroupW
      const hitStep = denom0 > 0 ? (hitW / denom0) : 0
      const missTierStep = denom0 > 0 ? (targetMissGroupW / denom0) : 0
      const junkStep = Math.max(0, 1 - hitStep - missTierStep)
      const nextP1 = p1 + p0 * hitStep
      const nextP2 = p2 + p0 * missTierStep
      const nextP0 = p0 * junkStep
      p0 = nextP0
      p1 = nextP1
      p2 = nextP2
    }
    if (p1 > 0) chaosTransitions.push({ hit: 1, burned: 0, junk: draws - 1, blocked: 0, prob: cProb * p1 })
    if (p2 > 0) chaosTransitions.push({ hit: 0, burned: 1, junk: draws - 1, blocked: 0, prob: cProb * p2 })
    if (p0 > 0) chaosTransitions.push({ hit: 0, burned: 0, junk: draws, blocked: 0, prob: cProb * p0 })
  }

  // State space: (hit in {0, 1}, burned in {0, 1}, junk in 0..maxNonFrac, blocked in {0, 1})
  // Mutual exclusion: hit + burned <= 1, and hit + burned + junk + blocked <= maxNonFrac
  const maxNonFrac = maxSide - fracCount
  const states = []
  const stateMap = new Map()
  for (let hit = 0; hit <= 1; hit += 1) {
    for (let burned = 0; burned <= 1; burned += 1) {
      if (hit && burned) continue
      for (let junk = 0; junk <= maxNonFrac; junk += 1) {
        for (let blocked = 0; blocked <= 1; blocked += 1) {
          if (hit + burned + junk + blocked > maxNonFrac) continue
          const key = `${hit}:${burned}:${junk}:${blocked}`
          stateMap.set(key, states.length)
          states.push({ hit, burned, junk, blocked, key })
        }
      }
    }
  }

  const isGoal = (st) => {
    if (st.hit !== 1 || st.blocked === 1) return false
    const open = maxNonFrac - st.hit - st.junk
    return open >= reqOpenAfter
  }

  const idxOf = (hit, burned, junk, blocked) => stateMap.get(`${hit}:${burned}:${junk}:${blocked}`)

  const actionsByState = states.map((st, sIdx) => {
    if (isGoal(st)) {
      return [{ kind: 'goal', cost: 0, resources: [], transitions: [{ next: sIdx, prob: 1 }] }]
    }
    const acts = []
    const totalUsed = st.hit + st.burned + st.junk + st.blocked

    // 1. Remove Crafted Mod (if blocked === 1) -> costs 1 Scouring!
    if (st.blocked === 1 && scourP.valid) {
      acts.push({
        kind: 'remove-block',
        label: '移除工艺挡词',
        cost: scourP.unitChaos,
        resources: [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }],
        transitions: [{ next: idxOf(st.hit, st.burned, st.junk, 0), prob: 1 }]
      })
    }

    // 2. Apply Bench Block (if hit === 0 && burned === 0 && blocked === 0 && room for block + slam!)
    if (st.hit === 0 && st.burned === 0 && st.blocked === 0 && blockCraft && totalUsed + 2 <= maxNonFrac && scourP.valid) {
      acts.push({
        kind: 'apply-block',
        label: `工艺台挡词【${blockCraft.text || blockCraft.name}】`,
        cost: blockChaos,
        resources: blockCost,
        transitions: [{ next: idxOf(0, 0, st.junk, 1), prob: 1 }]
      })
    }

    // 3. Eldritch Exalted Orb (only makes sense if hit === 0 && burned === 0 && open slot!)
    if (st.hit === 0 && st.burned === 0 && eeP.valid && totalUsed < maxNonFrac) {
      const { pHit, pBurn, pJunk } = slamProbs(st.junk, st.blocked === 1, false)
      const transitions = []
      if (pHit > 0) transitions.push({ next: idxOf(1, 0, st.junk, st.blocked), prob: pHit })
      if (pBurn > 0) transitions.push({ next: idxOf(0, 1, st.junk, st.blocked), prob: pBurn })
      if (pJunk > 0) transitions.push({ next: idxOf(0, 0, st.junk + 1, st.blocked), prob: pJunk })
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
      if (st.hit > 0) transitions.push({ next: idxOf(0, 0, st.junk, st.blocked), prob: st.hit / totalUsed })
      if (st.burned > 0) transitions.push({ next: idxOf(0, 0, st.junk, st.blocked), prob: st.burned / totalUsed })
      if (st.junk > 0) transitions.push({ next: idxOf(st.hit, st.burned, st.junk - 1, st.blocked), prob: st.junk / totalUsed })
      if (st.blocked > 0) transitions.push({ next: idxOf(st.hit, st.burned, st.junk, 0), prob: st.blocked / totalUsed })
      acts.push({
        kind: 'eldritch-annul',
        label: '古灵无效石',
        cost: eaP.unitChaos,
        resources: [{ resourceId: 'currency:eldritch-annulment', resourceName: '古灵无效石', amount: 1 }],
        transitions
      })
    }

    // 5. Eldritch Chaos Orb (rerolls entire secondSide, removes bench block too!)
    if (ecP.valid && st.hit === 0) {
      const merged = new Map()
      for (const tr of chaosTransitions) {
        const nextIdx = idxOf(tr.hit, tr.burned, tr.junk, tr.blocked)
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

  // Export clean action policy map keyed by "hit:junk:blocked" for Ground-Truth Monte Carlo execution!
  const policyTable = {}
  let usesExalt = false
  let usesChaos = false
  let usesBlock = false
  for (let i = 0; i < n; i += 1) {
    const act = actionsByState[i][policy[i]]
    policyTable[states[i].key] = act ? act.kind : 'goal'
    if (act?.kind === 'eldritch-exalt') usesExalt = true
    if (act?.kind === 'eldritch-chaos') usesChaos = true
    if (act?.kind === 'apply-block') usesBlock = true
  }

  return {
    valid: true,
    domOrb,
    domOrbChaos: domP.unitChaos,
    blockCraft,
    states,
    idxOf,
    V,
    policyTable,
    usesExalt,
    usesChaos,
    usesBlock,
    expectedCostFromDist,
    solveExpectedResourcesFrom,
    slamHitProbUnblocked: slamProbs(0, false, false).pHit,
    slamHitProbBlocked: slamProbs(0, true, false).pHit,
    pBurnPerJunkDraw: totalW > 0 ? targetMissGroupW / totalW : 0,
    pHitPerJunkDraw: totalW > 0 ? hitW / totalW : 0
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
  attemptChaos,
  pHitClean,
  pHitRescued = 0,
  annulsPerHitRescueAttempt = 0,
  pHitRescueBrickStage1 = 0,
  pMissFull,
  annulCostChaos,
  eldritchSafeAnnulCostChaos = null,
  nonFracFirstCount = 3,
  nonFracSecondFullCount = 3
}) {
  const pSuccess = pHitClean + pHitRescued
  if (!(pSuccess > 0)) return { valid: false }

  const useEldritchUnbrick = Number.isFinite(eldritchSafeAnnulCostChaos) && eldritchSafeAnnulCostChaos >= 0
  let unbrickAnnulCostPerTry = 0
  let pUnbrickBrickStage1 = 0

  if (pMissFull > 0) {
    if (useEldritchUnbrick) {
      unbrickAnnulCostPerTry = pMissFull * eldritchSafeAnnulCostChaos
      pUnbrickBrickStage1 = 0
    } else if (Number.isFinite(annulCostChaos) && annulCostChaos >= 0) {
      const totalRemovable = nonFracFirstCount + nonFracSecondFullCount
      const pBrickGivenFull = totalRemovable > 0 ? nonFracFirstCount / totalRemovable : 1
      unbrickAnnulCostPerTry = pMissFull * annulCostChaos
      pUnbrickBrickStage1 = pMissFull * pBrickGivenFull
    } else {
      // Cannot unbrick without annulment -> treat full miss as restart
      pUnbrickBrickStage1 = pMissFull
    }
  }

  const pBrickTotal = pHitRescueBrickStage1 + pUnbrickBrickStage1

  // Exact linear equations for absorbing Markov chain:
  // E_start = stage1Chaos + E_ready
  // E_ready = attemptChaos + unbrickAnnulCostPerTry + annulsPerHitRescueAttempt * annulCost + pBrickTotal * E_start + (1 - pSuccess - pBrickTotal) * E_ready
  // Substitute E_start = stage1Chaos + E_ready:
  // (pSuccess) * E_ready = attemptChaos + unbrickAnnulCostPerTry + annulsPerHitRescueAttempt * annulCost + pBrickTotal * stage1Chaos
  // Therefore:
  // E_ready = (attemptChaos + unbrickAnnulCostPerTry + rescueAnnulCost + pBrickTotal * stage1Chaos) / pSuccess
  // E_total = stage1Chaos * (1 + pBrickTotal / pSuccess) + (attemptChaos + unbrickAnnulCostPerTry + rescueAnnulCost) / pSuccess
  const expectedAttempts = 1 / pSuccess
  const stage1Multiplier = 1 + (pBrickTotal / pSuccess)
  const expectedUnbrickAnnuls = pMissFull * expectedAttempts
  const expectedRescueAnnuls = annulsPerHitRescueAttempt * expectedAttempts
  const rescueAnnulCost = Number.isFinite(annulCostChaos) ? annulsPerHitRescueAttempt * annulCostChaos : 0
  const stage2DirectChaos = expectedAttempts * (attemptChaos + unbrickAnnulCostPerTry + rescueAnnulCost)
  const totalChaos = stage1Multiplier * stage1Chaos + stage2DirectChaos

  return {
    valid: true,
    pSuccess,
    expectedAttempts,
    stage1Multiplier,
    expectedUnbrickAnnuls,
    expectedRescueAnnuls,
    usedEldritchUnbrick: useEldritchUnbrick && pMissFull > 0,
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
  reqOpenSecondAfter = 0,
  priceMap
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

  // Forward DP for extra random draws after placing 1 veiled mod on secondSide
  const countDist = rareAffixCountDistribution(maxP + maxS)
  const secondCountProb = new Map() // secondCount -> prob (conditioned on veiled mod landing on secondSide)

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
    }
  }

  // Now evaluate exact probabilities:
  // - If c2 < maxSecond: we CAN craft a bench block (if blockCraft exists) before unveiling!
  // - If c2 === maxSecond: cannot bench block; uses unblockedProbability; AND if unveil hits & reqOpenSecondAfter > 0, needs annul rescue; if unveil misses, secondSide is FULL (brick risk!).
  let pHitClean = 0
  let pHitFullBlocked = 0
  let pMissFull = 0
  let pBlockApplied = 0
  let pBlockRemovedAfterHit = 0

  for (const [c2, prob] of secondCountProb.entries()) {
    const canBlock = c2 < maxSecond && Boolean(unveilOpt.blockCraft)
    const pUnveil = canBlock ? unveilOpt.probability : unveilOpt.unblockedProbability
    const pState = sidePlacementProb * prob

    if (canBlock) {
      pBlockApplied += pState
    }

    const openAfterUnveil = maxSecond - c2
    if (openAfterUnveil >= reqOpenSecondAfter) {
      pHitClean += pState * pUnveil
      if (canBlock) pBlockRemovedAfterHit += pState * pUnveil
    } else if (c2 >= maxSecond) {
      pHitFullBlocked += pState * pUnveil
    }

    // Miss on a full secondSide (c2 === maxSecond) -> cannot craft Lock next turn without unbricking!
    if (c2 >= maxSecond) {
      pMissFull += pState * (1 - pUnveil)
    }
  }

  return {
    valid: pHitClean + pHitFullBlocked > 0,
    sidePlacementProb,
    unveilOpt,
    secondCountProb,
    pHitClean,
    pHitFullBlocked,
    pMissFull,
    pBlockApplied,
    pBlockRemovedAfterHit,
    effectiveUnveilProb: pHitClean + pHitFullBlocked
  }
}
