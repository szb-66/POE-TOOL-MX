import { seasonAsset } from '../season.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const CN_DATASET_PATH = path.join(seasonAsset('cn', 'crafting', path.resolve(dirname, '../../assets/crafting-data')), 'dataset.json')
const EN_DATASET_PATH = path.join(seasonAsset('international', 'crafting', path.resolve(dirname, '../../assets/crafting-data-international')), 'dataset.json')
const CN_PRICE_CATALOG_PATH = seasonAsset('cn', 'trade', path.resolve(dirname, '../priceCheck/catalog.json'))

export const INFLUENCE_LABELS = Object.freeze({
  shaper: { en: 'Shaper', cn: '塑界者' },
  elder: { en: 'Elder', cn: '裂界者' },
  crusader: { en: 'Crusader', cn: '圣战者' },
  redeemer: { en: 'Redeemer', cn: '救赎者' },
  hunter: { en: 'Hunter', cn: '狩猎者' },
  warlord: { en: 'Warlord', cn: '督军' }
})

export const EXTRA_BASE_TRANSLATIONS = Object.freeze({
  // 鱼竿与酊剂
  'Fishing Rod': { cn: '鱼竿', category: 'other', itemClass: 'FishingRod' },
  'Prismatic Tincture': { cn: '虹彩酊剂', category: 'other', itemClass: 'Tincture' },
  'Sporebloom Tincture': { cn: '孢花酊剂', category: 'other', itemClass: 'Tincture' },
  'Rosethorn Tincture': { cn: '玫棘酊剂', category: 'other', itemClass: 'Tincture' },
  'Ironwood Tincture': { cn: '铁木酊剂', category: 'other', itemClass: 'Tincture' },
  'Ashbark Tincture': { cn: '烬皮酊剂', category: 'other', itemClass: 'Tincture' },
  'Borealwood Tincture': { cn: '冽木酊剂', category: 'other', itemClass: 'Tincture' },
  'Fulgurite Tincture': { cn: '雷岩酊剂', category: 'other', itemClass: 'Tincture' },
  'Poisonberry Tincture': { cn: '毒莓酊剂', category: 'other', itemClass: 'Tincture' },
  'Blood Sap Tincture': { cn: '血脂酊剂', category: 'other', itemClass: 'Tincture' },
  'Oakbranch Tincture': { cn: '橡枝酊剂', category: 'other', itemClass: 'Tincture' },
  // 生命药剂
  'Small Life Flask': { cn: '小型生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Medium Life Flask': { cn: '中型生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Large Life Flask': { cn: '大型生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Greater Life Flask': { cn: '良质生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Grand Life Flask': { cn: '优质生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Giant Life Flask': { cn: '巨型生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Colossal Life Flask': { cn: '高阶生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Sacred Life Flask': { cn: '圣化生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Hallowed Life Flask': { cn: '祝福生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Sanctified Life Flask': { cn: '圣语生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Divine Life Flask': { cn: '不朽生命药剂', category: 'other', itemClass: 'LifeFlask' },
  'Eternal Life Flask': { cn: '永恒生命药剂', category: 'other', itemClass: 'LifeFlask' },
  // 魔力药剂
  'Small Mana Flask': { cn: '小型魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Medium Mana Flask': { cn: '中型魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Large Mana Flask': { cn: '大型魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Greater Mana Flask': { cn: '良质魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Grand Mana Flask': { cn: '优质魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Giant Mana Flask': { cn: '巨型魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Colossal Mana Flask': { cn: '高阶魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Sacred Mana Flask': { cn: '圣化魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Hallowed Mana Flask': { cn: '祝福魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Sanctified Mana Flask': { cn: '圣语魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Divine Mana Flask': { cn: '不朽魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  'Eternal Mana Flask': { cn: '永恒魔力药剂', category: 'other', itemClass: 'ManaFlask' },
  // 复合药剂
  'Small Hybrid Flask': { cn: '小型复合药剂', category: 'other', itemClass: 'HybridFlask' },
  'Medium Hybrid Flask': { cn: '中型复合药剂', category: 'other', itemClass: 'HybridFlask' },
  'Large Hybrid Flask': { cn: '大型复合药剂', category: 'other', itemClass: 'HybridFlask' },
  'Colossal Hybrid Flask': { cn: '高阶复合药剂', category: 'other', itemClass: 'HybridFlask' },
  'Sacred Hybrid Flask': { cn: '圣语复合药剂', category: 'other', itemClass: 'HybridFlask' },
  'Hallowed Hybrid Flask': { cn: '祝福复合药剂', category: 'other', itemClass: 'HybridFlask' },
  // 功能药剂
  'Diamond Flask': { cn: '宝钻药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Ruby Flask': { cn: '红玉药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Sapphire Flask': { cn: '蓝玉药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Topaz Flask': { cn: '黄玉药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Granite Flask': { cn: '坚岩药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Quicksilver Flask': { cn: '水银药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Amethyst Flask': { cn: '紫晶药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Quartz Flask': { cn: '石英药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Jade Flask': { cn: '翠玉药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Basalt Flask': { cn: '石化药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Aquamarine Flask': { cn: '海蓝药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Stibnite Flask': { cn: '迷雾药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Sulphur Flask': { cn: '硫磺药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Silver Flask': { cn: '真银药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Bismuth Flask': { cn: '灰岩药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Gold Flask': { cn: '黄金药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Corundum Flask': { cn: '刚玉药剂', category: 'other', itemClass: 'UtilityFlask' },
  'Iron Flask': { cn: '坚铁药剂', category: 'other', itemClass: 'UtilityFlask' }
})

export const CATEGORY_LABELS = Object.freeze({
  armour: '护甲',
  weapon: '武器',
  accessory: '首饰',
  cluster: '星团珠宝',
  other: '其他特殊底材'
})

const ARMOUR_CLASSES = new Set(['BodyArmour', 'Helmet', 'Gloves', 'Boots', 'Shield'])
const WEAPON_CLASSES = new Set([
  'Claw', 'Dagger', 'RuneDagger', 'Wand', 'OneHandSword', 'ThrustingOneHandSword',
  'OneHandAxe', 'OneHandMace', 'Sceptre', 'Bow', 'Staff', 'Warstaff',
  'TwoHandSword', 'TwoHandAxe', 'TwoHandMace', 'Quiver'
])
const ACCESSORY_CLASSES = new Set(['Amulet', 'Ring', 'Belt'])

export function classifyValuableBaseCategory({ kind = '', itemClass = '', itemType = '', baseTypeEn = '' } = {}) {
  const lowerBase = String(baseTypeEn || '').toLowerCase()
  const lowerType = String(itemType || '').toLowerCase()
  if (kind === 'clusterJewel' || lowerBase.includes('cluster jewel') || lowerType.includes('cluster')) {
    return 'cluster'
  }
  if (ARMOUR_CLASSES.has(itemClass)) return 'armour'
  if (WEAPON_CLASSES.has(itemClass)) return 'weapon'
  if (ACCESSORY_CLASSES.has(itemClass)) return 'accessory'

  if (/body armour|helmet|gloves|boots|shield/.test(lowerType)) return 'armour'
  if (/wand|bow|quiver|claw|dagger|sword|axe|mace|sceptre|staff/.test(lowerType)) return 'weapon'
  if (/ring|amulet|belt/.test(lowerType)) return 'accessory'
  return 'other'
}

let cachedMapper = null

function buildCraftingImageUrl(imageId, imagesMap) {
  const id = String(imageId || '').trim()
  if (!id || id === 'placeholder') return ''
  if (imagesMap && !imagesMap[id]) return ''
  return `crafting-image://snapshot/${encodeURIComponent(id)}`
}

function buildMapperFromAssets({
  cnDatasetPath = CN_DATASET_PATH,
  enDatasetPath = EN_DATASET_PATH,
  cnCatalogPath = CN_PRICE_CATALOG_PATH
} = {}) {
  const baseByEn = new Map()
  const baseByCn = new Map()
  const baseById = new Map()
  const enchantByOption = new Map()
  const enchantByEnText = new Map()
  const enchantOptionByEnText = new Map()

  try {
    const cnDs = JSON.parse(fs.readFileSync(cnDatasetPath, 'utf8'))
    const enDs = JSON.parse(fs.readFileSync(enDatasetPath, 'utf8'))
    const cnImages = cnDs?.images && typeof cnDs.images === 'object' ? cnDs.images : null
    const cnById = new Map()
    const cnImageByName = new Map()
    for (const base of cnDs.bases || []) {
      cnById.set(base.id, base)
      const iconUrl = buildCraftingImageUrl(base.imageId, cnImages)
      const cnKey = String(base.name || '').trim().toLowerCase()
      if (cnKey && iconUrl && !cnImageByName.has(cnKey)) {
        cnImageByName.set(cnKey, { imageId: base.imageId, icon: iconUrl })
      }
    }

    for (const enBase of enDs.bases || []) {
      const cnBase = cnById.get(enBase.id)
      const extra = EXTRA_BASE_TRANSLATIONS[enBase.name]
      const cnName = cnBase?.name || extra?.cn || enBase.name
      const directIcon = buildCraftingImageUrl(cnBase?.imageId, cnImages)
      const namedImage = !directIcon ? cnImageByName.get(String(cnName || '').trim().toLowerCase()) : null
      const imageId = directIcon ? cnBase.imageId : (namedImage?.imageId || '')
      const icon = directIcon || namedImage?.icon || ''
      const entry = {
        baseId: enBase.id,
        en: enBase.name,
        cn: cnName,
        itemClass: enBase.itemClass || cnBase?.itemClass || extra?.itemClass || '',
        imageId,
        icon,
        category: classifyValuableBaseCategory({
          itemClass: enBase.itemClass || cnBase?.itemClass || extra?.itemClass || '',
          baseTypeEn: enBase.name
        })
      }
      baseById.set(entry.baseId, entry)
      baseByEn.set(entry.en.toLowerCase(), entry)
      const cnKey = entry.cn.toLowerCase()
      if (!baseByCn.has(cnKey) || (!baseByCn.get(cnKey)?.icon && entry.icon)) {
        baseByCn.set(cnKey, entry)
      }
    }

    for (const cnBase of cnDs.bases || []) {
      if (baseById.has(cnBase.id)) continue
      const icon = buildCraftingImageUrl(cnBase.imageId, cnImages)
      const entry = {
        baseId: cnBase.id,
        en: cnBase.name,
        cn: cnBase.name,
        itemClass: cnBase.itemClass || '',
        imageId: icon ? cnBase.imageId : '',
        icon,
        category: classifyValuableBaseCategory({
          itemClass: cnBase.itemClass || '',
          baseTypeEn: cnBase.name
        })
      }
      baseById.set(entry.baseId, entry)
      const cnKey = entry.cn.toLowerCase()
      if (!baseByCn.has(cnKey) || (!baseByCn.get(cnKey)?.icon && entry.icon)) {
        baseByCn.set(cnKey, entry)
      }
    }
  } catch {
    // 离线资产不可读时回退内置映射表
  }

  for (const [enName, extra] of Object.entries(EXTRA_BASE_TRANSLATIONS)) {
    const key = enName.toLowerCase()
    if (!baseByEn.has(key)) {
      const entry = {
        baseId: '',
        en: enName,
        cn: extra.cn,
        itemClass: extra.itemClass || '',
        category: extra.category || 'other'
      }
      baseByEn.set(key, entry)
      baseByCn.set(entry.cn.toLowerCase(), entry)
    }
  }

  try {
    const cnCatalog = JSON.parse(fs.readFileSync(cnCatalogPath, 'utf8'))
    for (const stat of cnCatalog.stats || []) {
      const enchantId = stat?.ids?.enchant
      if (!enchantId || !enchantId.startsWith('enchant.stat_3948993189|')) continue
      const option = enchantId.split('|')[1]
      const cnClean = String(stat.label || '')
        .replace(/^增加的小天赋获得：/, '')
        .trim()
      if (!cnClean) continue
      if (option) enchantByOption.set(String(option), cnClean)
      for (const ref of [...(stat.refs || []), ...(stat.matchers || [])]) {
        const enClean = String(ref || '')
          .replace(/^Added Small Passive Skills grant:\s*/i, '')
          .trim()
          .toLowerCase()
        if (enClean && !enchantByEnText.has(enClean)) {
          enchantByEnText.set(enClean, cnClean)
        }
        if (enClean && option && !enchantOptionByEnText.has(enClean)) {
          enchantOptionByEnText.set(enClean, String(option))
        }
      }
    }
  } catch {
    // 忽略目录不可读
  }

  return {
    baseByEn,
    baseByCn,
    baseById,
    enchantByOption,
    enchantByEnText,
    enchantOptionByEnText
  }
}

export function getValuableBaseMapper(options = null) {
  if (options) return buildMapperFromAssets(options)
  if (!cachedMapper) cachedMapper = buildMapperFromAssets()
  return cachedMapper
}

export function resolveBaseIconFromMapper(mapper, { baseId = '', baseNameCn = '', baseNameEn = '' } = {}) {
  if (!mapper) return ''
  const idKey = String(baseId || '').trim()
  if (idKey) {
    const byId = mapper.baseById?.get(idKey)
    if (byId?.icon) return byId.icon
  }
  const enKey = String(baseNameEn || '').trim().toLowerCase()
  if (enKey) {
    const byEn = mapper.baseByEn?.get(enKey)
    if (byEn?.icon) return byEn.icon
  }
  const cnKey = String(baseNameCn || '').trim().toLowerCase()
  if (cnKey) {
    const byCn = mapper.baseByCn?.get(cnKey)
    if (byCn?.icon) return byCn.icon
  }
  return ''
}

export function translateInfluenceList(influences = []) {
  return (Array.isArray(influences) ? influences : []).map((key) => {
    const normalized = String(key || '').trim().toLowerCase()
    const info = INFLUENCE_LABELS[normalized]
    return {
      id: normalized,
      cn: info?.cn || normalized,
      en: info?.en || normalized
    }
  })
}

export function mapValuableBaseEntry(rawItem, { mapper = getValuableBaseMapper(), chaosPerDivine = 0 } = {}) {
  const baseLookup = mapper.baseByEn.get(String(rawItem.baseTypeEn || '').trim().toLowerCase()) || null
  const baseTypeCn = baseLookup?.cn || rawItem.baseTypeEn
  const category = classifyValuableBaseCategory({
    kind: rawItem.kind,
    itemClass: baseLookup?.itemClass || '',
    itemType: rawItem.itemType,
    baseTypeEn: rawItem.baseTypeEn
  })
  const influenceBadges = translateInfluenceList(rawItem.influences)
  let enchantTextCn = ''
  if (rawItem.kind === 'clusterJewel') {
    const byOpt = rawItem.enchantOptionId != null
      ? mapper.enchantByOption.get(String(rawItem.enchantOptionId))
      : null
    const byEn = mapper.enchantByEnText.get(String(rawItem.enchantTextEn || '').trim().toLowerCase())
    enchantTextCn = byOpt || byEn || rawItem.enchantTextEn
  }

  const displayNameCn = rawItem.kind === 'clusterJewel'
    ? `${baseTypeCn}${rawItem.passiveCount ? ` (${rawItem.passiveCount}天赋)` : ''} · ${enchantTextCn}`
    : baseTypeCn

  const displayNameEn = rawItem.kind === 'clusterJewel'
    ? `${rawItem.baseTypeEn}${rawItem.passiveCount ? ` (${rawItem.passiveCount} passives)` : ''} · ${rawItem.enchantTextEn}`
    : rawItem.baseTypeEn

  const computedDivine = rawItem.divineValue
    ?? (chaosPerDivine > 0 ? Number((rawItem.chaosValue / chaosPerDivine).toFixed(2)) : null)

  return {
    ...rawItem,
    baseId: baseLookup?.baseId || '',
    baseTypeCn,
    itemClass: baseLookup?.itemClass || '',
    category,
    categoryLabel: CATEGORY_LABELS[category] || CATEGORY_LABELS.other,
    displayNameCn,
    displayNameEn,
    enchantTextCn,
    influenceBadges,
    divineValue: computedDivine,
    searchText: [
      displayNameCn,
      displayNameEn,
      baseTypeCn,
      rawItem.baseTypeEn,
      enchantTextCn,
      rawItem.enchantTextEn,
      ...influenceBadges.flatMap((inf) => [inf.cn, inf.en])
    ].filter(Boolean).join(' ').toLowerCase()
  }
}

export function filterAndSortValuableBases(items = [], filters = {}) {
  const minItemLevel = Number(filters.minItemLevel) || 0
  const category = String(filters.category || 'all')
  const influenceMode = String(filters.influenceMode || 'all')
  const minChaos = Number(filters.minChaos) || 0
  const hideLowConfidence = filters.hideLowConfidence !== false
  const query = String(filters.query || '').trim().toLowerCase()
  const sortBy = String(filters.sortBy || 'chaosDesc')

  const filtered = (Array.isArray(items) ? items : []).filter((item) => {
    if (hideLowConfidence && item.lowConfidence) return false
    if (minItemLevel > 0 && (Number(item.itemLevel) || 0) < minItemLevel) return false
    if (category && category !== 'all' && item.category !== category) return false
    if (minChaos > 0 && (Number(item.chaosValue) || 0) < minChaos) return false

    const influences = Array.isArray(item.influences) ? item.influences : []
    if (influenceMode === 'none') {
      if (influences.length > 0) return false
    } else if (influenceMode === 'any') {
      if (influences.length === 0) return false
    } else if (influenceMode && influenceMode !== 'all') {
      if (!influences.includes(influenceMode)) return false
    }

    if (query) {
      const hay = item.searchText || `${item.displayNameCn || ''} ${item.displayNameEn || ''}`.toLowerCase()
      const tokens = query.split(/\s+/).filter(Boolean)
      if (!tokens.every((token) => hay.includes(token))) return false
    }
    return true
  })

  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'chaosAsc') return (a.chaosValue || 0) - (b.chaosValue || 0)
    if (sortBy === 'ilvlDesc') return (b.itemLevel || 0) - (a.itemLevel || 0) || (b.chaosValue || 0) - (a.chaosValue || 0)
    if (sortBy === 'changeDesc') return (b.change7d ?? -999999) - (a.change7d ?? -999999) || (b.chaosValue || 0) - (a.chaosValue || 0)
    if (sortBy === 'listingDesc') return (b.listingCount || 0) - (a.listingCount || 0) || (b.chaosValue || 0) - (a.chaosValue || 0)
    return (b.chaosValue || 0) - (a.chaosValue || 0) || (b.listingCount || 0) - (a.listingCount || 0)
  })

  return sorted
}
