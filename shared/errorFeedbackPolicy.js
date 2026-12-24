export const ERROR_FEEDBACK_MIN_OCCURRENCES = 2

/**
 * 原本禁止直接上报反馈的错误码：始终隐藏错误卡片上的用户反馈按钮。
 */
export const NON_REPORTABLE_ERROR_CODES = Object.freeze(new Set([
  'RATE_LIMITED',
  'QUERY_TOO_COMPLEX',
  'UNAUTHENTICATED',
  'PRICE_CHECK_DISABLED',
  'UNSUPPORTED_POE2_ITEM',
  'LOCALIZATION_UNAVAILABLE'
]))

/**
 * 有明确原因且有明确操作提示的错误码：
 * 首次照常展示提示与操作引导，但隐藏用户反馈按钮；
 * 同一次助手运行中同功能同错误码第 2 次独立触发起显示反馈按钮。
 */
export const SECOND_TRIGGER_FEEDBACK_ERROR_CODES = Object.freeze(new Set([
  'GAME_NOT_FOREGROUND',
  'CLIPBOARD_CAPTURE_EMPTY',
  'SESSION_EXPIRED',
  'NETWORK_ERROR',
  'REQUEST_TIMEOUT',
  'ELEVATION_CANCELLED',
  'ELEVATION_BLOCKED_BY_AV'
]))

/**
 * 易在正常游戏操作中偶发触发的错误码：
 * 传入 consecutiveCount 时按连续触发次数收敛，避免整日零星偶发累计触发上报噪音。
 */
export const CONSECUTIVE_TRIGGER_FEEDBACK_ERROR_CODES = Object.freeze(new Set([
  'CLIPBOARD_CAPTURE_EMPTY'
]))

function normalizeKeyPart(value) {
  return String(value || '').trim()
}

export function normalizeFeedbackErrorCode(errorCode) {
  return normalizeKeyPart(errorCode).toUpperCase()
}

export function normalizeFeedbackFeature(feature) {
  return normalizeKeyPart(feature) || 'default'
}

export function getErrorFeedbackPolicy(errorCode) {
  const code = normalizeFeedbackErrorCode(errorCode)
  if (!code) return 'immediate'
  if (NON_REPORTABLE_ERROR_CODES.has(code)) return 'forbidden'
  if (SECOND_TRIGGER_FEEDBACK_ERROR_CODES.has(code)) return 'second-trigger'
  return 'immediate'
}

export function evaluateErrorFeedbackVisibility({
  feature = 'default',
  errorCode = '',
  occurrenceCount = 1,
  consecutiveCount = undefined
} = {}) {
  const normalizedFeature = normalizeFeedbackFeature(feature)
  const code = normalizeFeedbackErrorCode(errorCode)
  const policy = getErrorFeedbackPolicy(code)
  const numericCount = Number(occurrenceCount)
  const count = Number.isFinite(numericCount) && numericCount > 0 ? Math.floor(numericCount) : 0
  const hasConsecutiveCount = consecutiveCount !== undefined && consecutiveCount !== null && Number.isFinite(Number(consecutiveCount))
  const normalizedConsecutive = hasConsecutiveCount ? Math.max(0, Math.floor(Number(consecutiveCount))) : null
  const usesConsecutiveGate = CONSECUTIVE_TRIGGER_FEEDBACK_ERROR_CODES.has(code) && normalizedConsecutive !== null

  if (policy === 'forbidden') {
    return {
      feature: normalizedFeature,
      errorCode: code,
      policy,
      threshold: Infinity,
      occurrenceCount: count,
      visible: false
    }
  }
  if (policy === 'second-trigger') {
    const effectiveCount = usesConsecutiveGate ? normalizedConsecutive : count
    return {
      feature: normalizedFeature,
      errorCode: code,
      policy,
      threshold: ERROR_FEEDBACK_MIN_OCCURRENCES,
      occurrenceCount: count,
      ...(usesConsecutiveGate ? { consecutiveCount: normalizedConsecutive } : {}),
      visible: effectiveCount >= ERROR_FEEDBACK_MIN_OCCURRENCES
    }
  }
  return {
    feature: normalizedFeature,
    errorCode: code,
    policy: 'immediate',
    threshold: 1,
    occurrenceCount: count,
    visible: true
  }
}

export function shouldShowErrorFeedbackButton(options = {}) {
  return evaluateErrorFeedbackVisibility(options).visible
}

/**
 * 单次助手运行生命周期内的错误独立触发计数器，按「功能 + 错误码」严格隔离。
 * 重绘、浮窗重建、内部重试不应调用 recordTrigger；不同错误码或成功操作互不干扰。
 */
export class RuntimeErrorFeedbackCounter {
  constructor() {
    this.counts = new Map()
  }

  _key(feature, errorCode) {
    const normalizedFeature = normalizeFeedbackFeature(feature)
    const code = normalizeFeedbackErrorCode(errorCode)
    return code ? `${normalizedFeature}:${code}` : ''
  }

  recordTrigger(feature, errorCode) {
    const key = this._key(feature, errorCode)
    if (!key) return 0
    const next = (this.counts.get(key) || 0) + 1
    this.counts.set(key, next)
    return next
  }

  getCount(feature, errorCode) {
    const key = this._key(feature, errorCode)
    if (!key) return 0
    return this.counts.get(key) || 0
  }

  snapshotForFeature(feature) {
    const prefix = `${normalizeFeedbackFeature(feature)}:`
    const out = {}
    for (const [key, value] of this.counts.entries()) {
      if (key.startsWith(prefix)) {
        out[key.slice(prefix.length)] = value
      }
    }
    return out
  }
}

export function createRuntimeErrorFeedbackCounter() {
  return new RuntimeErrorFeedbackCounter()
}
