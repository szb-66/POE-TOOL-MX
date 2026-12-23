import { rebuildMetaState, rollItem, rolledAffix } from '../actionProviders.js'
import { clearMutableAffixes, resolveProtectedAffixSet } from '../craftState.js'
import { findModifierById } from '../datasetIndex.js'
import { normalizeCraftState } from '../model.js'
import { VEILED_CURRENCY_DEFINITIONS, availableVeiledPositions, createVeiledGuaranteedAffix, createVeiledPlaceholder, pendingVeiledAffix, sampleVeiledOptions, veiledCandidateFamilyCount, veiledChaosPositions, veiledChaosUnavailableReason, veiledExaltedOutcomes, veiledExaltedUnavailableReason, veiledOptionView } from '../veiledRules.js'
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

function lockedPendingUnveilOptions(session, pending) {
  if (!pending) return []
  const locked = Array.isArray(session.pendingUnveilOptions) ? session.pendingUnveilOptions : []
  if (locked.length !== 3) return []
  return locked.every((entry) => entry && entry.affixType === pending.affixType && entry.modifierId && entry.tierId)
    ? locked
    : []
}

export function listManualVeiledCrafts(dataset, session) {
  const pending = pendingVeiledAffix(session.state)
  const lockedOptions = lockedPendingUnveilOptions(session, pending)
  const unveilOpened = lockedOptions.length === 3
  const options = unveilOpened ? structuredClone(lockedOptions) : []
  const availableFamilyCount = pending ? veiledCandidateFamilyCount(dataset, session, pending.affixType) : 0
  const canOpenUnveil = Boolean(pending && !unveilOpened && availableFamilyCount >= 3)
  const openUnveilUnavailableReason = !pending
    ? ''
    : unveilOpened
      ? '揭露选项已锁定，请直接三选一'
      : availableFamilyCount < 3
        ? '当前 ModGroup 阻断后不足三个合法揭露候选'
        : ''
  const canUnveil = Boolean(pending && unveilOpened)
  const unveilUnavailableReason = !pending
    ? ''
    : unveilOpened
      ? ''
      : availableFamilyCount < 3
        ? '当前 ModGroup 阻断后不足三个合法揭露候选'
        : '请先点击打开揭露以锁定三个候选词缀'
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
    unveilOpened,
    options,
    availableFamilyCount,
    canOpenUnveil,
    openUnveilUnavailableReason,
    canUnveil,
    unveilUnavailableReason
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
  const unveilOptionsBefore = structuredClone(session.pendingUnveilOptions ?? [])
  const rng = createSeededRng(session.rngState)
  const details = { operation: definition.kind, costs: structuredClone(definition.cost) }
  session.pendingUnveilOptions = []

  if (definition.kind === 'exalted') {
    const outcome = selectByIndex(veiledExaltedOutcomes(dataset, session, rng), rng)
    const key = outcome.removeType === 'prefix' ? 'prefixes' : 'suffixes'
    const [removed] = session.state[key].splice(outcome.removeIndex, 1)
    rebuildMetaState(session.state)
    const affixType = selectByIndex(outcome.positions, rng)
    const placeholder = createVeiledPlaceholder(affixType)
    session.state[affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(placeholder)
    details.removedModifier = structuredClone(removed)
    details.pendingVeil = structuredClone(placeholder)
  } else {
    const context = actionContext(dataset, session, rng)
    const protectedSet = resolveProtectedAffixSet(context.state, rng)
    clearMutableAffixes(context.state, rng, protectedSet)
    rebuildMetaState(context.state)
    const effectiveRollMeta = {
      cannotRollAttack: Boolean(context.state.meta.cannotRollAttack),
      cannotRollCaster: Boolean(context.state.meta.cannotRollCaster)
    }
    const retainedVeiled = [...context.state.prefixes, ...context.state.suffixes].some(
      (affix) => affix.veiled || affix.source === 'veiled-pending' || affix.source === 'veiled'
    )
    const positions = retainedVeiled ? [] : availableVeiledPositions(dataset, session, context.state)
    const affixType = positions.length ? selectByIndex(positions, rng) : null
    rollItem(context, 'rare', {
      guaranteedAffix: affixType ? createVeiledGuaranteedAffix(affixType) : null,
      sources: harvestRollSources(session),
      poolTransform: veiledRollPoolTransform(effectiveRollMeta),
      skipClear: true
    })
    session.state = context.state
    details.pendingVeil = structuredClone(pendingVeiledAffix(session.state)?.affix)
    details.respectedRollMeta = effectiveRollMeta
  }

  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: definition.id, name: definition.name }
  const event = { ...summarize(before, session.state, action), ...details }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    auxBefore, auxAfter: captureSessionAux(session),
    unveilOptionsBefore, unveilOptionsAfter: [],
    event
  })
  session.future = []
  return { session, event }
}

export function executeOpenManualVeiledUnveil(dataset, inputSession) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const pending = pendingVeiledAffix(session.state)
  if (!pending) throw new Error('当前装备没有未揭露词缀')
  if (lockedPendingUnveilOptions(session, pending).length === 3) {
    throw new Error('当前加密词缀已锁定三个揭露选项，请直接三选一')
  }

  const before = normalizeCraftState(session.state)
  const unveilOptionsBefore = structuredClone(session.pendingUnveilOptions ?? [])
  const rng = createSeededRng(session.rngState)
  const optionEntries = sampleVeiledOptions(dataset, session, rng)
  if (optionEntries.length !== 3) throw new Error('当前 ModGroup 阻断后不足三个合法揭露候选')

  const lockedOptions = optionEntries.map(veiledOptionView)
  session.pendingUnveilOptions = structuredClone(lockedOptions)
  session.rngState = rng.state()
  const action = { id: 'veiled:open-unveil', name: '打开揭露界面' }
  const event = {
    ...summarize(before, session.state, action),
    operation: 'open-unveil',
    costs: [],
    unveilOptions: structuredClone(lockedOptions),
    summary: '打开揭露界面：已锁定 3 个候选词缀'
  }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    auxBefore, auxAfter: captureSessionAux(session),
    unveilOptionsBefore, unveilOptionsAfter: structuredClone(lockedOptions),
    event
  })
  session.future = []
  return { session, event, options: structuredClone(lockedOptions) }
}

export function executeSelectManualVeiledOption(dataset, inputSession, modifierId, tierId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const pending = pendingVeiledAffix(session.state)
  if (!pending) throw new Error('当前装备没有未揭露词缀')
  const lockedOptions = lockedPendingUnveilOptions(session, pending)
  if (lockedOptions.length !== 3) throw new Error('请先打开揭露界面锁定三个候选选项')
  const selectedView = lockedOptions.find((entry) => entry.modifierId === modifierId && entry.tierId === tierId)
  if (!selectedView) throw new Error('所选词缀不在当前已锁定的三个揭露选项中')
  const modifier = findModifierById(dataset, selectedView.modifierId)
  const tier = modifier?.tiers.find((entry) => entry.id === selectedView.tierId)
  if (!modifier || !tier) throw new Error('所选揭露词缀数据不存在')
  const existingAffixes = [...session.state.prefixes, ...session.state.suffixes].filter((entry) => entry !== pending.affix)
  if (existingAffixes.some((entry) => entry.groupId === modifier.groupId)) {
    throw new Error('装备已存在相同 Mod Group 的词缀，无法选择该揭露选项')
  }

  const before = normalizeCraftState(session.state)
  const unveilOptionsBefore = structuredClone(lockedOptions)
  const rng = createSeededRng(session.rngState)
  const key = pending.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const revealed = rolledAffix(modifier, tier, rng, { source: 'veiled' })
  session.state[key].splice(pending.index, 1, revealed)
  session.pendingUnveilOptions = []
  rebuildMetaState(session.state)
  session.state = normalizeCraftState(session.state)
  session.rngState = rng.state()
  const action = { id: 'veiled:unveil', name: '揭露加密词缀' }
  const event = {
    ...summarize(before, session.state, action),
    operation: 'unveil',
    costs: [],
    unveilOptions: structuredClone(lockedOptions),
    selectedModifier: structuredClone(revealed)
  }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    auxBefore, auxAfter: captureSessionAux(session),
    unveilOptionsBefore, unveilOptionsAfter: [],
    event
  })
  session.future = []
  return { session, event }
}
