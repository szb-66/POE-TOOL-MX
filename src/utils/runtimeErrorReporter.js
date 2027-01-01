/**
 * Purpose: 渲染进程轻量运行期报错上报助手，通过 telemetry:report-runtime-error IPC 静默送往主进程脱敏去重队列。
 * Inputs: { moduleKey, errorCode, error, message, stage }。
 * Outputs: fire-and-forget 异步上报，非 Electron 环境或预期取消/限流静默跳过，绝不抛出异常。
 */

import {
  isBenignResizeObserverError,
  isLocalOfflineNetworkError
} from '../../shared/runtimeErrorNoise.js'

const IGNORED_CODES = new Set([
  'CANCELLED',
  'CANCELED',
  'ABORTED',
  'USER_STOPPED',
  'SCAN_CANCELLED',
  'EMERGENCY_STOPPED',
  'USER_MOUSE_MOVED',
  'UNAUTHENTICATED',
  'TRADE_UNAUTHENTICATED',
  'NEED_LOGIN',
  'LOGIN_REQUIRED',
  'NOT_LOGGED_IN',
  'NO_LEAGUE',
  'AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'RATE_LIMITED',
  'TRADE_RATE_LIMITED',
  'MARKET_PRICE_UNAVAILABLE',
  'SERVER_FEATURE_UNAVAILABLE',
  'SERVER_SWITCHING',
  'CONFIGURATION_REQUIRED',
  'BUSY',
  'LOCK_BUSY',
  'AUTOMATION_LOCK_BUSY',
  'AUTOMATION_RUNNING',
  'LOCALIZATION_PRECONDITION',
  'GUIDE_OVERLAY_UNAVAILABLE',
  'GAME_WINDOW_MINIMIZED',
  'PROCESS_NOT_WHITELISTED',
  'POE2_UNSUPPORTED',
  'UNSUPPORTED_POE2_GAME',
  'POE2_NOT_SUPPORTED',
  'UNSUPPORTED_POE2_ITEM',
  'POE2_ITEM_UNSUPPORTED',
  'AI_NOT_CONFIGURED',
  'AI_REQUEST_FAILED',
  'BUILD_NOT_LOADED',
  'INVALID_BUILD_INPUT',
  'POB_NOT_INSTALLED',
  'POB_VERSION_OUTDATED',
  'POB_ALREADY_RUNNING',
  'DEFAULT_BROWSER_NOT_FOUND',
  'PRIVATE_PROFILE',
  'CURRENCY_DEPLETED',
  'CURRENCY_NOT_FOUND',
  'CURRENCY_TYPE_MISMATCH',
  'ESSENCE_NOT_FOUND',
  'ESSENCE_TYPE_MISMATCH',
  'CONFIGURATION_MISSING',
  'AFFIX_ITEM_LEVEL_INSUFFICIENT',
  'ITEM_LEGENDARY',
  'ITEM_CORRUPTED',
  'ITEM_UNMODIFIABLE',
  'ITEM_UNIDENTIFIED',
  'FRACTURED_ITEM_PREPARATION_UNSUPPORTED',
  'ELDRITCH_UNSUPPORTED_RARITY',
  'ELDRITCH_CORRUPTED',
  'ELDRITCH_UNMODIFIABLE',
  'ELDRITCH_UNSUPPORTED_BASE',
  'ELDRITCH_INFLUENCED',
  'BATCH_EMPTY',
  'BATCH_CONFIG_INVALID',
  'INVENTORY_GRID_INVALID',
  'MAP_SELECTION_COUNT_INVALID',
  'MAP_NOT_FOUND_IN_INVENTORY',
  'CRAFTING_VALIDATION_ERROR'
])

export function extractRuntimeErrorPayload({
  moduleKey = 'renderer_runtime',
  errorCode = '',
  error = null,
  message = '',
  stage = ''
} = {}) {
  if (error?.name === 'AbortError') return null
  const rawCode = String(errorCode || error?.code || (error?.name && error.name !== 'Error' ? error.name : '') || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_.]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (rawCode && IGNORED_CODES.has(rawCode)) return null
  const rawMessage = String(
    message
    || error?.message
    || (typeof error === 'string' ? error : '')
  ).trim()
  if (!rawMessage) return null
  if (isBenignResizeObserverError({ error, message: rawMessage })) return null
  if (isLocalOfflineNetworkError({ error, errorCode: rawCode, message: rawMessage })) return null
  return {
    moduleKey: String(moduleKey || 'renderer_runtime'),
    errorCode: rawCode || 'RUNTIME_ERROR',
    message: rawMessage.slice(0, 400),
    stage: String(stage || '').slice(0, 64)
  }
}

export { isBenignResizeObserverError, isLocalOfflineNetworkError }

export function reportRuntimeError(input = {}) {
  try {
    const payload = extractRuntimeErrorPayload(input)
    if (!payload) return false
    const sender = typeof window !== 'undefined' ? window?.electronAPI?.reportRuntimeError : null
    if (typeof sender !== 'function') return false
    void Promise.resolve(sender(payload)).catch(() => {})
    return true
  } catch {
    return false
  }
}
