const MODES = new Set(['alteration', 'chaos', 'alchemy'])

let localIdSequence = 0

export function createAffixConfigId(prefix = 'affix') {
  localIdSequence += 1
  return `${prefix}_${Date.now().toString(36)}_${localIdSequence.toString(36)}`
}

function text(value) {
  return String(value ?? '').trim()
}

function positiveTier(value) {
  const tier = Math.trunc(Number(value))
  return tier > 0 ? tier : null
}

function normalizeAffixType(value) {
  return value === 'prefix' || value === 'suffix' ? value : ''
}

function normalizeProfileIds(values, fallbackProfileId = '') {
  const list = Array.isArray(values) ? values : []
  const normalized = [...new Set([...list, fallbackProfileId].map(text).filter(Boolean))]
  return normalized
}

const PROFILE_SCOPE_LABELS = Object.freeze({
  Claws: '爪',
  Daggers: '匕首',
  Rune_Daggers: '符文匕首',
  Wands: '法杖',
  Convoking_Wand: '召集法杖',
  One_Hand_Swords: '单手剑',
  Thrusting_One_Hand_Swords: '细剑',
  One_Hand_Axes: '单手斧',
  One_Hand_Maces: '单手锤',
  Sceptres: '短杖',
  Bows: '弓',
  Staves: '长杖',
  Warstaves: '战杖',
  Two_Hand_Swords: '双手剑',
  Two_Hand_Axes: '双手斧',
  Two_Hand_Maces: '双手锤',
  Quivers: '箭袋',
  Amulets: '项链',
  Rings: '戒指',
  Unset_Ring: '潜能之戒',
  Bone_Ring: '骨环',
  Belts: '腰带',
  Runic_Crown: '符文王冠',
  Runic_Sabatons: '符文战靴',
  Runic_Gauntlets: '符文手甲',
  Bone_Spirit_Shield: '骨制魔盾',
  Life_Flasks: '生命药剂',
  Mana_Flasks: '魔力药剂',
  Hybrid_Flasks: '复合药剂',
  Utility_Flasks: '功能药剂',
  Crimson_Jewel: '赤红珠宝',
  Viridian_Jewel: '翠绿珠宝',
  Cobalt_Jewel: '钴蓝珠宝',
  Prismatic_Jewel: '三相珠宝',
  Murderous_Eye_Jewel: '凶残之凝珠宝',
  Searching_Eye_Jewel: '锐利之凝珠宝',
  Hypnotic_Eye_Jewel: '安睡之凝珠宝',
  Ghastly_Eye_Jewel: '苍白之凝珠宝',
  Large_Cluster_Jewel: '大型星团',
  Medium_Cluster_Jewel: '中型星团',
  Small_Cluster_Jewel: '小型星团',
  Cluster_Jewel: '星团珠宝'
})

const CLUSTER_PROFILE_IDS = Object.freeze([
  'Large_Cluster_Jewel',
  'Medium_Cluster_Jewel',
  'Small_Cluster_Jewel'
])

function profileShortLabel(profileId) {
  const id = text(profileId)
  if (!id) return ''
  if (PROFILE_SCOPE_LABELS[id]) return PROFILE_SCOPE_LABELS[id]
  if (/^Body_Armours(?:_|$)/.test(id)) return '胸甲'
  if (/^Helmets(?:_|$)/.test(id)) return '头盔'
  if (/^Gloves(?:_|$)/.test(id)) return '手套'
  if (/^Boots(?:_|$)/.test(id)) return '鞋子'
  if (/^Shields(?:_|$)/.test(id)) return '盾牌'
  return id
}

export function expandProfileScope(profileIds = [], fallbackProfileId = '') {
  const raw = normalizeProfileIds(profileIds, fallbackProfileId)
  const expanded = new Set()
  for (const id of raw) {
    if (id === 'Cluster_Jewel') {
      for (const clusterId of CLUSTER_PROFILE_IDS) expanded.add(clusterId)
    } else {
      expanded.add(id)
    }
  }
  return [...expanded]
}

export function formatAffixScopeLabel(entry = {}, { maxItems = 3 } = {}) {
  const rawProfiles = normalizeProfileIds(entry?.profileIds, entry?.profileId)
  if (rawProfiles.length) {
    const labels = [...new Set(rawProfiles.map(profileShortLabel).filter(Boolean))]
    if (labels.length) {
      if (labels.length <= maxItems) return labels.join(' / ')
      return `${labels.slice(0, maxItems).join(' / ')} 等 ${labels.length} 类`
    }
  }
  const fallback = text(entry?.applicableLabel)
  if (!fallback) return ''
  const parts = [...new Set(fallback.split(' / ').map(text).filter(Boolean))]
  if (parts.length <= maxItems) return parts.join(' / ')
  return `${parts.slice(0, maxItems).join(' / ')} 等`
}

export function extractAffixTierValuePreview(tierText = '') {
  const source = text(tierText)
  if (!source) return ''
  const matches = source.match(/[+\-]?\(\s*[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\s*\)%?|[+\-]?\d+(?:\.\d+)?%?/g)
  if (!matches || !matches.length) return ''
  return matches.slice(0, 3).join(' / ')
}

function normalizeTierOptions(values) {
  if (!Array.isArray(values)) return []
  return [...new Map(values.map((entry) => {
    const tier = positiveTier(typeof entry === 'object' ? entry.tier : entry)
    return tier ? [tier, {
      tier,
      name: text(typeof entry === 'object' ? entry.name : `T${tier}`) || `T${tier}`,
      requiredLevel: positiveTier(typeof entry === 'object' ? entry.requiredLevel : null),
      text: text(typeof entry === 'object' ? entry.text : '')
    }] : null
  }).filter(Boolean)).values()].sort((a, b) => a.tier - b.tier)
}

export function normalizeAffixCondition(input, fallbackId = createAffixConfigId('condition')) {
  if (typeof input === 'string') {
    const keyword = text(input)
    return keyword ? {
      id: fallbackId,
      enabled: true,
      kind: 'keyword',
      keyword,
      displayName: keyword,
      effectPattern: '',
      affixType: '',
      source: '',
      sourceLabel: '',
      profileId: '',
      applicableLabel: '',
      minTier: null,
      tiers: []
    } : null
  }
  if (!input || typeof input !== 'object') return null
  const effectPattern = text(input.effectPattern)
  const keyword = text(input.keyword || input.displayName || effectPattern)
  if (!keyword && !effectPattern) return null
  const kind = input.kind === 'catalog' && effectPattern ? 'catalog' : 'keyword'
  const explicitProfileIds = Array.isArray(input.profileIds)
    ? [...new Set(input.profileIds.map(text).filter(Boolean))]
    : []
  return {
    id: text(input.id) || fallbackId,
    enabled: input.enabled !== false,
    kind,
    keyword,
    displayName: text(input.displayName) || keyword || effectPattern,
    effectPattern: kind === 'catalog' ? effectPattern : '',
    ...(kind === 'catalog' && text(input.canonicalPattern) ? { canonicalPattern: text(input.canonicalPattern) } : {}),
    affixType: kind === 'catalog' ? normalizeAffixType(input.affixType) : '',
    source: text(input.source),
    sourceLabel: text(input.sourceLabel),
    profileId: text(input.profileId),
    ...(kind === 'catalog' && explicitProfileIds.length ? { profileIds: explicitProfileIds } : {}),
    applicableLabel: text(input.applicableLabel),
    minTier: kind === 'catalog' ? positiveTier(input.minTier) : null,
    tiers: kind === 'catalog' ? normalizeTierOptions(input.tiers) : []
  }
}

export function affixTierItemLevelLabel(condition, minTier = null) {
  if (condition?.kind !== 'catalog') return ''
  const tiers = (condition.tiers ?? []).filter(entry => positiveTier(entry?.tier))
  if (condition.source === 'clusterNotable') {
    const levels = tiers.map(entry => positiveTier(entry.requiredLevel)).filter(value => value != null)
    const level = levels.length ? Math.min(...levels) : '未知'
    return `无阶级 (${level})`
  }
  const selectedTier = positiveTier(minTier)
  const levels = tiers
    .filter(entry => selectedTier == null || Number(entry.tier) <= selectedTier)
    .map(entry => positiveTier(entry.requiredLevel))
  const level = levels.length && levels.every(value => value != null)
    ? Math.min(...levels)
    : '未知'
  return `${selectedTier == null ? '不限 T' : `最低 T${selectedTier}`} (${level})`
}

export function effectiveCondition(condition) {
  if (condition?.enabled === false) return false
  if (typeof condition === 'string') return Boolean(text(condition))
  return Boolean(text(condition?.keyword || condition?.displayName || condition?.effectPattern))
}

export function enabledAffixConditionCount(conditions) {
  return (Array.isArray(conditions) ? conditions : []).filter(effectiveCondition).length
}

export function affixConditionItemLevelRequirement(condition) {
  if (!effectiveCondition(condition)) return { level: null, hasUnknown: false, effective: false }
  if (condition?.kind !== 'catalog' || !Array.isArray(condition.tiers) || !condition.tiers.length) {
    return { level: null, hasUnknown: true, effective: true }
  }
  const minTier = positiveTier(condition.minTier)
  const levels = condition.tiers
    .filter((tier) => minTier == null || positiveTier(tier?.tier) <= minTier)
    .map((tier) => Math.trunc(Number(tier?.requiredLevel)))
    .filter((level) => Number.isInteger(level) && level > 0)
  return levels.length
    ? { level: Math.min(...levels), hasUnknown: false, effective: true }
    : { level: null, hasUnknown: true, effective: true }
}

export function affixGroupItemLevelRequirement(group) {
  const conditions = [...(group?.requiredAffixes ?? []), ...(group?.selectedAffixes ?? [])]
  const requirements = conditions.map(affixConditionItemLevelRequirement)
  const levels = requirements.map((entry) => entry.level).filter((level) => level != null)
  return {
    level: levels.length ? Math.max(...levels) : null,
    hasUnknown: requirements.some((entry) => entry.hasUnknown),
    hasEffectiveConditions: requirements.some((entry) => entry.effective)
  }
}

export function enabledAffixGroupItemLevelRequirements(groups) {
  return (Array.isArray(groups) ? groups : [])
    .filter((group) => group?.enabled !== false)
    .map((group, index) => {
      const requirement = affixGroupItemLevelRequirement(group)
      return {
        id: text(group?.id) || `affix_group_${index + 1}`,
        name: text(group?.name) || `组合 ${index + 1}`,
        ...requirement
      }
    })
    .filter((group) => group.hasEffectiveConditions && group.level != null)
}

function uniqueConditions(values, groupId, kind) {
  const seen = new Set()
  return (Array.isArray(values) ? values : []).map((entry, index) => normalizeAffixCondition(entry, `${groupId}_${kind}_${index + 1}`))
    .filter((entry) => {
      if (!entry) return false
      const key = `${entry.kind}:${entry.kind === 'catalog' ? entry.effectPattern : entry.keyword}`.toLocaleLowerCase('zh-CN')
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

export function normalizeAffixGroup(input = {}, index = 0) {
  const id = text(input.id) || `affix_group_${index + 1}`
  const requiredAffixes = uniqueConditions(input.requiredAffixes, id, 'required')
  const selectedAffixes = uniqueConditions(input.selectedAffixes, id, 'selected')
  const enabledSelectedCount = enabledAffixConditionCount(selectedAffixes)
  const selectedCount = enabledSelectedCount
    ? Math.max(1, Math.min(enabledSelectedCount, Math.trunc(Number(input.selectedCount) || 1)))
    : 1
  return {
    id,
    name: text(input.name) || `组合 ${index + 1}`,
    enabled: input.enabled !== false,
    requiredAffixes,
    selectedAffixes,
    selectedCount
  }
}

export function createDefaultAffixGroup(index = 0) {
  return normalizeAffixGroup({ id: createAffixConfigId('group'), name: `组合 ${index + 1}` }, index)
}

export function normalizeModuleTwo(input = {}) {
  const sourceGroups = Array.isArray(input.affixGroups)
    ? input.affixGroups
    : [{
        id: 'affix_group_1',
        name: '组合 1',
        requiredAffixes: input.requiredAffixes ?? [],
        selectedAffixes: input.selectedAffixes ?? [],
        selectedCount: input.selectedCount
      }]
  const affixGroups = sourceGroups.map(normalizeAffixGroup)
  const enableAlterationExalted = Boolean(input.enableAlterationExalted)
  return {
    enabled: input.enabled !== false,
    mode: MODES.has(input.mode) ? input.mode : 'alteration',
    affixGroups: affixGroups.length ? affixGroups : [createDefaultAffixGroup(0)],
    enableAugmentation: Boolean(input.enableAugmentation),
    enableRegal: Boolean(input.enableRegal) || enableAlterationExalted,
    enableExalted: Boolean(input.enableExalted),
    enableAlterationExalted,
    enableAlchemyExalted: Boolean(input.enableAlchemyExalted)
  }
}

export function isSmartExaltedEnabled(moduleTwo = {}) {
  if (!moduleTwo || moduleTwo.enabled !== true) return false
  const mode = MODES.has(moduleTwo.mode) ? moduleTwo.mode : 'alteration'
  if (mode === 'alteration') return Boolean(moduleTwo.enableAlterationExalted)
  if (mode === 'alchemy') return Boolean(moduleTwo.enableAlchemyExalted)
  return false
}

export function createDefaultModuleTwo() {
  return normalizeModuleTwo({
    enabled: true,
    mode: 'alteration',
    affixGroups: [createDefaultAffixGroup(0)]
  })
}

export function cloneAffixGroup(group, index) {
  const cloneCondition = (condition, kind, conditionIndex) => ({
    ...condition,
    id: `${createAffixConfigId('condition')}_${kind}_${conditionIndex + 1}`,
    tiers: condition.tiers.map((tier) => ({ ...tier }))
  })
  return {
    ...normalizeAffixGroup(group, index),
    id: createAffixConfigId('group'),
    name: `${text(group.name) || `组合 ${index + 1}`} 副本`,
    requiredAffixes: group.requiredAffixes.map((condition, conditionIndex) => cloneCondition(condition, 'required', conditionIndex)),
    selectedAffixes: group.selectedAffixes.map((condition, conditionIndex) => cloneCondition(condition, 'selected', conditionIndex))
  }
}

export function hasEffectiveAffixGroups(moduleTwo) {
  return normalizeModuleTwo(moduleTwo).affixGroups
    .some((group) => group.enabled !== false && (enabledAffixConditionCount(group.requiredAffixes) || enabledAffixConditionCount(group.selectedAffixes)))
}

function intersectProfileSets(sets) {
  if (!sets.length) return []
  let current = new Set(sets[0])
  for (let i = 1; i < sets.length; i += 1) {
    const next = new Set(sets[i])
    current = new Set([...current].filter((id) => next.has(id)))
    if (!current.size) return []
  }
  return [...current]
}

function hasProfileIntersection(left, right) {
  if (!left.length || !right.length) return false
  const rightSet = new Set(right)
  return left.some((id) => rightSet.has(id))
}

function groupCatalogConditions(group) {
  return [...(group?.requiredAffixes ?? []), ...(group?.selectedAffixes ?? [])]
    .filter((condition) => effectiveCondition(condition) && condition?.kind === 'catalog')
}

export function inferAffixGroupPreferredProfiles(group, variantsByConditionId = null) {
  const conditions = groupCatalogConditions(group)
  if (!conditions.length) return []
  const getVariants = (condition) => {
    if (!variantsByConditionId) return null
    if (variantsByConditionId instanceof Map) return variantsByConditionId.get(condition.id) || null
    return variantsByConditionId[condition.id] || null
  }
  const unambiguousSets = []
  const allSets = []
  for (const condition of conditions) {
    const scope = expandProfileScope(condition.profileIds, condition.profileId)
    if (!scope.length) continue
    allSets.push(scope)
    const variants = getVariants(condition)
    if (!Array.isArray(variants) || variants.length <= 1) {
      unambiguousSets.push(scope)
    }
  }
  const anchorIntersection = intersectProfileSets(unambiguousSets)
  if (anchorIntersection.length) return anchorIntersection
  const fullIntersection = intersectProfileSets(allSets)
  if (fullIntersection.length) return fullIntersection
  if (unambiguousSets.length) {
    return [...unambiguousSets].sort((a, b) => a.length - b.length)[0]
  }
  return []
}

export function detectAffixGroupProfileMismatches(group, variantsByConditionId = null) {
  if (!variantsByConditionId) return []
  const conditions = groupCatalogConditions(group)
  if (conditions.length < 2) return []
  const getVariants = (condition) => {
    if (variantsByConditionId instanceof Map) return variantsByConditionId.get(condition.id) || []
    return variantsByConditionId[condition.id] || []
  }
  const mismatches = []
  for (const condition of conditions) {
    if (condition.source === 'clusterNotable') continue
    const variants = getVariants(condition)
    if (!Array.isArray(variants) || variants.length < 2) continue
    const currentScope = expandProfileScope(condition.profileIds, condition.profileId)
    if (!currentScope.length) continue
    const siblingAnchorSets = []
    for (const sibling of conditions) {
      if (sibling === condition) continue
      const siblingScope = expandProfileScope(sibling.profileIds, sibling.profileId)
      if (!siblingScope.length) continue
      const siblingVariants = getVariants(sibling)
      if (!Array.isArray(siblingVariants) || siblingVariants.length <= 1) {
        siblingAnchorSets.push(siblingScope)
      }
    }
    const anchorProfiles = intersectProfileSets(siblingAnchorSets)
    if (!anchorProfiles.length) continue
    if (hasProfileIntersection(currentScope, anchorProfiles)) continue
    const matchingVariants = variants.filter((variant) => {
      const variantScope = expandProfileScope(variant.profileIds, variant.profileId)
      return hasProfileIntersection(variantScope, anchorProfiles)
    })
    if (!matchingVariants.length) continue
    const targetVariant = matchingVariants[0]
    mismatches.push({
      conditionId: condition.id,
      condition,
      currentLabel: formatAffixScopeLabel(condition, { maxItems: 2 }) || condition.applicableLabel || condition.profileId,
      currentTierCount: (condition.tiers ?? []).length,
      anchorProfiles,
      anchorLabel: formatAffixScopeLabel({ profileIds: anchorProfiles }, { maxItems: 2 }),
      targetVariant,
      targetLabel: formatAffixScopeLabel(targetVariant, { maxItems: 2 }) || targetVariant.applicableLabel || targetVariant.profileId,
      targetTierCount: (targetVariant.tiers ?? []).length
    })
  }
  return mismatches
}

export function remapAffixMinTierForTiers(oldTiers = [], oldMinTier = null, newTiers = []) {
  const prevMinTier = positiveTier(oldMinTier)
  if (prevMinTier == null) return null
  const normalizedNew = normalizeTierOptions(newTiers)
  if (!normalizedNew.length) return null
  const normalizedOld = normalizeTierOptions(oldTiers)
  const prevEntry = normalizedOld.find((entry) => entry.tier === prevMinTier)
  if (prevEntry?.text) {
    const exactMatch = normalizedNew.find((entry) => entry.text && entry.text === prevEntry.text)
    if (exactMatch) return exactMatch.tier
  }
  const maxNewTier = normalizedNew[normalizedNew.length - 1].tier
  if (normalizedNew.some((entry) => entry.tier === prevMinTier)) return prevMinTier
  return Math.min(prevMinTier, maxNewTier)
}

export function applyAffixTierVariant(condition, variant) {
  if (!condition || !variant) return condition
  const nextTiers = normalizeTierOptions(variant.tiers)
  const nextProfileIds = normalizeProfileIds(variant.profileIds, variant.profileId)
  const nextMinTier = remapAffixMinTierForTiers(condition.tiers, condition.minTier, nextTiers)
  return normalizeAffixCondition({
    ...condition,
    profileId: text(variant.profileId) || nextProfileIds[0] || '',
    profileIds: nextProfileIds,
    applicableLabel: text(variant.applicableLabel) || condition.applicableLabel,
    ...(text(variant.sourceLabel) ? { sourceLabel: text(variant.sourceLabel) } : {}),
    minTier: nextMinTier,
    tiers: nextTiers
  }, condition.id)
}
