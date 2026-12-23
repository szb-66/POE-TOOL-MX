import {
  naturalSocketLimit,
  renderRangeText,
  rerollSocketColorsDifferent,
  rollRange,
  rollSocketColor,
  singletonLinks
} from './equipmentPropertyRules.js'
import { mutableAffixes, rebuildMetaState, removeAffix } from './craftState.js'
import { findModifierById } from './datasetIndex.js'
import { CRAFTING_SEASON_BASELINE } from '../../../shared/seasonBaseline.js'

export const TAINTED_RULESET = Object.freeze({ game: CRAFTING_SEASON_BASELINE.game, patch: CRAFTING_SEASON_BASELINE.patch, locale: CRAFTING_SEASON_BASELINE.locale })
export const TAINTED_SOCKET_MODEL_VERSION = `${CRAFTING_SEASON_BASELINE.game}-${CRAFTING_SEASON_BASELINE.patch}-tainted-sockets-v1`
export const TAINTED_COMMUNITY_ESTIMATE_MODEL = 'community-estimate'

export const TAINTED_CURRENCIES = Object.freeze([
  {
    id: 'currency:tainted-chromatic',
    name: '污秽幻色石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_SOCKET_MODEL_VERSION,
    effect: '忽略装备属性需求，重铸腐化装备全部插槽颜色。',
    requirements: '已腐化、未镜像且至少有一个插槽的装备',
    consequences: '每个插槽独立等概率成为红、绿或蓝且保证结果变化；孔数和连接不变'
  },
  {
    id: 'currency:tainted-jewellers',
    name: '污秽工匠石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_SOCKET_MODEL_VERSION,
    effect: '不可预测地增加或移除腐化装备的一个插槽。',
    requirements: '已腐化、未镜像且可打孔的装备',
    consequences: '增减各 50%；自然边界只保留合法方向；增加仍遵守物品等级孔数上限'
  },
  {
    id: 'currency:tainted-fusing',
    name: '污秽链结石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_SOCKET_MODEL_VERSION,
    effect: '不可预测地增加或移除最大连接组的一条连接。',
    requirements: '已腐化、未镜像且至少有两个插槽的装备',
    consequences: '增减各 50%；连接边界只保留合法方向；孔数和孔色不变'
  },
  {
    id: 'currency:tainted-armourers-scrap',
    name: '污秽护甲片',
    supportLevel: 'supported',
    probabilityModel: TAINTED_COMMUNITY_ESTIMATE_MODEL,
    effect: '随机化腐化护甲的品质至 0–20%（社区估算模型）。',
    requirements: '已腐化、未镜像的护甲',
    consequences: '在 0–20% 范围内等权随机重骰品质且避开当前值（社区估算）'
  },
  {
    id: 'currency:tainted-blacksmith-whetstone',
    name: '污秽磨刀石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_COMMUNITY_ESTIMATE_MODEL,
    effect: '随机化腐化武器的品质至 0–20%（社区估算模型）。',
    requirements: '已腐化、未镜像的武器',
    consequences: '在 0–20% 范围内等权随机重骰品质且避开当前值（社区估算）'
  },
  {
    id: 'currency:tainted-exalted',
    name: '污秽崇高石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_COMMUNITY_ESTIMATE_MODEL,
    effect: '不可预测地为腐化稀有物品增加或移除一条词缀（社区估算模型）。',
    requirements: '已腐化、未镜像的稀有物品，且存在可添加词缀位或可移除非破裂词缀',
    consequences: '社区估算 50% 增加 1 条随机词缀 / 50% 移除 1 条随机非破裂词缀；边界仅保留合法方向'
  },
  {
    id: 'currency:tainted-chaos',
    name: '污秽混沌石',
    supportLevel: 'supported',
    probabilityModel: TAINTED_COMMUNITY_ESTIMATE_MODEL,
    effect: '不可预测地重铸腐化稀有物品，或移除全部非破裂词缀并降低稀有度（社区估算模型）。',
    requirements: '已腐化、未镜像的稀有物品',
    consequences: '社区估算 50% 重铸为新稀有（4–6 词缀）/ 50% 清空非破裂词缀并按剩余词缀降级稀有度'
  },
  {
    id: 'currency:tainted-divine-teardrop',
    name: '污染神泪',
    supportLevel: 'supported',
    probabilityModel: TAINTED_COMMUNITY_ESTIMATE_MODEL,
    effect: '不可预测地提高或降低腐化稀有物品上每条可自然升降阶词缀的阶级（社区估算模型）。',
    requirements: '已腐化、未镜像且至少有一条多阶非破裂、非工艺词缀的稀有物品',
    consequences: '社区估算每条合法词缀独立 50% 升一阶 / 50% 降一阶（T1 升阶维持不变，最低阶降阶移除）；工艺与单阶词缀不受影响'
  },
  {
    id: 'currency:tainted-mythic',
    name: '污秽神秘石',
    supportLevel: 'missing-item-model',
    effect: '将腐化的普通、魔法或稀有物品转为匹配传奇物品，或摧毁该物品。',
    unsupportedReason: '当前数据集没有完整的传奇底材、掉落限制和传奇权重，无法准确生成结果'
  }
])

export function taintedCommonReason({ state }) {
  if (state.mirrored) return '镜像物品不能被修改'
  if (!state.corrupted) return '污秽通货只能用于已腐化物品'
  return ''
}

export function taintedSocketReason(context, kind) {
  const common = taintedCommonReason(context)
  if (common) return common
  const { state, base, request } = context
  if (kind === 'chromatic') return state.sockets.length ? '' : '污秽幻色石要求物品至少有一个插槽'
  if (kind === 'fusing') return state.sockets.length >= 2 ? '' : '污秽链结石要求物品至少有两个插槽'
  const maximum = naturalSocketLimit(base, request.itemLevel)
  if (!maximum) return '该底材不能拥有彩色插槽'
  return ''
}

export function taintedQualityReason(context, qualityType) {
  const common = taintedCommonReason(context)
  if (common) return common
  if (context.base?.qualityType !== qualityType) {
    return qualityType === 'weapon' ? '污秽磨刀石只能用于已腐化武器' : '污秽护甲片只能用于已腐化护甲'
  }
  return ''
}

export function taintedExaltedReason(context) {
  const common = taintedCommonReason(context)
  if (common) return common
  const { state, base } = context
  if (state.rarity !== 'rare') return '污秽崇高石只能用于已腐化的稀有物品'
  const canAddAny = state.prefixes.length < base.maxAffixes.prefix || state.suffixes.length < base.maxAffixes.suffix
  const canRemoveAny = mutableAffixes(state, { respectMeta: false }).length > 0
  if (!canAddAny && !canRemoveAny) return '当前物品没有可添加或可移除的词缀'
  return ''
}

export function taintedChaosReason(context) {
  const common = taintedCommonReason(context)
  if (common) return common
  if (context.state.rarity !== 'rare') return '污秽混沌石只能用于已腐化的稀有物品'
  return ''
}

function teardropEligibleAffixes(state, dataset) {
  const results = []
  for (const key of ['prefixes', 'suffixes']) {
    for (const entry of state[key] ?? []) {
      if (entry.fractured || entry.source === 'crafted' || entry.metaCraft || entry.veiled || entry.source === 'veiled-pending') continue
      const modifier = findModifierById(dataset, entry.modifierId)
      if (!modifier || !Array.isArray(modifier.tiers) || modifier.tiers.length <= 1) continue
      const tierIndex = modifier.tiers.findIndex((tier) => tier.id === entry.tierId)
      if (tierIndex < 0) continue
      results.push({ key, entry, modifier, tierIndex })
    }
  }
  return results
}

export function taintedDivineTeardropReason(context) {
  const common = taintedCommonReason(context)
  if (common) return common
  if (context.state.rarity !== 'rare') return '污染神泪只能用于已腐化的稀有物品'
  if (!teardropEligibleAffixes(context.state, context.dataset).length) {
    return '当前物品没有可升降阶的多阶显式词缀'
  }
  return ''
}

export function rerollTaintedSocketColours(state, rng = Math.random) {
  state.sockets = rerollSocketColorsDifferent(state.sockets, {}, rng, { tainted: true })
  return state
}

function normalizedLinks(sockets, links) {
  const allowed = new Set(sockets.map((socket) => socket.id))
  const groups = (links ?? []).map((group) => group.filter((id) => allowed.has(id))).filter((group) => group.length)
  const linked = new Set(groups.flat())
  sockets.forEach((socket) => { if (!linked.has(socket.id)) groups.push([socket.id]) })
  return groups.length ? groups : singletonLinks(sockets)
}

export function applyTaintedJewellers(state, base, itemLevel, rng = Math.random) {
  const maximum = naturalSocketLimit(base, itemLevel)
  const count = state.sockets.length
  const add = count <= 1 ? true : count >= maximum ? false : rng() < 0.5
  if (add) {
    state.sockets.push({ id: `socket:${count + 1}`, color: rollSocketColor(base.requirements, rng) })
  } else {
    state.sockets = state.sockets.slice(0, Math.max(1, count - 1))
  }
  state.links = normalizedLinks(state.sockets, state.links)
  return { state, direction: add ? 'add' : 'remove' }
}

export function largestLinkSize(state) {
  return Math.max(1, ...(state.links ?? []).map((group) => group.length))
}

export function applyTaintedFusing(state, rng = Math.random) {
  const count = state.sockets.length
  const current = Math.min(count, largestLinkSize(state))
  const add = current <= 1 ? true : current >= count ? false : rng() < 0.5
  const target = current + (add ? 1 : -1)
  const ids = state.sockets.map((socket) => socket.id)
  state.links = target > 1 ? [ids.slice(0, target), ...ids.slice(target).map((id) => [id])] : ids.map((id) => [id])
  return { state, direction: add ? 'add' : 'remove', target }
}

export function applyTaintedQuality(state, rng = Math.random) {
  const candidates = Array.from({ length: 21 }, (_, value) => value).filter((value) => value !== state.quality)
  state.quality = candidates[Math.min(candidates.length - 1, Math.floor(rng() * candidates.length))]
  return { state, quality: state.quality }
}

export function applyTaintedExalted(context, { addRandomAffix }) {
  const { state, base, rng } = context
  const canAddAny = state.prefixes.length < base.maxAffixes.prefix || state.suffixes.length < base.maxAffixes.suffix
  const removable = mutableAffixes(state, { respectMeta: false })
  const preferAdd = canAddAny && removable.length ? rng() < 0.5 : canAddAny
  if (preferAdd) {
    const added = addRandomAffix(context, { sources: ['natural'] })
    if (added) return { state, direction: 'add' }
    if (!removable.length) return { state, direction: 'none' }
  }
  const chosen = removable[Math.min(removable.length - 1, Math.floor(rng() * removable.length))]
  if (chosen) {
    removeAffix(state, chosen)
    rebuildMetaState(state)
    return { state, direction: 'remove' }
  }
  return { state, direction: 'none' }
}

export function applyTaintedChaos(context, { addRandomAffix, rollAffixCount }) {
  const { state, base, rng } = context
  state.prefixes = state.prefixes.filter((entry) => entry.fractured)
  state.suffixes = state.suffixes.filter((entry) => entry.fractured)
  rebuildMetaState(state)
  const reforge = rng() < 0.5
  if (reforge) {
    state.rarity = 'rare'
    const maxTotal = base.maxAffixes.prefix + base.maxAffixes.suffix
    const targetCount = Math.min(rollAffixCount('rare', rng, maxTotal), maxTotal)
    let guard = 0
    while (state.prefixes.length + state.suffixes.length < targetCount && guard++ < 20) {
      if (!addRandomAffix(context, { sources: ['natural'] })) break
    }
    rebuildMetaState(state)
    return { state, outcome: 'reforge' }
  }
  const remaining = state.prefixes.length + state.suffixes.length
  if (remaining === 0) state.rarity = 'normal'
  else if (state.prefixes.length <= 1 && state.suffixes.length <= 1) state.rarity = 'magic'
  else state.rarity = 'rare'
  return { state, outcome: 'scour' }
}

function defaultRollValues(tier, rng) {
  return (tier.values ?? []).map((range) => rollRange(range, rng))
}

export function applyTaintedDivineTeardrop(context, { rollTierValues = defaultRollValues, renderRolledText = renderRangeText } = {}) {
  const { state, dataset, rng } = context
  const valueRng = context.rollValueRng ?? rng
  const eligible = teardropEligibleAffixes(state, dataset)
  const toRemove = []
  for (const { key, entry, modifier, tierIndex } of eligible) {
    const upgrade = rng() < 0.5
    if (upgrade) {
      if (tierIndex === 0) continue
      const nextTier = modifier.tiers[tierIndex - 1]
      const rolledValues = rollTierValues(nextTier, valueRng)
      entry.tierId = nextTier.id
      entry.tierName = nextTier.name
      entry.text = nextTier.text
      entry.valueRanges = structuredClone(nextTier.values ?? [])
      entry.rolledValues = rolledValues
      entry.rolledText = renderRolledText(nextTier.text, rolledValues)
      entry.displayTags = structuredClone(nextTier.displayTags ?? modifier.displayTags ?? [])
      entry.weight = Number(nextTier.weight) || 0
      entry.requiredLevel = Number.isFinite(Number(nextTier.requiredLevel)) ? Math.trunc(Number(nextTier.requiredLevel)) : null
    } else if (tierIndex >= modifier.tiers.length - 1) {
      toRemove.push({ type: key === 'prefixes' ? 'prefix' : 'suffix', entry })
    } else {
      const nextTier = modifier.tiers[tierIndex + 1]
      const rolledValues = rollTierValues(nextTier, valueRng)
      entry.tierId = nextTier.id
      entry.tierName = nextTier.name
      entry.text = nextTier.text
      entry.valueRanges = structuredClone(nextTier.values ?? [])
      entry.rolledValues = rolledValues
      entry.rolledText = renderRolledText(nextTier.text, rolledValues)
      entry.displayTags = structuredClone(nextTier.displayTags ?? modifier.displayTags ?? [])
      entry.weight = Number(nextTier.weight) || 0
      entry.requiredLevel = Number.isFinite(Number(nextTier.requiredLevel)) ? Math.trunc(Number(nextTier.requiredLevel)) : null
    }
  }
  for (const selected of toRemove) {
    removeAffix(state, selected)
  }
  rebuildMetaState(state)
  return { state, removedCount: toRemove.length }
}
