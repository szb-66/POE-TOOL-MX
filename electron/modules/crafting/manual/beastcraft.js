import { BENCH_META_CRAFTS, bucketModifierFamilies, craftedAffixes, createDefaultActionRegistry, pickWeighted, rebuildMetaState, rolledAffix } from '../actionProviders.js'
import { effectiveLockedCount, eligibleModifierTiers, removeAffix, resolveProtectedAffixSet } from '../craftState.js'
import { findBaseById } from '../datasetIndex.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { normalizeCraftState } from '../model.js'
import { BEASTCRAFT_RECIPES, BEAST_ASPECT_RECIPES, BEAST_INFLUENCE_RECIPES, beastRecipeView, createAspectAffix } from '../beastcraftRules.js'
import { createSockets, fullLinks, naturalSocketLimit, rollLinks } from '../equipmentPropertyRules.js'
import { CRAFTING_SEASON_BASELINE } from '../../../../shared/seasonBaseline.js'
import {
  actionContext,
  captureSessionAux,
  consumeForeseeing,
  createSeededRng,
  normalizeSessionAux,
  pendingSplitReason,
  recombinatorDestroyedReason,
  selectByIndex,
  summarize
} from './sessionState.js'

function beastRollSources() {
  return ['natural']
}

function affixCapacity(state, base, affixType) {
  const key = affixType === 'prefix' ? 'prefixes' : 'suffixes'
  return state.rarity === 'rare' ? base.maxAffixes[affixType] - state[key].length : 1 - state[key].length
}

function beastAddCandidates(dataset, base, session, state, affixType, itemLevel = session.itemLevel, sources = beastRollSources()) {
  return eligibleModifierTiers(dataset, base, itemLevel, session.variant, state, { sources, affixType })
    .filter(({ modifier }) => !blockedByRollMeta(state, modifier))
}

function removableOppositeAffixes(state, addType, rng = null) {
  const removeType = addType === 'prefix' ? 'suffix' : 'prefix'
  const removeKey = removeType === 'prefix' ? 'prefixes' : 'suffixes'
  if (rng) {
    const protectedSet = resolveProtectedAffixSet(state, rng)
    return state[removeKey]
      .map((entry, index) => ({ entry, index, removeType, removeKey }))
      .filter(({ entry }) => !protectedSet.has(entry))
  }
  if (state[removeKey].length <= effectiveLockedCount(state, removeType)) return []
  return state[removeKey]
    .map((entry, index) => ({ entry, index, removeType, removeKey }))
    .filter(({ entry }) => !entry.fractured)
}

function influenceCandidates(dataset, base, session, influence) {
  if (session.state.rarity !== 'rare') return []
  if (!session.state.influences.includes(influence)) return []
  const openPrefix = affixCapacity(session.state, base, 'prefix') > 0
  const openSuffix = affixCapacity(session.state, base, 'suffix') > 0
  if (!openPrefix && !openSuffix) return []
  const sources = [...new Set(['natural', ...(session.state.influences ?? [])])]
  // PoE 1 一手规则（Add a Mod to a Shaper/Elder/Conqueror Item）：
  // 效果等同对对应势力稀有物品拍普通崇高石，从常规与势力全词池抽取，遵守空位上限与无法骰出攻击/法术，不保证必出势力词缀。
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, session.state, { sources })
    .filter(({ modifier }) => {
      if (modifier.affixType === 'prefix' && !openPrefix) return false
      if (modifier.affixType === 'suffix' && !openSuffix) return false
      return !blockedByRollMeta(session.state, modifier)
    })
}

function randomMetaCandidates(session, base, registry) {
  const context = { state: session.state, base }
  return BENCH_META_CRAFTS.filter((definition) => registry.inspect(`bench:${definition.id}`, context).canApply)
}

function commonBeastReason(session) {
  return recombinatorDestroyedReason(session) || pendingSplitReason(session) || (session.state.corrupted ? '已腐化物品不能使用该野兽工艺' : '') || (session.state.mirrored ? '镜像物品不能使用该野兽工艺' : '')
}

function imprintUnavailableReason(session, restore = false) {
  const common = recombinatorDestroyedReason(session) || pendingSplitReason(session)
  if (common) return common
  if (!restore) {
    if (session.state.corrupted) return '已腐化物品不能创建拓印'
    if (session.state.mirrored) return '镜像物品不能创建拓印'
    if (session.state.rarity !== 'magic') return '只能为魔法物品创建拓印'
    if (session.variant.kind === 'fractured' || [...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.fractured)) {
      return '破裂魔法物品不能创建拓印'
    }
    return ''
  }
  if (session.state.corrupted) return '已腐化物品不能使用拓印恢复'
  if (session.state.mirrored) return '镜像物品不能使用拓印恢复'
  if (session.state.split) return '已分裂物品不能使用拓印恢复'
  if (!session.imprint) return '当前会话没有可用拓印'
  if (session.imprint.itemId !== session.activeItemId) return '拓印只绑定创建时的原物品'
  if (session.variant.kind === 'fractured' || [...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.fractured)) return '拓印不能恢复到破裂物品'
  return ''
}

function hinekoraUnavailableReason(session) {
  const common = recombinatorDestroyedReason(session) || pendingSplitReason(session)
  if (common) return common
  if (session.state.rarity !== 'magic') return '该野兽配方只能对魔法物品应用希内科拉之锁'
  if (session.state.corrupted) return '已腐化魔法物品不能应用希内科拉之锁'
  if (session.state.mirrored) return '镜像物品不能应用希内科拉之锁'
  if (session.foreseeing) return '当前物品已经处于预见状态'
  return ''
}

function addRemoveUnavailableReason(dataset, base, session, addType, beastLevel) {
  if (session.state.rarity !== 'rare') return '该配方只能用于稀有物品'
  const addLabel = addType === 'prefix' ? '前缀' : '后缀'
  const removeLabel = addType === 'prefix' ? '后缀' : '前缀'
  if (affixCapacity(session.state, base, addType) <= 0) return `当前装备${addLabel}位已满`
  if (!removableOppositeAffixes(session.state, addType).length) return `当前装备没有未受锁定或破裂保护的可移除${removeLabel}`
  return beastAddCandidates(dataset, base, session, session.state, addType, beastLevel).length ? '' : `当前状态没有可完成的合法新增${addLabel}结果`
}

function beastRecipeReason(dataset, base, session, recipe, registry, beastLevel) {
  if (!recipe.supported) return recipe.unsupportedReason
  const common = commonBeastReason(session)
  if (common && !['restore-imprint'].includes(recipe.id)) return common
  if (recipe.id === 'add-prefix-remove-suffix') return addRemoveUnavailableReason(dataset, base, session, 'prefix', beastLevel)
  if (recipe.id === 'add-suffix-remove-prefix') return addRemoveUnavailableReason(dataset, base, session, 'suffix', beastLevel)
  const influence = BEAST_INFLUENCE_RECIPES.find((entry) => entry.id === recipe.id)?.influence
  if (influence) {
    if (!session.state.influences.includes(influence)) return `仅能用于${recipe.label}物品`
    if (session.state.rarity !== 'rare') return '该配方仅能用于稀有物品'
    if (affixCapacity(session.state, base, 'prefix') <= 0 && affixCapacity(session.state, base, 'suffix') <= 0) {
      return '当前装备前后缀位已满'
    }
    return influenceCandidates(dataset, base, session, influence).length ? '' : `当前状态没有可添加的合法词缀`
  }
  if (recipe.id === 'add-random-meta') {
    if (session.state.rarity === 'normal') return '添加随机工艺元词缀不能用于普通物品，仅可用于魔法或稀有物品'
    const existingCrafts = craftedAffixes(session.state).length
    if (!session.state.meta?.multimod && existingCrafts > 0) {
      return '当前装备已有工艺词缀（野兽元工艺属于工艺台词缀，无多大师时不可并存，须先在工艺台花 1 重铸石移除工艺属性）'
    }
    if (session.state.meta?.multimod && existingCrafts >= 3) {
      return '当前装备工艺词缀数量已达多大师上限（3 条），无法再添加野兽元工艺'
    }
    return randomMetaCandidates(session, base, registry).length ? '' : '元工艺中没有可正常添加的候选'
  }
  if (recipe.category === 'aspect') {
    if (session.state.rarity === 'normal') return '添加势技能不能用于普通物品，仅可用于魔法或稀有物品'
    if ([...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.groupId === 'beast-aspect')) return '当前装备已经拥有势技能词缀'
    if (affixCapacity(session.state, base, 'suffix') <= 0) return '当前装备后缀位已满'
    return ''
  }
  if (recipe.id === 'create-imprint') return imprintUnavailableReason(session, false)
  if (recipe.id === 'restore-imprint') return imprintUnavailableReason(session, true)
  if (recipe.id === 'apply-hinekora-lock') return hinekoraUnavailableReason(session)
  if (recipe.id === 'maximum-sockets') {
    const maximum = naturalSocketLimit(base, session.itemLevel)
    if (!maximum) return '该底材不能拥有彩色插槽'
    return session.state.sockets.length >= maximum ? `该物品已经拥有自然上限 ${maximum} 个插槽` : ''
  }
  if (recipe.id === 'maximum-links') {
    if (session.state.sockets.length < 2) return '最大连接配方要求物品至少有 2 个插槽'
    return session.state.links.length === 1 && session.state.links[0].length === session.state.sockets.length ? '当前物品的全部插槽已经连接' : ''
  }
  return '该配方尚未实现准确模拟'
}

export function listManualBeastcrafts(dataset, inputSession, input = {}, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const beastLevel = Math.max(68, Math.min(100, Math.trunc(Number(input.beastLevel ?? session.beastLevel) || 83)))
  const items = BEASTCRAFT_RECIPES.map((recipe) => beastRecipeView(recipe, beastRecipeReason(dataset, base, session, recipe, registry, beastLevel)))
  return {
    ruleset: { game: CRAFTING_SEASON_BASELINE.game, patch: CRAFTING_SEASON_BASELINE.patch, locale: CRAFTING_SEASON_BASELINE.locale }, beastLevel,
    items, total: items.length, executableCount: items.filter((entry) => entry.canApply).length,
    pendingSplitResults: structuredClone(session.pendingSplitResults), imprint: structuredClone(session.imprint), foreseeing: session.foreseeing
  }
}

function pickBeastCandidate(entries, rng) {
  const family = pickWeighted(bucketModifierFamilies(entries), rng)
  return family ? pickWeighted(family.entries, rng) : null
}

export function executeManualBeastcraft(dataset, inputSession, recipeId, input = {}, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const destroyedReason = recombinatorDestroyedReason(session)
  if (destroyedReason) throw new Error(destroyedReason)
  const base = findBaseById(dataset, session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const beastLevel = Math.max(68, Math.min(100, Math.trunc(Number(input.beastLevel ?? session.beastLevel) || 83)))
  session.beastLevel = beastLevel
  const catalog = listManualBeastcrafts(dataset, session, { beastLevel }, registry)
  const recipe = catalog.items.find((entry) => entry.id === recipeId)
  if (!recipe) throw new Error('未知野兽工艺')
  if (!recipe.canApply) throw new Error(recipe.unavailableReason)

  const before = normalizeCraftState(session.state)
  const variantBefore = structuredClone(session.variant)
  const auxBefore = captureSessionAux(session)
  const rng = createSeededRng(session.rngState)
  const context = actionContext(dataset, session, rng)
  const details = {
    operation: 'beastcraft',
    costs: structuredClone(recipe.cost ?? []),
    beastLevel,
    beast: recipe.beast,
    secondaryBeast: recipe.secondaryBeast || ''
  }
  const foreseeingConsumed = consumeForeseeing(session)

  if (recipe.id === 'add-prefix-remove-suffix' || recipe.id === 'add-suffix-remove-prefix') {
    const addType = recipe.id === 'add-prefix-remove-suffix' ? 'prefix' : 'suffix'
    const candidates = beastAddCandidates(dataset, base, session, context.state, addType, beastLevel)
    const selected = pickBeastCandidate(candidates, rng)
    if (!selected) throw new Error(`当前状态没有可完成的合法新增${addType === 'prefix' ? '前缀' : '后缀'}结果`)
    const addedAffix = rolledAffix(selected.modifier, selected.tier, rng)
    context.state[addType === 'prefix' ? 'prefixes' : 'suffixes'].push(addedAffix)

    const removable = removableOppositeAffixes(context.state, addType, rng)
    const removedTarget = selectByIndex(removable, rng)
    if (!removedTarget) throw new Error(`当前装备没有未受锁定或破裂保护的可移除${addType === 'prefix' ? '后缀' : '前缀'}`)
    removeAffix(context.state, { type: removedTarget.removeType, entry: removedTarget.entry })
    rebuildMetaState(context.state)

    session.state = normalizeCraftState(context.state)
    details.removedModifier = structuredClone(removedTarget.entry)
    details.addedModifier = structuredClone(addedAffix)
    details.poolItemLevel = beastLevel
  } else {
    const influence = BEAST_INFLUENCE_RECIPES.find((entry) => entry.id === recipe.id)?.influence
    if (influence) {
      const selected = pickBeastCandidate(influenceCandidates(dataset, base, session, influence), rng)
      if (!selected) throw new Error('当前状态没有可添加的合法词缀')
      const added = rolledAffix(selected.modifier, selected.tier, rng)
      context.state[selected.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(added)
      session.state = normalizeCraftState(context.state)
      details.addedModifier = structuredClone(added)
      details.influence = influence
    } else if (recipe.id === 'add-random-meta') {
      const candidates = randomMetaCandidates(session, base, registry)
      const selected = selectByIndex(candidates, rng)
      registry.apply(`bench:${selected.id}`, context)
      session.state = normalizeCraftState(context.state)
      details.addedModifier = structuredClone([...session.state.prefixes, ...session.state.suffixes].find((entry) => entry.modifierId === `bench-meta:${selected.id}`))
    } else if (recipe.category === 'aspect') {
      const affix = createAspectAffix(BEAST_ASPECT_RECIPES.find((entry) => entry.id === recipe.id))
      context.state.suffixes.push(affix)
      session.state = normalizeCraftState(context.state)
      details.addedModifier = structuredClone(affix)
    } else if (recipe.id === 'create-imprint') {
      session.imprint = { itemId: session.activeItemId, state: normalizeCraftState(session.state), variant: structuredClone(session.variant) }
      details.imprintCreated = true
    } else if (recipe.id === 'restore-imprint') {
      session.state = normalizeCraftState(session.imprint.state)
      session.variant = structuredClone(session.imprint.variant)
      session.imprint = null
      details.imprintRestored = true
    } else if (recipe.id === 'apply-hinekora-lock') {
      session.foreseeing = true
      details.foreseeingApplied = true
    } else if (recipe.id === 'maximum-sockets') {
      const count = naturalSocketLimit(base, session.itemLevel)
      context.state.sockets = createSockets(count, base.requirements, rng)
      context.state.links = rollLinks(context.state.sockets, context.state.quality, rng)
      session.state = normalizeCraftState(context.state)
      details.socketCount = count
    } else if (recipe.id === 'maximum-links') {
      context.state.links = fullLinks(context.state.sockets)
      session.state = normalizeCraftState(context.state)
      details.linkCount = context.state.sockets.length
    }
  }

  session.rngState = rng.state()
  const action = { id: `beast:${recipe.id}`, name: recipe.name }
  const event = { ...summarize(before, session.state, action), ...details, foreseeingConsumed }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}

export function executeSelectManualSplitResult(inputSession, itemId) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const selected = session.pendingSplitResults.find((entry) => entry.itemId === itemId)
  if (!selected) throw new Error('所选分裂产物不存在或已经选择完毕')
  const before = normalizeCraftState(session.state)
  const variantBefore = structuredClone(session.variant)
  const auxBefore = captureSessionAux(session)
  session.activeItemId = selected.itemId
  session.state = normalizeCraftState(selected.state)
  session.variant = structuredClone(selected.variant)
  session.pendingSplitResults = []
  const action = { id: 'beast:select-split-result', name: '选择分裂产物' }
  const event = { ...summarize(before, session.state, action), operation: 'split-select', costs: [], selectedItemId: itemId }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: session.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}
