import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { physicalRectangleToDipBounds } from './coordinates.js'
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  lockWindowTitle
} from './createAppWindow.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY_WIDTH = 520
const OVERLAY_HEIGHT = 76
const OVERLAY_TOP_MARGIN = 24
export const RECOGNITION_FEEDBACK_CHANNEL = 'recognition-feedback-updated'
export const RECOGNITION_RESULT_DURATION = Object.freeze({
  success: 4000,
  partial: 6000,
  failure: 6000,
  stopped: 4000
})

function physicalDisplayToDipBounds(displayBounds, screenApi) {
  if (!displayBounds || Number(displayBounds.width) <= 0 || Number(displayBounds.height) <= 0) return null
  return physicalRectangleToDipBounds({
    left: Number(displayBounds.x),
    top: Number(displayBounds.y),
    right: Number(displayBounds.x) + Number(displayBounds.width),
    bottom: Number(displayBounds.y) + Number(displayBounds.height)
  }, process.platform, rectangle => screenApi.screenToDipRect(null, rectangle))
}

export function recognitionFeedbackBounds(displayBounds, screenApi) {
  const display = physicalDisplayToDipBounds(displayBounds, screenApi)
  if (!display) return null
  const width = Math.min(OVERLAY_WIDTH, Math.max(1, display.width))
  const height = Math.min(OVERLAY_HEIGHT, Math.max(1, display.height))
  return {
    x: Math.round(display.x + (display.width - width) / 2),
    y: Math.round(display.y + Math.min(OVERLAY_TOP_MARGIN, Math.max(0, display.height - height))),
    width,
    height
  }
}

export class RecognitionFeedbackOverlayManager {
  constructor({
    BrowserWindowClass,
    screenApi,
    title = WINDOW_TITLES.RECOGNITION_FEEDBACK_OVERLAY,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout
  } = {}) {
    this.BrowserWindowClass = BrowserWindowClass
    this.screenApi = screenApi
    this.title = title || WINDOW_TITLES.RECOGNITION_FEEDBACK_OVERLAY
    this.setTimeoutFn = setTimeoutFn
    this.clearTimeoutFn = clearTimeoutFn
    this.window = null
    this.snapshot = null
    this.generation = 0
    this.closeTimer = null
    this.visibleCallback = null
  }

  prime() {
    if (this.window && !this.window.isDestroyed()) return this.window
    if (!this.BrowserWindowClass || !this.screenApi) throw new Error('识别反馈窗口缺少 Electron 窗口依赖')
    const window = new this.BrowserWindowClass(createOverlayWindowOptions({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      useContentSize: true,
      show: false,
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH, {
        backgroundThrottling: false
      })
    }, { title: this.title }))
    lockWindowTitle(window, this.title)
    window.setAlwaysOnTop(true, 'screen-saver')
    window.setFocusable(false)
    // 纯展示浮窗不需要鼠标移动转发，关闭 forward 避免 Windows 常驻 WH_MOUSE_LL 全局钩子造成鼠标卡顿。
    window.setIgnoreMouseEvents(true, { forward: false })
    window.setContentProtection(true)
    this.window = window
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    if (process.env.NODE_ENV === 'development' && devServerUrl) {
      void window.loadURL(`${devServerUrl}#/recognition-feedback-overlay`)
    } else {
      void window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/recognition-feedback-overlay' })
    }
    window.webContents.on('did-finish-load', () => this.publishCurrent())
    window.webContents.on?.('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
      if (isMainFrame !== false && errorCode !== -3 && this.window === window) {
        this.window = null
        if (!window.isDestroyed?.()) {
          if (typeof window.destroy === 'function') window.destroy()
          else window.close?.()
        }
      }
    })
    window.on('closed', () => {
      if (this.window === window) this.window = null
    })
    return window
  }

  cancelCloseTimer() {
    if (this.closeTimer !== null) this.clearTimeoutFn(this.closeTimer)
    this.closeTimer = null
  }

  publishCurrent() {
    const window = this.window
    const snapshot = this.snapshot
    if (!window || window.isDestroyed() || !snapshot || window.webContents.isLoadingMainFrame()) return false
    window.setBounds(snapshot.bounds, false)
    window.webContents.send(RECOGNITION_FEEDBACK_CHANNEL, structuredClone(snapshot))
    window.setAlwaysOnTop?.(true, 'screen-saver')
    window.showInactive()
    if (this.visibleCallback?.sessionId === snapshot.sessionId) {
      const callback = this.visibleCallback.callback
      this.visibleCallback = null
      try { callback() } catch { /* 可见回调异常不阻断浮窗展示 */ }
    }
    return true
  }

  begin(snapshot, { onVisible } = {}) {
    const bounds = recognitionFeedbackBounds(snapshot?.displayBounds, this.screenApi)
    if (!bounds) return null
    this.cancelCloseTimer()
    const sessionId = ++this.generation
    this.snapshot = {
      sessionId,
      kind: 'running',
      stage: 'starting',
      current: 0,
      total: 0,
      ...structuredClone(snapshot),
      bounds
    }
    this.visibleCallback = typeof onVisible === 'function' ? { sessionId, callback: onVisible } : null
    this.prime()
    this.publishCurrent()
    return sessionId
  }

  showRunning(snapshot, options) {
    return this.begin({ ...snapshot, kind: 'running' }, options)
  }

  updateProgress(sessionId, patch) {
    if (!sessionId || sessionId !== this.generation || this.snapshot?.kind !== 'running') return false
    this.snapshot = { ...this.snapshot, ...structuredClone(patch), sessionId, kind: 'running' }
    this.publishCurrent()
    return true
  }

  showResult(sessionId, result) {
    if (!sessionId || sessionId !== this.generation || this.snapshot?.kind !== 'running') return false
    const status = RECOGNITION_RESULT_DURATION[result?.status] ? result.status : 'failure'
    this.cancelCloseTimer()
    this.snapshot = { ...this.snapshot, ...structuredClone(result), sessionId, kind: 'result', status }
    this.publishCurrent()
    const duration = RECOGNITION_RESULT_DURATION[status]
    this.closeTimer = this.setTimeoutFn(() => this.hide(sessionId), duration)
    return true
  }

  showImmediateResult(snapshot) {
    const bounds = recognitionFeedbackBounds(snapshot?.displayBounds, this.screenApi)
    if (!bounds) return null
    this.cancelCloseTimer()
    this.visibleCallback = null
    const sessionId = ++this.generation
    this.snapshot = {
      sessionId,
      kind: 'running',
      displayBounds: structuredClone(snapshot.displayBounds),
      bounds
    }
    this.prime()
    this.showResult(sessionId, snapshot)
    return sessionId
  }

  hide(sessionId) {
    if (sessionId && sessionId !== this.generation) return false
    this.cancelCloseTimer()
    this.snapshot = null
    this.visibleCallback = null
    const window = this.window
    if (window && !window.isDestroyed()) window.hide()
    return true
  }

  close() {
    this.cancelCloseTimer()
    this.generation += 1
    this.snapshot = null
    this.visibleCallback = null
    const window = this.window
    this.window = null
    if (window && !window.isDestroyed()) window.close()
  }
}
