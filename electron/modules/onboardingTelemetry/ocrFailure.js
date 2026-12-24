/**
 * Purpose: 收窄玩法洗词与仓库页预览的 OCR_FAILED 埋点判定，排除启动/环境/取消/杀软拦截等非 OCR 故障，
 *          防止与 ELEVATION_BLOCKED 重复计数。
 * Inputs: 玩法洗词事件对象，或仓库页预览结果/异常对象。
 * Outputs: 布尔值，仅在明确的 OCR 识别阶段失败或识别超时时返回 true。
 */

const MECHANIC_OCR_FAILURE_CODES = new Set([
  'OCR_FAILED',
  'OCR_TIMEOUT',
  'OCR_INIT_TIMEOUT',
  'RAPIDOCR_INIT_TIMEOUT'
])
const STASH_TAB_OCR_FAILURE_CODES = new Set(['ocr-failed', 'OCR_FAILED', 'OCR_TIMEOUT'])

const NON_OCR_ELEVATION_CODES = new Set([
  'ELEVATION_BLOCKED_BY_AV',
  'ELEVATION_CANCELLED',
  'ELEVATION_BLOCKED'
])

const NON_OCR_MECHANIC_STOP_CODES = new Set([
  'start_failed',
  'focus_lost',
  'poe2_blocked',
  'user_stopped',
  'mouse_moved',
  'card_lost',
  'missing_currency',
  'stagnant',
  'max_operations',
  'matched',
  'process_exited'
])

const NON_OCR_STASH_TAB_CODES = new Set([
  ...NON_OCR_ELEVATION_CODES,
  'game-not-foreground',
  'display-environment-changed',
  'dpi-environment-changed',
  'unsupported-platform',
  'selector-startup-failed',
  'cancelled'
])

export function shouldRecordMechanicOcrFailure(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (payload.busy === true || payload.cancelled === true) return false

  const errorCode = String(payload.errorCode || payload.code || '').trim()
  if (NON_OCR_ELEVATION_CODES.has(errorCode)) return false

  const stopCode = String(payload.stopCode || payload.lastStopCode || '').trim().toLowerCase()
  if (NON_OCR_MECHANIC_STOP_CODES.has(stopCode)) return false

  if (MECHANIC_OCR_FAILURE_CODES.has(errorCode)) return true
  if (stopCode === 'ocr_failed') return true
  const message = String(payload.error || payload.message || '')
  if (/RapidOCR\s*启动超时|OCR\s*初始化超时/i.test(message)) return true
  return false
}

export function shouldRecordStashTabOcrFailure(resultOrError) {
  if (!resultOrError || typeof resultOrError !== 'object') return false
  const code = String(resultOrError.code || resultOrError.errorCode || '').trim()
  if (!code || NON_OCR_STASH_TAB_CODES.has(code)) return false
  return STASH_TAB_OCR_FAILURE_CODES.has(code)
}
