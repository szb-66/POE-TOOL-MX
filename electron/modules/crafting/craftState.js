import { normalizeCraftRequest, normalizeCraftState } from './model.js'
import { craftedOptionMatchesBase, legalModifierTiers, modifierCanSpawn, validateBaseVariant } from './variantRules.js'
import {
  findBaseById,
  findModifierByGoalId,
  findTierById,
  getDatasetIndex,
  getModifiersByProfileId
} from './datasetIndex.js'

const META_CRAFT_SPECS = Object.freeze({
  'bench-meta:lock-prefixes': { lockedPrefixCount: Infinity },
  'bench:lock-prefixes': { lockedPrefixCount: Infinity },
  'bench-meta:lock-1-prefix': { lockedPrefixCount: 1 },
  'bench:lock-1-prefix': { lockedPrefixCount: 1 },
  'bench-meta:lock-2-prefixes': { lockedPrefixCount: 2 },
  'bench:lock-2-prefixes': { lockedPrefixCount: 2 },
  'bench-meta:lock-suffixes': { lockedSuffixCount: Infinity },
  'bench:lock-suffixes': { lockedSuffixCount: Infinity },
  'bench-meta:lock-1-suffix': { lockedSuffixCount: 1 },
  'bench:lock-1-suffix': { lockedSuffixCount: 1 },
  'bench-meta:lock-2-suffixes': { lockedSuffixCount: 2 },
  'bench:lock-2-suffixes': { lockedSuffixCount: 2 },
  'bench-meta:cannot-roll-attack': { flag: 'cannotRollAttack' },
  'bench:cannot-roll-attack': { flag: 'cannotRollAttack' },
  'bench-meta:cannot-roll-caster': { flag: 'cannotRollCaster' },
  'bench:cannot-roll-caster': { flag: 'cannotRollCaster' },
  'bench-meta:multimod': { flag: 'multimod' },
  'bench:multimod': { flag: 'multimod' }
})

export function effectiveLockedCount(state, affixType) {
  const isPrefix = affixType === 'prefix'
  const boolFlag = isPrefix ? state?.meta?.prefixesLocked : state?.meta?.suffixesLocked
  if (boolFlag) return Infinity
  const countVal = isPrefix ? state?.meta?.lockedPrefixCount : state?.meta?.lockedSuffixCount
  if (countVal === Infinity) return Infinity
  if (countVal === 1 || countVal === 2) return countVal
  let best = 0
  for (const affix of [...(state?.prefixes ?? []), ...(state?.suffixes ?? [])]) {
    if (affix?.source !== 'crafted') continue
    const spec = META_CRAFT_SPECS[affix.modifierId]
      ?? META_CRAFT_SPECS[affix.optionId]
      ?? META_CRAFT_SPECS[affix.tierId]
      ?? META_CRAFT_SPECS[affix.groupId]
    if (!spec) continue
    const sideCount = isPrefix ? (spec.lockedPrefixCount || 0) : (spec.lockedSuffixCount || 0)
    if (sideCount > best) best = sideCount
  }
  return best
}

export function rebuildMetaState(state) {
  let lockedPrefixCount = 0
  let lockedSuffixCount = 0
  let cannotRollAttack = false
  let cannotRollCaster = false
  let multimod = false
  for (const affix of [...(state.prefixes ?? []), ...(state.suffixes ?? [])]) {
    if (affix.source !== 'crafted') continue
    const spec = META_CRAFT_SPECS[affix.modifierId]
      ?? META_CRAFT_SPECS[affix.optionId]
      ?? META_CRAFT_SPECS[affix.tierId]
      ?? META_CRAFT_SPECS[affix.groupId]
    if (!spec) continue
    if (spec.lockedPrefixCount) lockedPrefixCount = Math.max(lockedPrefixCount, spec.lockedPrefixCount)
    if (spec.lockedSuffixCount) lockedSuffixCount = Math.max(lockedSuffixCount, spec.lockedSuffixCount)
    if (spec.flag === 'cannotRollAttack') cannotRollAttack = true
    if (spec.flag === 'cannotRollCaster') cannotRollCaster = true
    if (spec.flag === 'multimod') multimod = true
  }
  state.meta = {
    prefixesLocked: lockedPrefixCount === Infinity,
    suffixesLocked: lockedSuffixCount === Infinity,
    lockedPrefixCount,
    lockedSuffixCount,
    cannotRollAttack,
    cannotRollCaster,
    multimod
  }
  return state
}

export function createInitialCraftState(requestInput, dataset) {
  const request = normalizeCraftRequest(requestInput)
  const state = normalizeCraftState({ rarity: 'normal', influences: request.variant.influences, implicits: request.variant.implicits })
  if (request.variant.kind === 'fractured') {
    const located = findTier(dataset, request.variant.fracturedTierId)
    if (!located) throw new Error('破裂词缀阶级不存在')
    const affix = {
      goalId: located.modifier.goalId,
      modifierId: located.modifier.id,
      tierId: located.tier.id,
      groupId: located.modifier.groupId,
      source: 'natural',
      fractured: true
    }
    state[located.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(affix)
    state.rarity = 'rare'
  }
  return state
}

export function cloneCraftState(state) {
  return normalizeCraftState(structuredClone(state))
}

export function findTier(dataset, tierId) {
  return findTierById(dataset, tierId)
}

export function targetSatisfied(target, state, dataset) {
  const modifier = findModifierByGoalId(dataset, target.goalId)
  if (!modifier) return false
  const locatedRequired = findTierById(dataset, target.minTierId)
  const requiredTier = locatedRequired?.modifier === modifier
    ? locatedRequired.tier
    : modifier.tiers.find((entry) => entry.id === target.minTierId)
  if (!requiredTier) return false
  const entries = modifier.affixType === 'prefix' ? state.prefixes : state.suffixes
  const { tiersById } = getDatasetIndex(dataset)
  return entries.some((affix) => {
    if ((affix.goalId ?? affix.modifierId) !== modifier.goalId) return false
    const locatedTier = tiersById.get(affix.tierId)
    const tier = (locatedTier?.modifier === modifier ? locatedTier.tier : null)
      ?? modifier.tiers.find((entry) => entry.id === affix.tierId)
      ?? modifier.craftedOptions?.find((entry) => entry.id === affix.tierId || entry.optionId === affix.optionId)
    return tier && valuesMeetThreshold(tier.values, requiredTier.values)
  })
}

export function isNegativeBenefitRange(range) {
  return Number(range?.min) < 0 && Number(range?.max) <= 0
}

export function valuesMeetThreshold(actual = [], required = []) {
  if (actual.length !== required.length) return false
  return required.every((range, index) => {
    const aMin = Number(actual[index]?.min)
    const aMax = Number(actual[index]?.max)
    const rMin = Number(range?.min)
    const rMax = Number(range?.max)
    if (!Number.isFinite(aMin) || !Number.isFinite(rMin)) return false
    if (isNegativeBenefitRange(range)) {
      // Negative beneficial stats (e.g. -7..-6 mana cost vs -5 vs -4): more negative = stronger!
      return aMin < 0 && aMax <= 0 && aMin <= rMin && (!Number.isFinite(aMax) || !Number.isFinite(rMax) || aMax <= rMax)
    }
    return aMin >= rMin
  })
}

export function qualifyingCraftedOptions(modifier, requiredTier, base = null, _itemLevel = 100) {
  return (modifier.craftedOptions ?? []).filter((option) => {
    // PoE 1 规则：工艺台附魔不受物品等级 itemLevel 限制（仅提升装备的角色需求等级）。
    if (!valuesMeetThreshold(option.values, requiredTier.values)) return false
    if (!base || !option.itemClasses?.length) return true
    return craftedOptionMatchesBase(option, base)
  })
}

export function allTargetsSatisfied(request, state, dataset) {
  return request.targets.every((target) => targetSatisfied(target, state, dataset))
}

export function createTargetMatcher(request, dataset) {
  const { modifiersByGoalId } = getDatasetIndex(dataset)
  const targets = request.targets.map((target) => {
    const modifier = modifiersByGoalId.get(target.goalId)
    const requiredTier = modifier?.tiers.find((tier) => tier.id === target.minTierId)
    const tiersById = new Map()
    ;(modifier?.tiers ?? []).forEach((tier) => tiersById.set(tier.id, tier))
    return { modifier, requiredTier, tiersById, craftedOptions: modifier?.craftedOptions ?? [] }
  })
  return (state) => targets.every(({ modifier, requiredTier, tiersById, craftedOptions }) => {
    if (!modifier || !requiredTier) return false
    const entries = modifier.affixType === 'prefix' ? state.prefixes : state.suffixes
    return entries.some((affix) => {
      if ((affix.goalId ?? affix.modifierId) !== modifier.goalId) return false
      const tier = tiersById.get(affix.tierId) ?? craftedOptions.find((entry) => entry.id === affix.tierId || entry.optionId === affix.optionId)
      return tier && valuesMeetThreshold(tier.values, requiredTier.values)
    })
  })
}

export function validateCraftRequest(requestInput, dataset) {
  let request
  try { request = normalizeCraftRequest(requestInput) } catch (error) { return { valid: false, request: null, errors: [{ code: 'schema', message: error.message }] } }
  const errors = []
  const base = findBaseById(dataset, request.baseId)
  if (!base) return { valid: false, request, errors: [{ code: 'base_missing', message: '所选底材不存在' }] }
  if (request.itemLevel < base.requiredLevel) errors.push({ code: 'item_level_below_base', message: `物品等级不能低于底材需求等级 ${base.requiredLevel}` })
  errors.push(...validateBaseVariant(base, request.variant).errors)
  const initialState = (() => { try { return createInitialCraftState(request, dataset) } catch (error) { errors.push({ code: 'initial_state', message: error.message }); return normalizeCraftState() } })()
  const groups = new Map()
  const counts = { prefix: initialState.prefixes.length, suffix: initialState.suffixes.length }

  request.targets.forEach((target, index) => {
    const modifier = findModifierByGoalId(dataset, target.goalId)
    if (!modifier) {
      errors.push({ code: 'modifier_missing', targetIndex: index, message: `目标词缀 ${target.goalId} 不存在` })
      return
    }
    const requiredTier = modifier.tiers.find((tier) => tier.id === target.minTierId)
    const tiers = requiredTier ? legalModifierTiers(modifier, request.itemLevel).filter((tier) => valuesMeetThreshold(tier.values, requiredTier.values)) : []
    if (!requiredTier || (!tiers.length && !qualifyingCraftedOptions(modifier, requiredTier, base, request.itemLevel).length)) errors.push({ code: 'tier_unavailable', targetIndex: index, message: `${modifier.name} 在物品等级 ${request.itemLevel} 无法达到所选等级` })
    const naturalAllowed = modifier.source !== 'crafted' && modifierCanSpawn(modifier, base, request.itemLevel, request.variant)
    const craftedAllowed = requiredTier && qualifyingCraftedOptions(modifier, requiredTier, base, request.itemLevel).length > 0
    if (!naturalAllowed && !craftedAllowed) errors.push({ code: 'goal_unavailable', targetIndex: index, message: `${modifier.name} 无法在当前底材上获得` })
    if (groups.has(modifier.groupId) && groups.get(modifier.groupId) !== modifier.goalId) {
      errors.push({ code: 'mod_group_conflict', targetIndex: index, message: `${modifier.name} 与另一目标属于互斥词缀组 ${modifier.groupId}` })
    }
    groups.set(modifier.groupId, modifier.goalId)
    const alreadyPresent = [...initialState.prefixes, ...initialState.suffixes].some((affix) => (affix.goalId ?? affix.modifierId) === modifier.goalId)
    if (!alreadyPresent) counts[modifier.affixType] += 1
  })

  if (counts.prefix > base.maxAffixes.prefix) errors.push({ code: 'prefix_capacity', message: `目标需要 ${counts.prefix} 条前缀，但底材最多 ${base.maxAffixes.prefix} 条` })
  if (counts.suffix > base.maxAffixes.suffix) errors.push({ code: 'suffix_capacity', message: `目标需要 ${counts.suffix} 条后缀，但底材最多 ${base.maxAffixes.suffix} 条` })
  return { valid: errors.length === 0, request, base, initialState, errors }
}

function candidateModifiersForBase(dataset, base) {
  if (base?.modifierProfileId) {
    const scoped = getModifiersByProfileId(dataset, base.modifierProfileId)
    const defaults = base.modifierProfileId === 'default' ? [] : getModifiersByProfileId(dataset, 'default')
    if (scoped.length || defaults.length) return defaults.length ? [...scoped, ...defaults] : scoped
  }
  return dataset.modifiers
}

export function eligibleModifierTiers(dataset, base, itemLevel, variant, state, { source = 'natural', sources = null, tag = null, affixType = null, poolTransform = null } = {}) {
  const allowedSources = new Set(sources ?? [source])
  const occupiedGroups = new Set([...state.prefixes, ...state.suffixes].map((affix) => affix.groupId))
  const pools = []
  candidateModifiersForBase(dataset, base).forEach((modifier) => {
    if (!allowedSources.has(modifier.source) || occupiedGroups.has(modifier.groupId)) return
    if (affixType && modifier.affixType !== affixType) return
    if (tag && !modifier.tiers.some((tier) => tier.displayTags.some((entry) => entry.id === tag))) return
    if (!modifierCanSpawn(modifier, base, itemLevel, variant)) return
    legalModifierTiers(modifier, itemLevel).forEach((tier) => {
      if ((tier.weight > 0 || modifier.source === 'crafted') && (!tag || tier.displayTags.some((entry) => entry.id === tag))) pools.push({ modifier, tier, weight: Math.max(1, tier.weight) })
    })
  })
  return poolTransform ? poolTransform(pools) : pools
}

export function createEligibleModifierTierResolver(dataset, base, itemLevel, variant) {
  const basePool = []
  candidateModifiersForBase(dataset, base).forEach((modifier) => {
    if (!modifierCanSpawn(modifier, base, itemLevel, variant)) return
    legalModifierTiers(modifier, itemLevel).forEach((tier) => {
      if (tier.weight > 0 || modifier.source === 'crafted') {
        basePool.push({ modifier, tier, weight: Math.max(1, tier.weight) })
      }
    })
  })
  const staticPools = new Map()
  return (state, { source = 'natural', sources = null, tag = null, affixType = null, poolTransform = null } = {}) => {
    const allowedSources = sources ?? [source]
    const key = JSON.stringify([allowedSources, tag, affixType])
    let staticPool = staticPools.get(key)
    if (!staticPool) {
      staticPool = basePool.filter(({ modifier, tier }) => {
        if (!allowedSources.includes(modifier.source)) return false
        if (affixType && modifier.affixType !== affixType) return false
        return !tag || tier.displayTags.some((entry) => entry.id === tag)
      })
      staticPools.set(key, staticPool)
    }
    const occupiedGroups = new Set([...state.prefixes, ...state.suffixes].map((affix) => affix.groupId))
    const available = occupiedGroups.size ? staticPool.filter(({ modifier }) => !occupiedGroups.has(modifier.groupId)) : staticPool
    return poolTransform ? poolTransform(available) : available
  }
}

function pickSubsetWithoutReplacement(items, count, rng = Math.random) {
  const pool = [...items]
  const chosen = []
  const take = Math.min(count, pool.length)
  for (let i = 0; i < take; i += 1) {
    const idx = Math.min(pool.length - 1, Math.floor(rng() * pool.length))
    chosen.push(pool[idx])
    pool.splice(idx, 1)
  }
  return chosen
}

export function resolveProtectedAffixSet(state, rng = Math.random) {
  const protectedSet = new Set()
  for (const [affixType, key] of [['prefix', 'prefixes'], ['suffix', 'suffixes']]) {
    const list = state?.[key] ?? []
    const lockedCount = effectiveLockedCount(state, affixType)
    // PoE 1 3.30.0: Partial locks (1/2 Prefixes/Suffixes Cannot Be Changed) draw uniformly
    // without replacement from ALL existing affixes on that side (INCLUDING fractured affixes!).
    // If a lock slot lands on a fractured affix, that protection slot is wasted.
    if (lockedCount > 0 && list.length > 0) {
      if (list.length <= lockedCount) {
        for (const entry of list) protectedSet.add(entry)
      } else {
        for (const entry of pickSubsetWithoutReplacement(list, lockedCount, rng)) {
          protectedSet.add(entry)
        }
      }
    }
    // Fractured affixes are always immune to modification/removal regardless of lock outcome.
    for (const entry of list) {
      if (entry.fractured) protectedSet.add(entry)
    }
  }
  return protectedSet
}

export function mutableAffixes(state, { respectMeta = true, rng = null, protectedSet = null } = {}) {
  if (!respectMeta) {
    return [
      ...state.prefixes.filter((entry) => !entry.fractured).map((entry) => ({ type: 'prefix', entry })),
      ...state.suffixes.filter((entry) => !entry.fractured).map((entry) => ({ type: 'suffix', entry }))
    ]
  }
  if (protectedSet || typeof rng === 'function') {
    const keep = protectedSet ?? resolveProtectedAffixSet(state, rng)
    return [
      ...state.prefixes.filter((entry) => !keep.has(entry)).map((entry) => ({ type: 'prefix', entry })),
      ...state.suffixes.filter((entry) => !keep.has(entry)).map((entry) => ({ type: 'suffix', entry }))
    ]
  }
  const prefixNonFrac = state.prefixes.filter((entry) => !entry.fractured)
  const suffixNonFrac = state.suffixes.filter((entry) => !entry.fractured)
  const prefixLocked = effectiveLockedCount(state, 'prefix')
  const suffixLocked = effectiveLockedCount(state, 'suffix')
  return [
    ...(state.prefixes.length <= prefixLocked ? [] : prefixNonFrac.map((entry) => ({ type: 'prefix', entry }))),
    ...(state.suffixes.length <= suffixLocked ? [] : suffixNonFrac.map((entry) => ({ type: 'suffix', entry })))
  ]
}

export function removeAffix(state, selected) {
  const key = selected.type === 'prefix' ? 'prefixes' : 'suffixes'
  const index = state[key].indexOf(selected.entry)
  if (index >= 0) state[key].splice(index, 1)
}

export function clearMutableAffixes(state, rng = Math.random, protectedSet = null) {
  const keep = protectedSet ?? resolveProtectedAffixSet(state, rng)
  state.prefixes = state.prefixes.filter((entry) => keep.has(entry))
  state.suffixes = state.suffixes.filter((entry) => keep.has(entry))
  return rebuildMetaState(state)
}
