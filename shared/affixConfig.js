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
