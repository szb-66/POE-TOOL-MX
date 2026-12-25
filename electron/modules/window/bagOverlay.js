/**
 * Purpose: 背包一键入库浮窗尺寸计算与窗口生命周期控制器（纯几何函数无 Electron 顶层依赖，可在 Node 单测直接导入）。
 */
import {
  OverlayDragPassthroughController,
  getFixedOverlayDragBounds,
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects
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

function intersectsWorkArea(bounds, workArea) {
  return bounds.x + bounds.width > workArea.x &&
    bounds.x < workArea.x + workArea.width &&
    bounds.y + bounds.height > workArea.y &&
    bounds.y < workArea.y + workArea.height
}

export function getBagOverlayBounds(savedBounds, displays, size = BAG_OVERLAY_SIZE) {
  const { width, height } = normalizeSize(size)
  const normalizedSaved = savedBounds && {
    x: Math.round(Number(savedBounds.x)),
    y: Math.round(Number(savedBounds.y)),
    width,
    height
  }
  if (normalizedSaved && Number.isFinite(normalizedSaved.x) && Number.isFinite(normalizedSaved.y) &&
      displays.some((display) => intersectsWorkArea(normalizedSaved, display.workArea))) {
    return normalizedSaved
  }

  const primary = displays.find((display) => display.primary) || displays[0]
  const workArea = primary?.workArea || { x: 0, y: 0, width: 1920, height: 1080 }
  return {
    x: Math.round(workArea.x + workArea.width - width - 24),
    y: Math.round(workArea.y + workArea.height / 2 - height / 2),
    width,
    height
  }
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
  let currentSize = { ...BAG_OVERLAY_SIZE }
  let appliedBounds = null
  let lastPublishedSnapshotKey = ''
  let interactiveRects = []

  const passthrough = new OverlayDragPassthroughController({
    getWindow: () => bagStashOverlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds) => isPointInInteractiveRects(point, bounds, interactiveRects)
  })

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

  function createBagStashOverlayWindow(initialSnapshot = null, { publish = true } = {}) {
    if (initialSnapshot) bagStashOverlaySnapshot = initialSnapshot
    if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed()) {
      if (publish) publishBagStashOverlayState()
      return bagStashOverlayWindow
    }

    const displays = screen.getAllDisplays().map((display) => ({
      ...display,
      primary: display.id === screen.getPrimaryDisplay().id
    }))
    const bounds = getBagOverlayBounds(loadWindowState().bagStashOverlayBounds, displays, currentSize)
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
    loadAppRoute(bagStashOverlayWindow, { hash: '/bag-stash-overlay' })

    bagStashOverlayWindow.webContents.once('did-finish-load', () => {
      if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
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

  function updateBagStashOverlay(snapshot) {
    bagStashOverlaySnapshot = snapshot ? { ...snapshot } : null
    if (!snapshot) return false
    if ((!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) && !snapshot.visible) {
      return true
    }
    const overlay = createBagStashOverlayWindow(snapshot, { publish: false })
    if (overlay.webContents.isLoadingMainFrame()) return true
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
    const current = bagStashOverlayWindow.getBounds()
    if (!sizeChanged && current.width === next.width && current.height === next.height) {
      appliedBounds = { x: current.x, y: current.y, width: next.width, height: next.height }
      return next
    }
    const workArea = typeof screen?.getDisplayNearestPoint === 'function'
      ? screen.getDisplayNearestPoint({ x: current.x, y: current.y })?.workArea
      : null
    const nextBounds = workArea
      ? getBagOverlayDragBounds({ x: current.x, y: current.y }, workArea, next)
      : { x: current.x, y: current.y, width: next.width, height: next.height }
    const reference = appliedBounds || current
    if (
      reference.x !== nextBounds.x ||
      reference.y !== nextBounds.y ||
      reference.width !== nextBounds.width ||
      reference.height !== nextBounds.height
    ) {
      bagStashOverlayWindow.setBounds(nextBounds, false)
      appliedBounds = { ...nextBounds }
    }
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
    if (canUsePassthrough() && bagStashOverlayWindow?.isVisible?.()) passthrough.sync()
    return true
  }

  function getBagStashOverlayWindow() {
    return bagStashOverlayWindow
  }

  function closeBagStashOverlayWindow() {
    passthrough.stop()
    bagStashOverlaySnapshot = null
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
