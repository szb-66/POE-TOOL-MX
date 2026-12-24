import { eventMetadata } from './eventMetadata.js'
import { canonicalAcceleratorSignature } from '../../../shared/electronAccelerator.js'

export const SHORTCUT_REGISTRATION_FEATURES = Object.freeze([
  'itemStart',
  'mapStart',
  'end',
  'portal',
  'mechanicRollStart',
  'storyPrevious',
  'storyNext',
  'storyTimerToggle',
  'priceCheck',
  'unknown'
])

export const SHORTCUT_REGISTRATION_REASONS = Object.freeze([
  'occupied',
  'invalid',
  'elevated_unavailable',
  'unknown'
])

const ALLOWED_FEATURES = new Set(SHORTCUT_REGISTRATION_FEATURES)
const ALLOWED_REASONS = new Set(SHORTCUT_REGISTRATION_REASONS)
const DEFAULT_SHORTCUT_BY_FEATURE = Object.freeze({
  end: 'Alt+3'
})

export function normalizeShortcutRegistrationFeature(featureKey) {
  const key = String(featureKey || '').trim()
  return ALLOWED_FEATURES.has(key) ? key : 'unknown'
}

export function normalizeShortcutRegistrationReason(reason) {
  const normalized = String(reason || '').trim().toLowerCase()
  return ALLOWED_REASONS.has(normalized) ? normalized : 'unknown'
}

export function isDefaultShortcutAccelerator(featureKey, accelerator) {
  const key = String(featureKey || '').trim()
  const expected = DEFAULT_SHORTCUT_BY_FEATURE[key]
  if (!expected || !accelerator) return false
  return canonicalAcceleratorSignature(accelerator) === canonicalAcceleratorSignature(expected)
}

/**
 * 严格零按键原文明细构造器：仅输出 6 个白名单字段，绝不包含 accelerator 字符串。
 */
export function sanitizeShortcutRegistrationEvent(raw) {
  const metadata = eventMetadata(raw)
  if (!metadata) return null
  return {
    ...metadata,
    feature_key: normalizeShortcutRegistrationFeature(raw?.feature_key),
    reason: normalizeShortcutRegistrationReason(raw?.reason),
    is_default_key: raw?.is_default_key === true
  }
}
