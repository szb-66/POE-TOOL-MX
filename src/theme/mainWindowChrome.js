import { computed, shallowRef } from 'vue'
import { electronApi } from '../api/electron.js'

export const WINDOW_MAXIMIZED_CLASS = 'window-is-maximized'
export const WINDOW_FULLSCREEN_CLASS = 'window-is-fullscreen'

const chromeState = shallowRef({
  isMaximized: false,
  isFullScreen: false
})

export function normalizeWindowChromeState(input = {}) {
  return {
    isMaximized: Boolean(input?.isMaximized),
    isFullScreen: Boolean(input?.isFullScreen)
  }
}

export function applyMainWindowChromeClasses(root, state = {}) {
  if (!root?.classList) return normalizeWindowChromeState(state)
  const normalized = normalizeWindowChromeState(state)
  root.classList.toggle(WINDOW_MAXIMIZED_CLASS, normalized.isMaximized)
  root.classList.toggle(WINDOW_FULLSCREEN_CLASS, normalized.isFullScreen)
  return normalized
}

export function clearMainWindowChromeClasses(root) {
  if (!root?.classList) return
  if (typeof root.classList.remove === 'function') {
    root.classList.remove(WINDOW_MAXIMIZED_CLASS, WINDOW_FULLSCREEN_CLASS)
    return
  }
  root.classList.toggle?.(WINDOW_MAXIMIZED_CLASS, false)
  root.classList.toggle?.(WINDOW_FULLSCREEN_CLASS, false)
}

export function updateMainWindowChromeState(nextState = {}, root = typeof document !== 'undefined' ? document.documentElement : null) {
  const normalized = normalizeWindowChromeState(nextState)
  chromeState.value = normalized
  applyMainWindowChromeClasses(root, normalized)
  return normalized
}

export function useMainWindowChrome() {
  return {
    isMaximized: computed(() => chromeState.value.isMaximized),
    isFullScreen: computed(() => chromeState.value.isFullScreen),
    isSquaredCorners: computed(() => chromeState.value.isMaximized || chromeState.value.isFullScreen)
  }
}

export function installMainWindowChromeSync({
  windowApi = electronApi.window,
  root = typeof document !== 'undefined' ? document.documentElement : null
} = {}) {
  let disposed = false
  let hasStateChangedEvent = false

  const apply = (next) => {
    if (disposed) return
    updateMainWindowChromeState(next, root)
  }

  const removeStateListener = windowApi?.onStateChanged?.((next) => {
    hasStateChangedEvent = true
    apply(next)
  })
  const removeMaximizedListener = windowApi?.onMaximized?.((isMaximized) => {
    if (hasStateChangedEvent) return
    apply({
      isMaximized: Boolean(isMaximized),
      isFullScreen: chromeState.value.isFullScreen
    })
  })

  if (typeof windowApi?.getState === 'function') {
    Promise.resolve(windowApi.getState())
      .then((initial) => {
        if (initial && typeof initial === 'object') apply(initial)
      })
      .catch(() => {})
  }

  return () => {
    disposed = true
    removeStateListener?.()
    removeMaximizedListener?.()
    clearMainWindowChromeClasses(root)
  }
}
