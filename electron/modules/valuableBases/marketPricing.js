import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { PRICE_CHECK_CLASSIC_INFLUENCES } from '../../../shared/priceCheckMetadata.js'
import { normalizeClassicInfluences } from '../../../shared/stashValuation.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import {
  isCatalogEntryAvailableForProvider,
  isCatalogStatQueryable,
  resolveStatLocalDomain
} from '../priceCheck/catalogCore.js'
import { getValuableBaseMapper } from './baseMapper.js'
import { resolveIconUrl } from '../stashValuation/priceProvider.js'

const INFLUENCE_STAT_ID = Object.freeze(Object.fromEntries(
  PRICE_CHECK_CLASSIC_INFLUENCES.map(({ key, statId }) => [key, statId])
))

/**
 * 解析当前区服官方市集的默认在线状态过滤：
 * - 国服（poe.game.qq.com）仅支持 `securable`（立即购买），旧版 `online` 会返回 0 挂单；
 * - 国际服使用 `available`（即刻购买 + 在线面对面交易），避免遗漏异步直购挂单。
 */
export function resolveTradeStatusOption(serverId = 'cn') {
  return serverId === 'cn' ? 'securable' : 'available'
}

const ARMOUR_LOCAL_CLASSES = new Set([
  'BodyArmour', 'Body Armour', 'Body Armours', 'Helmet', 'Helmets', 'Gloves', 'Boots', 'Shield', 'Shields',
  '胸甲', '头盔', '头部', '手套', '鞋子', '长靴', '盾', '盾牌'
])

const WEAPON_LOCAL_CLASSES = new Set([
  'Claw', 'Claws', 'Dagger', 'Daggers', 'RuneDagger', 'Rune Dagger', 'Rune Daggers',
  'Wand', 'Wands', 'OneHandSword', 'One Hand Sword', 'One Hand Swords', 'One Handed Sword', 'One Handed Swords',
  'ThrustingOneHandSword', 'Thrusting One Hand Sword', 'Thrusting One Hand Swords',
  'OneHandAxe', 'One Hand Axe', 'One Hand Axes', 'One Handed Axe', 'One Handed Axes',
  'OneHandMace', 'One Hand Mace', 'One Hand Maces', 'One Handed Mace', 'One Handed Maces',
  'Sceptre', 'Sceptres', 'Bow', 'Bows', 'Staff', 'Staves', 'Warstaff', 'Warstaves',
  'TwoHandSword', 'Two Hand Sword', 'Two Hand Swords', 'Two Handed Sword', 'Two Handed Swords',
  'TwoHandAxe', 'Two Hand Axe', 'Two Hand Axes', 'Two Handed Axe', 'Two Handed Axes',
  'TwoHandMace', 'Two Hand Mace', 'Two Hand Maces', 'Two Handed Mace', 'Two Handed Maces',
  'FishingRod', 'Fishing Rod', 'Fishing Rods',
  '爪', '匕首', '符文匕首', '法杖', '单手剑', '细剑', '单手斧', '单手锤', '权杖',
  '弓', '长杖', '战杖', '双手剑', '双手斧', '双手锤', '钓鱼竿', '鱼竿'
])

const ARMOUR_LOCAL_GROUPS = new Set([
  'BaseLocalDefences',
  'DefencesPercent',
  'DefencesPercentAndStunRecovery',
  'BaseLocalDefencesAndLife'
])

const WEAPON_LOCAL_GROUPS = new Set([
  'LocalPhysicalDamagePercent',
  'LocalIncreasedPhysicalDamagePercentAndAccuracyRating',
  'LightningDamage',
  'ColdDamage',
  'FireDamage',
  'PhysicalDamage',
  'ChaosDamage',
  'IncreasedAttackSpeed',
  'Accuracy',
  'LifeLeech',
  'ManaLeech',
  'PoisonChance'
])

function resolveItemClassLocalDomain(itemClass = '') {
  const value = String(itemClass || '').trim()
  if (!value) return 'none'
  if (ARMOUR_LOCAL_CLASSES.has(value)) return 'armour'
  if (WEAPON_LOCAL_CLASSES.has(value)) return 'weapon'
  return 'none'
}

const NEGATIVE_LINE_PATTERN = /(?:reduced duration|less duration|reduced effect|生效时间缩短|持续时间总降|效果降低)/i

const catalogIndexCache = new WeakMap()
const catalogEquivalenceCache = new WeakMap()

function getCatalogExplicitEquivalenceMap(catalog) {
  if (!catalog || typeof catalog !== 'object') return new Map()
  if (catalogEquivalenceCache.has(catalog)) return catalogEquivalenceCache.get(catalog)
  const map = new Map()
  for (const group of catalog.statEquivalenceGroups || []) {
    if (group?.type !== 'explicit' || !Array.isArray(group.ids)) continue
    const queryable = group.ids.filter((id) => isCatalogStatQueryable(catalog, id))
    if (queryable.length <= 1) continue
    for (const id of queryable) {
      map.set(id, queryable)
    }
  }
  catalogEquivalenceCache.set(catalog, map)
  return map
}

function normalizeStatPattern(text = '') {
  return String(text || '')
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/数值/g, '#')
    .replace(/[+\-]?#+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function getCatalogStatIndex(catalog) {
  if (!catalog || typeof catalog !== 'object') return new Map()
  if (catalogIndexCache.has(catalog)) return catalogIndexCache.get(catalog)
  const index = new Map()
  for (const stat of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, stat)) continue
    const rawExplicit = stat?.ids?.explicit
    const explicitId = Array.isArray(rawExplicit) ? rawExplicit[0] : rawExplicit
    if (!explicitId || !isCatalogStatQueryable(catalog, explicitId)) continue
    const primaryMatcherKey = normalizeStatPattern(stat.matchers?.[0] || '')
    const negatedKeys = new Set(
      (stat.negatedMatchers || []).map(normalizeStatPattern).filter(Boolean)
    )
    const entry = {
      id: explicitId,
      label: String(stat.label || ''),
      local: Boolean(stat.local),
      statDomain: stat.local ? resolveStatLocalDomain(explicitId) : 'global',
      primaryMatcherKey
    }
    const candidates = [stat.label, ...(stat.matchers || []), ...(stat.refs || [])]
    for (const candidate of candidates) {
      const key = normalizeStatPattern(candidate)
      if (!key) continue
      const isNegated = negatedKeys.has(key)
      const candidateItem = {
        ...entry,
        officialPrimary: Boolean(primaryMatcherKey) && key === primaryMatcherKey,
        negated: isNegated
      }
      const bucket = index.get(key)
      if (bucket) {
        const existing = bucket.find((item) => item.id === entry.id)
        if (!existing) bucket.push(candidateItem)
        else {
          if (candidateItem.officialPrimary) existing.officialPrimary = true
          if (isNegated) existing.negated = true
        }
      } else {
        index.set(key, [candidateItem])
      }
    }
  }
  catalogIndexCache.set(catalog, index)
  return index
}

function pickBestStatCandidate(candidates = [], { preferLocal = false, itemDomain = 'none' } = {}) {
  if (!candidates.length) return null
  const primaryMatches = candidates.filter((c) => c.officialPrimary)
  const pool = primaryMatches.length === 1 && candidates.length > 1 && candidates.every((c) => !c.local || c.officialPrimary)
    ? primaryMatches
    : candidates
  const domainMatches = (candidate) => {
    if (!candidate.local) return true
    if (itemDomain === 'none') return false
    if (candidate.statDomain === 'any') return true
    return candidate.statDomain === itemDomain
  }
  if (preferLocal && itemDomain !== 'none') {
    const localMatch = pool.find((c) => c.local && domainMatches(c))
    if (localMatch) return localMatch
  } else {
    const globalMatch = pool.find((c) => !c.local)
    if (globalMatch) return globalMatch
  }
  const compatible = pool.find(domainMatches)
  return compatible || pool[0]
}

function extractLineMinValue(lineText = '') {
  const rangeMatch = String(lineText).match(/\(?([+\-]?\d+(?:\.\d+)?)\s*[—–-]\s*([+\-]?\d+(?:\.\d+)?)\)?/)
  if (rangeMatch) return Number(rangeMatch[1])
  const singleMatch = String(lineText).match(/([+\-]?\d+(?:\.\d+)?)/)
  return singleMatch ? Number(singleMatch[1]) : null
}

function resolveFilterMinValue(pattern = '', minValues = []) {
  const normalized = normalizeStatPattern(pattern)
  const placeholderCount = (normalized.match(/#/g) || []).length
  const finite = Array.isArray(minValues) ? minValues.filter((v) => Number.isFinite(v)) : []
  // 官方 Trade API 对双占位范围点伤词缀（如「附加 # - # 基础闪电伤害」）按均值过滤
  if (placeholderCount === 2 && finite.length >= 2 && finite[0] > 0 && finite[1] >= finite[0]) {
    return Math.floor((finite[0] + finite[1]) / 2)
  }
  return finite[0] ?? null
}

/**
 * 将解析后的改造目标词缀转换为官方 Trade stat filter 列表。
 */
export function resolveTargetTradeStatFilters(resolvedTarget, { catalog, itemClass = '' } = {}) {
  const index = getCatalogStatIndex(catalog)
  const equivalenceMap = getCatalogExplicitEquivalenceMap(catalog)
  const itemDomain = resolveItemClassLocalDomain(itemClass)
  const preferLocal = (itemDomain === 'armour' && ARMOUR_LOCAL_GROUPS.has(resolvedTarget.groupId))
    || (itemDomain === 'weapon' && WEAPON_LOCAL_GROUPS.has(resolvedTarget.groupId))

  const tryExact = (pattern) => {
    const hits = index.get(normalizeStatPattern(pattern))
    return hits?.length ? pickBestStatCandidate(hits, { preferLocal, itemDomain }) : null
  }

  const buildStatFilter = (hit, minVal) => {
    const equivalentIds = equivalenceMap.get(hit.id)
    const value = Number.isFinite(minVal) && minVal > 0
      ? (hit.negated ? { max: -minVal } : { min: minVal })
      : undefined
    return {
      id: hit.id,
      ...(value ? { value } : {}),
      ...(equivalentIds?.length > 1 ? { equivalentIds } : {})
    }
  }

  // 1. 优先尝试整体匹配（单行词缀或官方本身为多行复合 stat）
  const matchedPattern = [resolvedTarget.effectKey, resolvedTarget.cnEffectKey, resolvedTarget.enEffectKey]
    .find((pattern) => Boolean(pattern && tryExact(pattern)))
  const wholeMatch = matchedPattern ? tryExact(matchedPattern) : null
  if (wholeMatch) {
    const minVal = resolveFilterMinValue(matchedPattern, resolvedTarget.minValues)
    return [buildStatFilter(wholeMatch, minVal)]
  }

  // 2. 多行词缀拆行解析（跳过纯负面效果行，如药剂「生效时间缩短 #%」）
  const cnLines = String(resolvedTarget.cnEffectKey || resolvedTarget.effectKey || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const enLines = String(resolvedTarget.enEffectKey || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const textLines = String(resolvedTarget.thresholdTierText || resolvedTarget.bestTierText || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const lineCount = Math.max(cnLines.length, enLines.length)
  const filters = []

  for (let i = 0; i < lineCount; i += 1) {
    const cnLine = cnLines[i] || ''
    const enLine = enLines[i] || ''
    if (lineCount > 1 && (NEGATIVE_LINE_PATTERN.test(cnLine) || NEGATIVE_LINE_PATTERN.test(enLine))) {
      continue
    }
    const hit = (cnLine ? tryExact(cnLine) : null) || (enLine ? tryExact(enLine) : null)
    if (!hit) continue
    const minVal = extractLineMinValue(textLines[i] || '') ?? resolvedTarget.minValues?.[i] ?? null
    filters.push(buildStatFilter(hit, minVal))
  }

  return filters
}

/**
 * 构造洁净裸底材 / 势力底材的官方 Trade 查询 payload（高价底材榜、资产估价、众包派单三处共用同一口径）：
 * - 严格按区服选择 status.option（国服 securable，国际服 available）；
 * - 仅填 query.type（绝不设 query.name），rarity 锁 nonunique；
 * - 严格排除 corrupted / fractured_item / synthesised_item / mirrored / split，附 collapse + chaos_divine；
 * - 经典势力正向过滤所含势力，并通过 not 组排除其余经典势力，杜绝高价双势力底材污染报价。
 */
export function buildCleanBaseTradeQuery({
  typeZh = '',
  typeEn = '',
  minIlvl = 0,
  maxIlvl = null,
  influences = [],
  serverId = 'cn'
} = {}) {
  const typeName = serverId === 'cn'
    ? String(typeZh || typeEn || '').trim()
    : String(typeEn || typeZh || '').trim()
  if (!typeName) return null

  const normalizedInfluences = normalizeClassicInfluences(influences)
  const includedSet = new Set(normalizedInfluences)
  const andFilters = normalizedInfluences
    .map((inf) => INFLUENCE_STAT_ID[inf])
    .filter(Boolean)
    .map((id) => ({ id }))
  const notFilters = PRICE_CHECK_CLASSIC_INFLUENCES
    .filter(({ key }) => !includedSet.has(key))
    .map(({ statId }) => ({ id: statId }))

  const stats = [{ type: 'and', filters: andFilters }]
  if (notFilters.length > 0) {
    stats.push({ type: 'not', filters: notFilters })
  }

  const miscFilters = {
    corrupted: { option: 'false' },
    fractured_item: { option: 'false' },
    synthesised_item: { option: 'false' },
    mirrored: { option: 'false' },
    split: { option: 'false' }
  }
  const minVal = Number(minIlvl)
  const maxVal = Number(maxIlvl)
  if ((Number.isFinite(minVal) && minVal > 0) || (Number.isFinite(maxVal) && maxVal > 0)) {
    miscFilters.ilvl = {
      ...(Number.isFinite(minVal) && minVal > 0 ? { min: Math.trunc(minVal) } : {}),
      ...(Number.isFinite(maxVal) && maxVal > 0 ? { max: Math.trunc(maxVal) } : {})
    }
  }

  return {
    query: {
      status: { option: resolveTradeStatusOption(serverId) },
      type: typeName,
      stats,
      filters: {
        type_filters: {
          filters: {
            rarity: { option: 'nonunique' }
          }
        },
        misc_filters: {
          filters: miscFilters
        },
        trade_filters: {
          filters: {
            collapse: { option: 'true' },
            price: { option: 'chaos_divine' }
          }
        }
      }
    },
    sort: { price: 'asc' }
  }
}

/**
 * 构造 Tab 1 裸底材 / 势力底材 / 星团底材的官方 Trade 查询 payload。
 */
export function buildBaseTradeQuery({ entry, serverId = 'cn' } = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少底材查询对象')
  }

  if (entry.kind !== 'clusterJewel') {
    const cleanPayload = buildCleanBaseTradeQuery({
      typeZh: entry.baseTypeCn || '',
      typeEn: entry.baseTypeEn || '',
      minIlvl: entry.itemLevel,
      influences: entry.influences,
      serverId
    })
    if (!cleanPayload) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效底材名称')
    }
    return cleanPayload
  }

  const typeName = serverId === 'cn'
    ? String(entry.baseTypeCn || entry.baseTypeEn || '').trim()
    : String(entry.baseTypeEn || entry.baseTypeCn || '').trim()
  if (!typeName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效底材名称')
  }

  const typeFilters = {
    rarity: { option: 'nonunique' }
  }

  const miscFilters = {
    corrupted: { option: 'false' }
  }
  if (Number(entry.itemLevel) > 0) {
    miscFilters.ilvl = { min: Math.trunc(Number(entry.itemLevel)) }
  }

  const statFilters = []
  let enchantOption = entry.enchantOptionId != null ? String(entry.enchantOptionId).trim() : ''
  if (!enchantOption && entry.enchantTextEn) {
    const mapper = getValuableBaseMapper()
    enchantOption = mapper.enchantOptionByEnText?.get(String(entry.enchantTextEn).trim().toLowerCase()) || ''
  }
  if (enchantOption) {
    statFilters.push({
      id: `enchant.stat_3948993189|${enchantOption}`
    })
  }
  if (Number(entry.passiveCount) > 0) {
    const count = Math.trunc(Number(entry.passiveCount))
    statFilters.push({
      id: 'enchant.stat_3086156145',
      value: { min: count, max: count }
    })
  }

  return {
    query: {
      status: { option: resolveTradeStatusOption(serverId) },
      type: typeName,
      stats: [{ type: 'and', filters: statFilters }],
      filters: {
        type_filters: { filters: typeFilters },
        misc_filters: { filters: miscFilters }
      }
    },
    sort: { price: 'asc' }
  }
}

/**
 * 构造 Tab 2 改造词缀组合的官方 Trade 查询 payload。
 */
export function buildAltComboTradeQuery({
  combo,
  resolvedTargets = [],
  catalog = null,
  serverId = 'cn',
  rarityMode = 'magic',
  itemClass = ''
} = {}) {
  const typeName = serverId === 'cn'
    ? String(combo?.baseNameCn || combo?.baseNameEn || '').trim()
    : String(combo?.baseNameEn || combo?.baseNameCn || '').trim()
  if (!typeName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效底材名称')
  }

  const statFilters = []
  const unresolvedTargets = []
  for (const target of resolvedTargets) {
    const resolved = resolveTargetTradeStatFilters(target, { catalog, itemClass })
    if (resolved.length) {
      statFilters.push(...resolved)
    } else {
      unresolvedTargets.push(target.labelCn || target.effectKey || target.groupId)
    }
  }

  if (!statFilters.length) {
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.API_INCOMPATIBLE,
      `未在当前服词缀目录中匹配到可查询的官方词缀 ID：${unresolvedTargets.join('、') || '未知词缀'}`
    )
  }

  const rarityOption = rarityMode === 'nonunique' ? 'nonunique' : 'magic'
  const typeFilters = {
    rarity: { option: rarityOption }
  }
  const miscFilters = {
    corrupted: { option: 'false' }
  }
  if (Number(combo?.minItemLevel) > 0) {
    miscFilters.ilvl = { min: Math.trunc(Number(combo.minItemLevel)) }
  }

  const andFilters = []
  const countGroups = []
  for (const filter of statFilters) {
    if (Array.isArray(filter.equivalentIds) && filter.equivalentIds.length > 1) {
      countGroups.push({
        type: 'count',
        value: { min: 1 },
        filters: filter.equivalentIds.map((id) => (
          filter.value ? { id, value: filter.value } : { id }
        ))
      })
    } else {
      andFilters.push(filter.value ? { id: filter.id, value: filter.value } : { id: filter.id })
    }
  }

  return {
    payload: {
      query: {
        status: { option: resolveTradeStatusOption(serverId) },
        type: typeName,
        stats: [
          { type: 'and', filters: andFilters },
          ...countGroups
        ],
        filters: {
          type_filters: { filters: typeFilters },
          misc_filters: { filters: miscFilters }
        }
      },
      sort: { price: 'asc' }
    },
    statFilters,
    unresolvedTargets
  }
}

function convertAmountToChaos(amount, currency, chaosPerDivine) {
  const num = Number(amount)
  if (!Number.isFinite(num) || num <= 0) return null
  const key = String(currency || '').toLowerCase()
  if (key === 'chaos') return num
  if (key === 'divine' && chaosPerDivine > 0) return num * chaosPerDivine
  if (key === 'alch' || key === 'alchemy') return num * 0.15
  if (key === 'alt' || key === 'alteration') return num * 0.1
  return null
}

function medianOf(sorted = []) {
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 按市集交易模式计算代表性参考价：
 * - `securable`（立即一口价直购，无私聊摆拍钓鱼）：1 单取第 1 单；2 单取前 2 单均值；>=3 单取前 3 单中位数（第 2 名 sorted[1]）；
 * - `non_instant`（国际服 available 等含私聊模式，与主查价器 computeNonInstantAnchorPrice 同口径）：
 *   仅剔除明显断崖式低价钓鱼单（< 次低价 60%，最多剔除 2 单），再取 <= 首单 2 倍的前 4 单窗口中位数；
 * - `median`（默认，保持 valuableBases 既有调用方全量中位数契约不变）。
 */
export function computeMarketAnchorPrice(sortedValues = [], { pricingMode = 'median' } = {}) {
  const values = Array.isArray(sortedValues) ? sortedValues : []
  const count = values.length
  if (!count) return null
  if (count === 1) return values[0]

  if (pricingMode === 'securable') {
    if (count === 2) return (values[0] + values[1]) / 2
    return values[1]
  }

  if (pricingMode === 'non_instant') {
    let startIdx = 0
    const maxDrop = Math.min(2, count - 2)
    while (startIdx < maxDrop && values[startIdx] < values[startIdx + 1] * 0.6) {
      startIdx += 1
    }
    const trimmed = values.slice(startIdx)
    const baseLow = trimmed[0]
    const frontWindow = trimmed.filter((v) => v <= baseLow * 2.0).slice(0, 4)
    const pool = frontWindow.length >= 2 ? frontWindow : trimmed.slice(0, Math.min(3, trimmed.length))
    const med = medianOf(pool)
    return med !== null && med > 0 ? med : baseLow
  }

  return medianOf(values)
}

export function summarizeMarketListings(entries = [], {
  accountName = '',
  chaosPerDivine = 0,
  total = 0,
  tradeUrl = '',
  pricingMode = 'median'
} = {}) {
  const seenSellers = new Set()
  const samples = []
  const currencyCounts = new Map()

  let itemIcon = ''

  for (const entry of entries || []) {
    if (!itemIcon && entry?.item?.icon) {
      itemIcon = resolveIconUrl(entry.item.icon)
    }
    const price = entry?.listing?.price
    const amount = Number(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    const account = entry?.listing?.account || {}
    const seller = String(account.name || account.lastCharacterName || entry?.id || '')
    if (!Number.isFinite(amount) || amount <= 0 || !currency) continue
    if (accountName && account.name === accountName) continue
    if (seller && seenSellers.has(seller)) continue
    if (seller) seenSellers.add(seller)

    const chaosEquiv = convertAmountToChaos(amount, currency, chaosPerDivine)
    samples.push({
      id: String(entry?.id || ''),
      amount,
      currency,
      chaosEquiv: chaosEquiv !== null ? Number(chaosEquiv.toFixed(2)) : null,
      itemLevel: Number(entry?.item?.ilvl) || null,
      seller,
      indexed: String(entry?.listing?.indexed || '')
    })
    currencyCounts.set(currency, (currencyCounts.get(currency) || 0) + 1)
  }

  const chaosValues = samples
    .map((s) => s.chaosEquiv)
    .filter((v) => v !== null)
    .sort((a, b) => a - b)

  const medianChaos = computeMarketAnchorPrice(chaosValues, { pricingMode })
  const minChaos = chaosValues.length ? chaosValues[0] : null
  const maxChaos = chaosValues.length ? chaosValues[chaosValues.length - 1] : null
  const medianDivine = medianChaos !== null && chaosPerDivine > 0
    ? Number((medianChaos / chaosPerDivine).toFixed(2))
    : null

  // 主币种展示（当没有 D/C 汇率折算时也能直观显示原始币种价格）
  let dominantCurrency = ''
  let dominantCount = 0
  for (const [curr, cnt] of currencyCounts.entries()) {
    if (cnt > dominantCount) {
      dominantCurrency = curr
      dominantCount = cnt
    }
  }
  const dominantAmounts = samples
    .filter((s) => s.currency === dominantCurrency)
    .map((s) => s.amount)
    .sort((a, b) => a - b)
  const dominantAnchor = computeMarketAnchorPrice(dominantAmounts, { pricingMode })

  return {
    totalListings: Number(total) || samples.length,
    sampleCount: samples.length,
    medianChaos: medianChaos !== null ? Number(medianChaos.toFixed(1)) : null,
    minChaos: minChaos !== null ? Number(minChaos.toFixed(1)) : null,
    maxChaos: maxChaos !== null ? Number(maxChaos.toFixed(1)) : null,
    medianDivine,
    dominantCurrency,
    dominantMedian: dominantAnchor !== null ? Number(dominantAnchor.toFixed(2)) : null,
    pricingMode,
    icon: itemIcon,
    tradeUrl,
    checkedAt: new Date().toISOString(),
    listings: samples.slice(0, 6)
  }
}

export function waitWithAbort(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('已取消核价', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('已取消核价', 'AbortError'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

const DEFAULT_MAX_AUTO_PACE_WAIT_MS = 12_000

export class ValuableBasesMarketPricer {
  constructor({
    client,
    server,
    getAuthStatus = () => ({ authenticated: false, league: '', accountName: '' }),
    getLeague = null,
    getCatalog = () => null,
    waitImpl = waitWithAbort,
    maxAutoPaceWaitMs = DEFAULT_MAX_AUTO_PACE_WAIT_MS
  }) {
    this.client = client
    this.server = server
    this.getAuthStatus = getAuthStatus
    this.getLeague = getLeague
    this.getCatalog = getCatalog
    this.waitImpl = waitImpl
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.batchAbortController = null
  }

  _assertAutoPaceWithinLimit(group, waitMs) {
    if (this.client?.isRateLimited?.(group)) {
      const retryAfter = Math.max(1, Math.ceil(Math.max(1000, waitMs) / 1000))
      const cooldownInfo = this.client?.getRateLimitCooldownInfo?.(group)
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
        {
          retryAfter,
          retryAt: cooldownInfo?.retryAt || (Date.now() + retryAfter * 1000),
          localCooldown: true,
          ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
        }
      )
    }
    if (this.maxAutoPaceWaitMs > 0 && waitMs > this.maxAutoPaceWaitMs) {
      const retryAfter = Math.max(1, Math.ceil(waitMs / 1000))
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        `${this.server.label}市集请求频率受限，请在 ${retryAfter} 秒后重试`,
        { retryAfter, retryAt: Date.now() + retryAfter * 1000, localCooldown: true }
      )
    }
  }

  resolveLeagueAndAccount(options = {}) {
    const opts = typeof options === 'string' ? { realm: options } : (options || {})
    const targetRealm = String(opts.realm || this.server?.id || 'cn').trim() || 'cn'
    if (this.server?.id && targetRealm !== this.server.id) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        `当前查价器区服为${this.server.label}，无法直接跨服核价`
      )
    }
    const auth = this.getAuthStatus?.(targetRealm) || {}
    const league = String(
      opts.league ||
      (typeof this.getLeague === 'function' ? this.getLeague(targetRealm) : '') ||
      auth.league ||
      ''
    ).trim()
    if (!league) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.NO_LEAGUE,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再进行本服核价`
      )
    }
    if (this.server.id === 'cn' && !auth.authenticated) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.SESSION_EXPIRED,
        '国服官方市集核价需要先登录国服账号，请前往「设置 → 账号与赛季」完成登录'
      )
    }
    return { league, accountName: String(auth.accountName || '') }
  }

  async createTradeSearch(queryPayload, { league: explicitLeague = '', signal, onRateLimitWait } = {}) {
    const { league, accountName } = this.resolveLeagueAndAccount({ league: explicitLeague })

    const searchWait = this.client.getRecommendedDelayMs?.('search') || 0
    this._assertAutoPaceWithinLimit('search', searchWait)
    if (searchWait > 1200) {
      onRateLimitWait?.(Math.ceil(searchWait / 1000))
      await this.waitImpl(searchWait, signal)
    }

    const searchResult = await this.client.search(league, queryPayload, { signal })
    if (!searchResult || typeof searchResult !== 'object' || (!Array.isArray(searchResult.result) && typeof searchResult.result !== 'object')) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易搜索响应结构无效`)
    }
    const queryId = encodeTradeQueryId(searchResult?.id)
    const tradeUrl = `${this.server.origin}/trade/search/${encodeURIComponent(league)}/${queryId}`
    const ids = Array.isArray(searchResult?.result)
      ? searchResult.result.slice(0, 10)
      : Object.keys(searchResult.result).slice(0, 10)

    return {
      league,
      accountName,
      queryId,
      tradeUrl,
      searchResult,
      ids
    }
  }

  async executeTradeQuery(queryPayload, { league: explicitLeague = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const { accountName, queryId, tradeUrl, searchResult, ids } = await this.createTradeSearch(queryPayload, {
      league: explicitLeague,
      signal,
      onRateLimitWait
    })

    if (!ids.length) {
      const emptySummary = summarizeMarketListings([], { accountName, chaosPerDivine, total: Number(searchResult?.total) || 0, tradeUrl })
      return {
        ...emptySummary,
        queryId,
        unpricedOnly: false
      }
    }

    const fetchWait = this.client.getRecommendedDelayMs?.('fetch') || 0
    this._assertAutoPaceWithinLimit('fetch', fetchWait)
    if (fetchWait > 450) {
      onRateLimitWait?.(Math.ceil(fetchWait / 1000))
      await this.waitImpl(fetchWait, signal)
    }

    const fetched = await this.client.fetch(queryId, ids, { signal })
    const summary = summarizeMarketListings(fetched?.result || [], {
      accountName,
      chaosPerDivine,
      total: Number(searchResult?.total) || ids.length,
      tradeUrl
    })
    return {
      ...summary,
      queryId,
      unpricedOnly: summary.totalListings > 0 && summary.sampleCount === 0
    }
  }

  async createBaseTradeUrl({ entry, league = '', signal } = {}) {
    const payload = buildBaseTradeQuery({ entry, serverId: this.server.id })
    const { queryId, tradeUrl } = await this.createTradeSearch(payload, { league, signal })
    return { queryId, tradeUrl }
  }

  async createAltComboTradeUrl({ combo, resolvedTargets = [], itemClass = '', rarityMode = 'magic', league = '', signal } = {}) {
    const catalog = this.getCatalog?.() || null
    const built = buildAltComboTradeQuery({
      combo,
      resolvedTargets,
      catalog,
      serverId: this.server.id,
      rarityMode,
      itemClass
    })
    const { queryId, tradeUrl } = await this.createTradeSearch(built.payload, { league, signal })
    return { queryId, tradeUrl }
  }

  async checkBaseEntry({ entry, league = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const payload = buildBaseTradeQuery({ entry, serverId: this.server.id })
    return await this.executeTradeQuery(payload, { league, chaosPerDivine, signal, onRateLimitWait })
  }

  async checkAltCombo({ combo, resolvedTargets = [], itemClass = '', rarityMode = 'magic', league = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const catalog = this.getCatalog?.() || null
    const built = buildAltComboTradeQuery({
      combo,
      resolvedTargets,
      catalog,
      serverId: this.server.id,
      rarityMode,
      itemClass
    })
    const summary = await this.executeTradeQuery(built.payload, { league, chaosPerDivine, signal, onRateLimitWait })
    return {
      ...summary,
      rarityMode,
      statFilters: built.statFilters,
      unresolvedTargets: built.unresolvedTargets
    }
  }

  cancelBatch() {
    if (!this.batchAbortController) return false
    this.batchAbortController.abort(new DOMException('用户已取消批量核价', 'AbortError'))
    this.batchAbortController = null
    return true
  }

  async runBatchAltChecks({ items = [], rarityMode = 'magic', league = '', chaosPerDivine = 0, onProgress } = {}) {
    this.cancelBatch()
    const controller = new AbortController()
    this.batchAbortController = controller
    const signal = controller.signal

    const results = {}
    const errors = {}
    const total = items.length
    let completed = 0
    let rateLimited = false
    let retryAfterSec = 0
    let retryAtMs = 0

    try {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        if (signal.aborted) break

        onProgress?.({
          running: true,
          current: completed,
          total,
          currentId: item.combo.id,
          currentTitle: item.combo.title,
          waitSeconds: 0
        })

        // 串行队列安全间隔（遵循官方限流头；若已触发限流或长滑窗耗尽直接中止保护配额）
        if (i > 0) {
          const recommendedMs = this.client.getRecommendedDelayMs?.('search') || 0
          const delayMs = Math.max(950, recommendedMs)
          if (this.client.isRateLimited?.('search') || (this.maxAutoPaceWaitMs > 0 && recommendedMs > this.maxAutoPaceWaitMs)) {
            retryAfterSec = Math.max(1, Math.ceil(delayMs / 1000))
            const cooldownInfo = this.client.getRateLimitCooldownInfo?.('search')
            retryAtMs = cooldownInfo?.retryAt || (Date.now() + retryAfterSec * 1000)
            rateLimited = true
            errors[item.combo.id] = {
              code: CHAOS_ERROR_CODES.RATE_LIMITED,
              message: `${this.server.label}市集请求频率受限，请在 ${retryAfterSec} 秒后重试`,
              details: {
                retryAfter: retryAfterSec,
                retryAt: retryAtMs,
                localCooldown: true,
                ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
              }
            }
            break
          }
          if (delayMs > 1200) {
            onProgress?.({
              running: true,
              current: completed,
              total,
              currentId: item.combo.id,
              currentTitle: item.combo.title,
              waitSeconds: Math.ceil(delayMs / 1000)
            })
          }
          await this.waitImpl(delayMs, signal)
        }

        try {
          const quote = await this.checkAltCombo({
            combo: item.combo,
            resolvedTargets: item.resolvedTargets,
            itemClass: item.itemClass,
            rarityMode,
            league,
            chaosPerDivine,
            signal,
            onRateLimitWait: (waitSeconds) => {
              onProgress?.({
                running: true,
                current: completed,
                total,
                currentId: item.combo.id,
                currentTitle: item.combo.title,
                waitSeconds
              })
            }
          })
          results[item.combo.id] = quote
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) throw error
          errors[item.combo.id] = {
            code: error?.code || 'CHECK_FAILED',
            message: error?.message || '核价失败',
            details: error?.details || {}
          }
          // 遇到登录失效或缺失赛季直接中止批量队列，避免无效重复请求
          if (
            error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
            error?.code === CHAOS_ERROR_CODES.NO_LEAGUE ||
            error?.code === CHAOS_ERROR_CODES.INVALID_REQUEST
          ) {
            break
          }
          // 遇任意 429 / RATE_LIMITED 立即中止当前批量循环，保留已核结果并返回倒计时，避免继续连打导致惩罚升级
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
            const rawRetry = Number(error?.details?.retryAfter) || Math.ceil((Number(this.client.getRecommendedDelayMs?.('search')) || 0) / 1000)
            retryAfterSec = Math.max(1, Number.isFinite(rawRetry) && rawRetry > 0 ? Math.ceil(rawRetry) : 10)
            retryAtMs = Number(error?.details?.retryAt) || (Date.now() + retryAfterSec * 1000)
            rateLimited = true
            break
          }
        } finally {
          completed += 1
          onProgress?.({
            running: true,
            current: completed,
            total,
            currentId: item.combo.id,
            currentTitle: item.combo.title,
            waitSeconds: 0,
            lastResult: results[item.combo.id] ? { id: item.combo.id, quote: results[item.combo.id] } : null,
            lastError: errors[item.combo.id] ? { id: item.combo.id, error: errors[item.combo.id] } : null
          })
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') throw error
    } finally {
      if (this.batchAbortController === controller) {
        this.batchAbortController = null
      }
      onProgress?.({
        running: false,
        cancelled: signal.aborted,
        rateLimited,
        retryAfterSec,
        retryAtMs,
        current: completed,
        total,
        waitSeconds: 0
      })
    }

    return {
      results,
      errors,
      completed,
      total,
      cancelled: signal.aborted,
      rateLimited,
      retryAfterSec,
      retryAtMs
    }
  }
}
