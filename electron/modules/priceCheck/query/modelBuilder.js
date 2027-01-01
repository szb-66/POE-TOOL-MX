import { resolveCatalogStat, resolveChartRegion, resolveItemLocalDomain } from '../catalogCore.js'
import { CHART_SHAPES, resolveChartShape } from '../chartRegions.js'
import { applyAutoSelection } from '../autoSelect.js'
import { createPseudoStats } from '../pseudo.js'
import { DEFAULT_VISCERA_NAME_TEMPLATES, splitVisceraName } from '../../localization/viscera.js'
import {
  addChronicleRoomStats,
  addLogbookStats,
  isLogbookStat,
  isTempleRoomStat,
  resolveSpecialItemIdentity
} from '../specialItems.js'
import { isChronicleOfAtzoatlName } from '../../../../shared/incursionTempleRooms.js'
import {
  PRICE_CHECK_CLASSIC_INFLUENCES,
  createPriceCheckRarityFilter,
  createPriceCheckStateFilters,
  resolvePriceCheckCategory
} from '../../../../shared/priceCheckMetadata.js'
import { matchesUniqueModifier } from '../uniqueItemSnapshotCore.js'
import {
  ALTERNATE_QUALITY_BY_QUALIFIER,
  CLASSIC_INFLUENCE_STAT_IDS,
  IDENTITY_DISCRIMINATORS,
  JEWELLERY_CATEGORIES,
  MAP_REWARD_STATS,
  MAP_REWARD_STAT_IDS,
  MERCENARY_WARRANT_DISCRIMINATOR,
  PROPERTY_DEFINITIONS,
  VALID_SOURCE_SUBTYPES,
  catalogHasStat,
  catalogRefsForStat,
  createClassicInfluenceStats,
  discriminatorForCategory,
  isAlternateQualityStat,
  multiplierForMergedValues,
  normalizeValueMultiplier,
  originalValueBounds,
  safeText,
  statQueryMetadata,
  tradeStatText,
  tradeStatType
} from './constants.js'
import {
  createMercenarySkillGroups,
  isCatalogMonsterBaseType,
  isCatalogTypeOnlyUnique,
  resolveCatalogQueryIdentity,
  resolveDirectMapBaseType,
  resolveFoulbornUniqueName,
  resolveUniqueCatalogBaseType,
  resolveUniqueCatalogName,
  resolveMercenaryWarrantIdentity,
  resolveNonUniqueBaseType,
  resolveUnidentifiedUnique,
  resolveUniqueModifierSnapshot
} from './identity.js'

export function mergeStatIntoList(stats, stat) {
  const identity = (value) => value.equivalenceGroup
    ? `equivalence\u0000${value.equivalenceGroup}`
    : `${value.type}\u0000${value.id}`
  const existing = stats.find((entry) => identity(entry) === identity(stat))
  if (!existing) {
    stats.push({ ...stat, key: `${stat.type}:${stat.id}`, valueMultiplier: multiplierForMergedValues(stat.values, stat.valueMultiplier) })
    return stats.at(-1)
  }
  existing.sources.push(...(stat.sources || []))
  existing.refs = [...new Set([...(existing.refs || []), ...(stat.refs || [])])]
  existing.ref = existing.refs.length === 1 ? existing.refs[0] : null
  const mergeValue = existing.merge === 'max'
    ? (left, right) => Math.max(left ?? -Infinity, right ?? -Infinity)
    : (left, right) => (left || 0) + (right || 0)
  existing.values = Array.from(
    { length: Math.max(existing.values.length, stat.values.length) },
    (_, index) => mergeValue(existing.values[index], stat.values[index])
  )
  const previousMultiplier = normalizeValueMultiplier(existing.valueMultiplier)
  const nextMultiplier = multiplierForMergedValues(existing.values)
  if (existing.equivalenceGroup && stat.equivalenceGroup === existing.equivalenceGroup) {
    // Each source's variants use its own display direction; align them with the merged values.
    const variants = source => (source.queryVariants || []).map(variant => ({
      ...variant,
      valueMultiplier: normalizeValueMultiplier(variant.valueMultiplier) * normalizeValueMultiplier(source.valueMultiplier) * nextMultiplier
    }))
    existing.queryVariants = [...new Map([
      ...variants(existing), ...variants(stat)
    ].map(variant => [variant.id, variant])).values()]
      .sort((a, b) => a.id.localeCompare(b.id, 'en'))
  }
  if (nextMultiplier !== previousMultiplier && normalizeValueMultiplier(stat.valueMultiplier) === nextMultiplier) {
    existing.label = stat.label
    existing.text = stat.text
    existing.matcher = stat.matcher
    existing.tier = stat.tier
    existing.tags = stat.tags
  }
  existing.valueMultiplier = nextMultiplier
  if (stat.sourceSubtype === 'foulborn') existing.sourceSubtype = 'foulborn'
  else if (!existing.sourceSubtype && VALID_SOURCE_SUBTYPES.has(stat.sourceSubtype)) existing.sourceSubtype = stat.sourceSubtype
  Object.assign(existing, originalValueBounds(existing.values, existing))
  existing.enabled ||= stat.enabled
  return existing
}

export function refreshPseudoStats(model, catalog, options = {}) {
  const rawStats = (model.stats || []).filter((stat) => stat.type !== 'pseudo')
  const influenceStats = (model.stats || []).filter((stat) => CLASSIC_INFLUENCE_STAT_IDS.has(stat.id))
  const rewardStats = (model.stats || []).filter((stat) => MAP_REWARD_STAT_IDS.has(stat.id))
  const alternateQualityStats = (model.stats || []).filter(isAlternateQualityStat)
  const logbookStats = (model.stats || []).filter(isLogbookStat)
  const templeRoomStats = (model.stats || []).filter(isTempleRoomStat)
  const previous = new Map((model.stats || []).filter((stat) => stat.type === 'pseudo').map((stat) => [stat.id, stat]))
  const protectedKeys = new Set(rawStats
    .filter((stat) => stat.sourceSubtype === 'foulborn' || stat.type === 'fractured')
    .map((stat) => stat.key))
  const generated = createPseudoStats(rawStats, catalog, options, originalValueBounds)
  for (const stat of generated.stats) {
    const existing = previous.get(stat.id)
    // Keep variant-defining Foulborn and fractured modifiers as direct filters by default.
    if (!existing && (options.initialSelection || 'auto') === 'auto' &&
        stat.sources.some((source) => protectedKeys.has(source.key))) stat.enabled = false
    if (!existing) continue
    stat.enabled = existing.enabled
    stat.min = existing.min
    stat.max = existing.max
    if (existing.autoSelection) stat.autoSelection = existing.autoSelection
  }
  const absorbedKeys = new Set(generated.stats
    .filter((stat) => stat.enabled)
    .flatMap((stat) => stat.sources.map(({ key }) => key)))
  for (const stat of rawStats) {
    if (absorbedKeys.has(stat.key) && !protectedKeys.has(stat.key)) stat.enabled = false
  }
  model.stats = [...generated.stats, ...rewardStats, ...alternateQualityStats, ...influenceStats, ...rawStats, ...logbookStats, ...templeRoomStats]
  return model
}

export function createPriceCheckModel(item, catalog, options = {}, mercenaryResolver = null, habitProfile = null) {
  const rarity = safeText(item?.rarity).replace(/\s/g, '')
  const category = safeText(item?.category)
  const officialCategory = resolvePriceCheckCategory(category)
  const isViscera = officialCategory?.category === 'viscera'
  const isEnshrouded = officialCategory?.category === 'enshrouded'
  if ((!rarity && !isViscera && !isEnshrouded) || (!item.name && !item.baseName)) throw new Error('剪贴板中没有可识别的物品')
  const mercenaryWarrant = resolveMercenaryWarrantIdentity(item, catalog, mercenaryResolver)
  const specialIdentity = resolveSpecialItemIdentity(item, catalog)
  const isLogbook = officialCategory?.category === 'logbook'
  const isMap = officialCategory?.category === 'map'
  const directMapBaseType = isMap && !specialIdentity ? resolveDirectMapBaseType(item, catalog) : ''
  const identityDiscriminator = specialIdentity?.discriminator || (mercenaryWarrant?.type
    ? MERCENARY_WARRANT_DISCRIMINATOR
    : (directMapBaseType ? undefined : discriminatorForCategory(officialCategory)))
  const isChart = officialCategory?.category === 'chart'
  const chartRegion = isChart ? resolveChartRegion(catalog, item.areaName) : null
  if (isChart && !chartRegion) {
    throw new Error(`无法识别海图区域“${safeText(item.areaName) || '未知'}”，已阻止按物理底材误查`)
  }
  let visceraBaseType = ''
  if (isViscera) {
    const copiedName = safeText(item.baseName || item.name)
    const visceraItems = (catalog?.items || []).filter(entry => entry.category === 'viscera')
    const locale = catalog?.locale === 'en' ? 'en' : 'cn'
    const graded = splitVisceraName(copiedName, DEFAULT_VISCERA_NAME_TEMPLATES, [locale])
    visceraBaseType = (visceraItems.find(entry => entry.baseType === copiedName) ||
      visceraItems.find(entry => entry.baseType === graded?.baseName))?.baseType || ''
    if (!visceraBaseType) throw new Error(`官方交易目录中没有内脏底材“${copiedName}”，请更新交易目录后重试`)
  }
  let enshroudedBaseType = ''
  if (isEnshrouded) {
    const copiedName = safeText(item.baseName || item.name)
    const enshroudedItems = (catalog?.items || []).filter(entry => entry.category === 'enshrouded')
    enshroudedBaseType = enshroudedItems.find(entry => safeText(entry.baseType || entry.type) === copiedName)?.baseType || ''
    if (enshroudedItems.length > 0 && !enshroudedBaseType) {
      throw new Error(`官方交易目录中没有雾隐底材“${copiedName}”，请更新交易目录后重试`)
    }
    enshroudedBaseType ||= copiedName
  }
  const copiedBaseType = specialIdentity?.type || mercenaryWarrant?.type || visceraBaseType || enshroudedBaseType || (isChart
    ? chartRegion.type
    : (isMap ? (directMapBaseType || (catalog?.locale === 'en' ? 'Map' : '地图')) : resolveNonUniqueBaseType(item, catalog)))
  const isStackableCurrencyLike = !category || ['通货', '可堆叠通货', '通貨', '可堆疊通貨'].includes(category)
  const isMonsterBeast = officialCategory?.category === 'monster.beast' || (
    isStackableCurrencyLike && !specialIdentity && !mercenaryWarrant && !isViscera && !isEnshrouded && !isChart && !isMap &&
    isCatalogMonsterBaseType(catalog, copiedBaseType, identityDiscriminator)
  )
  const isChronicle = Boolean(item.chronicleRooms) || isChronicleOfAtzoatlName(copiedBaseType)
  const effectiveCategory = isMonsterBeast ? '已捕获野兽' : category
  const effectiveOfficialCategory = isMonsterBeast
    ? resolvePriceCheckCategory('已捕获野兽')
    : (isChronicle && officialCategory?.category === 'map.breachstone' ? null : officialCategory)
  const baseType = !isMap && !isChart && !specialIdentity && !mercenaryWarrant && !isViscera && !isEnshrouded && !isMonsterBeast
    ? resolveUniqueCatalogBaseType(item, catalog, copiedBaseType)
    : copiedBaseType
  const isClusterJewel = /^(?:大型|中型|小型)星团珠宝$/.test(baseType)
  const isTypeOnlyUnique = isMonsterBeast || isCatalogTypeOnlyUnique(item, catalog, baseType, identityDiscriminator)
  const fixedIdentity = rarity === '传奇' && (!isMap || !item.isUnidentified) && !isTypeOnlyUnique
    ? (item.isMutated
      ? resolveFoulbornUniqueName(item, catalog, baseType, identityDiscriminator)
      : resolveUniqueCatalogName(item, catalog, baseType, identityDiscriminator))
    : ''
  const uniqueModifierSnapshot = resolveUniqueModifierSnapshot(item, catalog, baseType, fixedIdentity, identityDiscriminator)
  const stats = []
  const unknownStats = []
  const maxMultilineWindow = 8
  const resolveLineSequence = (rawLines, type, context) => {
    const out = []
    let index = 0
    while (index < rawLines.length) {
      let matchedSpan = null
      const maxStop = Math.min(rawLines.length, index + maxMultilineWindow)
      const isColonLead = /[:：]\s*$/.test(safeText(rawLines[index]))
      for (let stop = maxStop; stop > index + 1; stop--) {
        const spanText = rawLines.slice(index, stop).join('\n')
        const spanRes = resolveCatalogStat(catalog, tradeStatText(spanText), type, context)
        if (!spanRes.match && !spanRes.candidates.length) continue
        // 避免把本来各自独立合法的单行词缀误合并；冒号引导的条件块直接允许合并。
        const hasUnmatchedPart = isColonLead || rawLines.slice(index, stop).some((part) => {
          const single = resolveCatalogStat(catalog, tradeStatText(part), type, context)
          return !single.match
        })
        if (hasUnmatchedPart) {
          matchedSpan = { text: spanText, resolution: spanRes, stop }
          break
        }
      }
      if (matchedSpan) {
        out.push({ text: matchedSpan.text, resolution: matchedSpan.resolution })
        index = matchedSpan.stop
        continue
      }
      if (isColonLead && index + 1 < rawLines.length) {
        // 冒号引导的条件多行块若无法匹配官方目录，不得拆出紧随其后的效果行误配为无条件词缀。
        const end = Math.min(rawLines.length, index + 2)
        const pairText = rawLines.slice(index, end).join('\n')
        out.push({ text: pairText, resolution: resolveCatalogStat(catalog, tradeStatText(pairText), type, context) })
        index = end
        continue
      }
      const lineText = rawLines[index]
      out.push({ text: lineText, resolution: resolveCatalogStat(catalog, tradeStatText(lineText), type, context) })
      index += 1
    }
    return out
  }
  const modifiers = [...(item.modifiers || [])]
  const detailedLines = new Set(modifiers.flatMap((modifier) => modifier.lines || [modifier.text]).filter(Boolean))
  const addStandalone = (values, type) => {
    const remaining = (values || []).filter((text) => text && !detailedLines.has(text))
    if (!remaining.length) return
    if (remaining.length === 1) {
      modifiers.push({ type, text: remaining[0] })
      return
    }
    modifiers.push({ type, text: remaining.join('\n'), lines: remaining, standaloneGroup: true })
  }
  addStandalone(item.implicitMods, 'implicit')
  addStandalone(item.explicitMods, 'explicit')
  addStandalone(item.craftedMods, 'crafted')
  const officialCategoryId = effectiveOfficialCategory?.category || ''
  const isSanctumRelic = officialCategoryId === 'sanctum.relic' ||
    /^(?:Relics|Large Relics|遗物|圣物|聖物|大型圣物|大型聖物)$/i.test(effectiveCategory)
  const isArmourLocalCategory = /^armour\.(?:chest|boots|gloves|helmet|shield)$/.test(officialCategoryId)
  const isWeaponLocalCategory = officialCategoryId.startsWith('weapon.')
  const categoryLocalDomain = isWeaponLocalCategory
    ? 'weapon'
    : (isArmourLocalCategory
        ? 'armour'
        : (officialCategoryId
            ? 'none'
            : resolveItemLocalDomain({ category })))
  const itemLocalDomain = categoryLocalDomain
    ? categoryLocalDomain
    : (Number(item.attacksPerSecond) > 0 || Boolean(item.physicalDamage)
        ? 'weapon'
        : (Number(item.armour) > 0 || Number(item.evasion) > 0 || Number(item.energyShield) > 0 || Number(item.ward) > 0 || Number(item.block) > 0
            ? 'armour'
            : 'none'))
  for (const modifier of modifiers) {
    const rawType = tradeStatType(modifier.type)
    const lines = Array.isArray(modifier.lines) ? modifier.lines.filter(Boolean) : []
    const text = modifier.text || lines.join('\n') || ''
    const context = {
      category: effectiveCategory,
      name: modifier.name,
      tags: modifier.tags,
      affixType: modifier.affixType || modifier.type,
      localDomain: itemLocalDomain,
      localItem: itemLocalDomain !== 'none'
    }
    // The official veiled namespace is keyed by the hidden modifier name
    // (for example “艾尔雷恩的影匿”), not by the placeholder line “影匿前缀”.
    const resolutionText = rawType === 'veiled' && modifier.name ? modifier.name : text
    const preferSanctumNamespace = isSanctumRelic && rawType === 'explicit'
    const resolveModifierWithType = (candidateType) => {
      if (candidateType === 'unresolved') {
        return [{ text, resolution: { match: null, candidates: [], reason: 'unknown-header' } }]
      }
      const combined = modifier.standaloneGroup
        ? { match: null, candidates: [], reason: 'not-found' }
        : resolveCatalogStat(catalog, tradeStatText(resolutionText), candidateType, context)
      // A multi-line block whose lead line ends with a colon introduces conditional sub-effects;
      // never split it into standalone lines or the effect line will mis-match an unconditional stat.
      const isConditionalMultiline = !modifier.standaloneGroup && lines.length > 1 && /[:：]\s*$/.test(safeText(lines[0]))
      const resolvedEffects = combined.match || combined.candidates.length || isConditionalMultiline
        ? [{ text, resolution: combined }]
        : (lines.length > 1
            ? resolveLineSequence(lines, candidateType, context)
            : [{ text, resolution: resolveCatalogStat(catalog, tradeStatText(text), candidateType, context) }])
      return resolvedEffects
    }
    let type = preferSanctumNamespace ? 'sanctum' : rawType
    let effects = resolveModifierWithType(type)
    if (
      preferSanctumNamespace &&
      effects.length > 0 &&
      effects.every((effect) => !effect.resolution.match && !effect.resolution.candidates.length && effect.resolution.reason === 'type-mismatch')
    ) {
      const fallbackEffects = resolveModifierWithType('explicit')
      if (fallbackEffects.some((effect) => effect.resolution.match || effect.resolution.candidates.length)) {
        type = 'explicit'
        effects = fallbackEffects
      }
    }
    const isUniquePropertyLine = modifier.type === 'unique' || (
      rarity === '传奇' && modifier.type === 'explicit'
    )
    for (const effect of effects) {
      const match = effect.resolution.match
      if (!match) {
        if (
          isUniquePropertyLine &&
          modifier.sourceSubtype !== 'foulborn' &&
          effect.resolution.reason === 'not-found' &&
          effect.resolution.candidates.length === 0 &&
          uniqueModifierSnapshot &&
          !matchesUniqueModifier(tradeStatText(effect.text), uniqueModifierSnapshot.matchers)
        ) continue
        if (effect.resolution.candidates.length === 0 && /^Has \d+ Abyssal Sockets?$|^拥有\s*\d+\s*个深渊插槽/.test(safeText(effect.text).trim())) continue // 深渊插槽属于插槽信息，非交易词缀
        if (effect.text) unknownStats.push({
          key: `${type}:${unknownStats.length}:${effect.text}`,
          text: effect.text,
          type,
          tier: Number(modifier.tier) || null,
          tags: Array.isArray(modifier.tags) ? modifier.tags.map((tag) => safeText(tag, 40)).filter(Boolean) : [],
          reason: ({
            'unknown-header': '词缀头无法识别，已跳过该条件',
            ambiguous: '存在多个官方候选，请选择正确词缀',
            'type-mismatch': '官方目录只有其他词缀类型，已阻止错查',
            'not-found': '官方交易目录没有对应过滤项'
          })[effect.resolution.reason] || '当前交易目录无法唯一映射',
          candidates: effect.resolution.candidates.map((candidate) => ({
            id: candidate.id,
            label: candidate.label,
            matcher: candidate.matcher,
            type: candidate.type,
            refs: [...(candidate.refs || [])],
            ref: candidate.ref,
            categories: candidate.categories,
            values: candidate.values,
            valueMultiplier: candidate.valueMultiplier,
            merge: candidate.merge,
            ...originalValueBounds(candidate.values, candidate)
          }))
        })
        continue
      }
      stats.push({
        key: `${match.id}:${stats.length}`,
        id: match.id,
        label: modifier.name || match.label || effect.text,
        text: effect.text,
        matcher: match.matcher,
        type,
        refs: [...(match.refs || [])],
        ...(VALID_SOURCE_SUBTYPES.has(modifier.sourceSubtype) ? { sourceSubtype: modifier.sourceSubtype } : {}),
        ref: match.ref,
        tier: Number(modifier.tier) || null,
        tags: Array.isArray(modifier.tags) ? modifier.tags.map((tag) => safeText(tag, 40)).filter(Boolean) : [],
        values: match.values,
        ...statQueryMetadata(match),
        merge: match.merge,
        sources: [{
          key: `${match.id}:${stats.length}`,
          id: match.id,
          type,
          text: modifier.sourceContext
            ? `${modifier.sourceContext}：${(modifier.originalLines || [effect.text]).join('\n')}`
            : effect.text,
          name: modifier.sourceContext || modifier.name || '',
          values: match.values,
          valueMultiplier: multiplierForMergedValues(match.values, match.valueMultiplier),
          refs: [...(match.refs || [])],
          ref: match.ref
        }],
        enabled: options.initialSelection === 'all' || (
          (options.initialSelection || 'auto') === 'auto' &&
          (modifier.sourceSubtype === 'foulborn' || isLogbook || ((isMap || isChart || isViscera)
            ? ['base', 'implicit'].includes(modifier.type)
            : ((isClusterJewel && modifier.type === 'enchant') || modifier.type === 'fractured' || (
            ['prefix', 'suffix'].includes(modifier.type) &&
            Number(modifier.tier) > 0 &&
            Number(modifier.tier) <= 2
          ))))
        ),
        ...originalValueBounds(match.values, { ...match, text: effect.text })
      })
    }
  }
  const mergedStats = []
  for (const stat of stats) mergeStatIntoList(mergedStats, stat)
  if (isLogbook) {
    for (const stat of mergedStats) {
      const match = resolveCatalogStat(catalog, tradeStatText(stat.text), stat.type).match
      if (match) {
        let index = 0
        stat.text = match.matcher.replace(/#/g, () => String(Math.abs(stat.values[index++] ?? 0)))
      }
    }
  }
  const categoryPropertyIds = isMap
    ? new Set(['map.tier', 'map.bonus', 'map.iiq', 'map.iir', 'map.packSize', 'misc.quality', 'misc.itemLevel'])
    : (isChart
        ? new Set(['map.iiq', 'map.iir', 'map.packSize', 'map.areaLevel', 'map.sulphur', 'misc.itemLevel'])
        : null)
  const defaultPropertyIds = isMap
    ? new Set(['map.tier'])
    : (isChart ? new Set(['map.areaLevel', 'map.sulphur', 'misc.itemLevel']) : new Set())
  const properties = PROPERTY_DEFINITIONS.map(([field, label, id]) => {
    if (categoryPropertyIds && !categoryPropertyIds.has(id)) return null
    if ((isMap || isChart) && id === 'misc.itemLevel') label = '物等'
    const rawValue = Number(item[field])
    const isMemoryLevel = id === 'misc.memoryLevel'
    const hasValue = isMemoryLevel
      ? item[field] != null && item[field] !== '' && Number.isFinite(rawValue) && rawValue >= 0
      : rawValue > 0
    const value = Number.isFinite(rawValue) ? rawValue : 0
    return hasValue
      ? {
          id,
          label,
          value,
          enabled: isMemoryLevel || defaultPropertyIds.has(id) || (isLogbook && id === 'misc.itemLevel' && options.initialSelection !== 'none'),
          min: value,
          max: defaultPropertyIds.has(id) ? value : undefined
        }
      : null
  }).filter(Boolean)
  if (isChart && item.chartShape) {
    const shape = resolveChartShape(item.chartShape)
    if (!shape) throw new Error(`无法识别海图形状“${safeText(item.chartShape)}”`)
    properties.push({
      id: 'map.shape',
      label: '海图形状',
      value: shape.id,
      displayValue: shape.label,
      options: CHART_SHAPES.map(({ id, label }) => ({ id, label })),
      enabled: false
    })
  }
  if (mercenaryWarrant && Number(item.mercenary.level) > 0) {
    const level = Number(item.mercenary.level)
    properties.push({
      id: 'misc.itemLevel',
      label: '佣兵等级',
      value: level,
      enabled: false,
      min: level,
      max: undefined
    })
  }
  const mercenarySkillGroups = mercenaryWarrant ? createMercenarySkillGroups(item, catalog, mercenaryResolver) : []
  const facts = {
    identified: !item.isUnidentified,
    corrupted: Boolean(item.isCorrupted),
    mirrored: Boolean(item.isMirrored),
    fractured: Boolean(item.isFractured),
    split: Boolean(item.isSplit),
    mutated: Boolean(item.isMutated),
    vestigial: !isEnshrouded && Boolean(item.isVestigial),
    synthesised: item.influences?.includes('synthesised') === true,
    searing: item.influences?.includes('searing-exarch') === true,
    tangled: item.influences?.includes('eater-of-worlds') === true,
    crafted: modifiers.some((modifier) => modifier.type === 'crafted'),
    veiled: modifiers.some((modifier) => modifier.type === 'veiled')
  }
  const hasCorruptedImplicit = modifiers.some((modifier) => modifier.sourceSubtype === 'corrupted')
  const stateContext = {
    rarity,
    category: effectiveOfficialCategory?.category || '',
    hasCorruptedImplicit
  }
  const queryIdentity = resolveCatalogQueryIdentity(catalog, {
    name: fixedIdentity,
    type: baseType,
    discriminator: identityDiscriminator,
    category: effectiveOfficialCategory?.category
  })
  const model = {
    item: {
      category: effectiveCategory,
      rarity,
      name: safeText(item.name),
      baseType: safeText(mercenaryWarrant ? item.name : (isChart ? item.baseName : baseType)),
      mercenaryBuild: mercenaryWarrant?.build || '',
      itemLevel: Number(item.level) || 0,
      gemLevel: Number(item.gemLevel) || 0,
      quality: Number(item.quality) || 0,
      links: Number(item.links) || 0,
      mapTier: Number(item.mapTier) || 0,
      atlasDrops: Number(item.atlasDrops) || 0,
      itemQuantity: Number(item.itemQuantity) || 0,
      itemRarity: Number(item.itemRarity) || 0,
      monsterPackSize: Number(item.monsterPackSize) || 0,
      areaLevel: Number(item.areaLevel) || 0,
      areaName: safeText(item.areaName),
      blightType: safeText(item.blightType),
      chartShape: safeText(item.chartShape),
      deadmanSulphur: Number(item.deadmanSulphur) || 0,
      memoryLevel: item.memoryLevel == null ? null : Math.max(0, Number(item.memoryLevel) || 0),
      influences: PRICE_CHECK_CLASSIC_INFLUENCES
        .filter(({ key }) => item.influences?.includes(key))
        .map(({ key }) => key),
      corrupted: Boolean(item.isCorrupted),
      unidentified: Boolean(item.isUnidentified),
      mirrored: Boolean(item.isMirrored),
      split: Boolean(item.isSplit),
      fractured: Boolean(item.isFractured),
      vestigial: !isEnshrouded && Boolean(item.isVestigial)
    },
    identity: {
      name: fixedIdentity,
      type: baseType,
      ...(queryIdentity.queryName ? { queryName: queryIdentity.queryName } : {}),
      ...(queryIdentity.queryType ? { queryType: queryIdentity.queryType } : {}),
      ...(specialIdentity ? { displayName: specialIdentity.displayName } : mercenaryWarrant
        ? { displayName: mercenaryWarrant.displayText }
        : (isChart ? { displayName: chartRegion.displayName }
          : (fixedIdentity && fixedIdentity !== safeText(item.name) ? { displayName: safeText(item.name) } : {}))),
      ...(identityDiscriminator ? { discriminator: identityDiscriminator } : {}),
      category: effectiveOfficialCategory?.category || '',
      categoryLabel: effectiveOfficialCategory?.categoryLabel || effectiveCategory,
      nameEnabled: true
    },
    flags: {
      corrupted: Boolean(item.isCorrupted),
      unidentified: Boolean(item.isUnidentified),
      mirrored: Boolean(item.isMirrored),
      split: Boolean(item.isSplit),
      fractured: Boolean(item.isFractured),
      vestigial: !isEnshrouded && Boolean(item.isVestigial)
    },
    facts,
    rarityFilter: createPriceCheckRarityFilter({
      rarity,
      category: effectiveOfficialCategory?.category || '',
      hasIdentityDiscriminator: IDENTITY_DISCRIMINATORS.has(effectiveOfficialCategory?.category)
    }),
    stateFilters: createPriceCheckStateFilters(facts, stateContext),
    properties,
    mercenarySkillGroups,
    stats: mergedStats,
    unknownStats
  }
  model.information = []
  const originalUnique = safeText(item.originalUnique, 120)
  if (isEnshrouded && originalUnique) {
    model.information.push({
      id: 'originalUnique',
      label: '原初传奇物品',
      value: originalUnique,
      suffix: ''
    })
  }
  for (const [field, label, defaultId] of MAP_REWARD_STATS) {
    const value = Number(item[field])
    if (!Number.isFinite(value) || value <= 0) continue
    // 国际目录沿用旧圣甲虫 ID，国服同 ID 仍指圣甲虫，按实际目录文案确认。
    const id = field === 'moreThreads' && catalog?.locale === 'en' &&
      resolveCatalogStat(catalog, `More Threads: ${value}%`, 'pseudo').match?.id === 'pseudo.pseudo_map_more_scarab_drops'
      ? 'pseudo.pseudo_map_more_scarab_drops' : defaultId
    if (officialCategory?.category !== 'map' || !catalog || !catalogHasStat(catalog, id, 'pseudo')) {
      model.information.push({ id: field, label, value, suffix: '%' })
      continue
    }
    const refs = catalogRefsForStat(catalog, id, 'pseudo') || []
    model.stats.push({
      key: `map-reward:${field}`, id, label, text: `${label}: +${value}%`,
      type: 'pseudo', refs, ref: refs.length === 1 ? refs[0] : null,
      tier: null, tags: [], enabled: false, values: [value],
      valueMultiplier: 1, min: value, max: undefined, sources: []
    })
  }
  const alternateQualityValue = Number(item.alternateQuality?.value)
  if (Number.isFinite(alternateQualityValue) && alternateQualityValue > 0) {
    const rawLabel = safeText(item.alternateQuality?.label, 80)
    const qualifier = safeText(item.alternateQuality?.qualifier, 60)
    const definition = ALTERNATE_QUALITY_BY_QUALIFIER.get(qualifier.toLowerCase()) || null
    const categoryScope = officialCategory?.category === 'map'
      ? 'map'
      : (JEWELLERY_CATEGORIES.has(officialCategory?.category) ? 'jewellery' : '')
    let matchedId = definition && definition.scope === categoryScope && catalog && catalogHasStat(catalog, definition.id, 'pseudo')
      ? definition.id
      : ''
    if (!matchedId && categoryScope && catalog && rawLabel) {
      const dynamic = resolveCatalogStat(catalog, `${rawLabel}: ${alternateQualityValue}%`, 'pseudo').match
      const expectedPrefix = categoryScope === 'map' ? 'pseudo.pseudo_map_quality_' : 'pseudo.pseudo_jewellery_'
      if (dynamic?.id?.startsWith(expectedPrefix) && catalogHasStat(catalog, dynamic.id, 'pseudo')) {
        matchedId = dynamic.id
      }
    }
    const displayLabel = definition
      ? (catalog?.locale === 'en' ? definition.en : definition.cn)
      : (rawLabel || (qualifier ? `品质（${qualifier}）` : '品质'))
    if (matchedId) {
      const refs = catalogRefsForStat(catalog, matchedId, 'pseudo') || []
      model.stats.push({
        key: `alternate-quality:${matchedId}`,
        id: matchedId,
        label: displayLabel,
        text: `${displayLabel}: +${alternateQualityValue}%`,
        type: 'pseudo',
        refs,
        ref: refs.length === 1 ? refs[0] : null,
        tier: null,
        tags: [],
        enabled: false,
        values: [alternateQualityValue],
        valueMultiplier: 1,
        min: alternateQualityValue,
        max: undefined,
        sources: []
      })
    } else {
      model.information.push({
        id: 'alternateQuality',
        label: rawLabel || displayLabel,
        value: alternateQualityValue,
        suffix: '%'
      })
    }
  }
  refreshPseudoStats(model, catalog, options)
  if (isLogbook) addLogbookStats(model, item.logbookRegions, catalog, options.initialSelection !== 'none')
  if (isChronicle) addChronicleRoomStats(model, item.chronicleRooms, catalog, options.initialSelection !== 'none')
  model.stats.push(...createClassicInfluenceStats(item.influences, catalog))
  applyAutoSelection(model, options, habitProfile)
  return resolveUnidentifiedUnique(model, catalog)
}
