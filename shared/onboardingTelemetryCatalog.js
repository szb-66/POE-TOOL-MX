/**
 * Purpose: 新手里程碑、错误码与环境匿名统计（Item 232）受控枚举与规范化工具。
 * Inputs: 里程碑事件名、错误码、游戏显示模式、分辨率与语言码。
 * Outputs: 与 /api/client/v1/onboarding 协议严格对齐的常量集合与校验函数。
 */

export const ONBOARDING_MILESTONE_EVENTS = Object.freeze([
  'game_detected',
  'onboarding_completed',
  'first_feature_success'
])

export const ALLOWED_ONBOARDING_MILESTONE_EVENTS = new Set(ONBOARDING_MILESTONE_EVENTS)

export const ONBOARDING_ERROR_CODES = Object.freeze([
  'LOCALIZATION_UNAVAILABLE',
  'LOCALIZATION_UNRESOLVED',
  'SHORTCUT_FAILED',
  'SHORTCUT_TRIGGER_FAILED',
  'RATE_LIMITED',
  'SERVER_MISMATCH',
  'GAME_NOT_DETECTED',
  'PRICE_CHECK_FAILED',
  'OCR_FAILED',
  'ELEVATION_BLOCKED'
])

export const ALLOWED_ONBOARDING_ERROR_CODES = new Set(ONBOARDING_ERROR_CODES)

export const ONBOARDING_DISPLAY_MODES = Object.freeze([
  'windowed',
  'borderless',
  'fullscreen',
  'unknown'
])

export const ALLOWED_ONBOARDING_DISPLAY_MODES = new Set(ONBOARDING_DISPLAY_MODES)

export const ONBOARDING_CLIENT_KINDS = Object.freeze([
  'wegame_cn',
  'steam',
  'standalone',
  'unknown'
])

export const ALLOWED_ONBOARDING_CLIENT_KINDS = new Set(ONBOARDING_CLIENT_KINDS)

export const MAX_DAILY_ONBOARDING_ERROR_COUNT = 100_000

const RESOLUTION_PATTERN = /^\d{3,5}x\d{3,5}$/
const LANGUAGE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,8}){0,2}$/

export function isValidOnboardingMilestoneEvent(event) {
  return typeof event === 'string' && ALLOWED_ONBOARDING_MILESTONE_EVENTS.has(event)
}

export function isValidOnboardingErrorCode(code) {
  return typeof code === 'string' && ALLOWED_ONBOARDING_ERROR_CODES.has(code)
}

/**
 * 将 gameDpi.js 产出的内部显示模式映射为协议枚举：
 * - windowed -> windowed（窗口化）
 * - borderless / fullscreen（gameDpi 中 fullscreen 表示“全屏（无边框）”） -> borderless
 * - exclusive（gameDpi 中 exclusive 表示“独占全屏”） -> fullscreen
 * - 其他 / minimized / null -> unknown
 */
export function mapGameDpiDisplayMode(rawMode) {
  const normalized = String(rawMode || '').trim().toLowerCase()
  if (normalized === 'windowed') return 'windowed'
  if (normalized === 'borderless' || normalized === 'fullscreen') return 'borderless'
  if (normalized === 'exclusive') return 'fullscreen'
  return 'unknown'
}

export function normalizeOnboardingDisplayMode(mode) {
  const normalized = String(mode || '').trim().toLowerCase()
  if (ALLOWED_ONBOARDING_DISPLAY_MODES.has(normalized)) return normalized
  if (normalized === 'exclusive') return 'fullscreen'
  return 'unknown'
}

export function normalizeOnboardingClientKind(kind) {
  const normalized = String(kind || '').trim().toLowerCase()
  return ALLOWED_ONBOARDING_CLIENT_KINDS.has(normalized) ? normalized : 'unknown'
}

export function normalizeScreenResolution(value) {
  const text = String(value || '').trim().toLowerCase()
  return RESOLUTION_PATTERN.test(text) ? text : ''
}

export function normalizeOnboardingGameLanguage(value) {
  const text = String(value || '').trim()
  return LANGUAGE_PATTERN.test(text) ? text : ''
}

export function formatPrimaryDisplayPhysicalResolution(screenApi, platform = process.platform) {
  try {
    const primary = screenApi?.getPrimaryDisplay?.()
    if (!primary?.bounds) return ''
    if (platform === 'win32' && typeof screenApi?.dipToScreenRect === 'function') {
      try {
        const physical = screenApi.dipToScreenRect(null, primary.bounds)
        const width = Math.round(Number(physical?.width))
        const height = Math.round(Number(physical?.height))
        if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
          return normalizeScreenResolution(`${width}x${height}`)
        }
      } catch {
        // 回退至 bounds * scaleFactor
      }
    }
    const scaleFactor = Number(primary.scaleFactor) > 0 ? Number(primary.scaleFactor) : 1
    const width = Math.round(Number(primary.bounds.width) * scaleFactor)
    const height = Math.round(Number(primary.bounds.height) * scaleFactor)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return ''
    return normalizeScreenResolution(`${width}x${height}`)
  } catch {
    return ''
  }
}
