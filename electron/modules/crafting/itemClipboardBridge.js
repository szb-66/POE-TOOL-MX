import { parseItemInfo } from '../item/parser.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { BENCH_META_CRAFTS, rebuildMetaState, renderRolledText } from './actionProviders.js'
import { CATALYST_LABELS, catalysedValue, inferCatalystDisplayTags } from './catalystRules.js'
import { translateAffixPattern } from './crossServerMap.js'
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
import { normalizeCraftState } from './model.js'
import { modifierMatchesBase, craftedOptionMatchesBase } from './variantRules.js'

const CLASSIC_INFLUENCES = new Set(['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'])

const CATEGORY_TO_ITEM_CLASSES = Object.freeze({
  胸甲: ['BodyArmour'],
  头部: ['Helmet'],
  手套: ['Gloves'],
  鞋子: ['Boots'],
  盾牌: ['Shield'],
  戒指: ['Ring'],
  护身符: ['Amulet'],
  腰带: ['Belt'],
  箭袋: ['Quiver'],
  爪: ['Claw'],
  匕首: ['Dagger', 'RuneDagger'],
  符文匕首: ['RuneDagger', 'Dagger'],
  法杖: ['Wand'],
  单手剑: ['OneHandSword', 'ThrustingOneHandSword'],
  细剑: ['ThrustingOneHandSword', 'OneHandSword'],
  单手斧: ['OneHandAxe'],
  单手锤: ['OneHandMace'],
  权杖: ['Sceptre'],
  弓: ['Bow'],
  长杖: ['Staff', 'Warstaff'],
  战杖: ['Warstaff', 'Staff'],
  双手剑: ['TwoHandSword'],
  双手斧: ['TwoHandAxe'],
  双手锤: ['TwoHandMace'],
  珠宝: ['Jewel'],
  深渊珠宝: ['AbyssJewel'],
  星团珠宝: ['Jewel']
})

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

function getBridgeIndex(dataset) {
  let index = datasetCache.get(dataset)
  if (index) return index

  const basesByLower = new Map()
  const basesSortedByLength = []
  for (const base of dataset?.bases ?? []) {
    const names = new Set([base.name, base.displayName].filter(Boolean))
    for (const name of names) {
      const key = name.trim().toLowerCase()
      if (!basesByLower.has(key)) basesByLower.set(key, [])
      basesByLower.get(key).push(base)
      basesSortedByLength.push({ base, name, lower: key, length: name.length })
    }
  }
  basesSortedByLength.sort((a, b) => b.length - a.length)

  const tierByTemplate = new Map()
  const craftedByTemplate = new Map()
  const addEntry = (map, key, value) => {
    if (!key) return
    let bucket = map.get(key)
    if (!bucket) { bucket = []; map.set(key, bucket) }
    bucket.push(value)
  }

  for (const modifier of dataset?.modifiers ?? []) {
    for (const tier of modifier.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addEntry(tierByTemplate, tpl, { modifier, tier, kind: 'tier' })
      // For multi-line mods, also index reversed line order for resilience
      if (tpl.includes('\n')) {
        const reversed = tpl.split('\n').reverse().join('\n')
        if (reversed !== tpl) addEntry(tierByTemplate, reversed, { modifier, tier, kind: 'tier', reversed: true })
      }
    }
    for (const option of modifier.craftedOptions ?? []) {
      const tpl = normalizeTemplate(option.text, true)
      addEntry(craftedByTemplate, tpl, { modifier, option, kind: 'crafted' })
      if (tpl.includes('\n')) {
        const reversed = tpl.split('\n').reverse().join('\n')
        if (reversed !== tpl) addEntry(craftedByTemplate, reversed, { modifier, option, kind: 'crafted', reversed: true })
      }
    }
  }

  const eldritchByTemplate = new Map()
  for (const family of dataset?.eldritchImplicitFamilies ?? []) {
    for (const tier of family.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addEntry(eldritchByTemplate, tpl, { family, tier })
    }
  }

  const vaalByTemplate = new Map()
  for (const family of dataset?.corruptedImplicitFamilies ?? []) {
    for (const tier of family.tiers ?? []) {
      const tpl = normalizeTemplate(tier.text, true)
      addEntry(vaalByTemplate, tpl, { family, tier })
    }
  }

  index = { basesByLower, basesSortedByLength, tierByTemplate, craftedByTemplate, eldritchByTemplate, vaalByTemplate }
  datasetCache.set(dataset, index)
  return index
}

function preprocessClipboardText(rawText) {
  const source = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!source) return { normalizedText: '', pobHints: { implicitHints: new Map(), veiledLines: new Set() } }

  const lines = source.split('\n')
  const hasItemClass = lines.some((line) => /^(?:Item Class|物品类别|物品种类|物品種類|物品類別)\s*[:：]/i.test(line.trim()))
  const hasEnRarity = lines.some((line) => /^Rarity\s*:/i.test(line.trim()))

  const out = []
  if (!hasItemClass && hasEnRarity) {
    out.push('Item Class: Unknown')
  }

  const implicitHints = new Map()
  const veiledLines = new Set()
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

  return { normalizedText: out.join('\n'), pobHints: { implicitHints, veiledLines } }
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

function resolveBaseItem(dataset, parsed) {
  const index = getBridgeIndex(dataset)
  const allowedClasses = CATEGORY_TO_ITEM_CLASSES[parsed.category] || null
  const pickPreferred = (candidates) => {
    if (!candidates?.length) return null
    if (allowedClasses) {
      const byClass = candidates.find((entry) => allowedClasses.includes(entry.itemClass))
      if (byClass) return byClass
    }
    return candidates[0]
  }

  const rawCandidates = [parsed.baseName, parsed.name]
    .filter(Boolean)
    .flatMap((text) => {
      const trimmed = String(text).trim()
      const stripped = stripItemNameBasePrefixes(trimmed)
      return stripped && stripped !== trimmed ? [trimmed, stripped] : [trimmed]
    })

  for (const candidate of rawCandidates) {
    const exact = pickPreferred(index.basesByLower.get(candidate.toLowerCase()))
    if (exact) return exact
  }

  // Fallback for magic items where name contains prefix/suffix around base name
  const searchStrings = rawCandidates.map((text) => text.toLowerCase())
  for (const text of searchStrings) {
    const isAscii = /^[a-z0-9\s'’-]+$/i.test(text)
    const matches = []
    for (const item of index.basesSortedByLength) {
      if (item.length < 2) continue
      if (isAscii) {
        const escaped = item.lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`).test(text)) {
          matches.push(item.base)
        }
      } else if (text.includes(item.lower)) {
        matches.push(item.base)
      }
      if (matches.length >= 6) break
    }
    const preferred = pickPreferred(matches)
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

function lookupTemplateCandidates(map, rawText, targetLanguage) {
  const directKey = normalizeTemplate(rawText, false)
  const direct = map.get(directKey)
  if (direct?.length) return { candidates: direct, usedTranslation: false }

  for (const alias of TWO_LINE_TEMPLATE_ALIASES) {
    if (alias.match.test(directKey)) {
      const aliased = map.get(alias.canonical)
      if (aliased?.length) return { candidates: aliased, usedTranslation: false }
    }
  }

  const translated = translateAffixPattern(rawText, targetLanguage)
  if (translated && translated !== rawText) {
    const altKey = normalizeTemplate(translated, true)
    const alt = map.get(altKey)
    if (alt?.length) return { candidates: alt, usedTranslation: true }
  }
  return { candidates: [], usedTranslation: false }
}

function matchAffixCandidate(dataset, base, itemLevel, variant, modSpec, catalystAmount) {
  const index = getBridgeIndex(dataset)
  const targetLang = dataset?.manifest?.locale || 'zh-CN'

  if (modSpec.crafted) {
    const metaMatch = matchBenchMetaCraft(modSpec.text)
    if (metaMatch) return metaMatch
  }

  const rawValues = extractNumbers(modSpec.text)
  const primaryMap = modSpec.crafted ? index.craftedByTemplate : index.tierByTemplate
  const secondaryMap = modSpec.crafted ? index.tierByTemplate : index.craftedByTemplate

  let { candidates } = lookupTemplateCandidates(primaryMap, modSpec.text, targetLang)
  if (!candidates.length && modSpec.crafted) {
    candidates = lookupTemplateCandidates(secondaryMap, modSpec.text, targetLang).candidates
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

    const fit = valueFitsRanges(values, tierObj.values ?? [], catalystAmount)
    let score = 0
    if (baseMatch) score += 200
    if (fit.exact) score += 150
    if (modSpec.affixType && modifier.affixType === modSpec.affixType) score += 100
    if (modSpec.crafted && candidate.kind === 'crafted') score += 90
    if (modSpec.veiled && modifier.source === 'veiled') score += 90
    if (!modSpec.crafted && !modSpec.veiled && modifier.source === 'natural') score += 40
    if (modSpec.name && tierObj.name && modSpec.name.toLowerCase() === tierObj.name.toLowerCase()) score += 120
    if (modSpec.tier && tierObj.tier === modSpec.tier) score += 80
    if ((tierObj.requiredLevel ?? 1) <= itemLevel) score += 30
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
  const { candidates } = lookupTemplateCandidates(index.eldritchByTemplate, text, targetLang)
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
  const { candidates } = lookupTemplateCandidates(index.vaalByTemplate, text, targetLang)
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

function matchBaseImplicits(base, implicitLines, initialRng) {
  const rolled = rollBaseEntries(base.implicitModifiers ?? [], initialRng)
  if (!implicitLines.length || !rolled.length) return { baseImplicits: rolled, unmatchedImplicits: implicitLines }

  const remaining = [...implicitLines]
  const matched = []
  for (const def of rolled) {
    const defTpl = normalizeTemplate(def.text, true)
    const idx = remaining.findIndex((line) => normalizeTemplate(line, false) === defTpl)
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
  assertSupportedPoe1ItemText(rawText)
  const { normalizedText, pobHints } = preprocessClipboardText(rawText)
  const parsed = parseItemInfo(normalizedText)
  if (!parsed) {
    throw new Error('无法解析剪贴板文本：请粘贴完整的流放之路装备 Ctrl+C 文本或 PoB 物品文本')
  }

  const rarity = mapRarity(parsed.rarity)
  if (!rarity) {
    throw new Error(`暂不支持导入「${parsed.rarity || '未知'}」稀有度物品，请粘贴普通、魔法或稀有装备`)
  }

  const base = resolveBaseItem(dataset, parsed)
  if (!base) {
    throw new Error(`未在当前数据集中找到底材「${parsed.baseName || parsed.name || '未知'}」`)
  }
  if (/Flask$/i.test(base.itemClass || '') || base.category === '药剂') {
    throw new Error('暂不支持在装备做装模拟器中导入药剂底材（仅支持装备、珠宝与星团珠宝）')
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
    || /^(?:Synthesised\s|忆境\s|追憶之\s)/i.test(String(rawText || ''))

  // Enchantments
  const enchantLines = (parsed.modifiers ?? [])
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
  const implicitEntries = structuredImplicits.length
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
      const matchesBase = (base.implicitModifiers ?? []).some((def) => normalizeTemplate(def.text, true) === normalizeTemplate(imp.text, false))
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
    const matchedBaseImps = matchBaseImplicits(base, regularImplicitLines, initialRng)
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
  const rawSpecs = collectRawModifierSpecs(parsed, pobHints)
  const prefixes = []
  const suffixes = []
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
      const hybridMatch = matchAffixCandidate(dataset, base, itemLevel, matchVariant, combinedSpec, catalystAmount)
      if (hybridMatch) {
        if (placeAffix(hybridMatch, false)) matchedCount += 1
        i += 1
        continue
      }
    }

    const matched = matchAffixCandidate(dataset, base, itemLevel, matchVariant, spec, catalystAmount)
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

  // Ensure rarity matches affix counts if needed
  let effectiveRarity = rarity
  if (effectiveRarity === 'normal' && (prefixes.length || suffixes.length)) effectiveRarity = prefixes.length <= 1 && suffixes.length <= 1 ? 'magic' : 'rare'
  if (effectiveRarity === 'magic' && (prefixes.length > 1 || suffixes.length > 1)) effectiveRarity = 'rare'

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
