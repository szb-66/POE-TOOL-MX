import { CATALYST_LABELS } from '../../../../electron/modules/crafting/catalystRules.js'
import { VAAL_OUTCOME_LABELS } from '../../../../electron/modules/crafting/vaalRules.js'

const PERMANENT_UNAVAILABLE_PATTERNS = [
  '只能用于武器',
  '只能用于护甲',
  '不能用于该底材',
  '不能用于当前底材',
  '该底材不能拥有',
  '该底材不能生成',
  '该底材不能使用',
  '该底材不支持',
  '不适用于当前底材',
  '不适用于该底材',
  '该配方不能用于当前底材',
  '不能在本装备模拟器中执行'
]

export function craftAvailabilityTier(item) {
  if (item?.canApply ?? item?.selectable) return 0
  if (item?.supported === false) return 2
  if (item?.supportLevel && item.supportLevel !== 'supported') return 2
  const reason = String(item?.unavailableReason || '')
  if (reason && PERMANENT_UNAVAILABLE_PATTERNS.some((pattern) => reason.includes(pattern))) return 2
  return 1
}

export function byAvailability(items = []) {
  return [...items].sort((a, b) => craftAvailabilityTier(a) - craftAvailabilityTier(b))
}

export function catalystLabel(type) {
  return CATALYST_LABELS[type] || type || '催化剂'
}

export function vaalOutcomeLabel(outcome) {
  return VAAL_OUTCOME_LABELS[outcome] || outcome || '未知结果'
}

export function catalogSourceLabel(source) {
  return ({
    base: '基础',
    shaper: '塑界者',
    elder: '裂界者',
    crusader: '圣战',
    redeemer: '救赎者',
    hunter: '狩猎者',
    warlord: '督军',
    delve: '地心探险',
    incursion: '穿越',
    veiled: '隐匿',
    crafted: '工艺台',
    essence: '精华'
  })[source] || source
}

export function sourceLabel(affix) {
  if (affix.source === 'beast') return `野兽 · ${affix.sourceItemName || '势技能'}`
  if (affix.sourceItemName) return `精华 · ${affix.sourceItemName}`
  return ({
    natural: '基础',
    crafted: '工艺台',
    essence: '精华',
    delve: '地心探险',
    incursion: '穿越',
    veiled: '隐匿',
    'veiled-pending': '加密 · 未揭露',
    shaper: '塑界者',
    elder: '裂界者',
    crusader: '圣战',
    redeemer: '救赎者',
    hunter: '狩猎者',
    warlord: '督军'
  })[affix.source] || affix.source
}

export function beastCategoryLabel(category) {
  return ({
    affix: '增删词缀',
    influence: '势力词缀',
    meta: '随机元工艺',
    aspect: '势技能',
    split: '分裂',
    state: '状态',
    socket: '插槽与连接',
    unsupported: '说明'
  })[category] || category
}

export function benchKindLabel(craft) {
  return ({
    remove: '移除',
    'remove-enchantment': '移除附魔',
    meta: '元工艺',
    'corrupted-sockets': '腐化定孔',
    'corrupted-links': '腐化定连',
    'corrupted-colours': '腐化定色'
  })[craft.kind] || (craft.affixType === 'prefix' ? '前缀' : '后缀')
}

export function harvestTagLabel(tag) {
  return ({
    fire: '火焰',
    cold: '冰霜',
    lightning: '闪电',
    physical: '物理',
    life: '生命',
    defences: '防御',
    chaos: '混沌',
    attack: '攻击',
    caster: '施法',
    speed: '速度',
    critical: '暴击',
    minion: '召唤生物',
    elemental: '元素',
    attribute: '属性',
    mana: '魔力',
    drop: '掉落'
  })[tag] || tag
}

export function formatInfluences(values = []) {
  return values.map((entry) => sourceLabel({ source: entry })).join(' + ') || '无'
}

export function affixText(affix) {
  return affix?.rolledText || affix?.text || affix?.name || '未知词缀'
}

export function affixKey(affix) {
  return `${affix.tierId}:${affix.rolledValues.join(',')}`
}

export function formatCosts(costs = []) {
  return costs.length ? costs.map((entry) => `${entry.amount}×${entry.resourceName}`).join(' + ') : '无'
}

export function formatBaseDefences(entries = []) {
  return entries.map((entry) => `${entry.label} ${entry.values.join('—')}`).join(' / ') || '无'
}

export function eldritchSourceLabel(source) {
  return source === 'exarch' ? '焊界者' : source === 'eater' ? '灭界者' : '无'
}

export function formatPercent(value) {
  return `${(Number(value || 0) * 100).toFixed(0)}%`
}

export function formatDate(value) {
  return value ? new Date(value).toLocaleString('zh-CN') : '暂无更新时间'
}
