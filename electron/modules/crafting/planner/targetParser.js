import { parseClipboardToManualSession } from '../itemClipboardBridge.js'
import { BEAST_ASPECT_RECIPES } from '../beastcraftRules.js'
import { findBaseById, findModifierByGoalId, findModifierById, findTierById } from '../datasetIndex.js'
import { DOMINANCE_ITEM_CLASSES } from '../influenceRules.js'
import { normalizeVariant } from '../manual/sessionState.js'
import { craftedOptionMatchesBase } from '../variantRules.js'

const ASPECT_CN_MAP = Object.freeze({
  猫之势: 'cat',
  鸟之势: 'avian',
  蟹之势: 'crab',
  蛛之势: 'spider'
})

const ASPECT_EN_MAP = Object.freeze({
  cat: 'cat',
  avian: 'avian',
  crab: 'crab',
  spider: 'spider'
})

function matchBeastAspectLine(rawText) {
  const text = String(rawText || '').trim()
  if (!text) return null

  const cnMatch = text.match(/(?:获得|赋予)\s*(20|30)\s*级(?:的主动技能|\s*)(猫之势|鸟之势|蟹之势|蛛之势)/)
    || text.match(/(猫之势|鸟之势|蟹之势|蛛之势).*?(20|30)\s*级/)
  if (cnMatch) {
    const level = Number(cnMatch[1] === '20' || cnMatch[1] === '30' ? cnMatch[1] : cnMatch[2])
    const label = cnMatch[1] === '20' || cnMatch[1] === '30' ? cnMatch[2] : cnMatch[1]
    const aspect = ASPECT_CN_MAP[label]
    if (aspect && (level === 20 || level === 30)) {
      return BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect && entry.level === level) || null
    }
  }

  const enMatch = text.match(/Grants\s+Level\s+(20|30)\s+Aspect\s+of\s+the\s+(Cat|Avian|Crab|Spider)\s+Skill/i)
  if (enMatch) {
    const level = Number(enMatch[1])
    const aspect = ASPECT_EN_MAP[enMatch[2].toLowerCase()]
    if (aspect && (level === 20 || level === 30)) {
      return BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect && entry.level === level) || null
    }
  }

  return null
}

function buildBeastAspectTarget(recipe, index = 0, { isFracturedOnSource = false, enabled = true } = {}) {
  const siblingRecipes = BEAST_ASPECT_RECIPES
    .filter((entry) => entry.aspect === recipe.aspect)
    .sort((a, b) => b.level - a.level)
  const id = `beast-aspect:${recipe.aspect}:${recipe.level}`
  const availableTiers = siblingRecipes.map((entry) => {
    const tierId = `beast-aspect:${entry.aspect}:${entry.level}`
    return {
      tierId,
      tier: entry.level === 30 ? 1 : 2,
      tierName: `等级 ${entry.level}`,
      text: entry.effect,
      requiredLevel: 1,
      values: [{ min: entry.level, max: entry.level }]
    }
  })

  return {
    id: `target:${index + 1}:${id}`,
    goalId: id,
    modifierId: id,
    minTierId: id,
    tierNumber: recipe.level === 30 ? 1 : 2,
    tierName: `等级 ${recipe.level}`,
    affixType: 'suffix',
    name: recipe.label,
    text: recipe.effect,
    source: 'beast',
    isFracturedOnSource: Boolean(isFracturedOnSource),
    isCraftedOnSource: false,
    enabled: Boolean(enabled),
    availableTiers
  }
}

function localizeTierText(text, localizationCtx) {
  if (!text) return ''
  return localizationCtx?.translateAffix?.(text) || text
}

function localizeModifierName(name, localizationCtx) {
  if (!name) return ''
  return localizationCtx?.translateModName?.(name) || name
}

function localizeTierLabel(name, fallback, localizationCtx) {
  const raw = name || fallback || ''
  if (!raw) return ''
  return localizationCtx?.translateTierName?.(raw) || raw
}

export function isElevatedInfluenceTier(modifier, tier, base) {
  if (!modifier?.influences?.length || !tier) return false
  if (base && !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) return false
  return tier.tier === 1 && Number(tier.weight) === 0
}

export function buildAvailableTiersForModifier(dataset, base, itemLevel, modifier, currentTierId = null, localizationCtx = null) {
  if (!modifier) return []
  const seenTierIds = new Set()
  const rows = []
  const tier2 = (modifier.tiers ?? []).find((entry) => entry.tier === 2)

  for (const tier of modifier.tiers ?? []) {
    const elevated = isElevatedInfluenceTier(modifier, tier, base)
    const preElevationLegal = elevated && tier2 && Number(tier2.requiredLevel || 1) <= itemLevel
    const levelLegal = Number(tier.requiredLevel || 1) <= itemLevel || preElevationLegal || tier.id === currentTierId
    if (!levelLegal) continue
    if (seenTierIds.has(tier.id)) continue
    seenTierIds.add(tier.id)
    rows.push({
      tierId: tier.id,
      tier: tier.tier,
      tierName: localizeTierLabel(tier.name, elevated ? 'T0 尊崇' : `T${tier.tier}`, localizationCtx),
      text: localizeTierText(tier.text, localizationCtx),
      requiredLevel: preElevationLegal ? Math.min(Number(tier.requiredLevel || 1), Number(tier2.requiredLevel || 1)) : Number(tier.requiredLevel || 1),
      values: structuredClone(tier.values ?? []),
      isCrafted: modifier.source === 'crafted',
      isElevated: elevated
    })
  }

  const maxNaturalTier = rows.reduce((maxT, r) => Math.max(maxT, Number(r.tier) || 0), 0)
  for (const option of modifier.craftedOptions ?? []) {
    const matchesBase = !base || craftedOptionMatchesBase(option, base)
    const levelLegal = Number(option.requiredLevel || 1) <= itemLevel || option.id === currentTierId || option.optionId === currentTierId
    if (!matchesBase || !levelLegal) continue
    const tierId = option.id || option.optionId
    if (!tierId || seenTierIds.has(tierId)) continue
    seenTierIds.add(tierId)
    rows.push({
      tierId,
      tier: modifier.source === 'crafted' ? option.tier : maxNaturalTier + (Number(option.tier) || 1),
      tierName: localizeTierLabel(option.name, `工艺台 T${option.tier}`, localizationCtx),
      text: localizeTierText(option.text, localizationCtx),
      requiredLevel: Number(option.requiredLevel || 1),
      values: structuredClone(option.values ?? []),
      isCrafted: true,
      isElevated: false
    })
  }

  rows.sort((a, b) => {
    const aHasVal = Array.isArray(a.values) && a.values.length > 0
    const bHasVal = Array.isArray(b.values) && b.values.length > 0
    if (aHasVal && bHasVal && a.values.length === b.values.length) {
      for (let i = 0; i < a.values.length; i += 1) {
        const diff = Number(b.values[i]?.min ?? 0) - Number(a.values[i]?.min ?? 0)
        if (Math.abs(diff) > 1e-9) return diff
      }
    }
    if (Boolean(a.isCrafted) !== Boolean(b.isCrafted)) return a.isCrafted ? 1 : -1
    return (Number(a.tier) || 99) - (Number(b.tier) || 99)
  })

  return rows.map(({ isCrafted, isElevated, ...clean }) => ({
    ...clean,
    ...(isCrafted ? { isCrafted: true } : {}),
    ...(isElevated ? { isElevated: true } : {})
  }))
}

export function buildExplicitTargetEntry(
  dataset,
  base,
  itemLevel,
  {
    index = 0,
    modifier = null,
    modifierId = '',
    goalId = '',
    minTierId = '',
    rolledText = '',
    source = '',
    isFracturedOnSource = false,
    isCraftedOnSource = false,
    enabled = true
  } = {},
  localizationCtx = null
) {
  const aspectKey = String(goalId || modifierId || minTierId || '')
  if (aspectKey.startsWith('beast-aspect:')) {
    const parts = aspectKey.split(':')
    const aspect = parts[1]
    const level = Number(parts[2]) || 20
    const recipe = BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect && entry.level === level)
      || BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect)
    if (recipe) return buildBeastAspectTarget(recipe, index, { isFracturedOnSource, enabled })
  }

  const resolvedModifier = modifier
    ?? findModifierById(dataset, modifierId)
    ?? findModifierByGoalId(dataset, goalId || modifierId)
    ?? (minTierId ? findTierById(dataset, minTierId)?.modifier : null)
  if (!resolvedModifier) return null

  const availableTiers = buildAvailableTiersForModifier(dataset, base, itemLevel, resolvedModifier, minTierId, localizationCtx)
  const matchedTier = resolvedModifier.tiers.find((entry) => entry.id === minTierId)
    ?? resolvedModifier.craftedOptions?.find((entry) => entry.id === minTierId || entry.optionId === minTierId)
    ?? (availableTiers[0]
      ? (resolvedModifier.tiers.find((entry) => entry.id === availableTiers[0].tierId)
        ?? resolvedModifier.craftedOptions?.find((entry) => entry.id === availableTiers[0].tierId || entry.optionId === availableTiers[0].tierId))
      : resolvedModifier.tiers[0])
  if (!matchedTier) return null

  const resolvedTierId = matchedTier.id || matchedTier.optionId
  const resolvedSource = source
    || (isCraftedOnSource ? 'crafted' : '')
    || resolvedModifier.influences?.[0]
    || resolvedModifier.source
    || 'natural'

  return {
    id: `target:${index + 1}:${resolvedModifier.goalId}`,
    goalId: resolvedModifier.goalId,
    modifierId: resolvedModifier.id,
    minTierId: resolvedTierId,
    tierNumber: Number(matchedTier.tier) || 1,
    tierName: localizeTierLabel(matchedTier.name, `T${matchedTier.tier ?? 1}`, localizationCtx),
    affixType: resolvedModifier.affixType,
    name: localizeModifierName(resolvedModifier.name, localizationCtx),
    text: localizeTierText(rolledText || matchedTier.text, localizationCtx),
    source: resolvedSource,
    isFracturedOnSource: Boolean(isFracturedOnSource),
    isCraftedOnSource: Boolean(isCraftedOnSource),
    enabled: Boolean(enabled),
    availableTiers
  }
}

export function parseFinishedItemTarget(dataset, rawText, localizationCtx = null) {
  const parsed = parseClipboardToManualSession(dataset, rawText, { seed: 1 })
  const { session, diagnostics } = parsed
  const base = findBaseById(dataset, session.baseId)
  if (!base) {
    throw new Error(`未在当前数据集中找到底材「${session.baseId}」`)
  }

  const explicitTargets = []
  const rescuedUnmappedTexts = new Set()
  const allAffixes = [...(session.state.prefixes ?? []), ...(session.state.suffixes ?? [])]

  for (const affix of allAffixes) {
    if (affix.metaCraft || String(affix.modifierId || '').startsWith('bench-meta:')) {
      continue
    }

    if (affix.unmapped || affix.source === 'unmapped') {
      const aspectRecipe = matchBeastAspectLine(affix.rolledText || affix.text)
      if (aspectRecipe) {
        explicitTargets.push(
          buildBeastAspectTarget(aspectRecipe, explicitTargets.length, {
            isFracturedOnSource: Boolean(affix.fractured),
            enabled: true
          })
        )
        rescuedUnmappedTexts.add(String(affix.rolledText || affix.text).trim())
      }
      continue
    }

    const entry = buildExplicitTargetEntry(
      dataset,
      base,
      session.itemLevel,
      {
        index: explicitTargets.length,
        modifierId: affix.modifierId,
        goalId: affix.goalId,
        minTierId: affix.tierId,
        rolledText: affix.rolledText || affix.text,
        source: affix.source,
        isFracturedOnSource: Boolean(affix.fractured),
        isCraftedOnSource: affix.source === 'crafted',
        enabled: true
      },
      localizationCtx
    )
    if (entry) explicitTargets.push(entry)
  }

  const eldritchTargets = { exarch: null, eater: null }
  for (const source of ['exarch', 'eater']) {
    const imp = session.state.eldritchImplicits?.[source]
    if (!imp) continue
    eldritchTargets[source] = {
      enabled: true,
      familyId: imp.familyId,
      tier: Number(imp.tier) || 1,
      tierId: imp.tierId,
      text: localizeTierText(imp.rolledText || imp.text, localizationCtx)
    }
  }

  const unmappedLines = (diagnostics?.unmappedLines ?? []).filter(
    (item) => !rescuedUnmappedTexts.has(String(item?.text || '').trim())
  )

  let normalizedVariant = normalizeVariant(session.variant)
  const firstFractured = allAffixes.find((affix) => affix.fractured && !affix.unmapped && affix.source !== 'unmapped')
  if (
    firstFractured
    && ['normal', 'eldritch'].includes(normalizedVariant.kind)
    && base.allowedVariants.includes('fractured')
  ) {
    normalizedVariant = normalizeVariant({
      kind: 'fractured',
      influences: [],
      fracturedTierId: firstFractured.tierId,
      implicits: []
    })
  }

  return {
    baseId: base.id,
    baseName: base.name,
    displayBaseName: localizationCtx?.translateBaseName?.(base.name) || base.displayName || base.name,
    itemClass: base.itemClass,
    itemLevel: session.itemLevel,
    rarity: session.state.rarity,
    variant: normalizedVariant,
    explicitTargets,
    eldritchTargets,
    unmappedLines
  }
}

export function buildTargetDraftFromBase(
  dataset,
  { baseId, itemLevel = 86, variant = { kind: 'normal' } } = {},
  localizationCtx = null
) {
  const base = findBaseById(dataset, baseId)
  if (!base) {
    throw new Error('所选底材不存在')
  }

  const resolvedItemLevel = Math.max(
    base.requiredLevel,
    Math.min(100, Math.trunc(Number(itemLevel) || Math.max(86, base.requiredLevel)))
  )
  const normalizedVariant = normalizeVariant(variant)
  const explicitTargets = []

  if (normalizedVariant.kind === 'fractured' && normalizedVariant.fracturedTierId) {
    const located = findTierById(dataset, normalizedVariant.fracturedTierId)
    if (located) {
      const fracturedEntry = buildExplicitTargetEntry(
        dataset,
        base,
        resolvedItemLevel,
        {
          index: 0,
          modifier: located.modifier,
          modifierId: located.modifier.id,
          goalId: located.modifier.goalId,
          minTierId: located.tier.id,
          rolledText: located.tier.text,
          source: located.modifier.source,
          isFracturedOnSource: true,
          isCraftedOnSource: false,
          enabled: true
        },
        localizationCtx
      )
      if (fracturedEntry) explicitTargets.push(fracturedEntry)
    }
  }

  return {
    baseId: base.id,
    baseName: base.name,
    displayBaseName: localizationCtx?.translateBaseName?.(base.name) || base.displayName || base.name,
    itemClass: base.itemClass,
    itemLevel: resolvedItemLevel,
    rarity: 'rare',
    variant: normalizedVariant,
    explicitTargets,
    eldritchTargets: { exarch: null, eater: null },
    unmappedLines: []
  }
}
