import { catalogSourceLabel, ELDRITCH_ITEM_CLASSES, itemClassLabel } from './components/craftLabels.js'

const BASE_SOURCE_ORDER = Object.freeze([
  'base',
  'essence',
  'veiled',
  'delve',
  'incursion',
  'crafted',
  'beast',
  'shaper',
  'elder',
  'crusader',
  'redeemer',
  'hunter',
  'warlord'
])

const BEAST_ASPECT_SPECS = Object.freeze([
  { aspect: 'cat', label: '猫之势', search: '猫之势 aspect of the cat 野兽 势技能' },
  { aspect: 'avian', label: '鸟之势', search: '鸟之势 aspect of the avian 野兽 势技能' },
  { aspect: 'crab', label: '蟹之势', search: '蟹之势 aspect of the crab 野兽 势技能' },
  { aspect: 'spider', label: '蛛之势', search: '蛛之势 aspect of the spider 野兽 势技能' }
])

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

function normalizeTierRecord(tier) {
  const tierNum = tier.tier != null ? Number(tier.tier) : 1
  return {
    tierId: String(tier.id || tier.tierId || ''),
    tier: Number.isFinite(tierNum) ? tierNum : 1,
    tierName: String(tier.displayName || tier.name || (Number.isFinite(tierNum) ? `T${tierNum}` : 'T1')),
    text: String(tier.displayText || tier.text || ''),
    requiredLevel: Number(tier.requiredLevel) || 1,
    values: Array.isArray(tier.values) ? tier.values : []
  }
}

export function buildSideCatalogOptions({
  catalogResult = null,
  side = 'prefix',
  existingTargets = [],
  itemClass = '',
  activeInfluences = [],
  query = '',
  limit = 220
} = {}) {
  const targetSide = side === 'suffix' ? 'suffix' : 'prefix'
  const existingModifierIds = new Set()
  const existingGroupIds = new Set()
  const existingGoalIds = new Set()

  for (const target of (Array.isArray(existingTargets) ? existingTargets : [])) {
    if (!target) continue
    if (target.modifierId) existingModifierIds.add(String(target.modifierId))
    if (target.groupId) existingGroupIds.add(String(target.groupId))
    if (target.goalId) existingGoalIds.add(String(target.goalId))
  }

  const isDuplicate = (cand) => Boolean(
    (cand.modifierId && existingModifierIds.has(String(cand.modifierId)))
    || (cand.groupId && existingGroupIds.has(String(cand.groupId)))
    || (cand.goalId && existingGoalIds.has(String(cand.goalId)))
  )

  const groups = Array.isArray(catalogResult?.groups) ? [...catalogResult.groups] : []
  groups.sort((a, b) => sourcePriority(a.id, activeInfluences) - sourcePriority(b.id, activeInfluences))

  const opts = []
  const seenKeys = new Set()

  for (const group of groups) {
    const families = Array.isArray(group?.[targetSide]) ? group[targetSide] : []
    for (const family of families) {
      const familySide = family.affixType === 'suffix' ? 'suffix' : 'prefix'
      if (familySide !== targetSide) continue

      const byModifier = new Map()
      for (const tier of (family.tiers || [])) {
        if (tier.available === false) continue
        const modKey = String(tier.modifierId || family.familyId || family.id || tier.id)
        const list = byModifier.get(modKey) || []
        list.push(tier)
        byModifier.set(modKey, list)
      }

      // Collapse duplicate sub-modifiers within the same (source, family) so low-level
      // single-tier variants (e.g. "1 - 2 physical damage") do not duplicate the main T1 scaling mod.
      const modifierSummaries = []
      for (const [modKey, rawTiers] of byModifier.entries()) {
        const availableTiers = rawTiers
          .map(normalizeTierRecord)
          .filter((entry) => entry.tierId)
          .sort((a, b) => (a.tier - b.tier) || (b.requiredLevel - a.requiredLevel))
        if (!availableTiers.length) continue
        const bestTier = availableTiers[0]
        const rawBest = rawTiers.find((t) => String(t.id || t.tierId) === bestTier.tierId) || rawTiers[0]
        modifierSummaries.push({ modKey, availableTiers, bestTier, rawBest })
      }
      if (!modifierSummaries.length) continue

      modifierSummaries.sort((a, b) => (
        (b.bestTier.requiredLevel - a.bestTier.requiredLevel)
        || (b.availableTiers.length - a.availableTiers.length)
        || (a.bestTier.tier - b.bestTier.tier)
      ))

      const picked = modifierSummaries[0]
      const { modKey, availableTiers, bestTier, rawBest } = picked
      const groupId = String(family.groupId || rawBest?.groupId || '')
      const goalId = String(rawBest?.goalId || bestTier.tierId)
      const modifierId = String(rawBest?.modifierId || modKey)
      const optionKey = `${group.id}|${modifierId}|${bestTier.tierId}`

      if (seenKeys.has(optionKey)) continue
      const candidate = {
        key: optionKey,
        goalId,
        modifierId,
        groupId,
        minTierId: bestTier.tierId,
        tier: bestTier.tier,
        tierName: bestTier.tierName,
        tierBadge: bestTier.tier > 0 ? `T${bestTier.tier}` : (bestTier.tierName || 'T0'),
        affixType: targetSide,
        name: String(family.displayName || family.name || bestTier.text),
        text: bestTier.text,
        source: group.id === 'base' ? 'natural' : group.id,
        sourceLabel: catalogSourceLabel(group.id),
        isCraftedOnSource: group.id === 'crafted',
        availableTiers
      }

      if (isDuplicate(candidate)) continue
      seenKeys.add(optionKey)
      opts.push(candidate)
      if (opts.length >= limit) break
    }
    if (opts.length >= limit) break
  }

  if (targetSide === 'suffix' && opts.length < limit) {
    const aspectOptions = buildBeastAspectSuffixOptions(itemClass, query)
    for (const aspectOpt of aspectOptions) {
      if (isDuplicate(aspectOpt) || seenKeys.has(aspectOpt.key)) continue
      seenKeys.add(aspectOpt.key)
      opts.push(aspectOpt)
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
        source: side,
        tier: Number(activeTarget.tier) || 4
      },
      ...filtered
    ]
  }

  return filtered
}
