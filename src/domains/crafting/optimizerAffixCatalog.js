import { catalogSourceLabel, ELDRITCH_ITEM_CLASSES, itemClassLabel } from './components/craftLabels.js'

const BASE_SOURCE_ORDER = Object.freeze([
  'base',
  'essence',
  'veiled',
  'delve',
  'incursion',
  'beast',
  'shaper',
  'elder',
  'crusader',
  'redeemer',
  'hunter',
  'warlord',
  'crafted'
])

const BEAST_ASPECT_SPECS = Object.freeze([
  { aspect: 'cat', label: '猫之势', search: '猫之势 aspect of the cat 野兽 势技能' },
  { aspect: 'avian', label: '鸟之势', search: '鸟之势 aspect of the avian 野兽 势技能' },
  { aspect: 'crab', label: '蟹之势', search: '蟹之势 aspect of the crab 野兽 势技能' },
  { aspect: 'spider', label: '蛛之势', search: '蛛之势 aspect of the spider 野兽 势技能' }
])

const ESSENCE_RANK_LABELS_CN = Object.freeze({
  1: '低语',
  2: '呢喃',
  3: '啼泣',
  4: '哀嚎',
  5: '咆哮',
  6: '尖啸',
  7: '破空'
})

const META_CRAFT_TEXT_RE = /(?:cannot be changed|cannot roll (?:attack|caster) modifiers|can have up to 3 crafted modifiers|不能改变|无法骰出(?:攻击|法术)词缀|可以拥有最多\s*3\s*个工艺词缀)/i
const META_CRAFT_GROUP_RE = /^ItemGenerationCan(?:HaveMultipleCraftedMods|not(?:Change(?:Prefixes|Suffixes)|Roll(?:Attack|Caster)Affixes))$/

export function normalizeEffectTemplate(text = '') {
  return String(text || '')
    .toLocaleLowerCase('zh-CN')
    .replace(/\(\s*[+-]?\d+(?:\.\d+)?\s*[—–~-]\s*[+-]?\d+(?:\.\d+)?\s*\)/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/#\s*(?:[—–~-]|to)\s*#/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isMetaCraftOption({ groupId = '', tier = null, text = '' } = {}) {
  if (tier?.metaCraft === true) return true
  const gid = String(groupId || tier?.groupId || '').trim()
  if (gid.startsWith('bench-meta:') || META_CRAFT_GROUP_RE.test(gid)) return true
  const raw = `${tier?.text || ''} ${tier?.displayText || ''} ${text || ''}`
  return META_CRAFT_TEXT_RE.test(raw)
}

export function compareTiersStrongestFirst(a, b, source = 'natural') {
  const isEssence = source === 'essence'
  const aVals = Array.isArray(a?.values) ? a.values : []
  const bVals = Array.isArray(b?.values) ? b.values : []
  if (aVals.length > 0 && bVals.length > 0 && aVals.length === bVals.length) {
    for (let i = 0; i < aVals.length; i += 1) {
      const aMin = Number(aVals[i]?.min ?? aVals[i]?.max ?? 0)
      const bMin = Number(bVals[i]?.min ?? bVals[i]?.max ?? 0)
      if (Number.isFinite(aMin) && Number.isFinite(bMin)) {
        // Negative beneficial ranges (e.g. -7..-6 mana cost vs -5 vs -4): more negative is stronger!
        const diff = (aMin < 0 && bMin < 0) ? (aMin - bMin) : (bMin - aMin)
        if (Math.abs(diff) > 1e-9) return diff
      }
      const aMax = Number(aVals[i]?.max ?? aVals[i]?.min ?? 0)
      const bMax = Number(bVals[i]?.max ?? bVals[i]?.min ?? 0)
      if (Number.isFinite(aMax) && Number.isFinite(bMax)) {
        const diffMax = (aMax < 0 && bMax < 0) ? (aMax - bMax) : (bMax - aMax)
        if (Math.abs(diffMax) > 1e-9) return diffMax
      }
    }
  }
  const aTier = Number(a?.tier)
  const bTier = Number(b?.tier)
  if (Number.isFinite(aTier) && Number.isFinite(bTier) && aTier !== bTier) {
    // Essence tiers in dataset.json are 1 (Whispering, weakest) .. 7 (Deafening, strongest)
    return isEssence ? (bTier - aTier) : (aTier - bTier)
  }
  return (Number(b?.requiredLevel) || 0) - (Number(a?.requiredLevel) || 0)
}

export function formatEssenceTierLabel(tier = {}) {
  const tierNum = Number(tier?.tier)
  const name = String(tier?.sourceItemName || tier?.sourceItem?.name || tier?.tierName || tier?.displayName || tier?.name || '').trim()
  if (/狂乱|Delirium/i.test(name)) return '狂乱精华'
  if (/极恐|Horror/i.test(name)) return '极恐精华'
  if (/错乱|Insanity/i.test(name)) return '错乱精华'
  if (/癔症|Hysteria/i.test(name)) return '癔症精华'
  if (ESSENCE_RANK_LABELS_CN[tierNum]) {
    return `T${tierNum} ${ESSENCE_RANK_LABELS_CN[tierNum]}`
  }
  if (/破空|Deafening/i.test(name)) return 'T7 破空'
  if (/尖啸|Shrieking/i.test(name)) return 'T6 尖啸'
  if (/咆哮|Screaming/i.test(name)) return 'T5 咆哮'
  if (/哀嚎|Wailing/i.test(name)) return 'T4 哀嚎'
  if (/啼泣|Weeping/i.test(name)) return 'T3 啼泣'
  if (/呢喃|Muttering/i.test(name)) return 'T2 呢喃'
  if (/低语|Whispering/i.test(name)) return 'T1 低语'
  return name || (Number.isFinite(tierNum) && tierNum > 0 ? `T${tierNum}` : '精华')
}

export function formatTargetTierSelectLabel(target = {}, tierOpt = {}) {
  if (target?.source === 'essence') {
    return `≥ ${formatEssenceTierLabel(tierOpt)}`
  }
  if (target?.source === 'beast') {
    return `≥ ${tierOpt?.tierName || '等级 20'}`
  }
  const tierNum = Number(tierOpt?.tier)
  return tierNum > 0 ? `≥ T${tierNum}` : `≥ ${tierOpt?.tierName || 'T0'}`
}

export function buildBeastAspectSuffixOptions(itemClass = '', query = '') {
  const cls = String(itemClass || '').trim()
  if (cls && /Flask$|Jewel$/i.test(cls)) return []
  const needle = String(query || '').trim().toLocaleLowerCase('zh-CN')
  const out = []
  for (const spec of BEAST_ASPECT_SPECS) {
    const text20 = `获得 20 级的主动技能${spec.label}`
    const text30 = `获得 30 级的主动技能${spec.label}`
    const searchable = `${spec.search} ${text20} ${text30}`.toLocaleLowerCase('zh-CN')
    if (needle && !searchable.includes(needle)) continue
    const id20 = `beast-aspect:${spec.aspect}:20`
    const id30 = `beast-aspect:${spec.aspect}:30`
    out.push({
      key: `beast|${id20}`,
      goalId: id20,
      modifierId: id20,
      groupId: 'beast-aspect',
      minTierId: id20,
      tier: 2,
      tierName: '等级 20',
      tierBadge: '20 级',
      affixType: 'suffix',
      name: spec.label,
      text: text20,
      source: 'beast',
      sourceLabel: '野兽之势',
      isCraftedOnSource: false,
      availableTiers: [
        { tierId: id30, tier: 1, tierName: '等级 30', text: text30, requiredLevel: 1, values: [{ min: 30, max: 30 }] },
        { tierId: id20, tier: 2, tierName: '等级 20', text: text20, requiredLevel: 1, values: [{ min: 20, max: 20 }] }
      ]
    })
  }
  return out
}

function sourcePriority(groupId, activeInfluences = []) {
  if (groupId === 'base') return 0
  const infIdx = activeInfluences.indexOf(groupId)
  if (infIdx >= 0) return 1 + infIdx
  const baseIdx = BASE_SOURCE_ORDER.indexOf(groupId)
  return baseIdx >= 0 ? 10 + baseIdx : 100
}

function normalizeTierRecord(tier, source = 'natural') {
  const tierNum = tier.tier != null ? Number(tier.tier) : 1
  const sourceItemName = String(tier.sourceItem?.name || tier.sourceItemName || '')
  const rawName = String(tier.displayName || tier.name || (Number.isFinite(tierNum) ? `T${tierNum}` : 'T1'))
  return {
    tierId: String(tier.id || tier.tierId || ''),
    tier: Number.isFinite(tierNum) ? tierNum : 1,
    tierName: source === 'essence' ? (sourceItemName || rawName) : rawName,
    sourceItemName,
    text: String(tier.displayText || tier.text || ''),
    rawText: String(tier.text || ''),
    requiredLevel: Number(tier.requiredLevel) || 1,
    values: Array.isArray(tier.values) ? tier.values : []
  }
}

function matchesModifierQuery(cand, needleTokens) {
  if (!needleTokens.length) return true
  const haystack = cand._searchable || ''
  return needleTokens.every((token) => haystack.includes(token))
}

function compareSameEffectVariants(a, b, { source, baseProfileId }) {
  if (source === 'crafted' && baseProfileId) {
    const aProfileRank = a._modifierProfileId === baseProfileId ? 0 : (a._modifierProfileId === 'default' ? 1 : 2)
    const bProfileRank = b._modifierProfileId === baseProfileId ? 0 : (b._modifierProfileId === 'default' ? 1 : 2)
    if (aProfileRank !== bProfileRank) return aProfileRank - bProfileRank
  }
  const strengthCmp = compareTiersStrongestFirst(a._bestTier, b._bestTier, source)
  if (strengthCmp !== 0) return strengthCmp
  const reqDiff = (b._bestTier.requiredLevel || 0) - (a._bestTier.requiredLevel || 0)
  if (reqDiff !== 0) return reqDiff
  return b.availableTiers.length - a.availableTiers.length
}

export function buildSideCatalogOptions({
  catalogResult = null,
  side = 'prefix',
  existingTargets = [],
  targetPoolId = '',
  allowSameGroupInPool = false,
  itemClass = '',
  baseProfileId = '',
  activeInfluences = [],
  query = '',
  limit = 400
} = {}) {
  const targetSide = side === 'suffix' ? 'suffix' : 'prefix'
  const resolvedBaseProfileId = String(baseProfileId || catalogResult?.baseProfileId || '')
  const resolvedPoolId = String(targetPoolId || '')
  const existingModifierIds = new Set()
  const existingGroupIds = new Set()
  const existingGoalIds = new Set()
  const pinnedGroupIds = new Set()

  // Only active (enabled !== false) targets block duplicate selection.
  // In match-pool mode (`allowSameGroupInPool: true`):
  // - Same pool allows mutually-exclusive mods sharing `groupId` (only blocks duplicate `modifierId`/`goalId` in the same pool)
  // - Still blocks any `groupId` already claimed by a pinned (required) target on the same side.
  for (const target of (Array.isArray(existingTargets) ? existingTargets : [])) {
    if (!target || target.enabled === false) continue
    if (allowSameGroupInPool) {
      if (target.pinned === true && target.groupId) {
        pinnedGroupIds.add(String(target.groupId))
      }
      const inSamePool = !resolvedPoolId || !target.poolId || String(target.poolId) === resolvedPoolId
      if (inSamePool) {
        if (target.modifierId) existingModifierIds.add(String(target.modifierId))
        if (target.goalId) existingGoalIds.add(String(target.goalId))
      }
    } else {
      if (target.modifierId) existingModifierIds.add(String(target.modifierId))
      if (target.groupId) existingGroupIds.add(String(target.groupId))
      if (target.goalId) existingGoalIds.add(String(target.goalId))
    }
  }

  const isDuplicateTarget = (cand) => {
    if (allowSameGroupInPool) {
      return Boolean(
        (cand.modifierId && existingModifierIds.has(String(cand.modifierId)))
        || (cand.goalId && existingGoalIds.has(String(cand.goalId)))
        || (cand.groupId && pinnedGroupIds.has(String(cand.groupId)))
      )
    }
    return Boolean(
      (cand.modifierId && existingModifierIds.has(String(cand.modifierId)))
      || (cand.groupId && existingGroupIds.has(String(cand.groupId)))
      || (cand.goalId && existingGoalIds.has(String(cand.goalId)))
    )
  }

  const needle = String(query || '').trim().toLocaleLowerCase('zh-CN')
  const needleTokens = needle ? needle.split(/\s+/).filter(Boolean) : []

  const groups = Array.isArray(catalogResult?.groups) ? [...catalogResult.groups] : []
  groups.sort((a, b) => sourcePriority(a.id, activeInfluences) - sourcePriority(b.id, activeInfluences))

  const opts = []
  const seenKeys = new Set()
  const craftedByTemplate = new Map()
  let beastInserted = false

  const appendBeastOptions = () => {
    if (beastInserted || targetSide !== 'suffix' || opts.length >= limit) return
    beastInserted = true
    const aspectOptions = buildBeastAspectSuffixOptions(itemClass, query)
    for (const aspectOpt of aspectOptions) {
      if (isDuplicateTarget(aspectOpt) || seenKeys.has(aspectOpt.key)) continue
      seenKeys.add(aspectOpt.key)
      opts.push(aspectOpt)
      if (opts.length >= limit) break
    }
  }

  for (const group of groups) {
    // Insert beast aspects right at their BASE_SOURCE_ORDER slot (before influences & crafted)
    if (!beastInserted && sourcePriority(group.id, activeInfluences) > sourcePriority('beast', activeInfluences)) {
      appendBeastOptions()
      if (opts.length >= limit) break
    }

    const source = group.id === 'base' ? 'natural' : group.id
    const families = Array.isArray(group?.[targetSide]) ? group[targetSide] : []
    for (const family of families) {
      const familySide = family.affixType === 'suffix' ? 'suffix' : 'prefix'
      if (familySide !== targetSide) continue

      const entryProfileByModId = new Map()
      for (const entry of (family.entries || [])) {
        if (entry?.id) entryProfileByModId.set(String(entry.id), String(entry.modifierProfileId || ''))
      }

      const byModifier = new Map()
      for (const tier of (family.tiers || [])) {
        if (tier.available === false) continue
        if (source === 'crafted' && isMetaCraftOption({ groupId: family.groupId, tier })) continue
        const modKey = String(tier.modifierId || family.familyId || family.id || tier.id)
        const list = byModifier.get(modKey) || []
        list.push(tier)
        byModifier.set(modKey, list)
      }

      // Build one candidate per modifierId, then collapse ONLY variants sharing the exact same
      // normalized effect template (e.g. "攻击附加 1 - 2 基础物理伤害" vs "攻击附加 (4—6) - (9—10) 基础物理伤害").
      const byEffectTemplate = new Map()
      for (const [modKey, rawTiers] of byModifier.entries()) {
        const availableTiers = rawTiers
          .map((t) => normalizeTierRecord(t, source))
          .filter((entry) => entry.tierId)
          .sort((a, b) => compareTiersStrongestFirst(a, b, source))
        if (!availableTiers.length) continue

        const bestTier = availableTiers[0]
        const rawBest = rawTiers.find((t) => String(t.id || t.tierId) === bestTier.tierId) || rawTiers[0]
        const groupId = String(family.groupId || rawBest?.groupId || '')
        const goalId = String(rawBest?.goalId || bestTier.tierId)
        const modifierId = String(rawBest?.modifierId || modKey)
        const modifierProfileId = String(rawBest?.modifierProfileId || entryProfileByModId.get(modifierId) || '')
        const optionKey = `${group.id}|${modifierId}|${bestTier.tierId}`
        const tierBadge = source === 'essence'
          ? formatEssenceTierLabel(bestTier)
          : (bestTier.tier > 0 ? `T${bestTier.tier}` : (bestTier.tierName || 'T0'))

        const searchable = [
          bestTier.text,
          bestTier.rawText,
          bestTier.tierName,
          bestTier.sourceItemName,
          rawBest?.modifierDisplayName,
          rawBest?.modifierName,
          catalogSourceLabel(group.id),
          ...availableTiers.map((t) => `${t.text} ${t.rawText} ${t.tierName}`)
        ].filter(Boolean).join(' ').toLocaleLowerCase('zh-CN')

        const cleanTiers = availableTiers.map(({ rawText, ...rest }) => rest)
        const candidate = {
          key: optionKey,
          goalId,
          modifierId,
          groupId,
          minTierId: bestTier.tierId,
          tier: bestTier.tier,
          tierName: bestTier.tierName,
          tierBadge,
          affixType: targetSide,
          name: String(rawBest?.modifierDisplayName || bestTier.text || family.displayName || family.name),
          text: bestTier.text,
          source,
          sourceLabel: catalogSourceLabel(group.id),
          isCraftedOnSource: group.id === 'crafted',
          availableTiers: cleanTiers,
          _bestTier: bestTier,
          _modifierProfileId: modifierProfileId,
          _effectTemplate: normalizeEffectTemplate(bestTier.text || bestTier.rawText || modifierId),
          _searchable: searchable
        }

        const tplKey = candidate._effectTemplate || modifierId
        const existingSameEffect = byEffectTemplate.get(tplKey)
        if (!existingSameEffect || compareSameEffectVariants(candidate, existingSameEffect, { source, baseProfileId: resolvedBaseProfileId }) < 0) {
          byEffectTemplate.set(tplKey, candidate)
        }
      }

      let familyCandidates = [...byEffectTemplate.values()]
      if (!familyCandidates.length) continue

      // Modifier-level query filter to prevent "search A, get B" inside multi-modifier families.
      // If backend matched the family via an alias not literally present in text, gracefully keep all.
      if (needleTokens.length && familyCandidates.length > 1) {
        const directMatches = familyCandidates.filter((cand) => matchesModifierQuery(cand, needleTokens))
        if (directMatches.length) {
          familyCandidates = directMatches
        }
      }

      for (const candidate of familyCandidates) {
        if (isDuplicateTarget(candidate)) continue
        if (source === 'crafted') {
          const craftTplKey = `${targetSide}|${candidate._effectTemplate || candidate.modifierId}`
          const prevCraft = craftedByTemplate.get(craftTplKey)
          if (!prevCraft || compareSameEffectVariants(candidate, prevCraft, { source: 'crafted', baseProfileId: resolvedBaseProfileId }) < 0) {
            craftedByTemplate.set(craftTplKey, candidate)
          }
          continue
        }
        if (seenKeys.has(candidate.key)) continue
        seenKeys.add(candidate.key)
        const { _bestTier, _modifierProfileId, _effectTemplate, _searchable, ...publicCand } = candidate
        opts.push(publicCand)
        if (opts.length >= limit) break
      }
      if (opts.length >= limit) break
    }
    if (opts.length >= limit) break
  }

  appendBeastOptions()

  if (opts.length < limit && craftedByTemplate.size) {
    for (const candidate of craftedByTemplate.values()) {
      if (seenKeys.has(candidate.key)) continue
      seenKeys.add(candidate.key)
      const { _bestTier, _modifierProfileId, _effectTemplate, _searchable, ...publicCand } = candidate
      opts.push(publicCand)
      if (opts.length >= limit) break
    }
  }

  return opts
}

export function buildEldritchSlotOptions({
  suggestions = [],
  activeTarget = null,
  side = 'exarch',
  itemClass = ''
} = {}) {
  const cls = String(itemClass || '').trim()
  const supportsClassFilter = ELDRITCH_ITEM_CLASSES.includes(cls)
  const expectedLabel = supportsClassFilter ? itemClassLabel(cls) : ''

  const filtered = (Array.isArray(suggestions) ? suggestions : []).filter((item) => {
    if (!item || !item.familyId) return false
    if (item.source && item.source !== side) return false
    if (!supportsClassFilter) return true
    if (Array.isArray(item.itemClasses) && item.itemClasses.length) {
      return item.itemClasses.includes(cls)
    }
    if (item.applicableLabel && expectedLabel) {
      return String(item.applicableLabel).includes(expectedLabel)
    }
    return true
  })

  if (activeTarget?.familyId && !filtered.some((item) => item.familyId === activeTarget.familyId)) {
    return [
      {
        familyId: String(activeTarget.familyId),
        displayName: String(activeTarget.text || activeTarget.familyId),
        exampleText: String(activeTarget.text || activeTarget.familyId),
        tierId: String(activeTarget.tierId || ''),
        tiers: Array.isArray(activeTarget.tiers) ? activeTarget.tiers : undefined,
        source: side,
        tier: Number(activeTarget.tier) || 4
      },
      ...filtered
    ]
  }

  return filtered
}
