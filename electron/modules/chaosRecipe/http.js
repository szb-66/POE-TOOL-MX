import { getServer, SERVERS } from '../../../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from './errors.js'

const LOGIN_HTML_PATTERN = /<title>流放之路<\/title>|需要登录|\/login\?redir=|<title>[^<]*(?:log in|sign in)[^<]*<\/title>/i
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

function combineRequestSignal(signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_REQUEST_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(effectiveTimeout)
  if (!signal) return timeoutSignal
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal])
  }
  return signal
}

function retryAfterSeconds(headers) {
  const raw = headers?.get?.('retry-after')
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds
  const date = Date.parse(raw)
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : 60
}

export async function requestPoeCnJson(session, url, { signal, headers = {}, method = 'GET', body, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
  const origin = new URL(url).origin
  const matchedServer = Object.values(SERVERS).find(server => server.origin === origin)
  const serverLabel = matchedServer?.label || '官网'
  const defaultHeaders = {
    Accept: 'application/json',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    // 国际服登录后 Cloudflare cf_clearance Cookie 绑定浏览器登录窗口的 Chromium User-Agent，
    // 不能覆写为自定义 OAuth UA，否则 session.fetch 会被 Cloudflare 403 拦截。
    ...(matchedServer?.id === 'international'
      ? {}
      : { 'User-Agent': 'OAuth exile-helper/1.0.0 (contact: local-desktop-app)' }),
    ...headers
  }
  let response
  try {
    response = await session.fetch(url, {
      method,
      ...(body === undefined ? {} : { body }),
      cache: 'no-store',
      signal: combineRequestSignal(signal, timeoutMs),
      headers: defaultHeaders
    })
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) throw error
    if (error?.name === 'TimeoutError') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, `连接${serverLabel}网站超时，请稍后重试`)
    }
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, `无法连接${serverLabel}网站：${error.message}`)
  }

  const text = await response.text()
  if (response.status === 401 || LOGIN_HTML_PATTERN.test(text)) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, `${serverLabel}登录会话已失效`)
  }
  if (response.status === 429) {
    const retryAfter = retryAfterSeconds(response.headers)
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.RATE_LIMITED,
      `${serverLabel}接口请求过于频繁，请在 ${retryAfter} 秒后重试`,
      { retryAfter }
    )
  }
  if (response.status === 403) throw new ChaosRecipeError('ACCESS_DENIED', '网站拒绝访问此接口；当前会话或接口可能不受支持', { status: 403 })
  if (!response.ok) {
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.API_INCOMPATIBLE,
      `${serverLabel}接口返回 HTTP ${response.status}`,
      { status: response.status }
    )
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.API_INCOMPATIBLE,
      `${serverLabel}接口没有返回可识别的 JSON 数据`,
      { contentType: response.headers?.get?.('content-type') || '' }
    )
  }
}

export function isPoeCnAllowedUrl(value, server = getServer()) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return false
    const hostname = url.hostname.toLowerCase()
    if (server.id === 'international') {
      return hostname === 'pathofexile.com' ||
        hostname.endsWith('.pathofexile.com') ||
        hostname === 'steamcommunity.com' ||
        hostname.endsWith('.steamcommunity.com') ||
        hostname === 'login.steampowered.com' ||
        hostname === 'epicgames.com' ||
        hostname.endsWith('.epicgames.com')
    }
    return hostname === 'poe.game.qq.com' ||
      hostname === 'poecdn.game.qq.com' ||
      hostname === 'qq.com' ||
      hostname.endsWith('.qq.com') ||
      hostname === 'game.qq.com' ||
      hostname.endsWith('.game.qq.com')
  } catch {
    return false
  }
}
