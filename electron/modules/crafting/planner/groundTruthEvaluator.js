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
import { ELDRITCH_ITEM_CLASSES } from '../eldritchRules.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { isSyndicateMemberVeiledEntry } from '../veiledRules.js'
import {
  affixSatisfiesTargetSpec,
  canonicalResourceId,
  createFastRng,
  entrySatisfiesTargetSpec,
  priceCostList,
  resolve330MetaCraftCost,
  resolveUnitChaos,
  sumCosts
} from './stageEvaluators.js'
import { baseSupportsBenchCrafts, baseSupportsEldritch } from './exactRollMath.js'

export class IllegalCraftActionError extends Error {
  constructor(message) {
    super(message)
    this.name = 'IllegalCraftActionError'
  }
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

function createInitialSimState(dataset, variant) {
  const state = {
    rarity: 'normal',
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    eldritchDominance: null, // null | 'prefix' | 'suffix'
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
    eldritchDominance: st.eldritchDominance,
    meta: { ...st.meta }
  }
}

function compileWeightedEntries(entries) {
  const out = []
  let totalW = 0
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    totalW += w
    out.push({
      modifier: e.modifier,
      tier: e.tier,
      affixType: e.modifier.affixType,
      groupId: e.modifier.groupId,
      tags: e.modifier.tags || [],
      weight: w
    })
  }
  return { entries: out, totalW }
}

/**
 * Low-level PoE 1 3.30.0 Ground-Truth Action Executor.
 * Every single action strictly enforces real PoE 1 game rules and tracks real resource consumption.
 */
class GroundTruthCraftRunner {
  constructor({ dataset, base, itemLevel, variant, priceMap, rng }) {
    this.dataset = dataset
    this.base = base
    this.itemLevel = itemLevel
    this.variant = variant
    this.priceMap = priceMap
    this.rng = rng
    this.maxP = base.maxAffixes.prefix
    this.maxS = base.maxAffixes.suffix
    this.maxTotal = this.maxP + this.maxS
    this.sources = ['natural', ...(variant?.influences ?? [])]
    this.supportsBench = baseSupportsBenchCrafts(base)
    this.supportsEldritch = baseSupportsEldritch(base, variant)

    this.resolver = createEligibleModifierTierResolver(dataset, base, itemLevel, variant)
    this.poolCache = new Map()
    this.totalChaos = 0
    this.actionsTaken = 0
    this.resourceTotals = new Map()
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
    const id = canonicalResourceId(resourceId, resourceName)
    const unit = resolveUnitChaos(id, resourceName, this.priceMap)
    if (!unit.valid) {
      throw new IllegalCraftActionError(`缺少通货价格: ${resourceName || id}`)
    }
    this.totalChaos += unit.unitChaos * amount
    this.resourceTotals.set(id, (this.resourceTotals.get(id) || 0) + amount)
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

    const occupied = new Set()
    for (let i = 0; i < state.prefixes.length; i += 1) occupied.add(state.prefixes[i].groupId)
    for (let i = 0; i < state.suffixes.length; i += 1) occupied.add(state.suffixes[i].groupId)

    const noAtk = respectRollMeta && Boolean(state.meta.cannotRollAttack)
    const noCast = respectRollMeta && Boolean(state.meta.cannotRollCaster)

    const entries = compiled.entries
    let totalW = 0
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i]
      if (e.affixType === 'prefix' ? !canP : !canS) continue
      if (occupied.has(e.groupId)) continue
      if (noAtk && (e.tags.includes('attack') || e.tags.includes('攻击'))) continue
      if (noCast && (e.tags.includes('caster') || e.tags.includes('法术') || e.tags.includes('施法'))) continue
      totalW += e.weight
    }
    if (!(totalW > 0)) return null

    let r = this.rng() * totalW
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i]
      if (e.affixType === 'prefix' ? !canP : !canS) continue
      if (occupied.has(e.groupId)) continue
      if (noAtk && (e.tags.includes('attack') || e.tags.includes('攻击'))) continue
      if (noCast && (e.tags.includes('caster') || e.tags.includes('法术') || e.tags.includes('施法'))) continue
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
    const existingCrafts = craftedAffixes(state)
    if (existingCrafts.length === 1 && !state.meta.multimod && !existingCrafts[0].fractured) {
      this.applyBenchRemoveCrafted(state)
    }
    const key = def.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const lim = state.rarity === 'magic' ? 1 : this.base.maxAffixes[def.affixType]
    if (state[key].length >= lim) throw new IllegalCraftActionError(`元工艺 ${metaId} 槽位已满`)
    if ([...state.prefixes, ...state.suffixes].some((a) => a.groupId === def.groupId)) {
      throw new IllegalCraftActionError(`元工艺 ${metaId} 词缀组冲突`)
    }
    const curCrafts = craftedAffixes(state).length
    if (state.meta.multimod ? curCrafts >= 3 : curCrafts > 0) {
      throw new IllegalCraftActionError('工艺词缀数量超限')
    }
    this.actionsTaken += 1
    this.chargeCostList(resolve330MetaCraftCost(metaId, this.base))
    state[key].push(makeMetaSimAffix(metaId))
    rebuildMetaState(state)
    return state
  }

  applyBenchCraftOption(state, modifier, option, cost) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持工艺台词缀')
    const existingCrafts = craftedAffixes(state)
    if (existingCrafts.length === 1 && !state.meta.multimod && !existingCrafts[0].fractured) {
      this.applyBenchRemoveCrafted(state)
    }
    const key = modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const lim = state.rarity === 'magic' ? 1 : this.base.maxAffixes[modifier.affixType]
    if (state[key].length >= lim) throw new IllegalCraftActionError(`工艺词缀 ${modifier.name} 槽位已满`)
    if ([...state.prefixes, ...state.suffixes].some((a) => a.groupId === modifier.groupId)) {
      throw new IllegalCraftActionError(`工艺词缀 ${modifier.name} 词缀组冲突`)
    }
    const curCrafts = craftedAffixes(state).length
    if (state.meta.multimod ? curCrafts >= 3 : curCrafts > 0) {
      throw new IllegalCraftActionError('工艺词缀数量超限')
    }
    this.actionsTaken += 1
    this.chargeCostList(cost)
    if (state.rarity === 'normal') state.rarity = 'magic'
    state[key].push(makeLightSimAffix(modifier, option, { source: 'crafted', optionId: option.optionId }))
    rebuildMetaState(state)
    return state
  }

  applyWildBristleMatronLockSuffix(state, requiredMinLock = 2) {
    if (!this.supportsBench) throw new IllegalCraftActionError('该底材不支持荒野鬃毛母兽元工艺')
    if (state.suffixes.length < this.maxS || state.prefixes.length >= this.maxP) {
      throw new IllegalCraftActionError('荒野鬃毛母兽定向锁后要求满后缀且有空前缀')
    }
    if (craftedAffixes(state).length > 0) {
      this.applyBenchRemoveCrafted(state)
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
    if (state.eldritchDominance === side) return state
    this.actionsTaken += 1
    if (side === 'prefix') this.charge('currency:lesser-eldritch-ember', '次级古灵余烬', 1)
    else this.charge('currency:lesser-eldritch-ichor', '次级古灵溶液', 1)
    state.eldritchDominance = side
    return state
  }

  applyEldritchChaos(state) {
    if (!this.supportsEldritch || !state.eldritchDominance) throw new IllegalCraftActionError('古灵混沌石需要建立唯一古灵支配')
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('古灵混沌石仅能用于稀有物品')
    const side = state.eldritchDominance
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
    if (!this.supportsEldritch || !state.eldritchDominance) throw new IllegalCraftActionError('古灵崇高石需要建立唯一古灵支配')
    if (state.rarity !== 'rare') throw new IllegalCraftActionError('古灵崇高石仅能用于稀有物品')
    const side = state.eldritchDominance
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
    if (!this.supportsEldritch || !state.eldritchDominance) throw new IllegalCraftActionError('古灵无效石需要建立唯一古灵支配')
    const side = state.eldritchDominance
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
    const hit = options.find((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, targetSpec))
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

    const hit = chosenSide === targetSide && entrySatisfiesTargetSpec(picked.modifier, picked.tier, targetSpec)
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

    const hit = chosenSide === targetSide && entrySatisfiesTargetSpec(picked.modifier, picked.tier, targetSpec)
    return { hit, removed, chosenSide, blocked, revealed }
  }
}

function stateMatchesSpec(state, spec, dataset, resSwapPlan = null) {
  const list = spec.affixType === 'prefix' ? state.prefixes : state.suffixes
  if (list.some((a) => affixSatisfiesTargetSpec(a, spec, dataset))) {
    return { matched: true, swapSibling: null }
  }
  if (resSwapPlan?.applicable && resSwapPlan.targetSpec === spec) {
    for (const sib of resSwapPlan.siblings) {
      if (list.some((a) => a.modifierId === sib.modifier.id && sib.eligibleTierIds.has(a.tierId))) {
        return { matched: true, swapSibling: sib }
      }
    }
  }
  return { matched: false, swapSibling: null }
}

function stateMatchesAllSpecs(state, specs, dataset, resSwapPlan = null) {
  let swapSibling = null
  for (const spec of specs) {
    const r = stateMatchesSpec(state, spec, dataset, resSwapPlan)
    if (!r.matched) return { matched: false, swapSibling: null }
    if (r.swapSibling) swapSibling = r.swapSibling
  }
  return { matched: true, swapSibling }
}

function applyResSwapIfNeeded(runner, state, resSwapPlan, swapSibling) {
  if (!swapSibling || !resSwapPlan?.targetSpec) return
  runner.chargeCostList(swapSibling.convertCost)
  const spec = resSwapPlan.targetSpec
  const key = spec.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const idx = state[key].findIndex((a) => a.modifierId === swapSibling.modifier.id && swapSibling.eligibleTierIds.has(a.tierId))
  if (idx >= 0) {
    // Convert sibling resistance to target resistance of equivalent tier
    const tier = spec.requiredTier || spec.modifier.tiers[0]
    state[key][idx] = makeLightSimAffix(spec.modifier, tier)
  }
}

function stateReadyForFinish(state, finish, dataset) {
  if (!finish?.benchSpecs?.length) return true
  const allAffixes = [...state.prefixes, ...state.suffixes]
  for (const spec of finish.benchSpecs) {
    if (stateMatchesSpec(state, spec, dataset).matched) continue
    // If a lower-tier natural mod occupies the bench craft's ModGroup, we CANNOT bench craft it!
    if (allAffixes.some((a) => a.groupId === spec.groupId)) return false
  }
  return true
}

function applyFinishStep(runner, state, finish) {
  if (!finish) return state
  const { benchSpecs = [], aspectSpec = null, usesMultimod = false } = finish
  if (!benchSpecs.length && !aspectSpec) return state

  const neededBench = benchSpecs.filter((spec) => !stateMatchesSpec(state, spec, runner.dataset).matched)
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

/**
 * Executes a single roll loop (Essence / Fossil / Harvest Reforge / Chaos / Alch-Scour)
 * until `targetSpecs` and `(reqOpenP, reqOpenS)` are satisfied, using real annul/eldritch-annul rescue if enabled.
 */
function executeJointRollPolicy(runner, state, policy, maxIter = 200000) {
  const {
    rollKind,
    essence = null,
    fossilCombo = null,
    harvestTag = null,
    harvestCost = null,
    targetSpecs = [],
    reqOpenP = 0,
    reqOpenS = 0,
    resSwapPlan = null,
    rescueKind = 'none'
  } = policy

  // Ensure valid starting rarity
  if (state.rarity === 'normal' && ['chaos', 'harvest-reforge'].includes(rollKind)) {
    runner.applyAlchemy(state)
  }

  for (let iter = 0; iter < maxIter; iter += 1) {
    if (rollKind === 'essence') {
      runner.applyEssence(state, essence)
    } else if (rollKind === 'fossil') {
      runner.applyFossil(state, fossilCombo)
    } else if (rollKind === 'harvest-reforge') {
      if (state.rarity === 'normal') runner.applyAlchemy(state)
      else if (state.rarity === 'magic') runner.applyRegal(state)
      runner.applyHarvestReforgeTag(state, harvestTag, harvestCost)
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

    const match = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
    if (!match.matched) continue
    if (!stateReadyForFinish(state, policy.finish, runner.dataset)) continue

    let openP = runner.maxP - state.prefixes.length
    let openS = runner.maxS - state.suffixes.length
    if (openP >= reqOpenP && openS >= reqOpenS) {
      applyResSwapIfNeeded(runner, state, resSwapPlan, match.swapSibling)
      return state
    }

    // Attempt rescue if configured and only one side lacks slots
    if (rescueKind !== 'none' && !(openP < reqOpenP && openS < reqOpenS)) {
      const lackingSide = openP < reqOpenP ? 'prefix' : 'suffix'
      let rescued = false
      while (true) {
        if (rescueKind === 'eldritch-annul' && runner.supportsEldritch) {
          runner.applyEldritchDominance(state, lackingSide)
          runner.applyEldritchAnnul(state)
        } else {
          runner.applyAnnulment(state)
        }
        const recheck = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
        if (!recheck.matched) break
        openP = runner.maxP - state.prefixes.length
        openS = runner.maxS - state.suffixes.length
        if (openP >= reqOpenP && openS >= reqOpenS) {
          applyResSwapIfNeeded(runner, state, resSwapPlan, recheck.swapSibling)
          rescued = true
          break
        }
        // Check if any helpful junk remains on lackingSide
        const key = lackingSide === 'prefix' ? 'prefixes' : 'suffixes'
        const targetCountOnSide = targetSpecs.filter((s) => s.affixType === lackingSide).length
        const nonFracOnSide = state[key].filter((a) => !a.fractured).length
        if (nonFracOnSide <= targetCountOnSide) break
      }
      if (rescued) return state
    }
  }
  throw new IllegalCraftActionError('重铸循环超过最大迭代次数')
}

function executeAltAugRegalPolicy(runner, state, policy, maxIter = 500000) {
  const {
    targetSpecs = [],
    useFoulbornAug = false,
    useAug = true,
    requireRegal = false,
    useFoulbornRegal = false,
    useImprint = false,
    reqOpenP = 0,
    reqOpenS = 0,
    isolateCleanRare = false
  } = policy

  const targetPCount = targetSpecs.filter((s) => s.affixType === 'prefix').length
  const targetSCount = targetSpecs.filter((s) => s.affixType === 'suffix').length
  const sameSideTwo = targetSpecs.length === 2 && (targetPCount === 2 || targetSCount === 2)

  // Mode 1: 2 targets on SAME side (Alt for rareT -> optional Imprint -> Regal for secondT)
  if (sameSideTwo) {
    const rareT = policy.rareTarget || targetSpecs[0]
    const secondT = targetSpecs.find((s) => s !== rareT)
    const side = rareT.affixType

    let imprintState = null
    for (let cycle = 0; cycle < maxIter; cycle += 1) {
      if (imprintState) {
        // Restore imprint!
        state.rarity = imprintState.rarity
        state.prefixes = imprintState.prefixes.slice()
        state.suffixes = imprintState.suffixes.slice()
        rebuildMetaState(state)
        runner.charge('beast:craicic-chimeral', '深海奇美拉', 1)
      } else {
        if (state.rarity !== 'normal') runner.applyScouring(state)
        runner.applyTransmute(state)
        while (!stateMatchesSpec(state, rareT, runner.dataset).matched) {
          const oppLen = side === 'prefix' ? state.suffixes.length : state.prefixes.length
          const sameLen = side === 'prefix' ? state.prefixes.length : state.suffixes.length
          if (useAug && sameLen === 0 && oppLen === 1) {
            runner.applyAugmentation(state, useFoulbornAug)
            if (stateMatchesSpec(state, rareT, runner.dataset).matched) break
          }
          runner.applyAlteration(state)
        }
        if (useImprint) {
          runner.charge('beast:craicic-chimeral', '深海奇美拉', 1)
          imprintState = cloneSimState(state)
        }
      }

      runner.applyRegal(state, useFoulbornRegal)
      if (stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched) {
        const openP = runner.maxP - state.prefixes.length
        const openS = runner.maxS - state.suffixes.length
        if (openP >= reqOpenP && openS >= reqOpenS) return state
      }
    }
    throw new IllegalCraftActionError('同侧双词改造富豪超时')
  }

  // Mode 2: 1 target OR cross-side 2 targets (1P + 1S)
  for (let cycle = 0; cycle < maxIter; cycle += 1) {
    if (state.rarity === 'rare') runner.applyScouring(state)
    if (state.rarity === 'normal') runner.applyTransmute(state)

    while (!stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched) {
      if (useAug && state.prefixes.length + state.suffixes.length === 1) {
        if (targetSpecs.length === 1) {
          const isP = targetSpecs[0].affixType === 'prefix'
          const hasOppOnly = isP ? (state.prefixes.length === 0 && state.suffixes.length === 1) : (state.suffixes.length === 0 && state.prefixes.length === 1)
          if (hasOppOnly) {
            runner.applyAugmentation(state, useFoulbornAug)
            if (stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched) break
          }
        } else {
          // Cross-side 2 targets: only Aug if the single existing mod matches one of our 2 targets!
          const hitOne = targetSpecs.some((sp) => stateMatchesSpec(state, sp, runner.dataset).matched)
          if (hitOne) {
            runner.applyAugmentation(state, useFoulbornAug)
            if (stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched) break
          }
        }
      }
      runner.applyAlteration(state)
    }

    if (!requireRegal) return state

    runner.applyRegal(state, useFoulbornRegal)
    const needsCleanup = () => {
      if ((runner.maxP - state.prefixes.length) < reqOpenP || (runner.maxS - state.suffixes.length) < reqOpenS) return true
      if (isolateCleanRare && (state.prefixes.length > targetPCount || state.suffixes.length > targetSCount)) return true
      if (policy.finish && !stateReadyForFinish(state, policy.finish, runner.dataset)) return true
      return false
    }

    if (!needsCleanup()) return state

    // Annulment cleanup loop until clean or target bricked
    while (needsCleanup()) {
      runner.applyAnnulment(state)
      if (!stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched) break
    }
    if (stateMatchesAllSpecs(state, targetSpecs, runner.dataset).matched && !needsCleanup()) {
      return state
    }
  }
  throw new IllegalCraftActionError('改造增幅富豪循环超时')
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
    // 1. Run prep policy (reset state on retry unless fractured-only anchor)
    if (attempt > 0 && prepPolicy) {
      if (state.rarity !== 'normal') {
        if (runner.variant?.kind === 'fractured') {
          runner.applyScouring(state)
          if (state.rarity === 'magic') runner.applyRegal(state)
        } else {
          runner.applyScouring(state)
        }
      }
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
    if (addActionKind === 'exalted' || addActionKind === 'foulborn-exalted') {
      const isFoul = addActionKind === 'foulborn-exalted'
      const addKey = addSpec.affixType === 'prefix' ? 'prefixes' : 'suffixes'
      const maxAdd = runner.base.maxAffixes[addSpec.affixType]
      // Slam Exalt until addSpec hits or target side fills (e.g. Bow 2P+1S + cannot-roll-attack:
      // if 1st Exalt lands on the last open suffix, 2nd Exalt is 100% guaranteed to hit +1 Socketed Gems!).
      let slams = 0
      while (slams < 3 && state[addKey].length < maxAdd && !stateMatchesSpec(state, addSpec, runner.dataset).matched) {
        if (state.prefixes.length >= runner.maxP && state.suffixes.length >= runner.maxS) break
        runner.applyExalt(state, isFoul)
        slams += 1
        // Only multi-slam when meta-blocking makes hitting target side guaranteed once opposite side fills
        if (!metaBlockId) break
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
      if (!stateReadyForFinish(state, finish, runner.dataset)) {
        continue
      }
      applyFinishStep(runner, state, finish)
      return state
    }
  }
  throw new IllegalCraftActionError('确定性元工艺添加策略超时')
}

function executeTwoSideStagedPolicy(runner, state, policy, maxIter = 100000) {
  const {
    firstSide,
    firstSideSpecs = [],
    stage1Policy,
    stage2,
    finish = null
  } = policy
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  const secondKey = secondSide === 'prefix' ? 'prefixes' : 'suffixes'
  const firstKey = firstSide === 'prefix' ? 'prefixes' : 'suffixes'
  const maxSecond = runner.base.maxAffixes[secondSide]

  for (let outer = 0; outer < maxIter; outer += 1) {
    // Stage 1
    if (outer > 0 && state.rarity !== 'normal') {
      runner.applyScouring(state)
    }
    if (stage1Policy) {
      executePolicyNode(runner, state, stage1Policy)
    }

    // Stage 2
    if (stage2.mode === 'eldritch-mdp') {
      const { targetSpec, reqOpenAfter = 0, blockCraft = null, policyTable } = stage2
      runner.applyEldritchDominance(state, secondSide)
      let guard = 0
      while (guard++ < 50000) {
        const hasHit = stateMatchesSpec(state, targetSpec, runner.dataset).matched ? 1 : 0
        const hasBurned = (!hasHit && state[secondKey].some((a) => !a.fractured && a.source !== 'crafted' && a.groupId === targetSpec.groupId)) ? 1 : 0
        const hasBlock = state[secondKey].some((a) => a.source === 'crafted') ? 1 : 0
        const nonFracCount = state[secondKey].filter((a) => !a.fractured).length
        const junk = Math.max(0, nonFracCount - hasHit - hasBurned - hasBlock)
        const key = `${hasHit}:${hasBurned}:${junk}:${hasBlock}`
        const act = policyTable[key] || 'goal'
        if (act === 'goal') break
        if (act === 'remove-block') {
          runner.applyBenchRemoveCrafted(state)
        } else if (act === 'apply-block') {
          if (state[secondKey].some((a) => a.groupId === blockCraft.groupId)) {
            // Current random junk already occupies the block's ModGroup! Skip bench craft & directly slam!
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
      if (stateMatchesSpec(state, targetSpec, runner.dataset).matched && (maxSecond - state[secondKey].length) >= reqOpenAfter) {
        applyFinishStep(runner, state, finish)
        return state
      }
      continue
    }

    if (stage2.mode === 'eldritch-chaos') {
      const { targetSpecs = [], reqOpenAfter = 0, resSwapPlan = null, useEldritchRescue = true } = stage2
      runner.applyEldritchDominance(state, secondSide)
      let guard = 0
      while (guard++ < 100000) {
        runner.applyEldritchChaos(state)
        const m = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
        if (!m.matched) continue
        if ((maxSecond - state[secondKey].length) >= reqOpenAfter) {
          applyResSwapIfNeeded(runner, state, resSwapPlan, m.swapSibling)
          applyFinishStep(runner, state, finish)
          return state
        }
        if (useEldritchRescue) {
          let ok = false
          while ((maxSecond - state[secondKey].length) < reqOpenAfter) {
            runner.applyEldritchAnnul(state)
            const rm = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
            if (!rm.matched) break
            if ((maxSecond - state[secondKey].length) >= reqOpenAfter) {
              applyResSwapIfNeeded(runner, state, resSwapPlan, rm.swapSibling)
              ok = true
              break
            }
          }
          if (ok) {
            applyFinishStep(runner, state, finish)
            return state
          }
        }
      }
      continue
    }

    if (stage2.mode === 'locked-harvest' || stage2.mode === 'locked-veiled-chaos') {
      const {
        lockKind = 'bench-lock', // 'fractured-only' | 'bench-lock' | 'matron-lock'
        lockMetaId = null,
        requiredMinLock = 2,
        harvestTag = null,
        harvestCost = null,
        targetSpecs = [],
        veiledTarget = null,
        blockCraft = null,
        reqOpenAfter = 0,
        resSwapPlan = null,
        useEldritchUnbrick = false
      } = stage2

      let brickedStage1 = false
      let guard = 0
      while (guard++ < 100000) {
        // Ensure open slot on secondSide to apply lock (if lock needed!)
        if (lockKind !== 'fractured-only' && state[secondKey].length >= maxSecond) {
          if (craftedAffixes(state).some((a) => a.affixType === secondSide)) {
            runner.applyBenchRemoveCrafted(state)
          }
          if (state[secondKey].length >= maxSecond) {
            if (useEldritchUnbrick && runner.supportsEldritch) {
              runner.applyEldritchDominance(state, secondSide)
              runner.applyEldritchAnnul(state)
            } else {
              runner.applyAnnulment(state)
              if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
                brickedStage1 = true
                break
              }
            }
          }
        }

        // Apply lock
        if (lockKind === 'matron-lock') {
          runner.applyWildBristleMatronLockSuffix(state, requiredMinLock)
        } else if (lockKind === 'bench-lock' && lockMetaId) {
          runner.applyBenchMeta(state, lockMetaId)
        }

        if (stage2.mode === 'locked-harvest') {
          runner.applyHarvestReforgeTag(state, harvestTag, harvestCost)
          // Check if firstSide survived (critical for 3.30 partial lock verification!)
          if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
            brickedStage1 = true
            break
          }
          const m = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
          if (!m.matched) continue
          if ((maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
            applyResSwapIfNeeded(runner, state, resSwapPlan, m.swapSibling)
            applyFinishStep(runner, state, finish)
            return state
          }
          // Rescue open slot or conflicting low-tier finish mod if possible
          if (useEldritchUnbrick && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, secondSide)
            runner.applyEldritchAnnul(state)
            const rm = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
            if (rm.matched && (maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
              applyResSwapIfNeeded(runner, state, resSwapPlan, rm.swapSibling)
              applyFinishStep(runner, state, finish)
              return state
            }
          } else if ((maxSecond - state[secondKey].length) < reqOpenAfter) {
            runner.applyAnnulment(state)
            if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
              brickedStage1 = true
              break
            }
            const rm = stateMatchesAllSpecs(state, targetSpecs, runner.dataset, resSwapPlan)
            if (rm.matched && (maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
              applyResSwapIfNeeded(runner, state, resSwapPlan, rm.swapSibling)
              applyFinishStep(runner, state, finish)
              return state
            }
          }
        } else {
          // locked-veiled-chaos
          const res = runner.applyVeiledChaosAndUnveil(state, secondSide, veiledTarget, blockCraft)
          if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
            brickedStage1 = true
            break
          }
          if (!res.hit) {
            // If veiled landed on firstSide by mistake (when firstSide wasn't full), it polluted firstSide -> restart if full!
            if (res.chosenSide === firstSide && state[firstKey].length > firstSideSpecs.length) {
              brickedStage1 = true
              break
            }
            continue
          }
          if (res.blocked && craftedAffixes(state).length > 0) {
            runner.applyBenchRemoveCrafted(state)
          }
          if ((maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
            applyFinishStep(runner, state, finish)
            return state
          }
          // Hit veiled mod, but secondSide is full or has a low-tier finish ModGroup conflict!
          if (useEldritchUnbrick && runner.supportsEldritch) {
            runner.applyEldritchDominance(state, secondSide)
            runner.applyEldritchAnnul(state)
            if (stateMatchesSpec(state, veiledTarget, runner.dataset).matched && (maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
              applyFinishStep(runner, state, finish)
              return state
            }
          } else if ((maxSecond - state[secondKey].length) < reqOpenAfter) {
            runner.applyAnnulment(state)
            if (!stateMatchesAllSpecs(state, firstSideSpecs, runner.dataset).matched) {
              brickedStage1 = true
              break
            }
            if (stateMatchesSpec(state, veiledTarget, runner.dataset).matched && (maxSecond - state[secondKey].length) >= reqOpenAfter && stateReadyForFinish(state, finish, runner.dataset)) {
              applyFinishStep(runner, state, finish)
              return state
            }
          }
        }
      }

      if (brickedStage1) continue
    }
  }
  throw new IllegalCraftActionError('两阶段策略超过最大外层重试次数')
}

function executePolicyNode(runner, state, policy, runFinish = true) {
  if (!policy) return state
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
  throw new IllegalCraftActionError(`未知策略节点类型: ${policy.kind}`)
}

/**
 * Static + structural legality validation of an executable PolicySpec under PoE 1 3.30.0 rules.
 */
export function validatePolicyLegality(policy, dataset, base, itemLevel, variant) {
  const violations = []
  const supportsBench = baseSupportsBenchCrafts(base)
  const supportsEld = baseSupportsEldritch(base, variant)

  const checkFinish = (finish) => {
    if (!finish) return
    if ((finish.benchSpecs?.length || finish.usesMultimod) && !supportsBench) {
      violations.push(`${base.name} (${base.itemClass}) 不支持工艺台附魔或多大师`)
    }
    if (finish.usesMultimod && (finish.benchSpecs?.length || 0) > 2) {
      violations.push('多大师最多允许 2 条额外工艺词缀（自身占 1 条，共 3 条）')
    }
  }

  const walk = (node) => {
    if (!node) return
    checkFinish(node.finish)
    if (node.kind === 'two-side-staged') {
      walk(node.stage1Policy)
      if (node.stage2?.mode === 'eldritch-mdp' || node.stage2?.mode === 'eldritch-chaos') {
        if (!supportsEld) violations.push(`${base.name} (${variant?.kind}) 不支持古灵通货`)
      }
      if (['bench-lock', 'matron-lock'].includes(node.stage2?.lockKind) && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持锁前/锁后元工艺`)
      }
    } else if (node.kind === 'deterministic-add') {
      walk(node.prepPolicy)
      if ((node.metaBlockId || node.useMultimodProtection || node.lockPrefixMetaId) && !supportsBench) {
        violations.push(`${base.name} (${base.itemClass}) 不支持元工艺屏蔽`)
      }
      if (node.addActionKind === 'harvest-remove-add-tag' && variant?.influences?.length) {
        violations.push('势力物品不能使用花园先加后删工艺')
      }
    } else if (node.kind === 'joint-roll') {
      if (node.rescueKind === 'eldritch-annul' && !supportsEld) {
        violations.push(`${base.name} 不支持古灵无效石救援`)
      }
    } else if (node.kind === 'alt-aug-regal') {
      if (variant?.kind === 'fractured') {
        violations.push('破裂物品不能通过改造石洗词')
      }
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
  priceMap,
  baseCostChaos = 0,
  trials = 1000,
  seed = 20260330
}) {
  const legality = validatePolicyLegality(policy, dataset, base, itemLevel, variant)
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
  let successCount = 0
  let totalActions = 0
  const sampleErrors = []
  const aggResources = new Map()
  const runner = new GroundTruthCraftRunner({ dataset, base, itemLevel, variant, priceMap, rng })

  for (let t = 0; t < trials; t += 1) {
    runner.totalChaos = baseCostChaos
    runner.actionsTaken = 0
    runner.resourceTotals.clear()

    const state = createInitialSimState(dataset, variant)
    try {
      executePolicyNode(runner, state, policy)
      // Strictly verify EVERY target explicit modifier is present at >= required Tier!
      const allSatisfied = targetSpecs.every((spec) => stateMatchesSpec(state, spec, dataset).matched)
      if (allSatisfied) {
        successCount += 1
        costs.push(runner.totalChaos)
        totalActions += runner.actionsTaken
        for (const [resId, amt] of runner.resourceTotals.entries()) {
          aggResources.set(resId, (aggResources.get(resId) || 0) + amt)
        }
      } else {
        illegalCount += 1
        if (sampleErrors.length < 5) {
          const missing = targetSpecs.filter((spec) => !stateMatchesSpec(state, spec, dataset).matched).map((s) => `${s.tierName} ${s.name}`)
          sampleErrors.push(`成品未达标(缺失: ${missing.join(', ')})`)
        }
      }
    } catch (err) {
      illegalCount += 1
      if (sampleErrors.length < 5) sampleErrors.push(err.message)
      if (t === 0) {
        return {
          valid: false,
          legal: false,
          error: err.message,
          sampleErrors,
          illegalCount: 1,
          successRate: 0
        }
      }
    }
  }

  if (!costs.length) {
    return { valid: false, legal: illegalCount === 0, illegalCount, successRate: 0, sampleErrors }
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
    avgResources
  }
}
