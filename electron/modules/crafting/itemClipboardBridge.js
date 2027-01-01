import { parseItemInfo } from '../item/parser.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { isItemNoteLine, isUnidentifiedStateLine } from '../../../shared/itemTextLanguage.js'
import { stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import { BENCH_META_CRAFTS, rebuildMetaState, renderRolledText } from './actionProviders.js'
import { CATALYST_LABELS, catalysedValue, inferCatalystDisplayTags } from './catalystRules.js'
import {
  compactEffectKey,
  getCrossServerBaseAliasEntries,
  lookupAllCrossServerBaseSourceIds,
  lookupCrossServerBaseSourceIds,
  translateAffixPattern
} from './crossServerMap.js'
import { ELDRITCH_SOURCE_LABELS, ELDRITCH_TIER_LABELS } from './eldritchRules.js'
import {
  inferBaseDefencePercentile,
  isBaseDefenceEntry,
  renderRangeText,
  rollBaseEntries,
  rollBaseEntriesWithDefencePercentile,
  singletonLinks
} from './equipmentPropertyRules.js'
import { computeItemDisplayStats } from './localStatCalculator.js'
import { createSeededRng, normalizeVariant } from './manual/sessionState.js'
import { createCraftingValidationError } from './manual/itemEditor.js'
import { normalizeCraftState } from './model.js'
import { modifierMatchesBase, craftedOptionMatchesBase } from './variantRules.js'

const CLASSIC_INFLUENCES = new Set(['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'])

const CATEGORY_TO_ITEM_CLASSES = Object.freeze({
  胸甲: ['BodyArmour'],
  头部: ['Helmet'],
  头盔: ['Helmet'],
  手套: ['Gloves'],
  鞋子: ['Boots'],
  鞋: ['Boots'],
  盾牌: ['Shield'],
  盾: ['Shield'],
  戒指: ['Ring'],
  护身符: ['Amulet'],
  护符: ['Amulet'],
  项链: ['Amulet'],
  腰带: ['Belt'],
  箭袋: ['Quiver'],
  爪: ['Claw'],
  匕首: ['Dagger', 'RuneDagger'],
  符文匕首: ['RuneDagger', 'Dagger'],
  符纹匕首: ['RuneDagger', 'Dagger'],
  法杖: ['Wand'],
  单手剑: ['OneHandSword', 'ThrustingOneHandSword'],
  细剑: ['ThrustingOneHandSword', 'OneHandSword'],
  单手细剑: ['ThrustingOneHandSword', 'OneHandSword'],
  单手斧: ['OneHandAxe'],
  单手锤: ['OneHandMace'],
  权杖: ['Sceptre'],
  短杖: ['Sceptre'],
  弓: ['Bow'],
  长杖: ['Staff', 'Warstaff'],
  战杖: ['Warstaff', 'Staff'],
  征战长杖: ['Warstaff', 'Staff'],
  双手剑: ['TwoHandSword'],
  双手斧: ['TwoHandAxe'],
  双手锤: ['TwoHandMace'],
  珠宝: ['Jewel'],
  深渊珠宝: ['AbyssJewel'],
  星团珠宝: ['Jewel']
})

const NON_CRAFTABLE_CATEGORIES = new Set([
  '异界地图', '地图', '地图碎片', '契约', '契约书', '蓝图',
  '赏金猎人装备', '赏金猎人工具', '赏金猎人披风', '赏金猎人胸针',
  '劫盗装备', '劫盗工具', '劫盗披风', '劫盗胸针', '饰品',
  '探险日志', '远征日志', '先祖秘藏日志', '裂隙之石', '裂隙石', '裂痕石',
  '酊剂', '萃取物', '海图', '圣物', '大型圣物', '遗物', '禁域研究',
  '灵柩', '雕像', '神像', '回忆', '孕育赠礼', '雾隐物品', '笼罩物品',
  '移植物', '孕育石', '共振器', '内脏', '脏器', '钓竿', '鱼竿', '钓鱼竿',
  '通货', '可堆叠通货', '技能宝石', '辅助宝石', '命运卡', '任务物品',
  '传奇碎片', '赛季石', '其它地图物品', '其他地图物品', '杂项地图物品',
  '一般地图物品', '穿越物品'
])

function resolveAllowedItemClasses(category) {
  const raw = String(category || '').trim()
  if (!raw) return null
  if (CATEGORY_TO_ITEM_CLASSES[raw]) return CATEGORY_TO_ITEM_CLASSES[raw]
  if (CJK_RE.test(raw)) {
    const simplified = toSimplifiedChinese(raw, { from: 'tw', to: 'cn' }).trim()
    if (CATEGORY_TO_ITEM_CLASSES[simplified]) return CATEGORY_TO_ITEM_CLASSES[simplified]
  }
  return null
}

function assertCraftableCategory(parsed) {
  const raw = String(parsed?.category || '').trim()
  if (!raw || raw.toLowerCase() === 'unknown') return
  const simplified = CJK_RE.test(raw) ? toSimplifiedChinese(raw, { from: 'tw', to: 'cn' }).trim() : raw
  if (/(?:药剂|Flasks?)$/i.test(simplified)) {
    throw createCraftingValidationError('暂不支持在装备做装模拟器中导入药剂底材（仅支持装备、珠宝与星团珠宝）')
  }
  if (NON_CRAFTABLE_CATEGORIES.has(simplified)) {
    throw createCraftingValidationError(`暂不支持在装备做装模拟器中导入「${raw}」类别物品（仅支持装备、珠宝与星团珠宝）`)
  }
}

const ITEM_CLASS_EXPORT_NAMES = Object.freeze({
  BodyArmour: 'Body Armours',
  Helmet: 'Helmets',
  Gloves: 'Gloves',
  Boots: 'Boots',
  Shield: 'Shields',
  Ring: 'Rings',
  Amulet: 'Amulets',
  Belt: 'Belts',
  Quiver: 'Quivers',
  Claw: 'Claws',
  Dagger: 'Daggers',
  RuneDagger: 'Rune Daggers',
  Wand: 'Wands',
  OneHandSword: 'One Hand Swords',
  ThrustingOneHandSword: 'Thrusting One Hand Swords',
  OneHandAxe: 'One Hand Axes',
  OneHandMace: 'One Hand Maces',
  Sceptre: 'Sceptres',
  Bow: 'Bows',
  Staff: 'Staves',
  Warstaff: 'Warstaves',
  TwoHandSword: 'Two Hand Swords',
  TwoHandAxe: 'Two Hand Axes',
  TwoHandMace: 'Two Hand Maces',
  Jewel: 'Jewels',
  AbyssJewel: 'Abyss Jewels'
})

const INFLUENCE_EXPORT_LINES = Object.freeze({
  shaper: 'Shaper Item',
  elder: 'Elder Item',
  crusader: 'Crusader Item',
  redeemer: 'Redeemer Item',
  hunter: 'Hunter Item',
  warlord: 'Warlord Item'
})

const CATALYST_EXPORT_QUALIFIERS = Object.freeze({
  attack: 'Attack Modifiers',
  speed: 'Speed Modifiers',
  'life-mana': 'Life and Mana Modifiers',
  caster: 'Caster Modifiers',
  attribute: 'Attribute Modifiers',
  'physical-chaos-damage': 'Physical and Chaos Damage Modifiers',
  resistance: 'Resistance Modifiers',
  defences: 'Defence Modifiers',
  'elemental-damage': 'Elemental Damage Modifiers',
  critical: 'Critical Modifiers',
  prefix: 'Prefix Modifiers',
  suffix: 'Suffix Modifiers'
})

const BENCH_META_PATTERNS = Object.freeze([
  {
    id: 'lock-prefixes',
    patterns: ['前缀不能改变', '前缀无法被变更', '前綴不能改變', '前綴無法被變更', 'prefixes cannot be changed', 'prefix modifiers cannot be changed']
  },
  {
    id: 'lock-1-prefix',
    number: 1,
    patterns: ['# 个前缀不能改变', '#个前缀不能改变', '# 個前綴不能改變', '#個前綴不能改變', '# prefix modifier cannot be changed', '# prefix modifiers cannot be changed']
  },
  {
    id: 'lock-2-prefixes',
    number: 2,
    patterns: ['# 个前缀不能改变', '#个前缀不能改变', '# 個前綴不能改變', '#個前綴不能改變', '# prefix modifier cannot be changed', '# prefix modifiers cannot be changed']
  },
  {
    id: 'lock-suffixes',
    patterns: ['后缀不能改变', '后缀无法被变更', '後綴不能改變', '後綴無法被變更', 'suffixes cannot be changed', 'suffix modifiers cannot be changed']
  },
  {
    id: 'lock-1-suffix',
    number: 1,
    patterns: ['# 个后缀不能改变', '#个后缀不能改变', '# 個後綴不能改變', '#個後綴不能改變', '# suffix modifier cannot be changed', '# suffix modifiers cannot be changed']
  },
  {
    id: 'lock-2-suffixes',
    number: 2,
    patterns: ['# 个后缀不能改变', '#个后缀不能改变', '# 個後綴不能改變', '#個後綴不能改變', '# suffix modifier cannot be changed', '# suffix modifiers cannot be changed']
  },
  { id: 'cannot-roll-attack', patterns: ['无法骰出攻击词缀', '無法骰出攻擊詞綴', 'cannot roll attack modifiers'] },
  { id: 'cannot-roll-caster', patterns: ['无法骰出法术词缀', '無法骰出法術詞綴', 'cannot roll caster modifiers'] },
  { id: 'multimod', patterns: ['可以拥有最多 # 个工艺词缀', '可以擁有最多 # 個工藝詞綴', 'can have up to # crafted modifiers'] }
])

const BENCH_META_EXPORT_EN = Object.freeze({
  'bench-meta:lock-prefixes': 'Prefixes cannot be changed',
  'bench-meta:lock-1-prefix': '1 Prefix Modifier cannot be changed',
  'bench-meta:lock-2-prefixes': '2 Prefix Modifiers cannot be changed',
  'bench-meta:lock-suffixes': 'Suffixes cannot be changed',
  'bench-meta:lock-1-suffix': '1 Suffix Modifier cannot be changed',
  'bench-meta:lock-2-suffixes': '2 Suffix Modifiers cannot be changed',
  'bench-meta:cannot-roll-attack': 'Cannot roll Attack Modifiers',
  'bench-meta:cannot-roll-caster': 'Cannot roll Caster Modifiers',
  'bench-meta:multimod': 'Can have up to 3 Crafted Modifiers'
})

const datasetCache = new WeakMap()

function normalizeTemplate(text, isDefinition = false) {
  let result = String(text || '')
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/\r\n/g, '\n')
  if (isDefinition) {
    result = result
      .replace(/\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)/g, '#')
      .replace(/[+-]?\d+(?:\.\d+)?\s*[—–]\s*[+-]?\d+(?:\.\d+)?/g, '#')
  } else {
    result = result
      .replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
      .replace(/[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '')
      .replace(/(\d)-(\d)/g, '$1 - $2')
  }
  return result
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\+#/g, '#')
    .replace(/#+/g, '#')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

function extractNumbers(text) {
  const cleaned = String(text || '')
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
    .replace(/[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '')
    .replace(/(\d)-(\d)/g, '$1 - $2')
  return [...cleaned.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]))
}

function normalizeBaseAliasKey(name) {
  return String(name || '')
    .trim()
    .normalize('NFKC')
    .replace(/[’']/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function sourceIdToEnglishName(sourceId) {
  const raw = String(sourceId || '').trim()
  if (!raw) return ''
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    decoded = raw
  }
  return decoded.replace(/_/g, ' ').trim()
}

function getBridgeIndex(dataset) {
  let index = datasetCache.get(dataset)
  if (index) return index

  const basesByLower = new Map()
  const basesByAlias = new Map()
  const basesBySourceId = new Map()
  const basesSortedByLength = []
  const magicBaseEntries = []
  const magicBaseSeen = new Set()
  const pushUnique = (map, key, base) => {
    if (!key) return
    let bucket = map.get(key)
    if (!bucket) { bucket = []; map.set(key, bucket) }
    if (!bucket.includes(base)) bucket.push(base)
  }
  const pushMagicEntry = (base, rawName) => {
    const trimmed = String(rawName || '').trim()
    if (!trimmed || trimmed.length < 2) return
    const lower = trimmed.toLowerCase()
    const isAscii = /^[a-z0-9\s'’-]+$/i.test(lower)
    const matchKey = isAscii ? normalizeBaseAliasKey(lower) : lower
    if (!matchKey || matchKey.length < 2) return
    const dedupeKey = `${base.id}\u0000${matchKey}`
    if (magicBaseSeen.has(dedupeKey)) return
    magicBaseSeen.add(dedupeKey)
    magicBaseEntries.push({
      base,
      name: trimmed,
      lower,
      matchKey,
      length: matchKey.length,
      isAscii
    })
  }

  for (const base of dataset?.bases ?? []) {
    if (base.sourceId) basesBySourceId.set(base.sourceId, base)
    const names = new Set([base.name, base.displayName].filter(Boolean))
    for (const name of names) {
      const key = name.trim().toLowerCase()
      pushUnique(basesByLower, key, base)
      pushUnique(basesByAlias, normalizeBaseAliasKey(name), base)
      basesSortedByLength.push({ base, name, lower: key, length: name.length })
      pushMagicEntry(base, name)
    }
    if (base.sourceId) {
      const enFromSource = sourceIdToEnglishName(base.sourceId)
      if (enFromSource) {
        pushUnique(basesByAlias, normalizeBaseAliasKey(enFromSource), base)
        pushMagicEntry(base, enFromSource)
      }
    }
  }
  for (const aliasEntry of getCrossServerBaseAliasEntries()) {
    for (const sid of aliasEntry.sourceIds) {
      const base = basesBySourceId.get(sid)
      if (base) pushMagicEntry(base, aliasEntry.name)
    }
  }
  basesSortedByLength.sort((a, b) => b.length - a.length)
  magicBaseEntries.sort((a, b) => b.length - a.length)

  const tierByTemplate = new Map()
  const tierByCompact = new Map()
  const craftedByTemplate = new Map()
  const craftedByCompact = new Map()
  const addEntry = (map, key, value) => {
    if (!key) return
    let bucket = map.get(key)
    if (!bucket) { bucket = []; map.set(key, bucket) }
    bucket.push(value)
  }
  const addDualEntry = (exactMap, compactMap, tpl, value) => {
    addEntry(exactMap, tpl, value)
    const comp = compactEffectKey(tpl)
    if (comp) addEntry(compactMap, comp, value)
  }

  for (const modifier of dataset?.modifiers ?? []) {
    for (const tier of modifier.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addDualEntry(tierByTemplate, tierByCompact, tpl, { modifier, tier, kind: 'tier' })
      // For multi-line mods, also index reversed line order for resilience
      if (tpl.includes('\n')) {
        const reversed = tpl.split('\n').reverse().join('\n')
        if (reversed !== tpl) addDualEntry(tierByTemplate, tierByCompact, reversed, { modifier, tier, kind: 'tier', reversed: true })
      }
    }
    for (const option of modifier.craftedOptions ?? []) {
      const tpl = normalizeTemplate(option.text, true)
      addDualEntry(craftedByTemplate, craftedByCompact, tpl, { modifier, option, kind: 'crafted' })
      if (tpl.includes('\n')) {
        const reversed = tpl.split('\n').reverse().join('\n')
        if (reversed !== tpl) addDualEntry(craftedByTemplate, craftedByCompact, reversed, { modifier, option, kind: 'crafted', reversed: true })
      }
    }
  }

  const eldritchByTemplate = new Map()
  const eldritchByCompact = new Map()
  for (const family of dataset?.eldritchImplicitFamilies ?? []) {
    for (const tier of family.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addDualEntry(eldritchByTemplate, eldritchByCompact, tpl, { family, tier })
    }
  }

  const vaalByTemplate = new Map()
  const vaalByCompact = new Map()
  for (const family of dataset?.corruptedImplicitFamilies ?? []) {
    for (const tier of family.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addDualEntry(vaalByTemplate, vaalByCompact, tpl, { family, tier })
    }
  }

  index = {
    basesByLower,
    basesByAlias,
    basesBySourceId,
    basesSortedByLength,
    magicBaseEntries,
    tierByTemplate,
    tierByCompact,
    craftedByTemplate,
    craftedByCompact,
    eldritchByTemplate,
    eldritchByCompact,
    vaalByTemplate,
    vaalByCompact
  }
  datasetCache.set(dataset, index)
  return index
}

function preprocessClipboardText(rawText) {
  const source = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!source) {
    return {
      normalizedText: '',
      pobHints: { implicitHints: new Map(), veiledLines: new Set(), hasImplicitsHeader: false }
    }
  }

  const lines = source.split('\n')
  const hasItemClass = lines.some((line) => /^(?:Item Class|物品类别|物品种类|物品種類|物品類別)\s*[:：]/i.test(line.trim()))
  const hasEnRarity = lines.some((line) => /^Rarity\s*:/i.test(line.trim()))

  const out = []
  if (!hasItemClass && hasEnRarity) {
    out.push('Item Class: Unknown')
  }

  const implicitHints = new Map()
  const veiledLines = new Set()
  let hasImplicitsHeader = false
  let remainingPobImplicits = 0

  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].trim()
    if (!line) continue

    // Normalize uppercase PoB rarity like "Rarity: RARE" -> "Rarity: Rare"
    const rarityMatch = line.match(/^Rarity\s*:\s*(NORMAL|MAGIC|RARE|UNIQUE)$/i)
    if (rarityMatch) {
      const word = rarityMatch[1].toLowerCase()
      out.push(`Rarity: ${word[0].toUpperCase()}${word.slice(1)}`)
      continue
    }

    // Strip PoB metadata lines that confuse parser
    if (/^(?:Unique ID|Crafted|Prefix|Suffix|Variant|Selected Variant|Has Alt Variant|ArmourBasePercentile|EvasionBasePercentile|EnergyShieldBasePercentile|WardBasePercentile)\s*:/i.test(line)) {
      if (/^(?:Armour|Evasion|EnergyShield|Ward)BasePercentile\s*:\s*(\d+)/i.test(line)) {
        const pct = line.match(/(\d+)/)[1]
        out.push(`虚化: ${pct}%`)
      }
      continue
    }

    // Handle PoB "Implicits: N" header
    const implicitsCountMatch = line.match(/^Implicits\s*:\s*(\d+)$/i)
    if (implicitsCountMatch) {
      hasImplicitsHeader = true
      remainingPobImplicits = Number(implicitsCountMatch[1]) || 0
      continue
    }

    if (/^-{3,}$/.test(line)) {
      remainingPobImplicits = 0
      out.push('--------')
      continue
    }

    // Parse PoB brace tags like {crafted}, {fractured}, {enchant}, {exarch}, {eater}, {corrupted}, {range:0.5}
    // POE detailed Alt+Ctrl+C headers always span the entire line (`{ ... }`), whereas PoB tags precede mod text.
    const braceTags = []
    if (/^\{[^}]+\}/.test(line) && !line.endsWith('}')) {
      line = line.replace(/^((?:\{[^}]+\}\s*)+)/, (prefix) => {
        for (const match of prefix.matchAll(/\{([^}]+)\}/g)) {
          braceTags.push(match[1].toLowerCase())
        }
        return ''
      }).trim()
    }

    const isEnchant = braceTags.includes('enchant') || /\(enchant\)$/i.test(line)
    const isCrafted = braceTags.includes('crafted')
    const isFractured = braceTags.includes('fractured')
    const isExarch = braceTags.includes('exarch') || braceTags.includes('searing-exarch')
    const isEater = braceTags.includes('eater') || braceTags.includes('eater-of-worlds')
    const isCorruptedImplicit = braceTags.includes('corrupted')
    const isVeiled = braceTags.includes('veiled')

    if (remainingPobImplicits > 0) {
      remainingPobImplicits -= 1
      const cleanLine = line.replace(/\s*\((?:implicit|enchant)\)\s*$/i, '').trim()
      if (isEnchant) {
        out.push(`${cleanLine} (enchant)`)
      } else {
        if (isExarch) implicitHints.set(cleanLine, 'exarch')
        else if (isEater) implicitHints.set(cleanLine, 'eater')
        else if (isCorruptedImplicit) implicitHints.set(cleanLine, 'vaal')
        out.push(`${cleanLine} (implicit)`)
      }
      continue
    }

    if (isEnchant && !/\(enchant\)$/i.test(line)) {
      out.push(`${line} (enchant)`)
      continue
    }
    if (isFractured && !/\(fractured\)$/i.test(line)) {
      out.push(`${line} (fractured)`)
      continue
    }
    if (isCrafted && !/\(crafted\)$/i.test(line)) {
      out.push(`${line} (crafted)`)
      continue
    }
    if (isVeiled) {
      veiledLines.add(line)
    }

    out.push(line)
  }

  return { normalizedText: out.join('\n'), pobHints: { implicitHints, veiledLines, hasImplicitsHeader } }
}

function mapRarity(rawRarity) {
  const cleaned = String(rawRarity || '').replace(/\s+/g, '').toLowerCase()
  if (cleaned === '普通' || cleaned === 'normal') return 'normal'
  if (cleaned === '魔法' || cleaned === 'magic') return 'magic'
  if (cleaned === '稀有' || cleaned === 'rare') return 'rare'
  return null
}

function mapCatalystQualifier(qualifier) {
  const q = String(qualifier || '').trim().toLowerCase()
  if (!q) return null
  if (/attack|攻击/.test(q)) return 'attack'
  if (/speed|速度/.test(q)) return 'speed'
  if (/life.*mana|生命.*魔力/.test(q)) return 'life-mana'
  if (/caster|spell|施法|法术/.test(q)) return 'caster'
  if (/attribute|属性/.test(q)) return 'attribute'
  if (/physical.*chaos|物理.*混沌/.test(q)) return 'physical-chaos-damage'
  if (/resistance|抗性/.test(q)) return 'resistance'
  if (/defence|defense|防御/.test(q)) return 'defences'
  if (/elemental|元素/.test(q)) return 'elemental-damage'
  if (/critical|暴击/.test(q)) return 'critical'
  if (/prefix|前缀/.test(q)) return 'prefix'
  if (/suffix|后缀/.test(q)) return 'suffix'
  return null
}

const CJK_RE = /[\u3400-\u9fff]/u

const CLIPBOARD_STATE_AND_INFLUENCE_LINES = new Set([
  '已腐化', '二次腐化', '二次污染', '二次汙染', 'corrupted', 'twice corrupted',
  '未鉴定', '未鑑定', 'unidentified',
  '已复制', '已複製', '镜像复制', 'mirrored',
  '已分裂', '分裂', '分化', '分裂物品', 'split',
  '分裂之物', '破裂之物', '破碎之物', '破裂物品', 'fractured item',
  '不可改变', '无法改变', '不可调整的', '不可調整的', 'unmodifiable', 'cannot be modified',
  '烫金传奇', '貼模傳奇', 'foil unique',
  '账号绑定', '帳號綁定', '账户绑定', '交易绑定', '角色绑定', '非绑定', '已绑定', 'account-bound',
  '赏金宝藏', '违禁品', '違禁品', 'contraband',
  '打捞', '打撈', 'dredge',
  '天灾', '災魘', 'scourged',
  '辛格拉的锁', '悉妮蔻拉的发丝', '悉妮蔻拉的髮絲', "hinekora's lock",
  '已灌注', '已注能', 'imbued',
  '秽生', '秽生物品', '穢生', '穢生物品', 'foulborn', 'foulborn item',
  '忆境物品', '憶境物品', '追忆之物', '追憶之物', 'synthesised item',
  '塑界者物品', '塑界之器', '塑者之物', 'shaper item',
  '裂界者物品', '裂界之器', '尊师之物', '尊師之物', 'elder item',
  '圣战者物品', '聖戰者物品', '圣战之器', '圣战军王物品', '聖戰軍王物品', 'crusader item',
  '救赎者物品', '救贖者物品', '救赎之器', 'redeemer item',
  '狩猎者物品', '狩獵者物品', '狩猎之器', 'hunter item',
  '督军物品', '督軍物品', '督军之器', '总督军物品', '總督軍物品', 'warlord item',
  '焚界者物品', '灼烙总督物品', '灼烙總督物品', '卓烙总督物品', '卓烙總督物品', 'searing exarch item',
  '灭界者物品', '滅界者物品', '吞噬天地物品', 'eater of worlds item'
])

const CLIPBOARD_METADATA_LINE_PATTERNS = [
  /^出售获得通货\s*[:：]/i,
  /^(?:仅限|限制|上限|范围|魔符阶级|魔符等级|灵柩等级|怪物类型|回忆束丝|Memory Strands|Talisman Tier|Limit|Radius|Item Level|物品等级|物品等級|Quality|品质|品質|Requirements|需求|需求條件|Sockets|插槽|Stack Size|堆叠数量|堆疊數量)\s*[:：]/i,
  /^(?:Item Class|物品类别|物品种类|物品種類|物品類別|Rarity|稀\s*有\s*度)\s*[:：]/i,
  /^(?:Physical Damage|Elemental Damage|Chaos Damage|Critical Strike Chance|Attacks per Second|Weapon Range|Armour|Evasion Rating|Evasion|Energy Shield|Ward|Chance to Block|Block Chance|物理伤害|物理傷害|元素伤害|元素傷害|火焰伤害|冰霜伤害|闪电伤害|混沌伤害|混沌傷害|攻击暴击率|攻擊暴擊率|暴击率|暴擊率|每秒攻击次数|每秒攻擊次數|武器范围|武器範圍|武器距离|武器距離|攻击距离|攻擊距離|护甲|護甲|闪避值|閃避值|能量护盾|能量護盾|结界|結界|格挡几率|格擋率|虚化|虛化)\s*[:：]/i,
  /^(?:Level|Str|Dex|Int|等级|等級|力量|敏捷|智慧)\s*[:：]/i,
  /^你近期为此物品指派过价格|^暂时无法变更或移除该物品|^你最近剛為此物品設定過價格|^暫時無法修改或移除該物品|^You assigned a price to this item recently|^and cannot modify or remove the item yet/i,
  /^(?:点击右键|點擊右鍵|右键点击|右鍵點擊|放入天赋树上配置好的|放入天賦樹上配置好的|Place into an allocated|Right[- ]click|Shift[- ]click|仅能使用|僅能使用|可通过限定通货调整|可透過限定通貨調整|无法被交易或修改属性|無法被交易或修改屬性|Cannot be traded or modified|Can only be modified|Modifiable (?:with limited currency|only with ))/i
]

const WEAPON_SUBCLASS_LINES = new Set([
  '法杖', '单手剑', '细剑', '单手斧', '单手锤', '权杖', '短杖', '匕首', '符文匕首', '爪', '弓', '长杖', '战杖', '双手剑', '双手斧', '双手锤',
  'wand', 'one hand sword', 'thrusting one hand sword', 'one hand axe', 'one hand mace', 'sceptre', 'dagger', 'rune dagger', 'claw', 'bow', 'staff', 'warstaff', 'two hand sword', 'two hand axe', 'two hand mace'
])

function isClipboardMetadataOrStateLine(rawLine) {
  const line = String(rawLine || '').trim().replace(/^##\s+/, '')
  if (!line || /^-{3,}$/.test(line)) return true
  if (/^[（(].*[）)]$/.test(line)) return true
  if (isItemNoteLine(line) || isUnidentifiedStateLine(line)) return true
  const lower = line.toLowerCase()
  if (CLIPBOARD_STATE_AND_INFLUENCE_LINES.has(lower)) return true
  if (CJK_RE.test(line)) {
    const simplified = toSimplifiedChinese(line, { from: 'tw', to: 'cn' }).toLowerCase()
    if (CLIPBOARD_STATE_AND_INFLUENCE_LINES.has(simplified)) return true
  }
  if (WEAPON_SUBCLASS_LINES.has(lower)) return true
  return CLIPBOARD_METADATA_LINE_PATTERNS.some((pattern) => pattern.test(line))
}

function isPlainEnchantLine(rawLine) {
  const line = String(rawLine || '').trim()
  if (!line) return false
  if (/\(enchant\)\s*$/i.test(line)) return true
  if (/\((?:crafted|fractured|implicit)\)\s*$/i.test(line)) return false
  return /^(?:品质不会增加|品質不會增加|Quality does not increase|分配\s+|配置\s+|Allocates\s+|附魔一件|Enchant a )/i.test(line)
    || /(?:^|\s)(?:每\s*\d+%?\s*品[质質]|品[质質]每(?:\s*增加)?\s*\d+%?|per\s+\d+%\s+Quality)/i.test(line)
    || /(?:[词詞][缀綴]的[数數]值幅度|[词詞][缀綴]效果(?:提高|增加|降低|[减減]少)|Magnitude of .+ Modifiers|插槽[颜顏]色|非[链連][结接]插槽|[链連][结接]插槽|Has \d+ (?:White )?Sockets?|Sockets are (?:not )?Linked|All Sockets are White|[无無]插槽|Has no Sockets|最大插槽[数數]|Maximum Sockets)/i.test(line)
}

function isPlainEnchantSection(lines) {
  if (!Array.isArray(lines) || !lines.length) return false
  if (lines.some((line) => /\((?:crafted|fractured|implicit)\)\s*$/i.test(line))) return false
  if (lines.every((line) => isPlainEnchantLine(line))) return true
  // Harvest 2-line quality enchantments without `(enchant)` suffix:
  // line 1: "品质不会增加防御属性" / "Quality does not increase Defences"
  // line 2: "每 2% 品质增加 +1 最大生命" / "Grants +1 to Maximum Life per 2% Quality"
  if (lines.length <= 3 && /^(?:品质不会增加|品質不會增加|Quality does not increase)/i.test(String(lines[0] || '').trim())) {
    return true
  }
  return false
}

function splitClipboardSections(normalizedText) {
  const sections = []
  let current = []
  for (const rawLine of String(normalizedText || '').split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^-{3,}$/.test(line)) {
      if (current.length) sections.push(current)
      current = []
    } else {
      current.push(line)
    }
  }
  if (current.length) sections.push(current)
  return sections
}

function stripModifierTagSuffix(line) {
  return String(line || '')
    .replace(/\s*\((?:implicit|crafted|fractured|enchant)\)\s*$/i, '')
    .trim()
}

function lineMatchesBaseImplicitDef(line, def, targetLang) {
  const cleanLine = stripModifierTagSuffix(line)
  if (!cleanLine || !def?.text) return false
  if (normalizeTemplate(cleanLine, false) === normalizeTemplate(def.text, true)) return true
  const defCompact = compactEffectKey(def.text)
  if (defCompact && compactEffectKey(cleanLine) === defCompact) return true
  const translated = translateAffixPattern(cleanLine, targetLang)
  if (translated && translated !== cleanLine) {
    if (normalizeTemplate(translated, true) === normalizeTemplate(def.text, true)) return true
    if (defCompact && compactEffectKey(translated) === defCompact) return true
  }
  return false
}

function extractClipboardBaseFeatures(normalizedText, parsed) {
  const sections = splitClipboardSections(normalizedText)
  const reqs = { present: false, level: null, strength: null, dexterity: null, intelligence: null }
  const armourDefences = new Set()
  let weaponPhysical = null
  let hasLocalPhysicalMod = false
  let hasAttrReqMod = false
  let hasLevelReqMod = false
  const taggedImplicits = []
  let ilvlSectionIdx = -1

  for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
    const sec = sections[sIdx]
    const isReqSec = sec.some((line) => /^(?:需求|需求條件|Requirements)\s*[:：]?$/i.test(line))
    if (isReqSec) {
      reqs.present = true
      for (const line of sec) {
        const gemScoped = /[（(](?:gem|jewel|宝石|寶石|珠宝|珠寶)[）)]/i.test(line)
        const mLevel = line.match(/^(?:等级|等級|Level)\s*[:：]\s*(\d+)/i)
        if (mLevel && !gemScoped) reqs.level = Number(mLevel[1])
        const mStr = line.match(/^(?:力量|Str)\s*[:：]\s*(\d+)/i)
        if (mStr && !gemScoped) reqs.strength = Number(mStr[1])
        const mDex = line.match(/^(?:敏捷|Dex)\s*[:：]\s*(\d+)/i)
        if (mDex && !gemScoped) reqs.dexterity = Number(mDex[1])
        const mInt = line.match(/^(?:智慧|Int)\s*[:：]\s*(\d+)/i)
        if (mInt && !gemScoped) reqs.intelligence = Number(mInt[1])
      }
    }

    for (const line of sec) {
      if (/^(?:物品等级|物品等級|Item Level)\s*[:：]/i.test(line)) ilvlSectionIdx = sIdx
      if (/^(?:护甲|護甲|Armour)\s*[:：]/i.test(line)) armourDefences.add('armour')
      if (/^(?:闪避值|閃避值|Evasion Rating|Evasion)\s*[:：]/i.test(line)) armourDefences.add('evasion')
      if (/^(?:能量护盾|能量護盾|Energy Shield)\s*[:：]/i.test(line)) armourDefences.add('energyShield')
      if (/^(?:结界|結界|Ward)\s*[:：]/i.test(line)) armourDefences.add('ward')
      if (/^(?:物理伤害|物理傷害|Physical Damage)\s*[:：]/i.test(line)) {
        const rangeMatch = line.match(/(\d+)\s*[-–—]\s*(\d+)/)
        if (rangeMatch) {
          weaponPhysical = {
            min: Number(rangeMatch[1]),
            max: Number(rangeMatch[2]),
            augmented: /[（(](?:augmented|增幅)[）)]/i.test(line)
          }
        }
      }
      if (/\(implicit\)\s*$/i.test(line)) {
        taggedImplicits.push(stripModifierTagSuffix(line))
      }
    }
  }

  // Gather candidate post-ilvl modifier sections for plain Ctrl+C implicit observation
  const postIlvlSections = ilvlSectionIdx >= 0 ? sections.slice(ilvlSectionIdx + 1) : sections.slice(1)
  const contentSections = postIlvlSections
    .map((sec) => sec.filter((line) => !isClipboardMetadataOrStateLine(line) && !/^\{.*\}$/.test(line)))
    .filter((sec) => sec.length > 0 && !isPlainEnchantSection(sec))

  for (const sec of contentSections) {
    for (const line of sec) {
      if (/(?:物理[伤傷]害(?:提高|增加|降低|[减減]少)|附加.*物理[伤傷]害(?!.*(?:攻[击擊]|法[术術]))|\b(?:increased|reduced)\s+Physical Damage\b|\bAdds\s+\d+\s+to\s+\d+\s+Physical Damage\b(?!\s+to\s+(?:Attacks|Spells)))/i.test(line)) {
        hasLocalPhysicalMod = true
      }
      if (/(?:[属屬]性需求|能力值需求|\bAttribute Requirements?\b|\b(?:Strength|Dexterity|Intelligence)\s+Requirements?\b)/i.test(line)) {
        hasAttrReqMod = true
      }
      if (/(?:等[级級]需求|\bLevel Requirements?\b)/i.test(line)) {
        hasLevelReqMod = true
      }
    }
  }

  const candidateImplicitLines = taggedImplicits.length
    ? taggedImplicits
    : (contentSections.length >= 2 ? contentSections[0].map(stripModifierTagSuffix) : [])

  return {
    reqs,
    armourDefences,
    weaponPhysical,
    quality: Number(parsed?.quality) || 0,
    hasLocalPhysicalMod,
    hasAttrReqMod,
    hasLevelReqMod,
    candidateImplicitLines,
    hasMultiModSections: contentSections.length >= 2,
    isSynthesised: (parsed?.influences ?? []).includes('synthesised'),
    isCorruptedOrEldritch: Boolean(parsed?.isCorrupted) || (parsed?.influences ?? []).some((i) => i === 'searing-exarch' || i === 'eater-of-worlds')
  }
}

function baseDefenceKinds(base) {
  const kinds = new Set()
  for (const stat of base?.baseStats ?? []) {
    const label = String(stat?.label || '')
    if (/护甲|護甲|Armour/i.test(label)) kinds.add('armour')
    else if (/闪避|閃避|Evasion/i.test(label)) kinds.add('evasion')
    else if (/能量护盾|能量護盾|Energy Shield/i.test(label)) kinds.add('energyShield')
    else if (/结界|結界|Ward/i.test(label)) kinds.add('ward')
  }
  return kinds
}

function basePhysicalRange(base) {
  for (const stat of base?.baseStats ?? []) {
    if (/物理伤害|物理傷害|Physical Damage/i.test(String(stat?.label || '')) && stat?.values?.length >= 2) {
      return { min: Number(stat.values[0].min), max: Number(stat.values[1].min) }
    }
  }
  return null
}

function disambiguateBaseCandidates(candidates, features, targetLang) {
  if (!candidates?.length) return null
  if (candidates.length === 1 || !features) return candidates[0]

  const scored = candidates.map((base) => {
    let score = 0

    // 1. Armour defence type exact match (e.g. Velour Gloves Evasion vs Velvet Gloves Energy Shield)
    if (features.armourDefences.size > 0 && base.qualityType === 'armour') {
      const baseKinds = baseDefenceKinds(base)
      if (baseKinds.size > 0) {
        const sameSize = baseKinds.size === features.armourDefences.size
        const allPresent = [...baseKinds].every((k) => features.armourDefences.has(k))
        score += (sameSize && allPresent) ? 240 : -240
      }
    }

    // 2. Attribute & level requirement invariants (e.g. Convoking Wand 72/242 vs Convening Wand 50/183)
    if (features.reqs.present) {
      const bReq = base.requirements || {}
      if (!features.hasAttrReqMod) {
        const pairs = [
          [Number(bReq.strength) || 0, features.reqs.strength],
          [Number(bReq.dexterity) || 0, features.reqs.dexterity],
          [Number(bReq.intelligence) || 0, features.reqs.intelligence]
        ]
        for (const [baseAttr, obsAttr] of pairs) {
          const observed = obsAttr == null ? 0 : obsAttr
          if (baseAttr > 0 && observed === baseAttr) score += 140
          else if (baseAttr > observed) score -= 220
          else if (baseAttr > 0 && observed > baseAttr) score += 10
        }
      }
      if (!features.hasLevelReqMod && features.reqs.level != null) {
        const baseLvl = Number(base.requiredLevel || bReq.level || 0)
        if (baseLvl === features.reqs.level) score += 90
        else if (baseLvl > features.reqs.level) score -= 220
        else score += 10
      }
    }

    // 3. Base implicit template + value range match (e.g. Convoking Wand 26-30% vs Convening Wand 20-24%; Fingerless Silk Gloves vs Silk Gloves)
    const baseImps = base.implicitModifiers ?? []
    if (!features.isSynthesised && !features.isCorruptedOrEldritch) {
      if (features.candidateImplicitLines.length > 0) {
        let matchedAny = false
        for (const def of baseImps) {
          for (const impLine of features.candidateImplicitLines) {
            if (!lineMatchesBaseImplicitDef(impLine, def, targetLang)) continue
            matchedAny = true
            const nums = extractNumbers(impLine)
            const fit = valueFitsRanges(nums, def.values ?? [], 0)
            score += fit.exact ? 200 : -60
          }
        }
        if (baseImps.length > 0 && !matchedAny) score -= 50
        if (baseImps.length === 0) score -= 40
      } else if (!features.hasMultiModSections && baseImps.length === 0) {
        score += 40
      }
    }

    // 4. Weapon base physical damage match (accounting for quality when no local physical mod exists)
    if (features.weaponPhysical && !features.hasLocalPhysicalMod) {
      const bp = basePhysicalRange(base)
      if (bp) {
        const factor = features.weaponPhysical.augmented && features.quality > 0 ? (1 + features.quality / 100) : 1
        const expMin = Math.round(bp.min * factor)
        const expMax = Math.round(bp.max * factor)
        if (Math.abs(expMin - features.weaponPhysical.min) <= 1 && Math.abs(expMax - features.weaponPhysical.max) <= 1) {
          score += 160
        } else {
          score -= 80
        }
      }
    }

    return { base, score, requiredLevel: Number(base.requiredLevel) || 0 }
  })

  scored.sort((a, b) => (b.score - a.score) || (b.requiredLevel - a.requiredLevel))
  return scored[0].base
}

function extractMagicAffixStrippedCandidates(text) {
  const s = String(text || '').trim()
  if (!s) return []
  const out = new Set()
  const withoutEnSuffix = s.replace(/\s+of\s+.+$/i, '').trim()
  if (withoutEnSuffix && withoutEnSuffix !== s) out.add(withoutEnSuffix)

  if (CJK_RE.test(s)) {
    const withoutCnSuffix = s.replace(/\s+[^\s]+之$/u, '').trim()
    if (withoutCnSuffix && withoutCnSuffix !== s) out.add(withoutCnSuffix)
    const seeds = [s, ...(withoutCnSuffix && withoutCnSuffix !== s ? [withoutCnSuffix] : [])]
    for (const seed of seeds) {
      const withoutCnPrefix = seed.replace(/^[^\s]+[的之]\s+/u, '').trim()
      if (withoutCnPrefix && withoutCnPrefix !== seed) out.add(withoutCnPrefix)
    }
  }
  return [...out]
}

function hasCleanCjkMagicBoundaries(text, needle) {
  let best = 0
  for (let start = text.indexOf(needle); start >= 0; start = text.indexOf(needle, start + 1)) {
    const end = start + needle.length
    const prev = start > 0 ? text[start - 1] : ''
    const next = end < text.length ? text[end] : ''
    const leftOk = !prev || /\s|[的之]/u.test(prev)
    const rightOk = !next || /\s/u.test(next)
    const score = (leftOk ? 1 : 0) + (rightOk ? 1 : 0)
    if (score > best) best = score
    if (best === 2) break
  }
  return best
}

function resolveBaseItem(dataset, parsed, normalizedText = '') {
  const index = getBridgeIndex(dataset)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'
  const allowedClasses = resolveAllowedItemClasses(parsed.category)
  const features = normalizedText ? extractClipboardBaseFeatures(normalizedText, parsed) : null
  const isMagic = mapRarity(parsed.rarity) === 'magic'
  const hasDisambiguatingSignals = Boolean(
    features && (
      features.reqs.present
      || features.weaponPhysical
      || features.candidateImplicitLines.length > 0
    )
  )

  const pickPreferred = (candidates) => {
    if (!candidates?.length) return null
    const classFiltered = allowedClasses
      ? candidates.filter((entry) => allowedClasses.includes(entry.itemClass))
      : candidates
    const pool = classFiltered.length ? classFiltered : candidates
    return disambiguateBaseCandidates(pool, features, targetLang)
  }

  const rawInputs = [parsed.baseName, parsed.name].filter(Boolean).map((text) => String(text).trim()).filter(Boolean)

  const buildVariants = (text) => {
    const trimmed = String(text || '').trim()
    if (!trimmed) return []
    const simplified = CJK_RE.test(trimmed) ? toSimplifiedChinese(trimmed, { from: 'tw', to: 'cn' }).trim() : trimmed
    const stripped = stripItemNameBasePrefixes(trimmed)
    const strippedSimplified = CJK_RE.test(stripped) ? toSimplifiedChinese(stripped, { from: 'tw', to: 'cn' }).trim() : stripped
    const baseSet = [trimmed, simplified, stripped, strippedSimplified].filter(Boolean)
    if (isMagic) {
      const magicStripped = baseSet.flatMap((entry) => extractMagicAffixStrippedCandidates(entry))
      for (const entry of magicStripped) {
        baseSet.push(entry)
        if (CJK_RE.test(entry)) {
          baseSet.push(toSimplifiedChinese(entry, { from: 'tw', to: 'cn' }).trim())
        }
      }
    }
    return [...new Set(baseSet.filter(Boolean))]
  }

  const candidateGroups = rawInputs.map((rawOrigin) => ({
    rawOrigin,
    isTraditionalOrigin: CJK_RE.test(rawOrigin) && toSimplifiedChinese(rawOrigin, { from: 'tw', to: 'cn' }).trim() !== rawOrigin,
    variants: buildVariants(rawOrigin)
  }))
  const rawCandidates = [...new Set(candidateGroups.flatMap((group) => group.variants))]
  const mapSourceIdsToBases = (sourceIds) => sourceIds.map((id) => index.basesBySourceId.get(id)).filter(Boolean)
  const mergeUniqueBases = (...lists) => {
    const out = []
    for (const list of lists) {
      for (const base of list || []) {
        if (base && !out.includes(base)) out.push(base)
      }
    }
    return out
  }

  // 1. Exact lower-case match in current dataset (with TW/CN homonym disambiguation when traditional script or disambiguating features exist)
  for (const group of candidateGroups) {
    for (const candidate of group.variants) {
      const exactList = index.basesByLower.get(candidate.toLowerCase())
      if (!exactList?.length) continue
      if (group.isTraditionalOrigin || hasDisambiguatingSignals) {
        const originCrossIds = group.isTraditionalOrigin ? lookupAllCrossServerBaseSourceIds(group.rawOrigin) : []
        const candidateCrossIds = lookupAllCrossServerBaseSourceIds(candidate)
        const crossBases = mapSourceIdsToBases([...new Set([...originCrossIds, ...candidateCrossIds])])
        const merged = group.isTraditionalOrigin
          ? mergeUniqueBases(crossBases, exactList)
          : mergeUniqueBases(exactList, crossBases)
        const exact = pickPreferred(merged)
        if (exact) return exact
      }
      const exact = pickPreferred(exactList)
      if (exact) return exact
    }
  }

  // 2. Normalized English / sourceId alias match (enables EN/PoB clipboard on CN dataset & apostrophe normalization)
  for (const candidate of rawCandidates) {
    const aliased = pickPreferred(index.basesByAlias.get(normalizeBaseAliasKey(candidate)))
    if (aliased) return aliased
  }

  // 3. Cross-server CN & TW base name -> sourceId lookup (enables CN/TW clipboard directly on EN/CN datasets even without localization dictionary)
  for (const candidate of rawCandidates) {
    const sourceIds = hasDisambiguatingSignals
      ? lookupAllCrossServerBaseSourceIds(candidate)
      : lookupCrossServerBaseSourceIds(candidate)
    if (!sourceIds.length) continue
    const mapped = mapSourceIdsToBases(sourceIds)
    const preferred = pickPreferred(mapped)
    if (preferred) return preferred
  }

  // 4. Fallback for magic items where name contains prefix/suffix around base name across EN / CN / TW
  // Cross all searchStrings (including TW->CN simplified candidates) before choosing the globally longest base,
  // so 2-char generic bases like "戒指" in an earlier raw TW string never preempt a 4-char simplified base like "齿轮戒指".
  if (!isMagic) return null

  const searchStrings = rawCandidates.map((text) => text.toLowerCase())
  const matchedByBaseId = new Map()
  for (const text of searchStrings) {
    const isAscii = /^[a-z0-9\s'’-]+$/i.test(text)
    const asciiNormalized = isAscii ? normalizeBaseAliasKey(text) : ''
    for (const item of index.magicBaseEntries) {
      if (item.length < 2) continue
      let boundaryScore = 0
      let matched = false
      if (item.isAscii) {
        if (!isAscii) continue
        matched = new RegExp(`(?:^|\\s)${item.matchKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\s)`).test(asciiNormalized)
        boundaryScore = matched ? 2 : 0
      } else {
        if (isAscii) continue
        if (!text.includes(item.matchKey)) continue
        matched = true
        boundaryScore = hasCleanCjkMagicBoundaries(text, item.matchKey)
      }
      if (!matched) continue
      const prev = matchedByBaseId.get(item.base.id)
      const rank = { base: item.base, length: item.length, boundaryScore, hasBoundary: boundaryScore > 0 ? 1 : 0 }
      if (
        !prev
        || rank.hasBoundary > prev.hasBoundary
        || (rank.hasBoundary === prev.hasBoundary && rank.length > prev.length)
        || (rank.hasBoundary === prev.hasBoundary && rank.length === prev.length && rank.boundaryScore > prev.boundaryScore)
      ) {
        matchedByBaseId.set(item.base.id, rank)
      }
    }
  }
  const matchedEntries = [...matchedByBaseId.values()]
  if (matchedEntries.length) {
    const classFiltered = allowedClasses
      ? matchedEntries.filter((entry) => allowedClasses.includes(entry.base.itemClass))
      : matchedEntries
    const scoped = classFiltered.length ? classFiltered : matchedEntries
    const bestHasBoundary = Math.max(...scoped.map((entry) => entry.hasBoundary))
    const boundaryScoped = scoped.filter((entry) => entry.hasBoundary === bestHasBoundary)
    const maxLen = Math.max(...boundaryScoped.map((entry) => entry.length))
    const maxLenScoped = boundaryScoped.filter((entry) => entry.length === maxLen)
    const bestBoundaryScore = Math.max(...maxLenScoped.map((entry) => entry.boundaryScore))
    const longestBases = maxLenScoped
      .filter((entry) => entry.boundaryScore === bestBoundaryScore)
      .map((entry) => entry.base)
    const preferred = pickPreferred(longestBases)
    if (preferred) return preferred
  }

  return null
}

function parseSocketsAndLinks(socketText, baseSocketLimit, warnings) {
  const text = String(socketText || '').trim()
  if (!text) return { sockets: [], links: [] }

  const groups = text.split(/\s+/).filter(Boolean)
  const sockets = []
  const links = []
  let idx = 0

  for (const group of groups) {
    const tokens = group.split('-').filter(Boolean)
    const groupIds = []
    for (const token of tokens) {
      const color = token.toUpperCase()
      if (!['R', 'G', 'B', 'W'].includes(color)) {
        warnings.push(`插槽颜色「${token}」不受模拟器支持，已忽略`)
        continue
      }
      if (baseSocketLimit > 0 && sockets.length >= baseSocketLimit) {
        warnings.push(`插槽数量超过底材上限 ${baseSocketLimit}，多余插槽已截断`)
        break
      }
      idx += 1
      const id = `socket:${idx}`
      sockets.push({ id, color })
      groupIds.push(id)
    }
    if (groupIds.length) links.push(groupIds)
  }

  return { sockets, links: links.length ? links : singletonLinks(sockets) }
}

function valueFitsRanges(values, ranges, catalystAmount = 0) {
  if (ranges.length === 0) return values.length === 0 ? { exact: true, distance: 0 } : { exact: false, distance: 1000 }
  if (values.length !== ranges.length) return { exact: false, distance: 1000 }
  let exact = true
  let distance = 0
  for (let i = 0; i < ranges.length; i += 1) {
    const val = values[i]
    const min = Number(ranges[i].min)
    const max = Number(ranges[i].max)
    const low = Math.min(min, max)
    const high = Math.max(min, max)
    const catLow = catalystAmount > 0 ? Math.min(catalysedValue(low, catalystAmount), catalysedValue(high, catalystAmount)) : low
    const catHigh = catalystAmount > 0 ? Math.max(catalysedValue(low, catalystAmount), catalysedValue(high, catalystAmount)) : high
    const effLow = Math.min(low, catLow)
    const effHigh = Math.max(high, catHigh)
    if (val < effLow - 1e-6 || val > effHigh + 1e-6) {
      exact = false
      distance += val < effLow ? (effLow - val) : (val - effHigh)
    } else {
      const center = (effLow + effHigh) / 2
      distance += Math.abs(val - center) * 1e-4
    }
  }
  return { exact, distance }
}

function matchBenchMetaCraft(line) {
  const tpl = normalizeTemplate(line, false)
  const nums = extractNumbers(line)
  for (const entry of BENCH_META_PATTERNS) {
    if (entry.patterns.includes(tpl) && (entry.number == null || nums[0] === entry.number)) {
      const def = BENCH_META_CRAFTS.find((item) => item.id === entry.id)
      if (def) {
        const modifierId = `bench-meta:${def.id}`
        const groupId = def.groupId ?? modifierId
        return {
          goalId: modifierId,
          modifierId,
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
          metaCraft: true
        }
      }
    }
  }
  return null
}

const TWO_LINE_TEMPLATE_ALIASES = [
  {
    // CN clipboard / PoB veiled boots Movement Speed + Onslaught phrasing variants
    match: /^移动速度加快\s*#%\n(?:近期内你若击杀敌人|击败敌人时).*?#%.*?获得.*?猛攻/,
    canonical: '移动速度加快 #%\n击败敌人时有 #% 的几率获得 # 秒猛攻状态'
  },
  {
    match: /^#% increased movement speed\n.*?#% chance to gain onslaught.*$/i,
    canonical: '移动速度加快 #%\n击败敌人时有 #% 的几率获得 # 秒猛攻状态'
  },
  {
    match: /^移动速度加快\s*#%\n.*?#%.*?避免.*?冰缓/,
    canonical: '移动速度加快 #%\n#% 几率避免被冰缓'
  },
  {
    match: /^移动速度加快\s*#%\n若你近期内没有被击中.*?移动速度加快\s*#%/,
    canonical: '移动速度加快 #%\n若你近期内没有被击中，则移动速度加快 #%'
  }
]

function generateNormalizedTemplateVariants(directKey) {
  const variants = new Set()
  const baseKey = String(directKey || '')
  if (!baseKey) return []
  const simplified = CJK_RE.test(baseKey)
    ? toSimplifiedChinese(baseKey, { from: 'tw', to: 'cn' })
    : baseKey
  if (simplified !== baseKey) variants.add(simplified)

  const seeds = [baseKey, simplified]
  for (const s of seeds) {
    if (!CJK_RE.test(s)) continue
    // 1. 仅限全局「所有...技能石等级」语境下的「主动」词序与省略安全归一化（绝不触碰辅助技能石/插槽中技能石）
    if (/^所有/.test(s) && /技能石等级/.test(s) && !/辅助|召唤灵体/.test(s)) {
      if (/主动法术技能石等级/.test(s)) {
        variants.add(s.replace(/主动法术技能石等级/g, '法术主动技能石等级'))
        variants.add(s.replace(/主动法术技能石等级/g, '法术技能石等级'))
      } else if (/法术主动技能石等级/.test(s)) {
        variants.add(s.replace(/法术主动技能石等级/g, '主动法术技能石等级'))
        variants.add(s.replace(/法术主动技能石等级/g, '法术技能石等级'))
      } else if (/法术技能石等级/.test(s)) {
        variants.add(s.replace(/法术技能石等级/g, '法术主动技能石等级'))
        variants.add(s.replace(/法术技能石等级/g, '主动法术技能石等级'))
      } else if (/主动技能石等级/.test(s)) {
        variants.add(s.replace(/主动技能石等级/g, '技能石等级'))
      } else {
        variants.add(s.replace(/技能石等级/g, '主动技能石等级'))
      }
    }
    // 2. 国服官中/台服/PoEDB 高频词缀同义措辞
    if (/冰冷抗性/.test(s)) variants.add(s.replace(/冰冷抗性/g, '冰霜抗性'))
    if (/全域暴击加成/.test(s)) variants.add(s.replace(/全域暴击加成/g, '全域暴击伤害加成'))
    if (/^每秒再生\s*#\s*生命$/.test(s)) variants.add('生命每秒再生 #')
    if (/^生命每秒再生\s*#$/.test(s)) variants.add('每秒再生 # 生命')
    if (/^增加\s*#%\s*召唤物所造成的伤害$/.test(s)) variants.add('召唤生物的伤害提高 #%')
    if (/^召唤生物伤害提高\s*#%$/.test(s)) variants.add('召唤生物的伤害提高 #%')
    if (/^击败敌人时有\s*#%\s*的几率获得猛攻状态[，,]\s*持续\s*#\s*秒$/.test(s)) {
      variants.add('击败敌人时有 #% 的几率获得 # 秒猛攻状态')
    }
    if (/^该武器施加的中毒效果有\s*#%\s*的几率使中毒伤害总增\s*#%$/.test(s)) {
      variants.add('使用此武器攻击所造成的中毒效果有 #% 的几率使中毒伤害总增 #%')
    }
    if (/^晕眩和格挡回复提高\s*#%$/.test(s)) variants.add('晕眩回复和格挡回复提高 #%')
    if (/^#%\s*全部元素抗性$|^获得\s*#%\s*元素抗性$/.test(s)) variants.add('#% 所有元素抗性')
    if (/^#\s*全能力$/.test(s)) variants.add('# 全属性')
    if (/^增加\s*#%\s*最大生命$/.test(s)) variants.add('生命上限提高 #%')
    if (/^增加\s*#%\s*最大能量护盾$/.test(s)) variants.add('能量护盾上限提高 #%')
    if (/^增加\s*#%\s*最大魔力$/.test(s)) variants.add('魔力上限提高 #%')
    if (/^增加\s*#%\s*移动速度$/.test(s)) variants.add('移动速度加快 #%')
    if (/^增加\s*#%\s*攻击速度$/.test(s)) variants.add('攻击速度加快 #%')
    if (/^增加\s*#%\s*施法速度$/.test(s)) variants.add('施法速度加快 #%')
    if (/召唤物/.test(s)) variants.add(s.replace(/召唤物/g, '召唤生物'))
  }
  variants.delete(baseKey)
  return [...variants]
}

function lookupTemplateCandidates(map, compactMap, rawText, targetLanguage) {
  const directKey = normalizeTemplate(rawText, false)
  const direct = map.get(directKey)
  if (direct?.length) return { candidates: direct, usedTranslation: false }

  if (compactMap) {
    const directCompact = compactMap.get(compactEffectKey(directKey))
    if (directCompact?.length) return { candidates: directCompact, usedTranslation: false }
  }

  for (const variant of generateNormalizedTemplateVariants(directKey)) {
    const hit = map.get(variant)
    if (hit?.length) return { candidates: hit, usedTranslation: false }
    if (compactMap) {
      const compactHit = compactMap.get(compactEffectKey(variant))
      if (compactHit?.length) return { candidates: compactHit, usedTranslation: false }
    }
  }

  const simplifiedKey = CJK_RE.test(directKey)
    ? toSimplifiedChinese(directKey, { from: 'tw', to: 'cn' })
    : directKey
  for (const alias of TWO_LINE_TEMPLATE_ALIASES) {
    if (alias.match.test(directKey) || (simplifiedKey !== directKey && alias.match.test(simplifiedKey))) {
      const aliased = map.get(alias.canonical) || compactMap?.get(compactEffectKey(alias.canonical))
      if (aliased?.length) return { candidates: aliased, usedTranslation: false }
    }
  }

  const translated = translateAffixPattern(rawText, targetLanguage)
  if (translated && translated !== rawText) {
    const altKey = normalizeTemplate(translated, true)
    const alt = map.get(altKey) || compactMap?.get(compactEffectKey(altKey))
    if (alt?.length) return { candidates: alt, usedTranslation: true }
  }
  return { candidates: [], usedTranslation: false }
}

function matchAffixCandidate(dataset, base, itemLevel, variant, modSpec, catalystAmount, usedGroupIds = null) {
  const index = getBridgeIndex(dataset)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'

  if (modSpec.crafted) {
    const metaMatch = matchBenchMetaCraft(modSpec.text)
    if (metaMatch) return metaMatch
  }

  const rawValues = extractNumbers(modSpec.text)
  const primaryMap = modSpec.crafted ? index.craftedByTemplate : index.tierByTemplate
  const primaryCompact = modSpec.crafted ? index.craftedByCompact : index.tierByCompact
  const secondaryMap = modSpec.crafted ? index.tierByTemplate : index.craftedByTemplate
  const secondaryCompact = modSpec.crafted ? index.tierByCompact : index.craftedByCompact

  let { candidates } = lookupTemplateCandidates(primaryMap, primaryCompact, modSpec.text, targetLang)
  if (!candidates.length && modSpec.crafted) {
    candidates = lookupTemplateCandidates(secondaryMap, secondaryCompact, modSpec.text, targetLang).candidates
  }
  if (!candidates.length) return null

  const scored = []
  for (const candidate of candidates) {
    const { modifier } = candidate
    const tierObj = candidate.kind === 'crafted' ? candidate.option : candidate.tier
    const values = candidate.reversed && rawValues.length === 2 ? [...rawValues].reverse() : rawValues

    const baseMatch = candidate.kind === 'crafted'
      ? craftedOptionMatchesBase(tierObj, base) && (!modifier.itemClasses?.length || modifierMatchesBase(modifier, base, variant))
      : modifierMatchesBase(modifier, base, variant)

    // Relax variant check if fractured/influence/essence didn't match variant yet
    const looseBaseMatch = baseMatch || modifierMatchesBase(modifier, base, {
      kind: modifier.influences?.length ? 'influenced' : 'normal',
      influences: modifier.influences ?? [],
      fracturedTierId: null,
      implicits: []
    })
    if (!looseBaseMatch) continue

    const effectiveRequiredLevel = modifier.source === 'essence'
      ? Number(tierObj.sourceItem?.minimumItemLevel ?? 1)
      : Number(tierObj.requiredLevel ?? 1)
    const levelLegal = effectiveRequiredLevel <= itemLevel
    const fit = valueFitsRanges(values, tierObj.values ?? [], catalystAmount)
    let score = 0
    if (baseMatch) score += 200
    if (fit.exact) score += 150
    if (modSpec.affixType && modifier.affixType === modSpec.affixType) score += 100
    if (modSpec.crafted && candidate.kind === 'crafted') score += 90
    if (modSpec.veiled && modifier.source === 'veiled') score += 90
    if (levelLegal) score += 80
    if (!modSpec.crafted && !modSpec.veiled && modifier.source === 'natural') score += 40
    if (modSpec.name && tierObj.name && modSpec.name.toLowerCase() === tierObj.name.toLowerCase()) score += 120
    if (modSpec.tier && tierObj.tier === modSpec.tier) score += 80
    if (usedGroupIds && modifier.groupId && usedGroupIds.has(`${modifier.affixType}:${modifier.groupId}`)) {
      score -= 300
    }
    score -= fit.distance

    scored.push({ candidate, modifier, tierObj, values, score, exact: fit.exact })
  }

  if (!scored.length) return null
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  const { modifier, tierObj, values } = best
  const valueRanges = structuredClone(tierObj.values ?? [])
  const rolledValues = valueRanges.length === values.length
    ? values
    : valueRanges.map((range, i) => values[i] ?? range.min)

  const resolvedSource = modSpec.crafted
    ? 'crafted'
    : (modifier.influences?.[0] ?? modifier.source ?? 'natural')

  return {
    goalId: modifier.goalId,
    modifierId: modifier.id,
    optionId: best.candidate.kind === 'crafted' ? tierObj.optionId : null,
    tierId: tierObj.id,
    groupId: modifier.groupId,
    source: resolvedSource,
    sourceItemId: tierObj.sourceItem?.id ?? null,
    sourceItemName: tierObj.sourceItem?.name ?? '',
    fractured: Boolean(modSpec.fractured),
    veiled: false,
    affixType: modifier.affixType,
    name: modifier.name,
    tierName: tierObj.name || `T${tierObj.tier ?? 1}`,
    text: tierObj.text,
    rolledText: renderRolledText(tierObj.text, rolledValues),
    valueRanges,
    rolledValues,
    displayTags: structuredClone(tierObj.displayTags?.length ? tierObj.displayTags : (modifier.displayTags ?? [])),
    weight: Number(tierObj.weight) || 0,
    metaCraft: false,
    requiredLevel: Number(tierObj.requiredLevel) || 1
  }
}

function createUnmappedAffix(modSpec, affixType, counter) {
  const values = extractNumbers(modSpec.text)
  const id = `unmapped:${affixType}:${counter}`
  const text = String(modSpec.text || '').trim() || '未知词缀'
  return {
    goalId: id,
    modifierId: id,
    optionId: null,
    tierId: id,
    groupId: id,
    source: 'unmapped',
    sourceItemId: null,
    sourceItemName: '',
    fractured: Boolean(modSpec.fractured),
    veiled: false,
    unmapped: true,
    affixType,
    name: modSpec.name || '未识别词缀',
    tierName: modSpec.tier ? `T${modSpec.tier} (未映射)` : '未映射',
    text,
    rolledText: text,
    valueRanges: values.map((v) => ({ min: v, max: v })),
    rolledValues: values,
    displayTags: inferCatalystDisplayTags(text),
    weight: 0,
    metaCraft: false
  }
}

function matchEldritchImplicit(dataset, base, text, preferredSource = null) {
  const index = getBridgeIndex(dataset)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'
  const { candidates } = lookupTemplateCandidates(index.eldritchByTemplate, index.eldritchByCompact, text, targetLang)
  if (!candidates.length) return null

  const values = extractNumbers(text)
  const filtered = candidates.filter(({ family }) =>
    family.itemClasses.includes(base.itemClass) && (!preferredSource || family.source === preferredSource)
  )
  if (!filtered.length) return null

  const scored = filtered.map(({ family, tier }) => {
    const fit = valueFitsRanges(values, tier.values ?? [])
    return { family, tier, score: (fit.exact ? 100 : 0) - fit.distance }
  }).sort((a, b) => b.score - a.score)

  const { family, tier } = scored[0]
  const rolledValues = (tier.values ?? []).length === values.length ? values : (tier.values ?? []).map((r, i) => values[i] ?? r.min)
  return {
    source: family.source,
    familyId: family.id,
    tierId: tier.id,
    tier: tier.tier,
    name: `${ELDRITCH_TIER_LABELS[tier.tier] || `T${tier.tier}`}${ELDRITCH_SOURCE_LABELS[family.source] || ''}隐式`,
    text: tier.text,
    rolledText: renderRolledText(tier.text, rolledValues),
    valueRanges: structuredClone(tier.values ?? []),
    rolledValues,
    displayTags: structuredClone(tier.displayTags?.length ? tier.displayTags : family.displayTags),
    weight: Number(tier.weights?.[base.itemClass]) || 0
  }
}

function matchVaalImplicit(dataset, base, text) {
  const index = getBridgeIndex(dataset)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'
  const { candidates } = lookupTemplateCandidates(index.vaalByTemplate, index.vaalByCompact, text, targetLang)
  if (!candidates.length) return null

  const values = extractNumbers(text)
  const filtered = candidates.filter(({ family }) => family.itemClasses.includes(base.itemClass))
  if (!filtered.length) return null

  const scored = filtered.map(({ family, tier }) => {
    const fit = valueFitsRanges(values, tier.values ?? [])
    return { family, tier, score: (fit.exact ? 100 : 0) - fit.distance }
  }).sort((a, b) => b.score - a.score)

  const { family, tier } = scored[0]
  const rolledValues = (tier.values ?? []).length === values.length ? values : (tier.values ?? []).map((r, i) => values[i] ?? r.min)
  return {
    source: 'vaal',
    familyId: family.id,
    tierId: tier.id,
    tier: tier.tier,
    name: tier.name || `T${tier.tier}`,
    text: tier.text,
    rolledText: renderRolledText(tier.text, rolledValues),
    valueRanges: structuredClone(tier.values ?? []),
    rolledValues,
    displayTags: structuredClone(tier.displayTags?.length ? tier.displayTags : family.displayTags),
    weight: Number(tier.weights?.[base.itemClass]) || 0
  }
}

function matchBaseImplicits(base, implicitLines, initialRng, targetLang = 'zh-CN') {
  const rolled = rollBaseEntries(base.implicitModifiers ?? [], initialRng)
  if (!implicitLines.length || !rolled.length) return { baseImplicits: rolled, unmatchedImplicits: implicitLines }

  const remaining = [...implicitLines]
  const matched = []
  for (const def of rolled) {
    const idx = remaining.findIndex((line) => lineMatchesBaseImplicitDef(line, def, targetLang))
    if (idx >= 0) {
      const rawLine = remaining.splice(idx, 1)[0]
      const nums = extractNumbers(rawLine)
      const values = def.valueRanges.length === nums.length
        ? nums
        : def.valueRanges.map((range, i) => nums[i] ?? def.rolledValues[i] ?? range.min)
      matched.push({
        ...def,
        rolledValues: values,
        rolledText: renderRangeText(def.text, values)
      })
    } else {
      matched.push(def)
    }
  }
  return { baseImplicits: matched, unmatchedImplicits: remaining }
}

function extractPlainClipboardSections(normalizedText, base, dataset, parsed, { rarity, isSynthesised, pobHints, catalystAmount = 0 }) {
  const sections = splitClipboardSections(normalizedText)
  if (!sections.length) return null

  const ilvlSectionIdx = sections.findIndex((sec) =>
    sec.some((line) => /^(?:物品等级|物品等級|Item Level)\s*[:：]/i.test(line))
  )
  // If there is no Item Level line, fall back to parser output to avoid accidentally stripping header lines
  if (ilvlSectionIdx < 0) return null

  const targetLang = dataset?.manifest?.locale || 'zh-CN'
  const baseImplicitDefs = base?.implicitModifiers ?? []
  const postSections = sections.slice(ilvlSectionIdx + 1)

  const enchantLines = []
  const implicitEntries = []
  const untaggedModSections = []

  const index = getBridgeIndex(dataset)

  const candidateMatchesBaseLoosely = (candidate) => {
    if (!candidate?.modifier) return false
    const { modifier } = candidate
    if (candidate.kind === 'crafted') {
      return craftedOptionMatchesBase(candidate.option, base) && (
        !modifier.itemClasses?.length ||
        modifierMatchesBase(modifier, base, { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] })
      )
    }
    return modifierMatchesBase(modifier, base, {
      kind: modifier.influences?.length ? 'influenced' : 'normal',
      influences: modifier.influences ?? [],
      fracturedTierId: null,
      implicits: []
    })
  }

  const sectionMatchesImplicitCatalog = (lines) => {
    if (!lines.length) return false
    // P2-2: Check explicit suffixes on raw lines BEFORE stripModifierTagSuffix removes them
    if (lines.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line))) return false
    const cleanLines = lines.map(stripModifierTagSuffix).filter(Boolean)
    if (!cleanLines.length) return false
    const matchesBase = baseImplicitDefs.length > 0 && cleanLines.every((line) =>
      baseImplicitDefs.some((def) => lineMatchesBaseImplicitDef(line, def, targetLang))
    )
    if (matchesBase) return true
    const hasEldritchInf = (parsed.influences ?? []).includes('searing-exarch') || (parsed.influences ?? []).includes('eater-of-worlds')
    const matchesEldritch = cleanLines.every((line) => Boolean(matchEldritchImplicit(dataset, base, line, null)))
    if (matchesEldritch && (hasEldritchInf || cleanLines.length <= 2)) return true
    if (parsed.isCorrupted && cleanLines.every((line) => Boolean(matchVaalImplicit(dataset, base, line)))) return true
    return false
  }

  // P2-1 & P2-A: Strict check for an unmodified base's own implicit section (exact template + catalyst-aware in-range values)
  const sectionStrictlyMatchesBaseImplicits = (lines) => {
    if (!lines.length || parsed.isCorrupted || isSynthesised || !baseImplicitDefs.length) return false
    if (lines.length > baseImplicitDefs.length) return false
    if (lines.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line))) return false
    const cleanLines = lines.map(stripModifierTagSuffix).filter(Boolean)
    if (!cleanLines.length) return false
    return cleanLines.every((line) => baseImplicitDefs.some((def) => {
      if (!lineMatchesBaseImplicitDef(line, def, targetLang)) return false
      const nums = extractNumbers(line)
      return valueFitsRanges(nums, def.values ?? [], catalystAmount).exact
    }))
  }

  // Count how many lines in a section match explicit/crafted modifiers legal for THIS base
  const countExplicitCatalogHits = (lines) => {
    if (!lines.length) return 0
    const cleanLines = lines.map(stripModifierTagSuffix).filter(Boolean)
    const hasBaseHit = (text) => (
      lookupTemplateCandidates(index.tierByTemplate, index.tierByCompact, text, targetLang).candidates.some(candidateMatchesBaseLoosely) ||
      lookupTemplateCandidates(index.craftedByTemplate, index.craftedByCompact, text, targetLang).candidates.some(candidateMatchesBaseLoosely)
    )
    let hits = 0
    for (let i = 0; i < cleanLines.length; i += 1) {
      const line = cleanLines[i]
      if (matchBenchMetaCraft(line)) { hits += 1; continue }
      if (hasBaseHit(line)) {
        hits += 1
        continue
      }
      if (i + 1 < cleanLines.length) {
        const pair = `${line}\n${cleanLines[i + 1]}`
        if (hasBaseHit(pair)) {
          hits += 2
          i += 1
        }
      }
    }
    return hits
  }

  const isPlainNonAffixBannerSection = (lines) => {
    if (!lines.length) return false
    if (lines.some((line) => /\((?:crafted|fractured|implicit|enchant)\)\s*$/i.test(line))) return false
    // Never silently drop a section containing numeric values or beast aspect phrasing
    if (lines.some((line) => /\d/.test(line) || /猫之势|鸟之势|蟹之势|蛛之势|Aspect of the/i.test(line))) return false
    return countExplicitCatalogHits(lines) === 0 && !sectionMatchesImplicitCatalog(lines)
  }

  for (const rawSection of postSections) {
    const filtered = rawSection.filter((line) => !isClipboardMetadataOrStateLine(line))
    if (!filtered.length) continue

    if (isPlainEnchantSection(filtered)) {
      for (const line of filtered) {
        const cleaned = stripModifierTagSuffix(line)
        if (cleaned) enchantLines.push(cleaned)
      }
      continue
    }

    if (filtered.every((line) => /\(implicit\)\s*$/i.test(line))) {
      for (const line of filtered) {
        const cleaned = stripModifierTagSuffix(line)
        if (cleaned) {
          implicitEntries.push({
            text: cleaned,
            sourceSubtype: pobHints.implicitHints.get(cleaned) || null
          })
        }
      }
      continue
    }

    untaggedModSections.push(filtered)
  }

  // P1-A / P1-2: Drop unknown trailing non-affix note/league-banner sections ONLY when:
  // 1) `tail` is strictly non-numeric non-affix banner text (`isPlainNonAffixBannerSection`), AND
  // 2) `prev` is unmistakably the real explicit affix block (never a base/corrupted/eldritch implicit section).
  while (untaggedModSections.length >= 2) {
    const tail = untaggedModSections[untaggedModSections.length - 1]
    const prev = untaggedModSections[untaggedModSections.length - 2]
    if (!isPlainNonAffixBannerSection(tail)) break

    const prevHasExplicitTag = prev.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line))
    let prevIsGenuineExplicit = prevHasExplicitTag
    if (!prevIsGenuineExplicit && countExplicitCatalogHits(prev) > 0) {
      if (untaggedModSections.length === 2) {
        // With only 2 sections, never treat a matching implicit section (base/corrupted/eldritch) or sole synth implicit as explicit
        prevIsGenuineExplicit = !sectionMatchesImplicitCatalog(prev) && (!isSynthesised || implicitEntries.length > 0)
      } else {
        // With >= 3 sections, require an actual prior implicit section before `prev` so `[unknown enchant, base implicit, tail]` is never misclassified
        const priorSections = untaggedModSections.slice(0, -2)
        const hasPriorImplicit = implicitEntries.length > 0 || priorSections.some((sec) => (
          sectionMatchesImplicitCatalog(sec) ||
          (isSynthesised && sec.length <= 3 && !sec.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line)))
        ))
        prevIsGenuineExplicit = hasPriorImplicit && !sectionStrictlyMatchesBaseImplicits(prev)
      }
    }

    if (prevIsGenuineExplicit) {
      untaggedModSections.pop()
      continue
    }
    break
  }

  // Classify untagged post-ilvl modifier sections:
  // In POE plain Ctrl+C, explicit affixes are the final modifier section.
  // Earlier untagged sections are enchantments or implicits (e.g. CN plain Ctrl+C omits `(implicit)` suffix).
  let explicitSectionLines = []
  if (untaggedModSections.length >= 2) {
    const earlierSections = untaggedModSections.slice(0, -1)
    explicitSectionLines = [...untaggedModSections[untaggedModSections.length - 1]]

    for (const sec of earlierSections) {
      const hasExplicitTag = sec.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line))
      const matchesCatalogImplicit = !hasExplicitTag && sectionMatchesImplicitCatalog(sec)
      // P1-B: Synthesised items always have 1-3 implicit lines whose wording can overlap with explicit mods,
      // so allow the FIRST untagged earlier section (when implicitEntries is still empty) to be captured as synth implicit.
      const allowSynthImplicit = !hasExplicitTag && isSynthesised && implicitEntries.length === 0 && sec.length <= 3
      // For non-synthesised bases, only allow heuristic base-implicit fallback when no implicit has been captured yet
      // AND the section does not already match known explicit modifiers.
      const allowBaseFallbackImplicit = !hasExplicitTag &&
        implicitEntries.length === 0 &&
        countExplicitCatalogHits(sec) === 0 &&
        baseImplicitDefs.length > 0 &&
        sec.length <= 3
      if (matchesCatalogImplicit || allowSynthImplicit || allowBaseFallbackImplicit) {
        for (const line of sec) {
          const cleaned = stripModifierTagSuffix(line)
          if (cleaned) {
            implicitEntries.push({
              text: cleaned,
              sourceSubtype: pobHints.implicitHints.get(cleaned) || null
            })
          }
        }
      } else {
        // P1-1: Never prepend unknown earlier sections ahead of genuine explicit affixes
        explicitSectionLines = [...explicitSectionLines, ...sec]
      }
    }
  } else if (untaggedModSections.length === 1) {
    const onlySec = untaggedModSections[0]
    const hasExplicitTag = onlySec.some((line) => /\((?:crafted|fractured)\)\s*$/i.test(line))
    const isImplicitOnly = !hasExplicitTag && (
      ((rarity === 'normal' || parsed.isUnidentified) && (sectionMatchesImplicitCatalog(onlySec) || (isSynthesised && onlySec.length <= 3))) ||
      sectionStrictlyMatchesBaseImplicits(onlySec)
    )
    if (isImplicitOnly) {
      for (const line of onlySec) {
        const cleaned = stripModifierTagSuffix(line)
        if (cleaned) {
          implicitEntries.push({
            text: cleaned,
            sourceSubtype: pobHints.implicitHints.get(cleaned) || null
          })
        }
      }
    } else {
      explicitSectionLines = onlySec
    }
  }

  const explicitSpecs = []
  for (const rawLine of explicitSectionLines) {
    const isImplicitLine = /\(implicit\)\s*$/i.test(rawLine)
    const isEnchantLine = /\(enchant\)\s*$/i.test(rawLine)
    const isCraftedLine = /\(crafted\)\s*$/i.test(rawLine)
    const isFracturedLine = /\(fractured\)\s*$/i.test(rawLine)
    const cleaned = stripModifierTagSuffix(rawLine)
    if (!cleaned) continue
    if (isImplicitLine) {
      implicitEntries.push({ text: cleaned, sourceSubtype: pobHints.implicitHints.get(cleaned) || null })
      continue
    }
    if (isEnchantLine) {
      enchantLines.push(cleaned)
      continue
    }
    explicitSpecs.push({
      text: cleaned,
      lines: [cleaned],
      affixType: null,
      name: '',
      tier: 0,
      crafted: isCraftedLine,
      fractured: isFracturedLine,
      veiled: pobHints.veiledLines.has(cleaned) || /^(?:Veiled\s+(?:Prefix|Suffix)|未揭露的加密)/i.test(cleaned)
    })
  }

  return { enchantLines, implicitEntries, explicitSpecs }
}

function collectRawModifierSpecs(parsed, pobHints) {
  const specs = []
  const usedStructured = parsed.modifiers.some((mod) =>
    ['prefix', 'suffix', 'explicit', 'fractured', 'crafted', 'veiled'].includes(mod.type) && mod.affixType
  )

  if (usedStructured) {
    for (const mod of parsed.modifiers) {
      if (['prefix', 'suffix', 'explicit', 'fractured', 'crafted', 'veiled'].includes(mod.type)) {
        specs.push({
          text: mod.lines.join('\n'),
          lines: [...mod.lines],
          affixType: mod.affixType || (mod.type === 'prefix' || mod.type === 'suffix' ? mod.type : null),
          name: mod.name || '',
          tier: mod.tier || 0,
          crafted: mod.type === 'crafted',
          fractured: mod.type === 'fractured',
          veiled: mod.type === 'veiled'
        })
      }
    }
    return specs
  }

  // Plain Ctrl+C or PoB format: fractured mods from parsed.modifiers, explicitMods, craftedMods
  for (const mod of parsed.modifiers) {
    if (mod.type === 'fractured') {
      specs.push({
        text: mod.lines.join('\n'),
        lines: [...mod.lines],
        affixType: mod.affixType || null,
        name: mod.name || '',
        tier: mod.tier || 0,
        crafted: false,
        fractured: true,
        veiled: false
      })
    }
  }

  for (const line of parsed.explicitMods ?? []) {
    const trimmed = String(line || '').trim()
    if (!trimmed) continue
    specs.push({
      text: trimmed,
      lines: [trimmed],
      affixType: null,
      name: '',
      tier: 0,
      crafted: false,
      fractured: false,
      veiled: pobHints.veiledLines.has(trimmed) || /^(?:Veiled\s+(?:Prefix|Suffix)|未揭露的加密)/i.test(trimmed)
    })
  }

  for (const line of parsed.craftedMods ?? []) {
    const trimmed = String(line || '').trim()
    if (!trimmed) continue
    specs.push({
      text: trimmed,
      lines: [trimmed],
      affixType: null,
      name: '',
      tier: 0,
      crafted: true,
      fractured: false,
      veiled: false
    })
  }

  return specs
}

function restoreBaseDefences(base, parsed, quality, initialRng) {
  const initial = rollBaseEntriesWithDefencePercentile(base.baseStats ?? [], initialRng)
  const entries = initial.entries
  let percentile = initial.percentile

  if (parsed.baseDefencePercentileTrusted && Number.isFinite(parsed.baseDefencePercentile) && percentile != null) {
    const clamped = Math.max(0, Math.min(100, Math.round(parsed.baseDefencePercentile)))
    const ratio = clamped / 100
    entries.forEach((entry) => {
      if (!isBaseDefenceEntry(entry)) return
      entry.rolledValues = (entry.valueRanges ?? []).map((range) =>
        Math.round(Number(range.min) + (Number(range.max) - Number(range.min)) * ratio)
      )
      entry.rolledText = renderRangeText(entry.text, entry.rolledValues)
    })
    percentile = inferBaseDefencePercentile(entries)
  } else if (base.qualityType === 'armour' && percentile != null) {
    const qualityFactor = 1 + Math.max(0, quality) / 100
    const parsedByKind = {
      armour: parsed.armour,
      evasion: parsed.evasion,
      energyShield: parsed.energyShield,
      ward: parsed.ward
    }
    let updated = false
    entries.forEach((entry) => {
      if (!isBaseDefenceEntry(entry) || !entry.valueRanges?.length) return
      const label = String(entry.label || '')
      const kind = /护甲|Armour/i.test(label) ? 'armour'
        : /闪避|Evasion/i.test(label) ? 'evasion'
          : /能量护盾|Energy Shield/i.test(label) ? 'energyShield'
            : /结界|Ward/i.test(label) ? 'ward' : null
      const observed = kind ? parsedByKind[kind] : 0
      if (!observed) return
      const range = entry.valueRanges[0]
      const est = Math.round(observed / qualityFactor)
      if (est >= Number(range.min) && est <= Number(range.max)) {
        entry.rolledValues = [est]
        entry.rolledText = renderRangeText(entry.text, entry.rolledValues)
        updated = true
      }
    })
    if (updated) percentile = inferBaseDefencePercentile(entries)
  }

  return { entries, percentile }
}

export function parseClipboardToManualSession(dataset, rawText, options = {}) {
  const sourceText = recoverGbkSignedCharMojibake(String(rawText ?? ''))
  assertSupportedPoe1ItemText(sourceText)
  const { normalizedText, pobHints } = preprocessClipboardText(sourceText)
  const parsed = parseItemInfo(normalizedText)
  if (!parsed) {
    throw createCraftingValidationError('无法解析剪贴板文本：请粘贴完整的流放之路装备 Ctrl+C 文本或 PoB 物品文本')
  }

  const rarity = mapRarity(parsed.rarity)
  if (!rarity) {
    throw createCraftingValidationError(`暂不支持导入「${parsed.rarity || '未知'}」稀有度物品，请粘贴普通、魔法或稀有装备`)
  }

  assertCraftableCategory(parsed)

  const base = resolveBaseItem(dataset, parsed, normalizedText)
  if (!base) {
    throw createCraftingValidationError(`未在当前数据集中找到底材「${parsed.baseName || parsed.name || '未知'}」`)
  }
  if (/Flask$/i.test(base.itemClass || '') || base.category === '药剂') {
    throw createCraftingValidationError('暂不支持在装备做装模拟器中导入药剂底材（仅支持装备、珠宝与星团珠宝）')
  }

  const warnings = []
  let itemLevel = Number(parsed.level) || 0
  if (!itemLevel) {
    itemLevel = Math.max(base.requiredLevel, Number(options.fallbackItemLevel) || 84)
    warnings.push(`未检测到物品等级，已默认设为 ${itemLevel}`)
  } else if (itemLevel < base.requiredLevel) {
    warnings.push(`物品等级 ${itemLevel} 低于底材需求 ${base.requiredLevel}，已自动调整为 ${base.requiredLevel}`)
    itemLevel = base.requiredLevel
  }
  itemLevel = Math.max(base.requiredLevel, Math.min(100, Math.trunc(itemLevel)))

  const seed = (Number(options.seed) >>> 0) || (Date.now() >>> 0) || 1
  const initialRng = createSeededRng(seed ^ 0x9e3779b9)

  const quality = Math.max(0, Math.min(200, Math.trunc(Number(parsed.quality) || 0)))
  const catalystType = parsed.alternateQuality ? mapCatalystQualifier(parsed.alternateQuality.qualifier) : null
  const catalystAmount = catalystType ? Math.max(0, Math.min(20, Math.trunc(Number(parsed.alternateQuality.value) || 0))) : 0
  const catalystQuality = catalystType && catalystAmount > 0 ? { type: catalystType, amount: catalystAmount } : { type: null, amount: 0 }

  const classicInfluences = [...new Set((parsed.influences ?? []).filter((inf) => CLASSIC_INFLUENCES.has(inf)))].slice(0, 2)
  const isSynthesised = (parsed.influences ?? []).includes('synthesised')
    || /^(?:Synthesised\s|忆境\s|追憶之\s)/i.test(sourceText)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'

  const hasStructuredHeaders = (parsed.modifiers ?? []).some((mod) =>
    ['prefix', 'suffix', 'explicit', 'fractured', 'crafted', 'veiled', 'implicit', 'base'].includes(mod.type) &&
    (mod.affixType || mod.name || mod.tier > 0 || mod.sourceSubtype)
  )
  const plainSections = (!hasStructuredHeaders && !pobHints.hasImplicitsHeader)
    ? extractPlainClipboardSections(normalizedText, base, dataset, parsed, { rarity, isSynthesised, pobHints, catalystAmount })
    : null

  // Enchantments
  const enchantLines = plainSections
    ? plainSections.enchantLines
    : (parsed.modifiers ?? [])
      .filter((mod) => mod.type === 'enchant')
      .flatMap((mod) => mod.lines)
      .filter(Boolean)
  const qualityEffect = enchantLines.join('；')
  const enchanted = enchantLines.length > 0

  // Implicits: classify into eldritch, vaal, synthesised, or base implicits
  const eldritchImplicits = { exarch: null, eater: null }
  let vaalImplicit = null
  const regularImplicitLines = []

  const structuredImplicits = (parsed.modifiers ?? []).filter((mod) => mod.type === 'implicit' || mod.type === 'base')
  const implicitEntries = plainSections
    ? plainSections.implicitEntries
    : structuredImplicits.length
      ? structuredImplicits.map((mod) => ({
          text: mod.lines.join('\n'),
          sourceSubtype: mod.sourceSubtype || pobHints.implicitHints.get(mod.lines.join('\n')) || null
        }))
      : (parsed.implicitMods ?? []).map((line) => ({
          text: line,
          sourceSubtype: pobHints.implicitHints.get(line) || null
        }))

  for (const imp of implicitEntries) {
    if (imp.sourceSubtype === 'searing-exarch' || imp.sourceSubtype === 'exarch') {
      const matched = matchEldritchImplicit(dataset, base, imp.text, 'exarch')
      if (matched) { eldritchImplicits.exarch = matched; continue }
    }
    if (imp.sourceSubtype === 'eater-of-worlds' || imp.sourceSubtype === 'eater') {
      const matched = matchEldritchImplicit(dataset, base, imp.text, 'eater')
      if (matched) { eldritchImplicits.eater = matched; continue }
    }
    if (imp.sourceSubtype === 'corrupted' || imp.sourceSubtype === 'vaal') {
      const matched = matchVaalImplicit(dataset, base, imp.text)
      if (matched) { vaalImplicit = matched; continue }
    }
    // Heuristic detection if influence markers exist without detailed headers
    if (!eldritchImplicits.exarch && (parsed.influences ?? []).includes('searing-exarch')) {
      const matched = matchEldritchImplicit(dataset, base, imp.text, 'exarch')
      if (matched) { eldritchImplicits.exarch = matched; continue }
    }
    if (!eldritchImplicits.eater && (parsed.influences ?? []).includes('eater-of-worlds')) {
      const matched = matchEldritchImplicit(dataset, base, imp.text, 'eater')
      if (matched) { eldritchImplicits.eater = matched; continue }
    }
    if (parsed.isCorrupted && !vaalImplicit && !isSynthesised) {
      const matchesBase = (base.implicitModifiers ?? []).some((def) => lineMatchesBaseImplicitDef(imp.text, def, targetLang))
      if (!matchesBase) {
        const matched = matchVaalImplicit(dataset, base, imp.text)
        if (matched) { vaalImplicit = matched; continue }
      }
    }
    regularImplicitLines.push(imp.text)
  }

  const hasEldritch = Boolean(eldritchImplicits.exarch || eldritchImplicits.eater)
  let baseImplicits = []
  let customImplicits = []

  if (isSynthesised) {
    customImplicits = [...regularImplicitLines]
    baseImplicits = []
  } else if (hasEldritch) {
    baseImplicits = []
    customImplicits = []
  } else if (vaalImplicit) {
    baseImplicits = []
    customImplicits = []
  } else {
    const matchedBaseImps = matchBaseImplicits(base, regularImplicitLines, initialRng, targetLang)
    baseImplicits = matchedBaseImps.baseImplicits
    if (matchedBaseImps.unmatchedImplicits.length) {
      customImplicits = matchedBaseImps.unmatchedImplicits
    }
  }

  // Initial variant for modifier matching context
  const initialVariantKind = classicInfluences.length
    ? 'influenced'
    : isSynthesised
      ? 'synthesized'
      : hasEldritch
        ? 'eldritch'
        : 'normal'
  const matchVariant = {
    kind: initialVariantKind,
    influences: classicInfluences,
    fracturedTierId: null,
    implicits: isSynthesised ? customImplicits : []
  }

  // Parse explicit / crafted / fractured affixes
  const rawSpecs = plainSections ? plainSections.explicitSpecs : collectRawModifierSpecs(parsed, pobHints)
  const prefixes = []
  const suffixes = []
  const usedGroupIds = new Set()
  const unmappedLines = []
  let matchedCount = 0
  let unmappedCounter = 0

  const placeAffix = (affix, isUnmapped = false) => {
    const maxP = base.maxAffixes.prefix
    const maxS = base.maxAffixes.suffix
    let targetType = affix.affixType
    if (!targetType) {
      targetType = prefixes.length < maxP ? 'prefix' : 'suffix'
    }
    const targetList = targetType === 'prefix' ? prefixes : suffixes
    const targetLimit = targetType === 'prefix' ? maxP : maxS
    if (targetList.length < targetLimit) {
      affix.affixType = targetType
      targetList.push(affix)
      if (!isUnmapped && affix.groupId) usedGroupIds.add(`${targetType}:${affix.groupId}`)
      return true
    }
    // Overflow fallback for unmapped affixes whose side wasn't known
    if (isUnmapped) {
      const altType = targetType === 'prefix' ? 'suffix' : 'prefix'
      const altList = altType === 'prefix' ? prefixes : suffixes
      const altLimit = altType === 'prefix' ? maxP : maxS
      if (altList.length < altLimit) {
        affix.affixType = altType
        altList.push(affix)
        return true
      }
    }
    warnings.push(`词缀槽位已满，未能容纳词缀：${affix.rolledText || affix.text}`)
    return false
  }

  for (let i = 0; i < rawSpecs.length; i += 1) {
    const spec = rawSpecs[i]

    // P2-4 FIX: Try combining adjacent single lines into a 2-line hybrid / veiled modifier first
    // (works whether affixType is unknown OR both lines share the same side!)
    if (
      spec.lines.length === 1 &&
      i + 1 < rawSpecs.length &&
      rawSpecs[i + 1].lines.length === 1 &&
      spec.crafted === rawSpecs[i + 1].crafted &&
      spec.fractured === rawSpecs[i + 1].fractured &&
      spec.affixType === rawSpecs[i + 1].affixType
    ) {
      const combinedSpec = {
        ...spec,
        veiled: Boolean(spec.veiled || rawSpecs[i + 1].veiled),
        text: `${spec.text}\n${rawSpecs[i + 1].text}`,
        lines: [spec.text, rawSpecs[i + 1].text]
      }
      const hybridMatch = matchAffixCandidate(dataset, base, itemLevel, matchVariant, combinedSpec, catalystAmount, usedGroupIds)
      if (hybridMatch) {
        if (placeAffix(hybridMatch, false)) matchedCount += 1
        i += 1
        continue
      }
    }

    const matched = matchAffixCandidate(dataset, base, itemLevel, matchVariant, spec, catalystAmount, usedGroupIds)
    if (matched) {
      if (placeAffix(matched, false)) matchedCount += 1
      continue
    }

    // Preserve unmapped affix in a real prefix/suffix slot!
    unmappedCounter += 1
    const fallbackType = spec.affixType || (prefixes.length < base.maxAffixes.prefix ? 'prefix' : 'suffix')
    const unmapped = createUnmappedAffix(spec, fallbackType, unmappedCounter)
    if (placeAffix(unmapped, true)) {
      unmappedLines.push({
        text: unmapped.rolledText,
        affixType: unmapped.affixType,
        crafted: Boolean(spec.crafted),
        fractured: Boolean(spec.fractured),
        reason: '当前词缀池中未找到精确匹配模板，已作为只读占位词缀保留'
      })
    }
  }

  // Finalize variant (check fractured affix)
  const firstFractured = [...prefixes, ...suffixes].find((affix) => affix.fractured)
  let variant = normalizeVariant(matchVariant)
  if (firstFractured && variant.kind === 'normal' && base.allowedVariants.includes('fractured')) {
    variant = normalizeVariant({
      kind: 'fractured',
      influences: [],
      fracturedTierId: firstFractured.tierId,
      implicits: []
    })
  }

  // Sockets & links
  const parsedSockets = parseSocketsAndLinks(parsed.sockets, base.socketLimit, warnings)

  // Base stats & defence percentile
  const baseDefence = restoreBaseDefences(base, parsed, quality, initialRng)

  // Ensure rarity matches affix counts if needed (accounting for experimental Heist bases like Cogwork/Geodesic Ring)
  const magicAffixDelta = (patterns) => {
    const sources = [
      (baseImplicits ?? []).map((entry) => String(entry?.rolledText || entry?.text || '')).join('\n'),
      (base.implicitModifiers ?? []).map((entry) => String(entry?.text || '')).join('\n')
    ]
    for (const text of sources) {
      if (!text) continue
      for (const re of patterns) {
        const match = text.match(re)
        if (match) return Number(match[1]) || 0
      }
    }
    return 0
  }
  const magicPrefixLimit = Math.max(0, 1 + magicAffixDelta([
    /允许的前缀\s*([+-]?\d+)/u,
    /允許的前綴\s*([+-]?\d+)/u,
    /([+-]?\d+)\s+Prefix\s+Modifiers?\s+allowed/i
  ]))
  const magicSuffixLimit = Math.max(0, 1 + magicAffixDelta([
    /允许的后缀\s*([+-]?\d+)/u,
    /允許的後綴\s*([+-]?\d+)/u,
    /([+-]?\d+)\s+Suffix\s+Modifiers?\s+allowed/i
  ]))
  const fitsMagicLimits = prefixes.length <= magicPrefixLimit &&
    suffixes.length <= magicSuffixLimit &&
    prefixes.length + suffixes.length <= 2
  let effectiveRarity = rarity
  if (effectiveRarity === 'normal' && (prefixes.length || suffixes.length)) effectiveRarity = fitsMagicLimits ? 'magic' : 'rare'
  if (effectiveRarity === 'magic' && !fitsMagicLimits) effectiveRarity = 'rare'

  const rawState = {
    rarity: effectiveRarity,
    corrupted: Boolean(parsed.isCorrupted),
    mirrored: Boolean(parsed.isMirrored),
    enchanted,
    split: Boolean(parsed.isSplit),
    quality,
    catalystQuality,
    baseDefencePercentile: baseDefence.percentile,
    baseStats: baseDefence.entries,
    baseImplicits,
    sockets: parsedSockets.sockets,
    links: parsedSockets.links,
    prefixes,
    suffixes,
    influences: classicInfluences,
    implicits: customImplicits,
    eldritchImplicits,
    vaalImplicit,
    corruptionOutcome: null,
    corruptionReplacedImplicit: null,
    qualityEffect,
    meta: { prefixesLocked: false, suffixesLocked: false, cannotRollAttack: false, cannotRollCaster: false, multimod: false }
  }

  const normalizedState = rebuildMetaState(normalizeCraftState(rawState))

  // Re-attach `unmapped: true` and `requiredLevel` metadata preserved across normalization
  const restoreExtraFields = (targetList, sourceList) => {
    targetList.forEach((entry, idx) => {
      const src = sourceList[idx]
      if (!src) return
      if (src.unmapped || entry.source === 'unmapped') entry.unmapped = true
      if (Number.isFinite(src.requiredLevel)) entry.requiredLevel = src.requiredLevel
    })
  }
  restoreExtraFields(normalizedState.prefixes, prefixes)
  restoreExtraFields(normalizedState.suffixes, suffixes)

  const session = {
    baseId: base.id,
    base: {
      id: base.id,
      name: base.name,
      displayName: base.displayName,
      itemClass: base.itemClass,
      categoryPath: base.categoryPath,
      maxAffixes: base.maxAffixes,
      requiredLevel: base.requiredLevel,
      requirements: base.requirements,
      qualityType: base.qualityType,
      socketLimit: base.socketLimit
    },
    itemLevel,
    variant,
    initialVariant: structuredClone(variant),
    seed,
    rngState: seed,
    state: structuredClone(normalizedState),
    initialState: structuredClone(normalizedState),
    awakenerDonor: null,
    initialAwakenerDonor: null,
    activeItemId: `item:${seed.toString(16)}:0`,
    pendingSplitResults: [],
    imprint: null,
    foreseeing: false,
    beastLevel: 83,
    history: [],
    future: []
  }

  const computedStats = computeItemDisplayStats(session.state, session.base, { dataset })

  return {
    session,
    computedStats,
    diagnostics: {
      language: parsed.itemTextLanguage,
      matchedCount,
      unmappedCount: unmappedLines.length,
      unmappedLines,
      warnings,
      baseName: base.displayName || base.name,
      itemClass: base.itemClass,
      rarity: effectiveRarity
    }
  }
}

function formatSocketsForExport(sockets = [], links = []) {
  if (!sockets.length) return ''
  const colorById = new Map(sockets.map((socket) => [socket.id, socket.color]))
  const groups = links.length ? links : sockets.map((socket) => [socket.id])
  return groups
    .map((group) => group.map((id) => colorById.get(id)).filter(Boolean).join('-'))
    .filter(Boolean)
    .join(' ')
}

export function exportSessionToItemText(session, computedStats = null, options = {}) {
  if (!session?.state || !session?.base) {
    throw new Error('缺少有效的做装会话数据，无法导出物品文本')
  }
  const { state, base } = session
  const stats = computedStats ?? computeItemDisplayStats(state, base, { dataset: options.dataset })
  const sections = []

  // Header section
  const header = []
  const itemClassLabel = ITEM_CLASS_EXPORT_NAMES[base.itemClass] || base.itemClass
  header.push(`Item Class: ${itemClassLabel}`)
  const rarityTitle = ({ normal: 'Normal', magic: 'Magic', rare: 'Rare' })[state.rarity] || 'Rare'
  header.push(`Rarity: ${rarityTitle}`)
  const baseName = base.name || base.displayName
  if (state.rarity === 'rare') {
    header.push(options.itemName || 'Crafted Item')
    header.push(baseName)
  } else {
    header.push(baseName)
  }
  sections.push(header)

  // Properties section (Quality & computed weapon/armour panel stats)
  const propLines = []
  if (state.quality > 0 && base.qualityType !== 'none') {
    propLines.push(`Quality: +${state.quality}% (augmented)`)
  }
  if (state.catalystQuality?.type && state.catalystQuality?.amount > 0) {
    const qualifier = CATALYST_EXPORT_QUALIFIERS[state.catalystQuality.type] || `${CATALYST_LABELS[state.catalystQuality.type] || state.catalystQuality.type} Modifiers`
    propLines.push(`Quality (${qualifier}): +${state.catalystQuality.amount}% (augmented)`)
  }

  for (const stat of stats.stats ?? []) {
    const augSuffix = stat.augmented ? ' (augmented)' : ''
    if (stat.kind === 'weapon-physical') {
      propLines.push(`Physical Damage: ${stat.values[0]}-${stat.values[1]}${augSuffix}`)
    } else if (stat.kind === 'weapon-elemental') {
      const segText = (stat.segments ?? []).map((seg) => `${seg.min}-${seg.max} (augmented)`).join(', ')
      if (segText) propLines.push(`Elemental Damage: ${segText}`)
    } else if (stat.kind === 'weapon-chaos') {
      propLines.push(`Chaos Damage: ${stat.values[0]}-${stat.values[1]} (augmented)`)
    } else if (stat.kind === 'weapon-crit') {
      propLines.push(`Critical Strike Chance: ${stat.displayText}${augSuffix}`)
    } else if (stat.kind === 'weapon-aps') {
      propLines.push(`Attacks per Second: ${stat.displayText}${augSuffix}`)
    } else if (stat.id === 'armour') {
      propLines.push(`Armour: ${stat.values[0]}${augSuffix}`)
    } else if (stat.id === 'evasion') {
      propLines.push(`Evasion Rating: ${stat.values[0]}${augSuffix}`)
    } else if (stat.id === 'energyShield') {
      propLines.push(`Energy Shield: ${stat.values[0]}${augSuffix}`)
    } else if (stat.id === 'ward') {
      propLines.push(`Ward: ${stat.values[0]}${augSuffix}`)
    } else if (stat.label && stat.displayText) {
      propLines.push(`${stat.label}: ${stat.displayText}${augSuffix}`)
    }
  }
  if (propLines.length) sections.push(propLines)

  // Requirements section
  const reqs = stats.requirements
  if (reqs) {
    const reqLines = ['Requirements:', `Level: ${reqs.level}`]
    if (reqs.strength > 0) reqLines.push(`Str: ${reqs.strength}`)
    if (reqs.dexterity > 0) reqLines.push(`Dex: ${reqs.dexterity}`)
    if (reqs.intelligence > 0) reqLines.push(`Int: ${reqs.intelligence}`)
    sections.push(reqLines)
  }

  // Sockets section
  const socketsText = formatSocketsForExport(state.sockets, state.links)
  if (socketsText) {
    sections.push([`Sockets: ${socketsText}`])
  }

  // Item Level section
  sections.push([`Item Level: ${session.itemLevel}`])

  // Enchantment section
  if (state.qualityEffect) {
    sections.push([`{enchant}${state.qualityEffect}`])
  }

  // Implicits section (PoB Implicits: N compatible)
  const implicitExportLines = []
  if (state.eldritchImplicits?.exarch) {
    const text = state.eldritchImplicits.exarch.rolledText || state.eldritchImplicits.exarch.text
    for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      implicitExportLines.push(`{exarch}${line}`)
    }
  }
  if (state.eldritchImplicits?.eater) {
    const text = state.eldritchImplicits.eater.rolledText || state.eldritchImplicits.eater.text
    for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      implicitExportLines.push(`{eater}${line}`)
    }
  }
  if (state.vaalImplicit) {
    const text = state.vaalImplicit.rolledText || state.vaalImplicit.text
    for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      implicitExportLines.push(`{corrupted}${line}`)
    }
  }
  if (!state.eldritchImplicits?.exarch && !state.eldritchImplicits?.eater && !state.vaalImplicit) {
    for (const entry of state.baseImplicits ?? []) {
      const text = entry.rolledText || entry.text
      for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        implicitExportLines.push(line)
      }
    }
    for (const text of state.implicits ?? []) {
      for (const line of String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        implicitExportLines.push(line)
      }
    }
  }

  sections.push([`Implicits: ${implicitExportLines.length}`, ...implicitExportLines])

  // Explicit affixes section
  const explicitLines = []
  const allAffixes = [...(state.prefixes ?? []), ...(state.suffixes ?? [])]
  const exportLocale = options.dataset?.manifest?.locale || 'zh-CN'
  for (const affix of allAffixes) {
    const rawText = affix.veiled
      ? (affix.affixType === 'prefix' ? 'Veiled Prefix' : 'Veiled Suffix')
      : (exportLocale === 'en' && affix.metaCraft && BENCH_META_EXPORT_EN[affix.modifierId])
        ? BENCH_META_EXPORT_EN[affix.modifierId]
        : (affix.rolledText || affix.text || affix.name)
    const tagPrefix = affix.fractured
      ? '{fractured}'
      : affix.source === 'crafted'
        ? '{crafted}'
        : affix.veiled
          ? '{veiled}'
          : ''
    for (const line of String(rawText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      explicitLines.push(`${tagPrefix}${line}`)
    }
  }
  if (explicitLines.length) {
    sections.push(explicitLines)
  }

  // Footer section (influences & state flags)
  const footerLines = []
  for (const influence of state.influences ?? []) {
    if (INFLUENCE_EXPORT_LINES[influence]) footerLines.push(INFLUENCE_EXPORT_LINES[influence])
  }
  if (state.eldritchImplicits?.exarch) footerLines.push('Searing Exarch Item')
  if (state.eldritchImplicits?.eater) footerLines.push('Eater of Worlds Item')
  if (session.variant?.kind === 'synthesized') footerLines.push('Synthesised Item')
  if (session.variant?.kind === 'fractured' || allAffixes.some((affix) => affix.fractured)) footerLines.push('Fractured Item')
  if (state.split) footerLines.push('Split')
  if (state.mirrored) footerLines.push('Mirrored')
  if (state.corrupted) footerLines.push('Corrupted')
  if (footerLines.length) {
    sections.push(footerLines)
  }

  return sections.map((lines) => lines.join('\n')).join('\n--------\n')
}
