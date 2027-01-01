import {
  MERCENARY_ARCHETYPES,
  MERCENARY_AURA_OPTIONS,
  MERCENARY_CURSE_OPTIONS,
  MERCENARY_GEAR_OPTIONS,
  MERCENARY_PRESETS,
  MERCENARY_ROLES,
  buildMercenaryCompanionXml,
  createEmptyMercenaryConfig,
  detectMercenaryBuildProfile,
  extractEmbeddedMercenaryFromXml,
  getMercenaryArchetype,
  getMercenaryGearById,
  getMercenaryPresetById,
  parseMercenaryPobXml,
  parseMercenaryWarrantText,
  resolveMercenarySupportEffects,
  sanitizeMercenaryConfig,
  toLuaMercenaryConfig
} from './pobMercenary.js'

export {
  MERCENARY_ARCHETYPES,
  MERCENARY_AURA_OPTIONS,
  MERCENARY_CURSE_OPTIONS,
  MERCENARY_GEAR_OPTIONS,
  MERCENARY_PRESETS,
  MERCENARY_ROLES,
  buildMercenaryCompanionXml,
  createEmptyMercenaryConfig,
  detectMercenaryBuildProfile,
  extractEmbeddedMercenaryFromXml,
  getMercenaryArchetype,
  getMercenaryGearById,
  getMercenaryPresetById,
  parseMercenaryPobXml,
  parseMercenaryWarrantText,
  resolveMercenarySupportEffects,
  sanitizeMercenaryConfig,
  toLuaMercenaryConfig
}

export const ADVISOR_OBJECTIVES = Object.freeze({
  balanced: { id: 'balanced', label: '均衡提升', dpsWeight: 0.6, ehpWeight: 0.4 },
  dps: { id: 'dps', label: '极限输出', dpsWeight: 0.9, ehpWeight: 0.1 },
  ehp: { id: 'ehp', label: '生存抗揍', dpsWeight: 0.25, ehpWeight: 0.75 }
})

export const MINION_ADAPTIVE_WEIGHTS = Object.freeze({
  healthy: Object.freeze({
    balanced: Object.freeze({ dpsWeight: 0.54, ehpWeight: 0.32, minionWeight: 0.14 }),
    dps: Object.freeze({ dpsWeight: 0.84, ehpWeight: 0.09, minionWeight: 0.07 }),
    ehp: Object.freeze({ dpsWeight: 0.20, ehpWeight: 0.52, minionWeight: 0.28 })
  }),
  fragile: Object.freeze({
    balanced: Object.freeze({ dpsWeight: 0.45, ehpWeight: 0.25, minionWeight: 0.30 }),
    dps: Object.freeze({ dpsWeight: 0.75, ehpWeight: 0.08, minionWeight: 0.17 }),
    ehp: Object.freeze({ dpsWeight: 0.15, ehpWeight: 0.45, minionWeight: 0.40 })
  })
})

export function computeEffectiveMinionSurvPct(delta, before = null, after = null) {
  if (!delta || typeof delta !== 'object') return 0
  if (
    before == null &&
    after == null &&
    delta.minionEffectiveSurvPct != null &&
    Number.isFinite(Number(delta.minionEffectiveSurvPct))
  ) {
    return Number(delta.minionEffectiveSurvPct)
  }
  const lifePct = Number.isFinite(Number(delta.minionLifePct)) ? Number(delta.minionLifePct) : 0
  const rawEhpPct = Number.isFinite(Number(delta.minionEhpPct)) ? Number(delta.minionEhpPct) : 0
  const physPct = Number.isFinite(Number(delta.minionPhysMaxHitPct)) ? Number(delta.minionPhysMaxHitPct) : 0
  const elePct = Number.isFinite(Number(delta.minionEleMaxHitPct)) ? Number(delta.minionEleMaxHitPct) : 0

  let basePct
  if (rawEhpPct > 0) {
    const anchor = Math.max(physPct, elePct, lifePct, 0)
    const cap = Math.min(80, 15 + anchor * 1.5)
    basePct = Math.min(rawEhpPct, cap)
  } else {
    basePct = Math.min(rawEhpPct, lifePct)
  }

  let bEleMiss = 0
  let aEleMiss = 0
  if (before && after) {
    bEleMiss = Math.max(0, (Number(before.minionFireResMax) || 75) - (Number(before.minionFireRes) || 0)) +
      Math.max(0, (Number(before.minionColdResMax) || 75) - (Number(before.minionColdRes) || 0)) +
      Math.max(0, (Number(before.minionLightningResMax) || 75) - (Number(before.minionLightningRes) || 0))
    aEleMiss = Math.max(0, (Number(after.minionFireResMax) || 75) - (Number(after.minionFireRes) || 0)) +
      Math.max(0, (Number(after.minionColdResMax) || 75) - (Number(after.minionColdRes) || 0)) +
      Math.max(0, (Number(after.minionLightningResMax) || 75) - (Number(after.minionLightningRes) || 0))
  } else if (
    delta.minionEleMissBefore != null && Number.isFinite(Number(delta.minionEleMissBefore)) &&
    delta.minionEleMissAfter != null && Number.isFinite(Number(delta.minionEleMissAfter))
  ) {
    bEleMiss = Number(delta.minionEleMissBefore)
    aEleMiss = Number(delta.minionEleMissAfter)
  }
  const eleRepairBonus = Math.max(-18, Math.min(12, (bEleMiss - aEleMiss) * 0.25))

  let bChaosShort = 0
  let aChaosShort = 0
  if (before && after) {
    bChaosShort = Math.max(0, 20 - (before.minionChaosRes != null && Number.isFinite(Number(before.minionChaosRes)) ? Number(before.minionChaosRes) : 20))
    aChaosShort = Math.max(0, 20 - (after.minionChaosRes != null && Number.isFinite(Number(after.minionChaosRes)) ? Number(after.minionChaosRes) : 20))
  } else if (
    delta.minionChaosShortBefore != null && Number.isFinite(Number(delta.minionChaosShortBefore)) &&
    delta.minionChaosShortAfter != null && Number.isFinite(Number(delta.minionChaosShortAfter))
  ) {
    bChaosShort = Number(delta.minionChaosShortBefore)
    aChaosShort = Number(delta.minionChaosShortAfter)
  }
  const chaosRepairBonus = Math.max(-8, Math.min(6, (bChaosShort - aChaosShort) * 0.12))

  const rawTotal = Math.max(-100, Math.min(80, basePct + eleRepairBonus + chaosRepairBonus))
  return Number(rawTotal.toFixed(2))
}

export function resolveMinionScoreWeights(objective = 'balanced', fragile = false) {
  const norm = normalizeObjective(objective)
  const tier = fragile ? MINION_ADAPTIVE_WEIGHTS.fragile : MINION_ADAPTIVE_WEIGHTS.healthy
  return tier[norm] || tier.balanced
}

export const ADVISOR_SORT_MODES = Object.freeze({
  max_upgrade: { id: 'max_upgrade', label: '极限提升' },
  value_per_divine: { id: 'value_per_divine', label: '每 D 性价比' }
})

export const MIN_ROI_COST_DIVINE = 0.05

export function normalizeSortMode(mode) {
  return ADVISOR_SORT_MODES[mode] ? mode : 'max_upgrade'
}

/**
 * Parse a human-readable PoE price string (e.g. "10 D", "80 C", "约 2.5D",
 * "10 D（含 38C 工艺改造）") into an approximate Divine Orb cost.
 */
export function parsePriceTextToDivine(priceText, dcRate = 150) {
  const raw = String(priceText || '').trim()
  if (!raw) return null
  const rate = Number(dcRate) > 0 ? Number(dcRate) : 150
  // Take primary listing price before any parenthetical craft breakdown
  const primary = raw.split(/[（(]/)[0].trim()
  const match = primary.match(/(\d+(?:\.\d+)?)\s*(d(?:iv(?:ine)?)?|c(?:haos)?|e(?:xa(?:lted)?)?|mirror|神圣石?|混沌石?|崇高石?|镜子|点金石?)\b/i) ||
    primary.match(/(\d+(?:\.\d+)?)\s*(D|C|E|神圣石?|混沌石?|崇高石?|镜子|点金石?)/)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = String(match[2] || '').toLowerCase()
  if (unit === 'd' || unit.startsWith('div') || unit.startsWith('神圣')) {
    return Number(amount.toFixed(4))
  }
  if (unit === 'c' || unit.startsWith('chaos') || unit.startsWith('混沌')) {
    return Number((amount / rate).toFixed(4))
  }
  if (unit === 'e' || unit.startsWith('exa') || unit.startsWith('崇高')) {
    return Number(((amount * 15) / rate).toFixed(4))
  }
  if (unit.startsWith('点金')) {
    return Number(((amount * 0.2) / rate).toFixed(4))
  }
  if (unit === 'mirror' || unit.startsWith('镜子')) {
    return Number((amount * 700).toFixed(2))
  }
  return null
}

function formatRoiMetricValue(val) {
  if (!Number.isFinite(val) || val <= 0) return ''
  if (val >= 100) return String(Math.round(val))
  if (val >= 1) return val.toFixed(1)
  if (val >= 0.01) return val.toFixed(2)
  if (val >= 0.001) return val.toFixed(3)
  return '<0.01'
}

function formatCompactDivine(val) {
  const n = Number(val)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n >= 10) return `${Number(n.toFixed(1))} D`
  return `${Number(n.toFixed(2))} D`
}

function formatCompactChaos(val) {
  const n = Number(val)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n >= 10) return `${Math.round(n)} C`
  return `${Number(n.toFixed(1))} C`
}

/**
 * Resolve stable ROI (gain per Divine Orb) display metadata for any recommendation or trade card.
 * Works across both "max_upgrade" and "value_per_divine" modes, preserves small high-price
 * precision (e.g. +0.52%/D, +0.13%/D, +0.007%/D) without rounding to 0.0%, and gracefully
 * backfills ROI from price/delta when loading legacy cached cards.
 */
export function resolveCardRoiDisplay(card, options = {}) {
  if (!card || typeof card !== 'object') return null
  const rate = Number(options?.dcRate || card?.dcRate || card?.costEstimate?.dcRate || card?.craftCost?.dcRate) > 0
    ? Number(options?.dcRate || card?.dcRate || card?.costEstimate?.dcRate || card?.craftCost?.dcRate)
    : 150
  const objective = normalizeObjective(options?.objective || card?.objective || 'balanced')
  const pref = ADVISOR_OBJECTIVES[objective]

  let effScore = Number(card.effectiveScore ?? card.score)
  if (!Number.isFinite(effScore) || effScore <= 0) {
    const dpsPct = Number(card.delta?.dpsPct) || 0
    const ehpPct = Number(card.delta?.ehpPct) || 0
    let derived
    if (card.delta?.minionSurvivalActive === true) {
      const mWeights = resolveMinionScoreWeights(objective, card.delta?.minionFragile === true)
      const mSurv = computeEffectiveMinionSurvPct(card.delta)
      derived = Number((dpsPct * mWeights.dpsWeight + ehpPct * mWeights.ehpWeight + mSurv * mWeights.minionWeight).toFixed(2))
    } else {
      derived = Number((dpsPct * pref.dpsWeight + ehpPct * pref.ehpWeight).toFixed(2))
    }
    effScore = derived > 0 ? derived : 0
  }

  const craftCostDivine = Number(card.craftCostDivine) > 0
    ? Number(card.craftCostDivine)
    : (Number(card.craftCostChaos) > 0 ? Number((Number(card.craftCostChaos) / rate).toFixed(4)) : 0)
  const craftCostChaos = Number(card.craftCostChaos) > 0
    ? Number(card.craftCostChaos)
    : (craftCostDivine > 0 ? Number((craftCostDivine * rate).toFixed(1)) : 0)

  let listingDivine = Number(card.listingPriceDivine ?? card.priceDivine)
  if (!Number.isFinite(listingDivine) || listingDivine <= 0) {
    listingDivine = parsePriceTextToDivine(card.priceText || card.costDisplayText || card.costEstimate?.displayText, rate)
  }

  let totalCostDivine = Number(card.totalCostDivine)
  if (!Number.isFinite(totalCostDivine) || totalCostDivine <= 0) {
    if (Number.isFinite(listingDivine) && listingDivine > 0) {
      totalCostDivine = Number((listingDivine + craftCostDivine).toFixed(4))
    } else if (Number(card.costEstimate?.divine) > 0) {
      totalCostDivine = Number(card.costEstimate.divine)
    } else if (craftCostDivine > 0) {
      totalCostDivine = craftCostDivine
    } else {
      totalCostDivine = null
    }
  }

  let valuePerDivine = Number(card.valuePerDivine)
  if (!Number.isFinite(valuePerDivine) || valuePerDivine <= 0) {
    if (totalCostDivine != null && totalCostDivine > 0 && effScore > 0) {
      const denom = Math.max(totalCostDivine, MIN_ROI_COST_DIVINE)
      const raw = effScore / denom
      valuePerDivine = Number(raw.toFixed(raw >= 0.05 ? 2 : 4))
    } else {
      return null
    }
  }

  const formatted = formatRoiMetricValue(valuePerDivine)
  if (!formatted) return null
  const signedMetric = formatted.startsWith('<') ? `+<0.01%/D` : `+${formatted}%/D`
  const shortText = `性价比 ${signedMetric}`

  const rawPriceText = String(card.priceText || card.costDisplayText || card.costEstimate?.displayText || '').trim()
  const isChaosPriced = /(?:^|\s)\d+(?:\.\d+)?\s*(?:c\b|C\b|混沌)/.test(rawPriceText.split(/[（(]/)[0]) &&
    !/(?:^|\s)\d+(?:\.\d+)?\s*(?:d\b|D\b|神圣)/.test(rawPriceText.split(/[（(]/)[0])

  const tooltipParts = []
  if (effScore > 0) {
    const dpsVal = card.delta?.dpsPct != null ? Number(card.delta.dpsPct) : null
    const ehpVal = card.delta?.ehpPct != null ? Number(card.delta.ehpPct) : null
    const mSurvVal = card.delta?.minionSurvivalActive === true ? computeEffectiveMinionSurvPct(card.delta) : null
    const mPart = mSurvVal != null && Math.abs(mSurvVal) >= 0.5
      ? ` / 召唤生存 ${mSurvVal >= 0 ? '+' : ''}${mSurvVal.toFixed(1)}%`
      : ''
    const deltaDetail = (dpsVal != null || ehpVal != null)
      ? `（DPS ${dpsVal >= 0 ? '+' : ''}${(dpsVal || 0).toFixed(1)}% / EHP ${ehpVal >= 0 ? '+' : ''}${(ehpVal || 0).toFixed(1)}%${mPart}）`
      : ''
    tooltipParts.push(`综合提升 +${effScore.toFixed(2)}%${deltaDetail}`)
  }

  if (totalCostDivine != null && totalCostDivine > 0) {
    const totalChaos = Number((totalCostDivine * rate).toFixed(1))
    if (listingDivine != null && listingDivine > 0 && craftCostChaos > 0) {
      const baseLabel = card.priceText || formatCompactDivine(listingDivine)
      tooltipParts.push(`总成本约 ${formatCompactDivine(totalCostDivine)}（挂单 ${baseLabel} + 改造约 ${formatCompactChaos(craftCostChaos)}）`)
    } else if (isChaosPriced || totalCostDivine < 0.75) {
      const chaosLabel = formatCompactChaos(totalChaos)
      tooltipParts.push(`总成本约 ${rawPriceText || chaosLabel}（按 ${Math.round(rate)}C=1D 折算约 ${formatCompactDivine(totalCostDivine)}）`)
    } else {
      tooltipParts.push(`总成本 ${card.costDisplayText || card.priceText || formatCompactDivine(totalCostDivine)}`)
    }

    const per10C = effScore > 0 && totalChaos > 0 ? (effScore / Math.max(totalChaos, rate * MIN_ROI_COST_DIVINE)) * 10 : null
    const per10CText = (isChaosPriced || totalCostDivine < 1) && per10C != null && per10C > 0
      ? `（约每 10C +${formatRoiMetricValue(per10C)}%）`
      : ''
    const floorHint = totalCostDivine < MIN_ROI_COST_DIVINE ? '，极低成本按 0.05D 下限防失真' : ''
    tooltipParts.push(`每 1D 综合提升 ${signedMetric.replace('/D', '')}${per10CText}${floorHint}`)
  } else {
    tooltipParts.push(`每 1D 综合提升 ${signedMetric.replace('/D', '')}`)
  }

  return {
    valuePerDivine,
    formattedValue: formatted,
    compactText: signedMetric,
    shortText,
    tooltip: tooltipParts.join(' · '),
    isHot: Boolean(card.isHighRoiLowCost),
    totalCostDivine,
    effScore
  }
}

export const MAX_CHARACTER_LEVEL = 100
export const LEVEL_UP_GROUP_KEY = 'passive:levelUp'

const AWAKENED_GEM_NAME_RE = /(?:^|\b)Awakened\b|[（(【]\s*强辅\s*[）)】]|强辅[·:：]|^觉醒[·:：]?.*辅助/iu

export function isAwakenedGemName(name) {
  const text = String(name || '').trim()
  if (!text) return false
  return AWAKENED_GEM_NAME_RE.test(text)
}

export function isAwakenedGemCard(card) {
  if (!card || typeof card !== 'object') return false
  if (card.subType === 'awakened') return true
  const patch = card.patch
  if (patch && (patch.type === 'upgradeGem' || patch.type === 'replaceGem')) {
    if (isAwakenedGemName(patch.gemName)) return true
  }
  if (patch && (patch.type === 'replaceSupports' || patch.type === 'replaceSupportSet' || patch.type === 'replaceMainSupports' || patch.type === 'replaceSkillSupports')) {
    if (Array.isArray(patch.supports) && patch.supports.some(s => isAwakenedGemName(s?.name || s?.gemName))) {
      return true
    }
  }
  if (card.category === 'gem' || (card.category === 'reference' && (card.subType === 'gem' || card.subType === 'supportSet'))) {
    if (isAwakenedGemName(card.title) || isAwakenedGemName(card.subtitle)) return true
  }
  return false
}

export function filterAwakenedGemCards(cards = []) {
  if (!Array.isArray(cards)) return []
  return cards.filter(card => !isAwakenedGemCard(card))
}

/**
 * Compute how many level-up passive points remain before PoE 1's level cap (100).
 * Returns null when level is unknown/invalid, and 0 for level >= 100.
 */
export function getRemainingLevelUpPoints(level) {
  if (level == null || level === '') return null
  const parsed = Number(level)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.max(0, MAX_CHARACTER_LEVEL - Math.floor(parsed))
}

export function isMaxLevelCharacter(level) {
  const remaining = getRemainingLevelUpPoints(level)
  return remaining !== null && remaining <= 0
}

/**
 * Identify passive recommendation cards that require spending net-new level-up passive points
 * (as opposed to 0-cost mastery swaps or net-zero/point-saving respec swaps).
 */
export function isLevelUpPassiveCard(card) {
  if (!card || card.category !== 'passive') return false
  if (card.subType === 'next' || card.subType === 'multiNext') return true
  if (
    card.patch?.type === 'modifyNodes' &&
    (!card.patch.removeNodeIds || card.patch.removeNodeIds.length === 0) &&
    Array.isArray(card.patch.addNodeIds) &&
    card.patch.addNodeIds.length > 0
  ) {
    return true
  }
  if (
    card.patch?.type === 'setMastery' &&
    card.patch.oldEffectId == null &&
    Array.isArray(card.patch.addNodeIds) &&
    card.patch.addNodeIds.length > 0
  ) {
    return true
  }
  return false
}

export function getPassiveCardNetPointCost(card) {
  if (!card || card.category !== 'passive') return 0
  if (isLevelUpPassiveCard(card)) {
    const cost = Number(card.pointCost) || card.patch?.addNodeIds?.length || 1
    return Math.max(1, Math.floor(cost))
  }
  if (card.subType === 'swap' || card.subType === 'branchSwap') {
    const cost = Number(card.pointCost) || card.patch?.addNodeIds?.length || 0
    const freed = Number(card.pointsFreed) || card.patch?.removeNodeIds?.length || 0
    return Math.max(0, Math.floor(cost - freed))
  }
  return 0
}

export function filterPassiveCardsForLevel(cards = [], level) {
  if (!Array.isArray(cards)) return []
  const remaining = getRemainingLevelUpPoints(level)
  if (remaining === null) return cards
  return cards.filter(card => {
    if (!card || card.category !== 'passive') return true
    const netCost = getPassiveCardNetPointCost(card)
    if (isLevelUpPassiveCard(card)) {
      return remaining > 0 && netCost <= remaining
    }
    return netCost <= remaining
  })
}

export const ADVISOR_SCENARIOS = Object.freeze({
  mapping: { id: 'mapping', label: '常规刷图', enemyIsBoss: 'None' },
  pinnacle: { id: 'pinnacle', label: '终局 Boss', enemyIsBoss: 'Pinnacle' }
})

export const ADVISOR_COMPUTE_MODES = Object.freeze({
  local: { id: 'local', label: '本地 PoB' },
  online: { id: 'online', label: '在线 PoB' }
})

export function normalizeComputeMode(mode) {
  return mode === 'online' ? 'online' : (mode === 'local' ? 'local' : null)
}

export const ONLINE_ANALYSIS_STAGES = Object.freeze([
  { id: 'load', label: '加载构筑与配置' },
  { id: 'gems', label: '宝石升级试算' },
  { id: 'anoints', label: '项链涂油遍历' },
  { id: 'passives', label: '天赋专精与分支' },
  { id: 'slot_weights', label: '槽位缺口与权重' },
  { id: 'watchers_eye', label: '守望之眼排行' }
])

export const ONLINE_STAGE_LABEL_MAP = Object.freeze(
  Object.fromEntries(ONLINE_ANALYSIS_STAGES.map(s => [s.id, s.label]))
)

export function formatWaitDuration(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return ''
  const sec = Math.max(0, Math.round(Number(seconds)))
  if (sec < 60) return `${sec} 秒`
  const mins = Math.floor(sec / 60)
  const rem = sec % 60
  if (rem === 0) return `${mins} 分钟`
  return `${mins} 分 ${rem} 秒`
}

export const ADVISOR_ERROR_CODES = Object.freeze({
  POB_NOT_INSTALLED: 'POB_NOT_INSTALLED',
  POB_VERSION_OUTDATED: 'POB_VERSION_OUTDATED',
  ENGINE_UNAVAILABLE: 'ENGINE_UNAVAILABLE',
  ENGINE_TIMEOUT: 'ENGINE_TIMEOUT',
  XML_INVALID: 'XML_INVALID',
  INVALID_BUILD_INPUT: 'INVALID_BUILD_INPUT',
  POE2_UNSUPPORTED: 'POE2_UNSUPPORTED',
  RATE_LIMITED: 'RATE_LIMITED',
  BUILD_NOT_LOADED: 'BUILD_NOT_LOADED',
  TRADE_RATE_LIMITED: 'TRADE_RATE_LIMITED',
  TRADE_UNAUTHENTICATED: 'TRADE_UNAUTHENTICATED',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  PLAYER_NOT_IN_LEAGUE: 'PLAYER_NOT_IN_LEAGUE',
  HIDEOUT_TRAVEL_PRECONDITION: 'HIDEOUT_TRAVEL_PRECONDITION',
  LISTING_UNAVAILABLE: 'LISTING_UNAVAILABLE',
  AI_NOT_CONFIGURED: 'AI_NOT_CONFIGURED',
  AI_REQUEST_FAILED: 'AI_REQUEST_FAILED',
  CANCELLED: 'CANCELLED',
  TASK_ALREADY_RUNNING: 'TASK_ALREADY_RUNNING',
  ONLINE_UNAVAILABLE: 'POB_SERVICE_UNAVAILABLE',
  ONLINE_PAUSED: 'POB_SERVICE_PAUSED',
  ONLINE_DEVICE_BUSY: 'POB_DEVICE_BUSY',
  ONLINE_VERSION_REQUIRED: 'POB_VERSION_REQUIRED',
  ONLINE_VERSION_MISMATCH: 'POB_VERSION_MISMATCH',
  ONLINE_RATE_LIMITED: 'POB_RATE_LIMITED',
  ONLINE_JOB_TIMEOUT: 'POB_JOB_TIMEOUT',
  ONLINE_JOB_NOT_FOUND: 'POB_JOB_NOT_FOUND',
  ONLINE_RESULT_EXPIRED: 'POB_RESULT_EXPIRED',
  ONLINE_RESULT_ALREADY_DELIVERED: 'POB_RESULT_ALREADY_DELIVERED',
  ONLINE_PAYLOAD_TOO_LARGE: 'POB_PAYLOAD_TOO_LARGE',
  ONLINE_BATCH_LIMIT_EXCEEDED: 'POB_BATCH_LIMIT_EXCEEDED',
  ONLINE_COMPLEXITY_LIMIT_EXCEEDED: 'POB_COMPLEXITY_LIMIT_EXCEEDED',
  ONLINE_CREDENTIAL_INVALID: 'POB_JOB_CREDENTIAL_INVALID'
})

export const EQUIPMENT_SLOTS = Object.freeze([
  { id: 'Weapon 1', label: '主手武器', tradeCategory: 'weapon' },
  { id: 'Weapon 2', label: '副手/盾牌/箭袋', tradeCategory: 'offhand' },
  { id: 'Helmet', label: '头盔', tradeCategory: 'armour.helmet' },
  { id: 'Body Armour', label: '胸甲', tradeCategory: 'armour.chest' },
  { id: 'Gloves', label: '手套', tradeCategory: 'armour.gloves' },
  { id: 'Boots', label: '鞋子', tradeCategory: 'armour.boots' },
  { id: 'Amulet', label: '项链', tradeCategory: 'accessory.amulet' },
  { id: 'Ring 1', label: '左戒指', tradeCategory: 'accessory.ring' },
  { id: 'Ring 2', label: '右戒指', tradeCategory: 'accessory.ring' },
  { id: 'Belt', label: '腰带', tradeCategory: 'accessory.belt' }
])

export const SLOT_LABEL_MAP = Object.freeze(
  Object.fromEntries(EQUIPMENT_SLOTS.map(slot => [slot.id, slot.label]))
)

export function isJewelSlotName(slotName) {
  const s = String(slotName || '').trim()
  return /^Jewel \d+$/i.test(s) || /Abyssal Socket/i.test(s)
}

export function slotLabel(slotName) {
  const raw = String(slotName || '').trim()
  if (!raw) return '未知槽位'
  if (SLOT_LABEL_MAP[raw]) return SLOT_LABEL_MAP[raw]
  const abyssMatch = raw.match(/^(.+?)\s+Abyssal Socket\s+(\d+)$/i)
  if (abyssMatch) {
    const parentZh = SLOT_LABEL_MAP[abyssMatch[1]] || abyssMatch[1]
    return `${parentZh} · 深渊孔 ${abyssMatch[2]}`
  }
  const jewelMatch = raw.match(/^Jewel\s+(\d+)$/i)
  if (jewelMatch) {
    return `天赋珠宝孔 #${jewelMatch[1]}`
  }
  return raw
}

export function normalizeObjective(objective) {
  return ADVISOR_OBJECTIVES[objective] ? objective : 'balanced'
}

export function normalizeScenario(scenario) {
  return ADVISOR_SCENARIOS[scenario] ? scenario : 'pinnacle'
}

export function normalizeBudget(budget) {
  if (budget == null || budget === '') return null
  const value = Number(budget)
  return Number.isFinite(value) && value > 0 ? Math.min(value, 100000) : null
}

export function sanitizeRetainedModsBySlot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const result = {}
  for (const [slotName, entries] of Object.entries(input)) {
    const key = String(slotName || '').trim()
    if (!key || !Array.isArray(entries)) continue
    const seen = new Set()
    const cleanList = []
    for (const entry of entries) {
      const modKey = String(entry?.modKey || '').trim()
      if (!modKey || seen.has(modKey)) continue
      seen.add(modKey)
      const rawMin = entry?.min
      const parsedMin = rawMin === '' || rawMin === null || rawMin === undefined ? null : Number(rawMin)
      cleanList.push({
        modKey,
        min: Number.isFinite(parsedMin) ? parsedMin : null
      })
    }
    result[key] = cleanList
  }
  return result
}

export function createDefaultAdvisorPreferences() {
  return {
    objective: 'balanced',
    scenario: 'pinnacle',
    sortMode: 'max_upgrade',
    budgetDivine: 10,
    tradeOnlineStatus: 'instant',
    includeIntercepted: false,
    unlockedUniqueSlots: [],
    retainedModsBySlot: {}
  }
}

export const SPECTRE_CATALOG = Object.freeze([
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh', nameEn: 'Perfect Forest Tiger', nameZh: '完美森林猛虎', role: 'support', summary: '迅捷光环 + 狂怒球' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh', nameEn: 'Perfect Guardian Turtle', nameZh: '完美守护野龟', role: 'support', summary: '坚定光环 + 5% 物理减伤' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/KudukuHigh', nameEn: 'Perfect Spirit of Fortune', nameZh: '完美运势之魂', role: 'support', summary: '雷霆光环 + 闪电伤害幸运' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/VikingHigh', nameEn: 'Perfect Forest Warrior', nameZh: '完美森林战士', role: 'support', summary: '猛攻 + 扑杀' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/AdmiralHigh_', nameEn: 'Perfect Naval Officer', nameZh: '完美海军军官', role: 'support', summary: '精准光环 + 护体' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/GoddessHigh', nameEn: 'Perfect Judgemental Spirit', nameZh: '完美审判之魂', role: 'support', summary: '纪律光环 + 额外火焰/混沌伤害' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/CasterDemonHigh', nameEn: 'Perfect Pain Artist', nameZh: '完美苦痛尊师', role: 'support', summary: '狂热光环 + 30% 暴击伤害' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/OakHigh', nameEn: 'Perfect Warlord', nameZh: '完美督军', role: 'support', summary: '活力光环 + 耐力球' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/HarvestBirdHigh', nameEn: 'Perfect Primal Thunderbird', nameZh: '完美原始雷鸟', role: 'support', summary: '优雅光环 + 闪电曝晒' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/RobotArgusHigh__', nameEn: 'Perfect Hulking Miscreation', nameZh: '完美笨重畸怪', role: 'support', summary: '构造体 100% 增伤 / 30% 攻施速 + 物理额外闪电伤' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/GeofriHigh', nameEn: 'Perfect Blasphemer', nameZh: '完美亵渎者', role: 'support', summary: '惩击光环 + 无视免诅咒地面' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/SpiderLeaderHigh_', nameEn: 'Perfect Spider Matriarch', nameZh: '完美蛛巢主母', role: 'support', summary: '凋零效果提高 + 额外混沌伤害' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/Mannequin/MannequinHigh_', nameEn: 'Perfect Dark Marionette', nameZh: '完美黑暗木偶', role: 'support', summary: '死亡自爆焦灼并在 4 秒后自动复活' },
  { id: 'Metadata/Monsters/BloodChieftain/MonkeyChiefBloodEnrage', nameEn: 'Carnage Chieftain', nameZh: '冷血酋长', role: 'support', summary: '战吼提供狂怒球' },
  { id: 'Metadata/Monsters/BloodChieftain/MonkeyChiefBloodParasite', nameEn: 'Host Chieftain', nameZh: '宿主酋长', role: 'support', summary: '战吼提供暴击球' },
  { id: 'Metadata/Monsters/AtlasExiles/AdjudicatorInfluenceMonsters/AdjudicatorGrandMasterSpectre', nameEn: 'Arena Master', nameZh: '竞技场大师', role: 'support', summary: '20% 攻速/施速/移速/伤害增益' },
  { id: 'Metadata/Monsters/LeagueHellscape/PaleFaction/HellscapePaleElite2Spectre', nameEn: 'Pale Seraphim', nameZh: '苍白神使', role: 'support', summary: '使敌人承受伤害提高 15%' },
  { id: 'Metadata/Monsters/LeagueCrucible/Cold/Pyromaniac', nameEn: 'Forged Frostbearer', nameZh: '铸炼冰霜使徒', role: 'dps', summary: '主力冰冷投射物输出灵体' },
  { id: 'Metadata/Monsters/Revenant/RevenantMapBossStandalone_AtlasUber', nameEn: 'Wretched Defiler', nameZh: '扭曲渎神者', role: 'dps', summary: '主力闪电投射物输出灵体' },
  { id: 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/Hydra/HydraHigh_', nameEn: 'Perfect Hydra', nameZh: '完美九头蛇', role: 'dps', summary: '冰冷远程输出灵体 + 憎恨光环' }
])

export const ANIMATE_GUARDIAN_SLOTS = Object.freeze([
  {
    slotName: 'Weapon 1',
    label: '守卫武器',
    items: [
      {
        id: 'kingmaker',
        nameZh: '王者之刃（Kingmaker）',
        summary: '附近友军 +10 护体、+50% 暴伤、扑杀、+30% 稀有度',
        allyModLines: [
          'You and nearby Allies have +50% to Critical Strike Multiplier',
          'You and nearby Allies have Culling Strike',
          'You and nearby Allies have 30% increased Item Rarity'
        ],
        configInputs: {
          buffFortification: true,
          overrideFortification: 10
        },
        raw: `Rarity: UNIQUE
Kingmaker
Despot Axe
Quality: 20
Sockets: R-R-R
Item Level: 84
Implicits: 0
260% increased Physical Damage
10% increased Attack Speed
+100 to maximum Mana
Nearby Allies have 30% increased Item Rarity
Nearby Allies' spells have Culling Strike
Nearby Allies have Culling Strike
Nearby Allies have +10 to Maximum Fortification
Nearby Allies gain 10 Fortification
Nearby Allies have +50% to Critical Strike Multiplier`
      },
      {
        id: 'dying_breath',
        nameZh: '幽魂之息（Dying Breath）',
        summary: '附近友军 +18% 伤害、附近敌人诅咒效果 +18%',
        allyModLines: [
          'You and nearby Allies gain 18% increased Damage',
          'Nearby Enemies have 18% increased Effect of Curses on them'
        ],
        raw: `Rarity: UNIQUE
Dying Breath
Iron Staff
Quality: 20
Item Level: 84
Implicits: 1
+18% Chance to Block Attack Damage while wielding a Staff
18% increased Cast Speed
18% increased maximum Mana
18% increased Area of Effect of Aura Skills
18% increased Area of Effect of Hex Skills
Nearby Enemies have 18% increased Effect of Curses on them
Nearby Allies gain 18% increased Damage
18% increased effect of Non-Curse Auras from your Skills`
      },
      {
        id: 'sin_eater',
        nameZh: '罪恶吞噬者的叹息（Sign of the Sin Eater）',
        summary: '附近敌人施加的元素异常转移给守卫',
        raw: `Rarity: UNIQUE
Sign of the Sin Eater
Tyrant's Sekhem
Quality: 20
Item Level: 84
Implicits: 1
26% increased Elemental Damage
Grants Level 30 Smite Skill
+20 to Strength and Intelligence
Enemies inflict Elemental Ailments on you instead of nearby Allies`
      }
    ]
  },
  {
    slotName: 'Body Armour',
    label: '守卫胸甲',
    items: [
      {
        id: 'garb_of_the_ephemeral',
        nameZh: '无常法袍（Garb of the Ephemeral）',
        summary: '附近敌人无法暴击、附近友军行动速度不低于基础值',
        allyModLines: [
          'Nearby Enemies cannot deal Critical Strikes',
          "Action Speed cannot be modified to below Base Value"
        ],
        raw: `Rarity: UNIQUE
Garb of the Ephemeral
Savant's Robe
Quality: 20
Item Level: 84
Implicits: 0
+600 Strength and Intelligence Requirement
+18 to maximum Energy Shield per 10 Intelligence
+5% to Elemental Resistances per 100 Strength
Gain Divinity for 10 seconds on Hit
Nearby Allies' Action Speed cannot be modified to below Base Value
Nearby Enemies cannot deal Critical Strikes`
      },
      {
        id: 'doppelganger_guise',
        nameZh: '变形者外衣（Doppelganger Guise）',
        summary: '高额物理/混沌减伤与回复（守卫生存）',
        raw: `Rarity: UNIQUE
Doppelganger Guise
Sadist Garb
Quality: 20
Item Level: 84
Implicits: 0
Grants Level 20 Unhinge Skill
40% less Physical Damage taken while Sane
40% less Chaos Damage taken while Sane
Regenerate 10% of Life over one second when Hit while Sane`
      },
      {
        id: 'gruthkuls_pelt',
        nameZh: '欺诈獠牙（Gruthkul\'s Pelt）',
        summary: '高生命、秒回与物理增伤（守卫生存）',
        raw: `Rarity: UNIQUE
Gruthkul's Pelt
Wyrmscale Doublet
Quality: 20
Item Level: 84
Implicits: 0
100% increased Global Physical Damage
+220 to maximum Life
+35% to Cold Resistance
Regenerate 10% of Life per second`
      },
      {
        id: 'sporeguard',
        nameZh: '孢囊守卫（Sporeguard）',
        summary: '被击中污染地面（降低敌人伤害）+ 可额外涂油',
        raw: `Rarity: UNIQUE
Sporeguard
Saint's Hauberk
Quality: 20
Item Level: 84
Implicits: 0
220% increased Armour and Energy Shield
+20% to Chaos Resistance
Trigger Level 10 Contaminate when you Kill an Enemy
Enemies on Fungal Ground deal 10% less Damage`
      },
      {
        id: 'belly_of_the_beast',
        nameZh: '兽腹（Belly of the Beast）',
        summary: '35%~40% 最大生命与全抗（守卫过渡）',
        raw: `Rarity: UNIQUE
Belly of the Beast
Full Wyrmscale
Quality: 20
Item Level: 84
Implicits: 0
180% increased Armour
38% increased maximum Life
+15% to all Elemental Resistances`
      }
    ]
  },
  {
    slotName: 'Helmet',
    label: '守卫头盔',
    items: [
      {
        id: 'crown_of_the_tyrant_white',
        nameZh: '暴君王冠·白孔（混沌点伤）',
        summary: '附近敌人 -10% 全抗 + 48~72 混沌点伤',
        allyModLines: [
          'Nearby Enemies have -10% to all Resistances',
          'Adds 48 to 72 Chaos Damage',
          'Minions deal 48 to 72 additional Chaos Damage'
        ],
        raw: `Rarity: UNIQUE
Crown of the Tyrant
Magistrate Crown
Quality: 20
Sockets: W
Item Level: 84
Implicits: 0
Has 1 Socket
+120 to maximum Life
Nearby Enemies have -10% to all Resistances
You and Nearby Allies have 48 to 72 added Chaos Damage per White Socket`
      },
      {
        id: 'crown_of_the_tyrant_red',
        nameZh: '暴君王冠·红孔（火焰点伤）',
        summary: '附近敌人 -10% 全抗 + 64~96 火焰点伤',
        allyModLines: [
          'Nearby Enemies have -10% to all Resistances',
          'Adds 64 to 96 Fire Damage',
          'Minions deal 64 to 96 additional Fire Damage'
        ],
        raw: `Rarity: UNIQUE
Crown of the Tyrant
Magistrate Crown
Quality: 20
Sockets: R
Item Level: 84
Implicits: 0
Has 1 Socket
+120 to maximum Life
Nearby Enemies have -10% to all Resistances
You and Nearby Allies have 64 to 96 added Fire Damage per Red Socket`
      },
      {
        id: 'crown_of_the_tyrant_blue',
        nameZh: '暴君王冠·蓝孔（闪电点伤）',
        summary: '附近敌人 -10% 全抗 + 16~144 闪电点伤',
        allyModLines: [
          'Nearby Enemies have -10% to all Resistances',
          'Adds 16 to 144 Lightning Damage',
          'Minions deal 16 to 144 additional Lightning Damage'
        ],
        raw: `Rarity: UNIQUE
Crown of the Tyrant
Magistrate Crown
Quality: 20
Sockets: B
Item Level: 84
Implicits: 0
Has 1 Socket
+120 to maximum Life
Nearby Enemies have -10% to all Resistances
You and Nearby Allies have 16 to 144 added Lightning Damage per Blue Socket`
      },
      {
        id: 'crown_of_the_tyrant_green',
        nameZh: '暴君王冠·绿孔（冰霜点伤）',
        summary: '附近敌人 -10% 全抗 + 56~88 冰霜点伤',
        allyModLines: [
          'Nearby Enemies have -10% to all Resistances',
          'Adds 56 to 88 Cold Damage',
          'Minions deal 56 to 88 additional Cold Damage'
        ],
        raw: `Rarity: UNIQUE
Crown of the Tyrant
Magistrate Crown
Quality: 20
Sockets: G
Item Level: 84
Implicits: 0
Has 1 Socket
+120 to maximum Life
Nearby Enemies have -10% to all Resistances
You and Nearby Allies have 56 to 88 added Cold Damage per Green Socket`
      },
      {
        id: 'leer_cast',
        nameZh: '共鸣之面（Leer Cast）',
        summary: '附近友军 +50% 伤害（性价比极高）',
        allyModLines: [
          'You and nearby Allies gain 50% increased Damage'
        ],
        raw: `Rarity: UNIQUE
Leer Cast
Festival Mask
Quality: 20
Item Level: 84
Implicits: 0
30% reduced Damage
+30 to Dexterity
+60 to maximum Life
+60 to maximum Mana
You and nearby allies gain 50% increased Damage`
      },
      {
        id: 'mask_of_the_stitched_demon',
        nameZh: '缝合恶魔面罩（Mask of the Stitched Demon）',
        summary: '能量护盾转化为极高生命回复（守卫生存）',
        raw: `Rarity: UNIQUE
Mask of the Stitched Demon
Magistrate Crown
Quality: 20
Item Level: 84
Implicits: 0
+50 to Intelligence
+180 to maximum Energy Shield
Cannot gain Energy Shield
Eldritch Battery
Regenerate 1% of Life per second per 500 Maximum Energy Shield`
      }
    ]
  },
  {
    slotName: 'Gloves',
    label: '守卫手套',
    items: [
      {
        id: 'asenaths_gentle_touch',
        nameZh: '安赛娜丝的安抚之语（Asenath\'s Gentle Touch）',
        summary: '击中施加时空锁链 + 击杀物理爆炸',
        curseSkill: 'Temporal Chains',
        raw: `Rarity: UNIQUE
Asenath's Gentle Touch
Silk Gloves
Quality: 20
Item Level: 84
Implicits: 0
+30 to Intelligence
+70 to maximum Life
+70 to maximum Mana
Curse Enemies with Temporal Chains on Hit
Non-Aura Curses you inflict are not removed from Dying Enemies
Enemies near Corpses affected by your Curses are Blinded
Enemies killed near Corpses affected by your Curses explode, dealing 3% of their Life as Physical Damage`
      },
      {
        id: 'gravebind',
        nameZh: '坟场之链（Gravebind）',
        summary: '附近敌人击杀归属守卫',
        raw: `Rarity: UNIQUE
Gravebind
Hydrascale Gauntlets
Quality: 20
Item Level: 84
Implicits: 0
150% increased Armour and Evasion
+20% to Cold Resistance
Nearby Enemies Killed by anyone count as being Killed by you instead`
      },
      {
        id: 'southbound',
        nameZh: '南方（Southbound）',
        summary: '+16% 最大生命 + 冰抗（守卫过渡）',
        raw: `Rarity: UNIQUE
Southbound
Soldier Gloves
Quality: 20
Item Level: 84
Implicits: 0
16% increased maximum Life
+45% to Cold Resistance`
      }
    ]
  },
  {
    slotName: 'Boots',
    label: '守卫鞋子',
    items: [
      {
        id: 'legacy_of_fury',
        nameZh: '愤恨遗产（Legacy of Fury）',
        summary: '附近敌人焦灼（降低 13% 元素抗性）',
        configInputs: {
          conditionEnemyScorched: true,
          conditionScorchedEffect: 13
        },
        raw: `Rarity: UNIQUE
Legacy of Fury
Wyrmscale Boots
Quality: 20
Item Level: 84
Implicits: 0
250% increased Armour and Evasion
30% increased Movement Speed
Scorches nearby Enemies
30% increased Effect of Scorch`
      },
      {
        id: 'wake_of_destruction',
        nameZh: '覆灭之兆（Wake of Destruction）',
        summary: '移动留下感电地面（敌人承受 15% 更多伤害）',
        configInputs: {
          conditionEnemyShocked: true,
          conditionShockEffect: 15
        },
        raw: `Rarity: UNIQUE
Wake of Destruction
Mesh Boots
Quality: 20
Item Level: 84
Implicits: 0
Adds 1 to 120 Lightning Damage to Attacks
60% increased Armour and Energy Shield
Gain 20 Life per Enemy Killed
15% increased Movement Speed
10% chance to Cause Monsters to Flee
Drops Shocked Ground while moving, lasting 2 seconds`
      },
      {
        id: 'windscream',
        nameZh: '恶风足迹（Windscream）',
        summary: '+1 额外诅咒上限 + 全抗（搭配瓦尔击中诅咒手套）',
        allyModLines: [
          'You can apply an additional Curse'
        ],
        raw: `Rarity: UNIQUE
Windscream
Reinforced Greaves
Quality: 20
Item Level: 84
Implicits: 0
+15% to all Elemental Resistances
15% increased Movement Speed
You can apply an additional Curse`
      },
      {
        id: 'victarios_flight',
        nameZh: '维多里奥的飞升（Victario\'s Flight）',
        summary: '附近友军 +10% 移动速度（开荒过渡）',
        allyModLines: [
          'You and nearby Allies have 10% increased Movement Speed'
        ],
        raw: `Rarity: UNIQUE
Victario's Flight
Goathide Boots
Quality: 20
Item Level: 84
Implicits: 0
+15 to Dexterity
+15 to Intelligence
15% increased Movement Speed
You and nearby Allies have 10% increased Movement Speed`
      }
    ]
  }
])

export const ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES = Object.freeze([
  { id: 'elemental_weakness', nameZh: '击中施加元素要害（降全元素抗性）', skillName: 'Elemental Weakness', modLine: 'Curse Enemies with Elemental Weakness on Hit' },
  { id: 'vulnerability', nameZh: '击中施加脆弱（物理增伤）', skillName: 'Vulnerability', modLine: 'Curse Enemies with Vulnerability on Hit' },
  { id: 'despair', nameZh: '击中施加绝望（降混沌抗性）', skillName: 'Despair', modLine: 'Curse Enemies with Despair on Hit' },
  { id: 'enfeeble', nameZh: '击中施加衰弱（降低敌人伤害与命中）', skillName: 'Enfeeble', modLine: 'Curse Enemies with Enfeeble on Hit' },
  { id: 'temporal_chains', nameZh: '击中施加时空锁链（减速敌人）', skillName: 'Temporal Chains', modLine: 'Curse Enemies with Temporal Chains on Hit' },
  { id: 'flammability', nameZh: '击中施加易燃（降火焰抗性）', skillName: 'Flammability', modLine: 'Curse Enemies with Flammability on Hit' },
  { id: 'frostbite', nameZh: '击中施加冻伤（降冰霜抗性）', skillName: 'Frostbite', modLine: 'Curse Enemies with Frostbite on Hit' },
  { id: 'conductivity', nameZh: '击中施加导电（降闪电抗性）', skillName: 'Conductivity', modLine: 'Curse Enemies with Conductivity on Hit' },
  { id: 'punishment', nameZh: '击中施加惩戒（低血敌人承受更多伤害）', skillName: 'Punishment', modLine: 'Curse Enemies with Punishment on Hit' }
])

export const ANIMATE_GUARDIAN_PRESETS = Object.freeze([
  {
    id: 'endgame',
    label: '终局标配（王者之刃+无常法袍+暴君王冠）',
    items: {
      'Weapon 1': 'kingmaker',
      'Body Armour': 'garb_of_the_ephemeral',
      'Helmet': 'crown_of_the_tyrant_white',
      'Gloves': 'asenaths_gentle_touch',
      'Boots': 'legacy_of_fury'
    },
    gloveVaalCurse: ''
  },
  {
    id: 'shock_curse',
    label: '感电增伤流（王者之刃+无常法袍+覆灭之兆+瓦尔元素要害）',
    items: {
      'Weapon 1': 'kingmaker',
      'Body Armour': 'garb_of_the_ephemeral',
      'Helmet': 'crown_of_the_tyrant_white',
      'Gloves': 'southbound',
      'Boots': 'wake_of_destruction'
    },
    gloveVaalCurse: 'elemental_weakness'
  },
  {
    id: 'budget',
    label: '高性价比过渡（幽魂之息+共鸣之面+覆灭之兆）',
    items: {
      'Weapon 1': 'dying_breath',
      'Body Armour': 'belly_of_the_beast',
      'Helmet': 'leer_cast',
      'Gloves': 'southbound',
      'Boots': 'wake_of_destruction'
    },
    gloveVaalCurse: ''
  },
  {
    id: 'clear',
    label: '清空守卫装备',
    items: {},
    gloveVaalCurse: ''
  }
])

function injectCorruptedImplicit(rawText, implicitLine) {
  if (!rawText || !implicitLine) return rawText
  let out = rawText
  if (/^Implicits:\s*\d+/m.test(out)) {
    out = out.replace(/^Implicits:\s*\d+/m, `Implicits: 1\n${implicitLine}`)
  } else {
    out = `${out}\nImplicits: 1\n${implicitLine}`
  }
  if (!/^Corrupted$/m.test(out)) {
    out = `${out}\nCorrupted`
  }
  return out
}

export function resolveAnimateGuardianEffects(slotItemIdMap = {}, options = {}) {
  const rawItems = {}
  const allyModSet = new Set()
  const curseSkillSet = new Set()
  const configInputs = {}
  for (const slot of ANIMATE_GUARDIAN_SLOTS) {
    const selectedId = slotItemIdMap?.[slot.slotName]
    if (!selectedId) continue
    const found = slot.items.find(item => item.id === selectedId)
    if (!found) continue
    rawItems[slot.slotName] = found.raw
    if (Array.isArray(found.allyModLines)) {
      for (const line of found.allyModLines) allyModSet.add(line)
    }
    if (found.curseSkill) {
      curseSkillSet.add(found.curseSkill)
    }
    if (found.configInputs && typeof found.configInputs === 'object') {
      Object.assign(configInputs, found.configInputs)
    }
  }
  const curseId = options?.gloveVaalCurse || ''
  if (curseId) {
    const curseEntry = ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES.find(c => c.id === curseId)
    if (curseEntry) {
      curseSkillSet.add(curseEntry.skillName)
      if (rawItems.Gloves) {
        rawItems.Gloves = injectCorruptedImplicit(rawItems.Gloves, curseEntry.modLine)
      } else {
        rawItems.Gloves = `Rarity: RARE
Guardian Vaal Gloves
Titan Gauntlets
Quality: 20
Item Level: 84
Implicits: 1
${curseEntry.modLine}
+70 to maximum Life
+35% to Fire Resistance
Corrupted`
      }
    }
  }
  return { rawItems, allyModLines: [...allyModSet], curseSkills: [...curseSkillSet], configInputs }
}

export function resolveAnimateGuardianRawItems(slotItemIdMap = {}, options = {}) {
  return resolveAnimateGuardianEffects(slotItemIdMap, options).rawItems
}

export function optimizationGroupKey(card) {
  if (isLevelUpPassiveCard(card)) {
    return LEVEL_UP_GROUP_KEY
  }
  const patch = card?.patch
  if (!patch) {
    if (card?.subType === 'mastery' && card?.nodeId != null) {
      return `mastery:${card.nodeId}`
    }
    if (card?.subType === 'passive' && card?.nodeId != null) {
      return `passive:ref:${card.nodeId}`
    }
    if (card?.subType === 'jewel' && (card?.nodeId != null || card?.slotName)) {
      return `jewel:${card.nodeId ?? card.slotName}`
    }
    if (card?.subType === 'supportSet') {
      return `gem:supports:${card.groupIndex ?? 'main'}`
    }
    if (card?.slotName) {
      return `slot:${card.slotName}`
    }
    return `card:${card?.id || ''}`
  }
  if (patch.type === 'upgradeGem' || patch.type === 'replaceGem') {
    return `gem:${patch.groupIndex}:${patch.gemIndex}`
  }
  if (
    patch.type === 'replaceSupports' ||
    patch.type === 'replaceSupportSet' ||
    patch.type === 'replaceMainSupports' ||
    patch.type === 'replaceSkillSupports'
  ) {
    return `gem:supports:${patch.groupIndex ?? 'main'}`
  }
  if (patch.type === 'setAnoint') {
    return 'anoint:Amulet'
  }
  if (patch.type === 'setMastery') {
    return `mastery:${patch.nodeId}`
  }
  if (patch.type === 'modifyNodes') {
    const targetId = patch.targetNodeId ?? card?.targetNodeId
    if (targetId != null && targetId !== '') {
      return `passive:add:${targetId}`
    }
    const adds = [...(patch.addNodeIds || [])].sort((a, b) => a - b)
    if (adds.length) return `passive:add:${adds.join(',')}`
    const removes = [...(patch.removeNodeIds || [])].sort((a, b) => a - b)
    return `passive:remove:${removes.join(',')}`
  }
  if (patch.type === 'equipFlask') {
    const flaskSlot = patch.slotName || (patch.flaskIndex != null ? `Flask ${patch.flaskIndex}` : '')
    return flaskSlot ? `slot:${flaskSlot}` : `card:${card.id}`
  }
  if (patch.type === 'equipJewel' || patch.type === 'replaceJewel') {
    const jewelTarget = patch.nodeId ?? patch.socketNodeId ?? patch.slotName ?? card?.id ?? ''
    return `jewel:${jewelTarget}`
  }
  if (patch.type === 'equipItem') {
    if (card?.subType === 'jewel' && patch.nodeId != null) {
      return `jewel:${patch.nodeId}`
    }
    return `slot:${patch.slotName}`
  }
  return `card:${card.id}`
}

export function compareCardsBySortMode(a, b, sortMode = 'max_upgrade') {
  const mode = normalizeSortMode(sortMode)
  if (Boolean(b?.passed !== false) !== Boolean(a?.passed !== false)) {
    return Number(Boolean(b?.passed !== false)) - Number(Boolean(a?.passed !== false))
  }

  const scoreA = Number(a?.effectiveScore ?? a?.score ?? 0)
  const scoreB = Number(b?.effectiveScore ?? b?.score ?? 0)
  const costA = a?.totalCostDivine != null
    ? Number(a.totalCostDivine)
    : (a?.priceDivine != null ? Number(a.priceDivine) : Number.POSITIVE_INFINITY)
  const costB = b?.totalCostDivine != null
    ? Number(b.totalCostDivine)
    : (b?.priceDivine != null ? Number(b.priceDivine) : Number.POSITIVE_INFINITY)

  if (mode === 'value_per_divine') {
    const hasValA = a?.valuePerDivine != null && Number.isFinite(Number(a.valuePerDivine))
    const hasValB = b?.valuePerDivine != null && Number.isFinite(Number(b.valuePerDivine))
    if (hasValA !== hasValB) return Number(hasValB) - Number(hasValA)
    if (hasValA && hasValB) {
      const vDiff = Number(b.valuePerDivine) - Number(a.valuePerDivine)
      if (Math.abs(vDiff) > 0.05) return vDiff
    }
    if (Math.abs(scoreB - scoreA) > 0.05) return scoreB - scoreA
    if (costA !== costB) return costA - costB
    return (Number(b?.score) || 0) - (Number(a?.score) || 0)
  }

  if (scoreB !== scoreA) return scoreB - scoreA
  if ((Number(b?.score) || 0) !== (Number(a?.score) || 0)) {
    return (Number(b?.score) || 0) - (Number(a?.score) || 0)
  }
  if (costA !== costB) return costA - costB
  return (Number(b?.delta?.dpsPct) || 0) - (Number(a?.delta?.dpsPct) || 0)
}

/**
 * Group recommendations targeting the same optimization point (same gem slot,
 * same anoint slot, same mastery, same target passive node, or same gear/flask/jewel slot).
 * Each group exposes the highest-gain (or highest value-per-divine) primary card and collapses secondary alternatives.
 */
export function groupRecommendations(cards = [], options = {}) {
  const sortMode = normalizeSortMode(options?.sortMode)
  const groups = new Map()
  for (const card of cards) {
    if (!card) continue
    const key = optimizationGroupKey(card)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(card)
  }

  const result = []
  for (const [groupKey, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => compareCardsBySortMode(a, b, sortMode))
    const [primary, ...alternatives] = sorted
    result.push({
      groupKey,
      isLevelUpGroup: groupKey === LEVEL_UP_GROUP_KEY,
      primary,
      alternatives
    })
  }

  result.sort((a, b) => compareCardsBySortMode(a.primary, b.primary, sortMode))
  return result
}

const FINDING_CATEGORY_GROUP_MAP = Object.freeze({
  defense: 'defense',
  resource: 'defense',
  offense: 'offense',
  gems: 'offense',
  attributes: 'equipment',
  gear: 'equipment',
  flask: 'equipment'
})

export function resolveFindingGroup(finding) {
  if (finding?.group === 'defense' || finding?.group === 'offense' || finding?.group === 'equipment') {
    return finding.group
  }
  return FINDING_CATEGORY_GROUP_MAP[finding?.category] || 'defense'
}

export function partitionDiagnosticsByGroup(findings = []) {
  const groups = { defense: [], offense: [], equipment: [] }
  for (const item of Array.isArray(findings) ? findings : []) {
    if (!item) continue
    const g = resolveFindingGroup(item)
    groups[g].push(item)
  }
  return groups
}

export function resolveActiveLevelUpCard(options = [], activeId = '') {
  const list = Array.isArray(options) ? options.filter(Boolean) : []
  if (!list.length) return null
  if (activeId) {
    const matched = list.find(item => item.id === activeId)
    if (matched) return matched
  }
  return list[0]
}

export function resolveUpgradeDisplayMeta(card) {
  const cat = card?.category
  if (cat === 'selfCraft') {
    const slotText = card.slotName ? slotLabel(card.slotName) : '装备'
    return {
      group: 'equipment',
      categoryLabel: `装备 · ${slotText}低成本自改`,
      costLabel: card.costDisplayText || card.costEstimate?.displayText || '低成本自改'
    }
  }
  if (cat === 'trade') {
    const slotText = card.slotName ? slotLabel(card.slotName) : '装备'
    const priceDisplay = card.costDisplayText || card.priceText
    const isWE = card.subType === 'watchersEye'
    return {
      group: 'equipment',
      categoryLabel: isWE ? '装备 · 守望之眼（三相）' : `装备 · ${slotText}市集换装`,
      costLabel: [priceDisplay, card.instantBuyout ? '一口价' : ''].filter(Boolean).join(' · ')
    }
  }
  if (cat === 'anoint') {
    return {
      group: 'offense',
      categoryLabel: '输出 · 项链涂油',
      costLabel: card.costDisplayText || card.costEstimate?.displayText || card.oilCostLabel || ''
    }
  }
  if (cat === 'gem') {
    const estCost = card.costDisplayText || card.costEstimate?.displayText || ''
    const baseTag = card.subType === 'replaceSupport' ? '辅助替换' : '确定性升级'
    return {
      group: 'offense',
      categoryLabel: card.isMainGroup === false ? '输出 · 辅助技能组宝石' : '输出 · 主技能宝石',
      costLabel: estCost || baseTag
    }
  }
  if (cat === 'passive') {
    const isLevelUp = isLevelUpPassiveCard(card)
    const pointCost = Math.max(1, Number(card.pointCost) || card.patch?.addNodeIds?.length || 1)
    const subMap = {
      mastery: '0 点专精切换',
      branchSwap: `退 ${card.pointsFreed || 2} 点重组`,
      swap: '1 换 1 改点',
      multiNext: `需 ${pointCost} 点`,
      next: `需 ${pointCost} 点`
    }
    const baseCost = subMap[card.subType] || (isLevelUp ? `需 ${pointCost} 点` : '')
    const estCost = card.costDisplayText || card.costEstimate?.displayText || ''
    return {
      group: (Number(card?.delta?.ehpPct) || 0) > (Number(card?.delta?.dpsPct) || 0) * 1.5 ? 'defense' : 'offense',
      categoryLabel: isLevelUp ? '天赋 · 升级加点' : '输出 · 天赋树优化',
      costLabel: (!isLevelUp && estCost) ? estCost : baseCost
    }
  }
  if (cat === 'reference') {
    const estCost = card.costDisplayText || card.costEstimate?.displayText || ''
    if (card.craftRescued) {
      return {
        group: 'equipment',
        categoryLabel: '装备 · 抄作业（工艺微调）',
        costLabel: estCost ? `工艺微调 ${estCost}` : '工艺微调后可抄'
      }
    }
    if (card.bundleSwap?.passed) {
      return {
        group: 'equipment',
        categoryLabel: '装备 · 抄作业（捆绑联动）',
        costLabel: card.bundleSwap.label || '捆绑换装'
      }
    }
    return {
      group: 'equipment',
      categoryLabel: '装备 · 参考 PoB 抄作业',
      costLabel: estCost || '参考对比'
    }
  }
  return {
    group: 'offense',
    categoryLabel: '综合优化',
    costLabel: ''
  }
}

/**
 * Build a concise, single-line-friendly summary for the standalone collapsible
 * "光环与战斗配置" module when collapsed.
 */
export function buildAuraCombatSummary(report) {
  const toggleableSkills = Array.isArray(report?.toggleableSkills) ? report.toggleableSkills : []
  const assumptions = Array.isArray(report?.assumptions) ? report.assumptions : []
  const minionConfig = report?.minionConfig || {}
  const mercConfig = report?.mercenaryConfig || minionConfig?.mercenary || {}
  const metrics = report?.snapshot?.metrics || {}
  const skills = Array.isArray(report?.snapshot?.skills) ? report.snapshot.skills : []
  const mercProfile = detectMercenaryBuildProfile(report?.snapshot, mercConfig)

  const isActiveSkill = sk => Boolean(sk && sk.enabled && sk.mode !== 'off')
  const skillPriority = sk => {
    if (sk.isReservation && (!sk.isVaal || sk.mode === 'both' || sk.mode === 'normalOnly')) return 0
    if (sk.isOffering) return 1
    if (sk.isVaal && sk.mode === 'vaalOnly') return 2
    return 3
  }
  const enabledSkills = toggleableSkills
    .filter(isActiveSkill)
    .sort((a, b) => skillPriority(a) - skillPriority(b))

  const formatSkillLabel = sk => {
    const base = String(sk.nameZh || sk.name || '').trim()
    if (!base) return ''
    if (sk.isVaal && sk.mode === 'vaalOnly') return `${base}(仅瓦尔)`
    return base
  }
  const enabledSkillNames = enabledSkills.map(formatSkillLabel).filter(Boolean)
  const hasReservationOrVaal = enabledSkills.some(sk => sk.isReservation || sk.isVaal)
  const skillUnitLabel = hasReservationOrVaal ? '光环' : '技能'
  let auraText = ''
  if (enabledSkillNames.length > 0) {
    const shown = enabledSkillNames.slice(0, 3).join(' / ')
    const extra = enabledSkillNames.length - 3
    auraText = `已启用 ${enabledSkillNames.length} 个${skillUnitLabel}：${shown}${extra > 0 ? ` +${extra}` : ''}`
  }

  const allConditionPills = []
  let activeExtraConditionCount = 0

  for (const item of assumptions) {
    if (!item || !item.key) continue
    if (item.key === 'enemyIsBoss') {
      const isBoss = item.value === 'Pinnacle'
      allConditionPills.push({
        key: item.key,
        label: isBoss ? '终局 Boss' : '常规刷图',
        tone: isBoss ? 'info' : 'neutral'
      })
      continue
    }
    if (item.key === 'activateUtilityFlasks') {
      if (item.value) {
        activeExtraConditionCount++
        allConditionPills.push({
          key: item.key,
          label: '功能药剂开启',
          tone: 'ok'
        })
      } else if (item.reason === '手动设置') {
        allConditionPills.push({
          key: item.key,
          label: '功能药剂已关',
          tone: 'warn'
        })
      }
      continue
    }
    if (item.value) {
      activeExtraConditionCount++
      allConditionPills.push({
        key: item.key,
        label: String(item.label || item.key),
        tone: 'neutral'
      })
    }
  }

  const spectreCount = Array.isArray(minionConfig.spectres) ? minionConfig.spectres.filter(Boolean).length : 0
  const agEnabled = Boolean(minionConfig.animateGuardian?.enabled)
  const agEquippedCount = agEnabled
    ? Object.values(minionConfig.animateGuardian?.items || {}).filter(Boolean).length
    : 0
  const agItemCount = agEnabled
    ? (agEquippedCount > 0 ? agEquippedCount : (minionConfig.animateGuardian?.gloveVaalCurse ? 1 : 0))
    : 0

  if (spectreCount > 0) {
    allConditionPills.push({
      key: 'spectres',
      label: `灵体 ${spectreCount} 只`,
      tone: 'ok'
    })
  }
  if (agItemCount > 0) {
    allConditionPills.push({
      key: 'animateGuardian',
      label: `幻化守卫 ${agItemCount} 件`,
      tone: 'ok'
    })
  }
  const mercEnabled = Boolean(mercConfig?.enabled)
  const mercRoleLabel = mercConfig?.role === 'support' ? '辅助佣兵' : '佣兵主 C'
  const mercArch = mercEnabled ? getMercenaryArchetype(mercConfig?.archetypeId) : null
  const mercPillLabel = mercEnabled
    ? `${mercRoleLabel} · ${mercArch?.nameZh || mercConfig?.name || '已配置'}`
    : ''
  if (mercEnabled) {
    allConditionPills.push({
      key: 'mercenary',
      label: mercPillLabel,
      tone: mercConfig?.role === 'carry' ? 'info' : 'ok'
    })
  }

  const hasSpectreGem = skills.some(g =>
    g?.enabled && (g.gems || []).some(gem => gem?.enabled && /^Raise Spectre/i.test(gem.name || ''))
  )
  const hasAgGem = skills.some(g =>
    g?.enabled && (g.gems || []).some(gem => gem?.enabled && /^Animate Guardian/i.test(gem.name || ''))
  )
  const needsMercenaryAttention = Boolean(mercProfile.needsMercenaryConfig)
  const needsMinionAttention = (hasSpectreGem && spectreCount === 0) || (hasAgGem && agItemCount === 0) || needsMercenaryAttention

  const maxVisibleConditions = 4
  const conditionPills = allConditionPills.slice(0, maxVisibleConditions)
  const overflowConditions = allConditionPills.slice(maxVisibleConditions)

  const manualAssumptionCount = assumptions.filter(a => a?.reason === '手动设置').length
  const overrideCount = typeof report?.customCombatOverrideCount === 'number'
    ? Math.max(0, Math.floor(report.customCombatOverrideCount))
    : manualAssumptionCount
  const hasCustomConfig = Boolean(report?.hasCustomCombatConfig) || overrideCount > 0
  const customBadgeText = overrideCount > 0
    ? `已调整 ${overrideCount} 项`
    : (hasCustomConfig ? '已自定义配置' : '')

  const includedFullDpsGroups = skills.filter(g => g?.enabled && g.includeInFullDPS)
  const fullDpsGroupCount = Math.max(
    includedFullDpsGroups.length,
    Number(metrics.fullDpsGroupCount || 0)
  )
  const fullDpsBadgeText = fullDpsGroupCount >= 2 ? `联合输出 ${fullDpsGroupCount} 技能` : ''
  const fullDpsNames = Array.isArray(metrics.fullDpsSkills) && metrics.fullDpsSkills.length >= 2
    ? metrics.fullDpsSkills.map(item => item.nameZh || item.name).filter(Boolean)
    : includedFullDpsGroups.map(g => g.displayNameZh || g.activeSkillNameZh || g.labelZh || g.displayName || g.label).filter(Boolean)
  const fullDpsBadgeTitle = fullDpsBadgeText && fullDpsNames.length
    ? `联合输出（FullDPS）：${fullDpsNames.join(' + ')}`
    : fullDpsBadgeText

  const hasManaOverflow = !metrics.bloodMagic && Number(metrics.manaUnreserved ?? 0) < 0
  const isEmptyFallback = enabledSkillNames.length === 0 &&
    activeExtraConditionCount === 0 &&
    spectreCount === 0 &&
    agItemCount === 0 &&
    !mercEnabled &&
    !fullDpsBadgeText
  const fallbackText = toggleableSkills.length > 0
    ? '当前光环已全部关闭，未启用额外战斗增益'
    : '未启用常驻光环与额外战斗增益'

  return {
    auraCount: enabledSkillNames.length,
    totalToggleableCount: toggleableSkills.length,
    auraText,
    auraFullText: enabledSkillNames.join(' / '),
    fullDpsGroupCount,
    fullDpsBadgeText,
    fullDpsBadgeTitle,
    hasManaOverflow,
    conditionPills,
    extraConditionCount: overflowConditions.length,
    extraConditionLabels: overflowConditions.map(c => c.label),
    overrideCount,
    hasCustomConfig,
    customBadgeText,
    needsMinionAttention,
    needsMercenaryAttention,
    mercEnabled,
    mercPillLabel,
    isEmptyFallback,
    fallbackText
  }
}

/**
 * Build the prioritized Top N (default 3) actionable recommendations for the hero view:
 * 1. Critical diagnostic redlines always come first.
 * 2. Remaining slots are filled with highest-impact deduplicated PoB-verified upgrades.
 */
export function buildTopPriorityActions(report, maxCount = 3, options = {}) {
  if (!report || maxCount <= 0) return []
  const sortMode = normalizeSortMode(options?.sortMode)
  const items = []
  const findings = Array.isArray(report.diagnostics?.findings) ? report.diagnostics.findings : []
  const criticals = findings.filter(f => f && f.severity === 'critical')

  for (let i = 0; i < criticals.length && items.length < maxCount; i++) {
    const f = criticals[i]
    const group = resolveFindingGroup(f)
    const groupZh = group === 'defense' ? '防御' : (group === 'offense' ? '输出' : '装备')
    items.push({
      kind: 'finding',
      id: `critical:${i}:${f.title}`,
      rank: '!',
      critical: true,
      selectable: false,
      group,
      categoryLabel: `${groupZh} · 严重红线`,
      costLabel: '第一优先级',
      title: f.title,
      desc: f.detail || f.suggestion || '',
      suggestion: f.suggestion || '',
      actionType: f.actionType || 'openGroup',
      actionTargetGroup: group,
      finding: f
    })
  }

  if (items.length < maxCount) {
    const level = report.snapshot?.summary?.level
    const filteredOverview = filterAwakenedGemCards(filterPassiveCardsForLevel(report.overview || [], level))
    const grouped = groupRecommendations(filteredOverview, { sortMode })
    for (const grp of grouped) {
      if (items.length >= maxCount) break
      const card = grp?.primary
      if (!card || card.passed === false) continue
      const passedAlternatives = (grp.alternatives || []).filter(alt => alt && alt.passed !== false)
      const options = [card, ...passedAlternatives]
      const meta = resolveUpgradeDisplayMeta(card)
      const rankNum = String(items.length + 1).padStart(2, '0')
      items.push({
        kind: 'upgrade',
        id: card.id,
        rank: rankNum,
        critical: false,
        selectable: Boolean(card.patch),
        group: meta.group,
        groupKey: grp.groupKey,
        isLevelUpGroup: Boolean(grp.isLevelUpGroup),
        options,
        alternatives: passedAlternatives,
        alternativesCount: passedAlternatives.length,
        categoryLabel: meta.categoryLabel,
        costLabel: meta.costLabel,
        valuePerDivine: card.valuePerDivine ?? null,
        isHighRoiLowCost: Boolean(card.isHighRoiLowCost),
        title: card.title,
        desc: card.subtitle || (Array.isArray(card.mods) ? card.mods.slice(0, 3).join(' · ') : ''),
        dpsPct: Number(card.delta?.dpsPct) || 0,
        ehpPct: Number(card.delta?.ehpPct) || 0,
        card
      })
    }
  }

  return items
}

export const TRADE_SORT_MODES = Object.freeze(['max_upgrade', 'value_per_divine'])

export function hasCompleteSortModeVariants(slotResult) {
  const byMode = slotResult?.recommendedBySortMode
  if (!byMode || typeof byMode !== 'object') return false
  return Array.isArray(byMode.max_upgrade) && Array.isArray(byMode.value_per_divine)
}

export function extractTrustedSlotSortMode(slotResult) {
  if (!slotResult || typeof slotResult !== 'object') return null
  const raw = slotResult.sourceSortMode !== undefined
    ? slotResult.sourceSortMode
    : slotResult.sortMode
  return (raw === 'max_upgrade' || raw === 'value_per_divine') ? raw : null
}

/**
 * Resolve a scanned trade slot result for the requested `sortMode` without triggering
 * any re-request:
 * - If `recommendedBySortMode` contains full per-mode winners, return that mode's exact
 *   pre-sorted list directly (preserving mode-specific original vs crafted variants).
 * - If loading a legacy cache that lacks `recommendedBySortMode`:
 *   - Must NEVER infer its scan mode from current user preferences or default to `max_upgrade`.
 *   - If the slot itself has no trusted explicit sortMode marker, or its trusted sortMode does
 *     not match the requested `sortMode`, or it was already invalidated, explicitly invalidate it
 *     so stale / unknown-mode cards can never leak into overview, Top 3, or slot UI.
 */
export function resolveTradeSlotResultForSortMode(slotResult, sortMode = 'max_upgrade') {
  const mode = normalizeSortMode(sortMode)
  if (!slotResult || typeof slotResult !== 'object') {
    return {
      valid: false,
      staleForSortMode: false,
      staleReason: '',
      sortMode: mode,
      recommended: [],
      intercepted: [],
      craftedWins: 0
    }
  }
  if (hasCompleteSortModeVariants(slotResult)) {
    const recs = Array.isArray(slotResult.recommendedBySortMode[mode])
      ? slotResult.recommendedBySortMode[mode]
      : []
    const ints = Array.isArray(slotResult.interceptedBySortMode?.[mode])
      ? slotResult.interceptedBySortMode[mode]
      : (Array.isArray(slotResult.intercepted) ? slotResult.intercepted : [])
    const craftedWins = Number.isFinite(Number(slotResult.craftedWinsBySortMode?.[mode]))
      ? Number(slotResult.craftedWinsBySortMode[mode])
      : recs.filter(c => Boolean(c?.hasCraftedUpgrade || c?.craftingSteps?.length)).length
    return {
      valid: true,
      staleForSortMode: false,
      staleReason: '',
      sortMode: mode,
      recommended: recs,
      intercepted: ints,
      craftedWins
    }
  }

  if (slotResult.staleForSortMode) {
    return {
      valid: false,
      staleForSortMode: true,
      staleReason: slotResult.staleReason || '旧版市集缓存缺少该排序模式的完整原件/工艺候选数据，请重新扫描该槽位',
      sortMode: mode,
      recommended: [],
      intercepted: [],
      craftedWins: 0
    }
  }

  const trustedMode = extractTrustedSlotSortMode(slotResult)
  if (trustedMode == null) {
    return {
      valid: false,
      staleForSortMode: true,
      staleReason: '旧版市集缓存缺少可信排序模式与完整双模式候选数据，请重新扫描该槽位',
      sortMode: mode,
      recommended: [],
      intercepted: [],
      craftedWins: 0
    }
  }

  if (trustedMode !== mode) {
    return {
      valid: false,
      staleForSortMode: true,
      staleReason: '旧版市集缓存缺少该排序模式的完整原件/工艺候选数据，请重新扫描该槽位',
      sortMode: mode,
      recommended: [],
      intercepted: [],
      craftedWins: 0
    }
  }

  const recs = Array.isArray(slotResult.recommended) ? slotResult.recommended : []
  const ints = Array.isArray(slotResult.intercepted) ? slotResult.intercepted : []
  return {
    valid: true,
    staleForSortMode: false,
    staleReason: '',
    sortMode: mode,
    recommended: recs,
    intercepted: ints,
    craftedWins: Number.isFinite(Number(slotResult.diagnostics?.craftedWins))
      ? Number(slotResult.diagnostics.craftedWins)
      : recs.filter(c => Boolean(c?.hasCraftedUpgrade || c?.craftingSteps?.length)).length
  }
}

export function projectTradeSlotResultForSortMode(slotResult, sortMode = 'max_upgrade') {
  if (!slotResult || typeof slotResult !== 'object') return slotResult
  const hasComplete = hasCompleteSortModeVariants(slotResult)
  const trustedMode = extractTrustedSlotSortMode(slotResult)
  const resolved = resolveTradeSlotResultForSortMode(slotResult, sortMode)
  const nextDiagnostics = slotResult.diagnostics && typeof slotResult.diagnostics === 'object'
    ? {
        ...slotResult.diagnostics,
        passedCount: resolved.recommended.length,
        interceptedCount: resolved.intercepted.length,
        craftedWins: resolved.craftedWins
      }
    : slotResult.diagnostics
  return {
    ...slotResult,
    sourceSortMode: hasComplete ? resolved.sortMode : trustedMode,
    sortMode: resolved.valid ? resolved.sortMode : trustedMode,
    staleForSortMode: resolved.staleForSortMode,
    staleReason: resolved.staleReason,
    recommended: resolved.recommended,
    intercepted: resolved.intercepted,
    ...(nextDiagnostics ? { diagnostics: nextDiagnostics } : {})
  }
}

export function projectTradeResultsForSortMode(tradeResultsBySlot = {}, sortMode = 'max_upgrade') {
  if (!tradeResultsBySlot || typeof tradeResultsBySlot !== 'object') return {}
  const out = {}
  for (const [slotName, slotResult] of Object.entries(tradeResultsBySlot)) {
    out[slotName] = projectTradeSlotResultForSortMode(slotResult, sortMode)
  }
  return out
}
