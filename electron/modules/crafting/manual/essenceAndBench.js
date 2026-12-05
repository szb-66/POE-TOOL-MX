import { BENCH_META_CRAFTS, craftedAffixes, createDefaultActionRegistry, removeCraftedAffixes, rollItem } from '../actionProviders.js'
import { findBaseById, findModifierById } from '../datasetIndex.js'
import { normalizeCraftState } from '../model.js'
import { BENCH_SUPPORTED_ITEM_CLASSES, craftedOptionMatchesBase, modifierMatchesBase } from '../variantRules.js'
import { applyCorruptedBenchRecipe, corruptedBenchCatalog } from '../corruptedBenchRules.js'
import {
  SCOURING_COST,
  actionContext,
  beginItemMutation,
  captureSessionAux,
  createSeededRng,
  hasMetaCraft,
  summarize
} from './sessionState.js'

function essenceUnavailableReason(session, sourceItem, modifier = null, base = null) {
  if (session.state.corrupted) return '已腐化物品不能使用精华'
  if (session.itemLevel < sourceItem.minimumItemLevel) return `该精华要求装备物品等级至少为 ${sourceItem.minimumItemLevel}`
  if (session.state.rarity === 'magic') return '精华只能用于普通或稀有物品'
  if (session.state.rarity === 'rare' && !sourceItem.canReforgeRare) return `T${sourceItem.tier} 精华只能用于普通物品`
  if (modifier) {
    const fractured = [...session.state.prefixes, ...session.state.suffixes].filter((entry) => entry.fractured)
    if (fractured.some((entry) => entry.groupId === modifier.groupId)) return '破裂词缀与该精华保证词缀属于同一互斥词缀组'
    if (base) {
      const sameSideFractured = fractured.filter((entry) => entry.affixType === modifier.affixType).length
      if (sameSideFractured >= base.maxAffixes[modifier.affixType]) return `该精华的${modifier.affixType === 'prefix' ? '前缀' : '后缀'}位已被破裂词缀占满`
    }
  }
  return ''
}

export function listManualEssences(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const grouped = new Map()
  let unresolvedCount = 0
  dataset.modifiers.filter((modifier) => modifier.source === 'essence' && modifierMatchesBase(modifier, base, session.variant)).forEach((modifier) => {
    modifier.tiers.forEach((tier) => {
      if (!tier.sourceItem) { unresolvedCount += 1; return }
      const rows = grouped.get(tier.sourceItem.id) ?? []
      rows.push({ modifier, tier, sourceItem: tier.sourceItem })
      grouped.set(tier.sourceItem.id, rows)
    })
  })
  const items = []
  const metaWarning = hasMetaCraft(session.state) ? '（精华将无视并覆写现有元工艺）' : ''
  for (const rows of grouped.values()) {
    if (rows.length !== 1) { unresolvedCount += rows.length; continue }
    const { modifier, tier, sourceItem } = rows[0]
    const unavailableReason = essenceUnavailableReason(session, sourceItem, modifier, base)
    items.push({
      id: sourceItem.id,
      name: sourceItem.name,
      category: 'essence',
      essenceTier: sourceItem.tier,
      minimumItemLevel: sourceItem.minimumItemLevel,
      randomModifierLevelCap: sourceItem.randomModifierLevelCap,
      canReforgeRare: sourceItem.canReforgeRare,
      cost: [{ resourceId: `essence:${sourceItem.id}`, resourceName: sourceItem.name, amount: 1 }],
      description: `重铸为稀有物品，并保证获得：${tier.text}`,
      requirements: sourceItem.canReforgeRare ? `普通或稀有装备，物品等级至少 ${sourceItem.minimumItemLevel}` : `仅普通装备，物品等级至少 ${sourceItem.minimumItemLevel}`,
      consequences: `无视元工艺并替换全部可变显式词缀${metaWarning}；保证一条${modifier.affixType === 'prefix' ? '前缀' : '后缀'}，其余词缀随机生成`,
      destructive: true,
      canApply: !unavailableReason,
      unavailableReason,
      guaranteedModifier: {
        modifierId: modifier.id,
        tierId: tier.id,
        affixType: modifier.affixType,
        name: modifier.name,
        tierName: tier.name,
        text: tier.text,
        displayTags: tier.displayTags
      }
    })
  }
  items.sort((a, b) => b.essenceTier - a.essenceTier || a.name.localeCompare(b.name, 'zh-CN'))
  return { items, unresolvedCount }
}

export function executeManualEssence(dataset, inputSession, essenceId) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  const catalog = listManualEssences(dataset, session)
  const option = catalog.items.find((entry) => entry.id === essenceId)
  if (!option) throw new Error('该底材没有可识别的精华保证词缀')
  if (!option.canApply) throw new Error(option.unavailableReason)
  const modifier = findModifierById(dataset, option.guaranteedModifier.modifierId)
  const tier = modifier?.tiers.find((entry) => entry.id === option.guaranteedModifier.tierId)
  if (!modifier || !tier?.sourceItem || tier.sourceItem.id !== essenceId) throw new Error('精华保证词缀数据不完整')
  const before = normalizeCraftState(session.state)
  const rng = createSeededRng(session.rngState)
  const poolItemLevel = Math.min(session.itemLevel, option.randomModifierLevelCap ?? session.itemLevel)
  // Essences ignore all metamods and overwrite all non-fractured explicit affixes
  session.state.prefixes = session.state.prefixes.filter((entry) => entry.fractured)
  session.state.suffixes = session.state.suffixes.filter((entry) => entry.fractured)
  session.state.meta = { prefixesLocked: false, suffixesLocked: false, cannotRollAttack: false, cannotRollCaster: false, multimod: false }
  const context = actionContext(dataset, session, rng, poolItemLevel)
  rollItem(context, 'rare', { guaranteedAffix: { modifier, tier, sourceItem: tier.sourceItem } })
  session.state = normalizeCraftState(context.state)
  session.rngState = rng.state()
  const action = { id: `essence:${essenceId}`, name: option.name }
  const costs = [{ resourceId: `essence:${essenceId}`, resourceName: option.name, amount: 1 }]
  const event = { ...summarize(before, session.state, action), operation: 'essence', costs, guaranteedModifier: option.guaranteedModifier, poolItemLevel }
  session.history.push({ before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState, auxBefore, auxAfter: captureSessionAux(session), event })
  session.future = []
  return { session, event }
}

function benchEvaluationState(session) {
  const state = normalizeCraftState(session.state)
  const existing = craftedAffixes(state)
  if (existing.length === 1 && !state.meta.multimod && !existing[0].fractured) {
    removeCraftedAffixes(state)
    return { state, replacement: true, replacedAffix: existing[0] }
  }
  return { state, replacement: false, replacedAffix: null }
}

function benchUnavailableReason(session, base, candidate) {
  if (session.state.corrupted) return { reason: '已腐化物品不能使用工艺台显式词缀', replacement: false, replacedAffix: null }
  const existing = craftedAffixes(session.state)
  if (existing.length === 1 && !session.state.meta.multimod && existing[0].fractured) {
    return { reason: '现有破裂工艺词缀无法被替换，并会占用唯一工艺名额', replacement: false, replacedAffix: null }
  }
  const evaluation = benchEvaluationState(session)
  const allAffixes = [...evaluation.state.prefixes, ...evaluation.state.suffixes]
  if (allAffixes.some((entry) => entry.groupId === candidate.groupId)) {
    return { ...evaluation, reason: '装备已有相同 Mod Group 的词缀' }
  }
  const key = candidate.affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const limit = evaluation.state.rarity === 'rare' ? base.maxAffixes[candidate.affixType] : 1
  if (evaluation.state[key].length >= limit) {
    return { ...evaluation, reason: `${candidate.affixType === 'prefix' ? '前缀' : '后缀'}位已满` }
  }
  const currentCrafts = craftedAffixes(evaluation.state)
  if (evaluation.state.meta.multimod && currentCrafts.length >= 3) return { ...evaluation, reason: '多大师最多允许三条工艺词缀，且自身计入一条' }
  if (!evaluation.state.meta.multimod && currentCrafts.length > 0) {
    return { ...evaluation, reason: existing.length > 1 ? '装备拥有多条工艺词缀，必须先移除全部工艺' : '装备已经拥有一条工艺词缀' }
  }
  return { ...evaluation, reason: '' }
}

function benchCatalogItem(session, base, candidate) {
  const evaluation = benchUnavailableReason(session, base, candidate)
  const baseCost = structuredClone(candidate.cost ?? [])
  const cost = evaluation.replacement ? [...baseCost, { ...SCOURING_COST }] : baseCost
  return {
    ...candidate,
    baseCost,
    cost,
    replacementCost: evaluation.replacement ? [{ ...SCOURING_COST }] : [],
    replacesExisting: evaluation.replacement,
    replacedAffix: evaluation.replacedAffix ? { name: evaluation.replacedAffix.name, text: evaluation.replacedAffix.rolledText || evaluation.replacedAffix.text } : null,
    canApply: !evaluation.reason,
    unavailableReason: evaluation.reason
  }
}

export function listManualBenchCrafts(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const grouped = new Map()
  dataset.modifiers.forEach((modifier) => {
    for (const option of modifier.craftedOptions ?? []) {
      if (!craftedOptionMatchesBase(option, base)) continue
      const rows = grouped.get(option.craftId) ?? []
      rows.push({ modifier, option })
      grouped.set(option.craftId, rows)
    }
  })
  const items = []
  let unresolvedCount = 0
  for (const [craftId, rows] of grouped) {
    const signatures = new Set(rows.map(({ modifier, option }) => JSON.stringify({ groupId: modifier.groupId, affixType: modifier.affixType, text: option.text, itemClasses: option.itemClasses, cost: option.cost, unlock: option.unlock })))
    if (signatures.size !== 1) { unresolvedCount += rows.length; continue }
    const { modifier, option } = rows.find((row) => modifierMatchesBase(row.modifier, base, session.variant)) ?? rows[0]
    items.push(benchCatalogItem(session, base, {
      id: craftId, kind: 'modifier', providerActionId: 'bench:add-crafted', modifierId: modifier.id,
      optionId: option.optionId, name: modifier.name, effect: option.text, affixType: modifier.affixType,
      groupId: modifier.groupId, requiredLevel: option.requiredLevel, displayTags: option.displayTags,
      cost: option.cost, unlock: option.unlock || '默认解锁', isMeta: false,
      description: `添加确定性的工艺${modifier.affixType === 'prefix' ? '前缀' : '后缀'}：${option.text}`,
      consequences: '保留现有词缀并添加所选工艺词缀；普通物品会升级为魔法物品'
    }))
  }
  const supportsExplicitBench = craftedOptionMatchesBase({ itemClasses: BENCH_SUPPORTED_ITEM_CLASSES }, base)
  if (supportsExplicitBench) {
    BENCH_META_CRAFTS.forEach((definition) => {
      items.push(benchCatalogItem(session, base, {
        id: `bench:${definition.id}`, kind: 'meta', providerActionId: `bench:${definition.id}`,
        modifierId: `bench-meta:${definition.id}`, optionId: `bench:${definition.id}`,
        name: definition.name, effect: definition.name, affixType: definition.affixType,
        groupId: `bench-meta:${definition.id}`, requiredLevel: 1, displayTags: [{ id: 'meta', label: '元工艺' }],
        cost: [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: definition.cost }],
        unlock: '特殊地图配方', isMeta: true, description: definition.name, consequences: definition.consequences
      }))
    })
  }
  const removable = craftedAffixes(session.state).filter((entry) => !entry.fractured)
  if (supportsExplicitBench || removable.length) items.push({
    id: 'bench:remove-crafted', kind: 'remove', providerActionId: 'bench:remove-crafted', name: '移除工艺词缀',
    effect: '移除装备上的全部可移除工艺词缀', affixType: '', groupId: '', requiredLevel: 1,
    displayTags: [{ id: 'remove', label: '移除' }], baseCost: [{ ...SCOURING_COST }], cost: [{ ...SCOURING_COST }],
    replacementCost: [], replacesExisting: false, replacedAffix: null, unlock: '默认解锁', isMeta: false,
    description: '一次移除全部未破裂工艺词缀，包括元工艺。', consequences: '天然、精华、势力和破裂词缀不受影响；相关元工艺状态同步清空',
    canApply: !session.state.corrupted && removable.length > 0,
    unavailableReason: session.state.corrupted ? '已腐化物品不能使用工艺台' : removable.length ? '' : '当前装备没有可移除的工艺词缀'
  })
  const removableEnchantment = Boolean(session.state.enchanted || session.state.qualityEffect)
  const removeEnchantmentReason = session.state.mirrored
    ? '镜像物品不能被修改'
    : session.state.corrupted
      ? '已腐化物品不能通过工艺台移除附魔'
      : removableEnchantment ? '' : '当前装备没有可移除的附魔'
  items.push({
    id: 'bench:remove-enchantments', kind: 'remove-enchantment', providerActionId: 'bench:remove-enchantments', name: '移除附魔',
    effect: '移除装备上的全部附魔', affixType: '', groupId: '', requiredLevel: 1,
    displayTags: [{ id: 'enchantment', label: '附魔' }], baseCost: [{ ...SCOURING_COST, amount: 3 }], cost: [{ ...SCOURING_COST, amount: 3 }],
    replacementCost: [], replacesExisting: false, replacedAffix: null, unlock: '默认解锁', isMeta: false,
    description: '移除当前装备的附魔，并恢复品质的默认作用。', consequences: '普通品质数值、底材、词缀、隐式和孔位保持不变',
    canApply: !removeEnchantmentReason, unavailableReason: removeEnchantmentReason
  })
  if (base.socketLimit > 0) items.push(...corruptedBenchCatalog(session.state, base))
  items.sort((a, b) => a.kind === 'remove' ? -1 : b.kind === 'remove' ? 1 : Number(b.isMeta) - Number(a.isMeta) || a.affixType.localeCompare(b.affixType) || a.name.localeCompare(b.name, 'zh-CN') || a.requiredLevel - b.requiredLevel)
  return { items, unresolvedCount }
}

export function executeManualBenchCraft(dataset, inputSession, benchCraftId, registry = createDefaultActionRegistry()) {
  const { session, auxBefore } = beginItemMutation(inputSession)
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const catalog = listManualBenchCrafts(dataset, session)
  const selected = catalog.items.find((entry) => entry.id === benchCraftId)
  if (!selected) throw new Error('该底材没有此工艺台动作')
  if (!selected.canApply) throw new Error(selected.unavailableReason)
  const before = normalizeCraftState(session.state)
  const rng = createSeededRng(session.rngState)
  const context = actionContext(dataset, session, rng)
  const removedEnchantment = selected.kind === 'remove-enchantment'
    ? (session.state.qualityEffect || '未结构化附魔')
    : null
  const foreseeingConsumed = Boolean(auxBefore.foreseeing)
  if (selected.replacesExisting) removeCraftedAffixes(context.state)
  if (selected.kind.startsWith('corrupted-')) {
    applyCorruptedBenchRecipe(context.state, base, selected, rng)
  } else if (selected.kind === 'modifier') {
    const modifier = findModifierById(dataset, selected.modifierId)
    const option = modifier?.craftedOptions.find((entry) => entry.optionId === selected.optionId)
    if (!modifier || !option) throw new Error('工艺台词缀数据不完整')
    registry.apply('bench:add-crafted', { ...context, modifier, option })
  } else {
    registry.apply(selected.providerActionId, context)
  }
  session.state = normalizeCraftState(context.state)
  session.rngState = rng.state()
  const action = { id: `bench-action:${selected.id}`, name: selected.name }
  const event = {
    ...summarize(before, session.state, action), costs: structuredClone(selected.cost),
    baseCosts: structuredClone(selected.baseCost), replacementCost: structuredClone(selected.replacementCost),
    replacedCraft: selected.replacedAffix, operation: selected.kind,
    ...(removedEnchantment ? { removedEnchantment } : {}),
    ...(foreseeingConsumed ? { foreseeingConsumed: true } : {})
  }
  session.history.push({ before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState, auxBefore, auxAfter: captureSessionAux(session), event })
  session.future = []
  return { session, event }
}
