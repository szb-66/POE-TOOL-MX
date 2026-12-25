import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { serverStorage } from '../../../shared/serverStorage.js'
import { electronApi } from '../../api/electron.js'
import {
  ELDRITCH_TIER_LABELS,
  formatChaosAmount,
  formatDivineAmount
} from './components/craftLabels.js'
import { compareTiersStrongestFirst } from './optimizerAffixCatalog.js'

const DEFAULT_DC_RATE = 180
const AUTO_SYNC_DEBOUNCE_MS = 380
export const MAX_SIDE_POOL_CANDIDATES = 12
export const OPTIMIZER_PRESETS_STORAGE_KEY = 'crafting.optimizer.presets.v1'
export const OPTIMIZER_ACTIVE_PRESET_STORAGE_KEY = 'crafting.optimizer.activePresetId'
const MAX_OPTIMIZER_PRESETS = 100
const MAX_PRESET_NAME_LENGTH = 60

export function defaultPoolIdForSide(side) {
  return side === 'suffix' ? 'suffix-pool-1' : 'prefix-pool-1'
}

export function resolveBaseMaxAffixes(itemClass = '', baseEntry = null) {
  const rawMax = baseEntry?.maxAffixes
  if (rawMax && Number(rawMax.prefix) > 0 && Number(rawMax.suffix) > 0) {
    return {
      prefix: Math.trunc(Number(rawMax.prefix)),
      suffix: Math.trunc(Number(rawMax.suffix))
    }
  }
  const cls = String(itemClass || baseEntry?.itemClass || '').trim()
  if (/Jewel/i.test(cls)) return { prefix: 2, suffix: 2 }
  if (/Flask/i.test(cls)) return { prefix: 1, suffix: 1 }
  return { prefix: 3, suffix: 3 }
}

export function createDefaultTargetPools() {
  return [
    { id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 0, userEditedCount: false },
    { id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 0, userEditedCount: false }
  ]
}

function countUniqueGroupIds(targets = [], excludedGroupIds = null) {
  const seen = new Set()
  let fallbackIdx = 0
  for (const t of targets) {
    if (!t || t.enabled === false) continue
    const gid = String(t.groupId || '').trim()
    if (gid && excludedGroupIds?.has(gid)) continue
    seen.add(gid || `__unique_${t.modifierId || t.id || (++fallbackIdx)}`)
  }
  return seen.size
}

function unwrapPayload(response) {
  if (response && typeof response === 'object' && 'data' in response && ('success' in response || 'ok' in response)) {
    if (response.success === false) {
      throw new Error(response?.error?.message || response?.error || response?.message || '请求失败')
    }
    if (response.data && typeof response.data === 'object') return response.data
  }
  return response
}

function toPositiveChaos(amount, unit = 'C', dcRate = DEFAULT_DC_RATE) {
  if (amount === null || amount === undefined || amount === '') return null
  const num = Number(amount)
  if (!Number.isFinite(num) || num < 0) return null
  const rate = Number(dcRate) > 0 ? Number(dcRate) : DEFAULT_DC_RATE
  return String(unit || 'C').toUpperCase() === 'D' ? num * rate : num
}

function formatPriceBrief(chaosValue, dcRate = DEFAULT_DC_RATE) {
  const c = Number(chaosValue)
  if (!Number.isFinite(c)) return '—'
  const rate = Number(dcRate) > 0 ? Number(dcRate) : DEFAULT_DC_RATE
  if (rate > 0 && Math.abs(c / rate) >= 0.5) {
    return `${formatDivineAmount(c / rate)}（${formatChaosAmount(c)}）`
  }
  return formatChaosAmount(c)
}

export function normalizeAvailableTiers(rawTiers = [], fallback = {}) {
  const list = Array.isArray(rawTiers)
    ? rawTiers
      .filter(Boolean)
      .map((entry) => {
        const tierId = String(entry.tierId || entry.id || fallback.minTierId || '')
        const tierNum = entry.tier != null ? Number(entry.tier) : (fallback.tierNumber != null ? Number(fallback.tierNumber) : 1)
        const tierName = String(entry.tierName || entry.displayName || entry.name || (Number.isFinite(tierNum) ? `T${tierNum}` : 'T1'))
        return {
          tierId,
          tier: Number.isFinite(tierNum) ? tierNum : 1,
          tierName,
          text: String(entry.displayText || entry.text || fallback.text || fallback.name || ''),
          requiredLevel: Number(entry.requiredLevel) || 1,
          values: Array.isArray(entry.values) ? entry.values : (Array.isArray(entry.valueRanges) ? entry.valueRanges : []),
          canBenchCraft: Boolean(entry.canBenchCraft),
          providerChannels: Array.isArray(entry.providerChannels) ? [...entry.providerChannels] : [],
          isCrafted: Boolean(entry.isCrafted)
        }
      })
      .filter((entry) => entry.tierId)
    : []

  if (!list.length && (fallback.minTierId || fallback.goalId || fallback.modifierId)) {
    const fallbackId = String(fallback.minTierId || fallback.goalId || fallback.modifierId)
    const fallbackTier = Number.isFinite(Number(fallback.tierNumber)) ? Number(fallback.tierNumber) : 1
    list.push({
      tierId: fallbackId,
      tier: fallbackTier,
      tierName: String(fallback.tierName || `T${fallbackTier}`),
      text: String(fallback.text || fallback.name || '目标词缀'),
      requiredLevel: Number(fallback.requiredLevel) || 1,
      values: Array.isArray(fallback.values) ? fallback.values : []
    })
  }

  const source = String(fallback.source || (fallback.isCraftedOnSource ? 'crafted' : 'natural'))
  list.sort((a, b) => compareTiersStrongestFirst(a, b, source))
  return list
}

export function normalizeExplicitTarget(entry, index = 0) {
  if (!entry || typeof entry !== 'object') return null
  const availableTiers = normalizeAvailableTiers(entry.availableTiers, entry)
  const initialTierId = String(entry.minTierId || entry.tierId || entry.goalId || availableTiers[0]?.tierId || '')
  const matchedTier = availableTiers.find((t) => t.tierId === initialTierId) || availableTiers[0] || null
  const resolvedMinTierId = matchedTier?.tierId || initialTierId
  const tierNumber = matchedTier?.tier ?? (Number.isFinite(Number(entry.tierNumber ?? entry.minTier ?? entry.tier)) ? Number(entry.tierNumber ?? entry.minTier ?? entry.tier) : 1)
  const affixType = entry.affixType === 'suffix' ? 'suffix' : 'prefix'
  const source = String(entry.source || (entry.isCraftedOnSource ? 'crafted' : 'natural'))
  const id = String(entry.id || `${affixType}:${entry.modifierId || resolvedMinTierId || index}:${index}`)
  const poolId = String(entry.poolId || defaultPoolIdForSide(affixType))

  return {
    id,
    goalId: String(entry.goalId || resolvedMinTierId || entry.modifierId || id),
    modifierId: String(entry.modifierId || entry.goalId || resolvedMinTierId || id),
    groupId: String(entry.groupId || ''),
    minTierId: resolvedMinTierId,
    tierNumber,
    minTier: tierNumber,
    tierName: String(matchedTier?.tierName || entry.tierName || `T${tierNumber}`),
    affixType,
    poolId,
    pinned: Boolean(entry.pinned),
    name: String(entry.displayName || entry.name || matchedTier?.text || entry.text || '目标词缀'),
    text: String(entry.displayText || entry.text || matchedTier?.text || entry.name || '目标词缀'),
    source,
    isFracturedOnSource: Boolean(entry.isFracturedOnSource || entry.fractured),
    isCraftedOnSource: Boolean(entry.isCraftedOnSource),
    canBenchCraft: Boolean(matchedTier?.canBenchCraft ?? entry.canBenchCraft),
    providerChannels: Array.isArray(matchedTier?.providerChannels) && matchedTier.providerChannels.length
      ? [...matchedTier.providerChannels]
      : (Array.isArray(entry.providerChannels) ? [...entry.providerChannels] : []),
    enabled: entry.enabled !== false,
    values: Array.isArray(matchedTier?.values) && matchedTier.values.length
      ? matchedTier.values
      : (Array.isArray(entry.values) ? entry.values : []),
    availableTiers
  }
}

export function normalizeEldritchSlot(slot, source) {
  if (!slot || typeof slot !== 'object' || !slot.familyId) return null
  const tier = Math.max(1, Math.min(6, Math.trunc(Number(slot.tier ?? slot.minTier) || 1)))
  const tiers = Array.isArray(slot.tiers) ? slot.tiers.filter(Boolean).map((entry) => ({
    tier: Math.max(1, Math.min(6, Math.trunc(Number(entry.tier) || 1))),
    tierId: String(entry.tierId || entry.id || ''),
    text: String(entry.text || entry.displayText || '')
  })) : null
  const matchedTier = tiers?.find((entry) => entry.tier === tier) || null
  const resolvedTierId = String(slot.tierId || matchedTier?.tierId || `${source}:${slot.familyId}:t${tier}`)
  const resolvedText = String(slot.displayText || slot.text || matchedTier?.text || slot.exampleText || slot.displayName || slot.familyId)
  return {
    source,
    enabled: slot.enabled !== false,
    familyId: String(slot.familyId),
    tier,
    minTier: tier,
    tierLabel: ELDRITCH_TIER_LABELS[tier] || `T${tier}`,
    tierId: resolvedTierId,
    text: resolvedText,
    ...(tiers?.length ? { tiers } : {})
  }
}

function formatPlanErrors(errors) {
  if (!Array.isArray(errors)) return ''
  return errors
    .map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry?.message || entry?.code || '').trim()))
    .filter(Boolean)
    .join('；')
}

export function extractMissingPriceLabels(unpriced = []) {
  if (!Array.isArray(unpriced) || !unpriced.length) return []
  const seen = new Set()
  const out = []
  for (const entry of unpriced) {
    if (typeof entry === 'string') {
      const label = entry.trim()
      if (label && !seen.has(label)) { seen.add(label); out.push(label) }
      continue
    }
    if (Array.isArray(entry?.missingPrices) && entry.missingPrices.length) {
      for (const m of entry.missingPrices) {
        const label = String(m?.resourceName || m?.resourceId || '').trim()
        if (label && !seen.has(label)) { seen.add(label); out.push(label) }
      }
      continue
    }
    const fallback = String(entry?.resourceName || entry?.name || entry?.candidateId || '').trim()
    if (fallback && !seen.has(fallback)) { seen.add(fallback); out.push(fallback) }
  }
  return out
}

export function normalizeParsedTargetDraft(rawDraft = {}, sourceRawText = '') {
  const unwrapped = unwrapPayload(rawDraft) || {}
  const rawVariant = unwrapped.variant && typeof unwrapped.variant === 'object' ? unwrapped.variant : {}
  const influences = Array.isArray(rawVariant.influences)
    ? rawVariant.influences.filter(Boolean).slice(0, 2)
    : (Array.isArray(unwrapped.influences) ? unwrapped.influences.filter(Boolean).slice(0, 2) : [])
  const implicits = Array.isArray(rawVariant.implicits)
    ? rawVariant.implicits.filter(Boolean).slice(0, 3)
    : (Array.isArray(unwrapped.synthesizedImplicits) ? unwrapped.synthesizedImplicits.filter(Boolean).slice(0, 3) : [])
  const fracturedTierId = rawVariant.fracturedTierId || unwrapped.fracturedTierId || null
  const variantKind = rawVariant.kind
    || (influences.length ? 'influenced' : (implicits.length ? 'synthesized' : (fracturedTierId ? 'fractured' : 'normal')))

  const explicitTargets = (Array.isArray(unwrapped.explicitTargets) ? unwrapped.explicitTargets : [])
    .map((entry, idx) => normalizeExplicitTarget(entry, idx))
    .filter(Boolean)

  const itemClass = String(unwrapped.itemClass || '')
  const maxAffixes = resolveBaseMaxAffixes(itemClass, unwrapped)

  const rawPools = Array.isArray(unwrapped.targetPools) && unwrapped.targetPools.length
    ? unwrapped.targetPools
    : null

  let targetPools
  if (rawPools) {
    const seenIds = new Set()
    targetPools = []
    for (let i = 0; i < rawPools.length; i += 1) {
      const rp = rawPools[i]
      if (!rp || typeof rp !== 'object') continue
      const side = rp.side === 'suffix' ? 'suffix' : 'prefix'
      const id = String(rp.id || `${side}-pool-${i + 1}`)
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const count = rp.targetCount != null && Number.isFinite(Number(rp.targetCount))
        ? Math.max(0, Math.trunc(Number(rp.targetCount)))
        : 0
      targetPools.push({
        id,
        side,
        label: String(rp.label || `匹配池 ${targetPools.filter((p) => p.side === side).length + 1}`),
        targetCount: count,
        userEditedCount: Boolean(rp.userEditedCount)
      })
    }
    if (!targetPools.some((p) => p.side === 'prefix')) {
      targetPools.unshift({ id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 0, userEditedCount: false })
    }
    if (!targetPools.some((p) => p.side === 'suffix')) {
      targetPools.push({ id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 0, userEditedCount: false })
    }
  } else {
    targetPools = createDefaultTargetPools()
    for (const pool of targetPools) {
      const sideTargets = explicitTargets.filter((t) => t.affixType === pool.side && t.enabled !== false)
      const uniqueCount = countUniqueGroupIds(sideTargets)
      pool.targetCount = Math.min(uniqueCount, maxAffixes[pool.side] ?? 3)
      pool.userEditedCount = false
    }
  }

  // Ensure every explicitTarget references a valid pool on its side
  for (const t of explicitTargets) {
    const hasPool = targetPools.some((p) => p.id === t.poolId && p.side === t.affixType)
    if (!hasPool) {
      const fallbackPool = targetPools.find((p) => p.side === t.affixType)
      t.poolId = fallbackPool ? fallbackPool.id : defaultPoolIdForSide(t.affixType)
    }
  }

  const eldritchRaw = unwrapped.eldritchTargets && typeof unwrapped.eldritchTargets === 'object'
    ? unwrapped.eldritchTargets
    : {}

  const hasSpecialLockedVariant = variantKind === 'synthesized'

  return {
    baseId: String(unwrapped.baseId || ''),
    baseName: String(unwrapped.baseName || ''),
    displayBaseName: String(unwrapped.displayBaseName || unwrapped.baseName || ''),
    itemClass,
    maxAffixes,
    itemLevel: Math.max(1, Math.min(100, Math.trunc(Number(unwrapped.itemLevel) || 86))),
    rarity: String(unwrapped.rarity || 'rare'),
    variantMode: hasSpecialLockedVariant ? 'locked' : 'auto',
    variant: {
      kind: variantKind,
      influences,
      fracturedTierId,
      implicits
    },
    explicitTargets,
    targetPools,
    eldritchTargets: {
      exarch: normalizeEldritchSlot(eldritchRaw.exarch, 'exarch'),
      eater: normalizeEldritchSlot(eldritchRaw.eater, 'eater')
    },
    unmappedLines: Array.isArray(unwrapped.unmappedLines)
      ? unwrapped.unmappedLines
        .map((item) => (typeof item === 'string' ? item.trim() : String(item?.text || item?.rolledText || '').trim()))
        .filter(Boolean)
      : [],
    sourceRawText: String(sourceRawText || '')
  }
}

export function buildBaseCostOverridesChaos({
  baseCostInputs = {},
  customFracturedByTierId = {},
  customInfluencedByInfluence = {},
  customDonorByTierId = {},
  activeTargets = [],
  variant = {},
  dcRate = DEFAULT_DC_RATE
} = {}) {
  const cleanBaseChaos = toPositiveChaos(baseCostInputs.clean?.amount, baseCostInputs.clean?.unit, dcRate)

  const fracturedBaseByTierId = {}
  for (const [tierId, val] of Object.entries(customFracturedByTierId || {})) {
    const num = Number(val)
    if (tierId && Number.isFinite(num) && num >= 0) fracturedBaseByTierId[tierId] = num
  }
  const fracChaos = toPositiveChaos(baseCostInputs.fractured?.amount, baseCostInputs.fractured?.unit, dcRate)
  if (fracChaos !== null) {
    const selectedTierId = String(baseCostInputs.fractured?.tierId || '__auto__')
    if (selectedTierId && selectedTierId !== '__auto__' && selectedTierId !== '__all__') {
      fracturedBaseByTierId[selectedTierId] = fracChaos
    } else {
      if (variant?.fracturedTierId) fracturedBaseByTierId[variant.fracturedTierId] = fracChaos
      for (const target of activeTargets) {
        if (target?.minTierId) fracturedBaseByTierId[target.minTierId] = fracChaos
        if (target?.goalId) fracturedBaseByTierId[target.goalId] = fracChaos
      }
    }
  }

  const influencedBaseByInfluence = {}
  for (const [inf, val] of Object.entries(customInfluencedByInfluence || {})) {
    const num = Number(val)
    if (inf && Number.isFinite(num) && num >= 0) influencedBaseByInfluence[inf] = num
  }
  const infChaos = toPositiveChaos(baseCostInputs.influenced?.amount, baseCostInputs.influenced?.unit, dcRate)
  if (infChaos !== null) {
    const selectedInf = String(baseCostInputs.influenced?.influence || '__auto__')
    if (selectedInf && selectedInf !== '__auto__') {
      influencedBaseByInfluence[selectedInf] = infChaos
    } else {
      const targetInfs = Array.isArray(variant?.influences) && variant.influences.length
        ? variant.influences
        : ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']
      for (const inf of targetInfs) influencedBaseByInfluence[inf] = infChaos
    }
  }

  const donorBaseByTierId = {}
  for (const [tierId, val] of Object.entries(customDonorByTierId || {})) {
    const num = Number(val)
    if (tierId && Number.isFinite(num) && num >= 0) donorBaseByTierId[tierId] = num
  }
  const donorChaos = toPositiveChaos(baseCostInputs.donor?.amount, baseCostInputs.donor?.unit, dcRate)
  if (donorChaos !== null) {
    const selectedDonorTier = String(baseCostInputs.donor?.tierId || '__auto__')
    if (selectedDonorTier && selectedDonorTier !== '__auto__') {
      donorBaseByTierId[selectedDonorTier] = donorChaos
    } else {
      for (const target of activeTargets) {
        if (target?.minTierId) donorBaseByTierId[target.minTierId] = donorChaos
        if (target?.goalId) donorBaseByTierId[target.goalId] = donorChaos
      }
    }
  }

  const dustPer10kChaos = toPositiveChaos(baseCostInputs.dustPer10k?.amount, baseCostInputs.dustPer10k?.unit, dcRate) || 0
  const goldPer10kChaos = toPositiveChaos(baseCostInputs.goldPer10k?.amount, baseCostInputs.goldPer10k?.unit, dcRate) || 0

  return {
    cleanBaseChaos,
    fracturedBaseByTierId,
    influencedBaseByInfluence,
    donorBaseByTierId,
    dustPer10kChaos,
    goldPer10kChaos
  }
}

export function computeMarketVsCraftVerdict({
  marketQuote = null,
  topPlan = null,
  dcRate = DEFAULT_DC_RATE,
  planStatus = 'idle',
  planError = '',
  missingPriceLabels = []
} = {}) {
  const effectiveRate = Number(marketQuote?.dcRate) > 0
    ? Number(marketQuote.dcRate)
    : (Number(dcRate) > 0 ? Number(dcRate) : DEFAULT_DC_RATE)

  if (!topPlan || !Number.isFinite(Number(topPlan.expectedChaos))) {
    if (planStatus === 'error') {
      return {
        kind: 'plan_error',
        tone: 'danger',
        badge: '试算受阻',
        title: planError || '当前配置无法完成最优路径试算',
        summary: '请检查底材物品等级、目标词缀 T 级门槛或起手变体约束后重新试算。',
        deltaChaos: null,
        deltaPercent: null,
        p90ToMarketRatio: null,
        showBreakEvenFallback: false
      }
    }
    if (planStatus === 'unpriced') {
      const preview = Array.isArray(missingPriceLabels) && missingPriceLabels.length
        ? missingPriceLabels.slice(0, 5).join('、')
        : '关键做装耗材'
      return {
        kind: 'plan_unpriced',
        tone: 'warning',
        badge: '耗材缺价',
        title: `缺少关键耗材行情（${preview}），暂无法计算自制成本`,
        summary: '请在「行情与覆盖」中刷新最新耗材行情或手动补充缺失单价后，系统将自动重新试算最优做装路径。',
        deltaChaos: null,
        deltaPercent: null,
        p90ToMarketRatio: null,
        showBreakEvenFallback: false
      }
    }
    if (planStatus === 'empty') {
      return {
        kind: 'plan_empty',
        tone: 'warning',
        badge: '暂无可行路线',
        title: '当前目标词缀与约束下未找到可行做装路线',
        summary: '可尝试切换「自动寻优最佳破裂/起手变体」、适度放宽部分词缀最低 T 级门槛或取消勾选非核心词缀后重新试算。',
        deltaChaos: null,
        deltaPercent: null,
        p90ToMarketRatio: null,
        showBreakEvenFallback: false
      }
    }
    return {
      kind: 'pending',
      tone: 'info',
      badge: '待试算',
      title: '配置目标装备后即可对比「市集一口价 vs 最优自制」',
      summary: '粘贴 Ctrl+C 成品装备或手动添加目标词缀，系统将同步评估 3.30.0 最优做装路径与官方市集可立即购买均价。',
      deltaChaos: null,
      deltaPercent: null,
      p90ToMarketRatio: null,
      showBreakEvenFallback: false
    }
  }

  const expectedChaos = Number(topPlan.expectedChaos)
  const p50Chaos = Number.isFinite(Number(topPlan.p50Chaos)) ? Number(topPlan.p50Chaos) : expectedChaos
  const p90Chaos = Number.isFinite(Number(topPlan.p90Chaos)) ? Number(topPlan.p90Chaos) : expectedChaos
  const quoteStatus = marketQuote?.quoteStatus || ''
  const exactBase = marketQuote?.exactBase !== false

  const knownDcRate = Number(marketQuote?.dcRate) > 0
    ? Number(marketQuote.dcRate)
    : (Number(dcRate) > 0 ? Number(dcRate) : 0)
  const marketChaos = Number(marketQuote?.referenceChaos) > 0
    ? Number(marketQuote.referenceChaos)
    : (Number(marketQuote?.referenceDivine) > 0 && knownDcRate > 0
        ? Number(marketQuote.referenceDivine) * knownDcRate
        : 0)

  if (quoteStatus === 'ok' && marketChaos > 0) {
    const deltaChaos = marketChaos - expectedChaos
    const deltaPercent = marketChaos > 0 ? (deltaChaos / marketChaos) * 100 : 0
    const p90Ratio = marketChaos > 0 ? p90Chaos / marketChaos : 1
    const scopeSuffix = exactBase ? '' : '（注：当前市集参考价来自放宽后的同装备类别）'

    if (expectedChaos < marketChaos) {
      const savedText = formatPriceBrief(deltaChaos, effectiveRate)
      const pctText = `${Math.max(0.1, deltaPercent).toFixed(1).replace(/\.0$/, '')}%`
      if (p90Ratio > 1.5) {
        return {
          kind: 'craft_risky',
          tone: 'warning',
          badge: '期望更省 · 黑脸高危',
          title: `期望自制更省（省 ${savedText} / ${pctText}），但黑脸 P90 高达 ${formatPriceBrief(p90Chaos, effectiveRate)}`,
          summary: `自制中位成本约 ${formatPriceBrief(p50Chaos, effectiveRate)}，但 10% 黑脸情况下总花费会超过市集一口价 ${p90Ratio.toFixed(2)} 倍。流动预算不足建议直接购买市集一口价成品。${scopeSuffix}`,
          deltaChaos,
          deltaPercent,
          p90ToMarketRatio: p90Ratio,
          showBreakEvenFallback: false
        }
      }
      if (p90Ratio > 1.25) {
        return {
          kind: 'craft_moderate_risk',
          tone: 'warning',
          badge: '自制略省 · 注意波动',
          title: `期望自制可省 ${savedText}（${pctText}），黑脸 P90 约 ${formatPriceBrief(p90Chaos, effectiveRate)}`,
          summary: `期望与 P50 中位价（${formatPriceBrief(p50Chaos, effectiveRate)}）均低于市集一口价，建议准备至少 ${formatPriceBrief(p90Chaos, effectiveRate)} 预算再动手。${scopeSuffix}`,
          deltaChaos,
          deltaPercent,
          p90ToMarketRatio: p90Ratio,
          showBreakEvenFallback: false
        }
      }
      return {
        kind: 'craft_recommended',
        tone: 'success',
        badge: '推荐自己做',
        title: `推荐自制（期望省 ${savedText} / ${pctText}，黑脸风险可控）`,
        summary: `即便遭遇 P90 黑脸（约 ${formatPriceBrief(p90Chaos, effectiveRate)}）仍低于或接近市集一口价（${formatPriceBrief(marketChaos, effectiveRate)}），自制性价比显著占优。${scopeSuffix}`,
        deltaChaos,
        deltaPercent,
        p90ToMarketRatio: p90Ratio,
        showBreakEvenFallback: false
      }
    }

    const extraChaos = expectedChaos - marketChaos
    return {
      kind: 'buy_recommended',
      tone: 'primary',
      badge: '建议直购成品',
      title: `建议市集直购一口价成品（比自制期望省 ${formatPriceBrief(extraChaos, effectiveRate)}）`,
      summary: `当前市集可立即购买参考价（${formatPriceBrief(marketChaos, effectiveRate)}）已低于最优自制期望成本（${formatPriceBrief(expectedChaos, effectiveRate)}，黑脸 P90 达 ${formatPriceBrief(p90Chaos, effectiveRate)}），直接买成品更划算。${scopeSuffix}`,
      deltaChaos,
      deltaPercent,
      p90ToMarketRatio: p90Ratio,
      showBreakEvenFallback: false
    }
  }

  if (quoteStatus === 'empty') {
    return {
      kind: 'market_empty',
      tone: 'warning',
      badge: exactBase ? '严格同底材 0 在售' : '同类装备 0 在售',
      title: `市集暂无可立即购买同款，最优自制期望约 ${formatPriceBrief(expectedChaos, effectiveRate)}（P90 约 ${formatPriceBrief(p90Chaos, effectiveRate)}）`,
      summary: exactBase
        ? '当前严格同底材下未检索到异步商人一口价挂单，可点击左侧「放宽至同装备类别重查」获取近似成品锚点，或参考下方底材盈亏平衡临界价。'
        : '放宽至同装备类别后仍无达标一口价挂单，该词缀组合属稀缺孤品，自制是主要获取途径。',
      deltaChaos: null,
      deltaPercent: null,
      p90ToMarketRatio: null,
      showBreakEvenFallback: true
    }
  }

  if (quoteStatus === 'auth_required') {
    return {
      kind: 'market_auth_required',
      tone: 'info',
      badge: '未登录市集会话',
      title: `尚未连接官方市集账号，最优自制期望约 ${formatPriceBrief(expectedChaos, effectiveRate)}`,
      summary: `${marketQuote?.message || '登录市集账号后可自动拉取异步商人一口价对比'}；当前自制中位 P50 约 ${formatPriceBrief(p50Chaos, effectiveRate)}，黑脸 P90 约 ${formatPriceBrief(p90Chaos, effectiveRate)}。`,
      deltaChaos: null,
      deltaPercent: null,
      p90ToMarketRatio: null,
      showBreakEvenFallback: true
    }
  }

  if (quoteStatus === 'rate_limited') {
    return {
      kind: 'market_rate_limited',
      tone: 'warning',
      badge: '市集请求限流中',
      title: `官方市集触发频率限制，自制期望约 ${formatPriceBrief(expectedChaos, effectiveRate)}（P90 ${formatPriceBrief(p90Chaos, effectiveRate)}）`,
      summary: `${marketQuote?.message || '已自动跳过市集询价以保护账号配额，稍后可手动点击重查市集'}；可先参考下方盈亏平衡阈值。`,
      deltaChaos: null,
      deltaPercent: null,
      p90ToMarketRatio: null,
      showBreakEvenFallback: true
    }
  }

  return {
    kind: 'craft_only',
    tone: 'info',
    badge: '自制成本评估',
    title: `最优自制期望约 ${formatPriceBrief(expectedChaos, effectiveRate)}（P50 ${formatPriceBrief(p50Chaos, effectiveRate)} / P90 ${formatPriceBrief(p90Chaos, effectiveRate)}）`,
    summary: marketQuote?.message || '可参考下方分阶段步骤树、耗材采购清单及起手底材盈亏平衡临界价决策。',
    deltaChaos: null,
    deltaPercent: null,
    p90ToMarketRatio: null,
    showBreakEvenFallback: true
  }
}

const SPECIAL_FUNCTIONAL_BASE_MAP = Object.freeze([
  { keys: ['stygian vise', 'stygian_vise', '冥河腰带', '深渊腰带'], baseLabelCn: '冥河腰带', featureLabel: '深渊插槽', notice: '异底材参考，不含深渊插槽（原目标为冥河腰带专属基底），挂单非等价成品' },
  { keys: ['vermillion ring', 'vermillion_ring', '朱砂之戒'], baseLabelCn: '朱砂之戒', featureLabel: '最大生命提高基底', notice: '异底材参考，不含朱砂之戒最大生命提高专属基底，挂单非等价成品' },
  { keys: ['bone ring', 'bone_ring', '髓骨戒指'], baseLabelCn: '髓骨戒指', featureLabel: '召唤生物元素抗性基底', notice: '异底材参考，不含髓骨戒指召唤生物抗性专属基底，挂单非等价成品' },
  { keys: ['opal ring', 'opal_ring', '蛋白石戒指'], baseLabelCn: '蛋白石戒指', featureLabel: '元素伤害提高基底', notice: '异底材参考，不含蛋白石戒指元素伤害专属基底，挂单非等价成品' },
  { keys: ['steel ring', 'steel_ring', '合金戒指'], baseLabelCn: '合金戒指', featureLabel: '攻击物理点伤基底', notice: '异底材参考，不含合金戒指物理点伤专属基底，挂单非等价成品' },
  { keys: ['crystal belt', 'crystal_belt', '水晶腰带'], baseLabelCn: '水晶腰带', featureLabel: '最大能量护盾基底', notice: '异底材参考，不含水晶腰带能量护盾专属基底，挂单非等价成品' },
  { keys: ['blue pearl amulet', 'blue_pearl_amulet', '蓝玉护身符'], baseLabelCn: '蓝玉护身符', featureLabel: '魔力回复速度基底', notice: '异底材参考，不含蓝玉护身符魔力回复专属基底，挂单非等价成品' },
  { keys: ['two-toned boots', 'two_toned_boots', '异色鞋'], baseLabelCn: '异色鞋', featureLabel: '双抗性专属基底', notice: '异底材参考，不含异色鞋双抗性专属基底，挂单非等价成品' },
  { keys: ['convoking wand', 'convoking_wand', '召集法杖'], baseLabelCn: '召集法杖', featureLabel: '召唤生物专属基底', notice: '异底材参考，不含召集法杖召唤生物专属基底，挂单非等价成品' },
  { keys: ['cogwork ring', 'cogwork_ring', '齿轮戒指'], baseLabelCn: '齿轮戒指', featureLabel: '词缀槽位改造基底', notice: '异底材参考，不含齿轮戒指特殊词缀槽位机制，挂单非等价成品' },
  { keys: ['helical ring', 'helical_ring', '螺旋戒指'], baseLabelCn: '螺旋戒指', featureLabel: '词缀槽位强化基底', notice: '异底材参考，不含螺旋戒指特殊词缀槽位机制，挂单非等价成品' },
  { keys: ['simplex amulet', 'simplex_amulet', '单向护身符'], baseLabelCn: '单向护身符', featureLabel: '词缀效果放大基底', notice: '异底材参考，不含单向护身符专属机制，挂单非等价成品' },
  { keys: ['focused amulet', 'focused_amulet', '聚焦护身符'], baseLabelCn: '聚焦护身符', featureLabel: '词缀效果放大基底', notice: '异底材参考，不含聚焦护身符专属机制，挂单非等价成品' }
])

export function resolveSpecialBaseNotice(baseInfo = null) {
  if (!baseInfo) return null
  const cands = (typeof baseInfo === 'string'
    ? [baseInfo]
    : [baseInfo.sourceId, baseInfo.name, baseInfo.displayName, baseInfo.baseName, baseInfo.displayBaseName]
  )
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean)
  if (!cands.length) return null
  for (const item of SPECIAL_FUNCTIONAL_BASE_MAP) {
    if (cands.some((c) => item.keys.includes(c))) {
      return {
        isSpecial: true,
        baseLabelCn: item.baseLabelCn,
        featureLabel: item.featureLabel,
        notice: item.notice,
        keys: [...item.keys]
      }
    }
  }
  return null
}

function sanitizeSummaryLineText(value) {
  return String(value || '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' · ')
}

export function formatMarketListingSummaryLine(rawLine) {
  if (typeof rawLine === 'string') {
    const cleaned = sanitizeSummaryLineText(rawLine)
    return cleaned && cleaned !== '[object Object]' ? cleaned : ''
  }
  if (!rawLine || typeof rawLine !== 'object') return ''
  for (const field of ['displayText', 'text', 'inlineText', 'description', 'rawText']) {
    if (typeof rawLine[field] === 'string' && rawLine[field].trim()) {
      const value = sanitizeSummaryLineText(rawLine[field])
      if (!value || value === '[object Object]') continue
      const flags = rawLine.flags && typeof rawLine.flags === 'object' ? rawLine.flags : rawLine
      const domain = String(rawLine.domain || rawLine.type || '').toLowerCase()
      if ((flags.fractured === true || domain === 'fractured') && !value.startsWith('[破裂]')) {
        return `[破裂] ${value}`
      }
      if ((flags.crafted === true || domain === 'crafted') && !value.startsWith('[工艺]')) {
        return `[工艺] ${value}`
      }
      if ((flags.enchant === true || domain === 'enchant') && !value.startsWith('[附魔]')) {
        return `[附魔] ${value}`
      }
      return value
    }
  }
  return ''
}

export function normalizeMarketQuoteListings(rawListings = []) {
  if (!Array.isArray(rawListings)) return []
  return rawListings.slice(0, 5).filter(Boolean).map((entry) => ({
    ...entry,
    ...(entry.baseType ? { baseType: String(entry.baseType).trim() } : {}),
    summaryLines: Array.isArray(entry.summaryLines)
      ? entry.summaryLines.map(formatMarketListingSummaryLine).filter(Boolean)
      : []
  }))
}

export function assertSafeHttpUrl(rawUrl) {
  const text = String(rawUrl || '').trim()
  if (!text) return ''
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new Error('官方市集链接格式无效')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`不允许打开不安全协议链接（${parsed.protocol}）`)
  }
  return parsed.toString()
}

export async function openOfficialTradeUrl(tradeUrl) {
  const url = assertSafeHttpUrl(tradeUrl)
  if (!url) return false
  if (typeof electronApi.openExternal === 'function') {
    const res = await electronApi.openExternal(url)
    if (res && (res.opened === true || res.success === true)) {
      return true
    }
    if (res && (res.success === false || res.opened === false)) {
      if (res.error?.code !== 'IPC_UNAVAILABLE') {
        throw new Error(res?.error?.message || res?.error || '默认浏览器打开官方市集失败')
      }
    }
  }
  if (typeof electronApi.crafting?.openTradeUrl === 'function') {
    const res = await electronApi.crafting.openTradeUrl(url)
    if (res && res.success !== false) return true
  }
  if (typeof electronApi.valuableBases?.openTradeUrl === 'function') {
    const res = await electronApi.valuableBases.openTradeUrl(url)
    if (res && (res.opened || res.success === true)) return true
    if (res && res.success === false) {
      throw new Error(res?.error?.message || res?.error || '默认浏览器打开官方市集失败')
    }
  }
  const isElectronRuntime = typeof window !== 'undefined' && Boolean(window.electronAPI)
  if (isElectronRuntime) {
    throw new Error('当前版本缺少系统默认浏览器外链接口，请重启客户端后重试')
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  }
  return false
}

function emptyDraft() {
  return {
    baseId: '',
    baseName: '',
    displayBaseName: '',
    itemClass: '',
    maxAffixes: { prefix: 3, suffix: 3 },
    itemLevel: 86,
    rarity: 'rare',
    variantMode: 'auto',
    variant: {
      kind: 'normal',
      influences: [],
      fracturedTierId: null,
      implicits: []
    },
    explicitTargets: [],
    targetPools: createDefaultTargetPools(),
    eldritchTargets: {
      exarch: null,
      eater: null
    },
    unmappedLines: [],
    sourceRawText: ''
  }
}

function emptyBaseCostInputs() {
  return {
    clean: { amount: null, unit: 'C' },
    fractured: { amount: null, unit: 'D', tierId: '__auto__' },
    influenced: { amount: null, unit: 'C', influence: '__auto__' },
    donor: { amount: null, unit: 'C', tierId: '__auto__' },
    dustPer10k: { amount: 0, unit: 'C' },
    goldPer10k: { amount: 0, unit: 'C' }
  }
}

function cloneJsonSafe(value, fallback) {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return fallback
  }
}

function normalizeBaseCostInputsSnapshot(raw = {}) {
  const defaults = emptyBaseCostInputs()
  const src = raw && typeof raw === 'object' ? raw : {}
  const pickAmount = (val, fallback) => {
    if (val === null || val === undefined || val === '') return fallback
    const num = Number(val)
    return Number.isFinite(num) && num >= 0 ? num : fallback
  }
  const pickUnit = (val, fallback) => (String(val || fallback).toUpperCase() === 'D' ? 'D' : 'C')
  return {
    clean: {
      amount: pickAmount(src.clean?.amount, defaults.clean.amount),
      unit: pickUnit(src.clean?.unit, defaults.clean.unit)
    },
    fractured: {
      amount: pickAmount(src.fractured?.amount, defaults.fractured.amount),
      unit: pickUnit(src.fractured?.unit, defaults.fractured.unit),
      tierId: String(src.fractured?.tierId || defaults.fractured.tierId)
    },
    influenced: {
      amount: pickAmount(src.influenced?.amount, defaults.influenced.amount),
      unit: pickUnit(src.influenced?.unit, defaults.influenced.unit),
      influence: String(src.influenced?.influence || defaults.influenced.influence)
    },
    donor: {
      amount: pickAmount(src.donor?.amount, defaults.donor.amount),
      unit: pickUnit(src.donor?.unit, defaults.donor.unit),
      tierId: String(src.donor?.tierId || defaults.donor.tierId)
    },
    dustPer10k: {
      amount: pickAmount(src.dustPer10k?.amount, defaults.dustPer10k.amount) ?? 0,
      unit: 'C'
    },
    goldPer10k: {
      amount: pickAmount(src.goldPer10k?.amount, defaults.goldPer10k.amount) ?? 0,
      unit: 'C'
    }
  }
}

function normalizeNumericRecord(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim()
    const num = Number(v)
    if (key && Number.isFinite(num) && num >= 0) out[key] = num
  }
  return out
}

export function buildOptimizerPresetSnapshot({
  draft: rawDraft = {},
  baseCostInputs: rawBaseCosts = {},
  customFracturedByTierId = {},
  customInfluencedByInfluence = {},
  customDonorByTierId = {},
  valueMode = false
} = {}) {
  const normalizedDraft = normalizeParsedTargetDraft(cloneJsonSafe(rawDraft, emptyDraft()), rawDraft?.sourceRawText || '')
  const savedVariantMode = rawDraft?.variantMode === 'locked' || rawDraft?.variantMode === 'auto'
    ? rawDraft.variantMode
    : normalizedDraft.variantMode
  const isSpecialLockedVariant = normalizedDraft.variant?.kind === 'synthesized'
    || normalizedDraft.variant?.kind === 'influenced'
  normalizedDraft.variantMode = isSpecialLockedVariant ? 'locked' : savedVariantMode
  return {
    draft: normalizedDraft,
    baseCostInputs: normalizeBaseCostInputsSnapshot(rawBaseCosts),
    customFracturedByTierId: normalizeNumericRecord(customFracturedByTierId),
    customInfluencedByInfluence: normalizeNumericRecord(customInfluencedByInfluence),
    customDonorByTierId: normalizeNumericRecord(customDonorByTierId),
    valueMode: Boolean(valueMode)
  }
}

export function normalizeOptimizerPresetEntry(rawEntry, index = 0) {
  if (!rawEntry || typeof rawEntry !== 'object') return null
  const id = String(rawEntry.id || '').trim()
  const name = String(rawEntry.name || '').trim().slice(0, MAX_PRESET_NAME_LENGTH)
  if (!id || !name) return null
  const snapshotSource = rawEntry.snapshot && typeof rawEntry.snapshot === 'object'
    ? rawEntry.snapshot
    : rawEntry
  const snapshot = buildOptimizerPresetSnapshot(snapshotSource)
  const now = Date.now()
  const createdAt = Number(rawEntry.createdAt) > 0 ? Number(rawEntry.createdAt) : now + index
  const updatedAt = Number(rawEntry.updatedAt) > 0 ? Number(rawEntry.updatedAt) : createdAt
  return {
    id,
    name,
    createdAt,
    updatedAt,
    snapshot
  }
}

export function readStoredOptimizerPresets(storage = serverStorage) {
  try {
    if (!storage || (typeof storage.available === 'function' && !storage.available())) return []
    const raw = storage.getItem(OPTIMIZER_PRESETS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.presets) ? parsed.presets : [])
    const seen = new Set()
    const out = []
    for (let i = 0; i < list.length && out.length < MAX_OPTIMIZER_PRESETS; i += 1) {
      const entry = normalizeOptimizerPresetEntry(list[i], i)
      if (!entry || seen.has(entry.id)) continue
      seen.add(entry.id)
      out.push(entry)
    }
    return out
  } catch {
    return []
  }
}

export function writeStoredOptimizerPresets(presets = [], storage = serverStorage) {
  try {
    if (!storage || (typeof storage.available === 'function' && !storage.available())) return false
    const clean = (Array.isArray(presets) ? presets : [])
      .slice(0, MAX_OPTIMIZER_PRESETS)
      .map((entry, idx) => normalizeOptimizerPresetEntry(entry, idx))
      .filter(Boolean)
    storage.setItem(OPTIMIZER_PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, presets: clean }))
    return true
  } catch {
    return false
  }
}

function readStoredActivePresetId(storage = serverStorage) {
  try {
    if (!storage || (typeof storage.available === 'function' && !storage.available())) return ''
    return String(storage.getItem(OPTIMIZER_ACTIVE_PRESET_STORAGE_KEY) || '').trim()
  } catch {
    return ''
  }
}

function writeStoredActivePresetId(presetId = '', storage = serverStorage) {
  try {
    if (!storage || (typeof storage.available === 'function' && !storage.available())) return
    if (presetId) storage.setItem(OPTIMIZER_ACTIVE_PRESET_STORAGE_KEY, String(presetId))
    else storage.removeItem(OPTIMIZER_ACTIVE_PRESET_STORAGE_KEY)
  } catch {
    // Ignore storage write errors in restricted environments
  }
}

let presetIdSeq = 0

export const useCraftOptimizerStore = defineStore('crafting-optimizer', () => {
  const initialized = ref(false)
  const initializing = ref(false)
  const categories = ref([])
  const bases = ref([])
  const baseTotal = ref(0)

  const draft = ref(emptyDraft())
  const baseCostInputs = ref(emptyBaseCostInputs())
  const customFracturedByTierId = ref({})
  const customInfluencedByInfluence = ref({})
  const customDonorByTierId = ref({})

  const presets = ref([])
  const activePresetId = ref('')
  const activePreset = computed(() => presets.value.find((p) => p.id === activePresetId.value) || null)

  const priceSnapshot = ref({
    fetchedAt: 0,
    serverId: '',
    isolated: false,
    league: '',
    dcRate: null,
    records: [],
    overrides: {},
    overrideAnomalies: [],
    warning: ''
  })
  const pricesLoading = ref(false)
  const priceError = ref('')

  const parseLoading = ref(false)
  const parseError = ref('')

  const activeTaskId = ref('')
  const planRunning = ref(false)
  const planPhase = ref('')
  const planProgress = ref(null)
  const planResult = ref(null)
  const planError = ref('')
  const selectedCandidateId = ref('')

  const marketExactBase = ref(true)
  const marketPracticalMode = ref({ ignoreCrafted: false, ignoreEldritch: false })
  const marketLoading = ref(false)
  const marketQuote = ref(null)
  const marketError = ref('')

  const valueMode = ref(false)
  const autoSyncEnabled = ref(true)
  const isDirty = ref(false)
  const hasEvaluatedOnce = ref(false)

  let stopPlanEvents = null
  let searchBasesSeq = 0
  let planGeneration = 0
  let marketGeneration = 0
  let autoSyncTimer = null
  let manualTargetCounter = 0

  const dcRate = computed(() => {
    const overrideDivine = Number(priceSnapshot.value?.overrides?.['currency:divine'])
    if (overrideDivine > 0) return overrideDivine
    const snapRate = Number(priceSnapshot.value?.dcRate)
    if (snapRate > 0) return snapRate
    const recordDivine = (priceSnapshot.value?.records || []).find((r) => r.resourceId === 'currency:divine' && Number(r.chaosValue) > 0)
    if (recordDivine) return Number(recordDivine.chaosValue)
    const marketRate = Number(marketQuote.value?.dcRate)
    if (marketRate > 0) return marketRate
    const planRate = Number(planResult.value?.dcRate)
    if (planRate > 0) return planRate
    return DEFAULT_DC_RATE
  })

  const sideMaxAffixes = computed(() => {
    const matchedBase = bases.value.find((b) => b.id === draft.value.baseId) || null
    const rawDraftMax = draft.value.maxAffixes
    const cls = String(draft.value.itemClass || matchedBase?.itemClass || '')
    if (matchedBase?.maxAffixes) return resolveBaseMaxAffixes(cls, matchedBase)
    if (cls && (/Jewel|Flask/i.test(cls))) return resolveBaseMaxAffixes(cls, null)
    if (rawDraftMax && Number(rawDraftMax.prefix) > 0 && Number(rawDraftMax.suffix) > 0) {
      return { prefix: Math.trunc(Number(rawDraftMax.prefix)), suffix: Math.trunc(Number(rawDraftMax.suffix)) }
    }
    return resolveBaseMaxAffixes(cls, null)
  })

  function ensureDraftTargetPools() {
    if (!Array.isArray(draft.value.targetPools) || !draft.value.targetPools.length) {
      draft.value.targetPools = createDefaultTargetPools()
    }
    if (!draft.value.targetPools.some((p) => p && p.side === 'prefix')) {
      draft.value.targetPools.unshift({ id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 0, userEditedCount: false })
    }
    if (!draft.value.targetPools.some((p) => p && p.side === 'suffix')) {
      draft.value.targetPools.push({ id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 0, userEditedCount: false })
    }
    return draft.value.targetPools
  }

  function getSidePoolsRaw(side) {
    const pools = Array.isArray(draft.value.targetPools) && draft.value.targetPools.length
      ? draft.value.targetPools.filter((p) => p && p.side === side)
      : []
    if (pools.length) return pools
    return [{ id: defaultPoolIdForSide(side), side, label: '匹配池 1', targetCount: 0, userEditedCount: false }]
  }

  const prefixTargets = computed(() => (draft.value.explicitTargets || []).filter((t) => t.affixType !== 'suffix'))
  const suffixTargets = computed(() => (draft.value.explicitTargets || []).filter((t) => t.affixType === 'suffix'))

  const activeExplicitTargets = computed(() => (draft.value.explicitTargets || []).filter((t) => t.enabled !== false))
  const activePrefixCount = computed(() => activeExplicitTargets.value.filter((t) => t.affixType !== 'suffix').length)
  const activeSuffixCount = computed(() => activeExplicitTargets.value.filter((t) => t.affixType === 'suffix').length)

  function buildPoolViewsForSide(side) {
    const rawPools = getSidePoolsRaw(side)
    const sideAllTargets = side === 'suffix' ? suffixTargets.value : prefixTargets.value
    const sideCap = sideMaxAffixes.value[side] ?? 3
    const firstPoolId = rawPools[0]?.id || defaultPoolIdForSide(side)
    const validPoolIds = new Set(rawPools.map((p) => p.id))

    const pinnedGroupIdsOnSide = new Set(
      sideAllTargets
        .filter((t) => t.enabled !== false && t.pinned === true && t.groupId)
        .map((t) => String(t.groupId))
    )

    const sumAllTargetCounts = rawPools.reduce((sum, p) => sum + Math.max(0, Math.trunc(Number(p.targetCount) || 0)), 0)

    return rawPools.map((pool, idx) => {
      const targets = sideAllTargets.filter((t) => {
        const pid = t.poolId && validPoolIds.has(t.poolId) ? t.poolId : firstPoolId
        return pid === pool.id
      })
      const enabledTargets = targets.filter((t) => t.enabled !== false)
      const pinnedTargets = enabledTargets.filter((t) => t.pinned === true)
      const optionalTargets = enabledTargets.filter((t) => t.pinned !== true)
      const pinnedCount = pinnedTargets.length
      const optionalUniqueGroupCount = countUniqueGroupIds(optionalTargets, pinnedGroupIdsOnSide)
      const maxReachableCount = pinnedCount + optionalUniqueGroupCount
      const currentTargetCount = Math.max(0, Math.trunc(Number(pool.targetCount) || 0))
      const otherPoolsTargetCount = sumAllTargetCounts - currentTargetCount
      const remainingSideCap = Math.max(0, sideCap - otherPoolsTargetCount)
      const maxSelectableCount = Math.min(maxReachableCount, remainingSideCap)
      const optionalMinCount = Math.max(0, currentTargetCount - pinnedCount)

      return {
        ...pool,
        index: idx,
        label: pool.label || `匹配池 ${idx + 1}`,
        targets,
        enabledTargets,
        enabledCount: enabledTargets.length,
        pinnedTargets,
        optionalTargets,
        pinnedCount,
        optionalUniqueGroupCount,
        maxReachableCount,
        targetCount: currentTargetCount,
        optionalMinCount,
        remainingSideCap,
        maxSelectableCount,
        canRemove: rawPools.length > 1
      }
    })
  }

  const prefixPools = computed(() => buildPoolViewsForSide('prefix'))
  const suffixPools = computed(() => buildPoolViewsForSide('suffix'))
  const prefixRequiredSlots = computed(() => prefixPools.value.reduce((s, p) => s + p.targetCount, 0))
  const suffixRequiredSlots = computed(() => suffixPools.value.reduce((s, p) => s + p.targetCount, 0))
  const hasAnyActiveMatchPool = computed(() => (
    [...prefixPools.value, ...suffixPools.value].some((p) => p.optionalMinCount > 0 && p.optionalTargets.length > p.optionalMinCount)
  ))

  const activeEldritchTargets = computed(() => {
    const kind = draft.value.variant?.kind
    if (kind === 'influenced' || kind === 'synthesized') {
      return { exarch: null, eater: null }
    }
    const exarch = draft.value.eldritchTargets?.exarch
    const eater = draft.value.eldritchTargets?.eater
    return {
      exarch: exarch && exarch.enabled !== false ? { ...exarch } : null,
      eater: eater && eater.enabled !== false ? { ...eater } : null
    }
  })

  const hasActiveTargets = computed(() => Boolean(
    draft.value.baseId && (
      activeExplicitTargets.value.length > 0
      || activeEldritchTargets.value.exarch
      || activeEldritchTargets.value.eater
    )
  ))

  const targetValidationWarning = computed(() => {
    const maxP = sideMaxAffixes.value.prefix
    const maxS = sideMaxAffixes.value.suffix

    if (activePrefixCount.value > MAX_SIDE_POOL_CANDIDATES) {
      return `前缀已启用 ${activePrefixCount.value} 条候选词缀（单侧最多 ${MAX_SIDE_POOL_CANDIDATES} 条），请取消勾选多余候选`
    }
    if (activeSuffixCount.value > MAX_SIDE_POOL_CANDIDATES) {
      return `后缀已启用 ${activeSuffixCount.value} 条候选词缀（单侧最多 ${MAX_SIDE_POOL_CANDIDATES} 条），请取消勾选多余候选`
    }

    if (prefixRequiredSlots.value > maxP) {
      return `前缀各池合计需达标 ${prefixRequiredSlots.value} 条，超过当前底材上限 ${maxP} 条，请调低达标数或取消多余词缀`
    }
    if (suffixRequiredSlots.value > maxS) {
      return `后缀各池合计需达标 ${suffixRequiredSlots.value} 条，超过当前底材上限 ${maxS} 条，请调低达标数或取消多余词缀`
    }

    // Check pinned required set internal groupId conflict per side
    for (const [sideLabel, sideTargets] of [['前缀', prefixTargets.value], ['后缀', suffixTargets.value]]) {
      const seenPinnedGroups = new Map()
      for (const t of sideTargets) {
        if (t.enabled === false || t.pinned !== true) continue
        const gid = String(t.groupId || '').trim()
        if (!gid) continue
        if (seenPinnedGroups.has(gid)) {
          return `${sideLabel}已钉必选词「${t.name || t.text}」与另一条必选词属于互斥词缀组，请取消其中一条的必选标记`
        }
        seenPinnedGroups.set(gid, t)
      }
    }

    // Check per-pool feasibility (targetCount >= pinnedCount and optionalUniqueGroupCount >= optionalMinCount)
    for (const [sideLabel, pools] of [['前缀', prefixPools.value], ['后缀', suffixPools.value]]) {
      const isMulti = pools.length > 1
      for (const pool of pools) {
        const poolName = isMulti ? `${sideLabel}${pool.label}` : `${sideLabel}匹配池`
        if (pool.targetCount < pool.pinnedCount) {
          return `${poolName}需达标数 (${pool.targetCount}) 小于已钉必选数 (${pool.pinnedCount})`
        }
        if (pool.optionalUniqueGroupCount < pool.optionalMinCount) {
          return `${poolName}剩余未钉非冲突词缀组仅 ${pool.optionalUniqueGroupCount} 组，不足以满足可选达标 ${pool.optionalMinCount} 条`
        }
      }
    }

    if (
      activeExplicitTargets.value.length > 0
      && prefixRequiredSlots.value + suffixRequiredSlots.value === 0
      && !activeEldritchTargets.value.exarch
      && !activeEldritchTargets.value.eater
    ) {
      return '请至少将一个词缀池的需达标数量设为 ≥ 1'
    }

    return ''
  })

  const canStartOptimization = computed(() => Boolean(hasActiveTargets.value && !targetValidationWarning.value))

  const baseCostOverrides = computed(() => buildBaseCostOverridesChaos({
    baseCostInputs: baseCostInputs.value,
    customFracturedByTierId: customFracturedByTierId.value,
    customInfluencedByInfluence: customInfluencedByInfluence.value,
    customDonorByTierId: customDonorByTierId.value,
    activeTargets: activeExplicitTargets.value,
    variant: draft.value.variant,
    dcRate: dcRate.value
  }))

  const plans = computed(() => (Array.isArray(planResult.value?.plans) ? planResult.value.plans : []))
  const topPlan = computed(() => plans.value[0] || null)
  const selectedPlan = computed(() => (
    plans.value.find((p) => p.candidateId === selectedCandidateId.value) || topPlan.value
  ))
  const planMissingPriceLabels = computed(() => extractMissingPriceLabels(planResult.value?.unpriced))
  const planStatus = computed(() => {
    if (planRunning.value) return 'running'
    if (planError.value) return 'error'
    if (plans.value.length > 0) return 'ready'
    if (planResult.value) {
      if (planResult.value.valid === false) return 'error'
      if (planMissingPriceLabels.value.length > 0) return 'unpriced'
      return 'empty'
    }
    return 'idle'
  })

  // RT-P1-2: Frontend crafted-target detection strictly matches backend synthesizeMarketQuoteRequest contract
  // (only targets that are actually crafted affixes, never natural targets incidentally finished on bench)
  const hasPracticalCraftedTargets = computed(() => (
    activeExplicitTargets.value.some((t) =>
      Boolean(t?.isCraftedOnSource) || String(t?.source || '').toLowerCase() === 'crafted'
    )
  ))
  const hasPracticalEldritchTargets = computed(() => Boolean(
    activeEldritchTargets.value.exarch || activeEldritchTargets.value.eater
  ))
  const canUsePracticalMarketCompare = computed(() => (
    hasPracticalCraftedTargets.value || hasPracticalEldritchTargets.value
  ))
  const isPracticalMarketActive = computed(() => {
    const requested = Boolean(marketPracticalMode.value.ignoreCrafted || marketPracticalMode.value.ignoreEldritch)
    if (!requested) return false
    const rel = marketQuote.value?.practicalRelaxation
    if (rel && typeof rel === 'object') {
      return Boolean(rel.active)
    }
    if (marketQuote.value && !marketLoading.value) {
      return false
    }
    return true
  })
  const practicalSelfAddChaos = computed(() => {
    if (!isPracticalMarketActive.value || !topPlan.value?.stages?.length) return 0
    const rel = marketQuote.value?.practicalRelaxation
    const omittedEldritch = rel ? (Number(rel.omittedEldritchCount) || 0) > 0 : marketPracticalMode.value.ignoreEldritch
    const omittedCrafted = rel ? (Number(rel.omittedCraftedCount) || 0) > 0 : marketPracticalMode.value.ignoreCrafted
    let sum = 0
    if (omittedEldritch) {
      for (const st of topPlan.value.stages) {
        if (st.stageKind === 'eldritch') sum += Math.max(0, Number(st.expectedChaos) || 0)
      }
    }
    if (omittedCrafted) {
      for (const st of topPlan.value.stages) {
        if (st.stageKind === 'finish') sum += Math.max(0, Number(st.expectedChaos) || 0)
      }
    }
    return Number(sum.toFixed(1))
  })
  const specialBaseRelaxedNotice = computed(() => {
    const q = marketQuote.value
    if (marketExactBase.value && q?.exactBase !== false) return null
    if (q && q.quoteStatus !== 'ok') return null
    const matchedBase = bases.value.find((b) => b.id === draft.value.baseId) || null
    const baseSpec = resolveSpecialBaseNotice(matchedBase || {
      baseName: draft.value.baseName,
      displayBaseName: draft.value.displayBaseName
    })
    const listings = Array.isArray(q?.listings) ? q.listings : []
    const targetKeys = [...new Set([
      draft.value.baseName,
      draft.value.displayBaseName,
      matchedBase?.name,
      matchedBase?.displayName,
      matchedBase?.sourceId,
      baseSpec?.baseLabelCn,
      ...(baseSpec?.keys || []),
      ...(q?.specialBaseNotice?.keys || [])
    ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean))]
    const typedListings = listings
      .map((item) => String(item?.baseType || '').trim().toLowerCase())
      .filter(Boolean)
    if (typedListings.length > 0) {
      const hasDifferentBase = typedListings.some((bt) => !targetKeys.some((k) => bt === k || bt.endsWith(` ${k}`)))
      if (!hasDifferentBase) return null
    }
    if (q?.specialBaseNotice?.notice) return q.specialBaseNotice
    return baseSpec
  })

  const marketVerdict = computed(() => computeMarketVsCraftVerdict({
    marketQuote: marketQuote.value,
    topPlan: topPlan.value,
    dcRate: dcRate.value,
    planStatus: planStatus.value,
    planError: planError.value,
    missingPriceLabels: planMissingPriceLabels.value
  }))

  const overrideCount = computed(() => Object.keys(priceSnapshot.value?.overrides || {}).length)
  const overrideAnomalies = computed(() => {
    const explicit = priceSnapshot.value?.overrideAnomalies
    if (Array.isArray(explicit) && explicit.length > 0) return explicit
    const overrides = priceSnapshot.value?.overrides || {}
    const records = priceSnapshot.value?.records || []
    const out = []
    for (const rec of records) {
      if (!rec?.resourceId || rec.resourceId === 'currency:chaos') continue
      const ov = Number(overrides[rec.resourceId])
      const mkt = Number(rec.marketChaosValue)
      if (!(ov > 0) || !(mkt > 0)) continue
      const ratio = ov / mkt
      if (ratio > 5 || ratio < 0.2) {
        const direction = ratio > 1 ? 'higher' : 'lower'
        const factor = Number((ratio > 1 ? ratio : 1 / ratio).toFixed(1))
        const isLifeforce = String(rec.resourceId).startsWith('resource:harvest:') || String(rec.resourceId).startsWith('lifeforce:')
        out.push({
          resourceId: rec.resourceId,
          itemName: rec.itemName || rec.resourceName || rec.resourceId,
          overrideChaos: ov,
          marketChaosValue: mkt,
          ratio: Number(ratio.toFixed(3)),
          direction,
          factor,
          isLifeforce,
          reason: isLifeforce && direction === 'higher'
            ? `当前覆盖价 ${ov} C/个，为实时行情 ${Number(mkt.toFixed(4))} C/个的 ${factor} 倍（命能按“单个”计价，请确认是否误按整组填写）`
            : `当前覆盖价与实时行情偏离 ${factor} 倍`
        })
      }
    }
    return out.sort((a, b) => b.factor - a.factor)
  })
  const overrideAnomalyCount = computed(() => overrideAnomalies.value.length)

  function ensurePlanEventSubscription() {
    if (stopPlanEvents) return
    stopPlanEvents = electronApi.crafting.onPlanEvent?.((message) => {
      handlePlanEvent(message)
    }) || null
  }

  function handlePlanEvent(message) {
    if (!message || !message.taskId || message.taskId !== activeTaskId.value) return
    if (message.type === 'progress') {
      planProgress.value = message.progress || null
      if (message.progress?.phase) planPhase.value = String(message.progress.phase)
      return
    }
    if (message.type === 'result') {
      if (message.result) {
        planResult.value = message.result
        planPhase.value = message.result.phase || 'quick'
        if (message.result.valid === false) {
          planError.value = formatPlanErrors(message.result.errors) || '当前目标配置未通过校验，无法生成做装路径'
        }
        syncSelectedCandidate(message.result.plans)
      }
      return
    }
    if (message.type === 'complete') {
      planRunning.value = false
      activeTaskId.value = ''
      planProgress.value = null
      if (message.result) {
        planResult.value = message.result
        planPhase.value = message.result.phase || 'refined'
        if (message.result.valid === false) {
          planError.value = formatPlanErrors(message.result.errors) || '当前目标配置未通过校验，无法生成做装路径'
        }
        syncSelectedCandidate(message.result.plans)
      }
      return
    }
    if (message.type === 'cancelled') {
      planRunning.value = false
      activeTaskId.value = ''
      planProgress.value = null
      return
    }
    if (message.type === 'error') {
      planRunning.value = false
      activeTaskId.value = ''
      planProgress.value = null
      planError.value = message.error || '路径求解失败'
    }
  }

  function syncSelectedCandidate(nextPlans = []) {
    if (!Array.isArray(nextPlans) || !nextPlans.length) {
      selectedCandidateId.value = ''
      return
    }
    if (!selectedCandidateId.value || !nextPlans.some((p) => p.candidateId === selectedCandidateId.value)) {
      selectedCandidateId.value = nextPlans[0].candidateId
    }
  }

  function clearAutoSyncTimer() {
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer)
      autoSyncTimer = null
    }
  }

  async function cancelActivePlan() {
    clearAutoSyncTimer()
    planGeneration += 1
    const taskId = activeTaskId.value
    activeTaskId.value = ''
    planRunning.value = false
    planProgress.value = null
    if (taskId && typeof electronApi.crafting?.cancelPlan === 'function') {
      try {
        await electronApi.crafting.cancelPlan(taskId)
      } catch {
        // Ignore cancellation errors on already-finished worker tasks
      }
    }
  }

  function markInputsEdited({ autoSync = true, resetMarketExactBase = false, quoteMarket = true } = {}) {
    void cancelActivePlan()
    marketGeneration += 1
    marketLoading.value = false
    if (resetMarketExactBase) {
      marketExactBase.value = true
      marketPracticalMode.value = { ignoreCrafted: false, ignoreEldritch: false }
    }
    isDirty.value = true

    if (autoSync && autoSyncEnabled.value && hasEvaluatedOnce.value && canStartOptimization.value) {
      autoSyncTimer = setTimeout(() => {
        autoSyncTimer = null
        void runOptimizationAndMarketQuote({ quoteMarket })
      }, AUTO_SYNC_DEBOUNCE_MS)
    }
  }

  async function initializeOptimizer() {
    ensurePlanEventSubscription()
    loadPresets()
    if (initialized.value || initializing.value) return
    initializing.value = true
    try {
      const [catList] = await Promise.all([
        electronApi.crafting.listCategories?.().catch(() => []),
        loadPrices({ refreshIfEmpty: true }),
        searchBases({ page: 1, pageSize: 80 }).catch(() => null)
      ])
      if (Array.isArray(catList)) categories.value = catList
      initialized.value = true
    } finally {
      initializing.value = false
    }
  }

  async function searchBases(input = {}) {
    const seq = ++searchBasesSeq
    const result = await electronApi.crafting.searchBases({
      query: input.query || '',
      category: input.category || '',
      itemClass: input.itemClass || '',
      page: input.page || 1,
      pageSize: input.pageSize || 80
    })
    if (seq !== searchBasesSeq) return result
    bases.value = Array.isArray(result?.items) ? result.items : []
    baseTotal.value = Number(result?.total) || bases.value.length
    return result
  }

  async function loadPrices({ refreshIfEmpty = false } = {}) {
    pricesLoading.value = true
    priceError.value = ''
    try {
      const snap = unwrapPayload(await electronApi.crafting.getPrices())
      if (snap && typeof snap === 'object') {
        priceSnapshot.value = {
          fetchedAt: Number(snap.fetchedAt) || 0,
          serverId: String(snap.serverId || ''),
          isolated: Boolean(snap.isolated),
          league: String(snap.league || ''),
          dcRate: Number(snap.dcRate) > 0 ? Number(snap.dcRate) : null,
          records: Array.isArray(snap.records) ? snap.records : [],
          overrides: snap.overrides && typeof snap.overrides === 'object' ? { ...snap.overrides } : {},
          overrideAnomalies: Array.isArray(snap.overrideAnomalies) ? snap.overrideAnomalies : [],
          warning: String(snap.warning || '')
        }
      }
      if (
        refreshIfEmpty
        && !priceSnapshot.value.isolated
        && !priceSnapshot.value.records.some((r) => (
          r.valid
          && r.resourceId !== 'currency:chaos'
          && r.source !== 'vendor-fallback'
          && r.priceSource !== 'vendor-fallback'
        ))
        && typeof electronApi.crafting.refreshPrices === 'function'
      ) {
        try {
          await refreshPrices(false)
        } catch {
          // Non-fatal in offline/preview environments
        }
      }
      return priceSnapshot.value
    } catch (error) {
      priceError.value = error?.message || '获取耗材行情失败'
      return priceSnapshot.value
    } finally {
      pricesLoading.value = false
    }
  }

  async function refreshPrices(force = true) {
    pricesLoading.value = true
    priceError.value = ''
    try {
      const snap = unwrapPayload(await electronApi.crafting.refreshPrices(Boolean(force)))
      if (snap && typeof snap === 'object') {
        priceSnapshot.value = {
          fetchedAt: Number(snap.fetchedAt) || 0,
          serverId: String(snap.serverId || ''),
          isolated: Boolean(snap.isolated),
          league: String(snap.league || ''),
          dcRate: Number(snap.dcRate) > 0 ? Number(snap.dcRate) : null,
          records: Array.isArray(snap.records) ? snap.records : [],
          overrides: snap.overrides && typeof snap.overrides === 'object' ? { ...snap.overrides } : {},
          overrideAnomalies: Array.isArray(snap.overrideAnomalies) ? snap.overrideAnomalies : [],
          warning: String(snap.warning || '')
        }
      }
      return priceSnapshot.value
    } catch (error) {
      priceError.value = error?.message || '刷新耗材行情失败'
      throw error
    } finally {
      pricesLoading.value = false
    }
  }

  async function setConsumablePriceOverride(resourceId, chaosValue) {
    const snap = unwrapPayload(await electronApi.crafting.setPriceOverride(resourceId, Number(chaosValue)))
    if (snap && Array.isArray(snap.records)) {
      priceSnapshot.value = {
        ...priceSnapshot.value,
        ...snap,
        overrides: snap.overrides ? { ...snap.overrides } : {},
        overrideAnomalies: Array.isArray(snap.overrideAnomalies) ? snap.overrideAnomalies : []
      }
    } else {
      await loadPrices()
    }
    markInputsEdited({ autoSync: true, quoteMarket: false })
  }

  async function removeConsumablePriceOverride(resourceId) {
    const snap = unwrapPayload(await electronApi.crafting.removePriceOverride(resourceId))
    if (snap && Array.isArray(snap.records)) {
      priceSnapshot.value = {
        ...priceSnapshot.value,
        ...snap,
        overrides: snap.overrides ? { ...snap.overrides } : {},
        overrideAnomalies: Array.isArray(snap.overrideAnomalies) ? snap.overrideAnomalies : []
      }
    } else {
      await loadPrices()
    }
    markInputsEdited({ autoSync: true, quoteMarket: false })
  }

  async function parseTargetFromText(rawText, { autoRun = true } = {}) {
    const trimmed = String(rawText || '').trim()
    if (!trimmed) throw new Error('请粘贴有效的装备文本')
    if (typeof electronApi.crafting?.parseOptimizerTarget !== 'function') {
      throw new Error('当前环境暂未就绪成品目标解析接口')
    }
    parseLoading.value = true
    parseError.value = ''
    await cancelActivePlan()
    marketGeneration += 1
    try {
      const response = await electronApi.crafting.parseOptimizerTarget(trimmed)
      const normalized = normalizeParsedTargetDraft(response, trimmed)
      draft.value = normalized
      activePresetId.value = ''
      writeStoredActivePresetId('')
      marketExactBase.value = true
      marketPracticalMode.value = { ignoreCrafted: false, ignoreEldritch: false }
      marketQuote.value = null
      marketError.value = ''
      planResult.value = null
      planPhase.value = ''
      planError.value = ''
      selectedCandidateId.value = ''
      isDirty.value = true

      if (normalized.baseId && !bases.value.some((b) => b.id === normalized.baseId)) {
        bases.value = [
          {
            id: normalized.baseId,
            name: normalized.baseName || normalized.displayBaseName,
            displayName: normalized.displayBaseName || normalized.baseName,
            itemClass: normalized.itemClass,
            categoryPath: [normalized.itemClass || '装备'],
            requiredLevel: 1
          },
          ...bases.value
        ]
      }

      if (autoRun && canStartOptimization.value) {
        await runOptimizationAndMarketQuote({ quoteMarket: true, exactBase: true })
      }
      return normalized
    } catch (error) {
      parseError.value = error?.message || '无法解析装备文本，请确认粘贴了完整的 POE 装备信息'
      throw error
    } finally {
      parseLoading.value = false
    }
  }

  function resetManualDraft() {
    void cancelActivePlan()
    marketGeneration += 1
    draft.value = emptyDraft()
    baseCostInputs.value = emptyBaseCostInputs()
    customFracturedByTierId.value = {}
    customInfluencedByInfluence.value = {}
    customDonorByTierId.value = {}
    activePresetId.value = ''
    writeStoredActivePresetId('')
    planResult.value = null
    planPhase.value = ''
    planError.value = ''
    selectedCandidateId.value = ''
    marketExactBase.value = true
    marketPracticalMode.value = { ignoreCrafted: false, ignoreEldritch: false }
    marketQuote.value = null
    marketError.value = ''
    valueMode.value = false
    hasEvaluatedOnce.value = false
    isDirty.value = false
  }

  function setBaseSelection(baseEntry, { itemLevel = null, autoSync = false } = {}) {
    if (!baseEntry) return
    const prevBaseId = draft.value.baseId
    const nextBaseId = String(baseEntry.id || baseEntry.baseId || '')
    const baseChanged = Boolean(prevBaseId && prevBaseId !== nextBaseId)
    const nextItemClass = String(baseEntry.itemClass || '')
    const nextMaxAffixes = resolveBaseMaxAffixes(nextItemClass, baseEntry)

    draft.value = {
      ...draft.value,
      baseId: nextBaseId,
      baseName: String(baseEntry.name || baseEntry.baseName || ''),
      displayBaseName: String(baseEntry.displayName || baseEntry.displayBaseName || baseEntry.name || ''),
      itemClass: nextItemClass,
      maxAffixes: nextMaxAffixes,
      itemLevel: itemLevel != null
        ? Math.max(1, Math.min(100, Math.trunc(Number(itemLevel) || 86)))
        : Math.max(Number(baseEntry.requiredLevel) || 1, draft.value.itemLevel || 86),
      ...(baseChanged ? {
        explicitTargets: [],
        targetPools: createDefaultTargetPools(),
        eldritchTargets: { exarch: null, eater: null },
        unmappedLines: [],
        variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
      } : {})
    }
    if (baseChanged) {
      planResult.value = null
      marketQuote.value = null
    } else {
      ensureDraftTargetPools()
      clampAllPoolsToSideCapacity()
    }
    markInputsEdited({ autoSync, resetMarketExactBase: true })
  }

  function setItemLevel(nextLevel, { autoSync = true } = {}) {
    const normalized = Math.max(1, Math.min(100, Math.trunc(Number(nextLevel) || 86)))
    if (draft.value.itemLevel === normalized) return
    draft.value.itemLevel = normalized
    markInputsEdited({ autoSync })
  }

  function setValueMode(nextEnabled, { autoSync = true } = {}) {
    const normalized = Boolean(nextEnabled)
    if (valueMode.value === normalized) return
    valueMode.value = normalized
    markInputsEdited({ autoSync, quoteMarket: true })
  }

  function setVariantMode(mode, { autoSync = true } = {}) {
    const normalized = mode === 'locked' ? 'locked' : 'auto'
    if (draft.value.variantMode === normalized) return
    draft.value.variantMode = normalized
    markInputsEdited({ autoSync, quoteMarket: false })
  }

  function setVariantConfig(patch = {}, { autoSync = true } = {}) {
    const current = draft.value.variant || { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const nextKind = patch.kind || current.kind || 'normal'
    const nextInfluences = Array.isArray(patch.influences) ? patch.influences.filter(Boolean).slice(0, 2) : current.influences
    const nextFractured = patch.fracturedTierId !== undefined ? patch.fracturedTierId : current.fracturedTierId
    const nextImplicits = Array.isArray(patch.implicits) ? patch.implicits.filter(Boolean).slice(0, 3) : current.implicits

    draft.value.variant = {
      kind: nextKind,
      influences: nextKind === 'influenced' ? nextInfluences : [],
      fracturedTierId: nextKind === 'fractured' ? nextFractured : null,
      implicits: nextKind === 'synthesized' ? nextImplicits : []
    }
    if (nextKind === 'influenced' || nextKind === 'synthesized') {
      draft.value.variantMode = 'locked'
      draft.value.eldritchTargets = { exarch: null, eater: null }
    }
    markInputsEdited({ autoSync })
  }

  let poolCounter = 1

  function computePoolReachableStats(pool) {
    const side = pool.side === 'suffix' ? 'suffix' : 'prefix'
    const allPoolsOnSide = ensureDraftTargetPools().filter((p) => p.side === side)
    const validIds = new Set(allPoolsOnSide.map((p) => p.id))
    const firstId = allPoolsOnSide[0]?.id || defaultPoolIdForSide(side)
    const sideTargets = (draft.value.explicitTargets || []).filter((t) => t.affixType === side && t.enabled !== false)
    const pinnedGroupIdsOnSide = new Set(
      sideTargets.filter((t) => t.pinned === true && t.groupId).map((t) => String(t.groupId))
    )
    const inPool = sideTargets.filter((t) => {
      const pid = t.poolId && validIds.has(t.poolId) ? t.poolId : firstId
      return pid === pool.id
    })
    const pinnedCount = inPool.filter((t) => t.pinned === true).length
    const optionalTargets = inPool.filter((t) => t.pinned !== true)
    const optionalUniqueGroups = countUniqueGroupIds(optionalTargets, pinnedGroupIdsOnSide)
    const maxReachable = pinnedCount + optionalUniqueGroups
    const sideCap = sideMaxAffixes.value[side] ?? 3
    const otherPoolsTargetSum = allPoolsOnSide
      .filter((p) => p.id !== pool.id)
      .reduce((s, p) => s + Math.max(0, Math.trunc(Number(p.targetCount) || 0)), 0)
    const remainingSideCap = Math.max(0, sideCap - otherPoolsTargetSum)
    return {
      enabledCount: inPool.length,
      pinnedCount,
      optionalUniqueGroups,
      maxReachable,
      sideCap,
      otherPoolsTargetSum,
      remainingSideCap
    }
  }

  function syncPoolTargetCount(poolId, { onAdd = false, prevEnabledCount = null } = {}) {
    const pools = ensureDraftTargetPools()
    const pool = pools.find((p) => p.id === poolId)
    if (!pool) return
    const stats = computePoolReachableStats(pool)
    const cur = Math.max(0, Math.trunc(Number(pool.targetCount) || 0))
    const maxAllowed = Math.min(stats.maxReachable, stats.remainingSideCap)

    if (onAdd) {
      const shouldAutoRaise = !pool.userEditedCount
        || (prevEnabledCount != null && cur === prevEnabledCount)
        || (cur === 0 && stats.maxReachable > 0)
      if (shouldAutoRaise) {
        pool.targetCount = maxAllowed
      } else if (cur < stats.pinnedCount) {
        pool.targetCount = Math.min(stats.pinnedCount, stats.remainingSideCap)
      }
      return
    }

    if (cur > stats.maxReachable) {
      pool.targetCount = stats.maxReachable
    } else if (!pool.userEditedCount && prevEnabledCount != null && cur === prevEnabledCount) {
      pool.targetCount = maxAllowed
    }
    if (pool.targetCount < stats.pinnedCount) {
      pool.targetCount = Math.min(stats.pinnedCount, stats.remainingSideCap)
    }
    if (stats.enabledCount === 0) {
      pool.targetCount = 0
      pool.userEditedCount = false
    }
  }

  function clampAllPoolsToSideCapacity() {
    const pools = ensureDraftTargetPools()
    for (const side of ['prefix', 'suffix']) {
      const sidePools = pools.filter((p) => p.side === side)
      let remaining = sideMaxAffixes.value[side] ?? 3
      for (const pool of sidePools) {
        const stats = computePoolReachableStats(pool)
        const nextCount = Math.min(Math.max(0, Math.trunc(Number(pool.targetCount) || 0)), stats.maxReachable, remaining)
        pool.targetCount = nextCount
        remaining = Math.max(0, remaining - nextCount)
      }
    }
  }

  function createSidePool(side, { label = '', autoSync = false } = {}) {
    const targetSide = side === 'suffix' ? 'suffix' : 'prefix'
    const pools = ensureDraftTargetPools()
    const existingOnSide = pools.filter((p) => p.side === targetSide)
    const sideCap = sideMaxAffixes.value[targetSide] ?? 3
    if (existingOnSide.length >= sideCap) {
      return { ok: false, reason: `${targetSide === 'suffix' ? '后缀' : '前缀'}最多可拆分 ${sideCap} 个独立匹配池` }
    }
    let nextNum = existingOnSide.length + 1
    let newId = `${targetSide}-pool-${++poolCounter}`
    while (pools.some((p) => p.id === newId)) {
      newId = `${targetSide}-pool-${++poolCounter}`
    }
    const created = {
      id: newId,
      side: targetSide,
      label: label || `匹配池 ${nextNum}`,
      targetCount: 0,
      userEditedCount: false
    }
    // Insert right after last pool of the same side
    let insertIdx = pools.length
    for (let i = pools.length - 1; i >= 0; i -= 1) {
      if (pools[i].side === targetSide) {
        insertIdx = i + 1
        break
      }
    }
    pools.splice(insertIdx, 0, created)
    if (autoSync) markInputsEdited({ autoSync: true })
    return { ok: true, pool: created }
  }

  function removeSidePool(poolId, { autoSync = true, mode = 'merge' } = {}) {
    const pools = ensureDraftTargetPools()
    const idx = pools.findIndex((p) => p.id === poolId)
    if (idx < 0) return { ok: false, reason: '未找到对应匹配池' }
    const pool = pools[idx]
    const siblings = pools.filter((p) => p.side === pool.side && p.id !== pool.id)
    if (!siblings.length) {
      return { ok: false, reason: '每侧至少需保留 1 个匹配池' }
    }
    const targetPool = siblings[0]
    const prevTargetEnabled = computePoolReachableStats(targetPool).enabledCount
    if (mode === 'clear') {
      draft.value.explicitTargets = draft.value.explicitTargets.filter((t) => t.poolId !== pool.id)
    } else {
      const targetModKey = (t) => String(t?.modifierId || t?.goalId || '').trim()
      const existingByKey = new Map()
      for (const t of draft.value.explicitTargets) {
        if (t.poolId === targetPool.id) {
          const key = targetModKey(t)
          if (key && !existingByKey.has(key)) existingByKey.set(key, t)
        }
      }
      const nextTargets = []
      for (const t of draft.value.explicitTargets) {
        if (t.poolId !== pool.id) {
          nextTargets.push(t)
          continue
        }
        const key = targetModKey(t)
        const existing = key ? existingByKey.get(key) : null
        if (existing) {
          existing.pinned = Boolean(existing.pinned || t.pinned)
          if (existing.enabled === false && t.enabled !== false) {
            existing.enabled = true
          }
          continue
        }
        t.poolId = targetPool.id
        if (key) existingByKey.set(key, t)
        nextTargets.push(t)
      }
      draft.value.explicitTargets = nextTargets
    }
    pools.splice(idx, 1)
    // Re-number default labels "匹配池 N" cleanly for remaining pools on this side
    const remainingOnSide = pools.filter((p) => p.side === pool.side)
    remainingOnSide.forEach((p, i) => {
      if (/^匹配池\s*\d+$/.test(String(p.label || '').trim())) {
        p.label = `匹配池 ${i + 1}`
      }
    })
    syncPoolTargetCount(targetPool.id, { onAdd: mode !== 'clear', prevEnabledCount: prevTargetEnabled })
    markInputsEdited({ autoSync })
    return { ok: true }
  }

  function setPoolTargetCount(poolId, nextCount, { autoSync = true } = {}) {
    const pools = ensureDraftTargetPools()
    const pool = pools.find((p) => p.id === poolId)
    if (!pool) return { ok: false, reason: '未找到对应匹配池' }
    const parsed = Math.trunc(Number(nextCount))
    if (!Number.isFinite(parsed) || parsed < 0) return { ok: false, reason: '达标数量无效' }
    const stats = computePoolReachableStats(pool)
    if (parsed < stats.pinnedCount) {
      return { ok: false, reason: `本池已钉住 ${stats.pinnedCount} 条必选词，需达标数不能低于 ${stats.pinnedCount}` }
    }
    if (parsed > stats.maxReachable) {
      return { ok: false, reason: `本池可用非冲突词缀组仅 ${stats.maxReachable} 组，无法设为 ${parsed}` }
    }
    if (parsed > stats.remainingSideCap) {
      return { ok: false, reason: `同侧各池合计达标数不能超过底材上限 ${stats.sideCap} 条` }
    }
    if (pool.targetCount === parsed) return { ok: true }
    pool.targetCount = parsed
    pool.userEditedCount = true
    markInputsEdited({ autoSync })
    return { ok: true }
  }

  function toggleTargetPinned(targetId, forcedPinned, { autoSync = true } = {}) {
    const item = draft.value.explicitTargets.find((t) => t.id === targetId)
    if (!item) return { ok: false, reason: '未找到目标词缀' }
    const nextPinned = forcedPinned !== undefined ? Boolean(forcedPinned) : !item.pinned
    if (item.pinned === nextPinned) return { ok: true, pinned: nextPinned }

    const pools = ensureDraftTargetPools()
    const sidePools = pools.filter((p) => p.side === item.affixType)
    const pool = sidePools.find((p) => p.id === item.poolId) || sidePools[0]
    if (!pool) return { ok: false, reason: '未找到所属匹配池' }
    item.poolId = pool.id

    if (nextPinned && item.enabled !== false) {
      // Check groupId conflict against already pinned required targets on the same side
      const gid = String(item.groupId || '').trim()
      if (gid) {
        const conflict = draft.value.explicitTargets.find(
          (other) => other.id !== item.id
            && other.affixType === item.affixType
            && other.enabled !== false
            && other.pinned === true
            && String(other.groupId || '').trim() === gid
        )
        if (conflict) {
          return {
            ok: false,
            reason: `「${item.name || item.text}」与已钉必选词「${conflict.name || conflict.text}」属于互斥词缀组，不能同时设为必选`
          }
        }
      }

      const statsBefore = computePoolReachableStats(pool)
      const newPinnedCount = statsBefore.pinnedCount + 1
      if (newPinnedCount > pool.targetCount) {
        if (newPinnedCount > statsBefore.remainingSideCap) {
          return {
            ok: false,
            reason: `钉住此词后本侧必选需求将超过底材上限 ${statsBefore.sideCap} 条，请先调低同侧其他池的达标数或取消其他必选词`
          }
        }
        pool.targetCount = newPinnedCount
      }
      // If pool.targetCount >= newPinnedCount: keep targetCount unchanged (auto shifts to pinned + (K - pinned) optional)!
      item.pinned = true
      // If pinning this groupId caused another unpinned same-groupId item in this pool to become unavailable, clamp targetCount if needed
      const statsAfter = computePoolReachableStats(pool)
      if (pool.targetCount > statsAfter.maxReachable) {
        pool.targetCount = Math.max(statsAfter.pinnedCount, statsAfter.maxReachable)
      }
    } else {
      item.pinned = nextPinned
      // When unpinning, keep pool.targetCount unchanged (already <= maxReachable)
    }

    markInputsEdited({ autoSync })
    return { ok: true, pinned: item.pinned, targetCount: pool.targetCount }
  }

  function toggleExplicitTarget(targetId, enabled, { autoSync = true } = {}) {
    const item = draft.value.explicitTargets.find((t) => t.id === targetId)
    if (!item) return
    const nextEnabled = enabled !== undefined ? Boolean(enabled) : !item.enabled
    if (item.enabled === nextEnabled) return
    const pools = ensureDraftTargetPools()
    const pool = pools.find((p) => p.id === item.poolId && p.side === item.affixType)
      || pools.find((p) => p.side === item.affixType)
    const prevEnabledCount = pool ? computePoolReachableStats(pool).enabledCount : null
    item.enabled = nextEnabled
    if (!nextEnabled) {
      item.pinned = false
    }
    if (pool) {
      syncPoolTargetCount(pool.id, { onAdd: nextEnabled, prevEnabledCount })
    }
    markInputsEdited({ autoSync })
  }

  function setExplicitTargetMinTier(targetId, minTierId, { autoSync = true } = {}) {
    const item = draft.value.explicitTargets.find((t) => t.id === targetId)
    if (!item || !minTierId || item.minTierId === minTierId) return
    item.minTierId = String(minTierId)
    const matched = (item.availableTiers || []).find((t) => t.tierId === item.minTierId)
    if (matched) {
      item.tierNumber = matched.tier
      item.minTier = matched.tier
      item.tierName = matched.tierName
      item.text = matched.text || item.text
      item.canBenchCraft = Boolean(matched.canBenchCraft)
      item.providerChannels = Array.isArray(matched.providerChannels) ? [...matched.providerChannels] : []
      item.isCraftedOnSource = Boolean(matched.isCrafted && !item.providerChannels.some((c) => c !== '工艺'))
      if (Array.isArray(matched.values) && matched.values.length) {
        item.values = matched.values
      }
    }
    markInputsEdited({ autoSync })
  }

  function addManualExplicitTarget(rawTarget, { autoSync = true, poolId = '' } = {}) {
    const pools = ensureDraftTargetPools()
    const side = rawTarget?.affixType === 'suffix' ? 'suffix' : 'prefix'
    const sidePools = pools.filter((p) => p.side === side)
    const requestedPoolId = String(poolId || rawTarget?.poolId || '')
    const targetPool = sidePools.find((p) => p.id === requestedPoolId) || sidePools[0]
    const resolvedPoolId = targetPool ? targetPool.id : defaultPoolIdForSide(side)
    const prevEnabledCount = targetPool ? computePoolReachableStats(targetPool).enabledCount : 0

    const normalized = normalizeExplicitTarget({
      ...rawTarget,
      poolId: resolvedPoolId,
      pinned: Boolean(rawTarget?.pinned),
      id: rawTarget?.id || `manual:${++manualTargetCounter}:${rawTarget?.modifierId || rawTarget?.minTierId || ''}`
    }, draft.value.explicitTargets.length)
    if (!normalized) return null

    // In match-pool mode: allow same `groupId` with distinct `modifierId` inside the same pool!
    // Only replace in-place when the exact same `modifierId` already exists in the same pool.
    const existingIdx = draft.value.explicitTargets.findIndex((t) => (
      t.affixType === normalized.affixType
      && (t.poolId || defaultPoolIdForSide(t.affixType)) === resolvedPoolId
      && t.modifierId
      && normalized.modifierId
      && t.modifierId === normalized.modifierId
    ))
    if (existingIdx >= 0) {
      draft.value.explicitTargets.splice(existingIdx, 1, {
        ...normalized,
        id: draft.value.explicitTargets[existingIdx].id,
        pinned: Boolean(draft.value.explicitTargets[existingIdx].pinned || normalized.pinned)
      })
    } else {
      draft.value.explicitTargets.push(normalized)
    }
    if (targetPool) {
      syncPoolTargetCount(targetPool.id, { onAdd: true, prevEnabledCount })
    }
    markInputsEdited({ autoSync })
    return normalized
  }

  function removeExplicitTarget(targetId, { autoSync = true } = {}) {
    const idx = draft.value.explicitTargets.findIndex((t) => t.id === targetId)
    if (idx < 0) return
    const removed = draft.value.explicitTargets[idx]
    const pools = ensureDraftTargetPools()
    const pool = pools.find((p) => p.id === removed.poolId && p.side === removed.affixType)
      || pools.find((p) => p.side === removed.affixType)
    const prevEnabledCount = pool ? computePoolReachableStats(pool).enabledCount : null
    draft.value.explicitTargets.splice(idx, 1)
    if (pool) {
      syncPoolTargetCount(pool.id, { onAdd: false, prevEnabledCount })
    }
    markInputsEdited({ autoSync })
  }

  function setEldritchTarget(source, slotPatch, { autoSync = true } = {}) {
    const side = source === 'eater' ? 'eater' : 'exarch'
    if (!slotPatch) {
      draft.value.eldritchTargets[side] = null
    } else {
      const current = draft.value.eldritchTargets[side] || {}
      const nextTier = slotPatch.tier ?? slotPatch.minTier
      const tierChanged = nextTier != null && current.tier != null && Number(nextTier) !== Number(current.tier)
      const familyChanged = slotPatch.familyId && current.familyId && String(slotPatch.familyId) !== String(current.familyId)
      const merged = { ...current, ...slotPatch }
      if (tierChanged || familyChanged) {
        const candidateTiers = Array.isArray(merged.tiers) ? merged.tiers : []
        const targetTierNum = Math.max(1, Math.min(6, Math.trunc(Number(nextTier ?? merged.tier) || 1)))
        const matchedTier = candidateTiers.find((entry) => Number(entry.tier) === targetTierNum) || null
        if (!slotPatch.tierId) {
          merged.tierId = matchedTier?.tierId || `${side}:${merged.familyId}:t${targetTierNum}`
        }
        if (!slotPatch.text && !slotPatch.displayText && matchedTier?.text) {
          merged.text = matchedTier.text
        }
      }
      draft.value.eldritchTargets[side] = normalizeEldritchSlot(merged, side)
    }
    markInputsEdited({ autoSync })
  }

  function setBaseCostInput(kind, patch = {}, { autoSync = true } = {}) {
    if (!baseCostInputs.value[kind]) return
    baseCostInputs.value[kind] = {
      ...baseCostInputs.value[kind],
      ...patch
    }
    markInputsEdited({ autoSync, quoteMarket: false })
  }

  function serializeTargetPoolsPayload() {
    const allViews = [...prefixPools.value, ...suffixPools.value]
    return allViews
      .filter((p) => p.enabledCount > 0 || p.targetCount > 0)
      .map((p) => ({
        id: p.id,
        side: p.side,
        label: p.label,
        targetCount: p.targetCount
      }))
  }

  function serializeActiveExplicitTargets() {
    const validIds = {
      prefix: new Set(prefixPools.value.map((p) => p.id)),
      suffix: new Set(suffixPools.value.map((p) => p.id))
    }
    const fallbackIds = {
      prefix: prefixPools.value[0]?.id || 'prefix-pool-1',
      suffix: suffixPools.value[0]?.id || 'suffix-pool-1'
    }
    return activeExplicitTargets.value.map((t) => {
      const side = t.affixType === 'suffix' ? 'suffix' : 'prefix'
      const pid = t.poolId && validIds[side].has(t.poolId) ? t.poolId : fallbackIds[side]
      return {
        ...t,
        poolId: pid,
        pinned: Boolean(t.pinned),
        availableTiers: [...(t.availableTiers || [])]
      }
    })
  }

  function buildPlanRequestPayload() {
    const targetPools = serializeTargetPoolsPayload()
    return {
      mode: 'finished-item',
      valueMode: Boolean(valueMode.value),
      baseId: draft.value.baseId,
      itemLevel: draft.value.itemLevel,
      variantMode: draft.value.variantMode === 'locked' ? 'locked' : 'auto',
      variant: {
        kind: draft.value.variant?.kind || 'normal',
        influences: [...(draft.value.variant?.influences || [])],
        fracturedTierId: draft.value.variant?.fracturedTierId || null,
        implicits: [...(draft.value.variant?.implicits || [])]
      },
      explicitTargets: serializeActiveExplicitTargets(),
      targetPools,
      eldritchTargets: {
        exarch: activeEldritchTargets.value.exarch ? { ...activeEldritchTargets.value.exarch } : null,
        eater: activeEldritchTargets.value.eater ? { ...activeEldritchTargets.value.eater } : null
      },
      baseCostOverrides: baseCostOverrides.value
    }
  }

  function buildMarketQuoteRequestPayload(
    exactBase = marketExactBase.value,
    practical = marketPracticalMode.value,
    { itemLevelOverride = null } = {}
  ) {
    const targetPools = serializeTargetPoolsPayload()
    const ignoreCraftedTargets = Boolean(practical?.ignoreCrafted)
    const ignoreEldritchTargets = Boolean(practical?.ignoreEldritch)
    const isValueMode = Boolean(valueMode.value)
    const canUseTopPlanIlvl = !isDirty.value && isValueMode && Boolean(topPlan.value?.valueMode) && Number(topPlan.value?.recommendedItemLevel) > 0
    const resolvedItemLevel = (itemLevelOverride !== null && itemLevelOverride !== undefined && Number(itemLevelOverride) > 0)
      ? Math.trunc(Number(itemLevelOverride))
      : (canUseTopPlanIlvl
          ? Math.trunc(Number(topPlan.value.recommendedItemLevel))
          : draft.value.itemLevel)
    return {
      kind: 'finished',
      baseId: draft.value.baseId,
      itemLevel: resolvedItemLevel,
      exactBase: Boolean(exactBase),
      ...(isValueMode ? { valueMode: true, ignoreTierMin: true } : {}),
      ...(ignoreCraftedTargets ? { ignoreCraftedTargets: true } : {}),
      ...(ignoreEldritchTargets ? { ignoreEldritchTargets: true } : {}),
      variant: {
        kind: draft.value.variant?.kind || 'normal',
        influences: [...(draft.value.variant?.influences || [])],
        fracturedTierId: draft.value.variant?.fracturedTierId || null,
        implicits: [...(draft.value.variant?.implicits || [])]
      },
      explicitTargets: serializeActiveExplicitTargets(),
      targetPools,
      eldritchTargets: {
        exarch: activeEldritchTargets.value.exarch ? { ...activeEldritchTargets.value.exarch } : null,
        eater: activeEldritchTargets.value.eater ? { ...activeEldritchTargets.value.eater } : null
      },
      league: priceSnapshot.value?.league || ''
    }
  }

  async function startPlanCalculation(options = {}) {
    ensurePlanEventSubscription()
    if (!canStartOptimization.value) {
      planError.value = targetValidationWarning.value || '请先选择底材并至少勾选一条目标词缀'
      return null
    }
    await cancelActivePlan()
    const myGeneration = ++planGeneration
    planRunning.value = true
    planPhase.value = 'quick'
    planProgress.value = { phase: 'quick', completed: 0, total: 1 }
    planError.value = ''
    isDirty.value = false
    hasEvaluatedOnce.value = true

    try {
      const request = buildPlanRequestPayload()
      const response = unwrapPayload(await electronApi.crafting.startPlan(request, options))
      if (myGeneration !== planGeneration) {
        if (response?.taskId) void electronApi.crafting.cancelPlan?.(response.taskId)
        return null
      }
      if (response?.result && !response?.taskId) {
        planResult.value = response.result
        planPhase.value = response.result.phase || 'refined'
        planRunning.value = false
        if (response.result.valid === false && Array.isArray(response.result.errors) && response.result.errors.length) {
          planError.value = formatPlanErrors(response.result.errors)
        }
        syncSelectedCandidate(response.result.plans)
        return response.result
      }
      activeTaskId.value = String(response?.taskId || '')
      if (!activeTaskId.value) {
        planRunning.value = false
      }
      return response
    } catch (error) {
      if (myGeneration === planGeneration) {
        planRunning.value = false
        activeTaskId.value = ''
        planError.value = error?.message || '启动最优路径求解失败'
      }
      throw error
    }
  }

  async function quoteFinishedMarket({
    exactBase = marketExactBase.value,
    ignoreCrafted = marketPracticalMode.value.ignoreCrafted,
    ignoreEldritch = marketPracticalMode.value.ignoreEldritch,
    itemLevel = null
  } = {}) {
    if (!hasActiveTargets.value) return null
    marketExactBase.value = Boolean(exactBase)
    marketPracticalMode.value = {
      ignoreCrafted: Boolean(ignoreCrafted),
      ignoreEldritch: Boolean(ignoreEldritch)
    }
    const reqGen = ++marketGeneration
    marketLoading.value = true
    marketError.value = ''

    if (typeof electronApi.crafting?.quoteOptimizerMarket !== 'function') {
      marketLoading.value = false
      marketQuote.value = {
        ok: false,
        quoteStatus: 'error',
        statusMode: 'instant',
        exactBase: marketExactBase.value,
        league: priceSnapshot.value?.league || '',
        matchedTotal: 0,
        referenceChaos: null,
        referenceDivine: null,
        dcRate: dcRate.value,
        sampleCount: 0,
        listings: [],
        tradeUrl: '',
        message: '当前运行环境暂未连接官方市集一口价询价服务'
      }
      return marketQuote.value
    }

    try {
      const payload = buildMarketQuoteRequestPayload(marketExactBase.value, marketPracticalMode.value, { itemLevelOverride: itemLevel })
      const res = unwrapPayload(await electronApi.crafting.quoteOptimizerMarket(payload))
      if (reqGen !== marketGeneration) return null
      const normalizedQuote = {
        ok: Boolean(res?.ok),
        quoteStatus: String(res?.quoteStatus || (res?.matchedTotal > 0 ? 'ok' : 'empty')),
        statusMode: String(res?.statusMode || 'instant'),
        exactBase: res?.exactBase !== undefined ? Boolean(res.exactBase) : marketExactBase.value,
        league: String(res?.league || priceSnapshot.value?.league || ''),
        matchedTotal: Number(res?.matchedTotal) || 0,
        referenceChaos: Number(res?.referenceChaos) > 0 ? Number(res.referenceChaos) : null,
        referenceDivine: Number(res?.referenceDivine) > 0 ? Number(res.referenceDivine) : null,
        dcRate: Number(res?.dcRate) > 0 ? Number(res.dcRate) : dcRate.value,
        sampleCount: Number(res?.sampleCount) || (Array.isArray(res?.listings) ? res.listings.length : 0),
        listings: normalizeMarketQuoteListings(res?.listings),
        tradeUrl: String(res?.tradeUrl || ''),
        poolFilterWarnings: Array.isArray(res?.poolFilterWarnings) ? res.poolFilterWarnings : [],
        practicalRelaxation: res?.practicalRelaxation || null,
        valueModeQuery: res?.valueModeQuery || null,
        specialBaseNotice: res?.specialBaseNotice || null,
        message: String(res?.message || '')
      }
      if (normalizedQuote.practicalRelaxation) {
        const rel = normalizedQuote.practicalRelaxation
        if (!rel.active) {
          marketPracticalMode.value = { ignoreCrafted: false, ignoreEldritch: false }
        } else {
          marketPracticalMode.value = {
            ignoreCrafted: (Number(rel.omittedCraftedCount) || 0) > 0,
            ignoreEldritch: (Number(rel.omittedEldritchCount) || 0) > 0
          }
        }
      }
      marketQuote.value = normalizedQuote
      return normalizedQuote
    } catch (error) {
      if (reqGen === marketGeneration) {
        marketError.value = error?.message || '市集一口价查询失败'
        marketQuote.value = {
          ok: false,
          quoteStatus: 'error',
          statusMode: 'instant',
          exactBase: marketExactBase.value,
          league: priceSnapshot.value?.league || '',
          matchedTotal: 0,
          referenceChaos: null,
          referenceDivine: null,
          dcRate: dcRate.value,
          sampleCount: 0,
          listings: [],
          tradeUrl: '',
          message: marketError.value
        }
      }
      return marketQuote.value
    } finally {
      if (reqGen === marketGeneration) {
        marketLoading.value = false
      }
    }
  }

  async function relaxMarketToClass() {
    return await quoteFinishedMarket({ exactBase: false })
  }

  async function restoreExactBaseMarket() {
    return await quoteFinishedMarket({ exactBase: true })
  }

  async function quotePracticalMarket({
    exactBase = marketExactBase.value,
    ignoreCrafted = hasPracticalCraftedTargets.value,
    ignoreEldritch = hasPracticalEldritchTargets.value
  } = {}) {
    return await quoteFinishedMarket({
      exactBase,
      ignoreCrafted: Boolean(ignoreCrafted),
      ignoreEldritch: Boolean(ignoreEldritch)
    })
  }

  async function restoreFullMarketQuery() {
    return await quoteFinishedMarket({
      exactBase: marketExactBase.value,
      ignoreCrafted: false,
      ignoreEldritch: false
    })
  }

  async function runOptimizationAndMarketQuote({ quoteMarket = true, exactBase = marketExactBase.value, planOptions = {} } = {}) {
    clearAutoSyncTimer()
    if (!canStartOptimization.value) {
      planError.value = targetValidationWarning.value || '请先选择底材并至少勾选一条目标词缀'
      return { plan: null, market: null }
    }
    const tasks = [
      startPlanCalculation(planOptions).catch(() => null),
      quoteMarket ? quoteFinishedMarket({ exactBase }).catch(() => null) : Promise.resolve(marketQuote.value)
    ]
    const [plan, market] = await Promise.all(tasks)
    return { plan, market }
  }

  function selectCandidate(candidateId) {
    selectedCandidateId.value = String(candidateId || '')
  }

  function loadPresets(storage = serverStorage) {
    const loaded = readStoredOptimizerPresets(storage)
    presets.value = loaded
    // Keep activePresetId strictly consistent with live draft: never restore a ghost
    // selection from storage when draft is empty (e.g. cold restart), so a single saved
    // preset can always be clicked to load and cannot be overwritten with a blank draft.
    if (!draft.value.baseId || !loaded.some((p) => p.id === activePresetId.value)) {
      activePresetId.value = ''
    }
    return loaded
  }

  function suggestPresetName() {
    const baseLabel = String(draft.value.displayBaseName || draft.value.baseName || '目标装备').trim()
    const baseTitle = `${baseLabel} · iLvl ${draft.value.itemLevel || 86}`
    const existingNames = new Set(presets.value.map((p) => p.name))
    if (!existingNames.has(baseTitle)) return baseTitle.slice(0, MAX_PRESET_NAME_LENGTH)
    let suffix = 2
    while (existingNames.has(`${baseTitle} (${suffix})`)) suffix += 1
    return `${baseTitle} (${suffix})`.slice(0, MAX_PRESET_NAME_LENGTH)
  }

  function savePreset(rawName = '', { overwriteId = '', storage = serverStorage } = {}) {
    const snapshot = buildOptimizerPresetSnapshot({
      draft: draft.value,
      baseCostInputs: baseCostInputs.value,
      customFracturedByTierId: customFracturedByTierId.value,
      customInfluencedByInfluence: customInfluencedByInfluence.value,
      customDonorByTierId: customDonorByTierId.value,
      valueMode: valueMode.value
    })
    const now = Date.now()
    const targetId = String(overwriteId || '').trim()
    const prevPresets = presets.value
    const prevActiveId = activePresetId.value
    if (targetId) {
      const idx = presets.value.findIndex((p) => p.id === targetId)
      if (idx < 0) return { ok: false, reason: '未找到要覆盖的预设' }
      const existing = presets.value[idx]
      const resolvedName = String(rawName || '').trim().slice(0, MAX_PRESET_NAME_LENGTH) || existing.name
      const updated = {
        ...existing,
        name: resolvedName,
        updatedAt: now,
        snapshot
      }
      const nextPresets = presets.value.map((p, i) => (i === idx ? updated : p))
      if (!writeStoredOptimizerPresets(nextPresets, storage)) {
        presets.value = prevPresets
        activePresetId.value = prevActiveId
        return { ok: false, reason: '本地存储写入失败（空间不足或存储受限），预设未更新' }
      }
      presets.value = nextPresets
      activePresetId.value = updated.id
      writeStoredActivePresetId(updated.id, storage)
      return { ok: true, preset: updated }
    }

    if (presets.value.length >= MAX_OPTIMIZER_PRESETS) {
      return { ok: false, reason: `预设数量已达上限（${MAX_OPTIMIZER_PRESETS} 个），请先删除不需要的预设` }
    }
    const name = String(rawName || '').trim().slice(0, MAX_PRESET_NAME_LENGTH) || suggestPresetName()
    const created = {
      id: `opt-preset-${now}-${++presetIdSeq}`,
      name,
      createdAt: now,
      updatedAt: now,
      snapshot
    }
    const nextPresets = [...presets.value, created]
    if (!writeStoredOptimizerPresets(nextPresets, storage)) {
      presets.value = prevPresets
      activePresetId.value = prevActiveId
      return { ok: false, reason: '本地存储写入失败（空间不足或存储受限），预设未保存' }
    }
    presets.value = nextPresets
    activePresetId.value = created.id
    writeStoredActivePresetId(created.id, storage)
    return { ok: true, preset: created }
  }

  async function applyPreset(presetId, { autoRun = false, storage = serverStorage } = {}) {
    const id = String(presetId || '').trim()
    const found = presets.value.find((p) => p.id === id)
    if (!found) return { ok: false, reason: '未找到对应预设' }

    await cancelActivePlan()
    marketGeneration += 1
    const restored = buildOptimizerPresetSnapshot(found.snapshot)

    draft.value = restored.draft
    baseCostInputs.value = restored.baseCostInputs
    customFracturedByTierId.value = restored.customFracturedByTierId
    customInfluencedByInfluence.value = restored.customInfluencedByInfluence
    customDonorByTierId.value = restored.customDonorByTierId
    valueMode.value = Boolean(restored.valueMode)

    if (restored.draft.baseId && !bases.value.some((b) => b.id === restored.draft.baseId)) {
      bases.value = [
        {
          id: restored.draft.baseId,
          name: restored.draft.baseName || restored.draft.displayBaseName,
          displayName: restored.draft.displayBaseName || restored.draft.baseName,
          itemClass: restored.draft.itemClass,
          maxAffixes: restored.draft.maxAffixes,
          categoryPath: [restored.draft.itemClass || '装备'],
          requiredLevel: 1
        },
        ...bases.value
      ]
    }

    planResult.value = null
    planPhase.value = ''
    planError.value = ''
    selectedCandidateId.value = ''
    marketExactBase.value = true
    marketPracticalMode.value = { ignoreCrafted: false, ignoreEldritch: false }
    marketQuote.value = null
    marketError.value = ''
    hasEvaluatedOnce.value = false
    isDirty.value = false

    activePresetId.value = found.id
    writeStoredActivePresetId(found.id, storage)

    if (autoRun && canStartOptimization.value) {
      await runOptimizationAndMarketQuote({ quoteMarket: true, exactBase: true })
    }
    return { ok: true, preset: found }
  }

  function renamePreset(presetId, nextName, { storage = serverStorage } = {}) {
    const id = String(presetId || '').trim()
    const trimmed = String(nextName || '').trim().slice(0, MAX_PRESET_NAME_LENGTH)
    if (!trimmed) return { ok: false, reason: '预设名称不能为空' }
    const idx = presets.value.findIndex((p) => p.id === id)
    if (idx < 0) return { ok: false, reason: '未找到对应预设' }
    const prevPresets = presets.value
    const updated = {
      ...presets.value[idx],
      name: trimmed,
      updatedAt: Date.now()
    }
    const nextPresets = presets.value.map((p, i) => (i === idx ? updated : p))
    if (!writeStoredOptimizerPresets(nextPresets, storage)) {
      presets.value = prevPresets
      return { ok: false, reason: '本地存储写入失败（空间不足或存储受限），预设未重命名' }
    }
    presets.value = nextPresets
    return { ok: true, preset: updated }
  }

  function deletePreset(presetId, { storage = serverStorage } = {}) {
    const id = String(presetId || '').trim()
    const exists = presets.value.some((p) => p.id === id)
    if (!exists) return { ok: false, reason: '未找到对应预设' }
    const prevPresets = presets.value
    const prevActiveId = activePresetId.value
    const nextPresets = presets.value.filter((p) => p.id !== id)
    if (!writeStoredOptimizerPresets(nextPresets, storage)) {
      presets.value = prevPresets
      activePresetId.value = prevActiveId
      return { ok: false, reason: '本地存储写入失败（空间不足或存储受限），预设未删除' }
    }
    presets.value = nextPresets
    if (activePresetId.value === id) {
      activePresetId.value = ''
      writeStoredActivePresetId('', storage)
    }
    return { ok: true }
  }

  // Hydrate persisted presets eagerly on store creation so preset list is ready immediately
  loadPresets()

  function dispose() {
    clearAutoSyncTimer()
    void cancelActivePlan()
    marketGeneration += 1
    searchBasesSeq += 1
    stopPlanEvents?.()
    stopPlanEvents = null
  }

  return {
    initialized,
    initializing,
    categories,
    bases,
    baseTotal,
    draft,
    baseCostInputs,
    customFracturedByTierId,
    customInfluencedByInfluence,
    customDonorByTierId,
    presets,
    activePresetId,
    activePreset,
    priceSnapshot,
    pricesLoading,
    priceError,
    parseLoading,
    parseError,
    activeTaskId,
    planRunning,
    planPhase,
    planProgress,
    planResult,
    planError,
    selectedCandidateId,
    marketExactBase,
    marketPracticalMode,
    marketLoading,
    marketQuote,
    marketError,
    hasPracticalCraftedTargets,
    hasPracticalEldritchTargets,
    canUsePracticalMarketCompare,
    isPracticalMarketActive,
    practicalSelfAddChaos,
    specialBaseRelaxedNotice,
    valueMode,
    autoSyncEnabled,
    isDirty,
    hasEvaluatedOnce,
    dcRate,
    sideMaxAffixes,
    prefixTargets,
    suffixTargets,
    prefixPools,
    suffixPools,
    prefixRequiredSlots,
    suffixRequiredSlots,
    hasAnyActiveMatchPool,
    activeExplicitTargets,
    activePrefixCount,
    activeSuffixCount,
    activeEldritchTargets,
    hasActiveTargets,
    targetValidationWarning,
    canStartOptimization,
    baseCostOverrides,
    plans,
    topPlan,
    selectedPlan,
    planMissingPriceLabels,
    planStatus,
    marketVerdict,
    overrideCount,
    overrideAnomalies,
    overrideAnomalyCount,
    initializeOptimizer,
    searchBases,
    loadPrices,
    refreshPrices,
    setConsumablePriceOverride,
    removeConsumablePriceOverride,
    parseTargetFromText,
    resetManualDraft,
    setBaseSelection,
    setItemLevel,
    setValueMode,
    setVariantMode,
    setVariantConfig,
    createSidePool,
    removeSidePool,
    setPoolTargetCount,
    toggleTargetPinned,
    toggleExplicitTarget,
    setExplicitTargetMinTier,
    addManualExplicitTarget,
    removeExplicitTarget,
    setEldritchTarget,
    setBaseCostInput,
    buildPlanRequestPayload,
    buildMarketQuoteRequestPayload,
    startPlanCalculation,
    quoteFinishedMarket,
    relaxMarketToClass,
    restoreExactBaseMarket,
    quotePracticalMarket,
    restoreFullMarketQuery,
    runOptimizationAndMarketQuote,
    cancelActivePlan,
    selectCandidate,
    handlePlanEvent,
    loadPresets,
    suggestPresetName,
    savePreset,
    applyPreset,
    renamePreset,
    deletePreset,
    dispose
  }
})
