import { rebuildMetaState, rollItem, rolledAffix } from '../actionProviders.js'
import { normalizeCraftState } from '../model.js'
import { VEILED_CURRENCY_DEFINITIONS, createVeiledGuaranteedAffix, createVeiledPlaceholder, pendingVeiledAffix, sampleVeiledOptions, veiledChaosPositions, veiledChaosUnavailableReason, veiledExaltedOutcomes, veiledExaltedUnavailableReason, veiledOptionView } from '../veiledRules.js'
import { harvestRollSources } from './harvest.js'
import {
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createSeededRng,
  selectByIndex,
  summarize
} from './sessionState.js'

function veiledRollPoolTransform(meta) {
  return (entries) => entries.filter(({ modifier }) => {
    if (meta.cannotRollAttack && (modifier.tags.includes('attack') || modifier.tags.includes('攻击'))) return false
    if (meta.cannotRollCaster && (modifier.tags.includes('caster') || modifier.tags.includes('法术'))) return false
    return true
  })
}

export function listManualVeiledCrafts(dataset, session) {
  const pending = pendingVeiledAffix(session.state)
  const optionEntries = pending ? sampleVeiledOptions(dataset, session, createSeededRng(session.rngState)) : []
  const options = optionEntries.map(veiledOptionView)
  const exaltedOutcomes = veiledExaltedOutcomes(dataset, session)
  const chaosPositions = veiledChaosPositions(dataset, session)
  const items = VEILED_CURRENCY_DEFINITIONS.map((definition) => {
    const unavailableReason = definition.kind === 'exalted'
      ? veiledExaltedUnavailableReason(dataset, session, exaltedOutcomes)
      : veiledChaosUnavailableReason(dataset, session, chaosPositions)
    const candidateCount = definition.kind === 'exalted'
      ? exaltedOutcomes.length
      : chaosPositions.length
    return { ...definition, canApply: !unavailableReason, unavailableReason, candidateCount }
  })
  return {
    items,
    total: items.length,
    executableCount: items.filter((entry) => entry.canApply).length,
    pending: pending ? { affixType: pending.affixType, index: pending.index, affix: structuredClone(pending.affix) } : null,
    options,
    canUnveil: Boolean(pending && options.length === 3),
    unveilUnavailableReason: pending && options.length < 3 ? '当前 ModGroup 阻断后不足三个合法揭露候选' : ''
  }
}

export function executeManualVeiledCraft(dataset, inputSession, actionId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const definition = VEILED_CURRENCY_DEFINITIONS.find((entry) => entry.id === actionId)
  if (!definition) throw new Error('未知加密制作通货')
  const catalog = listManualVeiledCrafts(dataset, session)
  const availability = catalog.items.find((entry) => entry.id === actionId)
  if (!availability?.canApply) throw new Error(availability?.unavailableReason || '当前状态不能使用该加密通货')

  const before = normalizeCraftState(session.state)
  const rng = createSeededRng(session.rngState)
  const details = { operation: definition.kind, costs: structuredClone(definition.cost) }

  if (definition.kind === 'exalted') {
    const outcome = selectByIndex(veiledExaltedOutcomes(dataset, session), rng)
    const key = outcome.removeType === 'prefix' ? 'prefixes' : 'suffixes'
    const [removed] = session.state[key].splice(outcome.removeIndex, 1)
    rebuildMetaState(session.state)
    const affixType = selectByIndex(outcome.positions, rng)
    const placeholder = createVeiledPlaceholder(affixType)
    session.state[affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(placeholder)
    details.removedModifier = structuredClone(removed)
    details.pendingVeil = structuredClone(placeholder)
  } else {
    const startingMeta = structuredClone(session.state.meta)
    const affixType = selectByIndex(veiledChaosPositions(dataset, session), rng)
    const context = actionContext(dataset, session, rng)
    rollItem(context, 'rare', {
      guaranteedAffix: createVeiledGuaranteedAffix(affixType),
      sources: harvestRollSources(session),
      poolTransform: veiledRollPoolTransform(startingMeta)
    })
    session.state = context.state
    details.pendingVeil = structuredClone(pendingVeiledAffix(session.state)?.affix)
    details.respectedRollMeta = {
      cannotRollAttack: startingMeta.cannotRollAttack,
      cannotRollCaster: startingMeta.cannotRollCaster
    }
  }

  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: definition.id, name: definition.name }
  const event = { ...summarize(before, session.state, action), ...details }
  session.history.push({ before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState, auxBefore, auxAfter: captureSessionAux(session), event })
  session.future = []
  return { session, event }
}

export function executeSelectManualVeiledOption(dataset, inputSession, modifierId, tierId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const pending = pendingVeiledAffix(session.state)
  if (!pending) throw new Error('当前装备没有未揭露词缀')
  const optionEntries = sampleVeiledOptions(dataset, session, createSeededRng(session.rngState))
  if (optionEntries.length !== 3) throw new Error('当前状态不足三个合法揭露候选')
  const selected = optionEntries.find((entry) => entry.modifier.id === modifierId && entry.tier.id === tierId)
  if (!selected) throw new Error('所选词缀不在当前三个揭露选项中')

  const before = normalizeCraftState(session.state)
  const rng = createSeededRng(session.rngState)
  const key = pending.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const revealed = rolledAffix(selected.modifier, selected.tier, rng, { source: 'veiled' })
  session.state[key].splice(pending.index, 1, revealed)
  rebuildMetaState(session.state)
  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: 'veiled:unveil', name: '揭露加密词缀' }
  const event = {
    ...summarize(before, session.state, action), operation: 'unveil',
    unveilOptions: optionEntries.map(veiledOptionView),
    selectedModifier: structuredClone(revealed)
  }
  session.history.push({ before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState, auxBefore, auxAfter: captureSessionAux(session), event })
  session.future = []
  return { session, event }
}
