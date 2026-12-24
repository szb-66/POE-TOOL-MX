import { eligibleModifierTiers } from '../craftState.js'
import { createFossilPoolTransform } from '../fossilRules.js'
import { HARVEST_TAG_LABELS } from '../harvestRules.js'
import {
  RECOMBINATOR_MODEL_LABEL,
  RECOMBINATOR_RESOURCE_IDS,
  RECOMBINATOR_RESOURCE_NAMES,
  analyzeUnpredictableRecombine,
  buildAffixKey,
  computePredictableSuccessModel,
  estimateRecombinatorFee,
  getUnpredictableCountDistribution,
  isExclusiveAffix
} from '../recombinatorEngine.js'
import {
  computeExactMagicAltAug,
  computeExactRareRollDistribution
} from './exactRollMath.js'
import {
  affixSatisfiesTargetSpec,
  entrySatisfiesTargetSpec,
  priceCostList,
  rankTopFossilCombos,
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
        priceSource: 'override',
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
      priceSource: 'override',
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
  const matchingTiers = (mod?.tiers ?? [])
    .filter((t) => entrySatisfiesTargetSpec(mod, t, spec) && (t.weight > 0 || mod.source !== 'natural'))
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

    // 5) Top 1 Fossil combo (only for 2-mod donors or hard 1-mod donors)
    const fossilCombos = rankTopFossilCombos(dataset, base, itemLevel, variant, specs, priceMap, 1)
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

function buildRepresentativeItem(base, itemLevel, variant, specs, extraP, extraS, avgFillerP, avgFillerS, sideTag, isRare, essenceGroupId = null) {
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
  return {
    baseId: base.id,
    base,
    itemLevel,
    variant,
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
  priceMap,
  baseCostOverrides,
  displayOverrides,
  stageTitle,
  stageKind,
  avgFillerP,
  avgFillerS
}) {
  // 严格禁止双边独占冲突
  const exclA = specsA.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length + (prepA.usesExclusiveEssence && !specsA.some((s) => isSpecExclusiveForRecomb(s, dataset)) ? 1 : 0)
  const exclB = specsB.filter((s) => isSpecExclusiveForRecomb(s, dataset)).length + (prepB.usesExclusiveEssence && !specsB.some((s) => isSpecExclusiveForRecomb(s, dataset)) ? 1 : 0)
  if (exclA + exclB > 1) return null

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

  // 当所有目标词与动态补位都在同一侧时，另一侧只需要精确槽位数分布（无需枚举 6 词全排列，数学 100% 精确无损且提速 ~30x！）
  const allSingleSide = Boolean(
    primarySide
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

  const stickyFromA = reuseEnabled ? buildStickyPoolMeta(goalSpecA, specsA, essGroupA) : null
  const stickyFromB = reuseEnabled ? buildStickyPoolMeta(goalSpecB, specsB, essGroupB) : null
  const hasStickyPoolAffix = (pAffixes, sAffixes, stickyMeta) => {
    if (!stickyMeta) return false
    const list = stickyMeta.pool.side === 'prefix' ? pAffixes : sAffixes
    return list.some((af) => (stickyMeta.pool.specs || []).some((sp) => affixSatisfiesTargetSpec(af, sp, dataset)))
  }

  const evalDistributionPair = (dA, dB, { curSpecsA = specsA, curSpecsB = specsB, tag = 'base' } = {}) => {
    const nrmA = dA.reduce((s, x) => s + x.prob, 0) || 1
    const nrmB = dB.reduce((s, x) => s + x.prob, 0) || 1
    const curPCountA = curSpecsA.filter((s) => s.affixType === 'prefix').length
    const curSCountA = curSpecsA.filter((s) => s.affixType === 'suffix').length
    const curPCountB = curSpecsB.filter((s) => s.affixType === 'prefix').length
    const curSCountB = curSpecsB.filter((s) => s.affixType === 'suffix').length
    let pHit = 0
    let pReuseA = 0
    let pReuseB = 0
    let pReuseA1 = 0
    let pReuseB1 = 0
    let avgGold = 0
    let avgDust = 0
    const hitSlotAcc = new Map()
    const oppBenchUsage = new Map()
    const reuseASlotAcc = new Map()
    const reuseBSlotAcc = new Map()
    const reuseA1SlotAcc = new Map()
    const reuseB1SlotAcc = new Map()

    for (const sa of dA) {
      const wA = sa.prob / nrmA
      const extraPA = Math.max(0, Math.min(maxP, sa.p) - curPCountA)
      const extraSA = Math.max(0, Math.min(maxS, sa.s) - curSCountA)
      const isRareA = prepA.isRare || (sa.p > 1 || sa.s > 1) || curSpecsA.length > 1

      for (const sb of dB) {
        const wB = sb.prob / nrmB
        const pairW = wA * wB
        if (!(pairW > 1e-6)) continue
        const extraPB = Math.max(0, Math.min(maxP, sb.p) - curPCountB)
        const extraSB = Math.max(0, Math.min(maxS, sb.s) - curSCountB)
        const isRareB = prepB.isRare || (sb.p > 1 || sb.s > 1) || curSpecsB.length > 1

        if (allSingleSide) {
          const isPref = primarySide === 'prefix'
          const mainExtraA = isPref ? extraPA : extraSA
          const mainExtraB = isPref ? extraPB : extraSB
          const otherPoolSize = isPref ? (extraSA + extraSB) : (extraPA + extraPB)
          const otherMax = isPref ? maxS : maxP
          const otherReqOpen = isPref ? reqOpenS : reqOpenP
          const otherDist = getUnpredictableCountDistribution(otherPoolSize, otherMax)

          const fullItemA = buildRepresentativeItem(base, itemLevel, variant, curSpecsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA)
          const fullItemB = buildRepresentativeItem(base, itemLevel, variant, curSpecsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB)
          const feePair = estimateRecombinatorFee(dataset, fullItemA, fullItemB, { mode: 'unpredictable' })
          avgGold += pairW * (feePair.gold || 0)
          avgDust += pairW * (feePair.dust || 0)

          const sideKey = `${tag}:${mainExtraA}:${mainExtraB}`
          let sideAna = singleSideCache.get(sideKey)
          if (!sideAna) {
            const itemA1 = buildRepresentativeItem(base, itemLevel, variant, curSpecsA, isPref ? mainExtraA : 0, isPref ? 0 : mainExtraA, avgFillerP, avgFillerS, 'A', true, essGroupA)
            const itemB1 = buildRepresentativeItem(base, itemLevel, variant, curSpecsB, isPref ? mainExtraB : 0, isPref ? 0 : mainExtraB, avgFillerP, avgFillerS, 'B', true, essGroupB)
            sideAna = analyzeUnpredictableRecombine(dataset, itemA1, itemB1, {
              outcomeClassifier: ({ prefixes, suffixes }) => {
                const pAffixes = prefixes.map((e) => e.affix)
                const sAffixes = suffixes.map((e) => e.affix)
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
                  return `hit:${mainCnt}:${bTag}`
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
                    return (stickyFromB && hasStickyPoolAffix(pAffixes, sAffixes, stickyFromB))
                      ? `reuseA1:${sideLen}`
                      : `reuseA:${sideLen}`
                  }
                  if (keepB && sideLen >= minSideForReuseB) {
                    return (stickyFromA && hasStickyPoolAffix(pAffixes, sAffixes, stickyFromA))
                      ? `reuseB1:${sideLen}`
                      : `reuseB:${sideLen}`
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
                const [, mainCntStr, bTag] = label.split(':')
                const mainCnt = Number(mainCntStr)
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                if (otherOk) {
                  pHit += contrib
                  hitSlotAcc.set(sk, (hitSlotAcc.get(sk) || 0) + contrib)
                  if (bTag && bTag !== 'none') {
                    oppBenchUsage.set(bTag, (oppBenchUsage.get(bTag) || 0) + contrib)
                  }
                } else if (reuseEnabled) {
                  pReuseA += contrib
                  reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
                }
              } else if (label.startsWith('reuseA1:')) {
                const mainCnt = Number(label.split(':')[1])
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseA1 += contrib
                reuseA1SlotAcc.set(sk, (reuseA1SlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseA:')) {
                const mainCnt = Number(label.split(':')[1])
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseA += contrib
                reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseB1:')) {
                const mainCnt = Number(label.split(':')[1])
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseB1 += contrib
                reuseB1SlotAcc.set(sk, (reuseB1SlotAcc.get(sk) || 0) + contrib)
              } else if (label.startsWith('reuseB:')) {
                const mainCnt = Number(label.split(':')[1])
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseB += contrib
                reuseBSlotAcc.set(sk, (reuseBSlotAcc.get(sk) || 0) + contrib)
              }
            }
          }
          continue
        }

        const pairKey = `${tag}:${extraPA}:${extraSA}:${extraPB}:${extraSB}:${isRareA ? 1 : 0}:${isRareB ? 1 : 0}`
        let analysis = fullPairCache.get(pairKey)
        if (!analysis) {
          const itemA = buildRepresentativeItem(base, itemLevel, variant, curSpecsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA)
          const itemB = buildRepresentativeItem(base, itemLevel, variant, curSpecsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB)
          analysis = analyzeUnpredictableRecombine(dataset, itemA, itemB, {
            outcomeClassifier: ({ prefixes, suffixes }) => {
              const pAffixes = prefixes.map((e) => e.affix)
              const sAffixes = suffixes.map((e) => e.affix)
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
                return `hit:${pAffixes.length}:${sAffixes.length}:${bTag}`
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
                  return (stickyFromB && hasStickyPoolAffix(pAffixes, sAffixes, stickyFromB))
                    ? `reuseA1:${pAffixes.length}:${sAffixes.length}`
                    : `reuseA:${pAffixes.length}:${sAffixes.length}`
                }
                if (keepB && sideLen >= minSideForReuseB) {
                  return (stickyFromA && hasStickyPoolAffix(pAffixes, sAffixes, stickyFromA))
                    ? `reuseB1:${pAffixes.length}:${sAffixes.length}`
                    : `reuseB:${pAffixes.length}:${sAffixes.length}`
                }
              }
              return 'scrap'
            }
          })
          fullPairCache.set(pairKey, analysis)
        }

        if (!analysis.valid) continue
        avgGold += pairW * (analysis.fee?.gold || 0)
        avgDust += pairW * (analysis.fee?.dust || 0)

        for (const [label, prob] of Object.entries(analysis.classifiedProbabilities || {})) {
          const contrib = pairW * prob
          if (label.startsWith('hit:')) {
            const [, pStr, sStr, bTag] = label.split(':')
            pHit += contrib
            const sk = `${pStr}:${sStr}`
            hitSlotAcc.set(sk, (hitSlotAcc.get(sk) || 0) + contrib)
            if (bTag && bTag !== 'none') {
              oppBenchUsage.set(bTag, (oppBenchUsage.get(bTag) || 0) + contrib)
            }
          } else if (label.startsWith('reuseA1:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseA1 += contrib
            const sk = `${pStr}:${sStr}`
            reuseA1SlotAcc.set(sk, (reuseA1SlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseA:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseA += contrib
            const sk = `${pStr}:${sStr}`
            reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseB1:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseB1 += contrib
            const sk = `${pStr}:${sStr}`
            reuseB1SlotAcc.set(sk, (reuseB1SlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseB:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseB += contrib
            const sk = `${pStr}:${sStr}`
            reuseBSlotAcc.set(sk, (reuseBSlotAcc.get(sk) || 0) + contrib)
          }
        }
      }
    }

    const pScrap = Math.max(0, 1 - pHit - pReuseA - pReuseB - pReuseA1 - pReuseB1)
    return {
      pHit, pReuseA, pReuseB, pReuseA1, pReuseB1, pScrap,
      avgGold, avgDust, hitSlotAcc, oppBenchUsage,
      reuseASlotAcc, reuseBSlotAcc, reuseA1SlotAcc, reuseB1SlotAcc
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
      pReuseA: w1 * st1.pReuseA + w2 * st2.pReuseA,
      pReuseB: w1 * st1.pReuseB + w2 * st2.pReuseB,
      pReuseA1: w1 * st1.pReuseA1 + w2 * st2.pReuseA1,
      pReuseB1: w1 * st1.pReuseB1 + w2 * st2.pReuseB1,
      pScrap: w1 * st1.pScrap + w2 * st2.pScrap,
      avgGold: w1 * st1.avgGold + w2 * st2.avgGold,
      avgDust: w1 * st1.avgDust + w2 * st2.avgDust,
      hitSlotAcc: mergeMap(st1.hitSlotAcc, st2.hitSlotAcc),
      oppBenchUsage: mergeMap(st1.oppBenchUsage, st2.oppBenchUsage),
      reuseASlotAcc: mergeMap(st1.reuseASlotAcc, st2.reuseASlotAcc),
      reuseBSlotAcc: mergeMap(st1.reuseBSlotAcc, st2.reuseBSlotAcc),
      reuseA1SlotAcc: mergeMap(st1.reuseA1SlotAcc, st2.reuseA1SlotAcc),
      reuseB1SlotAcc: mergeMap(st1.reuseB1SlotAcc, st2.reuseB1SlotAcc)
    }
  }

  const accToDist = (acc, fallback) => {
    const arr = [...acc.entries()]
      .filter(([, prob]) => prob > 1e-6)
      .map(([sk, prob]) => {
        const [p, s] = sk.split(':').map(Number)
        return { p, s, prob }
      })
    return arr.length ? arr : fallback
  }

  // 精确 5 状态吸收态马尔可夫链：
  // [0: 新制 A+B, 1: 复用 A + 新制 B, 2: 新制 A + 复用 B, 3: 复用 A(带B粘性池词) + 新制 B, 4: 新制 A + 复用 B(带A粘性池词)]
  const s0 = evalDistributionPair(distA, distB)
  if (!(s0.pHit > 1e-4)) return null

  let v = [1 / s0.pHit, 0, 0, 0, 0]
  let states = [s0, s0, s0, s0, s0]
  const anyReuse = s0.pReuseA > 1e-5 || s0.pReuseB > 1e-5 || s0.pReuseA1 > 1e-5 || s0.pReuseB1 > 1e-5
  if (reuseEnabled && anyReuse) {
    const reuseDistA = accToDist(s0.reuseASlotAcc, distA)
    const reuseDistB = accToDist(s0.reuseBSlotAcc, distB)
    const reuseDistA1 = accToDist(s0.reuseA1SlotAcc, reuseDistA)
    const reuseDistB1 = accToDist(s0.reuseB1SlotAcc, reuseDistB)

    const s1 = s0.pReuseA > 1e-5 ? evalDistributionPair(reuseDistA, distB) : s0
    const s2 = s0.pReuseB > 1e-5 ? evalDistributionPair(distA, reuseDistB) : s0

    let s3 = s1
    if (stickyFromB && s0.pReuseA1 > 1e-5) {
      const stDisj = evalDistributionPair(reuseDistA1, distB, { curSpecsA: [...specsA, stickyFromB.disjointSpec], curSpecsB: specsB, tag: 's3d' })
      const stOver = evalDistributionPair(reuseDistA1, distB, { curSpecsA: [...specsA, stickyFromB.overlapSpec], curSpecsB: specsB, tag: 's3o' })
      s3 = blendTwoStates(stDisj, stickyFromB.pDisjoint, stOver, 1 - stickyFromB.pDisjoint)
    }

    let s4 = s2
    if (stickyFromA && s0.pReuseB1 > 1e-5) {
      const stDisj = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: [...specsB, stickyFromA.disjointSpec], tag: 's4d' })
      const stOver = evalDistributionPair(distA, reuseDistB1, { curSpecsA: specsA, curSpecsB: [...specsB, stickyFromA.overlapSpec], tag: 's4o' })
      s4 = blendTwoStates(stDisj, stickyFromA.pDisjoint, stOver, 1 - stickyFromA.pDisjoint)
    }

    states = [s0, s1, s2, s3, s4]
    const transKeys = ['pScrap', 'pReuseA', 'pReuseB', 'pReuseA1', 'pReuseB1']
    const M = Array.from({ length: 5 }, (_, row) =>
      Array.from({ length: 5 }, (_, col) => (row === col ? 1 : 0) - (states[col][transKeys[row]] || 0))
    )
    const sol = solveSmallLinearSystem(M, [1, 0, 0, 0, 0])
    if (sol && sol[0] > 0 && sol.every((x) => Number.isFinite(x) && x >= -1e-7)) {
      v = sol.map((x) => Math.max(0, x))
    }
  }

  const nRec = v[0] + v[1] + v[2] + v[3] + v[4]
  const pHit = 1 / nRec
  const nA = Math.max(1, v[0] + v[2] + v[4])
  const nB = Math.max(1, v[0] + v[1] + v[3])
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
  for (let i = 0; i < 5; i += 1) {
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

  const totalResources = sumCosts([
    baseResourceEntry,
    scaleCosts(prepA.resources, nA),
    scaleCosts(prepB.resources, nB),
    feeResourceEntries,
    avgOppBenchCosts
  ])
  const expectedChaos = nA * costA + nB * costB + outerFeeInfo.totalFeeChaos + avgOppBenchChaos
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
    note: formatRecombinatorFeeNote({
      expectedGold,
      expectedDust,
      goldChaos: totalFeeInfo.goldChaos,
      dustChaos: totalFeeInfo.dustChaos
    })
  }

  const labelA = specsA.map((s) => formatSpecWithTierCn(s)).join(' + ')
  const labelB = specsB.map((s) => formatSpecWithTierCn(s)).join(' + ')
  const poolDisplay = goalSpec && hasActiveOptionalPools(goalSpec) ? formatPoolTargetSummaryCn(goalSpec) : null
  const targetLabel = poolDisplay?.text || targetSpecs.map((s) => formatSpecWithTierCn(s)).join(' + ')
  const reuseTip = reuseEnabled
    ? `若合成失败但保留了整组胚子 A 或胚子 B 目标词缀（且满足大池槽位），可直接复用该半成品并仅重做另一件胚子`
    : `若合成失败未出齐目标词缀，换新${donorBasePrefix}底材重新制备双胚子`

  return {
    valid: true,
    id: `recomb:unpred:${prepA.id}__${prepB.id}`,
    stageKind: stageKind || 'first-side',
    title: stageTitle || '君锋镇重铸台 · 随机模式大池合装',
    methodLabel: `重铸台随机合成（${prepA.methodLabel} + ${prepB.methodLabel}）`,
    actionSummary: normalizeSimplifiedCnText(
      `① 胚子 A：在${donorBasePrefix}【${baseDisplayName}】上${prepA.actionDesc}；② 胚子 B：在另一件同${basePricing.influence ? `${donorBasePrefix}势力` : ''}底材上${prepB.actionDesc}；③ 放入君锋镇重铸台执行「随机合成（不可预测）」，严禁添加工艺填充词避免触发 3.30.0e 独占冲突（${recombinatorFee.note}）`
    ),
    blockingTip: `3.30.0 规则提示：1~3 词小池已大幅削弱，优先利用自然伴生词凑足 4~6 词池提升 3 词留存率；无物等平摊，两件胚子均需达到目标物等 iLvl ${itemLevel}。`,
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
      reuseEnabled,
      primarySide,
      minSideForReuseA,
      minSideForReuseB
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
    note: formatRecombinatorFeeNote({
      expectedGold,
      expectedDust,
      goldChaos: totalFeeInfo.goldChaos,
      dustChaos: totalFeeInfo.dustChaos
    })
  }

  const targetLabel = targetSpecs.map((s) => formatSpecWithTierCn(s)).join(' + ')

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

  const cacheKey = stageCache
    ? `recomb:${variant.kind}:${(variant.influences || []).join(',')}:${targetSpecs.map((s) => `${s.goalId}@${s.minTierId}`).sort().join('|')}:op${reqOpenP}:os${reqOpenS}:opp:${opportunisticBenchSpecs.map((s) => s.goalId).sort().join(',')}:rec${allowRecursiveRecomb ? 1 : 0}:${topN}`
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
  // 4~5 词: 跨侧「全前缀胚子 A + 全后缀胚子 B」（如 2P+2S、3P+1S、1P+3S、3P+2S、2P+3S）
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
      splits.push({ specsA: [targetSpecs[0], targetSpecs[1]], specsB: [targetSpecs[1], targetSpecs[2]], forUnpred: true, forPred: false })
      splits.push({ specsA: [targetSpecs[0], targetSpecs[1]], specsB: [targetSpecs[0], targetSpecs[2]], forUnpred: true, forPred: false })
      splits.push({ specsA: [targetSpecs[0], targetSpecs[2]], specsB: [targetSpecs[1], targetSpecs[2]], forUnpred: true, forPred: false })
    }
  } else if (targetSpecs.length >= 4 && targetSpecs.length <= 5) {
    splits.push({ specsA: pSpecsAll, specsB: sSpecsAll, forUnpred: true, forPred: true, isCrossSideFull: true })
  }

  const prepCache = new Map()
  const getPreps = (specs, allowMagic) => {
    const key = `${allowMagic ? 'm' : 'r'}:${specs.map((s) => s.goalId).sort().join('+')}`
    if (!prepCache.has(key)) {
      const direct = evaluateDonorPrepOptions({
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
      const combined = [...direct]
      // P0-5: For 2..3-mod donors inside a cross-side 4..5-mod recombine (e.g. 2P+2S Shaper Shield),
      // also allow 1-level recursive Recombinator donor prep (e.g. 1P+1P -> 2P donor)!
      if (allowRecursiveRecomb && targetSpecs.length >= 4 && specs.length >= 2 && specs.length <= 3) {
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
          allowRecursiveRecomb: false,
          topN: 2
        })
        const targetNames = specs.map((s) => formatSpecWithTierCn(s)).join(' + ')
        for (const st of subStages) {
          if (!st?.valid || !Number.isFinite(st.expectedChaos)) continue
          const isPredSub = st.recombinatorMode === 'predictable'
          combined.push({
            id: `prep:recomb:${st.id}`,
            isRare: true,
            includesBaseCost: true,
            usesExclusiveEssence: false,
            methodLabel: isPredSub ? '重铸台可预测合胚' : '重铸台随机大池合胚',
            actionDesc: isPredSub
              ? `先用重铸台可预测模式合出纯净「${targetNames}」胚子（期望 ${st.expectedAttempts.toFixed(1)} 轮）`
              : `先用重铸台随机大池合出「${targetNames}」胚子（期望 ${st.expectedAttempts.toFixed(1)} 轮）`,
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
      const bestBigPoolRare = combined.find((o) =>
        o.isRare
        && !o.usesExclusiveEssence
        && !picked.includes(o)
        && (o.slotDist || []).some((sl) => (sl.p + sl.s) >= specs.length + 1)
      )
      if (bestBigPoolRare) picked.push(bestBigPoolRare)
      const bestRecomb = combined.find((o) => o.includesBaseCost && !picked.includes(o))
      if (bestRecomb && picked.length < 3) picked.push(bestRecomb)
      prepCache.set(key, picked)
    }
    return prepCache.get(key)
  }

  const unpredictableCandidates = []
  const predictableCandidates = []

  for (const split of splits) {
    if (split.forUnpred) {
      const prepsA = getPreps(split.specsA, false)
      const prepsB = getPreps(split.specsB, false)
      for (const pA of prepsA.slice(0, 3)) {
        for (const pB of prepsB.slice(0, 3)) {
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
            stageTitle: split.isCrossSideFull
              ? '君锋镇重铸台 · 跨侧前胚+后胚随机合装'
              : (stageTitle ? `${stageTitle}（重铸台随机大池）` : '君锋镇重铸台 · 随机模式大池合装'),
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

    if (split.forPred && opportunisticBenchSpecs.length === 0) {
      const prepsA = getPreps(split.specsA, true)
      const prepsB = getPreps(split.specsB, true)
      // 可预测模式对比最便宜组合（含跨侧前胚+后胚）
      for (const pA of prepsA.slice(0, split.isCrossSideFull ? 2 : 1)) {
        for (const pB of prepsB.slice(0, split.isCrossSideFull ? 2 : 1)) {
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
            predictableCandidates.push(stage)
          }
        }
      }
    }
  }

  unpredictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)
  predictableCandidates.sort((a, b) => a.expectedChaos - b.expectedChaos)

  // 返回各自最优，保证双模式均有机会参与全局 PK（按期望 C 诚实竞争）
  const merged = [
    ...unpredictableCandidates.slice(0, Math.max(1, Math.ceil(topN / 2))),
    ...predictableCandidates.slice(0, Math.max(1, Math.floor(topN / 2)))
  ].sort((a, b) => a.expectedChaos - b.expectedChaos)

  const result = merged.slice(0, topN)
  if (cacheKey && stageCache) stageCache.set(cacheKey, result)
  return result
}
