import { deepClone } from '../../../../shared/deepClone.js'
import { stripItemNameBasePrefixesWithMeta } from '../../../../shared/itemNamePrefixes.js'
import { isTradeStatId } from '../catalogCore.js'
import { CHART_SHAPES } from '../chartRegions.js'
import { SPECIAL_DISCRIMINATORS, isLogbookStat, isTempleRoomStat } from '../specialItems.js'
import { isChronicleOfAtzoatlName } from '../../../../shared/incursionTempleRooms.js'
import {
  PRICE_CHECK_RARITY_VALUES,
  PRICE_CHECK_STATE_FILTERS,
  PRICE_CHECK_STATE_VALUES,
  resolvePriceCheckCategory,
  sanitizePriceCheckRarityFilter,
  sanitizePriceCheckStateFilters
} from '../../../../shared/priceCheckMetadata.js'
import { HABIT_PIN_MODES, HABIT_SOURCES } from '../../../../shared/priceCheckSelectionHabits.js'
import { safeUniqueItemImageId, uniqueItemImageUrl } from '../uniqueItemSnapshotCore.js'
import {
  CLASSIC_INFLUENCE_STAT_IDS,
  IDENTITY_DISCRIMINATORS,
  INFORMATION_IDS,
  MERCENARY_WARRANT_DISCRIMINATOR,
  OPTION_VALUES,
  PROPERTY_IDS,
  VALID_SOURCE_SUBTYPES,
  catalogHasStat,
  catalogRefsForStat,
  defaultDiscriminatorForIdentity,
  multiplierForMergedValues,
  normalizeValueMultiplier,
  safeDisplayBoundary,
  safeNumber,
  safeQueryIdentityText,
  safeText,
  trustedQueryMetadata
} from './constants.js'
import { resolveCatalogQueryIdentity } from './identity.js'

export function sanitizePriceCheckOptions(value = {}) {
  return {
    status: OPTION_VALUES.status.has(value.status) ? value.status : 'available',
    listed: OPTION_VALUES.listed.has(value.listed) ? value.listed : 'any',
    currency: OPTION_VALUES.currency.has(value.currency) ? value.currency : 'any',
    collapseListings: value.collapseListings === true,
    initialSelection: OPTION_VALUES.initialSelection.has(value.initialSelection) ? value.initialSelection : 'auto',
    manualDcRate: Number.isFinite(Number(value.manualDcRate))
      ? Math.min(1_000_000, Math.max(0, Number(value.manualDcRate)))
      : 0,
    manualDcRateOverride: value.manualDcRateOverride === true
  }
}

function sanitizeMercenarySkillGroups(value, catalog, trustedModel) {
  const submittedGroups = new Map((Array.isArray(value?.mercenarySkillGroups) ? value.mercenarySkillGroups : [])
    .slice(0, 32)
    .map((group) => [safeText(group?.key, 160), group]))
  if (trustedModel) {
    return (trustedModel.mercenarySkillGroups || []).map((trustedGroup) => {
      const submitted = submittedGroups.get(trustedGroup.key)
      const submittedSupports = new Map((Array.isArray(submitted?.supports) ? submitted.supports : [])
        .map((support) => [safeText(support?.key, 200), support]))
      return {
        ...deepClone(trustedGroup),
        enabled: submitted?.enabled === true,
        supports: trustedGroup.supports.map((support) => ({
          ...deepClone(support),
          enabled: submittedSupports.get(support.key)?.enabled === true
        }))
      }
    })
  }
  return [...submittedGroups.values()].map((group) => {
    const skill = group?.skill
    const skillId = safeText(skill?.id, 80)
    if (!skillId.startsWith('mercenary.skill_') || !catalogHasStat(catalog, skillId, 'mercenary')) return null
    return {
      key: safeText(group.key, 160),
      enabled: group.enabled === true,
      skill: {
        key: safeText(skill.key, 200),
        id: skillId,
        type: 'mercenary',
        text: safeText(skill.text, 160),
        name: safeText(skill.name, 120)
      },
      supports: (Array.isArray(group.supports) ? group.supports : []).slice(0, 32).map((support) => {
        const id = safeText(support?.id, 80)
        if (!id.startsWith('mercenary.support_') || !catalogHasStat(catalog, id, 'mercenary')) return null
        return {
          key: safeText(support.key, 200),
          id,
          type: 'mercenary',
          text: safeText(support.text, 160),
          name: safeText(support.name, 120),
          tier: Number.isInteger(Number(support.tier)) && Number(support.tier) > 0 ? Number(support.tier) : null,
          enabled: support.enabled === true
        }
      }).filter(Boolean)
    }
  }).filter(Boolean)
}

const VALID_HABIT_SOURCES = new Set(Object.values(HABIT_SOURCES))
const VALID_BOOL_PIN_MODES = new Set([HABIT_PIN_MODES.ALWAYS, HABIT_PIN_MODES.NEVER])
const VALID_PIN_SCOPES = new Set(['item', 'statType'])
const VALID_STATE_VALUES_SET = new Set(PRICE_CHECK_STATE_VALUES)
const VALID_RARITY_VALUES_SET = new Set(PRICE_CHECK_RARITY_VALUES)

function sanitizeAutoSelectionMeta(value) {
  if (!value || typeof value !== 'object') return undefined
  const meta = {
    enabled: Boolean(value.enabled),
    reason: safeText(value.reason, 160),
    source: VALID_HABIT_SOURCES.has(value.source) ? value.source : HABIT_SOURCES.SYSTEM,
    pinMode: VALID_BOOL_PIN_MODES.has(value.pinMode) ? value.pinMode : null,
    pinScope: VALID_PIN_SCOPES.has(value.pinScope) ? value.pinScope : null
  }
  if (typeof value.systemEnabled === 'boolean') meta.systemEnabled = value.systemEnabled
  if (VALID_BOOL_PIN_MODES.has(value.itemPinMode)) meta.itemPinMode = value.itemPinMode
  else if (value.itemPinMode === null) meta.itemPinMode = null
  if (VALID_BOOL_PIN_MODES.has(value.statTypePinMode)) meta.statTypePinMode = value.statTypePinMode
  else if (value.statTypePinMode === null) meta.statTypePinMode = null
  if (value.habitKey) meta.habitKey = safeText(value.habitKey, 160)
  if (typeof value.statTypeKey === 'string') meta.statTypeKey = safeText(value.statTypeKey, 64)
  return meta
}

function sanitizeHabitScope(value) {
  if (!value || typeof value !== 'object') return undefined
  const key = safeText(value.key, 80)
  if (!key) return undefined
  return {
    key,
    category: safeText(value.category, 64),
    isUnique: value.isUnique === true,
    label: safeText(value.label, 120)
  }
}

function sanitizeStateFiltersAutoSelection(value) {
  if (!value || typeof value !== 'object') return undefined
  const result = {}
  for (const { key } of PRICE_CHECK_STATE_FILTERS) {
    const entry = value[key]
    if (!entry || typeof entry !== 'object') continue
    result[key] = {
      value: VALID_STATE_VALUES_SET.has(entry.value) ? entry.value : 'any',
      systemValue: VALID_STATE_VALUES_SET.has(entry.systemValue) ? entry.systemValue : 'any',
      source: VALID_HABIT_SOURCES.has(entry.source) ? entry.source : HABIT_SOURCES.SYSTEM,
      pinMode: entry.pinMode === HABIT_PIN_MODES.VALUE ? HABIT_PIN_MODES.VALUE : null,
      habitKey: safeText(entry.habitKey, 80),
      reason: safeText(entry.reason, 160)
    }
  }
  return Object.keys(result).length ? result : undefined
}

function sanitizeRarityFilterAutoSelection(value) {
  if (!value || typeof value !== 'object') return undefined
  return {
    value: VALID_RARITY_VALUES_SET.has(value.value) ? value.value : 'any',
    systemValue: VALID_RARITY_VALUES_SET.has(value.systemValue) ? value.systemValue : 'any',
    source: VALID_HABIT_SOURCES.has(value.source) ? value.source : HABIT_SOURCES.SYSTEM,
    pinMode: value.pinMode === HABIT_PIN_MODES.VALUE ? HABIT_PIN_MODES.VALUE : null,
    habitKey: safeText(value.habitKey, 80),
    reason: safeText(value.reason, 160)
  }
}

export function sanitizePriceCheckModel(value, catalog = null, trustedFacts = null, trustedCategory = null, trustedModel = null) {
  if (!value || typeof value !== 'object') throw new Error('查价请求无效')
  const trustedSubtypesByKey = new Map((trustedModel?.stats || [])
    .filter((stat) => VALID_SOURCE_SUBTYPES.has(stat.sourceSubtype))
    .map((stat) => [stat.key, stat.sourceSubtype]))
  const trustedAutoMetaByKey = new Map((trustedModel?.stats || [])
    .filter((stat) => stat.autoSelection)
    .map((stat) => [stat.key, stat.autoSelection]))
  let stats = Array.isArray(value.stats) ? value.stats.slice(0, 24).map((stat) => {
    const id = safeText(stat.id, 80)
    const type = safeText(stat.type, 24)
    const refs = catalogRefsForStat(catalog, id, type) ?? (
      Array.isArray(stat.refs) ? stat.refs.slice(0, 12).map((ref) => safeText(ref, 180)).filter(Boolean) : []
    )
    const values = Array.isArray(stat.values) ? stat.values.slice(0, 8).map(safeNumber).filter(Number.isFinite) : []
    const valueMultiplier = multiplierForMergedValues(values, stat.valueMultiplier)
    const key = safeText(stat.key, 120)
    const sourceSubtype = trustedSubtypesByKey.get(key)
    const autoSelection = sanitizeAutoSelectionMeta(trustedAutoMetaByKey.get(key) || stat.autoSelection)
    return {
      key,
      id,
      label: safeText(stat.label),
      text: safeText(stat.text, 500),
      ...(stat.displayText ? { displayText: safeText(stat.displayText, 500) } : {}),
      type,
      ...(sourceSubtype ? { sourceSubtype } : {}),
      ...(autoSelection ? { autoSelection } : {}),
      refs,
      ref: refs.length === 1 ? refs[0] : null,
      tier: Number.isInteger(Number(stat.tier)) && Number(stat.tier) > 0 ? Number(stat.tier) : null,
      tags: Array.isArray(stat.tags) ? stat.tags.slice(0, 12).map((tag) => safeText(tag, 40)).filter(Boolean) : [],
      enabled: Boolean(stat.enabled),
      values,
      valueMultiplier,
      min: (isLogbookStat(stat) || isTempleRoomStat(stat)) ? undefined : safeDisplayBoundary(stat.min, valueMultiplier),
      max: (isLogbookStat(stat) || isTempleRoomStat(stat)) ? undefined : safeDisplayBoundary(stat.max, valueMultiplier),
      sources: Array.isArray(stat.sources)
        ? stat.sources.slice(0, 48).map((source) => {
            const sourceId = safeText(source.id, 80)
            const sourceType = safeText(source.type, 24)
            const sourceRefs = catalogRefsForStat(catalog, sourceId, sourceType) ?? (
              Array.isArray(source.refs) ? source.refs.slice(0, 12).map((ref) => safeText(ref, 180)).filter(Boolean) : []
            )
            return {
              key: safeText(source.key, 120),
              id: sourceId,
              type: sourceType,
              text: safeText(source.text, 500),
              ...(source.displayText ? { displayText: safeText(source.displayText, 500) } : {}),
              name: safeText(source.name, 120),
              refs: sourceRefs,
              ref: sourceRefs.length === 1 ? sourceRefs[0] : null,
              value: safeNumber(source.value),
              multiplier: safeNumber(source.multiplier),
              valueMultiplier: normalizeValueMultiplier(source.valueMultiplier),
              values: Array.isArray(source.values) ? source.values.slice(0, 8).map(safeNumber).filter(Number.isFinite) : []
            }
          })
        : []
    }
  }).filter((stat) => isTradeStatId(stat.id, stat.type) && catalogHasStat(catalog, stat.id, stat.type)) : []
  if (!trustedModel) {
    stats = stats.map((stat) => ({ ...stat, ...trustedQueryMetadata(catalog, stat) }))
  }
  if (trustedModel) {
    const submittedByKey = new Map(stats.map((stat) => [stat.key, stat]))
    const trustedLogicalStats = (trustedModel.stats || []).filter((stat) => stat.queryVariants?.length > 1)
    const trustedLogicalKeys = new Set(trustedLogicalStats.map((stat) => stat.key))
    stats = stats.filter((stat) => !trustedLogicalKeys.has(stat.key))
    for (const trustedStat of trustedLogicalStats) {
      const submitted = submittedByKey.get(trustedStat.key)
      if (!submitted) continue
      const rebuilt = {
        ...deepClone(trustedStat),
        enabled: submitted.enabled,
        min: submitted.min,
        max: submitted.max,
        ...trustedQueryMetadata(catalog, trustedStat)
      }
      if (rebuilt.queryVariants?.length > 1) stats.push(rebuilt)
    }
  }
  if (trustedModel) {
    const submittedInfluences = new Map(stats
      .filter((stat) => CLASSIC_INFLUENCE_STAT_IDS.has(stat.id))
      .map((stat) => [stat.id, stat]))
    const trustedInfluences = (trustedModel.stats || [])
      .filter((stat) => CLASSIC_INFLUENCE_STAT_IDS.has(stat.id) && catalogHasStat(catalog, stat.id, 'pseudo'))
      .map((stat) => ({
        ...stat,
        refs: [...(stat.refs || [])],
        sources: (stat.sources || []).map((source) => ({ ...source, refs: [...(source.refs || [])] })),
        enabled: submittedInfluences.get(stat.id)?.enabled === true,
        values: [],
        min: undefined,
        max: undefined
      }))
    stats = [
      ...stats.filter((stat) => !CLASSIC_INFLUENCE_STAT_IDS.has(stat.id)),
      ...trustedInfluences
    ]
  }
  const trustedProperties = new Map((trustedModel?.properties || []).map((property) => [property.id, property]))
  const properties = Array.isArray(value.properties) ? value.properties.slice(0, 24).map((property) => {
    const id = safeText(property.id, 48)
    const trusted = trustedModel ? trustedProperties.get(id) : null
    if (trustedModel && !trusted) return null
    const source = trusted || property
    let min = safeNumber(property.min)
    let max = safeNumber(property.max)
    if (id === 'misc.memoryLevel') {
      if (min !== undefined && min < 0) min = undefined
      if (max !== undefined && (max < 0 || (min !== undefined && max < min))) max = undefined
    }
    if (id === 'misc.itemLevel' && safeText(source.label) === '佣兵等级') {
      if (min !== undefined && (!Number.isInteger(min) || min < 1 || min > 100)) min = undefined
      if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 100 || (min !== undefined && max < min))) max = undefined
    }
    const autoSelection = sanitizeAutoSelectionMeta(trusted?.autoSelection || property.autoSelection)
    return {
      id,
      label: safeText(source.label, 80),
      value: id === 'map.shape'
        ? (CHART_SHAPES.some(({ id: shapeId }) => shapeId === String(source.value)) ? String(source.value) : '')
        : (safeNumber(source.value) || 0),
      displayValue: safeText(source.displayValue, 40),
      options: id === 'map.shape' ? CHART_SHAPES.map(({ id, label }) => ({ id, label })) : undefined,
      enabled: Boolean(property.enabled),
      ...(autoSelection ? { autoSelection } : {}),
      min,
      max
    }
  }).filter((property) => property && PROPERTY_IDS.has(property.id) && (property.id !== 'map.shape' || property.value)) : []
  const rawResolvedType = safeText(trustedModel?.identity?.type ?? value.identity?.type)
  const strippedLegacyType = stripItemNameBasePrefixesWithMeta(rawResolvedType)
  const hasLegacyVestigialType = strippedLegacyType.matchedIds.includes('DivergentItem')
  const resolvedType = hasLegacyVestigialType ? strippedLegacyType.baseName : rawResolvedType
  const legacyFlags = Object.fromEntries(
    ['corrupted', 'unidentified', 'mirrored', 'split', 'fractured', 'vestigial']
      .map((key) => [key, Boolean(value.flags?.[key] ?? value.item?.[key])])
  )
  if (hasLegacyVestigialType) legacyFlags.vestigial = true
  const fallbackFacts = {
    identified: !legacyFlags.unidentified,
    corrupted: legacyFlags.corrupted,
    mirrored: legacyFlags.mirrored,
    fractured: legacyFlags.fractured,
    split: legacyFlags.split,
    mutated: false,
    vestigial: legacyFlags.vestigial,
    synthesised: false,
    searing: false,
    tangled: false,
    crafted: false,
    veiled: false
  }
  const facts = Object.fromEntries(PRICE_CHECK_STATE_FILTERS.map(({ key }) => [
    key,
    Boolean(trustedFacts?.[key] ?? value.facts?.[key] ?? fallbackFacts[key])
  ]))
  if (hasLegacyVestigialType) facts.vestigial = true
  const flags = { ...legacyFlags, ...facts, unidentified: !facts.identified }
  const sourceCategory = safeText(trustedCategory ?? value.item?.category)
  const rawOfficialCategory = resolvePriceCheckCategory(sourceCategory)
  const officialCategory = isChronicleOfAtzoatlName(resolvedType) && rawOfficialCategory?.category === 'map.breachstone'
    ? null
    : rawOfficialCategory
  const trustedDiscriminator = safeText(trustedModel?.identity?.discriminator, 40)
  const submittedDiscriminator = safeText(value.identity?.discriminator, 40)
  const catalogSpecialIdentity = SPECIAL_DISCRIMINATORS.includes(submittedDiscriminator) &&
    (catalog?.items || []).some((entry) => entry.discriminator === submittedDiscriminator &&
      entry.baseType === resolvedType && (
        (entry.category === 'gem' && officialCategory?.category.startsWith('gem.')) ||
        (entry.category === 'map' && officialCategory?.category === 'map') ||
        (entry.category === 'currency' && officialCategory?.category === 'currency')
      ))
  const discriminator = trustedModel
    ? (IDENTITY_DISCRIMINATORS.has(trustedDiscriminator)
        ? trustedDiscriminator
        : defaultDiscriminatorForIdentity(officialCategory, resolvedType))
    : (catalogSpecialIdentity ||
        (submittedDiscriminator === MERCENARY_WARRANT_DISCRIMINATOR && sourceCategory === '地图碎片')
        ? submittedDiscriminator
        : defaultDiscriminatorForIdentity(officialCategory, resolvedType))
  const name = safeText(trustedModel?.identity?.name ?? value.identity?.name)
  const catalogQueryIdentity = resolveCatalogQueryIdentity(catalog, {
    name,
    type: resolvedType,
    discriminator,
    category: officialCategory?.category
  })
  const fallbackQueryName = safeQueryIdentityText(trustedModel?.identity?.queryName ?? value.identity?.queryName)
  const fallbackQueryType = safeQueryIdentityText(trustedModel?.identity?.queryType ?? value.identity?.queryType)
  const queryName = catalogQueryIdentity.queryName || (fallbackQueryName && fallbackQueryName.trim() === name ? fallbackQueryName : '')
  const queryType = catalogQueryIdentity.queryType || (fallbackQueryType && fallbackQueryType.trim() === resolvedType ? fallbackQueryType : '')
  const nameEnabled = value.identity?.nameEnabled === false && officialCategory ? false : true
  const identityAutoSelection = sanitizeAutoSelectionMeta(trustedModel?.identityAutoSelection || value.identityAutoSelection)
  const habitScope = sanitizeHabitScope(trustedModel?.habitScope || value.habitScope)
  const stateFiltersAutoSelection = sanitizeStateFiltersAutoSelection(trustedModel?.stateFiltersAutoSelection || value.stateFiltersAutoSelection)
  const rarityFilterAutoSelection = sanitizeRarityFilterAutoSelection(trustedModel?.rarityFilterAutoSelection || value.rarityFilterAutoSelection)
  const rarityContext = {
    rarity: safeText(trustedModel?.item?.rarity ?? value.item?.rarity).replace(/\s/g, ''),
    category: officialCategory?.category || '',
    hasIdentityDiscriminator: IDENTITY_DISCRIMINATORS.has(officialCategory?.category)
  }
  const rarityFilter = sanitizePriceCheckRarityFilter(value.rarityFilter, rarityContext)
  const mercenarySkillGroups = sanitizeMercenarySkillGroups(value, catalog, trustedModel)
  const presentation = trustedModel?.presentation || value.presentation
  return {
    ...(habitScope ? { habitScope } : {}),
    ...(identityAutoSelection ? { identityAutoSelection } : {}),
    ...(['cn', 'tw', 'en'].includes(presentation?.language) ? {
      presentation: {
        language: presentation.language,
        texts: Object.fromEntries(Object.entries(presentation.texts || {}).slice(0, 2048)
          .filter(([key, text]) => typeof text === 'string' && key.length <= 500)
          .map(([key, text]) => [key, safeText(text, 500)]))
      }
    } : {}),
    item: {
      ...(value.item || {}),
      ...(trustedModel?.item || {}),
      ...(hasLegacyVestigialType ? { baseType: resolvedType } : {}),
      category: sourceCategory,
      ...flags
    },
    identity: {
      name,
      type: resolvedType,
      ...(queryName ? { queryName } : {}),
      ...(queryType ? { queryType } : {}),
      ...((trustedModel?.identity?.displayName ?? value.identity?.displayName)
        ? { displayName: safeText(trustedModel?.identity?.displayName ?? value.identity?.displayName) }
        : {}),
      ...(discriminator ? { discriminator } : {}),
      category: officialCategory?.category || '',
      categoryLabel: officialCategory?.categoryLabel || sourceCategory,
      nameEnabled
    },
    identityResolution: value.identityResolution && typeof value.identityResolution === 'object'
      ? {
          required: Boolean(value.identityResolution.required),
          baseType: safeText(value.identityResolution.baseType),
          message: safeText(value.identityResolution.message),
          candidates: Array.isArray(value.identityResolution.candidates)
            ? value.identityResolution.candidates.slice(0, 100).map((candidate) => ({
                key: safeText(candidate.key, 400),
                name: safeText(candidate.name),
                baseType: safeText(candidate.baseType),
                legacy: candidate.legacy === true,
                imageId: safeUniqueItemImageId(candidate.imageId),
                imageUrl: uniqueItemImageUrl(safeUniqueItemImageId(candidate.imageId))
              })).filter((candidate) => candidate.key && candidate.name && candidate.baseType)
            : []
        }
      : undefined,
    flags,
    facts,
    rarityFilter,
    ...(rarityFilterAutoSelection ? { rarityFilterAutoSelection } : {}),
    stateFilters: sanitizePriceCheckStateFilters(value.stateFilters, facts, trustedModel ? {
      rarity: safeText(trustedModel.item?.rarity).replace(/\s/g, ''),
      category: officialCategory?.category || '',
      hasCorruptedImplicit: (trustedModel.stats || []).some((stat) => stat.sourceSubtype === 'corrupted')
    } : null),
    ...(stateFiltersAutoSelection ? { stateFiltersAutoSelection } : {}),
    properties,
    mercenarySkillGroups,
    information: Array.isArray(value.information) ? value.information.slice(0, 12).map((entry) => {
      const id = safeText(entry.id, 48)
      return {
        id,
        label: safeText(entry.label, 80),
        value: id === 'originalUnique' ? safeText(entry.value, 120) : (safeNumber(entry.value) || 0),
        suffix: safeText(entry.suffix, 8)
      }
    }).filter((entry) => INFORMATION_IDS.has(entry.id) && (entry.id !== 'originalUnique' || Boolean(entry.value))) : [],
    stats,
    unknownStats: Array.isArray(value.unknownStats) ? value.unknownStats.slice(0, 24).map((unknown) => {
      const type = safeText(unknown.type, 24)
      return {
        key: safeText(unknown.key, 500),
        text: safeText(unknown.text, 500),
        ...(unknown.displayText ? { displayText: safeText(unknown.displayText, 500) } : {}),
        type,
        tier: Number.isInteger(Number(unknown.tier)) && Number(unknown.tier) > 0 ? Number(unknown.tier) : null,
        tags: Array.isArray(unknown.tags) ? unknown.tags.slice(0, 12).map((tag) => safeText(tag, 40)).filter(Boolean) : [],
        reason: safeText(unknown.reason, 180),
        candidates: Array.isArray(unknown.candidates) ? unknown.candidates.slice(0, 20).map((candidate) => {
          const values = Array.isArray(candidate.values) ? candidate.values.slice(0, 8).map(safeNumber).filter(Number.isFinite) : []
          return {
            id: safeText(candidate.id, 80),
            label: safeText(candidate.label),
            matcher: safeText(candidate.matcher, 500),
            type: safeText(candidate.type, 24),
            refs: catalogRefsForStat(catalog, safeText(candidate.id, 80), safeText(candidate.type, 24)) ?? [],
            categories: Array.isArray(candidate.categories) ? candidate.categories.slice(0, 20).map((entry) => safeText(entry, 80)).filter(Boolean) : [],
            values,
            valueMultiplier: multiplierForMergedValues(values, candidate.valueMultiplier),
            merge: candidate.merge === 'max' || candidate.merge === 'sum' ? candidate.merge : undefined,
            min: safeDisplayBoundary(candidate.min),
            max: safeDisplayBoundary(candidate.max)
          }
        }).filter((candidate) => candidate.type === type && isTradeStatId(candidate.id, type) && catalogHasStat(catalog, candidate.id, type)) : []
      }
    }).filter((unknown) => unknown.text) : []
  }
}
