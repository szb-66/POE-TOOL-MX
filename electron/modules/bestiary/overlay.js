/**
 * Purpose: 魔物园自动取件独立原生风格悬浮按钮控制器（纯几何函数无 Electron 顶层依赖，可在 Node 单测直接导入）。
 * 特性：
 * - 按游戏客户区分辨率等比归一化默认定位到猎魔笔记底部右半下方空位（图 3 红框区），支持 1080p/2K/4K/超宽屏；
 * - 拖拽后持久化记忆位置并支持恢复默认位置，带多屏防出屏钳制；
 * - 隐藏态预同步鼠标穿透属性 + 渲染层水合门控，彻底消除显隐双闪；
 * - 透明缝隙穿透（禁用 forward: true，绝不挂载 WH_MOUSE_LL），鼠标悬停时通知渲染层显现抓手；
 * - 不抢游戏焦点（focusable: false + showInactive）。
 */
import { normalizeBestiaryMode } from '../../../shared/bestiaryConfig.js'
import {
  POE_HUD_BESTIARY_OVERLAY_BOX,
  POE_HUD_REFERENCE_HEIGHT,
  normalizeGameClientRect
} from '../../../shared/poeHudGeometry.js'
import {
  OverlayDragPassthroughController,
  OverlayDragSession,
  getFixedOverlayDragBounds,
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects
} from '../window/overlayDrag.js'
import { setWindowVisibilityImmediately } from '../window/transitions.js'
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  loadAppRoute,
  lockWindowTitle
} from '../window/createAppWindow.js'

export const BESTIARY_OVERLAY_SIZE = Object.freeze({ width: 352, height: 72 })
export const BESTIARY_OVERLAY_MAX_SIZE = Object.freeze({ width: 640, height: 152 })
// 左侧隐藏抓手列 + 左内边距/间距与右侧呼吸光晕内边距（DIP），使并排控制条本体居中对齐图 3 红框正中
export const BESTIARY_OVERLAY_HANDLE_INSET = 40
export const BESTIARY_OVERLAY_RIGHT_PADDING = 14

export function normalizeBestiaryOverlaySize(size, fallback = BESTIARY_OVERLAY_SIZE) {
  const fallbackWidth = Math.max(
    BESTIARY_OVERLAY_SIZE.width,
    Math.round(Number(fallback?.width) || BESTIARY_OVERLAY_SIZE.width)
  )
  const fallbackHeight = Math.max(
    BESTIARY_OVERLAY_SIZE.height,
    Math.round(Number(fallback?.height) || BESTIARY_OVERLAY_SIZE.height)
  )
  const rawWidth = Number(size?.width)
  const rawHeight = Number(size?.height)
  return {
    width: Math.max(
      BESTIARY_OVERLAY_SIZE.width,
      Math.min(BESTIARY_OVERLAY_MAX_SIZE.width, Math.ceil(Number.isFinite(rawWidth) ? rawWidth : fallbackWidth))
    ),
    height: Math.max(
      BESTIARY_OVERLAY_SIZE.height,
      Math.min(BESTIARY_OVERLAY_MAX_SIZE.height, Math.ceil(Number.isFinite(rawHeight) ? rawHeight : fallbackHeight))
    )
  }
}

function normalizeSize(size) {
  return {
    width: Math.max(1, Math.round(Number(size?.width) || BESTIARY_OVERLAY_SIZE.width)),
    height: Math.max(1, Math.round(Number(size?.height) || BESTIARY_OVERLAY_SIZE.height))
  }
}

function rectIntersection(a, b) {
  if (!a || !b) return null
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function normalizeSavedPoint(savedBounds) {
  if (!savedBounds || typeof savedBounds !== 'object') return null
  if (savedBounds.x == null || savedBounds.y == null || typeof savedBounds.x === 'boolean' || typeof savedBounds.y === 'boolean') return null
  const x = Math.round(Number(savedBounds.x))
  const y = Math.round(Number(savedBounds.y))
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

export function resolveBestiaryGameBoundsInDip(gameBounds, coordinateApi = null) {
  const client = normalizeGameClientRect(gameBounds)
  if (!client) return null
  if (typeof coordinateApi?.screenToDipRect === 'function') {
    try {
      const converted = coordinateApi.screenToDipRect(null, {
        x: client.left,
        y: client.top,
        width: client.width,
        height: client.height
      })
      if (converted && Number.isFinite(converted.x) && Number.isFinite(converted.y) && converted.width > 0 && converted.height > 0) {
        return {
          x: Math.round(converted.x),
          y: Math.round(converted.y),
          width: Math.round(converted.width),
          height: Math.round(converted.height)
        }
      }
    } catch {
      /* 回退到按显示器缩放比例换算 */
    }
  }
  if (typeof coordinateApi?.screenToDipPoint === 'function') {
    try {
      const tl = coordinateApi.screenToDipPoint({ x: client.left, y: client.top })
      const br = coordinateApi.screenToDipPoint({ x: client.right, y: client.bottom })
      if (tl && br && br.x > tl.x && br.y > tl.y) {
        return {
          x: Math.round(tl.x),
          y: Math.round(tl.y),
          width: Math.round(br.x - tl.x),
          height: Math.round(br.y - tl.y)
        }
      }
    } catch {
      /* 忽略并回退 */
    }
  }
  return {
    x: client.left,
    y: client.top,
    width: client.width,
    height: client.height
  }
}

function findBestDisplayForRect(rect, displays = []) {
  let best = null
  let bestArea = 0
  for (const display of displays) {
    const areaRect = display?.workArea || display?.bounds
    if (!areaRect) continue
    const inter = rectIntersection(rect, areaRect)
    const area = inter ? inter.width * inter.height : 0
    if (area > bestArea) {
      bestArea = area
      best = display
    }
  }
  return best || displays.find(d => d?.primary) || displays[0] || null
}

function resolveClampRect(referenceRect, displays = [], size = BESTIARY_OVERLAY_SIZE) {
  const display = findBestDisplayForRect(referenceRect, displays)
  const fallback = { x: 0, y: 0, width: 1920, height: 1080 }
  if (!display) return fallback
  const workArea = display.workArea || display.bounds || fallback
  const fullBounds = display.bounds || workArea
  const coversBeyondWorkArea = Boolean(
    referenceRect &&
    (referenceRect.y + referenceRect.height > workArea.y + workArea.height || referenceRect.y < workArea.y)
  )
  const screenRect = coversBeyondWorkArea ? fullBounds : workArea
  if (!referenceRect) return screenRect
  const inter = rectIntersection(referenceRect, screenRect)
  if (inter && inter.width >= Math.min(size.width, screenRect.width) && inter.height >= Math.min(size.height, screenRect.height)) {
    return inter
  }
  return screenRect
}

/**
 * 计算魔物园悬浮按钮默认坐标：对齐图 3 红框（猎魔笔记底部右半下方空位）中心，并做多屏防出屏钳制。
 */
export function getDefaultBestiaryOverlayBounds(displays = [], size = BESTIARY_OVERLAY_SIZE, options = {}) {
  const normalizedSize = normalizeSize(size)
  const { width, height } = normalizedSize
  const gameDip = resolveBestiaryGameBoundsInDip(options?.gameBounds, options?.coordinateApi)
  const primary = displays.find(display => display?.primary) || displays[0]
  const fallbackWorkArea = primary?.workArea || primary?.bounds || { x: 0, y: 0, width: 1920, height: 1080 }
  const referenceRect = gameDip || fallbackWorkArea
  const clampRect = resolveClampRect(gameDip, displays, normalizedSize)
  const hudScale = referenceRect.height / POE_HUD_REFERENCE_HEIGHT

  // 按钮视觉本体宽 = width - HANDLE_INSET - RIGHT_PADDING，使按钮本体中心精确落在图 3 红框正中
  const buttonBodyWidth = Math.max(80, width - BESTIARY_OVERLAY_HANDLE_INSET - BESTIARY_OVERLAY_RIGHT_PADDING)
  const anchorCenterX = referenceRect.x + POE_HUD_BESTIARY_OVERLAY_BOX.centerX * hudScale
  const anchorCenterY = referenceRect.y + POE_HUD_BESTIARY_OVERLAY_BOX.centerY * hudScale
  const targetPoint = {
    x: Math.round(anchorCenterX - buttonBodyWidth / 2 - BESTIARY_OVERLAY_HANDLE_INSET),
    y: Math.round(anchorCenterY - height / 2)
  }
  return getFixedOverlayDragBounds(targetPoint, clampRect, normalizedSize)
}

export function getBestiaryOverlayBounds(savedBounds, displays = [], size = BESTIARY_OVERLAY_SIZE, options = {}) {
  const normalizedSize = normalizeSize(size)
  const savedPoint = normalizeSavedPoint(savedBounds)
  if (savedPoint) {
    const candidate = { ...savedPoint, ...normalizedSize }
    const matched = findBestDisplayForRect(candidate, displays)
    const inter = matched ? rectIntersection(candidate, matched.workArea || matched.bounds) : null
    if (inter && inter.width >= Math.min(48, normalizedSize.width) && inter.height >= Math.min(24, normalizedSize.height)) {
      return getFixedOverlayDragBounds(savedPoint, matched.bounds || matched.workArea, normalizedSize)
    }
  }
  return getDefaultBestiaryOverlayBounds(displays, normalizedSize, options)
}

export class BestiaryControlOverlay {
  constructor({
    BrowserWindow,
    screen,
    loadWindowState,
    saveWindowState,
    installExternalLinkPolicy,
    interfaceDetection,
    automationLock,
    commandLine = null
  }) {
    this.BrowserWindow = BrowserWindow
    this.screen = screen
    this.loadWindowState = loadWindowState
    this.saveWindowState = saveWindowState
    this.installExternalLinkPolicy = installExternalLinkPolicy
    this.interfaceDetection = interfaceDetection
    this.automationLock = automationLock
    this.commandLine = commandLine
    this.manager = null
    this.window = null
    this.currentSize = { ...BESTIARY_OVERLAY_SIZE }
    this.appliedBounds = null
    this.lastPublishedSnapshotKey = ''
    this.snapshot = null
    this.interactiveRects = []
    this.dragSession = new OverlayDragSession()
    this.dragMoved = false
    this.saveTimer = null
    this.detection = interfaceDetection?.getState?.() || {}

    this.passthrough = new OverlayDragPassthroughController({
      getWindow: () => this.window,
      getCursorPoint: () => this.screen.getCursorScreenPoint(),
      isPointInHandle: (point, bounds) => isPointInInteractiveRects(point, bounds, this.interactiveRects),
      onInteractiveChange: (interactive, win) => {
        try {
          if (win && !win.isDestroyed()) {
            win.webContents.send('bestiary-overlay-hover', Boolean(interactive))
          }
        } catch {
          /* 窗口销毁中忽略 */
        }
      }
    })

    this.disposeDetection = interfaceDetection?.subscribe(state => {
      this.detection = state || {}
      this.sync()
    })
    this.disposeLock = automationLock?.subscribe(() => this.sync())
  }

  attachManager(manager) {
    this.manager = manager
    this.sync()
  }

  canUsePassthrough(win = this.window) {
    return Boolean(
      win &&
      !win.isDestroyed() &&
      typeof win.setIgnoreMouseEvents === 'function' &&
      typeof this.screen?.getCursorScreenPoint === 'function'
    )
  }

  displays() {
    const primaryId = this.screen.getPrimaryDisplay?.()?.id
    return (this.screen.getAllDisplays?.() || []).map(display => ({
      ...display,
      primary: display.id === primaryId
    }))
  }

  computeState() {
    const enabled = Boolean(this.manager?.runtime?.enabled)
    const status = this.manager?.getStatus?.() || {
      status: 'idle',
      mode: 'withdraw',
      withdrawnCount: 0,
      droppedCount: 0,
      emptySlotsCount: 0,
      remainingSlots: 0,
      reason: ''
    }
    const running = status.status === 'running'
    const activeMode = normalizeBestiaryMode(status.mode)
    const foreground = Boolean(this.detection?.foreground)
    const detected = Boolean(this.detection?.bestiaryDetected)
    const inventoryOpen = Boolean(this.detection?.bestiaryInventoryReady || this.detection?.inventoryReady)
    const lock = this.automationLock?.getState?.() || { locked: false, owner: '' }
    const occupiedByOther = lock.locked && lock.owner !== '魔物园自动取件'
    const withdrawConfig = this.manager?.getConfigurationAvailability?.(undefined, { mode: 'withdraw' })
      || { ready: false, reason: '请先校准 12×5 背包区域' }
    const dropAllConfig = this.manager?.getConfigurationAvailability?.(undefined, { mode: 'drop-all' })
      || { ready: true, reason: '' }
    // 只要猎魔笔记打开即显示并排悬浮控制条：
    // - 「全部丢弃」不依赖背包校准或打开背包，检测到猎魔笔记即可直接使用；
    // - 「取出魔物」依赖背包校准与右侧道具背包开启，未就绪时自动置灰并提示原因，绝不误点扔地上。
    const visible = Boolean(enabled && foreground && (detected || running))
    const withdrawRunning = running && activeMode === 'withdraw'
    const dropAllRunning = running && activeMode === 'drop-all'

    const withdrawDisabled = !withdrawRunning && (
      running || !withdrawConfig.ready || !inventoryOpen || occupiedByOther
    )
    const withdrawDisabledReason = withdrawRunning
      ? ''
      : running
        ? '全部丢弃正在运行，请先停止'
        : occupiedByOther
          ? `${lock.owner}正在运行`
          : (!withdrawConfig.ready
            ? withdrawConfig.reason
            : (!inventoryOpen ? '未检测到右侧道具背包开启，请先按 I 打开背包后再试' : ''))

    const dropAllDisabled = !dropAllRunning && (
      running || !dropAllConfig.ready || occupiedByOther
    )
    const dropAllDisabledReason = dropAllRunning
      ? ''
      : running
        ? '自动取件正在运行，请先停止'
        : occupiedByOther
          ? `${lock.owner}正在运行`
          : (!dropAllConfig.ready ? dropAllConfig.reason : '')

    return {
      visible,
      enabled,
      detected,
      inventoryOpen,
      foreground,
      running,
      activeMode,
      withdrawRunning,
      dropAllRunning,
      disabled: withdrawDisabled,
      disabledReason: withdrawDisabledReason,
      withdrawDisabled,
      withdrawDisabledReason,
      dropAllDisabled,
      dropAllDisabledReason,
      label: withdrawRunning ? '取出中' : '取出魔物',
      dropAllLabel: dropAllRunning ? '停止丢弃' : '全部丢弃',
      withdrawnCount: Number(status.withdrawnCount || 0),
      droppedCount: Number(status.droppedCount ?? (activeMode === 'drop-all' ? status.withdrawnCount : 0) ?? 0),
      emptySlotsCount: Number(status.emptySlotsCount || 0),
      lastStatus: String(status.status || 'idle'),
      lastReason: String(status.reason || '')
    }
  }

  getState() {
    return this.snapshot ? { ...this.snapshot } : this.computeState()
  }

  showWindow(win = this.window) {
    if (!win || win.isDestroyed()) return
    // 先在隐藏态预同步穿透属性，避免 showInactive 后再改写 WS_EX_TRANSPARENT 引发 DWM 双闪
    if (this.canUsePassthrough(win)) this.passthrough.sync()
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(win, true, this.commandLine)
    } else {
      win.setAlwaysOnTop?.(true, 'screen-saver')
      win.showInactive()
    }
  }

  hideWindow(win = this.window) {
    if (!win || win.isDestroyed()) return
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(win, false, this.commandLine)
    } else {
      win.hide()
    }
  }

  publishState({ force = false } = {}) {
    if (!this.window || this.window.isDestroyed() || !this.snapshot) return
    const key = JSON.stringify(this.snapshot)
    if (!force && key === this.lastPublishedSnapshotKey) return
    this.lastPublishedSnapshotKey = key
    this.window.webContents.send('bestiary-overlay-state', this.snapshot)
  }

  applyBounds(bounds) {
    if (!this.window || this.window.isDestroyed() || !bounds) return
    const next = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    }
    if (
      this.appliedBounds &&
      this.appliedBounds.x === next.x &&
      this.appliedBounds.y === next.y &&
      this.appliedBounds.width === next.width &&
      this.appliedBounds.height === next.height
    ) {
      return
    }
    this.appliedBounds = next
    this.window.setBounds(next)
  }

  resolveTargetBounds() {
    const savedBounds = this.loadWindowState?.()?.bestiaryOverlayBounds || null
    return getBestiaryOverlayBounds(savedBounds, this.displays(), this.currentSize, {
      gameBounds: this.detection?.gameBounds || null,
      coordinateApi: this.screen
    })
  }

  ensureWindow(initialSnapshot) {
    if (initialSnapshot) this.snapshot = initialSnapshot
    if (this.window && !this.window.isDestroyed()) return this.window

    const bounds = this.resolveTargetBounds()

    const win = new this.BrowserWindow(createOverlayWindowOptions({
      ...bounds,
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: true,
      show: false,
      hasShadow: false,
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH)
    }, { title: WINDOW_TITLES.BESTIARY_CONTROL_OVERLAY }))

    this.window = win
    this.appliedBounds = { ...bounds }
    this.lastPublishedSnapshotKey = ''
    lockWindowTitle(win, WINDOW_TITLES.BESTIARY_CONTROL_OVERLAY)
    this.installExternalLinkPolicy?.(win.webContents, () => {})
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setContentProtection?.(true)
    loadAppRoute(win, { hash: '/bestiary-control-overlay' })

    win.webContents.once('did-finish-load', () => {
      if (!this.window || this.window.isDestroyed() || this.window !== win) return
      if (!this.dragSession.active) {
        this.applyBounds(this.resolveTargetBounds())
      }
      this.publishState({ force: true })
      if (this.snapshot?.visible) {
        if (!win.isVisible()) this.showWindow(win)
        if (this.canUsePassthrough(win)) this.passthrough.start()
      } else {
        this.passthrough.stop()
        if (win.isVisible()) this.hideWindow(win)
      }
    })

    win.on('closed', () => {
      clearTimeout(this.saveTimer)
      this.passthrough.stop()
      this.interactiveRects = []
      this.currentSize = { ...BESTIARY_OVERLAY_SIZE }
      this.appliedBounds = null
      this.lastPublishedSnapshotKey = ''
      this.window = null
    })

    return win
  }

  sync() {
    const next = this.computeState()
    this.snapshot = next
    if ((!this.window || this.window.isDestroyed()) && !next.visible) {
      return next
    }
    const win = this.ensureWindow(next)
    if (!this.dragSession.active) {
      this.applyBounds(this.resolveTargetBounds())
    }
    if (win.webContents.isLoadingMainFrame()) return next
    this.publishState()
    if (next.visible) {
      if (!win.isVisible()) this.showWindow(win)
      if (this.canUsePassthrough(win)) this.passthrough.start()
    } else {
      this.passthrough.stop()
      if (win.isVisible()) this.hideWindow(win)
    }
    return next
  }

  handleResize(senderId, size) {
    if (!this.window || this.window.isDestroyed() || this.window.webContents.id !== senderId) return false
    const next = normalizeBestiaryOverlaySize(size, this.currentSize)
    if (next.width === this.currentSize.width && next.height === this.currentSize.height) return false
    this.currentSize = next
    const saved = this.loadWindowState?.()?.bestiaryOverlayBounds || null
    const bounds = saved
      ? getBestiaryOverlayBounds(saved, this.displays(), this.currentSize, {
          gameBounds: this.detection?.gameBounds || null,
          coordinateApi: this.screen
        })
      : getDefaultBestiaryOverlayBounds(this.displays(), this.currentSize, {
          gameBounds: this.detection?.gameBounds || null,
          coordinateApi: this.screen
        })
    this.applyBounds(bounds)
    return true
  }

  handleInteractiveRects(senderId, rects) {
    if (!this.window || this.window.isDestroyed() || this.window.webContents.id !== senderId) return false
    const next = normalizeInteractiveRects(rects)
    if (interactiveRectsEqual(this.interactiveRects, next)) return false
    this.interactiveRects = next
    if (this.canUsePassthrough() && this.window.isVisible()) this.passthrough.sync()
    return true
  }

  handleMove(senderId, message = {}) {
    if (!this.window || this.window.isDestroyed() || this.window.webContents.id !== senderId) return false
    const action = message?.phase || message?.action
    if (action === 'start') {
      this.dragMoved = false
      const started = this.dragSession.begin(senderId, message, this.window.getBounds())
      if (started) this.passthrough.setDragging(true)
      return started
    }
    if (action === 'move') {
      const target = this.dragSession.move(senderId, message)
      if (!target) return false
      const display = this.screen.getDisplayNearestPoint?.({ x: Math.round(target.x), y: Math.round(target.y) }) ||
        this.screen.getPrimaryDisplay?.()
      const clampArea = display?.bounds || display?.workArea || { x: 0, y: 0, width: 1920, height: 1080 }
      const clamped = getFixedOverlayDragBounds(target, clampArea, this.currentSize)
      this.dragMoved = true
      this.applyBounds(clamped)
      return true
    }
    if (action === 'end') {
      const ended = this.dragSession.end(senderId)
      this.passthrough.setDragging(false)
      if (ended && this.dragMoved && this.window && !this.window.isDestroyed()) {
        const { x, y } = this.window.getBounds()
        this.saveWindowState?.({ bestiaryOverlayBounds: { x, y } })
      }
      this.dragMoved = false
      return ended
    }
    return false
  }

  resetPosition() {
    this.saveWindowState?.({ bestiaryOverlayBounds: null })
    if (this.window && !this.window.isDestroyed()) {
      const defaultBounds = getDefaultBestiaryOverlayBounds(this.displays(), this.currentSize, {
        gameBounds: this.detection?.gameBounds || null,
        coordinateApi: this.screen
      })
      this.applyBounds(defaultBounds)
    }
    return { success: true }
  }

  close() {
    clearTimeout(this.saveTimer)
    this.passthrough.stop()
    if (this.window && !this.window.isDestroyed()) {
      this.window.destroy()
    }
    this.window = null
  }

  cleanup() {
    this.disposeDetection?.()
    this.disposeDetection = null
    this.disposeLock?.()
    this.disposeLock = null
    this.close()
  }
}
