/**
 * PoE 3.30 赛季挑战全场景按需市集比价查询服务（主进程）。
 *
 * 核心铁律：
 * 1. 绝对手动点击触发：所有官方市集 L2 请求仅在调用 `runMarketQuery` 时按需执行，`getL1Overview` 绝不访问官方市集；
 * 2. 注入并复用全局共享 `priceCheckClient` 单例与自适应限流头 `getRecommendedDelayMs`，绝不另建客户端绕过限流桶；
 * 3. 单一串行队列 + 按 `requestKey` 去重 + `AbortController` 随时取消 + 20 分钟缓存 + 分段进度广播；
 * 4. 所有 L2 真实在售挂单均提取并透出「去藏身处」凭证（`hideoutToken`/`whisperToken`/`canTeleport`），
 *    并通过 `teleportToHideout` 复用现有查价客户端直飞卖家藏身处（支持令牌过期单次刷新重试）。
 */

import fs from 'node:fs'
import {
  CHAOS_ERROR_CODES,
  ChaosRecipeError,
  classifyHideoutTravelError,
  isRecoverableHideoutTokenError
} from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import { normalizeNameKey } from '../stashValuation/priceProvider.js'
import { waitWithAbort } from '../valuableBases/marketPricing.js'
import {
  DEFAULT_BROWSER_NOT_FOUND_CODE,
  DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
  isDefaultBrowserNotFoundError,
  validateSafeExternalUrl
} from '../window/externalLinks.js'
import {
  CHALLENGE_STRATEGY_SPECS,
  CHALLENGE_ITEM_SPECS,
  CLASSIC_INFLUENCES,
  CLASSIC_INFLUENCE_BY_KEY,
  INFLUENCED_SET_SLOTS,
  CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS,
  CH20_FIXED_UNIQUE_RECIPES,
  CH20_INFLUENCE_RECIPES,
  CH20_INFLUENCE_PITFALL_NOTE,
  CORRUPTED_CARD_STACK_SIZES,
  CORRUPTED_CARD_COMMON_FALLBACK_RANK,
  CH23_UNIQUE_MAPS,
  CH25_TAINTED_CURRENCIES,
  CH28_LEAGUE_BOSSES,
  CH34_PINNACLE_BOSSES,
  CH39_UBER_BOSSES,
  CH15_CURRENCIES,
  CH22_VISCERA_ITEMS,
  MAVEN_INVITATION_GROUPS,
  findMavenInvitationGroup,
  getMavenUberElderComboTickets,
  findChallengeItemSpec,
  buildTradeQueryPayload,
  buildBossTicketQueryPayload,
  buildDirectTradeUrl,
  buildInfluencedSlotQueryPayload,
  buildThreeForOneUniqueQueryPayload,
  summarizePurchaseListings
} from '../../../shared/challengeMarketSpecs.js'

export const CHALLENGE_MARKET_CACHE_TTL_MS = 20 * 60 * 1000

const HIGH_VARIANCE_UNIQUE_RE = /(?:replica|foulborn|秽生|仿品|watcher'?s eye|守望之眼|megalomaniac|妄想症|timeless|永恒珠宝|forbidden|禁断|voices|声音|impossible escape|无所遁形|thread of hope|希望之线|sublime vision|崇高愿景|bound by destiny|命运的拘束|precursor'?s emblem|先驱者徽记|split personality|人格分裂|ventor'?s gamble|赌神芬多|that which was taken|被夺走之物)/i

let cachedBuiltinItemSourceCatalog = null

function loadDefaultItemSourceCatalog() {
  if (cachedBuiltinItemSourceCatalog) return cachedBuiltinItemSourceCatalog
  try {
    const fileUrl = new URL('../priceCheck/itemSourceCatalog.json', import.meta.url)
    cachedBuiltinItemSourceCatalog = JSON.parse(fs.readFileSync(fileUrl, 'utf8'))
  } catch {
    cachedBuiltinItemSourceCatalog = { items: [] }
  }
  return cachedBuiltinItemSourceCatalog
}

function positiveFinite(val) {
  const num = Number(val)
  return Number.isFinite(num) && num > 0 ? num : null
}

function roundChaos(val) {
  const num = positiveFinite(val)
  return num !== null ? Number(num.toFixed(2)) : null
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const keys = Object.keys(value).sort()
  const entries = []
  for (const key of keys) {
    const val = value[key]
    if (val === undefined) continue
    entries.push(`${JSON.stringify(key)}:${stableStringify(val)}`)
  }
  return `{${entries.join(',')}}`
}

function compareInfluencedSets(a, b) {
  if (Boolean(a?.complete) !== Boolean(b?.complete)) {
    return a?.complete ? -1 : 1
  }
  const qa = Number(a?.queriedSlots) || 0
  const qb = Number(b?.queriedSlots) || 0
  if (qa !== qb) return qb - qa
  return (a?.totalChaos ?? Infinity) - (b?.totalChaos ?? Infinity)
}

function isAbortError(error, signal) {
  return Boolean(
    signal?.aborted ||
    error?.name === 'AbortError' ||
    error?.code === 'CANCELLED'
  )
}

function extractCorruptedDivCards(itemSourceCatalog) {
  const items = Array.isArray(itemSourceCatalog?.items) ? itemSourceCatalog.items : []
  const cards = []
  for (const item of items) {
    if (!item || item.kind !== 'divination_card') continue
    const rewardCombined = `${item.rewardText || ''} ${item.rewardTextCn || ''}`
    if (!/corrupted|已腐化/i.test(rewardCombined)) continue
    const en = String(item.en || '').trim()
    const cn = String(item.cn || '').trim()
    if (!en && !cn) continue
    const knownStack = CORRUPTED_CARD_STACK_SIZES[en.toLowerCase()] || null
    const commonRank = CORRUPTED_CARD_COMMON_FALLBACK_RANK[en.toLowerCase()]
    const dropAreaCount = Array.isArray(item.dropAreas) ? item.dropAreas.length : 0
    cards.push({
      nameCn: cn || en,
      nameEn: en || cn,
      rewardText: String(item.rewardText || '').trim(),
      rewardTextCn: String(item.rewardTextCn || '').trim(),
      knownStackSize: knownStack,
      commonRank: Number.isFinite(commonRank) ? commonRank : Infinity,
      dropAreaCount
    })
  }
  return cards
}

function lookupCatalogPrice(catalog, nameCandidates = [], { kind = 'any' } = {}) {
  if (!catalog?.indexes) return null
  const { exactByName = {}, uniques = {}, uniqueMaps = {}, maps = {}, gems = {} } = catalog.indexes
  const keys = []
  for (const raw of nameCandidates) {
    const k = normalizeNameKey(raw)
    if (k && !keys.includes(k)) keys.push(k)
  }
  if (!keys.length) return null

  const formatHit = (entry) => {
    const val = positiveFinite(entry?.chaosValue)
    if (!val) return null
    return {
      chaosValue: Number(val.toFixed(2)),
      stackSize: positiveFinite(entry?.stackSize),
      listingCount: Number.isFinite(Number(entry?.listingCount)) ? Number(entry.listingCount) : null,
      lowConfidence: Boolean(entry?.lowConfidence),
      source: String(catalog.provider || entry?.source || 'catalog')
    }
  }

  if (kind === 'unique') {
    for (const k of keys) {
      const list = uniques[k]
      if (!Array.isArray(list) || !list.length) continue
      const clean = list.filter((e) => !e.corrupted && (Number(e.links) || 0) < 5)
      const pool = clean.length ? clean : list.filter((e) => (Number(e.links) || 0) < 5)
      if (!pool.length) continue
      const picked = pool.slice().sort((a, b) => (Number(a.chaosValue) || Infinity) - (Number(b.chaosValue) || Infinity))[0]
      const hit = formatHit(picked)
      if (hit) return hit
    }
    return null
  }

  if (kind === 'uniqueMap') {
    for (const k of keys) {
      const list = uniqueMaps[k]
      if (Array.isArray(list) && list.length) {
        const clean = list.filter((e) => !e.corrupted)
        const picked = (clean.length ? clean : list)
          .slice()
          .sort((a, b) => (Number(a.chaosValue) || Infinity) - (Number(b.chaosValue) || Infinity))[0]
        const hit = formatHit(picked)
        if (hit) return hit
      }
      if (exactByName[k]) {
        const hit = formatHit(exactByName[k])
        if (hit) return hit
      }
    }
    return null
  }

  for (const k of keys) {
    if (exactByName[k]) {
      const hit = formatHit(exactByName[k])
      if (hit) return hit
    }
  }
  for (const k of keys) {
    if (Array.isArray(uniqueMaps[k]) && uniqueMaps[k].length) {
      const hit = formatHit(uniqueMaps[k][0])
      if (hit) return hit
    }
    if (Array.isArray(maps[k]) && maps[k].length) {
      const hit = formatHit(maps[k][0])
      if (hit) return hit
    }
    if (Array.isArray(gems[k]) && gems[k].length) {
      const hit = formatHit(gems[k][0])
      if (hit) return hit
    }
  }
  return null
}

function selectL1CheapUniquesForThreeForOne(catalog, serverId = 'cn', limit = 2) {
  const picked = []
  const seen = new Set()

  if (catalog?.indexes?.uniques) {
    const candidates = []
    for (const [key, list] of Object.entries(catalog.indexes.uniques)) {
      if (key.includes('::') || !Array.isArray(list)) continue
      for (const entry of list) {
        if (!entry || entry.corrupted) continue
        if ((Number(entry.links) || 0) >= 5) continue
        if (entry.lowConfidence) continue
        const chaosValue = positiveFinite(entry.chaosValue)
        if (!chaosValue || chaosValue > 5) continue
        const rawName = String(entry.name || '').trim()
        if (!rawName || HIGH_VARIANCE_UNIQUE_RE.test(rawName)) continue
        const listingCount = Number(entry.listingCount) || 0
        if (listingCount > 0 && listingCount < 10) continue
        candidates.push({
          name: rawName,
          baseType: String(entry.baseType || '').trim(),
          chaosValue,
          listingCount
        })
      }
    }
    candidates.sort((a, b) => {
      if (Math.abs(a.chaosValue - b.chaosValue) > 0.25) return a.chaosValue - b.chaosValue
      return b.listingCount - a.listingCount
    })
    for (const c of candidates) {
      const norm = normalizeNameKey(c.name)
      if (!norm || seen.has(norm)) continue
      seen.add(norm)
      picked.push({
        id: `3for1_${norm.replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_')}`,
        nameCn: serverId === 'cn' ? c.name : c.name,
        nameEn: serverId === 'international' ? c.name : c.name,
        l1UnitChaos: roundChaos(c.chaosValue),
        fromCatalog: true
      })
      if (picked.length >= limit) break
    }
  }

  for (const fb of CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS) {
    if (picked.length >= limit) break
    const normCn = normalizeNameKey(fb.nameCn)
    const normEn = normalizeNameKey(fb.nameEn)
    if (seen.has(normCn) || seen.has(normEn)) continue
    seen.add(normCn)
    seen.add(normEn)
    const l1 = lookupCatalogPrice(catalog, [fb.nameCn, fb.nameEn], { kind: 'unique' })
    picked.push({
      id: `3for1_${fb.id}`,
      nameCn: fb.nameCn,
      nameEn: fb.nameEn,
      l1UnitChaos: l1?.chaosValue ?? fb.fallbackChaos,
      fromCatalog: Boolean(l1)
    })
  }

  return picked
}

export class ChallengeMarketQueryService {
  constructor({
    server = { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient = null,
    auth = null,
    priceCheckService = null,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    getLeague = null,
    shell = null,
    itemSourceCatalog = null,
    cacheTtlMs = CHALLENGE_MARKET_CACHE_TTL_MS,
    maxAutoPaceWaitMs = 12_000,
    waitImpl = waitWithAbort,
    now = () => Date.now()
  } = {}) {
    this.server = server
    this.tradeClient = tradeClient
    this.auth = auth
    this.priceCheckService = priceCheckService
    this.cnPriceDbProvider = cnPriceDbProvider
    this.poeNinjaPriceProvider = poeNinjaPriceProvider
    this.getLeague = typeof getLeague === 'function' ? getLeague : null
    this.shell = shell
    this._injectedItemSourceCatalog = itemSourceCatalog
    this.cacheTtlMs = Math.max(1000, Number(cacheTtlMs) || CHALLENGE_MARKET_CACHE_TTL_MS)
    this.maxAutoPaceWaitMs = Math.max(0, Number(maxAutoPaceWaitMs) || 0)
    this.waitImpl = waitImpl
    this.now = now

    this.cache = new Map()
    this.subQueryCache = new Map()
    this.inFlight = new Map()
    this.activeControllers = new Map()
    this.queueTail = Promise.resolve()
  }

  getServerId() {
    return this.server?.id === 'international' ? 'international' : 'cn'
  }

  getServerLabel() {
    return this.server?.label || (this.getServerId() === 'cn' ? '国服' : '国际服')
  }

  getItemSourceCatalog() {
    return this._injectedItemSourceCatalog || loadDefaultItemSourceCatalog()
  }

  resolveLeague(explicitLeague = '') {
    const authStatus = this.auth?.getStatus?.() || {}
    const fromArg = String(explicitLeague || '').trim()
    if (fromArg) return fromArg
    const fromGetter = String(this.getLeague?.() || '').trim()
    if (fromGetter) return fromGetter
    const fromPriceCheck = String(this.priceCheckService?.getStatus?.()?.league || '').trim()
    if (fromPriceCheck) return fromPriceCheck
    return String(authStatus.league || '').trim()
  }

  resolveAccountName() {
    const authStatus = this.auth?.getStatus?.() || {}
    return String(authStatus.accountName || '').trim()
  }

  resolveChaosPerDivine(league = '', catalog = null) {
    const fromPc = positiveFinite(this.priceCheckService?.currentDcRate?.(league)?.value)
    if (fromPc) return fromPc
    const fromCat = positiveFinite(catalog?.chaosPerDivine)
    if (fromCat) return fromCat
    return 0
  }

  /**
   * 仅读取本地 L1 行情库（cn-price-db / poe.ninja），绝不触发任何官方市集请求。
   */
  async loadL1Catalog(league = '') {
    const serverId = this.getServerId()
    const targetLeague = this.resolveLeague(league)
    try {
      if (serverId === 'cn' && this.cnPriceDbProvider) {
        if (typeof this.cnPriceDbProvider.getCachedCatalogSync === 'function') {
          const syncCat = this.cnPriceDbProvider.getCachedCatalogSync(targetLeague)
          if (syncCat?.indexes) return syncCat
        }
        if (typeof this.cnPriceDbProvider.fetchLeaguePrices === 'function') {
          return await this.cnPriceDbProvider.fetchLeaguePrices({ league: targetLeague, force: false })
        }
      }
      if (serverId === 'international' && this.poeNinjaPriceProvider) {
        if (typeof this.poeNinjaPriceProvider.getCachedCatalogSync === 'function') {
          const syncCat = this.poeNinjaPriceProvider.getCachedCatalogSync(targetLeague)
          if (syncCat?.indexes) return syncCat
        }
        if (typeof this.poeNinjaPriceProvider.loadCachedCatalog === 'function' && targetLeague) {
          const diskCat = await this.poeNinjaPriceProvider.loadCachedCatalog(targetLeague)
          if (diskCat?.indexes) return diskCat
        }
        if (typeof this.poeNinjaPriceProvider.fetchLeaguePrices === 'function' && targetLeague) {
          return await this.poeNinjaPriceProvider.fetchLeaguePrices({ league: targetLeague, force: false })
        }
      }
    } catch {
      return null
    }
    return null
  }

  /**
   * 标准化并安全地在系统默认浏览器打开官方市集外部链接。
   */
  async openTradeUrl(rawUrl) {
    try {
      const safeUrl = validateSafeExternalUrl(rawUrl)
      if (!this.shell || typeof this.shell.openExternal !== 'function') {
        return { ok: false, code: 'SHELL_UNAVAILABLE', message: '系统浏览器接口不可用' }
      }
      await this.shell.openExternal(safeUrl)
      return { ok: true, url: safeUrl }
    } catch (error) {
      if (isDefaultBrowserNotFoundError(error)) {
        return {
          ok: false,
          code: DEFAULT_BROWSER_NOT_FOUND_CODE,
          message: DEFAULT_BROWSER_NOT_FOUND_MESSAGE
        }
      }
      return {
        ok: false,
        code: 'INVALID_URL',
        message: error?.message || '无效的市集链接'
      }
    }
  }

  async _fetchLatestHideoutToken(queryId, listingId, { signal } = {}) {
    const qId = String(queryId || '').trim()
    const lId = String(listingId || '').trim()
    if (!qId || !lId || typeof this.tradeClient?.fetch !== 'function') return ''
    try {
      const fetched = await this.tradeClient.fetch(qId, [lId], { signal })
      const entry = Array.isArray(fetched?.result) ? fetched.result[0] : null
      return String(entry?.listing?.hideout_token || '').trim()
    } catch (error) {
      if (
        error?.code === CHAOS_ERROR_CODES.RATE_LIMITED ||
        error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
        error?.code === 'ACCESS_DENIED'
      ) {
        throw error
      }
      return ''
    }
  }

  /**
   * 复用共享 `tradeClient.travelToHideout` 直飞卖家藏身处（与查价/PoB顾问保持完全一致的错误码与刷新重试机制）。
   */
  async teleportToHideout({ hideoutToken = '', whisperToken = '', queryId = '', listingId = '' } = {}) {
    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) {
      return {
        ok: false,
        code: 'NOT_LOGGED_IN',
        message: `请先登录${this.getServerLabel()}账号后再前往卖家藏身处`
      }
    }
    if (!this.tradeClient || typeof this.tradeClient.travelToHideout !== 'function') {
      return {
        ok: false,
        code: 'CLIENT_UNAVAILABLE',
        message: '当前市集客户端不支持前往卖家藏身处'
      }
    }

    const qId = String(queryId || '').trim()
    const lId = String(listingId || '').trim()
    let token = String(hideoutToken || whisperToken || '').trim()
    let refreshedToken = false

    try {
      if (!token && qId && lId) {
        token = await this._fetchLatestHideoutToken(qId, lId)
        if (token) refreshedToken = true
      }
      if (!token) {
        return {
          ok: false,
          code: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
          message: '该挂单已售出或暂不支持直接前往藏身处，请重新查价或点击去市集页'
        }
      }

      try {
        await this.tradeClient.travelToHideout(token)
        return { ok: true, travelled: true, refreshedToken }
      } catch (error) {
        if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
          await this.auth?.expire?.()
          return {
            ok: false,
            code: 'NOT_LOGGED_IN',
            message: `${this.getServerLabel()}登录会话已失效，请重新登录后再前往藏身处`
          }
        }
        if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
          const retryAfter = Number(error?.details?.retryAfter) || null
          return {
            ok: false,
            code: 'RATE_LIMITED',
            retryAfter,
            message: error?.message || '操作过于频繁，请稍后再试'
          }
        }
        if (error?.code === 'ACCESS_DENIED') {
          return {
            ok: false,
            code: 'ACCESS_DENIED',
            message: error?.message || '官方市集拒绝访问，请检查账号会话或网络代理'
          }
        }
        const hideoutRejected = classifyHideoutTravelError(error)
        if (hideoutRejected) {
          return {
            ok: false,
            code: hideoutRejected.code,
            message: hideoutRejected.message
          }
        }

        const isRecoverable = isRecoverableHideoutTokenError(error)

        if (!refreshedToken && isRecoverable && qId && lId) {
          const freshToken = await this._fetchLatestHideoutToken(qId, lId)
          if (!freshToken) {
            return {
              ok: false,
              code: 'LISTING_GONE',
              message: '该挂单已售出或令牌已失效，请点击下一条挂单或重新查价'
            }
          }
          try {
            await this.tradeClient.travelToHideout(freshToken)
            return { ok: true, travelled: true, refreshedToken: true }
          } catch (retryError) {
            const retryRejected = classifyHideoutTravelError(retryError)
            if (retryRejected) {
              return {
                ok: false,
                code: retryRejected.code,
                message: retryRejected.message
              }
            }
            return this._normalizeErrorResult(retryError, '')
          }
        }

        return this._normalizeErrorResult(error, '')
      }
    } catch (error) {
      return this._normalizeErrorResult(error, '')
    }
  }

  /**
   * 仅基于本地 L1 价格库与 L0 零请求直达 URL 生成预筛概览（绝不发任何官方市集请求）。
   */
  async getL1Overview({
    strategyId = '',
    specId = '',
    specIds = null,
    plannerSubItemPrices = false,
    completedSubItemIds = [],
    league = '',
    lang = 'zh'
  } = {}) {
    const serverId = this.getServerId()
    const targetLeague = this.resolveLeague(league)
    const catalog = await this.loadL1Catalog(targetLeague)
    const chaosPerDivine = this.resolveChaosPerDivine(targetLeague, catalog)
    const completedSet = new Set(Array.isArray(completedSubItemIds) ? completedSubItemIds.map(String) : [])

    // 规划器 L1 子项成本汇总（0 官服请求，仅读本地 L1 价格库）
    if (plannerSubItemPrices) {
      const subItemPrices = this._buildPlannerSubItemPrices({
        serverId,
        league: targetLeague,
        catalog,
        lang
      })
      return {
        ok: true,
        tier: 'L1',
        serverId,
        league: targetLeague,
        chaosPerDivine,
        updatedAt: catalog?.updatedAt || '',
        subItemPrices
      }
    }

    // 批量查 B 类单品/丝线/耗材 L0+L1
    if (Array.isArray(specIds) && specIds.length > 0) {
      const items = specIds.map((id) => this._buildSingleSpecL1(id, { serverId, league: targetLeague, catalog, lang })).filter(Boolean)
      return {
        ok: true,
        tier: 'L1',
        serverId,
        league: targetLeague,
        chaosPerDivine,
        items
      }
    }

    if (specId) {
      const item = this._buildSingleSpecL1(specId, { serverId, league: targetLeague, catalog, lang })
      if (!item) {
        return { ok: false, code: 'UNKNOWN_SPEC', message: `未找到市集配置：${specId}` }
      }
      return {
        ok: true,
        tier: 'L1',
        serverId,
        league: targetLeague,
        chaosPerDivine,
        item
      }
    }

    const sId = String(strategyId || '').trim()
    if (!sId || !CHALLENGE_STRATEGY_SPECS[sId]) {
      return { ok: false, code: 'UNKNOWN_STRATEGY', message: `未找到挑战市集策略：${sId}` }
    }

    const data = this._buildStrategyL1(sId, {
      serverId,
      league: targetLeague,
      catalog,
      completedSet,
      lang
    })

    return {
      ok: true,
      tier: 'L1',
      strategyId: sId,
      serverId,
      league: targetLeague,
      chaosPerDivine,
      updatedAt: catalog?.updatedAt || '',
      ...data
    }
  }

  _buildPlannerSubItemPrices({ serverId, league, catalog, lang = 'zh' }) {
    const prices = {}
    const emptyCompleted = new Set()

    for (const strategyId of ['ch28_league_boss', 'ch34_pinnacle_boss', 'ch39_uber_boss']) {
      const res = this._buildStrategyL1(strategyId, { serverId, league, catalog, completedSet: emptyCompleted, lang })
      for (const boss of res?.items || []) {
        if (boss?.subId && boss.tradeable !== false && boss.l1TotalChaos != null) {
          prices[boss.subId] = boss.l1TotalChaos
        }
      }
    }

    if (prices['28.11'] != null) {
      prices['21.6'] = prices['28.11']
    } else {
      const s216 = this._buildSingleSpecL1('sub:21.6', { serverId, league, catalog, lang })
      if (s216?.l1TotalChaos != null) prices['21.6'] = s216.l1TotalChaos
    }

    for (const strategyId of ['ch23_unique_maps', 'ch22_viscera', 'ch15_currency']) {
      const res = this._buildStrategyL1(strategyId, { serverId, league, catalog, completedSet: emptyCompleted, lang })
      for (const item of res?.items || []) {
        if (item?.subId && item.l1Chaos != null) {
          prices[item.subId] = item.l1Chaos
        }
      }
    }

    return prices
  }

  _buildSingleSpecL1(specId, { serverId, league, catalog, lang = 'zh' }) {
    const spec = findChallengeItemSpec(specId)
    if (!spec) return null
    const l1 = lookupCatalogPrice(catalog, [spec.nameCn, spec.nameEn, spec.typeCn, spec.typeEn].filter(Boolean), {
      kind: spec.rarity === 'unique' && spec.category === 'map' ? 'uniqueMap' : 'any'
    })
    const tradeUrl = buildDirectTradeUrl({ serverId, league, spec })
    return {
      specId: spec.id,
      challengeIndex: spec.challengeIndex || null,
      subId: spec.subId || null,
      nameCn: spec.displayNameCn || spec.nameCn,
      nameEn: spec.displayNameEn || spec.nameEn,
      name: lang === 'en' ? (spec.displayNameEn || spec.nameEn) : (spec.displayNameCn || spec.nameCn),
      quantity: spec.quantity || 1,
      l1UnitChaos: l1?.chaosValue ?? null,
      l1TotalChaos: l1?.chaosValue != null ? roundChaos(l1.chaosValue * (spec.quantity || 1)) : null,
      tradeUrl,
      exchangeSlug: spec.exchangeSlug || ''
    }
  }

  _buildStrategyL1(strategyId, { serverId, league, catalog, completedSet, lang = 'zh' }) {
    const strategyMeta = CHALLENGE_STRATEGY_SPECS[strategyId]

    if (strategyId === 'ch20_unique') {
      const threeForOne = selectL1CheapUniquesForThreeForOne(catalog, serverId, 2).map((u) => {
        const payload = buildThreeForOneUniqueQueryPayload({ serverId, nameCn: u.nameCn, nameEn: u.nameEn })
        return {
          id: u.id,
          type: 'three_for_one',
          titleCn: `3 合 1 重 roll：${u.nameCn} ×3`,
          titleEn: `3-for-1 Reroll: ${u.nameEn} x3`,
          formulaCn: `购买 3 件未腐化、非秽生「${u.nameCn}」卖给商店兑换 1 件未鉴定同名传奇`,
          formulaEn: `Vendor 3 uncorrupted non-Foulborn "${u.nameEn}" for 1 unidentified copy`,
          estimatedChaos: roundChaos((u.l1UnitChaos || 1) * 3),
          parts: [
            {
              id: u.id,
              nameCn: u.nameCn,
              nameEn: u.nameEn,
              quantity: 3,
              l1UnitChaos: u.l1UnitChaos,
              l1TotalChaos: roundChaos((u.l1UnitChaos || 1) * 3),
              queryPayload: payload,
              tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload })
            }
          ]
        }
      })

      const fixed = CH20_FIXED_UNIQUE_RECIPES.map((recipe) => {
        let sum = Number(recipe.extraVendorCostChaos || 0)
        let missingCount = 0
        const parts = recipe.parts.map((part) => {
          const l1 = lookupCatalogPrice(catalog, [part.querySpec.nameCn || part.querySpec.typeCn, part.querySpec.nameEn || part.querySpec.typeEn].filter(Boolean), {
            kind: part.querySpec.l1LookupKind === 'unique' ? 'unique' : 'any'
          })
          const est = l1?.chaosValue ?? part.querySpec.l1FallbackChaos ?? null
          if (est != null) sum += est * (part.quantity || 1)
          else missingCount += 1
          const payload = buildTradeQueryPayload({ serverId, spec: part.querySpec })
          return {
            id: part.id,
            nameCn: part.nameCn,
            nameEn: part.nameEn,
            quantity: part.quantity || 1,
            l1UnitChaos: est,
            l1TotalChaos: est != null ? roundChaos(est * (part.quantity || 1)) : null,
            queryPayload: payload,
            tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload })
          }
        })
        return {
          id: recipe.id,
          type: 'fixed_recipe',
          titleCn: `固定配方：${recipe.resultCn}`,
          titleEn: `Fixed Recipe: ${recipe.resultEn}`,
          formulaCn: recipe.formulaCn,
          formulaEn: recipe.formulaEn,
          extraVendorCostChaos: recipe.extraVendorCostChaos || 0,
          alwaysIncludeInL2: Boolean(recipe.alwaysIncludeInL2),
          estimatedChaos: missingCount === 0 ? roundChaos(sum) : null,
          parts
        }
      })

      const all = [...threeForOne, ...fixed].sort((a, b) => (a.estimatedChaos ?? Infinity) - (b.estimatedChaos ?? Infinity))
      return {
        meta: strategyMeta,
        candidates: all
      }
    }

    if (strategyId === 'ch20_influence') {
      const candidates = CH20_INFLUENCE_RECIPES.map((recipe) => {
        const payload = buildTradeQueryPayload({ serverId, spec: recipe.part.querySpec })
        return {
          id: recipe.id,
          titleCn: recipe.titleCn,
          titleEn: recipe.titleEn,
          formulaCn: recipe.formulaCn,
          formulaEn: recipe.formulaEn,
          parts: [
            {
              id: recipe.part.id,
              nameCn: recipe.part.nameCn,
              nameEn: recipe.part.nameEn,
              quantity: 1,
              queryPayload: payload,
              tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload })
            }
          ]
        }
      })
      return {
        meta: strategyMeta,
        pitfallWarning: lang === 'en' ? CH20_INFLUENCE_PITFALL_NOTE.en : CH20_INFLUENCE_PITFALL_NOTE.zh,
        pitfallNoteCn: CH20_INFLUENCE_PITFALL_NOTE.zh,
        pitfallNoteEn: CH20_INFLUENCE_PITFALL_NOTE.en,
        candidates
      }
    }

    if (strategyId === 'ch20_influenced_set') {
      const influences = CLASSIC_INFLUENCES.map((inf) => ({
        key: inf.key,
        nameCn: inf.nameCn,
        nameEn: inf.nameEn,
        statId: inf.statId,
        slots: INFLUENCED_SET_SLOTS.map((slot) => {
          const payload = buildInfluencedSlotQueryPayload({ serverId, influenceKey: inf.key, category: slot.category })
          return {
            slotId: slot.id,
            category: slot.category,
            quantity: slot.quantity,
            labelCn: slot.labelCn,
            labelEn: slot.labelEn,
            tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload })
          }
        })
      }))
      return {
        meta: strategyMeta,
        noteCn: '全套同一种经典老势力稀有装备卖商店换整颗崇高石（6 老势力任选其一，古灵不算，已鉴定即可）。支持一键两阶段剪枝比价或单点某 1 势力独查。',
        noteEn: 'Vendor a full rare set of one classic influence for an Exalted Orb (Eldritch excluded, identified OK).',
        influences
      }
    }

    if (strategyId === 'ch19_25_corrupted_card') {
      const pool = extractCorruptedDivCards(this.getItemSourceCatalog())
      const scored = pool.map((card) => {
        const l1 = lookupCatalogPrice(catalog, [card.nameCn, card.nameEn])
        const stackSize = card.knownStackSize || l1?.stackSize || null
        const unitChaos = l1?.chaosValue ?? null
        const setChaos = unitChaos != null && stackSize ? roundChaos(unitChaos * stackSize) : null
        const payload = buildTradeQueryPayload({
          serverId,
          spec: { typeCn: card.nameCn, typeEn: card.nameEn }
        })
        return {
          id: `card:${card.nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
          nameCn: card.nameCn,
          nameEn: card.nameEn,
          rewardTextCn: card.rewardTextCn,
          rewardText: card.rewardText,
          stackSize,
          l1UnitChaos: unitChaos,
          l1SetChaos: setChaos,
          l1X15Chaos: setChaos != null ? roundChaos(setChaos * 15) : null,
          l1X50Chaos: setChaos != null ? roundChaos(setChaos * 50) : null,
          _commonRank: card.commonRank,
          _dropAreaCount: card.dropAreaCount,
          tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload })
        }
      })

      // 四桶优先级：
      // 0: L1 明确廉价卡（整套 <= 40C，按整套价升序；国际服等全量行情下精确按价排序）
      // 1: L1 缺价（且单张不高于 40C）且属于高供给常见腐化卡兜底清单（国服等无低价命运卡 L1 时优先探测市集实际有货卡）
      // 2: L1 缺价的其他腐化卡（按掉落区域广度降序、整套张数升序）
      // 3: L1 明确昂贵卡（整套 > 40C 或无张数但单张 > 40C，按价格升序垫底，避免高价命运卡挤占前排）
      const cardBucket = (c) => {
        if (c.l1SetChaos != null && c.l1SetChaos <= 40) return 0
        if (c.l1SetChaos != null && c.l1SetChaos > 40) return 3
        if (c.l1UnitChaos != null && c.l1UnitChaos > 40) return 3
        if (Number.isFinite(c._commonRank)) return 1
        return 2
      }
      scored.sort((a, b) => {
        const ba = cardBucket(a)
        const bb = cardBucket(b)
        if (ba !== bb) return ba - bb
        if (ba === 0) return a.l1SetChaos - b.l1SetChaos
        if (ba === 3) {
          return (a.l1SetChaos ?? a.l1UnitChaos ?? Infinity) - (b.l1SetChaos ?? b.l1UnitChaos ?? Infinity)
        }
        if (ba === 1) return a._commonRank - b._commonRank
        if ((b._dropAreaCount || 0) !== (a._dropAreaCount || 0)) {
          return (b._dropAreaCount || 0) - (a._dropAreaCount || 0)
        }
        return (a.stackSize ?? 99) - (b.stackSize ?? 99)
      })

      return {
        meta: strategyMeta,
        totalPoolCount: pool.length,
        items: scored.slice(0, 20).map(({ _commonRank, _dropAreaCount, ...rest }) => rest)
      }
    }

    if (strategyId === 'ch23_unique_maps') {
      const totalRequired = 15
      let completedCount = 0
      const remaining = []
      for (const m of CH23_UNIQUE_MAPS) {
        if (completedSet.has(m.subId)) {
          completedCount += 1
          continue
        }
        const candidates = [m.tradeNameCn, m.textCn, m.tradeNameEn, m.textEn, ...(m.aliasesCn || []), ...(m.aliasesEn || [])].filter(Boolean)
        const l1 = lookupCatalogPrice(catalog, candidates, { kind: 'uniqueMap' })
        const spec = findChallengeItemSpec(`sub:${m.subId}`)
        remaining.push({
          subId: m.subId,
          nameCn: m.textCn,
          nameEn: m.textEn,
          tradeNameCn: m.tradeNameCn,
          tradeNameEn: m.tradeNameEn,
          l1Chaos: l1?.chaosValue ?? null,
          tradeUrl: buildDirectTradeUrl({ serverId, league, spec })
        })
      }
      const sortScore = (item) => {
        if (item.l1Chaos != null) return item.l1Chaos
        return (item.subId === '23.17' || item.subId === '23.18') ? 150 : 25
      }
      remaining.sort((a, b) => sortScore(a) - sortScore(b))
      const neededCount = Math.max(0, totalRequired - completedCount)
      const skipCount = Math.max(0, remaining.length - neededCount)
      const items = remaining.map((item, idx) => ({
        ...item,
        recommendedAction: idx < neededCount ? 'buy' : 'skip'
      }))
      return {
        meta: strategyMeta,
        requiredCount: totalRequired,
        completedCount,
        neededCount,
        skipCount,
        recommendedBuy: items.filter((i) => i.recommendedAction === 'buy'),
        recommendedSkip: items.filter((i) => i.recommendedAction === 'skip'),
        items
      }
    }

    if (strategyId === 'ch25_tainted_currency') {
      const qty = 20
      const items = CH25_TAINTED_CURRENCIES.map((c) => {
        const l1 = lookupCatalogPrice(catalog, [c.nameCn, c.nameEn])
        const unitChaos = l1?.chaosValue ?? null
        return {
          id: c.id,
          exchangeSlug: c.exchangeSlug,
          nameCn: c.nameCn,
          nameEn: c.nameEn,
          quantity: qty,
          l1UnitChaos: unitChaos,
          l1TotalChaos: unitChaos != null ? roundChaos(unitChaos * qty) : null,
          tradeUrl: buildDirectTradeUrl({ serverId, league, exchangeSlug: c.exchangeSlug, exchangeMinimum: qty })
        }
      })
      items.sort((a, b) => (a.l1TotalChaos ?? Infinity) - (b.l1TotalChaos ?? Infinity))
      return { meta: strategyMeta, quantity: qty, items }
    }

    if (strategyId === 'ch28_league_boss' || strategyId === 'ch34_pinnacle_boss' || strategyId === 'ch39_uber_boss') {
      const list = strategyId === 'ch28_league_boss'
        ? CH28_LEAGUE_BOSSES
        : (strategyId === 'ch34_pinnacle_boss' ? CH34_PINNACLE_BOSSES : CH39_UBER_BOSSES)
      const requiredCount = strategyMeta.requiredCount || 5
      let completedCount = 0
      const items = []
      for (const boss of list) {
        if (completedSet.has(boss.subId)) {
          completedCount += 1
          continue
        }
        let sum = 0
        let allPriced = boss.tickets.length > 0
        const tickets = boss.tickets.map((t) => {
          const hasSpecificStatFilter = Array.isArray(t.statGroups) && t.statGroups.length > 0
          const l1 = hasSpecificStatFilter
            ? null
            : lookupCatalogPrice(catalog, [t.nameCn, t.nameEn, ...(t.aliasesCn || []), ...(t.aliasesEn || [])], {
                kind: t.tradeFilter?.kind === 'unique_map' ? 'uniqueMap' : 'any'
              })
          const unitChaos = l1?.chaosValue ?? null
          if (unitChaos != null) sum += unitChaos * (t.quantity || 1)
          else allPriced = false
          const payload = buildBossTicketQueryPayload({ serverId, ticket: t })
          const exchangeSlug = String(t.exchangeSlug || '').trim()
          const isCurrencyExchange = Boolean(t.isCurrencyExchange || exchangeSlug)
          return {
            itemKey: t.itemKey,
            nameCn: t.nameCn,
            nameEn: t.nameEn,
            quantity: t.quantity || 1,
            exchangeSlug,
            isCurrencyExchange,
            l1UnitChaos: unitChaos,
            l1TotalChaos: unitChaos != null ? roundChaos(unitChaos * (t.quantity || 1)) : null,
            tradeUrl: exchangeSlug
              ? buildDirectTradeUrl({ serverId, league, exchangeSlug, exchangeMinimum: t.quantity || 1 })
              : buildDirectTradeUrl({ serverId, league, queryPayload: payload }),
            queryPayload: payload
          }
        })
        items.push({
          subId: boss.subId,
          pairedSubId34: boss.pairedSubId34 || null,
          bossVariantId: boss.bossVariantId || null,
          nameCn: boss.nameCn,
          nameEn: boss.nameEn,
          tradeable: boss.tradeable !== false && tickets.length > 0,
          noteCn: boss.noteCn || '',
          noteEn: boss.noteEn || '',
          l1TotalChaos: allPriced && tickets.length > 0 ? roundChaos(sum) : null,
          tickets
        })
      }
      items.sort((a, b) => {
        if (a.tradeable !== b.tradeable) return a.tradeable ? -1 : 1
        return (a.l1TotalChaos ?? Infinity) - (b.l1TotalChaos ?? Infinity)
      })
      const neededCount = Math.max(0, requiredCount - completedCount)
      return {
        meta: strategyMeta,
        requiredCount,
        completedCount,
        neededCount,
        items
      }
    }

    if (strategyId === 'ch15_currency') {
      const requiredCount = 12
      let completedCount = 0
      const remaining = []
      for (const c of CH15_CURRENCIES) {
        if (completedSet.has(c.subId)) {
          completedCount += 1
          continue
        }
        const l1 = c.fixedChaos != null ? { chaosValue: c.fixedChaos } : lookupCatalogPrice(catalog, [c.nameCn, c.nameEn])
        remaining.push({
          subId: c.subId,
          exchangeSlug: c.exchangeSlug,
          nameCn: c.nameCn,
          nameEn: c.nameEn,
          l1Chaos: l1?.chaosValue ?? null,
          tradeUrl: buildDirectTradeUrl({ serverId, league, exchangeSlug: c.exchangeSlug, exchangeMinimum: 1 })
        })
      }
      remaining.sort((a, b) => (a.l1Chaos ?? Infinity) - (b.l1Chaos ?? Infinity))
      const neededCount = Math.max(0, requiredCount - completedCount)
      const items = remaining.map((item, idx) => ({
        ...item,
        recommendedAction: idx < neededCount ? 'buy' : 'skip'
      }))
      return {
        meta: strategyMeta,
        requiredCount,
        completedCount,
        neededCount,
        recommendedBuy: items.filter((i) => i.recommendedAction === 'buy'),
        recommendedSkip: items.filter((i) => i.recommendedAction === 'skip'),
        items
      }
    }

    if (strategyId === 'ch22_viscera') {
      const requiredCount = 8
      let completedCount = 0
      const remaining = []
      for (const v of CH22_VISCERA_ITEMS) {
        if (completedSet.has(v.subId)) {
          completedCount += 1
          continue
        }
        const l1 = lookupCatalogPrice(catalog, [v.tradeNameCn, v.tradeNameEn, v.textCn, v.textEn])
        const spec = findChallengeItemSpec(`sub:${v.subId}`)
        remaining.push({
          subId: v.subId,
          nameCn: v.textCn,
          nameEn: v.tradeNameEn,
          tradeNameCn: v.tradeNameCn,
          tradeNameEn: v.tradeNameEn,
          l1Chaos: l1?.chaosValue ?? null,
          tradeUrl: buildDirectTradeUrl({ serverId, league, spec })
        })
      }
      remaining.sort((a, b) => (a.l1Chaos ?? Infinity) - (b.l1Chaos ?? Infinity))
      const neededCount = Math.max(0, requiredCount - completedCount)
      return {
        meta: strategyMeta,
        requiredCount,
        completedCount,
        neededCount,
        items: remaining
      }
    }

    return { meta: strategyMeta, items: [] }
  }

  _buildCacheKey({
    strategyId = '',
    specId = '',
    specificInfluence = '',
    groupId = '',
    missingTargetIds = null,
    completedSubItemIds = [],
    topK = null,
    league = ''
  }) {
    const serverId = this.getServerId()
    const sortedCompleted = [...new Set((Array.isArray(completedSubItemIds) ? completedSubItemIds : []).map(String))].sort()
    const sortedMissing = Array.isArray(missingTargetIds)
      ? [...new Set(missingTargetIds.map(String).filter(Boolean))].sort()
      : null
    return JSON.stringify([
      serverId,
      String(league || '').trim(),
      String(strategyId || ''),
      String(specId || ''),
      String(specificInfluence || '').toLowerCase(),
      String(groupId || '').toLowerCase(),
      sortedMissing,
      sortedCompleted,
      Number(topK) || 0
    ])
  }

  _buildQueryKey({ strategyId = '', specId = '', specificInfluence = '', groupId = '', missingTargetIds = null }) {
    if (strategyId === 'maven_invitation_missing') {
      const cleanGroup = String(groupId || '').trim().toLowerCase()
      const cleanTargets = Array.isArray(missingTargetIds)
        ? missingTargetIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
        : []
      if (cleanGroup && cleanTargets.length === 1) {
        return `${strategyId}:${cleanGroup}:${cleanTargets[0]}`
      }
      return cleanGroup ? `${strategyId}:${cleanGroup}` : strategyId
    }
    if (strategyId) {
      return specificInfluence ? `${strategyId}:${String(specificInfluence).toLowerCase()}` : strategyId
    }
    return specId ? `item:${specId}` : 'custom'
  }

  cancelQuery(queryKey = '') {
    const target = String(queryKey || '').trim()
    let cancelledCount = 0
    if (!target || target === 'all') {
      for (const [key, controller] of this.activeControllers.entries()) {
        controller.abort(new DOMException('用户已取消挑战市集查价', 'AbortError'))
        this.activeControllers.delete(key)
        cancelledCount += 1
      }
      return { ok: true, cancelledCount }
    }
    const controller = this.activeControllers.get(target)
    if (controller) {
      controller.abort(new DOMException('用户已取消挑战市集查价', 'AbortError'))
      this.activeControllers.delete(target)
      cancelledCount += 1
    }
    return { ok: true, cancelledCount }
  }

  clearCache() {
    this.cache.clear()
    this.subQueryCache.clear()
  }

  dispose() {
    this.cancelQuery('all')
    this.clearCache()
    this.inFlight.clear()
  }

  _buildSubQueryCacheKey(queryPayload, { serverId = '', league = '', quantity = 1, accountName = '' } = {}) {
    const resolvedServerId = serverId || this.getServerId()
    return JSON.stringify([
      resolvedServerId,
      String(league || '').trim(),
      Math.max(1, Number(quantity) || 1),
      String(accountName || '').trim(),
      stableStringify(queryPayload)
    ])
  }

  _getFreshSubQueryCache(subKey) {
    const cached = this.subQueryCache.get(subKey)
    if (!cached) return null
    if (this.now() - cached.createdAt >= this.cacheTtlMs) {
      this.subQueryCache.delete(subKey)
      return null
    }
    return cached.value
  }

  _hasFreshSubQueryCache(queryPayload, { serverId = '', league = '', quantity = 1, accountName = '' } = {}) {
    const subKey = this._buildSubQueryCacheKey(queryPayload, { serverId, league, quantity, accountName })
    return this._getFreshSubQueryCache(subKey) !== null
  }

  _formatProgressMessage(ctx, normalMessage, resumeTargetLabel = '') {
    const reused = Number(ctx?.resumeStats?.reusedCount) || 0
    if (reused > 0) {
      if (ctx?.lang === 'en') {
        return resumeTargetLabel
          ? `Reused ${reused} cached result(s), fetching ${resumeTargetLabel}...`
          : `Reused ${reused} cached result(s), fetching remaining slots...`
      }
      return resumeTargetLabel
        ? `已复用 ${reused} 项已查结果，正在补查 ${resumeTargetLabel}...`
        : `已复用 ${reused} 项已查结果，正在补查剩余槽位...`
    }
    return normalMessage
  }

  _enqueue(taskFn) {
    const run = this.queueTail.then(taskFn, taskFn)
    this.queueTail = run.then(() => {}, () => {})
    return run
  }

  _normalizeErrorResult(error, queryKey = '', partialResult = null) {
    if (isAbortError(error)) {
      return {
        ok: false,
        code: 'CANCELLED',
        cancelled: true,
        message: '已取消市集查价',
        queryKey,
        ...(partialResult ? { partialResult } : {})
      }
    }
    if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === CHAOS_ERROR_CODES.UNAUTHENTICATED) {
      return {
        ok: false,
        code: 'NOT_LOGGED_IN',
        message: `${this.getServerLabel()}官方市集会话已失效，请重新登录后重试`,
        queryKey,
        ...(partialResult ? { partialResult } : {})
      }
    }
    if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
      const retryAfter = Number(error?.details?.retryAfter) || null
      return {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfter,
        message: error?.message || (retryAfter ? `官方市集请求限流，请在 ${retryAfter} 秒后重试` : '官方市集请求频率受限，请稍后重试'),
        queryKey,
        ...(partialResult ? { partialResult } : {})
      }
    }
    if (error?.code === 'ACCESS_DENIED' || Number(error?.details?.status) === 403) {
      const hint = this.getServerId() === 'international'
        ? '国际服官方市集拒绝访问（403），请检查网络代理/加速器或重新登录官网'
        : '国服官方市集拒绝访问（403），请重新登录国服账号后重试'
      return {
        ok: false,
        code: 'ACCESS_DENIED',
        message: hint,
        queryKey,
        ...(partialResult ? { partialResult } : {})
      }
    }
    return {
      ok: false,
      code: String(error?.code || 'QUERY_FAILED'),
      message: error?.message || `${this.getServerLabel()}官方市集查询失败`,
      queryKey,
      ...(partialResult ? { partialResult } : {})
    }
  }

  /**
   * 执行单次官方市集 `search + fetch(<=10)` 并做自适应限流等待、原子子查询缓存与防钓鱼稳健汇总。
   */
  async _executeSearchAndFetch(queryPayload, {
    league,
    quantity = 1,
    chaosPerDivine = 0,
    accountName = '',
    signal,
    stepIndex = 0,
    forceRefresh = false,
    resumeStats = null,
    onRateLimitWait = null
  } = {}) {
    if (signal?.aborted) {
      throw signal.reason || new DOMException('已取消市集查询', 'AbortError')
    }

    const serverId = this.getServerId()
    const subKey = this._buildSubQueryCacheKey(queryPayload, {
      serverId,
      league,
      quantity,
      accountName
    })

    if (!forceRefresh) {
      const cached = this._getFreshSubQueryCache(subKey)
      if (cached) {
        if (resumeStats) resumeStats.reusedCount += 1
        return structuredClone(cached)
      }
    } else {
      this.subQueryCache.delete(subKey)
    }

    if (!this.tradeClient || typeof this.tradeClient.search !== 'function' || typeof this.tradeClient.fetch !== 'function') {
      throw Object.assign(new Error('官方市集客户端未初始化'), { code: 'CLIENT_UNAVAILABLE' })
    }

    const assertPaceWithinLimit = (group, delayMs) => {
      if (this.tradeClient?.isRateLimited?.(group)) {
        const retryAfter = Math.max(1, Math.ceil(Math.max(1000, delayMs) / 1000))
        const cooldownInfo = this.tradeClient?.getRateLimitCooldownInfo?.(group)
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.RATE_LIMITED,
          `${this.getServerLabel()}官方市集请求限流，请在 ${retryAfter} 秒后重试`,
          {
            retryAfter,
            retryAt: cooldownInfo?.retryAt || (this.now() + retryAfter * 1000),
            localCooldown: true,
            ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
          }
        )
      }
      if (this.maxAutoPaceWaitMs > 0 && delayMs > this.maxAutoPaceWaitMs) {
        const retryAfter = Math.max(1, Math.ceil(delayMs / 1000))
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.RATE_LIMITED,
          `${this.getServerLabel()}官方市集请求频率受限，请在 ${retryAfter} 秒后重试`,
          { retryAfter, retryAt: this.now() + retryAfter * 1000, localCooldown: true }
        )
      }
    }

    const networkStepIndex = resumeStats ? resumeStats.fetchedCount : stepIndex
    const searchDelay = Math.max(0, Number(this.tradeClient.getRecommendedDelayMs?.('search')) || 0)
    assertPaceWithinLimit('search', searchDelay)
    if (networkStepIndex > 0 && searchDelay > 0) {
      if (searchDelay > 1200) onRateLimitWait?.(Math.ceil(searchDelay / 1000))
      await this.waitImpl(searchDelay, signal)
    } else if (searchDelay > 1200) {
      onRateLimitWait?.(Math.ceil(searchDelay / 1000))
      await this.waitImpl(searchDelay, signal)
    }

    const searchRes = await this.tradeClient.search(league, queryPayload, { signal })
    if (resumeStats) resumeStats.fetchedCount += 1
    const queryId = encodeTradeQueryId(searchRes?.id)
    const tradeUrl = buildDirectTradeUrl({ serverId, league, queryId })
    const ids = Array.isArray(searchRes?.result)
      ? searchRes.result.slice(0, 10)
      : (searchRes?.result && typeof searchRes.result === 'object' ? Object.keys(searchRes.result).slice(0, 10) : [])

    let summary
    if (!ids.length) {
      summary = summarizePurchaseListings([], {
        quantity,
        accountName,
        chaosPerDivine,
        total: Number(searchRes?.total) || 0,
        tradeUrl,
        queryId
      })
    } else {
      const fetchDelay = Math.max(0, Number(this.tradeClient.getRecommendedDelayMs?.('fetch')) || 0)
      assertPaceWithinLimit('fetch', fetchDelay)
      if (fetchDelay > 0) {
        if (fetchDelay > 1200) onRateLimitWait?.(Math.ceil(fetchDelay / 1000))
        await this.waitImpl(fetchDelay, signal)
      }

      const fetched = await this.tradeClient.fetch(queryId, ids, { signal, league })
      summary = summarizePurchaseListings(fetched?.result || [], {
        quantity,
        accountName,
        chaosPerDivine,
        total: Number(searchRes?.total) || ids.length,
        tradeUrl,
        queryId
      })
    }

    this.subQueryCache.set(subKey, {
      createdAt: this.now(),
      value: structuredClone(summary)
    })
    return summary
  }

  /**
   * 按需执行 L2 官方市集比价/查价（仅用户点击按钮触发）。
   */
  async runMarketQuery({
    strategyId = '',
    specId = '',
    spec = null,
    completedSubItemIds = [],
    specificInfluence = '',
    influence = '',
    groupId = '',
    missingTargetIds = null,
    topK = null,
    forceRefresh = false,
    resume = false,
    league = '',
    lang = 'zh',
    onProgress = null
  } = {}) {
    const effectiveForceRefresh = resume === true ? false : Boolean(forceRefresh)
    const resolvedInfluence = String(specificInfluence || influence || '').trim().toLowerCase()
    const resolvedGroupId = String(groupId || '').trim().toLowerCase()
    const resolvedMissingIds = Array.isArray(missingTargetIds)
      ? [...new Set(missingTargetIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))]
      : null
    const sId = String(strategyId || '').trim()
    const spId = String(specId || '').trim()
    const serverId = this.getServerId()
    const targetLeague = this.resolveLeague(league)
    const queryKey = this._buildQueryKey({
      strategyId: sId,
      specId: spId,
      specificInfluence: resolvedInfluence,
      groupId: resolvedGroupId,
      missingTargetIds: resolvedMissingIds
    })

    // 1. L1-only 策略（如 #15 玩转通货）绝不发官方市集请求，直接走 L1 秒出
    if (sId && CHALLENGE_STRATEGY_SPECS[sId]?.l1Only) {
      const l1 = await this.getL1Overview({ strategyId: sId, completedSubItemIds, league: targetLeague, lang })
      return { ...l1, queryKey, fromCache: false }
    }

    // 2. 基础校验：策略/单品存在性 + 赛季 + 国服登录检查
    if (sId && !CHALLENGE_STRATEGY_SPECS[sId]) {
      return { ok: false, code: 'UNKNOWN_STRATEGY', message: `未知的挑战比价策略：${sId}`, queryKey }
    }
    if (!sId && !spId && !spec) {
      return { ok: false, code: 'INVALID_REQUEST', message: '请提供要查询的策略或物品配置', queryKey }
    }
    if (sId === 'ch20_influenced_set' && resolvedInfluence && !CLASSIC_INFLUENCE_BY_KEY[resolvedInfluence]) {
      return { ok: false, code: 'INVALID_INFLUENCE', message: `仅支持 6 种经典老势力，不支持：${resolvedInfluence}`, queryKey }
    }
    if (!targetLeague) {
      return {
        ok: false,
        code: 'NO_LEAGUE',
        message: `请先在「设置 → 账号与赛季」中选择${this.getServerLabel()}赛季后再查实价`,
        queryKey
      }
    }

    const authStatus = this.auth?.getStatus?.() || {}
    if (serverId === 'cn' && !authStatus.authenticated) {
      return {
        ok: false,
        code: 'NOT_LOGGED_IN',
        message: '国服官方市集查询需先登录国服账号，请前往「设置 → 账号与赛季」或点击「登录官网」（直达链接与本地参考价不受影响）',
        queryKey
      }
    }

    // 3. 20 分钟缓存命中（非强制刷新）
    const cacheKey = this._buildCacheKey({
      strategyId: sId,
      specId: spId,
      specificInfluence: resolvedInfluence,
      groupId: resolvedGroupId,
      missingTargetIds: resolvedMissingIds,
      completedSubItemIds,
      topK,
      league: targetLeague
    })
    if (!effectiveForceRefresh) {
      const cached = this.cache.get(cacheKey)
      if (cached && this.now() - cached.createdAt < this.cacheTtlMs) {
        return {
          ...structuredClone(cached.value),
          fromCache: true,
          cachedAt: cached.createdAt
        }
      }
    }

    // 4. 按 requestKey 去重（防止连点重复排入队列）
    if (this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey)
    }

    const controller = new AbortController()
    this.activeControllers.set(queryKey, controller)
    const signal = controller.signal

    const emitProgress = (payload) => {
      onProgress?.({
        queryKey,
        strategyId: sId || null,
        specId: spId || null,
        ...payload
      })
    }

    const promise = this._enqueue(async () => {
      if (signal.aborted) {
        return this._normalizeErrorResult(signal.reason || new DOMException('已取消', 'AbortError'), queryKey)
      }
      const catalog = await this.loadL1Catalog(targetLeague)
      const chaosPerDivine = this.resolveChaosPerDivine(targetLeague, catalog)
      const accountName = this.resolveAccountName()
      const completedSet = new Set(Array.isArray(completedSubItemIds) ? completedSubItemIds.map(String) : [])

      const resumeStats = { reusedCount: 0, fetchedCount: 0 }
      const ctx = {
        serverId,
        league: targetLeague,
        catalog,
        chaosPerDivine,
        accountName,
        completedSet,
        specificInfluence: resolvedInfluence,
        groupId: resolvedGroupId,
        missingTargetIds: resolvedMissingIds,
        topK: Number(topK) > 0 ? Math.trunc(Number(topK)) : null,
        forceRefresh: effectiveForceRefresh,
        resumeStats,
        lang,
        signal,
        queryKey,
        emitProgress
      }

      let result
      if (sId === 'ch20_unique') {
        result = await this._runCh20Unique(ctx)
      } else if (sId === 'ch20_influence') {
        result = await this._runCh20Influence(ctx)
      } else if (sId === 'ch20_influenced_set') {
        result = await this._runCh20InfluencedSet(ctx)
      } else if (sId === 'ch19_25_corrupted_card') {
        result = await this._runCh1925CorruptedCard(ctx)
      } else if (sId === 'ch23_unique_maps') {
        result = await this._runCh23UniqueMaps(ctx)
      } else if (sId === 'ch25_tainted_currency') {
        result = await this._runCh25TaintedCurrency(ctx)
      } else if (sId === 'ch28_league_boss' || sId === 'ch34_pinnacle_boss' || sId === 'ch39_uber_boss') {
        result = await this._runBossTicketStrategy(sId, ctx)
      } else if (sId === 'ch22_viscera') {
        result = await this._runCh22Viscera(ctx)
      } else if (sId === 'maven_invitation_missing') {
        result = await this._runMavenInvitationMissing(ctx)
      } else {
        const resolvedSpec = spec || findChallengeItemSpec(spId)
        if (!resolvedSpec) {
          return { ok: false, code: 'UNKNOWN_SPEC', message: `未找到物品查询配置：${spId}`, queryKey }
        }
        result = await this._runSingleItem(resolvedSpec, ctx)
      }

      if (result?.ok) {
        const createdAt = this.now()
        const finalPayload = {
          ...result,
          tier: 'L2',
          serverId,
          league: targetLeague,
          chaosPerDivine,
          queryKey,
          fromCache: false,
          reusedSubQueryCount: resumeStats.reusedCount,
          checkedAt: new Date(createdAt).toISOString()
        }
        this.cache.set(cacheKey, { createdAt, value: structuredClone(finalPayload) })
        return finalPayload
      }
      return result
    }).finally(() => {
      this.inFlight.delete(cacheKey)
      if (this.activeControllers.get(queryKey) === controller) {
        this.activeControllers.delete(queryKey)
      }
    })

    this.inFlight.set(cacheKey, promise)
    return promise
  }

  async _runSingleItem(spec, ctx) {
    const { serverId, league, chaosPerDivine, accountName, forceRefresh, resumeStats, signal, emitProgress, queryKey } = ctx
    const quantity = Math.max(1, Number(spec.quantity) || 1)
    const payload = buildTradeQueryPayload({ serverId, spec })
    emitProgress({ stage: 'single_item', current: 0, total: 1, message: `正在查询 ${spec.nameCn || spec.nameEn}...` })
    try {
      const summary = await this._executeSearchAndFetch(payload, {
        league,
        quantity,
        chaosPerDivine,
        accountName,
        signal,
        stepIndex: 0,
        forceRefresh,
        resumeStats
      })
      const item = {
        specId: spec.id || '',
        nameCn: spec.displayNameCn || spec.nameCn || '',
        nameEn: spec.displayNameEn || spec.nameEn || '',
        quantity,
        ...summary
      }
      emitProgress({ stage: 'done', current: 1, total: 1, message: '查询完成', partialResult: { item } })
      return { ok: true, kind: 'single_item', item }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey)
    }
  }

  async _runCh20Unique(ctx) {
    const { serverId, league, catalog, chaosPerDivine, accountName, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1('ch20_unique', { serverId, league, catalog, completedSet: new Set(), lang })
    const allCandidates = l1.candidates || []

    // 精选 Top 3 方案进入 L2 核验：必保 3 合 1 Top 1 + 西里的嗜血之矢 + 最便宜的另一个固定配方（或第 2 个 3 合 1）
    const selected = []
    const pushUnique = (c) => {
      if (c && !selected.some((x) => x.id === c.id)) selected.push(c)
    }
    pushUnique(allCandidates.find((c) => c.type === 'three_for_one'))
    pushUnique(allCandidates.find((c) => c.id === 'hyrris_bite'))
    for (const c of allCandidates) {
      if (selected.length >= 3) break
      pushUnique(c)
    }

    const totalParts = selected.reduce((acc, r) => acc + r.parts.length, 0)
    let doneParts = 0
    const verifiedRecipes = []

    emitProgress({
      stage: 'verifying_recipes',
      current: 0,
      total: totalParts,
      message: `正在实时核验 Top ${selected.length} 传奇配方...`
    })

    try {
      for (const recipe of selected) {
        const verifiedParts = []
        let totalChaos = Number(recipe.extraVendorCostChaos || 0)
        let allPartsAvailable = true

        for (const part of recipe.parts) {
          const isCached = !forceRefresh && this._hasFreshSubQueryCache(part.queryPayload, {
            serverId,
            league,
            quantity: part.quantity || 1,
            accountName
          })
          if (!isCached) {
            emitProgress({
              stage: 'verifying_recipes',
              current: doneParts,
              total: totalParts,
              message: this._formatProgressMessage(
                ctx,
                `正在核验 ${part.nameCn} (${doneParts + 1}/${totalParts})...`,
                `${part.nameCn} (${doneParts + 1}/${totalParts})`
              ),
              ...(verifiedRecipes.length ? { partialResult: { recipes: [...verifiedRecipes], l1Candidates: allCandidates } } : {})
            })
          }
          const summary = await this._executeSearchAndFetch(part.queryPayload, {
            league,
            quantity: part.quantity || 1,
            chaosPerDivine,
            accountName,
            signal,
            stepIndex: doneParts,
            forceRefresh,
            resumeStats
          })
          doneParts += 1
          if (summary.robustChaos != null) {
            totalChaos += summary.robustChaos
          } else {
            allPartsAvailable = false
          }
          verifiedParts.push({
            id: part.id,
            nameCn: part.nameCn,
            nameEn: part.nameEn,
            quantity: part.quantity || 1,
            ...summary
          })
        }

        verifiedRecipes.push({
          id: recipe.id,
          type: recipe.type,
          titleCn: recipe.titleCn,
          titleEn: recipe.titleEn,
          formulaCn: recipe.formulaCn,
          formulaEn: recipe.formulaEn,
          extraVendorCostChaos: recipe.extraVendorCostChaos || 0,
          available: allPartsAvailable,
          totalChaos: allPartsAvailable ? roundChaos(totalChaos) : null,
          parts: verifiedParts
        })
        verifiedRecipes.sort((a, b) => (a.totalChaos ?? Infinity) - (b.totalChaos ?? Infinity))
        emitProgress({
          stage: 'verifying_recipes',
          current: doneParts,
          total: totalParts,
          message: resumeStats.reusedCount > 0 && resumeStats.fetchedCount === 0
            ? this._formatProgressMessage(ctx, `已完成 ${recipe.titleCn}`)
            : `已完成 ${recipe.titleCn}`,
          partialResult: { recipes: [...verifiedRecipes], l1Candidates: allCandidates }
        })
      }

      emitProgress({
        stage: 'done',
        current: totalParts,
        total: totalParts,
        message: '传奇配方比价完成',
        partialResult: { recipes: verifiedRecipes, l1Candidates: allCandidates }
      })
      return {
        ok: true,
        strategyId: 'ch20_unique',
        kind: 'vendor_recipe_compare',
        recipes: verifiedRecipes,
        l1Candidates: allCandidates
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, { recipes: verifiedRecipes, l1Candidates: allCandidates })
    }
  }

  async _runCh20Influence(ctx) {
    const { serverId, league, chaosPerDivine, accountName, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const recipes = []
    const total = CH20_INFLUENCE_RECIPES.length
    const pitfallWarning = lang === 'en' ? CH20_INFLUENCE_PITFALL_NOTE.en : CH20_INFLUENCE_PITFALL_NOTE.zh

    emitProgress({
      stage: 'verifying_influence',
      current: 0,
      total,
      message: '正在查询 2 种 1 件老势力低价配方（排除古灵）...'
    })

    try {
      for (let i = 0; i < CH20_INFLUENCE_RECIPES.length; i += 1) {
        const def = CH20_INFLUENCE_RECIPES[i]
        const payload = buildTradeQueryPayload({ serverId, spec: def.part.querySpec })
        const isCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
          serverId,
          league,
          quantity: 1,
          accountName
        })
        if (!isCached) {
          emitProgress({
            stage: 'verifying_influence',
            current: i,
            total,
            message: this._formatProgressMessage(
              ctx,
              `正在查询 ${def.part.nameCn} (${i + 1}/${total})...`,
              `${def.part.nameCn} (${i + 1}/${total})`
            ),
            ...(recipes.length ? { partialResult: { recipes: [...recipes], pitfallWarning } } : {})
          })
        }
        const summary = await this._executeSearchAndFetch(payload, {
          league,
          quantity: 1,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: i,
          forceRefresh,
          resumeStats
        })
        recipes.push({
          id: def.id,
          titleCn: def.titleCn,
          titleEn: def.titleEn,
          formulaCn: def.formulaCn,
          formulaEn: def.formulaEn,
          available: summary.robustChaos != null,
          totalChaos: summary.robustChaos,
          parts: [
            {
              id: def.part.id,
              nameCn: def.part.nameCn,
              nameEn: def.part.nameEn,
              quantity: 1,
              ...summary
            }
          ]
        })
        recipes.sort((a, b) => (a.totalChaos ?? Infinity) - (b.totalChaos ?? Infinity))
        emitProgress({
          stage: 'verifying_influence',
          current: i + 1,
          total,
          message: isCached
            ? this._formatProgressMessage(ctx, `已完成 ${def.titleCn}`)
            : `已完成 ${def.titleCn}`,
          partialResult: { recipes: [...recipes], pitfallWarning }
        })
      }

      return {
        ok: true,
        strategyId: 'ch20_influence',
        kind: 'vendor_recipe_compare',
        pitfallWarning,
        pitfallNoteCn: CH20_INFLUENCE_PITFALL_NOTE.zh,
        pitfallNoteEn: CH20_INFLUENCE_PITFALL_NOTE.en,
        recipes
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, { recipes, pitfallWarning })
    }
  }

  /**
   * #20.4 同势力稀有套装（崇高石）：
   * - 指定 `specificInfluence`：单点独查该老势力全部 8 槽位（~8 次 search）；
   * - 默认全量对比：两阶段瓶颈饰品剪枝 Top 2（6 势力项链 -> Top 3 戒指×2+腰带 -> Top 2 其余 5 槽位，共 ~22 次 search）。
   */
  async _runCh20InfluencedSet(ctx) {
    const {
      serverId,
      league,
      chaosPerDivine,
      accountName,
      specificInfluence,
      forceRefresh,
      resumeStats,
      signal,
      emitProgress,
      queryKey
    } = ctx
    let stepIndex = 0

    const querySlot = async (infKey, slotDef, { onBeforeNetworkFetch = null } = {}) => {
      const payload = buildInfluencedSlotQueryPayload({
        serverId,
        influenceKey: infKey,
        category: slotDef.category
      })
      const mainCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
        serverId,
        league,
        quantity: slotDef.quantity,
        accountName
      })
      if (!mainCached) {
        onBeforeNetworkFetch?.(slotDef.labelCn)
      }
      const summary = await this._executeSearchAndFetch(payload, {
        league,
        quantity: slotDef.quantity,
        chaosPerDivine,
        accountName,
        signal,
        stepIndex: stepIndex++,
        forceRefresh,
        resumeStats
      })

      let fallbackCached = true
      // 双手武器断货或 > 5C 时自动补查 2 件单手武器取更便宜方案
      if (slotDef.fallbackCategory && (summary.robustChaos == null || summary.robustChaos > 5)) {
        const fallbackPayload = buildInfluencedSlotQueryPayload({
          serverId,
          influenceKey: infKey,
          category: slotDef.fallbackCategory
        })
        fallbackCached = !forceRefresh && this._hasFreshSubQueryCache(fallbackPayload, {
          serverId,
          league,
          quantity: slotDef.fallbackQuantity || 2,
          accountName
        })
        if (!fallbackCached) {
          onBeforeNetworkFetch?.('单手武器 ×2')
        }
        const fbSummary = await this._executeSearchAndFetch(fallbackPayload, {
          league,
          quantity: slotDef.fallbackQuantity || 2,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: stepIndex++,
          forceRefresh,
          resumeStats
        })
        if (fbSummary.robustChaos != null && (summary.robustChaos == null || fbSummary.robustChaos < summary.robustChaos)) {
          return {
            fromSubCache: mainCached && fallbackCached,
            slot: {
              slotId: slotDef.id,
              category: slotDef.fallbackCategory,
              labelCn: '单手武器 ×2（比双手便宜）',
              labelEn: '1H Weapon x2 (cheaper than 2H)',
              usedFallback: true,
              ...fbSummary
            }
          }
        }
      }

      return {
        fromSubCache: mainCached && fallbackCached,
        slot: {
          slotId: slotDef.id,
          category: slotDef.category,
          labelCn: slotDef.labelCn,
          labelEn: slotDef.labelEn,
          usedFallback: false,
          ...summary
        }
      }
    }

    const summarizeSet = (infObj, slotMap) => {
      const slots = INFLUENCED_SET_SLOTS.map((s) => slotMap[s.id] || null).filter(Boolean)
      const complete = slots.length === INFLUENCED_SET_SLOTS.length && slots.every((s) => s.robustChaos != null)
      const knownChaos = slots.reduce((acc, s) => acc + (s.robustChaos || 0), 0)
      return {
        influenceKey: infObj.key,
        nameCn: infObj.nameCn,
        nameEn: infObj.nameEn,
        statId: infObj.statId,
        complete,
        queriedSlots: slots.length,
        totalSlots: INFLUENCED_SET_SLOTS.length,
        totalChaos: slots.length > 0 ? roundChaos(knownChaos) : null,
        slots
      }
    }

    // 单点独查模式（~8 次 search）
    if (specificInfluence) {
      const infObj = CLASSIC_INFLUENCE_BY_KEY[specificInfluence]
      const slotMap = {}
      const total = INFLUENCED_SET_SLOTS.length
      emitProgress({
        stage: 'single_influence',
        current: 0,
        total,
        message: `正在独查「${infObj.nameCn}」全套 ${total} 槽位...`
      })
      try {
        for (let i = 0; i < INFLUENCED_SET_SLOTS.length; i += 1) {
          const slotDef = INFLUENCED_SET_SLOTS[i]
          const { slot, fromSubCache } = await querySlot(infObj.key, slotDef, {
            onBeforeNetworkFetch: (label) => {
              if (resumeStats.reusedCount > 0) {
                emitProgress({
                  stage: 'single_influence',
                  current: i,
                  total,
                  message: this._formatProgressMessage(
                    ctx,
                    `正在独查「${infObj.nameCn}」· ${label} (${i + 1}/${total})...`,
                    `${infObj.nameCn} · ${label} (${i + 1}/${total})`
                  ),
                  partialResult: { mode: 'single', sets: [summarizeSet(infObj, slotMap)] }
                })
              }
            }
          })
          slotMap[slotDef.id] = slot
          emitProgress({
            stage: 'single_influence',
            current: i + 1,
            total,
            message: fromSubCache
              ? this._formatProgressMessage(ctx, `「${infObj.nameCn}」已完成 ${slotDef.labelCn} (${i + 1}/${total})`)
              : `「${infObj.nameCn}」已完成 ${slotDef.labelCn} (${i + 1}/${total})`,
            partialResult: { mode: 'single', sets: [summarizeSet(infObj, slotMap)] }
          })
        }
        const finalSet = summarizeSet(infObj, slotMap)
        return {
          ok: true,
          strategyId: 'ch20_influenced_set',
          kind: 'influenced_set_compare',
          mode: 'single',
          searchCount: resumeStats.fetchedCount,
          sets: [finalSet],
          screenedInfluences: [finalSet]
        }
      } catch (error) {
        return this._normalizeErrorResult(error, queryKey, { mode: 'single', sets: [summarizeSet(infObj, slotMap)] })
      }
    }

    // 默认两阶段瓶颈剪枝扫描 Top 2（6 项链 -> Top 3 戒指+腰带 -> Top 2 剩余 5 槽位，总计约 22 次 search）
    const amuletSlot = INFLUENCED_SET_SLOTS.find((s) => s.id === 'amulet')
    const ringSlot = INFLUENCED_SET_SLOTS.find((s) => s.id === 'ring')
    const beltSlot = INFLUENCED_SET_SLOTS.find((s) => s.id === 'belt')
    const remainingSlots = INFLUENCED_SET_SLOTS.filter((s) => s.stage === 'remaining')

    const slotMapsByInf = Object.fromEntries(CLASSIC_INFLUENCES.map((inf) => [inf.key, {}]))
    const buildPartial = (phase, top2Keys = []) => {
      const screened = CLASSIC_INFLUENCES
        .map((inf) => summarizeSet(inf, slotMapsByInf[inf.key]))
        .filter((s) => s.queriedSlots > 0)
        .sort(compareInfluencedSets)
      const sets = top2Keys.length
        ? top2Keys
          .map((k) => summarizeSet(CLASSIC_INFLUENCE_BY_KEY[k], slotMapsByInf[k]))
          .sort(compareInfluencedSets)
        : screened
      const prunedOutInfluences = top2Keys.length
        ? CLASSIC_INFLUENCES
          .filter((inf) => !top2Keys.includes(inf.key))
          .map((inf) => summarizeSet(inf, slotMapsByInf[inf.key]))
          .filter((s) => s.queriedSlots > 0)
        : []
      return {
        mode: 'pruned_top2',
        phase,
        sets,
        screenedInfluences: screened,
        ...(prunedOutInfluences.length ? { prunedOutInfluences } : {})
      }
    }

    const estimatedTotal = 6 + 6 + 10 // 22 searches
    let completedSteps = 0
    let top2Keys = []

    try {
      // Stage 1A: 6 老势力瓶颈项链初筛
      emitProgress({
        stage: 'bottleneck_amulet',
        current: 0,
        total: estimatedTotal,
        message: '第 1/3 阶段：对比 6 种经典老势力稀有项链底价...'
      })
      for (const inf of CLASSIC_INFLUENCES) {
        const { slot, fromSubCache } = await querySlot(inf.key, amuletSlot, {
          onBeforeNetworkFetch: (label) => {
            if (resumeStats.reusedCount > 0) {
              emitProgress({
                stage: 'bottleneck_amulet',
                current: completedSteps,
                total: estimatedTotal,
                message: this._formatProgressMessage(
                  ctx,
                  `第 1/3 阶段：正在查询 ${inf.nameCn} ${label} (${completedSteps + 1}/6)`,
                  `${inf.nameCn} · ${label} (${completedSteps + 1}/${estimatedTotal})`
                ),
                partialResult: buildPartial('bottleneck_amulet')
              })
            }
          }
        })
        slotMapsByInf[inf.key].amulet = slot
        completedSteps += 1
        emitProgress({
          stage: 'bottleneck_amulet',
          current: completedSteps,
          total: estimatedTotal,
          message: fromSubCache
            ? this._formatProgressMessage(ctx, `第 1/3 阶段：已查 ${inf.nameCn} 项链 (${completedSteps}/6)`)
            : `第 1/3 阶段：已查 ${inf.nameCn} 项链 (${completedSteps}/6)`,
          partialResult: buildPartial('bottleneck_amulet')
        })
      }

      // 选出项链最便宜的前 3 个有货势力晋级 Stage 1B
      const rankedAfterAmulet = CLASSIC_INFLUENCES
        .map((inf) => ({ key: inf.key, chaos: slotMapsByInf[inf.key].amulet?.robustChaos ?? Infinity }))
        .sort((a, b) => a.chaos - b.chaos)
      const top3Keys = rankedAfterAmulet.slice(0, 3).map((x) => x.key)

      // Stage 1B: Top 3 势力补查 戒指×2 + 腰带
      for (const infKey of top3Keys) {
        const infObj = CLASSIC_INFLUENCE_BY_KEY[infKey]
        const ringRes = await querySlot(infKey, ringSlot, {
          onBeforeNetworkFetch: (label) => {
            if (resumeStats.reusedCount > 0) {
              emitProgress({
                stage: 'bottleneck_accessories',
                current: completedSteps,
                total: estimatedTotal,
                message: this._formatProgressMessage(
                  ctx,
                  `第 2/3 阶段：正在查询 ${infObj.nameCn} ${label} (${completedSteps + 1}/${estimatedTotal})`,
                  `${infObj.nameCn} · ${label} (${completedSteps + 1}/${estimatedTotal})`
                ),
                partialResult: buildPartial('bottleneck_accessories')
              })
            }
          }
        })
        slotMapsByInf[infKey].ring = ringRes.slot
        completedSteps += 1
        emitProgress({
          stage: 'bottleneck_accessories',
          current: completedSteps,
          total: estimatedTotal,
          message: ringRes.fromSubCache
            ? this._formatProgressMessage(ctx, `第 2/3 阶段：已查 ${infObj.nameCn} 戒指 ×2 (${completedSteps}/${estimatedTotal})`)
            : `第 2/3 阶段：已查 ${infObj.nameCn} 戒指 ×2 (${completedSteps}/${estimatedTotal})`,
          partialResult: buildPartial('bottleneck_accessories')
        })

        const beltRes = await querySlot(infKey, beltSlot, {
          onBeforeNetworkFetch: (label) => {
            if (resumeStats.reusedCount > 0) {
              emitProgress({
                stage: 'bottleneck_accessories',
                current: completedSteps,
                total: estimatedTotal,
                message: this._formatProgressMessage(
                  ctx,
                  `第 2/3 阶段：正在查询 ${infObj.nameCn} ${label} (${completedSteps + 1}/${estimatedTotal})`,
                  `${infObj.nameCn} · ${label} (${completedSteps + 1}/${estimatedTotal})`
                ),
                partialResult: buildPartial('bottleneck_accessories')
              })
            }
          }
        })
        slotMapsByInf[infKey].belt = beltRes.slot
        completedSteps += 1
        emitProgress({
          stage: 'bottleneck_accessories',
          current: completedSteps,
          total: estimatedTotal,
          message: beltRes.fromSubCache
            ? this._formatProgressMessage(ctx, `第 2/3 阶段：已查 ${infObj.nameCn} 腰带 (${completedSteps}/${estimatedTotal})`)
            : `第 2/3 阶段：已查 ${infObj.nameCn} 腰带 (${completedSteps}/${estimatedTotal})`,
          partialResult: buildPartial('bottleneck_accessories')
        })
      }

      // 算出 4 件饰品小计，锁定最便宜 Top 2 势力
      const rankedAfterAccessories = top3Keys
        .map((infKey) => {
          const m = slotMapsByInf[infKey]
          const allOk = m.amulet?.robustChaos != null && m.ring?.robustChaos != null && m.belt?.robustChaos != null
          const subtotal = (m.amulet?.robustChaos ?? 9999) + (m.ring?.robustChaos ?? 9999) + (m.belt?.robustChaos ?? 9999)
          return { key: infKey, allOk, subtotal }
        })
        .sort((a, b) => {
          if (a.allOk !== b.allOk) return a.allOk ? -1 : 1
          return a.subtotal - b.subtotal
        })
      top2Keys = rankedAfterAccessories.slice(0, 2).map((x) => x.key)

      // Stage 2: Top 2 势力补全其余 5 槽位
      for (const infKey of top2Keys) {
        const infObj = CLASSIC_INFLUENCE_BY_KEY[infKey]
        for (const slotDef of remainingSlots) {
          const { slot, fromSubCache } = await querySlot(infKey, slotDef, {
            onBeforeNetworkFetch: (label) => {
              if (resumeStats.reusedCount > 0) {
                emitProgress({
                  stage: 'remaining_slots',
                  current: completedSteps,
                  total: estimatedTotal,
                  message: this._formatProgressMessage(
                    ctx,
                    `第 3/3 阶段：正在补查 ${infObj.nameCn} · ${label} (${completedSteps + 1}/${estimatedTotal})`,
                    `${infObj.nameCn} · ${label} (${completedSteps + 1}/${estimatedTotal})`
                  ),
                  partialResult: buildPartial('remaining_slots', top2Keys)
                })
              }
            }
          })
          slotMapsByInf[infKey][slotDef.id] = slot
          completedSteps += 1
          emitProgress({
            stage: 'remaining_slots',
            current: completedSteps,
            total: estimatedTotal,
            message: fromSubCache
              ? this._formatProgressMessage(ctx, `第 3/3 阶段：${infObj.nameCn} · ${slotDef.labelCn} (${completedSteps}/${estimatedTotal})`)
              : `第 3/3 阶段：${infObj.nameCn} · ${slotDef.labelCn} (${completedSteps}/${estimatedTotal})`,
            partialResult: buildPartial('remaining_slots', top2Keys)
          })
        }
      }

      const finalData = buildPartial('done', top2Keys)
      emitProgress({
        stage: 'done',
        current: completedSteps,
        total: completedSteps,
        message: '同势力稀有套装比价完成',
        partialResult: finalData
      })

      return {
        ok: true,
        strategyId: 'ch20_influenced_set',
        kind: 'influenced_set_compare',
        mode: 'pruned_top2',
        searchCount: resumeStats.fetchedCount,
        sets: finalData.sets,
        screenedInfluences: finalData.screenedInfluences,
        prunedOutInfluences: finalData.prunedOutInfluences || []
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, buildPartial('interrupted', top2Keys))
    }
  }

  async _runCh1925CorruptedCard(ctx) {
    const { serverId, league, catalog, chaosPerDivine, accountName, topK, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1('ch19_25_corrupted_card', { serverId, league, catalog, completedSet: new Set(), lang })
    const desiredCount = Math.min(topK || 4, l1.items.length)
    // 遇到市集 0 挂单的冷门卡时自动向后顺延补查，最多探测 maxProbeCount 张以兼顾有货率与限流预算
    const maxProbeCount = Math.min(Math.max(desiredCount * 2, 8), l1.items.length)
    const available = []
    const emptyVerified = []
    let probedCount = 0

    const buildCurrentItems = () => (
      available.length > 0
        ? available.slice(0, desiredCount)
        : emptyVerified.slice(0, desiredCount)
    )

    try {
      for (let i = 0; i < maxProbeCount && available.length < desiredCount; i += 1) {
        const card = l1.items[i]
        const payload = buildTradeQueryPayload({
          serverId,
          spec: { typeCn: card.nameCn, typeEn: card.nameEn }
        })
        const isCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
          serverId,
          league,
          quantity: 1,
          accountName
        })
        const remainingNeeded = desiredCount - available.length
        const plannedTotal = Math.min(maxProbeCount, i + remainingNeeded)
        if (!isCached) {
          emitProgress({
            stage: 'verifying_cards',
            current: i,
            total: plannedTotal,
            message: this._formatProgressMessage(
              ctx,
              `正在核验腐化命运卡：${card.nameCn} (${i + 1}/${plannedTotal})`,
              `${card.nameCn} (${i + 1}/${plannedTotal})`
            ),
            ...(probedCount > 0
              ? {
                  partialResult: {
                    totalPoolCount: l1.totalPoolCount,
                    items: buildCurrentItems(),
                    skippedEmptyCount: emptyVerified.length,
                    probedCount,
                    allEmpty: false,
                    l1Items: l1.items
                  }
                }
              : {})
          })
        }
        const summary = await this._executeSearchAndFetch(payload, {
          league,
          quantity: 1,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: i,
          forceRefresh,
          resumeStats
        })
        probedCount += 1
        const stack = card.stackSize || 1
        const hasListings = summary.unitChaos != null && Number(summary.sampleCount) > 0
        const setChaos = hasListings ? roundChaos(summary.unitChaos * stack) : null
        const entry = {
          ...card,
          ...summary,
          verified: true,
          noListings: !hasListings,
          setChaos,
          x15Chaos: setChaos != null ? roundChaos(setChaos * 15) : null,
          x50Chaos: setChaos != null ? roundChaos(setChaos * 50) : null
        }
        if (hasListings) {
          available.push(entry)
          available.sort((a, b) => (a.setChaos ?? Infinity) - (b.setChaos ?? Infinity))
        } else {
          emptyVerified.push(entry)
        }
      }
      const finalItems = buildCurrentItems()
      const finalPayload = {
        totalPoolCount: l1.totalPoolCount,
        items: finalItems,
        skippedEmptyCount: emptyVerified.length,
        probedCount,
        allEmpty: probedCount > 0 && available.length === 0,
        l1Items: l1.items
      }
      emitProgress({
        stage: 'done',
        current: probedCount,
        total: Math.max(probedCount, desiredCount),
        message: available.length > 0 ? '腐化命运卡核验完成' : '已核验常见腐化命运卡（当前暂无在售挂单）',
        partialResult: finalPayload
      })
      return {
        ok: true,
        strategyId: 'ch19_25_corrupted_card',
        kind: 'pick_cheapest_k',
        ...finalPayload
      }
    } catch (error) {
      // 仅在至少完成 1 次有效核验时透出局部结果，且中断分支绝不可置 allEmpty: true
      const partialResult = probedCount > 0
        ? {
            totalPoolCount: l1.totalPoolCount,
            items: buildCurrentItems(),
            skippedEmptyCount: emptyVerified.length,
            probedCount,
            allEmpty: false,
            l1Items: l1.items
          }
        : null
      return this._normalizeErrorResult(error, queryKey, partialResult)
    }
  }

  async _runCh23UniqueMaps(ctx) {
    const { serverId, league, catalog, completedSet, chaosPerDivine, accountName, topK, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1('ch23_unique_maps', { serverId, league, catalog, completedSet, lang })
    const buyPool = l1.recommendedBuy.length ? l1.recommendedBuy : l1.items
    const verifyCount = Math.min(topK || 5, buyPool.length)
    const targets = buyPool.slice(0, verifyCount)
    const verifiedBySub = new Map()

    const mergeList = () => {
      const merged = l1.items.map((item) => {
        const v = verifiedBySub.get(item.subId)
        return v ? { ...item, ...v, verified: true } : { ...item, verified: false }
      })
      merged.sort((a, b) => {
        const pa = a.verified ? (a.robustChaos ?? Infinity) : (a.l1Chaos ?? Infinity)
        const pb = b.verified ? (b.robustChaos ?? Infinity) : (b.l1Chaos ?? Infinity)
        return pa - pb
      })
      return merged.map((item, idx) => ({
        ...item,
        recommendedAction: idx < l1.neededCount ? 'buy' : 'skip'
      }))
    }

    try {
      for (let i = 0; i < targets.length; i += 1) {
        const mapItem = targets[i]
        const spec = findChallengeItemSpec(`sub:${mapItem.subId}`)
        const payload = buildTradeQueryPayload({ serverId, spec })
        const isCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
          serverId,
          league,
          quantity: 1,
          accountName
        })
        if (!isCached) {
          emitProgress({
            stage: 'verifying_unique_maps',
            current: i,
            total: targets.length,
            message: this._formatProgressMessage(
              ctx,
              `正在核验传奇图：${mapItem.nameCn} (${i + 1}/${targets.length})`,
              `${mapItem.nameCn} (${i + 1}/${targets.length})`
            ),
            partialResult: { items: mergeList() }
          })
        }
        const summary = await this._executeSearchAndFetch(payload, {
          league,
          quantity: 1,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: i,
          forceRefresh,
          resumeStats
        })
        verifiedBySub.set(mapItem.subId, summary)
      }
      const items = mergeList()
      emitProgress({
        stage: 'done',
        current: targets.length,
        total: targets.length,
        message: '传奇图核验完成',
        partialResult: { items }
      })
      return {
        ok: true,
        strategyId: 'ch23_unique_maps',
        kind: 'pick_cheapest_k',
        requiredCount: l1.requiredCount,
        completedCount: l1.completedCount,
        neededCount: l1.neededCount,
        skipCount: l1.skipCount,
        recommendedBuy: items.filter((i) => i.recommendedAction === 'buy'),
        recommendedSkip: items.filter((i) => i.recommendedAction === 'skip'),
        items
      }
    } catch (error) {
      const items = mergeList()
      return this._normalizeErrorResult(error, queryKey, { items })
    }
  }

  async _runCh25TaintedCurrency(ctx) {
    const { serverId, league, catalog, chaosPerDivine, accountName, topK, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1('ch25_tainted_currency', { serverId, league, catalog, completedSet: new Set(), lang })
    const verifyCount = Math.min(topK || 3, l1.items.length)
    const targets = l1.items.slice(0, verifyCount)
    const verified = []

    try {
      for (let i = 0; i < targets.length; i += 1) {
        const curr = targets[i]
        const payload = buildTradeQueryPayload({
          serverId,
          spec: { typeCn: curr.nameCn, typeEn: curr.nameEn }
        })
        const isCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
          serverId,
          league,
          quantity: 1,
          accountName
        })
        if (!isCached) {
          emitProgress({
            stage: 'verifying_tainted',
            current: i,
            total: targets.length,
            message: this._formatProgressMessage(
              ctx,
              `正在核验污秽通货：${curr.nameCn} (${i + 1}/${targets.length})`,
              `${curr.nameCn} (${i + 1}/${targets.length})`
            ),
            ...(verified.length ? { partialResult: { items: [...verified], l1Items: l1.items } } : {})
          })
        }
        const summary = await this._executeSearchAndFetch(payload, {
          league,
          quantity: 1,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: i,
          forceRefresh,
          resumeStats
        })
        verified.push({
          ...curr,
          ...summary,
          verified: true,
          noListings: !(summary.unitChaos != null && Number(summary.sampleCount) > 0),
          totalChaos: summary.unitChaos != null ? roundChaos(summary.unitChaos * 20) : null
        })
        verified.sort((a, b) => (a.totalChaos ?? Infinity) - (b.totalChaos ?? Infinity))
      }
      return {
        ok: true,
        strategyId: 'ch25_tainted_currency',
        kind: 'pick_cheapest_k',
        quantity: 20,
        items: verified,
        l1Items: l1.items
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, { items: verified, l1Items: l1.items })
    }
  }

  async _runBossTicketStrategy(strategyId, ctx) {
    const { serverId, league, catalog, completedSet, chaosPerDivine, accountName, topK, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1(strategyId, { serverId, league, catalog, completedSet, lang })
    const tradeableBosses = l1.items.filter((b) => b.tradeable && b.tickets.length > 0)
    const verifyCount = Math.min(topK || 3, tradeableBosses.length)
    const targets = tradeableBosses.slice(0, verifyCount)

    // 在单次运行内去重共享门票查询（例如多首领共用相同碎片）
    const ticketCache = new Map()
    const totalTicketQueries = new Set(targets.flatMap((b) => b.tickets.map((t) => t.itemKey))).size
    let doneQueries = 0
    const verifiedBySub = new Map()

    const mergeBosses = () => {
      const merged = l1.items.map((b) => {
        const v = verifiedBySub.get(b.subId)
        return v ? { ...b, ...v, verified: true } : { ...b, verified: false }
      })
      const effectiveSortPrice = (item) => {
        if (!item.verified) return item.l1TotalChaos ?? Infinity
        if (item.totalChaos != null) return item.totalChaos
        if (item.currencyExchangeFallback && item.currencyExchangeChaos != null) {
          return item.currencyExchangeChaos
        }
        return Infinity
      }
      merged.sort((a, b) => {
        if (a.tradeable !== b.tradeable) return a.tradeable ? -1 : 1
        return effectiveSortPrice(a) - effectiveSortPrice(b)
      })
      return merged
    }

    try {
      for (const boss of targets) {
        let liveSum = 0
        let mixedSum = 0
        let allLive = true
        let allLiveOrExchange = true
        let anyExchangeFallback = false
        const verifiedTickets = []
        for (const t of boss.tickets) {
          let summary = ticketCache.get(t.itemKey)
          if (!summary) {
            const isCached = !forceRefresh && this._hasFreshSubQueryCache(t.queryPayload, {
              serverId,
              league,
              quantity: 1,
              accountName
            })
            if (!isCached) {
              emitProgress({
                stage: 'verifying_boss_tickets',
                current: doneQueries,
                total: totalTicketQueries,
                message: this._formatProgressMessage(
                  ctx,
                  `正在核验首领门票：${t.nameCn} (${doneQueries + 1}/${totalTicketQueries})`,
                  `${t.nameCn} (${doneQueries + 1}/${totalTicketQueries})`
                ),
                partialResult: { items: mergeBosses() }
              })
            }
            summary = await this._executeSearchAndFetch(t.queryPayload, {
              league,
              quantity: 1,
              chaosPerDivine,
              accountName,
              signal,
              stepIndex: doneQueries,
              forceRefresh,
              resumeStats
            })
            doneQueries += 1
            ticketCache.set(t.itemKey, summary)
          }
          const hasLiveListing = summary.unitChaos != null && Number(summary.sampleCount) > 0
          const lineChaos = hasLiveListing ? roundChaos(summary.unitChaos * (t.quantity || 1)) : null
          const isExchangeFallback = !hasLiveListing && Boolean(t.isCurrencyExchange || t.exchangeSlug) && t.l1TotalChaos != null
          const ticketNoListings = !hasLiveListing && !isExchangeFallback

          if (lineChaos != null) {
            liveSum += lineChaos
            mixedSum += lineChaos
          } else if (isExchangeFallback) {
            allLive = false
            anyExchangeFallback = true
            mixedSum += t.l1TotalChaos
          } else {
            allLive = false
            allLiveOrExchange = false
          }

          verifiedTickets.push({
            ...t,
            ...summary,
            tradeUrl: isExchangeFallback ? (t.tradeUrl || summary.tradeUrl) : (summary.tradeUrl || t.tradeUrl),
            totalChaos: lineChaos,
            currencyExchangeFallback: isExchangeFallback,
            noListings: ticketNoListings
          })
        }

        if (allLive && verifiedTickets.length > 0) {
          verifiedBySub.set(boss.subId, {
            totalChaos: roundChaos(liveSum),
            currencyExchangeFallback: false,
            currencyExchangeChaos: null,
            noListings: false,
            tickets: verifiedTickets
          })
        } else if (allLiveOrExchange && anyExchangeFallback && verifiedTickets.length > 0) {
          verifiedBySub.set(boss.subId, {
            totalChaos: null,
            currencyExchangeFallback: true,
            currencyExchangeChaos: roundChaos(mixedSum),
            noListings: false,
            tickets: verifiedTickets
          })
        } else {
          verifiedBySub.set(boss.subId, {
            totalChaos: null,
            currencyExchangeFallback: false,
            currencyExchangeChaos: null,
            noListings: true,
            tickets: verifiedTickets
          })
        }
      }
      const items = mergeBosses()
      emitProgress({
        stage: 'done',
        current: doneQueries,
        total: totalTicketQueries,
        message: '首领门票核验完成',
        partialResult: { items }
      })
      return {
        ok: true,
        strategyId,
        kind: 'pick_cheapest_k',
        requiredCount: l1.requiredCount,
        completedCount: l1.completedCount,
        neededCount: l1.neededCount,
        items
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, { items: mergeBosses() })
    }
  }

  async _runCh22Viscera(ctx) {
    const { serverId, league, catalog, completedSet, chaosPerDivine, accountName, topK, forceRefresh, resumeStats, signal, emitProgress, queryKey, lang } = ctx
    const l1 = this._buildStrategyL1('ch22_viscera', { serverId, league, catalog, completedSet, lang })
    const verifyCount = Math.min(topK || 4, l1.items.length)
    const targets = l1.items.slice(0, verifyCount)
    const verifiedBySub = new Map()

    const mergeList = () => {
      const merged = l1.items.map((item) => {
        const v = verifiedBySub.get(item.subId)
        return v ? { ...item, ...v, verified: true } : { ...item, verified: false }
      })
      merged.sort((a, b) => {
        const pa = a.verified ? (a.robustChaos ?? Infinity) : (a.l1Chaos ?? Infinity)
        const pb = b.verified ? (b.robustChaos ?? Infinity) : (b.l1Chaos ?? Infinity)
        return pa - pb
      })
      return merged
    }

    try {
      for (let i = 0; i < targets.length; i += 1) {
        const viscera = targets[i]
        const spec = findChallengeItemSpec(`sub:${viscera.subId}`)
        const payload = buildTradeQueryPayload({ serverId, spec })
        const isCached = !forceRefresh && this._hasFreshSubQueryCache(payload, {
          serverId,
          league,
          quantity: 1,
          accountName
        })
        if (!isCached) {
          emitProgress({
            stage: 'verifying_viscera',
            current: i,
            total: targets.length,
            message: this._formatProgressMessage(
              ctx,
              `正在核验内脏：${viscera.nameCn} (${i + 1}/${targets.length})`,
              `${viscera.nameCn} (${i + 1}/${targets.length})`
            ),
            partialResult: { items: mergeList() }
          })
        }
        const summary = await this._executeSearchAndFetch(payload, {
          league,
          quantity: 1,
          chaosPerDivine,
          accountName,
          signal,
          stepIndex: i,
          forceRefresh,
          resumeStats
        })
        verifiedBySub.set(viscera.subId, summary)
      }
      return {
        ok: true,
        strategyId: 'ch22_viscera',
        kind: 'pick_cheapest_k',
        requiredCount: l1.requiredCount,
        completedCount: l1.completedCount,
        neededCount: l1.neededCount,
        items: mergeList()
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, { items: mergeList() })
    }
  }

  /**
   * #33 贤主之邀缺图实时查价：
   * - 仅对未勾选（未见证）的目标发起 L2 官方市集查询；
   * - 塑界守卫缺 k 张自动合并为单次 `塑界守卫地图`（quantity = k）查询；
   * - 恐惧同时缺「创世之境」与「缥缈幻境」时自动附带「终极裂界者（1 趟双吃）」门票对比项；
   * - 全部子查询走 `subQueryCache`（支持 429 断点续查）并提取前 5 条「去藏身处」挂单。
   */
  async _runMavenInvitationMissing(ctx) {
    const {
      serverId,
      league,
      catalog,
      chaosPerDivine,
      accountName,
      groupId,
      missingTargetIds,
      forceRefresh,
      resumeStats,
      signal,
      emitProgress,
      queryKey
    } = ctx

    const group = findMavenInvitationGroup(groupId)
    if (!group) {
      return {
        ok: false,
        code: 'UNKNOWN_MAVEN_GROUP',
        message: `未知的贤主之邀分组：${groupId || '(空)'}`,
        queryKey
      }
    }

    const filterSet = Array.isArray(missingTargetIds) && missingTargetIds.length > 0
      ? new Set(missingTargetIds)
      : null
    const missingTargets = filterSet
      ? group.targets.filter((t) => filterSet.has(t.id))
      : [...group.targets]

    if (missingTargets.length === 0) {
      return {
        ok: true,
        strategyId: 'maven_invitation_missing',
        kind: 'pick_cheapest_k',
        groupId: group.id,
        groupNameCn: group.nameCn,
        groupNameEn: group.nameEn,
        pitfallNoteCn: group.tipCn || '',
        pitfallNoteEn: group.tipEn || '',
        missingCount: 0,
        totalEstimatedChaos: 0,
        items: []
      }
    }

    const buildBossTicketEntry = (t) => {
      const l1 = lookupCatalogPrice(catalog, [t.nameCn, t.nameEn, ...(t.aliasesCn || []), ...(t.aliasesEn || [])], {
        kind: t.tradeFilter?.kind === 'unique_map' ? 'uniqueMap' : 'any'
      })
      const unitChaos = l1?.chaosValue ?? null
      const payload = buildTradeQueryPayload({
        serverId,
        spec: {
          nameCn: t.tradeFilter?.kind === 'unique_map' ? t.nameCn : undefined,
          nameEn: t.tradeFilter?.kind === 'unique_map' ? t.nameEn : undefined,
          typeCn: t.tradeFilter?.kind === 'unique_map' ? undefined : t.nameCn,
          typeEn: t.tradeFilter?.kind === 'unique_map' ? undefined : t.nameEn,
          rarity: t.tradeFilter?.kind === 'unique_map' ? 'unique' : undefined,
          category: t.category || 'map'
        }
      })
      return {
        itemKey: t.itemKey,
        nameCn: t.nameCn,
        nameEn: t.nameEn,
        quantity: t.quantity || 1,
        l1UnitChaos: unitChaos,
        l1TotalChaos: unitChaos != null ? roundChaos(unitChaos * (t.quantity || 1)) : null,
        tradeUrl: buildDirectTradeUrl({ serverId, league, queryPayload: payload }),
        queryPayload: payload
      }
    }

    // 构造本次待查任务队列
    const tasks = []

    if (group.id === 'formed' && group.mergeSpecId) {
      // 3.30 塑界守卫 4 张图共享单一「塑界守卫地图」，合并为单次查询（quantity = 缺口张数）
      const mergeSpec = findChallengeItemSpec(group.mergeSpecId)
      const qty = missingTargets.length
      const queryPayload = buildTradeQueryPayload({ serverId, spec: mergeSpec })
      const missingNamesCn = missingTargets.map((t) => t.nameCn).join(' / ')
      const missingNamesEn = missingTargets.map((t) => t.nameEn).join(' / ')
      tasks.push({
        mode: 'single',
        id: `formed:merged:${qty}`,
        subId: `formed:merged:${qty}`,
        nameCn: `塑界守卫地图 ×${qty}（${missingNamesCn}）`,
        nameEn: `Shaper Guardian Map x${qty} (${missingNamesEn})`,
        quantity: qty,
        queryPayload,
        tradeUrl: buildDirectTradeUrl({ serverId, league, spec: mergeSpec, queryPayload }),
        l1UnitChaos: lookupCatalogPrice(catalog, ['塑界守卫地图', 'Shaper Guardian Map'])?.chaosValue ?? null
      })
    } else {
      for (const target of missingTargets) {
        if (target.marketSpecId) {
          const spec = findChallengeItemSpec(target.marketSpecId)
          if (!spec) continue
          const queryPayload = buildTradeQueryPayload({ serverId, spec })
          const l1 = lookupCatalogPrice(catalog, [spec.nameCn, spec.nameEn, spec.typeCn, spec.typeEn].filter(Boolean), {
            kind: spec.rarity === 'unique' && spec.category === 'map' ? 'uniqueMap' : 'any'
          })
          tasks.push({
            mode: 'single',
            id: target.id,
            subId: target.id,
            nameCn: target.hintCn ? `${target.nameCn}（${target.hintCn}）` : target.nameCn,
            nameEn: target.hintEn ? `${target.nameEn} (${target.hintEn})` : target.nameEn,
            quantity: 1,
            queryPayload,
            tradeUrl: buildDirectTradeUrl({ serverId, league, spec }),
            l1UnitChaos: l1?.chaosValue ?? null
          })
        } else if (Array.isArray(target.tickets) && target.tickets.length > 0) {
          const tickets = target.tickets.map(buildBossTicketEntry)
          const allL1 = tickets.every((tk) => tk.l1TotalChaos != null)
          const l1Sum = allL1 ? roundChaos(tickets.reduce((acc, tk) => acc + tk.l1TotalChaos, 0)) : null
          tasks.push({
            mode: 'boss',
            id: target.id,
            subId: target.id,
            nameCn: target.hintCn ? `${target.nameCn}（${target.hintCn}）` : target.nameCn,
            nameEn: target.hintEn ? `${target.nameEn} (${target.hintEn})` : target.nameEn,
            l1TotalChaos: l1Sum,
            tickets
          })
        }
      }

      // 恐惧组：若同时缺少「创世之境（塑界者）」与「缥缈幻境（裂界者）」，自动附带「终极裂界者 1 趟双吃」合并对比
      if (
        group.id === 'feared' &&
        missingTargets.some((t) => t.id === 'feared:shaper') &&
        missingTargets.some((t) => t.id === 'feared:elder')
      ) {
        const comboTickets = getMavenUberElderComboTickets().map(buildBossTicketEntry)
        const allL1 = comboTickets.every((tk) => tk.l1TotalChaos != null)
        const l1Sum = allL1 ? roundChaos(comboTickets.reduce((acc, tk) => acc + tk.l1TotalChaos, 0)) : null
        tasks.push({
          mode: 'boss',
          id: 'feared:uber_elder_combo',
          subId: 'feared:uber_elder_combo',
          isComboOption: true,
          recommendedAction: 'buy',
          nameCn: '终极裂界者（1 趟双吃创世之境 + 缥缈幻境）',
          nameEn: 'Uber Elder (2-in-1 Shaper + Elder)',
          l1TotalChaos: l1Sum,
          tickets: comboTickets
        })
      }
    }

    // 统计实际去重后的网络请求总数
    const uniqueTicketKeys = new Set()
    let totalQueries = 0
    for (const task of tasks) {
      if (task.mode === 'single') {
        totalQueries += 1
      } else {
        for (const tk of task.tickets) {
          if (!uniqueTicketKeys.has(tk.itemKey)) {
            uniqueTicketKeys.add(tk.itemKey)
            totalQueries += 1
          }
        }
      }
    }

    const verifiedById = new Map()
    const ticketCache = new Map()
    let doneQueries = 0

    const buildCurrentItems = () => tasks.map((task) => {
      const verified = verifiedById.get(task.id)
      if (task.mode === 'single') {
        const base = {
          id: task.id,
          subId: task.subId,
          nameCn: task.nameCn,
          nameEn: task.nameEn,
          quantity: task.quantity,
          l1Chaos: task.l1UnitChaos != null ? roundChaos(task.l1UnitChaos * task.quantity) : null,
          tradeUrl: task.tradeUrl,
          verified: Boolean(verified)
        }
        return verified ? { ...base, ...verified, verified: true } : base
      }
      const base = {
        id: task.id,
        subId: task.subId,
        isComboOption: Boolean(task.isComboOption),
        recommendedAction: task.recommendedAction || '',
        nameCn: task.nameCn,
        nameEn: task.nameEn,
        l1TotalChaos: task.l1TotalChaos,
        tickets: task.tickets,
        verified: Boolean(verified)
      }
      return verified ? { ...base, ...verified, verified: true } : base
    })

    const computeGroupTotalChaos = (items) => {
      // 若含终极裂界双吃对比项，总成本不重复累加双吃项，仅汇总实际缺口目标（若双吃更便宜则取双吃）
      const normalItems = items.filter((it) => !it.isComboOption)
      const comboItem = items.find((it) => it.isComboOption)
      let sum = 0
      let hasAny = false
      const shaper = normalItems.find((it) => it.id === 'feared:shaper')
      const elder = normalItems.find((it) => it.id === 'feared:elder')
      const shaperElderSum = (shaper?.totalChaos ?? shaper?.robustChaos ?? null) != null &&
        (elder?.totalChaos ?? elder?.robustChaos ?? null) != null
        ? (shaper.totalChaos ?? shaper.robustChaos) + (elder.totalChaos ?? elder.robustChaos)
        : null
      const comboCost = comboItem?.totalChaos ?? null
      const useCombo = comboCost != null && (shaperElderSum == null || comboCost < shaperElderSum)

      for (const it of normalItems) {
        if (useCombo && (it.id === 'feared:shaper' || it.id === 'feared:elder')) continue
        const price = it.totalChaos ?? it.robustChaos ?? it.l1TotalChaos ?? it.l1Chaos ?? null
        if (price != null) {
          sum += price
          hasAny = true
        }
      }
      if (useCombo) {
        sum += comboCost
        hasAny = true
      }
      return hasAny ? roundChaos(sum) : null
    }

    try {
      for (const task of tasks) {
        if (task.mode === 'single') {
          const isCached = !forceRefresh && this._hasFreshSubQueryCache(task.queryPayload, {
            serverId,
            league,
            quantity: task.quantity,
            accountName
          })
          if (!isCached) {
            emitProgress({
              stage: 'verifying_maven_missing',
              current: doneQueries,
              total: totalQueries,
              message: this._formatProgressMessage(
                ctx,
                `正在查价：${task.nameCn} (${doneQueries + 1}/${totalQueries})`,
                `${task.nameCn} (${doneQueries + 1}/${totalQueries})`
              ),
              partialResult: {
                groupId: group.id,
                pitfallNoteCn: group.tipCn || '',
                pitfallNoteEn: group.tipEn || '',
                missingCount: missingTargets.length,
                items: buildCurrentItems()
              }
            })
          }
          const summary = await this._executeSearchAndFetch(task.queryPayload, {
            league,
            quantity: task.quantity,
            chaosPerDivine,
            accountName,
            signal,
            stepIndex: doneQueries,
            forceRefresh,
            resumeStats
          })
          doneQueries += 1
          verifiedById.set(task.id, {
            ...summary,
            totalChaos: summary.robustChaos,
            tradeUrl: summary.tradeUrl || task.tradeUrl
          })
        } else {
          let sum = 0
          let allAvailable = true
          const verifiedTickets = []
          for (const tk of task.tickets) {
            let summary = ticketCache.get(tk.itemKey)
            if (!summary) {
              const isCached = !forceRefresh && this._hasFreshSubQueryCache(tk.queryPayload, {
                serverId,
                league,
                quantity: 1,
                accountName
              })
              if (!isCached) {
                emitProgress({
                  stage: 'verifying_maven_missing',
                  current: doneQueries,
                  total: totalQueries,
                  message: this._formatProgressMessage(
                    ctx,
                    `正在查价：${tk.nameCn} (${doneQueries + 1}/${totalQueries})`,
                    `${tk.nameCn} (${doneQueries + 1}/${totalQueries})`
                  ),
                  partialResult: {
                    groupId: group.id,
                    pitfallNoteCn: group.tipCn || '',
                    pitfallNoteEn: group.tipEn || '',
                    missingCount: missingTargets.length,
                    items: buildCurrentItems()
                  }
                })
              }
              summary = await this._executeSearchAndFetch(tk.queryPayload, {
                league,
                quantity: 1,
                chaosPerDivine,
                accountName,
                signal,
                stepIndex: doneQueries,
                forceRefresh,
                resumeStats
              })
              doneQueries += 1
              ticketCache.set(tk.itemKey, summary)
            }
            const lineChaos = summary.unitChaos != null ? roundChaos(summary.unitChaos * (tk.quantity || 1)) : null
            if (lineChaos != null) sum += lineChaos
            else allAvailable = false
            verifiedTickets.push({
              ...tk,
              ...summary,
              totalChaos: lineChaos
            })
          }
          // 单门票 Boss（如脑层、敬仰之时）同时把挂单提升到顶层方便直接点「去藏身处」
          const singleTicketListings = verifiedTickets.length === 1 ? (verifiedTickets[0].listings || []) : undefined
          const singleTicketUrl = verifiedTickets.length === 1 ? (verifiedTickets[0].tradeUrl || '') : ''
          verifiedById.set(task.id, {
            totalChaos: allAvailable ? roundChaos(sum) : null,
            robustChaos: allAvailable ? roundChaos(sum) : null,
            ...(singleTicketListings ? { listings: singleTicketListings, tradeUrl: singleTicketUrl } : {}),
            tickets: verifiedTickets
          })
        }
      }

      const items = buildCurrentItems()
      const totalEstimatedChaos = computeGroupTotalChaos(items)
      emitProgress({
        stage: 'done',
        current: doneQueries,
        total: totalQueries,
        message: '贤主之邀缺图查价完成',
        partialResult: {
          groupId: group.id,
          pitfallNoteCn: group.tipCn || '',
          pitfallNoteEn: group.tipEn || '',
          missingCount: missingTargets.length,
          totalEstimatedChaos,
          items
        }
      })

      return {
        ok: true,
        strategyId: 'maven_invitation_missing',
        kind: 'pick_cheapest_k',
        groupId: group.id,
        groupNameCn: group.nameCn,
        groupNameEn: group.nameEn,
        pitfallNoteCn: group.tipCn || '',
        pitfallNoteEn: group.tipEn || '',
        missingCount: missingTargets.length,
        totalEstimatedChaos,
        items
      }
    } catch (error) {
      return this._normalizeErrorResult(error, queryKey, {
        groupId: group.id,
        pitfallNoteCn: group.tipCn || '',
        pitfallNoteEn: group.tipEn || '',
        missingCount: missingTargets.length,
        items: buildCurrentItems()
      })
    }
  }
}
