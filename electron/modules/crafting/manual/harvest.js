import { addRandomAffix, bucketModifierFamilies, pickWeighted, rebuildMetaState, rollItem, rolledAffix } from '../actionProviders.js'
import { clearMutableAffixes, effectiveLockedCount, eligibleModifierTiers, mutableAffixes, removeAffix, resolveProtectedAffixSet } from '../craftState.js'
import { findBaseById, findModifierById } from '../datasetIndex.js'
import { HARVEST_CATEGORY_LABELS, HARVEST_INFLUENCES, HARVEST_LESS_MULTIPLIER, HARVEST_MORE_MULTIPLIER, HARVEST_TAG_LABELS, blockedByRollMeta, conversionSources, conversionTargets, createSameTypePoolTransform, existingHarvestTags, getHarvestTendencyUncertainty, harvestCraftCategory, harvestUnavailableExplanation, isEquipmentHarvestCraft, qualityEffectMatchesBase } from '../harvestRules.js'
import { normalizeCraftState } from '../model.js'
import { EQUIPMENT_ITEM_CLASSES } from '../variantRules.js'
import {
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createSeededRng,
  selectByIndex,
  summarize
} from './sessionState.js'

export function harvestRollSources(session) {
  return ['natural', ...new Set(session.state.influences ?? session.variant.influences ?? [])]
}

function harvestReforgeState(session, rng = () => 0) {
  const state = normalizeCraftState(session.state)
  clearMutableAffixes(state, rng)
  rebuildMetaState(state)
  return state
}

function sideCanMutate(state, affixType) {
  const key = affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const list = state[key] ?? []
  return list.some((entry) => !entry.fractured) && list.length > effectiveLockedCount(state, affixType)
}

function candidateFitsState(entry, state, base) {
  const key = entry.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const limit = state.rarity === 'magic' ? 1 : base.maxAffixes[entry.modifier.affixType]
  return state[key].length < limit && !blockedByRollMeta(state, entry.modifier)
}

function harvestTagCandidates(dataset, base, session, tag, state = harvestReforgeState(session), sources = harvestRollSources(session)) {
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources })
    .filter((entry) => entry.modifier.tags.includes(tag) && candidateFitsState(entry, state, base))
}

function viableAugmentCandidates(dataset, base, session, tag) {
  if (!tag) return []
  const state = session.state
  const hasExistingRemovable = mutableAffixes(state, { respectMeta: true }).length > 0
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: ['natural'] })
    .filter((entry) => {
      if (!entry.modifier.tags.includes(tag) || !candidateFitsState(entry, state, base)) return false
      if (hasExistingRemovable) return true
      const addedSide = entry.modifier.affixType
      const sideCountAfterAdd = state[addedSide === 'prefix' ? 'prefixes' : 'suffixes'].length + 1
      return sideCountAfterAdd > effectiveLockedCount(state, addedSide)
    })
}

function influenceReforgeCandidates(dataset, base, session, state = harvestReforgeState(session)) {
  const influences = new Set(session.state.influences)
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: harvestRollSources(session) })
    .filter((entry) => entry.modifier.influences.some((influence) => influences.has(influence)) && candidateFitsState(entry, state, base))
}

function influenceSets(count, current) {
  const values = []
  if (count === 1) HARVEST_INFLUENCES.forEach((entry) => values.push([entry]))
  else for (let index = 0; index < HARVEST_INFLUENCES.length; index += 1) {
    for (let other = index + 1; other < HARVEST_INFLUENCES.length; other += 1) values.push([HARVEST_INFLUENCES[index], HARVEST_INFLUENCES[other]])
  }
  const oldKey = [...current].sort().join('+')
  return values.filter((entry) => [...entry].sort().join('+') !== oldKey)
}

function randomizeInfluenceBlockedReason(dataset, session) {
  if (!session.state.influences.length) return '只有势力物品能随机化势力类型'
  if (session.state.influences.length > 2) return '势力数量必须为一至二种'
  const lockedInfluenced = [...session.state.prefixes, ...session.state.suffixes].some((affix) => {
    const modifier = findModifierById(dataset, affix.modifierId)
    const locked = effectiveLockedCount(session.state, affix.affixType) > 0
    return locked && modifier?.influences?.length
  })
  if (lockedInfluenced) return '锁定侧含有势力词缀，随机势力会产生非法保留结果'
  return ''
}

const HARVEST_JEWEL_ITEM_CLASSES = new Set(['Jewel', 'AbyssJewel'])
const HARVEST_JEWEL_ALLOWED_EFFECTS = new Set([
  'reforge_tag',
  'reforge_more_likely',
  'reforge_less_likely',
  'convert_resistance',
  'convert_damage',
  'remove_add_tag'
])

function harvestCommonReason(session, base, craft = null) {
  const isEquip = EQUIPMENT_ITEM_CLASSES.includes(base.itemClass)
  const isJewelAllowed = HARVEST_JEWEL_ITEM_CLASSES.has(base.itemClass)
    && (!craft || HARVEST_JEWEL_ALLOWED_EFFECTS.has(craft.effectKind))
  if (!isEquip && !isJewelAllowed) return '该配方不能用于当前底材类别'
  if (session.state.corrupted) return '已腐化物品不能使用此花园工艺'
  return ''
}

function harvestCraftAvailability(dataset, session, base, craft) {
  if (!isEquipmentHarvestCraft(craft)) return { canApply: false, reason: harvestUnavailableExplanation(craft.effectKind), candidateCount: 0 }
  if (['synthesize_item', 'white_socket'].includes(craft.effectKind)) return { canApply: false, reason: harvestUnavailableExplanation(craft.effectKind), candidateCount: 0 }
  const common = harvestCommonReason(session, base, craft)
  if (common) return { canApply: false, reason: common, candidateCount: 0 }

  if (craft.effectKind === 'reforge_tag') {
    if (session.state.rarity !== 'rare') return { canApply: false, reason: '保证标签重铸只能用于稀有物品', candidateCount: 0 }
    if (!craft.params.tag) return { canApply: false, reason: '配方缺少可执行标签参数', candidateCount: 0 }
    const candidates = harvestTagCandidates(dataset, base, session, craft.params.tag)
    return { canApply: candidates.length > 0, reason: candidates.length ? '' : `当前状态没有可生成的${HARVEST_TAG_LABELS[craft.params.tag] ?? craft.params.tag}保证词缀`, candidateCount: candidates.length }
  }
  if (['reforge_more_likely', 'reforge_less_likely'].includes(craft.effectKind)) {
    if (session.state.rarity !== 'rare') return { canApply: false, reason: '同类倾向重铸只能用于稀有物品', candidateCount: 0 }
    const state = harvestReforgeState(session)
    const count = eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, state, { sources: harvestRollSources(session) }).filter((entry) => candidateFitsState(entry, state, base)).length
    return { canApply: count > 0, reason: count ? '' : '当前状态没有可生成的天然词缀', candidateCount: count }
  }
  if (['convert_resistance', 'convert_damage'].includes(craft.effectKind)) {
    const kind = craft.effectKind === 'convert_resistance' ? 'resistance' : 'damage'
    const sources = conversionSources(dataset, session.state, { ...craft.params, kind })
      .filter((source) => sideCanMutate(session.state, source.affix.affixType))
    const options = sources.flatMap((source) => conversionTargets(dataset, base, session.itemLevel, session.variant, session.state, source, { ...craft.params, kind }).map((target) => ({ source, target })))
    const reason = sources.length ? '目标元素没有同侧、近似阶级且无 Mod Group 冲突的词缀' : `当前装备没有可转换的${HARVEST_TAG_LABELS[craft.params.fromTag] ?? ''}${kind === 'resistance' ? '抗性' : '伤害'}词缀`
    return { canApply: options.length > 0, reason: options.length ? '' : reason, candidateCount: options.length }
  }
  if (craft.effectKind === 'remove_add_tag') {
    if (!['magic', 'rare'].includes(session.state.rarity)) return { canApply: false, reason: '移除并添加只能用于魔法或稀有物品', candidateCount: 0 }
    if (session.state.influences.length) return { canApply: false, reason: '移除并添加标签工艺只能用于非势力物品', candidateCount: 0 }
    const prefixLimit = session.state.rarity === 'magic' ? 1 : base.maxAffixes.prefix
    const suffixLimit = session.state.rarity === 'magic' ? 1 : base.maxAffixes.suffix
    if (session.state.prefixes.length >= prefixLimit && session.state.suffixes.length >= suffixLimit) {
      return { canApply: false, reason: '移除并添加工艺必须至少有一个空词缀位（POE 3.19+ 先添加后移除）', candidateCount: 0 }
    }
    const candidates = viableAugmentCandidates(dataset, base, session, craft.params.tag)
    return { canApply: candidates.length > 0, reason: candidates.length ? '' : '当前空位、锁定状态或元工艺下没有合法的新增与移除结果', candidateCount: candidates.length }
  }
  if (craft.effectKind === 'reforge_influence') {
    if (session.state.rarity !== 'rare' || !session.state.influences.length) return { canApply: false, reason: '保证势力词缀重铸只能用于稀有势力物品', candidateCount: 0 }
    const candidates = influenceReforgeCandidates(dataset, base, session)
    return { canApply: candidates.length > 0, reason: candidates.length ? '' : '当前势力和锁定状态没有可生成的势力词缀', candidateCount: candidates.length }
  }
  if (craft.effectKind === 'randomize_influence') {
    const reason = randomizeInfluenceBlockedReason(dataset, session)
    const count = reason ? 0 : influenceSets(session.state.influences.length, session.state.influences).length
    return { canApply: !reason && count > 0, reason: reason || (count ? '' : '没有其他合法势力组合'), candidateCount: count }
  }
  if (craft.effectKind === 'quality_enchant') {
    const applies = qualityEffectMatchesBase(craft.params.itemScope, base)
    return { canApply: applies, reason: applies ? '' : '该品质附魔不适用于当前底材类别', candidateCount: applies ? 1 : 0 }
  }
  return { canApply: false, reason: harvestUnavailableExplanation(craft.effectKind), candidateCount: 0 }
}

export function listManualHarvestCrafts(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const items = (dataset.crafts ?? []).filter((craft) => craft.provider === 'harvest').map((craft) => {
    const availability = harvestCraftAvailability(dataset, session, base, craft)
    const category = harvestCraftCategory(craft.effectKind)
    const tendencyMeta = ['reforge_more_likely', 'reforge_less_likely'].includes(craft.effectKind)
      ? getHarvestTendencyUncertainty(craft.effectKind)
      : null
    return {
      ...structuredClone(craft), category, categoryLabel: HARVEST_CATEGORY_LABELS[category],
      canApply: availability.canApply, selectable: availability.canApply,
      unavailableReason: availability.reason, candidateCount: availability.candidateCount,
      tagLabel: HARVEST_TAG_LABELS[craft.params.tag] ?? '',
      consequences: availability.canApply ? `当前状态有 ${availability.candidateCount} 个合法候选结果` : availability.reason,
      ...(tendencyMeta ? {
        probabilityModel: tendencyMeta.modelVersion,
        probabilityModelSource: tendencyMeta.sourceLabel,
        probabilityModelNote: tendencyMeta.note
      } : {})
    }
  })
  return {
    items,
    categories: Object.entries(HARVEST_CATEGORY_LABELS).map(([id, label]) => ({ id, label, count: items.filter((entry) => entry.category === id).length })),
    total: items.length,
    executableCount: items.filter((entry) => entry.canApply).length
  }
}

function pickHarvestTier(entries, rng) {
  const family = pickWeighted(bucketModifierFamilies(entries), rng)
  return family ? pickWeighted(family.entries, rng) : null
}

export function executeManualHarvestCraft(dataset, inputSession, craftId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  session.state = normalizeCraftState(session.state)
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const craft = dataset.crafts.find((entry) => entry.provider === 'harvest' && entry.id === craftId)
  if (!craft) throw new Error('未知花园工艺')
  const availability = harvestCraftAvailability(dataset, session, base, craft)
  if (!availability.canApply) throw new Error(availability.reason)

  const before = normalizeCraftState(session.state)
  const variantBefore = structuredClone(session.variant)
  const rng = createSeededRng(session.rngState)
  let context = actionContext(dataset, session, rng)
  const details = {}

  if (craft.effectKind === 'reforge_tag') {
    rollItem(context, 'rare', { requiredTag: craft.params.tag, sources: harvestRollSources(session) })
    details.guaranteedTag = craft.params.tag
  } else if (['reforge_more_likely', 'reforge_less_likely'].includes(craft.effectKind)) {
    const tags = existingHarvestTags(dataset, session.state)
    const direction = craft.effectKind === 'reforge_more_likely' ? 'more' : 'less'
    rollItem(context, 'rare', { sources: harvestRollSources(session), poolTransform: createSameTypePoolTransform(tags, direction) })
    details.originalTags = tags
    details.weightMultiplier = direction === 'more' ? HARVEST_MORE_MULTIPLIER : HARVEST_LESS_MULTIPLIER
  } else if (['convert_resistance', 'convert_damage'].includes(craft.effectKind)) {
    const kind = craft.effectKind === 'convert_resistance' ? 'resistance' : 'damage'
    const protectedSet = resolveProtectedAffixSet(session.state, rng)
    const pairs = conversionSources(dataset, session.state, { ...craft.params, kind })
      .filter((source) => !protectedSet.has(source.affix))
      .flatMap((source) => conversionTargets(dataset, base, session.itemLevel, session.variant, session.state, source, { ...craft.params, kind }).map((target) => ({ source, target })))
    if (pairs.length) {
      const pair = selectByIndex(pairs, rng)
      const selected = pair.source.affix.affixType === 'prefix'
        ? { type: 'prefix', entry: session.state.prefixes.find((entry) => entry === pair.source.affix) ?? session.state.prefixes.find((entry) => entry.modifierId === pair.source.affix.modifierId && entry.tierId === pair.source.affix.tierId) }
        : { type: 'suffix', entry: session.state.suffixes.find((entry) => entry === pair.source.affix) ?? session.state.suffixes.find((entry) => entry.modifierId === pair.source.affix.modifierId && entry.tierId === pair.source.affix.tierId) }
      removeAffix(session.state, selected)
      const target = pair.target
      const affix = rolledAffix(target.modifier, target.tier, rng, {
        source: pair.source.affix.source,
        optionId: target.crafted ? target.tier.optionId : null
      })
      session.state[affix.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(affix)
      rebuildMetaState(session.state)
      details.convertedFrom = structuredClone(pair.source.affix)
      details.convertedTo = structuredClone(affix)
    } else {
      details.protectedByPartialLock = true
    }
    context.state = session.state
  } else if (craft.effectKind === 'remove_add_tag') {
    const candidates = viableAugmentCandidates(dataset, base, session, craft.params.tag)
    if (!candidates.length) throw new Error('当前状态没有合法的先添加再移除结果')
    const allowedKeys = new Set(candidates.map((entry) => `${entry.modifier.id}:${entry.tier.id}`))
    const prefixCount = session.state.prefixes.length
    const suffixCount = session.state.suffixes.length
    context.state = session.state
    const addedOk = addRandomAffix(context, {
      tag: craft.params.tag,
      sources: ['natural'],
      poolTransform: (pool) => pool.filter((entry) => allowedKeys.has(`${entry.modifier.id}:${entry.tier.id}`))
    })
    if (!addedOk) throw new Error('当前状态没有合法的目标标签词缀可添加')
    const addedAffix = session.state.prefixes[prefixCount] ?? session.state.suffixes[suffixCount] ?? null
    details.addedModifier = structuredClone(addedAffix)
    const removable = mutableAffixes(session.state, { respectMeta: true, rng })
    const selected = selectByIndex(removable, rng)
    if (!selected) throw new Error('添加后没有未受保护的可移除词缀')
    details.removedModifier = structuredClone(selected.entry)
    details.removedAddedModifier = selected.entry === addedAffix
    removeAffix(session.state, selected)
    rebuildMetaState(session.state)
  } else if (craft.effectKind === 'reforge_influence') {
    clearMutableAffixes(context.state, rng)
    const selected = pickHarvestTier(influenceReforgeCandidates(dataset, base, session, context.state), rng)
    if (!selected) throw new Error('当前势力没有合法保证词缀')
    rollItem(context, 'rare', { guaranteedAffix: selected, sources: harvestRollSources(session), skipClear: true })
    details.guaranteedInfluenceModifier = { name: selected.modifier.name, text: selected.tier.text, source: selected.modifier.source }
  } else if (craft.effectKind === 'randomize_influence') {
    const oldInfluences = [...session.state.influences]
    const newInfluences = selectByIndex(influenceSets(oldInfluences.length, oldInfluences), rng)
    if (!newInfluences) throw new Error('没有其他合法势力组合')
    const originalRarity = session.state.rarity
    session.state.influences = [...newInfluences]
    session.variant = { ...session.variant, kind: 'influenced', influences: [...newInfluences] }
    context = actionContext(dataset, session, rng)
    if (originalRarity === 'normal') {
      clearMutableAffixes(context.state, rng)
      context.state.rarity = 'normal'
      rebuildMetaState(context.state)
    } else {
      rollItem(context, originalRarity === 'magic' ? 'magic' : 'rare', { sources: ['natural', ...newInfluences] })
    }
    details.influenceChange = { before: oldInfluences, after: [...newInfluences] }
  } else if (craft.effectKind === 'quality_enchant') {
    details.replacedQualityEffect = session.state.qualityEffect
    session.state.qualityEffect = craft.params.qualityEffect || craft.name
    session.state.enchanted = true
    details.qualityEffect = session.state.qualityEffect
  } else {
    throw new Error(harvestUnavailableExplanation(craft.effectKind))
  }

  session.state = normalizeCraftState(context.state)
  session.rngState = rng.state()
  const action = { id: `harvest:${craft.id}`, name: craft.name }
  const event = { ...summarize(before, session.state, action), operation: craft.effectKind, costs: structuredClone(craft.cost), harvestCraft: { id: craft.id, name: craft.name }, ...details }
  const record = {
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  }
  session.history.push(record)
  session.future = []
  return { session, event }
}
