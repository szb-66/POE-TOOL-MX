import { BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
  PRICE_CHECK_SIDE_WING_GAP,
  PRICE_CHECK_SIDE_WING_WIDTH,
  cursorInsideBounds,
  cursorInsidePriceCheckZone,
  getPriceCheckOverlayBounds,
  getPriceCheckSideWingWindowBounds,
  hasLeftPriceCheckIntent
} from './overlayPosition.js'
import { PriceCheckOverlaySizeController } from './overlaySize.js'
import { loadPriceCheckOverlaySize, savePriceCheckOverlaySize } from '../window/state.js'
import { createLoadAwarePublisher } from '../window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../window/createAppWindow.js'
import { setWindowVisibilityImmediately } from '../window/transitions.js'
import { PriceCheckOverlayPresentation } from './presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from './overlayFocus.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const CURSOR_POLL_MS = 80
const CURSOR_LEAVE_DELAY_MS = 160
const SIDE_WING_COLLAPSE_GRACE_MS = 900
const SIDE_WING_REVEAL_FALLBACK_MS = 350
const DEFAULT_SIDE_WING_HEIGHT = 360
const NATIVE_PRIME_DELAY_MS = 16
const RENDER_HANDSHAKE_TIMEOUT_MS = 1500
const DEFAULT_FOCUS_RESTORE_TIMEOUT_MS = 700
const FOCUS_RESTORE_SETTLE_DELAY_MS = 30

function safeSetTimeout(callback, delayMs) {
  return typeof setTimeout === 'function' ? setTimeout(callback, delayMs) : null
}

function safeClearTimeout(timer) {
  if (timer && typeof clearTimeout === 'function') clearTimeout(timer)
}

function lockPriceCheckOverlayHeight(window, area) {
  const width = Math.max(1, Math.round(area.width))
  const height = Math.max(1, Math.round(area.height))
  window.setMinimumSize?.(1, 1)
  window.setMaximumSize?.(width, height)
  window.setMinimumSize?.(1, height)
}

function resolveSideWingWindowBoundsFallback(options) {
  if (typeof getPriceCheckSideWingWindowBounds === 'function') {
    return getPriceCheckSideWingWindowBounds(options)
  }
  const { mainBounds = {}, workArea = {} } = options || {}
  const areaX = Math.round(Number(workArea.x) || 0)
  const areaY = Math.round(Number(workArea.y) || 0)
  const areaWidth = Math.max(1, Math.round(Number(workArea.width) || 1920))
  const areaHeight = Math.max(1, Math.round(Number(workArea.height) || 1040))
  const mainX = Number.isFinite(Number(mainBounds.x)) ? Math.round(Number(mainBounds.x)) : areaX
  const mainY = Number.isFinite(Number(mainBounds.y)) ? Math.round(Number(mainBounds.y)) : areaY
  const mainWidth = Math.max(1, Math.round(Number(mainBounds.width) || 560))
  const defaultWidth = typeof PRICE_CHECK_SIDE_WING_WIDTH === 'number' ? PRICE_CHECK_SIDE_WING_WIDTH : 286
  const defaultGap = typeof PRICE_CHECK_SIDE_WING_GAP === 'number' ? PRICE_CHECK_SIDE_WING_GAP : 8
  const width = Math.min(areaWidth, Math.max(120, Math.round(Number(options?.wingWidth) > 0 ? Number(options.wingWidth) : defaultWidth)))
  const gap = Math.max(0, Math.round(Number.isFinite(Number(options?.wingGap)) ? Number(options.wingGap) : defaultGap))
  const needed = width + gap
  const availableRight = (areaX + areaWidth) - (mainX + mainWidth)
  const availableLeft = mainX - areaX
  const preferredSide = options?.preferredSide || ''
  let wingSide = 'right'
  if (preferredSide === 'right' && availableRight >= needed) wingSide = 'right'
  else if (preferredSide === 'left' && availableLeft >= needed) wingSide = 'left'
  else if (availableRight >= needed) wingSide = 'right'
  else if (availableLeft >= needed) wingSide = 'left'
  else wingSide = availableRight >= availableLeft ? 'right' : 'left'
  const desiredX = wingSide === 'left' ? mainX - gap - width : mainX + mainWidth + gap
  const x = Math.round(Math.max(areaX, Math.min(desiredX, areaX + areaWidth - width)))
  const height = Math.max(Math.min(80, areaHeight), Math.min(areaHeight, Math.round(Number(options?.wingHeight) > 0 ? Number(options.wingHeight) : DEFAULT_SIDE_WING_HEIGHT)))
  const y = Math.round(Math.max(areaY, Math.min(mainY, areaY + areaHeight - height)))
  return { x, y, width, height, wingSide, wingExtraWidth: width + gap, mainWidth }
}

function isCursorInsidePriceCheckZoneFallback(cursor, mainBounds, wingBounds) {
  if (typeof cursorInsidePriceCheckZone === 'function') {
    return cursorInsidePriceCheckZone(cursor, mainBounds, wingBounds)
  }
  if (cursorInsideBounds(cursor, mainBounds)) return true
  if (!wingBounds) return false
  if (cursorInsideBounds(cursor, wingBounds)) return true
  const bridgeMinX = Math.min(mainBounds.x, wingBounds.x)
  const bridgeMaxX = Math.max(mainBounds.x + mainBounds.width, wingBounds.x + wingBounds.width)
  return cursor.x >= bridgeMinX && cursor.x <= bridgeMaxX && cursor.y >= wingBounds.y && cursor.y <= wingBounds.y + wingBounds.height
}

function setSideWingVisibility(win, visible, commandLine) {
  if (!win || win.isDestroyed?.()) return
  if (typeof setWindowVisibilityImmediately === 'function') {
    setWindowVisibilityImmediately(win, visible, commandLine)
    return
  }
  if (visible) {
    win.setAlwaysOnTop?.(true, 'screen-saver')
    win.showInactive?.()
  } else {
    win.hide?.()
  }
}

export class PriceCheckOverlayManager {
  constructor({
    sizeController = null,
    restoreGameFocus = async () => false,
    focusSession = null,
    onClose = null,
    onRenderTimeout = null,
    logger = console,
    commandLine = null,
    renderTimeoutMs = RENDER_HANDSHAKE_TIMEOUT_MS
  } = {}) {
    this.window = null
    this.snapshot = null
    this.onClose = typeof onClose === 'function' ? onClose : null
    this.onRenderTimeout = typeof onRenderTimeout === 'function' ? onRenderTimeout : null
    this.logger = logger || console
    this.commandLine = commandLine
    this.renderTimeoutMs = Number.isFinite(Number(renderTimeoutMs)) && Number(renderTimeoutMs) > 0
      ? Number(renderTimeoutMs)
      : RENDER_HANDSHAKE_TIMEOUT_MS
    this.ignoreNextBlur = false
    this.cursorMonitor = null
    this.cursorAnchor = null
    this.cursorEnteredWindow = false
    this.cursorOutsideSince = 0
    this.sideWingCollapseGraceUntil = 0
    this.renderWatchdog = null
    this.renderRecoveryAttempts = 0
    this.recoveringRender = false
    this.ready = false
    this.contentRendered = false
    this.loadingRendered = false
    this.rendererMounted = false
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.lastShortcut = ''
    this.pendingShowCursor = null
    this.hotkeyCursor = null
    this.displayGeneration = 0
    this.sideWingSessionId = 0
    this.snapshotVersion = 0
    this.presentation = null
    this.restoreGameFocus = restoreGameFocus
    this.pendingFocusRestore = null
    this.focusSession = focusSession || new PriceCheckOverlayFocusSession()
    this.statePublisher = createLoadAwarePublisher()
    this.sideWingPublisher = createLoadAwarePublisher()
    this.sizeController = sizeController || new PriceCheckOverlaySizeController({
      load: loadPriceCheckOverlaySize,
      save: savePriceCheckOverlaySize
    })
    this.sideWingWindow = null
    this.sideWingVisible = false
    this.sideWingPendingReveal = false
    this.sideWingReadyToReveal = false
    this.sideWingRevealTimer = null
    this.sideWingRequestId = 0
    this.sideWing = {
      expanded: false,
      side: null,
      extraWidth: 0,
      mainWidth: null,
      height: DEFAULT_SIDE_WING_HEIGHT,
      autoExpand: false,
      preferredSide: ''
    }
    this.programmaticResize = false
  }

  clearSideWingRevealTimer() {
    safeClearTimeout(this.sideWingRevealTimer)
    this.sideWingRevealTimer = null
  }

  isSideWingFocused() {
    if (!this.isWindowHealthy(this.sideWingWindow)) return false
    if (this.sideWingWindow.isFocused?.()) return true
    if (typeof BrowserWindow !== 'undefined' && typeof BrowserWindow.getFocusedWindow === 'function') {
      return BrowserWindow.getFocusedWindow() === this.sideWingWindow
    }
    return false
  }

  getActiveSideWingBounds() {
    if (!this.sideWing.expanded || !this.isWindowHealthy(this.sideWingWindow)) return null
    if (!this.sideWingVisible && !this.sideWingPendingReveal && !this.sideWingWindow.isVisible?.()) return null
    return this.sideWingWindow.getBounds?.() || null
  }

  hasActiveSideWingSource() {
    return Boolean(
      this.snapshot?.itemSource?.matched === true
      && this.snapshot?.status
      && this.snapshot.status !== 'idle'
      && this.snapshot.status !== 'identity-required'
    )
  }

  parkSideWingWindow({ resetState = true } = {}) {
    this.clearSideWingRevealTimer()
    this.sideWingPendingReveal = false
    this.sideWingReadyToReveal = false
    this.sideWingRequestId += 1
    this.sideWingPublisher.dispose()
    if (resetState) {
      this.sideWing = {
        ...this.sideWing,
        expanded: false,
        side: null,
        extraWidth: 0
      }
    }
    if (this.isWindowHealthy(this.sideWingWindow)) {
      this.sideWingWindow.setOpacity?.(0)
      this.sideWingWindow.setIgnoreMouseEvents?.(true)
      this.sideWingWindow.setFocusable?.(false)
      if (this.sideWingVisible || this.sideWingWindow.isVisible?.()) {
        setSideWingVisibility(this.sideWingWindow, false, this.commandLine)
      }
      this.sideWingVisible = false
      try {
        this.sideWingWindow.webContents.send('price-check-side-wing-update', this.buildSideWingPayload())
      } catch { /* 伴随侧翼渲染进程不可用时忽略 */ }
    } else {
      this.sideWingVisible = false
    }
  }

  destroySideWingWindow({ notify = true } = {}) {
    this.clearSideWingRevealTimer()
    this.sideWingPendingReveal = false
    this.sideWingReadyToReveal = false
    this.sideWingVisible = false
    this.sideWingRequestId += 1
    this.sideWingPublisher.dispose()
    const wasExpanded = Boolean(this.sideWing.expanded)
    this.sideWing = {
      ...this.sideWing,
      expanded: false,
      side: null,
      extraWidth: 0
    }
    const win = this.sideWingWindow
    this.sideWingWindow = null
    if (win && !win.isDestroyed?.()) {
      try { win.destroy?.() } catch { /* 忽略已销毁侧翼清理异常 */ }
    }
    if (notify && wasExpanded) {
      this.publishOverlaySideWingState()
    }
  }

  ensureSideWingWindow(bounds) {
    if (this.sideWingWindow && !this.isWindowHealthy(this.sideWingWindow)) {
      this.destroySideWingWindow({ notify: false })
    }
    if (this.sideWingWindow && !this.sideWingWindow.isDestroyed?.()) return false
    if (typeof BrowserWindow !== 'function') return false
    const wingTitle = WINDOW_TITLES?.PRICE_CHECK_SOURCE_WING_OVERLAY || '流放助手 - 物品来源侧翼悬浮窗'
    const preloadPath = typeof path !== 'undefined' && typeof moduleDir === 'string'
      ? path.resolve(moduleDir, '../../preload.cjs')
      : ''
    const wingWindow = new BrowserWindow(createOverlayWindowOptions({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      show: false,
      opacity: 0,
      focusable: false,
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true
      }
    }, { title: wingTitle }))
    lockWindowTitle(wingWindow, wingTitle)
    this.sideWingWindow = wingWindow
    this.sideWingVisible = false
    wingWindow.setAlwaysOnTop?.(true, 'screen-saver')
    wingWindow.setIgnoreMouseEvents?.(true)
    wingWindow.webContents?.setBackgroundThrottling?.(false)
    wingWindow.on?.('closed', () => {
      if (this.sideWingWindow !== wingWindow) return
      this.clearSideWingRevealTimer()
      this.sideWingWindow = null
      this.sideWingVisible = false
      this.sideWingPendingReveal = false
      this.sideWingPublisher.dispose()
      if (this.sideWing.expanded) {
        this.sideWing = { ...this.sideWing, expanded: false, side: null, extraWidth: 0 }
        this.publishOverlaySideWingState()
      }
    })
    wingWindow.on?.('hide', () => {
      if (this.sideWingWindow === wingWindow) this.sideWingVisible = false
    })
    wingWindow.webContents?.on?.('render-process-gone', () => {
      if (this.sideWingWindow === wingWindow) this.destroySideWingWindow()
    })
    wingWindow.webContents?.on?.('unresponsive', () => {
      if (this.sideWingWindow === wingWindow) this.destroySideWingWindow()
    })
    wingWindow.webContents?.on?.('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame = true) => {
      if (isMainFrame !== false && Number(errorCode) !== -3 && this.sideWingWindow === wingWindow) {
        this.destroySideWingWindow()
      }
    })
    const devServerUrl = typeof process !== 'undefined' ? process.env?.VITE_DEV_SERVER_URL : ''
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'development' && devServerUrl) {
      void wingWindow.loadURL?.(`${devServerUrl}#/price-check-source-wing`)
    } else if (typeof path !== 'undefined' && typeof moduleDir === 'string') {
      void wingWindow.loadFile?.(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/price-check-source-wing' })
    }
    return true
  }

  resolveMainArea(mainBounds) {
    const centerPoint = {
      x: Math.round(mainBounds.x + mainBounds.width / 2),
      y: Math.round(mainBounds.y + mainBounds.height / 2)
    }
    return screen.getDisplayNearestPoint(centerPoint)?.workArea || {
      x: mainBounds.x,
      y: mainBounds.y,
      width: mainBounds.width,
      height: mainBounds.height
    }
  }

  buildSideWingPayload() {
    const mainBounds = this.isWindowHealthy(this.window) ? this.window.getBounds?.() : null
    const area = mainBounds ? this.resolveMainArea(mainBounds) : null
    const maxHeight = Math.max(120, Math.round(Number(area?.height) || 1040))
    const hasSource = this.hasActiveSideWingSource()
    return {
      expanded: Boolean(this.sideWing.expanded && hasSource),
      side: this.sideWing.side === 'left' ? 'left' : 'right',
      itemSource: hasSource ? structuredClone(this.snapshot.itemSource) : null,
      autoExpand: Boolean(this.sideWing.autoExpand),
      maxHeight,
      sessionId: this.sideWingSessionId,
      requestId: this.sideWingRequestId
    }
  }

  publishSideWingState() {
    if (!this.isWindowHealthy(this.sideWingWindow)) return
    const wingWindow = this.sideWingWindow
    const payload = this.buildSideWingPayload()
    this.sideWingPublisher.publish(wingWindow.webContents, () => {
      if (this.sideWingWindow === wingWindow && this.isWindowHealthy(wingWindow)) {
        wingWindow.webContents.send('price-check-side-wing-update', payload)
      }
    })
  }

  publishOverlaySideWingState() {
    if (!this.isWindowHealthy(this.window)) return
    try {
      this.window.webContents.send('price-check-overlay-side-wing-state', {
        expanded: Boolean(this.sideWing.expanded),
        side: this.sideWing.side,
        extraWidth: this.sideWing.extraWidth,
        mainWidth: this.sideWing.mainWidth,
        autoExpand: Boolean(this.sideWing.autoExpand)
      })
    } catch { /* 主查价渲染进程不可用时忽略 */ }
  }

  revealSideWingWindow() {
    if (!this.sideWing.expanded || !this.isWindowHealthy(this.sideWingWindow)) {
      this.clearSideWingRevealTimer()
      this.sideWingPendingReveal = false
      this.sideWingReadyToReveal = false
      return false
    }
    if (!this.isActiveSession() || !this.hasActiveSideWingSource()) {
      this.parkSideWingWindow({ resetState: true })
      this.publishOverlaySideWingState()
      return false
    }
    if (!this.presentation?.isVisible?.()) {
      // 活动会话但主窗尚未完成首次揭示：保持 pending，待 showPreparedWindow() 揭示主窗后再顺带揭示伴随窗，绝不早于主窗弹出。
      this.clearSideWingRevealTimer()
      this.sideWingPendingReveal = true
      this.sideWingReadyToReveal = true
      return false
    }
    this.clearSideWingRevealTimer()
    this.sideWingPendingReveal = false
    this.sideWingReadyToReveal = false
    this.sideWingWindow.setFocusable?.(false)
    this.sideWingWindow.setIgnoreMouseEvents?.(false)
    this.sideWingWindow.setOpacity?.(1)
    this.sideWingWindow.setAlwaysOnTop?.(true, 'screen-saver')
    if (!this.sideWingVisible || !this.sideWingWindow.isVisible?.()) {
      setSideWingVisibility(this.sideWingWindow, true, this.commandLine)
      this.sideWingVisible = true
    }
    return true
  }

  syncSideWingWindowBounds({ heightOverride = null, preferredSide = this.sideWing.preferredSide } = {}) {
    if (!this.sideWing.expanded || !this.isWindowHealthy(this.window)) return null
    const currentBounds = this.window.getBounds?.()
    if (!currentBounds) return null
    const area = this.resolveMainArea(currentBounds)
    const defaultWidth = typeof PRICE_CHECK_SIDE_WING_WIDTH === 'number' ? PRICE_CHECK_SIDE_WING_WIDTH : 286
    const defaultGap = typeof PRICE_CHECK_SIDE_WING_GAP === 'number' ? PRICE_CHECK_SIDE_WING_GAP : 8
    const wingHeight = Number(heightOverride) > 0
      ? Math.round(Number(heightOverride))
      : (Number(this.sideWing.height) > 0 ? this.sideWing.height : DEFAULT_SIDE_WING_HEIGHT)
    const next = resolveSideWingWindowBoundsFallback({
      mainBounds: currentBounds,
      workArea: area,
      wingWidth: defaultWidth,
      wingGap: defaultGap,
      wingHeight,
      preferredSide
    })
    const sideChanged = this.sideWing.side !== next.wingSide
    this.sideWing = {
      ...this.sideWing,
      side: next.wingSide,
      extraWidth: next.wingExtraWidth,
      mainWidth: currentBounds.width,
      height: next.height
    }
    if (this.isWindowHealthy(this.sideWingWindow)) {
      this.sideWingWindow.setBounds?.({
        x: next.x,
        y: next.y,
        width: next.width,
        height: next.height
      })
    }
    if (sideChanged) {
      this.publishSideWingState()
      this.publishOverlaySideWingState()
    }
    return next
  }

  getSideWingState() {
    return this.buildSideWingPayload()
  }

  setSideWingAutoExpand(enabled) {
    this.sideWing = {
      ...this.sideWing,
      autoExpand: Boolean(enabled)
    }
    this.publishOverlaySideWingState()
    if (this.isWindowHealthy(this.sideWingWindow)) {
      this.publishSideWingState()
    }
    return { autoExpand: this.sideWing.autoExpand }
  }

  reportSideWingMetrics(sender, payload = {}) {
    if (!this.isWindowHealthy(this.sideWingWindow) || this.sideWingWindow.webContents !== sender) return false
    if (!this.sideWing.expanded) return false
    if (!this.isActiveSession() || !this.hasActiveSideWingSource()) {
      this.parkSideWingWindow({ resetState: true })
      this.publishOverlaySideWingState()
      return false
    }
    if (payload?.requestId !== undefined && payload?.requestId !== null) {
      const reqId = Number(payload.requestId)
      if (!Number.isSafeInteger(reqId) || reqId !== this.sideWingRequestId) {
        return false
      }
    }
    const rawHeight = Number(payload?.height)
    const measuredHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.ceil(rawHeight) : null
    if (measuredHeight) {
      this.syncSideWingWindowBounds({ heightOverride: measuredHeight })
    }
    if (this.sideWingPendingReveal) {
      this.sideWingReadyToReveal = true
      this.revealSideWingWindow()
    }
    return true
  }

  clearRenderWatchdog() {
    safeClearTimeout(this.renderWatchdog)
    this.renderWatchdog = null
  }

  isWindowHealthy(window = this.window) {
    if (!window || window.isDestroyed?.()) return false
    const contents = window.webContents
    if (!contents || contents.isDestroyed?.() || contents.isCrashed?.()) return false
    return true
  }

  resetWindow(targetWindow = this.window, { clearSnapshot = false } = {}) {
    if (!targetWindow || this.window !== targetWindow) return false
    this.focusSession.reset()
    const presentation = this.presentation
    this.clearRenderWatchdog()
    this.stopCursorMonitor()
    this.statePublisher.dispose()
    this.destroySideWingWindow({ notify: false })
    this.window = null
    this.presentation = null
    this.ready = false
    this.contentRendered = false
    this.loadingRendered = false
    this.rendererMounted = false
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.pendingShowCursor = null
    this.sideWing = {
      expanded: false,
      side: null,
      extraWidth: 0,
      mainWidth: null,
      height: DEFAULT_SIDE_WING_HEIGHT,
      autoExpand: this.sideWing.autoExpand,
      preferredSide: ''
    }
    this.programmaticResize = false
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    if (clearSnapshot) this.snapshot = null
    try {
      if (presentation) presentation.destroy()
      else if (!targetWindow.isDestroyed?.()) targetWindow.destroy?.()
    } catch { /* 旧窗口可能已销毁，忽略清理异常 */ }
    return true
  }

  invalidateParkedWindow() {
    if (!this.window) return false
    if (this.presentation?.isInteractive() || this.pendingShowCursor) return false
    return this.resetWindow(this.window, { clearSnapshot: true })
  }

  stopCursorMonitor() {
    if (this.cursorMonitor) clearInterval(this.cursorMonitor)
    this.cursorMonitor = null
    this.cursorAnchor = null
    this.cursorEnteredWindow = false
    this.cursorOutsideSince = 0
    this.sideWingCollapseGraceUntil = 0
  }

  startCursorMonitor(anchor) {
    this.stopCursorMonitor()
    this.cursorAnchor = { ...anchor }
    const round = this.focusSession.round
    this.cursorMonitor = setInterval(() => {
      if (round !== this.focusSession.round) return
      if (!this.window || this.window.isDestroyed() || !this.cursorAnchor) {
        this.stopCursorMonitor()
        return
      }
      if (this.ignoreNextBlur) {
        this.cursorOutsideSince = 0
        return
      }
      const cursor = screen.getCursorScreenPoint()
      const bounds = this.window.getBounds()
      const wingBounds = this.getActiveSideWingBounds()
      if (isCursorInsidePriceCheckZoneFallback(cursor, bounds, wingBounds)) {
        this.cursorEnteredWindow = true
        this.cursorOutsideSince = 0
        this.sideWingCollapseGraceUntil = 0
        return
      }
      const now = Date.now()
      if (this.sideWingCollapseGraceUntil > now) {
        this.cursorOutsideSince = 0
        return
      }
      if (!hasLeftPriceCheckIntent(cursor, this.cursorAnchor, bounds, this.cursorEnteredWindow)) {
        this.cursorOutsideSince = 0
        return
      }
      if (!this.cursorOutsideSince) {
        this.cursorOutsideSince = now
        return
      }
      if (now - this.cursorOutsideSince >= CURSOR_LEAVE_DELAY_MS) this.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.POINTER_LEAVE)
    }, CURSOR_POLL_MS)
    this.cursorMonitor.unref?.()
  }

  ensureWindow(cursor, area) {
    if (this.window && !this.isWindowHealthy(this.window)) {
      this.resetWindow(this.window, { clearSnapshot: false })
    }
    if (this.window && !this.window.isDestroyed()) return false
    const { width, height } = this.sizeController.resolve(area)
    const bounds = getPriceCheckOverlayBounds(cursor, area, width)
    const window = new BrowserWindow(createOverlayWindowOptions({
      ...bounds,
      minHeight: height,
      maxHeight: height,
      maxWidth: area.width,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      show: false,
      opacity: 0,
      focusable: false,
      webPreferences: {
        preload: path.resolve(moduleDir, '../../preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true
      }
    }, { title: WINDOW_TITLES.PRICE_CHECK_OVERLAY }))
    lockWindowTitle(window, WINDOW_TITLES.PRICE_CHECK_OVERLAY)
    this.window = window
    window.setAlwaysOnTop(true, 'screen-saver')
    this.presentation = new PriceCheckOverlayPresentation(window, { commandLine: this.commandLine })
    window.webContents.setBackgroundThrottling(false)
    this.ready = false
    this.loadingRendered = false
    this.rendererMounted = false
    window.on('will-resize', (_event, newBounds) => {
      if (this.window !== window || this.programmaticResize) return
      if (Number.isFinite(Number(newBounds?.width)) && Number(newBounds.width) > 0) {
        this.sideWing.mainWidth = Math.round(Number(newBounds.width))
      }
      this.sizeController.queueUserResize(newBounds)
    })
    window.on('move', () => {
      if (this.window === window && this.sideWing.expanded) {
        this.syncSideWingWindowBounds()
      }
    })
    window.on('resize', () => {
      if (this.window === window && this.sideWing.expanded) {
        this.syncSideWingWindowBounds()
      }
    })
    window.on('closed', () => {
      if (this.window !== window) return
      this.focusSession.reset()
      this.sizeController.flush()
      this.clearRenderWatchdog()
      this.stopCursorMonitor()
      this.destroySideWingWindow({ notify: false })
      this.window = null
      this.presentation = null
      this.ready = false
      this.contentRendered = false
      this.loadingRendered = false
      this.rendererMounted = false
      this.immediateRevealPending = false
      this.pendingShowCursor = null
      this.sideWing = {
        expanded: false,
        side: null,
        extraWidth: 0,
        mainWidth: null,
        height: DEFAULT_SIDE_WING_HEIGHT,
        autoExpand: this.sideWing.autoExpand,
        preferredSide: ''
      }
      this.programmaticResize = false
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
    })
    window.on('hide', () => {
      if (this.window === window) {
        this.presentation?.syncHidden?.()
        this.parkSideWingWindow({ resetState: true })
      }
    })
    window.webContents?.on?.('did-start-loading', () => {
      if (this.window === window && window.webContents?.isLoadingMainFrame?.() !== false) {
        this.handleRendererNavigationStart(window)
      }
    })
    window.webContents?.on?.('did-start-navigation', (_event, _url, isInPlace = false, isMainFrame = true) => {
      if (this.window === window && isMainFrame !== false && !isInPlace) {
        this.handleRendererNavigationStart(window)
      }
    })
    window.webContents?.on?.('render-process-gone', () => {
      if (this.window === window) this.resetWindow(window, { clearSnapshot: false })
    })
    window.webContents?.on?.('unresponsive', () => {
      if (this.window === window) this.resetWindow(window, { clearSnapshot: false })
    })
    window.webContents?.on?.('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame = true) => {
      if (isMainFrame !== false && Number(errorCode) !== -3 && this.window === window) {
        this.resetWindow(window, { clearSnapshot: false })
      }
    })
    window.on('blur', () => {
      if (this.window !== window) return
      const round = this.focusSession.round
      setTimeout(() => {
        if (this.window !== window || round !== this.focusSession.round) return
        if (!this.presentation?.isInteractive()) return
        if (this.isSideWingFocused()) return
        if (this.ignoreNextBlur) {
          this.ignoreNextBlur = false
          return
        }
        this.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.BLUR)
      }, 0)
    })
    window.once('ready-to-show', () => {
      if (this.window !== window || window.isDestroyed()) return
      this.presentation.prime()
      const finishPrime = setTimeout(() => {
        if (this.window !== window || window.isDestroyed()) return
        this.ready = true
        const hasSnapshot = Boolean(this.snapshot && this.snapshot.status !== 'idle')
        if (hasSnapshot && (this.contentRendered || this.loadingRendered) && this.pendingShowCursor) {
          this.showPreparedWindow(this.pendingShowCursor)
        } else {
          this.presentation?.finishPrime?.()
        }
      }, NATIVE_PRIME_DELAY_MS)
      finishPrime.unref?.()
    })
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    if (process.env.NODE_ENV === 'development' && devServerUrl) {
      void window.loadURL(`${devServerUrl}#/price-check-overlay`)
    } else {
      void window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/price-check-overlay' })
    }
    return true
  }

  prepare() {
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    this.ensureWindow(cursor, area)
  }

  captureHotkeyCursor() {
    const cursor = screen.getCursorScreenPoint()
    this.hotkeyCursor = { point: { ...cursor }, capturedAt: Date.now() }
    return { ...cursor }
  }

  consumeHotkeyCursor() {
    const anchor = this.hotkeyCursor
    this.hotkeyCursor = null
    if (!anchor || Date.now() - anchor.capturedAt > 3000) return null
    return anchor.point
  }

  handleRendererNavigationStart(window) {
    if (this.window !== window || !this.isWindowHealthy(window)) return
    const wasVisible = Boolean(this.presentation?.isVisible?.() || this.presentation?.isInteractive?.())
    const hadActiveSnapshot = Boolean(this.snapshot && this.snapshot.status && this.snapshot.status !== 'idle')
    this.rendererMounted = false
    this.contentRendered = false
    this.loadingRendered = false
    this.immediateRevealPending = false
    this.statePublisher.dispose()
    if (wasVisible) {
      this.stopCursorMonitor()
      this.parkSideWingWindow({ resetState: true })
      this.presentation?.park?.()
      this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
      if (hadActiveSnapshot) {
        if (!this.pendingShowCursor) {
          const cursor = screen.getCursorScreenPoint?.()
          this.pendingShowCursor = cursor ? { ...cursor } : { x: 0, y: 0 }
        }
        this.scheduleRenderWatchdog(this.displayGeneration, { reposition: false })
      }
    }
    if (hadActiveSnapshot) {
      this.publish()
    }
  }

  sendIdleResetFrame() {
    this.snapshotVersion += 1
    if (this.rendererMounted && this.isWindowHealthy(this.window)) {
      try {
        this.window.webContents.send(
          'price-check-overlay-state',
          { status: 'idle', shortcut: this.lastShortcut || '' },
          { generation: null, version: this.snapshotVersion, sideWingSessionId: this.sideWingSessionId, reset: true }
        )
      } catch { /* 渲染进程已销毁时忽略重置帧发送 */ }
    }
  }

  showPreparedWindow(cursor) {
    if (!this.isWindowHealthy(this.window) || !this.ready || (!this.contentRendered && !this.loadingRendered)) return
    if (!this.snapshot || this.snapshot.status === 'idle') return
    const round = this.focusSession.round
    if (!this.presentation?.reveal(this.displayGeneration, { focus: this.contentRendered })) return
    if (round !== this.focusSession.round || round?.closed || !this.presentation?.isVisible()) return
    this.focusSession.markShown()
    if (this.contentRendered) {
      this.pendingShowCursor = null
      this.immediateRevealPending = false
      this.clearRenderWatchdog()
    }
    this.startCursorMonitor(cursor)
    if (this.sideWing.expanded && this.sideWingPendingReveal && this.sideWingReadyToReveal) {
      this.revealSideWingWindow()
    }
  }

  isActiveSession() {
    if (!this.snapshot || !this.snapshot.status || this.snapshot.status === 'idle') return false
    return Boolean(
      this.pendingShowCursor
      || this.presentation?.isVisible?.()
      || this.presentation?.isInteractive?.()
    )
  }

  needsFocusRestoreBeforeCapture() {
    return Boolean(
      this.presentation?.isInteractive?.()
      || this.pendingFocusRestore
    )
  }

  prepareForRecapture() {
    const wasInteractive = Boolean(this.presentation?.isInteractive?.())
    const wasVisible = Boolean(this.presentation?.isVisible?.())
    const hadPendingShow = Boolean(this.pendingShowCursor)
    const hadSnapshot = Boolean(this.snapshot)
    const hasSideWingActivity = Boolean(
      this.sideWing.expanded
      || this.sideWingVisible
      || this.sideWingPendingReveal
      || this.sideWingWindow?.isVisible?.()
    )
    if (!wasInteractive && !wasVisible && !hadPendingShow) {
      if (hasSideWingActivity) {
        this.parkSideWingWindow({ resetState: true })
        this.sideWingCollapseGraceUntil = 0
        this.sideWingSessionId += 1
        this.publishOverlaySideWingState()
      }
      if (hadSnapshot) {
        this.statePublisher.dispose()
        this.snapshot = null
        this.sendIdleResetFrame()
      }
      return { hidOverlay: false, wasInteractive: false }
    }
    this.focusSession.reset()
    this.clearRenderWatchdog()
    this.renderRecoveryAttempts = 0
    this.stopCursorMonitor()
    this.statePublisher.dispose()
    this.contentRendered = false
    this.loadingRendered = false
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.pendingShowCursor = null
    this.parkSideWingWindow({ resetState: true })
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    if (this.isWindowHealthy(this.window)) {
      this.presentation?.park?.()
      this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
    }
    this.snapshot = null
    this.sendIdleResetFrame()
    return { hidOverlay: wasInteractive || wasVisible, wasInteractive }
  }

  async ensureGameFocusBeforeCapture({
    timeoutMs = DEFAULT_FOCUS_RESTORE_TIMEOUT_MS,
    settleDelayMs = FOCUS_RESTORE_SETTLE_DELAY_MS
  } = {}) {
    const { wasInteractive } = this.prepareForRecapture()
    let restoreTask = this.pendingFocusRestore
    if (wasInteractive && !restoreTask && typeof this.restoreGameFocus === 'function') {
      const task = Promise.resolve()
        .then(() => this.restoreGameFocus())
        .catch(() => false)
      this.pendingFocusRestore = task
      void task.finally(() => {
        if (this.pendingFocusRestore === task) this.pendingFocusRestore = null
      })
      restoreTask = task
    }
    if (!restoreTask) return false
    const safeTimeoutMs = Math.max(20, Number(timeoutMs) || DEFAULT_FOCUS_RESTORE_TIMEOUT_MS)
    const safeSettleDelayMs = Math.max(0, Number.isFinite(Number(settleDelayMs)) ? Number(settleDelayMs) : FOCUS_RESTORE_SETTLE_DELAY_MS)
    let timer = null
    let restored = false
    try {
      restored = Boolean(await Promise.race([
        restoreTask,
        new Promise((resolve) => {
          timer = safeSetTimeout(() => resolve(false), safeTimeoutMs)
          timer?.unref?.()
        })
      ]))
    } finally {
      safeClearTimeout(timer)
    }
    if (restored && wasInteractive && safeSettleDelayMs > 0) {
      await new Promise((resolve) => {
        const settleTimer = safeSetTimeout(resolve, safeSettleDelayMs)
        settleTimer?.unref?.()
      })
    }
    return restored
  }

  create(snapshot, { reposition = true, immediateReveal = false } = {}) {
    if (!this.recoveringRender) this.renderRecoveryAttempts = 0
    this.clearRenderWatchdog()
    this.snapshot = structuredClone(snapshot)
    this.snapshotVersion += 1
    if (typeof snapshot?.shortcut === 'string') this.lastShortcut = snapshot.shortcut
    const cursor = screen.getCursorScreenPoint()
    const positionCursor = (reposition && this.consumeHotkeyCursor()) || cursor
    const area = screen.getDisplayNearestPoint(positionCursor).workArea
    const created = this.ensureWindow(positionCursor, area)
    if (created) {
      const initialWidth = this.window?.getBounds?.()?.width || this.sizeController.resolve(area).width
      this.parkSideWingWindow({ resetState: true })
      this.sideWing = {
        ...this.sideWing,
        expanded: false,
        side: null,
        extraWidth: 0,
        mainWidth: initialWidth,
        preferredSide: ''
      }
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
    } else if (reposition) {
      this.parkSideWingWindow({ resetState: true })
      const currentBounds = this.window.getBounds()
      const baseWidth = this.sideWing.mainWidth || currentBounds.width
      const width = Math.min(baseWidth, area.width)
      this.sideWing = {
        ...this.sideWing,
        expanded: false,
        side: null,
        extraWidth: 0,
        mainWidth: width,
        preferredSide: ''
      }
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
      this.programmaticResize = true
      try {
        lockPriceCheckOverlayHeight(this.window, area)
        this.window.setBounds(getPriceCheckOverlayBounds(
          positionCursor,
          area,
          width
        ))
      } finally {
        this.programmaticResize = false
      }
    }
    const display = this.presentation.beginDisplay()
    this.focusSession.begin()
    this.ignoreNextBlur = false
    if (!display.needsReveal) this.focusSession.markShown()
    this.displayGeneration = display.generation
    this.contentRendered = false
    this.immediateRevealPending = Boolean(immediateReveal)
    this.lastResyncKey = ''
    this.window.webContents.setBackgroundThrottling(false)
    this.pendingShowCursor = display.needsReveal ? { ...cursor } : null
    if (!display.needsReveal) this.startCursorMonitor(cursor)
    this.publish()
    if (this.loadingRendered && this.pendingShowCursor) {
      this.showPreparedWindow(this.pendingShowCursor)
    }
    if (this.pendingShowCursor) this.scheduleRenderWatchdog(this.displayGeneration, { reposition })
    return true
  }

  scheduleRenderWatchdog(generation, { reposition = true } = {}) {
    this.clearRenderWatchdog()
    if (!(this.renderTimeoutMs > 0) || !this.pendingShowCursor || !this.snapshot) return
    const watchedWindow = this.window
    const timer = safeSetTimeout(() => {
      if (this.renderWatchdog === timer) this.renderWatchdog = null
      if (
        this.window !== watchedWindow ||
        this.displayGeneration !== generation ||
        this.contentRendered ||
        !this.pendingShowCursor ||
        !this.snapshot
      ) return
      if (this.renderRecoveryAttempts < 1) {
        this.renderRecoveryAttempts += 1
        const snapshot = structuredClone(this.snapshot)
        this.resetWindow(watchedWindow, { clearSnapshot: false })
        this.recoveringRender = true
        try {
          this.create(snapshot, { reposition })
        } finally {
          this.recoveringRender = false
        }
        return
      }
      // 重建后仍未收到渲染握手，严禁强行揭幕未完成渲染的纯黑空窗：安全停泊并记录诊断日志。
      this.logger?.warn?.('[PriceCheckOverlay] render handshake timed out after recovery; parking window instead of revealing blank overlay', {
        generation,
        recoveryAttempts: this.renderRecoveryAttempts,
        rendererMounted: this.rendererMounted,
        status: this.snapshot?.status || ''
      })
      try {
        this.onRenderTimeout?.({
          generation,
          recoveryAttempts: this.renderRecoveryAttempts,
          rendererMounted: this.rendererMounted,
          status: this.snapshot?.status || ''
        })
      } catch { /* 诊断回调异常不影响安全停泊 */ }
      this.focusSession.reset()
      this.stopCursorMonitor()
      this.statePublisher.dispose()
      this.contentRendered = false
      this.loadingRendered = false
      this.immediateRevealPending = false
      this.lastResyncKey = ''
      this.pendingShowCursor = null
      this.parkSideWingWindow({ resetState: true })
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
      if (this.isWindowHealthy(watchedWindow)) {
        this.presentation?.park?.()
        this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
      }
      this.snapshot = null
      this.sendIdleResetFrame()
    }, this.renderTimeoutMs)
    timer?.unref?.()
    this.renderWatchdog = timer
  }

  markLoadingReady(contents) {
    if (!this.isWindowHealthy(this.window) || this.window.webContents !== contents || this.rendererMounted) return false
    this.loadingRendered = true
    if (this.pendingShowCursor) this.showPreparedWindow(this.pendingShowCursor)
    return true
  }

  markRendered(contents, generation) {
    if (!this.isWindowHealthy(this.window) || this.window.webContents !== contents) return false
    this.rendererMounted = true
    this.loadingRendered = false
    const hasActiveSnapshot = Boolean(this.snapshot && this.snapshot.status && this.snapshot.status !== 'idle')
    if (generation === null) {
      // 首次挂载（或重载后重新挂载）握手到达时，若主进程存在未确认的活动快照，主动补推一次避免 did-finish-load 早于异步路由挂载丢帧。
      if (hasActiveSnapshot && !this.contentRendered) {
        this.lastResyncKey = `${this.displayGeneration}:${this.snapshotVersion}`
        this.publish()
      }
      return false
    }
    if (!Number.isSafeInteger(generation) || generation !== this.displayGeneration) {
      // 连续 create（如 parsing -> loading）导致渲染层回执了上一代 displayGeneration 时，
      // 若当前活动快照尚未被确认且未补推过该版本，主动补推最新快照避免等待 1500ms 看门狗重建。
      if (hasActiveSnapshot && !this.contentRendered && this.pendingShowCursor) {
        const resyncKey = `${this.displayGeneration}:${this.snapshotVersion}`
        if (this.lastResyncKey !== resyncKey) {
          this.lastResyncKey = resyncKey
          this.publish()
        }
      }
      return false
    }
    this.contentRendered = true
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.renderRecoveryAttempts = 0
    this.clearRenderWatchdog()
    if (this.pendingShowCursor) this.showPreparedWindow(this.pendingShowCursor)
    return true
  }

  update(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return
    if (typeof snapshot.shortcut === 'string') this.lastShortcut = snapshot.shortcut
    const next = structuredClone(snapshot)
    if (!this.snapshot || !this.snapshot.status || this.snapshot.status === 'idle') {
      // 浮窗未处于活动会话态时，忽略仅更新 catalog/dcRate/shortcut 等背景元数据的局部刷新，
      // 防止在重启冷态或停泊态拼装出无 status 的半成品快照污染首帧。
      if (next.status && next.status !== 'idle') {
        this.snapshot = next
        this.snapshotVersion += 1
        this.publish()
      }
      return
    }
    if (next.status === 'idle') {
      // 活动可见会话绝不允许被直接覆写成 status: 'idle' 导致仅剩顶栏的黑屏空窗，统一走安全停泊。
      this.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.SYSTEM)
      return
    }
    this.snapshot = { ...this.snapshot, ...next }
    this.snapshotVersion += 1
    this.publish()
    if (this.sideWing.expanded) {
      if (!this.hasActiveSideWingSource()) {
        this.parkSideWingWindow({ resetState: true })
        this.publishOverlaySideWingState()
      } else if (this.isWindowHealthy(this.sideWingWindow)) {
        this.publishSideWingState()
      }
    }
  }

  publish() {
    if (!this.isWindowHealthy(this.window) || !this.snapshot) return
    const window = this.window
    const snapshot = structuredClone(this.snapshot)
    const generation = this.displayGeneration
    const version = this.snapshotVersion
    const sideWingSessionId = this.sideWingSessionId
    this.statePublisher.publish(window.webContents, () => {
      if (this.window === window && this.isWindowHealthy(window)) {
        window.webContents.send('price-check-overlay-state', snapshot, { generation, version, sideWingSessionId })
      }
    })
  }

  setSideWingExpanded(expanded, { wingExtraWidth, preferredSide = '', autoExpand, sessionId } = {}) {
    if (typeof autoExpand === 'boolean') {
      this.sideWing.autoExpand = autoExpand
    }
    if (!this.isWindowHealthy(this.window)) {
      this.parkSideWingWindow({ resetState: true })
      return { ...this.sideWing }
    }
    const currentBounds = this.window.getBounds?.()
    if (!currentBounds) return { ...this.sideWing }
    const wasExpanded = Boolean(this.sideWing.expanded)
    const shouldExpand = Boolean(expanded)

    if (!shouldExpand) {
      // 独立伴随侧翼窗收起：主查价窗零 setBounds、零 DOM 变动，彻底杜绝闪动。
      this.parkSideWingWindow({ resetState: true })
      this.sideWing.mainWidth = currentBounds.width
      this.sideWing.preferredSide = ''
      if (wasExpanded && this.presentation?.isVisible?.()) {
        // 点击侧翼右上角 × 收起后，鼠标仍停在原侧翼区域（现已在新主窗 bounds 外），
        // 给予短时宽限并重置锚点，避免 160ms 内误触发 POINTER_LEAVE 关闭整个查价窗。
        const cursor = screen.getCursorScreenPoint?.()
        if (cursor) this.cursorAnchor = { ...cursor }
        this.cursorEnteredWindow = false
        this.cursorOutsideSince = 0
        this.sideWingCollapseGraceUntil = Date.now() + SIDE_WING_COLLAPSE_GRACE_MS
      }
      this.publishOverlaySideWingState()
      return { ...this.sideWing }
    }

    // 展开前严格门禁：拒绝过期 sessionId、非活动会话或无有效物品来源的迟到展开，绝不启动 350ms 兜底揭示定时器。
    const hasExplicitSessionId = sessionId !== undefined && sessionId !== null && sessionId !== ''
    const parsedSessionId = hasExplicitSessionId ? Number(sessionId) : null
    const sessionStale = hasExplicitSessionId
      && (!Number.isSafeInteger(parsedSessionId) || parsedSessionId !== this.sideWingSessionId)
    if (sessionStale || !this.isActiveSession() || !this.hasActiveSideWingSource()) {
      this.parkSideWingWindow({ resetState: true })
      this.sideWing.mainWidth = currentBounds.width
      this.sideWing.preferredSide = ''
      this.publishOverlaySideWingState()
      return { ...this.sideWing }
    }

    const area = this.resolveMainArea(currentBounds)
    const defaultWidth = typeof PRICE_CHECK_SIDE_WING_WIDTH === 'number' ? PRICE_CHECK_SIDE_WING_WIDTH : 286
    const defaultGap = typeof PRICE_CHECK_SIDE_WING_GAP === 'number' ? PRICE_CHECK_SIDE_WING_GAP : 8
    const requestedWidth = Number(wingExtraWidth) > defaultGap
      ? Math.round(Number(wingExtraWidth) - defaultGap)
      : defaultWidth
    const next = resolveSideWingWindowBoundsFallback({
      mainBounds: currentBounds,
      workArea: area,
      wingWidth: requestedWidth,
      wingGap: defaultGap,
      wingHeight: this.sideWing.height || DEFAULT_SIDE_WING_HEIGHT,
      preferredSide
    })

    // 独立零焦点伴随侧翼窗展开：主查价窗不执行 setBounds，像素位置纹丝不动。
    this.sideWingRequestId += 1
    const requestId = this.sideWingRequestId
    this.sideWing = {
      ...this.sideWing,
      expanded: true,
      side: next.wingSide,
      extraWidth: next.wingExtraWidth,
      mainWidth: currentBounds.width,
      height: next.height,
      preferredSide: String(preferredSide || '')
    }
    this.sideWingCollapseGraceUntil = 0

    this.ensureSideWingWindow(next)
    if (this.isWindowHealthy(this.sideWingWindow)) {
      this.sideWingWindow.setBounds?.({
        x: next.x,
        y: next.y,
        width: next.width,
        height: next.height
      })
      this.sideWingPendingReveal = !this.sideWingVisible
      this.sideWingReadyToReveal = this.sideWingVisible
      this.publishSideWingState()
      this.clearSideWingRevealTimer()
      if (this.sideWingPendingReveal) {
        const timer = safeSetTimeout(() => {
          if (this.sideWingRevealTimer === timer) this.sideWingRevealTimer = null
          if (this.sideWing.expanded && this.sideWingRequestId === requestId && this.sideWingPendingReveal) {
            this.sideWingReadyToReveal = true
            this.revealSideWingWindow()
          }
        }, SIDE_WING_REVEAL_FALLBACK_MS)
        timer?.unref?.()
        this.sideWingRevealTimer = timer
      } else {
        this.revealSideWingWindow()
      }
    }
    this.publishOverlaySideWingState()
    return { ...this.sideWing }
  }

  getState() { return this.snapshot ? structuredClone(this.snapshot) : null }
  getPresentation() {
    if (!this.snapshot && !this.presentation?.isVisible()) return { parked: true }
    return this.snapshot && Number.isSafeInteger(this.displayGeneration)
      ? { generation: this.displayGeneration, version: this.snapshotVersion, sideWingSessionId: this.sideWingSessionId }
      : null
  }
  preserveForExternalAction() {
    this.ignoreNextBlur = true
    this.focusSession.preserveForExternalAction()
    const round = this.focusSession.round
    setTimeout(() => {
      if (round === this.focusSession.round) this.ignoreNextBlur = false
    }, 1500)
  }
  setOnClose(listener) {
    this.onClose = typeof listener === 'function' ? listener : null
  }

  close(reason = PRICE_CHECK_OVERLAY_CLOSE_REASONS.SYSTEM) {
    const round = this.focusSession.round
    const restoreFocus = this.focusSession.consumeRestoreRequest(reason)
    this.clearRenderWatchdog()
    this.renderRecoveryAttempts = 0
    this.stopCursorMonitor()
    this.statePublisher.dispose()
    this.sizeController.flush()
    this.contentRendered = false
    this.loadingRendered = false
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.pendingShowCursor = null
    this.hotkeyCursor = null
    this.parkSideWingWindow({ resetState: true })
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    if (this.isWindowHealthy(this.window)) {
      // 保持 backgroundThrottling: false（隐藏态前端零动画/零定时器，0 CPU 占用），
      // 隐藏停泊后立即清空为干净轻量骨架帧，杜绝下次弹窗残留上一件物品旧残影。
      this.presentation?.park()
      this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
      this.sendIdleResetFrame()
    } else if (this.window) {
      this.resetWindow(this.window, { clearSnapshot: false })
    }
    this.snapshot = null
    try { this.onClose?.(reason) } catch { /* 关闭回调异常不影响浮窗回收 */ }
    if (restoreFocus) {
      const task = Promise.resolve()
        .then(() => round === this.focusSession.round && this.restoreGameFocus())
        .catch(() => false)
      this.pendingFocusRestore = task
      void task.finally(() => {
        if (this.pendingFocusRestore === task) this.pendingFocusRestore = null
      })
    }
  }

  destroy() {
    this.focusSession.reset()
    this.clearRenderWatchdog()
    this.renderRecoveryAttempts = 0
    this.stopCursorMonitor()
    this.statePublisher.dispose()
    this.sizeController.flush()
    this.snapshot = null
    this.contentRendered = false
    this.immediateRevealPending = false
    this.lastResyncKey = ''
    this.pendingShowCursor = null
    this.hotkeyCursor = null
    this.destroySideWingWindow({ notify: false })
    this.sideWing = {
      expanded: false,
      side: null,
      extraWidth: 0,
      mainWidth: null,
      height: DEFAULT_SIDE_WING_HEIGHT,
      autoExpand: false,
      preferredSide: ''
    }
    this.programmaticResize = false
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    this.ready = false
    this.loadingRendered = false
    this.rendererMounted = false
    this.presentation?.destroy()
    this.presentation = null
    this.window = null
  }
}

export { getPriceCheckOverlayBounds }
