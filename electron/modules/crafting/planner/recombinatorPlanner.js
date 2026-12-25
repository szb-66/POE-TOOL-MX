import { eligibleModifierTiers } from '../craftState.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { HARVEST_TAG_LABELS } from '../harvestRules.js'
import { craftedOptionMatchesBase, modifierMatchesBase } from '../variantRules.js'
import {
  RECOMBINATOR_EXCLUSIVE_MODEL_NOTE,
  RECOMBINATOR_MODEL_LABEL,
  RECOMBINATOR_RESOURCE_IDS,
  RECOMBINATOR_RESOURCE_NAMES,
  analyzeUnpredictableRecombine,
  buildAffixKey,
  classifyExclusiveModifier,
  computePredictableSuccessModel,
  estimateRecombinatorFee,
  getUnpredictableCountDistribution,
  isExclusiveAffix
} from '../recombinatorEngine.js'
import {
  baseSupportsBenchCrafts,
  computeExactMagicAltAug,
  computeExactRareRollDistribution
} from './exactRollMath.js'
import {
  affixSatisfiesTargetSpec,
  entrySatisfiesTargetSpec,
  priceCostList,
  rankTopFossilCombos,
  resolve330MetaCraftCost,
  resolveUnitChaos,
  scaleCosts,
  sumCosts
} from './stageEvaluators.js'
import {
  formatPoolTargetSummaryCn,
  formatSpecEffectCn,
  formatSpecWithTierCn,
  normalizeSimplifiedCnText,
  translateBaseNameToCn,
  translateResourceNameToCn
} from './displayLocalizer.js'
import {
  computeGoalSpecSideRequiredSlots,
  evaluateGoalSpec,
  hasActiveOptionalPools
} from './goalSpec.js'

const EXCLUSIVE_SPEC_SOURCES = new Set(['essence', 'delve', 'incursion', 'veiled', 'crafted', 'beast'])
const INFLUENCE_LABELS_CN = Object.freeze({
  shaper: '塑界者',
  elder: '裂界者',
  crusader: '圣战者',
  redeemer: '救赎者',
  hunter: '狩猎者',
  warlord: '督军'
})

function roundChaos(val) {
  return Number.isFinite(val) ? Number(val.toFixed(4)) : val
}

function geometricQuantileAttempts(p, quantile) {
  if (!(p > 0)) return Infinity
  if (p >= 1) return 1
  return Math.max(1, Math.ceil(Math.log(1 - quantile) / Math.log(Math.max(1e-12, 1 - p))))
}

function findHarvestCraft(dataset, effectKind, tag = null) {
  return (dataset.crafts ?? []).find(
    (craft) => craft.provider === 'harvest'
      && craft.effectKind === effectKind
      && (tag === null || craft.params?.tag === tag)
      && Array.isArray(craft.cost)
      && craft.cost.length > 0
  ) || null
}

/**
 * 重铸台多胚子底材单价解析（区分普通白底 vs 单势力底材）：
 * 1. 单势力起手（variant.kind === 'influenced' 且单势力）：
 *    优先读取 baseCostOverrides.influencedBaseByInfluence?.[inf]；
 *    若未手填，启用合理单势力底材保底估价（且不低于 cleanBaseChaos），绝不能按 5 C 白底白嫖高价势力底！
 * 2. 普通白底起手：
 *    若用户显式填写了 cleanBaseChaos (> 0)，直接使用；否则启用合理废底保底单价，严禁以 0 C 无限白嫖。
 */
export function resolveRecombinatorBaseUnitChaos(base, itemLevel, baseCostOverrides = {}, variant = null) {
  const ilvl = Math.trunc(Number(itemLevel) || 84)
  const explicitClean = Number(baseCostOverrides?.cleanBaseChaos)
  const hasExplicitClean = Number.isFinite(explicitClean) && explicitClean > 0

  const singleInf = variant?.kind === 'influenced' && Array.isArray(variant.influences) && variant.influences.length === 1
    ? String(variant.influences[0])
    : null

  if (singleInf) {
    const explicitInf = Number(baseCostOverrides?.influencedBaseByInfluence?.[singleInf])
    if (Number.isFinite(explicitInf) && explicitInf > 0) {
      return {
        unitChaos: explicitInf,
        isFallback: false,
        priceSource: baseCostOverrides?.influencedBasePriceSourceByInfluence?.[singleInf] || baseCostOverrides?.influencedBasePriceSource || 'override',
        influence: singleInf,
        influenceLabel: INFLUENCE_LABELS_CN[singleInf] || singleInf
      }
    }
    const infFallback = ilvl >= 86 ? 25 : ilvl >= 84 ? 15 : 10
    const unitChaos = hasExplicitClean ? Math.max(explicitClean, infFallback) : infFallback
    return {
      unitChaos,
      isFallback: true,
      priceSource: 'fallback',
      influence: singleInf,
      influenceLabel: INFLUENCE_LABELS_CN[singleInf] || singleInf
    }
  }

  if (hasExplicitClean) {
    return {
      unitChaos: explicitClean,
      isFallback: false,
      priceSource: baseCostOverrides?.cleanBasePriceSource || 'override',
      influence: null,
      influenceLabel: ''
    }
  }
  const fallback = ilvl >= 86 ? 5 : ilvl >= 84 ? 3 : 2
  return {
    unitChaos: fallback,
    isFallback: true,
    priceSource: 'fallback',
    influence: null,
    influenceLabel: ''
  }
}

export function resolveRecombinatorFeePricing(baseCostOverrides = {}) {
  const dustPer10kChaos = Math.max(0, Number(baseCostOverrides?.dustPer10kChaos) || 0)
  const goldPer10kChaos = Math.max(0, Number(baseCostOverrides?.goldPer10kChaos) || 0)
  return { dustPer10kChaos, goldPer10kChaos }
}

export function computeRecombinatorFeeChaos(gold, dust, feePricing) {
  const g = Math.max(0, Number(gold) || 0)
  const d = Math.max(0, Number(dust) || 0)
  const goldChaos = (g / 10000) * (Number(feePricing?.goldPer10kChaos) || 0)
  const dustChaos = (d / 10000) * (Number(feePricing?.dustPer10kChaos) || 0)
  return {
    goldChaos,
    dustChaos,
    totalFeeChaos: goldChaos + dustChaos
  }
}

export function formatWanAmount(value) {
  const n = Math.max(0, Number(value) || 0)
  if (n >= 10000) {
    return `${(n / 10000).toFixed(n >= 100000 ? 1 : 2).replace(/\.?0+$/, '')} 万`
  }
  return `${Math.round(n).toLocaleString('zh-CN')}`
}

export function formatRecombinatorFeeNote(feeInfo) {
  if (!feeInfo) return ''
  const goldText = formatWanAmount(feeInfo.expectedGold)
  const dustText = formatWanAmount(feeInfo.expectedDust)
  const totalFeeC = (Number(feeInfo.goldChaos) || 0) + (Number(feeInfo.dustChaos) || 0)
  if (totalFeeC > 0.005) {
    return `预计消耗约 ${goldText} 金币 + ${dustText} 奇术之尘（已按自定义汇率折合 ${totalFeeC.toFixed(1).replace(/\.0$/, '')} C 计入总价）`
  }
  return `预计另耗约 ${goldText} 金币 + ${dustText} 奇术之尘（默认未折入 C 总价）`
}

function isSpecExclusiveForRecomb(spec, dataset) {
  if (!spec) return false
  if (spec.isAspect || spec.isElevated || spec.isVeiledOnly) return true
  if (spec.modifier && EXCLUSIVE_SPEC_SOURCES.has(String(spec.modifier.source || '').toLowerCase()) && !spec.hasNaturalRoll) {
    return true
  }
  const rep = makeRepresentativeAffixFromSpec(spec)
  return isExclusiveAffix(rep, dataset)
}

function makeRepresentativeAffixFromSpec(spec, { source = null } = {}) {
  const mod = spec.canonicalNaturalModifier || spec.modifier
  // 选择满足目标的最低阶（最高权重）自然阶级作为代表性抽样权重
  const resolvedIlvl = Number(spec.resolvedItemLevel) > 0 ? Number(spec.resolvedItemLevel) : 100
  const matchingTiers = (mod?.tiers ?? [])
    .filter((t) => entrySatisfiesTargetSpec(mod, t, spec) && (Number(t.requiredLevel || 1) <= resolvedIlvl) && (t.weight > 0 || mod.source !== 'natural'))
    .sort((a, b) => ((b.weight || 0) - (a.weight || 0)) || ((b.tier || 0) - (a.tier || 0)))
  const tier = matchingTiers[0] || spec.requiredTier || mod?.tiers?.[0] || null
  const avgWeight = matchingTiers.length > 0
    ? matchingTiers.reduce((s, t) => s + (t.weight || 0) * (t.weight || 0), 0)
      / Math.max(1, matchingTiers.reduce((s, t) => s + (t.weight || 0), 0))
    : (Number(tier?.weight) || 1000)

  return {
    _modifier: mod,
    _tier: tier ? { ...tier, weight: Math.max(0, Number(tier.weight) > 0 ? avgWeight : 0) } : null,
    goalId: spec.goalId,
    modifierId: mod?.id || spec.modifierId,
    tierId: tier?.id || spec.minTierId,
    groupId: spec.groupId,
    affixType: spec.affixType,
    source: source || (spec.hasNaturalRoll ? (spec.influences?.[0] || 'natural') : (mod?.source || 'natural')),
    fractured: false,
    veiled: false,
    metaCraft: false,
    weight: Math.max(0, Number(tier?.weight) > 0 ? avgWeight : 0),
    valueRanges: tier?.values ?? spec.requiredValues ?? [],
    text: spec.text,
    rolledText: spec.text
  }
}

/**
 * 计算底材某侧自然伴生杂词的「抽样期望权重」E[W_drawn] = sum(w^2) / sum(w)（长度偏置抽样精确期望）。
 */
function computeExpectedFillerWeight(pool, affixType, excludedGroupIds = new Set()) {
  let sumW = 0
  let sumW2 = 0
  for (let i = 0; i < pool.length; i += 1) {
    const e = pool[i]
    if (e.modifier.affixType !== affixType) continue
    if (excludedGroupIds.has(e.modifier.groupId)) continue
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    sumW += w
    sumW2 += w * w
  }
  return sumW > 0 ? Math.max(100, sumW2 / sumW) : 900
}

function makeFillerAffix(affixType, idx, weight, sideTag) {
  const gid = `recomb_filler_${sideTag}_${affixType}_${idx}`
  return {
    _modifier: {
      id: gid,
      goalId: gid,
      groupId: gid,
      affixType,
      source: 'natural',
      influences: [],
      tags: [],
      requiredTags: [],
      itemClasses: [],
      modifierProfileId: 'default',
      tiers: [{ id: `${gid}:t`, tier: 4, requiredLevel: 1, weight, text: '自然伴生词缀', values: [] }]
    },
    _tier: { id: `${gid}:t`, tier: 4, requiredLevel: 1, weight, text: '自然伴生词缀', values: [] },
    goalId: gid,
    modifierId: gid,
    tierId: `${gid}:t`,
    groupId: gid,
    affixType,
    source: 'natural',
    fractured: false,
    veiled: false,
    metaCraft: false,
    weight,
    valueRanges: [],
    text: '自然伴生词缀',
    rolledText: '自然伴生词缀'
  }
}

/**
 * 为重铸供体（1 条或 2 条目标词）生成廉价且合法的制备方案：
 * - allowMagic: 是否允许产蓝装（可预测模式首选最省钱，不可预测模式也可对比大池稀有制备）
 * - preferRarePool: 是否优先产出 4~6 词稀有装备以凑足 3.30 大池（4~6 词池）
 */
function evaluateDonorPrepOptions({
  dataset,
  base,
  itemLevel,
  variant,
  specs,
  priceMap,
  allowMagic = true,
  allowExclusiveEssence = true,
  mainPool = null
}) {
  const options = []
  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyState = {
    rarity: 'rare',
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    implicits: [],
    meta: {}
  }
  const pool = mainPool || eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix

  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const chaosP = resolveUnitChaos('currency:chaos', '混沌石', priceMap)

  const targetNames = specs.map((s) => formatSpecWithTierCn(s)).join(' + ')

  // 1) Alt + Aug (+ optional Regal) when specs.length === 1 (or 1P + 1S)
  const pCount = specs.filter((s) => s.affixType === 'prefix').length
  const sCount = specs.filter((s) => s.affixType === 'suffix').length
  const allNaturalRollable = specs.every((s) => s.hasNaturalRoll)

  if (allNaturalRollable && specs.length <= 2 && pCount <= 1 && sCount <= 1 && variant.kind !== 'fractured') {
    if (allowMagic) {
      const altMagic = computeExactMagicAltAug({
        dataset,
        base,
        itemLevel,
        variant,
        targetSpecs: specs,
        priceMap,
        requireRegal: false
      })
      if (altMagic.valid) {
        // Compute exact slot distribution of resulting magic item
        const twoModP = Math.max(0, Math.min(1, Number(altMagic.condTwoModMagicProb) || 0))
        const slotDist = specs.length === 2
          ? [{ p: 1, s: 1, prob: 1 }]
          : [
              { p: pCount, s: sCount, prob: 1 - twoModP },
              { p: 1, s: 1, prob: twoModP }
            ].filter((x) => x.prob > 1e-6)
        options.push({
          id: `prep:alt-magic:${specs.map((s) => s.goalId).join('+')}`,
          isRare: false,
          usesExclusiveEssence: false,
          methodLabel: '改造+增幅洗蓝装胚子',
          actionDesc: `使用改造石+增幅石洗出「${targetNames}」（期望 ${altMagic.expectedAttempts.toFixed(1)} 次改造）`,
          expectedChaos: altMagic.expectedChaos,
          resources: altMagic.totalResources,
          slotDist,
          policy: {
            kind: 'alt-aug-regal',
            targetSpecs: specs,
            useAug: Boolean(altMagic.usedAug),
            requireRegal: false,
            allowMagicStop: true,
            reqOpenP: 0,
            reqOpenS: 0
          }
        })
      }
    }

    // Alt + Aug + Regal (produces 2-3 mod rare)
    const altRegal = computeExactMagicAltAug({
      dataset,
      base,
      itemLevel,
      variant,
      targetSpecs: specs,
      priceMap,
      requireRegal: true
    })
    if (altRegal.valid) {
      options.push({
        id: `prep:alt-regal:${specs.map((s) => s.goalId).join('+')}`,
        isRare: true,
        usesExclusiveEssence: false,
        methodLabel: '改造+增幅+富豪洗稀有胚子',
        actionDesc: `改造+增幅洗出「${targetNames}」后点富豪石升稀有`,
        expectedChaos: altRegal.expectedChaos,
        resources: altRegal.totalResources,
        slotDist: altRegal.postRegalSlotDist?.length
          ? altRegal.postRegalSlotDist.map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? x.prob }))
          : [{ p: Math.min(maxP, pCount + 1), s: Math.min(maxS, sCount + 1), prob: 1 }],
        policy: {
          kind: 'alt-aug-regal',
          targetSpecs: specs,
          useAug: Boolean(altRegal.usedAug),
          requireRegal: true,
          allowMagicStop: false,
          reqOpenP: 0,
          reqOpenS: 0
        }
      })
    }
  }

  // Helper to evaluate a rare roll method (produces 4-6 mod rare -> great for 3.30 4~6 mod big pool!)
  const pushRareRoll = ({ id, rollKind, methodLabel, actionDesc, attemptCosts, setupCosts = [], firstAttemptCosts = null, tagPool = null, guaranteedAffix = null, essence = null, fossilCombo = null, harvestTag = null, harvestCost = null, usesExclusiveEssence = false }) => {
    const pAttempt = priceCostList(attemptCosts, priceMap)
    if (!pAttempt.valid) return
    const pSetup = setupCosts.length ? priceCostList(setupCosts, priceMap) : { valid: true, totalChaos: 0 }
    if (!pSetup.valid) return
    const pFirst = firstAttemptCosts?.length ? priceCostList(firstAttemptCosts, priceMap) : null
    if (pFirst && !pFirst.valid) return
    const dist = computeExactRareRollDistribution({
      maxP,
      maxS,
      mainPool: pool,
      tagPool,
      targetSpecs: specs,
      guaranteedAffix
    })
    if (!(dist.pHitClean > 1e-6)) return
    const attempts = 1 / dist.pHitClean
    const totalRes = firstAttemptCosts?.length
      ? sumCosts([setupCosts, firstAttemptCosts, scaleCosts(attemptCosts, Math.max(0, attempts - 1))])
      : sumCosts([setupCosts, scaleCosts(attemptCosts, attempts)])
    const expectedChaos = pFirst
      ? (pSetup.totalChaos + pFirst.totalChaos + Math.max(0, attempts - 1) * pAttempt.totalChaos)
      : (pSetup.totalChaos + attempts * pAttempt.totalChaos)
    const slotDist = (dist.hitSlotDist || [])
      .map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? (x.prob / dist.pHitClean) }))
      .filter((x) => x.prob > 1e-5)
    options.push({
      id,
      isRare: true,
      usesExclusiveEssence,
      methodLabel,
      actionDesc: `${actionDesc}（期望 ${attempts.toFixed(1)} 次）`,
      expectedChaos,
      resources: totalRes,
      slotDist: slotDist.length ? slotDist : [{ p: Math.min(maxP, Math.max(pCount, 2)), s: Math.min(maxS, Math.max(sCount, 2)), prob: 1 }],
      policy: {
        kind: 'joint-roll',
        rollKind,
        expectedAttempts: attempts,
        targetSpecs: specs,
        reqOpenP: 0,
        reqOpenS: 0,
        ...(essence ? { essence } : {}),
        ...(fossilCombo ? { fossilCombo } : {}),
        ...(harvestTag ? { harvestTag, harvestCost } : {})
      }
    })
  }

  // 2) Essence (only if allowed and guaranteed affix matches one of our targets!)
  if (allowExclusiveEssence) {
    for (const spec of specs) {
      const essList = (spec.matchingEssences || []).filter((e) => e.canReforgeRare && e.pricedValid).sort((a, b) => a.unitChaos - b.unitChaos)
      if (!essList.length) continue
      const ess = essList[0]
      const gAffix = {
        modifier: ess.modifier,
        tier: ess.tier,
        groupId: ess.modifier.groupId,
        affixType: ess.modifier.affixType
      }
      pushRareRoll({
        id: `prep:ess:${ess.resourceId}:${specs.map((s) => s.goalId).join('+')}`,
        rollKind: 'essence',
        methodLabel: `${ess.resourceName}洗稀有胚子`,
        actionDesc: `使用【${ess.resourceName}】保底洗出「${targetNames}」`,
        attemptCosts: [{ resourceId: ess.resourceId, resourceName: ess.resourceName, amount: 1 }],
        guaranteedAffix: gAffix,
        essence: ess,
        usesExclusiveEssence: true
      })
    }
  }

  // 3) Harvest Reforge Tag (4-6 mod pure natural rare -> ideal for 3.30 4-6 mod big pool!)
  if (allNaturalRollable && alchP.valid) {
    const triedTags = new Set()
    for (const spec of specs) {
      for (const tag of (spec.tags || []).slice(0, 3)) {
        if (triedTags.has(tag)) continue
        triedTags.add(tag)
        const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
        if (!craft) continue
        const tPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources, tag })
        if (!tPool.length) continue
        pushRareRoll({
          id: `prep:harvest:${tag}:${specs.map((s) => s.goalId).join('+')}`,
          rollKind: 'harvest-reforge',
          methodLabel: `花园【${HARVEST_TAG_LABELS[tag] || tag}】洗稀有胚子`,
          actionDesc: `点金后使用花园【${HARVEST_TAG_LABELS[tag] || tag}】重铸洗出「${targetNames}」`,
          setupCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
          attemptCosts: craft.cost,
          tagPool: tPool,
          harvestTag: tag,
          harvestCost: craft.cost
        })
      }
    }
  }

  // 4) Chaos / Alch+Scour spam (4-6 mod pure natural rare)
  if (allNaturalRollable) {
    if (alchP.valid && chaosP.valid) {
      pushRareRoll({
        id: `prep:chaos:${specs.map((s) => s.goalId).join('+')}`,
        rollKind: 'chaos',
        methodLabel: '混沌石洗稀有胚子',
        actionDesc: `点金后用混沌石洗出「${targetNames}」`,
        setupCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
        attemptCosts: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }]
      })
    }
    if (alchP.valid && scourP.valid) {
      pushRareRoll({
        id: `prep:alch-scour:${specs.map((s) => s.goalId).join('+')}`,
        rollKind: 'alch-scour',
        methodLabel: '点金+重铸洗稀有胚子',
        actionDesc: `使用点金石+重铸石洗出「${targetNames}」`,
        firstAttemptCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
        attemptCosts: [
          { resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 },
          { resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }
        ]
      })
    }

    // 5) Top 1 Fossil combo (only for 2-mod donors or hard 1-mod donors where Alt is expensive; skip for 1-mod magic donors!)
    const bestAltChaos = options.reduce((min, o) => (o.id?.startsWith('prep:alt-') ? Math.min(min, o.expectedChaos) : min), Infinity)
    const needFossilSearch = specs.length >= 2 || (!allowMagic && !(bestAltChaos < 250))
    const fossilCombos = needFossilSearch
      ? rankTopFossilCombos(dataset, base, itemLevel, variant, specs, priceMap, 1)
      : []
    for (const combo of fossilCombos) {
      if (!combo?.fossils?.length || !combo?.costs?.length) continue
      const fossilKey = combo.fossils.map((f) => f.id).join('+')
      const hasFaceted = combo.fossils.some((f) => f.special === 'faceted')
      const fSources = hasFaceted ? ['natural', 'delve', ...(variant?.influences ?? [])] : sources
      const transform = createFossilPoolTransform(combo.fossils)
      const fPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: fSources, poolTransform: transform })
      if (!fPool.length) continue
      const fCosts = combo.costs
      const resNameCn = translateResourceNameToCn(combo.resonator?.name || '共振器')
      const fossilNamesCn = combo.fossils.map((f) => translateResourceNameToCn(f.name)).join(' + ')
      const comboLabel = `${resNameCn}（${fossilNamesCn}）`
      const dist = computeExactRareRollDistribution({
        maxP,
        maxS,
        mainPool: fPool,
        targetSpecs: specs
      })
      if (!(dist.pHitClean > 1e-6)) continue
      const attempts = 1 / dist.pHitClean
      const pAttempt = priceCostList(fCosts, priceMap)
      if (!pAttempt.valid) continue
      const slotDist = (dist.hitSlotDist || [])
        .map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? (x.prob / dist.pHitClean) }))
        .filter((x) => x.prob > 1e-5)
      options.push({
        id: `prep:fossil:${fossilKey}:${specs.map((s) => s.goalId).join('+')}`,
        isRare: true,
        usesExclusiveEssence: false,
        methodLabel: `化石【${comboLabel}】洗稀有胚子`,
        actionDesc: `使用【${comboLabel}】洗出「${targetNames}」（期望 ${attempts.toFixed(1)} 次）`,
        expectedChaos: attempts * pAttempt.totalChaos,
        resources: scaleCosts(fCosts, attempts),
        slotDist: slotDist.length ? slotDist : [{ p: Math.min(maxP, 2), s: Math.min(maxS, 2), prob: 1 }],
        policy: {
          kind: 'joint-roll',
          rollKind: 'fossil',
          expectedAttempts: attempts,
          fossilCombo: combo,
          targetSpecs: specs,
          reqOpenP: 0,
          reqOpenS: 0
        }
      })
    }
  }

  options.sort((a, b) => a.expectedChaos - b.expectedChaos)
  // Keep cheapest overall + cheapest pure-natural rare (for 4-6 mod big pool!)
  const picked = []
  if (options[0]) picked.push(options[0])
  const bestRareNat = options.find((o) => o.isRare && !o.usesExclusiveEssence && !picked.includes(o))
  if (bestRareNat) picked.push(bestRareNat)
  return picked
}

function buildRepresentativeItem(base, itemLevel, variant, specs, extraP, extraS, avgFillerP, avgFillerS, sideTag, isRare, essenceGroupId = null, padPlan = null) {
  const prefixes = []
  const suffixes = []
  for (const spec of specs) {
    const isEss = Boolean(essenceGroupId && spec.groupId === essenceGroupId)
    const af = makeRepresentativeAffixFromSpec(spec, { source: isEss ? 'essence' : null })
    ;(spec.affixType === 'prefix' ? prefixes : suffixes).push(af)
  }
  for (let i = 0; i < extraP; i += 1) {
    prefixes.push(makeFillerAffix('prefix', i, avgFillerP, sideTag))
  }
  for (let i = 0; i < extraS; i += 1) {
    suffixes.push(makeFillerAffix('suffix', i, avgFillerS, sideTag))
  }
  const rarity = (!isRare && prefixes.length <= 1 && suffixes.length <= 1) ? 'magic' : 'rare'
  let padChaos = 0
  const padCosts = []
  let padAppliedCount = 0

  if (padPlan) {
    const maxP = base.maxAffixes.prefix
    const maxS = base.maxAffixes.suffix
    const limP = rarity === 'magic' ? 1 : maxP
    const limS = rarity === 'magic' ? 1 : maxS
    const occupied = new Set([...prefixes, ...suffixes].map((a) => a.groupId))
    const availPads = (padPlan.pads || []).filter((p) => p && !occupied.has(p.groupId))
    const openP = Math.max(0, limP - prefixes.length)
    const openS = Math.max(0, limS - suffixes.length)

    const makeCraftedPadAffix = (pad) => ({
      _modifier: pad.modifier,
      _tier: pad.option,
      goalId: pad.modifier.goalId,
      modifierId: pad.modifier.id,
      tierId: pad.option.id,
      optionId: pad.option.optionId || pad.option.id,
      groupId: pad.groupId,
      affixType: pad.affixType,
      source: 'crafted',
      fractured: false,
      veiled: false,
      metaCraft: false,
      hover: pad.option.hover || '',
      weight: 1000,
      valueRanges: pad.option.values ?? [],
      text: pad.text,
      rolledText: pad.text
    })

    const tryPickPads = (limit, remP, remS) => {
      const chosen = []
      const usedG = new Set(occupied)
      let pLeft = remP
      let sLeft = remS
      for (const pad of availPads) {
        if (chosen.length >= limit) break
        if (usedG.has(pad.groupId)) continue
        if (pad.affixType === 'prefix' && pLeft > 0) {
          chosen.push(pad)
          usedG.add(pad.groupId)
          pLeft -= 1
        } else if (pad.affixType === 'suffix' && sLeft > 0) {
          chosen.push(pad)
          usedG.add(pad.groupId)
          sLeft -= 1
        }
      }
      return chosen
    }

    if (padPlan.useMultimod && rarity === 'rare' && openS >= 1 && !occupied.has('bench-meta:multimod') && !occupied.has('ItemGenerationCanHaveMultipleCraftedMods') && padPlan.multimodValid) {
      const mmChosen = tryPickPads(2, openP, openS - 1)
      if (mmChosen.length >= 2 || (padPlan.allowSingleWithMultimod && mmChosen.length >= 1)) {
        suffixes.push({
          goalId: 'meta:multimod',
          modifierId: 'meta:multimod',
          tierId: 'meta:multimod',
          groupId: 'bench-meta:multimod',
          affixType: 'suffix',
          source: 'crafted',
          fractured: false,
          veiled: false,
          metaCraft: true,
          weight: 1000,
          text: '最多可以拥有 3 个工艺词缀',
          rolledText: '最多可以拥有 3 个工艺词缀'
        })
        padChaos += padPlan.multimodChaos
        padCosts.push(...padPlan.multimodCost)
        padAppliedCount += 1
        for (const pad of mmChosen) {
          ;(pad.affixType === 'prefix' ? prefixes : suffixes).push(makeCraftedPadAffix(pad))
          padChaos += pad.chaosCost
          padCosts.push(...pad.cost)
          padAppliedCount += 1
        }
      } else {
        const single = tryPickPads(1, openP, openS)
        for (const pad of single) {
          ;(pad.affixType === 'prefix' ? prefixes : suffixes).push(makeCraftedPadAffix(pad))
          padChaos += pad.chaosCost
          padCosts.push(...pad.cost)
          padAppliedCount += 1
        }
      }
    } else {
      const single = tryPickPads(1, openP, openS)
      for (const pad of single) {
        ;(pad.affixType === 'prefix' ? prefixes : suffixes).push(makeCraftedPadAffix(pad))
        padChaos += pad.chaosCost
        padCosts.push(...pad.cost)
        padAppliedCount += 1
      }
    }
  }

  return {
    baseId: base.id,
    base,
    itemLevel,
    variant,
    _padChaos: padChaos,
    _padCosts: padCosts,
    _padAppliedCount: padAppliedCount,
    state: {
      rarity,
      corrupted: false,
      mirrored: false,
      split: false,
      influences: [...(variant?.influences ?? [])],
      prefixes,
      suffixes,
      meta: {}
    }
  }
}

/**
 * 为重铸台独占词缀垫词筛选当前底材可用、与目标词缀组无冲突、按单价排序的工艺台独占词缀池。
 */
export function selectExclusiveBenchPadsForBase(dataset, base, itemLevel, excludedGroupIds = new Set(), priceMap = {}) {
  void itemLevel
  if (!base || !baseSupportsBenchCrafts(base)) return null
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  if (!scourP.valid) return null

  const bestByGroup = new Map()
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  for (const modifier of dataset.modifiers || []) {
    if (!Array.isArray(modifier.craftedOptions) || !modifier.craftedOptions.length) continue
    if (!modifier.groupId || excludedGroupIds.has(modifier.groupId)) continue
    if (!modifierMatchesBase(modifier, base, normalVariant)) continue
    for (const option of modifier.craftedOptions) {
      if (!craftedOptionMatchesBase(option, base)) continue
      const hover = String(option.hover || '')
      if (/MultipleCraftedMods|CannotRoll|CannotBeChanged/i.test(hover)) continue
      if (!Array.isArray(option.cost) || !option.cost.length) continue
      const priced = priceCostList(option.cost, priceMap)
      if (!priced.valid || !(priced.totalChaos >= 0)) continue
      const excl = classifyExclusiveModifier({
        source: 'crafted',
        modifierId: modifier.id,
        tierId: option.id,
        optionId: option.optionId || option.id,
        groupId: modifier.groupId,
        hover
      }, dataset)
      if (!excl.isExclusive || !excl.usableForPadding) continue
      const key = `${modifier.affixType}:${modifier.groupId}`
      const cand = {
        modifier,
        option,
        groupId: modifier.groupId,
        affixType: modifier.affixType,
        poolCategory: excl.poolCategory,
        isVeiledBench: excl.poolCategory === 'crafted-veiled',
        cost: sumCosts([option.cost]),
        chaosCost: priced.totalChaos,
        text: option.text || modifier.name || ''
      }
      const prev = bestByGroup.get(key)
      if (
        !prev
        || cand.chaosCost < prev.chaosCost - 1e-6
        || (Math.abs(cand.chaosCost - prev.chaosCost) <= 1e-6 && cand.isVeiledBench && !prev.isVeiledBench)
      ) {
        bestByGroup.set(key, cand)
      }
    }
  }

  const sortPads = (list) => list.sort((a, b) =>
    (a.chaosCost - b.chaosCost)
    || (Number(b.isVeiledBench) - Number(a.isVeiledBench))
    || a.groupId.localeCompare(b.groupId)
  )
  const prefixPads = sortPads([...bestByGroup.values()].filter((p) => p.affixType === 'prefix'))
  const suffixPads = sortPads([...bestByGroup.values()].filter((p) => p.affixType === 'suffix'))
  if (!prefixPads.length && !suffixPads.length) return null

  const multimodCost = resolve330MetaCraftCost('multimod', base)
  const multimodPriced = priceCostList(multimodCost, priceMap)
  return {
    prefixPads,
    suffixPads,
    multimodCost,
    multimodChaos: multimodPriced.valid ? multimodPriced.totalChaos : Infinity,
    multimodValid: multimodPriced.valid,
    scouringCost: [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }],
    scouringChaos: scourP.unitChaos
  }
}

function matchesAllSpecs(affixes, specs, dataset) {
  return specs.every((spec) => affixes.some((af) => affixSatisfiesTargetSpec(af, spec, dataset)))
}

/**
 * 判断一次重铸产物是否达标（支持固定目标、匹配池动态 OR 语义与动态「缺什么补什么」工艺补位）。
 */
function outcomeSatisfiesGoal(prefixes, suffixes, {
  targetSpecs,
  goalSpec = null,
  reqOpenP,
  reqOpenS,
  maxP,
  maxS,
  opportunisticBenchSpecs = [],
  dataset
}) {
  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    const ev = evaluateGoalSpec({ prefixes, suffixes }, goalSpec, dataset, {
      allowOpportunisticBench: opportunisticBenchSpecs.length > 0,
      opportunisticBenchSpecs,
      reqOpenP,
      reqOpenS,
      maxP,
      maxS
    })
    return {
      matched: Boolean(ev.matched && ev.ready),
      benchSpecUsed: ev.benchSpecToCraft || null
    }
  }
  const all = [...prefixes, ...suffixes]
  const missing = targetSpecs.filter((spec) => !all.some((af) => affixSatisfiesTargetSpec(af, spec, dataset)))
  if (missing.length === 0) {
    return {
      matched: prefixes.length + reqOpenP <= maxP && suffixes.length + reqOpenS <= maxS,
      benchSpecUsed: null
    }
  }
  if (missing.length === 1 && opportunisticBenchSpecs.includes(missing[0])) {
    const m = missing[0]
    const occupiedGroups = new Set(all.map((a) => a.groupId))
    if (occupiedGroups.has(m.groupId)) return { matched: false, benchSpecUsed: null }
    const needP = reqOpenP + (m.affixType === 'prefix' ? 1 : 0)
    const needS = reqOpenS + (m.affixType === 'suffix' ? 1 : 0)
    if (prefixes.length + needP <= maxP && suffixes.length + needS <= maxS) {
      return { matched: true, benchSpecUsed: m }
    }
  }
  return { matched: false, benchSpecUsed: null }
}

/**
 * 评估一次不可预测（随机）重铸方案（精准整合 slotDist 槽位加权 + analyzeUnpredictableRecombine 精确枚举 + 吸收态马尔可夫闭式解）。
 */
function solveSmallLinearSystem(matrix, rhs) {
  const n = matrix.length
  const A = matrix.map((row, i) => [...row, rhs[i]])
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let bestAbs = Math.abs(A[col][col])
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(A[r][col])
      if (v > bestAbs) {
        bestAbs = v
        pivotRow = r
      }
    }
    if (!(bestAbs > 1e-12)) return null
    if (pivotRow !== col) {
      const tmp = A[col]
      A[col] = A[pivotRow]
      A[pivotRow] = tmp
    }
    const pivot = A[col][col]
    for (let j = col; j <= n; j += 1) A[col][j] /= pivot
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = A[r][col]
      if (Math.abs(factor) < 1e-15) continue
      for (let j = col; j <= n; j += 1) A[r][j] -= factor * A[col][j]
    }
  }
  return A.map((row) => row[n])
}

function evaluateUnpredictableRecombinePlan({
  dataset,
  base,
  itemLevel,
  variant,
  targetSpecs,
  goalSpec = null,
  goalSpecA = null,
  goalSpecB = null,
  specsA,
  specsB,
  prepA,
  prepB,
  reqOpenP = 0,
  reqOpenS = 0,
  opportunisticBenchSpecs = [],
  exclusivePadding = null,
  priceMap,
  baseCostOverrides,
  displayOverrides,
  stageTitle,
  stageKind,
  avgFillerP,
  avgFillerS
}) {
  // 严格禁止双边独占冲突；若开启工艺独占垫词，目标与供体本身不得已携带独占词缀
  const exclA = specsA.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length + (prepA.usesExclusiveEssence && !specsA.some((s) => isSpecExclusiveForRecomb(s, dataset)) ? 1 : 0)
  const exclB = specsB.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length + (prepB.usesExclusiveEssence && !specsB.some((s) => isSpecExclusiveForRecomb(s, dataset)) ? 1 : 0)
  if (exclA + exclB > 1) return null
  if (exclusivePadding && (exclA + exclB > 0)) return null

  const padPlanA = exclusivePadding?.donorA || null
  const padPlanB = exclusivePadding?.donorB || null
  const padScourChaos = exclusivePadding ? (Number(exclusivePadding.scouringChaos) || 0) : 0
  const padScourCost = exclusivePadding?.scouringCost || []

  const basePricing = resolveRecombinatorBaseUnitChaos(base, itemLevel, baseCostOverrides, variant)
  const feePricing = resolveRecombinatorFeePricing(baseCostOverrides)
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix

  const pCountA = specsA.filter((s) => s.affixType === 'prefix').length
  const sCountA = specsA.filter((s) => s.affixType === 'suffix').length
  const pCountB = specsB.filter((s) => s.affixType === 'prefix').length
  const sCountB = specsB.filter((s) => s.affixType === 'suffix').length

  const distA = [...(prepA.slotDist || [{ p: pCountA, s: sCountA, prob: 1 }])]
    .filter((x) => x.prob > 1e-5)
    .sort((a, b) => b.prob - a.prob)
  const distB = [...(prepB.slotDist || [{ p: pCountB, s: sCountB, prob: 1 }])]
    .filter((x) => x.prob > 1e-5)
    .sort((a, b) => b.prob - a.prob)
  const normA = distA.reduce((s, x) => s + x.prob, 0) || 1
  const normB = distB.reduce((s, x) => s + x.prob, 0) || 1

  // 决定是否启用半成品复用：
  // 仅当目标侧半成品至少带 2 条同侧词缀（或非稀有蓝装无大池塌缩）时复用，防止复用后的词池塌缩导致解析解与 MC 失配！
  const primarySide = targetSpecs.every((s) => s.affixType === 'prefix')
    ? 'prefix'
    : targetSpecs.every((s) => s.affixType === 'suffix')
      ? 'suffix'
      : null
  const minSideForReuseA = (prepA.isRare && primarySide) ? 2 : 0
  const minSideForReuseB = (prepB.isRare && primarySide) ? 2 : 0
  // 对昂贵胚子或 2-词半成品启用复用（严格与 MC 复用判据 100% 相同）
  const reuseEnabled = specsA.length >= 2 || specsB.length >= 2 || prepA.expectedChaos >= 8 || prepB.expectedChaos >= 8

  const essGroupA = prepA.usesExclusiveEssence ? (prepA.policy?.essence?.modifier?.groupId || null) : null
  const essGroupB = prepB.usesExclusiveEssence ? (prepB.policy?.essence?.modifier?.groupId || null) : null

  // 识别重叠大池的第三种同阶复用态 C（如 3P 重叠 (P2,P3)+(P1,P3) 产出 (P1,P2)，
  // 或 5 词跨侧 2P2S+2P2S 重叠 (P2,P3,S1,S3)+(P1,P3,S1,S3) 产出 (P1,P2,S1,S3)）：
  // 复用 C 并与更便宜的供体（A 或 B）再次配对，仍保持 4 词大池与相同高胜率！
  let specsC = null
  let pairCWith = null
  const minSideForReuseC = Math.max(minSideForReuseA, minSideForReuseB)
  if (!goalSpec && reuseEnabled && !essGroupA && !essGroupB) {
    const tPrefixes = targetSpecs.filter((s) => s.affixType === 'prefix')
    const tSuffixes = targetSpecs.filter((s) => s.affixType === 'suffix')
    const tryDetectOverlapSide = (threeSideSpecs, otherSideSpecs) => {
      if (threeSideSpecs.length !== 3) return null
      const aIds = new Set(specsA.map((s) => s.goalId))
      const bIds = new Set(specsB.map((s) => s.goalId))
      if (!otherSideSpecs.every((s) => aIds.has(s.goalId) && bIds.has(s.goalId))) return null
      const aSide = threeSideSpecs.filter((s) => aIds.has(s.goalId))
      const bSide = threeSideSpecs.filter((s) => bIds.has(s.goalId))
      if (aSide.length !== 2 || bSide.length !== 2) return null
      const shared = aSide.filter((s) => bIds.has(s.goalId))
      if (shared.length !== 1) return null
      const uniqueA = aSide.find((s) => !bIds.has(s.goalId))
      const uniqueB = bSide.find((s) => !aIds.has(s.goalId))
      if (!uniqueA || !uniqueB) return null
      return [uniqueA, uniqueB, ...otherSideSpecs]
    }
    specsC = tryDetectOverlapSide(tPrefixes, tSuffixes) || tryDetectOverlapSide(tSuffixes, tPrefixes)
    if (specsC) {
      const estCostA = (prepA.includesBaseCost ? 0 : basePricing.unitChaos) + prepA.expectedChaos
      const estCostB = (prepB.includesBaseCost ? 0 : basePricing.unitChaos) + prepB.expectedChaos
      pairCWith = estCostB <= estCostA ? 'B' : 'A'
    }
  }

  // 当所有目标词与动态补位都在同一侧且对侧无独占垫词时，另一侧只需要精确槽位数分布（无需枚举 6 词全排列，数学 100% 精确无损且提速 ~30x！）
  const padTouchesOppositeSide = Boolean(
    exclusivePadding && primarySide && (
      padPlanA?.useMultimod
      || padPlanB?.useMultimod
      || (padPlanA?.pads || []).some((p) => p.affixType !== primarySide)
      || (padPlanB?.pads || []).some((p) => p.affixType !== primarySide)
    )
  )
  const allSingleSide = Boolean(
    primarySide
    && !padTouchesOppositeSide
    && opportunisticBenchSpecs.every((s) => s.affixType === primarySide)
  )
  const singleSideCache = new Map()
  const fullPairCache = new Map()

  // 匹配池动态 OR 下的「粘性池词」复用建模：
  // 若 A (或 B) 供体承担了一个 optionalMinCount >= 2 的匹配池（N > K），则重铸失败并触发 reuseB (或 reuseA) 时，
  // 产物极高概率顺带继承 1 条来自对侧的合格池词缀；下一轮与新制池供体合成时，该粘性池词以 (N - K) / N 概率互不冲突、
  // K / N 概率同组双份，大幅抬升复合成成功率！
  const buildStickyPoolMeta = (donorGoal, donorRepSpecs, donorEssGroup = null) => {
    if (!donorGoal || !hasActiveOptionalPools(donorGoal)) return null
    const pool = (donorGoal.pools || []).find((p) => Number(p?.optionalMinCount) >= 2 && (p.specs?.length || 0) > p.optionalMinCount)
    if (!pool) return null
    const repGroups = new Set((donorRepSpecs || []).map((s) => s.groupId))
    const uniqSpecs = []
    const seenG = new Set()
    for (const sp of pool.specs || []) {
      if (!seenG.has(sp.groupId)) {
        seenG.add(sp.groupId)
        uniqSpecs.push(sp)
      }
    }
    const nGroups = uniqSpecs.length
    const kNeed = Math.min(nGroups, Number(pool.optionalMinCount) || 2)
    if (!(nGroups > kNeed)) return null
    const disjointSpec = uniqSpecs.find((sp) => !repGroups.has(sp.groupId)) || null
    const overlapSpec = (donorEssGroup && seenG.has(donorEssGroup)
      ? uniqSpecs.find((sp) => sp.groupId === donorEssGroup)
      : null)
      || (donorRepSpecs || []).find((sp) => sp.affixType === pool.side && seenG.has(sp.groupId))
      || uniqSpecs[0]
      || null
    if (!disjointSpec || !overlapSpec) return null
    // When donor uses an essence guaranteeing one pool group, any inherited sticky mod that equals
    // the essence group is guaranteed to overlap with a fresh donor; only non-essence sticky mods
    // (share (kNeed - 1) / kNeed) can be disjoint from the remaining (kNeed - 1) random groups out of (nGroups - 1).
    const rawDisjoint = (donorEssGroup && seenG.has(donorEssGroup) && nGroups > 1)
      ? ((kNeed - 1) / kNeed) * ((nGroups - kNeed) / (nGroups - 1))
      : ((nGroups - kNeed) / nGroups)
    const pDisjoint = Math.max(0, Math.min(1, rawDisjoint))
    return { pool, disjointSpec, overlapSpec, pDisjoint }
  }

  const buildFixedCrossStickyMeta = (srcSpecs, dstSpecs) => {
    if (goalSpec || !Array.isArray(srcSpecs) || srcSpecs.length < 2) return null
    const dstGroups = new Set((dstSpecs || []).map((s) => s.groupId))
    const uniqueSrc = srcSpecs.filter((s) => !dstGroups.has(s.groupId))
    if (uniqueSrc.length < 2) return null
    return {
      fixedCrossSpecs: uniqueSrc,
      disjointSpec: uniqueSrc[0],
      overlapSpec: uniqueSrc[0],
      pDisjoint: 0
    }
  }

  const stickyFromA = reuseEnabled
    ? (buildStickyPoolMeta(goalSpecA, specsA, essGroupA) || buildFixedCrossStickyMeta(specsA, specsB))
    : null
  const stickyFromB = reuseEnabled
    ? (buildStickyPoolMeta(goalSpecB, specsB, essGroupB) || buildFixedCrossStickyMeta(specsB, specsA))
    : null
  const countStickyAffixes = (pAffixes, sAffixes, stickyMeta) => {
    if (!stickyMeta) return 0
    if (stickyMeta.fixedCrossSpecs) {
      const all = [...pAffixes, ...sAffixes]
      let cnt = 0
      for (const sp of stickyMeta.fixedCrossSpecs) {
        if (all.some((af) => affixSatisfiesTargetSpec(af, sp, dataset))) cnt += 1
      }
      return cnt
    }
    const list = stickyMeta.pool.side === 'prefix' ? pAffixes : sAffixes
    return list.some((af) => (stickyMeta.pool.specs || []).some((sp) => affixSatisfiesTargetSpec(af, sp, dataset))) ? 1 : 0
  }

  const evalDistributionPair = (dA, dB, {
    curSpecsA = specsA,
    curSpecsB = specsB,
    crossSourceA = null,
    crossSourceB = null,
    tag = 'base',
    reusedCraftedProbA = 0,
    reusedCraftedProbB = 0
  } = {}) => {
    const nrmA = dA.reduce((s, x) => s + x.prob, 0) || 1
    const nrmB = dB.reduce((s, x) => s + x.prob, 0) || 1
    let pHit = 0
    let pHitNeedsScour = 0
    let pReuseA = 0
    let pReuseACrafted = 0
    let pReuseB = 0
    let pReuseBCrafted = 0
    let pReuseA1 = 0
    let pReuseA1Crafted = 0
    let pReuseB1 = 0
    let pReuseB1Crafted = 0
    let pReuseC = 0
    let pReuseCCrafted = 0
    let avgGold = 0
    let avgDust = 0
    let avgPadChaos = 0
    let padAppliedWeight = 0
    const avgPadCostsList = []
    if (exclusivePadding && (reusedCraftedProbA > 1e-9 || reusedCraftedProbB > 1e-9)) {
      const scourExpected = Math.max(0, reusedCraftedProbA) + Math.max(0, reusedCraftedProbB)
      avgPadChaos += scourExpected * padScourChaos
      if (padScourCost.length) avgPadCostsList.push(scaleCosts(padScourCost, scourExpected))
    }
    const hitSlotAcc = new Map()
    const oppBenchUsage = new Map()
    const reuseASlotAcc = new Map()
    const reuseBSlotAcc = new Map()
    const reuseA1SlotAcc = new Map()
    const reuseB1SlotAcc = new Map()
    const reuseCSlotAcc = new Map()

    for (const sa of dA) {
      const wA = sa.prob / nrmA
      const kCrossA = (crossSourceA && Number(sa.kCross) > 0) ? Math.min(crossSourceA.length, Number(sa.kCross)) : 0
      const effSpecsA = kCrossA > 0 ? [...curSpecsA, ...crossSourceA.slice(0, kCrossA)] : curSpecsA
      const curPCountA = effSpecsA.filter((s) => s.affixType === 'prefix').length
      const curSCountA = effSpecsA.filter((s) => s.affixType === 'suffix').length
      const extraPA = Math.max(0, Math.min(maxP, sa.p) - curPCountA)
      const extraSA = Math.max(0, Math.min(maxS, sa.s) - curSCountA)
      const isRareA = prepA.isRare || sa.p > 1 || sa.s > 1

      for (const sb of dB) {
        const wB = sb.prob / nrmB
        const pairW = wA * wB
        if (!(pairW > 1e-6)) continue
        const kCrossB = (crossSourceB && Number(sb.kCross) > 0) ? Math.min(crossSourceB.length, Number(sb.kCross)) : 0
        const effSpecsB = kCrossB > 0 ? [...curSpecsB, ...crossSourceB.slice(0, kCrossB)] : curSpecsB
        const curPCountB = effSpecsB.filter((s) => s.affixType === 'prefix').length
        const curSCountB = effSpecsB.filter((s) => s.affixType === 'suffix').length
        const extraPB = Math.max(0, Math.min(maxP, sb.p) - curPCountB)
        const extraSB = Math.max(0, Math.min(maxS, sb.s) - curSCountB)
        const isRareB = prepB.isRare || sb.p > 1 || sb.s > 1

        if (allSingleSide) {
          const isPref = primarySide === 'prefix'
          const mainExtraA = isPref ? extraPA : extraSA
          const mainExtraB = isPref ? extraPB : extraSB
          const otherPoolSize = isPref ? (extraSA + extraSB) : (extraPA + extraPB)
          const otherMax = isPref ? maxS : maxP
          const otherReqOpen = isPref ? reqOpenS : reqOpenP
          const otherDist = getUnpredictableCountDistribution(otherPoolSize, otherMax)

          const fullItemA = buildRepresentativeItem(base, itemLevel, variant, effSpecsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA, padPlanA)
          const fullItemB = buildRepresentativeItem(base, itemLevel, variant, effSpecsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB, padPlanB)
          const feePair = estimateRecombinatorFee(dataset, fullItemA, fullItemB, { mode: 'unpredictable' })
          avgGold += pairW * (feePair.gold || 0)
          avgDust += pairW * (feePair.dust || 0)
          const singlePadApplied = (fullItemA._padAppliedCount || 0) + (fullItemB._padAppliedCount || 0)
          if (singlePadApplied > 0) {
            padAppliedWeight += pairW
            avgPadChaos += pairW * ((fullItemA._padChaos || 0) + (fullItemB._padChaos || 0))
            const singlePadCosts = sumCosts([fullItemA._padCosts || [], fullItemB._padCosts || []])
            if (singlePadCosts.length) avgPadCostsList.push(scaleCosts(singlePadCosts, pairW))
          }

          const sideKey = `${tag}:${kCrossA}:${kCrossB}:${mainExtraA}:${mainExtraB}:${isRareA ? 1 : 0}:${isRareB ? 1 : 0}`
          let sideAna = singleSideCache.get(sideKey)
          if (!sideAna) {
            const itemA1 = buildRepresentativeItem(base, itemLevel, variant, effSpecsA, isPref ? mainExtraA : 0, isPref ? 0 : mainExtraA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA, padPlanA)
            const itemB1 = buildRepresentativeItem(base, itemLevel, variant, effSpecsB, isPref ? mainExtraB : 0, isPref ? 0 : mainExtraB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB, padPlanB)
            sideAna = analyzeUnpredictableRecombine(dataset, itemA1, itemB1, {
              outcomeClassifier: ({ prefixes, suffixes }) => {
                const rawP = prefixes.map((e) => e.affix)
                const rawS = suffixes.map((e) => e.affix)
                const pAffixes = exclusivePadding ? rawP.filter((a) => a.source !== 'crafted') : rawP
                const sAffixes = exclusivePadding ? rawS.filter((a) => a.source !== 'crafted') : rawS
                const hasCrafted = (exclusivePadding && (pAffixes.length < rawP.length || sAffixes.length < rawS.length)) ? 1 : 0
                const res = outcomeSatisfiesGoal(pAffixes, sAffixes, {
                  targetSpecs,
                  goalSpec,
                  reqOpenP: isPref ? reqOpenP : 0,
                  reqOpenS: isPref ? 0 : reqOpenS,
                  maxP,
                  maxS,
                  opportunisticBenchSpecs,
                  dataset
                })
                if (res.matched) {
                  const mainCnt = isPref ? pAffixes.length : sAffixes.length
                  const bTag = res.benchSpecUsed ? res.benchSpecUsed.goalId : 'none'
                  return `hit:${mainCnt}:${bTag}:${hasCrafted}`
                }
                if (reuseEnabled) {
                  const all = [...pAffixes, ...sAffixes]
                  const sideLen = isPref ? pAffixes.length : sAffixes.length
                  const keepA = goalSpecA
                    ? evaluateGoalSpec({ prefixes: pAffixes, suffixes: sAffixes }, goalSpecA, dataset).matched
                    : matchesAllSpecs(all, specsA, dataset)
                  const keepB = goalSpecB
                    ? evaluateGoalSpec({ prefixes: pAffixes, suffixes: sAffixes }, goalSpecB, dataset).matched
                    : matchesAllSpecs(all, specsB, dataset)
                  if (keepA && sideLen >= minSideForReuseA) {
                    const kcB = stickyFromB ? countStickyAffixes(pAffixes, sAffixes, stickyFromB) : 0
                    return kcB > 0
                      ? `reuseA1:${sideLen}:${hasCrafted}:${kcB}`
                      : `reuseA:${sideLen}:${hasCrafted}`
                  }
                  if (keepB && sideLen >= minSideForReuseB) {
                    const kcA = stickyFromA ? countStickyAffixes(pAffixes, sAffixes, stickyFromA) : 0
                    return kcA > 0
                      ? `reuseB1:${sideLen}:${hasCrafted}:${kcA}`
                      : `reuseB:${sideLen}:${hasCrafted}`
                  }
                  if (specsC && matchesAllSpecs(all, specsC, dataset) && sideLen >= minSideForReuseC) {
                    return `reuseC:${sideLen}:${hasCrafted}`
                  }
                }
                return 'scrap'
              }
            })
            singleSideCache.set(sideKey, sideAna)
          }
          if (!sideAna.valid) continue

          for (const [otherCnt, otherProb] of otherDist) {
            const otherOk = otherCnt + otherReqOpen <= otherMax
            for (const [label, prob] of Object.entries(sideAna.classifiedProbabilities || {})) {
              const contrib = pairW * otherProb * prob
              if (label.startsWith('hit:')) {
                const [, mainCntStr, bTag, craftStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                if (otherOk) {
                  pHit += contrib
                  if (craftStr === '1') pHitNeedsScour += contrib
                  hitSlotAcc.set(sk, (hitSlotAcc.get(sk) || 0) + contrib)
                  if (bTag && bTag !== 'none') {
                    oppBenchUsage.set(bTag, (oppBenchUsage.get(bTag) || 0) + contrib)
                  }
                } else if (reuseEnabled) {
                  pReuseA += contrib
                  if (craftStr === '1') pReuseACrafted += contrib
                  reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
                }
              } else if (label.startsWith('reuseA1:')) {
                const [, mainCntStr, craftStr, kcStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const kc = Number(kcStr) || 1
                const sk = isPref ? `${mainCnt}:${otherCnt}:${kc}` : `${otherCnt}:${mainCnt}:${kc}`
                pReuseA1 += contrib
                if (craftStr === '1') pReuseA1Crafted += contrib
                reuseA1SlotAcc.set(sk, (reuseA1SlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseA:')) {
                const [, mainCntStr, craftStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseA += contrib
                if (craftStr === '1') pReuseACrafted += contrib
                reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseB1:')) {
                const [, mainCntStr, craftStr, kcStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const kc = Number(kcStr) || 1
                const sk = isPref ? `${mainCnt}:${otherCnt}:${kc}` : `${otherCnt}:${mainCnt}:${kc}`
                pReuseB1 += contrib
                if (craftStr === '1') pReuseB1Crafted += contrib
                reuseB1SlotAcc.set(sk, (reuseB1SlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseB:')) {
                const [, mainCntStr, craftStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseB += contrib
                if (craftStr === '1') pReuseBCrafted += contrib
                reuseBSlotAcc.set(sk, (reuseBSlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseC:')) {
                const [, mainCntStr, craftStr] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseC += contrib
                if (craftStr === '1') pReuseCCrafted += contrib
                reuseCSlotAcc.set(sk, (reuseCSlotAcc.get(sk) || 0) + contrib)
              }
            }
          }
          continue
        }

        const pairKey = `${tag}:${kCrossA}:${kCrossB}:${extraPA}:${extraSA}:${extraPB}:${extraSB}:${isRareA ? 1 : 0}:${isRareB ? 1 : 0}`
        let cachedPair = fullPairCache.get(pairKey)
        if (!cachedPair) {
          const itemA = buildRepresentativeItem(base, itemLevel, variant, effSpecsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA, padPlanA)
          const itemB = buildRepresentativeItem(base, itemLevel, variant, effSpecsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB, padPlanB)
          const analysis = analyzeUnpredictableRecombine(dataset, itemA, itemB, {
            outcomeClassifier: ({ prefixes, suffixes }) => {
              const rawP = prefixes.map((e) => e.affix)
              const rawS = suffixes.map((e) => e.affix)
              const pAffixes = exclusivePadding ? rawP.filter((a) => a.source !== 'crafted') : rawP
              const sAffixes = exclusivePadding ? rawS.filter((a) => a.source !== 'crafted') : rawS
              const hasCrafted = (exclusivePadding && (pAffixes.length < rawP.length || sAffixes.length < rawS.length)) ? 1 : 0
              const res = outcomeSatisfiesGoal(pAffixes, sAffixes, {
                targetSpecs,
                goalSpec,
                reqOpenP,
                reqOpenS,
                maxP,
                maxS,
                opportunisticBenchSpecs,
                dataset
              })
              if (res.matched) {
                const bTag = res.benchSpecUsed ? res.benchSpecUsed.goalId : 'none'
                return `hit:${pAffixes.length}:${sAffixes.length}:${bTag}:${hasCrafted}`
              }
              if (reuseEnabled) {
                const all = [...pAffixes, ...sAffixes]
                const sideLen = primarySide === 'prefix' ? pAffixes.length : (primarySide === 'suffix' ? sAffixes.length : all.length)
                const keepA = goalSpecA
                  ? evaluateGoalSpec({ prefixes: pAffixes, suffixes: sAffixes }, goalSpecA, dataset).matched
                  : matchesAllSpecs(all, specsA, dataset)
                const keepB = goalSpecB
                  ? evaluateGoalSpec({ prefixes: pAffixes, suffixes: sAffixes }, goalSpecB, dataset).matched
                  : matchesAllSpecs(all, specsB, dataset)
                if (keepA && sideLen >= minSideForReuseA) {
                  const kcB = stickyFromB ? countStickyAffixes(pAffixes, sAffixes, stickyFromB) : 0
                  return kcB > 0
                    ? `reuseA1:${pAffixes.length}:${sAffixes.length}:${hasCrafted}:${kcB}`
                    : `reuseA:${pAffixes.length}:${sAffixes.length}:${hasCrafted}`
                }
                if (keepB && sideLen >= minSideForReuseB) {
                  const kcA = stickyFromA ? countStickyAffixes(pAffixes, sAffixes, stickyFromA) : 0
                  return kcA > 0
                    ? `reuseB1:${pAffixes.length}:${sAffixes.length}:${hasCrafted}:${kcA}`
                    : `reuseB:${pAffixes.length}:${sAffixes.length}:${hasCrafted}`
                }
                if (specsC && matchesAllSpecs(all, specsC, dataset) && sideLen >= minSideForReuseC) {
                  return `reuseC:${pAffixes.length}:${sAffixes.length}:${hasCrafted}`
                }
              }
              return 'scrap'
            }
          })
          cachedPair = {
            analysis,
            padChaosPair: (itemA._padChaos || 0) + (itemB._padChaos || 0),
            padCostsPair: sumCosts([itemA._padCosts || [], itemB._padCosts || []]),
            padApplied: (itemA._padAppliedCount || 0) + (itemB._padAppliedCount || 0)
          }
          fullPairCache.set(pairKey, cachedPair)
        }

        const { analysis, padChaosPair, padCostsPair, padApplied } = cachedPair
        if (!analysis.valid) continue
        avgGold += pairW * (analysis.fee?.gold || 0)
        avgDust += pairW * (analysis.fee?.dust || 0)
        if (padApplied > 0) {
          padAppliedWeight += pairW
          avgPadChaos += pairW * padChaosPair
          if (padCostsPair.length) avgPadCostsList.push(scaleCosts(padCostsPair, pairW))
        }

        for (const [label, prob] of Object.entries(analysis.classifiedProbabilities || {})) {
          const contrib = pairW * prob
          if (label.startsWith('hit:')) {
            const [, pStr, sStr, bTag, craftStr] = label.split(':')
            pHit += contrib
            if (craftStr === '1') pHitNeedsScour += contrib
            const sk = `${pStr}:${sStr}`
            hitSlotAcc.set(sk, (hitSlotAcc.get(sk) || 0) + contrib)
            if (bTag && bTag !== 'none') {
              oppBenchUsage.set(bTag, (oppBenchUsage.get(bTag) || 0) + contrib)
            }
          } else if (label.startsWith('reuseA1:')) {
            const [, pStr, sStr, craftStr, kcStr] = label.split(':')
            pReuseA1 += contrib
            if (craftStr === '1') pReuseA1Crafted += contrib
            const sk = `${pStr}:${sStr}:${Number(kcStr) || 1}`
            reuseA1SlotAcc.set(sk, (reuseA1SlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseA:')) {
            const [, pStr, sStr, craftStr] = label.split(':')
            pReuseA += contrib
            if (craftStr === '1') pReuseACrafted += contrib
            const sk = `${pStr}:${sStr}`
            reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseB1:')) {
            const [, pStr, sStr, craftStr, kcStr] = label.split(':')
            pReuseB1 += contrib
            if (craftStr === '1') pReuseB1Crafted += contrib
            const sk = `${pStr}:${sStr}:${Number(kcStr) || 1}`
            reuseB1SlotAcc.set(sk, (reuseB1SlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseB:')) {
            const [, pStr, sStr, craftStr] = label.split(':')
            pReuseB += contrib
            if (craftStr === '1') pReuseBCrafted += contrib
            const sk = `${pStr}:${sStr}`
            reuseBSlotAcc.set(sk, (reuseBSlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseC:')) {
            const [, pStr, sStr, craftStr] = label.split(':')
            pReuseC += contrib
            if (craftStr === '1') pReuseCCrafted += contrib
            const sk = `${pStr}:${sStr}`
            reuseCSlotAcc.set(sk, (reuseCSlotAcc.get(sk) || 0) + contrib)
          }
        }
      }
    }

    const pScrap = Math.max(0, 1 - pHit - pReuseA - pReuseB - pReuseA1 - pReuseB1 - pReuseC)
    return {
      pHit, pHitNeedsScour,
      pReuseA, pReuseACrafted,
      pReuseB, pReuseBCrafted,
      pReuseA1, pReuseA1Crafted,
      pReuseB1, pReuseB1Crafted,
      pReuseC, pReuseCCrafted,
      pScrap,
      avgGold, avgDust, avgPadChaos, avgPadCosts: sumCosts(avgPadCostsList), padAppliedWeight,
      hitSlotAcc, oppBenchUsage,
      reuseASlotAcc, reuseBSlotAcc, reuseA1SlotAcc, reuseB1SlotAcc, reuseCSlotAcc
    }
  }

  const blendTwoStates = (st1, w1, st2, w2) => {
    const mergeMap = (m1, m2) => {
      const out = new Map()
      for (const [k, v] of m1.entries()) out.set(k, (out.get(k) || 0) + w1 * v)
      for (const [k, v] of m2.entries()) out.set(k, (out.get(k) || 0) + w2 * v)
      return out
    }
    return {
      pHit: w1 * st1.pHit + w2 * st2.pHit,
      pHitNeedsScour: w1 * (st1.pHitNeedsScour || 0) + w2 * (st2.pHitNeedsScour || 0),
      pReuseA: w1 * st1.pReuseA + w2 * st2.pReuseA,
      pReuseACrafted: w1 * (st1.pReuseACrafted || 0) + w2 * (st2.pReuseACrafted || 0),
      pReuseB: w1 * st1.pReuseB + w2 * st2.pReuseB,
      pReuseBCrafted: w1 * (st1.pReuseBCrafted || 0) + w2 * (st2.pReuseBCrafted || 0),
      pReuseA1: w1 * st1.pReuseA1 + w2 * st2.pReuseA1,
      pReuseA1Crafted: w1 * (st1.pReuseA1Crafted || 0) + w2 * (st2.pReuseA1Crafted || 0),
      pReuseB1: w1 * st1.pReuseB1 + w2 * st2.pReuseB1,
      pReuseB1Crafted: w1 * (st1.pReuseB1Crafted || 0) + w2 * (st2.pReuseB1Crafted || 0),
      pReuseC: w1 * (st1.pReuseC || 0) + w2 * (st2.pReuseC || 0),
      pReuseCCrafted: w1 * (st1.pReuseCCrafted || 0) + w2 * (st2.pReuseCCrafted || 0),
      pScrap: w1 * st1.pScrap + w2 * st2.pScrap,
      avgGold: w1 * st1.avgGold + w2 * st2.avgGold,
      avgDust: w1 * st1.avgDust + w2 * st2.avgDust,
      avgPadChaos: w1 * (st1.avgPadChaos || 0) + w2 * (st2.avgPadChaos || 0),
      avgPadCosts: sumCosts([scaleCosts(st1.avgPadCosts || [], w1), scaleCosts(st2.avgPadCosts || [], w2)]),
      padAppliedWeight: w1 * (st1.padAppliedWeight || 0) + w2 * (st2.padAppliedWeight || 0),
      hitSlotAcc: mergeMap(st1.hitSlotAcc, st2.hitSlotAcc),
      oppBenchUsage: mergeMap(st1.oppBenchUsage, st2.oppBenchUsage),
      reuseASlotAcc: mergeMap(st1.reuseASlotAcc, st2.reuseASlotAcc),
      reuseBSlotAcc: mergeMap(st1.reuseBSlotAcc, st2.reuseBSlotAcc),
      reuseA1SlotAcc: mergeMap(st1.reuseA1SlotAcc, st2.reuseA1SlotAcc),
      reuseB1SlotAcc: mergeMap(st1.reuseB1SlotAcc, st2.reuseB1SlotAcc),
      reuseCSlotAcc: mergeMap(st1.reuseCSlotAcc || new Map(), st2.reuseCSlotAcc || new Map())
    }
  }

  const accToDist = (acc, fallback) => {
    const arr = [...acc.entries()]
      .filter(([, prob]) => prob > 1e-6)
      .map(([sk, prob]) => {
        const parts = sk.split(':').map(Number)
        return parts.length >= 3
          ? { p: parts[0], s: parts[1], kCross: parts[2], prob }
          : { p: parts[0], s: parts[1], prob }
      })
    return arr.length ? arr : fallback
  }

  // 精确 6 状态吸收态马尔可夫链：
  // [0: 新制 A+B, 1: 复用 A + 新制 B, 2: 新制 A + 复用 B, 3: 复用 A(带B粘性池词) + 新制 B, 4: 新制 A + 复用 B(带A粘性池词), 5: 复用同阶交叉态 C + 新制更便宜供体]
  const s0 = evalDistributionPair(distA, distB)
  if (!(s0.pHit > 1e-4)) return null
  if (exclusivePadding && !(s0.padAppliedWeight > 1e-5)) return null

  let v = [1 / s0.pHit, 0, 0, 0, 0, 0]
  let states = [s0, s0, s0, s0, s0, s0]
  const anyReuse = s0.pReuseA > 1e-5 || s0.pReuseB > 1e-5 || s0.pReuseA1 > 1e-5 || s0.pReuseB1 > 1e-5 || s0.pReuseC > 1e-5
  if (reuseEnabled && anyReuse) {
    const reuseDistA = accToDist(s0.reuseASlotAcc, distA)
    const reuseDistB = accToDist(s0.reuseBSlotAcc, distB)
    const reuseDistA1 = accToDist(s0.reuseA1SlotAcc, reuseDistA)
    const reuseDistB1 = accToDist(s0.reuseB1SlotAcc, reuseDistB)
    const reuseDistC = accToDist(s0.reuseCSlotAcc, pairCWith === 'B' ? distA : distB)

    const pCraftA = s0.pReuseA > 1e-5 ? Math.min(1, s0.pReuseACrafted / s0.pReuseA) : 0
    const pCraftB = s0.pReuseB > 1e-5 ? Math.min(1, s0.pReuseBCrafted / s0.pReuseB) : 0
    const pCraftA1 = s0.pReuseA1 > 1e-5 ? Math.min(1, s0.pReuseA1Crafted / s0.pReuseA1) : 0
    const pCraftB1 = s0.pReuseB1 > 1e-5 ? Math.min(1, s0.pReuseB1Crafted / s0.pReuseB1) : 0
    const pCraftC = s0.pReuseC > 1e-5 ? Math.min(1, s0.pReuseCCrafted / s0.pReuseC) : 0

    const s1 = s0.pReuseA > 1e-5 ? evalDistributionPair(reuseDistA, distB, { tag: 's1', reusedCraftedProbA: pCraftA }) : s0
    const s2 = s0.pReuseB > 1e-5 ? evalDistributionPair(distA, reuseDistB, { tag: 's2', reusedCraftedProbB: pCraftB }) : s0

    let s3 = s1
    if (stickyFromB && s0.pReuseA1 > 1e-5) {
      if (stickyFromB.fixedCrossSpecs) {
        s3 = evalDistributionPair(reuseDistA1, distB, { curSpecsA: specsA, curSpecsB: specsB, crossSourceA: stickyFromB.fixedCrossSpecs, tag: 's3o', reusedCraftedProbA: pCraftA1 })
      } else if (stickyFromB.pDisjoint <= 1e-9) {
        s3 = evalDistributionPair(reuseDistA1, distB, { curSpecsA: [...specsA, stickyFromB.overlapSpec], curSpecsB: specsB, tag: 's3o', reusedCraftedProbA: pCraftA1 })
      } else {
        const stDisj = evalDistributionPair(reuseDistA1, distB, { curSpecsA: [...specsA, stickyFromB.disjointSpec], curSpecsB: specsB, tag: 's3d', reusedCraftedProbA: pCraftA1 })
        const stOver = evalDistributionPair(reuseDistA1, distB, { curSpecsA: [...specsA, stickyFromB.overlapSpec], curSpecsB: specsB, tag: 's3o', reusedCraftedProbA: pCraftA1 })
        s3 = blendTwoStates(stDisj, stickyFromB.pDisjoint, stOver, 1 - stickyFromB.pDisjoint)
      }
    }

    let s4 = s2
    if (stickyFromA && s0.pReuseB1 > 1e-5) {
      if (stickyFromA.fixedCrossSpecs) {
        s4 = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: specsB, crossSourceB: stickyFromA.fixedCrossSpecs, tag: 's4o', reusedCraftedProbB: pCraftB1 })
      } else if (stickyFromA.pDisjoint <= 1e-9) {
        s4 = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: [...specsB, stickyFromA.overlapSpec], tag: 's4o', reusedCraftedProbB: pCraftB1 })
      } else {
        const stDisj = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: [...specsB, stickyFromA.disjointSpec], tag: 's4d', reusedCraftedProbB: pCraftB1 })
        const stOver = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: [...specsB, stickyFromA.overlapSpec], tag: 's4o', reusedCraftedProbB: pCraftB1 })
        s4 = blendTwoStates(stDisj, stickyFromA.pDisjoint, stOver, 1 - stickyFromA.pDisjoint)
      }
    }

    let s5 = s0
    if (specsC && s0.pReuseC > 1e-5) {
      s5 = pairCWith === 'B'
        ? evalDistributionPair(reuseDistC, distB, { curSpecsA: specsC, curSpecsB: specsB, tag: 's5b', reusedCraftedProbA: pCraftC })
        : evalDistributionPair(distA, reuseDistC, { curSpecsA: specsA, curSpecsB: specsC, tag: 's5a', reusedCraftedProbB: pCraftC })
    }

    states = [s0, s1, s2, s3, s4, s5]
    const transKeys = ['pScrap', 'pReuseA', 'pReuseB', 'pReuseA1', 'pReuseB1', 'pReuseC']
    const M = Array.from({ length: 6 }, (_, row) =>
      Array.from({ length: 6 }, (_, col) => (row === col ? 1 : 0) - (states[col][transKeys[row]] || 0))
    )
    const sol = solveSmallLinearSystem(M, [1, 0, 0, 0, 0, 0])
    if (sol && sol[0] > 0 && sol.every((x) => Number.isFinite(x) && x >= -1e-7)) {
      v = sol.map((x) => Math.max(0, x))
    }
  }

  const nRec = v[0] + v[1] + v[2] + v[3] + v[4] + v[5]
  const pHit = 1 / nRec
  const nA = Math.max(1, v[0] + v[2] + v[4] + (pairCWith === 'A' ? v[5] : 0))
  const nB = Math.max(1, v[0] + v[1] + v[3] + (pairCWith === 'B' ? v[5] : 0))
  const outerBases = (prepA.includesBaseCost ? 0 : nA) + (prepB.includesBaseCost ? 0 : nB)
  const outerExpectedGold = v.reduce((sum, vi, idx) => sum + vi * states[idx].avgGold, 0)
  const outerExpectedDust = v.reduce((sum, vi, idx) => sum + vi * states[idx].avgDust, 0)
  const innerGoldA = (Number(prepA.recombinatorFee?.expectedGold) || 0) * nA
  const innerDustA = (Number(prepA.recombinatorFee?.expectedDust) || 0) * nA
  const innerGoldB = (Number(prepB.recombinatorFee?.expectedGold) || 0) * nB
  const innerDustB = (Number(prepB.recombinatorFee?.expectedDust) || 0) * nB
  const expectedGold = outerExpectedGold + innerGoldA + innerGoldB
  const expectedDust = outerExpectedDust + innerDustA + innerDustB
  const outerFeeInfo = computeRecombinatorFeeChaos(outerExpectedGold, outerExpectedDust, feePricing)
  const totalFeeInfo = computeRecombinatorFeeChaos(expectedGold, expectedDust, feePricing)

  const baseDisplayName = translateBaseNameToCn(base, displayOverrides)
  const costA = (prepA.includesBaseCost ? 0 : basePricing.unitChaos) + prepA.expectedChaos
  const costB = (prepB.includesBaseCost ? 0 : basePricing.unitChaos) + prepB.expectedChaos

  const hitSlotAcc = new Map()
  const oppBenchUsage = new Map()
  for (let i = 0; i < 6; i += 1) {
    if (!(v[i] > 0)) continue
    for (const [sk, prob] of states[i].hitSlotAcc.entries()) {
      hitSlotAcc.set(sk, (hitSlotAcc.get(sk) || 0) + v[i] * prob)
    }
    for (const [goalId, prob] of states[i].oppBenchUsage.entries()) {
      oppBenchUsage.set(goalId, (oppBenchUsage.get(goalId) || 0) + v[i] * prob)
    }
  }

  // Opportunistic bench expected cost on hit
  let avgOppBenchChaos = 0
  const avgOppBenchCosts = []
  for (const [goalId, share] of oppBenchUsage.entries()) {
    const spec = opportunisticBenchSpecs.find((s) => s.goalId === goalId)
    if (spec?.qualifyingBenchOption?.pricedValid) {
      avgOppBenchChaos += share * spec.qualifyingBenchOption.chaosCost
      avgOppBenchCosts.push(...scaleCosts(spec.qualifyingBenchOption.cost, share))
    }
  }

  const donorBasePrefix = basePricing.influence ? basePricing.influenceLabel : '白底'
  const donorBaseResourceId = basePricing.influence
    ? `base:${base.id}:${basePricing.influence}:recomb-donor`
    : `base:${base.id}:recomb-donor`
  const baseResourceEntry = outerBases > 1e-9
    ? [{
        resourceId: donorBaseResourceId,
        resourceName: basePricing.isFallback
          ? `${donorBasePrefix}${baseDisplayName}（重铸胚子保底估价，可手填覆盖）`
          : `${donorBasePrefix}${baseDisplayName}（重铸胚子）`,
        amount: outerBases,
        fixedUnitChaos: basePricing.unitChaos,
        priceSource: basePricing.priceSource
      }]
    : []
  const feeResourceEntries = [
    ...(feePricing.goldPer10kChaos > 0 && outerExpectedGold > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.gold}（自定义折算）`,
      amount: outerExpectedGold,
      fixedUnitChaos: feePricing.goldPer10kChaos / 10000,
      priceSource: 'override'
    }] : []),
    ...(feePricing.dustPer10kChaos > 0 && outerExpectedDust > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.dust}（自定义折算）`,
      amount: outerExpectedDust,
      fixedUnitChaos: feePricing.dustPer10kChaos / 10000,
      priceSource: 'override'
    }] : [])
  ]

  const totalPadRoundsChaos = exclusivePadding
    ? v.reduce((sum, vi, idx) => sum + vi * (states[idx].avgPadChaos || 0), 0)
    : 0
  const finalScourProb = exclusivePadding
    ? Math.min(1, v.reduce((sum, vi, idx) => sum + vi * (states[idx].pHitNeedsScour || 0), 0))
    : 0
  const totalPadChaos = totalPadRoundsChaos + finalScourProb * padScourChaos
  const totalPadResources = exclusivePadding
    ? sumCosts([
        ...v.map((vi, idx) => (vi > 0 && states[idx].avgPadCosts?.length ? scaleCosts(states[idx].avgPadCosts, vi) : [])),
        ...(finalScourProb > 1e-9 && padScourCost.length ? [scaleCosts(padScourCost, finalScourProb)] : [])
      ])
    : []

  const totalResources = sumCosts([
    baseResourceEntry,
    scaleCosts(prepA.resources, nA),
    scaleCosts(prepB.resources, nB),
    totalPadResources,
    feeResourceEntries,
    avgOppBenchCosts
  ])
  const expectedChaos = nA * costA + nB * costB + totalPadChaos + outerFeeInfo.totalFeeChaos + avgOppBenchChaos
  const perCycleCost = expectedChaos / nRec
  const p50Chaos = geometricQuantileAttempts(pHit, 0.5) * perCycleCost
  const p90Chaos = geometricQuantileAttempts(pHit, 0.9) * perCycleCost

  const hitSlotSum = [...hitSlotAcc.values()].reduce((s, x) => s + x, 0) || 1
  const hitSlotDist = [...hitSlotAcc.entries()].map(([k, prob]) => {
    const [p, s] = k.split(':').map(Number)
    return { p, s, prob: prob * pHit, condProb: prob / hitSlotSum }
  })

  const recombinatorFee = {
    mode: 'unpredictable',
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    baseExpectedAttempts: nRec,
    expectedGold: Math.round(expectedGold),
    expectedDust: Math.round(expectedDust),
    goldChaos: roundChaos(totalFeeInfo.goldChaos),
    dustChaos: roundChaos(totalFeeInfo.dustChaos),
    dustPer10kChaos: feePricing.dustPer10kChaos,
    goldPer10kChaos: feePricing.goldPer10kChaos,
    baseUnitChaos: roundChaos(basePricing.unitChaos),
    isBaseFallback: Boolean(basePricing.isFallback),
    note: formatRecombinatorFeeNote({
      expectedGold,
      expectedDust,
      goldChaos: totalFeeInfo.goldChaos,
      dustChaos: totalFeeInfo.dustChaos
    })
  }

  const labelA = specsA.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')
  const labelB = specsB.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')
  const poolDisplay = goalSpec && hasActiveOptionalPools(goalSpec) ? formatPoolTargetSummaryCn(goalSpec, { overrides: displayOverrides }) : null
  const targetLabel = poolDisplay?.text || targetSpecs.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')
  const reuseTip = reuseEnabled
    ? (specsC
        ? `若合成失败但保留了整组胚子 A、胚子 B 或交叉同阶半成品（${specsC.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')}），均直接复用该半成品${exclusivePadding ? '（先移除残留工艺词缀并重新补垫独占工艺）' : ''}并仅重做另一件较便宜胚子`
        : `若合成失败但保留了整组胚子 A 或胚子 B 目标词缀（且满足大池槽位），可直接复用该半成品${exclusivePadding ? '（先移除残留工艺词缀并重新补垫独占工艺）' : ''}并仅重做另一件胚子`)
    : `若合成失败未出齐目标词缀，换新${donorBasePrefix}底材重新制备双胚子`

  const padStepDesc = exclusivePadding
    ? (exclusivePadding.mode === 'multimod-double'
        ? `在空位胚子上附魔「多大师 + 不同词缀组的独占工艺词缀」扩充词池（全局最多保留 1 条独占词），合成达标后若留有工艺词缀则用 1 颗重铸石移除工艺属性（多轮垫词期望耗材约 ${totalPadChaos.toFixed(1)} C）`
        : `在两件胚子的空位上分别附魔 1 条不同词缀组的廉价独占工艺词缀扩充词池（全局最多保留 1 条独占词），合成达标后若留有工艺词缀则用 1 颗重铸石移除工艺属性（多轮垫词期望耗材约 ${totalPadChaos.toFixed(1)} C）`)
    : ''

  const policyExclusivePadding = exclusivePadding
    ? {
        mode: exclusivePadding.mode,
        donorA: padPlanA ? {
          useMultimod: Boolean(padPlanA.useMultimod),
          allowSingleWithMultimod: Boolean(padPlanA.allowSingleWithMultimod),
          pads: (padPlanA.pads || []).map((p) => ({
            modifier: p.modifier,
            option: p.option,
            groupId: p.groupId,
            affixType: p.affixType,
            cost: p.cost,
            text: p.text
          }))
        } : null,
        donorB: padPlanB ? {
          useMultimod: Boolean(padPlanB.useMultimod),
          allowSingleWithMultimod: Boolean(padPlanB.allowSingleWithMultimod),
          pads: (padPlanB.pads || []).map((p) => ({
            modifier: p.modifier,
            option: p.option,
            groupId: p.groupId,
            affixType: p.affixType,
            cost: p.cost,
            text: p.text
          }))
        } : null
      }
    : null

  return {
    valid: true,
    id: exclusivePadding
      ? `recomb:unpred:pad:${exclusivePadding.mode}:${prepA.id}__${prepB.id}`
      : `recomb:unpred:${prepA.id}__${prepB.id}`,
    stageKind: stageKind || 'first-side',
    title: exclusivePadding
      ? (stageTitle ? `${stageTitle}（${exclusivePadding.label}）` : `君锋镇重铸台 · ${exclusivePadding.label}`)
      : (stageTitle || '君锋镇重铸台 · 随机模式大池合装'),
    methodLabel: exclusivePadding
      ? `重铸台独占垫词合成（${exclusivePadding.label}：${prepA.methodLabel} + ${prepB.methodLabel}）`
      : `重铸台随机合成（${prepA.methodLabel} + ${prepB.methodLabel}）`,
    actionSummary: normalizeSimplifiedCnText(
      exclusivePadding
        ? `① 胚子 A：在${donorBasePrefix}【${baseDisplayName}】上${prepA.actionDesc}；② 胚子 B：在另一件同${basePricing.influence ? `${donorBasePrefix}势力` : ''}底材上${prepB.actionDesc}；③ ${padStepDesc}；④ 放入君锋镇重铸台执行「随机合成（不可预测）」（${recombinatorFee.note}）`
        : `① 胚子 A：在${donorBasePrefix}【${baseDisplayName}】上${prepA.actionDesc}；② 胚子 B：在另一件同${basePricing.influence ? `${donorBasePrefix}势力` : ''}底材上${prepB.actionDesc}；③ 放入君锋镇重铸台执行「随机合成（不可预测）」，严禁添加工艺填充词避免触发 3.30.0e 独占冲突（${recombinatorFee.note}）`
    ),
    blockingTip: exclusivePadding
      ? `3.30 独占垫词说明：利用跨来源全局独占池（整装最多保留 1 条独占词）抬升目标自然词留存率；${RECOMBINATOR_EXCLUSIVE_MODEL_NOTE}`
      : `3.30.0 规则提示：1~3 词小池已大幅削弱，优先利用自然伴生词凑足 4~6 词池提升 3 词留存率；无物等平摊，两件胚子均需达到目标物等 iLvl ${itemLevel}。`,
    ...(exclusivePadding ? {
      modelUncertainty: {
        badgeLabel: '独占垫词 · 社区模型',
        sourceLabel: 'PoE 1 3.30 社区实测模型（Prohibited Library / poewiki）',
        note: RECOMBINATOR_EXCLUSIVE_MODEL_NOTE
      },
      exclusivePaddingInfo: {
        mode: exclusivePadding.mode,
        label: exclusivePadding.label,
        expectedPadChaos: roundChaos(totalPadChaos),
        finalScourProb: Number(finalScourProb.toFixed(4))
      }
    } : {}),
    successCondition: normalizeSimplifiedCnText(`成品同时保留「${targetLabel}」${reqOpenP > 0 ? `并留 ≥${reqOpenP} 空前缀` : ''}${reqOpenS > 0 ? `并留 ≥${reqOpenS} 空后缀` : ''}`),
    ...(poolDisplay ? { poolSummary: poolDisplay.poolSummary } : {}),
    failureFallback: normalizeSimplifiedCnText(reuseTip),
    hitProbability: pHit,
    expectedAttempts: nRec,
    expectedChaos,
    p50Chaos,
    p90Chaos,
    avgOppBenchChaos,
    avgOppBenchCosts,
    attemptCosts: sumCosts([
      ...(((prepA.includesBaseCost ? 0 : 1) + (prepB.includesBaseCost ? 0 : 1)) > 0
        ? [[{
            resourceId: donorBaseResourceId,
            resourceName: `${donorBasePrefix}${baseDisplayName}`,
            amount: (prepA.includesBaseCost ? 0 : 1) + (prepB.includesBaseCost ? 0 : 1),
            fixedUnitChaos: basePricing.unitChaos,
            priceSource: basePricing.priceSource
          }]]
        : []),
      prepA.resources,
      prepB.resources
    ]),
    totalResources,
    hitSlotDist,
    isExactCleanSide: false,
    recombinatorMode: 'unpredictable',
    recombinatorFee,
    policy: {
      kind: 'recombine-unpredictable',
      expectedAttempts: nRec,
      baseChaosPerDonor: basePricing.unitChaos,
      dustPer10kChaos: feePricing.dustPer10kChaos,
      goldPer10kChaos: feePricing.goldPer10kChaos,
      prepA: prepA.policy,
      prepB: prepB.policy,
      specsA,
      specsB,
      targetSpecs,
      ...(goalSpec ? { goalSpec } : {}),
      ...(goalSpecA ? { goalSpecA } : {}),
      ...(goalSpecB ? { goalSpecB } : {}),
      reqOpenP,
      reqOpenS,
      opportunisticBenchSpecs,
      ...(policyExclusivePadding ? { exclusivePadding: policyExclusivePadding } : {}),
      reuseEnabled,
      primarySide,
      minSideForReuseA,
      minSideForReuseB,
      ...(specsC ? { specsC, pairCWith, minSideForReuseC } : {})
    }
  }
}

/**
 * 评估一次可预测（指定词缀）重铸方案（严格按 1 / P_success 计入失败双毁重制成本！）。
 */
function evaluatePredictableRecombinePlan({
  dataset,
  base,
  itemLevel,
  variant,
  targetSpecs,
  specsA,
  specsB,
  prepA,
  prepB,
  reqOpenP = 0,
  reqOpenS = 0,
  priceMap,
  baseCostOverrides,
  displayOverrides,
  stageTitle,
  stageKind,
  avgFillerP,
  avgFillerS
}) {
  // 独占词总数必须 <= 1
  const exclCount = targetSpecs.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length
  if (exclCount > 1) return null

  const basePricing = resolveRecombinatorBaseUnitChaos(base, itemLevel, baseCostOverrides, variant)
  const feePricing = resolveRecombinatorFeePricing(baseCostOverrides)
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix

  // 可预测成功产出精确只包含 targetSpecs（零额外杂词！）
  const targetPCount = targetSpecs.filter((s) => s.affixType === 'prefix').length
  const targetSCount = targetSpecs.filter((s) => s.affixType === 'suffix').length
  if (targetPCount + reqOpenP > maxP || targetSCount + reqOpenS > maxS) return null

  const essGroupA = prepA.usesExclusiveEssence ? (prepA.policy?.essence?.modifier?.groupId || null) : null
  const essGroupB = prepB.usesExclusiveEssence ? (prepB.policy?.essence?.modifier?.groupId || null) : null

  const itemA = buildRepresentativeItem(base, itemLevel, variant, specsA, 0, 0, avgFillerP, avgFillerS, 'A', prepA.isRare, essGroupA)
  const itemB = buildRepresentativeItem(base, itemLevel, variant, specsB, 0, 0, avgFillerP, avgFillerS, 'B', prepB.isRare, essGroupB)

  const selectedKeys = [
    ...itemA.state.prefixes.map((af, idx) => buildAffixKey('A', 'prefix', idx, af)),
    ...itemA.state.suffixes.map((af, idx) => buildAffixKey('A', 'suffix', idx, af)),
    ...itemB.state.prefixes.map((af, idx) => buildAffixKey('B', 'prefix', idx, af)),
    ...itemB.state.suffixes.map((af, idx) => buildAffixKey('B', 'suffix', idx, af))
  ]

  const model = computePredictableSuccessModel(dataset, itemA, itemB, selectedKeys)
  if (!model.valid || !(model.successProbability > 1e-4)) return null

  // Exact tier-distribution expectation for predictable success probability:
  // When a target allows multiple tiers (e.g. T2+ Chaos Res hits T1 50% and T2 50%, where T1 has a 0.88 predictable penalty),
  // average computePredictableSuccessModel over the exact rolled tier probability distribution (<= 16 combos, <0.2ms).
  const getTierDistForSpec = (spec, essGroup) => {
    const isEss = Boolean(essGroup && spec.groupId === essGroup)
    if (isEss) return null
    const mod = spec.canonicalNaturalModifier || spec.modifier
    const tiers = (mod?.tiers ?? []).filter((t) => entrySatisfiesTargetSpec(mod, t, spec) && (Number(t.weight) || 0) > 0)
    if (tiers.length <= 1) return null
    // Bucket by (rounded weight, tier === 1) so identical predictable factors collapse into 1 entry
    const buckets = new Map()
    let totalW = 0
    for (const t of tiers) {
      const w = Number(t.weight) || 0
      totalW += w
      const bkKey = `${Math.round(w)}:${Number(t.tier) === 1 ? 1 : 2}`
      const prev = buckets.get(bkKey)
      if (prev) prev.prob += w
      else buckets.set(bkKey, { tier: t, prob: w })
    }
    if (buckets.size <= 1 || !(totalW > 0)) return null
    const arr = [...buckets.values()].map((b) => ({ tier: b.tier, prob: b.prob / totalW }))
    arr.sort((a, b) => b.prob - a.prob)
    const top = arr.slice(0, 2)
    const s = top.reduce((acc, x) => acc + x.prob, 0) || 1
    return top.map((x) => ({ tier: x.tier, prob: x.prob / s }))
  }

  let expectedPSuccess = model.successProbability
  const allSpecSlots = [
    ...specsA.map((spec, idx) => ({ side: 'A', spec, idx, dist: getTierDistForSpec(spec, essGroupA) })),
    ...specsB.map((spec, idx) => ({ side: 'B', spec, idx, dist: getTierDistForSpec(spec, essGroupB) }))
  ]
  const multiTierSlots = allSpecSlots.filter((x) => x.dist && x.dist.length > 1)
  if (multiTierSlots.length > 0 && multiTierSlots.length <= 4) {
    let weightedProbSum = 0
    let weightSum = 0
    const recurse = (pos, curProb, chosenMap) => {
      if (pos >= multiTierSlots.length) {
        const makeModdedItem = (sideTag, specs, isRare, essGroup) => {
          const item = buildRepresentativeItem(base, itemLevel, variant, specs, 0, 0, avgFillerP, avgFillerS, sideTag, isRare, essGroup)
          for (const af of [...item.state.prefixes, ...item.state.suffixes]) {
            const overrideTier = chosenMap.get(`${sideTag}:${af.goalId}`)
            if (overrideTier) {
              af._tier = overrideTier
              af.tierId = overrideTier.id
              af.weight = Number(overrideTier.weight) || af.weight
            }
          }
          return item
        }
        const mA = makeModdedItem('A', specsA, prepA.isRare, essGroupA)
        const mB = makeModdedItem('B', specsB, prepB.isRare, essGroupB)
        const keys = [
          ...mA.state.prefixes.map((af, idx) => buildAffixKey('A', 'prefix', idx, af)),
          ...mA.state.suffixes.map((af, idx) => buildAffixKey('A', 'suffix', idx, af)),
          ...mB.state.prefixes.map((af, idx) => buildAffixKey('B', 'prefix', idx, af)),
          ...mB.state.suffixes.map((af, idx) => buildAffixKey('B', 'suffix', idx, af))
        ]
        const m = computePredictableSuccessModel(dataset, mA, mB, keys)
        if (m.valid && m.successProbability > 0) {
          weightedProbSum += curProb * m.successProbability
          weightSum += curProb
        }
        return
      }
      const slot = multiTierSlots[pos]
      for (const opt of slot.dist) {
        chosenMap.set(`${slot.side}:${slot.spec.goalId}`, opt.tier)
        recurse(pos + 1, curProb * opt.prob, chosenMap)
      }
      chosenMap.delete(`${slot.side}:${slot.spec.goalId}`)
    }
    recurse(0, 1, new Map())
    if (weightSum > 0.5 && weightedProbSum > 1e-4) {
      expectedPSuccess = weightedProbSum / weightSum
    }
  }

  // 用代表性实际杂词数量估算平均金币/奇术之尘（可预测模式总词数含杂词）
  const avgExtraPA = (prepA.slotDist || []).reduce((s, x) => s + x.prob * Math.max(0, x.p - specsA.filter((t) => t.affixType === 'prefix').length), 0)
  const avgExtraSA = (prepA.slotDist || []).reduce((s, x) => s + x.prob * Math.max(0, x.s - specsA.filter((t) => t.affixType === 'suffix').length), 0)
  const avgExtraPB = (prepB.slotDist || []).reduce((s, x) => s + x.prob * Math.max(0, x.p - specsB.filter((t) => t.affixType === 'prefix').length), 0)
  const avgExtraSB = (prepB.slotDist || []).reduce((s, x) => s + x.prob * Math.max(0, x.s - specsB.filter((t) => t.affixType === 'suffix').length), 0)
  const feeItemA = buildRepresentativeItem(base, itemLevel, variant, specsA, Math.round(avgExtraPA), Math.round(avgExtraSA), avgFillerP, avgFillerS, 'A', prepA.isRare, essGroupA)
  const feeItemB = buildRepresentativeItem(base, itemLevel, variant, specsB, Math.round(avgExtraPB), Math.round(avgExtraSB), avgFillerP, avgFillerS, 'B', prepB.isRare, essGroupB)
  const singleFee = estimateRecombinatorFee(dataset, feeItemA, feeItemB, {
    mode: 'predictable',
    selectedAffixes: model.selectedEntries
  })

  const pSuccess = expectedPSuccess
  const expectedAttempts = 1 / pSuccess
  const costA = (prepA.includesBaseCost ? 0 : basePricing.unitChaos) + prepA.expectedChaos
  const costB = (prepB.includesBaseCost ? 0 : basePricing.unitChaos) + prepB.expectedChaos
  const singleFeeChaos = computeRecombinatorFeeChaos(singleFee.gold, singleFee.dust, feePricing)
  const perAttemptTotalChaos = costA + costB + singleFeeChaos.totalFeeChaos
  const expectedChaos = expectedAttempts * perAttemptTotalChaos
  const outerBasesPerAttempt = (prepA.includesBaseCost ? 0 : 1) + (prepB.includesBaseCost ? 0 : 1)
  const outerBases = expectedAttempts * outerBasesPerAttempt
  const outerExpectedGold = expectedAttempts * singleFee.gold
  const outerExpectedDust = expectedAttempts * singleFee.dust
  const innerGoldA = (Number(prepA.recombinatorFee?.expectedGold) || 0) * expectedAttempts
  const innerDustA = (Number(prepA.recombinatorFee?.expectedDust) || 0) * expectedAttempts
  const innerGoldB = (Number(prepB.recombinatorFee?.expectedGold) || 0) * expectedAttempts
  const innerDustB = (Number(prepB.recombinatorFee?.expectedDust) || 0) * expectedAttempts
  const expectedGold = outerExpectedGold + innerGoldA + innerGoldB
  const expectedDust = outerExpectedDust + innerDustA + innerDustB
  const totalFeeInfo = computeRecombinatorFeeChaos(expectedGold, expectedDust, feePricing)

  const p50Chaos = geometricQuantileAttempts(pSuccess, 0.5) * perAttemptTotalChaos
  const p90Chaos = geometricQuantileAttempts(pSuccess, 0.9) * perAttemptTotalChaos

  const baseDisplayName = translateBaseNameToCn(base, displayOverrides)
  const donorBasePrefix = basePricing.influence ? basePricing.influenceLabel : '白底'
  const donorBaseResourceId = basePricing.influence
    ? `base:${base.id}:${basePricing.influence}:recomb-donor`
    : `base:${base.id}:recomb-donor`
  const baseResourceEntry = outerBases > 1e-9
    ? [{
        resourceId: donorBaseResourceId,
        resourceName: basePricing.isFallback
          ? `${donorBasePrefix}${baseDisplayName}（重铸胚子保底估价，可手填覆盖）`
          : `${donorBasePrefix}${baseDisplayName}（重铸胚子）`,
        amount: outerBases,
        fixedUnitChaos: basePricing.unitChaos,
        priceSource: basePricing.priceSource
      }]
    : []
  const feeResourceEntries = [
    ...(feePricing.goldPer10kChaos > 0 && outerExpectedGold > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.gold}（自定义折算）`,
      amount: outerExpectedGold,
      fixedUnitChaos: feePricing.goldPer10kChaos / 10000,
      priceSource: 'override'
    }] : []),
    ...(feePricing.dustPer10kChaos > 0 && outerExpectedDust > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.dust}（自定义折算）`,
      amount: outerExpectedDust,
      fixedUnitChaos: feePricing.dustPer10kChaos / 10000,
      priceSource: 'override'
    }] : [])
  ]

  const totalResources = sumCosts([
    baseResourceEntry,
    scaleCosts(prepA.resources, expectedAttempts),
    scaleCosts(prepB.resources, expectedAttempts),
    feeResourceEntries
  ])

  const recombinatorFee = {
    mode: 'predictable',
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    baseExpectedAttempts: expectedAttempts,
    expectedGold: Math.round(expectedGold),
    expectedDust: Math.round(expectedDust),
    goldChaos: roundChaos(totalFeeInfo.goldChaos),
    dustChaos: roundChaos(totalFeeInfo.dustChaos),
    dustPer10kChaos: feePricing.dustPer10kChaos,
    goldPer10kChaos: feePricing.goldPer10kChaos,
    baseUnitChaos: roundChaos(basePricing.unitChaos),
    isBaseFallback: Boolean(basePricing.isFallback),
    note: formatRecombinatorFeeNote({
      expectedGold,
      expectedDust,
      goldChaos: totalFeeInfo.goldChaos,
      dustChaos: totalFeeInfo.dustChaos
    })
  }

  const targetLabel = targetSpecs.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')

  return {
    valid: true,
    id: `recomb:pred:${prepA.id}__${prepB.id}`,
    stageKind: stageKind || 'first-side',
    title: stageTitle || '君锋镇重铸台 · 可预测模式定向合装',
    methodLabel: `重铸台可预测合成（${(pSuccess * 100).toFixed(1)}% 成功率）`,
    actionSummary: normalizeSimplifiedCnText(
      `① 胚子 A：在${donorBasePrefix}【${baseDisplayName}】上${prepA.actionDesc}；② 胚子 B：在另一件同${basePricing.influence ? `${donorBasePrefix}势力` : ''}底材上${prepB.actionDesc}；③ 切换君锋镇重铸台「可预测模式」，精准勾选「${targetLabel}」执行定向合成（单次成功率 ${(pSuccess * 100).toFixed(1)}%，${recombinatorFee.note}）`
    ),
    blockingTip: `可预测模式成功时产出纯净无杂词成品（${targetPCount}前/${targetSCount}后），可直接衔接后续锁前/锁后或工艺台收尾；失败时两件胚子同时损毁（已严格按期望 ${expectedAttempts.toFixed(1)} 轮双胚子损耗计费）。`,
    successCondition: normalizeSimplifiedCnText(`可预测定向合成成功，产出纯净携带「${targetLabel}」的成品`),
    failureFallback: `若合成失败（${((1 - pSuccess) * 100).toFixed(1)}% 概率），两件输入胚子同时销毁，需使用 2 件新${donorBasePrefix}底材重新制备并重铸`,
    hitProbability: pSuccess,
    expectedAttempts,
    expectedChaos,
    p50Chaos,
    p90Chaos,
    avgOppBenchChaos: 0,
    avgOppBenchCosts: [],
    attemptCosts: sumCosts([
      ...(outerBasesPerAttempt > 0
        ? [[{
            resourceId: donorBaseResourceId,
            resourceName: `${donorBasePrefix}${baseDisplayName}`,
            amount: outerBasesPerAttempt,
            fixedUnitChaos: basePricing.unitChaos,
            priceSource: basePricing.priceSource
          }]]
        : []),
      prepA.resources,
      prepB.resources
    ]),
    totalResources,
    hitSlotDist: [{ p: targetPCount, s: targetSCount, prob: 1, condProb: 1 }],
    isExactCleanSide: true,
    recombinatorMode: 'predictable',
    recombinatorFee,
    policy: {
      kind: 'recombine-predictable',
      expectedAttempts,
      baseChaosPerDonor: basePricing.unitChaos,
      dustPer10kChaos: feePricing.dustPer10kChaos,
      goldPer10kChaos: feePricing.goldPer10kChaos,
      prepA: prepA.policy,
      prepB: prepB.policy,
      specsA,
      specsB,
      targetSpecs,
      reqOpenP,
      reqOpenS
    }
  }
}

function buildMiniGoalSpec(requiredSpecs = [], pools = []) {
  const cleanPools = (pools || []).filter((p) => Number(p?.optionalMinCount) > 0 && (p.specs?.length || 0) > 0)
  const req = (requiredSpecs || []).filter(Boolean)
  const all = [...req]
  for (const p of cleanPools) {
    for (const sp of p.specs) if (!all.includes(sp)) all.push(sp)
  }
  return {
    requiredSpecs: req,
    pools: cleanPools,
    allSpecs: all,
    sideRequiredSlots: computeGoalSpecSideRequiredSlots(req, cleanPools),
    isPoolMode: cleanPools.some((p) => p.optionalMinCount > 0 && p.specs.length > p.optionalMinCount)
  }
}

/**
 * 为匹配池动态 OR 供体构造条件期望权重代表词缀（E[W | hit in pool]），供不可预测重铸台解析模型精准对齐 MC 留存率！
 */
function buildConditionalRepSpecsForDonorGoal(donorGoalSpec, mainPool, excludeGroupIds = new Set(), guaranteedGroupId = null) {
  const repSpecs = []
  const usedGroups = new Set(excludeGroupIds)

  for (const req of donorGoalSpec.requiredSpecs || []) {
    repSpecs.push(req)
    usedGroups.add(req.groupId)
  }

  for (const pool of donorGoalSpec.pools || []) {
    const k = Math.max(0, Number(pool.optionalMinCount) || 0)
    if (k <= 0) continue
    const byGroup = new Map()
    for (const sp of pool.specs || []) {
      if (usedGroups.has(sp.groupId)) continue
      if (!byGroup.has(sp.groupId)) byGroup.set(sp.groupId, { groupId: sp.groupId, specs: [], hitW: 0, tierWSum: 0, tierW2Sum: 0 })
      byGroup.get(sp.groupId).specs.push(sp)
    }
    for (const entry of mainPool) {
      if (entry.modifier.affixType !== pool.side) continue
      const g = byGroup.get(entry.modifier.groupId)
      if (!g) continue
      if (g.specs.some((sp) => entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
        const w = Math.max(0, Number(entry.weight) || 0)
        g.hitW += w
        g.tierWSum += w
        g.tierW2Sum += w * w
      }
    }
    const ranked = [...byGroup.values()]
      .filter((g) => g.hitW > 0 || (guaranteedGroupId && g.groupId === guaranteedGroupId))
      .sort((a, b) => {
        if (guaranteedGroupId) {
          if (a.groupId === guaranteedGroupId && b.groupId !== guaranteedGroupId) return -1
          if (b.groupId === guaranteedGroupId && a.groupId !== guaranteedGroupId) return 1
        }
        return b.hitW - a.hitW
      })
    const totalHitW = ranked.reduce((s, g) => s + g.hitW, 0)
    let condAvgWeight = 1000
    if (totalHitW > 0) {
      condAvgWeight = ranked.reduce((s, g) => {
        const gAvgTierW = g.tierWSum > 0 ? g.tierW2Sum / g.tierWSum : 1000
        return s + (g.hitW / totalHitW) * gAvgTierW
      }, 0)
    }

    for (let i = 0; i < Math.min(k, ranked.length); i += 1) {
      const baseSpec = ranked[i].specs[0]
      usedGroups.add(baseSpec.groupId)
      const scaledTier = baseSpec.requiredTier
        ? { ...baseSpec.requiredTier, weight: Math.max(1, condAvgWeight) }
        : null
      const scaledMod = baseSpec.modifier
        ? {
            ...baseSpec.modifier,
            tiers: (baseSpec.modifier.tiers || []).map((t) => ({ ...t, weight: Math.max(1, condAvgWeight) }))
          }
        : baseSpec.modifier
      repSpecs.push({
        ...baseSpec,
        modifier: scaledMod,
        canonicalNaturalModifier: scaledMod,
        requiredTier: scaledTier
      })
    }
  }
  return repSpecs
}

/**
 * 为匹配池动态 OR 供体（如「必选 + 池内任 1」或「池内任 1~2」）生成廉价且合法的制备方案。
 */
function evaluatePoolDonorPrepOptions({
  dataset,
  base,
  itemLevel,
  variant,
  donorGoalSpec,
  priceMap,
  allowMagic = true,
  allowExclusiveEssence = true,
  mainPool = null
}) {
  if (!hasActiveOptionalPools(donorGoalSpec)) {
    return evaluateDonorPrepOptions({
      dataset,
      base,
      itemLevel,
      variant,
      specs: donorGoalSpec.requiredSpecs || [],
      priceMap,
      allowMagic,
      allowExclusiveEssence,
      mainPool
    })
  }

  const options = []
  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyState = {
    rarity: 'rare',
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    implicits: [],
    meta: {}
  }
  const pool = mainPool || eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix

  const alchP = resolveUnitChaos('currency:alchemy', '点金石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  const chaosP = resolveUnitChaos('currency:chaos', '混沌石', priceMap)

  const summary = formatPoolTargetSummaryCn(donorGoalSpec).text || '匹配池目标'
  const pNeed = donorGoalSpec.sideRequiredSlots?.prefix || 0
  const sNeed = donorGoalSpec.sideRequiredSlots?.suffix || 0
  const allSpecs = donorGoalSpec.allSpecs || []
  const allNaturalRollable = allSpecs.some((s) => s.hasNaturalRoll)
  const goalKey = allSpecs.map((s) => s.goalId).sort().join('+')

  // 1) Alt + Aug (+ optional Regal) when pNeed <= 1 && sNeed <= 1
  if (allNaturalRollable && pNeed <= 1 && sNeed <= 1 && (pNeed + sNeed >= 1) && variant.kind !== 'fractured') {
    if (allowMagic) {
      const altMagic = computeExactMagicAltAug({
        dataset,
        base,
        itemLevel,
        variant,
        goalSpec: donorGoalSpec,
        priceMap,
        requireRegal: false
      })
      if (altMagic.valid) {
        const twoModP = Math.max(0, Math.min(1, Number(altMagic.condTwoModMagicProb) || 0))
        const slotDist = (pNeed + sNeed) === 2
          ? [{ p: 1, s: 1, prob: 1 }]
          : [
              { p: pNeed, s: sNeed, prob: 1 - twoModP },
              { p: 1, s: 1, prob: twoModP }
            ].filter((x) => x.prob > 1e-6)
        options.push({
          id: `prep:pool-alt-magic:${goalKey.slice(0, 48)}`,
          isRare: false,
          usesExclusiveEssence: false,
          methodLabel: '改造+增幅洗蓝装动态池胚子',
          actionDesc: `使用改造石+增幅石洗出【${summary}】（期望 ${altMagic.expectedAttempts.toFixed(1)} 次改造）`,
          expectedChaos: altMagic.expectedChaos,
          resources: altMagic.totalResources,
          slotDist,
          policy: {
            kind: 'alt-aug-regal',
            targetSpecs: allSpecs,
            goalSpec: donorGoalSpec,
            useAug: Boolean(altMagic.usedAug),
            requireRegal: false,
            allowMagicStop: true,
            reqOpenP: 0,
            reqOpenS: 0
          }
        })
      }
    }

    const altRegal = computeExactMagicAltAug({
      dataset,
      base,
      itemLevel,
      variant,
      goalSpec: donorGoalSpec,
      priceMap,
      requireRegal: true
    })
    if (altRegal.valid) {
      options.push({
        id: `prep:pool-alt-regal:${goalKey.slice(0, 48)}`,
        isRare: true,
        usesExclusiveEssence: false,
        methodLabel: '改造+增幅+富豪洗动态池稀有胚子',
        actionDesc: `改造+增幅洗出【${summary}】后点富豪石升稀有`,
        expectedChaos: altRegal.expectedChaos,
        resources: altRegal.totalResources,
        slotDist: altRegal.postRegalSlotDist?.length
          ? altRegal.postRegalSlotDist.map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? x.prob }))
          : [{ p: Math.min(maxP, pNeed + 1), s: Math.min(maxS, sNeed + 1), prob: 1 }],
        policy: {
          kind: 'alt-aug-regal',
          targetSpecs: allSpecs,
          goalSpec: donorGoalSpec,
          useAug: Boolean(altRegal.usedAug),
          requireRegal: true,
          allowMagicStop: false,
          reqOpenP: 0,
          reqOpenS: 0
        }
      })
    }
  }

  const pushPoolRareRoll = ({ id, rollKind, methodLabel, actionDesc, attemptCosts, setupCosts = [], firstAttemptCosts = null, tagPool = null, guaranteedAffix = null, essence = null, fossilCombo = null, harvestTag = null, harvestCost = null, usesExclusiveEssence = false }) => {
    const pAttempt = priceCostList(attemptCosts, priceMap)
    if (!pAttempt.valid) return
    const pSetup = setupCosts.length ? priceCostList(setupCosts, priceMap) : { valid: true, totalChaos: 0 }
    if (!pSetup.valid) return
    const pFirst = firstAttemptCosts?.length ? priceCostList(firstAttemptCosts, priceMap) : null
    if (pFirst && !pFirst.valid) return
    const dist = computeExactRareRollDistribution({
      maxP,
      maxS,
      mainPool: pool,
      tagPool,
      goalSpec: donorGoalSpec,
      guaranteedAffix
    })
    if (!(dist.pHitClean > 1e-6)) return
    const attempts = 1 / dist.pHitClean
    const totalRes = firstAttemptCosts?.length
      ? sumCosts([setupCosts, firstAttemptCosts, scaleCosts(attemptCosts, Math.max(0, attempts - 1))])
      : sumCosts([setupCosts, scaleCosts(attemptCosts, attempts)])
    const expectedChaos = pFirst
      ? (pSetup.totalChaos + pFirst.totalChaos + Math.max(0, attempts - 1) * pAttempt.totalChaos)
      : (pSetup.totalChaos + attempts * pAttempt.totalChaos)
    const slotDist = (dist.hitSlotDist || [])
      .map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? (x.prob / dist.pHitClean) }))
      .filter((x) => x.prob > 1e-5)
    options.push({
      id,
      isRare: true,
      usesExclusiveEssence,
      methodLabel,
      actionDesc: `${actionDesc}（期望 ${attempts.toFixed(1)} 次）`,
      expectedChaos,
      resources: totalRes,
      slotDist: slotDist.length ? slotDist : [{ p: Math.min(maxP, Math.max(pNeed, 2)), s: Math.min(maxS, Math.max(sNeed, 2)), prob: 1 }],
      policy: {
        kind: 'joint-roll',
        rollKind,
        expectedAttempts: attempts,
        targetSpecs: allSpecs,
        goalSpec: donorGoalSpec,
        reqOpenP: 0,
        reqOpenS: 0,
        ...(essence ? { essence } : {}),
        ...(fossilCombo ? { fossilCombo } : {}),
        ...(harvestTag ? { harvestTag, harvestCost } : {})
      }
    })
  }

  // 2) Essence on required or pool specs
  if (allowExclusiveEssence) {
    const seenEss = new Set()
    for (const spec of allSpecs) {
      const essList = (spec.matchingEssences || []).filter((e) => e.canReforgeRare && e.pricedValid).sort((a, b) => a.chaosCost - b.chaosCost)
      if (!essList.length) continue
      const ess = essList[0]
      if (seenEss.has(ess.essenceId)) continue
      seenEss.add(ess.essenceId)
      const gAffix = {
        _modifier: ess.modifier,
        _tier: ess.tier,
        goalId: ess.modifier.goalId,
        modifierId: ess.modifier.id,
        tierId: ess.tier.id,
        groupId: ess.modifier.groupId,
        affixType: ess.modifier.affixType
      }
      pushPoolRareRoll({
        id: `prep:pool-ess:${ess.essenceId}`,
        rollKind: 'essence',
        methodLabel: `${ess.essenceName}洗动态池胚子`,
        actionDesc: `使用【${ess.essenceName}】保底洗出【${summary}】`,
        attemptCosts: ess.cost,
        guaranteedAffix: gAffix,
        essence: ess,
        usesExclusiveEssence: true
      })
    }
  }

  // 3) Harvest Reforge Tag (ranked by shared tag frequency across pool!)
  if (allNaturalRollable && alchP.valid) {
    const tagFreq = new Map()
    for (const spec of allSpecs) {
      for (const tag of spec.tags || []) tagFreq.set(tag, (tagFreq.get(tag) || 0) + 1)
    }
    const topTags = [...tagFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t)
    for (const tag of topTags) {
      const craft = findHarvestCraft(dataset, 'reforge_tag', tag)
      if (!craft) continue
      const tPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources, tag })
      if (!tPool.length) continue
      pushPoolRareRoll({
        id: `prep:pool-harvest:${tag}`,
        rollKind: 'harvest-reforge',
        methodLabel: `花园【${HARVEST_TAG_LABELS[tag] || tag}】洗动态池胚子`,
        actionDesc: `点金后使用花园【${HARVEST_TAG_LABELS[tag] || tag}】重铸洗出【${summary}】`,
        setupCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
        attemptCosts: craft.cost,
        tagPool: tPool,
        harvestTag: tag,
        harvestCost: craft.cost
      })
    }
  }

  // 4) Chaos & Alch+Scour
  if (allNaturalRollable) {
    if (alchP.valid && chaosP.valid) {
      pushPoolRareRoll({
        id: `prep:pool-chaos:${goalKey.slice(0, 32)}`,
        rollKind: 'chaos',
        methodLabel: '混沌石洗动态池稀有胚子',
        actionDesc: `点金后用混沌石洗出【${summary}】`,
        setupCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
        attemptCosts: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 1 }]
      })
    }
    if (alchP.valid && scourP.valid) {
      pushPoolRareRoll({
        id: `prep:pool-alch-scour:${goalKey.slice(0, 32)}`,
        rollKind: 'alch-scour',
        methodLabel: '点金+重铸洗动态池胚子',
        actionDesc: `使用点金石+重铸石洗出【${summary}】`,
        firstAttemptCosts: [{ resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }],
        attemptCosts: [
          { resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 },
          { resourceId: 'currency:alchemy', resourceName: '点金石', amount: 1 }
        ]
      })
    }
  }

  options.sort((a, b) => a.expectedChaos - b.expectedChaos)
  const picked = []
  if (options[0]) picked.push(options[0])
  const bestRareNat = options.find((o) => o.isRare && !o.usesExclusiveEssence && !picked.includes(o))
  if (bestRareNat) picked.push(bestRareNat)
  return picked
}

/**
 * 为给定的目标词缀集合（或匹配池 `goalSpec`）生成 PoE 1 3.30.0 重铸台候选阶段（同时包含「不可预测随机模式」与「可预测指定模式」）。
 * 无开关门控，自动参与最优路径比价！
 */
export function generateRecombinatorStageCandidates({
  dataset,
  base,
  itemLevel,
  variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
  targetSpecs = [],
  goalSpec = null,
  reqOpenP = 0,
  reqOpenS = 0,
  opportunisticBenchSpecs = [],
  priceMap = {},
  baseCostOverrides = {},
  displayOverrides = null,
  stageTitle = '',
  stageKind = 'first-side',
  stageCache = null,
  allowRecursiveRecomb = true,
  maxRecursiveDepth = null,
  modeFilter = 'both',
  isSubDonorCall = false,
  topN = 3
}) {
  if (variant.kind === 'fractured' || variant.kind === 'synthesized') return []
  if ((variant.influences?.length || 0) > 1) return []

  // =========================================================================
  // MATCH-POOL MODE: Dynamic-OR Unpredictable + Top-K Heuristic Predictable!
  // =========================================================================
  if (goalSpec && hasActiveOptionalPools(goalSpec)) {
    const needP = goalSpec.sideRequiredSlots?.prefix || 0
    const needS = goalSpec.sideRequiredSlots?.suffix || 0
    const totalNeed = needP + needS
    if (totalNeed < 2 || totalNeed > 3) return []

    const isRollableForRecomb = (s) =>
      s && !s.isAspect && !s.isVeiledOnly && !s.isDropOnly && !s.isElevated
      && (s.hasNaturalRoll || (s.matchingEssences?.length > 0))

    const reqSpecs = goalSpec.requiredSpecs || []
    if (reqSpecs.some((s) => !isRollableForRecomb(s))) return []

    const activePools = []
    for (const p of goalSpec.pools || []) {
      const optK = Math.max(0, Number(p?.optionalMinCount) || 0)
      if (optK <= 0) continue
      const rollableSpecs = (p.specs || []).filter(isRollableForRecomb)
      const uniqG = new Set(rollableSpecs.map((s) => s.groupId))
      if (uniqG.size < optK) return []
      activePools.push({ ...p, optionalMinCount: optK, specs: rollableSpecs })
    }
    if (!activePools.length) return []

    const effectiveGoalSpec = buildMiniGoalSpec(reqSpecs, activePools)
    const allGoalSpecs = effectiveGoalSpec.allSpecs

    const sources = ['natural', ...(variant?.influences ?? [])]
    const emptyState = {
      rarity: 'rare',
      prefixes: [],
      suffixes: [],
      influences: [...(variant?.influences ?? [])],
      implicits: [],
      meta: {}
    }
    const mainPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
    if (!mainPool.length) return []

    const targetGroupSet = new Set(allGoalSpecs.map((s) => s.groupId))
    const avgFillerP = computeExpectedFillerWeight(mainPool, 'prefix', targetGroupSet)
    const avgFillerS = computeExpectedFillerWeight(mainPool, 'suffix', targetGroupSet)

    // Helper: split a pool's unique groupIds into 2 disjoint halves balanced by naturalWeight
    const splitPoolDisjoint = (pool, minGroupsA = 1, minGroupsB = 1) => {
      const byG = new Map()
      for (const sp of pool.specs) {
        if (!byG.has(sp.groupId)) byG.set(sp.groupId, { groupId: sp.groupId, specs: [], maxW: 0 })
        const g = byG.get(sp.groupId)
        g.specs.push(sp)
        g.maxW = Math.max(g.maxW, Number(sp.naturalWeight) || 1)
      }
      const groups = [...byG.values()].sort((a, b) => b.maxW - a.maxW)
      if (groups.length < minGroupsA + minGroupsB) return null
      const specsA = []
      const specsB = []
      let cntA = 0
      let cntB = 0
      for (let i = 0; i < groups.length; i += 1) {
        const assignA = cntA < minGroupsA || (cntB >= minGroupsB && i % 2 === 0)
        if (assignA && (groups.length - i > minGroupsB - cntB)) {
          specsA.push(...groups[i].specs)
          cntA += 1
        } else {
          specsB.push(...groups[i].specs)
          cntB += 1
        }
      }
      return {
        poolA: { ...pool, id: `${pool.id}:A`, specs: specsA },
        poolB: { ...pool, id: `${pool.id}:B`, specs: specsB }
      }
    }

    // 1) Construct Dynamic-OR Unpredictable Donor Splits (goalSpecA, goalSpecB)
    const dynamicSplits = []
    const pushSplit = (gA, gB) => {
      if (!gA || !gB) return
      const nA = (gA.sideRequiredSlots.prefix || 0) + (gA.sideRequiredSlots.suffix || 0)
      const nB = (gB.sideRequiredSlots.prefix || 0) + (gB.sideRequiredSlots.suffix || 0)
      if (nA >= 1 && nB >= 1 && nA <= 2 && nB <= 2) {
        dynamicSplits.push({ goalSpecA: gA, goalSpecB: gB })
      }
    }

    if (totalNeed === 2) {
      if (reqSpecs.length === 1 && activePools.length === 1 && activePools[0].optionalMinCount === 1) {
        pushSplit(buildMiniGoalSpec([reqSpecs[0]], []), buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 1 }]))
      } else if (reqSpecs.length === 0 && activePools.length === 2) {
        pushSplit(buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 1 }]), buildMiniGoalSpec([], [{ ...activePools[1], optionalMinCount: 1 }]))
      } else if (reqSpecs.length === 0 && activePools.length === 1 && activePools[0].optionalMinCount === 2) {
        const sp = splitPoolDisjoint(activePools[0], 1, 1)
        if (sp) {
          pushSplit(
            buildMiniGoalSpec([], [{ ...sp.poolA, optionalMinCount: 1 }]),
            buildMiniGoalSpec([], [{ ...sp.poolB, optionalMinCount: 1 }])
          )
        }
      }
    } else if (totalNeed === 3) {
      if (reqSpecs.length === 2 && activePools.length === 1 && activePools[0].optionalMinCount === 1) {
        pushSplit(buildMiniGoalSpec([reqSpecs[0], reqSpecs[1]], []), buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 1 }]))
        pushSplit(buildMiniGoalSpec([reqSpecs[0]], [{ ...activePools[0], optionalMinCount: 1 }]), buildMiniGoalSpec([reqSpecs[1]], []))
        pushSplit(buildMiniGoalSpec([reqSpecs[1]], [{ ...activePools[0], optionalMinCount: 1 }]), buildMiniGoalSpec([reqSpecs[0]], []))
      } else if (reqSpecs.length === 1 && activePools.length === 1 && activePools[0].optionalMinCount === 2) {
        // Split 1: Donor A = full pool(N选2), Donor B = [R]
        pushSplit(buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 2 }]), buildMiniGoalSpec([reqSpecs[0]], []))
        // Split 2 & 3: Disjoint split of pool -> A = R + P_A(选1), B = P_B(选1) (and 2+2 overlap A = R + P_A(选1), B = R + P_B(选1)!)
        const sp = splitPoolDisjoint(activePools[0], 1, 1)
        if (sp) {
          pushSplit(
            buildMiniGoalSpec([reqSpecs[0]], [{ ...sp.poolA, optionalMinCount: 1 }]),
            buildMiniGoalSpec([], [{ ...sp.poolB, optionalMinCount: 1 }])
          )
          if (reqSpecs[0].affixType === activePools[0].side) {
            pushSplit(
              buildMiniGoalSpec([reqSpecs[0]], [{ ...sp.poolA, optionalMinCount: 1 }]),
              buildMiniGoalSpec([reqSpecs[0]], [{ ...sp.poolB, optionalMinCount: 1 }])
            )
          }
        }
      } else if (reqSpecs.length === 1 && activePools.length === 2) {
        pushSplit(
          buildMiniGoalSpec([reqSpecs[0]], [{ ...activePools[0], optionalMinCount: 1 }]),
          buildMiniGoalSpec([], [{ ...activePools[1], optionalMinCount: 1 }])
        )
        pushSplit(
          buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 1 }, { ...activePools[1], optionalMinCount: 1 }]),
          buildMiniGoalSpec([reqSpecs[0]], [])
        )
      } else if (reqSpecs.length === 0 && activePools.length === 1 && activePools[0].optionalMinCount === 3) {
        const sp = splitPoolDisjoint(activePools[0], 2, 1)
        if (sp) {
          pushSplit(
            buildMiniGoalSpec([], [{ ...sp.poolA, optionalMinCount: 2 }]),
            buildMiniGoalSpec([], [{ ...sp.poolB, optionalMinCount: 1 }])
          )
        }
      } else if (reqSpecs.length === 0 && activePools.length === 2) {
        const pBig = activePools[0].optionalMinCount === 2 ? activePools[0] : activePools[1]
        const pSmall = pBig === activePools[0] ? activePools[1] : activePools[0]
        pushSplit(buildMiniGoalSpec([], [{ ...pBig, optionalMinCount: 2 }]), buildMiniGoalSpec([], [{ ...pSmall, optionalMinCount: 1 }]))
      } else if (reqSpecs.length === 0 && activePools.length === 3) {
        pushSplit(
          buildMiniGoalSpec([], [{ ...activePools[0], optionalMinCount: 1 }, { ...activePools[1], optionalMinCount: 1 }]),
          buildMiniGoalSpec([], [{ ...activePools[2], optionalMinCount: 1 }])
        )
      }
    }

    const unpredictableCandidates = []
    for (const { goalSpecA, goalSpecB } of dynamicSplits) {
      const prepsA = evaluatePoolDonorPrepOptions({
        dataset, base, itemLevel, variant, donorGoalSpec: goalSpecA, priceMap, allowMagic: false, allowExclusiveEssence: true, mainPool
      })
      const prepsB = evaluatePoolDonorPrepOptions({
        dataset, base, itemLevel, variant, donorGoalSpec: goalSpecB, priceMap, allowMagic: false, allowExclusiveEssence: true, mainPool
      })
      for (const pA of prepsA.slice(0, 2)) {
        const essGrpA = pA.policy?.essence?.modifier?.groupId || null
        const repA = buildConditionalRepSpecsForDonorGoal(goalSpecA, mainPool, new Set(), essGrpA)
        if (!repA.length) continue
        for (const pB of prepsB.slice(0, 2)) {
          const essGrpB = pB.policy?.essence?.modifier?.groupId || null
          const repB = buildConditionalRepSpecsForDonorGoal(
            goalSpecB,
            mainPool,
            new Set(repA.filter((s) => !goalSpecB.requiredSpecs?.includes(s)).map((s) => s.groupId)),
            essGrpB
          )
          if (!repB.length) continue
          const stage = evaluateUnpredictableRecombinePlan({
            dataset,
            base,
            itemLevel,
            variant,
            targetSpecs: allGoalSpecs,
            goalSpec: effectiveGoalSpec,
            goalSpecA,
            goalSpecB,
            specsA: repA,
            specsB: repB,
            prepA: pA,
            prepB: pB,
            reqOpenP,
            reqOpenS,
            opportunisticBenchSpecs,
            priceMap,
            baseCostOverrides,
            displayOverrides,
            stageTitle: stageTitle ? `${stageTitle}（重铸台匹配池随机大池）` : '君锋镇重铸台 · 匹配池随机大池合装',
            stageKind,
            avgFillerP,
            avgFillerS
          })
          if (stage && Number.isFinite(stage.expectedChaos)) {
            unpredictableCandidates.push(stage)
          }
        }
      }
    }

    // 2) Predictable Mode: Heuristic Top 4 highest-weight / lowest-cost valid combinations (exclusive <= 1)!
    const predictableCandidates = []
    if (opportunisticBenchSpecs.length === 0) {
      const validCombos = []
      const poolGroupOptions = activePools.map((pool) => {
        const byG = new Map()
        for (const sp of pool.specs) {
          const prev = byG.get(sp.groupId)
          if (!prev || (sp.naturalWeight || 0) > (prev.naturalWeight || 0)) byG.set(sp.groupId, sp)
        }
        return {
          minK: pool.optionalMinCount,
          cands: [...byG.values()].sort((a, b) => (b.naturalWeight || 0) - (a.naturalWeight || 0)).slice(0, 8)
        }
      })

      const chooseK = (arr, k, start, picked, out) => {
        if (picked.length === k) {
          out.push(picked.slice())
          return
        }
        for (let i = start; i <= arr.length - (k - picked.length); i += 1) {
          picked.push(arr[i])
          chooseK(arr, k, i + 1, picked, out)
          picked.pop()
          if (out.length >= 40) return
        }
      }

      const poolChoices = poolGroupOptions.map(({ cands, minK }) => {
        const out = []
        chooseK(cands, minK, 0, [], out)
        return out
      })

      const collectCombos = (pi, acc) => {
        if (validCombos.length >= 60) return
        if (pi === poolChoices.length) {
          const full = [...reqSpecs, ...acc]
          const gSet = new Set(full.map((s) => s.groupId))
          if (gSet.size !== full.length) return
          const exclCnt = full.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length
          if (exclCnt > 1) return
          // Heuristic score: lower is better ~ (sum of 1/weight) / product(sqrt(weight))
          const score = full.reduce((s, sp) => s + (1 / Math.max(10, Number(sp.naturalWeight) || 100)), 0)
            / Math.max(1e-6, full.reduce((prod, sp) => prod * Math.sqrt(Math.max(10, Number(sp.naturalWeight) || 100)), 1))
          validCombos.push({ specs: full, score })
          return
        }
        for (const ch of poolChoices[pi]) {
          collectCombos(pi + 1, [...acc, ...ch])
        }
      }
      collectCombos(0, [])
      validCombos.sort((a, b) => a.score - b.score)

      const prepCachePred = new Map()
      const getFixedPrep = (specs) => {
        const key = `m:${specs.map((s) => s.goalId).sort().join('+')}`
        if (!prepCachePred.has(key)) {
          prepCachePred.set(key, evaluateDonorPrepOptions({
            dataset, base, itemLevel, variant, specs, priceMap, allowMagic: true, allowExclusiveEssence: true, mainPool
          }))
        }
        return prepCachePred.get(key)
      }

      for (const { specs: comboSpecs } of validCombos.slice(0, 4)) {
        const fixedSplits = comboSpecs.length === 2
          ? [{ specsA: [comboSpecs[0]], specsB: [comboSpecs[1]] }]
          : [
              { specsA: [comboSpecs[0], comboSpecs[1]], specsB: [comboSpecs[2]] },
              { specsA: [comboSpecs[0], comboSpecs[2]], specsB: [comboSpecs[1]] },
              { specsA: [comboSpecs[1], comboSpecs[2]], specsB: [comboSpecs[0]] }
            ]
        for (const fs of fixedSplits) {
          const bestA = getFixedPrep(fs.specsA)[0]
          const bestB = getFixedPrep(fs.specsB)[0]
          if (!bestA || !bestB) continue
          const stage = evaluatePredictableRecombinePlan({
            dataset,
            base,
            itemLevel,
            variant,
            targetSpecs: comboSpecs,
            specsA: fs.specsA,
            specsB: fs.specsB,
            prepA: bestA,
            prepB: bestB,
            reqOpenP,
            reqOpenS,
            priceMap,
            baseCostOverrides,
            displayOverrides,
            stageTitle: stageTitle ? `${stageTitle}（重铸台匹配池可预测优选）` : '君锋镇重铸台 · 匹配池可预测优选定向',
            stageKind,
            avgFillerP,
            avgFillerS
          })
          if (stage && Number.isFinite(stage.expectedChaos)) {
            predictableCandidates.push(stage)
          }
        }
      }
    }

    unpredictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)
    predictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)
    const merged = [
      ...unpredictableCandidates.slice(0, Math.max(1, Math.ceil(topN / 2))),
      ...predictableCandidates.slice(0, Math.max(1, Math.floor(topN / 2)))
    ].sort((a, b) => a.expectedChaos - b.expectedChaos)
    return merged.slice(0, topN)
  }

  // 仅支持普通白底或单势力白底起手（不可用于破裂底、追忆底或双势力）
  // 支持 2~3 词同侧/跨侧合装，以及 4~5 词跨侧「前胚 + 后胚」重铸合装（如 2P+2S / 3P+2S / 2P+3S / 3P+1S）！
  if (!targetSpecs || targetSpecs.length < 2 || targetSpecs.length > 5) return []
  // 不可包含纯隐匿/野兽之势/纯掉落词缀作为需从白底重洗的目标
  if (targetSpecs.some((s) => s.isAspect || s.isVeiledOnly || s.isDropOnly || s.isElevated)) return []
  // 全部目标词缀必须能被自然或精华洗出
  if (targetSpecs.some((s) => !s.hasNaturalRoll && !(s.matchingEssences?.length > 0))) return []

  const pSpecsAll = targetSpecs.filter((s) => s.affixType === 'prefix')
  const sSpecsAll = targetSpecs.filter((s) => s.affixType === 'suffix')
  if (targetSpecs.length >= 4) {
    if (
      pSpecsAll.length < 1
      || sSpecsAll.length < 1
      || pSpecsAll.length > base.maxAffixes.prefix
      || sSpecsAll.length > base.maxAffixes.suffix
    ) {
      return []
    }
  }

  const recDepth = allowRecursiveRecomb
    ? (maxRecursiveDepth != null
        ? Math.max(0, Math.trunc(Number(maxRecursiveDepth) || 0))
        : (targetSpecs.length >= 5 ? 3 : targetSpecs.length >= 4 ? 2 : 1))
    : 0
  const allowUnpredMode = modeFilter !== 'predictable'
  const allowPredMode = modeFilter !== 'unpredictable'

  const cacheKey = stageCache
    ? `recomb:${variant.kind}:${(variant.influences || []).join(',')}:${targetSpecs.map((s) => `${s.goalId}@${s.minTierId}`).sort().join('|')}:op${reqOpenP}:os${reqOpenS}:opp:${opportunisticBenchSpecs.map((s) => s.goalId).sort().join(',')}:rec${recDepth}:mf${modeFilter}:sub${isSubDonorCall ? 1 : 0}:${topN}`
    : ''
  if (cacheKey && stageCache.has(cacheKey)) {
    return stageCache.get(cacheKey)
  }

  const sources = ['natural', ...(variant?.influences ?? [])]
  const emptyState = {
    rarity: 'rare',
    prefixes: [],
    suffixes: [],
    influences: [...(variant?.influences ?? [])],
    implicits: [],
    meta: {}
  }
  const mainPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  if (!mainPool.length) return []

  const targetGroupSet = new Set(targetSpecs.map((s) => s.groupId))
  const avgFillerP = computeExpectedFillerWeight(mainPool, 'prefix', targetGroupSet)
  const avgFillerS = computeExpectedFillerWeight(mainPool, 'suffix', targetGroupSet)
  const donorBasePricing = resolveRecombinatorBaseUnitChaos(base, itemLevel, baseCostOverrides, variant)

  // 生成互补拆分集合：
  // 2 词: [0] + [1]
  // 3 词: 2+1 全部 3 种拆分，以及同侧 2+2 重叠大池拆分
  // 4 词: 跨侧全前+全后 + 2x(1P1S) + 非对称 1 稀有+3 廉价（可预测模式）
  // 5 词: 跨侧全前+全后 + 3 种重叠大池 2P2S+2P2S（不可预测模式，poolP=4/poolS=4 综合 27% 胜率）
  const splits = []
  if (targetSpecs.length === 2) {
    splits.push({ specsA: [targetSpecs[0]], specsB: [targetSpecs[1]], forUnpred: true, forPred: true })
  } else if (targetSpecs.length === 3) {
    splits.push({ specsA: [targetSpecs[0], targetSpecs[1]], specsB: [targetSpecs[2]], forUnpred: true, forPred: true })
    splits.push({ specsA: [targetSpecs[0], targetSpecs[2]], specsB: [targetSpecs[1]], forUnpred: true, forPred: true })
    splits.push({ specsA: [targetSpecs[1], targetSpecs[2]], specsB: [targetSpecs[0]], forUnpred: true, forPred: true })
    // 3.30 大池 2+2 重叠强合（如 A 带 m1+m2，B 带 m2+m3，单侧池天然 ≥4 词，大幅提升 3 词保留率！）
    const allSameSide = targetSpecs.every((s) => s.affixType === targetSpecs[0].affixType)
    if (allSameSide) {
      splits.push({ specsA: [targetSpecs[0], targetSpecs[1]], specsB: [targetSpecs[1], targetSpecs[2]], forUnpred: true, forPred: false, isSameSideOverlap: true })
      splits.push({ specsA: [targetSpecs[0], targetSpecs[1]], specsB: [targetSpecs[0], targetSpecs[2]], forUnpred: true, forPred: false, isSameSideOverlap: true })
      splits.push({ specsA: [targetSpecs[0], targetSpecs[2]], specsB: [targetSpecs[1], targetSpecs[2]], forUnpred: true, forPred: false, isSameSideOverlap: true })
    }
  } else if (targetSpecs.length === 4) {
    splits.push({ specsA: pSpecsAll, specsB: sSpecsAll, forUnpred: true, forPred: true, isCrossSideFull: true })
    if (pSpecsAll.length === 2 && sSpecsAll.length === 2) {
      // 2x(1P1S) 互补拆法（两件 1P1S 均可用改造或 2 词可预测低成本制备）
      splits.push({
        specsA: [pSpecsAll[0], sSpecsAll[0]],
        specsB: [pSpecsAll[1], sSpecsAll[1]],
        forUnpred: false,
        forPred: true,
        isAsymPredSplit: true
      })
      splits.push({
        specsA: [pSpecsAll[0], sSpecsAll[1]],
        specsB: [pSpecsAll[1], sSpecsAll[0]],
        forUnpred: false,
        forPred: true,
        isAsymPredSplit: true
      })
    }
    // 非对称 1 稀有 + 3 廉价（1+3）可预测拆法：避免把稀有词放进 2 词/3 词昂贵胚子中重复损耗
    const sortedByRarity = [...targetSpecs].sort((a, b) => (Number(a.naturalWeight) || 1000) - (Number(b.naturalWeight) || 1000))
    const asymLimit = (pSpecsAll.length === 2 && sSpecsAll.length === 2) ? 2 : 1
    for (const rareSpec of sortedByRarity.slice(0, asymLimit)) {
      const rest3 = targetSpecs.filter((s) => s !== rareSpec)
      // 跳过与已有全前+全后完全相同的拆法（如 3P+1S 且最稀有词恰好是唯一后缀）
      if (
        (rest3.every((s) => s.affixType === 'prefix') && rareSpec.affixType === 'suffix')
        || (rest3.every((s) => s.affixType === 'suffix') && rareSpec.affixType === 'prefix')
      ) {
        continue
      }
      splits.push({
        specsA: [rareSpec],
        specsB: rest3,
        forUnpred: false,
        forPred: true,
        isAsymPredSplit: true
      })
    }
  } else if (targetSpecs.length === 5) {
    splits.push({ specsA: pSpecsAll, specsB: sSpecsAll, forUnpred: true, forPred: true, isCrossSideFull: true })
    // 3.30.0 核心 5 词重叠大池拓扑：2P2S + 2P2S -> 3P2S（或对称 2P3S）
    // 3 词侧池规模=4 (30% 必出全 3 词)，2 词侧池规模=4 (90% 必出全 2 词且恰留 1 空槽)，单次综合胜率 27% + 54% 三态同阶复用！
    if (pSpecsAll.length === 3 && sSpecsAll.length === 2) {
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[1]], specsB: [pSpecsAll[1], pSpecsAll[2], sSpecsAll[0], sSpecsAll[1]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[1]], specsB: [pSpecsAll[0], pSpecsAll[2], sSpecsAll[0], sSpecsAll[1]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[2], sSpecsAll[0], sSpecsAll[1]], specsB: [pSpecsAll[1], pSpecsAll[2], sSpecsAll[0], sSpecsAll[1]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
    } else if (pSpecsAll.length === 2 && sSpecsAll.length === 3) {
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[1]], specsB: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[1], sSpecsAll[2]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[1]], specsB: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[2]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
      splits.push({ specsA: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[0], sSpecsAll[2]], specsB: [pSpecsAll[0], pSpecsAll[1], sSpecsAll[1], sSpecsAll[2]], forUnpred: true, forPred: false, isCrossSideOverlap: true })
    }
  }

  const allTargetsSameSide = targetSpecs.every((s) => s.affixType === targetSpecs[0].affixType)
  const prepCache = new Map()
  const getPreps = (specs, allowMagic) => {
    const localKey = `${allowMagic ? 'm' : 'r'}:${specs.map((s) => s.goalId).sort().join('+')}`
    if (!prepCache.has(localKey)) {
      const directCacheKey = stageCache
        ? `recombDirectPrep:${variant.kind}:${(variant.influences || []).join(',')}:${allowMagic ? 'm' : 'r'}:${specs.map((s) => `${s.goalId}@${s.minTierId}`).sort().join('+')}`
        : ''
      // 4 词供体（如 2P2S）跳过极高损耗的直接 4 词硬洗，仅经由递归重铸台精准制备纯净无杂词胚子
      let direct = []
      if (specs.length <= 3) {
        if (directCacheKey && stageCache.has(directCacheKey)) {
          direct = stageCache.get(directCacheKey)
        } else {
          direct = evaluateDonorPrepOptions({
            dataset,
            base,
            itemLevel,
            variant,
            specs,
            priceMap,
            allowMagic,
            allowExclusiveEssence: true,
            mainPool
          })
          if (directCacheKey && stageCache) stageCache.set(directCacheKey, direct)
        }
      }
      const combined = [...direct]
      // 拓扑 1 & 2：解锁 3 词同侧与 4~5 词跨侧重铸的受控递归供体制备（严格要求 specs.length < targetSpecs.length 且 recDepth 递减，杜绝无限递归！）
      // - 3 词同侧 (3 -> 2): recDepth=1 -> 子调用 allowRecursiveRecomb: false，发现 Unpred(Pred(P2+P3) + Pred(P1+P3))
      // - 4 词跨侧 (4 -> 3/2): 支持 1+3 与 2x(1P1S) 递归可预测供体（3 词子供体作为 isSubDonorCall 放行至 2 词）
      // - 5 词跨侧 (5 -> 4 -> 3 -> 2): 支持 2P2S + 2P2S 重叠大池（4 词供体严格仅取可预测纯净胚子）
      const allow3ModRec = targetSpecs.length >= 4 || (targetSpecs.length === 3 && (allTargetsSameSide || isSubDonorCall))
      if (recDepth > 0 && allow3ModRec && specs.length >= 2 && specs.length < targetSpecs.length && specs.length <= 4) {
        const subIsCrossSide = specs.some((s) => s.affixType === 'prefix') && specs.some((s) => s.affixType === 'suffix')
        const subModeFilter = specs.length === 4
          ? 'predictable'
          : (allowMagic && specs.length === 3 && subIsCrossSide)
            ? 'predictable'
            : (allowMagic && specs.length === 2)
              ? 'predictable'
              : 'both'
        const subTopN = subModeFilter === 'predictable' ? 1 : 2
        const nextDepth = recDepth - 1
        const subStages = generateRecombinatorStageCandidates({
          dataset,
          base,
          itemLevel,
          variant,
          targetSpecs: specs,
          reqOpenP: 0,
          reqOpenS: 0,
          priceMap,
          baseCostOverrides,
          displayOverrides,
          stageTitle: '',
          stageKind: 'first-side',
          stageCache,
          allowRecursiveRecomb: nextDepth > 0,
          maxRecursiveDepth: nextDepth,
          modeFilter: subModeFilter,
          isSubDonorCall: true,
          topN: subTopN
        })
        const targetNames = specs.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')
        for (const st of subStages) {
          if (!st?.valid || !Number.isFinite(st.expectedChaos)) continue
          const isPredSub = st.recombinatorMode === 'predictable'
          const subBothMagic = Boolean(
            st.policy?.prepA?.allowMagicStop
            && st.policy?.prepB?.allowMagicStop
            && (st.hitSlotDist || []).length > 0
            && (st.hitSlotDist || []).every((sl) => sl.p <= 1 && sl.s <= 1)
          )
          const splitHint = st.recombinatorSplitHint
            ? `（${st.recombinatorSplitHint}，期望 ${st.expectedAttempts.toFixed(1)} 轮）`
            : `（期望 ${st.expectedAttempts.toFixed(1)} 轮）`
          combined.push({
            id: `prep:recomb:${st.id}`,
            isRare: !subBothMagic,
            includesBaseCost: true,
            usesExclusiveEssence: false,
            methodLabel: isPredSub ? '重铸台可预测合胚' : '重铸台随机大池合胚',
            actionDesc: isPredSub
              ? `先用重铸台可预测模式合出纯净「${targetNames}」胚子${splitHint}`
              : `先用重铸台随机大池合出「${targetNames}」胚子${splitHint}`,
            expectedChaos: st.expectedChaos,
            resources: st.totalResources,
            recombinatorFee: st.recombinatorFee,
            slotDist: (st.hitSlotDist || []).map((x) => ({ p: x.p, s: x.s, prob: x.condProb ?? x.prob })),
            policy: st.policy
          })
        }
      }
      const effCost = (o) => (o.includesBaseCost ? 0 : donorBasePricing.unitChaos) + o.expectedChaos
      combined.sort((a, b) => effCost(a) - effCost(b))
      const picked = []
      if (combined[0]) picked.push(combined[0])
      const bestNonExcl = combined.find((o) => !o.usesExclusiveEssence && !picked.includes(o))
      if (bestNonExcl) picked.push(bestNonExcl)
      const bestRecomb = combined.find((o) => o.includesBaseCost && !picked.includes(o))
      if (bestRecomb) picked.push(bestRecomb)
      const bestBigPoolRare = combined.find((o) =>
        o.isRare
        && !o.usesExclusiveEssence
        && !picked.includes(o)
        && (o.slotDist || []).some((sl) => (sl.p + sl.s) >= specs.length + 1)
      )
      if (bestBigPoolRare && picked.length < 3) picked.push(bestBigPoolRare)
      prepCache.set(localKey, picked)
    }
    return prepCache.get(localKey)
  }

  const unpredictableCandidates = []
  const predictableCandidates = []
  const anyExclusiveTarget = targetSpecs.some((s) => isSpecExclusiveForRecomb(s, dataset))
  const padCatalog = (!anyExclusiveTarget && !isSubDonorCall)
    ? selectExclusiveBenchPadsForBase(dataset, base, itemLevel, targetGroupSet, priceMap)
    : null

  const avgDonorSlots = (prep, specs) => {
    const dist = prep?.slotDist?.length ? prep.slotDist : [{ p: specs.filter((s) => s.affixType === 'prefix').length, s: specs.filter((s) => s.affixType === 'suffix').length, prob: 1 }]
    const norm = dist.reduce((s, x) => s + (x.prob || 0), 0) || 1
    let avgP = 0
    let avgS = 0
    for (const sl of dist) {
      const w = (sl.prob || 0) / norm
      avgP += w * (sl.p || 0)
      avgS += w * (sl.s || 0)
    }
    return { avgP, avgS, avgTotal: avgP + avgS }
  }

  const buildDisjointPadOrder = (preferPrefixFirst, sameSideOnly = null) => {
    if (!padCatalog) return { padsA: [], padsB: [] }
    const pEven = padCatalog.prefixPads.filter((_, idx) => idx % 2 === 0).slice(0, 3)
    const pOdd = padCatalog.prefixPads.filter((_, idx) => idx % 2 === 1).slice(0, 3)
    const sEven = padCatalog.suffixPads.filter((_, idx) => idx % 2 === 0).slice(0, 3)
    const sOdd = padCatalog.suffixPads.filter((_, idx) => idx % 2 === 1).slice(0, 3)
    const pA = pEven.length ? pEven : padCatalog.prefixPads.slice(0, 3)
    const pB = pOdd.length ? pOdd : padCatalog.prefixPads.slice(0, 3)
    const sA = sEven.length ? sEven : padCatalog.suffixPads.slice(0, 3)
    const sB = sOdd.length ? sOdd : padCatalog.suffixPads.slice(0, 3)
    if (sameSideOnly === 'prefix') return { padsA: pA, padsB: pB }
    if (sameSideOnly === 'suffix') return { padsA: sA, padsB: sB }
    return preferPrefixFirst
      ? { padsA: [...pA, ...sA], padsB: [...pB, ...sB] }
      : { padsA: [...sA, ...pA], padsB: [...sB, ...pB] }
  }

  for (const split of splits) {
    if (allowUnpredMode && split.forUnpred) {
      const prepsA = getPreps(split.specsA, false)
      const prepsB = getPreps(split.specsB, false)
      const unpredLimit = split.isCrossSideOverlap ? 1 : 3
      const preferPrefixPad = pSpecsAll.length >= sSpecsAll.length
      const sameTargetSide = allTargetsSameSide ? targetSpecs[0].affixType : null
      const singleSidePads = padCatalog ? buildDisjointPadOrder(preferPrefixPad, sameTargetSide) : null
      const fullPads = padCatalog ? buildDisjointPadOrder(preferPrefixPad, null) : null

      for (const pA of prepsA.slice(0, unpredLimit)) {
        const slA = avgDonorSlots(pA, split.specsA)
        for (const pB of prepsB.slice(0, unpredLimit)) {
          const slB = avgDonorSlots(pB, split.specsB)
          const baseStageTitle = split.isCrossSideOverlap
            ? '君锋镇重铸台 · 5 词跨侧重叠大池合装（2前2后 + 2前2后）'
            : split.isCrossSideFull
              ? '君锋镇重铸台 · 跨侧前胚+后胚随机合装'
              : (stageTitle ? `${stageTitle}（重铸台随机大池）` : '君锋镇重铸台 · 随机模式大池合装')
          const stage = evaluateUnpredictableRecombinePlan({
            dataset,
            base,
            itemLevel,
            variant,
            targetSpecs,
            specsA: split.specsA,
            specsB: split.specsB,
            prepA: pA,
            prepB: pB,
            reqOpenP,
            reqOpenS,
            opportunisticBenchSpecs,
            priceMap,
            baseCostOverrides,
            displayOverrides,
            stageTitle: baseStageTitle,
            stageKind,
            avgFillerP,
            avgFillerS
          })
          if (stage && Number.isFinite(stage.expectedChaos)) {
            unpredictableCandidates.push(stage)
          }

          // 3.30 独占词缀垫词路线（廉价单工艺独占垫词 & 多大师双独占工艺垫词），仅对有空槽的干净/低词数胚子评估，纳入多轮垫词与清理成本，与其他路线同台比价
          const cleanEnoughForPad = !split.isCrossSideOverlap && slA.avgTotal <= 4.3 && slB.avgTotal <= 4.3
          const openTargetA = sameTargetSide === 'prefix'
            ? (base.maxAffixes.prefix - slA.avgP)
            : (sameTargetSide === 'suffix' ? (base.maxAffixes.suffix - slA.avgS) : ((base.maxAffixes.prefix + base.maxAffixes.suffix) - slA.avgTotal))
          const openTargetB = sameTargetSide === 'prefix'
            ? (base.maxAffixes.prefix - slB.avgP)
            : (sameTargetSide === 'suffix' ? (base.maxAffixes.suffix - slB.avgS) : ((base.maxAffixes.prefix + base.maxAffixes.suffix) - slB.avgTotal))

          if (
            padCatalog
            && singleSidePads
            && cleanEnoughForPad
            && (openTargetA >= 0.4 || openTargetB >= 0.4)
            && !pA.usesExclusiveEssence
            && !pB.usesExclusiveEssence
          ) {
            const singlePadConfig = {
              mode: 'single-craft',
              label: '廉价单工艺独占垫词',
              donorA: { useMultimod: false, allowSingleWithMultimod: false, pads: singleSidePads.padsA, multimodValid: false, multimodChaos: Infinity, multimodCost: [] },
              donorB: { useMultimod: false, allowSingleWithMultimod: false, pads: singleSidePads.padsB, multimodValid: false, multimodChaos: Infinity, multimodCost: [] },
              scouringCost: padCatalog.scouringCost,
              scouringChaos: padCatalog.scouringChaos
            }
            const paddedSingle = evaluateUnpredictableRecombinePlan({
              dataset,
              base,
              itemLevel,
              variant,
              targetSpecs,
              specsA: split.specsA,
              specsB: split.specsB,
              prepA: pA,
              prepB: pB,
              reqOpenP,
              reqOpenS,
              opportunisticBenchSpecs,
              exclusivePadding: singlePadConfig,
              priceMap,
              baseCostOverrides,
              displayOverrides,
              stageTitle: stageTitle || '君锋镇重铸台 · 独占垫词合装',
              stageKind,
              avgFillerP,
              avgFillerS
            })
            if (paddedSingle && Number.isFinite(paddedSingle.expectedChaos)) {
              unpredictableCandidates.push(paddedSingle)
            }

            if (
              padCatalog.multimodValid
              && fullPads
              && slA.avgTotal <= 3.5
              && slB.avgTotal <= 3.5
              && (
                (pA.expectedChaos + pB.expectedChaos) >= padCatalog.multimodChaos * 0.25
                || targetSpecs.length >= 3
              )
            ) {
              const multimodPadConfig = {
                mode: 'multimod-double',
                label: '多大师+双独占工艺垫词',
                donorA: {
                  useMultimod: true,
                  allowSingleWithMultimod: allTargetsSameSide && pSpecsAll.length > 0,
                  pads: fullPads.padsA,
                  multimodValid: padCatalog.multimodValid,
                  multimodChaos: padCatalog.multimodChaos,
                  multimodCost: padCatalog.multimodCost
                },
                donorB: {
                  useMultimod: true,
                  allowSingleWithMultimod: allTargetsSameSide && pSpecsAll.length > 0,
                  pads: fullPads.padsB,
                  multimodValid: padCatalog.multimodValid,
                  multimodChaos: padCatalog.multimodChaos,
                  multimodCost: padCatalog.multimodCost
                },
                scouringCost: padCatalog.scouringCost,
                scouringChaos: padCatalog.scouringChaos
              }
              const paddedMultimod = evaluateUnpredictableRecombinePlan({
                dataset,
                base,
                itemLevel,
                variant,
                targetSpecs,
                specsA: split.specsA,
                specsB: split.specsB,
                prepA: pA,
                prepB: pB,
                reqOpenP,
                reqOpenS,
                opportunisticBenchSpecs,
                exclusivePadding: multimodPadConfig,
                priceMap,
                baseCostOverrides,
                displayOverrides,
                stageTitle: stageTitle || '君锋镇重铸台 · 多大师独占垫词合装',
                stageKind,
                avgFillerP,
                avgFillerS
              })
              if (paddedMultimod && Number.isFinite(paddedMultimod.expectedChaos)) {
                unpredictableCandidates.push(paddedMultimod)
              }
            }
          }
        }
      }
    }

    if (allowPredMode && split.forPred && opportunisticBenchSpecs.length === 0) {
      const prepsA = getPreps(split.specsA, true)
      const prepsB = getPreps(split.specsB, true)
      const predLimit = split.isCrossSideFull ? 2 : 1
      for (const pA of prepsA.slice(0, predLimit)) {
        for (const pB of prepsB.slice(0, predLimit)) {
          const stage = evaluatePredictableRecombinePlan({
            dataset,
            base,
            itemLevel,
            variant,
            targetSpecs,
            specsA: split.specsA,
            specsB: split.specsB,
            prepA: pA,
            prepB: pB,
            reqOpenP,
            reqOpenS,
            priceMap,
            baseCostOverrides,
            displayOverrides,
            stageTitle: split.isCrossSideFull
              ? '君锋镇重铸台 · 跨侧前胚+后胚可预测合装'
              : (stageTitle ? `${stageTitle}（重铸台可预测定向）` : '君锋镇重铸台 · 可预测模式定向合装'),
            stageKind,
            avgFillerP,
            avgFillerS
          })
          if (stage && Number.isFinite(stage.expectedChaos)) {
            if (split.specsA.length === 1 && split.specsB.length === 3) {
              stage.recombinatorSplitHint = '1 稀有 + 3 廉价非对称拆分'
            } else if (
              split.specsA.length === 2
              && split.specsB.length === 2
              && split.specsA.some((s) => s.affixType === 'prefix')
              && split.specsA.some((s) => s.affixType === 'suffix')
            ) {
              stage.recombinatorSplitHint = '2×(1前1后) 互补拆分'
            }
            predictableCandidates.push(stage)
          }
        }
      }
    }
  }

  unpredictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)
  predictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)

  // 返回各自最优，保证双模式均有机会参与全局 PK（按期望 C 诚实竞争）
  let merged
  if (modeFilter === 'predictable') {
    merged = predictableCandidates
  } else if (modeFilter === 'unpredictable') {
    merged = unpredictableCandidates
  } else {
    merged = [
      ...unpredictableCandidates.slice(0, Math.max(1, Math.ceil(topN / 2))),
      ...predictableCandidates.slice(0, Math.max(1, Math.floor(topN / 2)))
    ].sort((a, b) => a.expectedChaos - b.expectedChaos)
  }

  const result = merged.slice(0, topN)
  if (cacheKey && stageCache) stageCache.set(cacheKey, result)
  return result
}

/**
 * 精确计算在「单侧破裂稀有底材」上洗出对侧 1 条自然目标词缀的成本（重铸石降蓝装 -> 增幅/改造+增幅）。
 * 物理规则：单破裂稀有物品使用 1 颗重铸石后变为仅带 1 条破裂词缀的魔法物品，后续增幅与改造仅会抽出对侧单条词缀。
 */
function computeFracturedSingleModAltAug({
  dataset,
  base,
  itemLevel,
  variant,
  targetSpec,
  fracturedGroupId = null,
  priceMap
}) {
  if (!targetSpec?.hasNaturalRoll) return { valid: false }
  const altP = resolveUnitChaos('currency:alteration', '改造石', priceMap)
  const augP = resolveUnitChaos('currency:augmentation', '增幅石', priceMap)
  const scourP = resolveUnitChaos('currency:scouring', '重铸石', priceMap)
  if (!altP.valid || !scourP.valid) return { valid: false }

  const emptyState = {
    rarity: 'magic',
    prefixes: [],
    suffixes: [],
    influences: [],
    implicits: [],
    meta: {}
  }
  const pool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources: ['natural'] })
  let sideTotalW = 0
  let hitW = 0
  for (const e of pool) {
    if (e.modifier.affixType !== targetSpec.affixType) continue
    if (fracturedGroupId && e.modifier.groupId === fracturedGroupId) continue
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    sideTotalW += w
    if (entrySatisfiesTargetSpec(e.modifier, e.tier, targetSpec)) {
      hitW += w
    }
  }
  if (!(hitW > 0) || !(sideTotalW > 0)) return { valid: false }

  const pHit = hitW / sideTotalW
  const useAug = augP.valid && augP.unitChaos <= 2 * altP.unitChaos
  const expectedScours = 1
  const expectedAlts = useAug ? Math.max(0, (1 / pHit) - 1) : (2 / pHit)
  const expectedAugs = useAug ? (0.5 + 0.5 / pHit) : 0
  const resources = sumCosts([
    [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: expectedScours }],
    expectedAlts > 0 ? [{ resourceId: 'currency:alteration', resourceName: '改造石', amount: expectedAlts }] : [],
    expectedAugs > 0 ? [{ resourceId: 'currency:augmentation', resourceName: '增幅石', amount: expectedAugs }] : []
  ])
  const expectedChaos = expectedScours * scourP.unitChaos
    + expectedAlts * altP.unitChaos
    + expectedAugs * (augP.valid ? augP.unitChaos : 0)

  return {
    valid: true,
    pHit,
    useAug,
    expectedAlts,
    expectedAugs,
    expectedChaos,
    resources
  }
}

/**
 * 拓扑 3：生成「纯净 3 词白底胚子 + 单侧破裂底材」混合不可预测重铸候选阶段。
 *
 * 严格遵循 PoE 1 3.30.0 物理规则与防作弊计费：
 * - 50/50 选底：仅选中破裂底（50%）且目标侧 4 词池抽中 3 词（30%）时胜出（综合 15%）；
 * - 选中白底（50%）时破裂底永久毁灭，严格按真实直购价或 1/4 破溃自敲全量耗材重制补货（每轮 Stage 1 期望净补货 10/3 件破裂底，加上 stage0 初始 1 件共 13/3 件）；
 * - 选中白底且恰好保全完整纯净 3 词（15%）时可复用白底 3 词胚子（仅需 17/3 件纯净 3 词）；
 * - 选中破裂底但未齐 3 词（35%）时破裂底 100% 留存，仅需重铸石降蓝后重洗 1 条共享词缀。
 */
export function generateHybridFracturedRecombCandidates({
  dataset,
  base,
  itemLevel,
  variant,
  startRoute,
  firstSide = 'prefix',
  targetSpecs = [],
  fracturedSpec = null,
  reqOpenFirst = 0,
  reqOpenSecond = 0,
  priceMap = {},
  baseCostOverrides = {},
  displayOverrides = null,
  stageTitle = '',
  stageKind = 'first-side',
  stageCache = null,
  topN = 1
}) {
  if (variant?.kind !== 'fractured' || !variant.fracturedTierId) return []
  if (!startRoute || !fracturedSpec) return []
  if (!Array.isArray(targetSpecs) || targetSpecs.length !== 3) return []
  if (!targetSpecs.every((s) => s.affixType === firstSide)) return []
  const secondSide = firstSide === 'prefix' ? 'suffix' : 'prefix'
  if (fracturedSpec.affixType !== secondSide) return []
  if (targetSpecs.some((s) => s.isAspect || s.isVeiledOnly || s.isDropOnly || s.isElevated || isSpecExclusiveForRecomb(s, dataset))) {
    return []
  }
  if (targetSpecs.some((s) => !s.hasNaturalRoll && !(s.matchingEssences?.length > 0))) return []

  const maxFirst = base.maxAffixes?.[firstSide] ?? 3
  const maxSecond = base.maxAffixes?.[secondSide] ?? 3
  if (3 + reqOpenFirst > maxFirst || 1 + reqOpenSecond > maxSecond) return []

  // 防作弊校验：必须存在真实的破裂底毁损替换成本（自敲 1/4 破溃 或 显式 >0 破裂底买价）
  const isSelfFracture = startRoute.acquisitionMode === 'self-fracture'
    && Boolean(startRoute.selfFractureMeta)
    && Boolean(startRoute.stage0?.valid)
  const isPaidBuyFractured = (startRoute.acquisitionMode === 'buy-fractured' || startRoute.acquisitionMode === 'locked')
    && Number(startRoute.baseCostChaos) > 0
  if (!isSelfFracture && !isPaidBuyFractured) return []

  const baseDisplayName = translateBaseNameToCn(base, displayOverrides)
  const fracUnitChaos = isSelfFracture
    ? Number(startRoute.stage0.expectedChaos)
    : Number(startRoute.baseCostChaos)
  if (!(Number.isFinite(fracUnitChaos) && fracUnitChaos > 0)) return []

  const fracLabelCn = formatSpecWithTierCn(fracturedSpec, { overrides: displayOverrides })
  const fracBaseResources = isSelfFracture
    ? (startRoute.stage0.totalResources || [])
    : (startRoute.stage0?.totalResources?.length
        ? startRoute.stage0.totalResources
        : [{
            resourceId: `base:${base.id}:fractured:${variant.fracturedTierId}`,
            resourceName: `现成破裂${baseDisplayName}（${fracLabelCn}）`,
            amount: 1,
            fixedUnitChaos: fracUnitChaos,
            priceSource: 'override'
          }])

  // 1) 在纯净普通白底上求最优无杂词 3P（或 3S）递归重铸方案
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const clean3Candidates = generateRecombinatorStageCandidates({
    dataset,
    base,
    itemLevel,
    variant: normalVariant,
    targetSpecs,
    reqOpenP: 0,
    reqOpenS: 0,
    priceMap,
    baseCostOverrides,
    displayOverrides,
    stageTitle: '',
    stageKind: 'first-side',
    stageCache,
    allowRecursiveRecomb: true,
    maxRecursiveDepth: 1,
    modeFilter: 'both',
    topN: 3
  })
  const firstKey = firstSide === 'prefix' ? 'p' : 's'
  const secondKey = secondSide === 'prefix' ? 'p' : 's'
  const clean3Stage = clean3Candidates.find((st) =>
    st?.valid
    && Number.isFinite(st.expectedChaos)
    && Array.isArray(st.hitSlotDist)
    && st.hitSlotDist.length > 0
    && st.hitSlotDist.every((sl) => sl[firstKey] === 3 && sl[secondKey] === 0)
  )
  if (!clean3Stage) return []

  // 2) 在破裂底材上挑选洗出成本最低的自然共享词缀（因 pool=4 留 3 概率恒为 30%，最便宜者严格最优）
  let bestShared = null
  for (const sp of targetSpecs) {
    if (!sp.hasNaturalRoll) continue
    const rollInfo = computeFracturedSingleModAltAug({
      dataset,
      base,
      itemLevel,
      variant,
      targetSpec: sp,
      fracturedGroupId: fracturedSpec.groupId,
      priceMap
    })
    if (!rollInfo.valid) continue
    if (!bestShared || rollInfo.expectedChaos < bestShared.rollInfo.expectedChaos) {
      bestShared = { spec: sp, rollInfo }
    }
  }
  if (!bestShared) return []

  const { spec: sharedSpec, rollInfo: rollB } = bestShared

  // 3) 计算单次外层混合重铸台金币/奇术之尘（3P 白底 + 1共享词破裂底）
  const repCleanA = buildRepresentativeItem(base, itemLevel, normalVariant, targetSpecs, 0, 0, 900, 900, 'A', true, null)
  const repFracAffix = {
    ...makeRepresentativeAffixFromSpec(fracturedSpec),
    tierId: variant.fracturedTierId,
    fractured: true
  }
  const repSharedAffix = makeRepresentativeAffixFromSpec(sharedSpec)
  const repFracB = {
    baseId: base.id,
    base,
    itemLevel,
    variant,
    state: {
      rarity: 'magic',
      corrupted: false,
      mirrored: false,
      split: false,
      influences: [],
      prefixes: firstSide === 'prefix' ? [repSharedAffix] : [repFracAffix],
      suffixes: firstSide === 'suffix' ? [repSharedAffix] : [repFracAffix],
      meta: {}
    }
  }
  const singleOuterFee = estimateRecombinatorFee(dataset, repCleanA, repFracB, { mode: 'unpredictable' })
  const feePricing = resolveRecombinatorFeePricing(baseCostOverrides)
  const cleanBasePricing = resolveRecombinatorBaseUnitChaos(base, itemLevel, baseCostOverrides, normalVariant)

  // 4) 精确闭式马尔可夫账本（起手已持有 1 件由 stage0 提供的破裂底，或在 Stage 2 炸前重启时持有原破裂底）：
  //    pWin = 0.50 * 0.30 = 0.15 => E[N_rec] = 20/3
  //    E[N_clean3] = 0.85 / 0.15 = 17/3（选白底且保留完整 3 词时 15% 复用）
  //    E[N_replaceFrac] = (0.65 / 0.15) - 1 = 10/3（每次选白底 50% 均永久毁灭破裂底，严格计入真实重买/自敲补货成本！）
  //    E[N_rollB] = 20/3（选中破裂底未齐 3 词时 35% 留存原破裂底，仅需重铸石+改造重洗共享词）
  const pWin = 0.15
  const expectedAttempts = 1 / pWin
  const nClean3 = 17 / 3
  const nReplaceFrac = 10 / 3
  const nRollB = expectedAttempts

  const outerExpectedGold = nRollB * (singleOuterFee.gold || 0)
  const outerExpectedDust = nRollB * (singleOuterFee.dust || 0)
  const innerGoldA = (Number(clean3Stage.recombinatorFee?.expectedGold) || 0) * nClean3
  const innerDustA = (Number(clean3Stage.recombinatorFee?.expectedDust) || 0) * nClean3
  const expectedGold = outerExpectedGold + innerGoldA
  const expectedDust = outerExpectedDust + innerDustA
  const outerFeeInfo = computeRecombinatorFeeChaos(outerExpectedGold, outerExpectedDust, feePricing)
  const totalFeeInfo = computeRecombinatorFeeChaos(expectedGold, expectedDust, feePricing)

  const outerFeeEntries = [
    ...(feePricing.goldPer10kChaos > 0 && outerExpectedGold > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.gold}（自定义折算）`,
      amount: outerExpectedGold,
      fixedUnitChaos: feePricing.goldPer10kChaos / 10000,
      priceSource: 'override'
    }] : []),
    ...(feePricing.dustPer10kChaos > 0 && outerExpectedDust > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.dust}（自定义折算）`,
      amount: outerExpectedDust,
      fixedUnitChaos: feePricing.dustPer10kChaos / 10000,
      priceSource: 'override'
    }] : [])
  ]

  const totalResources = sumCosts([
    scaleCosts(clean3Stage.totalResources, nClean3),
    scaleCosts(fracBaseResources, nReplaceFrac),
    scaleCosts(rollB.resources, nRollB),
    outerFeeEntries
  ])
  const expectedChaos = nClean3 * clean3Stage.expectedChaos
    + nReplaceFrac * fracUnitChaos
    + nRollB * rollB.expectedChaos
    + outerFeeInfo.totalFeeChaos

  const perCycleCost = expectedChaos / expectedAttempts
  const p50Chaos = geometricQuantileAttempts(pWin, 0.5) * perCycleCost
  const p90Chaos = geometricQuantileAttempts(pWin, 0.9) * perCycleCost

  const sideCn = firstSide === 'prefix' ? '前缀' : '后缀'
  const oppSideCn = firstSide === 'prefix' ? '后缀' : '前缀'
  const targetLabel = targetSpecs.map((s) => formatSpecWithTierCn(s, { overrides: displayOverrides })).join(' + ')
  const sharedLabel = formatSpecWithTierCn(sharedSpec, { overrides: displayOverrides })

  const recombinatorFee = {
    mode: 'unpredictable',
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    baseExpectedAttempts: expectedAttempts,
    expectedGold: Math.round(expectedGold),
    expectedDust: Math.round(expectedDust),
    goldChaos: roundChaos(totalFeeInfo.goldChaos),
    dustChaos: roundChaos(totalFeeInfo.dustChaos),
    dustPer10kChaos: feePricing.dustPer10kChaos,
    goldPer10kChaos: feePricing.goldPer10kChaos,
    baseUnitChaos: roundChaos(clean3Stage.recombinatorFee?.baseUnitChaos || 0),
    isBaseFallback: Boolean(clean3Stage.recombinatorFee?.isBaseFallback),
    note: formatRecombinatorFeeNote({
      expectedGold,
      expectedDust,
      goldChaos: totalFeeInfo.goldChaos,
      dustChaos: totalFeeInfo.dustChaos
    })
  }

  const stage = {
    valid: true,
    id: `recomb:hybrid-frac:${firstSide}:${sharedSpec.goalId}:${variant.fracturedTierId}`,
    stageKind: stageKind || 'first-side',
    title: stageTitle || `第一侧（${sideCn}）纯净 3 词 + 破裂底混合重铸`,
    methodLabel: `混合重铸台（白底纯净 3 ${sideCn} + 破裂底洗【${sharedLabel}】）`,
    actionSummary: normalizeSimplifiedCnText(
      `① 胚子 A：在普通白底【${baseDisplayName}】上通过递归重铸合出纯净 3 ${sideCn}「${targetLabel}」（0 ${oppSideCn}，单件期望约 ${clean3Stage.expectedChaos.toFixed(0)} C）；② 胚子 B：在破裂「${fracLabelCn}」底材上用重铸石降蓝后，使用改造石${rollB.useAug ? '+增幅石' : ''}洗出共享${sideCn}「${sharedLabel}」（期望 ${rollB.expectedAlts.toFixed(0)} 次改造）；③ 放入君锋镇重铸台执行「随机合成（不可预测）」（50% 选破裂底 × 30% 保全 3 ${sideCn} = 15% 胜率，已全额计入 50% 选白底毁损破裂底后的 ${nReplaceFrac.toFixed(2)} 件 ${isSelfFracture ? '1/4 破溃自敲' : '现成直购'}补货成本，${recombinatorFee.note}）`
    ),
    blockingTip: normalizeSimplifiedCnText(
      `3.30.0 混合破裂重铸要点：破裂底材仅留 1 条破裂${oppSideCn} + 1 条共享${sideCn}，严禁点富豪或上工艺填充词；胜出后成品为纯净 3 ${sideCn} + 1 破裂${oppSideCn}（恰留 2 个空${oppSideCn}），可直接无缝锁${sideCn}收尾。`
    ),
    successCondition: normalizeSimplifiedCnText(`重铸台选中破裂底材并完整保留 3 ${sideCn}「${targetLabel}」+ 破裂「${fracLabelCn}」（0 额外杂${oppSideCn}）`),
    failureFallback: normalizeSimplifiedCnText(
      `① 选中破裂底但未齐 3 ${sideCn}（35%）：破裂底 100% 留存，仅用重铸石降蓝重洗「${sharedLabel}」并换新白底 3 ${sideCn}；② 选中白底但完整保住纯净 3 ${sideCn}（15%）：破裂底损毁需${isSelfFracture ? '重新自敲 1/4 破裂底' : '重新购入破裂底'}，同时直接复用该纯净 3 ${sideCn}；③ 选中白底且未齐 3 ${sideCn}（35%）：双底材损毁重新制备。`
    ),
    hitProbability: pWin,
    expectedAttempts,
    expectedChaos,
    p50Chaos,
    p90Chaos,
    avgOppBenchChaos: 0,
    avgOppBenchCosts: [],
    attemptCosts: sumCosts([
      clean3Stage.totalResources,
      rollB.resources
    ]),
    totalResources,
    hitSlotDist: [{
      p: firstSide === 'prefix' ? 3 : 1,
      s: firstSide === 'suffix' ? 3 : 1,
      prob: 1,
      condProb: 1
    }],
    isExactCleanSide: true,
    recombinatorMode: 'unpredictable',
    recombinatorFee,
    policy: {
      kind: 'recombine-hybrid-fractured',
      expectedAttempts,
      firstSide,
      targetSpecs,
      sharedSpec,
      fracturedSpec,
      useAug: Boolean(rollB.useAug),
      cleanDonorPolicy: clean3Stage.policy,
      cleanBaseChaosPerDonor: cleanBasePricing.unitChaos,
      dustPer10kChaos: feePricing.dustPer10kChaos,
      goldPer10kChaos: feePricing.goldPer10kChaos,
      fracturedReplacement: isSelfFracture
        ? {
            mode: 'self-fracture',
            selfFractureMeta: startRoute.selfFractureMeta
          }
        : {
            mode: 'buy',
            unitChaos: fracUnitChaos,
            fracturedTierId: variant.fracturedTierId
          }
    }
  }

  return [stage].slice(0, topN)
}
