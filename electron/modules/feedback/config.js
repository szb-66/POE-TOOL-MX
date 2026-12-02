export const FEEDBACK_SERVICE_ID = 'aliyun-feedback-v1'
export const DEFAULT_PRODUCTION_FEEDBACK_BASE_URL = 'https://api.poetool.cn'
export const DEFAULT_DEV_FEEDBACK_BASE_URL = 'http://127.0.0.1:44317'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export function isLoopbackFeedbackUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function resolveFeedbackConfig(env = process.env) {
  const configuredBaseUrl = String(env?.FEEDBACK_API_BASE_URL || '').trim()
  const baseUrl = configuredBaseUrl || DEFAULT_PRODUCTION_FEEDBACK_BASE_URL
  const loopbackFlag = env?.FEEDBACK_ALLOW_LOOPBACK_HTTP
  let allowLoopbackHttp
  if (loopbackFlag === '0') {
    allowLoopbackHttp = false
  } else if (loopbackFlag === '1') {
    allowLoopbackHttp = true
  } else {
    // 默认指向正式 HTTPS 域名时关闭回环 HTTP；仅显式设置 FEEDBACK_ALLOW_LOOPBACK_HTTP=1 时开放本地回环测试。
    allowLoopbackHttp = false
  }
  return Object.freeze({
    baseUrl,
    allowLoopbackHttp,
    serviceId: FEEDBACK_SERVICE_ID
  })
}

export const FEEDBACK_CONFIG = resolveFeedbackConfig(process.env)

export function feedbackBaseUrl(config = FEEDBACK_CONFIG) {
  const url = new URL(String(config?.baseUrl || '').trim())
  const loopback = LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(config?.allowLoopbackHttp === true && url.protocol === 'http:' && loopback))) {
    throw new TypeError('反馈服务必须使用 HTTPS，HTTP 仅限显式允许的本机测试入口')
  }
  return url.origin
}

export function assertProductionFeedbackConfig(config = FEEDBACK_CONFIG) {
  const origin = feedbackBaseUrl({ ...config, allowLoopbackHttp: false })
  if (isLoopbackFeedbackUrl(origin)) {
    throw new TypeError('正式发布禁止将反馈服务指向回环地址，请通过 FEEDBACK_API_BASE_URL 配置正式 HTTPS 域名')
  }
  return origin
}

export function feedbackApiUrl(config, pathname = '') {
  return `${feedbackBaseUrl(config)}/api/client/v1${pathname}`
}

export function feedbackAttachmentUrl(config, value) {
  if (typeof value !== 'string' || !value) throw new TypeError('反馈附件地址无效')
  const base = feedbackBaseUrl(config)
  const url = new URL(value, base)
  if (url.origin !== base || url.username || url.password || url.hash) {
    throw new TypeError('反馈附件地址不属于当前服务')
  }
  return url.href
}

export function isFeedbackConfigured(config = FEEDBACK_CONFIG) {
  try { feedbackBaseUrl(config); return true } catch { return false }
}

export const isDailyUsageConfigured = isFeedbackConfigured
