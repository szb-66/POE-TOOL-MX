import { getServer } from '../../../shared/serverMode.js'
import {
  CHAOS_ERROR_CODES,
  ChaosRecipeError,
  resolveOfficialHttpErrorCode,
  toHideoutTravelChaosError
} from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from './queryId.js'

const ORIGIN = 'https://poe.game.qq.com'
const LOGIN_HTML_PATTERN = /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>/i
const CACHE_TTL_MS = 15_000
const DEFAULT_REQUEST_TIMEOUT_MS = 22_000
const DEFAULT_MAX_RETRIES = 1
const DEFAULT_RETRY_DELAY_MS = 350

const RETRYABLE_NET_ERROR_PATTERN = /ERR_(?:CONNECTION_CLOSED|CONNECTION_RESET|CONNECTION_ABORTED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|HTTP2_PING_FAILED|HTTP2_SERVER_REFUSED_STREAM|INCOMPLETE_CHUNKED_ENCODING|SOCKET_NOT_CONNECTED|TIMED_OUT|CONNECTION_TIMED_OUT|NETWORK_CHANGED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)/i
const RETRYABLE_NODE_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ESHUTDOWN',
  'ENOTCONN',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_TIMEOUT',
  'ERR_HTTP2_SESSION_ERROR',
  'ERR_HTTP2_STREAM_ERROR',
  'ERR_STREAM_PREMATURE_CLOSE'
])
const RETRYABLE_ERROR_NAMES = new Set([
  'TimeoutError',
  'ConnectTimeoutError',
  'HeadersTimeoutError',
  'BodyTimeoutError',
  'SocketError'
])
const NON_RETRYABLE_ERROR_CODES = new Set([
  CHAOS_ERROR_CODES.RATE_LIMITED,
  CHAOS_ERROR_CODES.SESSION_EXPIRED,
  CHAOS_ERROR_CODES.NO_LEAGUE,
  CHAOS_ERROR_CODES.API_INCOMPATIBLE,
  CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
  CHAOS_ERROR_CODES.INVALID_REQUEST,
  CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
  CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
  CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
  'ACCESS_DENIED'
])

function collectErrorChain(error) {
  const nodes = []
  const visited = new Set()
  const walk = (item, depth) => {
    if (!item || typeof item !== 'object' || visited.has(item) || depth > 5) return
    visited.add(item)
    nodes.push(item)
    if (item.cause && typeof item.cause === 'object') walk(item.cause, depth + 1)
    if (Array.isArray(item.errors)) {
      for (const nested of item.errors.slice(0, 4)) walk(nested, depth + 1)
    }
  }
  walk(error, 0)
  return nodes
}

/**
 * 构建符合官方市集规范的请求头。
 * 绝不覆写 User-Agent，保持 Electron Session 默认 Chromium UA 与 Cloudflare cf_clearance Cookie 一致；
 * GET 等无请求体请求不发送冗余 Content-Type。
 */
export function buildTradeRequestHeaders({ origin = '', server = getServer(), league = '', hasBody = false } = {}) {
  const safeOrigin = String(origin || server?.origin || ORIGIN).replace(/\/+$/, '')
  const safeLeague = String(league || '').trim()
  const referer = safeLeague
    ? `${safeOrigin}/trade/search/${encodeURIComponent(safeLeague)}`
    : `${safeOrigin}/trade`
  return {
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    Origin: safeOrigin,
    Referer: referer,
    'X-Requested-With': 'XMLHttpRequest',
    'Accept-Language': server?.id === 'cn' ? 'zh-CN,zh;q=0.9' : 'en-US,en;q=0.9'
  }
}

export function isRetryableTradeClientError(error, { signal, timeoutSignal } = {}) {
  if (!error || signal?.aborted) return false
  if (NON_RETRYABLE_ERROR_CODES.has(error?.code)) return false
  if (error?.name === 'TimeoutError' || (timeoutSignal?.aborted && !signal?.aborted)) return true
  if (error?.name === 'AbortError' && !signal?.aborted) return true

  const nodes = collectErrorChain(error)
  const codes = nodes.map((node) => (typeof node.code === 'string' ? node.code.trim() : '')).filter(Boolean)
  const names = nodes.map((node) => (typeof node.name === 'string' ? node.name.trim() : '')).filter(Boolean)
  const messages = nodes.map((node) => (typeof node.message === 'string' ? node.message.trim() : '')).filter(Boolean)
  if (!messages.length && typeof error === 'string' && error.trim()) messages.push(error.trim())
  const combined = messages.join(' | ')

  if (codes.some((code) => NON_RETRYABLE_ERROR_CODES.has(code))) return false
  if (codes.some((code) => RETRYABLE_NODE_CODES.has(code))) return true
  if (names.some((name) => RETRYABLE_ERROR_NAMES.has(name))) return true
  if (RETRYABLE_NET_ERROR_PATTERN.test(combined)) return true
  if (/socket hang up|other side closed|connection reset|connection closed|premature close|timed?\s*out|fetch failed|failed to fetch/i.test(combined)) {
    return true
  }
  return false
}

async function refreshSessionConnections(session) {
  if (!session || typeof session !== 'object') return
  if (typeof session.forceReloadProxyConfig === 'function') {
    try { await session.forceReloadProxyConfig() } catch { /* 忽略代理热重载异常 */ }
  }
  if (typeof session.closeAllConnections === 'function') {
    try { await session.closeAllConnections() } catch { /* 忽略清理连接池异常 */ }
  }
}

function waitWithSignal(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'))
  }
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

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

export function resolveRateLimitScope(rules = []) {
  const normalized = Array.isArray(rules)
    ? [...new Set(rules.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean))]
    : []
  const hasIp = normalized.includes('ip')
  const hasAccount = normalized.includes('account')
  if (hasIp && hasAccount) return 'mixed'
  if (hasIp) return 'ip'
  if (hasAccount) return 'account'
  return 'unknown'
}

function parseJsonResponse(response, text, now, serverLabel = '国服', parsedRateLimit = null) {
  if (response.status === 401 || LOGIN_HTML_PATTERN.test(text)) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, `${serverLabel}登录会话已失效`)
  }
  if (response.status === 429) {
    const rateLimit = parsedRateLimit || parseRateLimitHeaders(response.headers, now)
    const rateLimitRules = Array.isArray(rateLimit?.activePenaltyRules) ? [...rateLimit.activePenaltyRules] : []
    const rateLimitScope = resolveRateLimitScope(rateLimitRules)
    const details = {
      ...retryAfterDetails(response.headers, now),
      rateLimitRules,
      rateLimitScope
    }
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
      resolveOfficialHttpErrorCode(response.status),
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
  const activePenaltyRuleSet = new Set()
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
      if (activePenaltySec > 0) activePenaltyRuleSet.add(rule)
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
  const activePenaltyRules = [...activePenaltyRuleSet]
  return {
    updatedAt: now,
    maxActivePenaltySec,
    activePenaltyRules,
    rateLimitScope: resolveRateLimitScope(activePenaltyRules),
    buckets
  }
}

export class PoeCnTradeClient {
  constructor({
    session,
    now = () => Date.now(),
    server = getServer(),
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS
  }) {
    this.server = server
    this.origin = server.origin
    this.session = session
    this.now = now
    this.requestTimeoutMs = Number.isFinite(Number(requestTimeoutMs)) && Number(requestTimeoutMs) > 0
      ? Number(requestTimeoutMs)
      : DEFAULT_REQUEST_TIMEOUT_MS
    this.maxRetries = Number.isFinite(Number(maxRetries)) && Number(maxRetries) >= 0
      ? Math.floor(Number(maxRetries))
      : DEFAULT_MAX_RETRIES
    this.retryDelayMs = Number.isFinite(Number(retryDelayMs)) && Number(retryDelayMs) >= 0
      ? Number(retryDelayMs)
      : DEFAULT_RETRY_DELAY_MS
    this.cache = new Map()
    this.blockedUntil = new Map()
    this.blockedMeta = new Map()
    this.rateLimitState = new Map()
    this.activeForegroundCount = 0
    this.lastForegroundActivityAt = 0
    this.foregroundListeners = new Set()
  }

  onForegroundActivity(listener) {
    if (typeof listener !== 'function') return () => {}
    this.foregroundListeners.add(listener)
    return () => this.foregroundListeners.delete(listener)
  }

  isForegroundBusy() {
    return this.activeForegroundCount > 0
  }

  getLastForegroundActivityAt() {
    return this.lastForegroundActivityAt
  }

  msSinceForegroundActivity() {
    if (!(this.lastForegroundActivityAt > 0)) return Infinity
    return Math.max(0, this.now() - this.lastForegroundActivityAt)
  }

  _beginForegroundActivity() {
    this.activeForegroundCount += 1
    this.lastForegroundActivityAt = this.now()
    for (const listener of this.foregroundListeners) {
      try { listener() } catch { /* 忽略前台抢占回调异常 */ }
    }
  }

  _endForegroundActivity() {
    this.activeForegroundCount = Math.max(0, this.activeForegroundCount - 1)
    this.lastForegroundActivityAt = this.now()
  }

  clearCache() { this.cache.clear() }

  recordRateLimitBlock(group, retryAt, details = null, now = this.now()) {
    if (!Number.isFinite(retryAt) || retryAt <= now) return
    const existing = this.blockedUntil.get(group) || 0
    const nextRetryAt = Math.max(existing, retryAt)
    this.blockedUntil.set(group, nextRetryAt)
    const incomingRules = Array.isArray(details?.rateLimitRules)
      ? [...new Set(details.rateLimitRules.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean))]
      : []
    const existingMeta = this.blockedMeta.get(group)
    const fallbackRules = existingMeta && existingMeta.retryAt > now && Array.isArray(existingMeta.rateLimitRules)
      ? existingMeta.rateLimitRules
      : []
    const effectiveRules = incomingRules.length > 0 ? incomingRules : fallbackRules
    this.blockedMeta.set(group, {
      retryAt: nextRetryAt,
      rateLimitRules: [...effectiveRules],
      rateLimitScope: resolveRateLimitScope(effectiveRules)
    })
  }

  recordRateLimitHeaders(group, headers, now = this.now()) {
    const parsed = parseRateLimitHeaders(headers, now)
    if (!parsed) return null
    this.rateLimitState.set(group, parsed)
    if (parsed.maxActivePenaltySec > 0) {
      const penaltyUntil = now + parsed.maxActivePenaltySec * 1000
      this.recordRateLimitBlock(group, penaltyUntil, { rateLimitRules: parsed.activePenaltyRules }, now)
    }
    return parsed
  }

  getRateLimitCooldownInfo(group = 'search') {
    const retryAt = this.blockedUntil.get(group) || 0
    const now = this.now()
    if (retryAt <= now) {
      if (retryAt > 0) {
        this.blockedUntil.delete(group)
        this.blockedMeta.delete(group)
      }
      return null
    }
    const meta = this.blockedMeta.get(group)
    let rules = Array.isArray(meta?.rateLimitRules) ? [...meta.rateLimitRules] : []
    if (!rules.length) {
      const state = this.rateLimitState.get(group)
      if (
        state &&
        state.maxActivePenaltySec > 0 &&
        state.updatedAt + state.maxActivePenaltySec * 1000 > now &&
        Array.isArray(state.activePenaltyRules)
      ) {
        rules = [...state.activePenaltyRules]
      }
    }
    return {
      retryAt,
      retryAfter: Math.ceil((retryAt - now) / 1000),
      rateLimitRules: rules,
      rateLimitScope: resolveRateLimitScope(rules)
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
        // 桶配额已耗尽：按真实剩余滑窗返回等待时间，避免 60s/300s 长滑窗被截断为 12 秒导致批量/后台任务直接撞 429
        const wait = windowMs > 0
          ? Math.max(baseDelay, windowMs - elapsedMs)
          : Math.max(2500, Math.ceil(paceMs * 1.5))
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

  isRateLimited(group = 'search') {
    const retryAt = this.blockedUntil.get(group) || 0
    const now = this.now()
    if (retryAt <= now) {
      if (retryAt > 0) {
        this.blockedUntil.delete(group)
        this.blockedMeta.delete(group)
      }
      return false
    }
    return true
  }

  assertNotRateLimited(group) {
    const info = this.getRateLimitCooldownInfo(group)
    if (!info) return
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.RATE_LIMITED,
      `${this.server.label}交易接口已限制请求频率，请在 ${info.retryAfter} 秒后重试`,
      {
        retryAfter: info.retryAfter,
        retryAt: info.retryAt,
        localCooldown: true,
        rateLimitRules: info.rateLimitRules,
        rateLimitScope: info.rateLimitScope
      }
    )
  }

  async request(path, { method = 'GET', body, signal, league = '', retryable, background = false } = {}) {
    const isForeground = !background
    if (isForeground) {
      this._beginForegroundActivity()
    }
    try {
      const normalizedMethod = String(method || 'GET').toUpperCase()
      const group = path.includes('/fetch/')
        ? 'fetch'
        : (path.includes('/search/') || path.includes('/exchange/'))
          ? 'search'
          : path.includes('/whisper')
            ? 'whisper'
            : 'other'
      const canRetryRequest = retryable !== undefined
        ? Boolean(retryable)
        : (group !== 'whisper' && (normalizedMethod === 'GET' || group === 'search'))
      const retryLimit = canRetryRequest ? this.maxRetries : 0
      const headers = buildTradeRequestHeaders({
        origin: this.origin,
        server: this.server,
        league,
        hasBody: body != null
      })
      const serializedBody = body == null ? undefined : JSON.stringify(body)

      let response
      let now
      let text
      let parsedRateLimit = null
      for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
        this.assertNotRateLimited(group)
        if (signal?.aborted) {
          throw signal.reason || new DOMException('Aborted', 'AbortError')
        }
        const { signal: requestSignal, timeoutSignal } = combineRequestSignal(signal, this.requestTimeoutMs)
        try {
          response = await this.session.fetch(`${this.origin}${path}`, {
            method: normalizedMethod,
            cache: 'no-store',
            signal: requestSignal,
            headers,
            body: serializedBody
          })
          now = this.now()
          parsedRateLimit = this.recordRateLimitHeaders(group, response?.headers, now)
          text = await readResponseText(response, requestSignal)
          break
        } catch (error) {
          if (signal?.aborted) {
            throw error?.name === 'AbortError' ? error : (signal.reason || new DOMException('Aborted', 'AbortError'))
          }
          if (attempt < retryLimit && isRetryableTradeClientError(error, { signal, timeoutSignal })) {
            await refreshSessionConnections(this.session)
            if (signal?.aborted) {
              throw signal.reason || new DOMException('Aborted', 'AbortError')
            }
            await waitWithSignal(this.retryDelayMs, signal)
            continue
          }
          if (error?.name === 'TimeoutError' || (timeoutSignal.aborted && !signal?.aborted)) {
            const timeoutMessage = this.server?.id === 'international'
              ? '连接国际服交易接口超时，可能处于高峰拥堵或受网络代理 / 加速器节点影响，请稍后重试'
              : `连接${this.server.label}交易接口超时，请稍后重试`
            throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, timeoutMessage, { timeout: true })
          }
          const networkMessage = this.server?.id === 'international'
            ? `无法连接国际服交易接口：${error.message}（请检查网络代理 / 加速器节点连接）`
            : `无法连接${this.server.label}交易接口：${error.message}`
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, networkMessage)
        }
      }
      try {
        return parseJsonResponse(response, text, now, this.server.label, parsedRateLimit)
      } catch (error) {
        const retryAt = Number(error?.details?.retryAt)
        if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED && Number.isFinite(retryAt)) {
          this.recordRateLimitBlock(group, retryAt, error?.details, now)
        }
        throw error
      }
    } finally {
      if (isForeground) {
        this._endForegroundActivity()
      }
    }
  }

  async search(league, query, { signal, background = false } = {}) {
    const safeLeague = String(league || '').trim()
    if (!safeLeague) throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请选择有效${this.server.label}赛季`)
    if (safeLeague.length > 80) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `请选择有效${this.server.label}赛季`)
    const cacheKey = JSON.stringify([safeLeague, query])
    const cached = this.cache.get(cacheKey)
    if (cached && this.now() - cached.createdAt < CACHE_TTL_MS) {
      if (!background) {
        this._beginForegroundActivity()
        this._endForegroundActivity()
      }
      return structuredClone(cached.value)
    }
    const value = await this.request(`/api/trade/search/${encodeURIComponent(safeLeague)}`, {
      method: 'POST',
      body: query,
      signal,
      league: safeLeague,
      retryable: true,
      background
    })
    encodeTradeQueryId(value?.id)
    if (!value.result || typeof value.result !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易搜索响应缺少查询编号或结果`)
    }
    this.cache.set(cacheKey, { createdAt: this.now(), value })
    return structuredClone(value)
  }

  async exchange(league, query, { signal, background = false } = {}) {
    const safeLeague = String(league || '').trim()
    if (!safeLeague) throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请选择有效${this.server.label}赛季`)
    if (safeLeague.length > 80) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `请选择有效${this.server.label}赛季`)
    const cacheKey = JSON.stringify(['exchange', safeLeague, query])
    const cached = this.cache.get(cacheKey)
    if (cached && this.now() - cached.createdAt < CACHE_TTL_MS) {
      if (!background) {
        this._beginForegroundActivity()
        this._endForegroundActivity()
      }
      return structuredClone(cached.value)
    }
    const value = await this.request(`/api/trade/exchange/${encodeURIComponent(safeLeague)}`, {
      method: 'POST',
      body: query,
      signal,
      league: safeLeague,
      retryable: true,
      background
    })
    encodeTradeQueryId(value?.id)
    if (!value.result || typeof value.result !== 'object') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}通货交易搜索响应缺少查询编号或结果`)
    }
    this.cache.set(cacheKey, { createdAt: this.now(), value })
    return structuredClone(value)
  }

  async getStats({ signal } = {}) {
    const value = await this.request('/api/trade/data/stats', { signal, retryable: true })
    if (!Array.isArray(value?.result)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}官方词缀目录响应结构不兼容`)
    }
    return value
  }

  async getItems({ signal } = {}) {
    const value = await this.request('/api/trade/data/items', { signal, retryable: true })
    if (!Array.isArray(value?.result)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}官方物品目录响应结构不兼容`)
    }
    return value
  }

  async fetch(queryId, resultIds, { signal, league = '', background = false } = {}) {
    const encodedQueryId = encodeTradeQueryId(queryId)
    if (!Array.isArray(resultIds) || resultIds.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9]+$/.test(id))) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${this.server.label}交易响应包含无效的挂单编号`)
    }
    const ids = resultIds.slice(0, 10)
    if (!ids.length) return { result: [] }
    const value = await this.request(`/api/trade/fetch/${ids.join(',')}?query=${encodedQueryId}`, {
      signal,
      league,
      retryable: true,
      background
    })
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
    try {
      return await this.request('/api/trade/whisper', {
        method: 'POST',
        body: { token: safeToken },
        signal,
        retryable: false
      })
    } catch (error) {
      const classified = toHideoutTravelChaosError(error)
      if (classified) throw classified
      throw error
    }
  }
}

export { ORIGIN as POE_CN_TRADE_ORIGIN }

export { PoeCnTradeClient as PoeTradeClient }
