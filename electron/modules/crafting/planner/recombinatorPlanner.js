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
  formatSpecEffectCn,
  formatSpecWithTierCn,
  normalizeSimplifiedCnText,
  translateBaseNameToCn,
  translateResourceNameToCn
} from './displayLocalizer.js'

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
    .sort((a, b) => (b.weight || 0) - (a.weight || 0))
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
 * 判断一次重铸产物是否达标（支持常规空位要求与动态「缺什么补什么」工艺补位）。
 */
function outcomeSatisfiesGoal(prefixes, suffixes, {
  targetSpecs,
  reqOpenP,
  reqOpenS,
  maxP,
  maxS,
  opportunisticBenchSpecs = [],
  dataset
}) {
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
function evaluateUnpredictableRecombinePlan({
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

  const evalDistributionPair = (dA, dB) => {
    const nrmA = dA.reduce((s, x) => s + x.prob, 0) || 1
    const nrmB = dB.reduce((s, x) => s + x.prob, 0) || 1
    let pHit = 0
    let pReuseA = 0
    let pReuseB = 0
    let avgGold = 0
    let avgDust = 0
    const hitSlotAcc = new Map()
    const oppBenchUsage = new Map()
    const reuseASlotAcc = new Map()
    const reuseBSlotAcc = new Map()

    for (const sa of dA) {
      const wA = sa.prob / nrmA
      const extraPA = Math.max(0, Math.min(maxP, sa.p) - pCountA)
      const extraSA = Math.max(0, Math.min(maxS, sa.s) - sCountA)
      const isRareA = prepA.isRare || (sa.p > 1 || sa.s > 1)

      for (const sb of dB) {
        const wB = sb.prob / nrmB
        const pairW = wA * wB
        if (!(pairW > 1e-6)) continue
        const extraPB = Math.max(0, Math.min(maxP, sb.p) - pCountB)
        const extraSB = Math.max(0, Math.min(maxS, sb.s) - sCountB)
        const isRareB = prepB.isRare || (sb.p > 1 || sb.s > 1)

        if (allSingleSide) {
          const isPref = primarySide === 'prefix'
          const mainExtraA = isPref ? extraPA : extraSA
          const mainExtraB = isPref ? extraPB : extraSB
          const otherPoolSize = isPref ? (extraSA + extraSB) : (extraPA + extraPB)
          const otherMax = isPref ? maxS : maxP
          const otherReqOpen = isPref ? reqOpenS : reqOpenP
          const otherDist = getUnpredictableCountDistribution(otherPoolSize, otherMax)

          const fullItemA = buildRepresentativeItem(base, itemLevel, variant, specsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA)
          const fullItemB = buildRepresentativeItem(base, itemLevel, variant, specsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB)
          const feePair = estimateRecombinatorFee(dataset, fullItemA, fullItemB, { mode: 'unpredictable' })
          avgGold += pairW * (feePair.gold || 0)
          avgDust += pairW * (feePair.dust || 0)

          const sideKey = `${mainExtraA}:${mainExtraB}`
          let sideAna = singleSideCache.get(sideKey)
          if (!sideAna) {
            const itemA1 = buildRepresentativeItem(base, itemLevel, variant, specsA, isPref ? mainExtraA : 0, isPref ? 0 : mainExtraA, avgFillerP, avgFillerS, 'A', true, essGroupA)
            const itemB1 = buildRepresentativeItem(base, itemLevel, variant, specsB, isPref ? mainExtraB : 0, isPref ? 0 : mainExtraB, avgFillerP, avgFillerS, 'B', true, essGroupB)
            sideAna = analyzeUnpredictableRecombine(dataset, itemA1, itemB1, {
              outcomeClassifier: ({ prefixes, suffixes }) => {
                const pAffixes = prefixes.map((e) => e.affix)
                const sAffixes = suffixes.map((e) => e.affix)
                const res = outcomeSatisfiesGoal(pAffixes, sAffixes, {
                  targetSpecs,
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
                  if (matchesAllSpecs(all, specsA, dataset) && sideLen >= minSideForReuseA) return `reuseA:${sideLen}`
                  if (matchesAllSpecs(all, specsB, dataset) && sideLen >= minSideForReuseB) return `reuseB:${sideLen}`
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
              } else if (label.startsWith('reuseA:')) {
                const mainCnt = Number(label.split(':')[1])
                const sk = isPref ? `${mainCnt}:${otherCnt}` : `${otherCnt}:${mainCnt}`
                pReuseA += contrib
                reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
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

        const pairKey = `${extraPA}:${extraSA}:${extraPB}:${extraSB}:${isRareA ? 1 : 0}:${isRareB ? 1 : 0}`
        let analysis = fullPairCache.get(pairKey)
        if (!analysis) {
          const itemA = buildRepresentativeItem(base, itemLevel, variant, specsA, extraPA, extraSA, avgFillerP, avgFillerS, 'A', isRareA, essGroupA)
          const itemB = buildRepresentativeItem(base, itemLevel, variant, specsB, extraPB, extraSB, avgFillerP, avgFillerS, 'B', isRareB, essGroupB)
          analysis = analyzeUnpredictableRecombine(dataset, itemA, itemB, {
            outcomeClassifier: ({ prefixes, suffixes }) => {
              const pAffixes = prefixes.map((e) => e.affix)
              const sAffixes = suffixes.map((e) => e.affix)
              const res = outcomeSatisfiesGoal(pAffixes, sAffixes, {
                targetSpecs,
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
                if (matchesAllSpecs(all, specsA, dataset) && sideLen >= minSideForReuseA) {
                  return `reuseA:${pAffixes.length}:${sAffixes.length}`
                }
                if (matchesAllSpecs(all, specsB, dataset) && sideLen >= minSideForReuseB) {
                  return `reuseB:${pAffixes.length}:${sAffixes.length}`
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
          } else if (label.startsWith('reuseA:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseA += contrib
            const sk = `${pStr}:${sStr}`
            reuseASlotAcc.set(sk, (reuseASlotAcc.get(sk) || 0) + contrib)
          } else if (label.startsWith('reuseB:')) {
            const [, pStr, sStr] = label.split(':')
            pReuseB += contrib
            const sk = `${pStr}:${sStr}`
            reuseBSlotAcc.set(sk, (reuseBSlotAcc.get(sk) || 0) + contrib)
          }
        }
      }
    }

    const pScrap = Math.max(0, 1 - pHit - pReuseA - pReuseB)
    return { pHit, pReuseA, pReuseB, pScrap, avgGold, avgDust, hitSlotAcc, oppBenchUsage, reuseASlotAcc, reuseBSlotAcc }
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

  // 精确 3 状态吸收态马尔可夫链（State 0: 新制 A+B; State 1: 持有复用 A + 新制 B; State 2: 新制 A + 持有复用 B）
  const s0 = evalDistributionPair(distA, distB)
  if (!(s0.pHit > 1e-4)) return null

  let v = [1 / s0.pHit, 0, 0]
  let states = [s0, s0, s0]
  if (reuseEnabled && (s0.pReuseA > 1e-5 || s0.pReuseB > 1e-5)) {
    const reuseDistA = accToDist(s0.reuseASlotAcc, distA)
    const reuseDistB = accToDist(s0.reuseBSlotAcc, distB)
    const s1 = s0.pReuseA > 1e-5 ? evalDistributionPair(reuseDistA, distB) : s0
    const s2 = s0.pReuseB > 1e-5 ? evalDistributionPair(distA, reuseDistB) : s0
    states = [s0, s1, s2]

    // 求解 (I - Q^T) v = [1, 0, 0]^T
    const M = [
      [1 - s0.pScrap, -s1.pScrap, -s2.pScrap],
      [-s0.pReuseA, 1 - s1.pReuseA, -s2.pReuseA],
      [-s0.pReuseB, -s1.pReuseB, 1 - s2.pReuseB]
    ]
    const det3 = (A) => (
      A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1])
      - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0])
      + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0])
    )
    const d = det3(M)
    if (Math.abs(d) > 1e-12) {
      const c0 = det3([[1, M[0][1], M[0][2]], [0, M[1][1], M[1][2]], [0, M[2][1], M[2][2]]]) / d
      const c1 = det3([[M[0][0], 1, M[0][2]], [M[1][0], 0, M[1][2]], [M[2][0], 0, M[2][2]]]) / d
      const c2 = det3([[M[0][0], M[0][1], 1], [M[1][0], M[1][1], 0], [M[2][0], M[2][1], 0]]) / d
      if (c0 > 0 && c1 >= -1e-9 && c2 >= -1e-9) {
        v = [c0, Math.max(0, c1), Math.max(0, c2)]
      }
    }
  }

  const nRec = v[0] + v[1] + v[2]
  const pHit = 1 / nRec
  const nA = Math.max(1, v[0] + v[2])
  const nB = Math.max(1, v[0] + v[1])
  const expectedBases = nA + nB
  const expectedGold = v[0] * states[0].avgGold + v[1] * states[1].avgGold + v[2] * states[2].avgGold
  const expectedDust = v[0] * states[0].avgDust + v[1] * states[1].avgDust + v[2] * states[2].avgDust
  const totalFeeInfo = computeRecombinatorFeeChaos(expectedGold, expectedDust, feePricing)

  const baseDisplayName = translateBaseNameToCn(base, displayOverrides)
  const costA = basePricing.unitChaos + prepA.expectedChaos
  const costB = basePricing.unitChaos + prepB.expectedChaos

  const hitSlotAcc = new Map()
  const oppBenchUsage = new Map()
  for (let i = 0; i < 3; i += 1) {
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
  const baseResourceEntry = [{
    resourceId: donorBaseResourceId,
    resourceName: basePricing.isFallback
      ? `${donorBasePrefix}${baseDisplayName}（重铸胚子保底估价，可手填覆盖）`
      : `${donorBasePrefix}${baseDisplayName}（重铸胚子）`,
    amount: expectedBases,
    fixedUnitChaos: basePricing.unitChaos,
    priceSource: basePricing.priceSource
  }]
  const feeResourceEntries = [
    ...(feePricing.goldPer10kChaos > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.gold}（自定义折算）`,
      amount: expectedGold,
      fixedUnitChaos: feePricing.goldPer10kChaos / 10000,
      priceSource: 'override'
    }] : []),
    ...(feePricing.dustPer10kChaos > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.dust}（自定义折算）`,
      amount: expectedDust,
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
  const expectedChaos = nA * costA + nB * costB + totalFeeInfo.totalFeeChaos + avgOppBenchChaos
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
  const targetLabel = targetSpecs.map((s) => formatSpecWithTierCn(s)).join(' + ')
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
    failureFallback: normalizeSimplifiedCnText(reuseTip),
    hitProbability: pHit,
    expectedAttempts: nRec,
    expectedChaos,
    p50Chaos,
    p90Chaos,
    avgOppBenchChaos,
    avgOppBenchCosts,
    attemptCosts: sumCosts([
      [{
        resourceId: donorBaseResourceId,
        resourceName: `${donorBasePrefix}${baseDisplayName}`,
        amount: 2,
        fixedUnitChaos: basePricing.unitChaos,
        priceSource: basePricing.priceSource
      }],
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
      baseChaosPerDonor: basePricing.unitChaos,
      dustPer10kChaos: feePricing.dustPer10kChaos,
      goldPer10kChaos: feePricing.goldPer10kChaos,
      prepA: prepA.policy,
      prepB: prepB.policy,
      specsA,
      specsB,
      targetSpecs,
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

  const pSuccess = model.successProbability
  const expectedAttempts = 1 / pSuccess
  const costA = basePricing.unitChaos + prepA.expectedChaos
  const costB = basePricing.unitChaos + prepB.expectedChaos
  const singleFeeChaos = computeRecombinatorFeeChaos(singleFee.gold, singleFee.dust, feePricing)
  const perAttemptTotalChaos = costA + costB + singleFeeChaos.totalFeeChaos
  const expectedChaos = expectedAttempts * perAttemptTotalChaos
  const expectedBases = expectedAttempts * 2
  const expectedGold = expectedAttempts * singleFee.gold
  const expectedDust = expectedAttempts * singleFee.dust
  const totalFeeInfo = computeRecombinatorFeeChaos(expectedGold, expectedDust, feePricing)

  const p50Chaos = geometricQuantileAttempts(pSuccess, 0.5) * perAttemptTotalChaos
  const p90Chaos = geometricQuantileAttempts(pSuccess, 0.9) * perAttemptTotalChaos

  const baseDisplayName = translateBaseNameToCn(base, displayOverrides)
  const donorBasePrefix = basePricing.influence ? basePricing.influenceLabel : '白底'
  const donorBaseResourceId = basePricing.influence
    ? `base:${base.id}:${basePricing.influence}:recomb-donor`
    : `base:${base.id}:recomb-donor`
  const baseResourceEntry = [{
    resourceId: donorBaseResourceId,
    resourceName: basePricing.isFallback
      ? `${donorBasePrefix}${baseDisplayName}（重铸胚子保底估价，可手填覆盖）`
      : `${donorBasePrefix}${baseDisplayName}（重铸胚子）`,
    amount: expectedBases,
    fixedUnitChaos: basePricing.unitChaos,
    priceSource: basePricing.priceSource
  }]
  const feeResourceEntries = [
    ...(feePricing.goldPer10kChaos > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.gold}（自定义折算）`,
      amount: expectedGold,
      fixedUnitChaos: feePricing.goldPer10kChaos / 10000,
      priceSource: 'override'
    }] : []),
    ...(feePricing.dustPer10kChaos > 0 ? [{
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: `${RECOMBINATOR_RESOURCE_NAMES.dust}（自定义折算）`,
      amount: expectedDust,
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
      [{
        resourceId: donorBaseResourceId,
        resourceName: `${donorBasePrefix}${baseDisplayName}`,
        amount: 2,
        fixedUnitChaos: basePricing.unitChaos,
        priceSource: basePricing.priceSource
      }],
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

/**
 * 为给定的目标词缀集合生成 PoE 1 3.30.0 重铸台候选阶段（同时包含「不可预测随机模式」与「可预测指定模式」）。
 * 无开关门控，自动参与最优路径比价！
 */
export function generateRecombinatorStageCandidates({
  dataset,
  base,
  itemLevel,
  variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
  targetSpecs = [],
  reqOpenP = 0,
  reqOpenS = 0,
  opportunisticBenchSpecs = [],
  priceMap = {},
  baseCostOverrides = {},
  displayOverrides = null,
  stageTitle = '',
  stageKind = 'first-side',
  stageCache = null,
  topN = 3
}) {
  // 仅支持普通白底或单势力白底起手（不可用于破裂底、追忆底或双势力）
  if (!targetSpecs || targetSpecs.length < 2 || targetSpecs.length > 3) return []
  if (variant.kind === 'fractured' || variant.kind === 'synthesized') return []
  if ((variant.influences?.length || 0) > 1) return []
  // 不可包含纯隐匿/野兽之势/纯掉落词缀作为需从白底重洗的目标
  if (targetSpecs.some((s) => s.isAspect || s.isVeiledOnly || s.isDropOnly || s.isElevated)) return []
  // 全部目标词缀必须能被自然或精华洗出
  if (targetSpecs.some((s) => !s.hasNaturalRoll && !(s.matchingEssences?.length > 0))) return []

  const cacheKey = stageCache
    ? `recomb:${variant.kind}:${(variant.influences || []).join(',')}:${targetSpecs.map((s) => `${s.goalId}@${s.minTierId}`).sort().join('|')}:op${reqOpenP}:os${reqOpenS}:opp:${opportunisticBenchSpecs.map((s) => s.goalId).sort().join(',')}:${topN}`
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

  // 生成互补拆分集合：
  // 2 词: [0] + [1]
  // 3 词: 2+1 全部 3 种拆分，以及 2+2 重叠大池拆分（[0,1] + [1,2]、[0,1] + [0,2]、[0,2] + [1,2]）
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
  }

  const prepCache = new Map()
  const getPreps = (specs, allowMagic) => {
    const key = `${allowMagic ? 'm' : 'r'}:${specs.map((s) => s.goalId).sort().join('+')}`
    if (!prepCache.has(key)) {
      prepCache.set(key, evaluateDonorPrepOptions({
        dataset,
        base,
        itemLevel,
        variant,
        specs,
        priceMap,
        allowMagic,
        allowExclusiveEssence: true,
        mainPool
      }))
    }
    return prepCache.get(key)
  }

  const unpredictableCandidates = []
  const predictableCandidates = []

  for (const split of splits) {
    if (split.forUnpred) {
      const prepsA = getPreps(split.specsA, false)
      const prepsB = getPreps(split.specsB, false)
      for (const pA of prepsA.slice(0, 2)) {
        for (const pB of prepsB.slice(0, 2)) {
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
            stageTitle: stageTitle ? `${stageTitle}（重铸台随机大池）` : '君锋镇重铸台 · 随机模式大池合装',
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
      // 可预测模式只需要最便宜的 A 与 B 制备方式（蓝装最省！）
      const bestA = prepsA[0]
      const bestB = prepsB[0]
      if (bestA && bestB) {
        const stage = evaluatePredictableRecombinePlan({
          dataset,
          base,
          itemLevel,
          variant,
          targetSpecs,
          specsA: split.specsA,
          specsB: split.specsB,
          prepA: bestA,
          prepB: bestB,
          reqOpenP,
          reqOpenS,
          priceMap,
          baseCostOverrides,
          displayOverrides,
          stageTitle: stageTitle ? `${stageTitle}（重铸台可预测定向）` : '君锋镇重铸台 · 可预测模式定向合装',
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

  // 返回各自最优，保证双模式均有机会参与全局 PK（按期望 C 诚实竞争）
  const merged = [
    ...unpredictableCandidates.slice(0, Math.max(1, Math.ceil(topN / 2))),
    ...predictableCandidates.slice(0, Math.max(1, Math.floor(topN / 2)))
  ].sort((a, b) => a.expectedChaos - b.expectedChaos)

  const result = merged.slice(0, topN)
  if (cacheKey && stageCache) stageCache.set(cacheKey, result)
  return result
}
