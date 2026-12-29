import { seasonAsset } from '../season.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSharedTradeCatalog, resolveCatalogStat } from '../priceCheck/catalog.js'
import {
  isCatalogEntryAvailableForProvider,
  isCatalogStatQueryable,
  resolveItemLocalDomain,
  resolveStatLocalDomain
} from '../priceCheck/catalogCore.js'
import { pobLocalizer } from './localizer.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const INTL_CATALOG_PATH = seasonAsset('international', 'trade', path.resolve(moduleDir, '../priceCheck/catalog.international.json'))
const CN_CATALOG_PATH = seasonAsset('cn', 'trade', path.resolve(moduleDir, '../priceCheck/catalog.json'))

const catalogSuffixIndexCache = new WeakMap()
const cnMatcherIndexCache = new WeakMap()
const queryableStatIdSetCache = new WeakMap()

const METADATA_LINE_RE = /^(?:Rarity:|Unique ID:|Item Level:|Quality:|Sockets:|LevelReq:|Implicits:|Armour:|ArmourBasePercentile:|Evasion:|EvasionBasePercentile:|Energy Shield:|EnergyShieldBasePercentile:|Ward:|WardBasePercentile:|Physical Damage:|Elemental Damage:|Chaos Damage:|Critical Strike Chance:|Attacks per Second:|Weapon Range:|Chance to Block:|Radius:|Limited to:|Note:|Talisman Tier:|Crafted:|Prefix:|Suffix:|League:|Variant:|Selected Variant:|Catalyst:|CatalystQuality:|Foil Unique|Corrupted$|Mirrored$|Split$|Unidentified$|Synthesised Item$|Fractured Item$|Shaper Item$|Elder Item$|Crusader Item$|Hunter Item$|Redeemer Item$|Warlord Item$|Searing Exarch Item$|Eater of Worlds Item$|Requires |-{4,})/i

const PSEUDO_OVERRIDES = [
  {
    re: /^(\d+(?:\.\d+)?)% increased Movement Speed$/i,
    id: 'pseudo.pseudo_increased_movement_speed',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?) to maximum Life$/i,
    id: 'pseudo.pseudo_total_life',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?)% to Fire Resistance$/i,
    id: 'pseudo.pseudo_total_fire_resistance',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?)% to Cold Resistance$/i,
    id: 'pseudo.pseudo_total_cold_resistance',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?)% to Lightning Resistance$/i,
    id: 'pseudo.pseudo_total_lightning_resistance',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?)% to Chaos Resistance$/i,
    id: 'pseudo.pseudo_total_chaos_resistance',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?) to Strength$/i,
    id: 'pseudo.pseudo_total_strength',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?) to Dexterity$/i,
    id: 'pseudo.pseudo_total_dexterity',
    extractValue: m => Number(m[1])
  },
  {
    re: /^\+(\d+(?:\.\d+)?) to Intelligence$/i,
    id: 'pseudo.pseudo_total_intelligence',
    extractValue: m => Number(m[1])
  }
]

const CROSS_SOURCE_EXPLICIT_TYPES = ['explicit', 'fractured', 'crafted']

function getCatalogSuffixIndex(catalog) {
  let index = catalogSuffixIndexCache.get(catalog)
  if (index) return index
  index = new Map()
  for (const entry of catalog?.stats || []) {
    for (const [type, rawIds] of Object.entries(entry.ids || {})) {
      const ids = Array.isArray(rawIds) ? rawIds : [rawIds]
      for (const id of ids) {
        const dot = String(id).indexOf('.')
        if (dot <= 0) continue
        const suffix = id.slice(dot + 1)
        if (!index.has(suffix)) index.set(suffix, new Map())
        index.get(suffix).set(type, id)
      }
    }
  }
  catalogSuffixIndexCache.set(catalog, index)
  return index
}

function cleanModText(line) {
  return String(line || '')
    .replace(/\[[^[\]|]*\|([^[\]]*)\]/gu, '$1')
    .replace(/\[([^[\]|]+)\]/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripPobTags(rawLine) {
  let line = String(rawLine || '').trim()
  const tags = {
    crafted: false,
    fractured: false,
    enchant: false,
    exarch: false,
    eater: false
  }
  while (line.startsWith('{')) {
    const closeIdx = line.indexOf('}')
    if (closeIdx <= 0) break
    const token = line.slice(1, closeIdx).trim().toLowerCase()
    if (token === 'crafted') tags.crafted = true
    else if (token === 'fractured') tags.fractured = true
    else if (token === 'enchant') tags.enchant = true
    else if (token === 'exarch') tags.exarch = true
    else if (token === 'eater') tags.eater = true
    line = line.slice(closeIdx + 1).trim()
  }
  return { text: cleanModText(line), tags }
}

const ELDRITCH_ELIGIBLE_SLOTS = new Set(['Helmet', 'Body Armour', 'Gloves', 'Boots'])
const ELDRITCH_HEADER_RE = /^(?:Searing Exarch Item|Eater of Worlds Item)$/i

// Native fixed base-type implicits on Helmet/Body Armour/Gloves/Boots that must NEVER
// be misclassified as Eldritch implicits when {exarch}/{eater} tags and headers are absent.
const NATIVE_BASE_IMPLICIT_PATTERNS = new Map([
  ['bone helmet', [/^Minions deal \d+% increased Damage$/i]],
  ['two-toned boots', [/^\+\d+% to (?:Fire and Cold|Fire and Lightning|Cold and Lightning) Resistances$/i]],
  ['fugitive boots', [/^\+\d+% to Chaos Resistance$/i]],
  ['gripped gloves', [/^\d+% increased Projectile Attack Damage$/i]],
  ['spiked gloves', [/^\d+% increased Melee Damage$/i]],
  ['fingerless silk gloves', [/^\d+% increased Spell Damage$/i]],
  ["apothecary's gloves", [/^\d+% increased Damage over Time$/i]],
  ['astral plate', [/^\+\d+% to all Elemental Resistances$/i]],
  ["assassin's garb", [/^\d+% increased Movement Speed$/i]],
  ["occultist's vestment", [/^\d+% increased Spell Damage$/i]],
  ['carnal armour', [/^\+\d+ to maximum Mana$/i]],
  ['sacrificial garb', [/^\+\d+ to Level of all Vaal Skill Gems$/i]],
  ['golden mantle', [/^\+\d+% to all Elemental Resistances$/i]],
  ['blizzard crown', [/^Adds \d+ to \d+ Cold Damage$/i, /^Enemies have \+\d+% to Cold Resistance$/i]],
  ['winter crown', [/^Adds \d+ to \d+ Cold Damage$/i, /^Enemies have \+\d+% to Cold Resistance$/i]],
  ['archdemon crown', [/^Socketed Skills/i]],
  ['demon crown', [/^Socketed Skills/i]],
  ['imp crown', [/^Socketed Skills/i]]
])

// High-confidence Eldritch implicit patterns when official/PoB export strips {exarch}/{eater}
// tags and Searing Exarch / Eater of Worlds headers.
const COMMON_ELDRITCH_IMPLICIT_PATTERNS = [
  /increased Action Speed$/i,
  /increased Mana Reservation Efficiency of Skills$/i,
  /chance to Suppress Spell Damage$/i,
  /Inflict (?:Fire|Cold|Lightning) Exposure on Hit/i,
  /Auras from your Skills have \d+% increased Effect/i,
  /increased Effect of Non-Curse Auras from your Skills/i,
  /has \d+% increased Aura Effect$/i,
  /\d+% of Physical Damage from Hits taken as (?:Fire|Cold|Lightning|Chaos) Damage/i,
  /Gain (?:an|\d+) (?:Endurance|Frenzy|Power) Charge every \d+ seconds/i,
  /Drop (?:Brittle|Sapped|Scorched) Ground while moving/i,
  /Non-Vaal Strike Skills target \d+ additional nearby Enem/i,
  /chance to (?:Intimidate|Unnerve) Enemies/i,
  /Overwhelm \d+% Physical Damage Reduction/i,
  /chance to Impale Enemies on Hit with Attacks/i,
  /Projectiles Pierce an additional Target/i,
  /reduced Mana Cost of (?:Attacks|Skills)/i,
  /chance to Avoid (?:Elemental Ailments|being Shocked|being Ignited|being Frozen|being Chilled|Bleeding|Poison|being Stunned)/i,
  /increased Cooldown Recovery Rate/i,
  /increased Effect of (?:your )?(?:Offerings|Marks|Fortify|Elusive|Onslaught|Warcry)/i,
  /Damage Penetrates \d+% (?:Fire|Cold|Lightning|Elemental) Resistance/i,
  /Regenerate \d+(?:\.\d+)?% of Life per second/i,
  /increased Life Regeneration rate/i,
  /Gain \d+ Rage on Hit/i,
  /(?:Ignites|Poisons|Bleeding) you inflict deal[s]? Damage \d+% faster/i,
  /Minions have \d+% increased (?:maximum Life|Accuracy Rating|Movement Speed|Attack Speed|Cast Speed)/i,
  /reduced Extra Damage from Critical Strikes/i,
  /of Physical Damage Converted to (?:Fire|Cold|Lightning|Chaos) Damage/i
]

const SLOT_SPECIFIC_ELDRITCH_PATTERNS = {
  Gloves: [
    /^Minions deal \d+% increased Damage$/i,
    /Damage over Time Multiplier/i
  ],
  Boots: [
    /^\d+% increased Movement Speed$/i
  ],
  'Body Armour': [
    /^\+\d+% to (?:all )?maximum (?:Fire|Cold|Lightning|Chaos|Elemental) Resistance$/i
  ]
}

function inferBaseNameFromRaw(lines, slot) {
  if (slot?.baseName) return String(slot.baseName).trim()
  if (!Array.isArray(lines) || !lines.length) return ''
  const rarityLine = lines.find(l => /^Rarity:/i.test(l))
  const rarity = rarityLine ? rarityLine.replace(/^Rarity:\s*/i, '').trim().toUpperCase() : ''
  const headerLines = []
  for (const line of lines) {
    if (/^Rarity:/i.test(line)) continue
    if (METADATA_LINE_RE.test(line)) break
    headerLines.push(line)
    if (headerLines.length >= 2) break
  }
  if (!headerLines.length) return ''
  if ((rarity === 'RARE' || rarity === 'UNIQUE') && headerLines.length >= 2) {
    return headerLines[1]
  }
  return headerLines[0]
}

function isNativeBaseImplicit(baseName, text) {
  const key = String(baseName || '').trim().toLowerCase()
  if (!key) return false
  const patterns = NATIVE_BASE_IMPLICIT_PATTERNS.get(key)
  if (!patterns) return false
  return patterns.some(re => re.test(text))
}

function matchesEldritchImplicitPattern(slotType, baseName, text, isCorrupted) {
  if (!ELDRITCH_ELIGIBLE_SLOTS.has(slotType)) return false
  if (isNativeBaseImplicit(baseName, text)) return false
  if (COMMON_ELDRITCH_IMPLICIT_PATTERNS.some(re => re.test(text))) return true
  if (isCorrupted) return false
  const slotPatterns = SLOT_SPECIFIC_ELDRITCH_PATTERNS[slotType] || []
  return slotPatterns.some(re => re.test(text))
}

function resolveEldritchSlotType(slot) {
  if (ELDRITCH_ELIGIBLE_SLOTS.has(slot?.slotName)) return slot.slotName
  if (ELDRITCH_ELIGIBLE_SLOTS.has(slot?.itemType)) return slot.itemType
  return ''
}

/**
 * Extract structured mod lines from PoB slot raw item text (with fallback to slot.mods).
 */
export function parseSlotRawMods(slot) {
  const raw = String(slot?.raw || '').trim()
  const eldritchSlotType = resolveEldritchSlotType(slot)
  const isEldritchEligibleSlot = Boolean(eldritchSlotType)

  if (raw) {
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    const hasEldritchHeader =
      isEldritchEligibleSlot &&
      (Boolean(slot?.searing || slot?.tangled) || lines.some(l => ELDRITCH_HEADER_RE.test(l)))
    const isCorrupted = lines.some(l => /^Corrupted$/i.test(l))
    const baseName = inferBaseNameFromRaw(lines, slot)
    const implicitsIdx = lines.findIndex(l => /^Implicits:\s*\d+/i.test(l))
    if (implicitsIdx >= 0) {
      const implicitCount = Number(lines[implicitsIdx].match(/^Implicits:\s*(\d+)/i)?.[1] || 0)
      const parsed = []
      const bodyLines = lines.slice(implicitsIdx + 1)
      let implicitSeen = 0
      for (const rawLine of bodyLines) {
        if (METADATA_LINE_RE.test(rawLine)) continue
        const { text, tags } = stripPobTags(rawLine)
        if (!text || METADATA_LINE_RE.test(text)) continue

        let sourceType = 'explicit'
        let isEldritch = false
        if (implicitSeen < implicitCount) {
          implicitSeen++
          if (tags.enchant || /^Allocates\s+/i.test(text)) {
            sourceType = 'enchant'
          } else {
            sourceType = 'implicit'
            isEldritch = Boolean(
              tags.exarch ||
              tags.eater ||
              hasEldritchHeader ||
              matchesEldritchImplicitPattern(eldritchSlotType, baseName, text, isCorrupted)
            )
          }
        } else if (tags.enchant) {
          sourceType = 'enchant'
        } else if (tags.fractured) {
          sourceType = 'fractured'
        } else if (tags.crafted) {
          sourceType = 'crafted'
        } else {
          sourceType = 'explicit'
        }

        parsed.push({ textEn: text, sourceType, isEldritch })
      }
      if (parsed.length) return parsed
    }
  }

  return (slot?.mods || [])
    .map(m => cleanModText(m))
    .filter(text => Boolean(text) && !METADATA_LINE_RE.test(text))
    .map(textEn => ({
      textEn,
      sourceType: /^Allocates\s+/i.test(textEn) ? 'enchant' : 'explicit',
      isEldritch: false
    }))
}

/**
 * Extract current slot's Eldritch implicit English lines (for craftSimulator inheritance).
 */
export function extractEldritchImplicitsFromSlot(slot) {
  if (!slot) return []
  const eldritchSlotType = resolveEldritchSlotType(slot)
  if (!eldritchSlotType) return []

  const seen = new Set()
  const out = []
  const pushClean = rawLine => {
    const { text } = stripPobTags(rawLine)
    if (!text || METADATA_LINE_RE.test(text)) return
    const key = text.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(text)
  }

  if (Array.isArray(slot.eldritchImplicits) && slot.eldritchImplicits.length) {
    for (const line of slot.eldritchImplicits) pushClean(line)
    if (out.length) return out
  }

  const parsed = parseSlotRawMods(slot)
  for (const mod of parsed) {
    if (mod.sourceType === 'implicit' && mod.isEldritch) {
      pushClean(mod.textEn)
    }
  }
  return out
}

function getQueryableStatIdSet(catalog) {
  if (!catalog || typeof catalog !== 'object') return null
  let idSet = queryableStatIdSetCache.get(catalog)
  if (idSet) return idSet
  idSet = new Set()
  for (const entry of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) continue
    for (const rawIds of Object.values(entry.ids || {})) {
      const ids = Array.isArray(rawIds) ? rawIds : [rawIds]
      for (const id of ids) {
        if (id && isCatalogStatQueryable(catalog, id)) idSet.add(id)
      }
    }
  }
  queryableStatIdSetCache.set(catalog, idSet)
  return idSet
}

function resolveSlotLocalDomain(itemType = '', slotName = '') {
  const typeText = String(itemType || '').trim()
  const slotText = String(slotName || '').trim()
  if (/quiver|flask|ring|amulet|belt|jewel|tincture/i.test(typeText)) return 'none'
  if (typeText) {
    const byType = resolveItemLocalDomain({ category: typeText })
    if (byType) return byType
  }
  if (/^(?:Helmet|Body Armour|Gloves|Boots)$/i.test(slotText)) return 'armour'
  if (/^Weapon\s*[12](?:\s+Swap)?$/i.test(slotText)) return 'weapon'
  if (/^(?:Ring|Amulet|Belt|Flask|Jewel)/i.test(slotText)) return 'none'
  return 'none'
}

function isCandidateCompatibleWithSlotDomain(candidate, localDomain, slotCategory = '') {
  if (!candidate?.local) return true
  if (localDomain === 'none') return false
  const statDomain = resolveStatLocalDomain(candidate.id)
  if (statDomain === 'any') return true
  if (statDomain === 'shield') return /^(?:盾|盾牌|Shields?)$/i.test(slotCategory)
  if (statDomain === 'staff') return /^(?:长杖|战杖|Staves|Staff|Warstaves|Warstaff)$/i.test(slotCategory)
  return statDomain === localDomain
}

function pickBestSlotCandidate(candidates = [], { localDomain = 'none', slotCategory = '', allowedIdSet = null } = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return null
  let pool = allowedIdSet
    ? candidates.filter((candidate) => allowedIdSet.has(candidate.id))
    : [...candidates]
  if (!pool.length) return null

  const compatible = pool.filter((candidate) => isCandidateCompatibleWithSlotDomain(candidate, localDomain, slotCategory))
  if (compatible.length) pool = compatible

  if (localDomain === 'weapon' || localDomain === 'armour') {
    const domainLocal = pool.filter((candidate) => candidate.local && isCandidateCompatibleWithSlotDomain(candidate, localDomain, slotCategory))
    if (domainLocal.length === 1) return domainLocal[0]
    const globalMatches = pool.filter((candidate) => !candidate.local)
    if (!domainLocal.length && globalMatches.length === 1) return globalMatches[0]
  } else {
    const globalMatches = pool.filter((candidate) => !candidate.local)
    if (globalMatches.length) return globalMatches[0]
  }
  return pool[0]
}

export function filterRetainedModsForServer(retainedMods = [], { serverId = '', cnCatalog = null } = {}) {
  if (!Array.isArray(retainedMods) || !retainedMods.length) return []
  if (serverId !== 'cn' || !cnCatalog) return retainedMods
  const cnQueryableIds = getQueryableStatIdSet(cnCatalog)
  if (!cnQueryableIds || !cnQueryableIds.size) return retainedMods
  const filtered = []
  for (const mod of retainedMods) {
    const rawIds = Array.isArray(mod.queryIds) && mod.queryIds.length
      ? mod.queryIds
      : (mod.statId ? [mod.statId] : [])
    const validIds = rawIds.filter((id) => cnQueryableIds.has(id))
    if (!validIds.length) continue
    filtered.push({
      ...mod,
      statId: cnQueryableIds.has(mod.statId) ? mod.statId : validIds[0],
      queryIds: validIds
    })
  }
  return filtered
}

function getCnMatcherById(cnCatalog) {
  if (!cnCatalog) return null
  let index = cnMatcherIndexCache.get(cnCatalog)
  if (index) return index
  index = new Map()
  for (const entry of cnCatalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(cnCatalog, entry)) continue
    const matcher = entry.matchers?.[0]
    if (!matcher) continue
    for (const rawIds of Object.values(entry.ids || {})) {
      const ids = Array.isArray(rawIds) ? rawIds : [rawIds]
      for (const id of ids) {
        if (!index.has(id)) index.set(id, matcher)
      }
    }
  }
  cnMatcherIndexCache.set(cnCatalog, index)
  return index
}

function renderZhModLabel(cnCatalog, statId, values, textEn) {
  const cnMap = getCnMatcherById(cnCatalog)
  const tmpl = statId && cnMap ? cnMap.get(statId) : null
  if (tmpl) {
    const nums = Array.isArray(values) && values.length
      ? values
      : (String(textEn || '').match(/[+-]?\d+(?:\.\d+)?/g) || []).map(v => Number(v)).filter(Number.isFinite)
    let idx = 0
    return tmpl.replace(/#/g, () => {
      const val = nums[idx++]
      return val !== undefined ? String(Math.abs(val)) : '#'
    })
  }
  return pobLocalizer.modLine(textEn)
}

function classifyRetainRecommendation(slotName, textEn, sourceType, isEldritch) {
  if (isEldritch || sourceType === 'enchant') {
    return { recommendedRetain: false, retainReason: '' }
  }
  if (slotName === 'Boots' && /increased Movement Speed$/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '移速手感' }
  }
  // Bench-crafted mods can be re-crafted on a new base; keep them opt-in rather than auto-locked
  if (sourceType === 'crafted') {
    return { recommendedRetain: false, retainReason: '' }
  }
  if (/\+\d+\s+to\s+Level\s+of\s+(?:all\s+|Socketed\s+).*(?:Skill\s+|Support\s+)?Gems/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '宝石等级' }
  }
  if (/^Socketed Gems are Supported by Level\s+\d+/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '插槽辅助' }
  }
  if (/maximum number of.*(?:Spectres|Zombies|Skeletons|Golems)/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '召唤上限' }
  }
  if (/apply an additional Curse/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '额外诅咒' }
  }
  if (/Trigger a Socketed Spell/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '触发机制' }
  }
  if (/Mana Reservation Efficiency/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '魔力保留' }
  }
  if (/^Cannot be Frozen$/i.test(textEn)) {
    return { recommendedRetain: true, retainReason: '免疫机制' }
  }
  return { recommendedRetain: false, retainReason: '' }
}

function buildCrossSourceQueryIds(catalog, primaryId, sourceType) {
  if (!primaryId) return []
  if (primaryId.startsWith('pseudo.')) return [primaryId]
  const dot = primaryId.indexOf('.')
  if (dot <= 0) return [primaryId]
  const suffix = primaryId.slice(dot + 1)
  const suffixMap = getCatalogSuffixIndex(catalog).get(suffix)
  if (!suffixMap) return [primaryId]

  if (sourceType === 'implicit' || sourceType === 'enchant') {
    return [primaryId]
  }
  const ids = []
  for (const t of CROSS_SOURCE_EXPLICIT_TYPES) {
    const id = suffixMap.get(t)
    if (id && !ids.includes(id)) ids.push(id)
  }
  if (!ids.includes(primaryId)) ids.unshift(primaryId)
  return ids
}

function buildCatalogFallbackModTexts(textEn) {
  const candidates = [textEn]
  const raw = String(textEn || '').trim()
  if (!raw) return candidates

  // Singular/plural and wording normalizations observed on 3.30 official trade exports
  if (/^Has (\d+) Abyssal Socket$/i.test(raw)) {
    candidates.push(raw.replace(/^Has (\d+) Abyssal Socket$/i, 'Has $1 Abyssal Sockets'))
  }
  if (/^Projectiles Pierce an additional Target$/i.test(raw)) {
    candidates.push('Projectiles Pierce 1 additional Targets')
  }
  if (/^Non-Vaal Strike Skills target (\d+) additional nearby Enemies$/i.test(raw)) {
    candidates.push(raw.replace(/^Non-Vaal Strike Skills target (\d+) additional nearby Enemies$/i, 'Non-Vaal Strike Skills target $1 additional nearby Enemy'))
  }
  if (/^Trigger a Socketed Spell when you Use a Skill, with a (\d+(?:\.\d+)?) second Cooldown$/i.test(raw)) {
    candidates.push(raw.replace(
      /^Trigger a Socketed Spell when you Use a Skill, with a (\d+(?:\.\d+)?) second Cooldown$/i,
      'Trigger a Socketed Spell on Using a Skill, with a $1 second Cooldown Spells Triggered this way have 150% more Cost'
    ))
  }
  return candidates
}

function resolveModAgainstCatalog(catalog, { textEn, sourceType }, itemType, options = {}) {
  const { slotName = '', cnCatalog = null, serverId = '' } = options
  const allowedIdSet = serverId === 'cn' && cnCatalog ? getQueryableStatIdSet(cnCatalog) : null

  // 1. Check pseudo overrides for explicit/fractured/crafted mods so movement speed, life, single resists, etc. match across mod domains
  if (sourceType !== 'implicit' && sourceType !== 'enchant') {
    for (const rule of PSEUDO_OVERRIDES) {
      const m = textEn.match(rule.re)
      if (m) {
        if (allowedIdSet && !allowedIdSet.has(rule.id)) continue
        const val = rule.extractValue(m)
        const hasVal = Number.isFinite(val)
        return {
          statId: rule.id,
          queryIds: [rule.id],
          rawValues: hasVal ? [val] : [],
          valueMultiplier: 1,
          hasValue: hasVal,
          currentValue: hasVal ? val : null,
          defaultMin: hasVal ? val : null,
          queryable: true
        }
      }
    }
  }

  // 2. Match against international catalog using preferred type order
  const typeOrder = sourceType === 'implicit'
    ? ['implicit', 'explicit']
    : sourceType === 'enchant'
      ? ['enchant', 'implicit', 'explicit']
      : sourceType === 'crafted'
        ? ['crafted', 'explicit', 'fractured']
        : sourceType === 'fractured'
          ? ['fractured', 'explicit', 'crafted']
          : ['explicit', 'crafted', 'fractured', 'implicit']

  const localDomain = resolveSlotLocalDomain(itemType, slotName)
  const slotCategory = itemType || slotName || ''
  const ctx = { category: slotCategory, localDomain }
  const textCandidates = buildCatalogFallbackModTexts(textEn)
  let matched = null
  for (const candidateText of textCandidates) {
    for (const t of typeOrder) {
      const res = resolveCatalogStat(catalog, candidateText, t, ctx)
      if (res.match && (!allowedIdSet || allowedIdSet.has(res.match.id))) {
        matched = res.match
        break
      }
      const candidateList = res.candidates?.length
        ? res.candidates
        : (res.match ? [res.match] : [])
      const picked = pickBestSlotCandidate(candidateList, { localDomain, slotCategory, allowedIdSet })
      if (picked) {
        matched = picked
        break
      }
    }
    if (matched) break
  }

  if (!matched) {
    return {
      statId: null,
      queryIds: [],
      rawValues: [],
      valueMultiplier: 1,
      hasValue: false,
      currentValue: null,
      defaultMin: null,
      queryable: false
    }
  }

  const valueMultiplier = matched.valueMultiplier === -1 ? -1 : 1
  const values = Array.isArray(matched.values) ? matched.values.filter(Number.isFinite) : []
  // 命中 negatedMatchers 时 catalogCore 返回负值与 valueMultiplier=-1，
  // 此处统一转正数绝对值作为展示与下限基准，再由 tradeAdvisor.buildRetainedStatFilter 统一取负生成 { max: -n }。
  const normalizedValues = valueMultiplier === -1 ? values.map(v => Math.abs(v)) : values
  const isLowerBetter = /second Cooldown|reduced Mana Cost|reduced Attribute Requirements/i.test(textEn)
  let currentValue = null
  let defaultMin = null
  let hasValue = false
  if (normalizedValues.length === 1) {
    hasValue = true
    currentValue = Number(normalizedValues[0])
    defaultMin = isLowerBetter ? null : currentValue
  } else if (normalizedValues.length === 2) {
    hasValue = true
    currentValue = Math.round(((normalizedValues[0] + normalizedValues[1]) / 2) * 10) / 10
    defaultMin = isLowerBetter ? null : Math.floor((normalizedValues[0] + normalizedValues[1]) / 2)
  }

  let queryIds = buildCrossSourceQueryIds(catalog, matched.id, sourceType)
  if (allowedIdSet) {
    queryIds = queryIds.filter((id) => allowedIdSet.has(id))
  }
  return {
    statId: queryIds.includes(matched.id) ? matched.id : (queryIds[0] || null),
    queryIds,
    rawValues: values,
    valueMultiplier,
    hasValue: hasValue && !isLowerBetter,
    currentValue,
    defaultMin,
    queryable: queryIds.length > 0
  }
}

export async function loadEnglishTradeCatalog() {
  return await loadSharedTradeCatalog(INTL_CATALOG_PATH)
}

export async function loadCnTradeCatalog() {
  return await loadSharedTradeCatalog(CN_CATALOG_PATH)
}

/**
 * Build interactive retainable mod entries for a single equipment slot.
 */
export function extractRetainableModsForSlot(catalog, slot, itemTypeHint = '', cnCatalog = null, options = {}) {
  if (!slot || !slot.equipped) return []
  const itemType = itemTypeHint || slot.itemType || ''
  const parsed = parseSlotRawMods(slot)
  const seenKeys = new Set()
  const items = []

  for (const mod of parsed) {
    const resolved = resolveModAgainstCatalog(catalog, mod, itemType, {
      slotName: slot.slotName || '',
      cnCatalog,
      serverId: options?.serverId || ''
    })
    const { recommendedRetain, retainReason } = classifyRetainRecommendation(
      slot.slotName,
      mod.textEn,
      mod.sourceType,
      mod.isEldritch
    )
    const baseKey = resolved.statId
      ? `${mod.sourceType === 'implicit' || mod.sourceType === 'enchant' ? mod.sourceType : 'mod'}:${resolved.statId}`
      : `raw:${mod.textEn.toLowerCase()}`
    let modKey = baseKey
    let suffix = 2
    while (seenKeys.has(modKey)) {
      modKey = `${baseKey}#${suffix++}`
    }
    seenKeys.add(modKey)

    items.push({
      modKey,
      sourceType: mod.sourceType,
      isEldritch: Boolean(mod.isEldritch),
      synthetic: false,
      textEn: mod.textEn,
      textZh: renderZhModLabel(cnCatalog, resolved.statId, resolved.rawValues, mod.textEn),
      statId: resolved.statId,
      queryIds: resolved.queryIds,
      valueMultiplier: resolved.valueMultiplier,
      hasValue: resolved.hasValue,
      currentValue: resolved.currentValue,
      defaultMin: resolved.defaultMin,
      queryable: resolved.queryable,
      recommendedRetain: Boolean(recommendedRetain && resolved.queryable),
      retainReason
    })
  }

  // Convenience synthetic option for Boots if current boots lack Movement Speed
  if (slot.slotName === 'Boots' && !items.some(m => m.statId === 'pseudo.pseudo_increased_movement_speed')) {
    items.push({
      modKey: 'synthetic:pseudo.pseudo_increased_movement_speed',
      sourceType: 'explicit',
      isEldritch: false,
      synthetic: true,
      textEn: '25% increased Movement Speed',
      textZh: '移动速度提高（可选必带）',
      statId: 'pseudo.pseudo_increased_movement_speed',
      queryIds: ['pseudo.pseudo_increased_movement_speed'],
      valueMultiplier: 1,
      hasValue: true,
      currentValue: null,
      defaultMin: 25,
      queryable: true,
      recommendedRetain: false,
      retainReason: '移速手感'
    })
  }

  return items
}

/**
 * Enrich slotWeights array with currentMods extracted from snapshot.slots.
 */
export async function enrichSlotWeightsWithCurrentMods(slotWeights = [], snapshotSlots = [], options = {}) {
  if (!Array.isArray(slotWeights) || !slotWeights.length) return slotWeights || []
  let catalog = null
  let cnCatalog = null
  try {
    ;[catalog, cnCatalog] = await Promise.all([
      loadEnglishTradeCatalog(),
      loadCnTradeCatalog().catch(() => null)
    ])
  } catch {
    catalog = null
  }
  const slotMap = new Map((snapshotSlots || []).map(s => [s.slotName, s]))
  const resolvedServerId = String(options?.serverId || '')
  return slotWeights.map(entry => {
    const snapshotSlot = slotMap.get(entry.slotName)
    const currentMods = catalog && snapshotSlot
      ? extractRetainableModsForSlot(catalog, snapshotSlot, entry.itemType, cnCatalog, options)
      : (entry.currentMods || [])
    return {
      ...entry,
      currentMods,
      ...(resolvedServerId ? { currentModsServerId: resolvedServerId } : {})
    }
  })
}

/**
 * Resolve effective retained filters for a slot given user preferences.
 * - If preferences.retainedModsBySlot has an explicit key for slotName (including empty array []), honor it strictly.
 * - Otherwise, auto-enable mods marked recommendedRetain (e.g. Boots Movement Speed, +2 Minion Gems, Dual +1 Wand).
 */
export function resolveActiveRetainedMods(slotWeightEntry, retainedModsBySlot = {}) {
  const currentMods = Array.isArray(slotWeightEntry?.currentMods) ? slotWeightEntry.currentMods : []
  if (!currentMods.length) return []
  const queryableMap = new Map(currentMods.filter(m => m.queryable).map(m => [m.modKey, m]))
  const slotName = slotWeightEntry?.slotName

  const hasExplicitPref = retainedModsBySlot &&
    typeof retainedModsBySlot === 'object' &&
    Object.prototype.hasOwnProperty.call(retainedModsBySlot, slotName) &&
    Array.isArray(retainedModsBySlot[slotName])

  if (hasExplicitPref) {
    const resolved = []
    for (const sel of retainedModsBySlot[slotName]) {
      const mod = queryableMap.get(sel?.modKey)
      if (!mod) continue
      const parsedMin = sel?.min === '' || sel?.min === null || sel?.min === undefined
        ? null
        : Number(sel.min)
      resolved.push({
        ...mod,
        min: mod.hasValue && Number.isFinite(parsedMin) ? parsedMin : null
      })
    }
    return resolved
  }

  return currentMods
    .filter(m => m.queryable && m.recommendedRetain)
    .map(mod => ({
      ...mod,
      min: mod.hasValue && Number.isFinite(mod.defaultMin) ? mod.defaultMin : null
    }))
}
