import { pobLocalizer } from './localizer.js'
import { resolveResistanceGuardContext } from './resistanceMechanics.js'
import { extractEldritchImplicitsFromSlot } from './slotMods.js'

const ELDRITCH_SLOTS = new Set(['Helmet', 'Body Armour', 'Gloves', 'Boots'])
const SPECIAL_INFLUENCE_KEYS = ['shaper', 'elder', 'crusader', 'hunter', 'redeemer', 'warlord']
const SPECIAL_INFLUENCE_LINE_RE = /^(?:Shaper|Elder|Crusader|Hunter|Redeemer|Warlord) Item$/im
const SYNTHESISED_LINE_RE = /^Synthesised Item$/im

const ELEMENTS = ['fire', 'cold', 'lightning']
const ELEMENT_EN = { fire: 'Fire', cold: 'Cold', lightning: 'Lightning' }
const ELEMENT_ZH = { fire: '火焰抗性', cold: '冰霜抗性', lightning: '闪电抗性' }
const ELEMENT_SHORT_ZH = { fire: '火', cold: '冰', lightning: '闪' }

const SINGLE_ELE_RES_RE = /^\+(\d+)% to (Fire|Cold|Lightning) Resistance$/i
const DUAL_ELE_RES_RE = /^\+(\d+)% to (Fire|Cold|Lightning) and (Fire|Cold|Lightning) Resistances$/i
const ELE_CHAOS_RES_RE = /^\+(\d+)% to (Fire|Cold|Lightning) and Chaos Resistances$/i
const ALL_ELE_RES_RE = /^\+(\d+)% to all Elemental Resistances$/i

const METADATA_FOOTER_RE = /^(?:Corrupted|Mirrored|Split|Unidentified|Synthesised Item|Fractured Item|Shaper Item|Elder Item|Crusader Item|Hunter Item|Redeemer Item|Warlord Item|Searing Exarch Item|Eater of Worlds Item|Note:.*)$/i

export function stripTags(line) {
  let text = String(line || '').trim()
  const tags = new Set()
  while (text.startsWith('{')) {
    const closeIdx = text.indexOf('}')
    if (closeIdx <= 0) break
    tags.add(text.slice(1, closeIdx).trim().toLowerCase())
    text = text.slice(closeIdx + 1).trim()
  }
  return { text, tags }
}

export function parsePobRawSections(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n')
  const implicitsIdx = lines.findIndex(l => /^Implicits:\s*\d+/i.test(l.trim()))
  if (implicitsIdx < 0) {
    return {
      lines,
      implicitsIdx: -1,
      implicitCount: 0,
      headerLines: lines,
      implicitEntries: [],
      explicitEntries: [],
      footerLines: []
    }
  }

  const implicitCount = Number(lines[implicitsIdx].trim().match(/^Implicits:\s*(\d+)/i)?.[1] || 0)
  const headerLines = lines.slice(0, implicitsIdx)
  const implicitEntries = []
  const explicitEntries = []
  const footerLines = []

  let implicitSeen = 0
  for (let i = implicitsIdx + 1; i < lines.length; i++) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (implicitSeen < implicitCount && !METADATA_FOOTER_RE.test(trimmed)) {
      implicitSeen++
      const { text, tags } = stripTags(trimmed)
      const isEnchant = tags.has('enchant') || (tags.has('crafted') && /^Allocates\s+/i.test(text)) || /^Allocates\s+/i.test(text)
      implicitEntries.push({ rawLine: trimmed, text, tags, isEnchant, lineIndex: i })
    } else if (METADATA_FOOTER_RE.test(trimmed)) {
      footerLines.push(trimmed)
    } else {
      const { text, tags } = stripTags(trimmed)
      explicitEntries.push({ rawLine: trimmed, text, tags, lineIndex: i })
    }
  }

  return {
    lines,
    implicitsIdx,
    implicitCount,
    headerLines,
    implicitEntries,
    explicitEntries,
    footerLines
  }
}

export function rebuildPobRaw({ headerLines, implicitEntries, explicitEntries, footerLines }) {
  const out = [
    ...headerLines,
    `Implicits: ${implicitEntries.length}`,
    ...implicitEntries.map(e => e.rawLine),
    ...explicitEntries.map(e => e.rawLine),
    ...footerLines
  ]
  return out.join('\n')
}

function classifyModAffix(modText) {
  const text = stripTags(modText).text
  if (!text) return null

  // Explicit bench/common prefixes
  if (
    /^Non-Channelling Skills have -\d+ to Total Mana Cost/i.test(text) ||
    /^\+\d+ to maximum (?:Life|Energy Shield|Mana)$/i.test(text) ||
    /^\d+% increased maximum (?:Life|Energy Shield|Mana)$/i.test(text) ||
    /^\d+% increased (?:Armour|Evasion Rating|Energy Shield|Armour and Evasion|Armour and Energy Shield|Evasion and Energy Shield)$/i.test(text) ||
    /^\+\d+ to (?:Armour|Evasion Rating)$/i.test(text) ||
    /^\d+% increased Movement Speed$/i.test(text) ||
    /^Adds \d+ to \d+ (?:Physical|Fire|Cold|Lightning|Chaos) Damage/i.test(text) ||
    /^\d+% increased (?:Physical|Spell|Elemental|Fire|Cold|Lightning|Chaos|Damage)/i.test(text) ||
    /^Minions deal \d+% increased Damage$/i.test(text) ||
    /^\+\d+ to Level of (?:all|Socketed) .*Gems$/i.test(text) ||
    /^\d+% of Physical Damage from Hits taken as/i.test(text) ||
    /^\+\d+% Chance to Block (?:Attack|Spell) Damage/i.test(text) ||
    /^\d+% increased Elemental Damage with Attack Skills$/i.test(text)
  ) {
    return 'prefix'
  }

  // Explicit bench/common suffixes
  if (
    /Resistance[s]?$/i.test(text) ||
    /to (?:Strength|Dexterity|Intelligence|all Attributes)/i.test(text) ||
    /chance to Suppress Spell Damage$/i.test(text) ||
    /increased (?:Attack|Cast) Speed/i.test(text) ||
    /Minions have \d+% increased (?:Attack|Cast|Attack and Cast) Speed/i.test(text) ||
    /Minions have \d+% increased maximum Life/i.test(text) ||
    /Critical Strike (?:Chance|Multiplier)/i.test(text) ||
    /Accuracy Rating/i.test(text) ||
    /Regenerate .* per second/i.test(text) ||
    /Mana Regeneration Rate/i.test(text) ||
    /Stun and Block Recovery/i.test(text) ||
    /reduced Attribute Requirements/i.test(text) ||
    /Damage over Time Multiplier/i.test(text) ||
    /Rarity of Items found/i.test(text) ||
    /^Cannot be Frozen$/i.test(text)
  ) {
    return 'suffix'
  }

  return null
}

const AFFIX_BEARING_MOD_FIELDS = [
  ['explicitMods', 'explicit'],
  ['fracturedMods', 'fractured'],
  ['craftedMods', 'crafted'],
  ['mutatedMods', 'mutated'],
  ['veiledMods', 'veiled']
]

const NON_AFFIX_MOD_DOMAINS = new Set([
  'implicit',
  'enchant',
  'cosmetic',
  'pseudo',
  'utility',
  'crucible',
  'scourge'
])

const MULTICRAFT_MOD_RE = /Can have up to \d+ Crafted Modifiers/i

function normalizeTradeStatHash(hash) {
  return String(hash || '').trim().replace(/^stat\./i, '')
}

function inferAffixFromModName(name) {
  const clean = String(name || '').trim()
  if (!clean) return null
  if (/^of\s+/i.test(clean)) return 'suffix'
  return null
}

function inferAffixFromVeiledEntry(entry, modMeta) {
  const desc = typeof entry === 'string' ? entry : String(entry?.description || '')
  const image = typeof entry === 'object' && entry ? String(entry.image || '') : ''
  if (/\bPrefix\b/i.test(desc) || /^Prefix/i.test(image)) return 'prefix'
  if (/\bSuffix\b/i.test(desc) || /^Suffix/i.test(image)) return 'suffix'
  const modName = String(modMeta?.name || '')
  if (/^of\s+/i.test(modName)) return 'suffix'
  return null
}

function parseStructuredModMeta(modMeta, entry, domain) {
  const tier = String(modMeta?.tier || '').trim().toUpperCase()
  const desc = stripTags(typeof entry === 'string' ? entry : entry?.description || '').text
  const name = String(modMeta?.name || '').trim()

  if (/^P\d*$/.test(tier)) {
    return { affix: 'prefix', isCraftedRank: false, tier }
  }
  if (/^S\d*$/.test(tier)) {
    return { affix: 'suffix', isCraftedRank: false, tier }
  }
  if (/^R\d*$/.test(tier)) {
    return {
      affix: classifyModAffix(desc) || inferAffixFromModName(name),
      isCraftedRank: true,
      tier
    }
  }
  if (domain === 'veiled') {
    return {
      affix: inferAffixFromVeiledEntry(entry, modMeta),
      isCraftedRank: false,
      tier
    }
  }
  return {
    affix: classifyModAffix(desc) || inferAffixFromModName(name),
    isCraftedRank: false,
    tier
  }
}

function buildExtendedHashQueues(officialItem) {
  const hashes = officialItem?.extended?.hashes
  const byDomain = new Map()
  if (!hashes || typeof hashes !== 'object') return byDomain
  for (const [domainKey, entries] of Object.entries(hashes)) {
    if (!Array.isArray(entries)) continue
    const normDomain = String(domainKey || '').trim().toLowerCase()
    const domainMap = new Map()
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const statHash = normalizeTradeStatHash(pair[0])
      const indices = Array.isArray(pair[1]) ? pair[1] : null
      if (!statHash || !indices) continue
      if (!domainMap.has(statHash)) domainMap.set(statHash, [])
      domainMap.get(statHash).push(indices)
    }
    byDomain.set(normDomain, domainMap)
  }
  return byDomain
}

function resolveStructuredEntryDomain(entry, defaultDomain) {
  const flags = entry?.flags && typeof entry.flags === 'object' ? entry.flags : entry
  const rawDomain = String(entry?.domain || '').trim().toLowerCase()
  if (NON_AFFIX_MOD_DOMAINS.has(rawDomain)) return null
  if (flags?.crafted === true || rawDomain === 'crafted' || defaultDomain === 'crafted') return 'crafted'
  if (flags?.fractured === true || rawDomain === 'fractured' || defaultDomain === 'fractured') return 'fractured'
  if (flags?.veiled === true || rawDomain === 'veiled' || defaultDomain === 'veiled') return 'veiled'
  if (flags?.mutated === true || rawDomain === 'mutated' || defaultDomain === 'mutated') return 'mutated'
  return rawDomain || defaultDomain
}

/**
 * Extract accurate deduplicated affix instance counts from modern PoE 1 objectified
 * /api/trade/fetch mod arrays (explicitMods / fracturedMods / craftedMods / mutatedMods / veiledMods).
 *
 * Handles hybrid mods (e.g., "Oyster's" P2 contributing to both Armour and Life lines) by
 * deduplicating across merged description lines via extended.hashes mod indices (primary)
 * or (domain, affix, tier, name, level) mod signatures (fallback when hashes are absent).
 */
function extractStructuredAffixSummary(officialItem) {
  const empty = {
    hasModMetadata: false,
    craftedDescriptions: [],
    naturalPrefixes: 0,
    naturalSuffixes: 0,
    naturalUnknown: 0,
    craftedPrefixes: 0,
    craftedSuffixes: 0,
    craftedUnknown: 0,
    firstCraftedAffix: null,
    stringVeiledPrefixes: 0,
    stringVeiledSuffixes: 0
  }
  if (!officialItem || typeof officialItem !== 'object') return empty

  const hashQueuesByDomain = buildExtendedHashQueues(officialItem)
  const structuredEntries = []
  const craftedDescriptions = []
  let stringVeiledPrefixes = 0
  let stringVeiledSuffixes = 0
  let entrySeq = 0

  for (const [field, defaultDomain] of AFFIX_BEARING_MOD_FIELDS) {
    const list = officialItem[field]
    if (!Array.isArray(list) || !list.length) continue
    for (const rawEntry of list) {
      if (typeof rawEntry === 'string') {
        if (defaultDomain === 'veiled') {
          const vAffix = inferAffixFromVeiledEntry(rawEntry, null)
          if (vAffix === 'prefix') stringVeiledPrefixes++
          else if (vAffix === 'suffix') stringVeiledSuffixes++
        }
        continue
      }
      if (!rawEntry || typeof rawEntry !== 'object') continue
      const domain = resolveStructuredEntryDomain(rawEntry, defaultDomain)
      if (!domain) continue

      const mods = Array.isArray(rawEntry.mods) ? rawEntry.mods.filter(m => m && typeof m === 'object') : []
      const desc = stripTags(rawEntry.description || '').text
      const allCraftedRank = mods.length > 0 && mods.every(m => /^R\d*$/i.test(String(m?.tier || '').trim()))
      const isEntryCrafted = domain === 'crafted' || allCraftedRank

      if (isEntryCrafted && desc) {
        craftedDescriptions.push(desc)
      }

      let matchedIndices = null
      const statHash = normalizeTradeStatHash(rawEntry.hash)
      if (statHash && mods.length > 0) {
        const domainMap = hashQueuesByDomain.get(domain)
        const queue = domainMap?.get(statHash)
        if (Array.isArray(queue) && queue.length > 0) {
          const candidate = queue.shift()
          if (Array.isArray(candidate) && candidate.length === mods.length) {
            matchedIndices = candidate
          }
        }
      }

      structuredEntries.push({
        entryIdx: entrySeq++,
        domain,
        rawEntry,
        desc,
        mods,
        isEntryCrafted,
        matchedIndices
      })
    }
  }

  const hasModMetadata = structuredEntries.some(e => e.mods.length > 0 || e.domain === 'veiled')
  if (!hasModMetadata) {
    return {
      ...empty,
      craftedDescriptions,
      stringVeiledPrefixes,
      stringVeiledSuffixes
    }
  }

  // Verify extended.hashes indices map consistently to the same (name, tier) across merged lines
  let hashIndicesConsistent = true
  const hashSignatureCheck = new Map()
  for (const e of structuredEntries) {
    if (!e.matchedIndices) continue
    for (let j = 0; j < e.mods.length; j++) {
      const m = e.mods[j]
      const hKey = `${e.domain}:${e.matchedIndices[j]}`
      const mSig = `${String(m?.name || '').trim().toLowerCase()}|${String(m?.tier || '').trim().toUpperCase()}`
      const prev = hashSignatureCheck.get(hKey)
      if (prev && prev !== mSig) {
        hashIndicesConsistent = false
        break
      }
      hashSignatureCheck.set(hKey, mSig)
    }
    if (!hashIndicesConsistent) break
  }

  const naturalInstanceMap = new Map()
  const craftedInstanceMap = new Map()
  let firstCraftedAffix = null

  const recordInstance = (targetMap, key, affix) => {
    const existing = targetMap.get(key)
    if (!existing) {
      targetMap.set(key, { affix: affix || null })
    } else if (!existing.affix && affix) {
      existing.affix = affix
    }
  }

  for (const e of structuredEntries) {
    if (e.mods.length > 0) {
      const seenSigInEntry = new Map()
      for (let j = 0; j < e.mods.length; j++) {
        const modMeta = e.mods[j]
        const parsed = parseStructuredModMeta(modMeta, e.rawEntry, e.domain)
        const isCraftedMod = e.isEntryCrafted || parsed.isCraftedRank
        let instanceKey
        if (hashIndicesConsistent && e.matchedIndices) {
          instanceKey = `hash:${e.domain}:${e.matchedIndices[j]}`
        } else {
          const modName = String(modMeta?.name || '').trim().toLowerCase()
          const levelNorm = modMeta?.level != null && modMeta.level !== '' ? String(modMeta.level) : ''
          if (modName) {
            const baseSig = `sig:${e.domain}:${parsed.affix || 'unknown'}:${parsed.tier}:${modName}:${levelNorm}`
            const occ = seenSigInEntry.get(baseSig) || 0
            seenSigInEntry.set(baseSig, occ + 1)
            instanceKey = occ > 0 ? `${baseSig}#${occ}` : baseSig
          } else {
            instanceKey = `anon:${e.domain}:${e.entryIdx}:${j}`
          }
        }
        if (isCraftedMod) {
          recordInstance(craftedInstanceMap, instanceKey, parsed.affix)
          if (!firstCraftedAffix && parsed.affix) firstCraftedAffix = parsed.affix
        } else {
          recordInstance(naturalInstanceMap, instanceKey, parsed.affix)
        }
      }
    } else {
      const parsed = parseStructuredModMeta(null, e.rawEntry, e.domain)
      const fallbackKey = `fallback:${e.domain}:${e.entryIdx}`
      if (e.isEntryCrafted) {
        recordInstance(craftedInstanceMap, fallbackKey, parsed.affix)
        if (!firstCraftedAffix && parsed.affix) firstCraftedAffix = parsed.affix
      } else {
        recordInstance(naturalInstanceMap, fallbackKey, parsed.affix)
      }
    }
  }

  const countMap = map => {
    let prefixes = 0
    let suffixes = 0
    let unknown = 0
    for (const item of map.values()) {
      if (item.affix === 'prefix') prefixes++
      else if (item.affix === 'suffix') suffixes++
      else unknown++
    }
    return { prefixes, suffixes, unknown }
  }

  const nat = countMap(naturalInstanceMap)
  const crf = countMap(craftedInstanceMap)

  return {
    hasModMetadata: true,
    craftedDescriptions,
    naturalPrefixes: nat.prefixes + stringVeiledPrefixes,
    naturalSuffixes: nat.suffixes + stringVeiledSuffixes,
    naturalUnknown: nat.unknown,
    craftedPrefixes: crf.prefixes,
    craftedSuffixes: crf.suffixes,
    craftedUnknown: crf.unknown,
    firstCraftedAffix,
    stringVeiledPrefixes,
    stringVeiledSuffixes
  }
}

function distributeUnknownAffixes(usedPrefixes, usedSuffixes, unknownCount, maxAffix) {
  let prefixes = usedPrefixes
  let suffixes = usedSuffixes
  let remaining = unknownCount
  while (remaining > 0) {
    if (prefixes <= suffixes && prefixes < maxAffix) prefixes++
    else if (suffixes < maxAffix) suffixes++
    else if (prefixes < maxAffix) prefixes++
    else break
    remaining--
  }
  return { prefixes, suffixes }
}

function getCraftedModsFromSources(officialItem, translated, sections, structured = null) {
  if (Array.isArray(translated?.mods?.crafted) && translated.mods.crafted.length) {
    return translated.mods.crafted.map(m => stripTags(m).text).filter(Boolean)
  }
  if (Array.isArray(structured?.craftedDescriptions) && structured.craftedDescriptions.length) {
    return structured.craftedDescriptions
  }
  if (Array.isArray(officialItem?.craftedMods) && officialItem.craftedMods.length) {
    return officialItem.craftedMods
      .map(m => stripTags(typeof m === 'string' ? m : m?.description || '').text)
      .filter(Boolean)
  }
  return sections.explicitEntries
    .filter(e => e.tags.has('crafted'))
    .map(e => e.text)
    .filter(Boolean)
}

function findSwappableExplicitResEntries(sections) {
  const results = []
  for (let idx = 0; idx < sections.explicitEntries.length; idx++) {
    const entry = sections.explicitEntries[idx]
    if (
      entry.tags.has('fractured') ||
      entry.tags.has('crafted') ||
      entry.tags.has('enchant') ||
      entry.tags.has('exarch') ||
      entry.tags.has('eater') ||
      entry.tags.has('mutated') ||
      entry.tags.has('crucible')
    ) {
      continue
    }
    const match = entry.text.match(SINGLE_ELE_RES_RE)
    if (!match) continue
    results.push({
      explicitIdx: idx,
      element: match[2].toLowerCase(),
      value: Number(match[1]),
      entry
    })
  }
  return results
}

function sumItemElementalRes(sections) {
  const totals = { fire: 0, cold: 0, lightning: 0 }
  const allEntries = [...sections.implicitEntries, ...sections.explicitEntries]
  for (const entry of allEntries) {
    const t = entry.text
    let m = t.match(SINGLE_ELE_RES_RE)
    if (m) {
      totals[m[2].toLowerCase()] += Number(m[1]) || 0
      continue
    }
    m = t.match(DUAL_ELE_RES_RE)
    if (m) {
      totals[m[2].toLowerCase()] += Number(m[1]) || 0
      totals[m[3].toLowerCase()] += Number(m[1]) || 0
      continue
    }
    m = t.match(ELE_CHAOS_RES_RE)
    if (m) {
      totals[m[2].toLowerCase()] += Number(m[1]) || 0
      continue
    }
    m = t.match(ALL_ELE_RES_RE)
    if (m) {
      const v = Number(m[1]) || 0
      totals.fire += v
      totals.cold += v
      totals.lightning += v
    }
  }
  return totals
}

function sumItemAttributes(sections) {
  const totals = { str: 0, dex: 0, int: 0 }
  const allEntries = [...sections.implicitEntries, ...sections.explicitEntries]
  for (const entry of allEntries) {
    const t = entry.text
    let m = t.match(/^\+(\d+) to (Strength|Dexterity|Intelligence)$/i)
    if (m) {
      const v = Number(m[1]) || 0
      const key = m[2].toLowerCase().slice(0, 3)
      totals[key] += v
      continue
    }
    m = t.match(/^\+(\d+) to (Strength|Dexterity|Intelligence) and (Strength|Dexterity|Intelligence)$/i)
    if (m) {
      const v = Number(m[1]) || 0
      totals[m[2].toLowerCase().slice(0, 3)] += v
      totals[m[3].toLowerCase().slice(0, 3)] += v
      continue
    }
    m = t.match(/^\+(\d+) to all Attributes$/i)
    if (m) {
      const v = Number(m[1]) || 0
      totals.str += v
      totals.dex += v
      totals.int += v
    }
  }
  return totals
}

/**
 * Inspect whether an official trade item / translated PoB text can be modified
 * under strict PoE crafting rules (corrupted/mirrored/unique, influences, prefixes/suffixes).
 */
export function inspectCraftability(officialItem, translated, slotName = '') {
  const rawText = String(translated?.text || '')
  const sections = parsePobRawSections(rawText)

  const isCorrupted = Boolean(officialItem?.corrupted) || /^Corrupted$/im.test(rawText)
  const isMirrored = Boolean(officialItem?.mirrored || officialItem?.duplicated) || /^Mirrored$/im.test(rawText)
  const isUnidentified = officialItem?.identified === false || /^Unidentified$/im.test(rawText)
  const frameType = Number(officialItem?.frameType)
  const isUnique =
    frameType === 3 ||
    frameType === 9 ||
    String(translated?.rarity || '').toLowerCase() === 'unique' ||
    /^Rarity:\s*UNIQUE$/im.test(rawText)
  const isMagic =
    frameType === 1 ||
    String(translated?.rarity || '').toLowerCase() === 'magic' ||
    /^Rarity:\s*MAGIC$/im.test(rawText)

  const influences = officialItem?.influences && typeof officialItem.influences === 'object'
    ? officialItem.influences
    : {}
  const hasSpecialInfluence =
    SPECIAL_INFLUENCE_KEYS.some(key => Boolean(influences[key])) ||
    Boolean(officialItem?.shaper || officialItem?.elder) ||
    SPECIAL_INFLUENCE_LINE_RE.test(rawText)
  const isSynthesised =
    Boolean(officialItem?.synthesised) ||
    SYNTHESISED_LINE_RE.test(rawText) ||
    /^Synthesised\s+/i.test(String(officialItem?.typeLine || officialItem?.baseType || ''))

  const reasons = []
  if (isUnique) reasons.push('暗金装备不可改造')
  if (isCorrupted) reasons.push('已腐化装备不可改造')
  if (isMirrored) reasons.push('已镜像/复制装备不可改造')
  if (isUnidentified) reasons.push('未鉴定装备不可改造')

  const canModify = !isUnique && !isCorrupted && !isMirrored && !isUnidentified
  const canEldritch = canModify && ELDRITCH_SLOTS.has(slotName) && !hasSpecialInfluence && !isSynthesised
  if (canModify && ELDRITCH_SLOTS.has(slotName) && !canEldritch) {
    if (hasSpecialInfluence) reasons.push('含塑界/裂界/征服者势力，无法附加古灵隐式')
    if (isSynthesised) reasons.push('追忆基底无法附加古灵隐式')
  }

  const maxAffix = isMagic ? 1 : 3
  const structured = extractStructuredAffixSummary(officialItem)
  const craftedMods = getCraftedModsFromSources(officialItem, translated, sections, structured)
  const hasExistingCraft = craftedMods.length > 0
  const hasMulticraft = craftedMods.length >= 2 || craftedMods.some(m => MULTICRAFT_MOD_RE.test(m))

  let existingCraftAffix = null
  if (hasExistingCraft) {
    if (structured.firstCraftedAffix) {
      existingCraftAffix = structured.firstCraftedAffix
    }
    if (!existingCraftAffix) {
      const extCrafted = officialItem?.extended?.mods?.crafted
      if (Array.isArray(extCrafted) && extCrafted.length) {
        const tier = String(extCrafted[0]?.tier || '').trim().toUpperCase()
        if (tier.startsWith('P')) existingCraftAffix = 'prefix'
        else if (tier.startsWith('S')) existingCraftAffix = 'suffix'
      }
    }
    if (!existingCraftAffix) {
      existingCraftAffix = classifyModAffix(craftedMods[0]) || 'suffix'
    }
  }

  // Count non-crafted prefixes & suffixes (a single existing bench craft can be scoured for 1 Scouring Orb)
  let usedPrefixes = 0
  let usedSuffixes = 0
  const extExplicit = Array.isArray(officialItem?.extended?.mods?.explicit)
    ? officialItem.extended.mods.explicit
    : []
  const extFractured = Array.isArray(officialItem?.extended?.mods?.fractured)
    ? officialItem.extended.mods.fractured
    : []

  const extEntries = [...extExplicit, ...extFractured].filter(m => /^[PS]\d*$/i.test(String(m?.tier || '').trim()))
  if (structured.hasModMetadata) {
    const distributed = distributeUnknownAffixes(
      structured.naturalPrefixes,
      structured.naturalSuffixes,
      structured.naturalUnknown,
      maxAffix
    )
    usedPrefixes = distributed.prefixes
    usedSuffixes = distributed.suffixes
  } else if (extEntries.length > 0) {
    for (const mod of extEntries) {
      const tier = String(mod.tier || '').trim().toUpperCase()
      if (tier.startsWith('P')) usedPrefixes++
      else if (tier.startsWith('S')) usedSuffixes++
    }
    // If extended.mods.fractured is omitted in simplified payloads and fractured lines were not counted in explicit
    const fracturedEntries = sections.explicitEntries.filter(e => e.tags.has('fractured'))
    const plainExplicitCount = sections.explicitEntries.filter(
      e => !e.tags.has('crafted') && !e.tags.has('enchant') && !e.tags.has('fractured')
    ).length
    if (extFractured.length === 0 && fracturedEntries.length > 0 && extEntries.length <= plainExplicitCount) {
      for (const entry of fracturedEntries) {
        const affix = classifyModAffix(entry.text)
        if (affix === 'prefix') usedPrefixes++
        else if (affix === 'suffix') usedSuffixes++
      }
    }
    usedPrefixes += structured.stringVeiledPrefixes
    usedSuffixes += structured.stringVeiledSuffixes
  } else {
    // Heuristic fallback from non-crafted explicit + fractured lines
    const naturalLines = sections.explicitEntries.filter(e => !e.tags.has('crafted') && !e.tags.has('enchant'))
    let unknownCount = 0
    for (const entry of naturalLines) {
      const affix = classifyModAffix(entry.text)
      if (affix === 'prefix') usedPrefixes++
      else if (affix === 'suffix') usedSuffixes++
      else unknownCount++
    }
    usedPrefixes += structured.stringVeiledPrefixes
    usedSuffixes += structured.stringVeiledSuffixes
    const distributed = distributeUnknownAffixes(usedPrefixes, usedSuffixes, unknownCount, maxAffix)
    usedPrefixes = distributed.prefixes
    usedSuffixes = distributed.suffixes
  }

  // Multi-crafted items should not have their crafted mods stripped for a single bench craft
  if (hasMulticraft) {
    if (structured.hasModMetadata) {
      const distributedCrafted = distributeUnknownAffixes(
        usedPrefixes + structured.craftedPrefixes,
        usedSuffixes + structured.craftedSuffixes,
        structured.craftedUnknown,
        maxAffix
      )
      usedPrefixes = distributedCrafted.prefixes
      usedSuffixes = distributedCrafted.suffixes
    } else {
      let unknownCrafted = 0
      for (const modText of craftedMods) {
        const affix = MULTICRAFT_MOD_RE.test(modText) ? 'suffix' : classifyModAffix(modText)
        if (affix === 'prefix') usedPrefixes++
        else if (affix === 'suffix') usedSuffixes++
        else unknownCrafted++
      }
      const distributedCrafted = distributeUnknownAffixes(usedPrefixes, usedSuffixes, unknownCrafted, maxAffix)
      usedPrefixes = distributedCrafted.prefixes
      usedSuffixes = distributedCrafted.suffixes
    }
    reasons.push('含多大师工艺词缀，跳过单条工艺台替换')
  }

  usedPrefixes = Math.min(maxAffix, usedPrefixes)
  usedSuffixes = Math.min(maxAffix, usedSuffixes)

  const openPrefixes = canModify ? Math.max(0, maxAffix - usedPrefixes) : 0
  const openSuffixes = canModify ? Math.max(0, maxAffix - usedSuffixes) : 0

  const swappableResEntries = canModify ? findSwappableExplicitResEntries(sections) : []
  const canHarvestSwap = canModify && swappableResEntries.length > 0
  const canBenchCraft = canModify && !hasMulticraft && (openPrefixes > 0 || openSuffixes > 0)

  return {
    canModify,
    canEldritch,
    canHarvestSwap,
    canBenchCraft,
    usedPrefixes,
    usedSuffixes,
    maxAffix,
    openPrefixes,
    openSuffixes,
    hasExistingCraft,
    hasMulticraft,
    existingCraftAffix,
    existingCraftMod: craftedMods[0] || null,
    swappableResCount: swappableResEntries.length,
    isUnique,
    isCorrupted,
    isMirrored,
    isUnidentified,
    hasSpecialInfluence,
    isSynthesised,
    reasons
  }
}

function resolveElementalHeadroom(sections, slotGap, currentEleResDelta) {
  if (currentEleResDelta && typeof currentEleResDelta === 'object') {
    if (
      currentEleResDelta.fire != null ||
      currentEleResDelta.cold != null ||
      currentEleResDelta.lightning != null
    ) {
      return {
        fire: Number(currentEleResDelta.fire) || 0,
        cold: Number(currentEleResDelta.cold) || 0,
        lightning: Number(currentEleResDelta.lightning) || 0
      }
    }
    if (
      currentEleResDelta.fireRes != null ||
      currentEleResDelta.coldRes != null ||
      currentEleResDelta.lightningRes != null
    ) {
      const calcHeadroom = (val, max, overCap) => {
        const m = Number(max) || 75
        const v = Number(val) || 0
        if (v < m) return v - m
        if (overCap != null && Number.isFinite(Number(overCap))) return Number(overCap)
        return v - m
      }
      return {
        fire: calcHeadroom(currentEleResDelta.fireRes, currentEleResDelta.fireResMax, currentEleResDelta.fireResOverCap),
        cold: calcHeadroom(currentEleResDelta.coldRes, currentEleResDelta.coldResMax, currentEleResDelta.coldResOverCap),
        lightning: calcHeadroom(currentEleResDelta.lightningRes, currentEleResDelta.lightningResMax, currentEleResDelta.lightningResOverCap)
      }
    }
  }

  if (slotGap && typeof slotGap === 'object') {
    const itemRes = sumItemElementalRes(sections)
    return {
      fire: itemRes.fire - (Number(slotGap.fireResGap) || 0),
      cold: itemRes.cold - (Number(slotGap.coldResGap) || 0),
      lightning: itemRes.lightning - (Number(slotGap.lightningResGap) || 0)
    }
  }

  return null
}

function computeResDeficit(headroom) {
  let total = 0
  let uncapped = 0
  for (const el of ELEMENTS) {
    const h = Number(headroom[el]) || 0
    if (h < 0) {
      total += -h
      uncapped++
    }
  }
  return { total, uncapped }
}

/**
 * Plan 1~2 Harvest Elemental Resistance Swaps on non-fractured, non-implicit, non-crafted
 * single-element explicit resistance mods to eliminate or minimize elemental resistance deficits.
 */
export function planHarvestResSwaps(rawText, translated = null, slotGap = null, currentEleResDelta = null) {
  const text = String(rawText || translated?.text || '')
  if (!text) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: 0, afterDeficit: 0 }
  }

  if (/^(?:Corrupted|Mirrored|Unidentified)$/im.test(text) || /^Rarity:\s*UNIQUE$/im.test(text)) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: 0, afterDeficit: 0 }
  }

  const sections = parsePobRawSections(text)
  const headroom = resolveElementalHeadroom(sections, slotGap, currentEleResDelta)
  if (!headroom) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: 0, afterDeficit: 0 }
  }

  const initial = computeResDeficit(headroom)
  if (initial.total <= 0) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: 0, afterDeficit: 0 }
  }

  const swappable = findSwappableExplicitResEntries(sections)
  if (!swappable.length) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: initial.total, afterDeficit: initial.total }
  }

  // Track which elements already exist on the item as non-swappable or swappable single-res explicits
  // (PoE forbids two explicit single-res mods of the same element on one item)
  const fixedExplicitResElements = new Set()
  for (const entry of sections.explicitEntries) {
    if (entry.tags.has('crafted')) continue
    const m = entry.text.match(SINGLE_ELE_RES_RE)
    if (m && entry.tags.has('fractured')) {
      fixedExplicitResElements.add(m[2].toLowerCase())
    }
  }

  const candidatePlans = []

  const evaluatePlan = swaps => {
    const h = { ...headroom }
    const activeElements = new Set(fixedExplicitResElements)
    const swapByIdx = new Map(swaps.map(s => [s.explicitIdx, s.to]))

    for (const mod of swappable) {
      const targetEl = swapByIdx.get(mod.explicitIdx) || mod.element
      if (activeElements.has(targetEl)) return null // duplicate single-res element not allowed on item
      activeElements.add(targetEl)
    }

    for (const s of swaps) {
      h[s.from] -= s.value
      h[s.to] += s.value
    }
    const after = computeResDeficit(h)
    if (after.total >= initial.total) return null
    return { swaps, afterDeficit: after.total, afterUncapped: after.uncapped }
  }

  // 1-step plans
  for (const mod of swappable) {
    for (const target of ELEMENTS) {
      if (target === mod.element) continue
      const res = evaluatePlan([{ explicitIdx: mod.explicitIdx, from: mod.element, to: target, value: mod.value }])
      if (res) candidatePlans.push(res)
    }
  }

  // 2-step plans (if item has >= 2 swappable explicit single-res mods)
  if (swappable.length >= 2) {
    for (let i = 0; i < swappable.length; i++) {
      for (let j = i + 1; j < swappable.length; j++) {
        const m1 = swappable[i]
        const m2 = swappable[j]
        for (const t1 of ELEMENTS) {
          if (t1 === m1.element) continue
          for (const t2 of ELEMENTS) {
            if (t2 === m2.element) continue
            const res = evaluatePlan([
              { explicitIdx: m1.explicitIdx, from: m1.element, to: t1, value: m1.value },
              { explicitIdx: m2.explicitIdx, from: m2.element, to: t2, value: m2.value }
            ])
            if (res) candidatePlans.push(res)
          }
        }
      }
    }
  }

  if (!candidatePlans.length) {
    return { changed: false, rawText: text, steps: [], beforeDeficit: initial.total, afterDeficit: initial.total }
  }

  candidatePlans.sort((a, b) => {
    if (a.afterDeficit !== b.afterDeficit) return a.afterDeficit - b.afterDeficit
    if (a.afterUncapped !== b.afterUncapped) return a.afterUncapped - b.afterUncapped
    return a.swaps.length - b.swaps.length
  })

  const best = candidatePlans[0]
  const nextExplicitEntries = sections.explicitEntries.map((entry, idx) => {
    const swap = best.swaps.find(s => s.explicitIdx === idx)
    if (!swap) return entry
    const newLine = `+${swap.value}% to ${ELEMENT_EN[swap.to]} Resistance`
    return { ...entry, rawLine: newLine, text: newLine }
  })

  const updatedRawText = rebuildPobRaw({
    headerLines: sections.headerLines,
    implicitEntries: sections.implicitEntries,
    explicitEntries: nextExplicitEntries,
    footerLines: sections.footerLines
  })

  const steps = best.swaps.map(s => ({
    type: 'harvest',
    from: s.from,
    to: s.to,
    value: s.value,
    label: `庄园换抗：${ELEMENT_ZH[s.from]} → ${ELEMENT_ZH[s.to]}（+${s.value}%）`
  }))

  return {
    changed: true,
    rawText: updatedRawText,
    steps,
    beforeDeficit: initial.total,
    afterDeficit: best.afterDeficit
  }
}

// ============================================================================
// Eldritch Implicit Injection Helper
// ============================================================================
function applyEldritchImplicits(rawText, eldritchLines) {
  if (!rawText || !Array.isArray(eldritchLines) || !eldritchLines.length) {
    return { changed: false, rawText }
  }
  const sections = parsePobRawSections(rawText)
  if (sections.implicitsIdx < 0) {
    return { changed: false, rawText }
  }

  const existingNonEnchantImplicits = sections.implicitEntries
    .filter(e => !e.isEnchant)
    .map(e => e.text.toLowerCase())
  const targetClean = eldritchLines.slice(0, 2).map(l => stripTags(l).text).filter(Boolean)
  if (!targetClean.length) return { changed: false, rawText }

  const targetLower = targetClean.map(l => l.toLowerCase())
  if (
    existingNonEnchantImplicits.length === targetLower.length &&
    targetLower.every(t => existingNonEnchantImplicits.includes(t))
  ) {
    return { changed: false, rawText }
  }

  const preservedEnchants = sections.implicitEntries.filter(e => e.isEnchant)
  const newEldritchEntries = targetClean.map((line, i) => ({
    rawLine: `${i === 0 ? '{exarch}' : '{eater}'}${line}`,
    text: line,
    tags: new Set([i === 0 ? 'exarch' : 'eater']),
    isEnchant: false
  }))

  const headerLines = [...sections.headerLines]
  if (!headerLines.some(l => /^Searing Exarch Item$/i.test(l.trim()))) {
    headerLines.push('Searing Exarch Item')
  }
  if (targetClean.length >= 2 && !headerLines.some(l => /^Eater of Worlds Item$/i.test(l.trim()))) {
    headerLines.push('Eater of Worlds Item')
  }

  const updated = rebuildPobRaw({
    headerLines,
    implicitEntries: [...preservedEnchants, ...newEldritchEntries],
    explicitEntries: sections.explicitEntries,
    footerLines: sections.footerLines
  })
  return { changed: true, rawText: updated }
}

// ============================================================================
// Crafting Bench Pool & Optimizer
// ============================================================================
const ALL_GEAR_SLOTS = ['Helmet', 'Body Armour', 'Gloves', 'Boots', 'Amulet', 'Ring 1', 'Ring 2', 'Belt', 'Weapon 2']
const ARMOUR_SLOTS = ['Helmet', 'Body Armour', 'Gloves', 'Boots', 'Weapon 2']
const JEWELLERY_SLOTS = ['Amulet', 'Ring 1', 'Ring 2', 'Belt']
const WEAPON_SLOTS = ['Weapon 1', 'Weapon 2']

export const BENCH_CRAFTS = [
  // --- Suffixes: Resistances ---
  { id: 'res_fire', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+35% to Fire Resistance', labelZh: '+35% 火焰抗性', conflictRe: /^\+\d+% to Fire Resistance$/i, tags: ['fireRes'] },
  { id: 'res_cold', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+35% to Cold Resistance', labelZh: '+35% 冰霜抗性', conflictRe: /^\+\d+% to Cold Resistance$/i, tags: ['coldRes'] },
  { id: 'res_lightning', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+35% to Lightning Resistance', labelZh: '+35% 闪电抗性', conflictRe: /^\+\d+% to Lightning Resistance$/i, tags: ['lightningRes'] },
  { id: 'res_fire_cold', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20% to Fire and Cold Resistances', labelZh: '+20% 火焰与冰霜抗性', conflictRe: /Fire and Cold Resistances/i, tags: ['fireRes', 'coldRes'] },
  { id: 'res_fire_lightning', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20% to Fire and Lightning Resistances', labelZh: '+20% 火焰与闪电抗性', conflictRe: /Fire and Lightning Resistances/i, tags: ['fireRes', 'lightningRes'] },
  { id: 'res_cold_lightning', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20% to Cold and Lightning Resistances', labelZh: '+20% 冰霜与闪电抗性', conflictRe: /Cold and Lightning Resistances/i, tags: ['coldRes', 'lightningRes'] },
  { id: 'res_fire_chaos', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+16% to Fire and Chaos Resistances', labelZh: '+16% 火焰与混沌抗性', conflictRe: /Fire and Chaos Resistances/i, tags: ['fireRes', 'chaosRes'], statKeywords: ['chaos_resistance'] },
  { id: 'res_cold_chaos', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+16% to Cold and Chaos Resistances', labelZh: '+16% 冰霜与混沌抗性', conflictRe: /Cold and Chaos Resistances/i, tags: ['coldRes', 'chaosRes'], statKeywords: ['chaos_resistance'] },
  { id: 'res_lightning_chaos', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+16% to Lightning and Chaos Resistances', labelZh: '+16% 闪电与混沌抗性', conflictRe: /Lightning and Chaos Resistances/i, tags: ['lightningRes', 'chaosRes'], statKeywords: ['chaos_resistance'] },
  { id: 'res_all_ele', affix: 'suffix', slots: ['Amulet', 'Ring 1', 'Ring 2', 'Weapon 2'], mod: '+15% to all Elemental Resistances', labelZh: '+15% 全元素抗性', conflictRe: /to all Elemental Resistances/i, tags: ['fireRes', 'coldRes', 'lightningRes'] },

  // --- Suffixes: Attributes ---
  { id: 'attr_str', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+30 to Strength', labelZh: '+30 力量', conflictRe: /^\+\d+ to Strength$/i, tags: ['str'], statKeywords: ['strength'] },
  { id: 'attr_dex', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+30 to Dexterity', labelZh: '+30 敏捷', conflictRe: /^\+\d+ to Dexterity$/i, tags: ['dex'], statKeywords: ['dexterity'] },
  { id: 'attr_int', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+30 to Intelligence', labelZh: '+30 智慧', conflictRe: /^\+\d+ to Intelligence$/i, tags: ['int'], statKeywords: ['intelligence'] },
  { id: 'attr_str_dex', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20 to Strength and Dexterity', labelZh: '+20 力量与敏捷', conflictRe: /Strength and Dexterity/i, tags: ['str', 'dex'] },
  { id: 'attr_str_int', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20 to Strength and Intelligence', labelZh: '+20 力量与智慧', conflictRe: /Strength and Intelligence/i, tags: ['str', 'int'] },
  { id: 'attr_dex_int', affix: 'suffix', slots: ALL_GEAR_SLOTS, mod: '+20 to Dexterity and Intelligence', labelZh: '+20 敏捷与智慧', conflictRe: /Dexterity and Intelligence/i, tags: ['dex', 'int'] },

  // --- Suffixes: Accuracy / Speed / Crit / DoT ---
  { id: 'accuracy', affix: 'suffix', slots: ['Helmet', 'Gloves', 'Ring 1', 'Ring 2', 'Weapon 1'], mod: '+240 to Accuracy Rating', labelZh: '+240 命中值', conflictRe: /to Accuracy Rating/i, tags: ['hitChance'], statKeywords: ['accuracy'] },
  { id: 'attack_speed_gloves', affix: 'suffix', slots: ['Gloves'], mod: '10% increased Attack Speed', labelZh: '+10% 攻击速度', conflictRe: /increased Attack Speed$/i, statKeywords: ['attack_speed', 'stat_681332047', 'stat_210067635'] },
  { id: 'attack_speed_weapon', affix: 'suffix', slots: ['Weapon 1'], mod: '16% increased Attack Speed', labelZh: '+16% 攻击速度', conflictRe: /increased Attack Speed$/i, statKeywords: ['attack_speed', 'stat_210067635', 'stat_681332047'] },
  { id: 'cast_speed_weapon', affix: 'suffix', slots: ['Weapon 1'], mod: '16% increased Cast Speed', labelZh: '+16% 施法速度', conflictRe: /increased Cast Speed$/i, statKeywords: ['cast_speed', 'stat_2891184298'] },
  { id: 'cast_speed_jewellery', affix: 'suffix', slots: ['Amulet', 'Ring 1', 'Ring 2'], mod: '10% increased Cast Speed', labelZh: '+10% 施法速度', conflictRe: /increased Cast Speed$/i, statKeywords: ['cast_speed', 'stat_2891184298'] },
  { id: 'minion_speed_weapon', affix: 'suffix', slots: ['Weapon 1'], mod: 'Minions have 18% increased Attack Speed', labelZh: '召唤生物攻速 +18%', conflictRe: /Minions have \d+% increased Attack/i, statKeywords: ['minion', 'stat_2843100721', 'stat_1589917703'] },
  // Verified against PoB Data/ModMaster.lua:30 (AllResistancesMinionResistances, Suffix, Ring/Amulet)
  {
    id: 'minion_res_jewellery',
    affix: 'suffix',
    slots: ['Ring 1', 'Ring 2', 'Amulet'],
    mod: '+9% to all Elemental Resistances\nMinions have +12% to all Elemental Resistances',
    mods: ['+9% to all Elemental Resistances', 'Minions have +12% to all Elemental Resistances'],
    labelZh: '+9% 全抗 / 召唤全抗 +12%',
    conflictRe: /Minions have \+\d+% to all Elemental Resistances/i,
    tags: ['minionRes', 'fireRes', 'coldRes', 'lightningRes'],
    statKeywords: ['minion', 'stat_1423639565', '召唤生物全元素抗性']
  },
  // Verified against PoB Data/ModMaster.lua:254-255 (MinionLife, Suffix, Shield 16-20% / Ring 11-15%)
  {
    id: 'minion_life_shield',
    affix: 'suffix',
    slots: ['Weapon 2'],
    itemTypes: ['Shield'],
    mod: 'Minions have 20% increased maximum Life',
    labelZh: '召唤生物最大生命 +20%',
    conflictRe: /Minions have \d+% increased maximum Life/i,
    tags: ['minionLife'],
    statKeywords: ['minion', 'stat_770672621', '召唤生物最大生命']
  },
  {
    id: 'minion_life_ring',
    affix: 'suffix',
    slots: ['Ring 1', 'Ring 2'],
    mod: 'Minions have 15% increased maximum Life',
    labelZh: '召唤生物最大生命 +15%',
    conflictRe: /Minions have \d+% increased maximum Life/i,
    tags: ['minionLife'],
    statKeywords: ['minion', 'stat_770672621', '召唤生物最大生命']
  },
  { id: 'crit_chance_weapon', affix: 'suffix', slots: ['Weapon 1'], mod: '25% increased Critical Strike Chance', labelZh: '+25% 暴击率', conflictRe: /increased Critical Strike Chance$/i, statKeywords: ['critical_strike_chance', 'stat_2375316951', 'stat_587431675'] },
  { id: 'crit_multi_amulet', affix: 'suffix', slots: ['Amulet', 'Weapon 1'], mod: '+25% to Global Critical Strike Multiplier', labelZh: '+25% 全局暴击伤害加成', conflictRe: /Critical Strike Multiplier/i, statKeywords: ['critical_strike_multiplier', 'stat_3556824919'] },
  { id: 'dot_multi_weapon', affix: 'suffix', slots: ['Weapon 1', 'Amulet'], mod: '+18% to Damage over Time Multiplier', labelZh: '+18% 持续伤害加成', conflictRe: /Damage over Time Multiplier/i, statKeywords: ['dot_multi', 'damage_over_time'] },

  // --- Prefixes: Life / ES / Defences / MS / Damage / Mana Cost ---
  { id: 'mana_cost_minus', affix: 'prefix', slots: ['Ring 1', 'Ring 2', 'Amulet'], mod: 'Non-Channelling Skills have -7 to Total Mana Cost', labelZh: '非引导技能总魔力消耗 -7', conflictRe: /Total Mana Cost/i, tags: ['manaCost'], statKeywords: ['mana_cost'] },
  { id: 'life_body', affix: 'prefix', slots: ['Body Armour'], mod: '+85 to maximum Life', labelZh: '+85 最大生命', conflictRe: /^\+\d+ to maximum Life$/i, statKeywords: ['life', 'stat_3299347043', 'pseudo_total_life'] },
  { id: 'life_general', affix: 'prefix', slots: ['Helmet', 'Gloves', 'Boots', 'Belt', 'Amulet', 'Ring 1', 'Ring 2', 'Weapon 2'], mod: '+70 to maximum Life', labelZh: '+70 最大生命', conflictRe: /^\+\d+ to maximum Life$/i, statKeywords: ['life', 'stat_3299347043', 'pseudo_total_life'] },
  { id: 'es_body', affix: 'prefix', slots: ['Body Armour'], mod: '+75 to maximum Energy Shield', labelZh: '+75 最大能量护盾', conflictRe: /^\+\d+ to maximum Energy Shield$/i, statKeywords: ['energy_shield', 'stat_4052037485', 'stat_3489782002'] },
  { id: 'es_general', affix: 'prefix', slots: ['Helmet', 'Gloves', 'Boots', 'Amulet', 'Ring 1', 'Ring 2', 'Belt', 'Weapon 2'], mod: '+55 to maximum Energy Shield', labelZh: '+55 最大能量护盾', conflictRe: /^\+\d+ to maximum Energy Shield$/i, statKeywords: ['energy_shield', 'stat_4052037485', 'stat_3489782002'] },
  { id: 'phys_taken_as_body', affix: 'prefix', slots: ['Body Armour'], mod: '6% of Physical Damage from Hits taken as Fire Damage', labelZh: '6% 承受物理击中伤转火焰', conflictRe: /Physical Damage from Hits taken as/i, statKeywords: ['ehp', 'armour', 'phys'] },
  { id: 'phys_taken_as_helm', affix: 'prefix', slots: ['Helmet'], mod: '8% of Physical Damage from Hits taken as Fire Damage', labelZh: '8% 承受物理击中伤转火焰', conflictRe: /Physical Damage from Hits taken as/i, statKeywords: ['ehp', 'armour', 'phys'] },
  { id: 'ms_boots', affix: 'prefix', slots: ['Boots'], mod: '24% increased Movement Speed', labelZh: '+24% 移动速度', conflictRe: /increased Movement Speed$/i, statKeywords: ['movement_speed'] },
  { id: 'minion_dmg_gloves', affix: 'prefix', slots: ['Gloves', 'Helmet', 'Weapon 2'], mod: 'Minions deal 22% increased Damage', labelZh: '召唤生物伤害 +22%', conflictRe: /Minions deal \d+% increased Damage/i, statKeywords: ['minion', 'stat_1589917703'] },
  { id: 'minion_dmg_weapon', affix: 'prefix', slots: ['Weapon 1'], mod: 'Minions deal 55% increased Damage', labelZh: '召唤生物伤害 +55%', conflictRe: /Minions deal \d+% increased Damage/i, statKeywords: ['minion', 'stat_1589917703'] },
  { id: 'spell_dmg_weapon', affix: 'prefix', slots: ['Weapon 1'], mod: '65% increased Spell Damage', labelZh: '+65% 法术伤害', conflictRe: /increased Spell Damage$/i, statKeywords: ['spell_damage', 'stat_2974417149'] },
  { id: 'phys_pct_weapon', affix: 'prefix', slots: ['Weapon 1'], mod: '129% increased Physical Damage', labelZh: '+129% 局部物理伤害', conflictRe: /increased Physical Damage$/i, statKeywords: ['physical_damage', 'stat_1509134228'] },
  { id: 'edwa_jewellery', affix: 'prefix', slots: ['Belt', 'Ring 1', 'Ring 2', 'Amulet'], mod: '36% increased Elemental Damage with Attack Skills', labelZh: '+36% 攻击技能元素伤害', conflictRe: /Elemental Damage with Attack Skills/i, statKeywords: ['elemental_damage_with_attack', 'stat_387439868'] },
  { id: 'inc_dmg_gloves_jewellery', affix: 'prefix', slots: ['Gloves', 'Ring 1', 'Ring 2', 'Amulet'], mod: '17% increased Damage', labelZh: '+17% 伤害', conflictRe: /^\d+% increased Damage$/i, statKeywords: ['damage'] }
]

export function applyBenchCraft(rawText, craftEntry, craftability) {
  if (!craftEntry || !canUseAffix(craftability, craftEntry.affix)) return null
  const sections = parsePobRawSections(rawText)
  if (sections.implicitsIdx < 0) return null

  // Exclude existing crafted mods (they will be replaced) when checking natural mod conflicts
  const naturalEntries = sections.explicitEntries.filter(e => !e.tags.has('crafted'))
  const craftLines = Array.isArray(craftEntry.mods) && craftEntry.mods.length > 0
    ? craftEntry.mods.map(line => String(line || '').trim()).filter(Boolean)
    : [String(craftEntry.mod || '').trim()].filter(Boolean)
  if (!craftLines.length) return null

  if (craftEntry.conflictRe && naturalEntries.some(e => craftEntry.conflictRe.test(e.text))) {
    return null
  }
  // Avoid re-applying the exact same crafted mod or downgrading an existing stronger bench craft of the same family
  if (craftability.hasExistingCraft && craftability.existingCraftMod) {
    const existingLower = craftability.existingCraftMod.toLowerCase()
    if (existingLower === craftEntry.mod.toLowerCase() || craftLines.some(l => l.toLowerCase() === existingLower)) {
      return null
    }
    if (craftEntry.conflictRe && craftEntry.conflictRe.test(craftability.existingCraftMod)) {
      const curNum = Number(craftability.existingCraftMod.match(/\d+(?:\.\d+)?/)?.[0] || 0)
      const nextMatchedLine = craftLines.find(l => craftEntry.conflictRe.test(l)) || craftLines[0]
      const nextNum = Number(nextMatchedLine.match(/\d+(?:\.\d+)?/)?.[0] || 0)
      if (curNum >= nextNum) return null
    }
  }

  const nextExplicitEntries = [
    ...naturalEntries,
    ...craftLines.map(line => ({ rawLine: `{crafted}${line}`, text: line, tags: new Set(['crafted']) }))
  ]

  const updatedRaw = rebuildPobRaw({
    headerLines: sections.headerLines,
    implicitEntries: sections.implicitEntries,
    explicitEntries: nextExplicitEntries,
    footerLines: sections.footerLines
  })

  const affixZh = craftEntry.affix === 'prefix' ? '前缀' : '后缀'
  const actionLabel = craftability.hasExistingCraft
    ? `工艺台：替换原工艺 → ${craftEntry.labelZh}（${affixZh}）`
    : `工艺台：${craftEntry.labelZh}（空${affixZh}）`

  return {
    rawText: updatedRaw,
    step: {
      type: 'bench',
      craftId: craftEntry.id,
      affix: craftEntry.affix,
      replacedExisting: Boolean(craftability.hasExistingCraft),
      mod: craftEntry.mod,
      label: actionLabel
    }
  }
}

export function canUseAffix(craftability, affix) {
  if (!craftability || craftability.canModify === false || craftability.canBenchCraft === false) {
    return false
  }
  if (affix === 'prefix') return (Number(craftability.openPrefixes) || 0) > 0
  if (affix === 'suffix') return (Number(craftability.openSuffixes) || 0) > 0
  return false
}

function pickGapFillingBenchCraft(workingRaw, slotName, craftability, slotGap) {
  if (!slotGap || typeof slotGap !== 'object') return null
  const sections = parsePobRawSections(workingRaw)

  // Check remaining elemental res gaps
  const itemRes = sumItemElementalRes(sections)
  const eleDeficits = ELEMENTS
    .map(el => ({ el, deficit: Math.max(0, (Number(slotGap[`${el}ResGap`]) || 0) - itemRes[el]) }))
    .filter(d => d.deficit > 0)
    .sort((a, b) => b.deficit - a.deficit)

  const chaosGap = Math.max(0, Number(slotGap.chaosResGap) || 0)

  if (eleDeficits.length > 0 && canUseAffix(craftability, 'suffix')) {
    let targetId = null
    if (eleDeficits.length >= 2) {
      const pair = [eleDeficits[0].el, eleDeficits[1].el].sort().join('_')
      if (pair === 'cold_fire') targetId = 'res_fire_cold'
      else if (pair === 'fire_lightning') targetId = 'res_fire_lightning'
      else if (pair === 'cold_lightning') targetId = 'res_cold_lightning'
    } else {
      const singleEl = eleDeficits[0].el
      targetId = chaosGap >= 10 && eleDeficits[0].deficit <= 16
        ? `res_${singleEl}_chaos`
        : `res_${singleEl}`
    }
    const craft = BENCH_CRAFTS.find(c => c.id === targetId && c.slots.includes(slotName))
    if (craft) {
      const applied = applyBenchCraft(workingRaw, craft, craftability)
      if (applied) return applied
    }
    // Fallback to single res of largest deficit if dual conflicted
    const fallbackCraft = BENCH_CRAFTS.find(
      c => c.id === `res_${eleDeficits[0].el}` && c.slots.includes(slotName)
    )
    if (fallbackCraft) {
      const applied = applyBenchCraft(workingRaw, fallbackCraft, craftability)
      if (applied) return applied
    }
  }

  // Check remaining attribute gaps
  const itemAttrs = sumItemAttributes(sections)
  const attrDeficits = ['str', 'dex', 'int']
    .map(k => ({ key: k, deficit: Math.max(0, (Number(slotGap[`${k}Gap`]) || 0) - itemAttrs[k]) }))
    .filter(d => d.deficit > 0)
    .sort((a, b) => b.deficit - a.deficit)

  if (attrDeficits.length > 0 && canUseAffix(craftability, 'suffix')) {
    let targetId = `attr_${attrDeficits[0].key}`
    if (attrDeficits.length >= 2) {
      const pair = [attrDeficits[0].key, attrDeficits[1].key].sort().join('_')
      if (pair === 'dex_str') targetId = 'attr_str_dex'
      else if (pair === 'int_str') targetId = 'attr_str_int'
      else if (pair === 'dex_int') targetId = 'attr_dex_int'
    }
    const craft = BENCH_CRAFTS.find(c => c.id === targetId && c.slots.includes(slotName))
    if (craft) {
      const applied = applyBenchCraft(workingRaw, craft, craftability)
      if (applied) return applied
    }
  }

  // Check hit chance gap
  if ((Number(slotGap.hitChanceGap) || 0) > 0 && canUseAffix(craftability, 'suffix')) {
    const craft = BENCH_CRAFTS.find(c => c.id === 'accuracy' && c.slots.includes(slotName))
    if (craft) {
      const applied = applyBenchCraft(workingRaw, craft, craftability)
      if (applied) return applied
    }
  }

  // Check chaos res gap
  if (chaosGap >= 10 && canUseAffix(craftability, 'suffix')) {
    for (const id of ['res_fire_chaos', 'res_cold_chaos', 'res_lightning_chaos']) {
      const craft = BENCH_CRAFTS.find(c => c.id === id && c.slots.includes(slotName))
      if (!craft) continue
      const applied = applyBenchCraft(workingRaw, craft, craftability)
      if (applied) return applied
    }
  }

  return null
}

function pickValueBenchCraft(workingRaw, slotName, craftability, statWeights = [], objective = 'balanced', excludeMod = null) {
  const eligible = BENCH_CRAFTS.filter(c =>
    c.slots.includes(slotName) &&
    canUseAffix(craftability, c.affix) &&
    c.mod !== excludeMod &&
    Array.isArray(c.statKeywords) &&
    c.statKeywords.length > 0
  )
  if (!eligible.length) return null

  const weightEntries = Array.isArray(statWeights) ? statWeights : []
  const scored = eligible.map(craft => {
    let priority = 0
    for (const w of weightEntries) {
      const idStr = `${w?.id || ''} ${w?.label || ''} ${w?.labelZh || ''}`.toLowerCase()
      const weightVal = Number(w?.gainScore ?? w?.weight) || 0
      if (weightVal <= 0) continue
      if (craft.statKeywords.some(kw => idStr.includes(kw.toLowerCase()))) {
        priority = Math.max(priority, weightVal)
      }
    }
    // Sensible objective-based defaults when statWeights are sparse or missing;
    // keep build-locked crafts (e.g. minion-only mods) strictly gated on matching build weights
    if (priority === 0) {
      if (craft.id.startsWith('minion_')) {
        priority = 0
      } else if (craft.id === 'ms_boots') {
        priority = 0.9
      } else if (craft.id.startsWith('life_')) {
        priority = objective === 'ehp' ? 0.85 : 0.6
      } else if (craft.id.startsWith('es_')) {
        priority = objective === 'ehp' ? 0.75 : 0.45
      } else if (craft.id === 'res_fire_chaos') {
        priority = objective === 'ehp' ? 0.7 : 0.4
      } else if (craft.id === 'inc_dmg_gloves_jewellery') {
        priority = objective === 'dps' ? 0.75 : 0.45
      } else if (craft.id.includes('dmg') || craft.id.includes('speed') || craft.id.includes('crit')) {
        priority = objective === 'dps' ? 0.6 : 0.35
      } else {
        priority = 0.2
      }
    }
    return { craft, priority }
  }).filter(entry => entry.priority > 0)

  if (!scored.length) return null

  scored.sort((a, b) => b.priority - a.priority)
  for (const { craft } of scored) {
    const applied = applyBenchCraft(workingRaw, craft, craftability)
    if (applied) return applied
  }
  return null
}

/**
 * Generate deduplicated high-value crafted variants (up to 4 including unmodified baseline)
 * for a trade candidate item so PoB can batch-evaluate and select the strongest valid variant.
 *
 * Returns: Array<{ variantId, rawText, craftingSteps: [{ type: 'harvest'|'bench'|'eldritch', label }] }>
 */
export function generateCraftedVariants({
  officialItem = null,
  translated = null,
  slotName = '',
  slotInfo = null,
  slotGap = null,
  statWeights = [],
  objective = 'balanced'
} = {}) {
  const baseRawText = String(translated?.text || '').trim()
  if (!baseRawText) return []

  const variants = []
  const seenTexts = new Set()
  const addVariant = (variantId, rawText, craftingSteps) => {
    const key = String(rawText || '').trim()
    if (!key || seenTexts.has(key)) return
    seenTexts.add(key)
    variants.push({ variantId, rawText: key, craftingSteps })
  }

  addVariant('base', baseRawText, [])

  const craftability = inspectCraftability(officialItem, translated, slotName)
  if (!craftability.canModify) {
    return variants
  }

  let workingRaw = baseRawText
  let workingSteps = []

  // 1. Eldritch implicit inheritance (Helmet / Body Armour / Gloves / Boots)
  if (craftability.canEldritch) {
    const currentEldritch = [
      ...extractEldritchImplicitsFromSlot(slotInfo),
      ...(Array.isArray(slotGap?.eldritchImplicits) ? slotGap.eldritchImplicits : [])
    ]
    const uniqueEldritch = []
    const seenEld = new Set()
    for (const line of currentEldritch) {
      const clean = stripTags(line).text
      if (!clean) continue
      const k = clean.toLowerCase()
      if (seenEld.has(k)) continue
      seenEld.add(k)
      uniqueEldritch.push(clean)
    }

    if (uniqueEldritch.length > 0) {
      const eldRes = applyEldritchImplicits(workingRaw, uniqueEldritch)
      if (eldRes.changed) {
        workingRaw = eldRes.rawText
        const zhDesc = uniqueEldritch.slice(0, 2).map(m => pobLocalizer.modLine(m)).join(' / ')
        workingSteps = [
          {
            type: 'eldritch',
            implicits: uniqueEldritch.slice(0, 2),
            label: `古灵重洗：${zhDesc}`
          }
        ]
      }
    }
  }

  // 2. Harvest elemental resistance swap
  const harvestPlan = planHarvestResSwaps(workingRaw, translated, slotGap)
  if (harvestPlan.changed) {
    workingRaw = harvestPlan.rawText
    workingSteps = [...workingSteps, ...harvestPlan.steps]
  }

  if (workingSteps.length > 0) {
    const idParts = []
    if (workingSteps.some(s => s.type === 'eldritch')) idParts.push('eldritch')
    if (workingSteps.some(s => s.type === 'harvest')) idParts.push('harvest')
    addVariant(idParts.join('_') || 'crafted_base', workingRaw, workingSteps)
  }

  // 3. Bench craft optimization (gap-filling variant + high-value variant)
  if (craftability.canBenchCraft) {
    const gapBench = pickGapFillingBenchCraft(workingRaw, slotName, craftability, slotGap)
    if (gapBench) {
      addVariant(
        workingSteps.length ? 'crafted_gap' : 'bench_gap',
        gapBench.rawText,
        [...workingSteps, gapBench.step]
      )
    }

    if (variants.length < 4) {
      const valueBench = pickValueBenchCraft(
        workingRaw,
        slotName,
        craftability,
        statWeights,
        objective,
        gapBench?.step?.mod || null
      )
      if (valueBench) {
        addVariant(
          workingSteps.length ? 'crafted_value' : 'bench_value',
          valueBench.rawText,
          [...workingSteps, valueBench.step]
        )
      }
    }
  }

  return variants.slice(0, 4)
}

/**
 * Analyze whether single-item borrowing violations in referenceDiff.js can be easily
 * repaired via Harvest resistance swap, Crafting Bench, or Eldritch implicit rerolling.
 *
 * Returns: string[] (readable Chinese repairability tips)
 */
export function analyzeReferenceRepairability({
  rawText = '',
  slotName = '',
  violations = [],
  slotInfo = null
} = {}) {
  if (!Array.isArray(violations) || !violations.length) return []

  const codes = new Set(violations.map(v => v?.code).filter(Boolean))
  const hasResViolation = codes.has('RES_UNCAP') || codes.has('RES_DROP')
  const hasChaosViolation = codes.has('CHAOS_RES_UNCAP')
  const hasAttrViolation = codes.has('ATTR_DEFICIT')
  const hasSuppViolation = codes.has('SUPPRESSION_UNCAP')
  const hasManaReserveViolation = codes.has('MANA_OVER_RESERVED')
  const hasManaCostViolation = codes.has('MANA_INSUFFICIENT')

  if (
    !hasResViolation &&
    !hasChaosViolation &&
    !hasAttrViolation &&
    !hasSuppViolation &&
    !hasManaReserveViolation &&
    !hasManaCostViolation
  ) {
    return []
  }

  const craftability = inspectCraftability(null, { text: rawText }, slotName)
  const tips = []

  if (!craftability.canModify) {
    if (hasResViolation || hasAttrViolation || hasChaosViolation) {
      tips.push('该参考装备为暗金/已腐化/已镜像，无法直接改造，需通过其他槽位或天赋补齐缺口')
    }
    return tips
  }

  if (hasResViolation) {
    if (craftability.canHarvestSwap) {
      tips.push('缺口可修复：该装含可庄园换抗的非分裂单元素抗性，可通过庄园换抗轻松配平')
    }
    if (craftability.openSuffixes > 0) {
      const mode = craftability.hasExistingCraft && craftability.existingCraftAffix === 'suffix'
        ? '替换原后缀工艺'
        : '空后缀'
      tips.push(`缺口可修复：该装具备可用后缀位（${mode}），可在工艺台附魔单抗或双抗补齐`)
    }
  }

  if (hasChaosViolation && craftability.openSuffixes > 0) {
    tips.push('缺口可修复：可在工艺台后缀附魔元素+混沌混合抗性补平混抗缺口')
  }

  if (hasAttrViolation && craftability.openSuffixes > 0) {
    tips.push('缺口可修复：该装有可用后缀位，可在工艺台附魔 +30 单属性或 +20 双属性补齐')
  }

  if ((hasSuppViolation || hasManaReserveViolation) && craftability.canEldritch) {
    const curEldritch = extractEldritchImplicitsFromSlot(slotInfo)
    const extraHint = curEldritch.length
      ? `（可洗回当前装备的古灵隐式：${curEldritch.slice(0, 2).map(m => pobLocalizer.modLine(m)).join(' / ')}）`
      : ''
    tips.push(`缺口可修复：该防具基底支持古灵隐式，可通过红/蓝王通货洗回法术压制或魔力保留${extraHint}`)
  }

  if (
    hasManaCostViolation &&
    ['Ring 1', 'Ring 2', 'Amulet'].includes(slotName) &&
    craftability.openPrefixes > 0
  ) {
    tips.push('缺口可修复：饰品可用前缀可在工艺台附魔「非引导技能总魔力消耗 -7」')
  }

  return [...new Set(tips)]
}

const RESCUE_ELDRITCH_FALLBACKS = Object.freeze({
  Helmet: {
    manaReservation: { source: 'eater', mod: '7% increased Mana Reservation Efficiency of Skills', labelZh: '+7% 技能魔力保留效能' }
  },
  'Body Armour': {
    eleRes: { source: 'eater', mod: '+6% to all Elemental Resistances', labelZh: '+6% 全元素抗性' }
  },
  Gloves: {
    suppression: { source: 'eater', mod: '+5% chance to Suppress Spell Damage', labelZh: '+5% 法术压制率' }
  },
  Boots: {
    chaosRes: { source: 'exarch', mod: '+7% to Chaos Resistance', labelZh: '+7% 混沌抗性' }
  }
})

/**
 * Compute concrete post-swap hard deficits & elemental headroom when replacing a slot
 * with a reference item (respecting all resistance exemptions via resolveResistanceGuardContext).
 */
export function computeReferenceSwapDeficit(before = {}, after = {}, resistanceProfile = null) {
  const resGuard = resolveResistanceGuardContext(before, after, resistanceProfile ? { resistanceProfile } : {})
  const calcResState = (bVal, bMax, aVal, aMax, aOverCap, beforeExempt, afterExempt) => {
    const safeBMax = Number(bMax) || 75
    const safeAMax = Number(aMax) || 75
    const safeB = Number(bVal) || 0
    const safeA = Number(aVal) || 0
    if (afterExempt) {
      return { deficit: 0, headroom: 999 }
    }
    let deficit = 0
    if (beforeExempt) {
      if (safeA < safeAMax - 0.5) deficit = Math.ceil(safeAMax - safeA)
    } else if (safeB >= safeBMax - 0.5 && safeA < safeAMax - 0.5) {
      deficit = Math.ceil(safeAMax - safeA)
    } else if (safeB < safeBMax - 0.5 && safeA < safeB - 3) {
      deficit = Math.ceil(Math.max(safeB - safeA, safeAMax - safeA))
    }
    const headroom = safeA < safeAMax
      ? safeA - safeAMax
      : (aOverCap != null && Number.isFinite(Number(aOverCap)) ? Number(aOverCap) : safeA - safeAMax)
    return { deficit, headroom }
  }

  const fireState = calcResState(
    before.fireRes, before.fireResMax, after.fireRes, after.fireResMax, after.fireResOverCap,
    resGuard.beforeExemptFire, resGuard.exemptFire
  )
  const coldState = calcResState(
    before.coldRes, before.coldResMax, after.coldRes, after.coldResMax, after.coldResOverCap,
    resGuard.beforeExemptCold, resGuard.exemptCold
  )
  const lightningState = calcResState(
    before.lightningRes, before.lightningResMax, after.lightningRes, after.lightningResMax, after.lightningResOverCap,
    resGuard.beforeExemptLightning, resGuard.exemptLightning
  )

  let chaosResGap = 0
  if (!resGuard.exemptChaos && !after.chaosInoculation) {
    const bMax = Number(before.chaosResMax) || 75
    const aMax = Number(after.chaosResMax) || 75
    const bVal = Number(before.chaosRes) || 0
    const aVal = Number(after.chaosRes) || 0
    if (resGuard.beforeExemptChaos && !before.chaosInoculation) {
      if (aVal < 0) chaosResGap = Math.ceil(-aVal)
      else if (resGuard.afterDivineFlesh && aVal < aMax - 0.5) chaosResGap = Math.ceil(aMax - aVal)
    } else if (!before.chaosInoculation && bVal >= bMax - 0.5 && aVal < aMax - 0.5) {
      chaosResGap = Math.ceil(aMax - aVal)
    }
  }

  const attrGap = (aVal, aReq, bVal, bReq) => {
    const av = Number(aVal) || 0
    const ar = Number(aReq) || 0
    const bv = Number(bVal) || 0
    const br = Number(bReq) || 0
    if (av < ar && (bv >= br || (ar - av) > (br - bv))) {
      return Math.ceil(ar - av)
    }
    return 0
  }

  const strGap = attrGap(after.str, after.reqStr, before.str, before.reqStr)
  const dexGap = attrGap(after.dex, after.reqDex, before.dex, before.reqDex)
  const intGap = attrGap(after.int, after.reqInt, before.int, before.reqInt)

  const hitChanceGap = (Number(before.hitChance) || 0) >= 99.5 && (Number(after.hitChance) || 0) < 99.0
    ? Number((100 - (Number(after.hitChance) || 0)).toFixed(1))
    : 0
  const suppressionGap = (Number(before.spellSuppressionChance) || 0) >= 99.5 && (Number(after.spellSuppressionChance) || 0) < 99.0
    ? Math.ceil(100 - (Number(after.spellSuppressionChance) || 0))
    : 0

  const manaReservationGap = !after.bloodMagic && (Number(after.manaUnreserved) || 0) < 0 && (Number(before.manaUnreserved) || 0) >= 0
    ? Math.ceil(-(Number(after.manaUnreserved) || 0))
    : 0
  const reqAfterCost = Math.max(Number(after.manaCost) || 0, Number(after.maxActiveSkillManaCost) || 0)
  const afterManaPool = Number(after.effectiveCastPool ?? after.manaUnreserved) || 0
  const manaCostGap = !after.bloodMagic && reqAfterCost > 0 && afterManaPool < reqAfterCost
    ? Math.ceil(reqAfterCost - afterManaPool)
    : 0

  const hasAny =
    fireState.deficit > 0 ||
    coldState.deficit > 0 ||
    lightningState.deficit > 0 ||
    chaosResGap > 0 ||
    strGap > 0 ||
    dexGap > 0 ||
    intGap > 0 ||
    hitChanceGap > 0 ||
    suppressionGap > 0 ||
    manaReservationGap > 0 ||
    manaCostGap > 0

  return {
    fireResGap: fireState.deficit,
    coldResGap: coldState.deficit,
    lightningResGap: lightningState.deficit,
    chaosResGap,
    strGap,
    dexGap,
    intGap,
    hitChanceGap,
    suppressionGap,
    manaReservationGap,
    manaCostGap,
    eleHeadroom: {
      fire: fireState.headroom,
      cold: coldState.headroom,
      lightning: lightningState.headroom
    },
    hasAny
  }
}

/**
 * Format remaining post-swap deficits into a concise Chinese notice for UI display.
 */
export function formatDeficitSummary(deficit = null, violations = []) {
  const parts = []
  if (deficit && typeof deficit === 'object') {
    if (deficit.fireResGap > 0) parts.push(`火焰抗性 ${deficit.fireResGap}%`)
    if (deficit.coldResGap > 0) parts.push(`冰霜抗性 ${deficit.coldResGap}%`)
    if (deficit.lightningResGap > 0) parts.push(`闪电抗性 ${deficit.lightningResGap}%`)
    if (deficit.chaosResGap > 0) parts.push(`混沌抗性 ${deficit.chaosResGap}%`)
    if (deficit.strGap > 0) parts.push(`力量 ${deficit.strGap}`)
    if (deficit.dexGap > 0) parts.push(`敏捷 ${deficit.dexGap}`)
    if (deficit.intGap > 0) parts.push(`智慧 ${deficit.intGap}`)
    if (deficit.suppressionGap > 0) parts.push(`法术压制 ${deficit.suppressionGap}%`)
    if (deficit.hitChanceGap > 0) parts.push(`命中率 ${deficit.hitChanceGap}%`)
    if (deficit.manaReservationGap > 0) parts.push(`魔力保留 ${deficit.manaReservationGap}`)
    else if (deficit.manaCostGap > 0) parts.push(`可用施法魔力 ${deficit.manaCostGap}`)
  }
  if (parts.length) {
    return `换上后仍缺${parts.join('、')}，需在其他部位补足`
  }
  if (Array.isArray(violations) && violations.length) {
    return `换上后存在约束缺口：${violations.map(v => v?.message).filter(Boolean).join('；')}`
  }
  return ''
}

function pickTargetedBenchCraftsForDeficit(workingRaw, slotName, craftability, deficit) {
  if (!craftability?.canBenchCraft || !deficit) return []
  const picked = []
  const seenIds = new Set()

  const tryPick = (craftId) => {
    if (!craftId || seenIds.has(craftId)) return
    const craft = BENCH_CRAFTS.find(c => c.id === craftId && c.slots.includes(slotName))
    if (!craft || !canUseAffix(craftability, craft.affix)) return
    const applied = applyBenchCraft(workingRaw, craft, craftability)
    if (!applied) return
    seenIds.add(craftId)
    picked.push(applied)
  }

  const eleDeficits = [
    { el: 'fire', deficit: Number(deficit.fireResGap) || 0 },
    { el: 'cold', deficit: Number(deficit.coldResGap) || 0 },
    { el: 'lightning', deficit: Number(deficit.lightningResGap) || 0 }
  ].filter(d => d.deficit > 0).sort((a, b) => b.deficit - a.deficit)

  const attrDeficits = [
    { key: 'str', deficit: Number(deficit.strGap) || 0 },
    { key: 'dex', deficit: Number(deficit.dexGap) || 0 },
    { key: 'int', deficit: Number(deficit.intGap) || 0 }
  ].filter(d => d.deficit > 0).sort((a, b) => b.deficit - a.deficit)

  if (eleDeficits.length >= 3) {
    tryPick('res_all_ele')
  }
  if (eleDeficits.length >= 2) {
    const pair = [eleDeficits[0].el, eleDeficits[1].el].sort().join('_')
    if (pair === 'cold_fire') tryPick('res_fire_cold')
    else if (pair === 'fire_lightning') tryPick('res_fire_lightning')
    else if (pair === 'cold_lightning') tryPick('res_cold_lightning')
    tryPick(`res_${eleDeficits[0].el}`)
  } else if (eleDeficits.length === 1) {
    const singleEl = eleDeficits[0].el
    if ((Number(deficit.chaosResGap) || 0) > 0 && eleDeficits[0].deficit <= 16) {
      tryPick(`res_${singleEl}_chaos`)
    }
    tryPick(`res_${singleEl}`)
    if (eleDeficits[0].deficit <= 20) {
      const otherEl = ELEMENTS.find(el => el !== singleEl)
      const pair = [singleEl, otherEl].sort().join('_')
      if (pair === 'cold_fire') tryPick('res_fire_cold')
      else if (pair === 'fire_lightning') tryPick('res_fire_lightning')
      else if (pair === 'cold_lightning') tryPick('res_cold_lightning')
    }
  }

  if (attrDeficits.length >= 2) {
    const pair = [attrDeficits[0].key, attrDeficits[1].key].sort().join('_')
    if (pair === 'dex_str') tryPick('attr_str_dex')
    else if (pair === 'int_str') tryPick('attr_str_int')
    else if (pair === 'dex_int') tryPick('attr_dex_int')
    tryPick(`attr_${attrDeficits[0].key}`)
  } else if (attrDeficits.length === 1) {
    tryPick(`attr_${attrDeficits[0].key}`)
    if (attrDeficits[0].deficit <= 20) {
      const otherKey = ['str', 'dex', 'int'].find(k => k !== attrDeficits[0].key)
      const pair = [attrDeficits[0].key, otherKey].sort().join('_')
      if (pair === 'dex_str') tryPick('attr_str_dex')
      else if (pair === 'int_str') tryPick('attr_str_int')
      else if (pair === 'dex_int') tryPick('attr_dex_int')
    }
  }

  if ((Number(deficit.chaosResGap) || 0) > 0) {
    tryPick('res_fire_chaos')
    tryPick('res_cold_chaos')
    tryPick('res_lightning_chaos')
  }

  if ((Number(deficit.hitChanceGap) || 0) > 0) {
    tryPick('accuracy')
  }

  if ((Number(deficit.manaCostGap) || 0) > 0) {
    tryPick('mana_cost_minus')
  }

  return picked.slice(0, 2)
}

/**
 * Generate targeted crafting rescue variants for a single-swap-blocked reference Rare item:
 * 1) Harvest elemental resistance swap based on true post-swap character headroom
 * 2) Crafting bench fill / replace `{crafted}` for remaining resist, attribute, accuracy, or mana cost gaps
 * 3) Eldritch implicit inheritance / lesser implicit repair for non-influenced non-corrupted 4-armour slots
 *
 * Returns up to 5 deduplicated variants (excluding the unmodified item text).
 */
export function generateReferenceRescueVariants({
  rawText = '',
  slotName = '',
  curSlot = null,
  before = {},
  after = {},
  violations = [],
  resistanceProfile = null
} = {}) {
  const baseRaw = String(rawText || '').trim()
  if (!baseRaw || !slotName) return []

  const craftability = inspectCraftability(null, { text: baseRaw }, slotName)
  if (!craftability.canModify) return []

  const deficit = computeReferenceSwapDeficit(before, after, resistanceProfile)
  if (!deficit.hasAny) return []

  const variants = []
  const seen = new Set([baseRaw])
  const addVariant = (variantId, nextRaw, craftingSteps) => {
    const clean = String(nextRaw || '').trim()
    if (!clean || seen.has(clean) || !Array.isArray(craftingSteps) || !craftingSteps.length) return
    seen.add(clean)
    variants.push({ variantId, rawText: clean, craftingSteps })
  }

  // Step A: Eldritch implicit inheritance / targeted lesser implicit (Helmet/Body Armour/Gloves/Boots)
  let eldritchBaseRaw = baseRaw
  let eldritchBaseSteps = []
  if (craftability.canEldritch) {
    const curEldritch = extractEldritchImplicitsFromSlot(curSlot)
    const fallbackPool = RESCUE_ELDRITCH_FALLBACKS[slotName] || {}
    const needsEldritchFix =
      deficit.suppressionGap > 0 ||
      deficit.manaReservationGap > 0 ||
      (slotName === 'Body Armour' && (deficit.fireResGap > 0 || deficit.coldResGap > 0 || deficit.lightningResGap > 0)) ||
      (slotName === 'Boots' && deficit.chaosResGap > 0)

    if (curEldritch.length > 0 && (needsEldritchFix || violations.some(v => ['SUPPRESSION_UNCAP', 'MANA_OVER_RESERVED', 'RES_UNCAP', 'CHAOS_RES_UNCAP'].includes(v?.code)))) {
      const eldRes = applyEldritchImplicits(baseRaw, curEldritch)
      if (eldRes.changed) {
        const chosen = curEldritch.slice(0, 2)
        const zhDesc = chosen.map(m => pobLocalizer.modLine(m)).join(' / ')
        const step = {
          type: 'eldritch',
          tier: 'lesser',
          implicits: chosen,
          sources: chosen.length >= 2 ? ['exarch', 'eater'] : ['exarch'],
          expectedRolls: chosen.length >= 2 ? 5 : 4,
          label: `古灵重洗：${zhDesc}`
        }
        eldritchBaseRaw = eldRes.rawText
        eldritchBaseSteps = [step]
        addVariant('rescue_eldritch', eldritchBaseRaw, eldritchBaseSteps)
      }
    } else if (needsEldritchFix) {
      const pickedFallback =
        (deficit.manaReservationGap > 0 && fallbackPool.manaReservation) ||
        (deficit.suppressionGap > 0 && fallbackPool.suppression) ||
        ((deficit.fireResGap > 0 || deficit.coldResGap > 0 || deficit.lightningResGap > 0) && fallbackPool.eleRes) ||
        (deficit.chaosResGap > 0 && fallbackPool.chaosRes) ||
        null
      if (pickedFallback) {
        const eldRes = applyEldritchImplicits(baseRaw, [pickedFallback.mod])
        if (eldRes.changed) {
          const bossZh = pickedFallback.source === 'eater' ? '蓝王次级溶液' : '红王次级余烬'
          const step = {
            type: 'eldritch',
            tier: 'lesser',
            source: pickedFallback.source,
            sources: [pickedFallback.source],
            expectedRolls: 4,
            implicits: [pickedFallback.mod],
            label: `${bossZh}：${pickedFallback.labelZh}`
          }
          eldritchBaseRaw = eldRes.rawText
          eldritchBaseSteps = [step]
          addVariant('rescue_eldritch_lesser', eldritchBaseRaw, eldritchBaseSteps)
        }
      }
    }
  }

  // Step B: Harvest elemental resistance swap on base item (using exact post-swap headroom)
  const harvestPlan = planHarvestResSwaps(baseRaw, null, null, deficit.eleHeadroom)
  let postHarvestDeficit = { ...deficit }
  if (harvestPlan.changed) {
    addVariant('rescue_harvest', harvestPlan.rawText, harvestPlan.steps)
    const updatedHeadroom = { ...deficit.eleHeadroom }
    for (const s of harvestPlan.steps) {
      updatedHeadroom[s.from] = (Number(updatedHeadroom[s.from]) || 0) - (Number(s.value) || 0)
      updatedHeadroom[s.to] = (Number(updatedHeadroom[s.to]) || 0) + (Number(s.value) || 0)
    }
    postHarvestDeficit = {
      ...deficit,
      fireResGap: updatedHeadroom.fire < 0 ? Math.ceil(-updatedHeadroom.fire) : 0,
      coldResGap: updatedHeadroom.cold < 0 ? Math.ceil(-updatedHeadroom.cold) : 0,
      lightningResGap: updatedHeadroom.lightning < 0 ? Math.ceil(-updatedHeadroom.lightning) : 0,
      eleHeadroom: updatedHeadroom
    }
  }

  // Step C: Bench craft directly on base item (for single-step cheap rescue)
  if (craftability.canBenchCraft) {
    const directBenchList = pickTargetedBenchCraftsForDeficit(baseRaw, slotName, craftability, deficit)
    for (let i = 0; i < directBenchList.length; i++) {
      addVariant(`rescue_bench_${i}`, directBenchList[i].rawText, [directBenchList[i].step])
    }
  }

  // Step D: Combined Harvest + Bench (e.g., swap Fire -> Cold AND bench +30 Strength or second res)
  if (harvestPlan.changed && craftability.canBenchCraft) {
    const comboBenchList = pickTargetedBenchCraftsForDeficit(harvestPlan.rawText, slotName, craftability, postHarvestDeficit)
    for (let i = 0; i < comboBenchList.length; i++) {
      addVariant(
        `rescue_harvest_bench_${i}`,
        comboBenchList[i].rawText,
        [...harvestPlan.steps, comboBenchList[i].step]
      )
    }
  }

  // Step E: Combined Eldritch + Harvest + Bench (when armour needs both eldritch and res/attr repair)
  if (eldritchBaseSteps.length > 0) {
    let workingRaw = eldritchBaseRaw
    let workingSteps = [...eldritchBaseSteps]
    const eldHarvest = planHarvestResSwaps(workingRaw, null, null, deficit.eleHeadroom)
    let remDeficit = deficit
    if (eldHarvest.changed) {
      workingRaw = eldHarvest.rawText
      workingSteps = [...workingSteps, ...eldHarvest.steps]
      addVariant('rescue_eldritch_harvest', workingRaw, workingSteps)
      remDeficit = postHarvestDeficit
    }
    if (craftability.canBenchCraft) {
      const eldBench = pickTargetedBenchCraftsForDeficit(workingRaw, slotName, craftability, remDeficit)
      if (eldBench[0]) {
        addVariant(
          'rescue_eldritch_full',
          eldBench[0].rawText,
          [...workingSteps, eldBench[0].step]
        )
      }
    }
  }

  return variants.slice(0, 5)
}
