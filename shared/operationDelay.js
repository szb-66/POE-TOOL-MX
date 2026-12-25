export const OPERATION_DELAY = Object.freeze({
  default: 40
})

export const OPERATION_TIMING_VERSION = 4
const LEGACY_DELAY_MIGRATION_VERSION = 3
const LEGACY_OPERATION_DELAY_DEFAULT = 80

export const TIMING_MODES = Object.freeze(['auto', 'manual'])
export const DEFAULT_TIMING_MODE = 'auto'
export const TIMING_MODE_LABELS = Object.freeze({
  auto: '自动适配',
  manual: '自定义固定'
})

const FIXED_TIMING_FIELDS = Object.freeze({
  modifierSettleMs: { default: 20 },
  keyHoldMs: { default: 15 },
  buttonHoldMs: { default: 15 },
  releaseSettleMs: { default: 10 },
  clipboardConfirmMs: { default: 10 },
  stashTabSettleMs: { default: 10 },
  stashSettleMs: { default: 10 },
  patchVerifyMs: { default: 10 }
})

// 高级手动固定模式中允许用户微调的有效底层参数（已移除失效/误导项：clipboardConfirmMs、stashTabSettleMs、patchVerifyMs）。
export const MANUAL_OVERRIDE_TIMING_KEYS = Object.freeze([
  'modifierSettleMs',
  'keyHoldMs',
  'buttonHoldMs',
  'releaseSettleMs',
  'stashSettleMs'
])

const FIXED_TIMING_PYTHON_KEYS = Object.freeze({
  modifierSettleMs: 'modifier_settle_ms',
  keyHoldMs: 'key_hold_ms',
  buttonHoldMs: 'button_hold_ms',
  releaseSettleMs: 'release_settle_ms',
  clipboardConfirmMs: 'clipboard_confirm_ms',
  stashTabSettleMs: 'stash_tab_settle_ms',
  stashSettleMs: 'stash_settle_ms',
  patchVerifyMs: 'patch_verify_ms'
})

export const FIXED_TIMING = Object.freeze({
  fields: FIXED_TIMING_FIELDS,
  defaults: Object.freeze(
    Object.fromEntries(Object.entries(FIXED_TIMING_FIELDS).map(([key, rule]) => [key, rule.default]))
  )
})

const finiteNumber = (value) => {
  if (value == null || typeof value === 'boolean' || (typeof value === 'string' && value.trim() === '')) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function normalizeTimingMode(value) {
  return value === 'manual' ? 'manual' : DEFAULT_TIMING_MODE
}

export function normalizeOperationDelay(value) {
  const delay = finiteNumber(value) ?? OPERATION_DELAY.default
  return delay >= 0 ? delay : OPERATION_DELAY.default
}

export function normalizeFixedTiming(value = {}) {
  const result = { ...FIXED_TIMING.defaults }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key] of Object.entries(FIXED_TIMING_FIELDS)) {
    const raw = value[key]
    if (raw == null || typeof raw === 'boolean' || (typeof raw === 'string' && raw.trim() === '')) continue
    const number = Number(raw)
    if (Number.isFinite(number) && number >= 0) result[key] = number
  }
  return result
}

// Python 自动化脚本的 fixed_timing 配置统一使用 snake_case 键名，
// 与 operation_delay_ms 配置协议保持一致。
export function pythonFixedTiming(value = {}) {
  const normalized = normalizeFixedTiming(value)
  const result = {}
  for (const [key, pythonKey] of Object.entries(FIXED_TIMING_PYTHON_KEYS)) {
    result[pythonKey] = normalized[key]
  }
  return result
}

export function normalizeAutomationTiming(value = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return {
    timingMode: normalizeTimingMode(source.timingMode),
    operationDelayMs: normalizeOperationDelay(source.operationDelayMs),
    fixedTiming: normalizeFixedTiming(source.fixedTiming)
  }
}

export function pythonAutomationTiming(value = {}) {
  const timing = normalizeAutomationTiming(value)
  return {
    automation_timing_mode: timing.timingMode,
    operation_delay_ms: timing.operationDelayMs,
    fixed_timing: pythonFixedTiming(timing.fixedTiming)
  }
}

export function migrateOperationDelay(settings = {}, bagSettings = {}) {
  let delay
  if (settings.operationDelayMs != null) {
    delay = normalizeOperationDelay(settings.operationDelayMs)
  } else {
    const bagDelay = finiteNumber(bagSettings.transferDelayMs)
    if (bagDelay != null) {
      delay = normalizeOperationDelay(bagDelay)
    } else {
      const legacy = settings.delays
      if (legacy && typeof legacy === 'object') {
        const effective = [
          (finiteNumber(legacy.mouseMove) ?? 100) * 0.05,
          (finiteNumber(legacy.action) ?? 50) * 0.2,
          (finiteNumber(legacy.clipboardRead) ?? 100) * 0.2
        ]
        delay = normalizeOperationDelay(Math.max(LEGACY_OPERATION_DELAY_DEFAULT, ...effective))
      } else {
        delay = OPERATION_DELAY.default
      }
    }
  }

  const version = Number(settings.operationTimingVersion) || 0
  return version < LEGACY_DELAY_MIGRATION_VERSION && delay === LEGACY_OPERATION_DELAY_DEFAULT
    ? OPERATION_DELAY.default
    : delay
}

export function hasCustomTimingOverrides(settings = {}, bagSettings = {}) {
  const migratedDelay = migrateOperationDelay(settings, bagSettings)
  if (migratedDelay !== OPERATION_DELAY.default) return true
  if (bagSettings && typeof bagSettings === 'object' && bagSettings.speedMode === 'fixed') return true
  const rawFixed = settings && typeof settings === 'object' && settings.fixedTiming && typeof settings.fixedTiming === 'object'
    ? settings.fixedTiming
    : null
  if (rawFixed) {
    const normalized = normalizeFixedTiming(rawFixed)
    for (const [key, defaultValue] of Object.entries(FIXED_TIMING.defaults)) {
      if (normalized[key] !== defaultValue) return true
    }
  }
  return false
}

export function migrateTimingMode(settings = {}, bagSettings = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {}
  const version = Number(safeSettings.operationTimingVersion) || 0
  if (version >= OPERATION_TIMING_VERSION && TIMING_MODES.includes(safeSettings.timingMode)) {
    return normalizeTimingMode(safeSettings.timingMode)
  }
  if (safeSettings.timingMode === 'manual') return 'manual'
  if (safeSettings.timingMode === 'auto' && version >= OPERATION_TIMING_VERSION) return 'auto'
  return hasCustomTimingOverrides(safeSettings, bagSettings) ? 'manual' : DEFAULT_TIMING_MODE
}

export function migrateAutomationTiming(settings = {}, bagSettings = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {}
  const operationDelayMs = migrateOperationDelay(safeSettings, bagSettings)
  const fixedTiming = normalizeFixedTiming(safeSettings.fixedTiming)
  const timingMode = migrateTimingMode(safeSettings, bagSettings)
  const migrated = (Number(safeSettings.operationTimingVersion) || 0) !== OPERATION_TIMING_VERSION ||
    !TIMING_MODES.includes(safeSettings.timingMode)
  return {
    timingMode,
    operationDelayMs,
    fixedTiming,
    migrated
  }
}
