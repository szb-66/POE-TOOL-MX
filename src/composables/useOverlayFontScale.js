import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import {
  normalizeOverlayFontScaleConfig,
  resolveOverlayFontScaleFactor,
  resolveOverlayFontScalePercent
} from '../../shared/overlayFontScale.js'

export function isValidOverlayFontScalePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  if (payload.success === false || payload.ok === false || payload.error) return false
  return Object.prototype.hasOwnProperty.call(payload, 'global')
    || Object.prototype.hasOwnProperty.call(payload, 'overrides')
}

export function applyOverlayFontScaleToRoot(factor = 1, root = typeof document !== 'undefined' ? document.documentElement : null) {
  if (!root?.style) return
  root.style.setProperty('--overlay-font-scale', String(factor))
}

export function clearOverlayFontScaleFromRoot(root = typeof document !== 'undefined' ? document.documentElement : null) {
  if (!root?.style) return
  root.style.removeProperty('--overlay-font-scale')
}

/**
 * 为 T1 核心阅读型悬浮窗提供字号倍率热更新能力。
 * 严禁在 T3 像素对齐叠层中调用。
 */
export function useOverlayFontScale(target, { applyToRoot = true, enabled = true, onChange = null } = {}) {
  let settingsStore = null
  try {
    settingsStore = useSettingsStore()
  } catch {
    // 脱离 Pinia 的轻量 SSR 测试环境安全回退
  }

  const config = ref(normalizeOverlayFontScaleConfig(
    settingsStore
      ? { global: settingsStore.overlayFontScale, overrides: settingsStore.overlayFontScaleOverrides }
      : {}
  ))

  const scalePercent = computed(() => resolveOverlayFontScalePercent(config.value, target))
  const scaleFactor = computed(() => resolveOverlayFontScaleFactor(config.value, target))

  let lastNotifiedFactor = null
  let resolveReady
  const ready = new Promise((resolve) => {
    resolveReady = resolve
  })

  function syncRoot({ forceNotify = false } = {}) {
    const nextFactor = scaleFactor.value
    if (applyToRoot) {
      applyOverlayFontScaleToRoot(nextFactor)
    }
    if (typeof onChange === 'function' && (forceNotify || nextFactor !== lastNotifiedFactor)) {
      lastNotifiedFactor = nextFactor
      onChange(nextFactor, scalePercent.value, config.value)
    } else {
      lastNotifiedFactor = nextFactor
    }
  }

  function applyConfig(nextConfig) {
    if (!isValidOverlayFontScalePayload(nextConfig)) return false
    const normalized = normalizeOverlayFontScaleConfig(nextConfig)
    config.value = normalized
    syncRoot()
    return true
  }

  let unsubscribe = null
  let unmounted = false

  onMounted(async () => {
    unmounted = false
    if (!enabled) {
      resolveReady?.(scaleFactor.value)
      return
    }
    syncRoot({ forceNotify: true })
    if (electronApi.overlayFontScale?.onChanged) {
      unsubscribe = electronApi.overlayFontScale.onChanged((nextConfig) => {
        if (unmounted) return
        applyConfig(nextConfig)
      })
    }
    try {
      const remote = await electronApi.overlayFontScale?.get?.()
      if (!unmounted && isValidOverlayFontScalePayload(remote)) {
        applyConfig(remote)
      }
    } catch {
      // 主进程未就绪或非 Electron 预览环境保留本地值
    } finally {
      resolveReady?.(scaleFactor.value)
    }
  })

  onBeforeUnmount(() => {
    unmounted = true
    resolveReady?.(scaleFactor.value)
    unsubscribe?.()
    unsubscribe = null
    if (applyToRoot) {
      clearOverlayFontScaleFromRoot()
    }
  })

  return {
    config,
    scalePercent,
    scaleFactor,
    ready,
    applyConfig
  }
}
