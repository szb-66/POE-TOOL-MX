import {
  PRICE_CHECK_CATEGORIES,
  PRICE_CHECK_RARITY_OPTIONS,
  PRICE_CHECK_STATE_FILTERS,
  PRICE_CHECK_STAT_TYPES
} from './priceCheckMetadata.js'

export const HABIT_SOURCES = Object.freeze({
  SYSTEM: 'system',
  LEARNED: 'learned',
  PINNED: 'pinned'
})

export const HABIT_PIN_MODES = Object.freeze({
  ALWAYS: 'always',
  NEVER: 'never',
  VALUE: 'value'
})

export const HABIT_KINDS = Object.freeze(['stat', 'statType', 'property', 'identity', 'state', 'rarity'])

export const MAP_REWARD_HABIT_STAT_IDS = Object.freeze(new Set([
  'pseudo.pseudo_map_more_map_drops',
  'pseudo.pseudo_map_more_scarab_drops',
  'pseudo.pseudo_map_more_thread_drops',
  'pseudo.pseudo_map_more_currency_drops',
  'pseudo.pseudo_map_more_card_drops'
]))

export const GROUPABLE_STAT_TYPE_LABELS = Object.freeze({
  implicit: '基底词缀',
  'implicit:corrupted': '腐化基底词缀',
  'implicit:eldritch': '双王基底词缀',
  enchant: '附魔词缀',
  fractured: '分裂词缀',
  crafted: '工艺词缀',
  veiled: '影匿词缀',
  'pseudo:map-reward': '地图额外奖励',
  'pseudo:alternate-quality': '特殊品质'
})

export const AUTO_LEARNABLE_STAT_TYPES = Object.freeze(new Set(Object.keys(GROUPABLE_STAT_TYPE_LABELS)))

const CATEGORY_LABEL_BY_ID = Object.freeze(Object.fromEntries([
  ...Object.values(PRICE_CHECK_CATEGORIES).map(({ category, categoryLabel }) => [category, categoryLabel]),
  ['jewel.cluster', '星团珠宝'],
  ['unknown', '其他物品']
]))

const STATE_LABEL_BY_KEY = Object.freeze(Object.fromEntries(
  PRICE_CHECK_STATE_FILTERS.map(({ key, label }) => [key, label])
))

const RARITY_LABEL_BY_VALUE = Object.freeze(Object.fromEntries(
  PRICE_CHECK_RARITY_OPTIONS.map(({ value, label }) => [value, label])
))

const ITEM_RARITY_TO_KEY = Object.freeze({
  普通: 'normal',
  魔法: 'magic',
  稀有: 'rare',
  传奇: 'unique',
  傳奇: 'unique',
  normal: 'normal',
  magic: 'magic',
  rare: 'rare',
  unique: 'unique'
})

const VALID_ITEM_RARITY_KEYS = new Set(['normal', 'magic', 'rare', 'unique'])

export function isAlternateQualityHabitStat(stat) {
  return stat?.type === 'pseudo' &&
    /^pseudo\.pseudo_(?:map_quality_|jewellery_[a-z0-9_]+_quality$)/.test(String(stat.id || ''))
}

export function coreStatIdForHabit(id) {
  const text = String(id || '').trim()
  const dot = text.indexOf('.')
  const stripped = dot >= 0 ? text.slice(dot + 1) : text
  const pipe = stripped.indexOf('|')
  return pipe >= 0 ? stripped.slice(0, pipe) : stripped
}

export function isClusterJewelHabitModel(model) {
  const baseType = String(model?.identity?.type || model?.item?.baseType || '')
  return /^(?:(?:大型|中型|小型)星团珠宝|(?:Large|Medium|Small) Cluster Jewel)$/.test(baseType)
}

export function resolveHabitScope(model) {
  const rawCategory = String(model?.identity?.category || '').trim()
  const category = isClusterJewelHabitModel(model) ? 'jewel.cluster' : (rawCategory || 'unknown')
  const rarity = String(model?.item?.rarity || '').replace(/\s/g, '')
  const isUnique = rarity === '传奇'
  const categoryLabel = CATEGORY_LABEL_BY_ID[category] || String(model?.identity?.categoryLabel || rawCategory || '其他物品')
  return {
    key: `${category}:${isUnique ? 'unique' : 'regular'}`,
    category,
    isUnique,
    label: formatHabitScopeLabel(`${category}:${isUnique ? 'unique' : 'regular'}`, categoryLabel)
  }
}

export function formatHabitScopeLabel(scopeKey, fallbackCategoryLabel = '') {
  const raw = String(scopeKey || '').trim()
  const splitIndex = raw.lastIndexOf(':')
  const category = splitIndex >= 0 ? raw.slice(0, splitIndex) : raw
  const tier = splitIndex >= 0 ? raw.slice(splitIndex + 1) : 'regular'
  const categoryLabel = CATEGORY_LABEL_BY_ID[category] || fallbackCategoryLabel || category || '其他物品'
  const rarityLabel = tier === 'unique' ? '传奇' : '普通/稀有'
  return `${categoryLabel}（${rarityLabel}）`
}

export function resolveStatHabitKey(stat) {
  if (!stat || typeof stat !== 'object') return ''
  const type = String(stat.type || '').trim()
  if (!type) return ''
  const ids = []
  if (stat.id) ids.push(coreStatIdForHabit(stat.id))
  for (const variant of stat.queryVariants || []) {
    if (variant?.id) ids.push(coreStatIdForHabit(variant.id))
  }
  const uniqueIds = [...new Set(ids.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en'))
  if (!uniqueIds.length) return ''
  return `${type}:${uniqueIds[0]}`
}

export function resolveStatTypeHabitKey(stat) {
  if (!stat || typeof stat !== 'object') return ''
  const type = String(stat.type || '').trim()
  if (!type) return ''
  if (type === 'pseudo') {
    if (MAP_REWARD_HABIT_STAT_IDS.has(stat.id)) return 'pseudo:map-reward'
    if (isAlternateQualityHabitStat(stat)) return 'pseudo:alternate-quality'
    return ''
  }
  if (type === 'implicit') {
    if (stat.sourceSubtype === 'corrupted') return 'implicit:corrupted'
    if (stat.sourceSubtype === 'searing-exarch' || stat.sourceSubtype === 'eater-of-worlds') return 'implicit:eldritch'
    return 'implicit'
  }
  if (AUTO_LEARNABLE_STAT_TYPES.has(type)) return type
  return ''
}

export function formatStatTypeHabitLabel(statTypeKey) {
  const key = String(statTypeKey || '').trim()
  if (GROUPABLE_STAT_TYPE_LABELS[key]) return GROUPABLE_STAT_TYPE_LABELS[key]
  if (PRICE_CHECK_STAT_TYPES[key]?.label) return `${PRICE_CHECK_STAT_TYPES[key].label}词缀`
  return key || '词缀类型'
}

export function makeStateHabitKey(stateKey, factValue) {
  const key = String(stateKey || '').trim()
  if (!key) return ''
  return `${key}:${factValue ? '1' : '0'}`
}

export function parseStateHabitKey(habitKey) {
  const raw = String(habitKey || '').trim()
  const idx = raw.lastIndexOf(':')
  if (idx <= 0) return null
  const stateKey = raw.slice(0, idx)
  const flag = raw.slice(idx + 1)
  if (flag !== '0' && flag !== '1') return null
  return { stateKey, factValue: flag === '1' }
}

export function formatStateHabitLabel(habitKey) {
  const parsed = parseStateHabitKey(habitKey)
  if (!parsed) return String(habitKey || '')
  const base = STATE_LABEL_BY_KEY[parsed.stateKey] || parsed.stateKey
  return `${base}（物品本身${parsed.factValue ? '具备' : '不具备'}）`
}

export function formatStateValueLabel(value) {
  if (value === 'true') return '是'
  if (value === 'false') return '否'
  return '任意'
}

export function normalizeItemRarityKey(rarity) {
  const raw = String(rarity || '').replace(/\s/g, '')
  if (!raw) return ''
  return ITEM_RARITY_TO_KEY[raw] || ITEM_RARITY_TO_KEY[raw.toLowerCase()] || ''
}

export function makeRarityHabitKey(itemRarity) {
  const key = normalizeItemRarityKey(itemRarity)
  return key ? `rarity:${key}` : ''
}

export function parseRarityHabitKey(habitKey) {
  const raw = String(habitKey || '').trim()
  if (!raw.startsWith('rarity:')) return null
  const itemRarityKey = raw.slice('rarity:'.length)
  if (!VALID_ITEM_RARITY_KEYS.has(itemRarityKey)) return null
  return { itemRarityKey }
}

export function formatRarityHabitLabel(habitKey) {
  const parsed = parseRarityHabitKey(habitKey)
  if (!parsed) return String(habitKey || '')
  const rarityLabel = RARITY_LABEL_BY_VALUE[parsed.itemRarityKey] || parsed.itemRarityKey
  return `稀有度（物品本身为${rarityLabel}）`
}

export function formatRarityValueLabel(value) {
  return RARITY_LABEL_BY_VALUE[value] || '任意'
}

export function normalizeStatDisplayLabel(stat) {
  const raw = String(stat?.displayText || stat?.text || stat?.label || '').trim()
  if (!raw) return ''
  return raw.replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').slice(0, 140)
}
