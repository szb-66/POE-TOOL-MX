import { randomUUID } from 'node:crypto'
import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague, isSsfLeague } from '../../../shared/leagueScope.js'
import { parseBaseItemKey } from '../../../shared/stashValuation.js'
import { FEEDBACK_CONFIG, feedbackApiUrl, isDailyUsageConfigured } from '../feedback/config.js'
import { CHAOS_ERROR_CODES } from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import {
  buildCleanBaseTradeQuery,
  resolveTradeStatusOption,
  summarizeMarketListings,
  waitWithAbort
} from '../valuableBases/marketPricing.js'
import {
  INHERENTLY_CORRUPTED_UNID_KEYS,
  INHERENTLY_CORRUPTED_UNIQUE_KEYS,
  stripDisplayQualifier
} from '../bossProfit/service.js'

export const DEFAULT_INITIAL_DELAY_MS = 2 * 60 * 1000
export const DEFAULT_POLL_INTERVAL_MS = 15 * 60 * 1000
export const DEFAULT_RATE_LIMIT_BACKOFF_MS = 30 * 60 * 1000
export const DEFAULT_USER_IDLE_THRESHOLD_MS = 15 * 1000
export const DEFAULT_USER_BUSY_RETRY_MS = 60 * 1000
export const DEFAULT_MIN_POLL_INTERVAL_MS = 60 * 1000
export const DEFAULT_MAX_POLL_INTERVAL_MS = 60 * 60 * 1000
export const DEFAULT_MAX_TASKS = 2
export const DEFAULT_INTER_TASK_DELAY_MS = 1500
const DEFAULT_REQUEST_TIMEOUT_MS = 15 * 1000

export const SUPPORTED_PRICE_TASK_KINDS = Object.freeze([
  'unidentified_unique',
  'special_unique',
  'unique',
  'unique_map',
  'map',
  'gem',
  'beast',
  'exact',
  'base'
])

export const SUPPORTED_PRICE_TASK_STRATEGIES = Object.freeze([
  'trade_unidentified',
  'trade_special',
  'catalog_gem_lv1',
  'catalog_unique',
  'unique_map',
  'map_t17',
  'beast',
  'catalog_exact',
  'base_type',
  'gem_variant',
  'blighted_map',
  'logbook',
  'sanctum_tome',
  'unique_6l'
])

const GEM_VARIANT_DISCRIMINATORS = new Set(['alt_x', 'alt_y', 'alt_z'])

const THREAD_OF_HOPE_RING_STAT_ID = 'explicit.stat_3642528642'
const THREAD_OF_HOPE_MASSIVE_OPTION = 5
const ALLOWED_REPORT_STATUSES = new Set(['ok', 'empty', 'rate_limited', 'error'])

function positiveNumber(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function nullableFinite(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

/**
 * 按后端 `price-tasks/claim` 下发的 `querySpec` 构造官方市集查询载荷。
 * 与 `BossProfitService` 同口径：严格附带 `price: 'chaos_divine'` 与 `collapse: 'true'`，
 * 并按 strategy 精确区分门票、T17 梦魇地图、传奇地图、未鉴定盲盒、希望之线特例、Lv1 强辅、普通暗金与已捕获野兽。
 */
export function buildTaskTradeQuery(task, { serverId = 'cn' } = {}) {
  const spec = task?.querySpec && typeof task.querySpec === 'object' ? task.querySpec : {}
  const strategy = String(spec.strategy || '').trim() || 'catalog_exact'
  const isCn = serverId === 'cn'

  const rawName = isCn
    ? (spec.nameZh || task?.nameZh || spec.nameEn || task?.nameEn || '')
    : (spec.nameEn || task?.nameEn || spec.nameZh || task?.nameZh || '')
  const queryName = stripDisplayQualifier(rawName)
  const queryType = String(isCn ? (spec.typeZh || '') : (spec.typeEn || '')).trim()

  const filters = {
    trade_filters: {
      filters: {
        collapse: { option: 'true' },
        price: { option: 'chaos_divine' }
      }
    }
  }
  const stats = [{ type: 'and', filters: [] }]
  const query = {
    status: { option: resolveTradeStatusOption(serverId) },
    stats
  }

  if (strategy === 'base_type') {
    const parsedKey = parseBaseItemKey(task?.itemKey)
    const rawInfluences = Array.isArray(spec.influences)
      ? spec.influences
      : (spec.influence ? [spec.influence] : (parsedKey?.influences || []))
    const minIlvl = positiveNumber(spec.ilvlMin ?? spec.minIlvl ?? spec.itemLevel) ?? parsedKey?.minIlvl ?? 0
    const maxIlvl = positiveNumber(spec.ilvlMax ?? spec.maxIlvl)
    return buildCleanBaseTradeQuery({
      typeZh: String(spec.typeZh || spec.baseTypeCn || spec.nameZh || task?.nameZh || '').trim(),
      typeEn: String(spec.typeEn || spec.baseTypeEn || spec.nameEn || task?.nameEn || '').trim(),
      minIlvl,
      maxIlvl,
      influences: rawInfluences,
      serverId
    })
  }

  if (strategy === 'trade_unidentified') {
    if (!queryName) return null
    query.name = queryName
    if (queryType) query.type = queryType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    const taskItemKey = String(task?.itemKey || '').trim()
    const isInherentlyCorrupted = spec.corrupted === true
      || INHERENTLY_CORRUPTED_UNID_KEYS.has(taskItemKey)
    const misc = {
      identified: { option: spec.identified === true ? 'true' : 'false' },
      corrupted: { option: isInherentlyCorrupted ? 'true' : 'false' }
    }
    if (positiveNumber(spec.ilvlMin) || positiveNumber(spec.ilvlMax)) {
      misc.ilvl = {
        ...(positiveNumber(spec.ilvlMin) ? { min: Math.trunc(Number(spec.ilvlMin)) } : {}),
        ...(positiveNumber(spec.ilvlMax) ? { max: Math.trunc(Number(spec.ilvlMax)) } : {})
      }
    }
    filters.misc_filters = { filters: misc }
  } else if (strategy === 'trade_special') {
    if (!queryName) return null
    query.name = queryName
    if (queryType) query.type = queryType
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.misc_filters = {
      filters: {
        identified: { option: spec.identified === false ? 'false' : 'true' },
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
    const variant = String(spec.variant || '').trim().toLowerCase()
    if (variant === 'massive') {
      query.stats = [{
        type: 'and',
        filters: [{
          id: THREAD_OF_HOPE_RING_STAT_ID,
          value: { option: THREAD_OF_HOPE_MASSIVE_OPTION },
          disabled: false
        }]
      }]
    } else if (variant === 'non-massive') {
      query.stats = [
        { type: 'and', filters: [] },
        {
          type: 'not',
          filters: [{
            id: THREAD_OF_HOPE_RING_STAT_ID,
            value: { option: THREAD_OF_HOPE_MASSIVE_OPTION },
            disabled: false
          }]
        }
      ]
    }
  } else if (strategy === 'catalog_gem_lv1') {
    const gemType = queryType || queryName
    if (!gemType) return null
    query.type = gemType
    const gemLevel = positiveNumber(spec.gemLevel) ? Math.trunc(Number(spec.gemLevel)) : 1
    filters.misc_filters = {
      filters: {
        gem_level: { min: gemLevel, max: gemLevel },
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'gem_variant') {
    const discriminator = String(spec.discriminator || '').trim()
    const isTransfigured = GEM_VARIANT_DISCRIMINATORS.has(discriminator)
    const gemType = isTransfigured ? queryType : (queryType || queryName)
    if (!gemType) return null
    query.type = isTransfigured
      ? { option: gemType, discriminator }
      : gemType
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'gem' } } }
    const misc = {
      corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
    }
    if (positiveNumber(spec.gemLevel)) {
      const gemLevel = Math.trunc(Number(spec.gemLevel))
      misc.gem_level = { min: gemLevel, max: gemLevel }
    }
    if (positiveNumber(spec.gemQuality)) {
      misc.quality = { min: Math.trunc(Number(spec.gemQuality)) }
    }
    filters.misc_filters = { filters: misc }
  } else if (strategy === 'blighted_map') {
    // 3.30 菌潮地图严禁传 query.type，仅按 category: 'map' + map_tier + map_blighted / map_uberblighted 查询
    const tier = positiveNumber(spec.mapTier) ? Math.trunc(Number(spec.mapTier)) : null
    if (!tier) return null
    const blightType = String(spec.blightType || '').trim().toLowerCase()
    const isUberBlighted = blightType === 'blight-ravaged' || blightType === 'uberblighted'
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'map' } } }
    filters.map_filters = {
      filters: {
        map_tier: { min: tier, max: tier },
        ...(isUberBlighted
          ? { map_uberblighted: { option: 'true' } }
          : { map_blighted: { option: 'true' } })
      }
    }
    filters.misc_filters = {
      filters: {
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'logbook') {
    const logbookType = queryType || (isCn ? '先祖秘藏日志' : 'Expedition Logbook')
    const factionStatId = String(spec.factionStatId || '').trim()
    if (!logbookType || !factionStatId) return null
    query.type = logbookType
    query.stats = [{
      type: 'and',
      filters: [{ id: factionStatId, disabled: false }]
    }]
    const areaLevelMin = positiveNumber(spec.areaLevelMin) ? Math.trunc(Number(spec.areaLevelMin)) : 83
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'logbook' } } }
    filters.map_filters = { filters: { area_level: { min: areaLevelMin } } }
    filters.misc_filters = {
      filters: {
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'sanctum_tome') {
    const tomeType = queryType || queryName || (isCn ? '禁域典籍' : 'Forbidden Tome')
    if (!tomeType) return null
    query.type = tomeType
    const areaLevelMin = positiveNumber(spec.areaLevelMin) ? Math.trunc(Number(spec.areaLevelMin)) : 83
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'sanctum.research' } } }
    filters.map_filters = { filters: { area_level: { min: areaLevelMin } } }
    filters.misc_filters = {
      filters: {
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'unique_6l') {
    if (!queryName) return null
    query.name = queryName
    if (queryType) query.type = queryType
    const linksMin = positiveNumber(spec.linksMin) ? Math.trunc(Number(spec.linksMin)) : 6
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.socket_filters = { filters: { links: { min: linksMin } } }
    filters.misc_filters = {
      filters: {
        corrupted: { option: spec.corrupted === true ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'catalog_unique') {
    if (!queryName) return null
    query.name = queryName
    if (queryType) query.type = queryType
    const taskItemKey = String(task?.itemKey || '').trim()
    const isInherentlyCorrupted = spec.corrupted === true
      || INHERENTLY_CORRUPTED_UNIQUE_KEYS.has(taskItemKey)
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    filters.misc_filters = {
      filters: {
        corrupted: { option: isInherentlyCorrupted ? 'true' : 'false' }
      }
    }
  } else if (strategy === 'unique_map') {
    if (!queryName) return null
    query.name = queryName
    filters.type_filters = { filters: { rarity: { option: 'unique' } } }
    if (spec.corrupted === false || spec.corrupted === true) {
      filters.misc_filters = { filters: { corrupted: { option: spec.corrupted ? 'true' : 'false' } } }
    }
  } else if (strategy === 'map_t17') {
    // 3.30 梦魇地图无 Map Tier 属性，严禁附加 map_tier=17
    query.type = queryType || (isCn ? '梦魇地图' : 'Nightmare Map')
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'map' } } }
    filters.misc_filters = { filters: { corrupted: { option: spec.corrupted === true ? 'true' : 'false' } } }
  } else if (strategy === 'beast') {
    // 已捕获野兽在官方市集仅按 type + category: 'monster.beast' 查询，绝不发 query.name 或 rarity
    const beastType = queryType || queryName
    if (!beastType) return null
    query.type = beastType
    filters.type_filters = { filters: { category: { option: spec.tradeCategory || 'monster.beast' } } }
    if (positiveNumber(spec.ilvlMin) || positiveNumber(spec.ilvlMax)) {
      filters.misc_filters = {
        filters: {
          ilvl: {
            ...(positiveNumber(spec.ilvlMin) ? { min: Math.trunc(Number(spec.ilvlMin)) } : {}),
            ...(positiveNumber(spec.ilvlMax) ? { max: Math.trunc(Number(spec.ilvlMax)) } : {})
          }
        }
      }
    }
  } else {
    // catalog_exact 及默认标准品
    const exactType = queryType || queryName
    if (!exactType) return null
    query.type = exactType
    if (spec.tradeCategory) {
      filters.type_filters = { filters: { category: { option: String(spec.tradeCategory) } } }
    }
  }

  query.filters = filters
  return { query, sort: { price: 'asc' } }
}

function analyzeDistinctSellerPrices(rawEntries = [], { accountName = '', chaosPerDivine = 0 } = {}) {
  const selfLower = String(accountName || '').trim().toLowerCase()
  const rate = positiveNumber(chaosPerDivine)
  const seenSellers = new Set()
  const prices = []
  let skippedDivineBecauseNoRate = 0

  for (const entry of rawEntries || []) {
    const price = entry?.listing?.price
    const amount = positiveNumber(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    if (!amount || !currency) continue
    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '').trim()
    if (selfLower && sellerAccount && sellerAccount.toLowerCase() === selfLower) continue
    const sellerKey = (sellerAccount || String(account.lastCharacterName || '').trim() || String(entry?.id || '')).toLowerCase()
    if (!sellerKey || seenSellers.has(sellerKey)) continue
    seenSellers.add(sellerKey)

    if (currency === 'divine') {
      if (!rate) {
        skippedDivineBecauseNoRate += 1
        continue
      }
      const chaos = amount * rate
      if (chaos > 0) {
        prices.push(Number(chaos.toFixed(2)))
      }
    } else if (currency === 'chaos') {
      prices.push(Number(amount.toFixed(2)))
    }
  }
  return {
    prices: prices.sort((a, b) => a - b).slice(0, 10),
    skippedDivineBecauseNoRate,
    totalObservedSellers: prices.length + skippedDivineBecauseNoRate
  }
}

/**
 * 汇总官方市集挂单为严格脱敏的价格观测结果（绝不包含卖家账号名、角色名、私聊文本或任何 Cookie/Token）。
 */
export function summarizeTaskListings(rawEntries = [], {
  accountName = '',
  chaosPerDivine = 0,
  total = 0,
  tradeUrl = '',
  nowMs = Date.now()
} = {}) {
  const summary = summarizeMarketListings(rawEntries, {
    accountName,
    chaosPerDivine,
    total,
    tradeUrl
  })
  const {
    prices: samplePricesChaos,
    skippedDivineBecauseNoRate
  } = analyzeDistinctSellerPrices(rawEntries, {
    accountName,
    chaosPerDivine
  })

  const rate = positiveNumber(chaosPerDivine)
  const fetchedAt = new Date(nowMs).toISOString()

  // 严格防污染守卫：查询结果中存在神圣石标价挂单且仍无有效 D:C 汇率时，
  // 严禁忽略神圣石挂单仅拿残余低价混沌石算均价污染共享库，也严禁误报为 empty 触发无货退避。
  if (skippedDivineBecauseNoRate > 0 && !rate) {
    return {
      status: 'error',
      errorReason: 'missing_dc_rate',
      skippedDivineBecauseNoRate,
      priceChaos: null,
      priceDivine: null,
      chaosPerDivine: null,
      sellerCount: null,
      listingCount: Number(summary.totalListings) || null,
      samplePricesChaos: null,
      currency: null,
      icon: summary.icon || '',
      fetchedAt
    }
  }

  const priceChaos = positiveNumber(summary.medianChaos)
    ?? (positiveNumber(summary.medianDivine) && rate
      ? Number((summary.medianDivine * rate).toFixed(2))
      : null)
  const priceDivine = priceChaos && rate
    ? Number((priceChaos / rate).toFixed(4))
    : (positiveNumber(summary.medianDivine) ?? null)

  const sellerCount = samplePricesChaos.length
  const listingCount = Number(summary.totalListings) || sellerCount

  return {
    status: priceChaos && sellerCount > 0 ? 'ok' : 'empty',
    priceChaos: priceChaos ? Number(priceChaos.toFixed(2)) : null,
    priceDivine,
    chaosPerDivine: rate ? Number(rate.toFixed(2)) : null,
    sellerCount,
    listingCount,
    samplePricesChaos: samplePricesChaos.length ? samplePricesChaos : null,
    currency: summary.dominantCurrency || (priceChaos ? 'chaos' : null),
    icon: summary.icon || '',
    fetchedAt
  }
}

/**
 * 严格白名单清洗 report 单条结果，确保绝不夹带任何敏感或非协议字段。
 */
function sanitizeReportItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const itemKey = String(raw.itemKey || '').trim()
  const status = String(raw.status || '').trim()
  if (!itemKey || !ALLOWED_REPORT_STATUSES.has(status)) return null

  const leaseId = raw.leaseId != null && String(raw.leaseId).trim()
    ? String(raw.leaseId).trim()
    : null
  const samplePrices = Array.isArray(raw.samplePricesChaos)
    ? raw.samplePricesChaos.map((v) => positiveNumber(v)).filter(Boolean).slice(0, 10)
    : null

  return {
    leaseId,
    itemKey,
    status,
    priceChaos: positiveNumber(raw.priceChaos),
    priceDivine: positiveNumber(raw.priceDivine),
    chaosPerDivine: positiveNumber(raw.chaosPerDivine),
    sellerCount: nullableFinite(raw.sellerCount),
    listingCount: nullableFinite(raw.listingCount),
    samplePricesChaos: samplePrices && samplePrices.length ? samplePrices : null,
    currency: raw.currency ? String(raw.currency).trim() : null,
    fetchedAt: raw.fetchedAt ? String(raw.fetchedAt).trim() : null
  }
}

/**
 * 本机静默众包维护调度器：
 * - 仅在打包正式版（或单测显式启用）、网络在线且本机存在有效市集登录态时低频运行；
 * - POESESSID / Cookie 永远只留在本机 tradeClient，绝不发送给 api.poetool.cn；
 * - 用户手动查价/核价永远绝对优先：一旦检测到前台查价活动立即跳过或中止当前后台查询；
 * - 遇 429 立即上报 rate_limited 释放租约并静默退避 30 分钟，绝不打扰用户。
 */
export class PriceTaskRunner {
  constructor({
    server = getServer('cn'),
    config = FEEDBACK_CONFIG,
    cloudClient = null,
    feedbackAuth = null,
    tradeClient = null,
    tradeAuth = null,
    crowdsourcedPriceProvider = null,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    bossProfitService = null,
    getLeague = null,
    getChaosPerDivine = null,
    isOnline = () => true,
    isUserBusy = null,
    appVersion = '',
    runtimeMode = 'development',
    enabledOverride = null,
    deviceId = '',
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    scheduler = globalThis,
    waitImpl = waitWithAbort,
    initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
    defaultPollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    minPollIntervalMs = DEFAULT_MIN_POLL_INTERVAL_MS,
    maxPollIntervalMs = DEFAULT_MAX_POLL_INTERVAL_MS,
    rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
    userIdleThresholdMs = DEFAULT_USER_IDLE_THRESHOLD_MS,
    userBusyRetryMs = DEFAULT_USER_BUSY_RETRY_MS,
    interTaskDelayMs = DEFAULT_INTER_TASK_DELAY_MS,
    maxAutoPaceWaitMs = 12_000,
    maxTasks = DEFAULT_MAX_TASKS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  } = {}) {
    this.server = getServer(server?.id || 'cn')
    this.realm = this.server.id === 'international' ? 'international' : 'cn'
    this.config = config
    this.cloudClient = cloudClient
    this.feedbackAuth = feedbackAuth
    this.tradeClient = tradeClient
    this.tradeAuth = tradeAuth
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.bossProfitService = bossProfitService
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.getChaosPerDivine = typeof getChaosPerDivine === 'function' ? getChaosPerDivine : null
    this.isOnline = typeof isOnline === 'function' ? isOnline : () => true
    this.isUserBusyPredicate = typeof isUserBusy === 'function' ? isUserBusy : null
    this.appVersion = String(appVersion || '')
    this.runtimeMode = runtimeMode
    this.enabledOverride = enabledOverride
    this.explicitDeviceId = String(deviceId || '').trim()
    this.fallbackDeviceId = randomUUID()
    this.fetch = fetchImpl
    this.now = now
    this.scheduler = scheduler
    this.waitImpl = waitImpl

    this.initialDelayMs = Math.max(0, Number(initialDelayMs) || 0)
    this.defaultPollIntervalMs = Math.max(1000, Number(defaultPollIntervalMs) || DEFAULT_POLL_INTERVAL_MS)
    this.minPollIntervalMs = Math.max(0, Number(minPollIntervalMs) || 0)
    this.maxPollIntervalMs = Math.max(this.minPollIntervalMs, Number(maxPollIntervalMs) || DEFAULT_MAX_POLL_INTERVAL_MS)
    this.rateLimitBackoffMs = Math.max(1000, Number(rateLimitBackoffMs) || DEFAULT_RATE_LIMIT_BACKOFF_MS)
    this.userIdleThresholdMs = Math.max(0, Number(userIdleThresholdMs) || 0)
    this.userBusyRetryMs = Math.max(1000, Number(userBusyRetryMs) || DEFAULT_USER_BUSY_RETRY_MS)
    this.interTaskDelayMs = Math.max(0, Number(interTaskDelayMs) || 0)
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.maxTasks = Math.min(2, Math.max(1, Math.trunc(Number(maxTasks) || DEFAULT_MAX_TASKS)))
    this.requestTimeoutMs = Math.max(1000, Number(requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS)

    this.started = false
    this.stopped = false
    this.pollTimer = null
    this.activeController = null
    this.activeCycle = null
    this.rateLimitedUntilMs = 0
    this.foregroundUnsub = null
  }

  isEnabled() {
    if (this.stopped) return false
    if (this.enabledOverride === false) return false
    const allowedRuntime = this.enabledOverride === true || this.runtimeMode === 'packaged'
    return allowedRuntime && isDailyUsageConfigured(this.config)
  }

  isUserCurrentlyBusy() {
    if (this.isUserBusyPredicate?.() === true) return true
    if (this.tradeClient?.isForegroundBusy?.() === true) return true
    const sinceFg = this.tradeClient?.msSinceForegroundActivity?.()
    if (Number.isFinite(sinceFg) && sinceFg < this.userIdleThresholdMs) return true
    return false
  }

  hasValidLocalTradeSession() {
    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      return false
    }
    const status = this.tradeAuth?.getStatus?.() || {}
    return Boolean(status.authenticated)
  }

  resolveLeague() {
    const injected = String(this.getLeague?.(this.realm) || '').trim()
    if (injected) return injected
    const authLeague = String(this.tradeAuth?.getStatus?.()?.league || '').trim()
    return authLeague
  }

  async resolveChaosPerDivine(league, { signal } = {}) {
    const cleanLeague = String(league || '').trim()
    if (!cleanLeague) return 0

    // 1. 优先读取注入的 getChaosPerDivine（兼容同步内存缓存与异步轻拉实现）
    if (typeof this.getChaosPerDivine === 'function') {
      try {
        const direct = positiveNumber(await this.getChaosPerDivine(cleanLeague, { signal }))
        if (direct) return direct
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
      }
    }

    if (signal?.aborted) {
      throw signal.reason || new DOMException('已取消', 'AbortError')
    }

    // 国服永久/专家/无情等隔离赛季严禁套用挑战赛季公共汇率
    if (this.realm === 'cn' && isChallengeCurrencyIsolatedLeague(cleanLeague)) {
      return 0
    }

    // 2. 内存尚无有效汇率时，按区服轻拉一次实时 D:C 汇率（优先本服主行情源，其次众包共享快照）
    if (this.realm === 'cn') {
      if (this.cnPriceDbProvider) {
        const cachedRate = positiveNumber(
          this.cnPriceDbProvider.getCachedCurrencySummarySync?.(cleanLeague)?.divineChaosRate
          ?? this.cnPriceDbProvider.getCachedCatalogSync?.(cleanLeague)?.chaosPerDivine
        )
        if (cachedRate) return cachedRate
        try {
          if (typeof this.cnPriceDbProvider.fetchCurrencySummary === 'function') {
            const summary = await this.cnPriceDbProvider.fetchCurrencySummary({
              league: cleanLeague,
              force: false,
              signal
            })
            const fetchedRate = !summary?.isolated ? positiveNumber(summary?.divineChaosRate) : null
            if (fetchedRate) return fetchedRate
          } else if (typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
            const catalog = await this.cnPriceDbProvider.fetchLeaguePrices({
              league: cleanLeague,
              force: false,
              signal
            })
            const fetchedRate = !catalog?.isolatedLeague ? positiveNumber(catalog?.chaosPerDivine) : null
            if (fetchedRate) return fetchedRate
          }
        } catch (error) {
          if (signal?.aborted || error?.name === 'AbortError') throw error
        }
      }
    } else if (this.poeNinjaPriceProvider) {
      const syncRate = positiveNumber(this.poeNinjaPriceProvider.getCachedCatalogSync?.(cleanLeague)?.chaosPerDivine)
      if (syncRate) return syncRate
      try {
        if (typeof this.poeNinjaPriceProvider.loadCachedCatalog === 'function') {
          const diskCatalog = await this.poeNinjaPriceProvider.loadCachedCatalog(cleanLeague)
          const diskRate = positiveNumber(diskCatalog?.chaosPerDivine)
          if (diskRate) return diskRate
        }
        if (typeof this.poeNinjaPriceProvider.fetchDivineChaosRate === 'function') {
          const rate = positiveNumber(await this.poeNinjaPriceProvider.fetchDivineChaosRate({
            league: cleanLeague,
            force: false,
            signal
          }))
          if (rate) return rate
        } else if (typeof this.poeNinjaPriceProvider.fetchLeaguePrices === 'function') {
          const catalog = await this.poeNinjaPriceProvider.fetchLeaguePrices({
            league: cleanLeague,
            force: false,
            signal
          })
          const rate = positiveNumber(catalog?.chaosPerDivine)
          if (rate) return rate
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
      }
    }

    if (signal?.aborted) {
      throw signal.reason || new DOMException('已取消', 'AbortError')
    }

    if (this.crowdsourcedPriceProvider) {
      const syncCrowdRate = positiveNumber(
        this.crowdsourcedPriceProvider.getCachedLeagueItemsSync?.(cleanLeague)?.chaosPerDivine
      )
      if (syncCrowdRate) return syncCrowdRate
      if (typeof this.crowdsourcedPriceProvider.fetchLeagueItems === 'function') {
        try {
          const crowd = await this.crowdsourcedPriceProvider.fetchLeagueItems({
            league: cleanLeague,
            force: false,
            signal
          })
          const crowdRate = positiveNumber(crowd?.chaosPerDivine)
          if (crowdRate) return crowdRate
        } catch (error) {
          if (signal?.aborted || error?.name === 'AbortError') throw error
        }
      }
    }

    return 0
  }

  async resolveDeviceId() {
    if (this.explicitDeviceId) return this.explicitDeviceId
    if (this.feedbackAuth && typeof this.feedbackAuth.getSession === 'function') {
      try {
        const session = await this.feedbackAuth.getSession()
        if (session?.uid) return String(session.uid)
      } catch {
        // 回退进程级随机匿名 ID
      }
    }
    return this.fallbackDeviceId
  }

  start() {
    if (this.started || this.stopped) return false
    if (!this.isEnabled()) return false
    this.started = true
    if (typeof this.tradeClient?.onForegroundActivity === 'function' && !this.foregroundUnsub) {
      this.foregroundUnsub = this.tradeClient.onForegroundActivity(() => {
        this.abortActiveCycle('user_priority')
      })
    }
    this._scheduleNext(this.initialDelayMs)
    return true
  }

  stop() {
    this.stopped = true
    this.started = false
    if (this.pollTimer !== null) {
      this.scheduler.clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    this.abortActiveCycle('stopped')
    try {
      this.foregroundUnsub?.()
    } catch {
      // ignore
    }
    this.foregroundUnsub = null
  }

  abortActiveCycle(reason = 'aborted') {
    if (!this.activeController) return false
    const controller = this.activeController
    this.activeController = null
    try {
      controller.abort(new DOMException(String(reason), 'AbortError'))
    } catch {
      // ignore
    }
    return true
  }

  _scheduleNext(delayMs) {
    if (!this.started || this.stopped) return
    if (this.pollTimer !== null) {
      this.scheduler.clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    const safeDelay = Math.max(0, Math.round(Number(delayMs) || 0))
    this.pollTimer = this.scheduler.setTimeout(() => {
      this.pollTimer = null
      if (!this.started || this.stopped) return
      void this.runOnce().then(
        (result) => {
          if (this.started && !this.stopped) {
            this._scheduleNext(result?.nextDelayMs ?? this.defaultPollIntervalMs)
          }
        },
        () => {
          if (this.started && !this.stopped) {
            this._scheduleNext(this.defaultPollIntervalMs)
          }
        }
      )
    }, safeDelay)
    this.pollTimer?.unref?.()
  }

  async _postCloud(pathname, body) {
    if (this.cloudClient && typeof this.cloudClient.request === 'function') {
      return await this.cloudClient.request(pathname, {
        method: 'POST',
        body,
        timeoutMs: this.requestTimeoutMs
      })
    }
    if (!this.feedbackAuth || typeof this.feedbackAuth.getSession !== 'function') {
      throw new Error('缺少反馈云端身份客户端')
    }
    let session = await this.feedbackAuth.getSession()
    const doPost = (token) => this.fetch(feedbackApiUrl(this.config, pathname), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    let response = await doPost(session.accessToken)
    if (response.status === 401) {
      this.feedbackAuth.invalidate?.()
      session = await this.feedbackAuth.getSession({ force: true })
      response = await doPost(session.accessToken)
    }
    if (!response?.ok) {
      throw new Error(`HTTP ${response?.status || 0}`)
    }
    try {
      return await response.json()
    } catch {
      return { ok: true }
    }
  }

  async _reportResults({ league, results }) {
    const sanitized = (Array.isArray(results) ? results : []).map(sanitizeReportItem).filter(Boolean)
    if (!sanitized.length || !league) return { ok: false, accepted: 0, rejected: 0 }
    const deviceId = await this.resolveDeviceId()
    const body = {
      runtime_mode: 'packaged',
      device_id: deviceId,
      app_version: this.appVersion,
      realm: this.realm,
      league,
      results: sanitized
    }
    return await this._postCloud('/price-tasks/report', body)
  }

  /**
   * 供 Boss 利润冷启动非阻塞补齐复用：仅当 status==='ok' 且 sellerCount >= 3 时，
   * 允许以 leaseId=null 向服务端共享价格库回传脱敏观测。
   */
  async reportBackfillObservation({
    league = '',
    itemKey = '',
    priceChaos = null,
    priceDivine = null,
    chaosPerDivine = null,
    sellerCount = 0,
    listingCount = 0,
    samplePricesChaos = null,
    currency = 'chaos',
    fetchedAt = ''
  } = {}) {
    if (!this.isEnabled()) return false
    const cleanLeague = String(league || this.resolveLeague()).trim()
    const validChaos = positiveNumber(priceChaos)
    const validSellers = Number(sellerCount) || 0
    if (!cleanLeague || isSsfLeague(cleanLeague) || !itemKey || !validChaos || validSellers < 3) return false
    try {
      await this._reportResults({
        league: cleanLeague,
        results: [{
          leaseId: null,
          itemKey,
          status: 'ok',
          priceChaos: validChaos,
          priceDivine: positiveNumber(priceDivine),
          chaosPerDivine: positiveNumber(chaosPerDivine),
          sellerCount: validSellers,
          listingCount: Number(listingCount) || validSellers,
          samplePricesChaos,
          currency: currency || 'chaos',
          fetchedAt: fetchedAt || new Date(this.now()).toISOString()
        }]
      })
      return true
    } catch {
      return false
    }
  }

  runOnce() {
    if (this.activeCycle) return this.activeCycle
    const op = this._performCycle()
      .catch(() => ({ outcome: 'error', nextDelayMs: this.defaultPollIntervalMs }))
      .finally(() => {
        if (this.activeCycle === op) this.activeCycle = null
      })
    this.activeCycle = op
    return op
  }

  async _performCycle() {
    if (!this.isEnabled()) {
      return { outcome: 'disabled', nextDelayMs: this.defaultPollIntervalMs }
    }

    const nowMs = this.now()
    if (this.rateLimitedUntilMs > nowMs) {
      return {
        outcome: 'rate_limit_backoff',
        nextDelayMs: Math.max(1000, this.rateLimitedUntilMs - nowMs)
      }
    }

    if (!this.isOnline()) {
      return { outcome: 'offline', nextDelayMs: this.defaultPollIntervalMs }
    }

    if (this.isUserCurrentlyBusy()) {
      return { outcome: 'user_busy', nextDelayMs: Math.min(this.defaultPollIntervalMs, this.userBusyRetryMs) }
    }

    if (!this.hasValidLocalTradeSession()) {
      return { outcome: 'unauthenticated', nextDelayMs: this.defaultPollIntervalMs }
    }

    if (this.tradeClient.isRateLimited?.('search') || this.tradeClient.isRateLimited?.('fetch')) {
      return { outcome: 'trade_rate_limited', nextDelayMs: this.rateLimitBackoffMs }
    }
    const preClaimSearchWait = Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0
    const preClaimFetchWait = Number(this.tradeClient.getRecommendedDelayMs?.('fetch')) || 0
    const preClaimWait = Math.max(preClaimSearchWait, preClaimFetchWait)
    if (this.maxAutoPaceWaitMs > 0 && preClaimWait > this.maxAutoPaceWaitMs) {
      return { outcome: 'trade_rate_limited', nextDelayMs: Math.max(preClaimWait, this.userBusyRetryMs) }
    }

    const league = this.resolveLeague()
    if (!league) {
      return { outcome: 'no_league', nextDelayMs: this.defaultPollIntervalMs }
    }
    if (isSsfLeague(league)) {
      return { outcome: 'unsupported_league', nextDelayMs: this.defaultPollIntervalMs }
    }

    let preClaimChaosPerDivine = 0
    if (isChallengeCurrencyIsolatedLeague(league)) {
      const preClaimController = new AbortController()
      this.activeController = preClaimController
      try {
        preClaimChaosPerDivine = positiveNumber(
          await this.resolveChaosPerDivine(league, { signal: preClaimController.signal })
        ) || 0
      } catch (error) {
        if (preClaimController.signal.aborted || error?.name === 'AbortError') {
          return {
            outcome: 'preempted',
            nextDelayMs: Math.min(this.defaultPollIntervalMs, this.userBusyRetryMs),
            completed: 0
          }
        }
        preClaimChaosPerDivine = 0
      } finally {
        if (this.activeController === preClaimController) {
          this.activeController = null
        }
      }
      if (!(preClaimChaosPerDivine > 0)) {
        return { outcome: 'missing_dc_rate', nextDelayMs: this.defaultPollIntervalMs }
      }
      if (this.stopped) {
        return { outcome: 'disabled', nextDelayMs: this.defaultPollIntervalMs }
      }
      if (this.isUserCurrentlyBusy()) {
        return { outcome: 'user_busy', nextDelayMs: Math.min(this.defaultPollIntervalMs, this.userBusyRetryMs) }
      }
    }

    const deviceId = await this.resolveDeviceId()
    let claimResponse
    try {
      claimResponse = await this._postCloud('/price-tasks/claim', {
        runtime_mode: 'packaged',
        device_id: deviceId,
        app_version: this.appVersion,
        realm: this.realm,
        league,
        max_tasks: this.maxTasks,
        supported_kinds: [...SUPPORTED_PRICE_TASK_KINDS],
        supported_strategies: [...SUPPORTED_PRICE_TASK_STRATEGIES]
      })
    } catch {
      return { outcome: 'claim_failed', nextDelayMs: this.defaultPollIntervalMs }
    }

    const serverPollSec = positiveNumber(claimResponse?.nextPollAfterSec)
    const nextPollMs = serverPollSec
      ? Math.min(this.maxPollIntervalMs, Math.max(this.minPollIntervalMs, Math.round(serverPollSec * 1000)))
      : this.defaultPollIntervalMs

    const tasks = Array.isArray(claimResponse?.tasks) ? claimResponse.tasks.slice(0, this.maxTasks) : []
    if (!tasks.length) {
      return { outcome: 'idle', nextDelayMs: nextPollMs, completed: 0 }
    }

    const controller = new AbortController()
    this.activeController = controller
    const signal = controller.signal
    const accountName = String(this.tradeAuth?.getStatus?.()?.accountName || '').trim()

    let completed = 0
    let rateLimited = false
    let preempted = false

    try {
      let chaosPerDivine = preClaimChaosPerDivine
      if (!(chaosPerDivine > 0)) {
        try {
          chaosPerDivine = await this.resolveChaosPerDivine(league, { signal })
        } catch (error) {
          if (signal.aborted || error?.name === 'AbortError') {
            preempted = true
          }
        }
      }

      for (let i = 0; !preempted && i < tasks.length; i += 1) {
        if (signal.aborted || this.stopped || this.isUserCurrentlyBusy()) {
          preempted = true
          break
        }

        if (i > 0) {
          const recommendedMs = Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0
          if (this.tradeClient.isRateLimited?.('search') || (this.maxAutoPaceWaitMs > 0 && recommendedMs > this.maxAutoPaceWaitMs)) {
            preempted = true
            break
          }
          const delayMs = Math.max(
            this.interTaskDelayMs,
            recommendedMs || this.interTaskDelayMs
          )
          try {
            await this.waitImpl(delayMs, signal)
          } catch {
            preempted = true
            break
          }
          if (signal.aborted || this.stopped || this.isUserCurrentlyBusy()) {
            preempted = true
            break
          }
        }

        const task = tasks[i]
        const outcome = await this._executeSingleTask({
          task,
          league,
          accountName,
          chaosPerDivine,
          signal
        })

        if (outcome.aborted) {
          preempted = true
          break
        }

        if (outcome.sessionExpired) {
          break
        }

        if (outcome.reportItem) {
          try {
            await this._reportResults({ league, results: [outcome.reportItem] })
          } catch {
            // 上报失败静默忽略，绝不打扰用户
          }
        }

        if (outcome.rateLimited) {
          rateLimited = true
          this.rateLimitedUntilMs = this.now() + this.rateLimitBackoffMs
          break
        }

        if (outcome.reportItem?.status === 'ok') {
          completed += 1
          await this._writeBackLocalCache({
            league,
            task,
            reportItem: outcome.reportItem,
            tradeUrl: outcome.tradeUrl,
            icon: outcome.icon
          })
        } else if (outcome.reportItem?.status === 'empty') {
          await this._writeBackLocalEmptyCache({
            league,
            task,
            reportItem: outcome.reportItem
          })
        }
      }
    } finally {
      if (this.activeController === controller) {
        this.activeController = null
      }
    }

    if (rateLimited) {
      return { outcome: 'rate_limited', nextDelayMs: this.rateLimitBackoffMs, completed }
    }
    if (preempted) {
      return { outcome: 'preempted', nextDelayMs: Math.min(nextPollMs, this.userBusyRetryMs), completed }
    }
    return { outcome: 'completed', nextDelayMs: nextPollMs, completed }
  }

  async _executeSingleTask({ task, league, accountName, chaosPerDivine, signal }) {
    const leaseId = String(task?.leaseId || '').trim() || null
    const itemKey = String(task?.itemKey || '').trim()
    const fetchedAt = new Date(this.now()).toISOString()
    if (!itemKey) {
      return { aborted: false, rateLimited: false, sessionExpired: false, reportItem: null }
    }

    const queryPayload = buildTaskTradeQuery(task, { serverId: this.realm })
    if (!queryPayload) {
      return {
        aborted: false,
        rateLimited: false,
        sessionExpired: false,
        reportItem: {
          leaseId,
          itemKey,
          status: 'error',
          priceChaos: null,
          priceDivine: null,
          chaosPerDivine: null,
          sellerCount: null,
          listingCount: null,
          samplePricesChaos: null,
          currency: null,
          fetchedAt
        }
      }
    }

    try {
      const searchWait = Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0
      if (this.tradeClient.isRateLimited?.('search') || (this.maxAutoPaceWaitMs > 0 && searchWait > this.maxAutoPaceWaitMs)) {
        return { aborted: true, rateLimited: false, sessionExpired: false, reportItem: null }
      }
      if (searchWait > 900) {
        await this.waitImpl(searchWait, signal)
      }
      if (signal.aborted || this.isUserCurrentlyBusy()) {
        return { aborted: true, rateLimited: false, sessionExpired: false, reportItem: null }
      }

      const searchResult = await this.tradeClient.search(league, queryPayload, { signal, background: true })
      const queryId = encodeTradeQueryId(searchResult?.id)
      const tradeUrl = `${this.server.origin}/trade/search/${encodeURIComponent(league)}/${queryId}`
      const rawIds = Array.isArray(searchResult?.result)
        ? searchResult.result
        : (searchResult?.result && typeof searchResult.result === 'object' ? Object.keys(searchResult.result) : [])
      const ids = rawIds.slice(0, 10)
      if (!ids.length) {
        return {
          aborted: false,
          rateLimited: false,
          sessionExpired: false,
          tradeUrl,
          icon: '',
          reportItem: {
            leaseId,
            itemKey,
            status: 'empty',
            priceChaos: null,
            priceDivine: null,
            chaosPerDivine: positiveNumber(chaosPerDivine),
            sellerCount: 0,
            listingCount: Number(searchResult?.total) || 0,
            samplePricesChaos: null,
            currency: null,
            fetchedAt: new Date(this.now()).toISOString()
          }
        }
      }

      const fetchWait = Number(this.tradeClient.getRecommendedDelayMs?.('fetch')) || 0
      if (this.tradeClient.isRateLimited?.('fetch') || (this.maxAutoPaceWaitMs > 0 && fetchWait > this.maxAutoPaceWaitMs)) {
        return { aborted: true, rateLimited: false, sessionExpired: false, reportItem: null }
      }
      if (fetchWait > 400) {
        await this.waitImpl(fetchWait, signal)
      }
      if (signal.aborted || this.isUserCurrentlyBusy()) {
        return { aborted: true, rateLimited: false, sessionExpired: false, reportItem: null }
      }

      const fetched = await this.tradeClient.fetch(searchResult.id, ids, { signal, league, background: true })
      const rawEntries = (fetched?.result || []).filter(Boolean)
      const summary = summarizeTaskListings(rawEntries, {
        accountName,
        chaosPerDivine,
        total: Number(searchResult?.total) || rawIds.length,
        tradeUrl,
        nowMs: this.now()
      })

      return {
        aborted: false,
        rateLimited: false,
        sessionExpired: false,
        tradeUrl,
        icon: summary.icon,
        reportItem: {
          leaseId,
          itemKey,
          status: summary.status,
          priceChaos: summary.priceChaos,
          priceDivine: summary.priceDivine,
          chaosPerDivine: summary.chaosPerDivine,
          sellerCount: summary.sellerCount,
          listingCount: summary.listingCount,
          samplePricesChaos: summary.samplePricesChaos,
          currency: summary.currency,
          fetchedAt: summary.fetchedAt
        }
      }
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') {
        return { aborted: true, rateLimited: false, sessionExpired: false, reportItem: null }
      }
      if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
        return {
          aborted: false,
          rateLimited: true,
          sessionExpired: false,
          reportItem: {
            leaseId,
            itemKey,
            status: 'rate_limited',
            priceChaos: null,
            priceDivine: null,
            chaosPerDivine: null,
            sellerCount: null,
            listingCount: null,
            samplePricesChaos: null,
            currency: null,
            fetchedAt: new Date(this.now()).toISOString()
          }
        }
      }
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED) {
        return { aborted: false, rateLimited: false, sessionExpired: true, reportItem: null }
      }
      return {
        aborted: false,
        rateLimited: false,
        sessionExpired: false,
        reportItem: {
          leaseId,
          itemKey,
          status: 'error',
          priceChaos: null,
          priceDivine: null,
          chaosPerDivine: null,
          sellerCount: null,
          listingCount: null,
          samplePricesChaos: null,
          currency: null,
          fetchedAt: new Date(this.now()).toISOString()
        }
      }
    }
  }

  async _writeBackLocalCache({ league, task, reportItem, tradeUrl = '', icon = '' }) {
    const chaosValue = positiveNumber(reportItem?.priceChaos)
    if (!chaosValue) return
    if (this.crowdsourcedPriceProvider?.mergeLocalObservation) {
      const spec = task?.querySpec && typeof task.querySpec === 'object' ? task.querySpec : {}
      const nameZh = String(task?.nameZh || spec.nameZh || spec.typeZh || '').trim()
      const nameEn = String(task?.nameEn || spec.nameEn || spec.typeEn || '').trim()
      this.crowdsourcedPriceProvider.mergeLocalObservation(league, {
        itemKey: reportItem.itemKey,
        kind: task?.kind || '',
        category: task?.category || '',
        nameZh,
        nameEn,
        variant: spec.variant ?? null,
        ilvlMin: spec.ilvlMin ?? null,
        chaosValue,
        divineValue: reportItem.priceDivine,
        sellerCount: reportItem.sellerCount,
        reporterCount: 1,
        confidence: 'single_reporter',
        updatedAt: reportItem.fetchedAt
      })
    }
    if (this.bossProfitService?.ingestExternalPriceResult) {
      try {
        await this.bossProfitService.ingestExternalPriceResult({
          league,
          itemKey: reportItem.itemKey,
          chaosValue,
          listingCount: reportItem.sellerCount,
          totalListings: reportItem.listingCount,
          tradeUrl,
          icon,
          updatedAt: reportItem.fetchedAt,
          source: 'crowdsourced'
        })
      } catch {
        // 本地缓存同步异常不影响后台调度
      }
    }
  }

  async _writeBackLocalEmptyCache({ league, task, reportItem }) {
    const itemKey = String(reportItem?.itemKey || '').trim()
    if (!itemKey || !league) return
    const nowMs = this.now()
    const checkedAt = String(reportItem?.fetchedAt || new Date(nowMs).toISOString())
    const spec = task?.querySpec && typeof task.querySpec === 'object' ? task.querySpec : {}
    const nameZh = String(task?.nameZh || spec.nameZh || spec.typeZh || '').trim()
    const nameEn = String(task?.nameEn || spec.nameEn || spec.typeEn || '').trim()
    const emptyTtlMs = 30 * 60 * 1000
    const expiresAt = new Date(nowMs + emptyTtlMs).toISOString()

    if (this.crowdsourcedPriceProvider?.mergeLocalEmptyObservation) {
      this.crowdsourcedPriceProvider.mergeLocalEmptyObservation(league, {
        itemKey,
        kind: task?.kind || '',
        category: task?.category || '',
        nameZh,
        nameEn,
        status: 'no_listings',
        checkedAt,
        expiresAt,
        emptyCount: 1
      })
    }
    if (this.bossProfitService?.ingestExternalEmptyResult) {
      try {
        await this.bossProfitService.ingestExternalEmptyResult({
          league,
          itemKey,
          checkedAt,
          expiresAt,
          emptyCount: 1
        })
      } catch {
        // 本地缓存同步异常不影响后台调度
      }
    }
  }
}
