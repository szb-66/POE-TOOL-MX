/**
 * Purpose: 统一识别运行期自动异常上报中应静默去噪的良性浏览器通知与纯本机断网错误。
 * Inputs: 错误对象、错误码或错误文本。
 * Outputs: 布尔判定结果，供渲染进程与主进程共享，确保过滤边界一致且不误吞真实软件缺陷或服务端异常。
 */

export const BENIGN_RESIZE_OBSERVER_MESSAGE_RE =
  /^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?$/i

// 仅覆盖 Chromium/Electron 明确表征「本机离线 / 网卡切换 / 系统挂起」的错误令牌；
// 严禁纳入 HTTP 4xx/5xx、ERR_CONNECTION_REFUSED、ERR_NAME_NOT_RESOLVED、ERR_TIMED_OUT、ERR_CERT_* 等可能暴露软件/服务端故障的错误。
export const LOCAL_OFFLINE_NETWORK_ERROR_RE =
  /\b(?:net::)?(?:ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NETWORK_IO_SUSPENDED)\b/i

function resolveErrorMessage(input) {
  if (typeof input === 'string') return input.trim()
  if (!input || typeof input !== 'object') return ''
  const raw = input.message || input.error?.message || (typeof input.error === 'string' ? input.error : '')
  return String(raw ?? '').trim()
}

export function isBenignResizeObserverError(input = '') {
  const text = resolveErrorMessage(input)
  return Boolean(text && BENIGN_RESIZE_OBSERVER_MESSAGE_RE.test(text))
}

export function isLocalOfflineNetworkError(input = {}) {
  if (typeof input === 'string') {
    const text = input.trim()
    return Boolean(text && LOCAL_OFFLINE_NETWORK_ERROR_RE.test(text))
  }
  if (!input || typeof input !== 'object') return false
  const { error = null, errorCode = '', message = '' } = input
  const candidates = [
    errorCode,
    error?.code,
    error?.cause?.code,
    message,
    error?.message,
    error?.cause?.message,
    typeof error === 'string' ? error : ''
  ]
  return candidates.some((candidate) => {
    const text = String(candidate ?? '').trim()
    return Boolean(text && LOCAL_OFFLINE_NETWORK_ERROR_RE.test(text))
  })
}
