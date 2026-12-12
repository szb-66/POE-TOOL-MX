export const CATALYST_LABELS = Object.freeze({
  attack: '攻击',
  speed: '速度',
  'life-mana': '生命与魔力',
  caster: '施法',
  attribute: '属性',
  'physical-chaos-damage': '物理与混沌伤害',
  resistance: '抗性',
  defences: '防御',
  'elemental-damage': '元素伤害',
  critical: '暴击',
  prefix: '前缀',
  suffix: '后缀'
})

export const CATALYST_OPTIONS = Object.freeze(
  Object.entries(CATALYST_LABELS).map(([value, label]) => Object.freeze({ value, label }))
)

export const VAAL_OUTCOME_LABELS = Object.freeze({
  implicit: '腐化隐式',
  'white-sockets': '白色插槽',
  'rare-reforge': '稀有重铸',
  'no-change': '仅腐化'
})

export const INFLUENCE_LABELS = Object.freeze({
  shaper: '塑界者',
  elder: '裂界者',
  crusader: '圣战者',
  redeemer: '救赎者',
  hunter: '狩猎者',
  warlord: '督军'
})

export const INFLUENCE_OPTIONS = Object.freeze(
  Object.entries(INFLUENCE_LABELS).map(([value, label]) => Object.freeze({ value, label }))
)

export const JEWELLERY_ITEM_CLASSES = Object.freeze(['Ring', 'Amulet', 'Belt'])
export const ELDRITCH_ITEM_CLASSES = Object.freeze(['Helmet', 'BodyArmour', 'Gloves', 'Boots'])
export const ELDRITCH_TIER_LABELS = Object.freeze({
  1: '次级',
  2: '高级',
  3: '上级',
  4: '卓越',
  5: '精良',
  6: '完美'
})

export function rarityLabel(rarity) {
  return ({
    normal: '普通',
    magic: '魔法',
    rare: '稀有',
    unique: '传奇'
  })[rarity] || '普通'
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
    crusader: '圣战者',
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
  if (!affix) return '基础'
  if (affix.unmapped || affix.source === 'unmapped') return '导入 · 未映射'
  if (affix.source === 'beast') return `野兽 · ${affix.displaySourceItemName || affix.sourceItemName || '势技能'}`
  if (affix.sourceItemName) return `精华 · ${affix.displaySourceItemName || affix.sourceItemName}`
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
    crusader: '圣战者',
    redeemer: '救赎者',
    hunter: '狩猎者',
    warlord: '督军'
  })[affix.source] || affix.source || '基础'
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
  const isCorrupted = Boolean(craft?.requiresVaal)
  return ({
    remove: '移除',
    'remove-enchantment': '移除附魔',
    meta: '元工艺',
    'corrupted-sockets': isCorrupted ? '腐化定孔' : '定孔',
    'corrupted-links': isCorrupted ? '腐化定连' : '定连',
    'corrupted-colours': isCorrupted ? '腐化定色' : '定色'
  })[craft?.kind] || (craft?.affixType === 'prefix' ? '前缀' : '后缀')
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
  return values.map((entry) => INFLUENCE_LABELS[entry] || sourceLabel({ source: entry })).join(' + ') || '无'
}

export function affixText(affix) {
  return affix?.displayText || affix?.rolledText || affix?.text || affix?.displayName || affix?.name || '未知词缀'
}

export function affixKey(affix, index = '') {
  const values = Array.isArray(affix?.rolledValues) ? affix.rolledValues.join(',') : ''
  const id = affix?.tierId || affix?.optionId || affix?.modifierId || affix?.text || 'affix'
  return `${id}:${values}:${affix?.fractured ? 'f' : ''}:${affix?.veiled ? 'v' : ''}:${index}`
}

export function formatCosts(costs = []) {
  return costs.length ? costs.map((entry) => `${entry.amount}×${entry.resourceName}`).join(' + ') : '无'
}

export function formatBaseDefences(entries = []) {
  return entries.map((entry) => `${entry.label} ${(entry.values || []).join('—')}`).join(' / ') || '无'
}

export function eldritchSourceLabel(source) {
  return source === 'exarch' ? '焚界者' : source === 'eater' ? '灭界者' : '无'
}

export function formatPercent(value) {
  return `${(Number(value || 0) * 100).toFixed(0)}%`
}

export function formatDate(value) {
  return value ? new Date(value).toLocaleString('zh-CN') : '暂无更新时间'
}

export function formatShortTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function resourceCategoryKey(resourceId = '') {
  const id = String(resourceId || '')
  if (id.startsWith('essence:')) return 'essence'
  if (id.startsWith('fossil:') || id.startsWith('resonator:')) return 'fossil'
  if (id.startsWith('harvest:') || id.includes('lifeforce') || id.includes('blossom') || id.includes('crystallised')) return 'harvest'
  if (id.startsWith('eldritch:') || id.includes('eldritch-') || id.includes('orb-of-conflict')) return 'eldritch'
  if (id.startsWith('influence:') || id.startsWith('veiled:') || id.includes('crusader-') || id.includes('redeemer-') || id.includes('hunter-') || id.includes('warlord-') || id.includes('dominance') || id.includes('awakeners') || id.includes('veiled-')) return 'influence-veiled'
  if (id.startsWith('beast:')) return 'beast'
  if (id.includes('catalyst-')) return 'catalyst'
  if (id.includes('tainted-')) return 'tainted'
  if (id.startsWith('currency:')) return 'currency'
  return 'other'
}

export const RESOURCE_CATEGORY_META = Object.freeze([
  { id: 'currency', label: '基础通货' },
  { id: 'catalyst', label: '催化剂' },
  { id: 'tainted', label: '污秽通货' },
  { id: 'essence', label: '精华' },
  { id: 'fossil', label: '化石与共振器' },
  { id: 'harvest', label: '花园命能' },
  { id: 'eldritch', label: '古灵通货' },
  { id: 'influence-veiled', label: '势力与加密' },
  { id: 'beast', label: '野兽配方' },
  { id: 'other', label: '其他消耗' }
])
