import { findBaseById, findTierById } from '../datasetIndex.js'
import {
  affixSatisfiesTargetSpec,
  entrySatisfiesTargetSpec,
  resolveExplicitTargetSpec
} from './stageEvaluators.js'
import { BENCH_SUPPORTED_ITEM_CLASSES, craftedOptionMatchesBase } from '../variantRules.js'

function baseSupportsBench(base) {
  if (!base) return false
  return craftedOptionMatchesBase({ itemClasses: BENCH_SUPPORTED_ITEM_CLASSES }, base)
}

export const MAX_SIDE_POOL_CANDIDATES = 12
export const EXACT_DP_SINGLE_SIDE_LIMIT = 8
export const EXACT_DP_CROSS_SIDE_LIMIT = 7

/**
 * Checks whether a single resolved target spec can legally appear on `variant`.
 * - Non-influenced / Effect-First-without-influence specs are always available on normal/fractured/influenced bases.
 * - Influence-only specs require at least one matching influence on `variant.influences`.
 * - Fractured variant also satisfies its own fractured mod.
 */
export function isSpecAvailableOnVariant(spec, variant = null, dataset = null) {
  if (!spec) return false
  if (spec.isAspect) return true

  if (variant?.kind === 'fractured' && variant.fracturedTierId && dataset) {
    const loc = findTierById(dataset, variant.fracturedTierId)
    if (loc?.modifier && loc?.tier && entrySatisfiesTargetSpec(loc.modifier, loc.tier, spec)) {
      return true
    }
  }

  if (spec.canSatisfyWithoutInfluence) {
    return true
  }

  const neededInfs = spec.alternativeInfluences?.length
    ? spec.alternativeInfluences
    : (spec.influences ?? [])
  if (!neededInfs.length) return true

  const variantInfs = Array.isArray(variant?.influences) ? variant.influences : []
  return neededInfs.some((inf) => variantInfs.includes(inf))
}

export function hasActiveOptionalPools(goalSpec) {
  if (!goalSpec || !Array.isArray(goalSpec.pools)) return false
  return goalSpec.pools.some((p) => Number(p?.optionalMinCount) > 0)
}

export function getGoalSpecAllSpecs(goalSpec) {
  if (!goalSpec) return []
  const out = [...(goalSpec.requiredSpecs || [])]
  const seen = new Set(out)
  for (const pool of goalSpec.pools || []) {
    for (const sp of pool.specs || []) {
      if (!seen.has(sp)) {
        seen.add(sp)
        out.push(sp)
      }
    }
  }
  return out
}

export function computeGoalSpecSideRequiredSlots(requiredSpecs = [], pools = []) {
  let prefix = 0
  let suffix = 0
  for (const sp of requiredSpecs || []) {
    if (sp?.affixType === 'prefix') prefix += 1
    else if (sp?.affixType === 'suffix') suffix += 1
  }
  for (const pool of pools || []) {
    const optK = Math.max(0, Number(pool?.optionalMinCount) || 0)
    if (pool?.side === 'prefix') prefix += optK
    else if (pool?.side === 'suffix') suffix += optK
  }
  return { prefix, suffix }
}

/**
 * Checks whether a single target spec is level-reachable at `itemLevel` on `base`
 * (natural/influenced/veiled/delve tier <= ilvl, OR essence, OR bench, OR locked fractured, OR aspect).
 */
function isSpecReachableAtItemLevel(spec, { dataset, base, itemLevel, requestInput }) {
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
  if (isLockedFracturedMatch || reqLvl <= itemLevel || spec.hasNaturalRoll || spec.hasVeiledUnveil) {
    return true
  }
  if (spec.isElevated && spec.modifier) {
    const tier2 = (spec.modifier.tiers ?? []).find((t) => t.tier === 2)
    if (tier2 && Number(tier2.requiredLevel || 1) <= itemLevel) return true
  }
  if (spec.matchingEssences?.length > 0) return true
  if (spec.qualifyingBenchOption && baseSupportsBench(base)) return true
  return false
}

/**
 * Normalizes a crafting optimizer request into the canonical `goalSpec` contract.
 * - Fully backward-compatible with legacy requests lacking `targetPools` (all enabled targets become `pinned: true`).
 * - Supports single or multiple independent pools per side (`prefix` / `suffix`).
 * - Enforces all static feasibility & legality checks:
 *   1. `sideRequiredSlots[side] <= base.maxAffixes[side]` (including jewels 2/2)
 *   2. Per-side enabled candidates `<= 12`
 *   3. No `groupId` conflict inside `requiredSpecs`
 *   4. Allows same `groupId` among unpinned specs inside a pool (counted by unique `groupId >= optionalMinCount`)
 *   5. Hard influence constraints apply ONLY to `requiredSpecs` + locked variant (pool influence mods stay flexible!)
 */
export function normalizeGoalSpec(requestInput, dataset, optionsOrPriceMap = {}) {
  const isOptionsObj = optionsOrPriceMap && (
    'base' in optionsOrPriceMap
    || 'itemLevel' in optionsOrPriceMap
    || 'priceMap' in optionsOrPriceMap
    || 'hasActiveEldritch' in optionsOrPriceMap
    || 'anyTier' in optionsOrPriceMap
  )
  const opts = isOptionsObj ? optionsOrPriceMap : { priceMap: optionsOrPriceMap || {} }
  const base = opts.base || (requestInput?.baseId && dataset ? findBaseById(dataset, requestInput.baseId) : null)
  const itemLevel = Number(opts.itemLevel ?? requestInput?.itemLevel ?? 86) || 86
  const priceMap = opts.priceMap || {}
  const hasActiveEldritch = Boolean(opts.hasActiveEldritch)
  const anyTier = Boolean(opts.anyTier ?? requestInput?.valueMode)
  const errors = []
  const rawTargets = Array.isArray(requestInput?.explicitTargets)
    ? requestInput.explicitTargets
    : (Array.isArray(requestInput?.targets) ? requestInput.targets : [])
  const activeRawTargets = rawTargets.filter((t) => t && t.enabled !== false)
  const rawPools = Array.isArray(requestInput?.targetPools) ? requestInput.targetPools : []
  const hasExplicitPoolPayload = rawPools.length > 0

  if (!activeRawTargets.length && !hasActiveEldritch) {
    errors.push({ code: 'targets_empty', message: '请至少勾选一条显式目标词缀或古灵基底隐式' })
  }

  const maxP = base?.maxAffixes?.prefix ?? 3
  const maxS = base?.maxAffixes?.suffix ?? 3

  // Resolve all active explicit targets
  const resolvedEntries = []
  let enabledPrefixCandidates = 0
  let enabledSuffixCandidates = 0

  activeRawTargets.forEach((rawTarget, index) => {
    const spec = resolveExplicitTargetSpec(dataset, base, itemLevel, rawTarget, priceMap, { anyTier })
    if (!spec) {
      errors.push({
        code: 'modifier_missing',
        targetIndex: index,
        message: `目标词缀 ${rawTarget.name || rawTarget.goalId || index + 1} 在数据集中不存在`
      })
      return
    }
    const pinned = hasExplicitPoolPayload ? Boolean(rawTarget.pinned) : true
    const poolId = rawTarget.poolId ? String(rawTarget.poolId) : ''
    const enrichedSpec = {
      ...spec,
      poolId,
      pinned
    }
    if (enrichedSpec.affixType === 'prefix') enabledPrefixCandidates += 1
    else enabledSuffixCandidates += 1
    resolvedEntries.push({ rawTarget, index, spec: enrichedSpec, pinned, poolId })
  })

  if (enabledPrefixCandidates > MAX_SIDE_POOL_CANDIDATES) {
    errors.push({
      code: 'pool_candidate_limit',
      side: 'prefix',
      message: `前缀已启用 ${enabledPrefixCandidates} 条候选词缀，超过单侧上限 ${MAX_SIDE_POOL_CANDIDATES} 条`
    })
  }
  if (enabledSuffixCandidates > MAX_SIDE_POOL_CANDIDATES) {
    errors.push({
      code: 'pool_candidate_limit',
      side: 'suffix',
      message: `后缀已启用 ${enabledSuffixCandidates} 条候选词缀，超过单侧上限 ${MAX_SIDE_POOL_CANDIDATES} 条`
    })
  }

  // Normalize pool definitions
  const poolMap = new Map()
  const orderedPools = []
  const ensureDefaultPool = (side) => {
    const existing = orderedPools.find((p) => p.side === side)
    if (existing) return existing
    const defId = `${side}-pool-1`
    const created = {
      id: defId,
      side,
      label: side === 'prefix' ? '前缀匹配池' : '后缀匹配池',
      rawTargetCount: null,
      pinnedEntries: [],
      optionalEntries: []
    }
    poolMap.set(defId, created)
    orderedPools.push(created)
    return created
  }

  for (let i = 0; i < rawPools.length; i += 1) {
    const rp = rawPools[i]
    if (!rp || typeof rp !== 'object') continue
    const side = rp.side === 'suffix' ? 'suffix' : 'prefix'
    const id = String(rp.id || `${side}-pool-${i + 1}`)
    if (poolMap.has(id)) continue
    const rawCount = rp.targetCount != null ? Math.trunc(Number(rp.targetCount)) : null
    const poolObj = {
      id,
      side,
      label: String(rp.label || (side === 'prefix' ? '前缀匹配池' : '后缀匹配池')),
      rawTargetCount: Number.isFinite(rawCount) ? rawCount : null,
      pinnedEntries: [],
      optionalEntries: []
    }
    poolMap.set(id, poolObj)
    orderedPools.push(poolObj)
  }

  // Assign each resolved entry into its pool (matching side)
  for (const entry of resolvedEntries) {
    const side = entry.spec.affixType
    let targetPool = entry.poolId ? poolMap.get(entry.poolId) : null
    if (!targetPool || targetPool.side !== side) {
      targetPool = ensureDefaultPool(side)
    }
    entry.spec.poolId = targetPool.id
    if (entry.pinned) {
      targetPool.pinnedEntries.push(entry)
    } else {
      targetPool.optionalEntries.push(entry)
    }
  }

  // Check required (pinned) set internal conflicts & level reachability
  const requiredSpecs = []
  const requiredGroupSeen = new Map()
  for (const entry of resolvedEntries) {
    if (!entry.pinned) continue
    const { spec, index } = entry
    if (requiredGroupSeen.has(spec.groupId)) {
      errors.push({
        code: 'mod_group_conflict',
        targetIndex: index,
        message: `「${spec.name}」与另一条已选必选词缀属于互斥词缀组 ${spec.groupId}`
      })
    }
    requiredGroupSeen.set(spec.groupId, spec.goalId)

    if (!isSpecReachableAtItemLevel(spec, { dataset, base, itemLevel, requestInput })) {
      const reqLvl = Number(spec.requiredTier?.requiredLevel || 1)
      errors.push({
        code: 'tier_unavailable',
        targetIndex: index,
        requiredLevel: reqLvl,
        message: `目标词缀「${spec.tierName} ${spec.name}」至少需要物品等级 ${reqLvl}（当前底材仅 iLvl ${itemLevel}，且无低物等精华/工艺台替代）`
      })
    }
    requiredSpecs.push(spec)
  }

  const requiredGroupIds = new Set(requiredSpecs.map((s) => s.groupId))

  // Compile each pool
  const compiledPools = []
  for (const p of orderedPools) {
    const pinnedSpecs = p.pinnedEntries.map((e) => e.spec)
    const pinnedCount = pinnedSpecs.length
    const sideCap = p.side === 'prefix' ? maxP : maxS

    const conflictDroppedSpecs = []
    const unreachableDroppedSpecs = []
    const optionalSpecs = []

    for (const entry of p.optionalEntries) {
      const { spec } = entry
      if (requiredGroupIds.has(spec.groupId)) {
        conflictDroppedSpecs.push(spec)
        continue
      }
      if (!isSpecReachableAtItemLevel(spec, { dataset, base, itemLevel, requestInput })) {
        unreachableDroppedSpecs.push(spec)
        continue
      }
      optionalSpecs.push(spec)
    }

    const uniqueOptionalGroupIds = [...new Set(optionalSpecs.map((s) => s.groupId))]
    const totalEnabledInPool = pinnedCount + optionalSpecs.length
    let targetCount
    if (!hasExplicitPoolPayload) {
      targetCount = pinnedCount
    } else if (p.rawTargetCount !== null) {
      targetCount = p.rawTargetCount
    } else {
      targetCount = Math.min(pinnedCount + uniqueOptionalGroupIds.length, sideCap)
    }

    if (targetCount < 0) {
      errors.push({
        code: 'pool_target_count_invalid',
        poolId: p.id,
        message: `匹配池「${p.label}」的达标数量不能为负数`
      })
    } else if (targetCount < pinnedCount) {
      errors.push({
        code: 'pool_target_count_below_pinned',
        poolId: p.id,
        message: `匹配池「${p.label}」的达标数量（${targetCount}）不能小于已钉必选词缀数量（${pinnedCount}）`
      })
    }

    const optionalMinCount = Math.max(0, targetCount - pinnedCount)
    if (optionalMinCount > uniqueOptionalGroupIds.length) {
      if (unreachableDroppedSpecs.length > 0 && optionalMinCount <= new Set([...optionalSpecs, ...unreachableDroppedSpecs].map((s) => s.groupId)).size) {
        const sample = unreachableDroppedSpecs[0]
        const reqLvl = Number(sample?.requiredTier?.requiredLevel || 1)
        errors.push({
          code: 'tier_unavailable',
          poolId: p.id,
          requiredLevel: reqLvl,
          message: `匹配池「${p.label}」在当前物品等级 iLvl ${itemLevel} 下可用不冲突词缀组仅 ${uniqueOptionalGroupIds.length} 组，无法满足 ${optionalMinCount} 条可选达标需求`
        })
      } else {
        errors.push({
          code: 'pool_insufficient_groups',
          poolId: p.id,
          message: `匹配池「${p.label}」去除与必选冲突词后的唯一词缀组仅 ${uniqueOptionalGroupIds.length} 组，无法满足 ${optionalMinCount} 条可选达标需求`
        })
      }
    }

    if (totalEnabledInPool > 0 || targetCount > 0) {
      compiledPools.push({
        id: p.id,
        side: p.side,
        label: p.label,
        targetCount,
        pinnedCount,
        optionalMinCount,
        pinnedSpecs,
        specs: optionalSpecs,
        uniqueGroupIds: uniqueOptionalGroupIds,
        conflictDroppedSpecs
      })
    }
  }

  // Cross-pool unique group check per side
  for (const side of ['prefix', 'suffix']) {
    const sidePools = compiledPools.filter((p) => p.side === side && p.optionalMinCount > 0)
    if (sidePools.length > 1) {
      const sumOpt = sidePools.reduce((acc, p) => acc + p.optionalMinCount, 0)
      const unionGroups = new Set(sidePools.flatMap((p) => p.uniqueGroupIds))
      if (unionGroups.size < sumOpt) {
        errors.push({
          code: 'pool_insufficient_groups',
          side,
          message: `${side === 'prefix' ? '前缀' : '后缀'}多个匹配池合计需要 ${sumOpt} 条可选词缀，但去重后仅有 ${unionGroups.size} 个互不冲突词缀组`
        })
      }
    }
  }

  // Collapse full single-candidate-per-group optional pools (e.g. 3/3, 2/2, 1/1 where every unique groupId has exactly 1 candidate)
  // directly into `requiredSpecs` — mathematically 100% equivalent to required targets!
  // Guard: NEVER collapse when multiple candidates share a groupId (specs.length > uniqueGroupIds.length),
  // e.g. 2 variants of the same groupId with targetCount=1 MUST remain an optional pool!
  if (errors.length === 0) {
    const reportedInsufficientPoolIds = new Set()
    let collapsedAny = true
    while (collapsedAny) {
      collapsedAny = false
      for (const pool of compiledPools) {
        if (pool.optionalMinCount <= 0) continue
        if (pool.uniqueGroupIds.length !== pool.optionalMinCount) continue
        if (pool.specs.length !== pool.optionalMinCount) continue
        if (pool.specs.some((sp) => requiredGroupIds.has(sp.groupId))) continue

        const promoted = pool.specs.map((sp) => ({
          ...sp,
          pinned: true,
          promotedFromFullPool: true
        }))
        for (const sp of promoted) {
          requiredSpecs.push(sp)
          requiredGroupIds.add(sp.groupId)
        }
        pool.pinnedSpecs = [...pool.pinnedSpecs, ...promoted]
        pool.pinnedCount = pool.pinnedSpecs.length
        pool.optionalMinCount = 0
        pool.specs = []
        pool.uniqueGroupIds = []
        collapsedAny = true
      }
      if (collapsedAny) {
        for (const other of compiledPools) {
          if (other.optionalMinCount <= 0) continue
          const kept = []
          for (const sp of other.specs) {
            if (requiredGroupIds.has(sp.groupId)) {
              other.conflictDroppedSpecs.push(sp)
            } else {
              kept.push(sp)
            }
          }
          other.specs = kept
          other.uniqueGroupIds = [...new Set(kept.map((s) => s.groupId))]
          if (other.optionalMinCount > other.uniqueGroupIds.length && !reportedInsufficientPoolIds.has(other.id)) {
            reportedInsufficientPoolIds.add(other.id)
            errors.push({
              code: 'pool_insufficient_groups',
              poolId: other.id,
              message: `匹配池「${other.label}」去除与必选/满额池冲突词后的唯一词缀组仅 ${other.uniqueGroupIds.length} 组，无法满足 ${other.optionalMinCount} 条可选达标需求`
            })
          }
        }
        if (errors.length > 0) break
        for (const side of ['prefix', 'suffix']) {
          const sidePools = compiledPools.filter((p) => p.side === side && p.optionalMinCount > 0)
          if (sidePools.length > 1) {
            const sumOpt = sidePools.reduce((acc, p) => acc + p.optionalMinCount, 0)
            const unionGroups = new Set(sidePools.flatMap((p) => p.uniqueGroupIds))
            if (unionGroups.size < sumOpt) {
              errors.push({
                code: 'pool_insufficient_groups',
                side,
                message: `${side === 'prefix' ? '前缀' : '后缀'}多个匹配池合计需要 ${sumOpt} 条可选词缀，但去除与必选/满额池冲突词后仅有 ${unionGroups.size} 个互不冲突词缀组`
              })
            }
          }
        }
        if (errors.length > 0) break
      }
    }
  }

  // Side capacity checks (including jewels 2/2)
  const sideRequiredSlots = computeGoalSpecSideRequiredSlots(requiredSpecs, compiledPools)
  if (sideRequiredSlots.prefix > maxP) {
    errors.push({
      code: 'prefix_capacity',
      message: hasExplicitPoolPayload
        ? `前缀各池合计需达标 ${sideRequiredSlots.prefix} 条，超过底材上限 ${maxP} 条`
        : `已勾选 ${sideRequiredSlots.prefix} 条前缀目标，超过底材上限 ${maxP} 条`
    })
  }
  if (sideRequiredSlots.suffix > maxS) {
    errors.push({
      code: 'suffix_capacity',
      message: hasExplicitPoolPayload
        ? `后缀各池合计需达标 ${sideRequiredSlots.suffix} 条，超过底材上限 ${maxS} 条`
        : `已勾选 ${sideRequiredSlots.suffix} 条后缀目标，超过底材上限 ${maxS} 条`
    })
  }

  // Hard influence constraints apply ONLY to requiredSpecs + locked variant
  const requiredInfluences = [...new Set(requiredSpecs.flatMap((s) => s.influences ?? []))]
  const lockedInfluences = requestInput?.variantMode === 'locked'
    ? (requestInput?.variant?.influences ?? [])
    : []
  const hardInfluences = [...new Set([...lockedInfluences, ...requiredInfluences])]
  if (hardInfluences.length > 2) {
    errors.push({
      code: 'influence_count',
      message: `必选目标词缀涉及 ${hardInfluences.length} 种不同势力，POE1 单件装备最多支持双势力合装`
    })
  }
  if (requestInput?.variantMode === 'locked' && requiredInfluences.some((inf) => !lockedInfluences.includes(inf))) {
    errors.push({
      code: 'influence_locked_mismatch',
      message: '当前已锁定起手变体，但所选目标词缀需要底材未包含的势力'
    })
  }
  if (hasActiveEldritch && (hardInfluences.length > 0 || (requestInput?.variantMode === 'locked' && requestInput?.variant?.kind === 'synthesized'))) {
    errors.push({
      code: 'eldritch_influence_conflict',
      message: '势力或追忆（综合）装备不能同时拥有焚界者/灭界者古灵基底隐式'
    })
  }

  const optionalInfluences = [
    ...new Set(compiledPools.flatMap((p) => (p.specs || []).flatMap((s) => s.influences ?? [])))
  ]
  const isPoolMode = compiledPools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
  const goalSpec = {
    requiredSpecs,
    pools: compiledPools,
    allSpecs: getGoalSpecAllSpecs({ requiredSpecs, pools: compiledPools }),
    sideRequiredSlots,
    requiredInfluences,
    optionalInfluences,
    isPoolMode
  }

  // Variant feasibility checks for locked mode & eldritch-forced normal mode
  if (errors.length === 0) {
    if (requestInput?.variantMode === 'locked' && requestInput?.variant) {
      const proj = projectGoalSpecForVariant(goalSpec, requestInput.variant, dataset)
      if (!proj.feasible) {
        errors.push({
          code: 'influence_locked_mismatch',
          message: '当前已锁定起手变体，部分池内势力词缀不可出现，导致剩余候选不足以满足匹配池达标数量'
        })
      }
    } else if (hasActiveEldritch) {
      const projNormal = projectGoalSpecForVariant(
        goalSpec,
        { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
        dataset
      )
      if (!projNormal.feasible) {
        errors.push({
          code: 'eldritch_influence_conflict',
          message: '匹配池必须依赖势力词缀才能达标，不能同时拥有焚界者/灭界者古灵基底隐式'
        })
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    goalSpec
  }
}

/**
 * Projects `goalSpec` onto a specific starting base `variant` (e.g. normal white base vs Hunter base).
 * - Rejects if any `requiredSpec` is unavailable on `variant`.
 * - Drops unavailable optional pool specs (e.g. influence-only pool mods on a normal white base).
 * - Checks whether each pool still has enough unique `groupId`s `>= optionalMinCount` (and cross-pool union).
 */
export function projectGoalSpecForVariant(goalSpec, variant, dataset = null) {
  if (!goalSpec) {
    return { feasible: false, reason: 'missing_goal_spec', goalSpec: null, droppedPoolSpecs: [] }
  }

  for (const req of goalSpec.requiredSpecs || []) {
    if (!isSpecAvailableOnVariant(req, variant, dataset)) {
      return {
        feasible: false,
        reason: 'required_unavailable',
        blockedSpec: req,
        goalSpec: null,
        droppedPoolSpecs: []
      }
    }
  }

  const droppedPoolSpecs = []
  const projectedPools = []

  for (const pool of goalSpec.pools || []) {
    const keptSpecs = []
    for (const sp of pool.specs || []) {
      if (isSpecAvailableOnVariant(sp, variant, dataset)) {
        keptSpecs.push(sp)
      } else {
        droppedPoolSpecs.push({ poolId: pool.id, poolLabel: pool.label, spec: sp })
      }
    }
    const uniqueGroupIds = [...new Set(keptSpecs.map((s) => s.groupId))]
    if (pool.optionalMinCount > uniqueGroupIds.length) {
      return {
        feasible: false,
        reason: 'pool_infeasible_on_variant',
        poolId: pool.id,
        goalSpec: null,
        droppedPoolSpecs
      }
    }
    projectedPools.push({
      ...pool,
      specs: keptSpecs,
      uniqueGroupIds
    })
  }

  // Check cross-pool unique group union per side
  for (const side of ['prefix', 'suffix']) {
    const sidePools = projectedPools.filter((p) => p.side === side && p.optionalMinCount > 0)
    if (sidePools.length > 1) {
      const sumOpt = sidePools.reduce((acc, p) => acc + p.optionalMinCount, 0)
      const unionGroups = new Set(sidePools.flatMap((p) => p.uniqueGroupIds))
      if (unionGroups.size < sumOpt) {
        return {
          feasible: false,
          reason: 'cross_pool_infeasible_on_variant',
          side,
          goalSpec: null,
          droppedPoolSpecs
        }
      }
    }
  }

  const requiredSpecs = [...(goalSpec.requiredSpecs || [])]
  const projected = {
    requiredSpecs,
    pools: projectedPools,
    allSpecs: getGoalSpecAllSpecs({ requiredSpecs, pools: projectedPools }),
    sideRequiredSlots: computeGoalSpecSideRequiredSlots(requiredSpecs, projectedPools),
    isPoolMode: projectedPools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
  }

  return {
    feasible: true,
    reason: null,
    goalSpec: projected,
    droppedPoolSpecs
  }
}

/**
 * Slices a `goalSpec` to a single affix side ('prefix' | 'suffix').
 * Because every pool belongs to a single side, prefix and suffix goals are 100% decoupled.
 */
export function sliceGoalSpecBySide(goalSpec, side) {
  if (!goalSpec) return null
  const requiredSpecs = (goalSpec.requiredSpecs || []).filter((s) => s.affixType === side)
  const pools = (goalSpec.pools || [])
    .filter((p) => p.side === side)
    .map((p) => ({
      ...p,
      pinnedSpecs: [...(p.pinnedSpecs || [])],
      specs: [...(p.specs || [])],
      uniqueGroupIds: [...(p.uniqueGroupIds || [])]
    }))
  return {
    requiredSpecs,
    pools,
    allSpecs: getGoalSpecAllSpecs({ requiredSpecs, pools }),
    sideRequiredSlots: computeGoalSpecSideRequiredSlots(requiredSpecs, pools),
    isPoolMode: pools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
  }
}

function affixOrSpecMatchesSpec(existing, spec, dataset) {
  if (!existing || !spec) return false
  if (existing === spec) return true
  if (existing._modifier && existing._tier) {
    return entrySatisfiesTargetSpec(existing._modifier, existing._tier, spec)
  }
  if (existing.affixType && existing.affixType !== spec.affixType) return false
  if (existing.tierId && existing.modifierId) {
    return affixSatisfiesTargetSpec(existing, spec, dataset)
  }
  return Boolean(existing.goalId && spec.goalId && existing.goalId === spec.goalId)
}

/**
 * Reduces a `goalSpec` by already-present affixes or pre-satisfied specs
 * (fractured mod, essence guaranteed mod, or fixed bench craft).
 * - Enforces 1 physical affix -> at most 1 credit (required first, then optional pool).
 * - Any occupied `groupId` is also removed from remaining optional pools.
 */
export function reduceGoalSpecByAffixes(goalSpec, existingItems = [], dataset = null) {
  if (!goalSpec) {
    return { feasible: false, remainingGoalSpec: null, satisfiedRequired: [], satisfiedPoolIds: [] }
  }

  const items = Array.isArray(existingItems) ? existingItems.filter(Boolean) : []
  const usedItems = new Set()
  const occupiedGroups = new Set(items.map((x) => x.groupId).filter(Boolean))

  const remainingRequired = []
  const satisfiedRequired = []

  for (const req of goalSpec.requiredSpecs || []) {
    const hit = items.find((item) => !usedItems.has(item) && affixOrSpecMatchesSpec(item, req, dataset))
    if (hit) {
      usedItems.add(hit)
      satisfiedRequired.push(req)
    } else {
      // If a non-qualifying existing item occupies req's groupId, infeasible!
      if (occupiedGroups.has(req.groupId)) {
        return {
          feasible: false,
          remainingGoalSpec: null,
          satisfiedRequired,
          satisfiedPoolIds: []
        }
      }
      remainingRequired.push(req)
    }
  }

  // Assign remaining unused items to optional pools (1 item -> at most 1 pool credit)
  const satisfiedPoolIds = []
  const remainingPools = []

  for (const pool of goalSpec.pools || []) {
    let remOptMin = Math.max(0, Number(pool.optionalMinCount) || 0)
    const matchedGroupsInPool = new Set()

    for (const item of items) {
      if (usedItems.has(item)) continue
      if (item.affixType && item.affixType !== pool.side) continue
      if (matchedGroupsInPool.has(item.groupId)) continue
      const matchesPool = (pool.specs || []).some((sp) => affixOrSpecMatchesSpec(item, sp, dataset))
      if (matchesPool && remOptMin > 0) {
        usedItems.add(item)
        matchedGroupsInPool.add(item.groupId)
        remOptMin -= 1
        satisfiedPoolIds.push(pool.id)
      }
    }

    const keptSpecs = (pool.specs || []).filter((sp) => !occupiedGroups.has(sp.groupId))
    const uniqueGroupIds = [...new Set(keptSpecs.map((s) => s.groupId))]
    if (remOptMin > uniqueGroupIds.length) {
      return {
        feasible: false,
        remainingGoalSpec: null,
        satisfiedRequired,
        satisfiedPoolIds
      }
    }

    remainingPools.push({
      ...pool,
      optionalMinCount: remOptMin,
      specs: remOptMin > 0 ? keptSpecs : [],
      uniqueGroupIds: remOptMin > 0 ? uniqueGroupIds : []
    })
  }

  const remainingGoalSpec = {
    requiredSpecs: remainingRequired,
    pools: remainingPools,
    allSpecs: getGoalSpecAllSpecs({ requiredSpecs: remainingRequired, pools: remainingPools }),
    sideRequiredSlots: computeGoalSpecSideRequiredSlots(remainingRequired, remainingPools),
    isPoolMode: remainingPools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
  }

  return {
    feasible: true,
    remainingGoalSpec,
    satisfiedRequired,
    satisfiedPoolIds
  }
}

/**
 * Checks whether a single physical affix satisfies `spec` (directly or via `resSwapPlan`).
 */
function affixMatchesSpecWithSwap(affix, sideAffixes, spec, dataset, resSwapPlan = null) {
  if (affixSatisfiesTargetSpec(affix, spec, dataset)) {
    return { matched: true, swapSibling: null, swapAffix: null, swapTargetSpec: null }
  }
  const swapTargets = resSwapPlan?.applicable
    ? (Array.isArray(resSwapPlan.targetSpecs) && resSwapPlan.targetSpecs.length ? resSwapPlan.targetSpecs : (resSwapPlan.targetSpec ? [resSwapPlan.targetSpec] : []))
    : []
  if (swapTargets.includes(spec)) {
    // Strict PoE 1 rule: Harvest resistance conversion is FORBIDDEN if item already has any tier of spec.groupId!
    if (sideAffixes.some((a) => a.groupId === spec.groupId)) {
      return { matched: false, swapSibling: null, swapAffix: null, swapTargetSpec: null }
    }
    for (const sib of resSwapPlan.siblings || []) {
      if (affix.modifierId !== sib.modifier.id) continue
      const targetEntry = Array.isArray(sib.targets)
        ? sib.targets.find((t) => t.targetSpec === spec)
        : (resSwapPlan.targetSpec === spec ? sib : null)
      const tierSet = targetEntry?.eligibleTierIds || sib.eligibleTierIds
      if (tierSet && tierSet.has(affix.tierId)) {
        const effectiveSib = targetEntry
          ? { ...sib, ...targetEntry, modifier: sib.modifier, element: sib.element }
          : sib
        return { matched: true, swapSibling: effectiveSib, swapAffix: affix, swapTargetSpec: spec }
      }
    }
  }
  return { matched: false, swapSibling: null, swapAffix: null, swapTargetSpec: null }
}

/**
 * Exact maximum-assignment matching of <= 3 unused physical affixes on one side to active pools on that side.
 * Enforces:
 * - Each physical affix `a` is assigned to AT MOST ONE pool (1 physical slot -> <= 1 point).
 * - Within each pool `g`, each `groupId` is counted AT MOST ONCE (`matchedGroupIds`).
 */
function matchSideAffixesToPools(unusedAffixes, sidePools, allSideAffixes, dataset, resSwapPlan, preOccupiedSwapTargetGroups = null) {
  const numAff = unusedAffixes.length
  const numPools = sidePools.length
  const reqCounts = sidePools.map((p) => Math.max(0, Number(p.optionalMinCount) || 0))

  // Precompute which (affixIdx, poolIdx, effectiveGroupId) options match.
  // For direct matches, prefer immediately over swap. For swap matches, preserve each distinct targetGroupId
  // so that if one resistance target is already occupied (e.g. FireResistance), the sibling (e.g. Lightning)
  // can cleanly convert into the remaining open resistance target (e.g. ColdResistance).
  const compat = Array.from({ length: numAff }, () => [])
  for (let ai = 0; ai < numAff; ai += 1) {
    const af = unusedAffixes[ai]
    const ownGid = af.groupId || `__slot_${ai}`
    for (let pi = 0; pi < numPools; pi += 1) {
      const pool = sidePools[pi]
      let directMatch = null
      const swapMatchesByTargetGroup = new Map()
      for (const sp of pool.specs || []) {
        const res = affixMatchesSpecWithSwap(af, allSideAffixes, sp, dataset, resSwapPlan)
        if (!res.matched) continue
        if (!res.swapSibling) {
          directMatch = res
          break
        }
        const targetGid = res.swapTargetSpec?.groupId || sp.groupId || ownGid
        if (preOccupiedSwapTargetGroups?.has(targetGid)) continue
        const swapCost = Number(res.swapSibling?.convertCostChaos ?? 0)
        const prev = swapMatchesByTargetGroup.get(targetGid)
        if (!prev || swapCost < prev.swapCost) {
          swapMatchesByTargetGroup.set(targetGid, {
            pi,
            matchInfo: res,
            effectiveGroupId: targetGid,
            isSwap: true,
            swapCost
          })
        }
      }
      if (directMatch) {
        compat[ai].push({
          pi,
          matchInfo: directMatch,
          effectiveGroupId: ownGid,
          isSwap: false,
          swapCost: 0
        })
      } else if (swapMatchesByTargetGroup.size > 0) {
        const sortedSwaps = [...swapMatchesByTargetGroup.values()].sort((a, b) => a.swapCost - b.swapCost)
        for (const item of sortedSwaps) compat[ai].push(item)
      }
    }
  }

  let bestDeficit = Infinity
  let bestSwapCount = Infinity
  let bestSwapCost = Infinity
  let bestAssignment = new Array(numAff).fill(-1)
  let bestMatchInfos = new Array(numAff).fill(null)
  let bestEffGroups = new Array(numAff).fill('')

  const curAssign = new Array(numAff).fill(-1)
  const curInfos = new Array(numAff).fill(null)
  const curEffGroups = new Array(numAff).fill('')
  const poolCounts = new Array(numPools).fill(0)
  const poolGroups = Array.from({ length: numPools }, () => new Set())
  // Globally enforce that two distinct physical siblings (e.g. Cold + Lightning) CANNOT both convert
  // into the same resistance ModGroup (e.g. FireResistance) on the same item!
  const usedSwapTargetGroups = new Set(preOccupiedSwapTargetGroups || [])

  const dfs = (ai, swapCnt, swapCost) => {
    if (ai === numAff) {
      let def = 0
      for (let pi = 0; pi < numPools; pi += 1) {
        def += Math.max(0, reqCounts[pi] - poolCounts[pi])
      }
      if (
        def < bestDeficit
        || (def === bestDeficit && swapCnt < bestSwapCount)
        || (def === bestDeficit && swapCnt === bestSwapCount && swapCost < bestSwapCost)
      ) {
        bestDeficit = def
        bestSwapCount = swapCnt
        bestSwapCost = swapCost
        bestAssignment = curAssign.slice()
        bestMatchInfos = curInfos.slice()
        bestEffGroups = curEffGroups.slice()
      }
      return
    }

    // Try assigning affix `ai` to each compatible (pool, effectiveGroupId) option
    for (const opt of compat[ai]) {
      const { pi, matchInfo, effectiveGroupId, isSwap, swapCost: addCost } = opt
      if (poolGroups[pi].has(effectiveGroupId)) continue
      if (poolCounts[pi] >= reqCounts[pi]) continue
      if (isSwap && usedSwapTargetGroups.has(effectiveGroupId)) continue
      poolGroups[pi].add(effectiveGroupId)
      if (isSwap) usedSwapTargetGroups.add(effectiveGroupId)
      poolCounts[pi] += 1
      curAssign[ai] = pi
      curInfos[ai] = matchInfo
      curEffGroups[ai] = effectiveGroupId
      dfs(ai + 1, swapCnt + (isSwap ? 1 : 0), swapCost + addCost)
      curAssign[ai] = -1
      curInfos[ai] = null
      curEffGroups[ai] = ''
      poolCounts[pi] -= 1
      if (isSwap) usedSwapTargetGroups.delete(effectiveGroupId)
      poolGroups[pi].delete(effectiveGroupId)
    }

    // Or leave affix `ai` unassigned
    dfs(ai + 1, swapCnt, swapCost)
  }

  dfs(0, 0, 0)

  const poolResults = sidePools.map((pool, pi) => {
    const matchedAffixes = []
    const matchedGroupIds = new Set()
    for (let ai = 0; ai < numAff; ai += 1) {
      if (bestAssignment[ai] === pi) {
        const af = unusedAffixes[ai]
        matchedAffixes.push(af)
        matchedGroupIds.add(bestEffGroups[ai] || af.groupId)
      }
    }
    const matchedCount = matchedGroupIds.size
    const deficit = Math.max(0, reqCounts[pi] - matchedCount)
    return {
      pool,
      poolId: pool.id,
      side: pool.side,
      optionalMinCount: reqCounts[pi],
      matchedCount,
      deficit,
      matchedAffixes,
      matchedGroupIds
    }
  })

  let swapSibling = null
  let swapAffix = null
  let swapTargetSpec = null
  for (let ai = 0; ai < numAff; ai += 1) {
    if (bestAssignment[ai] >= 0 && bestMatchInfos[ai]?.swapSibling) {
      swapSibling = bestMatchInfos[ai].swapSibling
      swapAffix = bestMatchInfos[ai].swapAffix
      swapTargetSpec = bestMatchInfos[ai].swapTargetSpec || null
      break
    }
  }

  return { poolResults, swapSibling, swapAffix, swapTargetSpec }
}

/**
 * Unified Anti-Collusion Goal Evaluator (`evaluateGoalSpec`).
 * Strictly enforces:
 * 1. Physical affix slot deduplication (`usedAffixRefs`): every physical affix on the item counts AT MOST ONCE
 *    (required specs claim slots first; dual-stat hybrid affixes count at most 1 slot credit).
 * 2. Per-pool `groupId` deduplication (`matchedGroupIds`): same `groupId` in a pool counts AT MOST ONCE.
 * 3. Optional dynamic bench check ONLY when explicitly requested (`allowOpportunisticBench: true`);
 *    final ground-truth MC verification always runs with `allowOpportunisticBench: false`.
 */
export function evaluateGoalSpec(state, goalSpec, dataset, {
  resSwapPlan = null,
  allowOpportunisticBench = false,
  opportunisticBenchSpecs = [],
  reqOpenP = 0,
  reqOpenS = 0,
  maxP = 3,
  maxS = 3
} = {}) {
  const prefixes = Array.isArray(state?.prefixes) ? state.prefixes : []
  const suffixes = Array.isArray(state?.suffixes) ? state.suffixes : []
  const allAffixes = [...prefixes, ...suffixes]

  if (!goalSpec) {
    const openP = maxP - prefixes.length
    const openS = maxS - suffixes.length
    return {
      matched: true,
      ready: openP >= reqOpenP && openS >= reqOpenS,
      shortfall: 0,
      missingRequired: [],
      poolResults: [],
      benchSpecToCraft: null,
      swapSibling: null,
      swapAffix: null,
      effReqOpenP: reqOpenP,
      effReqOpenS: reqOpenS,
      usedAffixCount: { prefix: 0, suffix: 0 }
    }
  }

  const usedAffixRefs = new Set()
  const missingRequired = []
  let swapSibling = null
  let swapAffix = null
  let swapTargetSpec = null

  const swapTargetsList = resSwapPlan?.applicable
    ? (Array.isArray(resSwapPlan.targetSpecs) && resSwapPlan.targetSpecs.length ? resSwapPlan.targetSpecs : (resSwapPlan.targetSpec ? [resSwapPlan.targetSpec] : []))
    : []

  // 1. Required specs claim physical affix slots first (direct match preferred over resSwap)
  for (const reqSpec of goalSpec.requiredSpecs || []) {
    const sideList = reqSpec.affixType === 'prefix' ? prefixes : suffixes
    let matchedAffix = sideList.find((a) => !usedAffixRefs.has(a) && affixSatisfiesTargetSpec(a, reqSpec, dataset))
    if (matchedAffix) {
      usedAffixRefs.add(matchedAffix)
      continue
    }
    if (swapTargetsList.includes(reqSpec)) {
      let swapHit = null
      for (const a of sideList) {
        if (usedAffixRefs.has(a)) continue
        const r = affixMatchesSpecWithSwap(a, sideList, reqSpec, dataset, resSwapPlan)
        if (r.matched) {
          swapHit = r
          break
        }
      }
      if (swapHit) {
        usedAffixRefs.add(swapHit.swapAffix)
        swapSibling = swapHit.swapSibling
        swapAffix = swapHit.swapAffix
        swapTargetSpec = swapHit.swapTargetSpec || reqSpec
        continue
      }
    }
    missingRequired.push(reqSpec)
  }

  // 2. Match remaining unused physical affixes to optional pools per side
  const poolResults = []
  for (const side of ['prefix', 'suffix']) {
    const sidePools = (goalSpec.pools || []).filter((p) => p.side === side && (Number(p.optionalMinCount) || 0) > 0)
    if (!sidePools.length) continue
    const sideList = side === 'prefix' ? prefixes : suffixes
    const unused = sideList.filter((a) => !usedAffixRefs.has(a))
    const preOccupiedSwapTargets = swapTargetSpec?.groupId ? new Set([swapTargetSpec.groupId]) : null
    const matchedSide = matchSideAffixesToPools(unused, sidePools, sideList, dataset, resSwapPlan, preOccupiedSwapTargets)
    for (const pr of matchedSide.poolResults) {
      for (const af of pr.matchedAffixes) usedAffixRefs.add(af)
      poolResults.push(pr)
    }
    if (!swapSibling && matchedSide.swapSibling) {
      swapSibling = matchedSide.swapSibling
      swapAffix = matchedSide.swapAffix
      swapTargetSpec = matchedSide.swapTargetSpec || null
    }
  }

  const totalPoolDeficit = poolResults.reduce((s, pr) => s + pr.deficit, 0)
  const shortfall = missingRequired.length + totalPoolDeficit

  const usedAffixCount = {
    prefix: prefixes.filter((a) => usedAffixRefs.has(a)).length,
    suffix: suffixes.filter((a) => usedAffixRefs.has(a)).length
  }

  const openP = maxP - prefixes.length
  const openS = maxS - suffixes.length

  if (shortfall === 0) {
    return {
      matched: true,
      ready: openP >= reqOpenP && openS >= reqOpenS,
      shortfall: 0,
      missingRequired: [],
      poolResults,
      benchSpecToCraft: null,
      swapSibling,
      swapAffix,
      effReqOpenP: reqOpenP,
      effReqOpenS: reqOpenS,
      usedAffixCount
    }
  }

  // 3. Optional dynamic bench finish when total shortfall === 1
  if (allowOpportunisticBench && shortfall === 1 && opportunisticBenchSpecs?.length) {
    const oppSet = new Set(opportunisticBenchSpecs)
    const occupiedGroups = new Set(allAffixes.map((a) => a.groupId))
    if (swapTargetSpec?.groupId) occupiedGroups.add(swapTargetSpec.groupId)
    let chosenBench = null

    if (missingRequired.length === 1) {
      const m = missingRequired[0]
      const benchGroupId = m.qualifyingBenchOption?.modifier?.groupId || m.groupId
      if (oppSet.has(m) && !occupiedGroups.has(m.groupId) && !occupiedGroups.has(benchGroupId)) {
        chosenBench = m
      }
    } else {
      const lackingPoolResult = poolResults.find((pr) => pr.deficit === 1)
      if (lackingPoolResult) {
        const candidates = (lackingPoolResult.pool.specs || [])
          .filter((sp) => {
            if (!oppSet.has(sp) || !sp.qualifyingBenchOption) return false
            const benchGroupId = sp.qualifyingBenchOption.modifier?.groupId || sp.groupId
            return !occupiedGroups.has(sp.groupId) && !occupiedGroups.has(benchGroupId)
          })
          .sort((a, b) => (a.qualifyingBenchOption.chaosCost ?? Infinity) - (b.qualifyingBenchOption.chaosCost ?? Infinity))
        if (candidates.length > 0) {
          chosenBench = candidates[0]
        }
      }
    }

    if (chosenBench) {
      const effReqOpenP = reqOpenP + (chosenBench.affixType === 'prefix' ? 1 : 0)
      const effReqOpenS = reqOpenS + (chosenBench.affixType === 'suffix' ? 1 : 0)
      return {
        matched: true,
        ready: openP >= effReqOpenP && openS >= effReqOpenS,
        shortfall: 1,
        missingRequired,
        poolResults,
        benchSpecToCraft: chosenBench,
        swapSibling,
        swapAffix,
        effReqOpenP,
        effReqOpenS,
        usedAffixCount
      }
    }
  }

  return {
    matched: false,
    ready: false,
    shortfall,
    missingRequired,
    poolResults,
    benchSpecToCraft: null,
    swapSibling: null,
    swapAffix: null,
    effReqOpenP: reqOpenP,
    effReqOpenS: reqOpenS,
    usedAffixCount
  }
}
