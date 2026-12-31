import { addRandomAffix, pickWeighted, rebuildMetaState } from '../actionProviders.js'
import { effectiveLockedCount, resolveProtectedAffixSet } from '../craftState.js'
import { findBaseById } from '../datasetIndex.js'
import { ELDRITCH_CURRENCY_DEFINITIONS, conflictUpgradeChance, eldritchDominance, eldritchImplicitCandidates, replaceEldritchTier, rolledEldritchImplicit } from '../eldritchRules.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { normalizeCraftState } from '../model.js'
import {
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createSeededRng,
  selectByIndex,
  summarize
} from './sessionState.js'

const ELDRITCH_COMPATIBLE_INFLUENCES = new Set(['searing-exarch', 'eater-of-worlds'])

function hasIncompatibleEldritchInfluence(influences = []) {
  return (Array.isArray(influences) ? influences : []).some(
    (entry) => Boolean(entry) && !ELDRITCH_COMPATIBLE_INFLUENCES.has(String(entry))
  )
}

function eldritchCommonUnavailableReason(session, base) {
  if (!['Helmet', 'Gloves', 'Boots', 'BodyArmour'].includes(base.itemClass)) return '古灵通货只能用于头盔、手套、鞋子或身体护甲'
  if (session.state.corrupted) return '已腐化物品不能使用古灵通货'
  if (session.state.mirrored) return '镜像物品不能使用古灵通货'
  if (hasIncompatibleEldritchInfluence(session.state.influences) || hasIncompatibleEldritchInfluence(session.variant?.influences)) {
    return '塑界、裂界或征服者势力物品不能使用古灵通货'
  }
  if (session.variant?.kind === 'synthesized') return '追忆（综合）底材不能使用古灵通货'
  return ''
}

function eldritchNaturalPool(dataset, session, base, affixType) {
  const context = actionContext(dataset, session, () => 0.5)
  return context.resolveEligibleModifierTiers(session.state, { sources: ['natural'], affixType })
    .filter(({ modifier }) => !blockedByRollMeta(session.state, modifier))
}

function eldritchAnnulCandidates(_dataset, state, affixType, rng = null) {
  const key = affixType === 'prefix' ? 'prefixes' : 'suffixes'
  if (rng) {
    const protectedSet = resolveProtectedAffixSet(state, rng)
    return state[key].filter((affix) => !protectedSet.has(affix))
  }
  if (state[key].length <= effectiveLockedCount(state, affixType)) return []
  return state[key].filter((affix) => !affix.fractured)
}

function eldritchAvailability(dataset, session, base, definition) {
  const commonReason = eldritchCommonUnavailableReason(session, base)
  if (commonReason) return { reason: commonReason, candidateCount: 0 }
  if (definition.kind === 'implicit') {
    const excludeFamilyId = session.state.eldritchImplicits?.[definition.source]?.familyId ?? null
    const candidates = eldritchImplicitCandidates(dataset, base, session.itemLevel, definition.source, definition.tier, { excludeFamilyId })
    const emptyReason = excludeFamilyId ? '当前底材、物品等级和阶级没有其他可用古灵隐式' : '当前底材、物品等级和阶级没有可用古灵隐式'
    return { reason: candidates.length ? '' : emptyReason, candidateCount: candidates.length }
  }
  if (definition.kind === 'conflict') {
    const both = session.state.eldritchImplicits.exarch && session.state.eldritchImplicits.eater
    return { reason: both ? '' : '冲突石需要装备同时拥有焚界者和灭界者隐式', candidateCount: both ? 2 : 0 }
  }
  const dominance = eldritchDominance(session.state)
  if (!dominance.source) return { reason: '当前没有唯一支配方：两侧同阶时不能使用支配通货', candidateCount: 0 }
  if (definition.kind === 'chaos' && session.state.rarity !== 'rare') return { reason: '古灵混沌石只能重铸稀有物品', candidateCount: 0 }
  if (definition.kind === 'exalted' && session.state.rarity !== 'rare') return { reason: '古灵崇高石只能用于稀有物品', candidateCount: 0 }
  if (definition.kind === 'annulment' && !['magic', 'rare'].includes(session.state.rarity)) return { reason: '古灵无效石只能用于魔法或稀有物品', candidateCount: 0 }
  if (definition.kind === 'annulment') {
    const candidates = eldritchAnnulCandidates(dataset, session.state, dominance.affixType)
    return { reason: candidates.length ? '' : '目标侧没有符合元工艺保护规则的可移除词缀', candidateCount: candidates.length, dominance }
  }
  let poolSession = session
  if (definition.kind === 'chaos') {
    poolSession = structuredClone(session)
    const key = dominance.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    poolSession.state[key] = poolSession.state[key].filter((entry) => entry.fractured)
    rebuildMetaState(poolSession.state)
    if (poolSession.state[key].length >= base.maxAffixes[dominance.affixType]) {
      return { reason: `目标${dominance.affixType === 'prefix' ? '前缀' : '后缀'}位已全部被破裂词缀占满`, candidateCount: 0, dominance }
    }
  }
  const candidates = eldritchNaturalPool(dataset, poolSession, base, dominance.affixType)
  if (definition.kind === 'exalted') {
    const key = dominance.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    if (session.state[key].length >= base.maxAffixes[dominance.affixType]) return { reason: `目标${dominance.affixType === 'prefix' ? '前缀' : '后缀'}位已满`, candidateCount: 0, dominance }
  }
  return { reason: candidates.length ? '' : '目标侧没有符合底材、物品等级和元工艺的天然词缀', candidateCount: candidates.length, dominance }
}

export function listManualEldritchCrafts(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const dominance = eldritchDominance(session.state)
  const items = ELDRITCH_CURRENCY_DEFINITIONS.map((definition) => {
    const availability = eldritchAvailability(dataset, session, base, definition)
    const conflictProbabilities = definition.kind === 'conflict' && session.state.eldritchImplicits.exarch && session.state.eldritchImplicits.eater ? {
      exarch: conflictUpgradeChance(session.state.eldritchImplicits.exarch.tier, session.state.eldritchImplicits.eater.tier),
      eater: conflictUpgradeChance(session.state.eldritchImplicits.eater.tier, session.state.eldritchImplicits.exarch.tier),
      basis: '社区实测估计'
    } : null
    return {
      ...structuredClone(definition), canApply: !availability.reason, selectable: !availability.reason,
      unavailableReason: availability.reason, candidateCount: availability.candidateCount,
      targetAffixType: availability.dominance?.affixType ?? (definition.kind === 'implicit' ? '隐式' : null),
      dominance: availability.dominance ?? dominance, conflictProbabilities
    }
  })
  return { items, total: items.length, executableCount: items.filter((entry) => entry.canApply).length, dominance }
}

function rollEldritchTargetCount(rng, preservedCount) {
  const roll = rng()
  const total = roll < 8 / 12 ? 4 : roll < 11 / 12 ? 5 : 6
  return Math.max(1, Math.min(3, total - preservedCount))
}

export function executeManualEldritchCraft(dataset, inputSession, actionId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const definition = ELDRITCH_CURRENCY_DEFINITIONS.find((entry) => entry.id === actionId)
  if (!definition) throw new Error('未知古灵通货')
  const availability = eldritchAvailability(dataset, session, base, definition)
  if (availability.reason) throw new Error(availability.reason)

  const before = normalizeCraftState(session.state)
  const rng = createSeededRng(session.rngState)
  const dominanceBefore = eldritchDominance(before)
  const details = { operation: definition.kind, costs: structuredClone(definition.cost), eldritchBefore: structuredClone(before.eldritchImplicits) }

  if (definition.kind === 'implicit') {
    const excludeFamilyId = session.state.eldritchImplicits?.[definition.source]?.familyId ?? null
    const selected = pickWeighted(eldritchImplicitCandidates(dataset, base, session.itemLevel, definition.source, definition.tier, { excludeFamilyId }), rng)
    if (!selected) throw new Error('当前状态没有其他可用古灵隐式')
    session.state.baseImplicits = []
    session.state.implicits = []
    session.state.eldritchImplicits[definition.source] = rolledEldritchImplicit(selected.family, selected.tier, base, rng)
    details.implicitSource = definition.source
  } else if (definition.kind === 'chaos') {
    const affixType = dominanceBefore.affixType
    const key = affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const oppositeKey = affixType === 'prefix' ? 'suffixes' : 'prefixes'
    session.state[key] = session.state[key].filter((entry) => entry.fractured)
    rebuildMetaState(session.state)
    const targetCount = Math.max(1, Math.min(base.maxAffixes[affixType], rollEldritchTargetCount(rng, session.state[oppositeKey].length)))
    const context = actionContext(dataset, session, rng)
    while (session.state[key].length < targetCount && addRandomAffix(context, { forcedType: affixType, sources: ['natural'] })) {}
    details.targetAffixType = affixType
    details.targetCount = targetCount
    details.respectedRollMeta = {
      cannotRollAttack: Boolean(session.state.meta.cannotRollAttack),
      cannotRollCaster: Boolean(session.state.meta.cannotRollCaster)
    }
  } else if (definition.kind === 'exalted') {
    const context = actionContext(dataset, session, rng)
    if (!addRandomAffix(context, { forcedType: dominanceBefore.affixType, sources: ['natural'] })) throw new Error('目标侧没有合法可添加词缀')
    details.targetAffixType = dominanceBefore.affixType
  } else if (definition.kind === 'annulment') {
    const candidates = eldritchAnnulCandidates(dataset, session.state, dominanceBefore.affixType, rng)
    const affix = selectByIndex(candidates, rng)
    const key = dominanceBefore.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    session.state[key] = session.state[key].filter((entry) => entry !== affix)
    rebuildMetaState(session.state)
    details.targetAffixType = dominanceBefore.affixType
    details.removedModifier = structuredClone(affix)
  } else if (definition.kind === 'conflict') {
    const exarch = session.state.eldritchImplicits.exarch
    const eater = session.state.eldritchImplicits.eater
    const exarchChance = conflictUpgradeChance(exarch.tier, eater.tier)
    const upgradeSource = rng() < exarchChance ? 'exarch' : 'eater'
    const downgradeSource = upgradeSource === 'exarch' ? 'eater' : 'exarch'
    const upgrade = session.state.eldritchImplicits[upgradeSource]
    const downgrade = session.state.eldritchImplicits[downgradeSource]
    session.state.eldritchImplicits[upgradeSource] = replaceEldritchTier(dataset, upgrade, Math.min(6, upgrade.tier + 1), base, rng)
    session.state.eldritchImplicits[downgradeSource] = replaceEldritchTier(dataset, downgrade, downgrade.tier - 1, base, rng)
    details.conflict = { upgradeSource, downgradeSource, exarchUpgradeChance: exarchChance, eaterUpgradeChance: 1 - exarchChance, basis: '社区实测估计' }
  }

  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: definition.id, name: definition.name }
  const event = {
    ...summarize(before, session.state, action), ...details,
    dominanceBefore, dominanceAfter: eldritchDominance(session.state), eldritchAfter: structuredClone(session.state.eldritchImplicits)
  }
  session.history.push({ before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState, auxBefore, auxAfter: captureSessionAux(session), event })
  session.future = []
  return { session, event }
}
