/**
 * Purpose: 渲染层匿名功能使用统计上报封装（自动携带当前区服并支持按功能节流）。
 */
import { electronApi } from '../api/electron.js'
import { currentServer } from './serverContext.js'
import {
  ALLOWED_FEATURE_IDS,
  normalizeFeatureServerMode
} from '../../shared/featureUsageCatalog.js'

const lastRecordedAtByFeature = new Map()

function resolveRendererServerMode(explicitServerMode) {
  return normalizeFeatureServerMode(explicitServerMode, currentServer?.id || 'cn')
}

export function resetFeatureUsageThrottleForTesting() {
  lastRecordedAtByFeature.clear()
}

export function recordFeatureUsage(
  featureId,
  {
    serverMode,
    throttleMs = 0,
    count = 1,
    now = () => Date.now(),
    api = electronApi
  } = {}
) {
  try {
    if (typeof featureId !== 'string' || !ALLOWED_FEATURE_IDS.has(featureId)) return false
    const safeCount = Math.trunc(Number(count))
    if (!Number.isFinite(safeCount) || safeCount <= 0) return false

    const recorder = api?.system?.recordFeatureUsage
    if (typeof recorder !== 'function') return false
    // 默认浏览器预览/单测无 Electron bridge 时直接静默返回 false；单测传入自定义 api 时允许继续。
    if (api === electronApi && typeof globalThis.window?.electronAPI?.recordFeatureUsage !== 'function') {
      return false
    }

    const safeThrottleMs = Number.isFinite(Number(throttleMs)) && Number(throttleMs) > 0
      ? Number(throttleMs)
      : 0
    const timestamp = Number(now())
    if (safeThrottleMs > 0 && Number.isFinite(timestamp)) {
      const lastAt = lastRecordedAtByFeature.get(featureId)
      if (lastAt !== undefined && (timestamp - lastAt) < safeThrottleMs) {
        return false
      }
      lastRecordedAtByFeature.set(featureId, timestamp)
    }

    const payload = {
      featureId,
      serverMode: resolveRendererServerMode(serverMode),
      count: safeCount
    }
    void Promise.resolve(recorder(payload)).catch(() => {})
    return true
  } catch {
    return false
  }
}
