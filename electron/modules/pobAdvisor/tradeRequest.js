/**
 * Purpose: 为 PoB 优化顾问（守望之眼「试算在售」与各部位「市集寻装」）提供加固的官方市集请求执行器。
 * Inputs: 共享 tradeClient（及其 Electron session / 限流状态 / 缓存）、server 配置与请求上下文。
 * Outputs: 补齐合规请求头、支持坏死连接池清理与安全轻量重试的 search/fetch 封装，以及面向用户的网络错误诊断映射。
 */
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { getServer } from '../../../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError, resolveOfficialHttpErrorCode } from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import { parseRateLimitHeaders, resolveRateLimitScope } from '../priceCheck/client.js'
import { PobAdvisorError } from './runtime.js'

const LOGIN_HTML_PATTERN = /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>/i
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const SEARCH_CACHE_TTL_MS = 15_000
const DEFAULT_RETRY_DELAYS_MS = Object.freeze([450, 1100])

const RETRYABLE_NET_ERROR_PATTERN = /ERR_(?:CONNECTION_CLOSED|CONNECTION_RESET|CONNECTION_ABORTED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|HTTP2_PING_FAILED|HTTP2_SERVER_REFUSED_STREAM|INCOMPLETE_CHUNKED_ENCODING|SOCKET_NOT_CONNECTED|TIMED_OUT|CONNECTION_TIMED_OUT|NETWORK_CHANGED)/i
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

const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME'])
const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_TIMEOUT'
])
const PROXY_CODES = new Set(['ECONNREFUSED', 'UND_ERR_PROXY_RESPONSE'])
const INTERRUPTED_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ESHUTDOWN',
  'ENOTCONN',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
  'UND_ERR_ABORTED',
  'ERR_HTTP2_SESSION_ERROR',
  'ERR_HTTP2_STREAM_ERROR',
  'ERR_STREAM_PREMATURE_CLOSE'
])
const UNREACHABLE_CODES = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN'])
const TLS_CODES = new Set([
  'EPROTO',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID'
])

const NON_RETRYABLE_ERROR_CODES = new Set([
  ADVISOR_ERROR_CODES.CANCELLED,
  ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED,
  ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED,
  CHAOS_ERROR_CODES.RATE_LIMITED,
  CHAOS_ERROR_CODES.SESSION_EXPIRED,
  CHAOS_ERROR_CODES.API_INCOMPATIBLE,
  CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
  CHAOS_ERROR_CODES.INVALID_REQUEST,
  'ACCESS_DENIED'
])

function sanitizeTag(value) {
  return String(value ?? '')
    .replace(/[A-Za-z]:[\\/][^\r\n]*/g, '[本机路径]')
    .replace(/(?:Authorization|Cookie|POESESSID)\s*[:=].*/gi, '[敏感信息已隐藏]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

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

function isAbortLikeError(error, signal) {
  return Boolean(
    signal?.aborted ||
    error?.name === 'AbortError' ||
    error?.code === ADVISOR_ERROR_CODES.CANCELLED
  )
}

function waitWithSignal(ms, signal) {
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

function parseRetryAfterDetails(headers, now) {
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

function parseTradeJsonResponse(response, text, now, serverLabel = '官网', parsedRateLimit = null) {
  if (response.status === 401 || LOGIN_HTML_PATTERN.test(text)) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, `${serverLabel}登录会话已失效`)
  }
  if (response.status === 429) {
    const rateLimit = parsedRateLimit || parseRateLimitHeaders(response.headers, now)
    const rateLimitRules = Array.isArray(rateLimit?.activePenaltyRules) ? [...rateLimit.activePenaltyRules] : []
    const rateLimitScope = resolveRateLimitScope(rateLimitRules)
    const details = {
      ...parseRetryAfterDetails(response.headers, now),
      rateLimitRules,
      rateLimitScope
    }
    const message = details.retryAfter == null
      ? `${serverLabel}交易接口已限制请求频率，但未提供恢复时间`
      : `${serverLabel}交易接口已限制请求频率，请在 ${details.retryAfter} 秒后重试`
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, message, details)
  }
  if (response.status === 403) {
    throw new ChaosRecipeError('ACCESS_DENIED', '交易网站拒绝访问，当前会话或接口可能不受支持', { status: 403 })
  }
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
  try {
    return JSON.parse(text)
  } catch {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${serverLabel}交易接口没有返回可识别的 JSON 数据`)
  }
}

function classifyChromiumNetError(token) {
  if (/ERR_NAME_NOT_RESOLVED|ERR_DNS_/i.test(token)) return { kind: 'dns', tag: token, retryable: false }
  if (/ERR_(?:CONNECTION_)?TIMED_OUT/i.test(token)) return { kind: 'timeout', tag: token, retryable: true }
  if (/ERR_SSL_|ERR_CERT_/i.test(token)) return { kind: 'tls', tag: token, retryable: false }
  if (/ERR_PROXY_|ERR_MANDATORY_PROXY_|ERR_TUNNEL_|ERR_SOCKS_|ERR_CONNECTION_REFUSED/i.test(token)) {
    return { kind: 'proxy', tag: token, retryable: false }
  }
  if (RETRYABLE_NET_ERROR_PATTERN.test(token)) {
    const kind = /ERR_NETWORK_CHANGED/i.test(token) ? 'unreachable' : 'interrupted'
    return { kind, tag: token, retryable: true }
  }
  if (/ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_/i.test(token)) {
    return { kind: 'unreachable', tag: token, retryable: false }
  }
  return { kind: 'generic', tag: token, retryable: false }
}

/**
 * 识别并归类市集请求中出现的底层网络/传输错误。
 * 返回 null 表示并非网络传输错误（如 429 限流、401 登录过期、403、业务校验错误等）。
 */
export function classifyTradeNetworkError(error) {
  if (!error) return null
  if (NON_RETRYABLE_ERROR_CODES.has(error?.code) || error?.name === 'AbortError') return null

  const nodes = collectErrorChain(error)
  const codes = nodes
    .flatMap(n => [
      typeof n.code === 'string' ? n.code.trim() : '',
      typeof n.details?.causeCode === 'string' ? n.details.causeCode.trim() : ''
    ])
    .filter(Boolean)
  const names = nodes
    .flatMap(n => [
      typeof n.name === 'string' ? n.name.trim() : '',
      typeof n.details?.causeName === 'string' ? n.details.causeName.trim() : ''
    ])
    .filter(Boolean)
  const messages = nodes
    .flatMap(n => [
      typeof n.message === 'string' ? n.message.trim() : '',
      typeof n.details?.rawMessage === 'string' ? n.details.rawMessage.trim() : ''
    ])
    .filter(Boolean)
  if (!messages.length && typeof error === 'string' && error.trim()) messages.push(error.trim())
  const combined = messages.join(' | ')

  // 1. Chromium / Electron net::ERR_* token
  const netMatch = combined.match(/net::ERR_[A-Z0-9_]+/)
  if (netMatch) return classifyChromiumNetError(netMatch[0])

  // 2. Structured Node / Undici transport codes
  for (const code of codes) {
    if (code === CHAOS_ERROR_CODES.NETWORK_ERROR) continue
    if (DNS_CODES.has(code) || code.startsWith('ERR_DNS_')) return { kind: 'dns', tag: code, retryable: false }
    if (TIMEOUT_CODES.has(code)) return { kind: 'timeout', tag: code, retryable: true }
    if (TLS_CODES.has(code) || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')) {
      return { kind: 'tls', tag: code, retryable: false }
    }
    if (PROXY_CODES.has(code)) return { kind: 'proxy', tag: code, retryable: false }
    if (INTERRUPTED_CODES.has(code)) return { kind: 'interrupted', tag: code, retryable: true }
    if (UNREACHABLE_CODES.has(code)) return { kind: 'unreachable', tag: code, retryable: false }
    if (RETRYABLE_NODE_CODES.has(code)) return { kind: 'interrupted', tag: code, retryable: true }
  }

  // 3. Error names (TimeoutError / SocketError)
  for (const name of names) {
    if (name === 'TimeoutError' || name === 'ConnectTimeoutError' || name === 'HeadersTimeoutError' || name === 'BodyTimeoutError') {
      return { kind: 'timeout', tag: name, retryable: true }
    }
    if (name === 'SocketError') return { kind: 'interrupted', tag: name, retryable: true }
  }

  // 4. Text patterns from wrapped ChaosRecipeError / fetch failures
  if (/before secure TLS connection|TLS connection|SSL routines|handshake failure/i.test(combined)) {
    return { kind: 'tls', tag: 'TLS handshake failed', retryable: false }
  }
  if (/getaddrinfo|dns lookup/i.test(combined)) {
    return { kind: 'dns', tag: 'DNS lookup failed', retryable: false }
  }
  if (/tunneling socket|proxy connection/i.test(combined)) {
    return { kind: 'proxy', tag: 'proxy error', retryable: false }
  }
  if (/socket hang up|other side closed|connection reset|connection closed|premature close/i.test(combined)) {
    return { kind: 'interrupted', tag: 'connection closed', retryable: true }
  }
  if (/timed?\s*out|连接[^，。]*超时/i.test(combined)) {
    return { kind: 'timeout', tag: 'timeout', retryable: true }
  }
  if (/fetch failed|failed to fetch/i.test(combined)) {
    return { kind: 'generic', tag: 'fetch failed', retryable: true }
  }
  if (codes.includes(CHAOS_ERROR_CODES.NETWORK_ERROR)) {
    const rawDetail = messages[0]?.split(/[：:]/).slice(1).join(':').trim() || ''
    return { kind: 'generic', tag: sanitizeTag(rawDetail || '网络异常'), retryable: false }
  }

  return null
}

export function isRetryableTradeTransportError(error) {
  const classified = classifyTradeNetworkError(error)
  return Boolean(classified?.retryable)
}

/**
 * 格式化面向用户的市集交易接口网络错误提示。
 * 国际服场景严格统一使用「网络代理 / 加速器」措辞，并保留简明底层技术原因。
 */
export function formatTradeNetworkError(error, { server = getServer(), operationLabel = '' } = {}) {
  const classified = classifyTradeNetworkError(error)
  if (!classified) return null
  const isInternational = server?.id === 'international'
  const serverLabel = server?.label || (isInternational ? '国际服' : '国服')
  const safeTag = sanitizeTag(classified.tag)
  const suffix = safeTag ? `，${safeTag}` : ''
  const opPrefix = operationLabel ? `${operationLabel}失败：` : ''

  if (isInternational) {
    const webProxyHint = '请开启网络代理 / 加速器的国际服官网/市集加速（或系统代理模式）后重试——仅加速游戏本体进程无法连接国际服网页交易接口'
    const switchProxyHint = '请开启或切换网络代理 / 加速器的国际服官网/市集加速（或系统代理模式）后重试——仅加速游戏本体进程无法连接国际服网页交易接口'
    switch (classified.kind) {
      case 'interrupted':
        return `${opPrefix}无法连接${serverLabel}交易接口（连接被中断${suffix}）。${webProxyHint}`
      case 'timeout':
        return `${opPrefix}连接${serverLabel}交易接口超时${safeTag ? `（${safeTag}）` : ''}。${switchProxyHint}`
      case 'tls':
        return `${opPrefix}无法连接${serverLabel}交易接口（安全连接握手中断${suffix}）。${switchProxyHint}`
      case 'proxy':
        return `${opPrefix}无法连接${serverLabel}交易接口（代理连接异常${suffix}）。请检查网络代理 / 加速器的系统代理设置与本地端口后重试`
      case 'dns':
        return `${opPrefix}无法连接${serverLabel}交易接口（域名解析失败${suffix}）。${webProxyHint}`
      case 'unreachable':
        return `${opPrefix}无法连接${serverLabel}交易接口（目标网络不可达${suffix}）。请检查本机网络并开启网络代理 / 加速器的国际服官网/市集加速（或系统代理模式）后重试`
      default:
        return `${opPrefix}无法连接${serverLabel}交易接口（${safeTag || '网络连接异常'}）。${webProxyHint}`
    }
  }

  switch (classified.kind) {
    case 'interrupted':
      return `${opPrefix}无法连接${serverLabel}交易接口（连接被中断${suffix}），请检查网络连接后重试`
    case 'timeout':
      return `${opPrefix}连接${serverLabel}交易接口超时${safeTag ? `（${safeTag}）` : ''}，请稍后重试`
    case 'tls':
      return `${opPrefix}无法连接${serverLabel}交易接口（安全连接握手异常${suffix}），请检查本机网络与系统时间后重试`
    case 'proxy':
      return `${opPrefix}无法连接${serverLabel}交易接口（代理连接异常${suffix}），请检查本机网络代理 / 加速器设置后重试`
    case 'dns':
      return `${opPrefix}无法连接${serverLabel}交易接口（域名解析失败${suffix}），请检查 DNS 或网络连接后重试`
    case 'unreachable':
      return `${opPrefix}无法连接${serverLabel}交易接口（目标网络不可达${suffix}），请检查本机网络连接后重试`
    default:
      return `${opPrefix}无法连接${serverLabel}交易接口（${safeTag || '网络连接异常'}），请检查网络连接后重试`
  }
}

export function mapTradeRequestError(error, {
  server = getServer(),
  cancelMessage = '市集扫描已取消',
  fallbackMessage = '市集请求失败',
  operationLabel = '',
  attempts = 1
} = {}) {
  if (error instanceof PobAdvisorError) return error
  if (error?.name === 'AbortError' || error?.code === ADVISOR_ERROR_CODES.CANCELLED) {
    return new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, cancelMessage)
  }
  if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED || error?.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED) {
    return new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED, error.message, error.details)
  }
  if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED) {
    return new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED, error.message, error.details)
  }
  if (error?.code === CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE || error?.code === ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE) {
    return new PobAdvisorError(ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE, error.message || fallbackMessage, error.details)
  }
  if (error?.code === 'ACCESS_DENIED') {
    const serverLabel = server?.label || ''
    const message = server?.id === 'international'
      ? `国际服交易网站拒绝访问（HTTP 403），请在设置中重新登录国际服账号，或检查网络代理 / 加速器节点后重试`
      : (error.message || `${serverLabel}交易网站拒绝访问，请重新登录后重试`)
    return new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED, message, error.details)
  }
  const classified = classifyTradeNetworkError(error)
  if (classified) {
    const formatted = formatTradeNetworkError(error, { server, operationLabel })
    return new PobAdvisorError(
      ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
      formatted || error?.message || fallbackMessage,
      {
        ...(error?.details && typeof error.details === 'object' ? error.details : {}),
        networkKind: classified.kind,
        networkTag: classified.tag,
        attempts,
        retried: attempts > 1,
        originalMessage: String(error?.message || '')
      }
    )
  }
  return new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, error?.message || fallbackMessage, error?.details)
}

/**
 * 构建符合官方市集规范的请求头。
 * 重要：绝不覆写 User-Agent，保持 Electron Session 默认 Chromium UA 与 Cloudflare cf_clearance Cookie 一致。
 */
export function buildPobTradeHeaders({ origin = '', server = getServer(), league = '', hasBody = false } = {}) {
  const safeOrigin = String(origin || server?.origin || 'https://www.pathofexile.com').replace(/\/+$/, '')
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

async function refreshSessionConnections(session) {
  if (!session || typeof session !== 'object') return
  if (typeof session.forceReloadProxyConfig === 'function') {
    try { await session.forceReloadProxyConfig() } catch { /* 忽略代理热重载异常 */ }
  }
  if (typeof session.closeAllConnections === 'function') {
    try { await session.closeAllConnections() } catch { /* 忽略清理连接池异常 */ }
  }
}

export function createPobTradeRequester({
  tradeClient,
  server = getServer(),
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS
} = {}) {
  const resolvedDelays = Array.isArray(retryDelaysMs)
    ? retryDelaysMs.map(v => Math.max(0, Number(v) || 0))
    : [...DEFAULT_RETRY_DELAYS_MS]

  const getNow = () => (typeof tradeClient?.now === 'function' ? tradeClient.now() : Date.now())
  const getOrigin = () => String(tradeClient?.origin || server?.origin || 'https://poe.game.qq.com').replace(/\/+$/, '')
  const getSession = () => (tradeClient?.session && typeof tradeClient.session.fetch === 'function' ? tradeClient.session : null)
  const getTimeoutMs = () => {
    const val = Number(tradeClient?.requestTimeoutMs)
    return Number.isFinite(val) && val > 0 ? val : DEFAULT_REQUEST_TIMEOUT_MS
  }

  async function requestViaSession(path, { method = 'GET', body, signal, league = '' } = {}) {
    tradeClient?._beginForegroundActivity?.()
    try {
      const session = getSession()
      const origin = getOrigin()
      const group = path.includes('/fetch/')
        ? 'fetch'
        : (path.includes('/search/') || path.includes('/exchange/'))
          ? 'search'
          : path.includes('/whisper')
            ? 'whisper'
            : 'other'

      if (typeof tradeClient?.assertNotRateLimited === 'function') {
        tradeClient.assertNotRateLimited(group)
      }

      const { signal: requestSignal, timeoutSignal } = combineRequestSignal(signal, getTimeoutMs())
      let response
      let now
      let text
      let parsedRateLimit = null
      try {
        response = await session.fetch(`${origin}${path}`, {
          method,
          cache: 'no-store',
          signal: requestSignal,
          headers: buildPobTradeHeaders({
            origin,
            server,
            league,
            hasBody: body != null
          }),
          body: body == null ? undefined : JSON.stringify(body)
        })
        now = getNow()
        if (typeof tradeClient?.recordRateLimitHeaders === 'function') {
          parsedRateLimit = tradeClient.recordRateLimitHeaders(group, response?.headers, now) || null
        }
        text = await readResponseText(response, requestSignal)
      } catch (error) {
        if (error?.name === 'AbortError' && signal?.aborted) throw error
        if (error?.name === 'TimeoutError' || (timeoutSignal.aborted && !signal?.aborted)) {
          throw new ChaosRecipeError(
            CHAOS_ERROR_CODES.NETWORK_ERROR,
            `连接${server.label}交易接口超时`,
            { timeout: true, causeName: error?.name || 'TimeoutError', causeCode: error?.code || error?.cause?.code || '' },
            { cause: error }
          )
        }
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.NETWORK_ERROR,
          `无法连接${server.label}交易接口：${error?.message || '网络连接失败'}`,
          {
            rawMessage: String(error?.message || ''),
            causeCode: error?.code || error?.cause?.code || '',
            causeName: error?.cause?.name || error?.name || ''
          },
          { cause: error }
        )
      }

      try {
        return parseTradeJsonResponse(response, text, now, server.label, parsedRateLimit)
      } catch (error) {
        const retryAt = Number(error?.details?.retryAt)
        if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED && Number.isFinite(retryAt)) {
          if (typeof tradeClient?.recordRateLimitBlock === 'function') {
            tradeClient.recordRateLimitBlock(group, retryAt, error?.details, now)
          } else if (tradeClient?.blockedUntil?.set) {
            tradeClient.blockedUntil.set(group, retryAt)
          }
        }
        throw error
      }
    } finally {
      tradeClient?._endForegroundActivity?.()
    }
  }

  async function executeWithRetry(fn, { signal, onProgress, slotName = '', maxRetries = resolvedDelays.length, operationLabel = '' } = {}) {
    const retryLimit = Math.max(0, Math.min(resolvedDelays.length, Number(maxRetries) || 0))
    let attempts = 0
    while (true) {
      attempts += 1
      try {
        return await fn()
      } catch (error) {
        if (isAbortLikeError(error, signal)) {
          throw mapTradeRequestError(error, { server, attempts, operationLabel })
        }
        const canRetry = attempts <= retryLimit && isRetryableTradeTransportError(error)
        if (!canRetry) {
          throw mapTradeRequestError(error, { server, attempts, operationLabel })
        }
        await refreshSessionConnections(tradeClient?.session)
        onProgress?.({
          phase: 'trade-retry',
          slotName,
          message: `${server.label}交易接口连接波动，正在刷新连接重试 (${attempts}/${retryLimit})…`
        })
        const delayMs = resolvedDelays[attempts - 1] ?? 0
        await waitWithSignal(delayMs, signal)
      }
    }
  }

  return {
    async search(league, query, { signal, onProgress, slotName = '', maxRetries = resolvedDelays.length } = {}) {
      const safeLeague = String(league || '').trim()
      if (!safeLeague || safeLeague.length > 80) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED, `请选择有效${server.label}赛季`)
      }

      const session = getSession()
      if (!session) {
        return await executeWithRetry(
          () => tradeClient.search(safeLeague, query, { signal }),
          { signal, onProgress, slotName, maxRetries }
        )
      }

      const cache = tradeClient?.cache instanceof Map ? tradeClient.cache : null
      const cacheKey = cache ? JSON.stringify([safeLeague, query]) : ''
      if (cache) {
        const cached = cache.get(cacheKey)
        if (cached && getNow() - cached.createdAt < SEARCH_CACHE_TTL_MS) {
          tradeClient?._beginForegroundActivity?.()
          tradeClient?._endForegroundActivity?.()
          return structuredClone(cached.value)
        }
      }

      const value = await executeWithRetry(
        async () => {
          const parsed = await requestViaSession(`/api/trade/search/${encodeURIComponent(safeLeague)}`, {
            method: 'POST',
            body: query,
            signal,
            league: safeLeague
          })
          encodeTradeQueryId(parsed?.id)
          if (!parsed?.result || typeof parsed.result !== 'object') {
            throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${server.label}交易搜索响应缺少查询编号或结果`)
          }
          return parsed
        },
        { signal, onProgress, slotName, maxRetries }
      )

      if (cache) {
        cache.set(cacheKey, { createdAt: getNow(), value })
      }
      return structuredClone(value)
    },

    async fetch(queryId, resultIds, { signal, onProgress, slotName = '', league = '', maxRetries = resolvedDelays.length } = {}) {
      const session = getSession()
      if (!session) {
        return await executeWithRetry(
          () => tradeClient.fetch(queryId, resultIds, { signal }),
          { signal, onProgress, slotName, maxRetries }
        )
      }

      const encodedQueryId = encodeTradeQueryId(queryId)
      if (!Array.isArray(resultIds) || resultIds.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9]+$/.test(id))) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, `${server.label}交易响应包含无效的挂单编号`)
      }
      const ids = resultIds.slice(0, 10)
      if (!ids.length) return { result: [] }

      return await executeWithRetry(
        async () => {
          const parsed = await requestViaSession(`/api/trade/fetch/${ids.join(',')}?query=${encodedQueryId}`, {
            method: 'GET',
            signal,
            league
          })
          if (!Array.isArray(parsed?.result)) {
            throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${server.label}交易挂单响应结构不兼容`)
          }
          return parsed
        },
        { signal, onProgress, slotName, maxRetries }
      )
    }
  }
}
