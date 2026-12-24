import {
  isOverlayFontScaleTarget,
  normalizeOverlayFontScale,
  normalizeOverlayFontScaleConfig,
  normalizeOverlayFontScaleOverride,
  resolveOverlayFontScaleFactor
} from '../../../shared/overlayFontScale.js'

export function createOverlayFontScaleState(initialConfig = {}) {
  let config = normalizeOverlayFontScaleConfig(initialConfig)
  const listeners = new Set()

  function getConfig() {
    return {
      global: config.global,
      overrides: { ...config.overrides }
    }
  }

  function getFactor(target) {
    return resolveOverlayFontScaleFactor(config, target)
  }

  function update(payload = {}) {
    const prev = getConfig()
    let next = getConfig()

    if (payload && typeof payload === 'object') {
      if (isOverlayFontScaleTarget(payload.target) && Object.prototype.hasOwnProperty.call(payload, 'value')) {
        next.overrides[payload.target] = normalizeOverlayFontScaleOverride(payload.value)
      } else {
        if (Object.prototype.hasOwnProperty.call(payload, 'global') || Object.prototype.hasOwnProperty.call(payload, 'overlayFontScale')) {
          next.global = normalizeOverlayFontScale(payload.global ?? payload.overlayFontScale, next.global)
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'overrides') || Object.prototype.hasOwnProperty.call(payload, 'overlayFontScaleOverrides')) {
          const patchOverrides = payload.overrides ?? payload.overlayFontScaleOverrides
          if (patchOverrides && typeof patchOverrides === 'object') {
            for (const [key, val] of Object.entries(patchOverrides)) {
              if (isOverlayFontScaleTarget(key)) {
                next.overrides[key] = normalizeOverlayFontScaleOverride(val)
              }
            }
          }
        }
      }
    }

    next = normalizeOverlayFontScaleConfig(next)
    const changed = next.global !== prev.global || Object.keys(next.overrides).some(
      key => next.overrides[key] !== prev.overrides[key]
    )
    config = next
    if (changed) {
      const snapshot = getConfig()
      for (const listener of listeners) {
        try { listener(snapshot) } catch { /* 单监听者异常不影响其他浮窗同步 */ }
      }
    }
    return { config: getConfig(), changed }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  return {
    getConfig,
    getFactor,
    update,
    subscribe
  }
}

export const overlayFontScaleState = createOverlayFontScaleState()
