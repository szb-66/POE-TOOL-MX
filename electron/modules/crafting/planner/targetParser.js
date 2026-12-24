import { parseClipboardToManualSession } from '../itemClipboardBridge.js'
import { BEAST_ASPECT_RECIPES } from '../beastcraftRules.js'
import { valuesMeetThreshold } from '../craftState.js'
import { findBaseById, findModifierByGoalId, findModifierById, findTierById } from '../datasetIndex.js'
import { DOMINANCE_ITEM_CLASSES } from '../influenceRules.js'
import { normalizeVariant } from '../manual/sessionState.js'
import { BENCH_SUPPORTED_ITEM_CLASSES, craftedOptionMatchesBase, modifierMatchesBase } from '../variantRules.js'
import { areSplitMergedTemplatesEquivalent, valuesMeetThresholdEquivalent } from './stageEvaluators.js'
import {
  formatCleanTierTag,
  normalizeSimplifiedCnText,
  translateAffixTextToCn,
  translateBaseNameToCn
} from './displayLocalizer.js'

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
    groupId: 'beast-aspect',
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
  const raw = String(text)
  const translated = localizationCtx?.translateAffix?.(raw) || raw
  return normalizeSimplifiedCnText(translateAffixTextToCn(translated))
}

function localizeModifierName(name, localizationCtx) {
  if (!name) return ''
  const raw = String(name)
  const translated = localizationCtx?.translateModName?.(raw) || raw
  return normalizeSimplifiedCnText(translateAffixTextToCn(translated))
}

function localizeTierLabel(name, fallback, localizationCtx, tierNum = null, isElevated = false) {
  const raw = name || fallback || ''
  if (!raw) return ''
  const localized = localizationCtx?.translateTierName?.(raw) || raw
  return formatCleanTierTag(localized, tierNum, { isElevated })
}

export function isElevatedInfluenceTier(modifier, tier, base) {
  if (!modifier?.influences?.length || !tier) return false
  if (base && !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) return false
  return tier.tier === 1 && Number(tier.weight) === 0
}

function normalizeEffectTemplate(text) {
  return String(text || '')
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?\s*[—–]\s*[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\+#/g, '#')
    .replace(/#+/g, '#')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

function isEquivalentTemplateMod(modA, tplA, modB, tplB) {
  if (!modA || !modB) return false
  if (modA.goalId === modB.goalId) return true
  if (tplA && tplB && tplA === tplB) return true
  return Boolean(modA.groupId && modB.groupId && modA.groupId === modB.groupId && areSplitMergedTemplatesEquivalent(tplA, tplB))
}

function collectBenchOptionsForEffect(dataset, base, itemLevel, modifier) {
  if (!modifier) return []
  if (base && !craftedOptionMatchesBase({ itemClasses: BENCH_SUPPORTED_ITEM_CLASSES }, base)) return []
  const tpl = normalizeEffectTemplate(modifier.effectKey || modifier.tiers?.[0]?.text || modifier.craftedOptions?.[0]?.text)
  const out = []
  const scan = (mod) => {
    for (const opt of mod.craftedOptions ?? []) {
      if (Number(opt.requiredLevel || 1) > itemLevel) continue
      if (base && !craftedOptionMatchesBase(opt, base)) continue
      out.push(opt)
    }
  }
  scan(modifier)
  for (const other of dataset?.modifiers ?? []) {
    if (other === modifier || other.affixType !== modifier.affixType || !other.craftedOptions?.length) continue
    const otherTpl = normalizeEffectTemplate(other.effectKey || other.tiers?.[0]?.text || other.craftedOptions?.[0]?.text)
    if (!isEquivalentTemplateMod(other, otherTpl, modifier, tpl)) continue
    scan(other)
  }
  return out
}

function collectEquivalentModifiersForEffect(dataset, base, sourceMod) {
  if (!sourceMod) return []
  const tpl = normalizeEffectTemplate(sourceMod.effectKey || sourceMod.craftedOptions?.[0]?.text || sourceMod.tiers?.[0]?.text)
  if (!tpl) return [sourceMod]
  const out = []
  const seen = new Set()
  for (const m of dataset?.modifiers ?? []) {
    if (m.affixType !== sourceMod.affixType) continue
    if (base && m.modifierProfileId !== base.modifierProfileId && m.modifierProfileId !== 'default') continue
    const mTpl = normalizeEffectTemplate(m.effectKey || m.tiers?.[0]?.text || m.craftedOptions?.[0]?.text)
    if (!isEquivalentTemplateMod(m, mTpl, sourceMod, tpl)) continue
    if (seen.has(m.id)) continue
    seen.add(m.id)
    out.push(m)
  }
  return out.length ? out : [sourceMod]
}

function findMatchingNaturalModifier(dataset, base, itemLevel, sourceMod) {
  if (!sourceMod) return null
  if (sourceMod.source === 'natural' && !sourceMod.influences?.length && (sourceMod.tiers?.length ?? 0) > 0) return sourceMod
  const tpl = normalizeEffectTemplate(sourceMod.effectKey || sourceMod.craftedOptions?.[0]?.text || sourceMod.tiers?.[0]?.text)
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const scoped = (dataset?.modifiers ?? []).filter((m) =>
    m.source === 'natural'
    && !m.influences?.length
    && m.affixType === sourceMod.affixType
    && (m.tiers?.length ?? 0) > 0
    && (!base || m.modifierProfileId === base.modifierProfileId || modifierMatchesBase(m, base, normalVariant))
  )
  return scoped.find((m) => m.groupId === sourceMod.groupId && normalizeEffectTemplate(m.effectKey || m.tiers?.[0]?.text) === tpl)
    || scoped.find((m) => normalizeEffectTemplate(m.effectKey || m.tiers?.[0]?.text) === tpl)
    || scoped.find((m) => m.groupId === sourceMod.groupId && areSplitMergedTemplatesEquivalent(normalizeEffectTemplate(m.effectKey || m.tiers?.[0]?.text), tpl))
    || null
}

function summarizeProviderChannelsForValues(dataset, base, itemLevel, equivMods, benchOptions, values) {
  const channels = new Set()
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  if (benchOptions.some((opt) => valuesMeetThresholdEquivalent(opt.values, values))) {
    channels.add('工艺')
  }
  for (const m of equivMods) {
    if (m.source === 'essence') {
      if (base && !modifierMatchesBase(m, base, normalVariant)) continue
      if ((m.tiers ?? []).some((t) => t.sourceItem && Number(t.sourceItem.minimumItemLevel || 1) <= itemLevel && valuesMeetThresholdEquivalent(t.values, values))) {
        channels.add('精华')
      }
      continue
    }
    if (m.source === 'veiled') {
      if (base && !modifierMatchesBase(m, base, normalVariant)) continue
      if ((m.tiers ?? []).some((t) => Number(t.requiredLevel || 1) <= itemLevel && Number(t.weight || 0) > 0 && valuesMeetThresholdEquivalent(t.values, values))) {
        channels.add('隐匿')
      }
      continue
    }
    if (m.source === 'natural' || m.source === 'delve') {
      const hasInf = (m.influences?.length ?? 0) > 0
      const checkVar = hasInf
        ? { kind: 'influenced', influences: [...m.influences], fracturedTierId: null, implicits: [] }
        : normalVariant
      if (base && !modifierMatchesBase(m, base, checkVar)) continue
      const ok = (m.tiers ?? []).some((t) => Number(t.requiredLevel || 1) <= itemLevel && Number(t.weight || 0) > 0 && valuesMeetThresholdEquivalent(t.values, values))
      if (ok) channels.add(hasInf ? '势力' : '自然')
    }
  }
  return [...channels]
}

export function buildAvailableTiersForModifier(dataset, base, itemLevel, modifier, currentTierId = null, localizationCtx = null) {
  if (!modifier) return []
  const seenTierIds = new Set()
  const rows = []
  const tier2 = (modifier.tiers ?? []).find((entry) => entry.tier === 2)
  const benchOptions = collectBenchOptionsForEffect(dataset, base, itemLevel, modifier)
  const equivMods = collectEquivalentModifiersForEffect(dataset, base, modifier)
  const isBenchSatisfiable = (vals) => benchOptions.some((opt) => valuesMeetThresholdEquivalent(opt.values, vals))

  for (const tier of modifier.tiers ?? []) {
    const elevated = isElevatedInfluenceTier(modifier, tier, base)
    const preElevationLegal = elevated && tier2 && Number(tier2.requiredLevel || 1) <= itemLevel
    const levelLegal = Number(tier.requiredLevel || 1) <= itemLevel || preElevationLegal || tier.id === currentTierId
    if (!levelLegal) continue
    if (seenTierIds.has(tier.id)) continue
    seenTierIds.add(tier.id)
    const providerChannels = summarizeProviderChannelsForValues(dataset, base, itemLevel, equivMods, benchOptions, tier.values ?? [])
    rows.push({
      tierId: tier.id,
      tier: tier.tier,
      tierName: localizeTierLabel(tier.name, elevated ? 'T0 尊崇' : `T${tier.tier}`, localizationCtx, tier.tier, elevated),
      text: localizeTierText(tier.text, localizationCtx),
      requiredLevel: preElevationLegal ? Math.min(Number(tier.requiredLevel || 1), Number(tier2.requiredLevel || 1)) : Number(tier.requiredLevel || 1),
      values: structuredClone(tier.values ?? []),
      canBenchCraft: isBenchSatisfiable(tier.values ?? []),
      providerChannels,
      isCrafted: modifier.source === 'crafted' && !equivMods.some((m) => m.source !== 'crafted' && (m.tiers?.length ?? 0) > 0),
      isElevated: elevated
    })
  }

  // If currentTierId points to an equivalent modifier's higher/distinct tier (e.g. Deafening Essence exceeding T1 natural)
  // OR if a non-natural modifier (e.g. veiled / influenced) also has a lower-value bench craft tier, include it seamlessly!
  const valueSignature = (vals) => JSON.stringify((vals ?? []).map((v) => [Number(v?.min ?? 0), Number(v?.max ?? 0)]))
  const seenValSigs = new Set(rows.map((r) => valueSignature(r.values)))

  if (currentTierId && !seenTierIds.has(currentTierId)) {
    const loc = findTierById(dataset, currentTierId)
    if (loc?.tier) {
      seenTierIds.add(currentTierId)
      const vals = loc.tier.values ?? []
      seenValSigs.add(valueSignature(vals))
      rows.push({
        tierId: loc.tier.id,
        tier: 0,
        tierName: loc.modifier?.source === 'essence' ? '精华档' : localizeTierLabel(loc.tier.name, `T${loc.tier.tier}`, localizationCtx),
        text: localizeTierText(loc.tier.text, localizationCtx),
        requiredLevel: Number(loc.tier.requiredLevel || 1),
        values: structuredClone(vals),
        canBenchCraft: isBenchSatisfiable(vals),
        providerChannels: summarizeProviderChannelsForValues(dataset, base, itemLevel, equivMods, benchOptions, vals),
        isCrafted: false,
        isElevated: false
      })
    }
  }

  // For modifiers with NO natural non-influenced tiers (e.g. veiled / influenced / pure-crafted / essence-only),
  // expose equivalent non-duplicate bench options (e.g. Veiled MS+Onslaught 25-30% -> Bench MS+Onslaught 20-24%)
  // so the user can smoothly lower the threshold into bench-craft range!
  const hasNaturalNonInf = equivMods.some((m) => m.source === 'natural' && !m.influences?.length && (m.tiers?.length ?? 0) > 0)
  const isPureCraftedMod = (modifier.tiers?.length ?? 0) === 0
  const maxNaturalTier = rows.reduce((maxT, r) => Math.max(maxT, Number(r.tier) || 0), 0)
  const benchToConsider = (isPureCraftedMod || !hasNaturalNonInf)
    ? benchOptions
    : (modifier.craftedOptions ?? []).filter((o) => (o.id || o.optionId) === currentTierId)

  for (const option of benchToConsider) {
    const tierId = option.id || option.optionId
    const matchesBase = !base || craftedOptionMatchesBase(option, base)
    const levelLegal = Number(option.requiredLevel || 1) <= itemLevel || tierId === currentTierId
    if (!matchesBase || !levelLegal) continue
    if (!tierId || seenTierIds.has(tierId)) continue
    const sig = valueSignature(option.values)
    const nextRow = {
      tierId,
      tier: modifier.source === 'crafted' ? option.tier : maxNaturalTier + (Number(option.tier) || 1),
      tierName: localizeTierLabel(option.name, `工艺档 T${option.tier}`, localizationCtx),
      text: localizeTierText(option.text, localizationCtx),
      requiredLevel: Number(option.requiredLevel || 1),
      values: structuredClone(option.values ?? []),
      canBenchCraft: true,
      providerChannels: summarizeProviderChannelsForValues(dataset, base, itemLevel, equivMods, benchOptions, option.values ?? []),
      isCrafted: isPureCraftedMod,
      isElevated: false
    }
    if (seenValSigs.has(sig)) {
      if (tierId === currentTierId || modifier.source === 'crafted') {
        const dupIdx = rows.findIndex((r) => valueSignature(r.values) === sig)
        if (dupIdx >= 0) {
          rows[dupIdx] = nextRow
          seenTierIds.add(tierId)
        }
      }
      continue
    }
    seenTierIds.add(tierId)
    seenValSigs.add(sig)
    rows.push(nextRow)
  }

  rows.sort((a, b) => {
    const aHasVal = Array.isArray(a.values) && a.values.length > 0
    const bHasVal = Array.isArray(b.values) && b.values.length > 0
    if (aHasVal && bHasVal && a.values.length === b.values.length) {
      for (let i = 0; i < a.values.length; i += 1) {
        const aMin = Number(a.values[i]?.min ?? 0)
        const bMin = Number(b.values[i]?.min ?? 0)
        // P0-3 FIX: For negative beneficial ranges (e.g. -7..-6 mana cost vs -5 vs -4), more negative is stronger!
        const diff = (aMin < 0 && bMin < 0) ? (aMin - bMin) : (bMin - aMin)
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
  const matchedAvailByRequested = availableTiers.find((r) => r.tierId === minTierId) || null
  const matchedTier = resolvedModifier.tiers.find((entry) => entry.id === minTierId)
    ?? resolvedModifier.craftedOptions?.find((entry) => entry.id === minTierId || entry.optionId === minTierId)
    ?? (minTierId ? findTierById(dataset, minTierId)?.tier : null)
    ?? (matchedAvailByRequested
      ? {
          id: matchedAvailByRequested.tierId,
          tier: matchedAvailByRequested.tier,
          name: matchedAvailByRequested.tierName,
          text: matchedAvailByRequested.text,
          values: matchedAvailByRequested.values
        }
      : null)
    ?? (availableTiers[0]
      ? (resolvedModifier.tiers.find((entry) => entry.id === availableTiers[0].tierId)
        ?? resolvedModifier.craftedOptions?.find((entry) => entry.id === availableTiers[0].tierId || entry.optionId === availableTiers[0].tierId)
        ?? {
          id: availableTiers[0].tierId,
          tier: availableTiers[0].tier,
          name: availableTiers[0].tierName,
          text: availableTiers[0].text,
          values: availableTiers[0].values
        })
      : resolvedModifier.tiers[0])
  if (!matchedTier) return null

  const resolvedTierId = matchedTier.id || matchedTier.optionId
  const matchedAvail = availableTiers.find((r) => r.tierId === resolvedTierId)
  const providerChannels = matchedAvail?.providerChannels ?? []
  const isPureCraftedOnly = Boolean(matchedAvail?.isCrafted) && !providerChannels.some((c) => c !== '工艺')
  const resolvedSource = source
    || (isPureCraftedOnly ? 'crafted' : '')
    || resolvedModifier.influences?.[0]
    || resolvedModifier.source
    || 'natural'

  return {
    id: `target:${index + 1}:${resolvedModifier.goalId}`,
    goalId: resolvedModifier.goalId,
    modifierId: resolvedModifier.id,
    groupId: String(resolvedModifier.groupId || ''),
    minTierId: resolvedTierId,
    tierNumber: Number(matchedTier.tier) || 1,
    tierName: matchedAvail?.tierName || localizeTierLabel(matchedTier.name, `T${matchedTier.tier ?? 1}`, localizationCtx, matchedTier.tier),
    affixType: resolvedModifier.affixType,
    name: localizeModifierName(resolvedModifier.effectKey || matchedTier.text || resolvedModifier.name, localizationCtx),
    text: localizeTierText(rolledText || matchedTier.text, localizationCtx),
    source: resolvedSource,
    isFracturedOnSource: Boolean(isFracturedOnSource),
    isCraftedOnSource: Boolean(isCraftedOnSource && isPureCraftedOnly),
    canBenchCraft: Boolean(matchedAvail?.canBenchCraft),
    providerChannels,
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

    // OWNER EFFECT-FIRST PRINCIPLE:
    // Decouple ALL source tags (crafted / essence / delve / incursion / veiled / influenced / fractured).
    // Map to canonical natural non-influenced modifier whenever the base's natural pool provides the same effect,
    // preserving exact value threshold (including essence tiers higher than natural T1 while allowing free downgrade!).
    let targetModifierId = affix.modifierId
    let targetGoalId = affix.goalId
    let targetMinTierId = affix.tierId
    let targetSource = affix.source
    let targetIsCraftedOnSource = affix.source === 'crafted'

    const srcMod = findModifierById(dataset, affix.modifierId) ?? findModifierByGoalId(dataset, affix.goalId)
    if (srcMod) {
      const natMod = findMatchingNaturalModifier(dataset, base, session.itemLevel, srcMod)
      const pastedTierObj = srcMod.tiers?.find((t) => t.id === affix.tierId)
        ?? srcMod.craftedOptions?.find((o) => o.id === affix.tierId || o.optionId === affix.optionId)
      const refValues = pastedTierObj?.values?.length
        ? pastedTierObj.values
        : (affix.valueRanges?.length ? affix.valueRanges : [])

      if (natMod && (natMod.id !== srcMod.id || affix.source === 'crafted')) {
        const benchOpts = collectBenchOptionsForEffect(dataset, base, session.itemLevel, natMod)
        const legalNatTiers = (natMod.tiers ?? [])
          .filter((t) => Number(t.requiredLevel || 1) <= session.itemLevel && Number(t.weight || 0) > 0)
          .sort((a, b) => a.tier - b.tier) // T1 first (highest value!)

        const bestNatTier = legalNatTiers[0] || null
        // Check if pasted Essence/Influenced value strictly exceeds natural T1
        const exceedsNaturalT1 = affix.source !== 'crafted'
          && bestNatTier
          && refValues.length
          && !valuesMeetThreshold(bestNatTier.values, refValues)

        if (exceedsNaturalT1) {
          // Use canonical natural modifier (so all natural tiers T1..Tn appear below!) while keeping pasted higher tier selected!
          targetModifierId = natMod.id
          targetGoalId = natMod.goalId
          targetMinTierId = affix.tierId
          targetSource = affix.source
          targetIsCraftedOnSource = false
        } else {
          const matchedNatTier = legalNatTiers.find((t) =>
            (refValues.length && valuesMeetThreshold(refValues, t.values))
            || (affix.source === 'crafted' && benchOpts.some((opt) => valuesMeetThreshold(opt.values, t.values)))
          ) || legalNatTiers[legalNatTiers.length - 1]
          if (matchedNatTier) {
            targetModifierId = natMod.id
            targetGoalId = natMod.goalId
            targetMinTierId = matchedNatTier.id
            targetSource = 'natural'
            targetIsCraftedOnSource = false
          }
        }
      } else if (affix.source === 'crafted') {
        // Even if no natural pool exists (e.g. Avoid Elemental Ailments on boots, or MS+Onslaught),
        // check if another non-crafted equivalent exists so we don't lock it as pure crafted-only!
        const equiv = collectEquivalentModifiersForEffect(dataset, base, srcMod)
        const hasOtherSource = equiv.some((m) => m.source !== 'crafted' && (m.tiers?.length ?? 0) > 0)
        if (hasOtherSource) {
          targetIsCraftedOnSource = false
        }
      }
    }

    const entry = buildExplicitTargetEntry(
      dataset,
      base,
      session.itemLevel,
      {
        index: explicitTargets.length,
        modifierId: targetModifierId,
        goalId: targetGoalId,
        minTierId: targetMinTierId,
        rolledText: affix.rolledText || affix.text,
        source: targetSource,
        isFracturedOnSource: Boolean(affix.fractured),
        isCraftedOnSource: targetIsCraftedOnSource,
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
    const family = (dataset.eldritchImplicitFamilies ?? []).find((f) => f.id === imp.familyId)
    const tiers = Array.isArray(family?.tiers)
      ? family.tiers.map((t) => ({
          tier: Number(t.tier) || 1,
          tierId: String(t.id || `${source}:${imp.familyId}:t${t.tier}`),
          text: localizeTierText(t.text, localizationCtx)
        }))
      : undefined
    eldritchTargets[source] = {
      enabled: true,
      familyId: imp.familyId,
      tier: Number(imp.tier) || 1,
      tierId: imp.tierId,
      text: localizeTierText(imp.rolledText || imp.text, localizationCtx),
      ...(tiers?.length ? { tiers } : {})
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
    displayBaseName: normalizeSimplifiedCnText(
      localizationCtx?.translateBaseName?.(base.name) || translateBaseNameToCn(base) || base.displayName || base.name
    ),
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
    displayBaseName: normalizeSimplifiedCnText(
      localizationCtx?.translateBaseName?.(base.name) || translateBaseNameToCn(base) || base.displayName || base.name
    ),
    itemClass: base.itemClass,
    itemLevel: resolvedItemLevel,
    rarity: 'rare',
    variant: normalizedVariant,
    explicitTargets,
    eldritchTargets: { exarch: null, eater: null },
    unmappedLines: []
  }
}
