import { eventMetadata } from './eventMetadata.js'

// 离线数据也按固定协议重新构造。旧调用方可能将实际组合键用作 callbackId。
const features = new Set([
  'itemStart', 'mapStart', 'end', 'portal', 'mechanicRollStart', 'mechanicRollProbe',
  'storyPrevious', 'storyNext', 'storyTimerToggle', 'priceCheck'
])
const reasons = new Set(['dispatch_failed', 'handler_missing', 'handler_exception', 'target_unavailable'])

export function isShortcutTriggerReason(reason) {
  return reasons.has(reason)
}

export function sanitizeShortcutTriggerEvent(raw) {
  const metadata = eventMetadata(raw)
  if (!metadata || !isShortcutTriggerReason(raw.reason)) return null
  return {
    ...metadata,
    feature_key: features.has(raw.feature_key) ? raw.feature_key : 'unknown',
    reason: raw.reason
  }
}
