import { getServer } from '../../../shared/serverMode.js'
import { attachCrowdsourcedToCatalog } from '../cnPriceDb/crowdsourcedPriceProvider.js'
import { normalizeNameKey, resolveIconUrl } from '../stashValuation/priceProvider.js'
import { buildEnToZhNameMap, createValuationBatchContext, matchSingleItem } from '../stashValuation/valuator.js'

const LEAGUE_LIST_URL = 'https://www.pathofexile.com/api/leagues?type=main&realm=pc'
const LEAGUE_REQUEST_TIMEOUT_MS = 10_000
const USER_AGENT = 'PoeHelper/2.1 (Map Tracker)'

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function inferFrameType(event = {}) {
  const rarity = normalizeNameKey(event.rarity)
  const category = normalizeNameKey(event.category)
  if (rarity === 'unique' || rarity === '传奇' || rarity === '傳奇') return 3
  if (rarity === 'gem' || rarity === '宝石' || rarity === '寶石' || category.includes('gem') || category.includes('宝石') || category.includes('寶石')) return 4
  if (rarity === 'currency' || rarity === '通货' || rarity === '通貨') return 5
  if (rarity === 'divination card' || rarity === '命运卡' || rarity === '命運卡' || category.includes('divination')) return 6
  if (rarity === 'rare' || rarity === '稀有') return 2
  if (rarity === 'magic' || rarity === '魔法') return 1
  return 0
}

/**
 * 将自动入库记录转换为 valuator.js 可识别的标准化物品结构。
 */
export function trackedStashEventToValuationItem(event = {}) {
  const name = String(event.name || '').trim()
  const baseType = String(event.baseType || event.baseName || '').trim() || name
  const frameType = inferFrameType(event)
  const properties = []
  if (Number.isInteger(event.mapTier) && event.mapTier > 0) {
    properties.push({ name: 'Map Tier', values: [String(event.mapTier)] })
  }
  if (Number.isInteger(event.areaLevel) && event.areaLevel > 0) {
    properties.push({ name: 'Area Level', values: [String(event.areaLevel)] })
  }
  if (Number.isInteger(event.gemLevel) && event.gemLevel > 0) {
    properties.push({ name: 'Level', values: [String(event.gemLevel)] })
  }
  if (Number.isInteger(event.gemQuality) && event.gemQuality > 0) {
    properties.push({ name: 'Quality', values: [`+${event.gemQuality}%`] })
  }
  return {
    name: frameType === 3 ? name : (name !== baseType ? name : ''),
    baseType,
    typeLine: baseType || name,
    frameType,
    identified: event.isUnidentified !== true,
    corrupted: event.isCorrupted === true,
    replica: event.replica === true,
    maxLinks: Number.isInteger(event.maxLinks) ? event.maxLinks : 0,
    ilvl: Number.isInteger(event.itemLevel) ? event.itemLevel : 0,
    areaLevel: Number.isInteger(event.areaLevel) ? event.areaLevel : 0,
    stackSize: Math.max(1, Number(event.quantity) || 1),
    icon: String(event.icon || ''),
    descrText: String(event.descrText || ''),
    ...(Array.isArray(event.factions) ? { factions: event.factions } : {}),
    ...(Array.isArray(event.logbookMods) ? { logbookMods: event.logbookMods } : {}),
    properties,
    explicitMods: Array.isArray(event.explicitMods) ? event.explicitMods : []
  }
}

export function buildFallbackValuationKey(event = {}) {
  const nameKey = normalizeNameKey(event.name || event.baseType || 'unknown')
  const baseKey = normalizeNameKey(event.baseType || '')
  return baseKey && baseKey !== nameKey ? `item:${nameKey}:${baseKey}` : `item:${nameKey}`
}

/**
 * 使用指定价格目录为单条入库事件解析基础估价元信息（不处理用户覆盖，覆盖由聚合层统一应用）。
 */
export function resolveTrackedItemBaseValuation(event = {}, { catalog = null, enToZhMap = null, batchContext = null } = {}) {
  const rawName = String(event.name || event.baseType || '未知物品').trim()
  const rawBase = String(event.baseType || '').trim()
  const rawZhName = String(event.zhName || '').trim()
  const nameKey = normalizeNameKey(rawName)
  const baseKey = normalizeNameKey(rawBase)

  // 混沌石兜底（确保即使行情缓存尚未拉取完也能识别混沌石本位）
  if (nameKey === 'chaos orb' || baseKey === 'chaos orb' || rawName === '混沌石') {
    const isCnCatalog = catalog?.provider === 'cn-price-db'
    return {
      valuationKey: 'exact:chaos orb',
      displayName: isCnCatalog ? '混沌石' : 'Chaos Orb',
      zhName: rawZhName || '混沌石',
      displayVariant: '',
      category: 'currency',
      confidence: 'exact',
      lowConfidence: false,
      unitChaos: 1,
      icon: catalog?.indexes?.exactByName?.['chaos orb']?.icon
        ? resolveIconUrl(catalog.indexes.exactByName['chaos orb'].icon)
        : '',
      unpricedReason: ''
    }
  }

  if (catalog && (catalog.indexes || catalog.crowdsourcedByKey)) {
    const item = trackedStashEventToValuationItem(event)
    const matched = matchSingleItem(item, catalog, batchContext ? { batchContext } : null)
    const lookupZh = (candidateName, candidateBase) => {
      if (rawZhName) return rawZhName
      if (!(enToZhMap instanceof Map) || enToZhMap.size === 0) return ''
      return enToZhMap.get(normalizeNameKey(candidateName))
        || (candidateBase ? enToZhMap.get(normalizeNameKey(candidateBase)) : '')
        || ''
    }
    const displayName = matched.displayName || rawName
    const unitChaos = matched.matched && matched.entry ? (positiveFinite(matched.entry.chaosValue) || 0) : 0
    return {
      valuationKey: matched.valuationKey || buildFallbackValuationKey(event),
      displayName,
      zhName: lookupZh(displayName, rawBase),
      displayVariant: matched.displayVariant || '',
      category: matched.category || 'unpriced',
      confidence: matched.matched && unitChaos > 0 ? (matched.confidence || 'exact') : 'unpriced',
      lowConfidence: Boolean(matched.lowConfidence || matched.approximateMatch || matched.entry?.lowConfidence),
      unitChaos: unitChaos > 0 ? Number(unitChaos.toFixed(4)) : 0,
      icon: resolveIconUrl(matched.entry?.icon || ''),
      unpricedReason: matched.matched && unitChaos > 0 ? '' : (matched.unpricedReason || '暂无报价')
    }
  }

  // 国服预留或尚未拉取行情时的稳定标识（仍支持用户手动覆盖单价）
  return {
    valuationKey: buildFallbackValuationKey(event),
    displayName: rawName,
    zhName: rawZhName,
    displayVariant: rawBase && rawBase !== rawName ? rawBase : '',
    category: 'unpriced',
    confidence: 'unpriced',
    lowConfidence: false,
    unitChaos: 0,
    icon: '',
    unpricedReason: ''
  }
}

function selectLeague(adapter, league) {
  if (league !== adapter.league) {
    adapter.catalog = null
    adapter.lastError = ''
    adapter.refreshing = false
    adapter.league = league
  }
}

function buildBatchMemoKey(event = {}) {
  if (
    (Array.isArray(event.factions) && event.factions.length > 0)
    || (Array.isArray(event.logbookMods) && event.logbookMods.length > 0)
    || (Array.isArray(event.explicitMods) && event.explicitMods.length > 0)
  ) {
    return null
  }
  return [
    event.name || '',
    event.baseType || '',
    event.baseName || '',
    event.zhName || '',
    event.rarity || '',
    event.category || '',
    event.mapTier || '',
    event.areaLevel || '',
    event.gemLevel || '',
    event.gemQuality || '',
    event.maxLinks || '',
    event.itemLevel || '',
    event.isCorrupted === true ? '1' : '0',
    event.isUnidentified === true ? '1' : '0',
    event.replica === true ? '1' : '0',
    event.icon || '',
    event.descrText || ''
  ].join('\u001f')
}

// 仅在一次同步汇总或查询内复用。下一批重新读取本地报价、过期空项和翻译版本。
function createBatchDecorator(adapter) {
  const { catalog, crowdsourcedPriceProvider: crowd, serverId } = adapter
  const realm = crowd?.realm === 'international' ? 'international' : 'cn'
  const effectiveCatalog = attachCrowdsourcedToCatalog(
    catalog,
    realm === serverId ? crowd : null,
    adapter.league || catalog?.league || ''
  )
  const batchContext = effectiveCatalog && (effectiveCatalog.indexes || effectiveCatalog.crowdsourcedByKey)
    ? createValuationBatchContext(effectiveCatalog)
    : null
  const context = {
    catalog: effectiveCatalog,
    enToZhMap: adapter.getEnToZhMap?.() || null,
    batchContext
  }
  const memo = new Map()
  return (event = {}) => {
    const memoKey = buildBatchMemoKey(event)
    let valuation = memoKey !== null ? memo.get(memoKey) : undefined
    if (!valuation) {
      valuation = resolveTrackedItemBaseValuation(event, context)
      if (serverId === 'cn' && !valuation.unitChaos && !valuation.unpricedReason) {
        valuation.unpricedReason = '国服价格库暂无报价，可手动设置单价'
      }
      if (memoKey !== null) memo.set(memoKey, valuation)
    }
    return { ...event, ...valuation }
  }
}

/**
 * 国际服价格适配器：直接复用 poe.ninja 行情提供器与共享缓存。
 */
export class InternationalPoeNinjaPriceAdapter {
  constructor({
    priceProvider,
    crowdsourcedPriceProvider = null,
    localizationEntriesProvider = () => [],
    localizationRevisionProvider = () => '',
    fetchImpl = globalThis.fetch
  } = {}) {
    this.serverId = 'international'
    this.provider = 'poe.ninja'
    this.priceProvider = priceProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.localizationEntriesProvider = localizationEntriesProvider
    this.localizationRevisionProvider = localizationRevisionProvider
    this.fetchImpl = fetchImpl
    this.league = ''
    this.catalog = null
    this.refreshing = false
    this.lastError = ''
    this.cachedZhRevision = null
    this.cachedZhMap = new Map()
    this.cachedLeagues = []
  }

  getEnToZhMap() {
    const revision = String(this.localizationRevisionProvider?.() || '')
    if (this.cachedZhRevision !== revision) {
      this.cachedZhRevision = revision
      this.cachedZhMap = revision
        ? buildEnToZhNameMap(this.localizationEntriesProvider?.() || [])
        : new Map()
    }
    return this.cachedZhMap
  }

  getStatus() {
    return {
      serverId: this.serverId,
      provider: this.provider,
      available: true,
      reason: '',
      league: this.league || this.catalog?.league || '',
      updatedAt: this.catalog?.updatedAt || null,
      chaosPerDivine: positiveFinite(this.catalog?.chaosPerDivine) || 0,
      itemCount: Number(this.catalog?.stats?.totalEntries || 0),
      warnings: Array.isArray(this.catalog?.warnings) ? [...this.catalog.warnings] : [],
      refreshing: this.refreshing,
      lastError: this.lastError
    }
  }

  async loadCached(league = '') {
    const targetLeague = String(league || this.league || '').trim()
    if (!targetLeague || !this.priceProvider) return null
    selectLeague(this, targetLeague)
    const [cached] = await Promise.all([
      this.priceProvider.loadCachedCatalog(targetLeague).catch(() => null),
      this.crowdsourcedPriceProvider?.ensureDiskLoaded?.().catch(() => null)
    ])
    if (this.league !== targetLeague) return null
    if (cached) {
      this.catalog = cached
      this.lastError = ''
    }
    return cached
  }

  async refreshPrices({ league = '', force = false } = {}) {
    const targetLeague = String(league || this.league || '').trim()
    if (!targetLeague) {
      throw Object.assign(new Error('请先在刷图设置中选择国际服赛季，再刷新 poe.ninja 行情'), { code: 'CONFIGURATION_REQUIRED' })
    }
    if (!this.priceProvider) {
      throw new Error('国际服行情服务未初始化')
    }
    selectLeague(this, targetLeague)
    this.refreshing = true
    this.lastError = ''
    try {
      const [catalog] = await Promise.all([
        this.priceProvider.fetchLeaguePrices({ league: targetLeague, force }),
        this.crowdsourcedPriceProvider?.fetchSnapshot?.({ force: Boolean(force) }).catch(() => null)
      ])
      if (this.league === targetLeague) this.catalog = catalog
      return this.getStatus()
    } catch (error) {
      if (this.league === targetLeague) this.lastError = String(error?.message || '拉取 poe.ninja 行情失败')
      throw error
    } finally {
      if (this.league === targetLeague) this.refreshing = false
    }
  }

  async listLeagues() {
    if (typeof this.fetchImpl !== 'function') return this.cachedLeagues
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('请求超时')), LEAGUE_REQUEST_TIMEOUT_MS)
    timer.unref?.()
    try {
      const response = await this.fetchImpl(LEAGUE_LIST_URL, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: controller.signal
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const list = Array.isArray(payload) ? payload : (Array.isArray(payload?.leagues) ? payload.leagues : [])
      const leagues = list
        .map((entry) => ({
          id: String(entry?.id || entry?.name || '').trim(),
          name: String(entry?.id || entry?.name || '').trim()
        }))
        .filter((entry) => entry.id && !/ssf|ruthless/i.test(entry.id))
      if (leagues.length > 0) this.cachedLeagues = leagues
      return this.cachedLeagues
    } catch {
      return this.cachedLeagues.length > 0
        ? this.cachedLeagues
        : [{ id: 'Standard', name: 'Standard' }, { id: 'Hardcore', name: 'Hardcore' }]
    } finally {
      clearTimeout(timer)
    }
  }

  createEventDecorator() {
    return createBatchDecorator(this)
  }

  decorateEvent(event = {}) {
    return this.createEventDecorator()(event)
  }
}

/**
 * 国服价格库适配器：复用共享 CnPriceDbProvider，保持与国际服一致的 5 方法契约。
 */
export class CnPriceDbAdapter {
  constructor({
    priceProvider,
    crowdsourcedPriceProvider = null,
    getLeagues = () => [],
    getFallbackDcRate = () => 0
  } = {}) {
    this.serverId = 'cn'
    this.provider = 'cn-price-db'
    this.priceProvider = priceProvider
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.getLeagues = typeof getLeagues === 'function' ? getLeagues : () => []
    this.getFallbackDcRate = typeof getFallbackDcRate === 'function' ? getFallbackDcRate : () => 0
    this.league = ''
    this.catalog = null
    this.refreshing = false
    this.lastError = ''
  }

  getStatus() {
    const stats = this.catalog?.stats || {}
    const totalEntries = Number(stats.totalEntries) || (
      (Number(stats.exactCount) || 0) +
      (Number(stats.uniqueEntryCount) || 0) +
      (Number(stats.gemEntryCount) || 0) +
      (Number(stats.mapEntryCount) || 0) +
      (Number(stats.clusterEntryCount) || 0)
    )
    const activeLeague = this.league || this.catalog?.league || ''
    const catalogRate = positiveFinite(this.catalog?.chaosPerDivine) || 0
    const fallbackRate = !catalogRate ? (positiveFinite(this.getFallbackDcRate(activeLeague)) || 0) : 0
    return {
      serverId: this.serverId,
      provider: this.provider,
      available: true,
      reason: this.catalog?.isolatedLeague
        ? '当前为永久/特殊区，不套用挑战赛季通货行情，将自动尝试本服汇率或按物品单价计价'
        : '',
      league: activeLeague,
      updatedAt: this.catalog?.updatedAt || null,
      chaosPerDivine: catalogRate || fallbackRate,
      itemCount: totalEntries,
      warnings: Array.isArray(this.catalog?.warnings) ? [...this.catalog.warnings] : [],
      refreshing: this.refreshing,
      lastError: this.lastError
    }
  }

  async _resolveTargetLeague(league = '') {
    const explicit = String(league || this.league || '').trim()
    if (explicit) return explicit
    const list = await Promise.resolve(this.getLeagues()).catch(() => [])
    if (Array.isArray(list) && list.length > 0) {
      const first = list[0]
      const id = String(typeof first === 'string' ? first : (first?.id || first?.name || '')).trim()
      if (id) return id
    }
    return ''
  }

  async loadCached(league = '') {
    const targetLeague = await this._resolveTargetLeague(league)
    if (!this.priceProvider) return null
    selectLeague(this, targetLeague)
    const [cached] = await Promise.all([
      this.priceProvider.loadCachedCatalog(targetLeague).catch(() => null),
      this.crowdsourcedPriceProvider?.ensureDiskLoaded?.().catch(() => null)
    ])
    if (this.league !== targetLeague) return null
    if (cached) {
      this.catalog = cached
      this.lastError = ''
    }
    return cached
  }

  async refreshPrices({ league = '', force = false } = {}) {
    const targetLeague = await this._resolveTargetLeague(league)
    if (!this.priceProvider) {
      throw new Error('国服价格库服务未初始化')
    }
    selectLeague(this, targetLeague)
    this.refreshing = true
    this.lastError = ''
    try {
      const [catalog] = await Promise.all([
        this.priceProvider.fetchLeaguePrices({ league: targetLeague, force }),
        this.crowdsourcedPriceProvider?.fetchSnapshot?.({ force: Boolean(force) }).catch(() => null)
      ])
      if (this.league === targetLeague) this.catalog = catalog
      return this.getStatus()
    } catch (error) {
      if (this.league === targetLeague) this.lastError = String(error?.message || '拉取国服价格库行情失败')
      throw error
    } finally {
      if (this.league === targetLeague) this.refreshing = false
    }
  }

  async listLeagues() {
    const seen = new Set()
    const merged = []
    const push = (item) => {
      const id = String(typeof item === 'string' ? item : (item?.id || item?.name || '')).trim()
      if (!id || seen.has(id)) return
      seen.add(id)
      merged.push({ id, name: String(typeof item === 'string' ? item : (item?.name || id)).trim() || id })
    }
    for (const entry of (await Promise.resolve(this.getLeagues()).catch(() => [])) || []) push(entry)
    for (const entry of this.priceProvider?.listSnapshotLeagues?.() || []) push(entry)
    if (this.league) push(this.league)
    return merged
  }

  createEventDecorator() {
    return createBatchDecorator(this)
  }

  decorateEvent(event = {}) {
    return this.createEventDecorator()(event)
  }
}

/**
 * 国服价格适配器预留位（无价格库注入时的降级占位实现）。
 */
export class CnPlaceholderPriceAdapter {
  constructor() {
    this.serverId = 'cn'
    this.provider = 'cn-placeholder'
    this.league = ''
  }

  getStatus() {
    return {
      serverId: this.serverId,
      provider: this.provider,
      available: false,
      reason: '国服行情源暂不可用，当前可手动设置物品单价以统计收益',
      league: this.league,
      updatedAt: null,
      chaosPerDivine: 0,
      itemCount: 0,
      warnings: [],
      refreshing: false,
      lastError: ''
    }
  }

  async loadCached() {
    return null
  }

  async refreshPrices() {
    return this.getStatus()
  }

  async listLeagues() {
    return []
  }

  decorateEvent(event = {}) {
    const valuation = resolveTrackedItemBaseValuation(event, { catalog: null, enToZhMap: null })
    return {
      ...event,
      ...valuation,
      unpricedReason: valuation.unitChaos > 0 ? '' : '国服行情接口预留中，可手动设置单价'
    }
  }
}

export function createMapTrackerPriceAdapter({
  server = getServer('cn'),
  priceProvider = null,
  crowdsourcedPriceProvider = null,
  getLeagues = () => [],
  getFallbackDcRate = () => 0,
  localizationEntriesProvider = () => [],
  localizationRevisionProvider = () => '',
  fetchImpl = globalThis.fetch
} = {}) {
  const resolved = getServer(server?.id || server || 'cn')
  if (resolved.id === 'international') {
    return new InternationalPoeNinjaPriceAdapter({
      priceProvider,
      crowdsourcedPriceProvider,
      localizationEntriesProvider,
      localizationRevisionProvider,
      fetchImpl
    })
  }
  if (priceProvider) {
    return new CnPriceDbAdapter({
      priceProvider,
      crowdsourcedPriceProvider,
      getLeagues,
      getFallbackDcRate
    })
  }
  return new CnPlaceholderPriceAdapter()
}
