import { BENCH_META_CRAFTS, bucketModifierFamilies, createDefaultActionRegistry, pickWeighted, rebuildMetaState, rolledAffix } from '../actionProviders.js'
import { eligibleModifierTiers, removeAffix } from '../craftState.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { normalizeCraftState } from '../model.js'
import { BEASTCRAFT_RECIPES, BEAST_ASPECT_RECIPES, BEAST_INFLUENCE_RECIPES, beastRecipeView, createAspectAffix } from '../beastcraftRules.js'
import { createSockets, fullLinks, naturalSocketLimit, rollLinks } from '../equipmentPropertyRules.js'
import { SEASON_BASELINE } from '../../../../shared/seasonBaseline.js'
import {
  actionContext,
  captureSessionAux,
  consumeForeseeing,
  createSeededRng,
  normalizeSessionAux,
  pendingSplitReason,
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

function addRemoveOutcomes(dataset, base, session, addType, beastLevel) {
  if (affixCapacity(session.state, base, addType) <= 0) return []
  const removeType = addType === 'prefix' ? 'suffix' : 'prefix'
  const removeKey = removeType === 'prefix' ? 'prefixes' : 'suffixes'
  const locked = removeType === 'prefix' ? session.state.meta.prefixesLocked : session.state.meta.suffixesLocked
  const removable = locked ? [] : session.state[removeKey].filter((entry) => !entry.fractured)
  const removalChoices = removable.length ? removable : [null]
  return removalChoices.flatMap((removed) => {
    const state = normalizeCraftState(session.state)
    if (removed) removeAffix(state, state[removeKey].find((entry) => entry === removed || (entry.tierId === removed.tierId && entry.modifierId === removed.modifierId)))
    return beastAddCandidates(dataset, base, session, state, addType, beastLevel).map((candidate) => ({ removed, state, candidate }))
  })
}

function influenceCandidates(dataset, base, session, influence) {
  if (!session.state.influences.includes(influence)) return []
  return eligibleModifierTiers(dataset, base, session.itemLevel, session.variant, session.state, { sources: ['natural'] })
    .filter(({ modifier }) => modifier.influences?.includes(influence) && !blockedByRollMeta(session.state, modifier))
}

function randomMetaCandidates(session, base, registry) {
  const context = { state: session.state, base }
  return BENCH_META_CRAFTS.filter((definition) => registry.inspect(`bench:${definition.id}`, context).canApply)
}

function commonBeastReason(session) {
  return pendingSplitReason(session) || (session.state.corrupted ? '已腐化物品不能使用该野兽工艺' : '') || (session.state.mirrored ? '镜像物品不能使用该野兽工艺' : '')
}

function splitUnavailableReason(session, count) {
  const common = pendingSplitReason(session)
  if (common) return common
  const state = session.state
  const affixes = [...state.prefixes, ...state.suffixes]
  if (state.rarity !== 'rare') return '野兽分裂只能用于稀有物品'
  if (state.corrupted) return '已腐化物品不能分裂'
  if (state.mirrored) return '镜像物品不能分裂'
  if (state.enchanted) return '带附魔的物品不能分裂'
  if (state.split) return '已分裂物品不能再次分裂'
  if (state.influences.length || session.variant.kind === 'influenced') return '势力物品不能分裂'
  if (session.variant.kind === 'synthesized') return '综合物品不能分裂'
  if (session.variant.kind === 'fractured' || affixes.some((entry) => entry.fractured)) return '破裂物品不能分裂'
  if (count === 3 && affixes.length !== 6) return '三分配方要求物品恰好有 6 条显式词缀'
  if (count === 2 && affixes.length < 2) return '二分配方要求至少有 2 条显式词缀'
  return ''
}

function imprintUnavailableReason(session, restore = false) {
  const common = pendingSplitReason(session)
  if (common) return common
  if (!restore) {
    if (session.state.corrupted) return '已腐化物品不能创建拓印'
    if (session.state.rarity !== 'magic') return '只能为魔法物品创建拓印'
    return ''
  }
  if (!session.imprint) return '当前会话没有可用拓印'
  if (session.imprint.itemId !== session.activeItemId) return '拓印只绑定创建时的原物品'
  if (session.variant.kind === 'fractured' || [...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.fractured)) return '拓印不能恢复到破裂物品'
  return ''
}

function hinekoraUnavailableReason(session) {
  const common = pendingSplitReason(session)
  if (common) return common
  if (session.state.rarity !== 'magic') return '该野兽配方只能对魔法物品应用希内科拉之锁'
  if (session.state.corrupted) return '已腐化魔法物品不能应用希内科拉之锁'
  if (session.state.mirrored) return '镜像物品不能应用希内科拉之锁'
  if (session.foreseeing) return '当前物品已经处于预见状态'
  return ''
}

function beastRecipeReason(dataset, base, session, recipe, registry, beastLevel) {
  if (!recipe.supported) return recipe.unsupportedReason
  const common = commonBeastReason(session)
  if (common && !['restore-imprint'].includes(recipe.id)) return common
  if (recipe.id === 'add-prefix-remove-suffix') return session.state.rarity !== 'rare' ? '该配方只能用于稀有物品' : addRemoveOutcomes(dataset, base, session, 'prefix', beastLevel).length ? '' : '当前状态没有可完成的合法新增前缀结果'
  if (recipe.id === 'add-suffix-remove-prefix') return session.state.rarity !== 'rare' ? '该配方只能用于稀有物品' : addRemoveOutcomes(dataset, base, session, 'suffix', beastLevel).length ? '' : '当前状态没有可完成的合法新增后缀结果'
  const influence = BEAST_INFLUENCE_RECIPES.find((entry) => entry.id === recipe.id)?.influence
  if (influence) {
    if (!session.state.influences.includes(influence)) return `仅能用于${recipe.label}物品`
    return influenceCandidates(dataset, base, session, influence).length ? '' : `当前状态没有可添加的${recipe.label}词缀`
  }
  if (recipe.id === 'add-random-meta') return randomMetaCandidates(session, base, registry).length ? '' : '五种元工艺中没有可正常添加的候选'
  if (recipe.category === 'aspect') {
    if ([...session.state.prefixes, ...session.state.suffixes].some((entry) => entry.groupId === 'beast-aspect')) return '当前装备已经拥有势技能词缀'
    if (affixCapacity(session.state, base, 'suffix') <= 0) return '当前装备后缀位已满'
    return ''
  }
  if (recipe.id === 'split-two') return splitUnavailableReason(session, 2)
  if (recipe.id === 'split-three') return splitUnavailableReason(session, 3)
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
  const base = dataset.bases.find((entry) => entry.id === session.baseId)
  if (!base) throw new Error('所选底材不存在')
  const beastLevel = Math.max(68, Math.min(100, Math.trunc(Number(input.beastLevel ?? session.beastLevel) || 83)))
  const items = BEASTCRAFT_RECIPES.map((recipe) => beastRecipeView(recipe, beastRecipeReason(dataset, base, session, recipe, registry, beastLevel)))
  return {
    ruleset: { game: SEASON_BASELINE.game, patch: SEASON_BASELINE.patch, locale: SEASON_BASELINE.locale }, beastLevel,
    items, total: items.length, executableCount: items.filter((entry) => entry.canApply).length,
    pendingSplitResults: structuredClone(session.pendingSplitResults), imprint: structuredClone(session.imprint), foreseeing: session.foreseeing
  }
}

function pickBeastCandidate(entries, rng) {
  const family = pickWeighted(bucketModifierFamilies(entries), rng)
  return family ? pickWeighted(family.entries, rng) : null
}

function rarityForSplitState(state) {
  const total = state.prefixes.length + state.suffixes.length
  if (total === 0) return 'normal'
  if (state.prefixes.length <= 1 && state.suffixes.length <= 1) return 'magic'
  return 'rare'
}

function shuffle(entries, rng) {
  const result = [...entries]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const selected = Math.floor(rng() * (index + 1))
    ;[result[index], result[selected]] = [result[selected], result[index]]
  }
  return result
}

function createSplitResults(session, count, rng) {
  const affixes = shuffle([...session.state.prefixes, ...session.state.suffixes], rng)
  const states = Array.from({ length: count }, () => normalizeCraftState({ ...session.state, prefixes: [], suffixes: [], split: true, eldritchImplicits: { exarch: null, eater: null } }))
  affixes.forEach((affix, index) => states[index % count][affix.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(structuredClone(affix)))
  const eldritch = [session.state.eldritchImplicits.exarch, session.state.eldritchImplicits.eater].filter(Boolean)
  eldritch.forEach((implicit, index) => { states[index % count].eldritchImplicits[implicit.source] = structuredClone(implicit) })
  states.forEach((state) => { state.rarity = rarityForSplitState(state); rebuildMetaState(state) })
  return states.map((state, index) => ({
    itemId: index === 0 ? session.activeItemId : `${session.activeItemId}:split:${session.rngState}:${index}`,
    state: normalizeCraftState(state), variant: structuredClone(session.variant)
  }))
}

export function executeManualBeastcraft(dataset, inputSession, recipeId, input = {}, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const base = dataset.bases.find((entry) => entry.id === session.baseId)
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
  const details = { operation: 'beastcraft', beastLevel, beast: recipe.beast, secondaryBeast: recipe.secondaryBeast || '' }
  const foreseeingConsumed = consumeForeseeing(session)

  if (recipe.id === 'add-prefix-remove-suffix' || recipe.id === 'add-suffix-remove-prefix') {
    const addType = recipe.id === 'add-prefix-remove-suffix' ? 'prefix' : 'suffix'
    const outcomes = addRemoveOutcomes(dataset, base, session, addType, beastLevel)
    const groups = new Map()
    outcomes.forEach((outcome) => {
      const key = outcome.removed ? `${outcome.removed.modifierId}:${outcome.removed.tierId}` : 'none'
      const group = groups.get(key) ?? { removed: outcome.removed, state: outcome.state, candidates: [] }
      group.candidates.push(outcome.candidate)
      groups.set(key, group)
    })
    const selectedGroup = selectByIndex([...groups.values()], rng)
    context.state = normalizeCraftState(selectedGroup.state)
    const selected = pickBeastCandidate(selectedGroup.candidates, rng)
    context.state[addType === 'prefix' ? 'prefixes' : 'suffixes'].push(rolledAffix(selected.modifier, selected.tier, rng))
    if (context.state.rarity === 'normal') context.state.rarity = 'magic'
    rebuildMetaState(context.state)
    session.state = normalizeCraftState(context.state)
    details.removedModifier = selectedGroup.removed ? structuredClone(selectedGroup.removed) : null
    details.addedModifier = structuredClone(session.state[addType === 'prefix' ? 'prefixes' : 'suffixes'].at(-1))
    details.poolItemLevel = beastLevel
  } else {
    const influence = BEAST_INFLUENCE_RECIPES.find((entry) => entry.id === recipe.id)?.influence
    if (influence) {
      const selected = pickBeastCandidate(influenceCandidates(dataset, base, session, influence), rng)
      const added = rolledAffix(selected.modifier, selected.tier, rng)
      context.state[selected.modifier.affixType === 'prefix' ? 'prefixes' : 'suffixes'].push(added)
      if (context.state.rarity === 'normal') context.state.rarity = 'magic'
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
      if (context.state.rarity === 'normal') context.state.rarity = 'magic'
      const affix = createAspectAffix(BEAST_ASPECT_RECIPES.find((entry) => entry.id === recipe.id))
      context.state.suffixes.push(affix)
      session.state = normalizeCraftState(context.state)
      details.addedModifier = structuredClone(affix)
    } else if (recipe.id === 'split-two' || recipe.id === 'split-three') {
      const count = recipe.id === 'split-two' ? 2 : 3
      session.pendingSplitResults = createSplitResults(session, count, rng)
      details.createdItems = structuredClone(session.pendingSplitResults)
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
  const event = { ...summarize(before, session.state, action), operation: 'split-select', selectedItemId: itemId }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: session.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}
