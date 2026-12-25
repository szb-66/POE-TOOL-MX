import { rollItem } from '../actionProviders.js'
import { eligibleModifierTiers } from '../craftState.js'
import { findBaseById } from '../datasetIndex.js'
import { CHAOTIC_RESONATORS, FOSSIL_DEFINITIONS, FOSSIL_TAG_LABELS, createFossilPoolTransform, fossilPoolStats } from '../fossilRules.js'
import { normalizeCraftState } from '../model.js'
import { EQUIPMENT_ITEM_CLASSES, HOLLOW_FOSSIL_ITEM_CLASSES, modifierMatchesBase } from '../variantRules.js'

const FOSSIL_ALLOWED_ITEM_CLASSES = new Set([
  ...EQUIPMENT_ITEM_CLASSES,
  'Jewel',
  'AbyssJewel',
  'ClusterJewel'
])
import { corruptedImplicitCandidates, replaceImplicitWithVaal, rollCorruptedImplicit } from '../vaalRules.js'
import {
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createSeededRng,
  selectByIndex,
  summarize
} from './sessionState.js'

function emptyRareState(session) {
  return normalizeCraftState({
    rarity: 'rare', influences: session.variant.influences, implicits: session.state.implicits,
    eldritchImplicits: session.state.eldritchImplicits
  })
}

function hollowCandidates(dataset, base, session, state = emptyRareState(session)) {
  if (!HOLLOW_FOSSIL_ITEM_CLASSES.includes(base.itemClass)) return []
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: ['delve'] })
    .filter(({ modifier }) => modifier.groupId === 'AbyssJewelSocket')
}

export const GLYPHIC_CORRUPTED_ESSENCE_IDS = Object.freeze([
  'Essence_of_Hysteria',
  'Essence_of_Insanity',
  'Essence_of_Horror',
  'Essence_of_Delirium'
])
const CORRUPTED_ESSENCE_ID_SET = new Set(GLYPHIC_CORRUPTED_ESSENCE_IDS)

function glyphicCandidates(dataset, base, session, state = emptyRareState(session)) {
  const occupied = new Set([...state.prefixes, ...state.suffixes].map((entry) => entry.groupId))
  return dataset.modifiers.flatMap((modifier) => {
    if (modifier.source !== 'essence' || occupied.has(modifier.groupId) || !modifierMatchesBase(modifier, base, session.variant)) return []
    const key = modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    if (state[key].length >= base.maxAffixes[modifier.affixType]) return []
    return modifier.tiers.filter((tier) => tier.requiredLevel <= session.itemLevel && CORRUPTED_ESSENCE_ID_SET.has(tier.sourceItem?.id))
      .map((tier) => ({ modifier, tier, weight: Math.max(1, tier.weight || 1) }))
  })
}

function fossilCommonUnavailableReason(session, base, naturalPool = null) {
  if (!FOSSIL_ALLOWED_ITEM_CLASSES.has(base.itemClass)) return '共振器不能用于该底材类别'
  if (Array.isArray(naturalPool) && !naturalPool.length) return '当前数据快照没有该底材的天然词缀池，已禁用共振器以避免生成错误结果'
  if (session.state.mirrored) return '镜像物品不能使用共振器'
  if (session.state.corrupted) return '已腐化物品不能使用共振器'
  if (session.state.rarity !== 'rare') return '混乱共振器只能重铸稀有物品'
  return ''
}

function fossilSpecialUnavailableReason(dataset, session, base, definition) {
  if (!definition.supported) return definition.unsupportedReason
  if (definition.special === 'bloodstained' && !corruptedImplicitCandidates(dataset, base, session.itemLevel).length) return '当前底材和物品等级没有已验证的腐化固定词缀候选'
  if (definition.special === 'hollow' && !hollowCandidates(dataset, base, session).length) return '该底材不能生成深渊插槽词缀'
  if (definition.special === 'glyphic' && !glyphicCandidates(dataset, base, session).length) return '当前底材没有可用的 T8 腐化精华词缀'
  if (definition.special === 'fractured') {
    if (session.state.split) return '已分裂物品不能再次使用分裂化石'
    if (session.state.corrupted) return '已腐化物品不能使用分裂化石'
    if (session.state.enchanted || session.state.qualityEffect) return '带附魔的物品不能使用分裂化石'
    if (session.state.influences.length || session.variant.kind === 'influenced') return '势力物品不能使用分裂化石'
    if (session.variant.kind === 'synthesized') return '追忆（综合）物品不能使用分裂化石'
    if (session.variant.kind === 'fractured' || [...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.fractured)) return '破裂物品不能使用分裂化石'
  }
  return ''
}

export function listManualFossils(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const state = emptyRareState(session)
  const naturalPool = eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: ['natural'] })
  const facetedPool = eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: ['natural', 'delve'] })
  const commonReason = fossilCommonUnavailableReason(session, base, naturalPool)
  const items = FOSSIL_DEFINITIONS.map((definition) => {
    const specialReason = fossilSpecialUnavailableReason(dataset, session, base, definition)
    const stats = fossilPoolStats(definition.special === 'faceted' ? facetedPool : naturalPool, definition)
    const candidateCount = definition.special === 'bloodstained' ? corruptedImplicitCandidates(dataset, base, session.itemLevel).length : 0
    return {
      id: definition.id, name: definition.name, category: 'fossil', description: definition.description,
      rules: structuredClone(definition.rules), special: definition.special ?? '', supported: definition.supported,
      selectable: definition.supported && !specialReason,
      canApply: !commonReason && !specialReason,
      unavailableReason: commonReason || specialReason,
      unsupportedReason: definition.unsupportedReason,
      candidateCount,
      consequences: definition.special === 'bloodstained'
        ? `先重铸显式词缀，再从 ${candidateCount} 条候选中生成一条腐化固定词缀并永久腐化装备`
        : definition.rules.length
        ? `当前底材命中：更多 ${stats.moreCount} 项、更少 ${stats.lessCount} 项、禁止 ${stats.blockedCount} 项`
        : definition.description.replaceAll('\n', '；'),
      stats
    }
  })
  const resonators = CHAOTIC_RESONATORS.map((entry) => ({
    ...entry, canApply: !commonReason, unavailableReason: commonReason,
    cost: [{ resourceId: `resonator:${entry.id}`, resourceName: entry.name, amount: 1 }]
  }))
  return { items, resonators, supportedCount: items.filter((entry) => entry.supported).length }
}

function validateFossilSelection(dataset, session, input) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const sockets = Math.trunc(Number(input?.sockets))
  if (sockets < 1 || sockets > 4) throw new Error('共振器孔数必须为 1 至 4')
  const fossilIds = Array.isArray(input?.fossilIds) ? input.fossilIds.map(String) : []
  if (fossilIds.length !== sockets) throw new Error(`${sockets} 孔共振器必须恰好装入 ${sockets} 枚化石`)
  if (new Set(fossilIds).size !== fossilIds.length) throw new Error('同一共振器不能装入重复化石')
  const fossils = fossilIds.map((id) => FOSSIL_DEFINITIONS.find((entry) => entry.id === id))
  if (fossils.some((entry) => !entry)) throw new Error('包含未知化石')
  const naturalPool = eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, emptyRareState(session), { sources: ['natural'] })
  const reason = fossilCommonUnavailableReason(session, base, naturalPool) || fossils.map((entry) => fossilSpecialUnavailableReason(dataset, session, base, entry)).find(Boolean)
  if (reason) throw new Error(reason)
  return { base, sockets, fossils }
}

function rollSingleFossilOutcome(dataset, base, sessionTemplate, fossils, tangled, sources, rng) {
  const workSession = structuredClone(sessionTemplate)
  // Resonators ignore all metamods and overwrite all non-fractured explicit affixes
  workSession.state = normalizeCraftState({
    ...workSession.state,
    prefixes: workSession.state.prefixes.filter((entry) => entry.fractured),
    suffixes: workSession.state.suffixes.filter((entry) => entry.fractured),
    meta: { prefixesLocked: false, suffixesLocked: false, cannotRollAttack: false, cannotRollCaster: false, multimod: false }
  })
  const context = actionContext(dataset, workSession, rng)
  const guaranteedAffixes = []
  const occupiedState = normalizeCraftState(workSession.state)

  if (fossils.some((entry) => entry.special === 'hollow')) {
    const selected = selectByIndex(hollowCandidates(dataset, base, workSession, occupiedState), rng)
    if (!selected) throw new Error('该底材没有合法的深渊插槽词缀')
    guaranteedAffixes.push({ modifier: selected.modifier, tier: selected.tier, source: 'delve' })
    occupiedState[selected.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push({ ...selected.modifier, ...selected.tier, groupId: selected.modifier.groupId })
  }
  if (fossils.some((entry) => entry.special === 'glyphic')) {
    const selected = selectByIndex(glyphicCandidates(dataset, base, workSession, occupiedState), rng)
    if (!selected) throw new Error('保证词缀发生冲突，无法同时容纳腐化精华词缀')
    guaranteedAffixes.push({ modifier: selected.modifier, tier: selected.tier, source: 'essence', sourceItem: selected.tier.sourceItem })
  }

  rollItem(context, 'rare', {
    guaranteedAffixes, sources, poolTransform: createFossilPoolTransform(fossils, tangled),
    luckyValues: fossils.some((entry) => entry.special === 'sanctified')
  })
  if (fossils.some((entry) => entry.special === 'gilded') && !context.state.implicits.includes('物品会被商贩高价购买')) {
    context.state.implicits.push('物品会被商贩高价购买')
  }
  let corruptedImplicit = null
  let corruptionReplacedImplicit = null
  if (fossils.some((entry) => entry.special === 'bloodstained')) {
    corruptedImplicit = rollCorruptedImplicit(dataset, base, workSession.itemLevel, rng)
    if (!corruptedImplicit) throw new Error('当前底材和物品等级没有已验证的腐化固定词缀候选')
    corruptionReplacedImplicit = replaceImplicitWithVaal(context.state, corruptedImplicit, rng)
    context.state.corruptionOutcome = 'implicit'
    context.state.corruptionReplacedImplicit = structuredClone(corruptionReplacedImplicit)
    context.state.corrupted = true
  }
  return {
    state: normalizeCraftState(context.state),
    guaranteedAffixes,
    corruptedImplicit,
    corruptionReplacedImplicit
  }
}

export function executeManualFossils(dataset, inputSession, input) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const { base, sockets, fossils } = validateFossilSelection(dataset, session, input)
  const before = normalizeCraftState(session.state)
  const variantBefore = structuredClone(session.variant)
  const rng = createSeededRng(session.rngState)

  const occupiedState = normalizeCraftState({
    ...session.state,
    prefixes: session.state.prefixes.filter((entry) => entry.fractured),
    suffixes: session.state.suffixes.filter((entry) => entry.fractured),
    meta: { prefixesLocked: false, suffixesLocked: false, cannotRollAttack: false, cannotRollCaster: false, multimod: false }
  })

  let tangled = null
  if (fossils.some((entry) => entry.special === 'tangled')) {
    const context = actionContext(dataset, session, rng)
    const rawPool = context.resolveEligibleModifierTiers(occupiedState, { sources: ['natural'] })
    const availableTags = Object.keys(FOSSIL_TAG_LABELS).filter((tag) => !['ailment_physical_chaos', 'tagless'].includes(tag) && rawPool.some(({ modifier }) => modifier.tags.includes(tag)))
    if (availableTags.length < 2) throw new Error('当前底材没有足够的不同标签来揭示纠缠化石效果')
    const moreTag = selectByIndex(availableTags, rng)
    const blockedTag = selectByIndex(availableTags.filter((tag) => tag !== moreTag), rng)
    tangled = { moreTag, blockedTag, moreLabel: FOSSIL_TAG_LABELS[moreTag], blockedLabel: FOSSIL_TAG_LABELS[blockedTag] }
  }

  const sources = fossils.some((entry) => entry.special === 'faceted') ? ['natural', 'delve'] : ['natural']
  const isFracturedSplit = fossils.some((entry) => entry.special === 'fractured')
  const primaryOutcome = rollSingleFossilOutcome(dataset, base, session, fossils, tangled, sources, rng)

  let createdItems = null
  if (isFracturedSplit) {
    const secondaryOutcome = rollSingleFossilOutcome(dataset, base, session, fossils, tangled, sources, rng)
    primaryOutcome.state.split = true
    secondaryOutcome.state.split = true
    session.pendingSplitResults = [
      {
        itemId: session.activeItemId,
        state: normalizeCraftState(primaryOutcome.state),
        variant: structuredClone(session.variant)
      },
      {
        itemId: `${session.activeItemId}:split:${inputSession.rngState}:1`,
        state: normalizeCraftState(secondaryOutcome.state),
        variant: structuredClone(session.variant)
      }
    ]
    createdItems = structuredClone(session.pendingSplitResults)
  }

  session.state = normalizeCraftState(primaryOutcome.state)
  session.rngState = rng.state()
  const resonator = CHAOTIC_RESONATORS.find((entry) => entry.sockets === sockets)
  const costs = [
    { resourceId: `resonator:${resonator.id}`, resourceName: resonator.name, amount: 1 },
    ...fossils.map((entry) => ({ resourceId: `fossil:${entry.id}`, resourceName: entry.name, amount: 1 }))
  ]
  const action = { id: `fossil:${resonator.id}:${fossils.map((entry) => entry.id).join('+')}`, name: `${resonator.name}（${fossils.map((entry) => entry.name).join(' + ')}）` }
  const event = {
    ...summarize(before, session.state, action), operation: 'fossil', costs,
    resonator: { id: resonator.id, name: resonator.name, sockets },
    fossils: fossils.map(({ id, name, description }) => ({ id, name, description })),
    guaranteedModifiers: primaryOutcome.guaranteedAffixes.map(({ modifier, tier, sourceItem }) => ({ name: modifier.name, text: tier.text, sourceItemName: sourceItem?.name ?? '' })),
    tangled,
    createdItem: createdItems ? createdItems[1] : null,
    createdItems,
    fracturedModifier: null,
    corruptedImplicit: structuredClone(primaryOutcome.corruptedImplicit),
    corruptionReplacedImplicit: structuredClone(primaryOutcome.corruptionReplacedImplicit),
    corrupted: session.state.corrupted
  }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}
