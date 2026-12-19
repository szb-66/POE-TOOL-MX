import { getServer } from '../../../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from './queryId.js'

const ORIGIN = 'https://poe.game.qq.com'
const LOGIN_HTML_PATTERN = /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>/i
const CACHE_TTL_MS = 15_000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

function combineRequestSignal(signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_REQUEST_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(effectiveTimeout)
  if (!signal) return { signal: timeoutSignal, timeoutSignal }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([signal, timeoutSignal]), timeoutSignal }
  }
  return { signal, timeoutSignal }
}

function readResponseText(response, requestSignal) {
  if (!requestSignal) return response.text()
  if (requestSignal.aborted) {
    return Promise.reject(requestSignal.reason || new DOMException('Aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      try { void response.body?.cancel?.().catch?.(() => {}) } catch { /* 忽略取消响应流异常 */ }
      reject(requestSignal.reason || new DOMException('Aborted', 'AbortError'))
    }
    requestSignal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve()
      .then(() => response.text())
      .then(
        (text) => {
          requestSignal.removeEventListener('abort', onAbort)
          resolve(text)
        },
        (error) => {
          requestSignal.removeEventListener('abort', onAbort)
          reject(error)
        }
      )
  })
}

function retryAfterDetails(headers, now) {
  const raw = String(headers?.get?.('retry-after') || '').trim()
  if (!raw) return {}
  const numeric = Number(raw)
  const retryAfter = Number.isFinite(numeric) && numeric >= 0
    ? Math.ceil(numeric)
    : (() => {
        const retryAt = Date.parse(raw)
        return Number.isFinite(retryAt) && retryAt >= now
          ? Math.ceil((retryAt - now) / 1000)
          : null
      })()
  return retryAfter == null
    ? {}
    : { retryAfter, retryAt: now + retryAfter * 1000 }
}

function parseJsonResponse(response, text, now, serverLabel = '国服') {
  if (response.status === 401 || LOGIN_HTML_PATTERN.test(text)) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, `${serverLabel}登录会话已失效`)
  }
  if (response.status === 429) {
    const details = retryAfterDetails(response.headers, now)
    const message = details.retryAfter == null
      ? `${serverLabel}交易接口已限制请求频率，但未提供恢复时间`
      : `${serverLabel}交易接口已限制请求频率，请在 ${details.retryAfter} 秒后重试`
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, message, details)
  }
  if (response.status === 403) throw new ChaosRecipeError('ACCESS_DENIED', '交易网站拒绝访问，当前会话或接口可能不受支持', { status: 403 })
  if (!response.ok) {
    let officialMessage = ''
    try {
      const payload = JSON.parse(text)
      officialMessage = String(payload?.error?.message || payload?.message || '').trim().slice(0, 240)
    } catch {
      officialMessage = ''
    }
    const detail = officialMessage ? `：${officialMessage}` : ''
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.API_INCOMPATIBLE,
      `${serverLabel}交易接口返回 HTTP ${response.status}${detail}`,
      { status: response.status, officialMessage }
    )
  }
  try { return JSON.parse(text) } catch {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${serverLabel}交易接口没有返回可识别的 JSON 数据`)
  }
}

function parseLimitTuples(raw) {
  const text = String(raw || '').trim()
  if (!text) return []
  const tuples = []
  for (const part of text.split(',')) {
    const nums = part.trim().split(':').map(v => Number(v.trim()))
    if (nums.length >= 2 && nums.every(n => Number.isFinite(n) && n >= 0)) {
      tuples.push({
        hits: nums[0],
        periodSec: nums[1],
        penaltySec: nums[2] ?? 0
      })
    }
  }
  return tuples
}

export function parseRateLimitHeaders(headers, now = Date.now()) {
  if (!headers || typeof headers.get !== 'function') return null
  const ruleHeader = String(headers.get('x-rate-limit-rules') || '').trim()
  const ruleNames = new Set(
    ruleHeader
      ? ruleHeader.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      : []
  )
  ruleNames.add('account')
  ruleNames.add('ip')

  const buckets = []
  let maxActivePenaltySec = 0

  for (const rule of ruleNames) {
    const rawLimit = headers.get(`x-rate-limit-${rule}`) || headers.get(`x-rate-limit-${rule}-rules`)
    const rawState = headers.get(`x-rate-limit-${rule}-state`)
    if (!rawLimit && !rawState) continue
    const limits = parseLimitTuples(rawLimit)
    const states = parseLimitTuples(rawState)
    if (!limits.length && !states.length) continue

    const count = Math.max(limits.length, states.length)
    for (let i = 0; i < count; i++) {
      const lim = limits[i] || limits.find(l => states[i] && l.periodSec === states[i].periodSec)
      const st = states[i] || states.find(s => lim && s.periodSec === lim.periodSec)
      const maxHits = lim ? lim.hits : 0
      const currentHits = st ? st.hits : 0
      const periodSec = (lim?.periodSec || st?.periodSec || 0)
      const activePenaltySec = st?.penaltySec || 0
      if (activePenaltySec > maxActivePenaltySec) maxActivePenaltySec = activePenaltySec
      if (periodSec <= 0 && maxHits <= 0 && activePenaltySec <= 0) continue
      const remaining = maxHits > 0 ? Math.max(0, maxHits - currentHits) : null
      const utilization = maxHits > 0 ? currentHits / maxHits : 0
      buckets.push({
        rule,
        maxHits,
        currentHits,
        remaining,
        utilization,
        periodSec,
        penaltySec: lim?.penaltySec || 0,
        activePenaltySec
      })
    }
  }

  if (!buckets.length && maxActivePenaltySec <= 0) return null
  return {
    updatedAt: now,
    maxActivePenaltySec,
    buckets
  }
}

export class PoeCnTradeClient {
  constructor({ session, now = () => Date.now(), server = getServer(), requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS }) {
    this.server = server
    this.origin = server.origin
    this.session = session
    this.now = now
    this.requestTimeoutMs = Number.isFinite(Number(requestTimeoutMs)) && Number(requestTimeoutMs) > 0
      ? Number(requestTimeoutMs)
      : DEFAULT_REQUEST_TIMEOUT_MS
    this.cache = new Map()
    this.blockedUntil = new Map()
    this.rateLimitState = new Map()
  }

  clearCache() { this.cache.clear() }

  recordRateLimitHeaders(group, headers, now = this.now()) {
    const parsed = parseRateLimitHeaders(headers, now)
    if (!parsed) return
    this.rateLimitState.set(group, parsed)
    if (parsed.maxActivePenaltySec > 0) {
      const penaltyUntil = now + parsed.maxActivePenaltySec * 1000
      const existing = this.blockedUntil.get(group) || 0
      if (penaltyUntil > existing) {
        this.blockedUntil.set(group, penaltyUntil)
      }
    }
  }

  getRateLimitState(group = 'search') {
    return this.rateLimitState.get(group) || null
  }

  getRecommendedDelayMs(group = 'search') {
    const now = this.now()
    const baseDelay = group === 'fetch' ? 400 : (group === 'search' ? 850 : 300)
    const blockedAt = this.blockedUntil.get(group) || 0
    if (blockedAt > now) {
      return Math.ceil(blockedAt - now)
    }

    const state = this.rateLimitState.get(group)
    if (!state || !Array.isArray(state.buckets) || !state.buckets.length) {
      return baseDelay
    }

    const elapsedMs = Math.max(0, now - state.updatedAt)
    let recommended = baseDelay

    for (const bucket of state.buckets) {
      const windowMs = bucket.periodSec * 1000
      if (bucket.activePenaltySec > 0) {
        const remainPenalty = bucket.activePenaltySec * 1000 - elapsedMs
        if (remainPenalty > recommended) recommended = remainPenalty
      }
      // Skip window if enough time has elapsed for it to have cleared
      if (windowMs > 0 && elapsedMs >= windowMs) continue
      if (bucket.maxHits <= 0) continue

      const paceMs = windowMs > 0 ? Math.ceil(windowMs / Math.max(1, bucket.maxHits)) : baseDelay
      if (bucket.remaining !== null && bucket.remaining <= 0) {
        // Bucket exhausted: wait a safe fraction of the window (capped to avoid UI freeze)
        const wait = Math.min(Math.max(2500, Math.ceil(paceMs * 1.5)), Math.max(2500, windowMs - elapsedMs), 12000)
        if (wait > recommended) recommended = wait
      } else if ((bucket.remaining !== null && bucket.remaining <= 1) || bucket.utilization >= 0.85) {
        const wait = Math.min(Math.max(baseDelay, Math.ceil(paceMs * 1.25)), 6000)
        if (wait > recommended) recommended = wait
      } else if ((bucket.remaining !== null && bucket.remaining <= 2) || bucket.utilization >= 0.65) {
        const wait = Math.min(Math.max(baseDelay, Math.ceil(paceMs * 0.9)), 3500)
        if (wait > recommended) recommended = wait
      }
    }

    return Math.max(0, Math.round(recommended))
  }

  assertNotRateLimited(group) {
    const retryAt = this.blockedUntil.get(group) || 0
    const now = this.now()
    if (retryAt <= now) {
      this.blockedUntil.delete(group)
      return
    }
    const retryAfter = Math.ceil((retryAt - now) / 1000)
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.RATE_LIMITED,
      `${this.server.label}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
      { retryAfter, retryAt }
    )
  }

  async request(path, { method = 'GET', body, signal } = {}) {
    const group = path.includes('/fetch/')
      ? 'fetch'
      : (path.includes('/search/') || path.includes('/exchange/'))
        ? 'search'
        : path.includes('/whisper')
          ? 'whisper'
          : 'other'
    this.assertNotRateLimited(group)
    const { signal: requestSignal, timeoutSignal } = combineRequestSignal(signal, this.requestTimeoutMs)
    let response
    let now
    let text
    try {
      response = await this.session.fetch(`${this.origin}${path}`, {
        method,
        cache: 'no-store',
        signal: requestSignal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          Origin: this.origin,
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: body == null ? undefined : JSON.stringify(body)
      })
      now = this.now()
      this.recordRateLimitHeaders(group, response?.headers, now)
      text = await readResponseText(response, requestSignal)
    } catch (error) {
      if (error?.name === 'AbortError' && signal?.aborted) throw error
      if (error?.name === 'TimeoutError' || (timeoutSignal.aborted && !signal?.aborted)) {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, `连接${this.server.label}交易接口超时，请稍后重试`)
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, `无法连接${this.server.label}交易接口：${error.message}`)
    }
    try {
      return parseJsonResponse(response, text, now, this.server.label)
    } catch (error) {
      const retryAt = Number(error?.details?.retryAt)
      if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED && Number.isFinite(retryAt)) {
        this.blockedUntil.set(group, retryAt)
      }
      throw error
    }
  }

  async search(league, query, { signal } = {}) {
    const safeLeague = String(league || '').trim()
    if (!safeLeague || safeLeague.length > 80) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `请选择有效${this.server.label}赛季`)
    const cacheKey = JSON.stringify([safeLeague, query])
    const cached = this.cache.get(cacheKey)
    if (cached && this.now() - cached.createdAt < CACHE_TTL_MS) return structuredClone(cached.value)
    const value = await this.request(`/api/trade/search/${encodeURIComponent(safeLeague)}`, { method: 'POST', body: query, signal })
    encodeTradeQueryId(value?.id)
    if (!value.result || typeof value.result !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易搜索响应缺少查询编号或结果`)
    }
    this.cache.set(cacheKey, { createdAt: this.now(), value })
    return structuredClone(value)
  }

  async exchange(league, query, { signal } = {}) {
    const safeLeague = String(league || '').trim()
    if (!safeLeague || safeLeague.length > 80) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `请选择有效${this.server.label}赛季`)
    const cacheKey = JSON.stringify(['exchange', safeLeague, query])
    const cached = this.cache.get(cacheKey)
    if (cached && this.now() - cached.createdAt < CACHE_TTL_MS) return structuredClone(cached.value)
    const value = await this.request(`/api/trade/exchange/${encodeURIComponent(safeLeague)}`, { method: 'POST', body: query, signal })
    encodeTradeQueryId(value?.id)
    if (!value.result || typeof value.result !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}通货交易搜索响应缺少查询编号或结果`)
    }
    this.cache.set(cacheKey, { createdAt: this.now(), value })
    return structuredClone(value)
  }

  async getStats({ signal } = {}) {
    const value = await this.request('/api/trade/data/stats', { signal })
    if (!Array.isArray(value?.result)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}官方词缀目录响应结构不兼容`)
    }
    return value
  }

  async getItems({ signal } = {}) {
    const value = await this.request('/api/trade/data/items', { signal })
    if (!Array.isArray(value?.result)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}官方物品目录响应结构不兼容`)
    }
    return value
  }

  async fetch(queryId, resultIds, { signal } = {}) {
    const encodedQueryId = encodeTradeQueryId(queryId)
    if (!Array.isArray(resultIds) || resultIds.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9]+$/.test(id))) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易响应包含无效的挂单编号`)
    }
    const ids = resultIds.slice(0, 10)
    if (!ids.length) return { result: [] }
    const value = await this.request(`/api/trade/fetch/${ids.join(',')}?query=${encodedQueryId}`, { signal })
    if (!Array.isArray(value?.result)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易挂单响应结构不兼容`)
    }
    return value
  }

  async travelToHideout(token, { signal } = {}) {
    const safeToken = String(token || '').trim()
    if (!safeToken) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效的前往藏身处令牌')
    }
    return await this.request('/api/trade/whisper', {
      method: 'POST',
      body: { token: safeToken },
      signal
    })
  }
}

export { ORIGIN as POE_CN_TRADE_ORIGIN }

export { PoeCnTradeClient as PoeTradeClient }
