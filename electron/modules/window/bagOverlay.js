/**
 * Purpose: 背包一键入库浮窗尺寸计算、多分辨率自适应定位与窗口生命周期控制器（纯几何函数无 Electron 顶层依赖，可在 Node 单测直接导入）。
 */
import { bagDisplay, observeStallWindow } from '../telemetry/stallMonitor.js'
import {
  POE_HUD_INVENTORY_GOLD_TOP,
  POE_HUD_INVENTORY_PANEL_LEFT_FROM_RIGHT,
  POE_HUD_REFERENCE_HEIGHT
} from '../../../shared/poeHudGeometry.js'
import {
  OverlayDragPassthroughController,
  getFixedOverlayDragBounds,
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects,
  rectIntersection,
  resolveGameBoundsInDip,
  resolveVisibleClampRect
} from './overlayDrag.js'
import { setWindowVisibilityImmediately } from './transitions.js'
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  loadAppRoute,
  lockWindowTitle
} from './createAppWindow.js'

export const BAG_OVERLAY_SIZE = Object.freeze({ width: 188, height: 64 })
export const BAG_OVERLAY_MAX_SIZE = Object.freeze({ width: 480, height: 120 })
// 左侧抓手列 + 外边距在 DIP 中的视觉缩进：使「自动入库」按钮本体左缘恰好对齐右侧道具面板左内缘与金币条左缘
export const BAG_OVERLAY_HANDLE_INSET = 34

export function normalizeBagOverlaySize(size, fallback = BAG_OVERLAY_SIZE) {
  const fallbackWidth = Math.max(BAG_OVERLAY_SIZE.width, Math.round(Number(fallback?.width) || BAG_OVERLAY_SIZE.width))
  const fallbackHeight = Math.max(BAG_OVERLAY_SIZE.height, Math.round(Number(fallback?.height) || BAG_OVERLAY_SIZE.height))
  const rawWidth = Number(size?.width)
  const rawHeight = Number(size?.height)
  return {
    width: Math.max(
      BAG_OVERLAY_SIZE.width,
      Math.min(BAG_OVERLAY_MAX_SIZE.width, Math.ceil(Number.isFinite(rawWidth) ? rawWidth : fallbackWidth))
    ),
    height: Math.max(
      BAG_OVERLAY_SIZE.height,
      Math.min(BAG_OVERLAY_MAX_SIZE.height, Math.ceil(Number.isFinite(rawHeight) ? rawHeight : fallbackHeight))
    )
  }
}

function normalizeSize(size) {
  return {
    width: Math.round(size.width),
    height: Math.round(size.height)
  }
}

function findMatchingDisplayForBounds(bounds, displays = []) {
  let bestDisplay = null
  let bestArea = 0
  for (const display of displays) {
    const workArea = display?.workArea || display?.bounds
    if (!workArea) continue
    const inter = rectIntersection(bounds, workArea)
    const area = inter ? inter.width * inter.height : 0
    if (area > bestArea) {
      bestArea = area
      bestDisplay = display
    }
  }
  return bestDisplay
}

function normalizeSavedPoint(savedBounds) {
  if (!savedBounds || typeof savedBounds !== 'object') return null
  if (savedBounds.x == null || savedBounds.y == null || typeof savedBounds.x === 'boolean' || typeof savedBounds.y === 'boolean') return null
  const x = Math.round(Number(savedBounds.x))
  const y = Math.round(Number(savedBounds.y))
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

export function getDefaultBagOverlayBounds(displays = [], size = BAG_OVERLAY_SIZE, options = {}) {
  const normalizedSize = normalizeSize(size)
  const { width, height } = normalizedSize
  const anchor = options?.anchor === 'right-center' ? 'right-center' : 'inventory'
  const gameDip = resolveGameBoundsInDip(options?.gameBounds, options?.coordinateApi)
  const primary = displays.find((display) => display?.primary) || displays[0]
  const fallbackWorkArea = primary?.workArea || primary?.bounds || { x: 0, y: 0, width: 1920, height: 1080 }
  const referenceRect = gameDip || fallbackWorkArea
  const clampRect = gameDip
    ? resolveVisibleClampRect(gameDip, displays, normalizedSize)
    : fallbackWorkArea

  let targetPoint
  if (anchor === 'right-center') {
    targetPoint = {
      x: Math.round(referenceRect.x + referenceRect.width - width - 24),
      y: Math.round(referenceRect.y + referenceRect.height / 2 - height / 2)
    }
  } else {
    const hudScale = referenceRect.height / POE_HUD_REFERENCE_HEIGHT
    targetPoint = {
      x: Math.round(referenceRect.x + referenceRect.width - Math.round(POE_HUD_INVENTORY_PANEL_LEFT_FROM_RIGHT * hudScale) - BAG_OVERLAY_HANDLE_INSET),
      y: Math.round(referenceRect.y + Math.round(POE_HUD_INVENTORY_GOLD_TOP * hudScale) - height)
    }
  }

  return getFixedOverlayDragBounds(targetPoint, clampRect, normalizedSize)
}

export function getBagOverlayBounds(savedBounds, displays = [], size = BAG_OVERLAY_SIZE, options = {}) {
  const normalizedSize = normalizeSize(size)
  const { width, height } = normalizedSize
  const savedPoint = normalizeSavedPoint(savedBounds)
  if (savedPoint) {
    const candidate = { x: savedPoint.x, y: savedPoint.y, width, height }
    const matchedDisplay = findMatchingDisplayForBounds(candidate, displays)
    if (matchedDisplay) {
      const workArea = matchedDisplay.workArea || matchedDisplay.bounds
      return getFixedOverlayDragBounds(savedPoint, workArea, normalizedSize)
    }
  }
  return getDefaultBagOverlayBounds(displays, normalizedSize, options)
}

export function getBagOverlayDragBounds(point, workArea, size = BAG_OVERLAY_SIZE) {
  return getFixedOverlayDragBounds(point, workArea, normalizeSize(size))
}

export function createBagOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy,
  commandLine = null
}) {
  let bagStashOverlayWindow = null
  let bagStashOverlaySnapshot = null
  let latestGameBounds = null
  let currentSize = { ...BAG_OVERLAY_SIZE }
  let appliedBounds = null
  let lastPublishedSnapshotKey = ''
  let interactiveRects = []
  let suppressMoveSave = false

  const passthrough = new OverlayDragPassthroughController({
    getWindow: () => bagStashOverlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds) => isPointInInteractiveRects(point, bounds, interactiveRects),
    onInteractiveChange: (interactive, window) => {
      window.webContents?.send?.('bag-stash-overlay-hover', Boolean(interactive))
    }
  })

  function getDisplays() {
    if (typeof screen?.getAllDisplays !== 'function') return []
    const primaryId = screen.getPrimaryDisplay?.()?.id
    return screen.getAllDisplays().map((display) => ({
      ...display,
      primary: display.id === primaryId
    }))
  }

  function getCoordinateApi() {
    if (process.platform !== 'win32') return null
    if (typeof screen?.screenToDipPoint !== 'function' && typeof screen?.screenToDipRect !== 'function') return null
    return {
      screenToDipPoint: typeof screen.screenToDipPoint === 'function' ? (point) => screen.screenToDipPoint(point) : null,
      dipToScreenPoint: typeof screen.dipToScreenPoint === 'function' ? (point) => screen.dipToScreenPoint(point) : null,
      screenToDipRect: typeof screen.screenToDipRect === 'function' ? (rect) => screen.screenToDipRect(null, rect) : null
    }
  }

  function resolveCurrentBounds(size = currentSize) {
    const displays = getDisplays()
    const saved = loadWindowState?.()?.bagStashOverlayBounds || null
    return getBagOverlayBounds(saved, displays, size, {
      gameBounds: latestGameBounds,
      coordinateApi: getCoordinateApi(),
      anchor: 'inventory'
    })
  }

  function applyProgrammaticBounds(window, nextBounds) {
    if (!window || window.isDestroyed() || !nextBounds) return
    // 以最近一次下发的逻辑 bounds 作为基线，避免 Windows 高分屏 getBounds() 1 DIP 舍入偏差导致每次 sync 重复 setBounds
    const reference = appliedBounds || window.getBounds()
    if (
      reference.x === nextBounds.x &&
      reference.y === nextBounds.y &&
      reference.width === nextBounds.width &&
      reference.height === nextBounds.height
    ) {
      if (!appliedBounds) appliedBounds = { ...nextBounds }
      return
    }
    suppressMoveSave = true
    try {
      window.setBounds(nextBounds, false)
      appliedBounds = { ...nextBounds }
    } finally {
      suppressMoveSave = false
    }
  }

  function syncWindowPosition() {
    if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
    if (passthrough.dragging) return
    const saved = normalizeSavedPoint(loadWindowState?.()?.bagStashOverlayBounds)
    if (!saved) {
      applyProgrammaticBounds(bagStashOverlayWindow, resolveCurrentBounds(currentSize))
      return
    }
    // 已有自定义坐标时，仅在当前窗口越界或脱离可见屏幕工作区时钳制回安全区，不改写用户保存的偏好
    const current = appliedBounds || bagStashOverlayWindow.getBounds()
    const displays = getDisplays()
    const clamped = getBagOverlayBounds({ x: current.x, y: current.y }, displays, currentSize, {
      gameBounds: latestGameBounds,
      coordinateApi: getCoordinateApi(),
      anchor: 'inventory'
    })
    applyProgrammaticBounds(bagStashOverlayWindow, clamped)
  }

  function canUsePassthrough(window = bagStashOverlayWindow) {
    return Boolean(
      window &&
      !window.isDestroyed() &&
      typeof window.setIgnoreMouseEvents === 'function' &&
      typeof screen?.getCursorScreenPoint === 'function'
    )
  }

  function showBagOverlayWindow(window = bagStashOverlayWindow) {
    if (!window || window.isDestroyed()) return
    // 先在隐藏态预同步穿透属性，避免 showInactive 后再改写 WS_EX_TRANSPARENT 引发 DWM 二次重绘闪烁
    if (canUsePassthrough(window)) passthrough.sync()
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(window, true, commandLine)
    } else {
      window.setAlwaysOnTop?.(true, 'screen-saver')
      window.showInactive()
    }
  }

  function hideBagOverlayWindow(window = bagStashOverlayWindow) {
    if (!window || window.isDestroyed()) return
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(window, false, commandLine)
    } else {
      window.hide()
    }
  }

  function publishBagStashOverlayState({ force = false } = {}) {
    if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed() || !bagStashOverlaySnapshot) return
    const key = JSON.stringify(bagStashOverlaySnapshot)
    if (!force && key === lastPublishedSnapshotKey) return
    lastPublishedSnapshotKey = key
    bagStashOverlayWindow.webContents.send('bag-stash-overlay-state', bagStashOverlaySnapshot)
  }

  function createBagStashOverlayWindow(initialSnapshot = null, options = {}) {
    const publish = options?.publish !== false
    if (initialSnapshot) bagStashOverlaySnapshot = initialSnapshot
    if (options && Object.hasOwn(options, 'gameBounds')) latestGameBounds = options.gameBounds || null
    if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed()) {
      if (publish) {
        syncWindowPosition()
        publishBagStashOverlayState()
      }
      return bagStashOverlayWindow
    }

    const bounds = resolveCurrentBounds(currentSize)
    bagStashOverlayWindow = new BrowserWindow(createOverlayWindowOptions({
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
    }, { title: WINDOW_TITLES.BAG_STASH_OVERLAY }))
    appliedBounds = { ...bounds }
    lastPublishedSnapshotKey = ''
    lockWindowTitle(bagStashOverlayWindow, WINDOW_TITLES.BAG_STASH_OVERLAY)
    installExternalLinkPolicy(bagStashOverlayWindow.webContents, () => {})
    bagStashOverlayWindow.setAlwaysOnTop(true, 'screen-saver')
    bagStashOverlayWindow.setContentProtection?.(true)
    observeStallWindow(bagStashOverlayWindow, true)
    loadAppRoute(bagStashOverlayWindow, { hash: '/bag-stash-overlay' })

    bagStashOverlayWindow.webContents.once('did-finish-load', () => {
      if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
      syncWindowPosition()
      publishBagStashOverlayState({ force: true })
      if (bagStashOverlaySnapshot?.visible) {
        if (!bagStashOverlayWindow.isVisible()) {
          showBagOverlayWindow(bagStashOverlayWindow)
        }
        if (canUsePassthrough()) passthrough.start()
      } else {
        passthrough.stop()
        if (bagStashOverlayWindow.isVisible()) hideBagOverlayWindow(bagStashOverlayWindow)
      }
    })

    let saveTimer
    bagStashOverlayWindow.on('move', () => {
      if (suppressMoveSave) return
      if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed() && appliedBounds) {
        const { x, y } = bagStashOverlayWindow.getBounds()
        appliedBounds = { ...appliedBounds, x, y }
      }
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
        const { x, y } = bagStashOverlayWindow.getBounds()
        saveWindowState({ bagStashOverlayBounds: { x, y } })
      }, 250)
    })
    bagStashOverlayWindow.on('closed', () => {
      clearTimeout(saveTimer)
      passthrough.stop()
      interactiveRects = []
      currentSize = { ...BAG_OVERLAY_SIZE }
      appliedBounds = null
      lastPublishedSnapshotKey = ''
      bagStashOverlayWindow = null
    })
    return bagStashOverlayWindow
  }

  function updateBagStashOverlay(snapshot, options = {}) {
    bagStashOverlaySnapshot = snapshot ? { ...snapshot } : null
    if (options && Object.hasOwn(options, 'gameBounds')) latestGameBounds = options.gameBounds || null
    bagDisplay(snapshot?.visible)
    if (!snapshot) return false
    if ((!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) && !snapshot.visible) {
      return true
    }
    const overlay = createBagStashOverlayWindow(snapshot, { ...options, publish: false })
    if (overlay.webContents.isLoadingMainFrame()) return true
    syncWindowPosition()
    publishBagStashOverlayState()
    if (snapshot.visible) {
      if (!overlay.isVisible()) {
        if (typeof showBagOverlayWindow === 'function') {
          showBagOverlayWindow(overlay)
        } else {
          overlay.setAlwaysOnTop?.(true, 'screen-saver')
          overlay.showInactive()
        }
      }
      if (typeof canUsePassthrough === 'function' && typeof passthrough !== 'undefined' && canUsePassthrough(overlay)) {
        passthrough.start()
      }
    } else {
      if (typeof passthrough !== 'undefined') passthrough.stop()
      if (overlay.isVisible()) {
        if (typeof hideBagOverlayWindow === 'function') {
          hideBagOverlayWindow(overlay)
        } else {
          overlay.hide()
        }
      }
    }
    return true
  }

  function resizeBagStashOverlay(size) {
    const next = normalizeBagOverlaySize(size, currentSize)
    const sizeChanged = next.width !== currentSize.width || next.height !== currentSize.height
    currentSize = next
    if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return next
    if (!sizeChanged && appliedBounds && appliedBounds.width === next.width && appliedBounds.height === next.height) {
      return next
    }
    const current = appliedBounds || bagStashOverlayWindow.getBounds()
    if (!sizeChanged && current.width === next.width && current.height === next.height) {
      appliedBounds = { x: current.x, y: current.y, width: next.width, height: next.height }
      return next
    }
    const saved = normalizeSavedPoint(loadWindowState?.()?.bagStashOverlayBounds)
    let nextBounds
    if (!saved) {
      nextBounds = resolveCurrentBounds(next)
    } else {
      const workArea = typeof screen?.getDisplayNearestPoint === 'function'
        ? screen.getDisplayNearestPoint({ x: current.x, y: current.y })?.workArea
        : null
      nextBounds = workArea
        ? getBagOverlayDragBounds({ x: current.x, y: current.y }, workArea, next)
        : { x: current.x, y: current.y, width: next.width, height: next.height }
    }
    applyProgrammaticBounds(bagStashOverlayWindow, nextBounds)
    if (canUsePassthrough() && bagStashOverlayWindow.isVisible()) passthrough.sync()
    return next
  }

  function getBagStashOverlaySize() {
    return { ...currentSize }
  }

  function setBagStashOverlayDragging(dragging) {
    if (canUsePassthrough()) passthrough.setDragging(dragging)
  }

  function setBagStashOverlayInteractiveRects(rects) {
    const next = normalizeInteractiveRects(rects)
    if (interactiveRectsEqual(interactiveRects, next)) return false
    interactiveRects = next
    if (canUsePassthrough() && bagStashOverlayWindow?.isVisible?.()) {
      const prevIgnoring = passthrough.ignoring
      passthrough.sync()
      if (prevIgnoring === false && passthrough.ignoring === false) {
        bagStashOverlayWindow.webContents?.send?.('bag-stash-overlay-hover', true)
      }
    }
    return true
  }

  function getBagStashOverlayWindow() {
    return bagStashOverlayWindow
  }

  function closeBagStashOverlayWindow() {
    passthrough.stop()
    bagStashOverlaySnapshot = null
    latestGameBounds = null
    interactiveRects = []
    currentSize = { ...BAG_OVERLAY_SIZE }
    appliedBounds = null
    lastPublishedSnapshotKey = ''
    if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed()) bagStashOverlayWindow.close()
    bagStashOverlayWindow = null
  }

  return {
    createBagStashOverlayWindow,
    updateBagStashOverlay,
    resizeBagStashOverlay,
    getBagStashOverlaySize,
    setBagStashOverlayDragging,
    setBagStashOverlayInteractiveRects,
    getBagStashOverlayWindow,
    closeBagStashOverlayWindow
  }
}
