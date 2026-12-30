/**
 * 双服仓库价值统计共享领域逻辑（主进程与渲染进程共用，纯函数无副作用）。
 */

export const CLASSIC_INFLUENCE_KEYS = Object.freeze([
  'shaper',
  'elder',
  'crusader',
  'redeemer',
  'hunter',
  'warlord'
])

const CLASSIC_INFLUENCE_SET = new Set(CLASSIC_INFLUENCE_KEYS)

export const VALUABLE_BASE_MIN_REFERENCE_CHAOS = 15

export function normalizeClassicInfluences(raw) {
  const collected = new Set()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const key = String(item || '').trim().toLowerCase()
      if (CLASSIC_INFLUENCE_SET.has(key)) collected.add(key)
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (!v) continue
      const key = String(k || '').trim().toLowerCase()
      if (CLASSIC_INFLUENCE_SET.has(key)) collected.add(key)
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    for (const part of raw.split(/[+/,\s]+/)) {
      const key = part.trim().toLowerCase()
      if (CLASSIC_INFLUENCE_SET.has(key)) collected.add(key)
    }
  }
  return [...collected].sort()
}

export function slugifyBaseTypeEn(baseTypeEn) {
  return String(baseTypeEn || '')
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function buildBaseItemKey({ baseTypeEn = '', minIlvl = 0, influences = [] } = {}) {
  const slug = slugifyBaseTypeEn(baseTypeEn)
  const ilvl = Math.trunc(Number(minIlvl))
  if (!slug || !Number.isFinite(ilvl) || ilvl <= 0) return ''
  const infs = normalizeClassicInfluences(influences)
  return infs.length > 0
    ? `base:${slug}:ilvl${ilvl}:${infs.join('+')}`
    : `base:${slug}:ilvl${ilvl}`
}

export function parseBaseItemKey(itemKey) {
  const match = String(itemKey || '').trim().toLowerCase().match(
    /^base:([a-z0-9]+(?:-[a-z0-9]+)*):ilvl(\d+)(?::([a-z]+(?:\+[a-z]+)*))?$/
  )
  if (!match) return null
  const slug = match[1]
  const minIlvl = Number(match[2])
  if (!Number.isInteger(minIlvl) || minIlvl <= 0) return null
  const rawInf = match[3] || ''
  let influences = []
  if (rawInf) {
    const parts = rawInf.split('+')
    if (parts.some((p) => !CLASSIC_INFLUENCE_SET.has(p))) return null
    const normalized = normalizeClassicInfluences(parts)
    if (normalized.length !== parts.length) return null
    influences = normalized
  }
  return {
    slug,
    minIlvl,
    influences,
    influencesSig: influences.join('+')
  }
}

export const VALUATION_CATEGORIES = Object.freeze([
  { id: 'currency', label: '通货', color: '#e6a23c', defaultConfidence: 'exact' },
  { id: 'catalyst', label: '催化剂', color: '#f39c12', defaultConfidence: 'exact' },
  { id: 'fragment', label: '地图碎片', color: '#409eff', defaultConfidence: 'exact' },
  { id: 'scarab', label: '圣甲虫', color: '#38bdf8', defaultConfidence: 'exact' },
  { id: 'essence', label: '精华', color: '#67c23a', defaultConfidence: 'exact' },
  { id: 'fossil', label: '化石与共振器', color: '#2dd4bf', defaultConfidence: 'exact' },
  { id: 'oil', label: '圣油', color: '#eab308', defaultConfidence: 'exact' },
  { id: 'delirium', label: '惊悸迷雾玉', color: '#a855f7', defaultConfidence: 'exact' },
  { id: 'divination', label: '命运卡', color: '#60a5fa', defaultConfidence: 'exact' },
  { id: 'seasonal', label: '赛季与特殊通货', color: '#fb7185', defaultConfidence: 'exact' },
  { id: 'invitation', label: '邀请', color: '#34d399', defaultConfidence: 'exact' },
  { id: 'beast', label: '封印野兽', color: '#f43f5e', defaultConfidence: 'exact' },
  { id: 'unique', label: '暗金装备', color: '#f97316', defaultConfidence: 'estimated' },
  { id: 'gem', label: '技能宝石', color: '#14b8a6', defaultConfidence: 'estimated' },
  { id: 'map', label: '异界地图', color: '#818cf8', defaultConfidence: 'estimated' },
  { id: 'cluster', label: '星团珠宝', color: '#c084fc', defaultConfidence: 'estimated' },
  { id: 'base', label: '高价底材', color: '#d97706', defaultConfidence: 'estimated' },
  { id: 'unpriced', label: '未计价', color: '#6b7280', defaultConfidence: 'unpriced' }
])

export const VALUATION_CATEGORY_MAP = Object.freeze(
  Object.fromEntries(VALUATION_CATEGORIES.map((entry) => [entry.id, entry]))
)

export const STASH_TAB_TYPE_META = Object.freeze({
  currencystash: { label: '通货页', recommended: true, supported: true },
  essencestash: { label: '精华页', recommended: true, supported: true },
  fragmentstash: { label: '碎片页', recommended: true, supported: true },
  divinationcardstash: { label: '命运卡页', recommended: true, supported: true },
  delvestash: { label: '地心页', recommended: true, supported: true },
  blightstash: { label: '枯疫页', recommended: true, supported: true },
  deliriumstash: { label: '惊悸页', recommended: true, supported: true },
  ultimatumstash: { label: '致命贪婪页', recommended: true, supported: true },
  metamorphstash: { label: '灾变页', recommended: true, supported: true },
  gemstash: { label: '宝石页', recommended: false, supported: true },
  flaskstash: { label: '药剂页', recommended: false, supported: true },
  quadstash: { label: '大仓页', recommended: false, supported: true },
  premiumstash: { label: '高级页', recommended: false, supported: true },
  normalstash: { label: '普通页', recommended: false, supported: true },
  mapstash: {
    label: '地图专精页',
    recommended: false,
    supported: false,
    unsupportedReason: '官网旧版仓库接口不返回地图专精页内部子页物品'
  },
  uniquestash: {
    label: '暗金专精页',
    recommended: false,
    supported: false,
    unsupportedReason: '官网旧版仓库接口不返回暗金专精页内部子页物品'
  },
  folder: {
    label: '文件夹',
    recommended: false,
    supported: false,
    unsupportedReason: '文件夹本身不含物品，请直接勾选其下子页'
  }
})

export function normalizeStashTabTypeKey(rawType) {
  return String(rawType || '').replace(/[\s_.:/-]+/g, '').toLowerCase()
}

export function describeStashTabType(rawType) {
  const key = normalizeStashTabTypeKey(rawType)
  if (STASH_TAB_TYPE_META[key]) return { key, ...STASH_TAB_TYPE_META[key] }
  if (key.includes('folder')) return { key, ...STASH_TAB_TYPE_META.folder }
  if (key.includes('map')) return { key, ...STASH_TAB_TYPE_META.mapstash }
  if (key.includes('unique')) return { key, ...STASH_TAB_TYPE_META.uniquestash }
  if (key.includes('currency')) return { key, ...STASH_TAB_TYPE_META.currencystash }
  if (key.includes('essence')) return { key, ...STASH_TAB_TYPE_META.essencestash }
  if (key.includes('fragment')) return { key, ...STASH_TAB_TYPE_META.fragmentstash }
  if (key.includes('divination')) return { key, ...STASH_TAB_TYPE_META.divinationcardstash }
  if (key.includes('delve')) return { key, ...STASH_TAB_TYPE_META.delvestash }
  if (key.includes('blight')) return { key, ...STASH_TAB_TYPE_META.blightstash }
  if (key.includes('delirium')) return { key, ...STASH_TAB_TYPE_META.deliriumstash }
  if (key.includes('quad')) return { key, ...STASH_TAB_TYPE_META.quadstash }
  if (key.includes('premium')) return { key, ...STASH_TAB_TYPE_META.premiumstash }
  if (key.includes('gem')) return { key, ...STASH_TAB_TYPE_META.gemstash }
  if (key.includes('flask')) return { key, ...STASH_TAB_TYPE_META.flaskstash }
  return { key, label: rawType ? String(rawType) : '普通页', recommended: false, supported: true }
}

export function isRemoveOnlyTabName(name) {
  return /(?:\(\s*remove-only\s*\)|[（(]\s*仅可取出\s*[）)])\s*$/i.test(String(name || '').trim())
}

const LIVE_MARKET_LOOKUP_KINDS = new Set(['unique', 'unique_map', 'divination_card', 'map', 'gem', 'exact', 'base'])

export function isLiveMarketLookupSupportedItem(item) {
  if (!item || typeof item !== 'object') return false
  const mq = item.marketQuery
  if (!mq || typeof mq !== 'object') return false
  if (!LIVE_MARKET_LOOKUP_KINDS.has(String(mq.kind || ''))) return false
  const name = String(mq.name || mq.baseType || mq.baseTypeEn || mq.baseTypeCn || '').trim()
  return Boolean(name)
}

export function recommendDefaultTabIds(tabs = []) {
  const usable = (Array.isArray(tabs) ? tabs : []).filter(
    (tab) => tab && tab.supported !== false && !tab.removeOnly
  )
  const specialized = usable.filter((tab) => tab.recommended)
  if (specialized.length > 0) return specialized.map((tab) => String(tab.id))
  return usable.slice(0, 6).map((tab) => String(tab.id))
}

export function categoryLabel(categoryId) {
  return VALUATION_CATEGORY_MAP[categoryId]?.label || '其他'
}

export function categoryColor(categoryId) {
  return VALUATION_CATEGORY_MAP[categoryId]?.color || '#909399'
}

function safeFinite(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

/**
 * 结合用户手动改价与剔除配置，计算单条物品的生效价格与状态。
 */
export function resolveEffectiveValuationItem(item, { overrides = {}, excludedKeys = [], chaosPerDivine = 0 } = {}) {
  const excludedSet = excludedKeys instanceof Set ? excludedKeys : new Set(Array.isArray(excludedKeys) ? excludedKeys : [])
  const key = String(item?.valuationKey || '')
  const stackSize = Math.max(0, safeFinite(item?.stackSize, 0))
  const rawOverride = overrides && typeof overrides === 'object' ? overrides[key] : null
  const overrideChaos = positiveFinite(typeof rawOverride === 'object' ? rawOverride?.chaosValue : rawOverride)
  const excluded = Boolean(key && excludedSet.has(key))

  const baseUnitChaos = positiveFinite(item?.unitChaos)
  const effectiveUnitChaos = overrideChaos ?? baseUnitChaos ?? 0
  const hasPrice = effectiveUnitChaos > 0
  const overridden = overrideChaos !== null
  const confidence = overridden
    ? 'exact'
    : hasPrice
      ? (item?.confidence === 'estimated' ? 'estimated' : 'exact')
      : 'unpriced'

  const effectiveTotalChaos = hasPrice ? Number((effectiveUnitChaos * stackSize).toFixed(4)) : 0
  const rate = positiveFinite(chaosPerDivine)
  const effectiveUnitDivine = rate && hasPrice ? Number((effectiveUnitChaos / rate).toFixed(4)) : 0
  const effectiveTotalDivine = rate && hasPrice ? Number((effectiveTotalChaos / rate).toFixed(4)) : 0
  const referenceChaos = positiveFinite(item?.referenceChaos)
  const effectivePendingBaseVerification = Boolean(item?.pendingBaseVerification && !overridden && !hasPrice)

  return {
    ...item,
    stackSize,
    excluded,
    overridden,
    overrideChaos,
    referenceChaos,
    effectivePendingBaseVerification,
    effectiveConfidence: confidence,
    effectiveUnitChaos: hasPrice ? Number(effectiveUnitChaos.toFixed(4)) : 0,
    effectiveTotalChaos,
    effectiveUnitDivine,
    effectiveTotalDivine
  }
}

export function computeValuationSummary(items = [], {
  overrides = {},
  excludedKeys = [],
  chaosPerDivine = 0,
  excludeEstimated = false,
  minUnitChaos = 0,
  minTotalChaos = 0
} = {}) {
  const rate = positiveFinite(chaosPerDivine) || 0
  const minUnit = Math.max(0, safeFinite(minUnitChaos, 0))
  const minTotal = Math.max(0, safeFinite(minTotalChaos, 0))
  let exactChaos = 0
  let estimatedChaos = 0
  let excludedChaos = 0
  let excludedCount = 0
  let unpricedCount = 0
  let pricedCount = 0
  let estimatedCount = 0
  let overriddenCount = 0
  let lowConfidenceCount = 0
  let pendingBaseCount = 0
  let totalStackCount = 0
  let filteredOutDustCount = 0
  let filteredOutDustChaos = 0

  for (const raw of Array.isArray(items) ? items : []) {
    const item = resolveEffectiveValuationItem(raw, { overrides, excludedKeys, chaosPerDivine: rate })
    totalStackCount += item.stackSize
    if (item.overridden) overriddenCount += 1
    if (item.lowConfidence && !item.overridden) lowConfidenceCount += 1

    if (item.excluded) {
      excludedCount += 1
      excludedChaos += item.effectiveTotalChaos
      continue
    }
    if (item.effectivePendingBaseVerification) {
      pendingBaseCount += 1
    }
    if (item.effectiveConfidence === 'unpriced') {
      unpricedCount += 1
      continue
    }
    if ((minUnit > 0 && item.effectiveUnitChaos < minUnit) || (minTotal > 0 && item.effectiveTotalChaos < minTotal)) {
      filteredOutDustCount += 1
      filteredOutDustChaos += item.effectiveTotalChaos
      continue
    }

    pricedCount += 1
    if (item.effectiveConfidence === 'estimated') {
      estimatedCount += 1
      estimatedChaos += item.effectiveTotalChaos
    } else {
      exactChaos += item.effectiveTotalChaos
    }
  }

  const totalChaos = excludeEstimated ? exactChaos : (exactChaos + estimatedChaos)
  const toDivine = (value) => (rate > 0 ? Number((value / rate).toFixed(2)) : 0)

  return {
    chaosPerDivine: rate,
    excludeEstimated: Boolean(excludeEstimated),
    totalChaos: Number(totalChaos.toFixed(2)),
    totalDivine: toDivine(totalChaos),
    exactChaos: Number(exactChaos.toFixed(2)),
    exactDivine: toDivine(exactChaos),
    estimatedChaos: Number(estimatedChaos.toFixed(2)),
    estimatedDivine: toDivine(estimatedChaos),
    excludedChaos: Number(excludedChaos.toFixed(2)),
    excludedDivine: toDivine(excludedChaos),
    filteredOutDustChaos: Number(filteredOutDustChaos.toFixed(2)),
    filteredOutDustCount,
    pricedCount,
    estimatedCount,
    unpricedCount,
    excludedCount,
    overriddenCount,
    lowConfidenceCount,
    pendingBaseCount,
    totalItemTypes: Array.isArray(items) ? items.length : 0,
    totalStackCount
  }
}

export function filterAndSortValuationItems(items = [], {
  overrides = {},
  excludedKeys = [],
  chaosPerDivine = 0,
  search = '',
  categories = [],
  tabIds = [],
  confidenceFilter = 'all',
  excludeEstimated = false,
  minUnitChaos = 0,
  minTotalChaos = 0,
  sortBy = 'totalChaos',
  sortOrder = 'desc'
} = {}) {
  const keyword = String(search || '').trim().toLowerCase()
  const categorySet = new Set(Array.isArray(categories) ? categories.filter(Boolean) : [])
  const tabSet = new Set(Array.isArray(tabIds) ? tabIds.map(String).filter(Boolean) : [])
  const minUnit = Math.max(0, safeFinite(minUnitChaos, 0))
  const minTotal = Math.max(0, safeFinite(minTotalChaos, 0))

  const resolved = (Array.isArray(items) ? items : []).map((raw) =>
    resolveEffectiveValuationItem(raw, { overrides, excludedKeys, chaosPerDivine })
  )

  const filtered = resolved.filter((item) => {
    if (keyword) {
      const haystack = [
        item.name,
        item.zhName,
        item.engname,
        item.baseType,
        item.displayVariant,
        categoryLabel(item.category),
        ...(Array.isArray(item.tabBreakdown) ? item.tabBreakdown.map((t) => t.tabName) : [])
      ].filter(Boolean).join(' ').toLowerCase()
      if (!haystack.includes(keyword)) return false
    }

    if (categorySet.size > 0 && !categorySet.has(item.category)) return false

    if (tabSet.size > 0) {
      const itemTabs = Array.isArray(item.tabBreakdown) ? item.tabBreakdown : []
      if (!itemTabs.some((entry) => tabSet.has(String(entry.tabId)))) return false
    }

    if (confidenceFilter === 'exact' && (item.effectiveConfidence !== 'exact' || item.excluded)) return false
    if (confidenceFilter === 'estimated' && (item.effectiveConfidence !== 'estimated' || item.excluded)) return false
    if (confidenceFilter === 'unpriced' && item.effectiveConfidence !== 'unpriced') return false
    if (confidenceFilter === 'pendingBase' && (!item.effectivePendingBaseVerification || item.excluded)) return false
    if (confidenceFilter === 'overridden' && !item.overridden) return false
    if (confidenceFilter === 'excluded' && !item.excluded) return false
    if (confidenceFilter === 'lowConfidence' && (!item.lowConfidence || item.overridden)) return false

    if (confidenceFilter === 'all' && excludeEstimated && item.effectiveConfidence === 'estimated') return false

    if (confidenceFilter !== 'unpriced' && confidenceFilter !== 'excluded' && confidenceFilter !== 'pendingBase') {
      if (minUnit > 0 && item.effectiveUnitChaos < minUnit) return false
      if (minTotal > 0 && item.effectiveTotalChaos < minTotal) return false
    }

    return true
  })

  const direction = sortOrder === 'asc' ? 1 : -1
  filtered.sort((a, b) => {
    let cmp = 0
    if (sortBy === 'referenceChaos' || (confidenceFilter === 'pendingBase' && (sortBy === 'totalChaos' || sortBy === 'unitChaos'))) {
      cmp = (a.referenceChaos || 0) - (b.referenceChaos || 0)
    } else if (sortBy === 'unitChaos') {
      cmp = a.effectiveUnitChaos - b.effectiveUnitChaos
    } else if (sortBy === 'stackSize') {
      cmp = a.stackSize - b.stackSize
    } else if (sortBy === 'change7d') {
      const aHas = a.change7d !== null && a.change7d !== undefined && a.change7d !== '' && Number.isFinite(Number(a.change7d))
      const bHas = b.change7d !== null && b.change7d !== undefined && b.change7d !== '' && Number.isFinite(Number(b.change7d))
      if (aHas && bHas) {
        cmp = Number(a.change7d) - Number(b.change7d)
      } else if (aHas !== bHas) {
        // 缺失 7 日涨跌数据的条目无论升序还是降序均沉底
        return aHas ? -1 : 1
      }
    } else if (sortBy === 'name') {
      cmp = String(a.zhName || a.name || '').localeCompare(String(b.zhName || b.name || ''), 'zh-CN')
    } else {
      cmp = a.effectiveTotalChaos - b.effectiveTotalChaos
    }
    if (cmp !== 0) return cmp * direction
    const fallback = b.effectiveTotalChaos - a.effectiveTotalChaos
    if (fallback !== 0) return fallback
    const refFallback = (b.referenceChaos || 0) - (a.referenceChaos || 0)
    if (refFallback !== 0) return refFallback
    return String(a.name || '').localeCompare(String(b.name || ''))
  })

  return filtered
}

export function computeCategoryBreakdown(items = [], options = {}) {
  const rate = positiveFinite(options.chaosPerDivine) || 0
  const minUnit = Math.max(0, safeFinite(options.minUnitChaos, 0))
  const minTotal = Math.max(0, safeFinite(options.minTotalChaos, 0))
  const excludeEstimated = Boolean(options.excludeEstimated)
  const buckets = new Map()
  let grandTotal = 0

  for (const raw of Array.isArray(items) ? items : []) {
    const item = resolveEffectiveValuationItem(raw, options)
    if (item.excluded || item.effectiveConfidence === 'unpriced') continue
    if (excludeEstimated && item.effectiveConfidence === 'estimated') continue
    if (minUnit > 0 && item.effectiveUnitChaos < minUnit) continue
    if (minTotal > 0 && item.effectiveTotalChaos < minTotal) continue

    const catId = item.category || 'unpriced'
    const current = buckets.get(catId) || {
      category: catId,
      label: categoryLabel(catId),
      color: categoryColor(catId),
      totalChaos: 0,
      itemTypes: 0,
      stackCount: 0
    }
    current.totalChaos += item.effectiveTotalChaos
    current.itemTypes += 1
    current.stackCount += item.stackSize
    buckets.set(catId, current)
    grandTotal += item.effectiveTotalChaos
  }

  return [...buckets.values()]
    .map((entry) => ({
      ...entry,
      totalChaos: Number(entry.totalChaos.toFixed(2)),
      totalDivine: rate > 0 ? Number((entry.totalChaos / rate).toFixed(2)) : 0,
      share: grandTotal > 0 ? Number(((entry.totalChaos / grandTotal) * 100).toFixed(2)) : 0
    }))
    .sort((a, b) => b.totalChaos - a.totalChaos)
}

export function computeTabBreakdown(items = [], tabs = [], options = {}) {
  const rate = positiveFinite(options.chaosPerDivine) || 0
  const minUnit = Math.max(0, safeFinite(options.minUnitChaos, 0))
  const minTotal = Math.max(0, safeFinite(options.minTotalChaos, 0))
  const excludeEstimated = Boolean(options.excludeEstimated)
  const tabMeta = new Map((Array.isArray(tabs) ? tabs : []).map((tab) => [String(tab.id), tab]))
  const buckets = new Map()
  let grandTotal = 0

  for (const tab of Array.isArray(tabs) ? tabs : []) {
    buckets.set(String(tab.id), {
      tabId: String(tab.id),
      tabName: String(tab.name || `仓库页 ${tab.index ?? ''}`),
      tabTypeLabel: tab.typeLabel || describeStashTabType(tab.rawType || tab.type).label,
      color: tab.colour || '',
      totalChaos: 0,
      itemTypes: 0,
      stackCount: 0
    })
  }

  for (const raw of Array.isArray(items) ? items : []) {
    const item = resolveEffectiveValuationItem(raw, options)
    if (item.excluded || item.effectiveConfidence === 'unpriced') continue
    if (excludeEstimated && item.effectiveConfidence === 'estimated') continue
    if (minUnit > 0 && item.effectiveUnitChaos < minUnit) continue
    if (minTotal > 0 && item.effectiveTotalChaos < minTotal) continue

    const breakdown = Array.isArray(item.tabBreakdown) ? item.tabBreakdown : []
    for (const part of breakdown) {
      const tabId = String(part.tabId)
      const partChaos = item.effectiveUnitChaos * Math.max(0, safeFinite(part.stackSize, 0))
      const meta = tabMeta.get(tabId)
      const current = buckets.get(tabId) || {
        tabId,
        tabName: String(part.tabName || meta?.name || tabId),
        tabTypeLabel: meta?.typeLabel || describeStashTabType(meta?.rawType || meta?.type).label,
        color: meta?.colour || '',
        totalChaos: 0,
        itemTypes: 0,
        stackCount: 0
      }
      current.totalChaos += partChaos
      current.itemTypes += 1
      current.stackCount += Math.max(0, safeFinite(part.stackSize, 0))
      buckets.set(tabId, current)
      grandTotal += partChaos
    }
  }

  return [...buckets.values()]
    .map((entry) => ({
      ...entry,
      totalChaos: Number(entry.totalChaos.toFixed(2)),
      totalDivine: rate > 0 ? Number((entry.totalChaos / rate).toFixed(2)) : 0,
      share: grandTotal > 0 ? Number(((entry.totalChaos / grandTotal) * 100).toFixed(2)) : 0
    }))
    .sort((a, b) => b.totalChaos - a.totalChaos)
}

/**
 * 对比两次快照（base -> target）的净资产变化与逐项物品增减。
 */
export function diffValuationSnapshots(baseSnapshot, targetSnapshot, {
  overrides = {},
  excludedKeys = [],
  excludeEstimated = false
} = {}) {
  if (!baseSnapshot || !targetSnapshot) return null
  const rate = positiveFinite(targetSnapshot.chaosPerDivine) || positiveFinite(baseSnapshot.chaosPerDivine) || 0

  const baseSummary = computeValuationSummary(baseSnapshot.items || [], {
    overrides, excludedKeys, chaosPerDivine: positiveFinite(baseSnapshot.chaosPerDivine) || rate, excludeEstimated
  })
  const targetSummary = computeValuationSummary(targetSnapshot.items || [], {
    overrides, excludedKeys, chaosPerDivine: rate, excludeEstimated
  })

  const mapItems = (snapshot, snapRate) => {
    const map = new Map()
    for (const raw of snapshot.items || []) {
      const item = resolveEffectiveValuationItem(raw, { overrides, excludedKeys, chaosPerDivine: snapRate })
      if (item.excluded) continue
      if (excludeEstimated && item.effectiveConfidence === 'estimated') continue
      map.set(item.valuationKey, item)
    }
    return map
  }

  const baseMap = mapItems(baseSnapshot, positiveFinite(baseSnapshot.chaosPerDivine) || rate)
  const targetMap = mapItems(targetSnapshot, rate)
  const allKeys = new Set([...baseMap.keys(), ...targetMap.keys()])

  const changes = []
  for (const key of allKeys) {
    const before = baseMap.get(key)
    const after = targetMap.get(key)
    const beforeQty = before?.stackSize || 0
    const afterQty = after?.stackSize || 0
    const beforeChaos = before?.effectiveTotalChaos || 0
    const afterChaos = after?.effectiveTotalChaos || 0
    const deltaQty = afterQty - beforeQty
    const deltaChaos = Number((afterChaos - beforeChaos).toFixed(2))
    if (deltaQty === 0 && Math.abs(deltaChaos) < 0.01) continue

    const ref = after || before
    changes.push({
      valuationKey: key,
      name: ref.name,
      zhName: ref.zhName || '',
      icon: ref.icon || '',
      category: ref.category || 'unpriced',
      confidence: ref.effectiveConfidence || ref.confidence || 'exact',
      beforeQty,
      afterQty,
      deltaQty,
      unitChaos: after?.effectiveUnitChaos || before?.effectiveUnitChaos || 0,
      beforeChaos: Number(beforeChaos.toFixed(2)),
      afterChaos: Number(afterChaos.toFixed(2)),
      deltaChaos,
      deltaDivine: rate > 0 ? Number((deltaChaos / rate).toFixed(2)) : 0
    })
  }

  changes.sort((a, b) => Math.abs(b.deltaChaos) - Math.abs(a.deltaChaos))

  const baseTime = Date.parse(baseSnapshot.createdAt || '')
  const targetTime = Date.parse(targetSnapshot.createdAt || '')
  const durationMs = Number.isFinite(baseTime) && Number.isFinite(targetTime) && targetTime > baseTime
    ? targetTime - baseTime
    : 0
  const totalDeltaChaos = Number((targetSummary.totalChaos - baseSummary.totalChaos).toFixed(2))
  const totalDeltaDivine = rate > 0 ? Number((totalDeltaChaos / rate).toFixed(2)) : 0
  const hours = durationMs >= 60 * 1000 ? durationMs / (60 * 60 * 1000) : 0

  return {
    baseId: baseSnapshot.id,
    targetId: targetSnapshot.id,
    baseCreatedAt: baseSnapshot.createdAt,
    targetCreatedAt: targetSnapshot.createdAt,
    chaosPerDivine: rate,
    baseTotalChaos: baseSummary.totalChaos,
    targetTotalChaos: targetSummary.totalChaos,
    baseTotalDivine: baseSummary.totalDivine,
    targetTotalDivine: targetSummary.totalDivine,
    totalDeltaChaos,
    totalDeltaDivine,
    exactDeltaChaos: Number((targetSummary.exactChaos - baseSummary.exactChaos).toFixed(2)),
    estimatedDeltaChaos: Number((targetSummary.estimatedChaos - baseSummary.estimatedChaos).toFixed(2)),
    durationMs,
    chaosPerHour: hours > 0 ? Number((totalDeltaChaos / hours).toFixed(1)) : null,
    divinePerHour: hours > 0 && rate > 0 ? Number((totalDeltaDivine / hours).toFixed(2)) : null,
    changes,
    gainedCount: changes.filter((entry) => entry.deltaChaos > 0).length,
    lostCount: changes.filter((entry) => entry.deltaChaos < 0).length
  }
}

export function formatCurrencyAmount(chaos, { unit = 'divine', chaosPerDivine = 0 } = {}) {
  const value = safeFinite(chaos, 0)
  const rate = positiveFinite(chaosPerDivine)
  if (unit === 'divine' && rate) {
    const div = value / rate
    const abs = Math.abs(div)
    const digits = abs >= 100 ? 1 : abs >= 1 ? 2 : 3
    return `${div.toFixed(digits)} D`
  }
  const abs = Math.abs(value)
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2
  return `${value.toFixed(digits)} C`
}
