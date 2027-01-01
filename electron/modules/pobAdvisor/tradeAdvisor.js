import { ADVISOR_ERROR_CODES, TRADE_SORT_MODES, isJewelSlotName, normalizeBudget, normalizeSortMode, resolveAnimateGuardianEffects, slotLabel, toLuaMercenaryConfig } from '../../../shared/pobAdvisor.js'
import { classifyHideoutTravelError, isRecoverableHideoutTokenError } from '../chaosRecipe/errors.js'
import { translateOfficialItemToPobText } from '../pobExport/converter.js'
import { resolveBuildMechanics } from './buildMechanics.js'
import { annotateAsymptoticEhpDelta, attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { CostEstimator, extractDcRateValue } from './costEstimator.js'
import { generateCraftedVariants } from './craftSimulator.js'
import { attachReadOnlySwapHealthImpact } from './healthModel.js'
import { pobLocalizer } from './localizer.js'
import { PobAdvisorError } from './runtime.js'
import {
  enrichSlotWeightsWithCurrentMods,
  extractEldritchImplicitsFromSlot,
  filterRetainedModsForServer,
  loadCnTradeCatalog,
  resolveActiveRetainedMods
} from './slotMods.js'
import { buildReferenceDirectSearchUrl } from './referenceTrade.js'
import { createPobTradeRequester, mapTradeRequestError } from './tradeRequest.js'
import { buildWatchersEyeDirectSearchUrl, buildWatchersEyeTradeQuery } from './watchersEye.js'

const SLOT_COOLDOWN_MS = 2200
const SEARCH_DELAY_MS = 900
const FETCH_BATCH_DELAY_MS = 450
const DEFAULT_MAX_AUTO_PACE_WAIT_MS = 12_000
const DEFAULT_MAX_CANDIDATES = 20
const HIGH_TIER_MAX_CANDIDATES = 16
const FALLBACK_MAX_CANDIDATES = 18
const UNIQUE_MAX_CANDIDATES = 5

const ELDRITCH_SLOTS = new Set(['Helmet', 'Body Armour', 'Gloves', 'Boots'])
const SUPPRESSION_CAPABLE_SLOTS = new Set(['Helmet', 'Body Armour', 'Gloves', 'Boots', 'Weapon 2'])
const SIX_LINK_CAPABLE_ITEM_TYPES = new Set([
  'Body Armour',
  'Bow',
  'Staff',
  'Warstaff',
  'Two Handed Sword',
  'Two Handed Axe',
  'Two Handed Mace'
])

function doesSlotNeedSixLink(slotName, slotInfo, slotWeightEntry, snapshot) {
  const raw = String(slotInfo?.raw || '')
  const socketsMatch = raw.match(/^Sockets:\s*(.+)$/im)
  if (socketsMatch) {
    const groups = socketsMatch[1].trim().split(/\s+/)
    const has6L = groups.some((g) => g.split('-').filter(Boolean).length >= 6)
    if (has6L) return true
  }
  const skills = Array.isArray(snapshot?.skills) ? snapshot.skills : []
  const slotGroups = skills.filter((g) => g && g.enabled !== false && g.slot === slotName)
  if (slotGroups.length > 0) {
    return slotGroups.some((g) => (g.gems || []).filter((gem) => gem && gem.enabled !== false).length >= 6)
  }
  if (socketsMatch) return false
  const itemType = slotInfo?.itemType || slotWeightEntry?.itemType || ''
  return slotName === 'Body Armour' || SIX_LINK_CAPABLE_ITEM_TYPES.has(itemType)
}

const PURE_ELE_RES_STAT_IDS = new Set([
  'pseudo.pseudo_total_elemental_resistance',
  'pseudo.pseudo_total_fire_resistance',
  'pseudo.pseudo_total_cold_resistance',
  'pseudo.pseudo_total_lightning_resistance',
  'explicit.stat_2901986750',
  'explicit.stat_3372524247',
  'explicit.stat_4220027924',
  'explicit.stat_1671376347'
])

const VIOLATION_LABELS = {
  RES_UNCAP: '元素抗性跌破上限',
  RES_DROP: '元素抗性下降',
  CHAOS_RES_UNCAP: '混沌抗性跌破满抗',
  ATTR_DEFICIT: '力量/敏捷/智慧不足',
  MANA_OVER_RESERVED: '魔力保留爆负',
  MANA_INSUFFICIENT: '施法魔力不足',
  HIT_UNCAP: '命中率跌破上限',
  SUPPRESSION_UNCAP: '法术压制跌破满压',
  SPECTRE_LIMIT_DROP: '灵体上限下降',
  LIMIT_REGRESSION: '召唤/诅咒/图腾上限下降',
  MINION_RES_UNCAP: '召唤物元素抗性跌破上限',
  MINION_CHAOS_RES_DROP: '召唤物混沌抗性大幅下降',
  MINION_SURVIVAL_REGRESSION: '召唤物生存大幅下降',
  MINION_SUSTAIN_DROP: '召唤物回复续航断崖下跌',
  AUX_MINION_RES_UNCAP: '副召唤物元素抗性跌破上限',
  AUX_MINION_CHAOS_RES_DROP: '关键副召唤物混抗跌负',
  AUX_MINION_SURVIVAL_REGRESSION: '副召唤物生存大幅下降',
  DPS_REGRESSION: '输出下降超出容忍',
  EHP_REGRESSION: '生存下降超出容忍',
  HARD_MECHANIC_BROKEN: '核心运转机制破坏',
  SYNERGY_MECHANIC_GUARD: '协同机制保护拦截',
  OVER_BUDGET: '总成本超出预算'
}

const ITEM_TYPE_TO_TRADE_CATEGORY = {
  'Helmet': 'armour.helmet',
  'Body Armour': 'armour.chest',
  'Gloves': 'armour.gloves',
  'Boots': 'armour.boots',
  'Shield': 'armour.shield',
  'Quiver': 'armour.quiver',
  'Amulet': 'accessory.amulet',
  'Ring': 'accessory.ring',
  'Belt': 'accessory.belt',
  'Wand': 'weapon.wand',
  'Claw': 'weapon.claw',
  'Dagger': 'weapon.dagger',
  'Rune Dagger': 'weapon.runedagger',
  'Sceptre': 'weapon.sceptre',
  'One Handed Sword': 'weapon.onesword',
  'Thrusting One Handed Sword': 'weapon.onesword',
  'One Handed Axe': 'weapon.oneaxe',
  'One Handed Mace': 'weapon.onemace',
  'Bow': 'weapon.bow',
  'Staff': 'weapon.staff',
  'Warstaff': 'weapon.warstaff',
  'Two Handed Sword': 'weapon.twosword',
  'Two Handed Axe': 'weapon.twoaxe',
  'Two Handed Mace': 'weapon.twomace',
  'Jewel': 'jewel.base',
  'BaseJewel': 'jewel.base',
  'AbyssJewel': 'jewel.abyss',
  'Abyss Jewel': 'jewel.abyss'
}

const DEFAULT_SLOT_CATEGORY = {
  'Helmet': 'armour.helmet',
  'Body Armour': 'armour.chest',
  'Gloves': 'armour.gloves',
  'Boots': 'armour.boots',
  'Amulet': 'accessory.amulet',
  'Ring 1': 'accessory.ring',
  'Ring 2': 'accessory.ring',
  'Belt': 'accessory.belt',
  'Weapon 1': 'weapon.one',
  'Weapon 2': 'armour.shield'
}

const STATUS_MAP = {
  instant: 'securable',
  online: 'online',
  any: 'any'
}

function waitMs(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '市集扫描已取消'))
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function resolveDynamicDelayMs(tradeClient, group, fallbackMs) {
  if (typeof tradeClient?.getRecommendedDelayMs === 'function') {
    const recommended = Number(tradeClient.getRecommendedDelayMs(group))
    if (Number.isFinite(recommended) && recommended >= 0) {
      return recommended
    }
  }
  return fallbackMs
}

export function resolveTradeCategoryForSlot(slotName, itemType, slotWeightEntry = null) {
  if (slotWeightEntry?.jewelCategory === 'abyss' || /Abyssal Socket/i.test(String(slotName || ''))) {
    return 'jewel.abyss'
  }
  if (slotWeightEntry?.jewelCategory === 'base' || /^Jewel\s+\d+$/i.test(String(slotName || ''))) {
    return 'jewel.base'
  }
  if (itemType && ITEM_TYPE_TO_TRADE_CATEGORY[itemType]) {
    return ITEM_TYPE_TO_TRADE_CATEGORY[itemType]
  }
  return DEFAULT_SLOT_CATEGORY[slotName] || 'armour'
}

export function normalizeListingPriceToDivine(price, dcRate = 150) {
  const amount = Number(price?.amount)
  const currency = String(price?.currency || '').trim().toLowerCase()
  if (!Number.isFinite(amount) || amount <= 0 || !currency) return null
  const rate = Number(dcRate) > 0 ? Number(dcRate) : 150
  if (currency === 'divine' || currency === 'div' || currency === 'd' || currency === '神圣' || currency === '神圣石') {
    return Number(amount.toFixed(2))
  }
  if (currency === 'chaos' || currency === 'c' || currency === '混沌' || currency === '混沌石') {
    return Number((amount / rate).toFixed(4))
  }
  if (currency === 'exalted' || currency === 'exa' || currency === 'e' || currency === '崇高' || currency === '崇高石') {
    return Number((amount * 15 / rate).toFixed(4))
  }
  if (currency === 'alch' || currency === 'alchemy' || currency === '点金' || currency === '点金石') {
    return Number((amount * 0.2 / rate).toFixed(4))
  }
  if (currency === 'mirror' || currency === '镜子' || currency === '卡兰德的魔镜') {
    return Number((amount * 700).toFixed(1))
  }
  return null
}

function buildRetainedStatFilter(id, minValue, valueMultiplier = 1) {
  const filter = { id }
  if (minValue != null && Number.isFinite(Number(minValue))) {
    const n = Number(minValue)
    filter.value = valueMultiplier === -1 ? { max: -n } : { min: n }
  }
  return filter
}

function parseEldritchCoverages(slotGap, slotInfo, slotName) {
  const res = { suppression: 0, hasManaReservation: false }
  if (!ELDRITCH_SLOTS.has(slotName)) return res
  const lines = [
    ...(Array.isArray(slotGap?.eldritchImplicits) ? slotGap.eldritchImplicits : []),
    ...extractEldritchImplicitsFromSlot(slotInfo)
  ]
  for (const rawLine of lines) {
    const text = String(rawLine || '').replace(/^\{[^}]+\}/g, '').trim()
    const suppMatch = text.match(/\+?(\d+)%\s+chance to Suppress Spell Damage/i)
    if (suppMatch) {
      res.suppression = Math.max(res.suppression, Number(suppMatch[1]) || 0)
    }
    if (/Mana Reservation Efficiency/i.test(text)) {
      res.hasManaReservation = true
    }
  }
  return res
}

function buildGapStatFilters(slotGap, slotWeightEntry, { relaxLevel = 0, existingStatIds = new Set(), slotInfo = null, mechanics = null } = {}) {
  if (!slotGap || typeof slotGap !== 'object' || relaxLevel >= 2) return []

  const slotName = slotWeightEntry?.slotName || ''
  const itemType = slotWeightEntry?.itemType || ''
  const eldritchCover = parseEldritchCoverages(slotGap, slotInfo, slotName)
  const filters = []
  const isCi = Boolean(mechanics?.chaosInoculation || slotWeightEntry?.chaosInoculation)
  const isAcrobatics = Boolean(mechanics?.acrobatics || slotWeightEntry?.acrobatics)

  // 1. Merge 3 elemental resistance gaps into a single total elemental resistance lower bound
  //    (Harvest res swap freely rebalances fire/cold/lightning; 1 bench craft covers ~30% headroom).
  const rawEleGap = Number(slotGap.totalEleResGap) > 0
    ? Number(slotGap.totalEleResGap)
    : ((Number(slotGap.fireResGap) || 0) + (Number(slotGap.coldResGap) || 0) + (Number(slotGap.lightningResGap) || 0))
  const eleAllowance = relaxLevel === 0 ? 30 : 55
  const minTotalEle = Math.max(0, Math.floor(rawEleGap - eleAllowance))
  if (minTotalEle >= 15 && !existingStatIds.has('pseudo.pseudo_total_elemental_resistance')) {
    filters.push({
      id: 'pseudo.pseudo_total_elemental_resistance',
      value: { min: minTotalEle }
    })
  }

  // 2. Chaos resistance gap (deducting bench craft ~16% allowance; skipped for CI)
  const rawChaosGap = isCi ? 0 : (Number(slotGap.chaosResGap) || 0)
  const chaosAllowance = relaxLevel === 0 ? 16 : 30
  const minChaos = Math.max(0, Math.floor(rawChaosGap - chaosAllowance))
  if (minChaos >= 15 && !existingStatIds.has('pseudo.pseudo_total_chaos_resistance')) {
    filters.push({
      id: 'pseudo.pseudo_total_chaos_resistance',
      value: { min: minChaos }
    })
  }

  // 3. Attribute gaps (deducting bench craft ~25 allowance)
  const attrAllowance = relaxLevel === 0 ? 25 : 45
  const attrDefs = [
    ['strGap', 'pseudo.pseudo_total_strength'],
    ['dexGap', 'pseudo.pseudo_total_dexterity'],
    ['intGap', 'pseudo.pseudo_total_intelligence']
  ]
  for (const [gapKey, statId] of attrDefs) {
    const minAttr = Math.max(0, Math.floor((Number(slotGap[gapKey]) || 0) - attrAllowance))
    if (minAttr >= 10 && !existingStatIds.has(statId)) {
      filters.push({ id: statId, value: { min: minAttr } })
    }
  }

  // 4. Spell suppression gap (deducting inheritable eldritch implicit suppression; skipped under Acrobatics)
  if (!isAcrobatics && relaxLevel === 0 && SUPPRESSION_CAPABLE_SLOTS.has(slotName) && itemType !== 'Quiver') {
    const remainingSupp = Math.max(0, Math.floor((Number(slotGap.suppressionGap) || 0) - eldritchCover.suppression))
    if (remainingSupp >= 6 && !existingStatIds.has('explicit.stat_3680664274')) {
      filters.push({
        id: 'explicit.stat_3680664274',
        value: { min: remainingSupp }
      })
    }
  }

  return filters
}

export function buildWeightedTradeQuery({
  slotWeightEntry,
  preferences = {},
  retainedMods = null,
  statusOption = 'instant',
  minPriceDivine = null,
  maxPriceDivine = undefined,
  includeGapFilters = true,
  relaxLevel = 0,
  excludeResWeights = false,
  boostResWeight = false,
  boostMinionResWeight = false,
  slotInfo = null,
  mechanics = null
}) {
  const category = resolveTradeCategoryForSlot(slotWeightEntry.slotName, slotWeightEntry.itemType, slotWeightEntry)
  const rawWeights = (slotWeightEntry.statWeights || [])
    .filter(w => w.id && Number(w.weight) > 0)

  let chosenWeights = rawWeights
  if (excludeResWeights) {
    const nonRes = rawWeights.filter(w => !PURE_ELE_RES_STAT_IDS.has(w.id))
    if (nonRes.length > 0) chosenWeights = nonRes
  }
  const topWeights = chosenWeights.slice(0, 12).map(w => ({
    id: w.id,
    weight: Number(w.weight)
  }))
  if (boostResWeight && !topWeights.some(w => w.id === 'pseudo.pseudo_total_elemental_resistance')) {
    const avgWeight = topWeights.length
      ? topWeights.reduce((acc, w) => acc + w.weight, 0) / topWeights.length
      : 0.25
    topWeights.push({
      id: 'pseudo.pseudo_total_elemental_resistance',
      weight: Number(Math.max(0.08, avgWeight * 0.45).toFixed(4))
    })
  }
  const hasMinionEleGap = Number(slotWeightEntry?.slotGap?.minionEleResGap) >= 12
  if ((boostMinionResWeight || hasMinionEleGap) && !topWeights.some(w => w.id === 'explicit.stat_1423639565')) {
    const avgWeight = topWeights.length
      ? topWeights.reduce((acc, w) => acc + w.weight, 0) / topWeights.length
      : 0.25
    topWeights.push({
      id: 'explicit.stat_1423639565',
      weight: Number(Math.max(0.12, avgWeight * 0.6).toFixed(4))
    })
  }

  const activeRetained = Array.isArray(retainedMods)
    ? retainedMods
    : resolveActiveRetainedMods(slotWeightEntry, preferences.retainedModsBySlot)

  const budgetDivine = maxPriceDivine !== undefined
    ? normalizeBudget(maxPriceDivine)
    : normalizeBudget(preferences.budgetDivine)
  const tradeFilters = {
    sale_type: { option: 'priced' }
  }
  const priceFilter = {}
  if (minPriceDivine != null && Number.isFinite(Number(minPriceDivine)) && Number(minPriceDivine) > 0) {
    priceFilter.min = Number(minPriceDivine)
  }
  if (budgetDivine != null) {
    priceFilter.max = budgetDivine
  }
  if (priceFilter.min != null || priceFilter.max != null) {
    if (priceFilter.min != null && priceFilter.max != null && priceFilter.min >= priceFilter.max) {
      delete priceFilter.min
    }
    tradeFilters.price = { option: 'divine', ...priceFilter }
  }

  const statGroups = []
  if (topWeights.length) {
    statGroups.push({
      type: 'weight',
      filters: topWeights.map(w => ({
        id: w.id,
        value: { weight: Number(w.weight) }
      }))
    })
  }

  const andFilters = []
  const countGroups = []
  const existingStatIds = new Set()

  for (const mod of activeRetained) {
    const ids = Array.isArray(mod?.queryIds) && mod.queryIds.length
      ? mod.queryIds
      : (mod?.statId ? [mod.statId] : [])
    if (!ids.length) continue
    for (const id of ids) existingStatIds.add(id)
    const minVal = mod.min !== undefined ? mod.min : null
    const mult = mod.valueMultiplier === -1 ? -1 : 1
    if (ids.length === 1) {
      andFilters.push(buildRetainedStatFilter(ids[0], minVal, mult))
    } else {
      countGroups.push({
        type: 'count',
        value: { min: 1 },
        filters: ids.map(id => buildRetainedStatFilter(id, minVal, mult))
      })
    }
  }

  if (includeGapFilters && slotWeightEntry.slotGap) {
    const gapFilters = buildGapStatFilters(slotWeightEntry.slotGap, slotWeightEntry, {
      relaxLevel,
      existingStatIds,
      slotInfo,
      mechanics
    })
    for (const gf of gapFilters) {
      andFilters.push(gf)
    }
  }

  if (andFilters.length) {
    statGroups.push({ type: 'and', filters: andFilters })
  }
  for (const cg of countGroups) {
    statGroups.push(cg)
  }
  if (!statGroups.length) {
    statGroups.push({ type: 'and', filters: [] })
  }

  return {
    query: {
      status: { option: STATUS_MAP[statusOption] || 'securable' },
      stats: statGroups,
      filters: {
        type_filters: {
          filters: {
            category: { option: category },
            rarity: { option: 'nonunique' }
          }
        },
        trade_filters: {
          filters: tradeFilters
        }
      }
    },
    sort: topWeights.length ? { 'statgroup.0': 'desc' } : { price: 'asc' }
  }
}

/**
 * Build adaptive multi-route trade queries (Path A: gap-constrained + marginal weights;
 * Path B: upper-budget high-tier offensive/defensive query when budget >= 3D).
 */
export function buildAdaptiveTradeQueries({
  slotWeightEntry,
  preferences = {},
  retainedMods = null,
  statusOption = 'instant',
  slotInfo = null,
  mechanics = null,
  maxCandidates = DEFAULT_MAX_CANDIDATES
}) {
  const budgetDivine = normalizeBudget(preferences.budgetDivine)
  const queries = []

  // Path A: Gap-aware elastic constraints + marginal stat weights
  queries.push({
    key: 'primary',
    label: '主路：缺口弹性约束 + 边际权重',
    maxFetch: Math.min(Math.max(1, maxCandidates), 20),
    payload: buildWeightedTradeQuery({
      slotWeightEntry,
      preferences,
      retainedMods,
      statusOption,
      includeGapFilters: true,
      relaxLevel: 0,
      excludeResWeights: false,
      slotInfo,
      mechanics
    })
  })

  // Path B: Budget upper-tier high-end recall when budget >= 3D
  if (budgetDivine != null && budgetDivine >= 3) {
    const minPrice = Math.max(1, Math.floor(budgetDivine * 0.2))
    if (minPrice < budgetDivine) {
      queries.push({
        key: 'high_tier',
        label: `高配冲顶：${minPrice}D~${budgetDivine}D 核心词缀`,
        maxFetch: Math.min(HIGH_TIER_MAX_CANDIDATES, Math.max(10, maxCandidates)),
        payload: buildWeightedTradeQuery({
          slotWeightEntry,
          preferences,
          retainedMods,
          statusOption,
          minPriceDivine: minPrice,
          maxPriceDivine: budgetDivine,
          includeGapFilters: true,
          relaxLevel: 0,
          excludeResWeights: true,
          slotInfo,
          mechanics
        })
      })
    }
  }

  return queries
}

/**
 * Path C: Automatic relaxed fallback query triggered when Path A + Path B produce 0 passed candidates.
 */
export function buildRelaxedFallbackQuery({
  slotWeightEntry,
  preferences = {},
  retainedMods = null,
  statusOption = 'instant',
  violationCounts = {},
  slotInfo = null,
  mechanics = null
}) {
  const resBlocked = (violationCounts.RES_UNCAP || 0) + (violationCounts.RES_DROP || 0) > 0
  const minionResBlocked = (violationCounts.MINION_RES_UNCAP || 0) + (violationCounts.AUX_MINION_RES_UNCAP || 0) > 0
  return {
    key: 'fallback_relaxed',
    label: resBlocked
      ? '兜底路：放宽硬门槛 + 强化总抗权重'
      : (minionResBlocked ? '兜底路：强化召唤物抗性权重重检' : '兜底路：放宽缺口门槛重检'),
    maxFetch: FALLBACK_MAX_CANDIDATES,
    payload: buildWeightedTradeQuery({
      slotWeightEntry,
      preferences,
      retainedMods,
      statusOption,
      includeGapFilters: true,
      relaxLevel: (resBlocked || minionResBlocked) ? 1 : 2,
      excludeResWeights: !resBlocked,
      boostResWeight: resBlocked,
      boostMinionResWeight: minionResBlocked,
      slotInfo,
      mechanics
    })
  }
}

/**
 * Lightweight official trade query for screening candidate Uniques or same-Unique high-roll/Vaal upgrades.
 */
export function buildUniqueTradeQuery({
  uniqueName,
  baseName = '',
  budgetDivine = null,
  statusOption = 'instant',
  language = 'en',
  corrupted = false,
  sortByPriceDesc = false
}) {
  const rawName = String(uniqueName || '').trim()
  if (!rawName) return null
  const [cleanEnName, fallbackBase] = rawName.includes(',')
    ? rawName.split(',').map(s => s.trim())
    : [rawName, '']
  const cleanEnBase = String(baseName || fallbackBase || '').trim()

  let queryName = cleanEnName
  let queryType = cleanEnBase
  if (language === 'zh-CN') {
    const zhName = pobLocalizer.itemName(cleanEnName)
    if (!zhName || !/[\u4e00-\u9fff]/.test(zhName)) {
      return null
    }
    queryName = zhName
    const zhBase = cleanEnBase ? pobLocalizer.itemName(cleanEnBase) : ''
    queryType = zhBase && /[\u4e00-\u9fff]/.test(zhBase) ? zhBase : ''
  }

  const safeBudget = normalizeBudget(budgetDivine)
  const tradeFilters = { sale_type: { option: 'priced' } }
  if (safeBudget != null) {
    tradeFilters.price = { option: 'divine', max: safeBudget }
  }

  const filters = {
    type_filters: {
      filters: {
        rarity: { option: 'unique' }
      }
    },
    trade_filters: {
      filters: tradeFilters
    }
  }

  if (corrupted) {
    filters.misc_filters = {
      filters: {
        corrupted: { option: 'true' }
      }
    }
  }

  const query = {
    status: { option: STATUS_MAP[statusOption] || 'securable' },
    name: queryName,
    stats: [{ type: 'and', filters: [] }],
    filters
  }
  if (queryType) {
    query.type = queryType
  }

  return {
    query,
    sort: { price: sortByPriceDesc && safeBudget != null ? 'desc' : 'asc' }
  }
}

/**
 * Strict max-upgrade sorting rule:
 * 1. completeTranslation first
 * 2. effectiveScore (real PoB score after any mechanic penalty) descending
 * 3. Tie-breaker within 0.1 score difference: lower priceDivine first
 * Note: valuePerDivine is strictly display-only and NEVER used for sorting.
 */
export function sortByMaxUpgrade(a, b) {
  if (Boolean(a.completeTranslation) !== Boolean(b.completeTranslation)) {
    return Number(Boolean(b.completeTranslation)) - Number(Boolean(a.completeTranslation))
  }
  const sa = a.effectiveScore ?? a.score ?? -Infinity
  const sb = b.effectiveScore ?? b.score ?? -Infinity
  const scoreDiff = sb - sa
  if (Math.abs(scoreDiff) > 0.1) return scoreDiff

  const pa = a.totalCostDivine ?? a.priceDivine ?? Number.POSITIVE_INFINITY
  const pb = b.totalCostDivine ?? b.priceDivine ?? Number.POSITIVE_INFINITY
  if (pa !== pb) return pa - pb

  return (b.score ?? -Infinity) - (a.score ?? -Infinity)
}

export function sortByValuePerDivine(a, b) {
  if (Boolean(a.completeTranslation) !== Boolean(b.completeTranslation)) {
    return Number(Boolean(b.completeTranslation)) - Number(Boolean(a.completeTranslation))
  }
  const hasA = a.valuePerDivine != null && Number.isFinite(Number(a.valuePerDivine))
  const hasB = b.valuePerDivine != null && Number.isFinite(Number(b.valuePerDivine))
  if (hasA !== hasB) return Number(hasB) - Number(hasA)
  if (hasA && hasB) {
    const vDiff = Number(b.valuePerDivine) - Number(a.valuePerDivine)
    if (Math.abs(vDiff) > 0.05) return vDiff
  }
  return sortByMaxUpgrade(a, b)
}

export function sortTradeCandidates(list = [], sortMode = 'max_upgrade') {
  const mode = normalizeSortMode(sortMode)
  const comparator = mode === 'value_per_divine' ? sortByValuePerDivine : sortByMaxUpgrade
  return [...(Array.isArray(list) ? list : [])].sort(comparator)
}

export function formatPriceLabel(price) {
  const amount = Number(price?.amount)
  const currency = String(price?.currency || '')
  if (!Number.isFinite(amount) || amount <= 0 || !currency) return '未标价'
  const labelMap = {
    divine: 'D',
    chaos: 'C',
    exalted: 'E',
    mirror: '镜子',
    alch: '点金'
  }
  return `${amount} ${labelMap[currency] || currency}`
}

function extractOfficialModEntry(rawMod, defaultTag = '') {
  if (typeof rawMod === 'string') {
    const text = rawMod.trim()
    return text ? { text, tag: defaultTag } : null
  }
  if (rawMod && typeof rawMod === 'object' && typeof rawMod.description === 'string') {
    const text = rawMod.description.trim()
    if (!text) return null
    if (defaultTag) return { text, tag: defaultTag }
    const flags = rawMod.flags && typeof rawMod.flags === 'object' ? rawMod.flags : rawMod
    const domain = String(rawMod.domain || '').toLowerCase()
    if (flags.fractured === true || domain === 'fractured') return { text, tag: '[分裂]' }
    if (flags.mutated === true || domain === 'mutated') return { text, tag: '[变异]' }
    if (flags.crafted === true || domain === 'crafted') return { text, tag: '[工艺]' }
    if (flags.crucible === true || domain === 'crucible') return { text, tag: '[熔炉]' }
    return { text, tag: '' }
  }
  return null
}

function formatFallbackOfficialMods(list, defaultTag = '') {
  if (!Array.isArray(list) || !list.length) return []
  const out = []
  for (const rawMod of list) {
    const parsed = extractOfficialModEntry(rawMod, defaultTag)
    if (!parsed) continue
    const localized = pobLocalizer.modLine(parsed.text)
    if (!localized) continue
    out.push(parsed.tag ? `${parsed.tag} ${localized}` : localized)
  }
  return out
}

export function buildDisplayMods(entry, translated) {
  const parsedMods = translated?.mods || null
  const lines = parsedMods
    ? [
        ...(parsedMods.enchant || []).map(m => `[附魔] ${pobLocalizer.modLine(m)}`),
        ...(parsedMods.implicit || []).map(m => pobLocalizer.modLine(m)),
        ...(parsedMods.fractured || []).map(m => `[分裂] ${pobLocalizer.modLine(m)}`),
        ...(parsedMods.explicit || []).map(m => pobLocalizer.modLine(m)),
        ...(parsedMods.mutated || []).map(m => `[变异] ${pobLocalizer.modLine(m)}`),
        ...(parsedMods.crafted || []).map(m => `[工艺] ${pobLocalizer.modLine(m)}`)
      ]
    : [
        ...formatFallbackOfficialMods(entry?.item?.enchantMods, '[附魔]'),
        ...formatFallbackOfficialMods(entry?.item?.implicitMods),
        ...formatFallbackOfficialMods(entry?.item?.fracturedMods, '[分裂]'),
        ...formatFallbackOfficialMods(entry?.item?.explicitMods),
        ...formatFallbackOfficialMods(entry?.item?.mutatedMods, '[变异]'),
        ...formatFallbackOfficialMods(entry?.item?.craftedMods, '[工艺]')
      ]
  return lines.filter(Boolean)
}

function buildLuaMercenaryConfig(session) {
  return session?.mercenaryConfig?.enabled ? toLuaMercenaryConfig(session.mercenaryConfig) : null
}

function buildLuaMinionConfig(session) {
  const hasMinion = Boolean(session?.minionConfig)
  const luaMerc = buildLuaMercenaryConfig(session)
  if (!hasMinion && !luaMerc) return null
  const agEffects = resolveAnimateGuardianEffects(session?.minionConfig?.animateGuardian?.items || {}, {
    gloveVaalCurse: session?.minionConfig?.animateGuardian?.gloveVaalCurse || ''
  })
  return {
    spectres: session?.minionConfig?.spectres || [],
    animateGuardian: {
      enabled: Boolean(session?.minionConfig?.animateGuardian?.enabled) && Object.keys(agEffects.rawItems).length > 0,
      rawItems: agEffects.rawItems,
      allyModLines: agEffects.allyModLines,
      curseSkills: agEffects.curseSkills,
      configInputs: agEffects.configInputs
    },
    ...(luaMerc ? { mercenary: luaMerc } : {})
  }
}

function resolveVariantBudgetCheck(check, totalCostDivine, budgetDivine) {
  if (budgetDivine == null || totalCostDivine == null || !Number.isFinite(Number(totalCostDivine))) {
    return check
  }
  const safeTotal = Number(totalCostDivine)
  if (safeTotal <= budgetDivine + 1e-6) {
    return check
  }
  const existing = Array.isArray(check?.violations) ? check.violations : []
  if (existing.some(v => v?.code === 'OVER_BUDGET')) return check
  return {
    ...check,
    passed: false,
    violations: [
      ...existing,
      {
        code: 'OVER_BUDGET',
        message: `含工艺改造总成本约 ${Number(safeTotal.toFixed(4))} D，超出当前预算上限（${budgetDivine} D）`
      }
    ]
  }
}

export function pickBetterVariantOutcome(currentBest, candidate, { sortMode = 'max_upgrade' } = {}) {
  if (!currentBest) return candidate
  // 1. Valid (passed & within actual budget) strictly beats intercepted / over-budget
  if (candidate.check.passed !== currentBest.check.passed) {
    return candidate.check.passed ? candidate : currentBest
  }
  const curEff = currentBest.check.effectiveScore ?? currentBest.check.score ?? -Infinity
  const nextEff = candidate.check.effectiveScore ?? candidate.check.score ?? -Infinity
  const curCost = currentBest.totalCost?.totalCostDivine ?? currentBest.valueMetrics?.totalCostDivine ?? Number.POSITIVE_INFINITY
  const nextCost = candidate.totalCost?.totalCostDivine ?? candidate.valueMetrics?.totalCostDivine ?? Number.POSITIVE_INFINITY
  const curSteps = currentBest.variant.craftingSteps?.length || 0
  const nextSteps = candidate.variant.craftingSteps?.length || 0
  const mode = normalizeSortMode(sortMode)

  if (candidate.check.passed) {
    if (mode === 'value_per_divine') {
      const curHasVpd = currentBest.valueMetrics?.valuePerDivine != null && Number.isFinite(Number(currentBest.valueMetrics.valuePerDivine))
      const nextHasVpd = candidate.valueMetrics?.valuePerDivine != null && Number.isFinite(Number(candidate.valueMetrics.valuePerDivine))
      if (curHasVpd !== nextHasVpd) return nextHasVpd ? candidate : currentBest
      if (curHasVpd && nextHasVpd) {
        const vDiff = Number(candidate.valueMetrics.valuePerDivine) - Number(currentBest.valueMetrics.valuePerDivine)
        if (Math.abs(vDiff) > 0.05) return vDiff > 0 ? candidate : currentBest
      }
    }
    if (Math.abs(nextEff - curEff) > 0.1) {
      return nextEff > curEff ? candidate : currentBest
    }
    if (Math.abs(nextCost - curCost) > 1e-6) {
      return nextCost < curCost ? candidate : currentBest
    }
    if (nextSteps !== curSteps) return nextSteps < curSteps ? candidate : currentBest
    return nextEff > curEff ? candidate : currentBest
  }
  // Both intercepted: fewer violations first, then higher score, then lower total cost, then fewer crafting steps
  const curViols = currentBest.check.violations?.length || 0
  const nextViols = candidate.check.violations?.length || 0
  if (nextViols !== curViols) return nextViols < curViols ? candidate : currentBest
  if (Math.abs(nextEff - curEff) > 0.1) {
    return nextEff > curEff ? candidate : currentBest
  }
  if (Math.abs(nextCost - curCost) > 1e-6) {
    return nextCost < curCost ? candidate : currentBest
  }
  if (nextSteps !== curSteps) return nextSteps < curSteps ? candidate : currentBest
  return nextEff > curEff ? candidate : currentBest
}

export class TradeAdvisor {
  constructor({
    tradeClient,
    priceCheckService,
    auth,
    server,
    costEstimator = null,
    crowdsourcedPriceProvider = null,
    retryDelaysMs,
    maxAutoPaceWaitMs = DEFAULT_MAX_AUTO_PACE_WAIT_MS,
    waitImpl = waitMs,
    now = () => Date.now()
  } = {}) {
    this.tradeClient = tradeClient
    this.priceCheckService = priceCheckService
    this.auth = auth
    this.server = server
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider || null
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.waitImpl = typeof waitImpl === 'function' ? waitImpl : waitMs
    this.now = typeof now === 'function' ? now : () => Date.now()
    this.tradeRequester = tradeClient
      ? createPobTradeRequester({ tradeClient, server, retryDelaysMs })
      : null
    this.costEstimator = costEstimator || new CostEstimator({
      server,
      priceCheckService,
      crowdsourcedPriceProvider: this.crowdsourcedPriceProvider
    })
  }

  _assertPaceWithinLimit(group, delayMs = null) {
    const serverLabel = this.server?.label || (this.server?.id === 'international' ? '国际服' : '官方')
    const rawRecommended = typeof this.tradeClient?.getRecommendedDelayMs === 'function'
      ? Number(this.tradeClient.getRecommendedDelayMs(group))
      : NaN
    const recommendedMs = Number.isFinite(rawRecommended) && rawRecommended > 0 ? rawRecommended : 0
    const effectiveWaitMs = delayMs == null ? recommendedMs : Math.max(recommendedMs, Number(delayMs) || 0)

    if (this.tradeClient?.isRateLimited?.(group)) {
      const cooldownInfo = this.tradeClient?.getRateLimitCooldownInfo?.(group) || null
      const retryAfter = cooldownInfo?.retryAfter || Math.max(1, Math.ceil(Math.max(1000, effectiveWaitMs) / 1000))
      const retryAt = cooldownInfo?.retryAt || (this.now() + retryAfter * 1000)
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED,
        `${serverLabel}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
        {
          retryAfter,
          retryAt,
          localCooldown: true,
          ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
        }
      )
    }

    if (this.maxAutoPaceWaitMs > 0 && effectiveWaitMs > this.maxAutoPaceWaitMs) {
      const retryAfter = Math.max(1, Math.ceil(effectiveWaitMs / 1000))
      const retryAt = this.now() + retryAfter * 1000
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED,
        `${serverLabel}市集请求频率受限，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt, localCooldown: true }
      )
    }
  }

  _resolveSafeDelayMs(group, fallbackMs, { minDelayMs = 0 } = {}) {
    const delayMs = Math.max(minDelayMs, resolveDynamicDelayMs(this.tradeClient, group, fallbackMs))
    this._assertPaceWithinLimit(group, delayMs)
    return delayMs
  }

  resolveLeague(explicitLeague) {
    const chosen = String(explicitLeague || '').trim()
    if (chosen) return chosen
    const status = this.priceCheckService?.getStatus?.()
    if (status?.league) return status.league
    const authStatus = this.auth?.getStatus?.()
    if (authStatus?.league) return authStatus.league
    return ''
  }

  resolveDcRate(explicitLeague = '') {
    const status = this.priceCheckService?.getStatus?.()
    const direct = extractDcRateValue(status?.dcRate) ?? extractDcRateValue(status?.exchangeRate?.chaosPerDivine)
    if (direct) return direct
    if (typeof this.costEstimator?.resolveDcRate === 'function') {
      const estimated = extractDcRateValue(this.costEstimator.resolveDcRate(explicitLeague))
      if (estimated) return estimated
    }
    return 150
  }

  async executeSearchAndFetch({
    league,
    queryPayload,
    maxFetch,
    seenListingIds,
    signal,
    onProgress,
    slotName,
    routeLabel,
    hasPriorSearch = false
  }) {
    if (hasPriorSearch) {
      const searchDelay = this._resolveSafeDelayMs('search', SEARCH_DELAY_MS)
      await this.waitImpl(searchDelay, signal)
    } else {
      this._assertPaceWithinLimit('search')
    }

    let searchResponse
    try {
      searchResponse = await this.tradeRequester.search(league, queryPayload, {
        signal,
        onProgress,
        slotName
      })
    } catch (error) {
      throw mapTradeRequestError(error, {
        server: this.server,
        cancelMessage: '市集扫描已取消',
        fallbackMessage: '市集搜索失败'
      })
    }

    const queryId = searchResponse.id
    const allIds = Array.isArray(searchResponse.result)
      ? searchResponse.result
      : Object.keys(searchResponse.result || {})
    const freshIds = []
    for (const id of allIds) {
      const strId = String(id || '')
      if (!strId || seenListingIds.has(strId)) continue
      seenListingIds.add(strId)
      freshIds.push(strId)
      if (freshIds.length >= maxFetch) break
    }

    const searchUrl = `${this.tradeClient.origin}/trade/search/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`
    const entries = []

    for (let offset = 0; offset < freshIds.length; offset += 10) {
      if (offset > 0) {
        const fetchDelay = this._resolveSafeDelayMs('fetch', FETCH_BATCH_DELAY_MS)
        await this.waitImpl(fetchDelay, signal)
      } else {
        this._assertPaceWithinLimit('fetch')
      }
      onProgress?.({
        phase: 'trade-fetch',
        slotName,
        message: `正在拉取 ${slotLabel(slotName)} ${routeLabel} (${Math.min(offset + 10, freshIds.length)}/${freshIds.length})…`
      })
      const batch = freshIds.slice(offset, offset + 10)
      try {
        const fetched = await this.tradeRequester.fetch(queryId, batch, {
          signal,
          onProgress,
          slotName,
          league
        })
        if (Array.isArray(fetched?.result)) entries.push(...fetched.result)
      } catch (error) {
        throw mapTradeRequestError(error, {
          server: this.server,
          cancelMessage: '市集扫描已取消',
          fallbackMessage: '拉取市集挂单详情失败'
        })
      }
    }

    return {
      queryId,
      searchUrl,
      totalMatched: Number(searchResponse.total) || allIds.length,
      fetchedCount: freshIds.length,
      entries
    }
  }

  async evaluateListingBatch({
    runtime,
    session,
    slotName,
    slotInfo,
    slotWeightEntry,
    listingRecords,
    dcRate,
    expectedPobVersion = null,
    signal,
    onProgress
  }) {
    const candidates = []
    const variantMetaByCandidateId = new Map()
    const listingContextById = new Map()
    let skippedCount = 0
    const skipReasons = new Set()
    const recordSkipReason = reason => {
      const text = String(reason || '').trim()
      if (text && skipReasons.size < 4) skipReasons.add(text)
    }

    const objective = session.preferences?.objective || 'balanced'
    const slotGap = slotWeightEntry?.slotGap || null

    for (const record of listingRecords) {
      const { entry, sourceKind, routeKey, queryId = '' } = record
      const listingId = String(entry?.id || '')
      if (!listingId || !entry?.item) {
        skippedCount++
        recordSkipReason('挂单缺少物品详情数据')
        continue
      }
      const translated = translateOfficialItemToPobText(entry.item, {
        language: this.server.language,
        slotName
      })
      if (!translated.ok || !translated.text) {
        skippedCount++
        recordSkipReason(translated.warnings?.[0] || '物品格式无法转换为 PoB 文本')
        continue
      }

      const frameType = Number(entry.item.frameType)
      const isUniqueItem = sourceKind !== 'rare' || frameType === 3 || frameType === 9
      const isJewelSlot = isJewelSlotName(slotName) || slotWeightEntry?.slotKind === 'jewel' || slotWeightEntry?.slotKind === 'abyss_jewel'
      const variants = (isUniqueItem || isJewelSlot)
        ? [{ variantId: 'base', rawText: translated.text, craftingSteps: [] }]
        : generateCraftedVariants({
            officialItem: entry.item,
            translated,
            slotName,
            slotInfo,
            slotGap,
            statWeights: slotWeightEntry?.statWeights || [],
            objective
          })

      listingContextById.set(listingId, { entry, translated, sourceKind, routeKey, queryId: String(queryId || '') })

      for (const variant of variants) {
        // Keep exact listingId for the unmodified baseline variant to remain 100% compatible with callers/tests
        const candidateId = variant.variantId === 'base'
          ? listingId
          : `${listingId}::craft::${variant.variantId}`
        candidates.push({ id: candidateId, rawText: variant.rawText })
        variantMetaByCandidateId.set(candidateId, { listingId, variant })
      }
    }

    if (!candidates.length) {
      return {
        recommended: [],
        intercepted: [],
        recommendedBySortMode: { max_upgrade: [], value_per_divine: [] },
        interceptedBySortMode: { max_upgrade: [], value_per_divine: [] },
        craftedWinsBySortMode: { max_upgrade: 0, value_per_divine: 0 },
        skippedCount,
        skipReasons: [...skipReasons],
        variantsEvaluated: 0,
        craftedWins: 0,
        violationCounts: {},
        passedByRoute: {}
      }
    }

    onProgress?.({
      phase: 'trade-eval',
      slotName,
      message: `正在将 ${listingContextById.size} 件在售装备（含 ${candidates.length} 个改造方案）注入 PoB 批量试算…`
    })

    const evalParams = {
      xml: session.effectiveXml,
      configOverrides: session.smartConfig.configOverrides,
      activateUtilityFlasks: session.smartConfig.activateUtilityFlasks,
      mainSocketGroup: session.snapshot.summary.mainSocketGroup,
      mainActiveSkill: session.snapshot.summary.mainActiveSkill,
      ...(session.manualMainSkillPart ? { mainSkillPart: session.manualMainSkillPart } : {}),
      skillOverrides: session.skillOverrides || [],
      ...(Array.isArray(session.fullDpsGroupIndices) ? { fullDpsGroupIndices: session.fullDpsGroupIndices } : {}),
      minionConfig: buildLuaMinionConfig(session),
      mercenaryConfig: buildLuaMercenaryConfig(session),
      slotName,
      objective: session.preferences?.objective || 'balanced',
      candidates
    }
    const evalResponse = runtime?.mode === 'online'
      ? await runtime.evaluateCandidateItems(evalParams, {
          expectedPobVersion,
          taskKind: 'trade',
          onProgress,
          signal
        })
      : await runtime.call('evaluateCandidateItems', evalParams, { signal })

    const bestOutcomeBySortMode = {
      max_upgrade: new Map(),
      value_per_divine: new Map()
    }
    const failedListings = new Set()
    const sortMode = normalizeSortMode(session.preferences?.sortMode)
    const budgetDivine = normalizeBudget(session.preferences?.budgetDivine)

    for (const outcome of evalResponse?.results || []) {
      const meta = variantMetaByCandidateId.get(outcome.id)
      if (!meta) continue
      if (!outcome.ok) {
        if (outcome?.error) recordSkipReason(`PoB 试算失败：${outcome.error}`)
        failedListings.add(meta.listingId)
        continue
      }
      const ctx = listingContextById.get(meta.listingId)
      const price = ctx?.entry?.listing?.price || {}
      const priceDivine = normalizeListingPriceToDivine(price, dcRate)
      const listingPriceText = formatPriceLabel(price)
      const craftingSteps = Array.isArray(meta.variant.craftingSteps) ? meta.variant.craftingSteps : []
      const totalCost = this.costEstimator.estimateListingTotalCost({
        priceDivine,
        listingPriceText,
        craftingSteps,
        league: session.league || ''
      })
      const annotatedDelta = annotateAsymptoticEhpDelta(outcome.delta, outcome.before, outcome.after)
      const rawCheck = evaluateConstraints({
        before: outcome.before,
        after: outcome.after,
        delta: annotatedDelta,
        slotInfo: slotInfo ? { ...slotInfo, hasUniqueMechanic: Boolean(slotWeightEntry?.hasUniqueMechanic || slotInfo?.hasUniqueMechanic) } : null,
        isTradeUpgrade: true,
        allowUniqueReplacement: true,
        options: {
          resistanceProfile: session.diagnostics?.resistanceProfile,
          snapshot: session.snapshot,
          slotName,
          replacementRawText: meta.variant.rawText
        },
        preferences: session.preferences
      })
      const check = resolveVariantBudgetCheck(rawCheck, totalCost.totalCostDivine, budgetDivine)
      const valueMetrics = attachValueMetrics(
        {
          score: check.score,
          effectiveScore: check.effectiveScore ?? check.score
        },
        priceDivine,
        {
          craftCostDivine: totalCost.craftCostDivine,
          totalCostDivine: totalCost.totalCostDivine
        }
      )
      const wrapped = { outcome, annotatedDelta, check, variant: meta.variant, priceDivine, listingPriceText, totalCost, valueMetrics }
      for (const modeKey of TRADE_SORT_MODES) {
        const modeMap = bestOutcomeBySortMode[modeKey]
        const prev = modeMap.get(meta.listingId)
        modeMap.set(meta.listingId, pickBetterVariantOutcome(prev, wrapped, { sortMode: modeKey }))
      }
    }

    const activeBestMap = bestOutcomeBySortMode[sortMode]
    for (const listingId of failedListings) {
      if (!activeBestMap.has(listingId)) {
        skippedCount++
      }
    }

    const cardCacheByOutcomeId = new Map()
    const buildListingCard = (listingId, best) => {
      const cacheKey = `${listingId}::${best.outcome.id}`
      if (cardCacheByOutcomeId.has(cacheKey)) {
        return cardCacheByOutcomeId.get(cacheKey)
      }
      const ctx = listingContextById.get(listingId)
      if (!ctx) return null
      const { entry, translated, sourceKind, routeKey, queryId = '' } = ctx
      const { outcome, annotatedDelta, check, variant, priceDivine, listingPriceText, totalCost } = best
      const effectiveDelta = annotatedDelta || outcome.delta

      const warnings = [...(check.warnings || [])]
      if (!translated.complete) {
        warnings.push(`含未完全识别词缀（${translated.warnings.join('；')}），结果仅供参考`)
      }

      const craftingSteps = Array.isArray(variant.craftingSteps) ? variant.craftingSteps : []
      const rawTitle = [entry.item.name, pobLocalizer.itemName(entry.item.baseType || entry.item.typeLine)]
        .filter(Boolean)
        .join(' · ')
      const effectiveScore = check.effectiveScore ?? check.score
      const hideoutToken = String(entry?.listing?.hideout_token || '')

      const isJewelSlot = isJewelSlotName(slotName) || slotWeightEntry?.slotKind === 'jewel' || slotWeightEntry?.slotKind === 'abyss_jewel'
      const card = attachReadOnlySwapHealthImpact(attachValueMetrics({
        id: `trade:${slotName}:${listingId}`,
        listingId,
        queryId: String(queryId || ''),
        hideoutToken,
        category: 'trade',
        ...(isJewelSlot ? { subType: slotWeightEntry?.jewelCategory === 'abyss' ? 'abyssJewel' : 'jewel' } : {}),
        sourceKind,
        recallRoute: routeKey,
        slotName,
        slotLabel: slotLabel(slotName),
        title: rawTitle || pobLocalizer.itemName(translated.baseType),
        subtitle: `${totalCost.costDisplayText || listingPriceText}${entry?.listing?.account?.name ? ` · 卖家 ${entry.listing.account.name}` : ''}`,
        priceText: listingPriceText,
        costDisplayText: totalCost.costDisplayText || listingPriceText,
        craftCostChaos: totalCost.craftCostChaos,
        craftCost: totalCost.craftCost,
        dcRate: totalCost.dcRate || dcRate,
        whisper: String(entry?.listing?.whisper || ''),
        instantBuyout: Boolean(hideoutToken) || ['psapi', 'securable'].includes(String(entry?.listing?.method || '')),
        indexed: String(entry?.listing?.indexed || ''),
        ilvl: Number(entry?.item?.ilvl) || null,
        mods: buildDisplayMods(entry, translated),
        craftingSteps,
        hasCraftedUpgrade: craftingSteps.length > 0,
        completeTranslation: translated.complete,
        delta: effectiveDelta,
        score: check.score,
        effectiveScore,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings,
        patch: isJewelSlot
          ? {
              type: 'equipJewel',
              slotName,
              ...(slotWeightEntry?.nodeId != null ? { nodeId: slotWeightEntry.nodeId } : {}),
              rawText: variant.rawText
            }
          : {
              type: 'equipItem',
              slotName,
              rawText: variant.rawText
            }
      }, priceDivine, {
        craftCostDivine: totalCost.craftCostDivine,
        totalCostDivine: totalCost.totalCostDivine
      }), session.snapshot, outcome.before, outcome.after, effectiveDelta, {
        scenario: session.preferences?.scenario || 'pinnacle',
        mercenaryConfig: session.mercenaryConfig || null,
        slotName,
        replacementRawText: variant.rawText
      })
      cardCacheByOutcomeId.set(cacheKey, card)
      return card
    }

    const recommendedBySortMode = { max_upgrade: [], value_per_divine: [] }
    const interceptedBySortMode = { max_upgrade: [], value_per_divine: [] }
    const craftedWinsBySortMode = { max_upgrade: 0, value_per_divine: 0 }
    const violationCounts = {}
    const passedByRoute = {}

    for (const modeKey of TRADE_SORT_MODES) {
      const modeMap = bestOutcomeBySortMode[modeKey]
      const isActiveMode = modeKey === sortMode
      for (const [listingId, best] of modeMap.entries()) {
        const ctx = listingContextById.get(listingId)
        if (!ctx) continue
        const card = buildListingCard(listingId, best)
        if (!card) continue
        if (card.passed) {
          if (card.score > 0.2) {
            recommendedBySortMode[modeKey].push(card)
            if (card.craftingSteps?.length > 0) craftedWinsBySortMode[modeKey]++
            if (isActiveMode) {
              passedByRoute[ctx.routeKey] = (passedByRoute[ctx.routeKey] || 0) + 1
            }
          }
        } else {
          if (isActiveMode) {
            for (const v of best.check.violations || []) {
              if (v?.code) violationCounts[v.code] = (violationCounts[v.code] || 0) + 1
            }
          }
          if (card.score > 0.5) {
            interceptedBySortMode[modeKey].push(card)
          }
        }
      }
    }

    return {
      recommended: recommendedBySortMode[sortMode],
      intercepted: interceptedBySortMode[sortMode],
      recommendedBySortMode,
      interceptedBySortMode,
      craftedWinsBySortMode,
      skippedCount,
      skipReasons: [...skipReasons],
      variantsEvaluated: candidates.length,
      craftedWins: craftedWinsBySortMode[sortMode],
      violationCounts,
      passedByRoute
    }
  }

  async scanSlot({
    runtime,
    session,
    slotName,
    league,
    maxCandidates = DEFAULT_MAX_CANDIDATES,
    expectedPobVersion = null,
    signal,
    onProgress
  }) {
    if (!this.tradeClient) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '市集客户端未初始化')
    }
    const targetLeague = this.resolveLeague(league)
    if (!targetLeague) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED, `请先在设置中登录${this.server.label}账号并选择当前赛季`)
    }
    const isJewelSlot = isJewelSlotName(slotName)
    let slotInfo = (session.snapshot?.slots || []).find(s => s.slotName === slotName)
    if (!slotInfo && isJewelSlot) {
      const jewelSnap = (session.snapshot?.jewels || []).find(j => j.slotName === slotName)
      if (jewelSnap) {
        slotInfo = {
          ...jewelSnap,
          equipped: true,
          itemType: jewelSnap.isAbyssal ? 'AbyssJewel' : 'BaseJewel'
        }
      }
    }
    const allSlotWeights = [
      ...(session.localOptimizations?.slotWeights || []),
      ...(session.localOptimizations?.jewelSlotWeights || [])
    ]
    const slotWeightEntry = allSlotWeights.find(s => s.slotName === slotName)
    if (!slotWeightEntry) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, `未找到槽位 ${slotLabel(slotName)} 的权重分析数据`)
    }
    if (slotWeightEntry.jewelLocked) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.XML_INVALID,
        slotWeightEntry.uniqueMechanicReason || `${slotLabel(slotName)} 为暗金珠宝锁槽，禁止自动替换为普通稀有珠宝`
      )
    }
    const activeServerId = this.server?.id || ''
    const needsCurrentModsResolve = (
      !Array.isArray(slotWeightEntry.currentMods) ||
      (activeServerId && slotWeightEntry.currentModsServerId !== activeServerId)
    )
    if (needsCurrentModsResolve && slotInfo?.equipped) {
      const [enriched] = await enrichSlotWeightsWithCurrentMods(
        [slotWeightEntry],
        [slotInfo],
        { serverId: activeServerId }
      )
      if (enriched) {
        slotWeightEntry.currentMods = enriched.currentMods
        if (activeServerId) slotWeightEntry.currentModsServerId = activeServerId
      }
    }

    const rawActiveRetained = resolveActiveRetainedMods(slotWeightEntry, session.preferences?.retainedModsBySlot)
    const cnCatalog = this.server?.id === 'cn'
      ? await loadCnTradeCatalog().catch(() => null)
      : null
    const activeRetained = filterRetainedModsForServer(rawActiveRetained, {
      serverId: this.server?.id,
      cnCatalog
    })
    const retainedSummary = activeRetained.map(m => ({
      modKey: m.modKey,
      textZh: m.textZh,
      min: m.min
    }))
    const budgetDivine = normalizeBudget(session.preferences?.budgetDivine)
    const statusOption = session.preferences?.tradeOnlineStatus || 'instant'
    const dcRate = this.resolveDcRate()
    const mechanics = resolveBuildMechanics(session.snapshot)

    const plannedQueries = buildAdaptiveTradeQueries({
      slotWeightEntry,
      preferences: session.preferences,
      retainedMods: activeRetained,
      statusOption,
      slotInfo,
      mechanics,
      maxCandidates
    })

    const seenListingIds = new Set()
    const routeStats = []
    const allRecords = []
    let officialSearchUrl = ''
    let primaryTotalMatched = 0
    let searchCount = 0

    // 1. Path A (Primary gap-aware marginal weight query)
    const pathA = plannedQueries[0]
    onProgress?.({ phase: 'trade-search', slotName, message: `正在检索 ${slotLabel(slotName)} 在售装备（${pathA.label}）…` })
    const resA = await this.executeSearchAndFetch({
      league: targetLeague,
      queryPayload: pathA.payload,
      maxFetch: pathA.maxFetch,
      seenListingIds,
      signal,
      onProgress,
      slotName,
      routeLabel: pathA.label,
      hasPriorSearch: false
    })
    searchCount++
    officialSearchUrl = resA.searchUrl
    primaryTotalMatched = resA.totalMatched
    routeStats.push({
      key: pathA.key,
      label: pathA.label,
      totalMatched: resA.totalMatched,
      fetched: resA.fetchedCount,
      uniqueAdded: resA.entries.length,
      passed: 0,
      searchUrl: resA.searchUrl
    })
    for (const entry of resA.entries) {
      allRecords.push({ entry, sourceKind: 'rare', routeKey: pathA.key, queryId: resA.queryId })
    }

    // 2. Path B (Upper-budget high-tier query when budget >= 3D and market has more items than Path A fetched)
    const pathB = plannedQueries[1]
    const shouldRunPathB = Boolean(
      pathB &&
      (resA.totalMatched > resA.fetchedCount || (slotWeightEntry.slotGap && resA.fetchedCount < 10))
    )
    if (shouldRunPathB) {
      onProgress?.({ phase: 'trade-search', slotName, message: `正在检索 ${slotLabel(slotName)} 高配冲顶装备（${pathB.label}）…` })
      try {
        const resB = await this.executeSearchAndFetch({
          league: targetLeague,
          queryPayload: pathB.payload,
          maxFetch: pathB.maxFetch,
          seenListingIds,
          signal,
          onProgress,
          slotName,
          routeLabel: pathB.label,
          hasPriorSearch: searchCount > 0
        })
        searchCount++
        routeStats.push({
          key: pathB.key,
          label: pathB.label,
          totalMatched: resB.totalMatched,
          fetched: resB.fetchedCount,
          uniqueAdded: resB.entries.length,
          passed: 0,
          searchUrl: resB.searchUrl
        })
        for (const entry of resB.entries) {
          allRecords.push({ entry, sourceKind: 'rare', routeKey: pathB.key, queryId: resB.queryId })
        }
      } catch (err) {
        if (err?.code === ADVISOR_ERROR_CODES.CANCELLED || err?.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED) {
          throw err
        }
      }
    }

    // 3. Unique & Same-Unique High-Roll / Vaal Upgrade Channel (skip for regular/abyss rare jewel slots)
    let uniqueScreenedCount = 0
    const uniqueTargets = []
    const uniqueBudgetPrefiltered = []
    const slotNeeds6L = !isJewelSlot && doesSlotNeedSixLink(slotName, slotInfo, slotWeightEntry, session.snapshot)
    const lookupUniqueRef = (uniqueName, baseName) => {
      if (typeof this.costEstimator?.lookupUniqueReferencePrice !== 'function') return null
      try {
        return this.costEstimator.lookupUniqueReferencePrice({
          uniqueName,
          baseName,
          links: slotNeeds6L ? 6 : 0,
          league: targetLeague
        })
      } catch {
        return null
      }
    }

    // 3a. PoB unique screening (online carries de-identified buildContext + locked version; local reuses loaded build)
    if (!isJewelSlot) {
    try {
      let screened
      if (runtime?.mode === 'online') {
        screened = await runtime.screenSlotUniques({
          xml: session.effectiveXml,
          configOverrides: session.smartConfig?.configOverrides,
          activateUtilityFlasks: session.smartConfig?.activateUtilityFlasks,
          mainSocketGroup: session.snapshot?.summary?.mainSocketGroup,
          mainActiveSkill: session.snapshot?.summary?.mainActiveSkill,
          ...(session.manualMainSkillPart ? { mainSkillPart: session.manualMainSkillPart } : {}),
          skillOverrides: session.skillOverrides || [],
          ...(Array.isArray(session.fullDpsGroupIndices) ? { fullDpsGroupIndices: session.fullDpsGroupIndices } : {}),
          minionConfig: buildLuaMinionConfig(session),
          mercenaryConfig: buildLuaMercenaryConfig(session),
          slotName,
          objective: session.preferences?.objective || 'balanced',
          limit: 3
        }, { expectedPobVersion, onProgress, signal })
      } else {
      try {
        screened = await runtime.call('screenSlotUniques', {
          slotName,
          objective: session.preferences?.objective || 'balanced',
          limit: 3
        }, { signal })
      } catch (firstErr) {
        if (/No build loaded/i.test(String(firstErr?.message || '')) && session.effectiveXml) {
          screened = await runtime.call('screenSlotUniques', {
            xml: session.effectiveXml,
            configOverrides: session.smartConfig?.configOverrides,
            activateUtilityFlasks: session.smartConfig?.activateUtilityFlasks,
            mainSocketGroup: session.snapshot?.summary?.mainSocketGroup,
            mainActiveSkill: session.snapshot?.summary?.mainActiveSkill,
            ...(session.manualMainSkillPart ? { mainSkillPart: session.manualMainSkillPart } : {}),
            skillOverrides: session.skillOverrides || [],
            ...(Array.isArray(session.fullDpsGroupIndices) ? { fullDpsGroupIndices: session.fullDpsGroupIndices } : {}),
            minionConfig: buildLuaMinionConfig(session),
            slotName,
            objective: session.preferences?.objective || 'balanced',
            limit: 3
          }, { signal })
        } else {
          throw firstErr
        }
      }
      }
      const screenedList = Array.isArray(screened?.candidates) ? screened.candidates : []
      uniqueScreenedCount = screenedList.length
      for (const u of screenedList) {
        if ((Number(u?.score) || 0) <= 0.2 || !u?.uniqueName) continue
        uniqueTargets.push({
          uniqueName: u.uniqueName,
          baseName: u.baseName || '',
          sourceKind: 'unique',
          routeKey: `unique:${u.uniqueName}`,
          label: `暗金替换：${pobLocalizer.itemName(u.uniqueName)}`,
          corrupted: false,
          sortByPriceDesc: false,
          refPrice: lookupUniqueRef(u.uniqueName, u.baseName || '')
        })
      }
    } catch (err) {
      if (err?.code === ADVISOR_ERROR_CODES.CANCELLED || err?.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH) throw err
    }

    // 3b. If currently wearing a Unique, also search same Unique for high-roll / Vaal implicit upgrades
    if (slotInfo?.isUnique && (slotInfo.name || slotWeightEntry.itemName)) {
      const curUniqueName = slotInfo.name || slotWeightEntry.itemName
      const curUniqueBase = slotInfo.baseName || slotWeightEntry.baseName || ''
      uniqueTargets.push({
        uniqueName: curUniqueName,
        baseName: curUniqueBase,
        sourceKind: 'unique_upgrade',
        routeKey: 'unique_upgrade',
        label: `同款高Roll/瓦尔：${pobLocalizer.itemName(curUniqueName)}`,
        corrupted: true,
        sortByPriceDesc: budgetDivine != null && budgetDivine >= 2,
        refPrice: lookupUniqueRef(curUniqueName, curUniqueBase)
      })
    }
    }

    for (const target of uniqueTargets.slice(0, 4)) {
      const refPrice = target.refPrice || null
      const refPriceFields = refPrice
        ? {
            referencePriceChaos: refPrice.chaosValue,
            referencePriceDivine: refPrice.divineValue,
            referencePriceSource: refPrice.source,
            referencePriceHighVariance: Boolean(refPrice.highVariance),
            referencePriceHint: refPrice.displayHint || ''
          }
        : {}

      // 0ms safe budget prefilter: skip official trade query only when non-high-variance, reliable reference price > 1.5x budget, and never skip same-unique upgrades
      const shouldSkipByBudget = Boolean(
        budgetDivine != null
        && refPrice != null
        && !refPrice.highVariance
        && refPrice.confidence !== 'single_reporter'
        && target.sourceKind !== 'unique_upgrade'
        && Number(refPrice.divineValue) > budgetDivine * 1.5
      )
      if (shouldSkipByBudget) {
        routeStats.push({
          key: target.routeKey,
          label: target.label,
          uniqueName: target.uniqueName,
          totalMatched: 0,
          fetched: 0,
          uniqueAdded: 0,
          passed: 0,
          searchUrl: '',
          skippedByBudgetPrefilter: true,
          ...refPriceFields
        })
        uniqueBudgetPrefiltered.push({
          uniqueName: target.uniqueName,
          label: target.label,
          referencePriceChaos: refPrice.chaosValue,
          referencePriceDivine: refPrice.divineValue,
          referencePriceSource: refPrice.source,
          budgetDivine
        })
        continue
      }

      const uniqueQuery = buildUniqueTradeQuery({
        uniqueName: target.uniqueName,
        baseName: target.baseName,
        budgetDivine,
        statusOption,
        language: this.server?.language || 'en',
        corrupted: target.corrupted,
        sortByPriceDesc: target.sortByPriceDesc
      })
      if (!uniqueQuery) continue
      onProgress?.({ phase: 'trade-search', slotName, message: `正在检索 ${slotLabel(slotName)} ${target.label}…` })
      try {
        const resU = await this.executeSearchAndFetch({
          league: targetLeague,
          queryPayload: uniqueQuery,
          maxFetch: UNIQUE_MAX_CANDIDATES,
          seenListingIds,
          signal,
          onProgress,
          slotName,
          routeLabel: target.label,
          hasPriorSearch: searchCount > 0
        })
        searchCount++
        routeStats.push({
          key: target.routeKey,
          label: target.label,
          totalMatched: resU.totalMatched,
          fetched: resU.fetchedCount,
          uniqueAdded: resU.entries.length,
          passed: 0,
          searchUrl: resU.searchUrl,
          ...refPriceFields,
          ...(resU.entries.length === 0 && refPrice?.displayHint
            ? { emptyHint: `当前未查到符合条件的在售挂单（${refPrice.displayHint}）` }
            : {})
        })
        for (const entry of resU.entries) {
          allRecords.push({ entry, sourceKind: target.sourceKind, routeKey: target.routeKey, queryId: resU.queryId })
        }
      } catch (err) {
        if (err?.code === ADVISOR_ERROR_CODES.CANCELLED) throw err
        if (err?.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED) break
      }
    }

    // 4. Batch Craft Simulation + PoB Evaluation on Path A + Path B + Uniques
    const batch1 = allRecords.length
      ? await this.evaluateListingBatch({
          runtime,
          session,
          slotName,
          slotInfo,
          slotWeightEntry,
          listingRecords: allRecords,
          dcRate,
          expectedPobVersion,
          signal,
          onProgress
        })
      : {
          recommended: [],
          intercepted: [],
          recommendedBySortMode: { max_upgrade: [], value_per_divine: [] },
          interceptedBySortMode: { max_upgrade: [], value_per_divine: [] },
          craftedWinsBySortMode: { max_upgrade: 0, value_per_divine: 0 },
          skippedCount: 0,
          skipReasons: [],
          variantsEvaluated: 0,
          craftedWins: 0,
          violationCounts: {},
          passedByRoute: {}
        }

    const recommendedBySortMode = {
      max_upgrade: [...(batch1.recommendedBySortMode?.max_upgrade || batch1.recommended || [])],
      value_per_divine: [...(batch1.recommendedBySortMode?.value_per_divine || batch1.recommended || [])]
    }
    const interceptedBySortMode = {
      max_upgrade: [...(batch1.interceptedBySortMode?.max_upgrade || batch1.intercepted || [])],
      value_per_divine: [...(batch1.interceptedBySortMode?.value_per_divine || batch1.intercepted || [])]
    }
    const craftedWinsBySortMode = {
      max_upgrade: Number(batch1.craftedWinsBySortMode?.max_upgrade ?? batch1.craftedWins ?? 0),
      value_per_divine: Number(batch1.craftedWinsBySortMode?.value_per_divine ?? batch1.craftedWins ?? 0)
    }
    const sortMode = normalizeSortMode(session.preferences?.sortMode)
    let skippedCount = batch1.skippedCount
    const skipReasons = new Set(batch1.skipReasons)
    let totalVariantsEvaluated = batch1.variantsEvaluated
    const violationCounts = { ...batch1.violationCounts }
    const passedByRoute = { ...batch1.passedByRoute }
    let fallbackTriggered = false

    // 5. Path C: Automatic relaxed fallback if 0 candidates passed
    if (recommendedBySortMode[sortMode].length === 0) {
      const fallbackQuery = buildRelaxedFallbackQuery({
        slotWeightEntry,
        preferences: session.preferences,
        retainedMods: activeRetained,
        statusOption,
        violationCounts,
        slotInfo,
        mechanics
      })
      const isDistinctQuery = JSON.stringify(fallbackQuery.payload) !== JSON.stringify(pathA.payload)
      if (isDistinctQuery) {
        fallbackTriggered = true
        onProgress?.({ phase: 'trade-search', slotName, message: `${slotLabel(slotName)} 首批 0 通过，正在自动放宽缺口门槛兜底检索…` })
        try {
          const resC = await this.executeSearchAndFetch({
            league: targetLeague,
            queryPayload: fallbackQuery.payload,
            maxFetch: fallbackQuery.maxFetch,
            seenListingIds,
            signal,
            onProgress,
            slotName,
            routeLabel: fallbackQuery.label,
            hasPriorSearch: searchCount > 0
          })
          searchCount++
          routeStats.push({
            key: fallbackQuery.key,
            label: fallbackQuery.label,
            totalMatched: resC.totalMatched,
            fetched: resC.fetchedCount,
            uniqueAdded: resC.entries.length,
            passed: 0,
            searchUrl: resC.searchUrl
          })
          if (resC.entries.length) {
            const fallbackRecords = resC.entries.map(entry => ({
              entry,
              sourceKind: 'rare',
              routeKey: fallbackQuery.key,
              queryId: resC.queryId
            }))
            const batch2 = await this.evaluateListingBatch({
              runtime,
              session,
              slotName,
              slotInfo,
              slotWeightEntry,
              listingRecords: fallbackRecords,
              dcRate,
              expectedPobVersion,
              signal,
              onProgress
            })
            for (const modeKey of TRADE_SORT_MODES) {
              recommendedBySortMode[modeKey].push(...(batch2.recommendedBySortMode?.[modeKey] || batch2.recommended || []))
              interceptedBySortMode[modeKey].push(...(batch2.interceptedBySortMode?.[modeKey] || batch2.intercepted || []))
              craftedWinsBySortMode[modeKey] += Number(batch2.craftedWinsBySortMode?.[modeKey] ?? batch2.craftedWins ?? 0)
            }
            skippedCount += batch2.skippedCount
            for (const r of batch2.skipReasons) skipReasons.add(r)
            totalVariantsEvaluated += batch2.variantsEvaluated
            for (const [k, v] of Object.entries(batch2.violationCounts)) {
              violationCounts[k] = (violationCounts[k] || 0) + v
            }
            for (const [k, v] of Object.entries(batch2.passedByRoute)) {
              passedByRoute[k] = (passedByRoute[k] || 0) + v
            }
          }
        } catch (err) {
          if (err?.code === ADVISOR_ERROR_CODES.CANCELLED || err?.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH) throw err
          // Fallback rate-limit should not discard Path A+B intercepted results
        }
      }
    }

    for (const r of routeStats) {
      r.passed = passedByRoute[r.key] || 0
    }

    recommendedBySortMode.max_upgrade.sort(sortByMaxUpgrade)
    recommendedBySortMode.value_per_divine.sort(sortByValuePerDivine)
    for (const modeKey of TRADE_SORT_MODES) {
      interceptedBySortMode[modeKey].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
    }
    const recommended = recommendedBySortMode[sortMode]
    const intercepted = interceptedBySortMode[sortMode]
    const craftedWins = craftedWinsBySortMode[sortMode]

    const violationSummary = Object.entries(violationCounts)
      .map(([code, count]) => ({
        code,
        label: VIOLATION_LABELS[code] || code,
        count
      }))
      .sort((a, b) => b.count - a.count)

    return {
      slotName,
      slotLabel: slotLabel(slotName),
      league: targetLeague,
      objective: session.preferences?.objective || 'balanced',
      sortMode,
      budgetDivine,
      retainedMods: retainedSummary,
      slotGap: slotWeightEntry.slotGap || null,
      hasUniqueMechanic: Boolean(slotWeightEntry.hasUniqueMechanic || slotInfo?.hasUniqueMechanic),
      uniqueMechanicReason: slotWeightEntry.uniqueMechanicReason || '',
      totalMatched: primaryTotalMatched,
      dcRate,
      officialSearchUrl,
      recommended,
      intercepted,
      recommendedBySortMode,
      interceptedBySortMode,
      craftedWinsBySortMode,
      skippedCount,
      skipReasons: [...skipReasons],
      diagnostics: {
        routes: routeStats,
        totalUniqueListings: seenListingIds.size,
        totalVariantsEvaluated,
        craftedWins,
        passedCount: recommended.length,
        interceptedCount: intercepted.length,
        skippedCount,
        violationCounts,
        violationSummary,
        fallbackTriggered,
        uniqueScreenedCount,
        uniqueBudgetPrefiltered
      },
      scannedAt: new Date().toISOString()
    }
  }

  async scanTopSlots({ runtime, session, league, count = 3, expectedPobVersion = null, signal, onProgress }) {
    // Allow non-mechanic Uniques (and mechanic Uniques with slight de-prioritization + warning)
    // to participate in Top-N scanning instead of hard-blocking all Unique slots.
    const rankedSlots = [...(session.localOptimizations?.slotWeights || [])].sort((a, b) => {
      const pa = (Number(a.potentialScore) || 0) * (a.hasUniqueMechanic ? 0.75 : 1)
      const pb = (Number(b.potentialScore) || 0) * (b.hasUniqueMechanic ? 0.75 : 1)
      return pb - pa
    })
    const candidates = rankedSlots.slice(0, count)

    const results = {}
    for (let i = 0; i < candidates.length; i++) {
      if (i > 0) {
        const cooldown = this._resolveSafeDelayMs('search', SLOT_COOLDOWN_MS, { minDelayMs: SLOT_COOLDOWN_MS })
        onProgress?.({ phase: 'trade-cooldown', message: `防限流冷却中，即将扫描下一个槽位（${i + 1}/${candidates.length}）…` })
        await this.waitImpl(cooldown, signal)
      }
      const slot = candidates[i]
      results[slot.slotName] = await this.scanSlot({
        runtime,
        session,
        slotName: slot.slotName,
        league,
        expectedPobVersion,
        signal,
        onProgress
      })
    }
    return results
  }

  /**
   * Resolve an official trade URL for a Watcher's Eye combo:
   * - If tradeClient is available & league is set, attempts a single search() to get the exact short link.
   * - Falls back cleanly to a zero-request direct `?q=` official trade URL.
   */
  async resolveWatchersEyeSearchUrl({ statIds = [], league = '', preferences = {}, signal } = {}) {
    const targetLeague = this.resolveLeague(league)
    const queryPayload = buildWatchersEyeTradeQuery({
      statIds,
      budgetDivine: preferences?.budgetDivine,
      statusOption: preferences?.tradeOnlineStatus || 'instant',
      language: this.server?.language || 'en'
    })
    const origin = this.tradeClient?.origin || this.server?.origin || 'https://poe.game.qq.com'
    const fallbackUrl = buildWatchersEyeDirectSearchUrl({ origin, league: targetLeague || 'Standard', queryPayload })

    if (this.tradeRequester && typeof this.tradeClient?.search === 'function' && targetLeague) {
      try {
        const res = await this.tradeRequester.search(targetLeague, queryPayload, { signal, maxRetries: 1 })
        if (res?.id) {
          return {
            url: `${origin}/trade/search/${encodeURIComponent(targetLeague)}/${encodeURIComponent(res.id)}`,
            queryId: String(res.id),
            queryPayload,
            isShortLink: true
          }
        }
      } catch {
        // Fallback to direct ?q= URL if unauthenticated or rate-limited
      }
    }
    return {
      url: fallbackUrl,
      queryId: '',
      queryPayload,
      isShortLink: false
    }
  }

  /**
   * Resolve an official trade URL for a Reference PoB item ("搜市集同款" / "搜市集平替"):
   * - Attempts a single search() when authenticated & league is available to obtain a short link.
   * - Falls back cleanly to a zero-request direct `?q=` official trade URL.
   */
  async resolveReferenceTradeSearchUrl({ queryPayload = null, directUrl = '', league = '', signal } = {}) {
    const targetLeague = this.resolveLeague(league)
    const origin = this.tradeClient?.origin || this.server?.origin || 'https://poe.game.qq.com'
    const fallbackUrl = (queryPayload && targetLeague
      ? buildReferenceDirectSearchUrl({ origin, league: targetLeague, queryPayload })
      : '') ||
      String(directUrl || '').trim() ||
      (queryPayload ? buildReferenceDirectSearchUrl({ origin, league: 'Standard', queryPayload }) : '')

    if (queryPayload && this.tradeRequester && typeof this.tradeClient?.search === 'function' && targetLeague) {
      try {
        const res = await this.tradeRequester.search(targetLeague, queryPayload, { signal, maxRetries: 1 })
        if (res?.id) {
          return {
            url: `${origin}/trade/search/${encodeURIComponent(targetLeague)}/${encodeURIComponent(res.id)}`,
            queryId: String(res.id),
            queryPayload,
            isShortLink: true
          }
        }
      } catch {
        // Fallback cleanly to direct ?q= URL if unauthenticated or rate-limited
      }
    }

    return {
      url: fallbackUrl,
      queryId: '',
      queryPayload,
      isShortLink: false
    }
  }

  /**
   * On-demand live market evaluation for a specific Watcher's Eye single/double mod combo.
   * Fetches up to `maxCandidates` priced listings within budget, evaluates full items
   * (real Rolls + any extra 2nd/3rd aura mod!) in PoB, and attaches real Divine cost & `+X.X% / D`.
   */
  async scanWatchersEyeListings({
    runtime,
    session,
    comboId = '',
    statIds = [],
    label = '',
    league = '',
    maxCandidates = 12,
    expectedPobVersion = null,
    signal,
    onProgress
  }) {
    if (!this.tradeClient) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '市集客户端未初始化')
    }
    const targetLeague = this.resolveLeague(league)
    if (!targetLeague) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED, `请先在设置中登录${this.server.label}账号并选择当前赛季`)
    }
    const cleanStatIds = [...new Set((Array.isArray(statIds) ? statIds : []).map(s => String(s || '').trim()).filter(Boolean))]
    if (!cleanStatIds.length) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '该守望之眼词缀组合缺少可查询的市集词缀 ID')
    }

    const weReport = session.localOptimizations?.watchersEye || null
    const targetSlotName = weReport?.targetSlotName || ''
    const targetMode = weReport?.targetMode || 'virtual_socket'
    const targetNodeId = weReport?.targetNodeId ?? null
    if (!targetSlotName) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '未定位到可用的守望之眼试算插槽，请先重新分析构筑')
    }

    const budgetDivine = normalizeBudget(session.preferences?.budgetDivine)
    const statusOption = session.preferences?.tradeOnlineStatus || 'instant'
    const dcRate = this.resolveDcRate(targetLeague)
    const queryPayload = buildWatchersEyeTradeQuery({
      statIds: cleanStatIds,
      budgetDivine,
      statusOption,
      language: this.server?.language || 'en'
    })

    onProgress?.({
      phase: 'trade-search',
      slotName: targetSlotName,
      message: `正在按需检索守望之眼在售挂单${label ? `（${label}）` : ''}…`
    })

    const seenListingIds = new Set()
    const fetched = await this.executeSearchAndFetch({
      league: targetLeague,
      queryPayload,
      maxFetch: Math.min(Math.max(1, Number(maxCandidates) || 12), 20),
      seenListingIds,
      signal,
      onProgress,
      slotName: targetSlotName,
      routeLabel: '守望之眼在售试算',
      hasPriorSearch: false
    })

    const candidates = []
    const entryById = new Map()
    let skippedCount = 0
    const skipReasons = new Set()

    for (const entry of fetched.entries) {
      const listingId = String(entry?.id || '')
      if (!listingId || !entry?.item) {
        skippedCount++
        continue
      }
      const translated = translateOfficialItemToPobText(entry.item, {
        language: this.server?.language || 'en',
        slotName: targetSlotName
      })
      if (!translated.ok || !translated.text) {
        skippedCount++
        if (translated.warnings?.[0]) skipReasons.add(translated.warnings[0])
        continue
      }
      candidates.push({ id: listingId, rawText: translated.text })
      entryById.set(listingId, { entry, translated })
    }

    let recommended = []
    let intercepted = []

    if (candidates.length > 0) {
      onProgress?.({
        phase: 'trade-eval',
        slotName: targetSlotName,
        message: `正在将 ${candidates.length} 颗在售守望之眼（真实 Roll + 附带词缀）注入 PoB 实算…`
      })
      const evalParams = {
        xml: session.effectiveXml,
        configOverrides: session.smartConfig?.configOverrides,
        activateUtilityFlasks: session.smartConfig?.activateUtilityFlasks,
        mainSocketGroup: session.snapshot?.summary?.mainSocketGroup,
        mainActiveSkill: session.snapshot?.summary?.mainActiveSkill,
        ...(session.manualMainSkillPart ? { mainSkillPart: session.manualMainSkillPart } : {}),
        skillOverrides: session.skillOverrides || [],
        ...(Array.isArray(session.fullDpsGroupIndices) ? { fullDpsGroupIndices: session.fullDpsGroupIndices } : {}),
        minionConfig: buildLuaMinionConfig(session),
        mercenaryConfig: buildLuaMercenaryConfig(session),
        slotName: targetSlotName,
        ...(targetMode === 'virtual_socket' && targetNodeId != null ? { addNodeId: targetNodeId } : {}),
        candidates
      }
      const evalResponse = runtime?.mode === 'online'
        ? await runtime.evaluateCandidateItems(evalParams, {
            expectedPobVersion,
            taskKind: 'watchersEye',
            onProgress,
            signal
          })
        : await runtime.call('evaluateCandidateItems', evalParams, { signal })

      const canEquipPatch = targetMode !== 'virtual_socket'

      for (const outcome of evalResponse?.results || []) {
        const ctx = entryById.get(outcome.id)
        if (!ctx) continue
        if (!outcome.ok) {
          skippedCount++
          if (outcome.error) skipReasons.add(`PoB 试算失败：${outcome.error}`)
          continue
        }
        const { entry, translated } = ctx
        const annotatedDelta = annotateAsymptoticEhpDelta(outcome.delta, outcome.before, outcome.after)
        const check = evaluateConstraints({
          before: outcome.before,
          after: outcome.after,
          delta: annotatedDelta,
          isTradeUpgrade: true,
          allowUniqueReplacement: true,
          options: {
            resistanceProfile: session.diagnostics?.resistanceProfile,
            snapshot: session.snapshot,
            slotName: targetSlotName,
            replacementRawText: translated.text
          },
          preferences: session.preferences
        })

        const price = entry?.listing?.price || {}
        const priceDivine = normalizeListingPriceToDivine(price, dcRate)
        const listingPriceText = formatPriceLabel(price)
        const totalCost = this.costEstimator.estimateListingTotalCost({
          priceDivine,
          listingPriceText,
          craftingSteps: [],
          league: targetLeague
        })
        const hideoutToken = String(entry?.listing?.hideout_token || '')
        const warnings = [...(check.warnings || [])]
        if (targetMode === 'virtual_socket') {
          warnings.push('当前角色无空置普通珠宝孔，需先点出 1 个普通珠宝插槽后方可镶嵌')
        }
        if (!translated.complete) {
          warnings.push(`含未完全识别词缀（${translated.warnings.join('；')}），结果仅供参考`)
        }

        const card = attachReadOnlySwapHealthImpact(attachValueMetrics({
          id: `trade:we:${comboId || 'custom'}:${outcome.id}`,
          comboId: String(comboId || ''),
          listingId: outcome.id,
          queryId: String(fetched.queryId || ''),
          hideoutToken,
          category: 'trade',
          subType: 'watchersEye',
          sourceKind: 'unique',
          slotName: targetSlotName,
          slotLabel: slotLabel(targetSlotName),
          targetMode,
          title: pobLocalizer.itemName(entry.item.name || "Watcher's Eye") || '守望之眼',
          subtitle: `${totalCost.costDisplayText || listingPriceText}${entry?.listing?.account?.name ? ` · 卖家 ${entry.listing.account.name}` : ''}`,
          priceText: listingPriceText,
          costDisplayText: totalCost.costDisplayText || listingPriceText,
          dcRate: totalCost.dcRate || dcRate,
          whisper: String(entry?.listing?.whisper || ''),
          instantBuyout: Boolean(hideoutToken) || ['psapi', 'securable'].includes(String(entry?.listing?.method || '')),
          indexed: String(entry?.listing?.indexed || ''),
          ilvl: Number(entry?.item?.ilvl) || null,
          mods: buildDisplayMods(entry, translated),
          completeTranslation: translated.complete,
          delta: annotatedDelta,
          score: check.score,
          effectiveScore: check.effectiveScore ?? check.score,
          mechanicPenalty: check.mechanicPenalty || 0,
          passed: check.passed,
          violations: check.violations,
          warnings,
          patch: canEquipPatch
            ? {
                type: 'equipJewel',
                slotName: targetSlotName,
                ...(targetNodeId != null ? { nodeId: targetNodeId } : {}),
                rawText: translated.text
              }
            : null
        }, priceDivine, {
          craftCostDivine: 0,
          totalCostDivine: totalCost.totalCostDivine
        }), session.snapshot, outcome.before, outcome.after, annotatedDelta, {
          scenario: session.preferences?.scenario || 'pinnacle',
          mercenaryConfig: session.mercenaryConfig || null
        })

        if (card.passed) {
          recommended.push(card)
        } else {
          intercepted.push(card)
        }
      }
    }

    const sortMode = normalizeSortMode(session.preferences?.sortMode)
    recommended = sortTradeCandidates(recommended, sortMode)
    intercepted.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))

    return {
      comboId: String(comboId || ''),
      label: String(label || ''),
      statIds: cleanStatIds,
      targetSlotName,
      targetSlotLabel: slotLabel(targetSlotName),
      targetMode,
      league: targetLeague,
      budgetDivine,
      dcRate,
      totalMatched: fetched.totalMatched,
      fetchedCount: fetched.fetchedCount,
      officialSearchUrl: fetched.searchUrl,
      recommended,
      intercepted,
      skippedCount,
      skipReasons: [...skipReasons],
      scannedAt: new Date().toISOString()
    }
  }

  mapHideoutError(error) {
    if (error instanceof PobAdvisorError) return error
    if (error?.name === 'AbortError' || error?.code === ADVISOR_ERROR_CODES.CANCELLED) {
      return new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '前往藏身处操作已取消')
    }
    if (error?.code === 'RATE_LIMITED') {
      return new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED, error.message, error.details)
    }
    if (error?.code === 'UPSTREAM_UNAVAILABLE' || error?.code === ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE) {
      return new PobAdvisorError(
        ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE,
        error.message || `${this.server?.label || ''}交易接口暂时不可用，请稍后重试`,
        error.details
      )
    }
    if (error?.code === 'SESSION_EXPIRED' || error?.code === 'ACCESS_DENIED') {
      return new PobAdvisorError(
        ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED,
        error.message || `请先在设置中登录${this.server?.label || ''}官方账号后再前往藏身处`,
        error.details
      )
    }
    const hideoutRejected = classifyHideoutTravelError(error)
    if (hideoutRejected) {
      return new PobAdvisorError(hideoutRejected.code, hideoutRejected.message, hideoutRejected.details)
    }
    return mapTradeRequestError(error, {
      server: this.server,
      cancelMessage: '前往藏身处操作已取消',
      fallbackMessage: '前往卖家藏身处失败，请确认游戏在线并已登录官方市集',
      operationLabel: '前往藏身处'
    })
  }

  async fetchLatestHideoutToken(queryId, listingId, { signal } = {}) {
    const qId = String(queryId || '').trim()
    const lId = String(listingId || '').trim()
    if (!qId || !lId || !this.tradeRequester || typeof this.tradeClient?.fetch !== 'function') return ''
    try {
      const fetched = await this.tradeRequester.fetch(qId, [lId], { signal, maxRetries: 1 })
      const entry = Array.isArray(fetched?.result) ? fetched.result[0] : null
      return String(entry?.listing?.hideout_token || '').trim()
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.code === ADVISOR_ERROR_CODES.CANCELLED ||
        error?.code === 'RATE_LIMITED' ||
        error?.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED ||
        error?.code === 'UPSTREAM_UNAVAILABLE' ||
        error?.code === ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE ||
        error?.code === 'SESSION_EXPIRED' ||
        error?.code === ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED ||
        error?.code === 'ACCESS_DENIED'
      ) {
        throw this.mapHideoutError(error)
      }
      return ''
    }
  }

  async travelToHideout({ hideoutToken = '', queryId = '', listingId = '', signal } = {}) {
    if (!this.tradeClient || typeof this.tradeClient.travelToHideout !== 'function') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '市集客户端未初始化')
    }

    let token = String(hideoutToken || '').trim()
    let refreshedToken = false

    if (!token) {
      token = await this.fetchLatestHideoutToken(queryId, listingId, { signal })
      if (token) {
        refreshedToken = true
      } else {
        throw new PobAdvisorError(
          ADVISOR_ERROR_CODES.LISTING_UNAVAILABLE,
          '该挂单已售出或暂不支持直接前往藏身处，请重新试算市集'
        )
      }
    }

    try {
      await this.tradeClient.travelToHideout(token, { signal })
      return { travelled: true, refreshedToken }
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.code === ADVISOR_ERROR_CODES.CANCELLED ||
        error?.code === 'RATE_LIMITED' ||
        error?.code === 'UPSTREAM_UNAVAILABLE' ||
        error?.code === ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE ||
        error?.code === 'SESSION_EXPIRED' ||
        error?.code === 'ACCESS_DENIED' ||
        classifyHideoutTravelError(error)
      ) {
        throw this.mapHideoutError(error)
      }

      const isTokenRecoverable = isRecoverableHideoutTokenError(error)

      if (!refreshedToken && isTokenRecoverable && queryId && listingId) {
        const freshToken = await this.fetchLatestHideoutToken(queryId, listingId, { signal })
        if (!freshToken) {
          throw new PobAdvisorError(
            ADVISOR_ERROR_CODES.LISTING_UNAVAILABLE,
            '该挂单已售出或暂不支持直接前往藏身处，请重新试算市集'
          )
        }
        try {
          await this.tradeClient.travelToHideout(freshToken, { signal })
          return { travelled: true, refreshedToken: true }
        } catch (retryError) {
          throw this.mapHideoutError(retryError)
        }
      }

      throw this.mapHideoutError(error)
    }
  }
}
