import {
  BENCH_META_CRAFTS,
  bucketModifierFamilies,
  craftedAffixes,
  foulbornTierFilter,
  metaCraftCostForBase,
  pickWeighted,
  rebuildMetaState,
  rollAffixCount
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
import { ELDRITCH_CURRENCY_DEFINITIONS, ELDRITCH_ITEM_CLASSES, conflictUpgradeChance } from '../eldritchRules.js'
import { DOMINANCE_ITEM_CLASSES, resolveDominanceUpgradeTarget } from '../influenceRules.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { blockedByRollMeta, createSameTypePoolTransform, existingHarvestTags } from '../harvestRules.js'
import { isSyndicateMemberVeiledEntry } from '../veiledRules.js'
import {
  RECOMBINATOR_RESOURCE_IDS,
  RECOMBINATOR_RESOURCE_NAMES,
  buildAffixKey,
  classifyExclusiveModifier,
  executePredictableRecombine,
  executeUnpredictableRecombine,
  isExclusiveAffix
} from '../recombinatorEngine.js'
import {
  affixSatisfiesTargetSpec,
  canonicalResourceId,
  createFastRng,
  entrySatisfiesTargetSpec,
  listCandidateBlockingBenchCrafts,
  priceCostList,
  resolve330MetaCraftCost,
  resolveUnitChaos,
  sumCosts
} from './stageEvaluators.js'
import { baseSupportsBenchCrafts, baseSupportsEldritch } from './exactRollMath.js'
import { resolveRecombinatorBaseUnitChaos } from './recombinatorPlanner.js'
import {
  evaluateGoalSpec,
  hasActiveOptionalPools,
  isSpecAvailableOnVariant,
  projectGoalSpecForVariant
} from './goalSpec.js'

export { evaluateGoalSpec }

export class IllegalCraftActionError extends Error {
  constructor(message) {
    super(message)
    this.name = 'IllegalCraftActionError'
  }
}

export class SimulationTruncatedError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SimulationTruncatedError'
  }
}

function resolveAdaptiveMaxIter(explicitMaxIter, expectedAttempts, floor = 200000, ceiling = 5000000) {
  if (Number.isFinite(explicitMaxIter) && explicitMaxIter > 0) return explicitMaxIter
  const exp = Number(expectedAttempts) || 0
  return Math.max(floor, Math.min(ceiling, Math.ceil(exp * 15)))
}

function makeLightSimAffix(modifier, tier, extra = {}) {
  return {
    _modifier: modifier,
    _tier: tier,
    goalId: modifier.goalId,
    modifierId: modifier.id,
    optionId: extra.optionId ?? null,
    tierId: tier.id,
    groupId: modifier.groupId,
    affixType: modifier.affixType,
    source: extra.source ?? modifier.influences?.[0] ?? modifier.source ?? 'natural',
    fractured: Boolean(extra.fractured),
    veiled: Boolean(extra.veiled),
    metaCraft: Boolean(extra.metaCraft),
    tags: modifier.tags ?? [],
    valueRanges: tier.values ?? []
  }
}

function makeMetaSimAffix(metaId) {
  const def = BENCH_META_CRAFTS.find((d) => d.id === metaId)
  if (!def) throw new IllegalCraftActionError(`未知元工艺: ${metaId}`)
  return {
    goalId: `bench-meta:${def.id}`,
    modifierId: `bench-meta:${def.id}`,
    optionId: `bench:${def.id}`,
    tierId: `bench:${def.id}`,
    groupId: def.groupId,
    affixType: def.affixType,
    source: 'crafted',
    fractured: false,
    veiled: false,
    metaCraft: true,
    tags: [],
    valueRanges: []
  }
}

function resolveSimEldritchDominance(state) {
  const ex = Number(state?.eldritchTiers?.exarch) || 0
  const ea = Number(state?.eldritchTiers?.eater) || 0
  if (ex > ea) return 'prefix'
  if (ea > ex) return 'suffix'
  return null
}

function createInitialSimState(dataset, variant) {
  const state = {
    rarity: 'normal',
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    eldritchTiers: { exarch: 0, eater: 0 },
    eldritchDominance: null, // null | 'prefix' | 'suffix' (derived from eldritchTiers)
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
    const loc = findTierById(dataset, variant.fracturedTierId)
    if (!loc) throw new IllegalCraftActionError(`破裂词缀不存在: ${variant.fracturedTierId}`)
    const af = makeLightSimAffix(loc.modifier, loc.tier, { fractured: true, source: 'natural' })
    state[loc.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(af)
    state.rarity = 'rare'
  }
  return state
}

function cloneSimState(st) {
  return {
    rarity: st.rarity,
    prefixes: st.prefixes.slice(),
    suffixes: st.suffixes.slice(),
    influences: st.influences.slice(),
    eldritchTiers: { exarch: Number(st.eldritchTiers?.exarch) || 0, eater: Number(st.eldritchTiers?.eater) || 0 },
    eldritchDominance: resolveSimEldritchDominance(st),
    meta: { ...st.meta }
  }
}

function compileWeightedEntries(entries) {
  const out = []
  const prefixEntries = []
  const suffixEntries = []
  let totalW = 0
  let prefixTotalW = 0
  let suffixTotalW = 0
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    const tags = e.modifier.tags || []
    const item = {
      modifier: e.modifier,
      tier: e.tier,
      affixType: e.modifier.affixType,
      groupId: e.modifier.groupId,
      tags,
      hasAttackTag: tags.includes('attack') || tags.includes('攻击'),
      hasCasterTag: tags.includes('caster') || tags.includes('法术') || tags.includes('施法'),
      weight: w
    }
    totalW += w
    out.push(item)
    if (item.affixType === 'prefix') {
      prefixTotalW += w
      prefixEntries.push(item)
    } else {
      suffixTotalW += w
      suffixEntries.push(item)
    }
  }
  const buildCum = (arr) => {
    const cum = new Float64Array(arr.length)
    let acc = 0
    for (let i = 0; i < arr.length; i += 1) {
      acc += arr[i].weight
      cum[i] = acc
    }
    return cum
  }
  return {
    entries: out,
    totalW,
    allCumW: buildCum(out),
    prefixEntries,
    prefixTotalW,
    prefixCumW: buildCum(prefixEntries),
    suffixEntries,
    suffixTotalW,
    suffixCumW: buildCum(suffixEntries)
  }
}

function binarySearchCumW(cumW, target) {
  let lo = 0
  let hi = cumW.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cumW[mid] < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

function sampleGeometricFailures(p, rng) {
  if (!(p > 0)) return Infinity
  if (p >= 1) return 0
  const u = Math.max(1e-15, 1 - rng())
  return Math.floor(Math.log(u) / Math.log(1 - p))
}

function sampleBinomialCount(n, p, rng) {
  const trials = Math.max(0, Math.trunc(n))
  if (trials === 0 || !(p > 0)) return 0
  if (p >= 1) return trials
  if (trials <= 64) {
    let cnt = 0
    for (let i = 0; i < trials; i += 1) {
      if (rng() < p) cnt += 1
    }
    return cnt
  }
  const u1 = Math.max(1e-12, rng())
  const u2 = rng()
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  const mean = trials * p
  const sd = Math.sqrt(mean * (1 - p))
  return Math.max(0, Math.min(trials, Math.round(mean + sd * z)))
}

function getCachedSpecHitBucket(runner, sideEntries, spec, cacheTag) {
  const key = `${cacheTag}:${spec.goalId}:${spec.minTierId}:${spec.affixType}`
  let bucket = runner._specHitCache.get(key)
  if (bucket) return bucket
  const hitEntries = []
  let hitW = 0
  for (let i = 0; i < sideEntries.length; i += 1) {
    const e = sideEntries[i]
    if (entrySatisfiesTargetSpec(e.modifier, e.tier, spec)) {
      hitEntries.push(e)
      hitW += e.weight
    }
  }
  const hitCumW = new Float64Array(hitEntries.length)
  let acc = 0
  for (let i = 0; i < hitEntries.length; i += 1) {
    acc += hitEntries[i].weight
    hitCumW[i] = acc
  }
  bucket = { hitEntries, hitW, hitCumW }
  runner._specHitCache.set(key, bucket)
  return bucket
}

function pickFromHitBucket(bucket, rng) {
  if (!bucket || !(bucket.hitW > 0) || !bucket.hitEntries.length) return null
  return bucket.hitEntries[binarySearchCumW(bucket.hitCumW, rng() * bucket.hitW)]
}

function pickSingleModMagicFast(runner, state, spec, { useAug = true, useFoulbornAug = false } = {}) {
  if (runner.variant?.kind === 'fractured') return false
  const pool = runner.mainPool()
  const augPool = useFoulbornAug ? runner.mainPool(runner.sources, runner.itemLevel, true) : pool
  const isP = spec.affixType === 'prefix'
  const sideEntries = isP ? pool.prefixEntries : pool.suffixEntries
  const oppEntries = isP ? pool.suffixEntries : pool.prefixEntries
  const oppCumW = isP ? pool.suffixCumW : pool.prefixCumW
  const oppTotalW = isP ? pool.suffixTotalW : pool.prefixTotalW
  const sideTotalW = isP ? pool.prefixTotalW : pool.suffixTotalW
  const allW = pool.totalW
  if (!(sideTotalW > 0) || !(allW > 0)) return false

  const mainBucket = getCachedSpecHitBucket(runner, sideEntries, spec, 'main')
  const hitW = mainBucket.hitW
  if (!(hitW > 0)) return false

  const augSideEntries = isP ? augPool.prefixEntries : augPool.suffixEntries
  const augSideTotalW = isP ? augPool.prefixTotalW : augPool.suffixTotalW
  const augBucket = useAug
    ? (augPool === pool ? mainBucket : getCachedSpecHitBucket(runner, augSideEntries, spec, 'foulAug'))
    : null
  const augHitW = augBucket ? augBucket.hitW : 0

  const pT = sideTotalW / allW
  const pO = oppTotalW / allW
  const qAlt = hitW / sideTotalW
  const qAug = (useAug && augSideTotalW > 0) ? (augHitW / augSideTotalW) : 0

  const pHit1Mod = 0.5 * pT * qAlt
  const pHit2NoAug = 0.5 * qAlt
  const pHit2Aug = useAug ? (0.5 * pO * qAug) : 0
  const pHit = pHit1Mod + pHit2NoAug + pHit2Aug
  if (!(pHit > 0)) return false

  const pMiss = 1 - pHit
  const pMissAug = useAug ? (0.5 * pO * (1 - qAug)) : 0
  const pAugGivenMiss = pMiss > 1e-12 ? Math.min(1, Math.max(0, pMissAug / pMiss)) : 0

  // Ensure starting from normal (Scour if rare; if already magic, start directly with Alt loop)
  if (state.rarity === 'rare') {
    runner.applyScouring(state)
  }
  let altsUsed = 0
  let augsUsed = 0
  const augResId = useFoulbornAug ? 'currency:foulborn-augmentation' : 'currency:augmentation'
  const augResName = useFoulbornAug ? '秽生增幅石' : '增幅石'

  if (state.rarity === 'normal') {
    runner.actionsTaken += 1
    runner.charge('currency:transmutation', '蜕变石', 1)
    if (runner.rng() >= pHit) {
      // Initial Transmute missed
      if (pAugGivenMiss > 0 && runner.rng() < pAugGivenMiss) {
        augsUsed += 1
      }
      const failAlts = sampleGeometricFailures(pHit, runner.rng)
      altsUsed = failAlts + 1
      if (pAugGivenMiss > 0 && failAlts > 0) {
        augsUsed += sampleBinomialCount(failAlts, pAugGivenMiss, runner.rng)
      }
    }
  } else {
    // Already magic without target
    if (useAug && (state.prefixes.length + state.suffixes.length) === 1) {
      const hasOppOnly = isP ? (state.prefixes.length === 0 && state.suffixes.length === 1) : (state.suffixes.length === 0 && state.prefixes.length === 1)
      if (hasOppOnly) {
        runner.applyAugmentation(state, useFoulbornAug)
        if (stateMatchesSpec(state, spec, runner.dataset).matched) return true
      }
    }
    const failAlts = sampleGeometricFailures(pHit, runner.rng)
    altsUsed = failAlts + 1
    if (pAugGivenMiss > 0 && failAlts > 0) {
      augsUsed += sampleBinomialCount(failAlts, pAugGivenMiss, runner.rng)
    }
  }

  // Determine exact winning outcome mode (1-mod, 2-mod via Alt/Transmute, or 2-mod via Aug)
  const uMode = runner.rng() * pHit
  let wonViaAug = false
  let hasOppMod = false
  if (uMode < pHit1Mod) {
    hasOppMod = false
  } else if (uMode < pHit1Mod + pHit2NoAug) {
    hasOppMod = true
  } else {
    wonViaAug = true
    hasOppMod = true
    augsUsed += 1
  }

  if (altsUsed > 0) {
    runner.actionsTaken += altsUsed
    runner.charge('currency:alteration', '改造石', altsUsed)
  }
  if (augsUsed > 0) {
    runner.actionsTaken += augsUsed
    runner.charge(augResId, augResName, augsUsed)
  }

  // Materialize actual winning affix (with exact tier weights) + optional opposite-side affix
  const winEntry = pickFromHitBucket(wonViaAug ? augBucket : mainBucket, runner.rng)
  if (!winEntry) return false
  const winAffix = makeLightSimAffix(winEntry.modifier, winEntry.tier)
  state.rarity = 'magic'
  state.prefixes = isP ? [winAffix] : []
  state.suffixes = isP ? [] : [winAffix]
  if (hasOppMod && oppTotalW > 0 && oppEntries.length > 0) {
    const oppEntry = oppEntries[binarySearchCumW(oppCumW, runner.rng() * oppTotalW)]
    if (oppEntry && oppEntry.groupId !== winAffix.groupId) {
      const oppAffix = makeLightSimAffix(oppEntry.modifier, oppEntry.tier)
      state[isP ? 'suffixes' : 'prefixes'].push(oppAffix)
    }
  }
  rebuildMetaState(state)
  return true
}

/**
 * Low-level PoE 1 3.30.0 Ground-Truth Action Executor.
 * Every single action strictly enforces real PoE 1 game rules and tracks real resource consumption.
 */
class GroundTruthCraftRunner {
  constructor({ dataset, base, itemLevel, variant, priceMap, rng, baseCostOverrides = null }) {
    this.dataset = dataset
    this.base = base
    this.itemLevel = itemLevel
    this.variant = variant
    this.priceMap = priceMap
    this.rng = rng
    this.baseCostOverrides = baseCostOverrides
    this.maxP = base.maxAffixes.prefix
    this.maxS = base.maxAffixes.suffix
    this.maxTotal = this.maxP + this.maxS
    this.sources = ['natural', ...(variant?.influences ?? [])]
    this.supportsBench = baseSupportsBenchCrafts(base)
    this.supportsEldritch = baseSupportsEldritch(base, variant)

    this.resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
    this.poolCache = new Map()
    this.totalChaos = 0
    this.totalGold = 0
    this.totalDust = 0
    this.actionsTaken = 0
    this.resourceTotals = new Map()
    this._unitChaosCache = new Map()
    this._mainPoolDefault = null
    this._specHitCache = new Map()
  }

  chargeRecombinatorFee(fee, { dustPer10kChaos = 0, goldPer10kChaos = 0 } = {}) {
    if (!fee) return
    const gold = Math.max(0, Number(fee.gold) || 0)
    const dust = Math.max(0, Number(fee.dust) || 0)
    this.totalGold += gold
    this.totalDust += dust
    if (gold > 0) {
      this.resourceTotals.set(RECOMBINATOR_RESOURCE_IDS.gold, (this.resourceTotals.get(RECOMBINATOR_RESOURCE_IDS.gold) || 0) + gold)
      if (goldPer10kChaos > 0) {
        this.totalChaos += (gold / 10000) * goldPer10kChaos
      }
    }
    if (dust > 0) {
      this.resourceTotals.set(RECOMBINATOR_RESOURCE_IDS.dust, (this.resourceTotals.get(RECOMBINATOR_RESOURCE_IDS.dust) || 0) + dust)
      if (dustPer10kChaos > 0) {
        this.totalChaos += (dust / 10000) * dustPer10kChaos
      }
    }
  }

  getCompiledPool(key, factory) {
    let cached = this.poolCache.get(key)
    if (!cached) {
      cached = compileWeightedEntries(factory())
      this.poolCache.set(key, cached)
    }
    return cached
  }

  charge(resourceId, resourceName, amount = 1) {
    if (!(amount > 0)) return
    let cached = this._unitChaosCache.get(resourceId)
    if (!cached) {
      const id = canonicalResourceId(resourceId, resourceName)
      const unit = resolveUnitChaos(id, resourceName, this.priceMap)
      if (!unit.valid) {
        throw new IllegalCraftActionError(`缺少通货价格: ${resourceName || id}`)
      }
      cached = { id, unitChaos: unit.unitChaos }
      this._unitChaosCache.set(resourceId, cached)
    }
    this.totalChaos += cached.unitChaos * amount
    this.resourceTotals.set(cached.id, (this.resourceTotals.get(cached.id) || 0) + amount)
  }

  chargeCostList(costs) {
    for (const c of costs || []) {
      this.charge(c.resourceId, c.resourceName, Number(c.amount) || 1)
    }
  }

  pickFromCompiled(compiled, state, { forcedType = null, respectRollMeta = true } = {}) {
    const limitP = state.rarity === 'magic' ? 1 : this.maxP
    const limitS = state.rarity === 'magic' ? 1 : this.maxS
    const canP = (!forcedType || forcedType === 'prefix') && state.prefixes.length < limitP
    const canS = (!forcedType || forcedType === 'suffix') && state.suffixes.length < limitS
    if (!canP && !canS) return null

    const noAtk = respectRollMeta && Boolean(state.meta.cannotRollAttack)
    const noCast = respectRollMeta && Boolean(state.meta.cannotRollCaster)
    const pLen = state.prefixes.length
    const sLen = state.suffixes.length

    const arr = (canP && canS)
      ? compiled.entries
      : canP
        ? compiled.prefixEntries
        : compiled.suffixEntries
    const cumW = (canP && canS)
      ? compiled.allCumW
      : canP
        ? compiled.prefixCumW
        : compiled.suffixCumW
    const bucketW = (canP && canS)
      ? compiled.totalW
      : canP
        ? compiled.prefixTotalW
        : compiled.suffixTotalW

    if (!(bucketW > 0) || !arr.length) return null

    if (pLen === 0 && sLen === 0 && !noAtk && !noCast) {
      return arr[binarySearchCumW(cumW, this.rng() * bucketW)]
    }

    const occupied = new Set()
    for (let i = 0; i < pLen; i += 1) occupied.add(state.prefixes[i].groupId)
    for (let i = 0; i < sLen; i += 1) occupied.add(state.suffixes[i].groupId)

    let totalW = 0
    for (let i = 0; i < arr.length; i += 1) {
      const e = arr[i]
      if (occupied.has(e.groupId)) continue
      if (noAtk && e.hasAttackTag) continue
      if (noCast && e.hasCasterTag) continue
      totalW += e.weight
    }
    if (!(totalW > 0)) return null

    let r = this.rng() * totalW
    for (let i = 0; i < arr.length; i += 1) {
      const e = arr[i]
      if (occupied.has(e.groupId)) continue
      if (noAtk && e.hasAttackTag) continue
      if (noCast && e.hasCasterTag) continue
      r -= e.weight
      if (r <= 0) return e
    }
    return null
  }

  addOneFromCompiled(compiled, state, opts = {}) {
    const picked = this.pickFromCompiled(compiled, state, opts)
    if (!picked) return null
    const af = makeLightSimAffix(picked.modifier, picked.tier)
    state[picked.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(af)
    return af
  }

  mainPool(sources = this.sources, poolIlvl = this.itemLevel, foulborn = false) {
    if (sources === this.sources && poolIlvl === this.itemLevel && !foulborn) {
      if (!this._mainPoolDefault) {
        this._mainPoolDefault = this.getCompiledPool(`main:${sources.join(',')}:${poolIlvl}:0`, () =>
          this.resolver({ prefixes: [], suffixes: [] }, { sources })
        )
      }
      return this._mainPoolDefault
    }
    const key = `main:${sources.join(',')}:${poolIlvl}:${foulborn ? 1 : 0}`
    return this.getCompiledPool(key, () => {
      const raw = poolIlvl === this.itemLevel
        ? this.resolver({ prefixes: [], suffixes: [] }, { sources })
        : eligibleModifierTiers(this.dataset, this.base, poolIlvl, this.variant, { prefixes: [], suffixes: [] }, { sources })
      return foulborn ? foulbornTierFilter(raw) : raw
    })
  }

  tagPool(tag, sources = this.sources) {
    const key = `tag:${tag}:${sources.join(',')}`
    return this.getCompiledPool(key, () =>
      this.resolver({ prefixes: [], suffixes: [] }, { sources, tag })
    )
  }

  fossilPool(fossils) {
    const hasFaceted = fossils.some((f) => f.special === 'faceted')
    const src = hasFaceted ? ['natural', 'delve', ...(this.variant?.influences ?? [])] : this.sources
    const key = `fossil:${fossils.map((f) => f.id).sort().join('+')}`
    return this.getCompiledPool(key, () => {
      const transform = createFossilPoolTransform(fossils)
      return this.resolver({ prefixes: [], suffixes: [] }, { sources: src, poolTransform: transform })
    })
  }

  applyTransmute(state) {
    if (state.rarity !== 'normal') throw new IllegalCraftActionError('蜕变石仅能用于普通物品')
    this.actionsTaken += 1
    this.charge('currency:transmutation', '蜕变石', 1)
    state.rarity = 'magic'
    const target = rollAffixCount('magic', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyAlteration(state) {
    if (state.rarity !== 'magic') throw new IllegalCraftActionError('改造石仅能用于魔法物品')
    this.actionsTaken += 1
    this.charge('currency:alteration', '改造石', 1)
    clearMutableAffixes(state, this.rng)
    state.rarity = 'magic'
    const target = rollAffixCount('magic', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyAugmentation(state, foulborn = false) {
    if (state.rarity !== 'magic' || state.prefixes.length + state.suffixes.length >= 2) {
      throw new IllegalCraftActionError('增幅石仅能用于少于 2 词的魔法物品')
    }
    this.actionsTaken += 1
    this.charge(
      foulborn ? 'currency:foulborn-augmentation' : 'currency:augmentation',
      foulborn ? '秽生增幅石' : '增幅石',
      1
    )
    const pool = this.mainPool(this.sources, this.itemLevel, foulborn)
    this.addOneFromCompiled(pool, state)
    rebuildMetaState(state)
    return state
  }

  applyRegal(state, foulborn = false) {
    if (state.rarity !== 'magic') throw new IllegalCraftActionError('富豪石仅能用于魔法物品')
    this.actionsTaken += 1
    this.charge(
      foulborn ? 'currency:foulborn-regal' : 'currency:regal',
      foulborn ? '秽生富豪石' : '富豪石',
      1
    )
    state.rarity = 'rare'
    const pool = this.mainPool(this.sources, this.itemLevel, foulborn)
    this.addOneFromCompiled(pool, state)
    rebuildMetaState(state)
    return state
  }

  applyAlchemy(state) {
    if (state.rarity !== 'normal') throw new IllegalCraftActionError('点金石仅能用于普通物品')
    this.actionsTaken += 1
    this.charge('currency:alchemy', '点金石', 1)
    state.rarity = 'rare'
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyScouring(state) {
    if (state.rarity === 'normal') throw new IllegalCraftActionError('普通物品不能使用重铸石')
    this.actionsTaken += 1
    this.charge('currency:scouring', '重铸石', 1)
    clearMutableAffixes(state, this.rng)
    const total = state.prefixes.length + state.suffixes.length
    if (total === 0) state.rarity = 'normal'
    else if (state.prefixes.length <= 1 && state.suffixes.length <= 1) state.rarity = 'magic'
    else state.rarity = 'rare'
    rebuildMetaState(state)
    return state
  }

  applyChaos(state) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('混沌石仅能用于稀有物品')
    this.actionsTaken += 1
    this.charge('currency:chaos', '混沌石', 1)
    clearMutableAffixes(state, this.rng)
    state.rarity = 'rare'
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyEssence(state, ess) {
    if (state.rarity === 'magic') throw new IllegalCraftActionError('精华不能用于魔法物品')
    if (state.rarity === 'rare' && !ess.canReforgeRare) throw new IllegalCraftActionError('低阶精华不能重铸稀有物品')
    this.actionsTaken += 1
    this.chargeCostList(ess.cost)
    // Essences ignore all metamods and only keep fractured affixes
    state.prefixes = state.prefixes.filter((a) => a.fractured)
    state.suffixes = state.suffixes.filter((a) => a.fractured)
    rebuildMetaState(state)
    state.rarity = 'rare'
    const guar = makeLightSimAffix(ess.modifier, ess.tier, { source: 'essence' })
    const key = guar.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    if (state[key].length >= this.base.maxAffixes[guar.affixType]) {
      throw new IllegalCraftActionError('精华保证词缀无可用槽位')
    }
    if ([...state.prefixes, ...state.suffixes].some((a) => a.groupId === guar.groupId)) {
      throw new IllegalCraftActionError('精华保证词缀与破裂词缀组冲突')
    }
    state[key].push(guar)
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const poolIlvl = Math.min(this.itemLevel, ess.randomModifierLevelCap ?? this.itemLevel)
    const pool = this.mainPool(this.sources, poolIlvl, false)
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyFossil(state, combo) {
    if (state.rarity === 'normal') {
      // Chaotic resonators require rare (or alch first if normal)
      this.applyAlchemy(state)
    }
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('混乱共振器仅能用于稀有物品')
    this.actionsTaken += 1
    this.chargeCostList(combo.costs)
    // Fossils ignore metamods, preserve only fractured
    state.prefixes = state.prefixes.filter((a) => a.fractured)
    state.suffixes = state.suffixes.filter((a) => a.fractured)
    rebuildMetaState(state)
    state.rarity = 'rare'
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const pool = this.fossilPool(combo.fossils)
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyHarvestReforgeTag(state, tag, craftCost) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('花园标签重铸仅能用于稀有物品')
    this.actionsTaken += 1
    this.chargeCostList(craftCost)
    clearMutableAffixes(state, this.rng)
    state.rarity = 'rare'
    const tPool = this.tagPool(tag)
    const addedTag = this.addOneFromCompiled(tPool, state)
    if (!addedTag) throw new IllegalCraftActionError(`花园 ${tag} 重铸无可用标签词缀`)
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyHarvestReforgeTendency(state, direction, craftCost) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('花园同类倾向重铸仅能用于稀有物品')
    this.actionsTaken += 1
    this.chargeCostList(craftCost)
    // 严格按 PoE 1 规则：必须在清除可变词缀之前读取装备当前词缀标签
    const tags = existingHarvestTags(this.dataset, state)
    clearMutableAffixes(state, this.rng)
    state.rarity = 'rare'
    const sortedTags = [...new Set(tags)].sort()
    const cacheKey = `harvestTend:${direction}:${sortedTags.join(',')}`
    const pool = this.getCompiledPool(cacheKey, () => {
      const transform = createSameTypePoolTransform(sortedTags, direction)
      return eligibleModifierTiers(
        this.dataset,
        this.base,
        this.itemLevel,
        this.variant,
        { prefixes: [], suffixes: [] },
        { sources: this.sources, poolTransform: transform }
      )
    })
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    return state
  }

  applyHarvestRemoveAddTag(state, tag, craftCost) {
    if (!['magic', 'rare'].includes(state.rarity)) throw new IllegalCraftActionError('花园增删仅能用于魔法或稀有物品')
    if (state.influences.length) throw new IllegalCraftActionError('花园增删不能用于势力物品')
    const limP = state.rarity === 'magic' ? 1 : this.maxP
    const limS = state.rarity === 'magic' ? 1 : this.maxS
    if (state.prefixes.length >= limP && state.suffixes.length >= limS) {
      throw new IllegalCraftActionError('花园增删要求至少 1 个空词缀位（3.19+ 先加后删）')
    }
    this.actionsTaken += 1
    this.chargeCostList(craftCost)
    const tPool = this.tagPool(tag, ['natural'])
    const added = this.addOneFromCompiled(tPool, state)
    if (!added) throw new IllegalCraftActionError(`花园增删无法添加 ${tag} 词缀`)
    const removable = mutableAffixes(state, { respectMeta: true, rng: this.rng })
    if (!removable.length) throw new IllegalCraftActionError('花园增删添加后无合法可移除词缀')
    const idx = Math.min(removable.length - 1, Math.floor(this.rng() * removable.length))
    removeAffix(state, removable[idx])
    rebuildMetaState(state)
    return { added, removed: removable[idx].entry }
  }

  applyExalt(state, foulborn = false) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('崇高石仅能用于稀有物品')
    if (state.prefixes.length >= this.maxP && state.suffixes.length >= this.maxS) {
      throw new IllegalCraftActionError('崇高石要求至少 1 个空词缀位')
    }
    this.actionsTaken += 1
    this.charge(
      foulborn ? 'currency:foulborn-exalted' : 'currency:exalted',
      foulborn ? '秽生崇高石' : '崇高石',
      1
    )
    const pool = this.mainPool(this.sources, this.itemLevel, foulborn)
    const added = this.addOneFromCompiled(pool, state)
    rebuildMetaState(state)
    return added
  }

  applyAnnulment(state) {
    if (!['magic', 'rare'].includes(state.rarity)) throw new IllegalCraftActionError('剥离石仅能用于魔法或稀有物品')
    const removable = mutableAffixes(state, { respectMeta: true, rng: this.rng })
    if (!removable.length) throw new IllegalCraftActionError('没有可剥离的词缀')
    this.actionsTaken += 1
    this.charge('currency:annulment', '剥离石', 1)
    const idx = Math.min(removable.length - 1, Math.floor(this.rng() * removable.length))
    removeAffix(state, removable[idx])
    rebuildMetaState(state)
    return removable[idx].entry
  }

  applyBenchRemoveCrafted(state) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持工艺台')
    const removable = craftedAffixes(state).filter((a) => !a.fractured)
    if (!removable.length) return state
    this.actionsTaken += 1
    this.charge('currency:scouring', '重铸石', 1)
    state.prefixes = state.prefixes.filter((a) => a.source !== 'crafted' || a.fractured)
    state.suffixes = state.suffixes.filter((a) => a.source !== 'crafted' || a.fractured)
    rebuildMetaState(state)
    return state
  }

  applyBenchMeta(state, metaId) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持工艺台元工艺')
    const def = BENCH_META_CRAFTS.find((d) => d.id === metaId)
    if (!def) throw new IllegalCraftActionError(`未知元工艺: ${metaId}`)
    const key = def.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const lim = state.rarity === 'magic' ? 1 : this.base.maxAffixes[def.affixType]
    if (state[key].length >= lim) throw new IllegalCraftActionError(`元工艺 ${metaId} 槽位已满`)
    if ([...state.prefixes, ...state.suffixes].some((a) => a.groupId === def.groupId)) {
      throw new IllegalCraftActionError(`元工艺 ${metaId} 词缀组冲突`)
    }
    const curCrafts = craftedAffixes(state).length
    if (state.meta.multimod ? curCrafts >= 3 : curCrafts > 0) {
      throw new IllegalCraftActionError('无多大师时装备已存在工艺词缀，须先花 1 重铸石移除工艺属性后再上元工艺')
    }
    this.actionsTaken += 1
    this.chargeCostList(resolve330MetaCraftCost(metaId, this.base))
    state[key].push(makeMetaSimAffix(metaId))
    rebuildMetaState(state)
    return state
  }

  applyBenchCraftOption(state, modifier, option, cost) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持工艺台词缀')
    const key = modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const lim = state.rarity === 'magic' ? 1 : this.base.maxAffixes[modifier.affixType]
    if (state[key].length >= lim) throw new IllegalCraftActionError(`工艺词缀 ${modifier.name} 槽位已满`)
    if ([...state.prefixes, ...state.suffixes].some((a) => a.groupId === modifier.groupId)) {
      throw new IllegalCraftActionError(`工艺词缀 ${modifier.name} 词缀组冲突`)
    }
    const curCrafts = craftedAffixes(state).length
    if (state.meta.multimod ? curCrafts >= 3 : curCrafts > 0) {
      throw new IllegalCraftActionError('无多大师时装备已存在工艺词缀，须先花 1 重铸石移除工艺属性后再附魔工艺台词缀')
    }
    this.actionsTaken += 1
    this.chargeCostList(cost)
    if (state.rarity === 'normal') state.rarity = 'magic'
    state[key].push(makeLightSimAffix(modifier, option, { source: 'crafted', optionId: option.optionId }))
    rebuildMetaState(state)
    return state
  }

  applyWildBristleMatronLockSuffix(state, requiredMinLock = 3) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持荒野鬃毛母兽元工艺')
    if (state.suffixes.length < this.maxS || state.prefixes.length >= this.maxP) {
      throw new IllegalCraftActionError('荒野鬃毛母兽定向锁后要求满后缀且有空前缀')
    }
    const curCrafts = craftedAffixes(state).length
    if (state.meta.multimod ? curCrafts >= 3 : curCrafts > 0) {
      throw new IllegalCraftActionError('野兽元工艺属于工艺台词缀，无多大师时不可与已有工艺词缀并存（须先花 1 重铸石移除工艺属性）')
    }
    // 3.30.0: equal 1/3 among lock-1-suffix, lock-2-suffixes, lock-suffixes
    const pool = ['lock-1-suffix', 'lock-2-suffixes', 'lock-suffixes']
    let guard = 0
    while (guard++ < 100) {
      this.actionsTaken += 1
      this.charge('beast:wild-bristle-matron', '荒野鬃毛母兽', 1)
      const picked = pool[Math.min(2, Math.floor(this.rng() * 3))]
      state.prefixes.push(makeMetaSimAffix(picked))
      rebuildMetaState(state)
      const cap = effectiveLockedCount(state, 'suffix')
      if (cap >= requiredMinLock) return state
      this.applyBenchRemoveCrafted(state)
    }
    throw new IllegalCraftActionError('荒野鬃毛母兽锁后循环超时')
  }

  applyFarricWolfAlpha(state, beastLevel = Math.max(this.itemLevel, 83)) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('大地狼首领仅能用于稀有物品')
    if (state.prefixes.length >= this.maxP) throw new IllegalCraftActionError('大地狼首领要求有空前缀')
    const remCheck = mutableAffixes(state, { respectMeta: true }).filter((x) => x.type === 'suffix')
    if (!remCheck.length) throw new IllegalCraftActionError('大地狼首领要求存在可移除后缀')
    this.actionsTaken += 1
    this.charge('beast:farric-wolf-alpha', '大地狼首领', 1)
    const pool = this.mainPool(['natural'], Math.min(100, beastLevel), false)
    const added = this.addOneFromCompiled(pool, state, { forcedType: 'prefix', respectRollMeta: true })
    if (!added) throw new IllegalCraftActionError('大地狼首领无合法可添加前缀')
    const removable = mutableAffixes(state, { respectMeta: true, rng: this.rng }).filter((x) => x.type === 'suffix')
    if (!removable.length) throw new IllegalCraftActionError('大地狼首领移除阶段无合法后缀')
    const idx = Math.min(removable.length - 1, Math.floor(this.rng() * removable.length))
    removeAffix(state, removable[idx])
    rebuildMetaState(state)
    return { added, removed: removable[idx].entry }
  }

  applyEldritchDominance(state, side) {
    if (!this.supportsEldritch) throw new IllegalCraftActionError('该底材/变体不支持古灵通货')
    if (!state.eldritchTiers) state.eldritchTiers = { exarch: 0, eater: 0 }
    const mySource = side === 'prefix' ? 'exarch' : 'eater'
    const oppSource = side === 'prefix' ? 'eater' : 'exarch'
    const currentDom = resolveSimEldritchDominance(state)
    if (currentDom === side) {
      state.eldritchDominance = side
      return state
    }

    const applyDirectTier = (source, tier) => {
      const def = ELDRITCH_CURRENCY_DEFINITIONS.find((d) => d.kind === 'implicit' && d.source === source && d.tier === tier)
      if (!def) throw new IllegalCraftActionError(`未找到古灵隐式通货: ${source} T${tier}`)
      this.actionsTaken += 1
      this.charge(def.resourceId, def.name, 1)
      state.eldritchTiers[source] = tier
      state.eldritchDominance = resolveSimEldritchDominance(state)
    }

    // PoE 1 真实古灵支配规则：两侧同阶为「无支配」，压过对侧必须使用严格更高阶（oppTier + 1 ≤ 4）的余烬/溶液；
    // 若对侧已达 T4（卓越）及以上，余烬/溶液无法直接反超，必须补上双隐式后拍冲突石降对升己直至唯一支配！
    const oppTier = Number(state.eldritchTiers[oppSource]) || 0
    if (oppTier < 4) {
      applyDirectTier(mySource, oppTier + 1)
      return state
    }

    let guard = 0
    while (resolveSimEldritchDominance(state) !== side && guard++ < 40) {
      const curMy = Number(state.eldritchTiers[mySource]) || 0
      const curOpp = Number(state.eldritchTiers[oppSource]) || 0
      if (curOpp < 4) {
        applyDirectTier(mySource, curOpp + 1)
        break
      }
      if (curMy <= 0) {
        applyDirectTier(mySource, 1)
        continue
      }
      this.actionsTaken += 1
      this.charge('currency:orb-of-conflict', '冲突石', 1)
      const pUpMy = conflictUpgradeChance(curMy, curOpp)
      if (this.rng() < pUpMy) {
        state.eldritchTiers[mySource] = Math.min(6, curMy + 1)
        state.eldritchTiers[oppSource] = Math.max(0, curOpp - 1)
      } else {
        state.eldritchTiers[oppSource] = Math.min(6, curOpp + 1)
        state.eldritchTiers[mySource] = Math.max(0, curMy - 1)
      }
      state.eldritchDominance = resolveSimEldritchDominance(state)
    }
    if (resolveSimEldritchDominance(state) !== side) {
      throw new IllegalCraftActionError('无法通过古灵通货或冲突石建立目标侧唯一古灵支配')
    }
    return state
  }

  applyEldritchChaos(state) {
    const side = resolveSimEldritchDominance(state)
    if (!this.supportsEldritch || !side) throw new IllegalCraftActionError('古灵混沌石需要建立唯一古灵支配（两侧同阶无支配）')
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('古灵混沌石仅能用于稀有物品')
    const key = side === 'prefix' ? 'prefixes' : 'suffixes'
    const oppKey = side === 'prefix' ? 'suffixes' : 'prefixes'
    this.actionsTaken += 1
    this.charge('currency:eldritch-chaos', '古灵混沌石', 1)
    state[key] = state[key].filter((a) => a.fractured)
    rebuildMetaState(state)
    const total = rollAffixCount('rare', this.rng, this.maxTotal)
    const targetCount = Math.max(1, Math.min(this.base.maxAffixes[side], total - state[oppKey].length))
    const pool = this.mainPool(['natural'], this.itemLevel, false)
    while (state[key].length < targetCount) {
      if (!this.addOneFromCompiled(pool, state, { forcedType: side })) break
    }
    rebuildMetaState(state)
    return state
  }

  applyEldritchExalt(state) {
    const side = resolveSimEldritchDominance(state)
    if (!this.supportsEldritch || !side) throw new IllegalCraftActionError('古灵崇高石需要建立唯一古灵支配（两侧同阶无支配）')
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('古灵崇高石仅能用于稀有物品')
    const key = side === 'prefix' ? 'prefixes' : 'suffixes'
    if (state[key].length >= this.base.maxAffixes[side]) throw new IllegalCraftActionError('古灵崇高石目标侧已满')
    this.actionsTaken += 1
    this.charge('currency:eldritch-exalted', '古灵崇高石', 1)
    const pool = this.mainPool(['natural'], this.itemLevel, false)
    const added = this.addOneFromCompiled(pool, state, { forcedType: side })
    rebuildMetaState(state)
    return added
  }

  applyEldritchAnnul(state) {
    const side = resolveSimEldritchDominance(state)
    if (!this.supportsEldritch || !side) throw new IllegalCraftActionError('古灵无效石需要建立唯一古灵支配（两侧同阶无支配）')
    const key = side === 'prefix' ? 'prefixes' : 'suffixes'
    const protectedSet = resolveProtectedAffixSet(state, this.rng)
    const cands = state[key].filter((a) => !protectedSet.has(a))
    if (!cands.length) throw new IllegalCraftActionError('古灵无效石目标侧无可移除词缀')
    this.actionsTaken += 1
    this.charge('currency:eldritch-annulment', '古灵无效石', 1)
    const idx = Math.min(cands.length - 1, Math.floor(this.rng() * cands.length))
    const removed = cands[idx]
    state[key] = state[key].filter((a) => a !== removed)
    rebuildMetaState(state)
    return removed
  }

  sampleVeiledUnveilChoice(state, affixType, targetSpec) {
    const rawEntries = eligibleModifierTiers(this.dataset, this.base, this.itemLevel, this.variant, state, {
      sources: ['veiled'],
      affixType
    }).filter(({ modifier, tier }) => !isSyndicateMemberVeiledEntry(modifier, tier))

    let remaining = rawEntries
    const options = []
    while (options.length < 3 && remaining.length) {
      const fams = bucketModifierFamilies(remaining)
      const fam = pickWeighted(fams, this.rng)
      const entry = fam ? pickWeighted(fam.entries, this.rng) : null
      if (!entry) break
      options.push(entry)
      remaining = remaining.filter(({ modifier }) => {
        const fid = modifier.familyId || `${modifier.modifierProfileId}:${modifier.affixType}:${modifier.groupId}`
        return fid !== fam.id
      })
    }
    if (options.length < 3) throw new IllegalCraftActionError('揭露候选不足 3 个')
    const specList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
    const hit = options.find((e) => specList.some((sp) => entrySatisfiesTargetSpec(e.modifier, e.tier, sp)))
    return hit || options[0]
  }

  applyVeiledChaosAndUnveil(state, targetSide, targetSpec, blockCraft = null) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('加密混沌石仅能用于稀有物品')
    this.actionsTaken += 1
    this.charge('currency:veiled-chaos-orb', '加密混沌石', 1)
    clearMutableAffixes(state, this.rng)
    state.rarity = 'rare'
    const openSides = ['prefix', 'suffix'].filter((side) => {
      const key = side === 'prefix' ? 'prefixes' : 'suffixes'
      return state[key].length < this.base.maxAffixes[side]
    })
    if (!openSides.length) throw new IllegalCraftActionError('加密混沌石无空位放隐匿词缀')
    const chosenSide = openSides.length === 1 ? openSides[0] : openSides[Math.floor(this.rng() * openSides.length)]
    const placeholder = {
      goalId: `veiled-pending:${chosenSide}`,
      modifierId: `veiled-pending:${chosenSide}`,
      tierId: `veiled-pending:${chosenSide}`,
      groupId: `veiled-pending:${chosenSide}`,
      affixType: chosenSide,
      source: 'veiled-pending',
      veiled: true,
      fractured: false,
      metaCraft: false
    }
    state[chosenSide === 'prefix' ? 'prefixes' : 'suffixes'].push(placeholder)
    const target = rollAffixCount('rare', this.rng, this.maxTotal)
    const pool = this.mainPool()
    while (state.prefixes.length + state.suffixes.length < target) {
      if (!this.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)

    // Optional bench block before unveil (only if veiled landed on targetSide and open slot exists!)
    let blocked = false
    if (
      chosenSide === targetSide
      && blockCraft
      && this.supportsBench
      && state[targetSide === 'prefix' ? 'prefixes' : 'suffixes'].length < this.base.maxAffixes[targetSide]
      && craftedAffixes(state).length === 0
      && ![...state.prefixes, ...state.suffixes].some((a) => a.groupId === blockCraft.groupId)
    ) {
      this.applyBenchCraftOption(state, blockCraft.modifier, blockCraft.option, blockCraft.cost)
      blocked = true
    }

    const picked = this.sampleVeiledUnveilChoice(state, chosenSide, targetSpec)
    const revealed = makeLightSimAffix(picked.modifier, picked.tier, { source: 'veiled' })
    const key = chosenSide === 'prefix' ? 'prefixes' : 'suffixes'
    const pIdx = state[key].indexOf(placeholder)
    state[key].splice(pIdx, 1, revealed)
    rebuildMetaState(state)

    const specList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
    const hit = chosenSide === targetSide && specList.some((sp) => entrySatisfiesTargetSpec(picked.modifier, picked.tier, sp))
    return { hit, chosenSide, blocked, revealed }
  }

  applyVeiledExaltedAndUnveil(state, targetSide, targetSpec, blockCraft = null) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('加密崇高石仅能用于稀有物品')
    const removable = mutableAffixes(state, { respectMeta: true, rng: this.rng })
    if (!removable.length) throw new IllegalCraftActionError('加密崇高石没有未受保护的可移除词缀')
    this.actionsTaken += 1
    this.charge('currency:veiled-exalted-orb', '加密崇高石', 1)
    const rIdx = Math.min(removable.length - 1, Math.floor(this.rng() * removable.length))
    const removed = removable[rIdx].entry
    removeAffix(state, removable[rIdx])
    rebuildMetaState(state)

    const openSides = ['prefix', 'suffix'].filter((side) => {
      const key = side === 'prefix' ? 'prefixes' : 'suffixes'
      return state[key].length < this.base.maxAffixes[side]
    })
    if (!openSides.length) throw new IllegalCraftActionError('加密崇高石移除后无可用隐匿位')
    const chosenSide = openSides.length === 1 ? openSides[0] : openSides[Math.floor(this.rng() * openSides.length)]
    const placeholder = {
      goalId: `veiled-pending:${chosenSide}`,
      modifierId: `veiled-pending:${chosenSide}`,
      tierId: `veiled-pending:${chosenSide}`,
      groupId: `veiled-pending:${chosenSide}`,
      affixType: chosenSide,
      source: 'veiled-pending',
      veiled: true,
      fractured: false,
      metaCraft: false
    }
    state[chosenSide === 'prefix' ? 'prefixes' : 'suffixes'].push(placeholder)
    rebuildMetaState(state)

    let blocked = false
    if (
      chosenSide === targetSide
      && blockCraft
      && this.supportsBench
      && state[targetSide === 'prefix' ? 'prefixes' : 'suffixes'].length < this.base.maxAffixes[targetSide]
      && craftedAffixes(state).length === 0
      && ![...state.prefixes, ...state.suffixes].some((a) => a.groupId === blockCraft.groupId)
    ) {
      this.applyBenchCraftOption(state, blockCraft.modifier, blockCraft.option, blockCraft.cost)
      blocked = true
    }

    const picked = this.sampleVeiledUnveilChoice(state, chosenSide, targetSpec)
    const revealed = makeLightSimAffix(picked.modifier, picked.tier, { source: 'veiled' })
    const key = chosenSide === 'prefix' ? 'prefixes' : 'suffixes'
    const pIdx = state[key].indexOf(placeholder)
    state[key].splice(pIdx, 1, revealed)
    rebuildMetaState(state)

    const specList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
    const hit = chosenSide === targetSide && specList.some((sp) => entrySatisfiesTargetSpec(picked.modifier, picked.tier, sp))
    return { hit, removed, chosenSide, blocked, revealed }
  }

  applyConquerorExalt(state, influence, orbId, orbName) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('征服者崇高石仅能用于稀有物品')
    if (state.influences.length) throw new IllegalCraftActionError('征服者崇高石不能用于已有势力物品')
    if (state.prefixes.length >= this.maxP && state.suffixes.length >= this.maxS) {
      throw new IllegalCraftActionError('征服者崇高石要求至少 1 个空词缀位')
    }
    this.actionsTaken += 1
    this.charge(orbId, orbName, 1)
    state.influences = [influence]
    const infKey = `conq:${influence}`
    const pool = this.getCompiledPool(infKey, () =>
      eligibleModifierTiers(this.dataset, this.base, this.itemLevel, { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }, { prefixes: [], suffixes: [] }, {
        sources: ['natural', influence]
      }).filter((e) => e.modifier.influences?.includes(influence))
    )
    const added = this.addOneFromCompiled(pool, state, { respectRollMeta: true })
    if (!added) throw new IllegalCraftActionError(`${orbName}无合法可添加势力词缀`)
    rebuildMetaState(state)
    return added
  }

  applyOrbOfDominance(state) {
    if (!['magic', 'rare'].includes(state.rarity)) throw new IllegalCraftActionError('统御宝珠仅能用于魔法或稀有物品')
    if (!state.influences.length) throw new IllegalCraftActionError('统御宝珠仅能用于势力物品')
    if (!DOMINANCE_ITEM_CLASSES.includes(this.base.itemClass)) {
      throw new IllegalCraftActionError('统御宝珠只能用于头盔、胸甲、手套或鞋子')
    }
    const allInf = [...state.prefixes, ...state.suffixes].filter(
      (a) => !a.fractured && (a._modifier?.influences?.some((inf) => state.influences.includes(inf)) || state.influences.includes(a.source))
    )
    const protectedSet = resolveProtectedAffixSet(state, this.rng)
    const removables = allInf.filter((a) => !protectedSet.has(a))
    // PoE 1 规则：防具上所有非破裂势力词缀（含单阶拆分词缀与已尊崇词缀）均可被统御宝珠选中升阶/重骰，确保未锁 2 词严格 50/50
    const upgradables = allInf.filter((a) => Boolean(a._modifier && a._tier))
    const pairs = []
    for (const rem of removables) {
      for (const upg of upgradables) {
        if (rem !== upg) pairs.push({ rem, upg })
      }
    }
    if (!pairs.length) throw new IllegalCraftActionError('统御宝珠至少需要两条势力词缀（一条可移除，一条可升阶）')
    this.actionsTaken += 1
    this.charge('currency:orb-of-dominance', '统御宝珠', 1)
    const remList = [...new Set(pairs.map((p) => p.rem))]
    const chosenRem = remList[Math.min(remList.length - 1, Math.floor(this.rng() * remList.length))]
    const upgChoices = pairs.filter((p) => p.rem === chosenRem).map((p) => p.upg)
    const chosenUpg = upgChoices[Math.min(upgChoices.length - 1, Math.floor(this.rng() * upgChoices.length))]
    removeAffix(state, { type: chosenRem.affixType, entry: chosenRem })
    removeAffix(state, { type: chosenUpg.affixType, entry: chosenUpg })
    const resolved = resolveDominanceUpgradeTarget(this.dataset, this.base, this.variant, chosenUpg._modifier, chosenUpg._tier)
    const nextMod = resolved?.modifier || chosenUpg._modifier
    const nextTier = resolved?.tier || chosenUpg._tier
    const upgraded = makeLightSimAffix(nextMod, nextTier, { source: chosenUpg.source })
    state[upgraded.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(upgraded)
    rebuildMetaState(state)
    return { removed: chosenRem, upgraded }
  }

  applyFracturingOrb(state) {
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('破溃宝珠仅能用于稀有物品')
    if (state.influences.length) throw new IllegalCraftActionError('破溃宝珠不能用于势力物品')
    const all = [...state.prefixes, ...state.suffixes]
    if (all.some((a) => a.fractured)) throw new IllegalCraftActionError('物品已有破裂词缀，不能再次使用破溃宝珠')
    if (all.length < 4) throw new IllegalCraftActionError('破溃宝珠要求稀有物品至少拥有 4 条显式词缀')
    this.actionsTaken += 1
    this.charge('currency:fracturing', '破溃宝珠', 1)
    const idx = Math.min(all.length - 1, Math.floor(this.rng() * all.length))
    all[idx].fractured = true
    rebuildMetaState(state)
    return all[idx]
  }
}

function stateMatchesSpec(state, spec, dataset, resSwapPlan = null) {
  const list = spec.affixType === 'prefix' ? state.prefixes : state.suffixes
  if (list.some((a) => affixSatisfiesTargetSpec(a, spec, dataset))) {
    return { matched: true, swapSibling: null, swapAffix: null }
  }
  if (resSwapPlan?.applicable && resSwapPlan.targetSpec === spec) {
    // P0-1 STRICT POE 1 RULE: Harvest convert_resistance is FORBIDDEN when item already has ANY tier of target ModGroup!
    if (list.some((a) => a.groupId === spec.groupId)) {
      return { matched: false, swapSibling: null, swapAffix: null }
    }
    for (const sib of resSwapPlan.siblings) {
      const matchedAffix = list.find((a) => a.modifierId === sib.modifier.id && sib.eligibleTierIds.has(a.tierId))
      if (matchedAffix) {
        return { matched: true, swapSibling: sib, swapAffix: matchedAffix }
      }
    }
  }
  return { matched: false, swapSibling: null, swapAffix: null }
}

function stateMatchesAllSpecs(state, specs, dataset, resSwapPlan = null) {
  let swapSibling = null
  let swapAffix = null
  for (const spec of specs) {
    const r = stateMatchesSpec(state, spec, dataset, resSwapPlan)
    if (!r.matched) return { matched: false, swapSibling: null, swapAffix: null }
    if (r.swapSibling) {
      swapSibling = r.swapSibling
      swapAffix = r.swapAffix
    }
  }
  return { matched: true, swapSibling, swapAffix }
}

function applyResSwapIfNeeded(runner, state, resSwapPlan, swapSibling, swapAffix = null) {
  if (!swapSibling) return
  const spec = swapSibling.targetSpec || resSwapPlan?.targetSpec
  if (!spec) return
  const key = spec.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  // P0-1 HARD LEGALITY GUARD: Never allow creating duplicate ModGroup via Harvest resistance conversion!
  if (state[key].some((a) => a.groupId === spec.groupId)) {
    throw new IllegalCraftActionError(`园艺抗性转换非法：装备已存在同词缀组 ${spec.groupId}`)
  }
  const idx = swapAffix
    ? state[key].indexOf(swapAffix)
    : state[key].findIndex((a) => a.modifierId === swapSibling.modifier.id && swapSibling.eligibleTierIds.has(a.tierId))
  if (idx < 0) {
    throw new IllegalCraftActionError('园艺抗性转换失败：未找到待转换的源元素抗性词缀')
  }
  runner.chargeCostList(swapSibling.convertCost)
  const srcTierNum = state[key][idx]?._tier?.tier
  const matchedTier = (srcTierNum != null && spec.modifier.tiers.find((t) => t.tier === srcTierNum))
    || spec.requiredTier
    || spec.modifier.tiers[0]
  state[key][idx] = makeLightSimAffix(spec.modifier, matchedTier)
}

function evalOpportunisticTargets(state, allSpecs, opportunisticBenchSpecs, extraReqOpenP, extraReqOpenS, runner, resSwapPlan = null) {
  const oppSet = new Set(opportunisticBenchSpecs || [])
  let swapSibling = null
  let swapAffix = null
  let missingSpec = null
  const allAffixes = [...state.prefixes, ...state.suffixes]

  for (const spec of allSpecs) {
    const r = stateMatchesSpec(state, spec, runner.dataset, resSwapPlan)
    if (r.matched) {
      if (r.swapSibling) {
        swapSibling = r.swapSibling
        swapAffix = r.swapAffix
      }
      continue
    }
    if (missingSpec || !oppSet.has(spec)) {
      return { ok: false, ready: false, missingSpec: null, swapSibling: null, swapAffix: null, effReqOpenP: extraReqOpenP, effReqOpenS: extraReqOpenS }
    }
    // Must not be burned by a lower-tier natural mod of the same ModGroup!
    if (allAffixes.some((a) => a.groupId === spec.groupId)) {
      return { ok: false, ready: false, missingSpec: null, swapSibling: null, swapAffix: null, effReqOpenP: extraReqOpenP, effReqOpenS: extraReqOpenS }
    }
    missingSpec = spec
  }

  const effReqOpenP = extraReqOpenP + (missingSpec?.affixType === 'prefix' ? 1 : 0)
  const effReqOpenS = extraReqOpenS + (missingSpec?.affixType === 'suffix' ? 1 : 0)
  const openP = runner.maxP - state.prefixes.length
  const openS = runner.maxS - state.suffixes.length
  return {
    ok: true,
    ready: openP >= effReqOpenP && openS >= effReqOpenS,
    missingSpec,
    swapSibling,
    swapAffix,
    effReqOpenP,
    effReqOpenS
  }
}

function stateMatchesSpecsOrGoal(state, specs, goalSpec, dataset, resSwapPlan = null) {
  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    const res = evaluateGoalSpec(state, goalSpec, dataset, { resSwapPlan })
    return { matched: res.matched, swapSibling: res.swapSibling, swapAffix: res.swapAffix }
  }
  const effectiveSpecs = specs?.length ? specs : (goalSpec?.requiredSpecs || [])
  return stateMatchesAllSpecs(state, effectiveSpecs, dataset, resSwapPlan)
}

function stateReadyForFinish(state, finish, dataset) {
  if (!finish) return true
  if (finish.goalSpec && hasActiveOptionalPools(finish.goalSpec)) {
    const fixedBench = finish.benchSpecs ?? []
    const allAffixes = [...state.prefixes, ...state.suffixes]
    for (const spec of fixedBench) {
      if (stateMatchesSpec(state, spec, dataset).matched) continue
      const benchGid = spec.qualifyingBenchOption?.modifier?.groupId || spec.groupId
      if (allAffixes.some((a) => a.groupId === spec.groupId || a.groupId === benchGid)) return false
    }
    if (finish.opportunisticBenchSpecs?.length) {
      const ev = evaluateGoalSpec(state, finish.goalSpec, dataset, {
        allowOpportunisticBench: true,
        opportunisticBenchSpecs: finish.opportunisticBenchSpecs
      })
      if (!ev.matched) return false
      if (ev.benchSpecToCraft && fixedBench.length > 0 && !finish.usesMultimod) return false
    }
    return true
  }
  const specs = [...(finish.benchSpecs ?? []), ...(finish.opportunisticBenchSpecs ?? [])]
  if (!specs.length) return true
  const allAffixes = [...state.prefixes, ...state.suffixes]
  const missing = []
  for (const spec of specs) {
    if (spec.isDualBenchOption && Array.isArray(spec.coveredSpecs)) {
      if (spec.coveredSpecs.every((s) => stateMatchesSpec(state, s, dataset).matched)) continue
      if (allAffixes.some((a) => a.groupId === spec.groupId)) return false
      missing.push(spec)
      continue
    }
    if (stateMatchesSpec(state, spec, dataset).matched) continue
    // If a lower-tier natural mod occupies the bench craft's ModGroup, we CANNOT bench craft it!
    if (allAffixes.some((a) => a.groupId === spec.groupId)) return false
    missing.push(spec)
  }
  const maxBench = finish.usesMultimod ? 2 : 1
  if (missing.length > maxBench) return false
  return true
}

function applyFinishStep(runner, state, finish) {
  if (!finish) return state
  const { benchSpecs = [], opportunisticBenchSpecs = [], aspectSpec = null, usesMultimod = false, goalSpec = null } = finish

  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    const neededBench = []
    const seenGroup = new Set()
    for (const spec of benchSpecs) {
      if (seenGroup.has(spec.groupId)) continue
      seenGroup.add(spec.groupId)
      if (!stateMatchesSpec(state, spec, runner.dataset).matched) {
        neededBench.push(spec)
      }
    }
    if (opportunisticBenchSpecs.length > 0) {
      const ev = evaluateGoalSpec(state, goalSpec, runner.dataset, {
        allowOpportunisticBench: true,
        opportunisticBenchSpecs
      })
      if (ev.benchSpecToCraft && !seenGroup.has(ev.benchSpecToCraft.groupId)) {
        seenGroup.add(ev.benchSpecToCraft.groupId)
        neededBench.push(ev.benchSpecToCraft)
      }
    }
    const needAspect = aspectSpec && !stateMatchesSpec(state, aspectSpec, runner.dataset).matched
    if (!neededBench.length && !needAspect) return state
    if (craftedAffixes(state).length > 0) {
      runner.applyBenchRemoveCrafted(state)
    }
    if (usesMultimod && neededBench.length > 1) {
      runner.applyBenchMeta(state, 'multimod')
    }
    for (const spec of neededBench) {
      const opt = spec.qualifyingBenchOption
      runner.applyBenchCraftOption(state, opt.modifier, opt.option, opt.cost)
    }
    if (needAspect) {
      const rec = aspectSpec.aspectRecipe
      if (state.suffixes.length >= runner.maxS) throw new IllegalCraftActionError('野兽势技能无可用后缀位')
      runner.chargeCostList(rec.cost ?? [])
      state.suffixes.push({
        goalId: aspectSpec.goalId,
        modifierId: aspectSpec.modifierId,
        tierId: aspectSpec.minTierId,
        groupId: 'beast-aspect',
        affixType: 'suffix',
        source: 'beast',
        fractured: false,
        metaCraft: false,
        valueRanges: [{ min: rec.level, max: rec.level }]
      })
    }
    return state
  }

  const allBenchCandidates = [...benchSpecs, ...opportunisticBenchSpecs]
  if (!allBenchCandidates.length && !aspectSpec) return state

  const neededBench = []
  const seenGroup = new Set()
  for (const spec of allBenchCandidates) {
    if (seenGroup.has(spec.groupId)) continue
    seenGroup.add(spec.groupId)
    const satisfied = spec.isDualBenchOption && Array.isArray(spec.coveredSpecs)
      ? spec.coveredSpecs.every((s) => stateMatchesSpec(state, s, runner.dataset).matched)
      : stateMatchesSpec(state, spec, runner.dataset).matched
    if (!satisfied) {
      neededBench.push(spec)
    }
  }
  const needAspect = aspectSpec && !stateMatchesSpec(state, aspectSpec, runner.dataset).matched
  if (!neededBench.length && !needAspect) {
    // All target mods already achieved naturally!
    return state
  }

  if (craftedAffixes(state).length > 0) {
    runner.applyBenchRemoveCrafted(state)
  }
  if (usesMultimod && neededBench.length > 1) {
    runner.applyBenchMeta(state, 'multimod')
  }
  for (const spec of neededBench) {
    const opt = spec.qualifyingBenchOption
    runner.applyBenchCraftOption(state, opt.modifier, opt.option, opt.cost)
  }
  if (needAspect) {
    const rec = aspectSpec.aspectRecipe
    if (state.suffixes.length >= runner.maxS) throw new IllegalCraftActionError('野兽势技能无可用后缀位')
    runner.chargeCostList(rec.cost ?? [])
    state.suffixes.push({
      goalId: aspectSpec.goalId,
      modifierId: aspectSpec.modifierId,
      tierId: aspectSpec.minTierId,
      groupId: 'beast-aspect',
      affixType: 'suffix',
      source: 'beast',
      fractured: false,
      metaCraft: false,
      valueRanges: [{ min: rec.level, max: rec.level }]
    })
  }
  return state
}

function resetStateForPolicy(runner, state, nextPolicy) {
  if (!nextPolicy) return
  if (nextPolicy.kind === 'same-side-veiled') {
    resetStateForPolicy(runner, state, nextPolicy.prepPolicy)
    return
  }
  if (nextPolicy.kind === 'recombine-hybrid-fractured') {
    // 混合破裂重铸重启时，原破裂底材依然完好留在手上（不可清空为白底！），交由混合重铸执行器直接重铸石降蓝重洗共享词缀
    return
  }
  if (nextPolicy.kind === 'recombine-unpredictable' || nextPolicy.kind === 'recombine-predictable') {
    state.rarity = 'normal'
    state.prefixes = []
    state.suffixes = []
    state.eldritchTiers = { exarch: 0, eater: 0 }
    state.eldritchDominance = null
    rebuildMetaState(state)
    return
  }
  if (
    nextPolicy.kind === 'joint-roll'
    && ['essence', 'fossil', 'chaos', 'harvest-reforge', 'harvest-more-likely', 'harvest-less-likely'].includes(nextPolicy.rollKind)
  ) {
    // P0-4 FIX: Never scour a fractured rare item to magic before Essence/Fossil/Chaos/Harvest!
    if (state.rarity === 'magic') {
      runner.applyRegal(state)
    }
    return
  }
  if (state.rarity !== 'normal') {
    runner.applyScouring(state)
  }
}

/**
 * Executes a single roll loop (Essence / Fossil / Harvest Reforge / Chaos / Alch-Scour)
 * until `targetSpecs` (with optional `opportunisticBenchSpecs`) and `(reqOpenP, reqOpenS)` are satisfied,
 * using real annul/eldritch-annul rescue if enabled.
 */
function executeJointRollPolicy(runner, state, policy, maxIter = null) {
  const effectiveMaxIter = resolveAdaptiveMaxIter(maxIter, policy?.expectedAttempts, 200000, 5000000)
  const {
    rollKind,
    essence = null,
    fossilCombo = null,
    harvestTag = null,
    harvestCost = null,
    targetSpecs = [],
    goalSpec = null,
    opportunisticBenchSpecs = [],
    reqOpenP = 0,
    reqOpenS = 0,
    resSwapPlan = null,
    rescueKind = 'none'
  } = policy
  const hasOppBench = opportunisticBenchSpecs.length > 0
  const useGoalSpec = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))

  // Ensure valid starting rarity
  if (state.rarity === 'normal' && ['chaos', 'harvest-reforge', 'harvest-more-likely', 'harvest-less-likely'].includes(rollKind)) {
    runner.applyAlchemy(state)
  }

  for (let iter = 0; iter < effectiveMaxIter; iter += 1) {
    if (rollKind === 'essence') {
      if (state.rarity === 'magic') runner.applyRegal(state)
      runner.applyEssence(state, essence)
    } else if (rollKind === 'fossil') {
      if (state.rarity === 'magic') runner.applyRegal(state)
      runner.applyFossil(state, fossilCombo)
    } else if (rollKind === 'harvest-reforge') {
      if (state.rarity === 'normal') runner.applyAlchemy(state)
      else if (state.rarity === 'magic') runner.applyRegal(state)
      runner.applyHarvestReforgeTag(state, harvestTag, harvestCost)
    } else if (rollKind === 'harvest-more-likely' || rollKind === 'harvest-less-likely') {
      if (state.rarity === 'normal') runner.applyAlchemy(state)
      else if (state.rarity === 'magic') runner.applyRegal(state)
      runner.applyHarvestReforgeTendency(state, rollKind === 'harvest-more-likely' ? 'more' : 'less', harvestCost)
    } else if (rollKind === 'chaos') {
      if (state.rarity === 'normal') runner.applyAlchemy(state)
      else if (state.rarity === 'magic') runner.applyRegal(state)
      else runner.applyChaos(state)
    } else if (rollKind === 'alch-scour') {
      if (state.rarity !== 'normal') runner.applyScouring(state)
      if (state.rarity === 'normal') runner.applyAlchemy(state)
      else if (state.rarity === 'magic') runner.applyRegal(state)
    } else {
      throw new IllegalCraftActionError(`未知重铸方式: ${rollKind}`)
    }

    const evalState = () => {
      if (useGoalSpec) {
        const ev = evaluateGoalSpec(state, goalSpec, runner.dataset, {
          resSwapPlan,
          allowOpportunisticBench: hasOppBench,
          opportunisticBenchSpecs,
          reqOpenP,
          reqOpenS,
          maxP: runner.maxP,
          maxS: runner.maxS
        })
        if (!ev.matched) return { ok: false, ready: false }
        return {
          ok: true,
          ready: ev.ready,
          missingSpec: ev.benchSpecToCraft,
          swapSibling: ev.swapSibling,
          swapAffix: ev.swapAffix,
          effReqOpenP: ev.effReqOpenP,
          effReqOpenS: ev.effReqOpenS,
          usedAffixCount: ev.usedAffixCount
        }
      }
      if (hasOppBench) {
        return evalOpportunisticTargets(state, targetSpecs, opportunisticBenchSpecs, reqOpenP, reqOpenS, runner, resSwapPlan)
      }
      const m = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
      if (!m.matched) return { ok: false, ready: false }
      const openP = runner.maxP - state.prefixes.length
      const openS = runner.maxS - state.suffixes.length
      return {
        ok: true,
        ready: openP >= reqOpenP && openS >= reqOpenS,
        missingSpec: null,
        swapSibling: m.swapSibling,
        swapAffix: m.swapAffix,
        effReqOpenP: reqOpenP,
        effReqOpenS: reqOpenS
      }
    }

    const cur = evalState()
    if (!cur.ok) continue
    if (!hasOppBench && !stateReadyForFinish(state, policy.finish, runner.dataset)) continue

    if (cur.ready) {
      applyResSwapIfNeeded(runner, state, resSwapPlan, cur.swapSibling, cur.swapAffix)
      return state
    }

    // Attempt rescue if configured and only one side lacks slots
    const openP0 = runner.maxP - state.prefixes.length
    const openS0 = runner.maxS - state.suffixes.length
    if (rescueKind !== 'none' && !(openP0 < cur.effReqOpenP && openS0 < cur.effReqOpenS)) {
      const lackingSide = openP0 < cur.effReqOpenP ? 'prefix' : 'suffix'
      let rescued = false
      while (true) {
        if (rescueKind === 'eldritch-annul' && runner.supportsEldritch) {
          runner.applyEldritchDominance(state, lackingSide)
          runner.applyEldritchAnnul(state)
        } else {
          runner.applyAnnulment(state)
        }
        const rec = evalState()
        if (!rec.ok) break
        if (rec.ready) {
          applyResSwapIfNeeded(runner, state, resSwapPlan, rec.swapSibling, rec.swapAffix)
          rescued = true
          break
        }
        const key = lackingSide === 'prefix' ? 'prefixes' : 'suffixes'
        const natTargetOnSide = useGoalSpec
          ? (rec.usedAffixCount?.[lackingSide] ?? 0)
          : targetSpecs.filter((s) => s.affixType === lackingSide && s !== rec.missingSpec).length
        const nonFracOnSide = state[key].filter((a) => !a.fractured).length
        if (nonFracOnSide <= natTargetOnSide) break
      }
      if (rescued) return state
    }
  }
  throw new SimulationTruncatedError(`重铸循环超过最大迭代次数 (${effectiveMaxIter})`)
}

function executeAltAugRegalPolicy(runner, state, policy, maxIter = null) {
  const effectiveMaxIter = resolveAdaptiveMaxIter(maxIter, policy?.expectedAttempts, 500000, 5000000)
  const {
    targetSpecs = [],
    goalSpec = null,
    altTargetSpecs = null,
    useFoulbornAug = false,
    useAug = true,
    requireRegal = false,
    useFoulbornRegal = false,
    useImprint = false,
    reqOpenP = 0,
    reqOpenS = 0,
    isolateCleanRare = false,
    padToFourModsForFracture = false
  } = policy

  const useGoalSpec = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
  const targetPCount = useGoalSpec
    ? (goalSpec.sideRequiredSlots?.prefix || 0)
    : targetSpecs.filter((s) => s.affixType === 'prefix').length
  const targetSCount = useGoalSpec
    ? (goalSpec.sideRequiredSlots?.suffix || 0)
    : targetSpecs.filter((s) => s.affixType === 'suffix').length
  const totalSlotsNeeded = targetPCount + targetSCount
  const sameSideTwo = totalSlotsNeeded === 2 && (targetPCount === 2 || targetSCount === 2)

  const checkFinalGoal = () => (
    useGoalSpec
      ? evaluateGoalSpec(state, goalSpec, runner.dataset).matched
      : stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched
  )

  // Mode 1: 2 targets on SAME side (Alt for rareT / altTargetSpecs -> optional Imprint -> Regal for 2nd mod)
  if (sameSideTwo) {
    const firstStageTargets = Array.isArray(altTargetSpecs) && altTargetSpecs.length > 0
      ? altTargetSpecs
      : [policy.rareTarget || targetSpecs[0]]
    const side = firstStageTargets[0].affixType
    const hitFirstStage = () => firstStageTargets.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)

    let imprintState = null
    for (let cycle = 0; cycle < effectiveMaxIter; cycle += 1) {
      if (imprintState) {
        state.rarity = imprintState.rarity
        state.prefixes = imprintState.prefixes.slice()
        state.suffixes = imprintState.suffixes.slice()
        rebuildMetaState(state)
        runner.charge('beast:craicic-chimeral', '深海奇美拉', 1)
      } else {
        if (state.rarity !== 'normal') runner.applyScouring(state)
        runner.applyTransmute(state)
        while (!hitFirstStage()) {
          const oppLen = side === 'prefix' ? state.suffixes.length : state.prefixes.length
          const sameLen = side === 'prefix' ? state.prefixes.length : state.suffixes.length
          if (useAug && sameLen === 0 && oppLen === 1) {
            runner.applyAugmentation(state, useFoulbornAug)
            if (hitFirstStage()) break
          }
          runner.applyAlteration(state)
        }
        if (useImprint) {
          runner.charge('beast:craicic-chimeral', '深海奇美拉', 1)
          imprintState = cloneSimState(state)
        }
      }

      runner.applyRegal(state, useFoulbornRegal)
      if (checkFinalGoal()) {
        const openP = runner.maxP - state.prefixes.length
        const openS = runner.maxS - state.suffixes.length
        if (openP >= reqOpenP && openS >= reqOpenS) return state
      }
    }
    throw new SimulationTruncatedError(`同侧双词改造富豪超时 (${effectiveMaxIter})`)
  }

  // Mode 2: 1 target OR cross-side 2 targets (1P + 1S), supporting match-pool N选1!
  const sideAllTargets = useGoalSpec
    ? [
        ...(goalSpec.requiredSpecs || []),
        ...(goalSpec.pools || []).filter((p) => p.optionalMinCount > 0).flatMap((p) => p.specs || [])
      ]
    : targetSpecs

  for (let cycle = 0; cycle < effectiveMaxIter; cycle += 1) {
    if (
      totalSlotsNeeded === 1
      && !useGoalSpec
      && targetSpecs.length === 1
      && runner.variant?.kind !== 'fractured'
      && pickSingleModMagicFast(runner, state, targetSpecs[0], { useAug, useFoulbornAug })
    ) {
      // Exact O(1) geometric-jump hit on 1-mod magic!
    } else {
      if (state.rarity === 'rare') runner.applyScouring(state)
      if (state.rarity === 'normal') runner.applyTransmute(state)

      while (!checkFinalGoal()) {
        if (useAug && state.prefixes.length + state.suffixes.length === 1) {
          if (totalSlotsNeeded === 1) {
            const isP = targetPCount === 1
            const hasOppOnly = isP ? (state.prefixes.length === 0 && state.suffixes.length === 1) : (state.suffixes.length === 0 && state.prefixes.length === 1)
            if (hasOppOnly) {
              runner.applyAugmentation(state, useFoulbornAug)
              if (checkFinalGoal()) break
            }
          } else {
            // Cross-side 2 targets: only Aug if the single existing mod matches one of our target sides!
            const hitOne = sideAllTargets.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)
            if (hitOne) {
              runner.applyAugmentation(state, useFoulbornAug)
              if (checkFinalGoal()) break
            }
          }
        }
        runner.applyAlteration(state)
      }
    }

    if (!requireRegal) return state

    if (padToFourModsForFracture && state.rarity === 'magic' && state.prefixes.length + state.suffixes.length === 1) {
      runner.applyAugmentation(state, false)
    }

    runner.applyRegal(state, useFoulbornRegal)
    const needsCleanup = () => {
      if ((runner.maxP - state.prefixes.length) < reqOpenP || (runner.maxS - state.suffixes.length) < reqOpenS) return true
      if (isolateCleanRare && (state.prefixes.length > targetPCount || state.suffixes.length > targetSCount)) return true
      if (policy.finish && !stateReadyForFinish(state, policy.finish, runner.dataset)) return true
      return false
    }

    if (!needsCleanup()) return state

    while (needsCleanup()) {
      runner.applyAnnulment(state)
      if (!checkFinalGoal()) break
    }
    if (checkFinalGoal() && !needsCleanup()) {
      return state
    }
  }
  throw new SimulationTruncatedError(`改造增幅富豪循环超时 (${effectiveMaxIter})`)
}

function executeDeterministicAddPolicy(runner, state, policy, maxIter = 50000) {
  const {
    prepPolicy,
    prepTargets = [],
    addSpec,
    addActionKind, // 'exalted' | 'foulborn-exalted' | 'farric-wolf-alpha' | 'harvest-remove-add-tag'
    metaBlockId = null, // 'cannot-roll-attack' | 'cannot-roll-caster' | null
    useMultimodProtection = false,
    lockPrefixMetaId = null, // e.g. 'lock-2-prefixes' | 'lock-prefixes'
    harvestTag = null,
    harvestCost = null,
    cleanSuffixesBeforeAdd = false,
    clearPrefixLockId = null,
    finish = null
  } = policy

  const allCoreTargets = [...prepTargets, addSpec]

  for (let attempt = 0; attempt < maxIter; attempt += 1) {
    // 1. Run prep policy (reset state on retry cleanly without scouring fractured rare before Essence!)
    if (attempt > 0 && prepPolicy) {
      resetStateForPolicy(runner, state, prepPolicy)
    }
    if (prepPolicy) {
      const effectivePrep = finish && !prepPolicy.finish ? { ...prepPolicy, finish } : prepPolicy
      executePolicyNode(runner, state, effectivePrep, false)
      // If prepPolicy didn't check finish conflicts (e.g. non-joint prep), re-check before spending meta-crafts!
      if (finish && !stateReadyForFinish(state, finish, runner.dataset)) {
        continue
      }
    }

    // Optional clean suffixes before multimod + lock + roll-block
    if (cleanSuffixesBeforeAdd && state.suffixes.length > 0 && clearPrefixLockId) {
      if (state.suffixes.length >= runner.maxS) {
        // Need 1 open suffix to lock prefixes -> annul once; if bricks prepTargets, restart
        runner.applyAnnulment(state)
        if (!stateMatchesAllSpecs(state, prepTargets, runner.dataset).matched) continue
        if (state.suffixes.length >= runner.maxS) continue
      }
      if (craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      runner.applyBenchMeta(state, clearPrefixLockId)
      runner.applyScouring(state)
      if (state.rarity === 'magic') runner.applyRegal(state)
      if (!stateMatchesAllSpecs(state, prepTargets, runner.dataset).matched) continue
    }

    if (craftedAffixes(state).length > 0) {
      runner.applyBenchRemoveCrafted(state)
    }

    // Apply metamods
    if (useMultimodProtection) {
      // Requires 3 open suffixes (or clean suffixes!)
      if (state.suffixes.length > 0) continue
      runner.applyBenchMeta(state, 'multimod')
      if (lockPrefixMetaId) runner.applyBenchMeta(state, lockPrefixMetaId)
      if (metaBlockId) runner.applyBenchMeta(state, metaBlockId)
    } else if (metaBlockId) {
      if (state.suffixes.length >= runner.maxS) continue
      runner.applyBenchMeta(state, metaBlockId)
    }

    // Execute the deterministic/targeted add action!
    const reqOpenP = Math.max(0, Number(policy.reqOpenP) || 0)
    const reqOpenS = Math.max(0, Number(policy.reqOpenS) || 0)
    if (addActionKind === 'exalted' || addActionKind === 'foulborn-exalted') {
      const isFoul = addActionKind === 'foulborn-exalted'
      const addKey = addSpec.affixType === 'prefix' ? 'prefixes' : 'suffixes'
      const maxAdd = runner.base.maxAffixes[addSpec.affixType]
      const minOpenAddAfter = addSpec.affixType === 'prefix' ? reqOpenP : reqOpenS
      const canStillWinAfterSlam = () => {
        const curOpenP = runner.maxP - state.prefixes.length
        // Note: cannot-roll-attack/caster occupies 1 suffix slot and will be removed after slam!
        const curOpenSEff = (runner.maxS - state.suffixes.length) + (metaBlockId ? 1 : 0)
        if (addSpec.affixType === 'prefix') {
          return curOpenP >= reqOpenP + 1 && curOpenSEff >= reqOpenS
        }
        return (runner.maxS - state.suffixes.length) >= 1 && curOpenSEff >= reqOpenS + 1 && curOpenP >= reqOpenP
      }
      let slams = 0
      while (slams < 3 && state[addKey].length < maxAdd && !stateMatchesSpec(state, addSpec, runner.dataset).matched) {
        if (state.prefixes.length >= runner.maxP && state.suffixes.length >= runner.maxS) break
        if (metaBlockId && !canStillWinAfterSlam()) break
        runner.applyExalt(state, isFoul)
        slams += 1
        // Only multi-slam when meta-blocking makes hitting target side guaranteed once opposite side fills
        if (!metaBlockId) break
      }
      if ((maxAdd - state[addKey].length) < minOpenAddAfter && stateMatchesSpec(state, addSpec, runner.dataset).matched) {
        // Target hit on the last reserved slot leaving no room for Stage 3 finish -> retry
      }
    } else if (addActionKind === 'farric-wolf-alpha') {
      runner.applyFarricWolfAlpha(state)
    } else if (addActionKind === 'harvest-remove-add-tag') {
      runner.applyHarvestRemoveAddTag(state, harvestTag, harvestCost)
    } else {
      throw new IllegalCraftActionError(`未知确定性添加动作: ${addActionKind}`)
    }

    if (stateMatchesAllSpecs(state, allCoreTargets, runner.dataset).matched) {
      if (craftedAffixes(state).length > 0) {
        runner.applyBenchRemoveCrafted(state)
      }
      if (
        (runner.maxP - state.prefixes.length) < reqOpenP
        || (runner.maxS - state.suffixes.length) < reqOpenS
        || !stateReadyForFinish(state, finish, runner.dataset)
      ) {
        continue
      }
      applyFinishStep(runner, state, finish)
      return state
    }
  }
  throw new IllegalCraftActionError('确定性元工艺添加策略超时')
}

function clearSecondSideClean(runner, state, { firstSide, firstSideSpecs, firstSideGoalSpec = null, secondSide, lockKind, lockMetaId, requiredMinLock, useEldritchUnbrick }) {
  const secondKey = secondSide === 'prefix' ? 'prefixes' : 'suffixes'
  const maxSecond = runner.base.maxAffixes[secondSide]
  const hasMutableSecond = () => state[secondKey].some((a) => !a.fractured)
  const firstOk = () => stateMatchesSpecsOrGoal(state, firstSideSpecs, firstSideGoalSpec, runner.dataset).matched
  if (!hasMutableSecond()) return { ok: true, brickedStage1: false }

  if (useEldritchUnbrick && runner.supportsEldritch) {
    runner.applyEldritchDominance(state, secondSide)
    while (hasMutableSecond()) {
      runner.applyEldritchAnnul(state)
    }
    return { ok: true, brickedStage1: false }
  }

  // Non-eldritch: Lock first side + Scouring (if secondSide is full, must annul 1 slot first!)
  if (craftedAffixes(state).some((a) => !a.fractured)) {
    runner.applyBenchRemoveCrafted(state)
    if (!hasMutableSecond()) return { ok: true, brickedStage1: false }
  }
  if (state[secondKey].length >= maxSecond) {
    runner.applyAnnulment(state)
    if (!firstOk()) {
      return { ok: false, brickedStage1: true }
    }
    if (!hasMutableSecond()) return { ok: true, brickedStage1: false }
    if (state[secondKey].length >= maxSecond) return { ok: false, brickedStage1: false }
  }
  if (lockKind === 'matron-lock') {
    runner.applyWildBristleMatronLockSuffix(state, requiredMinLock || 3)
  } else if (lockMetaId) {
    runner.applyBenchMeta(state, lockMetaId)
  }
  runner.applyScouring(state)
  if (state.rarity === 'magic') runner.applyRegal(state)
  if (!firstOk()) {
    return { ok: false, brickedStage1: true }
  }
  return { ok: true, brickedStage1: false }
}

function executeStage2Inner(runner, state, { firstSide, firstSideSpecs, firstSideGoalSpec = null, stage2, finish }) {
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  const secondKey = secondSide === 'prefix' ? 'prefixes' : 'suffixes'
  const firstKey = firstSide === 'prefix' ? 'prefixes' : 'suffixes'
  const maxFirst = runner.base.maxAffixes[firstSide]
  const maxSecond = runner.base.maxAffixes[secondSide]
  const firstOk = () => stateMatchesSpecsOrGoal(state, firstSideSpecs, firstSideGoalSpec, runner.dataset).matched
  const expectedFirstCount = firstSideGoalSpec
    ? (firstSideGoalSpec.sideRequiredSlots?.[firstSide] || firstSideSpecs.length)
    : firstSideSpecs.length

  if (stage2.mode === 'eldritch-mdp') {
    const { targetSpec = null, targetSpecs = null, reqOpenAfter = 0, blockCraft = null, policyTable, benchSpecs = [] } = stage2
    const activeTargetList = Array.isArray(targetSpecs) && targetSpecs.length > 0
      ? targetSpecs.filter(Boolean)
      : (targetSpec ? [targetSpec] : [])
    const targetGroupIds = new Set(activeTargetList.map((sp) => sp.groupId))
    const sameSideBench = (benchSpecs || []).filter(
      (bs) => bs && bs.affixType === secondSide && bs.groupId && !targetGroupIds.has(bs.groupId)
    )
    const hasSingleNaturalFinish = sameSideBench.length === 1
    runner.applyEldritchDominance(state, secondSide)
    let guard = 0
    while (guard++ < 50000) {
      const hitAffix = state[secondKey].find((a) => activeTargetList.some((sp) => affixSatisfiesTargetSpec(a, sp, runner.dataset)))
      const hasHit = hitAffix ? 1 : 0
      const burnedGroupIds = new Set()
      for (const a of state[secondKey]) {
        if (a === hitAffix || a.fractured || a.source === 'crafted') continue
        if (targetGroupIds.has(a.groupId) && !activeTargetList.some((sp) => affixSatisfiesTargetSpec(a, sp, runner.dataset))) {
          burnedGroupIds.add(a.groupId)
        }
      }
      const burnedCount = activeTargetList.length === 1
        ? (hasHit ? 0 : (burnedGroupIds.size > 0 ? 1 : 0))
        : burnedGroupIds.size
      const hasBlock = state[secondKey].some((a) => a.source === 'crafted') ? 1 : 0
      let bState = 0
      if (sameSideBench.length > 0) {
        const hasConflict = sameSideBench.some((bs) =>
          !stateMatchesSpec(state, bs, runner.dataset).matched
          && state[secondKey].some((a) => !a.fractured && a.source !== 'crafted' && a.groupId === bs.groupId)
        )
        if (hasConflict) {
          bState = 1
        } else if (hasSingleNaturalFinish && stateMatchesSpec(state, sameSideBench[0], runner.dataset).matched && state[secondKey].some((a) => !a.fractured && a.source !== 'crafted' && a.groupId === sameSideBench[0].groupId)) {
          bState = 2
        }
      }
      const bSlot = bState > 0 ? 1 : 0
      const nonFracCount = state[secondKey].filter((a) => !a.fractured).length
      const junk = Math.max(0, nonFracCount - hasHit - burnedCount - bSlot - hasBlock)
      const key5 = `${hasHit}:${burnedCount}:${bState}:${junk}:${hasBlock}`
      const key4 = `${hasHit}:${burnedCount}:${junk}:${hasBlock}`
      const act = policyTable[key5] ?? (bState === 0 ? policyTable[key4] : null) ?? 'goal'
      if (act === 'goal') break
      if (act === 'remove-block') {
        runner.applyBenchRemoveCrafted(state)
      } else if (act === 'apply-block') {
        if (state[secondKey].some((a) => a.groupId === blockCraft.groupId)) {
          runner.applyEldritchExalt(state)
        } else {
          runner.applyBenchCraftOption(state, blockCraft.modifier, blockCraft.option, blockCraft.cost)
        }
      } else if (act === 'eldritch-exalt') {
        runner.applyEldritchExalt(state)
      } else if (act === 'eldritch-annul') {
        runner.applyEldritchAnnul(state)
      } else if (act === 'eldritch-chaos') {
        runner.applyEldritchChaos(state)
      } else {
        throw new IllegalCraftActionError(`未知古灵 MDP 动作: ${act}`)
      }
    }
    const satisfiedNaturalFinish = hasSingleNaturalFinish && stateMatchesSpec(state, sameSideBench[0], runner.dataset).matched
    const effReqOpen = satisfiedNaturalFinish ? Math.max(0, reqOpenAfter - 1) : reqOpenAfter
    const finalHit = activeTargetList.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)
    if (
      finalHit
      && (maxSecond - state[secondKey].length) >= effReqOpen
      && stateReadyForFinish(state, finish, runner.dataset)
    ) {
      return { done: true, brickedStage1: false }
    }
    return { done: false, brickedStage1: false }
  }

  if (stage2.mode === 'eldritch-chaos') {
    const { targetSpecs = [], goalSpec = null, opportunisticBenchSpecs = [], reqOpenAfter = 0, resSwapPlan = null, useEldritchRescue = true } = stage2
    const hasOppBench = opportunisticBenchSpecs.length > 0
    const useGoalSpec = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
    runner.applyEldritchDominance(state, secondSide)
    let guard = 0
    while (guard++ < 100000) {
      runner.applyEldritchChaos(state)
      const checkNow = () => {
        if (useGoalSpec) {
          const ev = evaluateGoalSpec(state, goalSpec, runner.dataset, {
            resSwapPlan,
            allowOpportunisticBench: hasOppBench,
            opportunisticBenchSpecs,
            reqOpenP: secondSide === 'prefix' ? reqOpenAfter : 0,
            reqOpenS: secondSide === 'suffix' ? reqOpenAfter : 0,
            maxP: runner.maxP,
            maxS: runner.maxS
          })
          if (!ev.matched) return { ok: false, ready: false }
          if (!hasOppBench && !stateReadyForFinish(state, finish, runner.dataset)) return { ok: false, ready: false }
          return {
            ok: true,
            ready: ev.ready,
            missingSpec: ev.benchSpecToCraft,
            swapSibling: ev.swapSibling,
            swapAffix: ev.swapAffix,
            usedAffixCount: ev.usedAffixCount
          }
        }
        if (hasOppBench) {
          return evalOpportunisticTargets(
            state,
            targetSpecs,
            opportunisticBenchSpecs,
            secondSide === 'prefix' ? reqOpenAfter : 0,
            secondSide === 'suffix' ? reqOpenAfter : 0,
            runner,
            resSwapPlan
          )
        }
        const m = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
        if (!m.matched || !stateReadyForFinish(state, finish, runner.dataset)) return { ok: false, ready: false }
        return {
          ok: true,
          ready: (maxSecond - state[secondKey].length) >= reqOpenAfter,
          missingSpec: null,
          swapSibling: m.swapSibling,
          swapAffix: m.swapAffix,
          effReqOpenP: secondSide === 'prefix' ? reqOpenAfter : 0,
          effReqOpenS: secondSide === 'suffix' ? reqOpenAfter : 0
        }
      }
      const cur = checkNow()
      if (!cur.ok) continue
      if (cur.ready) {
        applyResSwapIfNeeded(runner, state, resSwapPlan, cur.swapSibling, cur.swapAffix)
        return { done: true, brickedStage1: false }
      }
      if (useEldritchRescue) {
        let ok = false
        while (true) {
          runner.applyEldritchAnnul(state)
          const rec = checkNow()
          if (!rec.ok) break
          if (rec.ready) {
            applyResSwapIfNeeded(runner, state, resSwapPlan, rec.swapSibling, rec.swapAffix)
            ok = true
            break
          }
          const natTargetOnSide = useGoalSpec
            ? (rec.usedAffixCount?.[secondSide] ?? 0)
            : targetSpecs.filter((s) => s !== rec.missingSpec).length
          const nonFracOnSide = state[secondKey].filter((a) => !a.fractured).length
          if (nonFracOnSide <= natTargetOnSide) break
        }
        if (ok) return { done: true, brickedStage1: false }
      }
    }
    return { done: false, brickedStage1: false }
  }

  if (stage2.mode === 'conqueror-exalt') {
    const { influence, orbId, orbName, targetSpec, blockCraft = null, reqOpenAfter = 0 } = stage2
    if (
      blockCraft
      && runner.supportsBench
      && (maxSecond - state[secondKey].length) >= 2
      && craftedAffixes(state).length === 0
      && ![...state.prefixes, ...state.suffixes].some((a) => a.groupId === blockCraft.groupId)
    ) {
      runner.applyBenchCraftOption(state, blockCraft.modifier, blockCraft.option, blockCraft.cost)
    }
    runner.applyConquerorExalt(state, influence, orbId, orbName)
    if (craftedAffixes(state).length > 0 && reqOpenAfter > 0) {
      runner.applyBenchRemoveCrafted(state)
    }
    if (
      stateMatchesSpec(state, targetSpec, runner.dataset).matched
      && (maxSecond - state[secondKey].length) >= reqOpenAfter
      && stateReadyForFinish(state, finish, runner.dataset)
    ) {
      return { done: true, brickedStage1: false }
    }
    // Conqueror Exalt permanently adds influence -> base is bricked & must restart on a fresh uninfluenced base!
    if (Number(stage2.cleanBaseChaos) > 0) {
      runner.totalChaos += Number(stage2.cleanBaseChaos)
    }
    state.influences = []
    state.rarity = 'normal'
    state.prefixes = []
    state.suffixes = []
    rebuildMetaState(state)
    return { done: false, brickedStage1: true }
  }

  if (stage2.mode === 'locked-veiled-exalt') {
    const {
      lockKind = 'bench-lock',
      lockMetaId = null,
      requiredMinLock = 3,
      veiledTarget,
      blockCraft = null,
      reqOpenAfter = 0,
      useEldritchUnbrick = false
    } = stage2
    let guard = 0
    while (guard++ < 50000) {
      const cleaned = clearSecondSideClean(runner, state, { firstSide, firstSideSpecs, firstSideGoalSpec, secondSide, lockKind, lockMetaId, requiredMinLock, useEldritchUnbrick })
      if (cleaned.brickedStage1) return { done: false, brickedStage1: true }
      if (!cleaned.ok) continue

      if (lockKind === 'matron-lock') runner.applyWildBristleMatronLockSuffix(state, requiredMinLock)
      else if (lockMetaId) runner.applyBenchMeta(state, lockMetaId)

      const res = runner.applyVeiledExaltedAndUnveil(state, secondSide, veiledTarget, blockCraft)
      if (!firstOk()) {
        return { done: false, brickedStage1: true }
      }
      if (craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      if (res.hit && (maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
        return { done: true, brickedStage1: false }
      }
      if (res.chosenSide === firstSide && state[firstKey].length > expectedFirstCount) {
        return { done: false, brickedStage1: true }
      }
    }
    return { done: false, brickedStage1: false }
  }

  if (stage2.mode === 'locked-veiled-exalt-recover') {
    const {
      preSpec,
      veiledTarget,
      blockCraft = null,
      recoverHarvestTag,
      recoverHarvestCost,
      lock1MetaId = null,
      lock2MetaId = null,
      fullLockKind = 'bench-lock',
      fullLockMetaId = null,
      fullRequiredMinLock = 3,
      reqOpenAfter = 0,
      reqOpenFirstAfter = 0
    } = stage2

    const applyDynamicFirstLock = () => {
      if (craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      const curFirst = state[firstKey].length
      if (curFirst <= 1 && lock1MetaId) {
        runner.applyBenchMeta(state, lock1MetaId)
      } else if (curFirst <= 2 && lock2MetaId) {
        runner.applyBenchMeta(state, lock2MetaId)
      } else if (fullLockKind === 'matron-lock' && firstSide === 'suffix' && curFirst >= maxFirst) {
        runner.applyWildBristleMatronLockSuffix(state, fullRequiredMinLock)
      } else if (fullLockMetaId) {
        runner.applyBenchMeta(state, fullLockMetaId)
      }
    }

    let guard = 0
    while (guard++ < 50000) {
      if (craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      if (!firstOk()) {
        return { done: false, brickedStage1: true }
      }

      // If secondSide is full (3/3), must annul 1 mod to open a slot for locking firstSide
      if (state[secondKey].length >= maxSecond) {
        let unbrickGuard = 0
        while (state[secondKey].length >= maxSecond && unbrickGuard++ < 10) {
          runner.applyAnnulment(state)
          if (!firstOk()) {
            return { done: false, brickedStage1: true }
          }
        }
        if (state[secondKey].length >= maxSecond) {
          return { done: false, brickedStage1: true }
        }
      }

      const hasPreSpec = stateMatchesSpec(state, preSpec, runner.dataset).matched
      const secondCleanPre = hasPreSpec && state[secondKey].length === 1
      const firstReadyForVeil = reqOpenFirstAfter > 0
        ? true
        : (state[firstKey].length >= maxFirst)

      if (secondCleanPre && firstReadyForVeil) {
        applyDynamicFirstLock()
        const res = runner.applyVeiledExaltedAndUnveil(state, secondSide, veiledTarget, blockCraft)
        if (craftedAffixes(state).some((a) => !a.fractured)) {
          runner.applyBenchRemoveCrafted(state)
        }
        if (!firstOk()) {
          return { done: false, brickedStage1: true }
        }
        const stillHasPre = stateMatchesSpec(state, preSpec, runner.dataset).matched
        if (
          res.hit
          && stillHasPre
          && (maxSecond - state[secondKey].length) >= reqOpenAfter
          && (maxFirst - state[firstKey].length) >= reqOpenFirstAfter
          && stateReadyForFinish(state, finish, runner.dataset)
        ) {
          return { done: true, brickedStage1: false }
        }
        continue
      }

      // Otherwise recover preSpec (and fill firstSide to full when reqOpenFirstAfter === 0) via locked Harvest Reforge
      applyDynamicFirstLock()
      runner.applyHarvestReforgeTag(state, recoverHarvestTag, recoverHarvestCost)
      if (!firstOk()) {
        return { done: false, brickedStage1: true }
      }
    }
    return { done: false, brickedStage1: false }
  }

  if (stage2.mode === 'locked-harvest-aug') {
    const {
      lockKind = 'bench-lock',
      lockMetaId = null,
      requiredMinLock = 3,
      harvestTag,
      harvestCost,
      targetSpec,
      reqOpenAfter = 0,
      reqOpenFirstAfter = 0,
      useEldritchUnbrick = false,
      keepBlockerGroups = false,
      blockerGroupIds = null
    } = stage2
    const blockerSet = Array.isArray(blockerGroupIds) && blockerGroupIds.length ? new Set(blockerGroupIds) : null
    let guard = 0
    while (guard++ < 50000) {
      if (keepBlockerGroups && blockerSet) {
        // Stateful blocker-group preservation & surviving lock reuse (P1-3)
        const secList = state[secondKey]
        const nonCraftSec = secList.filter((a) => a.source !== 'crafted' && !a.fractured)
        const craftSec = secList.filter((a) => a.source === 'crafted' && !a.fractured)
        const hasLockAlready = craftSec.some((a) => a.metaCraft && a.optionId === `bench:${lockMetaId}`)
        const validBlockerOnly = nonCraftSec.length === 1 && blockerSet.has(nonCraftSec[0].groupId)
        const emptySecond = nonCraftSec.length === 0

        if (!emptySecond && !validBlockerOnly) {
          // Need to clear secondSide back to clean state
          if (hasLockAlready) {
            // Existing lock craft already protects firstSide -> direct Scouring clears secondSide + lock!
            runner.applyScouring(state)
            if (!firstOk()) return { done: false, brickedStage1: true }
            continue
          }
          const cleaned = clearSecondSideClean(runner, state, { firstSide, firstSideSpecs, secondSide, lockKind, lockMetaId, requiredMinLock, useEldritchUnbrick })
          if (cleaned.brickedStage1) return { done: false, brickedStage1: true }
          if (!cleaned.ok) continue
        }

        const curCraftSec = state[secondKey].filter((a) => a.source === 'crafted' && !a.fractured)
        const alreadyLocked = curCraftSec.some((a) => a.metaCraft && a.optionId === `bench:${lockMetaId}`)
        if (!alreadyLocked) {
          if (craftedAffixes(state).some((a) => !a.fractured)) {
            runner.applyBenchRemoveCrafted(state)
          }
          if (lockKind === 'matron-lock') runner.applyWildBristleMatronLockSuffix(state, requiredMinLock)
          else if (lockMetaId) runner.applyBenchMeta(state, lockMetaId)
        }

        runner.applyHarvestRemoveAddTag(state, harvestTag, harvestCost)
        if (!firstOk()) {
          return { done: false, brickedStage1: true }
        }
        if (
          stateMatchesSpec(state, targetSpec, runner.dataset).matched
          && (maxSecond - state[secondKey].filter((a) => a.source !== 'crafted').length) >= reqOpenAfter
          && (maxFirst - state[firstKey].length) >= reqOpenFirstAfter
        ) {
          if (craftedAffixes(state).some((a) => !a.fractured)) {
            runner.applyBenchRemoveCrafted(state)
          }
          if (
            (maxSecond - state[secondKey].length) >= reqOpenAfter
            && stateReadyForFinish(state, finish, runner.dataset)
          ) {
            return { done: true, brickedStage1: false }
          }
        }
        continue
      }

      const cleaned = clearSecondSideClean(runner, state, { firstSide, firstSideSpecs, secondSide, lockKind, lockMetaId, requiredMinLock, useEldritchUnbrick })
      if (cleaned.brickedStage1) return { done: false, brickedStage1: true }
      if (!cleaned.ok) continue

      if (craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      if (lockKind === 'matron-lock') runner.applyWildBristleMatronLockSuffix(state, requiredMinLock)
      else if (lockMetaId) runner.applyBenchMeta(state, lockMetaId)

      runner.applyHarvestRemoveAddTag(state, harvestTag, harvestCost)
      if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
        return { done: false, brickedStage1: true }
      }
      if (craftedAffixes(state).length > 0) {
        runner.applyBenchRemoveCrafted(state)
      }
      if (
        stateMatchesSpec(state, targetSpec, runner.dataset).matched
        && (maxSecond - state[secondKey].length) >= reqOpenAfter
        && (maxFirst - state[firstKey].length) >= reqOpenFirstAfter
        && stateReadyForFinish(state, finish, runner.dataset)
      ) {
        return { done: true, brickedStage1: false }
      }
    }
    return { done: false, brickedStage1: false }
  }

  if (stage2.mode === 'two-step-second-side') {
    const { step2a, step2b } = stage2
    let guard = 0
    while (guard++ < 50000) {
      const resA = executeStage2Inner(runner, state, { firstSide, firstSideSpecs, stage2: step2a, finish: null })
      if (resA.brickedStage1) return { done: false, brickedStage1: true }
      if (!resA.done) continue

      if (step2b.kind === 'veiled-exalt') {
        const { lockKind, lockMetaId, requiredMinLock = 3, specA, specB, blockCraft = null, reqOpenAfter = 0 } = step2b
        if (craftedAffixes(state).some((a) => !a.fractured)) {
          runner.applyBenchRemoveCrafted(state)
        }
        if (state[secondKey].length >= maxSecond) continue
        if (lockKind === 'matron-lock') runner.applyWildBristleMatronLockSuffix(state, requiredMinLock)
        else if (lockMetaId) runner.applyBenchMeta(state, lockMetaId)

        const vRes = runner.applyVeiledExaltedAndUnveil(state, secondSide, specB, blockCraft)
        if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
          return { done: false, brickedStage1: true }
        }
        if (craftedAffixes(state).some((a) => !a.fractured)) {
          runner.applyBenchRemoveCrafted(state)
        }
        if (
          vRes.hit
          && stateMatchesSpec(state, specA, runner.dataset).matched
          && (maxSecond - state[secondKey].length) >= reqOpenAfter
          && stateReadyForFinish(state, finish, runner.dataset)
        ) {
          return { done: true, brickedStage1: false }
        }
        if (vRes.chosenSide === firstSide && state[firstKey].length > firstSideSpecs.length) {
          return { done: false, brickedStage1: true }
        }
        continue
      }

      if (step2b.kind === 'slam') {
        const { specA, specB, slamKind, blockCraft = null, reqOpenAfter = 0, useEldritchAnnulRetry = false } = step2b
        // Short-circuit if Step 2a already rolled BOTH specA and specB cleanly!
        if (
          stateMatchesSpec(state, specA, runner.dataset).matched
          && stateMatchesSpec(state, specB, runner.dataset).matched
          && (maxSecond - state[secondKey].length) >= reqOpenAfter
          && stateReadyForFinish(state, finish, runner.dataset)
        ) {
          return { done: true, brickedStage1: false }
        }
        let slamGuard = 0
        while (slamGuard++ < 5000) {
          let appliedBlock = false
          // Strictly enforce PoE 1 slot cap: Bench Block + Slam requires >= 2 open slots on secondSide!
          if (
            blockCraft
            && runner.supportsBench
            && (maxSecond - state[secondKey].length) >= 2
            && craftedAffixes(state).length === 0
            && ![...state.prefixes, ...state.suffixes].some((a) => a.groupId === blockCraft.groupId)
          ) {
            runner.applyBenchCraftOption(state, blockCraft.modifier, blockCraft.option, blockCraft.cost)
            appliedBlock = true
          }

          if (slamKind === 'eldritch-exalted') {
            runner.applyEldritchDominance(state, secondSide)
            runner.applyEldritchExalt(state)
          } else {
            runner.applyExalt(state, slamKind === 'foulborn-exalted')
          }

          if (appliedBlock && craftedAffixes(state).length > 0) {
            runner.applyBenchRemoveCrafted(state)
          }

          if (
            stateMatchesSpec(state, specA, runner.dataset).matched
            && stateMatchesSpec(state, specB, runner.dataset).matched
            && (maxSecond - state[secondKey].length) >= reqOpenAfter
            && stateReadyForFinish(state, finish, runner.dataset)
          ) {
            return { done: true, brickedStage1: false }
          }

          if (useEldritchAnnulRetry && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, secondSide)
            runner.applyEldritchAnnul(state)
            if (stateMatchesSpec(state, specA, runner.dataset).matched && (maxSecond - state[secondKey].length) >= 1) {
              continue // Kept specA and opened slot -> retry slam directly!
            }
          }
          break // Restart Step 2a!
        }
        continue
      }
      throw new IllegalCraftActionError(`未知 Step 2b 动作: ${step2b.kind}`)
    }
    return { done: false, brickedStage1: false }
  }

  if (
    stage2.mode === 'locked-harvest'
    || stage2.mode === 'locked-harvest-more-likely'
    || stage2.mode === 'locked-harvest-less-likely'
    || stage2.mode === 'locked-veiled-chaos'
  ) {
    const {
      lockKind = 'bench-lock', // 'fractured-only' | 'bench-lock' | 'matron-lock'
      lockMetaId = null,
      requiredMinLock = 3,
      dynamicLockByFirstCount = null,
      harvestTag = null,
      harvestCost = null,
      targetSpecs = [],
      goalSpec = null,
      opportunisticBenchSpecs = [],
      veiledTarget = null,
      blockCraft = null,
      reqOpenAfter = 0,
      reqOpenFirstAfter = 0,
      resSwapPlan = null,
      useEldritchUnbrick = false
    } = stage2
    const hasOppBench = opportunisticBenchSpecs.length > 0
    const useGoalSpec = Boolean(goalSpec && hasActiveOptionalPools(goalSpec))
    const veiledList = Array.isArray(veiledTarget) ? veiledTarget.filter(Boolean) : (veiledTarget ? [veiledTarget] : [])

    const resolveActiveLock = () => {
      if (!dynamicLockByFirstCount) {
        return { lockKind, lockMetaId, requiredMinLock }
      }
      const curFirst = state[firstKey].length
      if (curFirst < maxFirst) {
        // 严守 3.30 铁律：未满 3 词态绝不调用荒野鬃毛母兽，仅使用局部锁（2D/1D）
        if (curFirst <= 1 && dynamicLockByFirstCount.lock1MetaId) {
          return { lockKind: 'bench-lock', lockMetaId: dynamicLockByFirstCount.lock1MetaId, requiredMinLock: 1 }
        }
        return {
          lockKind: 'bench-lock',
          lockMetaId: dynamicLockByFirstCount.lowLockMetaId || lockMetaId,
          requiredMinLock: Math.min(2, curFirst)
        }
      }
      // 满 3 词态切换至全量锁或荒野鬃毛母兽
      return {
        lockKind: dynamicLockByFirstCount.fullLockKind || lockKind,
        lockMetaId: dynamicLockByFirstCount.fullLockMetaId || lockMetaId,
        requiredMinLock: dynamicLockByFirstCount.fullRequiredMinLock || 3
      }
    }

    let guard = 0
    while (guard++ < 100000) {
      if (lockKind !== 'fractured-only' && craftedAffixes(state).some((a) => !a.fractured)) {
        runner.applyBenchRemoveCrafted(state)
      }
      // P0-1: If Stage 2 requires an open slot on firstSide (e.g. R7 Stygian Vise 2S + bench 3rd S),
      // unbrick any random junk that landed on firstSide BEFORE paying another 2D lock!
      if (lockKind !== 'fractured-only' && reqOpenFirstAfter > 0 && state[firstKey].length > maxFirst - reqOpenFirstAfter) {
        if (craftedAffixes(state).some((a) => a.affixType === firstSide)) {
          runner.applyBenchRemoveCrafted(state)
        }
        let unbrickFirstGuard = 0
        while (state[firstKey].length > maxFirst - reqOpenFirstAfter && unbrickFirstGuard++ < 10) {
          if (useEldritchUnbrick && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, firstSide)
            runner.applyEldritchAnnul(state)
            if (!firstOk()) {
              return { done: false, brickedStage1: true }
            }
          } else {
            runner.applyAnnulment(state)
            if (!firstOk()) {
              return { done: false, brickedStage1: true }
            }
          }
        }
        if (state[firstKey].length > maxFirst - reqOpenFirstAfter) {
          return { done: false, brickedStage1: true }
        }
      }

      // Ensure open slot on secondSide to apply lock (if lock needed!)
      if (lockKind !== 'fractured-only' && state[secondKey].length >= maxSecond) {
        if (craftedAffixes(state).some((a) => a.affixType === secondSide)) {
          runner.applyBenchRemoveCrafted(state)
        }
        // P1-1: Loop annulments while secondSide remains full (e.g. if annul removes a firstSide junk mod)
        let unbrickGuard = 0
        while (state[secondKey].length >= maxSecond && unbrickGuard++ < 10) {
          if (useEldritchUnbrick && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, secondSide)
            runner.applyEldritchAnnul(state)
          } else {
            runner.applyAnnulment(state)
            if (!firstOk()) {
              return { done: false, brickedStage1: true }
            }
          }
        }
        if (state[secondKey].length >= maxSecond) {
          return { done: false, brickedStage1: true }
        }
      }

      // Apply lock (supports dynamic 2D -> 4D / Matron switching!)
      const activeLock = resolveActiveLock()
      if (activeLock.lockKind === 'matron-lock') {
        runner.applyWildBristleMatronLockSuffix(state, activeLock.requiredMinLock)
      } else if (activeLock.lockKind === 'bench-lock' && activeLock.lockMetaId) {
        runner.applyBenchMeta(state, activeLock.lockMetaId)
      }

      const firstSlotsOk = () => (maxFirst - state[firstKey].length) >= reqOpenFirstAfter
      const secondSlotsOk = () => (maxSecond - state[secondKey].length) >= reqOpenAfter
      const tryRescueOpenSlots = () => {
        const lackFirst = !firstSlotsOk()
        const lackSecond = !secondSlotsOk()
        if (!lackFirst && !lackSecond) return { bricked: false, acted: false }
        if (useEldritchUnbrick && runner.supportsEldritch && (lackFirst !== lackSecond)) {
          const lackSide = lackSecond ? secondSide : firstSide
          runner.applyEldritchDominance(state, lackSide)
          runner.applyEldritchAnnul(state)
          if (!firstOk()) {
            return { bricked: true, acted: true }
          }
          return { bricked: false, acted: true }
        }
        runner.applyAnnulment(state)
        if (!firstOk()) {
          return { bricked: true, acted: true }
        }
        return { bricked: false, acted: true }
      }

      if (stage2.mode === 'locked-harvest' || stage2.mode === 'locked-harvest-more-likely' || stage2.mode === 'locked-harvest-less-likely') {
        if (stage2.mode === 'locked-harvest') {
          runner.applyHarvestReforgeTag(state, harvestTag, harvestCost)
        } else {
          runner.applyHarvestReforgeTendency(state, stage2.mode === 'locked-harvest-more-likely' ? 'more' : 'less', harvestCost)
        }
        if (!firstOk()) {
          return { done: false, brickedStage1: true }
        }
        const checkHarvest = () => {
          if (useGoalSpec) {
            const ev = evaluateGoalSpec(state, goalSpec, runner.dataset, {
              resSwapPlan,
              allowOpportunisticBench: hasOppBench,
              opportunisticBenchSpecs,
              reqOpenP: secondSide === 'prefix' ? reqOpenAfter : reqOpenFirstAfter,
              reqOpenS: secondSide === 'suffix' ? reqOpenAfter : reqOpenFirstAfter,
              maxP: runner.maxP,
              maxS: runner.maxS
            })
            if (!ev.matched) return { ok: false, ready: false }
            if (!hasOppBench && !stateReadyForFinish(state, finish, runner.dataset)) return { ok: false, ready: false }
            return {
              ok: true,
              ready: ev.ready,
              swapSibling: ev.swapSibling,
              swapAffix: ev.swapAffix
            }
          }
          if (hasOppBench) {
            return evalOpportunisticTargets(
              state,
              targetSpecs,
              opportunisticBenchSpecs,
              secondSide === 'prefix' ? reqOpenAfter : reqOpenFirstAfter,
              secondSide === 'suffix' ? reqOpenAfter : reqOpenFirstAfter,
              runner,
              resSwapPlan
            )
          }
          const m = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
          if (!m.matched || !stateReadyForFinish(state, finish, runner.dataset)) return { ok: false, ready: false }
          return {
            ok: true,
            ready: secondSlotsOk() && firstSlotsOk(),
            swapSibling: m.swapSibling,
            swapAffix: m.swapAffix
          }
        }
        const cur = checkHarvest()
        if (!cur.ok) continue
        if (cur.ready) {
          applyResSwapIfNeeded(runner, state, resSwapPlan, cur.swapSibling, cur.swapAffix)
          return { done: true, brickedStage1: false }
        }
        const rescue = tryRescueOpenSlots()
        if (rescue.bricked) return { done: false, brickedStage1: true }
        if (rescue.acted) {
          const rec = checkHarvest()
          if (rec.ok && rec.ready) {
            applyResSwapIfNeeded(runner, state, resSwapPlan, rec.swapSibling, rec.swapAffix)
            return { done: true, brickedStage1: false }
          }
        }
      } else {
        // locked-veiled-chaos
        const res = runner.applyVeiledChaosAndUnveil(state, secondSide, veiledTarget, blockCraft)
        if (res.blocked && craftedAffixes(state).some((a) => !a.fractured) && (res.hit || lockKind !== 'fractured-only')) {
          runner.applyBenchRemoveCrafted(state)
        }
        if (!firstOk()) {
          return { done: false, brickedStage1: true }
        }
        if (!res.hit) {
          if (
            lockKind !== 'fractured-only'
            && !dynamicLockByFirstCount
            && res.chosenSide === firstSide
            && state[firstKey].length > expectedFirstCount
          ) {
            return { done: false, brickedStage1: true }
          }
          continue
        }
        if (secondSlotsOk() && firstSlotsOk() && stateReadyForFinish(state, finish, runner.dataset)) {
          return { done: true, brickedStage1: false }
        }
        const rescue = tryRescueOpenSlots()
        if (rescue.bricked) return { done: false, brickedStage1: true }
        if (rescue.acted) {
          const veiledStillHit = veiledList.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)
          if (veiledStillHit && secondSlotsOk() && firstSlotsOk() && stateReadyForFinish(state, finish, runner.dataset)) {
            return { done: true, brickedStage1: false }
          }
        }
      }
    }
    return { done: false, brickedStage1: false }
  }

  throw new IllegalCraftActionError(`未知第二侧策略模式: ${stage2.mode}`)
}

function executeTwoSideStagedPolicy(runner, state, policy, maxIter = 100000, { bubbleBrickWithoutStage1 = false } = {}) {
  const {
    firstSide,
    firstSideSpecs = [],
    firstSideGoalSpec = null,
    stage1Policy,
    stage2,
    finish = null
  } = policy

  for (let outer = 0; outer < maxIter; outer += 1) {
    if (outer > 0) {
      resetStateForPolicy(runner, state, stage1Policy)
    }
    if (stage1Policy) {
      executePolicyNode(runner, state, stage1Policy, false)
    }
    const res = executeStage2Inner(runner, state, { firstSide, firstSideSpecs, firstSideGoalSpec, stage2, finish })
    if (res.done) {
      applyFinishStep(runner, state, finish)
      return state
    }
    if (res.brickedStage1 && !stage1Policy && bubbleBrickWithoutStage1) {
      return { __brickedOuter: true }
    }
  }
  throw new IllegalCraftActionError('两阶段策略超过最大外层重试次数')
}

function executeAwakenerMergePolicy(runner, state, policy, maxIter = 50000) {
  const { recSpec, donSpec, stage0Costs = [], postMergePolicy = null, finish = null } = policy
  for (let attempt = 0; attempt < maxIter; attempt += 1) {
    // Execute Awakener's Orb merge: consumes prep + Awakener's Orb, guarantees recSpec + donSpec + 2..4 random affixes!
    runner.chargeCostList(stage0Costs)
    state.rarity = 'rare'
    state.prefixes = []
    state.suffixes = []
    state.eldritchTiers = { exarch: 0, eater: 0 }
    state.eldritchDominance = null
    state.influences = [...new Set([...(recSpec.influences ?? []), ...(donSpec.influences ?? [])])].slice(0, 2)
    const addFixed = (spec) => {
      const af = makeLightSimAffix(spec.modifier, spec.requiredTier || spec.modifier.tiers[0], {
        source: spec.influences?.[0] || 'natural'
      })
      state[spec.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(af)
    }
    addFixed(recSpec)
    addFixed(donSpec)
    const targetTotal = rollAffixCount('rare', runner.rng, runner.maxTotal)
    const pool = runner.mainPool(['natural', ...state.influences], runner.itemLevel, false)
    while (state.prefixes.length + state.suffixes.length < targetTotal) {
      if (!runner.addOneFromCompiled(pool, state)) break
    }
    rebuildMetaState(state)
    if (postMergePolicy) {
      if (postMergePolicy.kind === 'two-side-staged' && !postMergePolicy.stage1Policy) {
        const res = executeTwoSideStagedPolicy(runner, state, postMergePolicy, 100000, { bubbleBrickWithoutStage1: true })
        if (res && res.__brickedOuter) {
          continue // Bricked inherited Awakener mod -> genuinely re-run Awakener's Orb merge!
        }
        return state
      }
      return executePolicyNode(runner, state, postMergePolicy, true)
    }
    if (finish) applyFinishStep(runner, state, finish)
    return state
  }
  throw new IllegalCraftActionError('觉醒者之石合装外层重试超时')
}

function executeSelfFracturePolicy(runner, state, policy, maxIter = 50000) {
  const { targetSpec, cleanBaseChaos = 0, prepPolicy = null, exactFourModRare = false, postFracturePolicy = null } = policy
  for (let attempt = 0; attempt < maxIter; attempt += 1) {
    // Every fracturing attempt starts on a fresh clean base (failed fractures permanently brick & scrap the base!)
    if (cleanBaseChaos > 0) {
      runner.totalChaos += cleanBaseChaos
    }
    state.rarity = 'normal'
    state.prefixes = []
    state.suffixes = []
    state.influences = []
    state.eldritchTiers = { exarch: 0, eater: 0 }
    state.eldritchDominance = null
    rebuildMetaState(state)

    if (prepPolicy) {
      executePolicyNode(runner, state, prepPolicy, false)
    } else {
      throw new IllegalCraftActionError('自制破溃策略缺少前置 4 词准备步骤')
    }

    // P1-3b: Legally pad to exact 4 mods on rare item before Fracturing Orb!
    // (1-mod magic is augmented to 2-mod BEFORE Regal in executeAltAugRegalPolicy;
    //  here 3-mod rare uses the cheapest real bench craft on benchable bases, or Exalted Orb on Jewels!)
    if (exactFourModRare) {
      while (state.prefixes.length + state.suffixes.length < 3) {
        runner.applyExalt(state, false)
      }
      if (state.prefixes.length + state.suffixes.length === 3) {
        if (runner.supportsBench) {
          const occupied = new Set([...state.prefixes, ...state.suffixes].map((a) => a.groupId))
          const cands = listCandidateBlockingBenchCrafts(runner.dataset, runner.base, runner.itemLevel, occupied, runner.priceMap)
            .filter((c) => {
              const sideKey = c.affixType === 'prefix' ? 'prefixes' : 'suffixes'
              return state[sideKey].length < runner.base.maxAffixes[c.affixType]
            })
            .sort((a, b) => a.chaosCost - b.chaosCost)
          if (cands.length > 0) {
            const pick = cands[0]
            runner.applyBenchCraftOption(state, pick.modifier, pick.option, pick.cost)
          } else {
            runner.applyExalt(state, false)
          }
        } else {
          runner.applyExalt(state, false)
        }
      }
    }

    const fracturedAffix = runner.applyFracturingOrb(state)
    if (affixSatisfiesTargetSpec(fracturedAffix, targetSpec, runner.dataset)) {
      if (postFracturePolicy) {
        if (
          postFracturePolicy.kind === 'two-side-staged'
          && !postFracturePolicy.stage1Policy
          && craftedAffixes(state).some((a) => !a.fractured)
        ) {
          runner.applyBenchRemoveCrafted(state)
        }
        return executePolicyNode(runner, state, postFracturePolicy, true)
      }
      return state
    }
  }
  throw new IllegalCraftActionError('自制破溃宝珠循环超时')
}

function buildRecombinatorDonor(runner, prepPolicy, policyBaseChaos) {
  // 独立从 variant + baseCostOverrides 核验每件重铸供体底材成本，杜绝 planner 与 MC 同谋按低价白嫖势力底/高价白底！
  const independent = resolveRecombinatorBaseUnitChaos(
    runner.base,
    runner.itemLevel,
    runner.baseCostOverrides || {},
    runner.variant
  )
  const effectiveBaseChaos = runner.baseCostOverrides
    ? independent.unitChaos
    : Math.max(Number(policyBaseChaos) || 0, independent.unitChaos)
  const prepSelfManagesBase = prepPolicy?.kind === 'recombine-unpredictable' || prepPolicy?.kind === 'recombine-predictable'
  if (!prepSelfManagesBase && effectiveBaseChaos > 0) {
    runner.totalChaos += effectiveBaseChaos
  }
  const donorState = createInitialSimState(runner.dataset, runner.variant)
  executePolicyNode(runner, donorState, prepPolicy, false)
  // 3.30.0 重铸台严格禁止普通（白装）放入，若异常产出白装立即报错
  if (donorState.rarity === 'normal') {
    throw new IllegalCraftActionError('重铸台胚子为普通白装，违反 3.30.0 重铸台准入规则')
  }
  return {
    baseId: runner.base.id,
    base: runner.base,
    itemLevel: runner.itemLevel,
    variant: runner.variant,
    state: donorState
  }
}

function recombineOutputSatisfies(state, policy, dataset, maxP, maxS) {
  const { targetSpecs = [], goalSpec = null, reqOpenP = 0, reqOpenS = 0, opportunisticBenchSpecs = [] } = policy
  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    const ev = evaluateGoalSpec(state, goalSpec, dataset, {
      allowOpportunisticBench: opportunisticBenchSpecs.length > 0,
      opportunisticBenchSpecs,
      reqOpenP,
      reqOpenS,
      maxP,
      maxS
    })
    return ev.matched && ev.ready
  }
  const all = [...state.prefixes, ...state.suffixes]
  const missing = targetSpecs.filter((spec) => !all.some((af) => affixSatisfiesTargetSpec(af, spec, dataset)))
  if (missing.length === 0) {
    return state.prefixes.length + reqOpenP <= maxP && state.suffixes.length + reqOpenS <= maxS
  }
  if (missing.length === 1 && opportunisticBenchSpecs.includes(missing[0])) {
    const m = missing[0]
    const occupied = new Set(all.map((a) => a.groupId))
    if (occupied.has(m.groupId)) return false
    const needP = reqOpenP + (m.affixType === 'prefix' ? 1 : 0)
    const needS = reqOpenS + (m.affixType === 'suffix' ? 1 : 0)
    return state.prefixes.length + needP <= maxP && state.suffixes.length + needS <= maxS
  }
  return false
}

function applyExclusivePaddingToDonor(runner, item, padPlan) {
  if (!padPlan || !item?.state) return
  const st = item.state
  if (craftedAffixes(st).filter((a) => !a.fractured).length > 0) {
    runner.applyBenchRemoveCrafted(st)
  }
  const limP = st.rarity === 'magic' ? 1 : runner.maxP
  const limS = st.rarity === 'magic' ? 1 : runner.maxS
  const occupied = new Set([...st.prefixes, ...st.suffixes].map((a) => a.groupId))
  const availPads = (padPlan.pads || []).filter((p) => p && !occupied.has(p.groupId))
  const openP = Math.max(0, limP - st.prefixes.length)
  const openS = Math.max(0, limS - st.suffixes.length)

  const pickPads = (limit, remP, remS) => {
    const chosen = []
    const usedG = new Set(occupied)
    let pLeft = remP
    let sLeft = remS
    for (const pad of availPads) {
      if (chosen.length >= limit) break
      if (usedG.has(pad.groupId)) continue
      if (pad.affixType === 'prefix' && pLeft > 0) {
        chosen.push(pad)
        usedG.add(pad.groupId)
        pLeft -= 1
      } else if (pad.affixType === 'suffix' && sLeft > 0) {
        chosen.push(pad)
        usedG.add(pad.groupId)
        sLeft -= 1
      }
    }
    return chosen
  }

  if (padPlan.useMultimod && st.rarity === 'rare' && openS >= 1 && !occupied.has('bench-meta:multimod') && !occupied.has('ItemGenerationCanHaveMultipleCraftedMods')) {
    const mmChosen = pickPads(2, openP, openS - 1)
    if (mmChosen.length >= 2 || (padPlan.allowSingleWithMultimod && mmChosen.length >= 1)) {
      runner.applyBenchMeta(st, 'multimod')
      for (const pad of mmChosen) {
        runner.applyBenchCraftOption(st, pad.modifier, pad.option, pad.cost)
      }
      return
    }
  }
  const single = pickPads(1, openP, openS)
  for (const pad of single) {
    runner.applyBenchCraftOption(st, pad.modifier, pad.option, pad.cost)
  }
}

function executeRecombineUnpredictablePolicy(runner, state, policy, maxIter = null) {
  const effectiveMaxIter = resolveAdaptiveMaxIter(maxIter, policy?.expectedAttempts, 50000, 2000000)
  const {
    baseChaosPerDonor = 0,
    dustPer10kChaos = 0,
    goldPer10kChaos = 0,
    prepA,
    prepB,
    specsA = [],
    specsB = [],
    goalSpecA = null,
    goalSpecB = null,
    exclusivePadding = null,
    reuseEnabled = false,
    primarySide = null,
    minSideForReuseA = 0,
    minSideForReuseB = 0,
    specsC = null,
    pairCWith = null,
    minSideForReuseC = 0
  } = policy

  let cachedA = null
  let cachedB = null
  let cachedC = null

  for (let attempt = 0; attempt < effectiveMaxIter; attempt += 1) {
    let itemA
    let itemB
    if (cachedC && pairCWith === 'B') {
      itemA = cachedC
      itemB = buildRecombinatorDonor(runner, prepB, baseChaosPerDonor)
    } else if (cachedC && pairCWith === 'A') {
      itemA = buildRecombinatorDonor(runner, prepA, baseChaosPerDonor)
      itemB = cachedC
    } else {
      itemA = cachedA || buildRecombinatorDonor(runner, prepA, baseChaosPerDonor)
      itemB = cachedB || buildRecombinatorDonor(runner, prepB, baseChaosPerDonor)
    }
    cachedA = null
    cachedB = null
    cachedC = null

    if (exclusivePadding) {
      if (exclusivePadding.donorA) applyExclusivePaddingToDonor(runner, itemA, exclusivePadding.donorA)
      if (exclusivePadding.donorB) applyExclusivePaddingToDonor(runner, itemB, exclusivePadding.donorB)
    }

    runner.actionsTaken += 1
    const res = executeUnpredictableRecombine(runner.dataset, itemA, itemB, runner.rng)
    if (!res.ok) {
      throw new IllegalCraftActionError(`不可预测重铸台执行失败: ${res.error}`)
    }
    runner.chargeRecombinatorFee(res.fee, { dustPer10kChaos, goldPer10kChaos })

    const outState = res.state
    const checkState = exclusivePadding
      ? {
          ...outState,
          prefixes: outState.prefixes.filter((a) => a.source !== 'crafted'),
          suffixes: outState.suffixes.filter((a) => a.source !== 'crafted')
        }
      : outState
    if (recombineOutputSatisfies(checkState, policy, runner.dataset, runner.maxP, runner.maxS)) {
      state.rarity = outState.rarity
      state.prefixes = outState.prefixes
      state.suffixes = outState.suffixes
      state.influences = [...(outState.influences ?? [])]
      state.eldritchTiers = { exarch: 0, eater: 0 }
      state.eldritchDominance = null
      rebuildMetaState(state)
      if (exclusivePadding && craftedAffixes(state).filter((a) => !a.fractured).length > 0) {
        runner.applyBenchRemoveCrafted(state)
      }
      return state
    }

    if (reuseEnabled && ['magic', 'rare'].includes(outState.rarity)) {
      const natP = exclusivePadding ? outState.prefixes.filter((a) => a.source !== 'crafted') : outState.prefixes
      const natS = exclusivePadding ? outState.suffixes.filter((a) => a.source !== 'crafted') : outState.suffixes
      const all = [...natP, ...natS]
      const sideLen = primarySide === 'prefix'
        ? natP.length
        : (primarySide === 'suffix' ? natS.length : all.length)
      const keepA = goalSpecA
        ? evaluateGoalSpec({ ...outState, prefixes: natP, suffixes: natS }, goalSpecA, runner.dataset).matched
        : specsA.every((spec) => all.some((af) => affixSatisfiesTargetSpec(af, spec, runner.dataset)))
      const keepB = goalSpecB
        ? evaluateGoalSpec({ ...outState, prefixes: natP, suffixes: natS }, goalSpecB, runner.dataset).matched
        : specsB.every((spec) => all.some((af) => affixSatisfiesTargetSpec(af, spec, runner.dataset)))
      const keepC = Array.isArray(specsC) && specsC.length > 0
        ? specsC.every((spec) => all.some((af) => affixSatisfiesTargetSpec(af, spec, runner.dataset)))
        : false
      if (keepA && sideLen >= minSideForReuseA) {
        cachedA = {
          baseId: res.baseId,
          base: runner.base,
          itemLevel: res.itemLevel,
          variant: res.variant,
          state: outState
        }
      } else if (keepB && sideLen >= minSideForReuseB) {
        cachedB = {
          baseId: res.baseId,
          base: runner.base,
          itemLevel: res.itemLevel,
          variant: res.variant,
          state: outState
        }
      } else if (keepC && sideLen >= minSideForReuseC) {
        cachedC = {
          baseId: res.baseId,
          base: runner.base,
          itemLevel: res.itemLevel,
          variant: res.variant,
          state: outState
        }
      }
    }
  }
  throw new SimulationTruncatedError(`重铸台随机合成循环超时 (${effectiveMaxIter})`)
}

function executeRecombineHybridFracturedPolicy(runner, state, policy, maxIter = null) {
  const effectiveMaxIter = resolveAdaptiveMaxIter(maxIter, policy?.expectedAttempts, 50000, 1000000)
  const {
    firstSide = 'prefix',
    targetSpecs = [],
    sharedSpec = null,
    useAug = true,
    cleanDonorPolicy = null,
    dustPer10kChaos = 0,
    goldPer10kChaos = 0,
    fracturedReplacement = null
  } = policy

  if (!cleanDonorPolicy || !sharedSpec || !fracturedReplacement) {
    throw new IllegalCraftActionError('混合破裂重铸策略缺少必要参数')
  }
  const hasInitialFractured = [...(state.prefixes || []), ...(state.suffixes || [])].some((a) => a.fractured)
  if (!hasInitialFractured) {
    throw new IllegalCraftActionError('混合破裂重铸起手状态缺少破裂词缀')
  }

  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const firstKey = firstSide === 'prefix' ? 'prefixes' : 'suffixes'
  const secondKey = firstSide === 'prefix' ? 'suffixes' : 'prefixes'
  // 复用干净白底子 runner（共享预编译词池与价格缓存，避免每次重铸重复编译词池）
  if (!runner._cachedCleanRunner) {
    runner._cachedCleanRunner = new GroundTruthCraftRunner({
      dataset: runner.dataset,
      base: runner.base,
      itemLevel: runner.itemLevel,
      variant: normalVariant,
      priceMap: runner.priceMap,
      rng: runner.rng,
      baseCostOverrides: runner.baseCostOverrides
    })
  }
  const cleanRunner = runner._cachedCleanRunner
  const mergeSubRunner = (sub) => {
    runner.totalChaos += sub.totalChaos
    runner.totalGold += sub.totalGold
    runner.totalDust += sub.totalDust
    runner.actionsTaken += sub.actionsTaken
    for (const [k, v] of sub.resourceTotals.entries()) {
      runner.resourceTotals.set(k, (runner.resourceTotals.get(k) || 0) + v)
    }
    sub.totalChaos = 0
    sub.totalGold = 0
    sub.totalDust = 0
    sub.actionsTaken = 0
    sub.resourceTotals.clear()
  }
  const makeCleanRunner = () => {
    cleanRunner.totalChaos = 0
    cleanRunner.totalGold = 0
    cleanRunner.totalDust = 0
    cleanRunner.actionsTaken = 0
    cleanRunner.resourceTotals.clear()
    return cleanRunner
  }

  const acquireReplacementFracturedBase = () => {
    if (fracturedReplacement.mode === 'self-fracture') {
      const sub = makeCleanRunner()
      const freshState = createInitialSimState(runner.dataset, normalVariant)
      executeSelfFracturePolicy(sub, freshState, {
        ...fracturedReplacement.selfFractureMeta,
        postFracturePolicy: null
      })
      mergeSubRunner(sub)
      return freshState
    }
    if (fracturedReplacement.mode === 'buy') {
      const tierId = fracturedReplacement.fracturedTierId || runner.variant?.fracturedTierId
      const overrideVal = Number(runner.baseCostOverrides?.fracturedBaseByTierId?.[tierId])
      const policyVal = Number(fracturedReplacement.unitChaos)
      const effectiveCost = Number.isFinite(overrideVal) && overrideVal > 0 ? overrideVal : policyVal
      if (!(effectiveCost > 0)) {
        throw new IllegalCraftActionError('混合破裂重铸直购补货破裂底单价必须大于 0')
      }
      runner.totalChaos += effectiveCost
      const baseResId = `base:${runner.base.id}:fractured:${tierId}`
      runner.resourceTotals.set(baseResId, (runner.resourceTotals.get(baseResId) || 0) + 1)
      return createInitialSimState(runner.dataset, runner.variant)
    }
    throw new IllegalCraftActionError(`未知的破裂底补货模式: ${fracturedReplacement.mode}`)
  }

  const rollSharedModOnFractured = (fracState) => {
    if (fracState.rarity === 'rare') {
      runner.applyScouring(fracState)
    }
    if (fracState.rarity !== 'magic') {
      throw new IllegalCraftActionError(`单破裂底材重铸后应为魔法品质，当前为 ${fracState.rarity}`)
    }
    // Exact O(1) geometric-jump sampling on 1-fractured magic item (mathematically 100% identical to Scour -> Aug / Alt+Aug)
    const pool = runner.mainPool()
    const fracAffix = [...fracState.prefixes, ...fracState.suffixes].find((a) => a.fractured)
    const sideEntries = firstSide === 'prefix' ? pool.prefixEntries : pool.suffixEntries
    const fracKey = fracAffix?.groupId || 'none'
    const fracCacheKey = `fracSide:${firstSide}:${fracKey}:${sharedSpec.goalId}:${sharedSpec.minTierId}`
    let fracCached = runner._specHitCache.get(fracCacheKey)
    if (!fracCached) {
      let sideTotalW = 0
      const hitEntries = []
      let hitW = 0
      for (let i = 0; i < sideEntries.length; i += 1) {
        const e = sideEntries[i]
        if (fracAffix && e.groupId === fracAffix.groupId) continue
        sideTotalW += e.weight
        if (entrySatisfiesTargetSpec(e.modifier, e.tier, sharedSpec)) {
          hitEntries.push(e)
          hitW += e.weight
        }
      }
      const hitCumW = new Float64Array(hitEntries.length)
      let acc = 0
      for (let i = 0; i < hitEntries.length; i += 1) {
        acc += hitEntries[i].weight
        hitCumW[i] = acc
      }
      fracCached = { sideTotalW, hitEntries, hitW, hitCumW }
      runner._specHitCache.set(fracCacheKey, fracCached)
    }
    const { sideTotalW, hitW } = fracCached
    if (!(hitW > 0) || !(sideTotalW > 0)) {
      throw new IllegalCraftActionError(`破裂底材词池中无法洗出共享词缀 ${sharedSpec.name || sharedSpec.goalId}`)
    }
    const pHit = hitW / sideTotalW
    let altsUsed = 0
    let augsUsed = 0
    if (useAug) {
      augsUsed += 1
      if (runner.rng() >= pHit) {
        const failAlts = sampleGeometricFailures(pHit, runner.rng)
        altsUsed = failAlts + 1
        augsUsed += sampleBinomialCount(altsUsed, 0.5, runner.rng)
      }
    } else {
      altsUsed = sampleGeometricFailures(0.5 * pHit, runner.rng) + 1
    }
    if (altsUsed > 0) {
      runner.actionsTaken += altsUsed
      runner.charge('currency:alteration', '改造石', altsUsed)
    }
    if (augsUsed > 0) {
      runner.actionsTaken += augsUsed
      runner.charge('currency:augmentation', '增幅石', augsUsed)
    }
    const winEntry = pickFromHitBucket(fracCached, runner.rng)
    if (!winEntry) {
      throw new IllegalCraftActionError('无法从破裂底词池抽取共享目标词缀')
    }
    fracState[firstKey] = [makeLightSimAffix(winEntry.modifier, winEntry.tier)]
    rebuildMetaState(fracState)
    return fracState
  }

  let cachedFracState = state
  let cachedCleanA = null

  for (let attempt = 0; attempt < effectiveMaxIter; attempt += 1) {
    // 1) 制备胚子 B：破裂底材 + 1 条共享自然词缀（若上一轮选中白底导致破裂底毁灭，则真实重买/自敲补货！）
    const fracState = cachedFracState || acquireReplacementFracturedBase()
    cachedFracState = null
    rollSharedModOnFractured(fracState)
    const itemB = {
      baseId: runner.base.id,
      base: runner.base,
      itemLevel: runner.itemLevel,
      variant: runner.variant,
      state: fracState
    }

    // 2) 制备胚子 A：普通白底纯净 3 词胚子（若上一轮选白底恰好保全完整纯净 3 词则直接复用）
    let itemA
    if (cachedCleanA) {
      itemA = cachedCleanA
      cachedCleanA = null
    } else {
      const sub = makeCleanRunner()
      const cleanState = createInitialSimState(runner.dataset, normalVariant)
      executePolicyNode(sub, cleanState, cleanDonorPolicy, false)
      mergeSubRunner(sub)
      if (cleanState.rarity === 'normal') {
        throw new IllegalCraftActionError('混合破裂重铸的白底供体异常产出白装')
      }
      itemA = {
        baseId: runner.base.id,
        base: runner.base,
        itemLevel: runner.itemLevel,
        variant: normalVariant,
        state: cleanState
      }
    }

    // 3) 真实执行 PoE 1 3.30.0 不可预测重铸（50/50 选底 + 词池抽词）
    runner.actionsTaken += 1
    const res = executeUnpredictableRecombine(runner.dataset, itemA, itemB, runner.rng)
    if (!res.ok) {
      throw new IllegalCraftActionError(`混合破裂重铸执行失败: ${res.error}`)
    }
    runner.chargeRecombinatorFee(res.fee, { dustPer10kChaos, goldPer10kChaos })

    const outState = res.state
    const outHasFrac = [...outState.prefixes, ...outState.suffixes].some((a) => a.fractured)
    const outHasAllTargets = targetSpecs.every((sp) => stateMatchesSpec(outState, sp, runner.dataset).matched)

    if (res.chosenSide === 'B' && outHasFrac && outHasAllTargets) {
      // 胜出：选中破裂底（50%）且完整保留 3 条目标词缀（30%）-> 15%
      state.rarity = outState.rarity
      state.prefixes = outState.prefixes
      state.suffixes = outState.suffixes
      state.influences = [...(outState.influences ?? [])]
      state.eldritchTiers = { exarch: 0, eater: 0 }
    state.eldritchDominance = null
      rebuildMetaState(state)
      return state
    }

    if (res.chosenSide === 'B' && outHasFrac) {
      // 选中破裂底但未齐 3 词（35%）：破裂底 100% 留存，下一轮仅需降蓝重洗共享词缀
      cachedFracState = outState
    } else if (
      res.chosenSide === 'A'
      && !outHasFrac
      && outHasAllTargets
      && outState[firstKey].length === 3
      && outState[secondKey].length === 0
    ) {
      // 选中白底（50%）破裂底彻底毁灭！但白底恰好完整保全纯净 3 词（15%），可复用白底 3 词并真实补货新破裂底
      cachedCleanA = {
        baseId: res.baseId,
        base: runner.base,
        itemLevel: res.itemLevel,
        variant: normalVariant,
        state: outState
      }
    }
    // 否则（35% 选白底且未齐 3 词）：双底材皆毁，下一轮重制纯净 3 词 + 真实补货新破裂底
  }
  throw new SimulationTruncatedError(`混合破裂重铸循环超时 (${effectiveMaxIter})`)
}

function executeRecombinePredictablePolicy(runner, state, policy, maxIter = null) {
  const effectiveMaxIter = resolveAdaptiveMaxIter(maxIter, policy?.expectedAttempts, 50000, 2000000)
  const {
    baseChaosPerDonor = 0,
    dustPer10kChaos = 0,
    goldPer10kChaos = 0,
    prepA,
    prepB,
    specsA = [],
    specsB = []
  } = policy

  for (let attempt = 0; attempt < effectiveMaxIter; attempt += 1) {
    const itemA = buildRecombinatorDonor(runner, prepA, baseChaosPerDonor)
    const itemB = buildRecombinatorDonor(runner, prepB, baseChaosPerDonor)

    const selectedKeys = []
    const pickKeys = (item, specs, sideTag) => {
      const used = new Set()
      for (const spec of specs) {
        const listKey = spec.affixType === 'prefix' ? 'prefixes' : 'suffixes'
        const list = item.state[listKey] || []
        const idx = list.findIndex((af, i) => !used.has(`${listKey}:${i}`) && affixSatisfiesTargetSpec(af, spec, runner.dataset))
        if (idx < 0) {
          throw new IllegalCraftActionError(`可预测重铸胚子 ${sideTag} 缺失目标词缀 ${spec.name}`)
        }
        used.add(`${listKey}:${idx}`)
        selectedKeys.push(buildAffixKey(sideTag, spec.affixType, idx, list[idx]))
      }
    }
    pickKeys(itemA, specsA, 'A')
    pickKeys(itemB, specsB, 'B')

    runner.actionsTaken += 1
    const res = executePredictableRecombine(runner.dataset, itemA, itemB, selectedKeys, runner.rng)
    if (!res.ok) {
      throw new IllegalCraftActionError(`可预测重铸台执行失败: ${res.error}`)
    }
    runner.chargeRecombinatorFee(res.fee, { dustPer10kChaos, goldPer10kChaos })

    if (res.succeeded && !res.destroyed && res.state) {
      state.rarity = res.state.rarity
      state.prefixes = res.state.prefixes
      state.suffixes = res.state.suffixes
      state.influences = [...(res.state.influences ?? [])]
      state.eldritchTiers = { exarch: 0, eater: 0 }
    state.eldritchDominance = null
      rebuildMetaState(state)
      return state
    }
    // 失败双毁：两件输入胚子同时销毁，继续下一轮从白底重新制备
  }
  throw new SimulationTruncatedError(`重铸台可预测合成循环超时 (${effectiveMaxIter})`)
}

function executeSameSideVeiledPolicy(runner, state, policy, maxIter = 50000) {
  const {
    targetSide,
    natTargets = [],
    natGoalSpec = null,
    veiledTarget,
    prepPolicy = null,
    lockKind = 'none',
    lockMetaId = null,
    blockCraft = null,
    reqOpenTargetAfter = 0,
    reqOpenOppAfter = 0,
    useEldritchOppUnbrick = false,
    useEldritchTargetRescue = false,
    useRegularTargetRescue = false,
    finish = null
  } = policy
  const oppSide = targetSide === 'prefix' ? 'suffix' : 'prefix'
  const targetKey = targetSide === 'prefix' ? 'prefixes' : 'suffixes'
  const oppKey = oppSide === 'prefix' ? 'prefixes' : 'suffixes'
  const maxTarget = runner.base.maxAffixes[targetSide]
  const maxOpp = runner.base.maxAffixes[oppSide]
  const useNatGoal = Boolean(natGoalSpec && hasActiveOptionalPools(natGoalSpec))
  const veiledList = Array.isArray(veiledTarget) ? veiledTarget.filter(Boolean) : (veiledTarget ? [veiledTarget] : [])
  const kNat = useNatGoal ? (natGoalSpec.sideRequiredSlots?.[targetSide] || 0) : natTargets.length
  const kNatNonFrac = useNatGoal
    ? Math.max(0, kNat - state[targetKey].filter((a) => a.fractured).length)
    : natTargets.filter((sp) => !state[targetKey].some((a) => a.fractured && affixSatisfiesTargetSpec(a, sp, runner.dataset))).length

  const checkNatOk = () => (
    useNatGoal
      ? evaluateGoalSpec(state, natGoalSpec, runner.dataset).matched
      : stateMatchesAllSpecs(state, natTargets, runner.dataset).matched
  )
  const checkVeiledOk = () => veiledList.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)

  const runPrep = (isRestart) => {
    if (prepPolicy) {
      if (isRestart) resetStateForPolicy(runner, state, prepPolicy)
      executePolicyNode(runner, state, prepPolicy, false)
    } else if (state.rarity === 'normal') {
      runner.applyAlchemy(state)
    }
    if (state.rarity === 'magic') {
      runner.applyRegal(state)
    }
  }

  let needPrep = true
  let isRestart = false
  for (let round = 0; round < maxIter; round += 1) {
    if (needPrep) {
      runPrep(isRestart)
      needPrep = false
      isRestart = true
    }

    if (craftedAffixes(state).some((a) => !a.fractured)) {
      runner.applyBenchRemoveCrafted(state)
    }

    if (lockKind === 'bench-lock' && lockMetaId) {
      if (state[oppKey].length >= maxOpp) {
        if (useEldritchOppUnbrick && runner.supportsEldritch) {
          runner.applyEldritchDominance(state, oppSide)
          runner.applyEldritchAnnul(state)
        } else {
          runner.applyAnnulment(state)
          if (!checkNatOk() || state[targetKey].length > kNat) {
            needPrep = true
            continue
          }
        }
      }
      if (state[oppKey].length >= maxOpp) {
        needPrep = true
        continue
      }
      runner.applyBenchMeta(state, lockMetaId)
    }

    const vRes = runner.applyVeiledChaosAndUnveil(state, targetSide, veiledTarget, blockCraft)
    if (vRes.blocked && craftedAffixes(state).some((a) => !a.fractured)) {
      runner.applyBenchRemoveCrafted(state)
    }

    if (!checkNatOk()) {
      needPrep = true
      continue
    }

    const openT = maxTarget - state[targetKey].length
    const openO = maxOpp - state[oppKey].length
    if (vRes.hit && openT >= reqOpenTargetAfter) {
      if (openO >= reqOpenOppAfter && stateReadyForFinish(state, finish, runner.dataset)) {
        return state
      }
      if (state[oppKey].length >= maxOpp && reqOpenOppAfter === 1) {
        if (useEldritchOppUnbrick && runner.supportsEldritch) {
          runner.applyEldritchDominance(state, oppSide)
          runner.applyEldritchAnnul(state)
          if (
            checkNatOk()
            && checkVeiledOk()
            && (maxOpp - state[oppKey].length) >= reqOpenOppAfter
            && stateReadyForFinish(state, finish, runner.dataset)
          ) {
            return state
          }
        } else {
          runner.applyAnnulment(state)
          if (
            checkNatOk()
            && checkVeiledOk()
            && (maxOpp - state[oppKey].length) >= reqOpenOppAfter
            && stateReadyForFinish(state, finish, runner.dataset)
          ) {
            return state
          }
        }
      }
      if (kNatNonFrac > 0) needPrep = true
      continue
    }

    if (kNatNonFrac === 0) {
      continue
    }

    if (state[targetKey].length === kNat) {
      if (state[oppKey].length >= maxOpp) {
        if (useEldritchOppUnbrick && runner.supportsEldritch) {
          runner.applyEldritchDominance(state, oppSide)
          runner.applyEldritchAnnul(state)
        } else {
          runner.applyAnnulment(state)
          if (!checkNatOk() || state[targetKey].length > kNat) {
            needPrep = true
          }
        }
      }
      continue
    }

    if (useEldritchTargetRescue && runner.supportsEldritch && state[targetKey].length === kNat + 1) {
      runner.applyEldritchDominance(state, targetSide)
      runner.applyEldritchAnnul(state)
      if (checkNatOk() && state[targetKey].length === kNat) {
        if (state[oppKey].length >= maxOpp) {
          if (useEldritchOppUnbrick && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, oppSide)
            runner.applyEldritchAnnul(state)
            continue
          }
          needPrep = true
          continue
        }
        continue
      }
    } else if (useRegularTargetRescue && !runner.supportsEldritch && state[targetKey].length === kNat + 1) {
      // 非古灵底材同侧隐匿失败救援：用普通剥离石尝试剥掉同侧多余杂词/坏隐匿词（剥掉对侧杂词可继续尝试直至命中目标侧）
      let rescueGuard = 0
      let rescued = false
      while (rescueGuard++ < 6 && state[targetKey].length === kNat + 1) {
        runner.applyAnnulment(state)
        if (!checkNatOk()) break
        if (state[targetKey].length === kNat) {
          if (state[oppKey].length >= maxOpp) {
            runner.applyAnnulment(state)
            if (checkNatOk() && state[targetKey].length === kNat && state[oppKey].length < maxOpp) {
              rescued = true
            }
          } else {
            rescued = true
          }
          break
        }
      }
      if (rescued) continue
    }

    needPrep = true
  }
  throw new IllegalCraftActionError('同侧隐匿揭露策略超过最大尝试次数')
}

function executeDominanceElevationPolicy(runner, state, policy, maxIter = 50000) {
  const {
    influence,
    targetSpec,
    tier2Spec,
    prepMode = 'alt-regal', // 'alt-regal' | 'rare-harvest' | 'lock-harvest-second'
    prepPolicy = null,
    secondHarvestTag = null,
    secondHarvestCost = null,
    postElevationPolicy = null,
    finish = null
  } = policy
  const mainSide = targetSpec.affixType
  const mainKey = mainSide === 'prefix' ? 'prefixes' : 'suffixes'
  const oppKey = mainSide === 'prefix' ? 'suffixes' : 'prefixes'
  const maxOpp = runner.base.maxAffixes[mainSide === 'prefix' ? 'suffix' : 'prefix']

  const countOtherInfMods = () => [...state.prefixes, ...state.suffixes].filter(
    (a) => !a.fractured
      && a.groupId !== targetSpec.groupId
      && a.groupId !== tier2Spec.groupId
      && (a._modifier?.influences?.includes(influence) || a.source === influence)
  ).length

  for (let attempt = 0; attempt < maxIter; attempt += 1) {
    if (attempt > 0 && prepMode !== 'rare-harvest' && state.rarity !== 'normal') {
      runner.applyScouring(state)
    }
    state.influences = [influence]

    if (prepMode === 'rare-harvest' && prepPolicy) {
      executePolicyNode(runner, state, prepPolicy, false)
      if (!stateMatchesSpec(state, tier2Spec, runner.dataset).matched || countOtherInfMods() < 1) {
        continue
      }
    } else if (prepMode === 'lock-harvest-second' && prepPolicy && secondHarvestTag && secondHarvestCost) {
      executePolicyNode(runner, state, prepPolicy, false)
      if (state.rarity === 'magic') runner.applyRegal(state)
      if (!stateMatchesSpec(state, tier2Spec, runner.dataset).matched) continue
      if (countOtherInfMods() < 1) {
        if (craftedAffixes(state).length > 0) runner.applyBenchRemoveCrafted(state)
        if (state[oppKey].length >= maxOpp) continue
        const curMain = state[mainKey].length
        const lockId = curMain <= 1
          ? (mainSide === 'prefix' ? 'lock-1-prefix' : 'lock-1-suffix')
          : (curMain === 2
              ? (mainSide === 'prefix' ? 'lock-2-prefixes' : 'lock-2-suffixes')
              : (mainSide === 'prefix' ? 'lock-prefixes' : 'lock-suffixes'))
        runner.applyBenchMeta(state, lockId)
        runner.applyHarvestReforgeTag(state, secondHarvestTag, secondHarvestCost)
      }
      if (!stateMatchesSpec(state, tier2Spec, runner.dataset).matched || countOtherInfMods() < 1) {
        continue
      }
    } else {
      // alt-regal: Alt+Aug for tier2Spec -> optional Aug if 1-mod magic -> Regal
      if (prepPolicy) {
        executePolicyNode(runner, state, prepPolicy, false)
      }
      if (state.rarity === 'magic' && (state.prefixes.length + state.suffixes.length) === 1) {
        runner.applyAugmentation(state, false)
      }
      if (state.rarity === 'magic') {
        runner.applyRegal(state, false)
      }
      if (!stateMatchesSpec(state, tier2Spec, runner.dataset).matched || countOtherInfMods() < 1) {
        continue
      }
    }

    runner.applyOrbOfDominance(state)
    if (stateMatchesSpec(state, targetSpec, runner.dataset).matched) {
      if (postElevationPolicy) {
        if (postElevationPolicy.kind === 'two-side-staged' && !postElevationPolicy.stage1Policy) {
          const res = executeTwoSideStagedPolicy(runner, state, postElevationPolicy, 100000, { bubbleBrickWithoutStage1: true })
          if (res && res.__brickedOuter) {
            continue // 阶段 2 满词剥离意外剥毁尊崇 T0 -> 真实回退重做阶段 0 统御升尊崇！
          }
          return state
        }
        return executePolicyNode(runner, state, postElevationPolicy, true)
      }
      if (finish) applyFinishStep(runner, state, finish)
      return state
    }
  }
  throw new IllegalCraftActionError('统御宝珠升尊崇 T0 策略超时')
}

function executePolicyNode(runner, state, policy, runFinish = true) {
  if (!policy) return state
  if (policy.kind === 'same-side-veiled') {
    executeSameSideVeiledPolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'finish-only') {
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'self-fracture') {
    return executeSelfFracturePolicy(runner, state, policy)
  }
  if (policy.kind === 'recombine-hybrid-fractured') {
    executeRecombineHybridFracturedPolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'recombine-unpredictable') {
    executeRecombineUnpredictablePolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'recombine-predictable') {
    executeRecombinePredictablePolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'joint-roll') {
    executeJointRollPolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'alt-aug-regal') {
    executeAltAugRegalPolicy(runner, state, policy)
    if (runFinish && policy.finish) applyFinishStep(runner, state, policy.finish)
    return state
  }
  if (policy.kind === 'deterministic-add') {
    return executeDeterministicAddPolicy(runner, state, policy)
  }
  if (policy.kind === 'two-side-staged') {
    return executeTwoSideStagedPolicy(runner, state, policy)
  }
  if (policy.kind === 'dominance-elevation') {
    return executeDominanceElevationPolicy(runner, state, policy)
  }
  if (policy.kind === 'awakener-merge') {
    return executeAwakenerMergePolicy(runner, state, policy)
  }
  throw new IllegalCraftActionError(`未知策略节点类型: ${policy.kind}`)
}

/**
 * Static + structural legality validation of an executable PolicySpec under PoE 1 3.30.0 rules.
 */
export function validatePolicyLegality(policy, dataset, base, itemLevel, variant, goalSpec = null) {
  const violations = []
  const supportsBench = baseSupportsBenchCrafts(base)
  const supportsEld = baseSupportsEldritch(base, variant)

  const checkInfluenceUsageOnVariant = (specs, nodeVariant = variant) => {
    if (!Array.isArray(specs) || !specs.length) return
    for (const sp of specs) {
      if (!sp) continue
      if (!isSpecAvailableOnVariant(sp, nodeVariant, dataset)) {
        violations.push(`当前底材变体不支持势力词缀「${sp.name || sp.goalId}」（严禁在白底或异势力底材上偷用势力词缀）`)
      }
    }
  }

  const checkGoalSpecOnVariant = (gs, nodeVariant = variant) => {
    if (!gs) return
    const proj = projectGoalSpecForVariant(gs, nodeVariant, dataset)
    if (!proj.feasible) {
      violations.push('策略目标池在当前底材变体下不可满足（可能违规引用了底材不支持的势力池词）')
    }
    checkInfluenceUsageOnVariant(gs.requiredSpecs || [], nodeVariant)
    for (const pool of gs.pools || []) {
      if (Number(pool?.optionalMinCount) > 0) {
        checkInfluenceUsageOnVariant(pool.specs || [], nodeVariant)
      }
    }
  }

  const checkFinish = (finish) => {
    if (!finish) return
    const hasBench = Boolean(finish.benchSpecs?.length || finish.opportunisticBenchSpecs?.length || finish.usesMultimod)
    if (hasBench && !supportsBench) {
      violations.push(`${base.name} (${base.itemClass}) 不支持工艺台附魔或多大师`)
    }
    if (finish.usesMultimod && (finish.benchSpecs?.length || 0) > 2) {
      violations.push('多大师最多允许 2 条额外工艺词缀（自身占 1 条，共 3 条）')
    }
    if (!finish.usesMultimod && (finish.benchSpecs?.length || 0) > 1) {
      violations.push('未附魔多大师时违反单工艺上限互斥（同时要求多条工艺台词缀）')
    }
    if (!finish.usesMultimod && (finish.benchSpecs?.length || 0) >= 1 && (finish.opportunisticBenchSpecs?.length || 0) > 0) {
      violations.push('未附魔多大师时不能同时要求固定工艺与额外动态工艺补位')
    }
  }

  const checkStage2 = (s2, nodeVariant = variant) => {
    if (!s2) return
    const nodeSupportsEld = baseSupportsEldritch(base, nodeVariant)
    if (s2.mode === 'eldritch-mdp' || s2.mode === 'eldritch-chaos') {
      if (!nodeSupportsEld) violations.push(`${base.name} (${nodeVariant?.kind}) 不支持古灵通货`)
    }
    if (['bench-lock', 'matron-lock'].includes(s2.lockKind) && !supportsBench) {
      violations.push(`${base.name} (${base.itemClass}) 不支持锁前/锁后元工艺`)
    }
    if (s2.mode === 'locked-veiled-exalt-recover' && !supportsBench) {
      violations.push(`${base.name} (${base.itemClass}) 不支持锁侧加密崇高与花园恢复闭环`)
    }
    if (s2.mode === 'locked-harvest-aug' && nodeVariant?.influences?.length) {
      violations.push('势力物品不能使用花园先加后删工艺')
    }
    if (s2.mode === 'two-step-second-side') {
      checkStage2(s2.step2a, nodeVariant)
      if (s2.step2b?.kind === 'slam' && s2.step2b.slamKind === 'eldritch-exalted' && !nodeSupportsEld) {
        violations.push(`${base.name} (${nodeVariant?.kind}) 不支持古灵崇高石`)
      }
      if (s2.step2b?.blockCraft && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持工艺台阻塞`)
      }
      if (s2.step2b?.kind === 'veiled-exalt' && ['bench-lock', 'matron-lock'].includes(s2.step2b.lockKind) && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持锁前/锁后元工艺`)
      }
    }
  }

  const walk = (node, { preFractureClean = false, overrideVariant = null } = {}) => {
    if (!node) return
    const curVariant = overrideVariant || variant
    checkFinish(node.finish)
    if (node.goalSpec && node.kind !== 'awakener-merge' && node.kind !== 'self-fracture') {
      checkGoalSpecOnVariant(node.goalSpec, preFractureClean ? { kind: 'normal', influences: [] } : curVariant)
    }
    if (node.kind === 'two-side-staged') {
      walk(node.stage1Policy, { preFractureClean, overrideVariant })
      checkStage2(node.stage2, curVariant)
      if (node.stage2?.goalSpec && node.stage2.mode !== 'conqueror-exalt') {
        checkGoalSpecOnVariant(node.stage2.goalSpec, curVariant)
      }
    } else if (node.kind === 'deterministic-add') {
      walk(node.prepPolicy, { preFractureClean, overrideVariant })
      if ((node.metaBlockId || node.useMultimodProtection || node.lockPrefixMetaId) && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持元工艺屏蔽`)
      }
      if (node.addActionKind === 'harvest-remove-add-tag' && curVariant?.influences?.length) {
        violations.push('势力物品不能使用花园先加后删工艺')
      }
    } else if (node.kind === 'joint-roll') {
      if (node.rescueKind === 'eldritch-annul' && !supportsEld) {
        violations.push(`${base.name} 不支持古灵无效石救援`)
      }
      if (node.opportunisticBenchSpecs?.length && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持动态工艺收尾`)
      }
    } else if (node.kind === 'alt-aug-regal') {
      if (curVariant?.kind === 'fractured' && !preFractureClean) {
        violations.push('破裂物品不能通过改造石洗词')
      }
    } else if (node.kind === 'dominance-elevation') {
      if (!curVariant?.influences?.length) {
        violations.push('统御宝珠升尊崇路线需要势力底材')
      }
      const checkNoDestructiveAfterElevation = (pol) => {
        if (!pol) return
        if (pol.kind === 'joint-roll' || pol.kind === 'alt-aug-regal') {
          violations.push('统御升尊崇产出的非破裂 T0 词缀严禁送入破坏性全装重铸（点金/重铸/精华/改造）')
          return
        }
        if (pol.kind === 'recombine-unpredictable' || pol.kind === 'recombine-predictable' || pol.kind === 'recombine-hybrid-fractured') {
          violations.push('统御升尊崇后严禁再送入重铸台破坏非破裂尊崇词缀')
          return
        }
        if (pol.kind === 'same-side-veiled') {
          if (pol.lockKind !== 'bench-lock' || !pol.lockMetaId) {
            violations.push('统御升尊崇后严禁使用无锁同侧加密混沌洗毁非破裂尊崇词缀')
          }
          if (pol.prepPolicy) checkNoDestructiveAfterElevation(pol.prepPolicy)
          return
        }
        if (pol.kind === 'two-side-staged' && pol.stage1Policy) {
          checkNoDestructiveAfterElevation(pol.stage1Policy)
        }
      }
      walk(node.prepPolicy, { preFractureClean, overrideVariant })
      checkNoDestructiveAfterElevation(node.postElevationPolicy)
      walk(node.postElevationPolicy, { preFractureClean, overrideVariant })
    } else if (node.kind === 'awakener-merge') {
      const checkNoDestructiveAfterAwakener = (pol) => {
        if (!pol) return
        if (pol.kind === 'joint-roll' || pol.kind === 'alt-aug-regal') {
          violations.push('觉醒合装产出的非破裂双势力词缀严禁送入破坏性全装重铸（点金/重铸/精华/改造）')
          return
        }
        if (pol.kind === 'recombine-unpredictable' || pol.kind === 'recombine-predictable' || pol.kind === 'recombine-hybrid-fractured') {
          violations.push('觉醒合装后严禁再送入重铸台破坏双势力词缀')
          return
        }
        if (pol.kind === 'same-side-veiled') {
          if (pol.lockKind !== 'bench-lock' || !pol.lockMetaId) {
            violations.push('觉醒合装后严禁使用无锁同侧加密混沌洗毁非破裂双势力词缀')
          }
          if (pol.prepPolicy) checkNoDestructiveAfterAwakener(pol.prepPolicy)
          return
        }
        if (pol.kind === 'two-side-staged') {
          if (pol.stage1Policy) checkNoDestructiveAfterAwakener(pol.stage1Policy)
          if (
            node.recSpec?.affixType
            && node.donSpec?.affixType
            && node.recSpec.affixType !== node.donSpec.affixType
            && pol.stage2?.mode
            && pol.stage2.mode !== 'locked-veiled-exalt-recover'
          ) {
            violations.push(`跨侧双势力觉醒合装后严禁对对侧执行会清空或破坏非破裂势力词缀的阶段模式 (${pol.stage2.mode})`)
          }
          return
        }
        if (pol.kind === 'deterministic-add' && pol.prepPolicy) {
          checkNoDestructiveAfterAwakener(pol.prepPolicy)
        }
      }
      checkNoDestructiveAfterAwakener(node.postMergePolicy)
      walk(node.postMergePolicy, { preFractureClean, overrideVariant })
    } else if (node.kind === 'self-fracture') {
      if (curVariant?.influences?.length || curVariant?.kind === 'synthesized') {
        violations.push('势力或追忆物品不能使用破溃宝珠')
      }
      if (!node.prepPolicy) {
        violations.push('破溃宝珠自敲路线缺少前置稀有制备步骤')
      } else if (
        node.prepPolicy.kind === 'alt-aug-regal'
        && (!node.prepPolicy.requireRegal || node.prepPolicy.allowMagicStop)
      ) {
        violations.push('破溃宝珠仅能用于稀有物品，禁止将魔法物品制备策略送入自敲破裂')
      }
      if (!node.exactFourModRare && (base.maxAffixes.prefix + base.maxAffixes.suffix) < 6) {
        violations.push(`${base.name} 最大词缀槽位不足 6 词，非精确 4 词稀有无法安全使用破溃宝珠`)
      }
      walk(node.prepPolicy, { preFractureClean: true, overrideVariant })
      const postFractureVariant = {
        kind: 'fractured',
        influences: [],
        fracturedTierId: node.targetSpec?.minTierId || node.fracturedTierId || null,
        implicits: []
      }
      walk(node.postFracturePolicy, { preFractureClean: false, overrideVariant: postFractureVariant })
    } else if (node.kind === 'recombine-hybrid-fractured') {
      if (curVariant?.kind !== 'fractured' || !curVariant?.fracturedTierId) {
        violations.push('混合破裂重铸策略仅适用于单破裂底材变体')
      }
      if (!node.cleanDonorPolicy || !node.sharedSpec) {
        violations.push('混合破裂重铸策略缺少白底纯净供体策略或共享词缀')
      }
      if (!node.fracturedReplacement || !['buy', 'self-fracture'].includes(node.fracturedReplacement.mode)) {
        violations.push('混合破裂重铸策略缺少合法的破裂底毁损补货策略')
      }
      if (node.fracturedReplacement?.mode === 'buy' && !(Number(node.fracturedReplacement.unitChaos) > 0)) {
        violations.push('混合破裂重铸策略直购补货模式必须配置大于 0 的真实破裂底单价（严禁免费白嫖破裂底）')
      }
      const cleanVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
      if (node.fracturedReplacement?.mode === 'self-fracture' && node.fracturedReplacement.selfFractureMeta) {
        walk({
          kind: 'self-fracture',
          ...node.fracturedReplacement.selfFractureMeta,
          postFracturePolicy: null
        }, { preFractureClean: true, overrideVariant: cleanVar })
      }
      walk(node.cleanDonorPolicy, { preFractureClean: true, overrideVariant: cleanVar })
    } else if (node.kind === 'recombine-unpredictable' || node.kind === 'recombine-predictable') {
      if (curVariant?.kind === 'fractured' || curVariant?.kind === 'synthesized') {
        violations.push('重铸台多胚子白底路线不支持破裂或追忆起手变体')
      }
      if ((curVariant?.influences?.length || 0) > 1) {
        violations.push('3.30.0 重铸台不支持双势力合装')
      }
      if (!node.prepA || !node.prepB) {
        violations.push('重铸台策略缺少双胚子制备子节点')
      }
      if (node.opportunisticBenchSpecs?.length && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持动态工艺收尾`)
      }
      if (node.exclusivePadding) {
        if (!supportsBench) {
          violations.push(`${base.name} (${base.itemClass}) 不支持重铸台工艺独占垫词`)
        }
        if (
          node.exclusivePadding.mode === 'multimod-double'
          || node.exclusivePadding.donorA?.useMultimod
          || node.exclusivePadding.donorB?.useMultimod
        ) {
          violations.push('3.26~3.30 重铸台已废除多大师叠加多独占词缀膨胀词池机制，禁止使用 multimod 独占垫词')
        }
        for (const [dName, dPlan] of [['donorA', node.exclusivePadding.donorA], ['donorB', node.exclusivePadding.donorB]]) {
          for (const pad of dPlan?.pads || []) {
            const excl = classifyExclusiveModifier({
              source: 'crafted',
              modifierId: pad.modifier?.id,
              tierId: pad.option?.id,
              optionId: pad.option?.optionId || pad.option?.id,
              groupId: pad.groupId,
              hover: pad.option?.hover || ''
            }, dataset)
            if (!excl.isExclusive || !excl.usableForPadding || excl.poolCategory !== 'crafted-veiled') {
              violations.push(`3.30 重铸台独占垫词非法（${dName}）：【${pad.text || pad.groupId}】非已确认独占辛迪加工艺，可能作为普通工艺词污染成品`)
            }
          }
        }
      }
      walk(node.prepA, { preFractureClean, overrideVariant })
      walk(node.prepB, { preFractureClean, overrideVariant })
    } else if (node.kind === 'same-side-veiled') {
      if (node.lockKind === 'bench-lock' && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持锁前/锁后元工艺`)
      }
      if ((node.useEldritchOppUnbrick || node.useEldritchTargetRescue) && !supportsEld) {
        violations.push(`${base.name} (${curVariant?.kind}) 不支持古灵无效石`)
      }
      walk(node.prepPolicy, { preFractureClean, overrideVariant })
    } else if (node.kind === 'finish-only') {
      checkFinish(node.finish)
    }
  }

  walk(policy)
  return { legal: violations.length === 0, violations }
}

/**
 * Independent End-to-End Ground-Truth Monte Carlo Simulator.
 * Runs `trials` full start-to-finish crafts on real item states using PoE 1 3.30.0 rules,
 * verifying 0 illegal actions and 100% final target satisfaction on every finished item.
 */
export function simulatePolicyMonteCarlo(policy, {
  dataset,
  base,
  itemLevel,
  variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
  targetSpecs = [],
  goalSpec = null,
  priceMap,
  baseCostChaos = 0,
  baseCostOverrides = null,
  trials = 1000,
  seed = 20260330
}) {
  const legality = validatePolicyLegality(policy, dataset, base, itemLevel, variant, goalSpec)
  if (!legality.legal) {
    return {
      valid: false,
      legal: false,
      violations: legality.violations,
      illegalCount: trials,
      successRate: 0
    }
  }

  const rng = createFastRng(seed)
  const costs = []
  let illegalCount = 0
  let truncatedCount = 0
  let successCount = 0
  let totalActions = 0
  const sampleErrors = []
  const aggResources = new Map()
  const runner = new GroundTruthCraftRunner({ dataset, base, itemLevel, variant, priceMap, rng, baseCostOverrides })

  const isRecombKind = (k) => k === 'recombine-unpredictable' || k === 'recombine-predictable'
  const selfManagedBaseCost = policy?.kind === 'self-fracture'
    || isRecombKind(policy?.kind)
    || (policy?.kind === 'same-side-veiled' && isRecombKind(policy?.prepPolicy?.kind))
    || (policy?.kind === 'two-side-staged' && (
      isRecombKind(policy?.stage1Policy?.kind)
      || (policy?.stage1Policy?.kind === 'same-side-veiled' && isRecombKind(policy?.stage1Policy?.prepPolicy?.kind))
    ))

  let sumGold = 0
  let sumDust = 0

  for (let t = 0; t < trials; t += 1) {
    // For self-fracture and recombinator policies, baseChaos is charged per fresh donor inside the policy executor!
    runner.totalChaos = selfManagedBaseCost ? 0 : baseCostChaos
    runner.totalGold = 0
    runner.totalDust = 0
    runner.actionsTaken = 0
    runner.resourceTotals.clear()

    const state = createInitialSimState(dataset, policy?.kind === 'self-fracture' ? { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] } : variant)
    try {
      executePolicyNode(runner, state, policy)
      // ANTI-COLLUSION INVARIANT 3: Always verify against the user's ORIGINAL full `goalSpec` (when provided)
      // with physical slot deduplication & per-pool groupId deduplication — NEVER trust policy's internal subset!
      let allSatisfied = false
      let failDetail = ''
      if (goalSpec) {
        const evalRes = evaluateGoalSpec(state, goalSpec, dataset, { allowOpportunisticBench: false })
        allSatisfied = evalRes.matched
        if (!allSatisfied) {
          const missParts = [
            ...evalRes.missingRequired.map((s) => `必选:${s.tierName} ${s.name}`),
            ...evalRes.poolResults.filter((pr) => pr.deficit > 0).map((pr) => `池(${pr.poolId})命中${pr.matchedCount}/${pr.optionalMinCount}`)
          ]
          failDetail = `目标未达标(缺失: ${missParts.join(', ')})`
        }
      } else {
        allSatisfied = targetSpecs.every((spec) => stateMatchesSpec(state, spec, dataset).matched)
        if (!allSatisfied) {
          const missing = targetSpecs.filter((spec) => !stateMatchesSpec(state, spec, dataset).matched).map((s) => `${s.tierName} ${s.name}`)
          failDetail = `成品未达标(缺失: ${missing.join(', ')})`
        }
      }
      if (allSatisfied) {
        successCount += 1
        costs.push(runner.totalChaos)
        totalActions += runner.actionsTaken
        sumGold += runner.totalGold
        sumDust += runner.totalDust
        for (const [resId, amt] of runner.resourceTotals.entries()) {
          aggResources.set(resId, (aggResources.get(resId) || 0) + amt)
        }
      } else {
        illegalCount += 1
        if (sampleErrors.length < 5) {
          sampleErrors.push(failDetail)
        }
      }
    } catch (err) {
      if (err instanceof SimulationTruncatedError) {
        truncatedCount += 1
        if (sampleErrors.length < 5) sampleErrors.push(err.message)
        continue
      }
      illegalCount += 1
      if (sampleErrors.length < 5) sampleErrors.push(err.message)
      if (t === 0) {
        return {
          valid: false,
          legal: false,
          error: err.message,
          sampleErrors,
          illegalCount: 1,
          truncatedCount,
          successRate: 0
        }
      }
    }
  }

  if (!costs.length) {
    return { valid: false, legal: illegalCount === 0, illegalCount, truncatedCount, successRate: 0, sampleErrors }
  }

  const n = costs.length
  const meanChaos = costs.reduce((s, x) => s + x, 0) / n
  const variance = costs.reduce((s, x) => s + (x - meanChaos) * (x - meanChaos), 0) / Math.max(1, n - 1)
  const stdErrChaos = Math.sqrt(variance / n)
  const sorted = [...costs].sort((a, b) => a - b)

  const avgResources = {}
  for (const [resId, sumAmt] of aggResources.entries()) {
    avgResources[resId] = sumAmt / n
  }

  return {
    valid: true,
    legal: illegalCount === 0,
    trials: n,
    illegalCount,
    truncatedCount,
    sampleErrors,
    successRate: successCount / trials,
    meanChaos,
    stdErrChaos,
    ci95: {
      low: Math.max(0, meanChaos - 1.96 * stdErrChaos),
      high: meanChaos + 1.96 * stdErrChaos
    },
    p50Chaos: sorted[Math.floor(n * 0.5)],
    p90Chaos: sorted[Math.floor(n * 0.9)],
    avgActions: totalActions / n,
    meanGold: sumGold / n,
    meanDust: sumDust / n,
    avgResources
  }
}
