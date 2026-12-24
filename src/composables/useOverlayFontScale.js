import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import {
  normalizeOverlayFontScaleConfig,
  resolveOverlayFontScaleFactor,
  resolveOverlayFontScalePercent
} from '../../shared/overlayFontScale.js'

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
export function useOverlayFontScale(target, { applyToRoot = true, onChange = null } = {}) {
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

  function syncRoot() {
    if (applyToRoot) {
      applyOverlayFontScaleToRoot(scaleFactor.value)
    }
    if (typeof onChange === 'function') {
      onChange(scaleFactor.value, scalePercent.value, config.value)
    }
  }

  function applyConfig(nextConfig) {
    const normalized = normalizeOverlayFontScaleConfig(nextConfig)
    config.value = normalized
    syncRoot()
  }

  let unsubscribe = null
  let unmounted = false

  onMounted(async () => {
    unmounted = false
    syncRoot()
    if (electronApi.overlayFontScale?.onChanged) {
      unsubscribe = electronApi.overlayFontScale.onChanged((nextConfig) => {
        if (unmounted) return
        applyConfig(nextConfig)
      })
    }
    try {
      const remote = await electronApi.overlayFontScale?.get?.()
      if (!unmounted && remote && typeof remote === 'object') {
        applyConfig(remote)
      }
    } catch {
      // 主进程未就绪或非 Electron 预览环境保留本地值
    }
  })

  onBeforeUnmount(() => {
    unmounted = true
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
    applyConfig
  }
}
