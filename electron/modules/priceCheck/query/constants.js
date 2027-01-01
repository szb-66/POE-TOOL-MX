import { isCatalogEntryAvailableForProvider, isCatalogStatQueryable, resolveCatalogStat } from '../catalogCore.js'
import { stripDetailedNumericAnnotation, stripFixedValueAnnotation } from '../../../../shared/itemModifierText.js'
import { SPECIAL_DISCRIMINATORS } from '../specialItems.js'
import { PRICE_CHECK_CLASSIC_INFLUENCES } from '../../../../shared/priceCheckMetadata.js'

export const NON_UNIQUE_RARITIES = new Set(['普通', '魔法', '稀有'])
export const VALID_SOURCE_SUBTYPES = new Set(['foulborn', 'corrupted', 'searing-exarch', 'eater-of-worlds', 'enchant'])
export const MERCENARY_WARRANT_DISCRIMINATOR = 'mercenary_warrant'
export const IDENTITY_DISCRIMINATORS = new Set(['map', 'chart', MERCENARY_WARRANT_DISCRIMINATOR, ...SPECIAL_DISCRIMINATORS])
export const CLASSIC_INFLUENCE_STAT_IDS = new Set(PRICE_CHECK_CLASSIC_INFLUENCES.map(({ statId }) => statId))

export const MAP_REWARD_STATS = [
  ['moreMaps', '更多地图', 'pseudo.pseudo_map_more_map_drops'],
  ['moreScarabs', '更多圣甲虫', 'pseudo.pseudo_map_more_scarab_drops'],
  ['moreThreads', '更多丝线', 'pseudo.pseudo_map_more_thread_drops'],
  ['moreCurrency', '更多通货', 'pseudo.pseudo_map_more_currency_drops'],
  ['moreDivinationCards', '更多命运卡', 'pseudo.pseudo_map_more_card_drops']
]
export const MAP_REWARD_STAT_IDS = new Set(MAP_REWARD_STATS.map(([, , id]) => id))
export const INFORMATION_IDS = new Set([...MAP_REWARD_STATS.map(([field]) => field), 'alternateQuality', 'originalUnique'])
export const JEWELLERY_CATEGORIES = new Set(['accessory.ring', 'accessory.amulet', 'accessory.belt'])

export const ALTERNATE_QUALITY_DEFINITIONS = Object.freeze([
  { id: 'pseudo.pseudo_map_quality_rarity', scope: 'map', cn: '品质（稀有度）', en: 'Quality (Rarity)', qualifiers: ['Rarity', '稀有度'] },
  { id: 'pseudo.pseudo_map_quality_pack_size', scope: 'map', cn: '品质（怪物群规模）', en: 'Quality (Pack Size)', qualifiers: ['Pack Size', '怪物群规模', '规模', '怪物群大小'] },
  { id: 'pseudo.pseudo_map_quality_cards', scope: 'map', cn: '品质（命运卡）', en: 'Quality (Divination Cards)', qualifiers: ['Divination Cards', '命运卡', '命運卡'] },
  { id: 'pseudo.pseudo_map_quality_scarabs', scope: 'map', cn: '品质（圣甲虫）', en: 'Quality (Scarabs)', qualifiers: ['Scarabs', '圣甲虫', '聖甲蟲'] },
  { id: 'pseudo.pseudo_map_quality_currency', scope: 'map', cn: '品质（通货）', en: 'Quality (Currency)', qualifiers: ['Currency', '通货', '通货物品', '通貨', '通貨物品'] },
  { id: 'pseudo.pseudo_jewellery_elemental_quality', scope: 'jewellery', cn: '品质（元素伤害词缀）', en: 'Quality (Elemental Damage Modifiers)', qualifiers: ['Elemental Damage Modifiers', '元素伤害词缀', '元素傷害詞綴'] },
  { id: 'pseudo.pseudo_jewellery_caster_quality', scope: 'jewellery', cn: '品质（施法词缀）', en: 'Quality (Caster Modifiers)', qualifiers: ['Caster Modifiers', '施法词缀', '法术词缀', '法術詞綴'] },
  { id: 'pseudo.pseudo_jewellery_attack_quality', scope: 'jewellery', cn: '品质（攻击词缀）', en: 'Quality (Attack Modifiers)', qualifiers: ['Attack Modifiers', '攻击词缀', '攻擊詞綴'] },
  { id: 'pseudo.pseudo_jewellery_defense_quality', scope: 'jewellery', cn: '品质（防御词缀）', en: 'Quality (Defence Modifiers)', qualifiers: ['Defence Modifiers', 'Defense Modifiers', '防御词缀', '防禦詞綴'] },
  { id: 'pseudo.pseudo_jewellery_resource_quality', scope: 'jewellery', cn: '品质（生命和魔力词缀）', en: 'Quality (Life and Mana Modifiers)', qualifiers: ['Life and Mana Modifiers', '生命和魔力词缀', '生命和魔力詞綴'] },
  { id: 'pseudo.pseudo_jewellery_resistance_quality', scope: 'jewellery', cn: '品质（抗性词缀）', en: 'Quality (Resistance Modifiers)', qualifiers: ['Resistance Modifiers', '抗性词缀', '抗性詞綴'] },
  { id: 'pseudo.pseudo_jewellery_attribute_quality', scope: 'jewellery', cn: '品质（属性词缀）', en: 'Quality (Attribute Modifiers)', qualifiers: ['Attribute Modifiers', '属性词缀', '能力值词缀', '能力值詞綴'] },
  { id: 'pseudo.pseudo_jewellery_physical_chaos_quality', scope: 'jewellery', cn: '品质（物理伤害和混沌伤害词缀）', en: 'Quality (Physical and Chaos Damage Modifiers)', qualifiers: ['Physical and Chaos Damage Modifiers', '物理伤害和混沌伤害词缀', '物理和混沌伤害词缀', '物理和混沌傷害詞綴'] },
  { id: 'pseudo.pseudo_jewellery_speed_quality', scope: 'jewellery', cn: '品质（速度词缀）', en: 'Quality (Speed Modifiers)', qualifiers: ['Speed Modifiers', '速度词缀', '速度詞綴'] },
  { id: 'pseudo.pseudo_jewellery_critical_quality', scope: 'jewellery', cn: '品质（暴击词缀）', en: 'Quality (Critical Modifiers)', qualifiers: ['Critical Modifiers', '暴击词缀', '暴擊詞綴'] },
  { id: 'pseudo.pseudo_jewellery_prefix_quality', scope: 'jewellery', cn: '品质（前缀）', en: 'Quality (Prefix Modifiers)', qualifiers: ['Prefix Modifiers', '前缀', '前缀词缀', '前綴', '前綴詞綴'] },
  { id: 'pseudo.pseudo_jewellery_suffix_quality', scope: 'jewellery', cn: '品质（后缀）', en: 'Quality (Suffix Modifiers)', qualifiers: ['Suffix Modifiers', '后缀', '后缀词缀', '後綴', '後綴詞綴'] }
])
export const ALTERNATE_QUALITY_STAT_IDS = new Set(ALTERNATE_QUALITY_DEFINITIONS.map((entry) => entry.id))
export const ALTERNATE_QUALITY_BY_QUALIFIER = new Map(
  ALTERNATE_QUALITY_DEFINITIONS.flatMap((entry) => entry.qualifiers.map((q) => [q.toLowerCase(), entry]))
)
export const isAlternateQualityStat = (stat) => stat?.type === 'pseudo' && (
  ALTERNATE_QUALITY_STAT_IDS.has(stat.id) ||
  /^pseudo\.pseudo_(?:map_quality_|jewellery_[a-z0-9_]+_quality$)/.test(String(stat.id || ''))
)

export const PROPERTY_DEFINITIONS = Object.freeze([
  ['totalDps', '总 DPS', 'weapon.dps'],
  ['physicalDps', '物理 DPS', 'weapon.pdps'],
  ['elementalDps', '元素 DPS', 'weapon.edps'],
  ['criticalStrikeChance', '暴击率', 'weapon.crit'],
  ['attacksPerSecond', '攻击速度', 'weapon.aps'],
  ['armour', '护甲', 'armour.armour'],
  ['evasion', '闪避', 'armour.evasion'],
  ['energyShield', '能量护盾', 'armour.energyShield'],
  ['baseDefencePercentile', '虚化', 'armour.baseDefencePercentile'],
  ['ward', '结界', 'armour.ward'],
  ['block', '格挡', 'armour.block'],
  ['level', '物品等级', 'misc.itemLevel'],
  ['quality', '品质', 'misc.quality'],
  ['links', '连接数', 'socket.links'],
  ['gemLevel', '宝石等级', 'misc.gemLevel'],
  ['mapTier', '地图阶级', 'map.tier'],
  ['atlasDrops', '异界掉落', 'map.bonus'],
  ['itemQuantity', '物品数量', 'map.iiq'],
  ['itemRarity', '物品稀有度', 'map.iir'],
  ['monsterPackSize', '怪群', 'map.packSize'],
  ['areaLevel', '区域等级', 'map.areaLevel'],
  ['deadmanSulphur', '亡者硫磺', 'map.sulphur'],
  ['memoryLevel', '回忆束丝', 'misc.memoryLevel']
])
export const PROPERTY_IDS = new Set([...PROPERTY_DEFINITIONS.map(([, , id]) => id), 'map.shape'])

export const OPTION_VALUES = Object.freeze({
  status: new Set(['available', 'instant', 'any']),
  listed: new Set(['any', '1day', '3days', '1week', '2weeks', '1month', '2months']),
  currency: new Set(['any', 'chaos', 'divine', 'chaos_divine']),
  initialSelection: new Set(['auto', 'all', 'none'])
})

const catalogStatRefIndexes = new WeakMap()

export const safeText = (value, max = 180) => String(value || '').trim().slice(0, max)
export const safeQueryIdentityText = (value, max = 180) => {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/[\r\n\0]/g, '').slice(0, max)
  return cleaned.trim() ? cleaned : ''
}
export const tradeStatText = (value) => stripFixedValueAnnotation(value).trim()
export const normalizeValueMultiplier = (value) => value === -1 ? -1 : 1

export const safeNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(-1_000_000_000, Math.min(1_000_000_000, number)) : undefined
}

export const safeDisplayBoundary = (value, valueMultiplier = 1) => {
  if (value == null || value === '' || typeof value === 'boolean') return undefined
  const number = safeNumber(value)
  if (number === undefined) return undefined
  return normalizeValueMultiplier(valueMultiplier) === -1 ? Math.abs(number) : number
}

export function discriminatorForCategory(officialCategory) {
  const category = officialCategory?.category
  return IDENTITY_DISCRIMINATORS.has(category) ? category : undefined
}

export function defaultDiscriminatorForIdentity(officialCategory, type) {
  const category = officialCategory?.category
  if (category === 'map') {
    const normalizedType = safeText(type)
    return !normalizedType || normalizedType === 'Map' || normalizedType === '地图' ? 'map' : undefined
  }
  return discriminatorForCategory(officialCategory)
}

export function multiplierForMergedValues(values, fallback = 1) {
  const finite = (values || []).filter(Number.isFinite)
  if (!finite.length) return normalizeValueMultiplier(fallback)
  const value = Math.min(...finite)
  if (value < 0) return -1
  if (value > 0) return 1
  return normalizeValueMultiplier(fallback)
}

export function statQueryMetadata(match, values = match.values) {
  const valueMultiplier = multiplierForMergedValues(values, match.valueMultiplier)
  const direction = valueMultiplier * normalizeValueMultiplier(match.valueMultiplier)
  return {
    valueMultiplier,
    ...(match.equivalenceGroup ? { equivalenceGroup: match.equivalenceGroup } : {}),
    ...(match.queryVariants?.length > 1 ? { queryVariants: match.queryVariants.map(variant => ({
      ...variant, valueMultiplier: normalizeValueMultiplier(variant.valueMultiplier) * direction
    })) } : {})
  }
}

const NEGATIVE_PENALTY_OVERRIDE_RE = /(?:increased\s+(?:mana|life|energy shield)?\s*cost|more\s+(?:mana|life|energy shield)?\s*cost|reduced\s+(?:mana|life|rage|energy shield)?\s*cost\s+efficiency|increased\s+(?:physical|elemental|fire|cold|lightning|chaos|attack|spell|extra)?\s*damage\s+taken|increased\s+(?:attribute|strength|dexterity|intelligence)\s+requirements?|increased\s+(?:hiring|travel)\s+(?:fee|cost)|increased\s+charges?\s+per\s+use|enemies?[^,.\n]*damage\s+taken|damage\s+taken\s+to\s+enemies|monsters?[^,.\n]*damage\s+taken|魔力消耗提高|生命消耗提高|增加\s*#?%?\s*技能魔力消耗|减少\s*#?%?\s*(?:法术的)?(?:魔力|生命|能量护盾)?消耗效[用能率]|(?:受到|承受)的?[^，,。\n]{0,16}伤害提高|(?<!来自(?:中毒|致盲|被诅咒|流血|点燃|冰缓|感电)?)(?:敌人|怪物|守卫|巡逻队|巡守群|奖励[室房]怪物)[^。\n]{0,32}(?:受到|承受|减少\s*#?%?\s*承受|减少承受)[^。\n]{0,20}伤害|它们[^。\n]{0,16}受到[^。\n]{0,16}伤害|(?:减少|降低)[^，,。\n]{0,12}(?:敌人|怪物|守卫|巡逻队|巡守群)[^，,。\n]{0,12}(?:受到|承受)[^，,。\n]{0,12}伤害|属性需求提高|能力值需求提高|(?:招募|雇佣|雇用|旅行)费用提高|每次使用消耗的充能次数提高)/i

const NEGATIVE_BENEFICIAL_STAT_PATTERNS = [
  /(?:to\s+total\s+(?:mana|life|energy shield)?\s*cost|总(?:魔力|生命|能量护盾)?消耗|技能的?(?:魔力|生命)消耗(?:降低|减少)|(?:reduced|less)\s+(?:mana|life|energy shield)?\s*cost(?!\s*efficiency))/i,
  /(?:reduced\s+(?:flask\s+)?charges?\s+(?:used|per\s+use)|每次使用减少\s*#?%?\s*充能|每次使用消耗的充能次数(?:降低|减少)|药剂充能(?:使用|消耗)(?:降低|减少)|减少\s*#?%?\s*药剂充能(?:使用|消耗))/i,
  /(?:^(?:[+\-#\d().—–\s]+)?(?:physical|elemental|fire|cold|lightning|chaos|attack|spell)?\s*damage\s+taken\s+from|(?:reduced|less)\s+(?:physical|elemental|fire|cold|lightning|chaos|attack|spell|extra)?\s*damage\s+taken(?!\s+to\s+enemies)|^(?:攻击|法术|被)?击中时?承受[^，,。\n]{0,16}伤害|减少\s*#?%?\s*承受[^，,。\n]{0,16}伤害|(?:受到|承受)的?[^，,。造成\n]{0,16}(?:伤害|暴击伤害)(?:降低|减少))/i,
  /(?:enemies?.*(?:to\s+(?:fire|cold|lightning|chaos|elemental|all)\s+resistances?|all\s+resistances)|敌人的?(?:火焰|冰霜|闪电|混沌|元素|所有)?抗性|敌人.*所有抗性)/i,
  /(?:reduced\s+(?:attribute|strength|dexterity|intelligence)\s+requirements?|减少\s*#?%?\s*(?:能力值|属性|力量|敏捷|智慧)需求|(?:能力值|属性|力量|敏捷|智慧)需求(?:降低|减少))/i,
  /(?:reduced\s+(?:hiring|travel|building)\s+(?:fee|cost)|(?:招募|雇佣|雇用|旅行|旅)费用?(?:减少|降低)|减少\s*#?%?\s*(?:盗贼的?雇用费|旅费|招募费用))/i
]

const FLAT_DAMAGE_KEYWORD_RE = /(?:damage|伤害|傷害)/i
const FLAT_DAMAGE_TEMPLATE_RANGE_RE = /#\s*(?:to|[-–—~至到])\s*#/i
const FLAT_DAMAGE_TEXT_RANGE_RE = /(?:^|[^\d.])\d+(?:\.\d+)?\s*(?:to|[-–—~至到])\s*\d+(?:\.\d+)?(?=$|[^\d.])/i
const NON_RANGE_DURATION_RE = /(?:for\s+(?:#|\d+(?:\.\d+)?)\s*seconds?|(?:#|\d+(?:\.\d+)?)\s*秒内?)/i
const ALT_ROLL_BRACKET_RE = /\(\s*-?\d+(?:\.\d+)?\s*[-–—~]\s*-?\d+(?:\.\d+)?\s*\)/g

function collectStatContextTexts(statContext) {
  if (!statContext) return { primary: [], all: [], matcher: '' }
  if (typeof statContext === 'string') {
    const trimmed = statContext.trim()
    return { primary: trimmed ? [trimmed] : [], all: trimmed ? [trimmed] : [], matcher: '' }
  }
  const matcher = String(statContext.matcher || '').trim()
  const primary = [matcher, statContext.text]
    .map((entry) => String(entry || '').trim())
    .filter(Boolean)
  const fallback = [
    ...(Array.isArray(statContext.refs) ? statContext.refs : []),
    statContext.label
  ]
    .map((entry) => String(entry || '').trim())
    .filter(Boolean)
  return { primary, all: [...primary, ...fallback], matcher }
}

export function isNegativeBeneficialStat(statContext) {
  const { primary, all } = collectStatContextTexts(statContext)
  if (!all.length) return false
  if (primary.some((text) => NEGATIVE_PENALTY_OVERRIDE_RE.test(text))) return false
  const candidates = primary.length ? primary : all
  return candidates.some((text) => NEGATIVE_BENEFICIAL_STAT_PATTERNS.some((pattern) => pattern.test(text)))
}

export function isTwoValueFlatDamageStat(values, statContext) {
  const finite = (values || []).filter(Number.isFinite)
  if (finite.length !== 2 || finite[0] < 0 || finite[1] < 0) return false
  const { all, matcher } = collectStatContextTexts(statContext)
  if (!all.length) return false
  if (matcher) {
    const templateTexts = [
      matcher,
      ...(Array.isArray(statContext?.refs) ? statContext.refs : [])
    ].map((entry) => String(entry || '').trim()).filter(Boolean)
    return templateTexts.some((text) => FLAT_DAMAGE_KEYWORD_RE.test(text)) &&
      templateTexts.some((text) => FLAT_DAMAGE_TEMPLATE_RANGE_RE.test(text))
  }
  if (!all.some((text) => FLAT_DAMAGE_KEYWORD_RE.test(text))) return false
  if (all.some((text) => FLAT_DAMAGE_TEMPLATE_RANGE_RE.test(text))) return true
  return all.some((text) => {
    const cleaned = stripDetailedNumericAnnotation(tradeStatText(text)).replace(ALT_ROLL_BRACKET_RE, '')
    return FLAT_DAMAGE_TEXT_RANGE_RE.test(cleaned) && !NON_RANGE_DURATION_RE.test(cleaned)
  })
}

export function originalValueBounds(values, statContext = null) {
  const finite = (values || []).filter(Number.isFinite)
  if (!finite.length) return { min: undefined, max: undefined }
  if (isTwoValueFlatDamageStat(finite, statContext)) {
    const mean = Number(((Math.abs(finite[0]) + Math.abs(finite[1])) / 2).toFixed(4))
    return { min: mean, max: undefined }
  }
  const boundary = Math.min(...finite.map(Math.abs))
  if (multiplierForMergedValues(finite) === -1) {
    return isNegativeBeneficialStat(statContext)
      ? { min: boundary, max: undefined }
      : { min: undefined, max: boundary }
  }
  return { min: boundary, max: undefined }
}

export function tradeStatType(type) {
  if (type === 'prefix' || type === 'suffix' || type === 'unique') return 'explicit'
  if (type === 'base') return 'implicit'
  return type
}

export function catalogHasStat(catalog, id, type) {
  if (!catalog) return true
  return (catalog.stats || []).some((entry) => {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) return false
    const value = entry.ids?.[type]
    return (Array.isArray(value) ? value : [value]).includes(id) && isCatalogStatQueryable(catalog, id)
  })
}

export function catalogRefsForStat(catalog, id, type) {
  if (!catalog) return null
  let index = catalogStatRefIndexes.get(catalog)
  if (!index) {
    index = new Map()
    for (const entry of catalog.stats || []) {
      for (const [entryType, value] of Object.entries(entry.ids || {})) {
        for (const entryId of Array.isArray(value) ? value : [value]) {
          index.set(`${entryType}\u0000${entryId}`, [...(entry.refs || [])])
        }
      }
    }
    catalogStatRefIndexes.set(catalog, index)
  }
  return [...(index.get(`${type}\u0000${id}`) || [])]
}

export function trustedQueryMetadata(catalog, stat) {
  if (!catalog || !stat?.text || !isCatalogStatQueryable(catalog, stat.id)) return {}
  const resolution = resolveCatalogStat(catalog, tradeStatText(stat.text), stat.type)
  const match = resolution.match
  if (!match?.equivalenceGroup || match.queryVariants?.length < 2 ||
      !match.queryVariants.some((variant) => variant.id === stat.id && variant.type === stat.type)) return {}
  return {
    id: match.id,
    type: match.type,
    ...statQueryMetadata(match, stat.values)
  }
}

export function createClassicInfluenceStats(influences, catalog) {
  const values = new Set(Array.isArray(influences) ? influences : [])
  return PRICE_CHECK_CLASSIC_INFLUENCES
    .filter(({ key, statId }) => values.has(key) && catalogHasStat(catalog, statId, 'pseudo'))
    .map(({ key, label, statId }) => {
      const refs = catalogRefsForStat(catalog, statId, 'pseudo') || []
      return {
        key: `influence:${key}`,
        id: statId,
        label,
        text: label,
        type: 'pseudo',
        refs,
        ref: refs.length === 1 ? refs[0] : null,
        tier: null,
        tags: [],
        enabled: true,
        values: [],
        valueMultiplier: 1,
        sources: []
      }
    })
}
