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

export const CRAFTING_OVERLAY_SIZE = Object.freeze({ width: 300, height: 400 })

export function createCraftingOverlayController({
  BrowserWindow,
  screen,
  nativeImage,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
}) {
  let overlayWindow = null

  const craftingOverlayDragPassthrough = new OverlayDragPassthroughController({
    getWindow: () => overlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds, win) => Boolean(win?.isVisible?.() !== false) && isPointInCenteredOverlayDragHandle(point, bounds)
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
      CRAFTING_OVERLAY_SIZE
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
    craftingOverlayDragPassthrough.setEnabled(true)
    craftingOverlayDragPassthrough.start()

    // 监听渲染进程发送的鼠标事件设置（无论渲染层传入何种 forward 参数，主进程统一强制 forward: false）
    overlayWindow.webContents.on('ipc-message', (_event, channel, ...args) => {
      if (channel === 'set-ignore-mouse-events') {
        craftingOverlayDragPassthrough.setEnabled(Boolean(args[0]))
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

  function moveCraftingOverlayTo(point) {
    if (!overlayWindow || overlayWindow.isDestroyed()) return false
    const display = screen.getDisplayNearestPoint(point)
    overlayWindow.setBounds(getFixedOverlayDragBounds(point, display.workArea, CRAFTING_OVERLAY_SIZE), false)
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
    moveCraftingOverlayTo
  }
}
