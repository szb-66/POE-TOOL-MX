import { addRandomAffix, rebuildMetaState, rollItem, rolledAffix } from '../actionProviders.js'
import { removeAffix } from '../craftState.js'
import { findBaseById } from '../datasetIndex.js'
import { INFLUENCE_CURRENCY_DEFINITIONS, INFLUENCE_LABELS, awakenersOrbUnavailableReason, createDonorAffix, dominancePairs, dominanceUnavailableReason, donorTierCandidates, influenceAffixes, influenceExaltedCandidates, influenceExaltedUnavailableReason, itemInfluences } from '../influenceRules.js'
import { normalizeCraftState } from '../model.js'
import {
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createManualSession,
  createSeededRng,
  selectByIndex,
  summarize
} from './sessionState.js'

function influencePoolTransform(influence) {
  return (entries) => entries.filter(({ modifier }) => modifier.influences?.includes(influence))
}

export function listManualInfluenceCrafts(dataset, session) {
  const items = INFLUENCE_CURRENCY_DEFINITIONS.map((definition) => {
    let unavailableReason = ''
    let candidateCount = 0
    if (definition.kind === 'exalted') {
      unavailableReason = influenceExaltedUnavailableReason(dataset, session, definition.influence)
      candidateCount = influenceExaltedCandidates(dataset, session, definition.influence).length
    } else if (definition.kind === 'dominance') {
      unavailableReason = dominanceUnavailableReason(dataset, session)
      candidateCount = dominancePairs(dataset, session).length
    } else {
      unavailableReason = awakenersOrbUnavailableReason(dataset, session, session.awakenerDonor ?? null)
      const receiverInfluence = itemInfluences(session)[0]
      const donorInfluence = itemInfluences(session.awakenerDonor ?? {})[0]
      candidateCount = receiverInfluence && donorInfluence
        ? influenceAffixes(dataset, session, receiverInfluence).length * influenceAffixes(dataset, session.awakenerDonor, donorInfluence).length
        : 0
    }
    return { ...definition, canApply: !unavailableReason, unavailableReason, candidateCount }
  })
  return {
    items, total: items.length, executableCount: items.filter((entry) => entry.canApply).length,
    donor: session.awakenerDonor ?? null,
    influenceLabels: INFLUENCE_LABELS
  }
}

export function listManualAwakenerDonorCandidates(dataset, receiverSession, input = {}) {
  const receiverBase = findBaseById(dataset, receiverSession.baseId)
  if (!receiverBase) throw new Error('受体底材不存在')
  const bases = dataset.bases.filter((entry) => entry.itemClass === receiverBase.itemClass).map((entry) => ({
    id: entry.id, name: entry.name, displayName: entry.displayName, itemClass: entry.itemClass, requiredLevel: entry.requiredLevel
  }))
  const receiverInfluences = new Set(itemInfluences(receiverSession))
  const influences = Object.entries(INFLUENCE_LABELS).filter(([id]) => !receiverInfluences.has(id)).map(([id, label]) => ({ id, label }))
  const candidates = input.baseId && input.influence ? donorTierCandidates(dataset, receiverSession, input).map((entry) => ({
    modifierId: entry.modifierId, tierId: entry.tierId, affixType: entry.affixType, name: entry.name,
    tierName: entry.tierName, text: entry.text, displayTags: entry.displayTags, weight: entry.weight,
    requiredLevel: entry.tier.requiredLevel
  })) : []
  return { bases, influences, candidates }
}

export function executeConfigureManualAwakenerDonor(dataset, inputSession, input) {
  const session = structuredClone(inputSession)
  const options = donorTierCandidates(dataset, session, input)
  const selected = options.find((entry) => entry.modifierId === input.modifierId && entry.tierId === input.tierId)
  if (!selected) throw new Error('所选供体词缀不适用于当前底材、势力或物品等级')
  const donor = createManualSession(dataset, {
    baseId: input.baseId, itemLevel: input.itemLevel,
    variant: { kind: 'influenced', influences: [input.influence] },
    seed: (Number(input.seed) >>> 0) || session.rngState || 1
  })
  const rng = createSeededRng(donor.rngState)
  const affix = createDonorAffix(selected.modifier, selected.tier, rng)
  donor.state.rarity = 'magic'
  donor.state[affix.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(affix)
  donor.state = normalizeCraftState(donor.state)
  donor.initialState = structuredClone(donor.state)
  donor.rngState = rng.state()
  session.awakenerDonor = donor
  return {
    session,
    event: { actionId: 'influence:configure-donor', actionName: '配置觉醒者供体', summary: `已配置${INFLUENCE_LABELS[input.influence]}供体：${affix.tierName} ${affix.rolledText}` }
  }
}

export function executeClearManualAwakenerDonor(inputSession) {
  const session = structuredClone(inputSession)
  session.awakenerDonor = null
  return {
    session,
    event: { actionId: 'influence:clear-donor', actionName: '清除觉醒者供体', summary: '已清除觉醒者之石供体' }
  }
}

export function executeManualInfluenceCraft(dataset, inputSession, actionId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  session.awakenerDonor ??= null
  const definition = INFLUENCE_CURRENCY_DEFINITIONS.find((entry) => entry.id === actionId)
  if (!definition) throw new Error('未知势力制作通货')
  const catalog = listManualInfluenceCrafts(dataset, session)
  const availability = catalog.items.find((entry) => entry.id === actionId)
  if (!availability?.canApply) throw new Error(availability?.unavailableReason || '当前状态不能使用该势力通货')

  const before = normalizeCraftState(session.state)
  const variantBefore = structuredClone(session.variant)
  const donorBefore = structuredClone(session.awakenerDonor)
  const rng = createSeededRng(session.rngState)
  const details = { operation: definition.kind, costs: structuredClone(definition.cost) }

  if (definition.kind === 'exalted') {
    session.variant = { kind: 'influenced', influences: [definition.influence], fracturedTierId: null, implicits: [] }
    session.state.influences = [definition.influence]
    const context = actionContext(dataset, session, rng)
    const prefixCount = session.state.prefixes.length
    const suffixCount = session.state.suffixes.length
    if (!addRandomAffix(context, { sources: ['natural'], poolTransform: influencePoolTransform(definition.influence) })) {
      throw new Error(`没有可添加的${INFLUENCE_LABELS[definition.influence]}词缀`)
    }
    details.influenceChange = { before: [], after: [definition.influence] }
    details.addedInfluenceModifier = structuredClone(session.state.prefixes[prefixCount] ?? session.state.suffixes[suffixCount])
  } else if (definition.kind === 'dominance') {
    const pairs = dominancePairs(dataset, session, rng)
    if (!pairs.length) {
      throw new Error('部分锁词本次随机保护了全部可移除势力词缀，没有合法的统御宝珠配对')
    }
    const removableEntries = []
    const upgradesByRemoval = new Map()
    for (const pair of pairs) {
      if (!upgradesByRemoval.has(pair.removal.affix)) {
        upgradesByRemoval.set(pair.removal.affix, [])
        removableEntries.push(pair.removal)
      }
      upgradesByRemoval.get(pair.removal.affix).push(pair.upgrade)
    }
    const removal = selectByIndex(removableEntries, rng)
    const upgrade = selectByIndex(upgradesByRemoval.get(removal.affix), rng)
    removeAffix(session.state, { type: removal.affix.affixType, entry: removal.affix })
    removeAffix(session.state, { type: upgrade.affix.affixType, entry: upgrade.affix })
    const upgradedAffix = rolledAffix(upgrade.upgrade.modifier, upgrade.upgrade.tier, rng, { source: upgrade.influence })
    session.state[upgradedAffix.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(upgradedAffix)
    rebuildMetaState(session.state)
    details.removedModifier = structuredClone(removal.affix)
    details.upgradedFrom = structuredClone(upgrade.affix)
    details.upgradedTo = structuredClone(upgradedAffix)
    details.rerolledElevated = upgrade.upgrade.rerollOnly
  } else {
    const donor = session.awakenerDonor
    const receiverInfluence = itemInfluences(session)[0]
    const donorInfluence = itemInfluences(donor)[0]
    const receiverPick = selectByIndex(influenceAffixes(dataset, session, receiverInfluence), rng)
    const donorPick = selectByIndex(influenceAffixes(dataset, donor, donorInfluence), rng)
    let inherited = [receiverPick, donorPick]
    let discardedConflict = null
    if (receiverPick.modifier.groupId === donorPick.modifier.groupId) {
      const keepIndex = rng() < 0.5 ? 0 : 1
      discardedConflict = inherited[1 - keepIndex]
      inherited = [inherited[keepIndex]]
    }
    const influences = [receiverInfluence, donorInfluence]
    session.variant = { kind: 'influenced', influences, fracturedTierId: null, implicits: [] }
    session.state = normalizeCraftState({
      ...session.state, rarity: 'rare', prefixes: [], suffixes: [], influences,
      eldritchImplicits: { exarch: null, eater: null },
      meta: { prefixesLocked: false, suffixesLocked: false, cannotRollAttack: false, cannotRollCaster: false, multimod: false }
    })
    const context = actionContext(dataset, session, rng)
    rollItem(context, 'rare', {
      guaranteedAffixes: inherited.map(({ modifier, affix, influence }) => ({
        modifier, tier: modifier.tiers.find((entry) => entry.id === affix.tierId), source: influence
      })),
      sources: ['natural']
    })
    session.state = context.state
    session.awakenerDonor = null
    details.inheritedModifiers = inherited.map(({ affix, influence }) => ({ influence, modifier: structuredClone(affix) }))
    details.discardedConflict = discardedConflict ? { influence: discardedConflict.influence, modifier: structuredClone(discardedConflict.affix) } : null
    details.influenceChange = { before: [receiverInfluence], after: influences }
    details.donorConsumed = true
  }

  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: definition.id, name: definition.name }
  const event = { ...summarize(before, session.state, action), ...details }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), donorBefore, donorAfter: structuredClone(session.awakenerDonor), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}
