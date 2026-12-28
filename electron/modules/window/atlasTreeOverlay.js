/**
 * Purpose: 异界天赋盘纯只读迷你悬浮参考窗（AtlasTreeOverlay）窗口管理、位置/尺寸/透明度持久化与顶栏自动解穿透控制。
 * 严格遵循纯展示规范：绝不挂载 forward:true 全局低级鼠标钩子，通过 OverlayDragPassthroughController
 * 在开启点击穿透时仅对顶栏控制条区域自动恢复交互，确保用户随时可点按钮退出穿透或关闭浮窗。
 */
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  destroyWindowIfAlive,
  loadAppRoute,
  lockWindowTitle
} from './createAppWindow.js'
import {
  OverlayDragPassthroughController,
  getFixedOverlayDragBounds
} from './overlayDrag.js'

const DEFAULT_WIDTH = 460
const DEFAULT_HEIGHT = 360
const MIN_WIDTH = 320
const MIN_HEIGHT = 260
const MAX_WIDTH = 1200
const MAX_HEIGHT = 960
const HEADER_INTERACTIVE_HEIGHT = 38
const DEFAULT_OPACITY = 92
const MIN_OPACITY = 40
const MAX_OPACITY = 100

function clampOpacity(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_OPACITY
  return Math.max(MIN_OPACITY, Math.min(MAX_OPACITY, Math.round(num)))
}

function clampDimension(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

export function createAtlasTreeOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy,
  getMainWindow = null
}) {
  let overlayWindow = null
  let currentSnapshot = null
  let currentOpacity = DEFAULT_OPACITY
  let clickThrough = false
  let currentSize = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }

  const passthroughController = new OverlayDragPassthroughController({
    getWindow: () => overlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds) => {
      if (!clickThrough || !overlayWindow || overlayWindow.isDestroyed() || !overlayWindow.isVisible?.()) {
        return true
      }
      if (!point || !bounds) return false
      return (
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + HEADER_INTERACTIVE_HEIGHT
      )
    }
  })

  function getStatusPayload() {
    return {
      open: Boolean(overlayWindow && !overlayWindow.isDestroyed()),
      opacity: currentOpacity,
      clickThrough
    }
  }

  function getFullState() {
    return {
      ...getStatusPayload(),
      snapshot: currentSnapshot
    }
  }

  function notifyMainWindowStatus() {
    const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('atlas-tree-overlay:status', getStatusPayload())
    }
  }

  function publishToOverlay() {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (overlayWindow.webContents?.isLoadingMainFrame?.()) return
    overlayWindow.webContents.send('atlas-tree-overlay:state', getFullState())
  }

  function resolveInitialBounds() {
    const savedState = loadWindowState?.() || {}
    const saved = savedState.atlasTreeOverlayBounds
    const width = clampDimension(saved?.width, MIN_WIDTH, MAX_WIDTH, DEFAULT_WIDTH)
    const height = clampDimension(saved?.height, MIN_HEIGHT, MAX_HEIGHT, DEFAULT_HEIGHT)
    const displays = screen.getAllDisplays?.() || [screen.getPrimaryDisplay()]

    const matchedDisplay = saved && Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))
      ? displays.find(display => {
          const area = display.workArea
          return (
            saved.x + 80 >= area.x &&
            saved.x < area.x + area.width &&
            saved.y + 40 >= area.y &&
            saved.y < area.y + area.height
          )
        })
      : null

    if (matchedDisplay) {
      const area = matchedDisplay.workArea
      const clampedW = Math.min(width, area.width)
      const clampedH = Math.min(height, area.height)
      const maxX = Math.max(area.x, area.x + area.width - clampedW)
      const maxY = Math.max(area.y, area.y + area.height - clampedH)
      return {
        x: Math.max(area.x, Math.min(maxX, Math.round(saved.x))),
        y: Math.max(area.y, Math.min(maxY, Math.round(saved.y))),
        width: clampedW,
        height: clampedH
      }
    }

    const primary = screen.getPrimaryDisplay().workArea
    const clampedW = Math.min(width, primary.width)
    const clampedH = Math.min(height, primary.height)
    return {
      x: Math.max(primary.x, Math.round(primary.x + primary.width - clampedW - 28)),
      y: Math.max(primary.y, Math.round(primary.y + 72)),
      width: clampedW,
      height: clampedH
    }
  }

  function applyClickThroughState() {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      passthroughController.stop()
      return
    }
    if (clickThrough) {
      passthroughController.setEnabled(true)
      passthroughController.start()
    } else {
      passthroughController.stop()
      passthroughController.setEnabled(false)
      overlayWindow.setIgnoreMouseEvents(false, { forward: false })
    }
  }

  function setAtlasTreeOverlayOpacity(opacity) {
    currentOpacity = clampOpacity(opacity)
    saveWindowState?.({ atlasTreeOverlayOpacity: currentOpacity })
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setOpacity(currentOpacity / 100)
    }
    publishToOverlay()
    notifyMainWindowStatus()
    return getStatusPayload()
  }

  function setAtlasTreeOverlayClickThrough(enabled) {
    clickThrough = Boolean(enabled)
    applyClickThroughState()
    publishToOverlay()
    notifyMainWindowStatus()
    return getStatusPayload()
  }

  function openAtlasTreeOverlay(initialSnapshot = null, options = {}) {
    const savedState = loadWindowState?.() || {}
    if (options?.opacity != null) {
      currentOpacity = clampOpacity(options.opacity)
    } else if (savedState.atlasTreeOverlayOpacity != null) {
      currentOpacity = clampOpacity(savedState.atlasTreeOverlayOpacity)
    }
    if (options?.clickThrough != null) {
      clickThrough = Boolean(options.clickThrough)
    }
    if (initialSnapshot) {
      currentSnapshot = initialSnapshot
    }

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setAlwaysOnTop?.(true, 'screen-saver')
      overlayWindow.setOpacity(currentOpacity / 100)
      if (!overlayWindow.isVisible?.()) {
        overlayWindow.showInactive()
      }
      applyClickThroughState()
      publishToOverlay()
      notifyMainWindowStatus()
      return overlayWindow
    }

    const initialBounds = resolveInitialBounds()
    currentSize = { width: initialBounds.width, height: initialBounds.height }

    overlayWindow = new BrowserWindow(createOverlayWindowOptions({
      ...initialBounds,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      maxWidth: MAX_WIDTH,
      maxHeight: MAX_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
      resizable: true,
      maximizable: false,
      show: false,
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH)
    }, { title: WINDOW_TITLES.ATLAS_TREE_OVERLAY }))

    lockWindowTitle(overlayWindow, WINDOW_TITLES.ATLAS_TREE_OVERLAY)
    installExternalLinkPolicy?.(overlayWindow.webContents, () => {})
    overlayWindow.setAlwaysOnTop?.(true, 'screen-saver')
    overlayWindow.setOpacity(currentOpacity / 100)
    overlayWindow.setIgnoreMouseEvents(false, { forward: false })
    loadAppRoute(overlayWindow, { hash: '/atlas-tree-overlay' })

    const targetWin = overlayWindow
    targetWin.webContents.once('did-finish-load', () => {
      if (overlayWindow !== targetWin || targetWin.isDestroyed()) return
      targetWin.setAlwaysOnTop?.(true, 'screen-saver')
      targetWin.setOpacity(currentOpacity / 100)
      targetWin.showInactive()
      applyClickThroughState()
      publishToOverlay()
      notifyMainWindowStatus()
    })

    let saveTimer = null
    const schedulePersistBounds = () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        if (overlayWindow !== targetWin || targetWin.isDestroyed()) return
        const bounds = targetWin.getBounds()
        currentSize = { width: bounds.width, height: bounds.height }
        saveWindowState?.({ atlasTreeOverlayBounds: bounds })
      }, 220)
    }

    targetWin.on('move', schedulePersistBounds)
    targetWin.on('resize', schedulePersistBounds)
    targetWin.on('closed', () => {
      clearTimeout(saveTimer)
      if (overlayWindow !== targetWin) return
      overlayWindow = null
      clickThrough = false
      passthroughController.stop()
      notifyMainWindowStatus()
    })

    notifyMainWindowStatus()
    return overlayWindow
  }

  function updateAtlasTreeOverlay(snapshot) {
    currentSnapshot = snapshot || null
    publishToOverlay()
    return true
  }

  function setAtlasTreeOverlayDragging(dragging) {
    passthroughController.setDragging(dragging)
  }

  function moveAtlasTreeOverlayTo(point) {
    if (!overlayWindow || overlayWindow.isDestroyed()) return false
    const bounds = overlayWindow.getBounds()
    currentSize = { width: bounds.width, height: bounds.height }
    const display = screen.getDisplayNearestPoint(point)
    const nextBounds = getFixedOverlayDragBounds(point, display.workArea, currentSize)
    overlayWindow.setBounds(nextBounds, false)
    return true
  }

  function closeAtlasTreeOverlay() {
    const targetWin = overlayWindow
    overlayWindow = null
    clickThrough = false
    passthroughController.stop()
    destroyWindowIfAlive(targetWin)
    notifyMainWindowStatus()
    return getStatusPayload()
  }

  function getAtlasTreeOverlayWindow() {
    return overlayWindow
  }

  return {
    openAtlasTreeOverlay,
    closeAtlasTreeOverlay,
    updateAtlasTreeOverlay,
    getAtlasTreeOverlayState: getFullState,
    setAtlasTreeOverlayOpacity,
    setAtlasTreeOverlayClickThrough,
    setAtlasTreeOverlayDragging,
    moveAtlasTreeOverlayTo,
    getAtlasTreeOverlayWindow
  }
}
