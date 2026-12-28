/**
 * Purpose: 制作/洗图状态浮窗窗口管理、拖拽穿透控制与窗口外点击关闭联动。
 * Inputs: Electron BrowserWindow/screen/nativeImage、窗口状态持久化及外链策略函数。
 * Outputs: craftingOverlay 控制器（创建、关闭、移动、外部点击关闭配置）。
 */
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  loadAppRoute,
  lockWindowTitle,
  resolveAppIcon
} from './createAppWindow.js'
import { getCraftingOverlayBounds } from './craftingOverlayPosition.js'
import { createOverlayOutsideClickCloser } from './overlayOutsideClickClose.js'
import {
  OverlayDragPassthroughController,
  getFixedOverlayDragBounds,
  isPointInCenteredOverlayDragHandle
} from './overlayDrag.js'
import {
  BASE_CRAFTING_LOG_HEIGHTS,
  BASE_CRAFTING_OVERLAY_SIZE,
  clampOverlayFontScaleFactor,
  resolveCraftingOverlayLogHeights,
  resolveCraftingOverlaySize
} from '../../../shared/overlayFontScale.js'

export const CRAFTING_OVERLAY_SIZE = BASE_CRAFTING_OVERLAY_SIZE
export const CRAFTING_OVERLAY_LOG_COLLAPSED_HEIGHT = BASE_CRAFTING_LOG_HEIGHTS.collapsed
export const CRAFTING_OVERLAY_LOG_EXPANDED_HEIGHT = BASE_CRAFTING_LOG_HEIGHTS.expanded

function normalizeInteractiveRect(rect) {
  if (!rect || typeof rect !== 'object') return null
  const x = Number(rect.x)
  const y = Number(rect.y)
  const width = Number(rect.width)
  const height = Number(rect.height)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null
  }
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

export function isPointInCraftingOverlayInteractiveArea(point, bounds, interactiveState = {}, fontScaleFactor = 1) {
  if (!point || !bounds) return false
  if (isPointInCenteredOverlayDragHandle(point, bounds)) return true

  // 方案 B 暗石古铜顶栏（全宽可拖动与关闭按钮热区）
  const headerHeight = Math.round(30 * Math.max(1, clampOverlayFontScaleFactor(fontScaleFactor)))
  if (
    point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= bounds.y && point.y < bounds.y + headerHeight
  ) {
    return true
  }

  // 底部操作日志栏（随字号倍率温和联动，与前端 CSS 变量保持单一真相源）始终允许鼠标移入点击与滚动
  const logHeights = resolveCraftingOverlayLogHeights(fontScaleFactor)
  const logHeight = interactiveState?.operationLogExpanded
    ? logHeights.expanded
    : logHeights.collapsed
  const logTop = bounds.y + Math.max(0, bounds.height - logHeight)
  if (
    point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= logTop && point.y < bounds.y + bounds.height
  ) {
    return true
  }

  // 等待态占位关闭按钮（仅在等待物品信息显示该按钮时同步矩形）
  const closeRect = normalizeInteractiveRect(interactiveState?.placeholderCloseRect)
  if (closeRect) {
    const left = bounds.x + closeRect.x
    const top = bounds.y + closeRect.y
    if (
      point.x >= left && point.x < left + closeRect.width &&
      point.y >= top && point.y < top + closeRect.height
    ) {
      return true
    }
  }
  return false
}

export function createCraftingOverlayController({
  BrowserWindow,
  screen,
  nativeImage,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
}) {
  let overlayWindow = null
  let interactiveState = { operationLogExpanded: false, placeholderCloseRect: null }
  let craftingOverlayFontScale = 1

  const getCurrentCraftingOverlaySize = () => resolveCraftingOverlaySize(craftingOverlayFontScale)

  const craftingOverlayDragPassthrough = new OverlayDragPassthroughController({
    getWindow: () => overlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds, win) => Boolean(win?.isVisible?.() !== false) &&
      isPointInCraftingOverlayInteractiveArea(point, bounds, interactiveState, craftingOverlayFontScale)
  })

  const overlayOutsideClickCloser = createOverlayOutsideClickCloser({
    onClose: () => closeOverlayWindow(),
    getCursorPoint: () => screen.getCursorScreenPoint()
  })

  function configureOverlayOutsideClickCloser({ pythonPath, scriptPath } = {}) {
    overlayOutsideClickCloser.configure({ pythonPath, scriptPath })
  }

  function createOverlayWindow() {
    if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow
    overlayWindow = null

    const displays = screen.getAllDisplays().map((display) => ({
      ...display,
      primary: display.id === screen.getPrimaryDisplay().id
    }))
    const bounds = getCraftingOverlayBounds(
      loadWindowState().craftingOverlayBounds,
      displays,
      getCurrentCraftingOverlaySize()
    )
    const icon = resolveAppIcon(nativeImage)

    overlayWindow = new BrowserWindow(createOverlayWindowOptions({
      ...bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000', // 关键：设置背景颜色为完全透明
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false, // 不获取焦点
      resizable: false,
      show: false,
      icon,
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH)
    }, { title: WINDOW_TITLES.CRAFTING_OVERLAY }))
    lockWindowTitle(overlayWindow, WINDOW_TITLES.CRAFTING_OVERLAY)
    installExternalLinkPolicy(overlayWindow.webContents, () => {})
    loadAppRoute(overlayWindow, { hash: '/overlay' })

    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
    overlayWindow.setIgnoreMouseEvents(true, { forward: false }) // 禁止 forward: true，由主进程命中控制器切换拖拽热区与完整交互态
    interactiveState = { operationLogExpanded: false, placeholderCloseRect: null }
    craftingOverlayDragPassthrough.setEnabled(true)

    // 监听渲染进程发送的鼠标事件与交互热区状态（主进程统一强制 forward: false）
    overlayWindow.webContents.on('ipc-message', (_event, channel, ...args) => {
      if (channel === 'set-ignore-mouse-events') {
        craftingOverlayDragPassthrough.setEnabled(Boolean(args[0]))
        return
      }
      if (channel === 'crafting-overlay-interactive-state') {
        const payload = args[0] && typeof args[0] === 'object' ? args[0] : {}
        interactiveState = {
          operationLogExpanded: Object.prototype.hasOwnProperty.call(payload, 'operationLogExpanded')
            ? Boolean(payload.operationLogExpanded)
            : interactiveState.operationLogExpanded,
          placeholderCloseRect: Object.prototype.hasOwnProperty.call(payload, 'placeholderCloseRect')
            ? normalizeInteractiveRect(payload.placeholderCloseRect)
            : interactiveState.placeholderCloseRect
        }
        craftingOverlayDragPassthrough.sync()
      }
    })

    const craftingWindow = overlayWindow
    let saveTimer = null
    const savePosition = () => {
      clearTimeout(saveTimer)
      saveTimer = null
      if (craftingWindow.isDestroyed()) return
      const { x, y } = craftingWindow.getBounds()
      saveWindowState({ craftingOverlayBounds: { x, y } })
    }
    craftingWindow.on('show', () => {
      if (overlayWindow !== craftingWindow || craftingWindow.isDestroyed()) return
      craftingWindow.setAlwaysOnTop?.(true, 'screen-saver')
      craftingOverlayDragPassthrough.start()
    })
    craftingWindow.on('hide', () => {
      if (overlayWindow !== craftingWindow) return
      craftingOverlayDragPassthrough.stop()
    })
    craftingWindow.on('move', () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(savePosition, 250)
    })
    craftingWindow.on('close', savePosition)
    craftingWindow.on('closed', () => {
      clearTimeout(saveTimer)
      if (overlayWindow !== craftingWindow) return
      overlayWindow = null
      craftingOverlayDragPassthrough.stop()
    })

    return overlayWindow
  }

  function closeOverlayWindow() {
    const craftingWindow = overlayWindow
    if (!craftingWindow) return
    overlayWindow = null
    overlayOutsideClickCloser.disarm()
    craftingOverlayDragPassthrough.stop()
    if (!craftingWindow.isDestroyed()) craftingWindow.close()
  }

  function armOverlayOutsideClickClose() {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    overlayOutsideClickCloser.arm(overlayWindow)
  }

  function disarmOverlayOutsideClickClose() {
    overlayOutsideClickCloser.disarm()
  }

  function getOverlayWindow() {
    return overlayWindow
  }

  function setCraftingOverlayDragging(dragging) {
    craftingOverlayDragPassthrough.setDragging(dragging)
  }

  function setCraftingOverlayFontScale(factor) {
    const next = clampOverlayFontScaleFactor(factor)
    if (next === craftingOverlayFontScale) return true
    craftingOverlayFontScale = next
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const bounds = overlayWindow.getBounds()
      const display = screen.getDisplayNearestPoint?.(bounds) || screen.getPrimaryDisplay()
      overlayWindow.setBounds(
        getFixedOverlayDragBounds(bounds, display.workArea, getCurrentCraftingOverlaySize()),
        false
      )
      craftingOverlayDragPassthrough.sync()
    }
    return true
  }

  function moveCraftingOverlayTo(point) {
    if (!overlayWindow || overlayWindow.isDestroyed()) return false
    const display = screen.getDisplayNearestPoint(point)
    overlayWindow.setBounds(getFixedOverlayDragBounds(point, display.workArea, getCurrentCraftingOverlaySize()), false)
    return true
  }

  return {
    configureOverlayOutsideClickCloser,
    createOverlayWindow,
    closeOverlayWindow,
    armOverlayOutsideClickClose,
    disarmOverlayOutsideClickClose,
    getOverlayWindow,
    setCraftingOverlayDragging,
    setCraftingOverlayFontScale,
    moveCraftingOverlayTo
  }
}
