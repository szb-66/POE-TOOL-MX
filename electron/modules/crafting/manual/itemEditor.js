import { BENCH_META_CRAFTS, rebuildMetaState, renderRolledText } from '../actionProviders.js'
import { CATALYST_LABELS, JEWELLERY_ITEM_CLASSES, NON_TAINTED_CATALYST_TYPES } from '../catalystRules.js'
import { ELDRITCH_ITEM_CLASSES, ELDRITCH_SOURCE_LABELS, ELDRITCH_TIER_LABELS } from '../eldritchRules.js'
import {
  hasVariableBaseDefences,
  inferBaseDefencePercentile,
  isBaseDefenceEntry,
  renderRangeText,
  singletonLinks
} from '../equipmentPropertyRules.js'
import { INFLUENCE_LABELS } from '../influenceRules.js'
import { normalizeCraftState } from '../model.js'
import { captureSessionAux, normalizeSessionAux, normalizeVariant, recombinatorDestroyedReason } from './sessionState.js'

const VALID_INFLUENCES = new Set(Object.keys(INFLUENCE_LABELS))
const VALID_SOCKET_COLORS = new Set(['R', 'G', 'B', 'W'])

export const CRAFTING_VALIDATION_ERROR_CODE = 'CRAFTING_VALIDATION_ERROR'

export function createCraftingValidationError(message) {
  return Object.assign(new Error(String(message || '手动编辑校验未通过')), {
    code: CRAFTING_VALIDATION_ERROR_CODE
  })
}

export const MANUAL_EDIT_TYPES = Object.freeze([
  'setItemLevel',
  'setRarity',
  'setQuality',
  'setCatalystQuality',
  'setBaseDefencePercentile',
  'setFlags',
  'setInfluences',
  'setSocketsAndLinks',
  'addAffix',
  'removeAffix',
  'updateAffixValues',
  'toggleAffixFractured',
  'setEldritchImplicit',
  'setSynthesizedImplicits'
])

function decimalPlaces(value) {
  const str = String(value)
  return str.includes('.') ? str.split('.')[1].length : 0
}

function defaultMidpointValues(ranges = []) {
  return ranges.map((range) => {
    const min = Number(range.min)
    const max = Number(range.max)
    if (!Number.isFinite(min) || !Number.isFinite(max)) return 0
    if (min === max) return min
    const dp = Math.max(decimalPlaces(min), decimalPlaces(max))
    const scale = 10 ** dp
    return Math.round(((min + max) / 2) * scale) / scale
  })
}

function validateRolledValues(ranges = [], values = null, allowOutOfRange = false) {
  if (values == null) return defaultMidpointValues(ranges)
  if (!Array.isArray(values)) throw new Error('词缀数值必须是数组')
  if (values.length !== ranges.length) {
    throw new Error(`词缀需要 ${ranges.length} 个数值，实际传入 ${values.length} 个`)
  }
  return values.map((raw, index) => {
    const num = Number(raw)
    if (!Number.isFinite(num)) throw createCraftingValidationError(`第 ${index + 1} 个词缀数值无效`)
    const min = Number(ranges[index].min)
    const max = Number(ranges[index].max)
    const low = Math.min(min, max)
    const high = Math.max(min, max)
    if (!allowOutOfRange && (num < low - 1e-9 || num > high + 1e-9)) {
      throw createCraftingValidationError(`第 ${index + 1} 个词缀数值 ${num} 超出合法区间 [${low}, ${high}]`)
    }
    return num
  })
}

function locateAffix(state, editOp) {
  if (editOp.affixType && Number.isInteger(editOp.index)) {
    const key = editOp.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const entry = state[key]?.[editOp.index]
    if (!entry) throw new Error('指定的词缀索引不存在')
    return { key, affixType: editOp.affixType, index: editOp.index, entry }
  }
  for (const [key, affixType] of [['prefixes', 'prefix'], ['suffixes', 'suffix']]) {
    if (editOp.affixType && editOp.affixType !== affixType) continue
    const list = state[key] ?? []
    const idx = list.findIndex((item) => {
      if (editOp.tierId && item.tierId === editOp.tierId) return true
      if (editOp.optionId && item.optionId === editOp.optionId) return true
      if (editOp.modifierId && item.modifierId === editOp.modifierId) return true
      return false
    })
    if (idx >= 0) return { key, affixType, index: idx, entry: list[idx] }
  }
  throw new Error('未找到指定的装备词缀')
}

function findModifierAndTier(dataset, editOp) {
  const modifiers = dataset?.modifiers ?? []
  if (editOp.metaCraftId || String(editOp.modifierId || '').startsWith('bench-meta:')) {
    const metaId = editOp.metaCraftId || String(editOp.modifierId).replace(/^bench-meta:/, '')
    const def = BENCH_META_CRAFTS.find((item) => item.id === metaId)
    if (!def) throw new Error(`未知元工艺：${metaId}`)
    return { metaDef: def }
  }

  let modifier = editOp.modifierId
    ? modifiers.find((entry) => entry.id === editOp.modifierId || entry.goalId === editOp.modifierId)
    : null

  if (!modifier && (editOp.tierId || editOp.optionId)) {
    modifier = modifiers.find((entry) =>
      (entry.tiers ?? []).some((tier) => tier.id === editOp.tierId)
      || (entry.craftedOptions ?? []).some((opt) => opt.id === editOp.tierId || opt.optionId === editOp.optionId)
    )
  }

  if (!modifier) throw new Error('未在数据集中找到指定词缀')

  const isCrafted = editOp.source === 'crafted' || Boolean(editOp.optionId)
  if (isCrafted) {
    const option = (modifier.craftedOptions ?? []).find((opt) =>
      (editOp.optionId && opt.optionId === editOp.optionId)
      || (editOp.tierId && (opt.id === editOp.tierId || opt.optionId === editOp.tierId))
    ) ?? (modifier.craftedOptions ?? [])[0]
    if (option) return { modifier, tier: option, isCrafted: true }
  }

  const tier = editOp.tierId
    ? (modifier.tiers ?? []).find((entry) => entry.id === editOp.tierId)
    : (modifier.tiers ?? [])[0]

  if (!tier) throw new Error('未在指定词缀中找到对应阶级')
  return { modifier, tier, isCrafted: editOp.source === 'crafted' }
}

function normalizeManualSocketsAndLinks(editOp, base) {
  const maxSockets = Math.max(0, Math.trunc(Number(base.socketLimit) || 0))
  let sockets = []
  let links = null

  if (typeof editOp.sockets === 'string') {
    const text = editOp.sockets.trim()
    if (text) {
      const groups = text.split(/\s+/).filter(Boolean)
      const parsedLinks = []
      let idx = 0
      for (const group of groups) {
        const groupIds = []
        for (const token of group.split('-').filter(Boolean)) {
          const color = token.toUpperCase()
          if (!VALID_SOCKET_COLORS.has(color)) throw createCraftingValidationError(`无效插槽颜色：${token}`)
          idx += 1
          const id = `socket:${idx}`
          sockets.push({ id, color })
          groupIds.push(id)
        }
        if (groupIds.length) parsedLinks.push(groupIds)
      }
      links = parsedLinks
    }
  } else if (Array.isArray(editOp.sockets)) {
    sockets = editOp.sockets.map((entry, index) => {
      const color = String(typeof entry === 'string' ? entry : entry?.color || '').toUpperCase()
      if (!VALID_SOCKET_COLORS.has(color)) throw createCraftingValidationError(`第 ${index + 1} 个插槽颜色无效：${color}`)
      return { id: (typeof entry === 'object' && entry?.id) ? String(entry.id) : `socket:${index + 1}`, color }
    })
  } else {
    throw new Error('setSocketsAndLinks 需要传入 sockets 数组或字符串')
  }

  if (sockets.length > maxSockets) {
    throw createCraftingValidationError(`插槽数量 ${sockets.length} 超过底材上限 ${maxSockets}`)
  }

  if (editOp.links != null) {
    if (!Array.isArray(editOp.links)) throw new Error('links 必须是数组')
    if (editOp.links.length > 0 && typeof editOp.links[0] === 'number') {
      // Shorthand group sizes like [4, 2]
      const groups = []
      let cursor = 0
      for (const size of editOp.links) {
        const count = Math.trunc(Number(size))
        if (count < 1 || cursor + count > sockets.length) throw createCraftingValidationError('连接组大小与插槽数量不匹配')
        groups.push(sockets.slice(cursor, cursor + count).map((s) => s.id))
        cursor += count
      }
      while (cursor < sockets.length) {
        groups.push([sockets[cursor].id])
        cursor += 1
      }
      links = groups
    } else {
      links = editOp.links.map((group) => group.map(String))
    }
  }

  return {
    sockets,
    links: links ?? singletonLinks(sockets)
  }
}

function preserveExtraAffixFields(targetState, sourceState) {
  for (const key of ['prefixes', 'suffixes']) {
    const srcList = sourceState?.[key] ?? []
    const dstList = targetState?.[key] ?? []
    dstList.forEach((entry, index) => {
      const src = srcList[index]
      if (!src) return
      if (src.unmapped || entry.source === 'unmapped') entry.unmapped = true
      if (Number.isFinite(Number(src.requiredLevel))) entry.requiredLevel = Number(src.requiredLevel)
    })
  }
  return targetState
}

export function executeManualEdit(dataset, inputSession, editOp) {
  if (!editOp || typeof editOp !== 'object' || !editOp.type) {
    throw new Error('缺少有效的编辑操作 editOp')
  }
  if (!MANUAL_EDIT_TYPES.includes(editOp.type)) {
    throw new Error(`不支持的自由编辑操作类型：${editOp.type}`)
  }

  const session = normalizeSessionAux(structuredClone(inputSession))
  const destroyedReason = recombinatorDestroyedReason(session)
  if (destroyedReason) throw createCraftingValidationError(destroyedReason)
  const base = dataset?.bases?.find((entry) => entry.id === session.baseId) || session.base
  if (!base) throw new Error('所选底材不存在')

  const before = preserveExtraAffixFields(normalizeCraftState(session.state), session.state)
  const variantBefore = structuredClone(session.variant)
  const auxBefore = captureSessionAux(session)
  const itemLevelBefore = session.itemLevel

  const state = structuredClone(session.state)
  let actionName = '自由编辑'
  let summary = ''

  switch (editOp.type) {
    case 'setItemLevel': {
      const nextLevel = Math.trunc(Number(editOp.itemLevel))
      if (!Number.isInteger(nextLevel) || nextLevel < 1 || nextLevel > 100) {
        throw createCraftingValidationError('物品等级必须是 1 到 100 的整数')
      }
      if (nextLevel < base.requiredLevel) {
        throw createCraftingValidationError(`物品等级不能低于底材需求等级 ${base.requiredLevel}`)
      }
      session.itemLevel = nextLevel
      actionName = '修改物品等级'
      summary = `自由编辑：物品等级 ${itemLevelBefore} → ${nextLevel}`
      break
    }

    case 'setRarity': {
      const rarity = String(editOp.rarity || '')
      if (!['normal', 'magic', 'rare'].includes(rarity)) {
        throw new Error(`无效稀有度：${rarity}`)
      }
      const prevRarity = state.rarity
      state.rarity = rarity
      if (rarity === 'normal') {
        state.prefixes = []
        state.suffixes = []
        if (session.variant.kind === 'fractured') {
          session.variant = normalizeVariant({ kind: 'normal' })
        }
      } else if (rarity === 'magic') {
        state.prefixes = state.prefixes.slice(0, 1)
        state.suffixes = state.suffixes.slice(0, 1)
        if (session.variant.kind === 'fractured' && ![...state.prefixes, ...state.suffixes].some((a) => a.fractured)) {
          session.variant = normalizeVariant({ kind: 'normal' })
        }
      }
      actionName = '修改稀有度'
      summary = `自由编辑：稀有度 ${prevRarity} → ${rarity}`
      break
    }

    case 'setQuality': {
      const maxQuality = Math.trunc(Number(editOp.maxQuality) || 30)
      const nextQuality = Math.trunc(Number(editOp.quality))
      if (!Number.isInteger(nextQuality) || nextQuality < 0 || nextQuality > maxQuality) {
        throw createCraftingValidationError(`品质必须是 0 到 ${maxQuality} 之间的整数`)
      }
      const prevQuality = state.quality
      state.quality = nextQuality
      actionName = '修改品质'
      summary = `自由编辑：品质 ${prevQuality}% → ${nextQuality}%`
      break
    }

    case 'setCatalystQuality': {
      const rawType = editOp.catalystType !== undefined ? editOp.catalystType : editOp.catalystQuality?.type
      const rawAmount = editOp.amount !== undefined ? editOp.amount : editOp.catalystQuality?.amount
      const type = rawType ? String(rawType) : null
      const amount = type ? Math.trunc(Number(rawAmount ?? 0)) : 0
      if (type && !JEWELLERY_ITEM_CLASSES.includes(base.itemClass)) {
        throw createCraftingValidationError('催化剂品质只能设置给戒指、项链或腰带')
      }
      if (type && !NON_TAINTED_CATALYST_TYPES.includes(type)) {
        throw new Error(`未知催化剂类型：${type}`)
      }
      if (!Number.isInteger(amount) || amount < 0 || amount > 20) {
        throw createCraftingValidationError('催化剂品质必须是 0 到 20 之间的整数')
      }
      state.catalystQuality = (type && amount > 0) ? { type, amount } : { type: null, amount: 0 }
      actionName = '修改催化剂品质'
      summary = state.catalystQuality.type
        ? `自由编辑：催化剂品质设为 ${CATALYST_LABELS[state.catalystQuality.type] || state.catalystQuality.type} +${state.catalystQuality.amount}%`
        : '自由编辑：清除催化剂品质'
      break
    }

    case 'setBaseDefencePercentile': {
      if (!hasVariableBaseDefences(state.baseStats)) {
        throw createCraftingValidationError('当前底材没有可变基础防御范围')
      }
      const percentile = Math.trunc(Number(editOp.percentile))
      if (!Number.isInteger(percentile) || percentile < 0 || percentile > 100) {
        throw createCraftingValidationError('基础防御百分比必须是 0 到 100 之间的整数')
      }
      const ratio = percentile / 100
      state.baseStats.forEach((entry) => {
        if (!isBaseDefenceEntry(entry)) return
        entry.rolledValues = (entry.valueRanges ?? []).map((range) =>
          Math.round(Number(range.min) + (Number(range.max) - Number(range.min)) * ratio)
        )
        entry.rolledText = renderRangeText(entry.text, entry.rolledValues)
      })
      state.baseDefencePercentile = percentile
      actionName = '修改基础防御百分比'
      summary = `自由编辑：基础防御百分比 ${before.baseDefencePercentile ?? '无'}% → ${percentile}%`
      break
    }

    case 'setFlags': {
      const changed = []
      if (editOp.corrupted !== undefined) {
        state.corrupted = Boolean(editOp.corrupted)
        if (!state.corrupted) {
          state.corruptionOutcome = null
          state.corruptionReplacedImplicit = null
        }
        changed.push(state.corrupted ? '已腐化' : '未腐化')
      }
      if (editOp.split !== undefined) {
        state.split = Boolean(editOp.split)
        changed.push(state.split ? '已分裂' : '未分裂')
      }
      if (editOp.mirrored !== undefined) {
        state.mirrored = Boolean(editOp.mirrored)
        changed.push(state.mirrored ? '已镜像' : '未镜像')
      }
      if (editOp.qualityEffect !== undefined) {
        state.qualityEffect = String(editOp.qualityEffect || '').trim()
        state.enchanted = Boolean(state.qualityEffect) || Boolean(editOp.enchanted)
        changed.push(state.qualityEffect ? `附魔：${state.qualityEffect}` : '清除品质附魔')
      } else if (editOp.enchanted !== undefined) {
        state.enchanted = Boolean(editOp.enchanted)
        if (!state.enchanted) state.qualityEffect = ''
        changed.push(state.enchanted ? '已附魔' : '未附魔')
      }
      actionName = '修改状态标记'
      summary = `自由编辑：${changed.join('，') || '无标记变更'}`
      break
    }

    case 'setInfluences': {
      const next = [...new Set((Array.isArray(editOp.influences) ? editOp.influences : []).map(String).filter(Boolean))]
      if (next.length > 2) throw createCraftingValidationError('装备最多只能拥有 2 种经典势力')
      const invalid = next.filter((entry) => !VALID_INFLUENCES.has(entry))
      if (invalid.length) throw new Error(`未知势力：${invalid.join('、')}`)
      if (next.length && base.allowedVariants && !base.allowedVariants.includes('influenced')) {
        throw createCraftingValidationError(`${base.displayName || base.name} 不支持势力状态`)
      }
      state.influences = next
      if (next.length) {
        state.eldritchImplicits = { exarch: null, eater: null }
        session.variant = normalizeVariant({ kind: 'influenced', influences: next })
      } else if (session.variant.kind === 'influenced') {
        session.variant = normalizeVariant({ kind: 'normal' })
      }
      actionName = '修改势力'
      summary = next.length
        ? `自由编辑：势力设为 ${next.map((inf) => INFLUENCE_LABELS[inf] || inf).join(' + ')}`
        : '自由编辑：清除经典势力'
      break
    }

    case 'setSocketsAndLinks': {
      const result = normalizeManualSocketsAndLinks(editOp, base)
      state.sockets = result.sockets
      state.links = result.links
      actionName = '修改插槽与连接'
      summary = `自由编辑：插槽 ${state.sockets.map((s) => s.color).join('-') || '无孔'}，连接 ${state.links.map((g) => g.length).join('+') || '无'}`
      break
    }

    case 'addAffix': {
      const found = findModifierAndTier(dataset, editOp)
      let affix
      if (found.metaDef) {
        const def = found.metaDef
        const groupId = `bench-meta:${def.id}`
        affix = {
          goalId: groupId,
          modifierId: groupId,
          optionId: `bench:${def.id}`,
          tierId: `bench:${def.id}`,
          groupId,
          source: 'crafted',
          sourceItemId: null,
          sourceItemName: '',
          fractured: false,
          veiled: false,
          affixType: def.affixType,
          name: def.name,
          tierName: '工艺台',
          text: def.name,
          rolledText: def.name,
          valueRanges: [],
          rolledValues: [],
          displayTags: [{ id: 'meta', label: '元工艺' }],
          weight: 0,
          metaCraft: true,
          requiredLevel: 1
        }
      } else {
        const { modifier, tier, isCrafted } = found
        const valueRanges = structuredClone(tier.values ?? [])
        const rolledValues = validateRolledValues(valueRanges, editOp.rolledValues, Boolean(editOp.allowOutOfRange))
        const source = editOp.source || (isCrafted ? 'crafted' : (modifier.influences?.[0] ?? modifier.source ?? 'natural'))
        affix = {
          goalId: modifier.goalId,
          modifierId: modifier.id,
          optionId: isCrafted ? (tier.optionId ?? tier.id) : null,
          tierId: tier.id,
          groupId: modifier.groupId,
          source,
          sourceItemId: tier.sourceItem?.id ?? null,
          sourceItemName: tier.sourceItem?.name ?? '',
          fractured: Boolean(editOp.fractured),
          veiled: false,
          affixType: modifier.affixType,
          name: modifier.name,
          tierName: tier.name || `T${tier.tier ?? 1}`,
          text: tier.text,
          rolledText: renderRolledText(tier.text, rolledValues),
          valueRanges,
          rolledValues,
          displayTags: structuredClone(tier.displayTags?.length ? tier.displayTags : (modifier.displayTags ?? [])),
          weight: Number(tier.weight) || 0,
          metaCraft: false,
          requiredLevel: Number(tier.requiredLevel) || 1
        }
      }

      const key = affix.affixType === 'prefix' ? 'prefixes' : 'suffixes'
      const maxSlots = base.maxAffixes?.[affix.affixType] ?? 3
      if (state[key].length >= maxSlots) {
        throw createCraftingValidationError(`${affix.affixType === 'prefix' ? '前缀' : '后缀'}已达上限 ${maxSlots} 条`)
      }
      if ([...state.prefixes, ...state.suffixes].some((entry) => entry.groupId === affix.groupId)) {
        throw createCraftingValidationError(`该词缀与已有词缀属于互斥词缀组：${affix.groupId}`)
      }

      state[key].push(affix)
      if (state.rarity === 'normal') {
        state.rarity = affix.fractured ? 'rare' : 'magic'
      } else if (state.rarity === 'magic' && (state.prefixes.length > 1 || state.suffixes.length > 1)) {
        state.rarity = 'rare'
      }
      if (affix.fractured && session.variant.kind === 'normal' && (!base.allowedVariants || base.allowedVariants.includes('fractured'))) {
        session.variant = normalizeVariant({ kind: 'fractured', fracturedTierId: affix.tierId })
      }
      actionName = '添加词缀'
      summary = `自由编辑：添加${affix.affixType === 'prefix' ? '前缀' : '后缀'}「${affix.rolledText}」`
      break
    }

    case 'removeAffix': {
      const target = locateAffix(state, editOp)
      state[target.key].splice(target.index, 1)
      if (target.entry.fractured && ![...state.prefixes, ...state.suffixes].some((entry) => entry.fractured)) {
        if (session.variant.kind === 'fractured') {
          session.variant = normalizeVariant({ kind: 'normal' })
        }
      }
      if (state.rarity === 'magic' && state.prefixes.length + state.suffixes.length === 0) {
        state.rarity = 'normal'
      }
      actionName = '删除词缀'
      summary = `自由编辑：删除${target.affixType === 'prefix' ? '前缀' : '后缀'}「${target.entry.rolledText || target.entry.text}」`
      break
    }

    case 'updateAffixValues': {
      const target = locateAffix(state, editOp)
      const nextValues = validateRolledValues(target.entry.valueRanges ?? [], editOp.rolledValues, Boolean(editOp.allowOutOfRange))
      target.entry.rolledValues = nextValues
      target.entry.rolledText = renderRolledText(target.entry.text, nextValues)
      actionName = '修改词缀数值'
      summary = `自由编辑：调整词缀数值为「${target.entry.rolledText}」`
      break
    }

    case 'toggleAffixFractured': {
      const target = locateAffix(state, editOp)
      const nextFractured = editOp.fractured != null ? Boolean(editOp.fractured) : !target.entry.fractured
      if (nextFractured) {
        if (state.influences.length || session.variant.kind === 'influenced') {
          throw createCraftingValidationError('势力装备不能设置破裂词缀')
        }
        if (session.variant.kind === 'synthesized') {
          throw createCraftingValidationError('追忆装备不能设置破裂词缀')
        }
        if (base.allowedVariants && !base.allowedVariants.includes('fractured')) {
          throw createCraftingValidationError(`${base.displayName || base.name} 不支持破裂状态`)
        }
        if (!editOp.allowMultiple) {
          ;[...state.prefixes, ...state.suffixes].forEach((entry) => {
            if (entry !== target.entry) entry.fractured = false
          })
        }
      }
      target.entry.fractured = nextFractured
      const remainingFractured = [...state.prefixes, ...state.suffixes].find((entry) => entry.fractured)
      if (remainingFractured && ['normal', 'fractured'].includes(session.variant.kind)) {
        session.variant = normalizeVariant({ kind: 'fractured', fracturedTierId: remainingFractured.tierId })
      } else if (!remainingFractured && session.variant.kind === 'fractured') {
        session.variant = normalizeVariant({ kind: 'normal' })
      }
      actionName = nextFractured ? '设为破裂词缀' : '取消破裂标记'
      summary = `自由编辑：${nextFractured ? '破裂' : '取消破裂'}「${target.entry.rolledText || target.entry.text}」`
      break
    }

    case 'setEldritchImplicit': {
      const source = String(editOp.source || '')
      if (!['exarch', 'eater'].includes(source)) {
        throw new Error('古灵隐式来源必须是 exarch 或 eater')
      }
      if (editOp.clear || (!editOp.familyId && !editOp.tierId)) {
        state.eldritchImplicits[source] = null
        if (!state.eldritchImplicits.exarch && !state.eldritchImplicits.eater && session.variant.kind === 'eldritch') {
          const remainingFractured = [...state.prefixes, ...state.suffixes].find((entry) => entry.fractured)
          session.variant = remainingFractured && (!base.allowedVariants || base.allowedVariants.includes('fractured'))
            ? normalizeVariant({ kind: 'fractured', fracturedTierId: remainingFractured.tierId })
            : normalizeVariant({ kind: 'normal' })
        }
        actionName = '清除古灵隐式'
        summary = `自由编辑：清除${ELDRITCH_SOURCE_LABELS[source]}隐式`
        break
      }

      if (!ELDRITCH_ITEM_CLASSES.includes(base.itemClass)) {
        throw createCraftingValidationError('古灵隐式只能设置给头盔、手套、鞋子或身体护甲')
      }
      if (state.influences.length || session.variant.kind === 'influenced' || session.variant.kind === 'synthesized') {
        throw createCraftingValidationError('势力或追忆装备不能设置古灵隐式')
      }

      const families = dataset?.eldritchImplicitFamilies ?? []
      let family = editOp.familyId
        ? families.find((entry) => entry.id === editOp.familyId && entry.source === source)
        : null
      if (!family && editOp.tierId) {
        family = families.find((entry) => entry.source === source && (entry.tiers ?? []).some((t) => t.id === editOp.tierId))
      }
      if (!family) throw new Error('未找到指定的古灵隐式家族')
      if (!family.itemClasses.includes(base.itemClass)) {
        throw createCraftingValidationError('该古灵隐式不适用于当前底材类型')
      }

      const tierObj = editOp.tierId
        ? family.tiers.find((t) => t.id === editOp.tierId)
        : family.tiers.find((t) => t.tier === Math.trunc(Number(editOp.tier) || 1))
      if (!tierObj) throw new Error('未找到指定的古灵隐式阶级')

      const valueRanges = structuredClone(tierObj.values ?? [])
      const rolledValues = validateRolledValues(valueRanges, editOp.rolledValues, Boolean(editOp.allowOutOfRange))
      state.eldritchImplicits[source] = {
        source,
        familyId: family.id,
        tierId: tierObj.id,
        tier: tierObj.tier,
        name: `${ELDRITCH_TIER_LABELS[tierObj.tier] || `T${tierObj.tier}`}${ELDRITCH_SOURCE_LABELS[source]}隐式`,
        text: tierObj.text,
        rolledText: renderRolledText(tierObj.text, rolledValues),
        valueRanges,
        rolledValues,
        displayTags: structuredClone(tierObj.displayTags?.length ? tierObj.displayTags : family.displayTags),
        weight: Number(tierObj.weights?.[base.itemClass]) || 0
      }
      state.baseImplicits = []
      state.implicits = []
      if (session.variant.kind === 'normal') {
        session.variant = normalizeVariant({ kind: 'eldritch' })
      }
      actionName = '设置古灵隐式'
      summary = `自由编辑：设置${ELDRITCH_SOURCE_LABELS[source]} T${tierObj.tier}「${state.eldritchImplicits[source].rolledText}」`
      break
    }

    case 'setSynthesizedImplicits': {
      const implicits = [...new Set((Array.isArray(editOp.implicits) ? editOp.implicits : []).map((line) => String(line || '').trim()).filter(Boolean))]
      if (implicits.length > 3) throw createCraftingValidationError('追忆隐式最多设置 3 条')
      if (implicits.length) {
        if (base.allowedVariants && !base.allowedVariants.includes('synthesized')) {
          throw createCraftingValidationError(`${base.displayName || base.name} 不支持追忆状态`)
        }
        state.baseImplicits = []
        state.eldritchImplicits = { exarch: null, eater: null }
        state.influences = []
        state.implicits = implicits
        session.variant = normalizeVariant({ kind: 'synthesized', implicits })
        actionName = '设置追忆隐式'
        summary = `自由编辑：设置 ${implicits.length} 条追忆隐式`
      } else {
        state.implicits = []
        if (session.variant.kind === 'synthesized') {
          session.variant = normalizeVariant({ kind: 'normal' })
        }
        actionName = '清除追忆隐式'
        summary = '自由编辑：清除追忆隐式'
      }
      break
    }
  }

  const normalizedAfter = preserveExtraAffixFields(rebuildMetaState(normalizeCraftState(state)), state)
  session.state = normalizedAfter

  const event = {
    actionId: `manual-edit:${editOp.type}`,
    actionName,
    operation: 'manual-edit',
    editType: editOp.type,
    costs: [],
    summary
  }

  session.history.push({
    before,
    after: structuredClone(session.state),
    rngBefore: inputSession.rngState,
    rngAfter: session.rngState,
    variantBefore,
    variantAfter: structuredClone(session.variant),
    itemLevelBefore,
    itemLevelAfter: session.itemLevel,
    auxBefore,
    auxAfter: captureSessionAux(session),
    event
  })
  session.future = []

  return { session, event }
}
