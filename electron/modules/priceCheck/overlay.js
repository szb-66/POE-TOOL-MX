import { BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
  cursorInsideBounds,
  getPriceCheckOverlayBounds,
  getPriceCheckOverlayWingBounds,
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
import { PriceCheckOverlayPresentation } from './presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from './overlayFocus.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const CURSOR_POLL_MS = 80
const CURSOR_LEAVE_DELAY_MS = 160
const SIDE_WING_COLLAPSE_GRACE_MS = 900
const NATIVE_PRIME_DELAY_MS = 16
const RENDER_HANDSHAKE_TIMEOUT_MS = 1500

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

function resolveOverlayWingBoundsFallback(options) {
  if (typeof getPriceCheckOverlayWingBounds === 'function') {
    return getPriceCheckOverlayWingBounds(options)
  }
  const { mainBounds = {}, workArea = {}, expanded = false } = options || {}
  const areaX = Math.round(Number(workArea.x) || 0)
  const areaY = Math.round(Number(workArea.y) || 0)
  const areaWidth = Math.max(1, Math.round(Number(workArea.width) || 1920))
  const areaHeight = Math.max(1, Math.round(Number(workArea.height) || 1040))
  const mainWidth = Math.min(Math.max(1, Math.round(Number(mainBounds.width) || 560)), areaWidth)
  const mainX = Math.round(Math.max(areaX, Math.min(Number(mainBounds.x) || areaX, areaX + areaWidth - mainWidth)))
  if (!expanded) {
    return { x: mainX, y: areaY, width: mainWidth, height: areaHeight, wingSide: null, wingExtraWidth: 0, mainWidth }
  }
  const extra = Math.max(0, Math.round(Number(options?.wingExtraWidth) || 294))
  const totalWidth = Math.min(areaWidth, mainWidth + extra)
  const effectiveExtra = Math.max(0, totalWidth - mainWidth)
  const rightSpace = (areaX + areaWidth) - (mainX + mainWidth)
  const leftSpace = mainX - areaX
  const wingSide = rightSpace >= effectiveExtra ? 'right' : (leftSpace >= effectiveExtra ? 'left' : (rightSpace >= leftSpace ? 'right' : 'left'))
  const desiredX = wingSide === 'left' ? mainX - effectiveExtra : mainX
  const clampedX = Math.round(Math.max(areaX, Math.min(desiredX, areaX + areaWidth - totalWidth)))
  return { x: clampedX, y: areaY, width: totalWidth, height: areaHeight, wingSide, wingExtraWidth: effectiveExtra, mainWidth }
}

export class PriceCheckOverlayManager {
  constructor({
    sizeController = null,
    restoreGameFocus = async () => false,
    focusSession = null,
    onClose = null,
    commandLine = null,
    renderTimeoutMs = RENDER_HANDSHAKE_TIMEOUT_MS
  } = {}) {
    this.window = null
    this.snapshot = null
    this.onClose = typeof onClose === 'function' ? onClose : null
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
    this.sizeController = sizeController || new PriceCheckOverlaySizeController({
      load: loadPriceCheckOverlaySize,
      save: savePriceCheckOverlaySize
    })
    this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: null }
    this.programmaticResize = false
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
    this.window = null
    this.presentation = null
    this.ready = false
    this.contentRendered = false
    this.loadingRendered = false
    this.rendererMounted = false
    this.immediateRevealPending = false
    this.pendingShowCursor = null
    this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: null }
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
      if (cursorInsideBounds(cursor, bounds)) {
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
      if (this.sideWing.expanded && this.sideWing.extraWidth > 0) {
        const rawWidth = Number(newBounds?.width)
        if (!Number.isFinite(rawWidth) || rawWidth <= 0) return
        const mainWidth = Math.max(320, Math.round(rawWidth - this.sideWing.extraWidth))
        this.sideWing.mainWidth = mainWidth
        newBounds = { ...newBounds, width: mainWidth }
      } else if (Number.isFinite(Number(newBounds?.width)) && Number(newBounds.width) > 0) {
        this.sideWing.mainWidth = Math.round(Number(newBounds.width))
      }
      this.sizeController.queueUserResize(newBounds)
    })
    window.on('closed', () => {
      if (this.window !== window) return
      this.focusSession.reset()
      this.sizeController.flush()
      this.clearRenderWatchdog()
      this.stopCursorMonitor()
      this.window = null
      this.presentation = null
      this.ready = false
      this.contentRendered = false
      this.loadingRendered = false
      this.rendererMounted = false
      this.immediateRevealPending = false
      this.pendingShowCursor = null
      this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: null }
      this.programmaticResize = false
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
    })
    window.on('hide', () => {
      if (this.window === window) this.presentation?.syncHidden?.()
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
        if ((this.contentRendered || this.loadingRendered || (this.immediateRevealPending && this.rendererMounted)) && this.pendingShowCursor) {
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

  showPreparedWindow(cursor) {
    const canRevealImmediately = this.immediateRevealPending && this.rendererMounted
    if (!this.isWindowHealthy(this.window) || !this.ready || (!this.contentRendered && !this.loadingRendered && !canRevealImmediately)) return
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
    if (!wasInteractive && !wasVisible && !hadPendingShow) {
      return { hidOverlay: false, wasInteractive: false }
    }
    this.focusSession.reset()
    this.clearRenderWatchdog()
    this.renderRecoveryAttempts = 0
    this.stopCursorMonitor()
    this.statePublisher.dispose()
    this.contentRendered = false
    this.immediateRevealPending = false
    this.pendingShowCursor = null
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    if (this.isWindowHealthy(this.window)) {
      this.presentation?.park?.()
      this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
    }
    return { hidOverlay: wasInteractive || wasVisible, wasInteractive }
  }

  async ensureGameFocusBeforeCapture({ timeoutMs = 250 } = {}) {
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
    const safeTimeoutMs = Math.max(20, Number(timeoutMs) || 250)
    let timer = null
    try {
      return Boolean(await Promise.race([
        restoreTask,
        new Promise((resolve) => {
          timer = safeSetTimeout(() => resolve(false), safeTimeoutMs)
          timer?.unref?.()
        })
      ]))
    } finally {
      safeClearTimeout(timer)
    }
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
      this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: initialWidth }
      this.sideWingCollapseGraceUntil = 0
      this.sideWingSessionId += 1
    } else if (reposition) {
      const currentBounds = this.window.getBounds()
      const baseWidth = this.sideWing.mainWidth
        || (this.sideWing.expanded
          ? Math.max(320, currentBounds.width - this.sideWing.extraWidth)
          : currentBounds.width)
      const width = Math.min(baseWidth, area.width)
      this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: width }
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
    this.window.webContents.setBackgroundThrottling(false)
    this.pendingShowCursor = display.needsReveal ? { ...cursor } : null
    if (!display.needsReveal) this.startCursorMonitor(cursor)
    this.publish()
    if ((this.loadingRendered || (this.immediateRevealPending && this.rendererMounted)) && this.pendingShowCursor) {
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
      if (this.isWindowHealthy(watchedWindow) && this.ready) {
        this.contentRendered = true
        this.showPreparedWindow(this.pendingShowCursor)
      }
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
    if (!Number.isSafeInteger(generation) || generation !== this.displayGeneration) {
      return false
    }
    this.contentRendered = true
    this.immediateRevealPending = false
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

  setSideWingExpanded(expanded, { wingExtraWidth, preferredSide = '' } = {}) {
    if (!this.isWindowHealthy(this.window)) {
      this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: this.sideWing.mainWidth }
      return { ...this.sideWing }
    }
    const currentBounds = this.window.getBounds?.()
    if (!currentBounds) return { ...this.sideWing }
    const centerPoint = {
      x: Math.round(currentBounds.x + currentBounds.width / 2),
      y: Math.round(currentBounds.y + currentBounds.height / 2)
    }
    const area = screen.getDisplayNearestPoint(centerPoint)?.workArea || {
      x: currentBounds.x,
      y: currentBounds.y,
      width: currentBounds.width,
      height: currentBounds.height
    }
    const currentMainWidth = this.sideWing.mainWidth
      || (this.sideWing.expanded && this.sideWing.extraWidth > 0
        ? Math.max(320, currentBounds.width - this.sideWing.extraWidth)
        : currentBounds.width)
    const currentMainX = (this.sideWing.expanded && this.sideWing.side === 'left')
      ? currentBounds.x + this.sideWing.extraWidth
      : currentBounds.x
    const defaultExtra = typeof PRICE_CHECK_SIDE_WING_EXTRA_WIDTH === 'number'
      ? PRICE_CHECK_SIDE_WING_EXTRA_WIDTH
      : 294
    const next = resolveOverlayWingBoundsFallback({
      mainBounds: { x: currentMainX, width: currentMainWidth },
      workArea: area,
      expanded: Boolean(expanded),
      wingExtraWidth: Number(wingExtraWidth) > 0 ? Number(wingExtraWidth) : defaultExtra,
      preferredSide
    })
    this.programmaticResize = true
    try {
      lockPriceCheckOverlayHeight(this.window, area)
      this.window.setBounds?.({
        x: next.x,
        y: next.y,
        width: next.width,
        height: next.height
      })
    } finally {
      this.programmaticResize = false
    }
    const wasExpanded = Boolean(this.sideWing.expanded)
    this.sideWing = {
      expanded: Boolean(expanded && next.wingExtraWidth > 0),
      side: next.wingSide,
      extraWidth: next.wingExtraWidth,
      mainWidth: next.mainWidth
    }
    if (wasExpanded && !this.sideWing.expanded && this.presentation?.isVisible?.()) {
      // 点击侧翼右上角 × 收起后，鼠标仍停在原侧翼区域（现已在新主窗 bounds 外），
      // 给予短时宽限并重置锚点，避免 160ms 内误触发 POINTER_LEAVE 关闭整个查价窗。
      const cursor = screen.getCursorScreenPoint?.()
      if (cursor) this.cursorAnchor = { ...cursor }
      this.cursorEnteredWindow = false
      this.cursorOutsideSince = 0
      this.sideWingCollapseGraceUntil = Date.now() + SIDE_WING_COLLAPSE_GRACE_MS
    } else if (this.sideWing.expanded) {
      this.sideWingCollapseGraceUntil = 0
    }
    return { ...this.sideWing }
  }

  getState() { return this.snapshot ? structuredClone(this.snapshot) : null }
  getPresentation() {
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
    this.immediateRevealPending = false
    this.pendingShowCursor = null
    this.hotkeyCursor = null
    if (this.sideWing.expanded) {
      this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: this.sideWing.mainWidth }
    }
    this.sideWingCollapseGraceUntil = 0
    this.sideWingSessionId += 1
    if (this.isWindowHealthy(this.window)) {
      // 保持 backgroundThrottling: false（隐藏态前端零动画/零定时器，0 CPU 占用），
      // 隐藏停泊后立即清空为干净轻量骨架帧，杜绝下次弹窗残留上一件物品旧残影。
      this.presentation?.park()
      this.displayGeneration = this.presentation?.generation || this.displayGeneration + 1
      this.snapshotVersion += 1
      if (this.rendererMounted) {
        try {
          this.window.webContents.send(
            'price-check-overlay-state',
            { status: 'idle', shortcut: this.lastShortcut || '' },
            { generation: null, version: this.snapshotVersion, sideWingSessionId: this.sideWingSessionId, reset: true }
          )
        } catch { /* 渲染进程已销毁时忽略重置帧发送 */ }
      }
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
    this.pendingShowCursor = null
    this.hotkeyCursor = null
    this.sideWing = { expanded: false, side: null, extraWidth: 0, mainWidth: null }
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
