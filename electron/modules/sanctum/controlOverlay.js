import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getBagOverlayBounds, getBagOverlayDragBounds } from '../window/bagOverlay.js'
import {
  OverlayDragPassthroughController,
  OverlayDragSession,
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects
} from '../window/overlayDrag.js'
import { installExternalLinkPolicy } from '../window/externalLinks.js'
import { sanctumProgressText } from '../../../shared/sanctumProgress.js'
import { captureButton } from '../../../shared/sanctumPresentation.js'
import { setWindowVisibilityImmediately } from '../window/transitions.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../window/createAppWindow.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
export const SANCTUM_CONTROL_DEFAULT_SIZE = Object.freeze({ width: 260, height: 56 })
export const SANCTUM_CONTROL_MAX_SIZE = Object.freeze({ width: 520, height: 120 })
const SANCTUM_CONTROL_MIN_SIZE = Object.freeze({ width: 220, height: 48 })

export function normalizeSanctumControlSize(value, fallback = SANCTUM_CONTROL_DEFAULT_SIZE) {
  const fallbackWidth = Math.max(SANCTUM_CONTROL_MIN_SIZE.width, Math.round(Number(fallback?.width) || SANCTUM_CONTROL_DEFAULT_SIZE.width))
  const fallbackHeight = Math.max(SANCTUM_CONTROL_MIN_SIZE.height, Math.round(Number(fallback?.height) || SANCTUM_CONTROL_DEFAULT_SIZE.height))
  const rawWidth = Number(value?.width)
  const rawHeight = Number(value?.height)
  return {
    width: Math.max(
      SANCTUM_CONTROL_MIN_SIZE.width,
      Math.min(SANCTUM_CONTROL_MAX_SIZE.width, Math.ceil(Number.isFinite(rawWidth) ? rawWidth : fallbackWidth))
    ),
    height: Math.max(
      SANCTUM_CONTROL_MIN_SIZE.height,
      Math.min(SANCTUM_CONTROL_MAX_SIZE.height, Math.ceil(Number.isFinite(rawHeight) ? rawHeight : fallbackHeight))
    )
  }
}
export function sanctumControlState(service, detection, lock, now = Date.now()) {
  const observed = service.observation
  const active = service.running && observed?.foreground && observed?.interfaceMatched
    && Number.isFinite(observed.receivedAt) && now - observed.receivedAt >= 0 && now - observed.receivedAt <= 1500
  const visible = service.enabled && (active || detection.running && detection.foreground && !detection.reloading
    && Number.isFinite(detection.receivedAt) && now >= detection.receivedAt && now - detection.receivedAt <= 1500
    && detection.interfaces?.['sanctum-map']?.matched === true)
  const busy = service.running || service.captureDraining
  const reason = !service.liveCalibration ? '请先在圣所页面完成实时校准'
    : lock?.locked && !busy ? '另一项自动化正在运行' : ''
  return {
    visible: Boolean(visible),
    running: service.running,
    ...captureButton(service, { locked: lock?.locked }),
    reason: reason || service.reason || sanctumProgressText(service.progress) || ''
  }
}

export class SanctumControlOverlay {
  constructor({ service, detection, automationLock, BrowserWindowClass, screenApi, commandLine }) {
    Object.assign(this, { service, detection, automationLock, BrowserWindowClass, screenApi, commandLine })
    this.drag = new OverlayDragSession()
    this.contentSize = { ...SANCTUM_CONTROL_DEFAULT_SIZE }
    this.interactiveRects = []
    this.passthrough = new OverlayDragPassthroughController({
      getWindow: () => this.window,
      getCursorPoint: () => this.screenApi.getCursorScreenPoint(),
      isPointInHandle: (point, bounds) => isPointInInteractiveRects(point, bounds, this.interactiveRects),
      onInteractiveChange: (interactive, window) => {
        window.webContents?.send?.('sanctum:controlHover', Boolean(interactive))
      }
    })
    this.hidden = 0
    this.registered = false
    this.timer = null
    this.unsubscribe = service.subscribe(() => this.sync())
    this.unsubscribeDetection = detection.subscribe(state => {
      const issues = JSON.stringify(state.titleIssues || {})
      if (issues !== this.titleIssues) {
        this.titleIssues = issues
        this.service.publish()
      }
      this.sync()
    })
    this.unsubscribeLock = automationLock.subscribe(() => this.sync())
    this.sync()
  }

  updatePollingTimer(shouldPoll) {
    if (shouldPoll && !this.closed) {
      if (!this.timer) {
        this.timer = setInterval(() => this.sync(), 250)
        this.timer.unref?.()
      }
      return
    }
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  canUsePassthrough(window = this.window) {
    return Boolean(
      window &&
      !window.isDestroyed() &&
      typeof window.setIgnoreMouseEvents === 'function' &&
      typeof this.screenApi?.getCursorScreenPoint === 'function'
    )
  }

  getState() { return sanctumControlState(this.service.getState(), this.detection.getState(), this.automationLock.getState()) }
  owns(sender) { return Boolean(this.window && !this.window.isDestroyed() && sender === this.window.webContents) }
  ensureWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window
    const displays = this.screenApi.getAllDisplays().map(d => ({ ...d, primary: d.id === this.screenApi.getPrimaryDisplay().id }))
    const coordinateApi = process.platform === 'win32'
      ? {
          screenToDipPoint: typeof this.screenApi.screenToDipPoint === 'function' ? (p) => this.screenApi.screenToDipPoint(p) : null,
          dipToScreenPoint: typeof this.screenApi.dipToScreenPoint === 'function' ? (p) => this.screenApi.dipToScreenPoint(p) : null,
          screenToDipRect: typeof this.screenApi.screenToDipRect === 'function' ? (r) => this.screenApi.screenToDipRect(null, r) : null
        }
      : null
    const bounds = getBagOverlayBounds(this.service.state.controlOverlayBounds, displays, this.contentSize, {
      anchor: 'right-center',
      gameBounds: this.detection?.getState?.()?.gameBounds || null,
      coordinateApi
    })
    const window = new this.BrowserWindowClass(createOverlayWindowOptions({
      ...bounds,
      show: false,
      frame: false,
      thickFrame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: path.resolve(moduleDir, '../../preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true
      }
    }, { title: WINDOW_TITLES.SANCTUM_CONTROL_OVERLAY }))
    lockWindowTitle(window, WINDOW_TITLES.SANCTUM_CONTROL_OVERLAY)
    this.window = window
    if (typeof window.webContents?.setWindowOpenHandler === 'function') {
      installExternalLinkPolicy(window.webContents, () => {})
    }
    window.setAlwaysOnTop(true, 'screen-saver')
    window.setContentProtection(true)
    window.webContents.on('did-finish-load', () => this.sync())
    window.on('closed', () => {
      this.passthrough.stop()
      this.interactiveRects = []
      this.contentSize = { ...SANCTUM_CONTROL_DEFAULT_SIZE }
      if (this.window === window) this.window = null
    })
    const url = process.env.VITE_DEV_SERVER_URL
    Promise.resolve(url ? window.loadURL(`${url}#/sanctum-control-overlay`)
      : window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/sanctum-control-overlay' }))
      .catch(() => { window.destroy(); if (this.window === window) this.window = null })
    return window
  }
  sync() {
    if (this.closed) return
    const enabled = Boolean(this.service.enabled)
    this.updatePollingTimer(enabled)
    if (this.registered !== enabled) {
      this.registered = enabled
      if (this.registered) Promise.resolve(this.detection.registerConsumer('sanctum-control')).catch(error => {
        this.service.state.reason = `圣所入口检测启动失败：${error.message}`; this.service.publish()
      })
      else this.detection.unregisterConsumer('sanctum-control')
    }
    const state = this.getState()
    if (!state.visible || this.hidden) { this.hide(); return }
    const window = this.ensureWindow()
    if (window.webContents.isLoadingMainFrame()) return
    window.webContents.send('sanctum:controlState', state)
    if (!window.isVisible()) setWindowVisibilityImmediately(window, true, this.commandLine)
    if (this.canUsePassthrough(window)) this.passthrough.start()
  }
  resize(sender, requested) {
    if (!this.owns(sender)) return null
    const next = normalizeSanctumControlSize(requested, this.contentSize)
    const sizeChanged = next.width !== this.contentSize.width || next.height !== this.contentSize.height
    this.contentSize = next
    const window = this.window
    const current = window.getBounds()
    if (sizeChanged || current.width !== next.width || current.height !== next.height) {
      const workArea = typeof this.screenApi?.getDisplayNearestPoint === 'function'
        ? this.screenApi.getDisplayNearestPoint({ x: current.x, y: current.y })?.workArea
        : null
      const nextBounds = workArea
        ? getBagOverlayDragBounds({ x: current.x, y: current.y }, workArea, next)
        : { x: current.x, y: current.y, width: next.width, height: next.height }
      window.setBounds(nextBounds, false)
    }
    if (this.canUsePassthrough(window) && window.isVisible()) this.passthrough.sync()
    return next
  }
  setInteractiveRects(sender, rects) {
    if (!this.owns(sender)) return false
    const next = normalizeInteractiveRects(rects)
    if (interactiveRectsEqual(this.interactiveRects, next)) return false
    this.interactiveRects = next
    if (this.canUsePassthrough() && this.window.isVisible()) {
      const prevIgnoring = this.passthrough.ignoring
      this.passthrough.sync()
      if (prevIgnoring === false && this.passthrough.ignoring === false) {
        this.window.webContents?.send?.('sanctum:controlHover', true)
      }
    }
    return true
  }
  move(sender, message) {
    if (!this.owns(sender) || !message) return false
    const window = this.window
    if (message.phase === 'start') {
      const started = this.drag.begin(sender.id, message, window.getBounds())
      if (started && this.canUsePassthrough(window)) this.passthrough.setDragging(true)
      return started
    }
    if (message.phase === 'move' || message.phase === 'end') {
      const point = this.drag.move(sender.id, message)
      if (point) {
        const display = this.screenApi.getDisplayNearestPoint(point)
        window.setBounds(getBagOverlayDragBounds(point, display.workArea, this.contentSize), false)
      }
      if (message.phase === 'end' && this.drag.end(sender.id)) {
        if (this.canUsePassthrough(window)) this.passthrough.setDragging(false)
        const { x, y } = window.getBounds()
        this.service.state.controlOverlayBounds = { x, y }
        this.service.persist()
      }
      return true
    }
    return false
  }
  hide() {
    this.passthrough.stop()
    if (this.window && !this.window.isDestroyed() && this.window.isVisible()) setWindowVisibilityImmediately(this.window, false, this.commandLine)
  }
  async withHidden(operation) {
    if (this.closed) throw new Error('圣所浮窗已关闭')
    this.hidden++; this.hide()
    try { return await operation() }
    finally { this.hidden--; this.sync() }
  }
  destroy() {
    this.closed = true
    this.passthrough.stop()
    this.updatePollingTimer(false)
    this.unsubscribe(); this.unsubscribeDetection(); this.unsubscribeLock()
    this.detection.unregisterConsumer('sanctum-control')
    this.window?.destroy(); this.window = null
  }
}
