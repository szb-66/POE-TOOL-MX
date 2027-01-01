import baseItemProfiles from './baseItemProfiles.json' with { type: 'json' }
import { stripDetailedNumericAnnotation, stripFixedValueAnnotation } from '../../../shared/itemModifierText.js'

const CJK_RE = /[\u3400-\u9fff]/u
const SPECIAL_IMPLICIT_HEADER_RE = /\b(?:Corruption|Corrupted|Searing Exarch|Eater of Worlds|Vestigial|Enchant(?:ment)?|Scourge)\b|腐化|瓦[尔爾]|已?[污汙]染|焚界|[灼卓]烙|灭界|滅界|吞噬|退化|[残殘]存|附魔|天[灾災]|[灾災][魇魘]/iu
const ENCHANT_HEADER_RE = /\bEnchant(?:ment)?\b|附魔/iu
const ENCHANT_SUFFIX_RE = /[（(](?:enchant|附魔)[）)]$/iu
const IMPLICIT_HEADER_RE = /\b(?:Implicit Modifier|Base)\b|基底(?:[属屬]性|[词詞][缀綴])|(?:[隐隱]式|固定)(?:[属屬]性|[词詞][缀綴])?/iu
const IMPLICIT_SUFFIX_RE = /\s*[（(](?:implicit|固定|隐式|隱式)[）)]$/iu
const AUGMENTED_RE = /[（(](?:augmented|增幅)[）)]/iu
const GEM_OR_JEWEL_RE = /[（(](?:gem|jewel|宝石|寶石|珠宝|珠寶)[）)]/iu
const ATTR_REQ_MOD_RE = /(?:\bAttribute Requirements?\b|\b(?:Strength|Dexterity|Intelligence)\s+Requirements?\b|\bHas no Attribute Requirements\b|能力值需求|[无無]能力限制|穿戴[对對]人物[属屬]性[无無]需求|人物[属屬]性[无無]需求|[无無](?:力量|敏捷|智慧|[属屬]性)需求|(?:力量|敏捷|智慧|[属屬]性)需求)/iu
const LEVEL_REQ_MOD_RE = /\bLevel Requirements?\b|等[级級]需求|[无無]等[级級](?:需求|限制)/iu
const QUALITY_NO_PHYS_RE = /\bQuality does not increase Physical Damage\b|品[质質]不[会會]?(?:提高|增加)物理[伤傷]害/iu
const MOD_EFFECT_BOOST_RE = /\bModifiers have\b.*\bEffect\b|\bModifier magnitudes\b|[词詞][缀綴]效果(?:提高|增加|降低|[减減]少)|[词詞][缀綴]增幅|[词詞][缀綴]的大小/iu
const LOCAL_PHYSICAL_MOD_RE = /(?:\b(?:increased|reduced|more|less)\s+Physical Damage\b|\bAdds\s+\d+(?:\s*[（(]\d+[-–—]\d+[）)])?\s+to\s+\d+(?:\s*[（(]\d+[-–—]\d+[）)])?\s+Physical Damage\b(?!\s+to\s+(?:Attacks|Spells))|物理[伤傷]害(?:提高|增加|降低|[减減]少|[总總][增降]|更多|更少)|(?:增加|提高|[减減]少|降低)\s*\d+(?:[（(][^）)]+[）)])?%\s*物理[伤傷]害|(?:[该該][装裝][备備])?附加.*物理[伤傷]害(?!.*(?:攻[击擊]|法[术術])))/iu
const LOCAL_CRIT_MOD_RE = /(?:\b(?:increased|reduced|more|less)\s+Critical Strike Chance\b(?!\s+for\s+Spells)|\bto\s+(?:Attack\s+)?Critical Strike Chance\b(?!\s+for\s+Spells)|(?:[该該][装裝][备備]的)?(?:攻[击擊])?暴[击擊]率(?:提高|增加|降低|[减減]少)|(?:增加|提高|[减減]少|降低)\s*\d+(?:[（(][^）)]+[）)])?%\s*(?:攻[击擊])?暴[击擊]率|(?:基[础礎])?(?:攻[击擊])?暴[击擊]率)/iu
const LOCAL_ATTACK_SPEED_MOD_RE = /(?:\b(?:increased|reduced|more|less)\s+Attack Speed\b|(?:[该該][装裝][备備]的)?攻[击擊]速度(?:加快|提高|增加|[减減]慢|降低|[减減]少)|(?:增加|提高|加快|[减減]少|降低|[减減]慢)\s*\d+(?:[（(][^）)]+[）)])?%\s*攻[击擊]速度)/iu
const NON_MONSTER_ITEM_CLASSES = new Set([
  'Abyss Jewels', 'Amulets', 'Belts', 'Blueprints', 'Body Armours', 'Boots', 'Bows', 'Breachstones',
  'Claws', 'Cluster Jewels', 'Contracts', 'Corpses', 'Critical Utility Flasks', 'Daggers', 'Divination Cards',
  'Expedition Logbooks', 'Fishing Rods', 'Gloves', 'Heist Brooches', 'Heist Cloaks', 'Heist Gear',
  'Heist Targets', 'Heist Tools', 'Helmets', 'Hybrid Flasks', 'Jewels', 'Life Flasks', 'Mana Flasks',
  'Map Fragments', 'Maps', 'One Hand Axes', 'One Hand Maces', 'One Hand Swords', 'Quest Items',
  'Quivers', 'Rings', 'Rune Daggers', 'Sceptres', 'Shields', 'Skill Gems', 'Active Skill Gems',
  'Stackable Currency', 'Support Gems', 'Staves', 'Thrusting One Hand Swords', 'Tinctures', 'Trinkets',
  'Two Hand Axes', 'Two Hand Maces', 'Two Hand Swords', 'Utility Flasks', 'Vault Keys', 'Viscera', 'Wands', 'Warstaves'
])

// 全游戏 1~21 级技能石单属性需求上限 ≤ 159；超过 170 的单属性需求不可能由插槽技能石引起，
// 且常规词缀不会增加装备自身属性需求，因此必然归属底材自身原生需求。
const MAX_SOCKETED_GEM_ATTRIBUTE_REQUIREMENT = 170

export const ARMOUR_CLASS_DIRECTORIES = new Map([
  ['Body Armours', 'BodyArmours'],
  ['Boots', 'Boots'],
  ['Gloves', 'Gloves'],
  ['Helmets', 'Helmets'],
  ['Shields', 'Shields']
])

export const ARMOUR_DEFENCE_LABELS = new Set(['Armour', 'Evasion Rating', 'Energy Shield', 'Ward'])

const METADATA_CLASS_RULES = [
  [/^Metadata\/Items\/DivinationCards\//, ['Divination Cards']],
  [/^Metadata\/Items\/Heist\/HeistFinalObjective/, ['Heist Targets']],
  [/^Metadata\/Items\/Heist\/HeistContract/, ['Contracts']],
  [/^Metadata\/Items\/Heist\/HeistBlueprint/, ['Blueprints']],
  [/^Metadata\/Items\/Heist\/HeistEquipmentTool/, ['Heist Tools']],
  [/^Metadata\/Items\/Heist\/HeistEquipmentUtility/, ['Heist Cloaks']],
  [/^Metadata\/Items\/Heist\/HeistEquipmentReward/, ['Heist Brooches']],
  [/^Metadata\/Items\/Heist\/HeistEquipmentWeapon/, ['Heist Gear']],
  [/^Metadata\/Items\/Heist\/HeistTrinket/, ['Trinkets']],
  [/^Metadata\/Items\/Gems\//, ['Skill Gems', 'Active Skill Gems', 'Support Gems']],
  [/^Metadata\/Items\/QuestItems\//, ['Quest Items']],
  [/^Metadata\/Items\/Currency\//, ['Stackable Currency']],
  [/^Metadata\/Items\/Armours\/BodyArmours\//, ['Body Armours']],
  [/^Metadata\/Items\/Armours\/Boots\//, ['Boots']],
  [/^Metadata\/Items\/Armours\/Gloves\//, ['Gloves']],
  [/^Metadata\/Items\/Armours\/Helmets\//, ['Helmets']],
  [/^Metadata\/Items\/Armours\/Shields\//, ['Shields']],
  [/^Metadata\/Items\/Quivers\//, ['Quivers']],
  [/^Metadata\/Items\/Rings\//, ['Rings']],
  [/^Metadata\/Items\/Amulets?\//, ['Amulets']],
  [/^Metadata\/Items\/Belts\//, ['Belts']],
  [/^Metadata\/Items\/Jewels\//, ['Jewels', 'Abyss Jewels', 'Cluster Jewels']],
  [/^Metadata\/Items\/Flasks\//, ['Life Flasks', 'Mana Flasks', 'Hybrid Flasks', 'Utility Flasks', 'Critical Utility Flasks']],
  [/^Metadata\/Items\/Tinctures\//, ['Tinctures']],
  [/^Metadata\/Items\/ItemisedCorpses\//, ['Corpses']],
  [/^Metadata\/Items\/Viscera\//, ['Viscera']],
  [/^Metadata\/Items\/Maps\//, ['Maps']],
  [/^Metadata\/Items\/MapFragments\//, ['Map Fragments', 'Breachstones', 'Vault Keys']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/Wands\//, ['Wands']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/Claws\//, ['Claws']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/Daggers\//, ['Daggers', 'Rune Daggers']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/OneHandAxes\//, ['One Hand Axes']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/OneHandMaces\//, ['One Hand Maces']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/Sceptres\//, ['Sceptres']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/OneHandSwords\//, ['One Hand Swords']],
  [/^Metadata\/Items\/Weapons\/OneHandWeapons\/OneHandThrustingSwords\//, ['Thrusting One Hand Swords']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/Bows\//, ['Bows']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/Staves\//, ['Staves', 'Warstaves']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/TwoHandAxes\//, ['Two Hand Axes']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/TwoHandMaces\//, ['Two Hand Maces']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/TwoHandSwords\//, ['Two Hand Swords']],
  [/^Metadata\/Items\/Weapons\/TwoHandWeapons\/FishingRods\//, ['Fishing Rods']]
]

export function armourBaseDefences(entry) {
  if (!entry?.sourceHash || entry.kind !== 'dat' || entry.field !== 'Name' ||
    !/(?:^|[/\\])baseitemtypes(?:\.[a-z0-9]+)?$/i.test(entry.table)) return null
  const match = String(entry.id || '').match(
    /^Metadata\/Items\/Armours\/(BodyArmours|Boots|Gloves|Helmets|Shields)\/(?:Body|Boots|Gloves|Helmet|Shield)(?:Atlas)?(StrDexInt|StrDex|StrInt|DexInt|Str|Dex|Int|Expedition)(?:\d|E|Gamble|Ritual|Temp|$)/
  )
  if (!match) return null
  const code = match[2]
  if (code === 'Expedition') return { directory: match[1], defences: new Set(['Ward']) }
  const defences = new Set()
  if (code.includes('Str')) defences.add('Armour')
  if (code.includes('Dex')) defences.add('Evasion Rating')
  if (code.includes('Int')) defences.add('Energy Shield')
  return { directory: match[1], defences }
}

function entryItemClasses(entry) {
  if (!entry?.sourceHash || entry.kind !== 'dat' || entry.field !== 'Name') return null
  const table = String(entry.table || '').replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase()
  if (table === 'monstervarieties') return { monsterOnly: true }
  if (table !== 'baseitemtypes') return null
  const id = String(entry.id || '')
  for (const [pattern, classes] of METADATA_CLASS_RULES) {
    if (pattern.test(id)) return { classes: new Set(classes) }
  }
  return null
}

function normalizeImplicitTemplate(text) {
  return stripDetailedNumericAnnotation(String(text || '').trim().replace(/\s+/g, ' '))
    .replace(/[（(][+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?[）)]/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]#/g, '#')
}

function extractNumericTokens(text) {
  const tokens = []
  const re = /([+-]?\d+(?:\.\d+)?)(?:(?:\s*[（(]([+-]?\d+(?:\.\d+)?)\s*[-–—]\s*([+-]?\d+(?:\.\d+)?)[）)])|(?:[（(]([+-]?\d+(?:\.\d+)?)[）)]))?/g
  for (const match of String(text || '').matchAll(re)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    let range = null
    if (match[2] !== undefined && match[3] !== undefined) {
      const low = Number(match[2])
      const high = Number(match[3])
      if (Number.isFinite(low) && Number.isFinite(high)) {
        range = low <= high ? [low, high] : [high, low]
      }
    } else if (match[4] !== undefined) {
      const base = Number(match[4])
      if (Number.isFinite(base)) {
        range = [base, base]
      }
    }
    tokens.push({ value, range })
  }
  return tokens
}

function stripRollRangeAnnotation(text) {
  return stripDetailedNumericAnnotation(
    String(text || '').replace(/([+-]?\d+(?:\.\d+)?)\s*[（(][+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?[）)]/g, '$1')
  )
}

function canonicalLabelOf(rawLabel, labels) {
  const key = String(rawLabel || '').replace(/\s+/g, '')
  if (!key) return ''
  return labels.get(key) || String(rawLabel || '').trim()
}

export function extractObservedBaseFeatures(lines, { headerEnd, propertiesEnd, itemClass, rarity, labels, lookupState, stripFixedValue = stripFixedValueAnnotation }) {
  const armourDefences = new Set()
  const weapon = { physical: null, crit: null, aps: null }
  const requirements = { present: false, level: null, str: null, dex: null, int: null }
  const sockets = { present: false, colors: new Set() }
  let quality = 0
  let qualityDoesNotIncreasePhysical = false
  let hasLocalPhysicalMod = false
  let hasLocalCritMod = false
  let hasLocalAttackSpeedMod = false
  let hasAttributeRequirementMod = false
  let hasLevelRequirementMod = false
  let hasModEffectBoost = false
  let hasEnchant = false
  let talismanTier = null
  let isSynthesised = false
  let isCorruptedOrEldritch = false
  const observedImplicits = []

  if (!Array.isArray(lines) || headerEnd < 0) {
    return {
      itemClass,
      rarity,
      armourDefences,
      weapon,
      requirements,
      sockets,
      quality,
      qualityDoesNotIncreasePhysical,
      hasLocalPhysicalMod,
      hasLocalCritMod,
      hasLocalAttackSpeedMod,
      hasAttributeRequirementMod,
      hasLevelRequirementMod,
      hasModEffectBoost,
      hasEnchant,
      talismanTier,
      isSynthesised,
      isCorruptedOrEldritch,
      observedImplicits
    }
  }

  const propertiesLimit = propertiesEnd > headerEnd ? propertiesEnd : lines.length
  for (let i = headerEnd + 1; i < propertiesLimit; i++) {
    const rawLine = String(lines[i] || '').trim().replace(/^##\s+/, '')
    if (!rawLine) continue
    const field = rawLine.match(/^([^:：]+)[:：]\s*(.*)$/u)
    if (!field) continue
    const rawKey = field[1].trim()
    const rawVal = field[2].trim()
    const canonical = canonicalLabelOf(rawKey, labels)
    if (ARMOUR_DEFENCE_LABELS.has(canonical)) armourDefences.add(canonical)
    if (canonical === 'Quality') {
      const qMatch = rawVal.match(/[+-]?(\d+)/)
      if (qMatch) quality = Number(qMatch[1]) || 0
    } else if (/^(?:Quality|品质|品質)\s*[（(].+[）)]$/u.test(rawKey)) {
      // 饰品催化剂品质可能按比例放大基底数值
      hasModEffectBoost = true
    } else if (canonical === 'Physical Damage') {
      const dmg = rawVal.match(/(\d+)\s*[-–—]\s*(\d+)/)
      if (dmg) {
        weapon.physical = {
          min: Number(dmg[1]),
          max: Number(dmg[2]),
          augmented: AUGMENTED_RE.test(rawVal)
        }
      }
    } else if (canonical === 'Critical Strike Chance') {
      const cc = rawVal.match(/(\d+(?:\.\d+)?)\s*%/)
      if (cc) {
        weapon.crit = { value: Number(cc[1]), augmented: AUGMENTED_RE.test(rawVal) }
      }
    } else if (canonical === 'Attacks per Second') {
      const aps = rawVal.match(/(\d+(?:\.\d+)?)/)
      if (aps) {
        weapon.aps = { value: Number(aps[1]), augmented: AUGMENTED_RE.test(rawVal) }
      }
    } else if (canonical === 'Talisman Tier') {
      const tier = rawVal.match(/(\d+)/)
      if (tier) talismanTier = Number(tier[1])
    }
  }

  // 解析分隔线后的需求区、插槽区、状态与词缀区
  let inRequirementsBlock = false
  let hasAdvancedHeaders = false
  let currentHeaderKind = null
  const untaggedImplicitLines = []

  for (let i = headerEnd + 1; i < lines.length; i++) {
    const rawLine = stripFixedValue(String(lines[i] || '')).trim().replace(/^##\s+/, '')
    if (!rawLine) continue
    if (/^-{3,}$/.test(rawLine)) {
      inRequirementsBlock = false
      currentHeaderKind = null
      continue
    }

    const state = lookupState?.(rawLine) || rawLine
    if (state === 'Synthesised Item') isSynthesised = true
    if (state === 'Corrupted' || state === 'Twice Corrupted' || state === 'Searing Exarch Item' ||
        state === 'Eater of Worlds Item' || state === 'Scourged') {
      isCorruptedOrEldritch = true
    }

    if (rawLine.startsWith('{') && rawLine.endsWith('}')) {
      hasAdvancedHeaders = true
      if (ENCHANT_HEADER_RE.test(rawLine)) hasEnchant = true
      if (SPECIAL_IMPLICIT_HEADER_RE.test(rawLine)) {
        currentHeaderKind = 'special'
      } else if (IMPLICIT_HEADER_RE.test(rawLine)) {
        currentHeaderKind = 'base-implicit'
      } else {
        currentHeaderKind = 'other'
      }
      continue
    }

    const field = rawLine.match(/^([^:：]+)[:：]\s*(.*)$/u)
    if (field) {
      const canonical = canonicalLabelOf(field[1], labels)
      const val = field[2].trim()
      if (canonical === 'Requirements') {
        requirements.present = true
        inRequirementsBlock = true
        continue
      }
      if (canonical === 'Sockets') {
        sockets.present = true
        for (const ch of val.toUpperCase().match(/[RGBW]/g) || []) sockets.colors.add(ch)
        continue
      }
      if (canonical === 'Talisman Tier' && talismanTier === null) {
        const tier = val.match(/(\d+)/)
        if (tier) talismanTier = Number(tier[1])
        continue
      }
      if (inRequirementsBlock) {
        const numMatch = val.match(/(\d+)/)
        if (numMatch) {
          const entry = { value: Number(numMatch[1]), fromGemOrJewel: GEM_OR_JEWEL_RE.test(val) }
          if (canonical === 'Level') requirements.level = entry
          else if (canonical === 'Str') requirements.str = entry
          else if (canonical === 'Dex') requirements.dex = entry
          else if (canonical === 'Int') requirements.int = entry
        }
        continue
      }
    }

    if (i >= propertiesLimit) {
      if (ENCHANT_SUFFIX_RE.test(rawLine)) hasEnchant = true
      if (QUALITY_NO_PHYS_RE.test(rawLine)) qualityDoesNotIncreasePhysical = true
      if (MOD_EFFECT_BOOST_RE.test(rawLine)) hasModEffectBoost = true
      if (ATTR_REQ_MOD_RE.test(rawLine)) hasAttributeRequirementMod = true
      if (LEVEL_REQ_MOD_RE.test(rawLine)) hasLevelRequirementMod = true
      if (LOCAL_PHYSICAL_MOD_RE.test(rawLine)) hasLocalPhysicalMod = true
      if (LOCAL_CRIT_MOD_RE.test(rawLine)) hasLocalCritMod = true
      if (LOCAL_ATTACK_SPEED_MOD_RE.test(rawLine)) hasLocalAttackSpeedMod = true

      if (currentHeaderKind === 'base-implicit') {
        observedImplicits.push(rawLine.replace(IMPLICIT_SUFFIX_RE, '').trim())
      } else if (IMPLICIT_SUFFIX_RE.test(rawLine)) {
        untaggedImplicitLines.push(rawLine.replace(IMPLICIT_SUFFIX_RE, '').trim())
      }
    }
  }

  // 未开启高级词缀显示时，仅在物品既非忆境也非腐化/古灵时将 (implicit) 行视为原生基底
  if (!hasAdvancedHeaders && !isSynthesised && !isCorruptedOrEldritch && untaggedImplicitLines.length) {
    observedImplicits.push(...untaggedImplicitLines)
  }

  return {
    itemClass,
    rarity,
    armourDefences,
    weapon,
    requirements,
    sockets,
    quality,
    qualityDoesNotIncreasePhysical,
    hasLocalPhysicalMod,
    hasLocalCritMod,
    hasLocalAttackSpeedMod,
    hasAttributeRequirementMod,
    hasLevelRequirementMod,
    hasModEffectBoost,
    hasEnchant,
    talismanTier,
    isSynthesised,
    isCorruptedOrEldritch,
    observedImplicits
  }
}

function implicitMatchesProfile(observed, profileImplicits, { allowRangeBoost = false } = {}) {
  for (const imp of profileImplicits || []) {
    if (imp.t !== observed.template) continue
    const expectedRanges = imp.v || []
    if (!expectedRanges.length) return true
    if (observed.tokens.length !== expectedRanges.length) continue
    let ok = true
    for (let i = 0; i < expectedRanges.length; i++) {
      const [min, max] = expectedRanges[i]
      const token = observed.tokens[i]
      if (!allowRangeBoost) {
        if (token.range) {
          if (Math.abs(token.range[0] - min) > 1e-6 || Math.abs(token.range[1] - max) > 1e-6) {
            ok = false
            break
          }
        }
        if (token.value < min - 1e-6 || token.value > max + 1e-6) {
          ok = false
          break
        }
      }
    }
    if (ok) return true
  }
  return false
}

function narrowCandidates(pool, predicate) {
  const compatible = []
  let verifiedMatch = false
  let eliminatedAny = false
  for (const candidate of pool) {
    const verdict = predicate(candidate)
    if (verdict === 'match') {
      compatible.push(candidate)
      verifiedMatch = true
    } else if (verdict === 'unknown') {
      compatible.push(candidate)
    } else {
      eliminatedAny = true
    }
  }
  if (!compatible.length || !eliminatedAny) return { pool, verified: false }
  return { pool: compatible, verified: verifiedMatch }
}

export function selectBaseItemCandidate(candidates, { features, baseEntriesByEn, translateImplicitCandidates }) {
  if (!Array.isArray(candidates) || candidates.length < 2 || !features) return null

  const verifiedEntriesOf = (candidate) => (baseEntriesByEn.get(candidate) || []).filter(entry => Boolean(entry?.sourceHash))
  const verifiedProfileOf = (candidate) => {
    const entries = verifiedEntriesOf(candidate)
    if (!entries.length) return null
    const hasBaseItemRow = entries.some(entry => /(?:^|[/\\])baseitemtypes(?:\.[a-z0-9]+)?$/i.test(entry.table))
    if (!hasBaseItemRow) return null
    return baseItemProfiles[candidate] || null
  }

  let pool = [...candidates]
  let verified = false

  // 1. 物品类别（Item Class ↔ Metadata/Items/... 路径 & 表来源）
  if (features.itemClass) {
    const step = narrowCandidates(pool, candidate => {
      const entries = verifiedEntriesOf(candidate)
      if (!entries.length) return 'unknown'
      let hasUnknown = false
      let matched = false
      for (const entry of entries) {
        const info = entryItemClasses(entry)
        if (!info) {
          const profile = baseItemProfiles[candidate]
          if (profile?.c) {
            if (profile.c === features.itemClass) matched = true
          } else {
            hasUnknown = true
          }
        } else if (info.monsterOnly) {
          if (!NON_MONSTER_ITEM_CLASSES.has(features.itemClass)) matched = true
        } else if (info.classes.has(features.itemClass)) {
          matched = true
        }
      }
      if (matched) return 'match'
      return hasUnknown ? 'unknown' : 'mismatch'
    })
    pool = step.pool
    verified ||= step.verified
    if (pool.length === 1 && verified) return pool[0]
  }

  // 2. 护甲防御属性类型（Armour / Evasion Rating / Energy Shield / Ward）
  const armourDirectory = ARMOUR_CLASS_DIRECTORIES.get(features.itemClass)
  if (armourDirectory && features.armourDefences?.size) {
    const step = narrowCandidates(pool, candidate => {
      const rows = verifiedEntriesOf(candidate)
      if (!rows.length) return 'unknown'
      const infos = rows.map(armourBaseDefences)
      const matchesVerified = infos.some(info => info && info.directory === armourDirectory &&
        [...info.defences].every(defence => features.armourDefences.has(defence)))
      const hasUnknown = infos.some(info => !info)
      if (matchesVerified) return 'match'
      return hasUnknown ? 'unknown' : 'mismatch'
    })
    pool = step.pool
    verified ||= step.verified
    if (pool.length === 1 && verified) return pool[0]
  }

  // 3. 原生基底词缀模板与数值区间（排除忆境物品与腐化/古灵基底）
  if (!features.isSynthesised && features.observedImplicits?.length) {
    const parsedImplicits = []
    for (const rawLine of features.observedImplicits) {
      const tokens = extractNumericTokens(rawLine)
      const stripped = stripRollRangeAnnotation(rawLine)
      let enCandidates = [stripped]
      if (CJK_RE.test(stripped)) {
        try {
          enCandidates = translateImplicitCandidates ? translateImplicitCandidates(stripped) : []
        } catch {
          enCandidates = []
        }
        enCandidates = (enCandidates || []).filter(line => line && !CJK_RE.test(line))
        if (!enCandidates.length) continue
      }
      const templates = [...new Set(enCandidates.map(normalizeImplicitTemplate).filter(Boolean))]
      if (templates.length) parsedImplicits.push({ templates, tokens })
    }

    for (const observed of parsedImplicits) {
      const matchedTemplates = observed.templates.filter(template => pool.some(candidate => {
        const profile = verifiedProfileOf(candidate)
        return Boolean(profile?.imp?.some(imp => imp.t === template))
      }))
      // 仅当观测基底对应的某个候选英文模板唯一命中候选底材的原生基底集合时，才收窄候选池
      if (matchedTemplates.length !== 1) continue
      const singleObserved = { template: matchedTemplates[0], tokens: observed.tokens }

      const step = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile) return 'unknown'
        return implicitMatchesProfile(singleObserved, profile.imp, { allowRangeBoost: features.hasModEffectBoost })
          ? 'match'
          : 'mismatch'
      })
      pool = step.pool
      verified ||= step.verified
      if (pool.length === 1 && verified) return pool[0]
    }
  }

  // 4. 武器原生面板数值（Physical Damage / Critical Strike Chance / Attacks per Second）
  // 对魔法/稀有/传奇武器仅在未增幅（augmented === false）时比对原生面板，禁止依赖不封闭黑名单反推增幅面板；
  // 纯品质增幅反推仅限无附魔、非腐化、非忆境的纯净普通白装。
  if (features.weapon?.physical) {
    const { min, max, augmented } = features.weapon.physical
    if (!augmented && (features.quality === 0 || features.qualityDoesNotIncreasePhysical) && !features.hasLocalPhysicalMod) {
      const step = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile?.pd) return 'unknown'
        return profile.pd[0] === min && profile.pd[1] === max ? 'match' : 'mismatch'
      })
      pool = step.pool
      verified ||= step.verified
      if (pool.length === 1 && verified) return pool[0]
    } else if (
      augmented &&
      features.rarity === 'Normal' &&
      !features.hasEnchant &&
      !features.isCorruptedOrEldritch &&
      !features.isSynthesised &&
      features.quality > 0 &&
      !features.qualityDoesNotIncreasePhysical &&
      !features.hasLocalPhysicalMod &&
      !features.hasModEffectBoost
    ) {
      const factor = 1 + features.quality / 100
      const step = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile?.pd) return 'unknown'
        const expMin = Math.round(profile.pd[0] * factor)
        const expMax = Math.round(profile.pd[1] * factor)
        return Math.abs(expMin - min) <= 1 && Math.abs(expMax - max) <= 1 ? 'match' : 'mismatch'
      })
      pool = step.pool
      verified ||= step.verified
      if (pool.length === 1 && verified) return pool[0]
    }
  }

  if (features.weapon?.crit && !features.weapon.crit.augmented && !features.hasLocalCritMod) {
    const obsCrit = features.weapon.crit.value
    const step = narrowCandidates(pool, candidate => {
      const profile = verifiedProfileOf(candidate)
      if (!profile?.cc) return 'unknown'
      return Math.abs(profile.cc - obsCrit) < 0.015 ? 'match' : 'mismatch'
    })
    pool = step.pool
    verified ||= step.verified
    if (pool.length === 1 && verified) return pool[0]
  }

  if (features.weapon?.aps && !features.weapon.aps.augmented && !features.hasLocalAttackSpeedMod) {
    const obsAps = features.weapon.aps.value
    const step = narrowCandidates(pool, candidate => {
      const profile = verifiedProfileOf(candidate)
      if (!profile?.as) return 'unknown'
      return Math.abs(profile.as - obsAps) < 0.015 ? 'match' : 'mismatch'
    })
    pool = step.pool
    verified ||= step.verified
    if (pool.length === 1 && verified) return pool[0]
  }

  // 5. 需求区数学不变量（Level / Str / Dex / Int）
  if (features.requirements?.present) {
    const req = features.requirements
    // 5a. 下界淘汰：底材原生需求绝不可能大于物品观测需求
    if (req.level && !features.hasLevelRequirementMod && features.rarity !== 'Unique') {
      const step = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile) return 'unknown'
        const baseLevel = profile.r?.[0] || 0
        return baseLevel <= req.level.value ? 'match' : 'mismatch'
      })
      pool = step.pool
      verified ||= step.verified
      if (pool.length === 1 && verified) return pool[0]
    }

    if (!features.hasAttributeRequirementMod && features.rarity !== 'Unique') {
      const obsStr = req.str?.value || 0
      const obsDex = req.dex?.value || 0
      const obsInt = req.int?.value || 0
      const lowerStep = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile) return 'unknown'
        const [, baseStr = 0, baseDex = 0, baseInt = 0] = profile.r || []
        return baseStr <= obsStr && baseDex <= obsDex && baseInt <= obsInt ? 'match' : 'mismatch'
      })
      pool = lowerStep.pool
      verified ||= lowerStep.verified
      if (pool.length === 1 && verified) return pool[0]

      // 5b. 精确属性归属：高于任意技能石单属性需求上限（>170）或无对应颜色/白色插槽的属性需求必然归属底材自身
      const attrChecks = [
        [1, req.str, 'R'],
        [2, req.dex, 'G'],
        [3, req.int, 'B']
      ]
      for (const [idx, observedAttr, slotColor] of attrChecks) {
        if (!observedAttr || observedAttr.value <= 0 || observedAttr.fromGemOrJewel) continue
        const cannotComeFromGem = observedAttr.value > MAX_SOCKETED_GEM_ATTRIBUTE_REQUIREMENT ||
          (!features.sockets.colors.has(slotColor) && !features.sockets.colors.has('W'))
        if (!cannotComeFromGem) continue
        const step = narrowCandidates(pool, candidate => {
          const profile = verifiedProfileOf(candidate)
          if (!profile) return 'unknown'
          const baseAttr = profile.r?.[idx] || 0
          return baseAttr === observedAttr.value ? 'match' : 'mismatch'
        })
        pool = step.pool
        verified ||= step.verified
        if (pool.length === 1 && verified) return pool[0]
      }
    }

    // 5c. 纯净无槽普通白装：无词缀/附魔/腐化/忆境且无插槽宝石，等级需求精确等于底材自身需求
    if (features.rarity === 'Normal' && !features.sockets.present &&
        !features.isCorruptedOrEldritch && !features.isSynthesised && !features.hasEnchant &&
        !features.hasLevelRequirementMod &&
        req.level && req.level.value > 1 && !req.level.fromGemOrJewel) {
      const step = narrowCandidates(pool, candidate => {
        const profile = verifiedProfileOf(candidate)
        if (!profile) return 'unknown'
        const baseLevel = profile.r?.[0] || 0
        return baseLevel === req.level.value ? 'match' : 'mismatch'
      })
      pool = step.pool
      verified ||= step.verified
      if (pool.length === 1 && verified) return pool[0]
    }
  }

  // 6. 魔符阶级（如 Talisman Tier: 4 ↔ Metadata/Items/Amulets/Talismans/Talisman4）
  if (Number.isInteger(features.talismanTier) && features.talismanTier > 0) {
    const step = narrowCandidates(pool, candidate => {
      const entries = verifiedEntriesOf(candidate)
      if (!entries.length) return 'unknown'
      const tiers = new Set()
      let hasUnknown = false
      for (const entry of entries) {
        const match = String(entry.id || '').match(/^Metadata\/Items\/Amulets\/Talismans\/Talisman([1-4])(?:$|[^0-9])/)
        if (match) tiers.add(Number(match[1]))
        else if (/^Metadata\/Items\/Amulets\/Talismans\/TalismanGreatwolf$/.test(entry.id)) tiers.add(4)
        else hasUnknown = true
      }
      if (tiers.has(features.talismanTier)) return 'match'
      if (tiers.size > 0 && !hasUnknown) return 'mismatch'
      return 'unknown'
    })
    pool = step.pool
    verified ||= step.verified
    if (pool.length === 1 && verified) return pool[0]
  }

  return pool.length === 1 && verified ? pool[0] : null
}
