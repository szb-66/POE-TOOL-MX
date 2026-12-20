import uniqueDustCatalog from './uniqueDustCatalog.json' with { type: 'json' }

export const THAUMATURGIC_DUST_LABELS = Object.freeze({
  cn: '奇术之尘',
  tw: '奇術魔塵',
  en: 'Thaumaturgic Dust'
})

const DISENCHANTABLE_ROOT_CATEGORIES = new Set(['weapon', 'armour', 'accessory'])
const BLOCKED_ROOT_CATEGORIES = new Set([
  'jewel', 'flask', 'map', 'gem', 'currency', 'card', 'heist', 'tincture',
  'sanctum', 'sentinel', 'azmeri', 'monster', 'logbook', 'memory', 'chart',
  'viscera', 'contract', 'blueprint', 'idol', 'graft', 'relic'
])

const DISENCHANTABLE_CLASS_NAMES = new Set([
  // 简体中文 / 繁体中文装备大类
  '单手剑', '單手劍', '细剑', '細劍', '单手斧', '單手斧', '单手锤', '單手錘',
  '爪', '匕首', '符文匕首', '符紋匕首', '法杖', '权杖', '權杖', '短杖',
  '双手剑', '雙手劍', '双手斧', '雙手斧', '双手锤', '雙手錘', '弓', '长杖', '長杖', '战杖', '戰杖', '征戰長杖', '鱼竿', '魚竿', '钓鱼竿', '釣魚竿',
  '胸甲', '头盔', '頭盔', '头部', '頭部', '手套', '鞋子', '鞋', '长靴', '長靴', '盾', '盾牌', '箭袋',
  '戒指', '护身符', '護身符', '项链', '項鍊', '腰带', '腰帶',
  '武器', '防具', '饰品', '飾品',
  // 英文装备大类
  'one hand swords', 'thrusting one hand swords', 'one hand axes', 'one hand maces',
  'claws', 'daggers', 'rune daggers', 'wands', 'sceptres',
  'two hand swords', 'two hand axes', 'two hand maces', 'bows', 'staves', 'warstaves', 'fishing rods',
  'body armours', 'helmets', 'gloves', 'boots', 'shields', 'quivers',
  'rings', 'amulets', 'belts', 'weapons', 'armour', 'armours', 'accessories'
])

const NON_DISENCHANTABLE_CLASS_NAMES = new Set([
  '珠宝', '珠寶', '深渊珠宝', '深淵珠寶', '星团珠宝', '星團珠寶',
  '生命药剂', '生命藥劑', '魔力药剂', '魔力藥劑', '混合药剂', '混合藥劑', '复合药剂', '複合藥劑',
  '功能药剂', '功能藥劑', '暴击药剂', '暴擊藥劑', '药剂', '藥劑', '酊剂', '萃取物',
  '异界地图', '異界地圖', '地图', '地圖', '地图碎片', '地圖碎片', '裂隙之石', '远征日志',
  '技能宝石', '技能寶石', '辅助宝石', '輔助寶石', '宝石', '寶石',
  '通货', '通貨', '命运卡', '命運卡', '契约', '契約', '蓝图', '藍圖',
  'jewels', 'abyss jewels', 'cluster jewels',
  'life flasks', 'mana flasks', 'hybrid flasks', 'utility flasks', 'critical utility flasks', 'flasks', 'tinctures',
  'maps', 'map fragments', 'breachstones', 'expedition logbooks',
  'skill gems', 'support gems', 'gems', 'stackable currency', 'currency', 'divination cards',
  'contracts', 'blueprints', 'heist tools', 'heist cloaks', 'heist brooches', 'heist gear', 'trinkets',
  'sentinels', 'relics', 'idols', 'viscera'
])

// 游戏内天然无法打品质的传奇装备（例如天生镜像或天生腐化）
const NO_QUALITY_UNIQUE_NAMES = new Set([
  "kalandra's touch",
  'skin of the lords',
  'string of servitude',
  'blood of corruption',
  "night's hold",
  "ixchel's temptation",
  'blightwell',
  "rigwald's curse",
  'star of wraeclast',
  "angler's plait",
  'the utmost',
  'natural hierarchy',
  'eyes of the greatwolf',
  'glimpse of chaos',
  "leadership's price",
  "malachai's vision",
  'shadowstitch'
])

const CLASSIC_INFLUENCE_KEYS = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']

function normalizeKey(value) {
  return String(value || '')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function stripUniqueDisplayDecorations(name) {
  return String(name || '')
    .replace(/<<[^>]+>>/g, '')
    .replace(/^(?:秽生|穢生|Foulborn)\s+/i, '')
    .trim()
}

function normalizeBaseList(value) {
  if (Array.isArray(value)) return value.map(normalizeKey).filter(Boolean)
  const single = normalizeKey(value)
  return single ? [single] : []
}

function buildDustIndexes(catalog) {
  const byEn = new Map()
  const byCn = new Map()
  for (const item of catalog?.items || []) {
    if (!item || !Number.isFinite(Number(item.val)) || Number(item.val) <= 0) continue
    const normalized = {
      id: String(item.id || ''),
      en: String(item.en || ''),
      cn: String(item.cn || ''),
      val: Number(item.val),
      category: String(item.category || '').toLowerCase(),
      baseEn: normalizeBaseList(item.baseEn),
      baseCn: normalizeBaseList(item.baseCn),
      disenchantable: item.disenchantable === undefined ? null : Boolean(item.disenchantable)
    }
    if (normalized.en) {
      const key = normalizeKey(normalized.en)
      const list = byEn.get(key) || []
      list.push(normalized)
      byEn.set(key, list)
    }
    if (normalized.cn) {
      const key = normalizeKey(normalized.cn)
      const list = byCn.get(key) || []
      list.push(normalized)
      byCn.set(key, list)
    }
  }
  return { byEn, byCn }
}

const DEFAULT_INDEXES = buildDustIndexes(uniqueDustCatalog)

export function getThaumaturgicDustLabel(language = 'cn') {
  if (language === 'en') return THAUMATURGIC_DUST_LABELS.en
  if (language === 'tw') return THAUMATURGIC_DUST_LABELS.tw
  return THAUMATURGIC_DUST_LABELS.cn
}

export function isDisenchantableEquipmentCategory(category = '', itemClass = '') {
  const rootCat = String(category || '').trim().toLowerCase().split('.')[0]
  if (rootCat) {
    if (BLOCKED_ROOT_CATEGORIES.has(rootCat)) return false
    if (DISENCHANTABLE_ROOT_CATEGORIES.has(rootCat)) return true
  }
  const normalizedClass = normalizeKey(itemClass)
  if (normalizedClass) {
    if (NON_DISENCHANTABLE_CLASS_NAMES.has(normalizedClass)) return false
    if (DISENCHANTABLE_CLASS_NAMES.has(normalizedClass)) return true
  }
  return null
}

function pickCandidateByBaseType(candidates, baseTypes = []) {
  if (!candidates?.length) return null
  if (candidates.length === 1) return candidates[0]
  const normalizedBases = baseTypes.map(normalizeKey).filter(Boolean)
  if (normalizedBases.length) {
    const matched = candidates.find((entry) => {
      const entryBases = [...entry.baseCn, ...entry.baseEn]
      return entryBases.some((b) => normalizedBases.some((target) => b === target || target.includes(b) || b.includes(target)))
    })
    if (matched) return matched
  }
  // 存在多条同名但无法按底材消歧时，若只有一条是可分解装备则选该条；否则保守返回 null 避免误报
  const disenchantableOnly = candidates.filter((entry) => entry.disenchantable === true)
  if (disenchantableOnly.length === 1) return disenchantableOnly[0]
  return null
}

export function lookupUniqueDustEntry({ names = [], baseTypes = [] } = {}, indexes = DEFAULT_INDEXES) {
  const tried = new Set()
  for (const rawName of names) {
    const cleaned = stripUniqueDisplayDecorations(rawName)
    const key = normalizeKey(cleaned)
    if (!key || tried.has(key)) continue
    tried.add(key)
    const enHits = indexes.byEn.get(key)
    if (enHits?.length) {
      const picked = pickCandidateByBaseType(enHits, baseTypes)
      if (picked) return picked
    }
    const cnHits = indexes.byCn.get(key)
    if (cnHits?.length) {
      const picked = pickCandidateByBaseType(cnHits, baseTypes)
      if (picked) return picked
    }
  }
  return null
}

/**
 * 君锋镇罗格分解奇术之尘精确整数公式（来源：PoEDB Kingsmarch#Disenchant 与游戏内词库校验）：
 * total = 5 * Math.floor(25 * disenchant_value * clamp(ilvl - 64, 1, 20) * (1 + 0.5 * (influences + corruptedImplicits) + 2 * quality / 100) + 0.01)
 */
export function computeThaumaturgicDustValue({
  baseVal,
  itemLevel,
  quality = 0,
  influencesCount = 0,
  corruptedImplicitsCount = 0
} = {}) {
  const val = Number(baseVal)
  const ilvl = Number(itemLevel)
  if (!Number.isFinite(val) || val <= 0) return null
  if (!Number.isFinite(ilvl) || ilvl <= 0) return null
  const safeQuality = Math.max(0, Math.min(30, Number(quality) || 0))
  const safeInfluences = Math.max(0, Math.floor(Number(influencesCount) || 0))
  const safeCorrupted = Math.max(0, Math.floor(Number(corruptedImplicitsCount) || 0))
  const ilvlFactor = Math.max(1, Math.min(20, Math.floor(ilvl) - 64))
  const multiplier = 1 + 0.5 * (safeInfluences + safeCorrupted) + (2 * safeQuality) / 100
  return 5 * Math.floor(25 * val * ilvlFactor * multiplier + 0.01)
}

function buildDustResult({
  entry,
  itemLevel,
  quality = 0,
  influencesCount = 0,
  corruptedImplicitsCount = 0,
  corrupted = false,
  mirrored = false,
  priceAmount = null,
  priceCurrency = '',
  dcRate = null
}) {
  const currentDust = computeThaumaturgicDustValue({
    baseVal: entry.val,
    itemLevel,
    quality,
    influencesCount,
    corruptedImplicitsCount
  })
  if (!(currentDust > 0)) return null

  const canImproveQuality = !corrupted
    && !mirrored
    && quality < 20
    && !NO_QUALITY_UNIQUE_NAMES.has(normalizeKey(entry.en))

  const q20Dust = canImproveQuality
    ? computeThaumaturgicDustValue({
        baseVal: entry.val,
        itemLevel,
        quality: 20,
        influencesCount,
        corruptedImplicitsCount
      })
    : null

  let chaosEquivalent = null
  let dustPerChaos = null
  const amount = Number(priceAmount)
  const currency = String(priceCurrency || '').trim().toLowerCase()
  if (Number.isFinite(amount) && amount > 0) {
    if (currency === 'chaos') {
      chaosEquivalent = Math.round(amount * 100) / 100
    } else if (currency === 'divine') {
      const rate = Number(dcRate?.value ?? dcRate)
      if (Number.isFinite(rate) && rate > 0) {
        chaosEquivalent = Math.round(amount * rate * 100) / 100
      }
    }
    if (chaosEquivalent > 0) {
      dustPerChaos = Math.round(currentDust / chaosEquivalent)
    }
  }

  return {
    currentDust,
    ...(q20Dust && q20Dust > currentDust ? { q20Dust } : {}),
    ...(chaosEquivalent != null ? { chaosEquivalent } : {}),
    ...(dustPerChaos != null ? { dustPerChaos } : {}),
    itemLevel: Math.floor(Number(itemLevel)),
    quality: Math.max(0, Math.floor(Number(quality) || 0)),
    influencesCount: Math.max(0, Math.floor(Number(influencesCount) || 0)),
    corruptedImplicitsCount: Math.max(0, Math.floor(Number(corruptedImplicitsCount) || 0)),
    baseVal: entry.val
  }
}

function isUniqueRarityText(rarity) {
  const key = normalizeKey(rarity)
  return key === '传奇' || key === '傳奇' || key === 'unique' || key === 'unique (foil)' || key === '闪耀传奇' || key === '閃耀傳奇'
}

function extractQualityFromTradeProperties(properties = []) {
  if (!Array.isArray(properties)) return 0
  for (const prop of properties) {
    const name = String(prop?.name || '')
    const isQualityProp = Number(prop?.type) === 6
      || /^(?:Quality|品质|品質)(?:\s*[（(].*[）)])?$/i.test(name.trim())
    if (!isQualityProp) continue
    const rawVal = String(prop?.values?.[0]?.[0] || '')
    const match = rawVal.match(/\+?(\d+)\s*%?/)
    if (match) {
      const parsed = Number(match[1])
      if (Number.isFinite(parsed) && parsed >= 0) return parsed
    }
  }
  return 0
}

function countTradeInfluences(item) {
  let count = 0
  const influences = item?.influences && typeof item.influences === 'object' ? item.influences : null
  if (influences) {
    for (const key of CLASSIC_INFLUENCE_KEYS) {
      if (influences[key]) count += 1
    }
  }
  if (item?.searing) count += 1
  if (item?.tangled) count += 1
  return count
}

function countTradeCorruptedImplicits(item) {
  if (!item?.corrupted) return 0
  const extImplicits = Array.isArray(item?.extended?.mods?.implicit) ? item.extended.mods.implicit : []
  if (extImplicits.length) {
    // 官方 extended.mods.implicit 中，瓦尔腐化基底通常带有 tier/name 或 level（普通底材自带基底一般无 name 或 tier 为空），
    // 明确标记 Vaal/Corrupted 或存在多个非空腐化基底名时精确计数。
    const vaalLike = extImplicits.filter((mod) => {
      const tier = String(mod?.tier || '').trim()
      const name = String(mod?.name || '').trim()
      return Boolean(name) || /^C\d*$/i.test(tier) || /corrupt|vaal/i.test(`${tier} ${name}`)
    })
    if (vaalLike.length > 0) return vaalLike.length
  }
  return 0
}

function extractModelQuality(model) {
  const direct = Number(model?.item?.quality)
  if (Number.isFinite(direct) && direct > 0) return direct
  // 首饰催化剂品质在 model.stats 或 model.information 中
  for (const stat of model?.stats || []) {
    if (String(stat?.id || '').startsWith('pseudo.pseudo_jewellery_') && Number(stat?.values?.[0]) > 0) {
      return Number(stat.values[0])
    }
  }
  for (const info of model?.information || []) {
    if (info?.id === 'alternateQuality' && Number(info?.value) > 0) {
      return Number(info.value)
    }
  }
  return 0
}

function countModelCorruptedImplicits(model) {
  if (!model?.item?.corrupted && !model?.facts?.corrupted) return 0
  let count = 0
  for (const stat of model?.stats || []) {
    if (stat?.type === 'implicit' && stat?.sourceSubtype === 'corrupted') {
      count += Math.max(1, Array.isArray(stat.sources) ? stat.sources.length : 1)
    }
  }
  return count
}

/**
 * 为当前查价物品（model）计算可分解奇术之尘（仅可分解传奇装备返回有效对象，其余返回 null）。
 */
export function computeUniqueDustForModel(model, indexes = DEFAULT_INDEXES) {
  if (!model?.item) return null
  if (!isUniqueRarityText(model.item.rarity)) return null
  if (model.item.unidentified || model.facts?.identified === false) return null

  const categoryCheck = isDisenchantableEquipmentCategory(
    model.identity?.category || '',
    model.item.category || model.identity?.categoryLabel || ''
  )
  if (categoryCheck === false) return null

  const entry = lookupUniqueDustEntry({
    names: [model.identity?.queryName, model.identity?.name, model.item.name, model.identity?.displayName],
    baseTypes: [model.identity?.queryType, model.identity?.type, model.item.baseType]
  }, indexes)
  if (!entry) return null
  if (entry.disenchantable === false) return null
  if (categoryCheck !== true && entry.disenchantable !== true) return null

  const itemLevel = Number(model.item.itemLevel)
  if (!Number.isFinite(itemLevel) || itemLevel <= 0) return null

  const classicInfluences = Array.isArray(model.item.influences)
    ? model.item.influences.filter((k) => CLASSIC_INFLUENCE_KEYS.includes(String(k).toLowerCase())).length
    : 0
  const influencesCount = classicInfluences
    + (model.facts?.searing ? 1 : 0)
    + (model.facts?.tangled ? 1 : 0)

  return buildDustResult({
    entry,
    itemLevel,
    quality: extractModelQuality(model),
    influencesCount,
    corruptedImplicitsCount: countModelCorruptedImplicits(model),
    corrupted: Boolean(model.item.corrupted || model.facts?.corrupted),
    mirrored: Boolean(model.item.mirrored || model.facts?.mirrored)
  })
}

/**
 * 为市集挂单（entry.item）计算可分解奇术之尘及每 C 性价比（仅可分解传奇装备返回有效对象，其余返回 null）。
 */
export function computeUniqueDustForTradeItem(item, { priceAmount = null, priceCurrency = '', dcRate = null, fallbackCategory = '' } = {}, indexes = DEFAULT_INDEXES) {
  if (!item || typeof item !== 'object') return null
  const frameType = Number(item.frameType)
  const isUniqueFrame = frameType === 3 || frameType === 9 || isUniqueRarityText(item.rarity)
  if (!isUniqueFrame) return null
  if (item.identified === false) return null
  if (item.unmodifiable === true) return null

  const categoryCheck = isDisenchantableEquipmentCategory(
    item.extended?.category || fallbackCategory || '',
    ''
  )
  if (categoryCheck === false) return null

  const entry = lookupUniqueDustEntry({
    names: [item.name, item.typeLine],
    baseTypes: [item.baseType, item.typeLine]
  }, indexes)
  if (!entry) return null
  if (entry.disenchantable === false) return null
  if (categoryCheck !== true && entry.disenchantable !== true) return null

  const itemLevel = Number(item.ilvl)
  if (!Number.isFinite(itemLevel) || itemLevel <= 0) return null

  return buildDustResult({
    entry,
    itemLevel,
    quality: extractQualityFromTradeProperties(item.properties),
    influencesCount: countTradeInfluences(item),
    corruptedImplicitsCount: countTradeCorruptedImplicits(item),
    corrupted: Boolean(item.corrupted),
    mirrored: Boolean(item.duplicated || item.mirrored),
    priceAmount,
    priceCurrency,
    dcRate
  })
}
