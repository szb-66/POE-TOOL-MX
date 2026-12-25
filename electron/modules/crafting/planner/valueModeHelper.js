import { eligibleModifierTiers } from '../craftState.js'
import { findEldritchFamilyById, findTierById, getModifiersByProfileId } from '../datasetIndex.js'
import { ELDRITCH_SOURCE_LABELS, ELDRITCH_TIER_LABELS } from '../eldritchRules.js'
import { normalizeVariant } from '../manual/sessionState.js'
import { BENCH_SUPPORTED_ITEM_CLASSES, craftedOptionMatchesBase, modifierCanSpawn, modifierMatchesBase } from '../variantRules.js'
import {
  formatCleanTierTag,
  formatSpecEffectCn,
  normalizeSimplifiedCnText,
  translateAffixTextToCn
} from './displayLocalizer.js'
import { getGoalSpecAllSpecs, normalizeGoalSpec } from './goalSpec.js'
import { entrySatisfiesTargetSpec, resolveExplicitTargetSpec } from './stageEvaluators.js'

function baseSupportsBench(base) {
  if (!base) return false
  return craftedOptionMatchesBase({ itemClasses: BENCH_SUPPORTED_ITEM_CLASSES }, base)
}

function roundNum(value, digits = 4) {
  const num = Number(value)
  return Number.isFinite(num) ? Number(num.toFixed(digits)) : value
}

export function relaxEldritchTargetsForValueMode(eldritchTargets) {
  if (!eldritchTargets || typeof eldritchTargets !== 'object') return eldritchTargets
  const relaxOne = (slot) => {
    if (!slot || typeof slot !== 'object' || slot.enabled === false || !slot.familyId) return slot
    return {
      ...slot,
      originalTier: Number(slot.tier ?? slot.minTier) || 1,
      tier: 1,
      minTier: 1,
      tierLabel: ELDRITCH_TIER_LABELS[1] || '次级',
      anyTier: true
    }
  }
  return {
    exarch: relaxOne(eldritchTargets.exarch),
    eater: relaxOne(eldritchTargets.eater)
  }
}

export function formatItemLevelBracketCn(bracket) {
  if (!bracket) return ''
  const min = Math.trunc(Number(bracket.min ?? bracket.itemLevel) || 0)
  const max = Math.trunc(Number(bracket.max ?? bracket.itemLevel) || 0)
  if (bracket.isOriginal) {
    return `iLvl ${max || min}（原物等）`
  }
  if (min > 0 && max > min) {
    return `iLvl ${min}~${max}`
  }
  return `iLvl ${max || min}`
}

function isClassicTargetReachableAtIlvl(spec, { dataset, base, itemLevel, requestInput }) {
  if (!spec || spec.isAspect) return true
  const lockedFracTier = (
    requestInput?.variantMode === 'locked'
    && requestInput?.variant?.kind === 'fractured'
    && requestInput?.variant?.fracturedTierId
  )
    ? findTierById(dataset, requestInput.variant.fracturedTierId)
    : null
  const isLockedFracturedMatch = Boolean(
    lockedFracTier && entrySatisfiesTargetSpec(lockedFracTier.modifier, lockedFracTier.tier, spec)
  )
  const reqLvl = Number(spec.requiredTier?.requiredLevel || 1)
  const isEssenceSource = spec.source === 'essence' || spec.modifier?.source === 'essence'
  if (isLockedFracturedMatch || (!isEssenceSource && reqLvl <= itemLevel) || spec.hasNaturalRoll || spec.hasVeiledUnveil) {
    return true
  }
  if ((spec.matchingEssences || []).some((e) => e.canReforgeRare)) return true
  if (spec.qualifyingBenchOption && baseSupportsBench(base)) return true
  return false
}

function evaluateFeasibilityAndPoolMetrics({
  dataset,
  base,
  itemLevel,
  requestInput,
  priceMap,
  hasActiveEldritch
}) {
  const hasPools = Array.isArray(requestInput?.targetPools) && requestInput.targetPools.length > 0
  let specs = []
  let goalSpec = null

  if (hasPools) {
    const normalized = normalizeGoalSpec(
      { ...requestInput, itemLevel, valueMode: true },
      dataset,
      { base, itemLevel, priceMap, hasActiveEldritch, anyTier: true }
    )
    if (!normalized.valid || !normalized.goalSpec) {
      return { feasible: false }
    }
    goalSpec = normalized.goalSpec
    specs = getGoalSpecAllSpecs(goalSpec)
  } else {
    const rawTargets = Array.isArray(requestInput?.explicitTargets)
      ? requestInput.explicitTargets
      : (Array.isArray(requestInput?.targets) ? requestInput.targets : [])
    const activeRaw = rawTargets.filter((t) => t && t.enabled !== false)
    if (!activeRaw.length && !hasActiveEldritch) {
      return { feasible: false }
    }
    for (const rawTarget of activeRaw) {
      const spec = resolveExplicitTargetSpec(dataset, base, itemLevel, rawTarget, priceMap, { anyTier: true })
      if (!spec) return { feasible: false }
      if (!isClassicTargetReachableAtIlvl(spec, { dataset, base, itemLevel, requestInput })) {
        return { feasible: false }
      }
      specs.push(spec)
    }
  }

  // Determine the representative base variant for pool weight scoring
  const lockedVariant = requestInput?.variantMode === 'locked'
    ? normalizeVariant(requestInput.variant || { kind: 'normal' })
    : null
  const requiredInfluences = [...new Set([
    ...(lockedVariant?.influences ?? []),
    ...(goalSpec ? (goalSpec.requiredInfluences ?? []) : specs.flatMap((s) => s.influences ?? []))
  ])].slice(0, 2)
  const evalVariant = requiredInfluences.length > 0
    ? { kind: 'influenced', influences: requiredInfluences, fracturedTierId: null, implicits: [] }
    : (lockedVariant?.kind === 'fractured'
        ? lockedVariant
        : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] })
  const sources = ['natural', ...requiredInfluences]

  const pool = eligibleModifierTiers(
    dataset,
    base,
    itemLevel,
    evalVariant,
    { prefixes: [], suffixes: [] },
    { sources }
  )

  let prefixTotalWeight = 0
  let suffixTotalWeight = 0
  for (const entry of pool) {
    const w = Math.max(0, Number(entry.weight) || 0)
    if (entry.modifier.affixType === 'prefix') prefixTotalWeight += w
    else suffixTotalWeight += w
  }
  const totalWeight = prefixTotalWeight + suffixTotalWeight

  const calcSpecWeight = (spec) => {
    if (!spec || !spec.hasNaturalRoll) return 0
    let w = 0
    for (const entry of pool) {
      if (entry.modifier.affixType !== spec.affixType) continue
      if (entrySatisfiesTargetSpec(entry.modifier, entry.tier, spec)) {
        w += Math.max(0, Number(entry.weight) || 0)
      }
    }
    return w
  }

  const matchedEntryIndices = new Set()
  for (let idx = 0; idx < pool.length; idx += 1) {
    const entry = pool[idx]
    for (const spec of specs) {
      if (spec.hasNaturalRoll && entry.modifier.affixType === spec.affixType && entrySatisfiesTargetSpec(entry.modifier, entry.tier, spec)) {
        matchedEntryIndices.add(idx)
        break
      }
    }
  }
  let targetTotalWeight = 0
  for (const idx of matchedEntryIndices) {
    targetTotalWeight += Math.max(0, Number(pool[idx].weight) || 0)
  }
  const junkWeight = Math.max(0, totalWeight - targetTotalWeight)

  let jointScore = 1
  let scoredCount = 0
  const requiredList = goalSpec ? (goalSpec.requiredSpecs || []) : specs
  for (const spec of requiredList) {
    if (!spec.hasNaturalRoll) continue
    const sideTotal = spec.affixType === 'prefix' ? prefixTotalWeight : suffixTotalWeight
    if (!(sideTotal > 0)) continue
    const w = calcSpecWeight(spec)
    if (w > 0) {
      jointScore *= (w / sideTotal)
      scoredCount += 1
    }
  }
  if (goalSpec) {
    for (const poolDef of goalSpec.pools || []) {
      const optK = Math.max(0, Number(poolDef.optionalMinCount) || 0)
      if (!(optK > 0)) continue
      const sideTotal = poolDef.side === 'prefix' ? prefixTotalWeight : suffixTotalWeight
      if (!(sideTotal > 0)) continue
      let poolWeight = 0
      for (const entry of pool) {
        if (entry.modifier.affixType !== poolDef.side) continue
        if ((poolDef.specs || []).some((sp) => sp.hasNaturalRoll && entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
          poolWeight += Math.max(0, Number(entry.weight) || 0)
        }
      }
      if (poolWeight > 0) {
        jointScore *= Math.pow(poolWeight / sideTotal, optK)
        scoredCount += optK
      }
    }
  }
  if (scoredCount === 0) {
    jointScore = totalWeight > 0 ? (1 / totalWeight) : 1
  }

  return {
    feasible: true,
    specs,
    goalSpec,
    requiredInfluences,
    variantForMarketQuote: requiredInfluences.length > 0
      ? { kind: 'influenced', influences: requiredInfluences, fracturedTierId: null, implicits: [] }
      : (lockedVariant?.kind === 'fractured'
          ? lockedVariant
          : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }),
    prefixTotalWeight,
    suffixTotalWeight,
    totalWeight,
    targetTotalWeight,
    junkWeight,
    jointScore,
    scoredCount
  }
}

/**
 * 数据驱动推导性价比模式的候选物品等级断点（绝不写死等级阈值）：
 * 1. 从数据集内该底材所有合法词缀 T 级的 `requiredLevel`（及精华最低物等）提取全量断点，
 *    将 `[baseFloor, originalItemLevel]` 划分为若干个词缀池恒定的等价区间 `[intervalMin, intervalMax]`；
 * 2. 逐区间校验在「任意 T 级」模式下全部目标（含必选词、匹配池 N 选 K、精华/工艺/隐匿/势力）均可达；
 * 3. 精确计算各区间在目标侧的权重占比与杂词过滤量，保留原物等 + 最优低物等 Pareto 断点同台比价。
 */
export function deriveItemLevelBreakpoints(
  dataset,
  base,
  originalItemLevel,
  requestInput = {},
  priceMap = {},
  { maxBreakpoints = 4 } = {}
) {
  if (!dataset || !base) return []
  const baseReqLvl = Math.max(1, Math.trunc(Number(base.requiredLevel) || 1))
  const origIlvl = Math.max(baseReqLvl, Math.min(100, Math.trunc(Number(originalItemLevel ?? requestInput.itemLevel) || 86)))

  let baseFloor = baseReqLvl
  if (
    requestInput?.variantMode === 'locked'
    && requestInput?.variant?.kind === 'fractured'
    && requestInput?.variant?.fracturedTierId
  ) {
    const fracLoc = findTierById(dataset, requestInput.variant.fracturedTierId)
    if (fracLoc?.tier?.requiredLevel) {
      baseFloor = Math.max(baseFloor, Math.trunc(Number(fracLoc.tier.requiredLevel) || 1))
    }
  }
  baseFloor = Math.min(baseFloor, origIlvl)

  const eldritchTargets = requestInput?.eldritchTargets || null
  const hasActiveEldritch = Boolean(
    (eldritchTargets?.exarch && eldritchTargets.exarch.enabled !== false && eldritchTargets.exarch.familyId)
    || (eldritchTargets?.eater && eldritchTargets.eater.enabled !== false && eldritchTargets.eater.familyId)
  )

  const origEval = evaluateFeasibilityAndPoolMetrics({
    dataset,
    base,
    itemLevel: origIlvl,
    requestInput,
    priceMap,
    hasActiveEldritch
  })
  if (!origEval.feasible) {
    return [{
      itemLevel: origIlvl,
      intervalMin: origIlvl,
      intervalMax: origIlvl,
      marketMinIlvl: origIlvl,
      marketMaxIlvl: null,
      isOriginal: true,
      originalItemLevel: origIlvl,
      totalWeight: 0,
      prefixTotalWeight: 0,
      suffixTotalWeight: 0,
      junkWeight: 0,
      jointScore: 0,
      hitRateGainRatio: 1,
      blockedJunkWeight: 0,
      blockedJunkPercent: 0,
      variantForMarketQuote: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    }]
  }

  // Collect ALL data-driven requiredLevel thresholds from the base's eligible modifier pool
  const activeInfluences = new Set(origEval.requiredInfluences || [])
  if (origEval.goalSpec?.optionalInfluences?.length) {
    for (const inf of origEval.goalSpec.optionalInfluences) activeInfluences.add(inf)
  }
  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const scopedMods = getModifiersByProfileId(dataset, base.modifierProfileId)
  const thresholdSet = new Set()

  for (const mod of scopedMods) {
    const modInfs = mod.influences ?? []
    if (mod.source === 'essence') {
      if (!modifierMatchesBase(mod, base, normalVar)) continue
      for (const tier of mod.tiers ?? []) {
        if (!tier?.sourceItem?.canReforgeRare) continue
        const minLvl = Math.trunc(Number(tier?.sourceItem?.minimumItemLevel || 1))
        if (minLvl > baseFloor && minLvl <= origIlvl) thresholdSet.add(minLvl)
      }
      continue
    }
    if (!['natural', 'delve', 'veiled'].includes(mod.source)) continue
    if (modInfs.length > 0 && !modInfs.some((inf) => activeInfluences.has(inf))) continue
    const testVar = modInfs.length > 0
      ? { kind: 'influenced', influences: [...modInfs], fracturedTierId: null, implicits: [] }
      : normalVar
    if (!modifierMatchesBase(mod, base, testVar)) continue
    for (const tier of mod.tiers ?? []) {
      if (!(Number(tier.weight || 0) > 0)) continue
      const reqLvl = Math.trunc(Number(tier.requiredLevel || 1))
      if (reqLvl > baseFloor && reqLvl <= origIlvl) {
        thresholdSet.add(reqLvl)
      }
    }
  }

  const thresholds = [...thresholdSet].sort((a, b) => a - b)
  const intervals = []
  let cursor = baseFloor
  for (const cut of thresholds) {
    if (cut > cursor) {
      intervals.push({ intervalMin: cursor, intervalMax: cut - 1, isOriginal: false })
    }
    cursor = cut
  }
  intervals.push({ intervalMin: cursor, intervalMax: origIlvl, isOriginal: true })

  // Evaluate feasibility & exact weight metrics on every constant-pool interval
  const feasibleCandidates = []
  for (const iv of intervals) {
    const repIlvl = iv.isOriginal ? origIlvl : iv.intervalMax
    const ev = iv.isOriginal
      ? origEval
      : evaluateFeasibilityAndPoolMetrics({
          dataset,
          base,
          itemLevel: repIlvl,
          requestInput,
          priceMap,
          hasActiveEldritch
        })
    if (!ev.feasible) continue
    const hitRateGainRatio = origEval.jointScore > 0
      ? (ev.jointScore / origEval.jointScore)
      : (ev.totalWeight > 0 && origEval.totalWeight > 0 ? origEval.totalWeight / ev.totalWeight : 1)
    const blockedJunkWeight = Math.max(0, origEval.junkWeight - ev.junkWeight)
    const blockedJunkPercent = origEval.junkWeight > 0
      ? (blockedJunkWeight / origEval.junkWeight) * 100
      : 0

    feasibleCandidates.push({
      itemLevel: repIlvl,
      intervalMin: iv.intervalMin,
      intervalMax: iv.intervalMax,
      marketMinIlvl: iv.isOriginal ? origIlvl : iv.intervalMin,
      marketMaxIlvl: iv.isOriginal ? null : iv.intervalMax,
      isOriginal: iv.isOriginal,
      originalItemLevel: origIlvl,
      totalWeight: ev.totalWeight,
      prefixTotalWeight: ev.prefixTotalWeight,
      suffixTotalWeight: ev.suffixTotalWeight,
      targetTotalWeight: ev.targetTotalWeight,
      junkWeight: ev.junkWeight,
      jointScore: ev.jointScore,
      hitRateGainRatio: roundNum(hitRateGainRatio, 4),
      blockedJunkWeight,
      blockedJunkPercent: roundNum(blockedJunkPercent, 2),
      variantForMarketQuote: ev.variantForMarketQuote
    })
  }

  const origCandidate = feasibleCandidates.find((c) => c.isOriginal)
  const lowerCandidates = feasibleCandidates.filter((c) => !c.isOriginal)
  if (!origCandidate) return feasibleCandidates.slice(0, maxBreakpoints)
  if (!lowerCandidates.length) return [origCandidate]

  // Only keep lower breakpoints that genuinely improve hit probability (never admit hitRateGainRatio < 1 negative-gain breakpoints)
  const hasNaturalScoredTargets = origEval.scoredCount > 0
  const improvingLower = lowerCandidates.filter((c) => {
    if (hasNaturalScoredTargets) {
      return c.hitRateGainRatio >= 1.005
    }
    return c.hitRateGainRatio >= 1.005 || (c.hitRateGainRatio >= 1.0 && c.junkWeight < origCandidate.junkWeight - 1e-6)
  })
  if (!improvingLower.length) {
    return [origCandidate]
  }

  const maxLower = Math.max(1, Math.trunc(Number(maxBreakpoints) || 5) - 1)
  const selectedLower = []
  const pickedLevels = new Set()
  const addLower = (cand) => {
    if (!cand || pickedLevels.has(cand.itemLevel) || selectedLower.length >= maxLower) return false
    pickedLevels.add(cand.itemLevel)
    selectedLower.push(cand)
    return true
  }

  // 1. Best target probability gain breakpoint (tie-break: higher itemLevel -> better T-tiers & easier market supply)
  const byGain = [...improvingLower].sort(
    (a, b) => (b.hitRateGainRatio - a.hitRateGainRatio) || (b.blockedJunkWeight - a.blockedJunkWeight) || (b.itemLevel - a.itemLevel)
  )
  addLower(byGain[0])

  // 2. Lowest feasible breakpoint (maximum junk blocking) if it still improves over original and is distinct
  const lowestFeasible = improvingLower[0]
  if (lowestFeasible && lowestFeasible.hitRateGainRatio >= 1.0) {
    addLower(lowestFeasible)
  }

  // 3. Pareto-frontier breakpoints: scanning from high ilvl down to low ilvl, keep breakpoints that set a new peak hitRateGainRatio
  const highToLow = [...improvingLower].sort((a, b) => b.itemLevel - a.itemLevel)
  let runningPeak = origCandidate.hitRateGainRatio
  const paretoPeaks = []
  for (const cand of highToLow) {
    if (cand.hitRateGainRatio > runningPeak * 1.02) {
      runningPeak = cand.hitRateGainRatio
      paretoPeaks.push(cand)
    }
  }
  paretoPeaks.sort((a, b) => b.hitRateGainRatio - a.hitRateGainRatio || b.itemLevel - a.itemLevel)
  for (const cand of paretoPeaks) {
    if (selectedLower.length >= maxLower) break
    const tooClose = selectedLower.some(
      (s) => Math.abs(s.itemLevel - cand.itemLevel) <= 2 && Math.abs(s.hitRateGainRatio - cand.hitRateGainRatio) < 0.03
    )
    if (!tooClose) addLower(cand)
  }

  // 4. Fill remaining slots from byGain with distinct item levels
  for (const cand of byGain) {
    if (selectedLower.length >= maxLower) break
    const tooClose = selectedLower.some(
      (s) => Math.abs(s.itemLevel - cand.itemLevel) <= 2 && Math.abs(s.hitRateGainRatio - cand.hitRateGainRatio) < 0.02
    )
    if (!tooClose) addLower(cand)
  }

  // Return original first (baseline), followed by selected lower breakpoints descending by itemLevel
  selectedLower.sort((a, b) => b.itemLevel - a.itemLevel)
  return [origCandidate, ...selectedLower]
}

/**
 * 为某个具体物等断点组装底材价格覆盖：
 * - 若市集查价返回有效一口价（ok 且 referenceChaos > 0），以市集实价计入（priceSource = 'market'）；
 * - 若低物等市集返回 0 在售（empty），绝不按 0 C 虚低计费，回退至原物等实价/用户覆盖价并标注 market-empty 与缺货警示；
 * - 若低物等市集触发限流/报错/中断缺失（非 ok），只要原物等已有实价或用户有覆盖价，一律回退至不低于原物等实价，彻底封堵 0 C 白嫖；
 * - 若离线/未登录且原物等也无市集价，保留用户原 baseCostOverrides。
 */
export function buildValueModeBaseCostOverrides(
  baseOverrides = {},
  breakpoint,
  baseQuote = null,
  { originalBaseQuote = null } = {}
) {
  const next = {
    ...(baseOverrides || {}),
    fracturedBaseByTierId: { ...(baseOverrides?.fracturedBaseByTierId || {}) },
    influencedBaseByInfluence: { ...(baseOverrides?.influencedBaseByInfluence || {}) },
    influencedBasePriceSourceByInfluence: { ...(baseOverrides?.influencedBasePriceSourceByInfluence || {}) },
    donorBaseByTierId: { ...(baseOverrides?.donorBaseByTierId || {}) }
  }

  const userClean = Number(baseOverrides?.cleanBaseChaos)
  const hasUserClean = Number.isFinite(userClean) && userClean > 0
  const quoteInfs = Array.isArray(breakpoint?.variantForMarketQuote?.influences)
    ? breakpoint.variantForMarketQuote.influences
    : []
  const singleInf = quoteInfs.length === 1 ? quoteInfs[0] : null
  const userInf = singleInf ? Number(baseOverrides?.influencedBaseByInfluence?.[singleInf]) : NaN
  const userBaseChaos = Number.isFinite(userInf) && userInf > 0
    ? userInf
    : (hasUserClean ? userClean : 0)
  const origChaos = (originalBaseQuote?.quoteStatus === 'ok' && Number(originalBaseQuote?.referenceChaos) > 0)
    ? Number(originalBaseQuote.referenceChaos)
    : 0

  if (baseQuote && baseQuote.quoteStatus === 'ok' && Number(baseQuote.referenceChaos) > 0) {
    const marketChaos = Number(baseQuote.referenceChaos)
    if (singleInf) {
      next.influencedBaseByInfluence[singleInf] = marketChaos
      next.influencedBasePriceSourceByInfluence[singleInf] = 'market'
    } else {
      next.cleanBaseChaos = marketChaos
      next.cleanBasePriceSource = 'market'
    }
    return {
      overrides: next,
      basePriceSource: 'market',
      marketChaos,
      baseMarketWarning: '',
      isBaseMarketEmpty: false
    }
  }

  if (!breakpoint?.isOriginal && baseQuote?.quoteStatus === 'empty') {
    const fallbackChaos = Math.max(origChaos, userBaseChaos)
    if (fallbackChaos > 0) {
      if (singleInf) {
        next.influencedBaseByInfluence[singleInf] = fallbackChaos
        next.influencedBasePriceSourceByInfluence[singleInf] = 'market-empty'
      } else {
        next.cleanBaseChaos = fallbackChaos
        next.cleanBasePriceSource = 'market-empty'
      }
    }
    return {
      overrides: next,
      basePriceSource: 'market-empty',
      marketChaos: null,
      baseMarketWarning: '市集暂无此低物等底材在售（已按原物等底材价保守估价）',
      isBaseMarketEmpty: true
    }
  }

  if (!breakpoint?.isOriginal) {
    const fallbackChaos = Math.max(origChaos, userBaseChaos)
    const status = String(baseQuote?.quoteStatus || '')
    if (fallbackChaos > 0) {
      const srcTag = status === 'rate_limited'
        ? 'market-rate-limited'
        : (origChaos > 0 ? 'market-unavailable' : (next.cleanBasePriceSource || 'override'))
      if (singleInf) {
        next.influencedBaseByInfluence[singleInf] = fallbackChaos
        next.influencedBasePriceSourceByInfluence[singleInf] = srcTag
      } else {
        next.cleanBaseChaos = fallbackChaos
        next.cleanBasePriceSource = srcTag
      }
      const warning = status === 'rate_limited'
        ? '低物等底材市集查价触发限流，已按原物等底材价保守估价'
        : (origChaos > 0 ? '低物等底材市集实价暂缺，已按原物等底材价保守估价' : '')
      return {
        overrides: next,
        basePriceSource: srcTag,
        marketChaos: null,
        baseMarketWarning: warning,
        isBaseMarketEmpty: false
      }
    }
    if (status === 'rate_limited' || status === 'error' || status === 'auth_required') {
      const warning = status === 'rate_limited'
        ? '低物等底材市集查价触发限流，暂未能获取实价'
        : (status === 'auth_required' ? '未登录官方市集，暂未能获取底材实价' : '低物等底材市集查价失败，暂未能获取实价')
      return {
        overrides: next,
        basePriceSource: status === 'rate_limited' ? 'market-rate-limited' : 'market-unavailable',
        marketChaos: null,
        baseMarketWarning: warning,
        isBaseMarketEmpty: false
      }
    }
  }

  if (userBaseChaos > 0) {
    next.cleanBasePriceSource = next.cleanBasePriceSource || 'override'
    return { overrides: next, basePriceSource: 'override', marketChaos: null, baseMarketWarning: '', isBaseMarketEmpty: false }
  }
  return { overrides: next, basePriceSource: 'fallback', marketChaos: null, baseMarketWarning: '', isBaseMarketEmpty: false }
}

function summarizeValuesSpan(tiers = []) {
  const validTiers = tiers.filter((t) => Array.isArray(t?.values) && t.values.length > 0)
  if (!validTiers.length) return ''
  const firstLen = validTiers[0].values.length
  const parts = []
  for (let i = 0; i < firstLen; i += 1) {
    let minVal = Infinity
    let maxVal = -Infinity
    for (const t of validTiers) {
      const v = t.values[i]
      if (!v) continue
      const a = Number(v.min)
      const b = Number(v.max)
      if (Number.isFinite(a)) {
        minVal = Math.min(minVal, a)
        maxVal = Math.max(maxVal, a)
      }
      if (Number.isFinite(b)) {
        minVal = Math.min(minVal, b)
        maxVal = Math.max(maxVal, b)
      }
    }
    if (Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      parts.push(minVal === maxVal ? `${minVal}` : `${minVal}~${maxVal}`)
    }
  }
  return parts.join(' / ')
}

/**
 * 计算并返回每个目标词缀在当前方案与物品等级下「实际可能出的 T 级区间」（全简体中文）。
 */
export function computeTargetTierRanges(
  dataset,
  base,
  itemLevel,
  variant,
  specs = [],
  {
    eldritchTargets = null,
    plan = null,
    requestInput = null,
    originalItemLevel = null,
    displayOverrides = null
  } = {}
) {
  const ranges = []
  const effVariant = variant || { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const sources = ['natural', 'delve', ...(effVariant.influences ?? [])]
  const scopedMods = base ? getModifiersByProfileId(dataset, base.modifierProfileId) : []
  const fracturedLoc = effVariant.kind === 'fractured' && effVariant.fracturedTierId
    ? findTierById(dataset, effVariant.fracturedTierId)
    : null

  // Build pool label lookup for match-pool display
  const poolLabelById = new Map()
  for (const p of requestInput?.targetPools || []) {
    if (p?.id) poolLabelById.set(String(p.id), String(p.label || (p.side === 'suffix' ? '后缀池' : '前缀池')))
  }
  const hasPools = Boolean(
    Array.isArray(requestInput?.targetPools)
    && requestInput.targetPools.length > 0
    && specs.some((s) => s.pinned === false)
  )

  // Detect deterministic finish bench / essence stages on this plan for clearer source labels
  const stageLabels = (plan?.stages || []).map((st) => `${st.methodLabel || ''} ${st.actionSummary || ''}`).join('\n')
  const finishStages = (plan?.stages || []).filter((st) => st.stageKind === 'finish')
  const finishText = finishStages.map((st) => `${st.methodLabel || ''} ${st.actionSummary || ''}`).join('\n')
  const isDynamicBenchFinish = finishStages.some((st) => /动态工艺|缺什么补什么|补位/.test(String(st.title || st.methodLabel || '')))

  const seenSpecKeys = new Set()
  for (const spec of specs || []) {
    if (!spec) continue
    const dedupKey = `${spec.affixType}:${spec.goalId || spec.modifierId || spec.id}`
    if (seenSpecKeys.has(dedupKey)) continue
    seenSpecKeys.add(dedupKey)

    const sideLabel = spec.affixType === 'suffix' ? '后缀' : '前缀'
    const effectName = formatSpecEffectCn(spec, { overrides: displayOverrides }) || normalizeSimplifiedCnText(spec.name || spec.text || '目标词缀')
    const poolLabel = hasPools && !spec.pinned && spec.poolId
      ? (poolLabelById.get(String(spec.poolId)) || `${sideLabel}池`)
      : ''

    // 1. Beast Aspect
    if (spec.isAspect) {
      const lvl = spec.aspectRecipe?.level || 20
      ranges.push({
        id: spec.id || dedupKey,
        affixType: 'suffix',
        sideLabel: '后缀',
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: null,
        worstTier: null,
        tierRangeLabel: `等级 ${lvl}（野兽固定）`,
        sourceChannel: '野兽',
        detailNote: `魔物祭坛定向赋予等级 ${lvl} 势技能`
      })
      continue
    }

    // 2. Fractured starting affix satisfies this spec
    if (fracturedLoc?.modifier && fracturedLoc?.tier && entrySatisfiesTargetSpec(fracturedLoc.modifier, fracturedLoc.tier, spec)) {
      const tNum = Number(fracturedLoc.tier.tier) || 1
      const tTag = formatCleanTierTag(fracturedLoc.tier.name, tNum)
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: tNum,
        worstTier: tNum,
        tierRangeLabel: `破裂锁定 ${tTag}`,
        sourceChannel: '破裂',
        detailNote: `起手破裂底材已固定锁定 ${tTag}`
      })
      continue
    }

    // 3. Scan all spawnable natural / delve / influenced tiers at `itemLevel`
    const spawnableTiers = []
    const allHigherTiers = []
    for (const mod of scopedMods) {
      if (mod.affixType !== spec.affixType) continue
      if (!sources.includes(mod.source) && !(mod.influences?.length && mod.influences.some((inf) => (effVariant.influences ?? []).includes(inf)))) {
        continue
      }
      const modInfs = mod.influences ?? []
      if (modInfs.length > 0 && !modInfs.some((inf) => (effVariant.influences ?? []).includes(inf))) continue
      const testVar = modInfs.length > 0 ? effVariant : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
      if (!modifierCanSpawn(mod, base, itemLevel, testVar)) {
        // Still check if mod could spawn at originalItemLevel for tooltip comparison
        if (originalItemLevel && originalItemLevel > itemLevel && modifierCanSpawn(mod, base, originalItemLevel, testVar)) {
          for (const t of mod.tiers ?? []) {
            if (Number(t.weight || 0) > 0 && Number(t.requiredLevel || 1) <= originalItemLevel && entrySatisfiesTargetSpec(mod, t, spec)) {
              allHigherTiers.push(t)
            }
          }
        }
        continue
      }
      for (const t of mod.tiers ?? []) {
        if (!(Number(t.weight || 0) > 0)) continue
        if (!entrySatisfiesTargetSpec(mod, t, spec)) continue
        if (Number(t.requiredLevel || 1) <= itemLevel) {
          spawnableTiers.push({ tier: t, mod })
        } else if (originalItemLevel && Number(t.requiredLevel || 1) <= originalItemLevel) {
          allHigherTiers.push(t)
        }
      }
    }

    // Check if plan explicitly finishes this spec with a fixed bench craft
    const benchOpt = spec.qualifyingBenchOption
    const isFixedBenchOnPlan = Boolean(
      benchOpt
      && !isDynamicBenchFinish
      && finishStages.length > 0
      && (
        finishText.includes(effectName)
        || (benchOpt.option?.text && finishText.includes(String(benchOpt.option.text).replace(/\r?\n/g, ' / ')))
      )
    )
    const isDynamicBenchOnPlan = Boolean(
      benchOpt
      && isDynamicBenchFinish
      && finishText.includes(effectName)
    )

    // Check if plan guarantees this spec via an Essence stage
    const matchedPlanEssence = (spec.matchingEssences || []).find(
      (ess) => ess?.essenceName && stageLabels.includes(ess.essenceName)
    ) || null

    if (isFixedBenchOnPlan || (spec.isCraftedOnSource && benchOpt)) {
      const benchVal = summarizeValuesSpan([benchOpt.option])
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: null,
        worstTier: null,
        tierRangeLabel: '工艺台固定档',
        sourceChannel: '工艺',
        detailNote: `工艺台定向附魔${benchVal ? `（数值 ${benchVal}）` : ''}`
      })
      continue
    }

    if (matchedPlanEssence) {
      const essVal = summarizeValuesSpan([matchedPlanEssence.tier])
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: null,
        worstTier: null,
        tierRangeLabel: `精华固定（${matchedPlanEssence.essenceName}）`,
        sourceChannel: '精华',
        detailNote: `由【${matchedPlanEssence.essenceName}】必出${essVal ? `（数值 ${essVal}）` : ''}`
      })
      continue
    }

    if (spec.isVeiledOnly || (spec.hasVeiledUnveil && !spawnableTiers.length && !spec.matchingEssences?.length)) {
      const veiledTiers = (spec.matchingVeiledModifiers || []).flatMap((m) => m.tiers || [])
      const vSpan = summarizeValuesSpan(veiledTiers)
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: 1,
        worstTier: 1,
        tierRangeLabel: '隐匿揭露固定档',
        sourceChannel: '隐匿',
        detailNote: `隐匿词缀固定档位${vSpan ? `（数值 ${vSpan}）` : ''}`
      })
      continue
    }

    if (spawnableTiers.length > 0) {
      const tierNums = [...new Set(spawnableTiers.map((x) => Number(x.tier.tier) || 1))].sort((a, b) => a - b)
      const bestTier = tierNums[0]
      const worstTier = tierNums[tierNums.length - 1]
      const isInfluencedSource = spawnableTiers.every((x) => (x.mod.influences?.length || 0) > 0)
      const baseRangeLabel = bestTier === worstTier ? `T${bestTier}` : `T${bestTier}~T${worstTier}`
      const tierRangeLabel = isDynamicBenchOnPlan ? `${baseRangeLabel} / 工艺补位` : baseRangeLabel
      const valSpan = summarizeValuesSpan(spawnableTiers.map((x) => x.tier))
      const skippedHighTiers = [...new Set(allHigherTiers.map((t) => Number(t.tier) || 1))]
        .filter((n) => n < bestTier)
        .sort((a, b) => a - b)
      const skippedNote = skippedHighTiers.length
        ? `；iLvl ${itemLevel} 不含高物等 ${skippedHighTiers.map((n) => `T${n}`).join('/')}`
        : ''
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier,
        worstTier,
        tierCount: tierNums.length,
        tierRangeLabel,
        sourceChannel: isInfluencedSource ? '势力' : '自然',
        detailNote: `iLvl ${itemLevel} 可出 ${baseRangeLabel}${valSpan ? `（数值 ${valSpan}）` : ''}${skippedNote}`
      })
      continue
    }

    if (spec.matchingEssences?.length > 0) {
      const cheapestEss = spec.matchingEssences.find((e) => e.canReforgeRare) || spec.matchingEssences[0]
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: null,
        worstTier: null,
        tierRangeLabel: `精华固定（${cheapestEss.essenceName}）`,
        sourceChannel: '精华',
        detailNote: `通过精华定向生成`
      })
      continue
    }

    if (benchOpt) {
      ranges.push({
        id: spec.id || dedupKey,
        affixType: spec.affixType,
        sideLabel,
        name: effectName,
        pinned: spec.pinned !== false,
        poolLabel,
        bestTier: null,
        worstTier: null,
        tierRangeLabel: '工艺台固定档',
        sourceChannel: '工艺',
        detailNote: '通过工艺台附魔生成'
      })
    }
  }

  // Append active Eldritch Implicits
  for (const side of ['exarch', 'eater']) {
    const slot = eldritchTargets?.[side]
    if (!slot || slot.enabled === false || !slot.familyId) continue
    const fam = findEldritchFamilyById(dataset, slot.familyId)
    const t1 = fam?.tiers?.find((t) => Number(t.tier) === 1) || fam?.tiers?.[0]
    const rawLabel = t1?.text || slot.text || fam?.name || slot.familyId
    const cnLabel = normalizeSimplifiedCnText(
      translateAffixTextToCn(rawLabel, { eldritch: { familyId: slot.familyId, source: side } }) || rawLabel
    ).replace(/\r?\n/g, ' / ')
    const srcLabel = ELDRITCH_SOURCE_LABELS[side] || (side === 'exarch' ? '焚界者' : '灭界者')
    ranges.push({
      id: `eldritch:${side}:${slot.familyId}`,
      affixType: 'eldritch',
      sideLabel: srcLabel,
      name: cnLabel,
      pinned: true,
      poolLabel: '',
      bestTier: 1,
      worstTier: 1,
      tierRangeLabel: 'T1 次级（任意档达标）',
      sourceChannel: '古灵',
      detailNote: `性价比模式放宽至最低档 ${ELDRITCH_TIER_LABELS[1] || '次级'}(T1) 直刷`
    })
  }

  return ranges
}

function rewriteLowIlvlStageGuidance(stages = [], bracket, itemLevel) {
  if (!Array.isArray(stages) || !stages.length || !bracket || bracket.isOriginal) return stages
  const min = Math.trunc(Number(bracket.min ?? itemLevel) || itemLevel)
  const max = Math.trunc(Number(bracket.max ?? itemLevel) || itemLevel)
  const rangeStr = min > 0 && max > min ? `${min}~${max}` : `${max}`
  const exactGuide = `物品等级 ${rangeStr}（勿高于 ${max}，以过滤高 T 杂词）`
  const ilvlAtLeastRe = new RegExp(`物品等级\\s*(?:≥|>=)\\s*${itemLevel}(?!\\d)`, 'g')
  const anyIlvlAtLeastRe = /物品等级\s*(?:≥|>=)\s*\d+/g
  const replaceText = (text) => {
    if (typeof text !== 'string' || !text) return text
    if (ilvlAtLeastRe.test(text)) {
      return text.replace(ilvlAtLeastRe, exactGuide)
    }
    return text.replace(anyIlvlAtLeastRe, exactGuide)
  }
  return stages.map((st) => {
    if (!st || typeof st !== 'object') return st
    const nextAction = replaceText(st.actionSummary)
    const nextMethod = replaceText(st.methodLabel)
    const nextCond = replaceText(st.successCondition)
    const nextTip = replaceText(st.blockingTip)
    if (
      nextAction === st.actionSummary
      && nextMethod === st.methodLabel
      && nextCond === st.successCondition
      && nextTip === st.blockingTip
    ) {
      return st
    }
    return {
      ...st,
      actionSummary: nextAction,
      methodLabel: nextMethod,
      successCondition: nextCond,
      blockingTip: nextTip
    }
  })
}

export function annotatePlanWithValueMode(plan, {
  dataset,
  base,
  itemLevel,
  breakpoint,
  originalItemLevel,
  specs,
  eldritchTargets,
  baseQuote,
  basePriceSource,
  baseMarketWarning = '',
  isBaseMarketEmpty = false,
  requestInput,
  displayOverrides
}) {
  if (!plan || !plan.valid) return plan
  const bracket = {
    min: breakpoint.intervalMin,
    max: breakpoint.intervalMax,
    itemLevel,
    isOriginal: Boolean(breakpoint.isOriginal),
    originalItemLevel
  }
  const bracketLabel = formatItemLevelBracketCn(bracket)
  const rewrittenStages = rewriteLowIlvlStageGuidance(plan.stages, bracket, itemLevel)
  const targetTierRanges = computeTargetTierRanges(
    dataset,
    base,
    itemLevel,
    plan.startingVariant,
    specs,
    {
      eldritchTargets,
      plan,
      requestInput,
      originalItemLevel,
      displayOverrides
    }
  )

  const startingVariant = plan.startingVariant
    ? {
        ...plan.startingVariant,
        itemLevel,
        itemLevelBracket: bracket,
        label: plan.startingVariant.label || bracketLabel
      }
    : {
        kind: 'normal',
        influences: [],
        itemLevel,
        itemLevelBracket: bracket,
        label: bracketLabel
      }

  const effectiveIsEmpty = Boolean(isBaseMarketEmpty || (!bracket.isOriginal && baseQuote?.quoteStatus === 'empty'))
  const baseMarketQuote = baseQuote
    ? {
        quoteStatus: baseQuote.quoteStatus || 'unknown',
        referenceChaos: Number(baseQuote.referenceChaos) > 0 ? Number(baseQuote.referenceChaos) : null,
        referenceDivine: Number(baseQuote.referenceDivine) > 0 ? Number(baseQuote.referenceDivine) : null,
        matchedTotal: Number(baseQuote.matchedTotal) || 0,
        minItemLevel: breakpoint.marketMinIlvl,
        maxItemLevel: breakpoint.marketMaxIlvl,
        tradeUrl: String(baseQuote.tradeUrl || ''),
        priceSource: basePriceSource || 'fallback',
        warning: baseMarketWarning || ''
      }
    : {
        quoteStatus: 'unavailable',
        referenceChaos: null,
        referenceDivine: null,
        matchedTotal: 0,
        minItemLevel: breakpoint.marketMinIlvl,
        maxItemLevel: breakpoint.marketMaxIlvl,
        tradeUrl: '',
        priceSource: basePriceSource || 'fallback',
        warning: baseMarketWarning || ''
      }

  return {
    ...plan,
    stages: rewrittenStages,
    candidateId: `vm-ilvl${itemLevel}::${plan.candidateId}`,
    id: `vm-ilvl${itemLevel}::${plan.id || plan.candidateId}`,
    valueMode: true,
    recommendedItemLevel: itemLevel,
    originalItemLevel,
    itemLevelBracket: bracket,
    itemLevelCeilingHint: !bracket.isOriginal ? `勿高于 ${bracket.max}，以过滤高 T 杂词` : '',
    startingVariant,
    targetTierRanges,
    baseMarketQuote,
    isBaseMarketEmpty: effectiveIsEmpty,
    baseMarketWarning: baseMarketWarning || '',
    hitRateGainRatio: breakpoint.hitRateGainRatio,
    blockedJunkPercent: breakpoint.blockedJunkPercent
  }
}

export function selectValueModePlans(breakpointResults = [], { originalItemLevel, dcRate = null } = {}) {
  const allPlans = []
  const breakpointComparisons = []

  for (const entry of breakpointResults) {
    const bp = entry.breakpoint
    const plans = Array.isArray(entry.plans) ? entry.plans : []
    const best = plans[0] || null
    breakpointComparisons.push({
      itemLevel: bp.itemLevel,
      minItemLevel: bp.intervalMin,
      maxItemLevel: bp.intervalMax,
      bracketLabel: formatItemLevelBracketCn({
        min: bp.intervalMin,
        max: bp.intervalMax,
        itemLevel: bp.itemLevel,
        isOriginal: bp.isOriginal
      }),
      isOriginal: Boolean(bp.isOriginal),
      hitRateGainRatio: bp.hitRateGainRatio,
      blockedJunkPercent: bp.blockedJunkPercent,
      totalWeight: bp.totalWeight,
      junkWeight: bp.junkWeight,
      basePriceSource: entry.basePriceSource || 'fallback',
      baseMarketStatus: entry.baseQuote?.quoteStatus || 'unavailable',
      baseMarketWarning: entry.baseMarketWarning || '',
      isBaseMarketEmpty: Boolean(entry.isBaseMarketEmpty || (!bp.isOriginal && entry.baseQuote?.quoteStatus === 'empty')),
      baseMarketChaos: Number(entry.baseQuote?.referenceChaos) > 0 ? Number(entry.baseQuote.referenceChaos) : null,
      bestExpectedChaos: best ? best.expectedChaos : null,
      bestBaseCostChaos: best ? best.baseCostChaos : null,
      bestCraftCostChaos: best ? best.craftCostChaos : null,
      bestPlanName: best ? best.name : ''
    })
    for (const p of plans) {
      allPlans.push(p)
    }
  }

  // Prioritize buyable/non-empty base plans ahead of confirmed 0-listing (market-empty) low-iLvl plans
  // so an unbuyable 0-listing narrow bracket never silently hijacks #1 over an immediately buyable plan!
  const comparePlans = (a, b) => (
    (Number(Boolean(a.isBaseMarketEmpty)) - Number(Boolean(b.isBaseMarketEmpty)))
    || (a.expectedChaos - b.expectedChaos)
    || (b.recommendedItemLevel - a.recommendedItemLevel)
  )
  allPlans.sort(comparePlans)

  const deduped = []
  const seenIds = new Set()
  const seenSigs = new Set()
  for (const p of allPlans) {
    if (seenIds.has(p.candidateId)) continue
    seenIds.add(p.candidateId)
    const sig = `${p.recommendedItemLevel}:${p.startingVariant?.acquisitionMode}:${p.name}:${Math.round(p.expectedChaos)}`
    if (seenSigs.has(sig)) continue
    seenSigs.add(sig)
    deduped.push(p)
  }

  const selected = []
  const usedKeys = new Set()
  const normFam = (st) => String(st?.methodLabel || '').replace(/[（(][^）)]*[）)]/g, '').trim().slice(0, 12)
  for (const p of deduped) {
    if (selected.length >= 5) break
    const coreStages = (p.stages || []).filter((st) => st.stageKind !== 'finish' && st.stageKind !== 'eldritch')
    const key = `${p.recommendedItemLevel}:${p.startingVariant?.acquisitionMode}:${normFam(coreStages[0])}:${normFam(coreStages[1])}`
    if (!usedKeys.has(key)) {
      usedKeys.add(key)
      selected.push(p)
    }
  }

  // Always preserve the best original-itemLevel plan in Top 5 when a lower-itemLevel plan wins #1,
  // so players can inspect exact side-by-side comparison vs keeping their original itemLevel!
  const bestOriginalPlan = deduped.find((p) => p.itemLevelBracket?.isOriginal) || null
  if (bestOriginalPlan && !selected.includes(bestOriginalPlan)) {
    if (selected.length >= 5) {
      selected[4] = bestOriginalPlan
    } else {
      selected.push(bestOriginalPlan)
    }
  }

  // Also preserve the cheapest 0-listing (empty) low-ilvl plan in Top 5 if it is theoretically cheaper than #1,
  // clearly marked with isBaseMarketEmpty so players know a cheaper narrow bracket exists if one appears on trade.
  const bestEmptyCheaperPlan = deduped.find(
    (p) => p.isBaseMarketEmpty && selected[0] && !selected[0].isBaseMarketEmpty && p.expectedChaos < selected[0].expectedChaos
  ) || null
  if (bestEmptyCheaperPlan && !selected.includes(bestEmptyCheaperPlan)) {
    if (selected.length >= 5) {
      const replaceIdx = selected[4] === bestOriginalPlan ? 3 : 4
      selected[replaceIdx] = bestEmptyCheaperPlan
    } else {
      selected.push(bestEmptyCheaperPlan)
    }
  }

  for (const p of deduped) {
    if (selected.length >= 5) break
    if (!selected.includes(p)) selected.push(p)
  }
  selected.sort(comparePlans)

  const rankedPlans = selected.map((p, idx) => ({
    ...p,
    rank: idx + 1
  }))

  const topPlan = rankedPlans[0] || null
  const origChaos = bestOriginalPlan ? Number(bestOriginalPlan.expectedChaos) : null
  const topChaos = topPlan ? Number(topPlan.expectedChaos) : null
  const savingsVsOriginalChaos = (origChaos !== null && topChaos !== null && origChaos > topChaos)
    ? roundNum(origChaos - topChaos, 4)
    : 0
  const savingsVsOriginalPercent = (origChaos > 0 && savingsVsOriginalChaos > 0)
    ? roundNum((savingsVsOriginalChaos / origChaos) * 100, 1)
    : 0

  const emptyCheaperHint = bestEmptyCheaperPlan
    ? `注：更低物等 ${formatItemLevelBracketCn(bestEmptyCheaperPlan.itemLevelBracket)} 理论期望更低（约 ${Math.round(bestEmptyCheaperPlan.expectedChaos)} C），但市集当前暂无该物等底材挂单，已保留在备选路线供参考`
    : ''

  const valueModeSummary = {
    enabled: true,
    originalItemLevel,
    recommendedItemLevel: topPlan?.recommendedItemLevel ?? originalItemLevel,
    recommendedBracket: topPlan?.itemLevelBracket || {
      min: originalItemLevel,
      max: originalItemLevel,
      itemLevel: originalItemLevel,
      isOriginal: true,
      originalItemLevel
    },
    isLoweredItemLevel: Boolean(topPlan && topPlan.recommendedItemLevel < originalItemLevel),
    isTopPlanBaseMarketEmpty: Boolean(topPlan?.isBaseMarketEmpty),
    topPlanBaseMarketWarning: topPlan?.baseMarketWarning || '',
    emptyCheaperHint,
    originalBestChaos: origChaos,
    recommendedExpectedChaos: topChaos,
    savingsVsOriginalChaos,
    savingsVsOriginalDivine: dcRate > 0 && savingsVsOriginalChaos > 0 ? roundNum(savingsVsOriginalChaos / dcRate, 2) : null,
    savingsVsOriginalPercent,
    breakpointComparisons,
    targetTierRanges: topPlan?.targetTierRanges || []
  }

  return { rankedPlans, valueModeSummary }
}
