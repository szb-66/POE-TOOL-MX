/**
 * Purpose: 窗口管理模块，负责创建和管理主窗口和覆盖层窗口
 * Inputs: 无（通过函数调用）
 * Outputs: 窗口对象引用
 * Preconditions: Electron app 已初始化
 * Edge cases: 窗口已存在时返回现有窗口；图标加载失败时跳过设置
 * Errors: 窗口创建失败时抛出异常
 */

import { BrowserWindow, screen, nativeImage, desktopCapturer } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'
import { loadWindowState, saveWindowState } from './state.js'
import { normalizePickerPresentation } from './coordinates.js'
import {
  DEFAULT_STORY_DIVIDER_RATIO,
  getStoryDividerGripBounds,
  getStoryDividerRatioFromGrip,
  isPointInStoryDividerGrip,
  normalizeStoryDividerRatio,
  storyOverlayBoundsEqual
} from './storyGrip.js'
import { getBagOverlayBounds } from './bagOverlay.js'
import { getCraftingOverlayBounds } from './craftingOverlayPosition.js'
import { createOverlayOutsideClickCloser } from './overlayOutsideClickClose.js'
import { STORY_TIMER_ONLY_WIDTH, getStoryOverlayRequestedWidth } from './storyOverlayWidth.js'
import { dispatchReloadAction, getReloadAction } from './refreshShortcut.js'
import {
  OverlayDragPassthroughController,
  STORY_OVERLAY_DRAG_HIT_TOP,
  getFixedOverlayDragBounds,
  isPointInCenteredOverlayDragHandle
} from './overlayDrag.js'
import {
  dipRectangleToPhysical,
  getDisplayPhysicalBounds,
  getRectangleSize,
  hasUsefulPixelVariance,
  isRegionLargeEnough,
  physicalRectangleToImageCrop,
  resolveCaptureSources,
  toGlobalDipPoint
} from './coordinates.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let mainWindow = null
let overlayWindow = null
let storyOverlayWindow = null
let bagStashOverlayWindow = null
let bagStashOverlaySnapshot = null
let storyOverlaySnapshot = null
let storyOverlaySize = { width: 460, height: 220 }
let storyOverlayContentWidth = 460
let storyOverlayLayout = null
let storyOverlayDividerRatio = DEFAULT_STORY_DIVIDER_RATIO
let storyOverlayOpacity = 100
let windowActivation = null
const CRAFTING_OVERLAY_SIZE = Object.freeze({ width: 300, height: 400 })

const craftingOverlayDragPassthrough = new OverlayDragPassthroughController({
  getWindow: () => overlayWindow,
  getCursorPoint: () => screen.getCursorScreenPoint(),
  isPointInHandle: (point, bounds) => isPointInCenteredOverlayDragHandle(point, bounds)
})

const overlayOutsideClickCloser = createOverlayOutsideClickCloser({
  onClose: () => closeOverlayWindow(),
  getCursorPoint: () => screen.getCursorScreenPoint()
})

export function configureOverlayOutsideClickCloser({ pythonPath, scriptPath } = {}) {
  overlayOutsideClickCloser.configure({ pythonPath, scriptPath })
}

const storyOverlayDragPassthrough = new OverlayDragPassthroughController({
  getWindow: () => storyOverlayWindow,
  getCursorPoint: () => screen.getCursorScreenPoint(),
  isPointInHandle: (point, bounds) => storyOverlayOpacity > 0 && storyOverlayWindow?.isVisible() &&
    (isPointInCenteredOverlayDragHandle(point, bounds, STORY_OVERLAY_DRAG_HIT_TOP) ||
      isPointInStoryDividerGrip(point, bounds, storyOverlayLayout, storyOverlayDividerRatio))
})

export function createMainWindow({
  beforeLoad = null,
  diagnosticFailLoad = false,
  requestForceRefresh = () => {}
} = {}) {
  const state = loadWindowState()

  // 设置应用图标
  const iconPath = path.join(__dirname, '../../../src/assets/images/LOGO-dark.png')
  const icon = nativeImage.createFromPath(iconPath)

  const defaultWidth = 1200
  const defaultHeight = 800
  const minWidth = 800
  const minHeight = 600
  const initialWidth = Number.isFinite(Number(state.width)) && Number(state.width) >= minWidth
    ? Math.round(Number(state.width))
    : defaultWidth
  const initialHeight = Number.isFinite(Number(state.height)) && Number(state.height) >= minHeight
    ? Math.round(Number(state.height))
    : defaultHeight

  const options = {
    width: initialWidth,
    height: initialHeight,
    minWidth,
    minHeight,
    frame: false,
    show: false, // 等首帧启动占位已解析主题再显示，避免亮色偏好先闪深色底。
    backgroundColor: '#0E1013',
    icon: icon.isEmpty() ? undefined : icon, // 如果图标加载失败则不设置
    webPreferences: {
      preload: path.join(__dirname, '../../preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false // 允许加载本地文件
    }
  }

  // 只有在坐标有效时才设置位置
  if (state.x !== undefined && state.y !== undefined) {
    // 检查位置是否在当前屏幕范围内
    const displays = screen.getAllDisplays()
    const isVisible = displays.some(display => {
      const bounds = display.bounds
      return state.x >= bounds.x && state.x < bounds.x + bounds.width &&
        state.y >= bounds.y && state.y < bounds.y + bounds.height
    })

    if (isVisible) {
      options.x = state.x
      options.y = state.y
    }
  }

  mainWindow = new BrowserWindow(options)
  const openingWindow = mainWindow
  openingWindow.once('ready-to-show', () => {
    if (openingWindow.isDestroyed()) return
    // maximize() 会显示隐藏窗口，必须等主题首帧就绪后再恢复窗口状态。
    if (state.isMaximized) openingWindow.maximize()
    if (state.isFullScreen) openingWindow.setFullScreen(true)
    openingWindow.show()
  })
  beforeLoad?.(mainWindow)

  mainWindow.webContents.on('before-input-event', (event, input) => {
    const action = getReloadAction(input)
    if (!action) return
    event.preventDefault()
    dispatchReloadAction(action, {
      reload: () => mainWindow.webContents.reload(),
      requestForceRefresh
    })
  })

  const notifyDevToolsVisibility = (visible) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('devtools-visibility-changed', visible)
    }
  }

  mainWindow.webContents.on('devtools-opened', () => notifyDevToolsVisibility(true))
  mainWindow.webContents.on('devtools-closed', () => notifyDevToolsVisibility(false))

  // 置顶可在隐藏时恢复；最大化和全屏在 ready-to-show 后恢复。
  if (state.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true)
  }

  // 窗口状态保存逻辑
  let resizeTimeout
  const saveState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return

    try {
      const isMinimized = typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized()
      if (isMinimized) return

      const isMaximized = mainWindow.isMaximized()
      const isFullScreen = mainWindow.isFullScreen()
      const bounds = mainWindow.getBounds()

      const newState = {
        isMaximized,
        isFullScreen,
        alwaysOnTop: mainWindow.isAlwaysOnTop()
      }

      // 仅在非最大化、非全屏且尺寸不小于最小窗口尺寸时，保存尺寸和位置
      if (!isMaximized && !isFullScreen && bounds.width >= minWidth && bounds.height >= minHeight) {
        newState.x = bounds.x
        newState.y = bounds.y
        newState.width = bounds.width
        newState.height = bounds.height
      }

      saveWindowState(newState)
    } catch (e) {
      // 保存窗口状态出错
    }
  }

  const debouncedSaveState = () => {
    clearTimeout(resizeTimeout)
    resizeTimeout = setTimeout(saveState, 500)
  }

  mainWindow.on('resize', debouncedSaveState)
  mainWindow.on('move', debouncedSaveState)
  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window-maximized', true)
    saveState()
  })
  mainWindow.on('unmaximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const bounds = mainWindow.getBounds()
    if ((bounds.width < minWidth || bounds.height < minHeight) && typeof mainWindow.setSize === 'function') {
      mainWindow.setSize(
        bounds.width < minWidth ? defaultWidth : bounds.width,
        bounds.height < minHeight ? defaultHeight : bounds.height
      )
    }
    mainWindow.webContents.send('window-maximized', false)
    saveState()
  })
  mainWindow.on('enter-full-screen', saveState)
  mainWindow.on('leave-full-screen', saveState)
  mainWindow.on('always-on-top-changed', saveState)

  // 获取开发服务器 URL
  const devServerUrl = process.env.VITE_DEV_SERVER_URL

  // 开发环境加载本地服务器，生产环境加载打包后的文件
  if (process.env.NODE_ENV === 'development' && diagnosticFailLoad) {
    mainWindow.loadFile(path.join(__dirname, '../../../dist/__missing_startup_diagnostic__.html'))
  } else if (process.env.NODE_ENV === 'development' && devServerUrl) {
    mainWindow.loadURL(devServerUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../../dist/index.html'))
  }

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    // 页面加载失败
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    closeOverlayWindow()
    closeStoryOverlayWindow()
    closeBagStashOverlayWindow()
  })

  return mainWindow
}

export function createOverlayWindow() {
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

  // 设置应用图标
  const iconPath = path.join(__dirname, '../../../src/assets/images/LOGO-dark.png')
  const icon = nativeImage.createFromPath(iconPath)

  overlayWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000', // 关键：设置背景颜色为完全透明
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false, // 不获取焦点
    resizable: false,
    show: false,
    icon: icon.isEmpty() ? undefined : icon, // 如果图标加载失败则不设置
    webPreferences: {
      preload: path.join(__dirname, '../../preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false // 允许加载本地文件
    }
  })

  // 加载覆盖层路由
  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (process.env.NODE_ENV === 'development' && devServerUrl) {
    overlayWindow.loadURL(`${devServerUrl}#/overlay`)
  } else {
    overlayWindow.loadFile(path.join(__dirname, '../../../dist/index.html'), { hash: '/overlay' })
  }

  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  overlayWindow.setIgnoreMouseEvents(true, { forward: true }) // 允许鼠标事件转发，实现部分区域可交互
  craftingOverlayDragPassthrough.setEnabled(true)
  craftingOverlayDragPassthrough.start()

  // 监听渲染进程发送的鼠标事件设置
  overlayWindow.webContents.on('ipc-message', (event, channel, ...args) => {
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

export function closeOverlayWindow() {
  const craftingWindow = overlayWindow
  if (!craftingWindow) return
  overlayWindow = null
  overlayOutsideClickCloser.disarm()
  craftingOverlayDragPassthrough.stop()
  if (!craftingWindow.isDestroyed()) craftingWindow.close()
}

export function armOverlayOutsideClickClose() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  overlayOutsideClickCloser.arm(overlayWindow)
}

export function disarmOverlayOutsideClickClose() {
  overlayOutsideClickCloser.disarm()
}

export function getMainWindow() {
  return mainWindow
}

export function configureWindowActivation(service) {
  windowActivation = service
}

export function getOverlayWindow() {
  return overlayWindow
}

export function setCraftingOverlayDragging(dragging) {
  craftingOverlayDragPassthrough.setDragging(dragging)
}

export function moveCraftingOverlayTo(point) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return false
  const display = screen.getDisplayNearestPoint(point)
  overlayWindow.setBounds(getFixedOverlayDragBounds(point, display.workArea, CRAFTING_OVERLAY_SIZE), false)
  return true
}

function publishBagStashOverlayState() {
  if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed() || !bagStashOverlaySnapshot) return
  bagStashOverlayWindow.webContents.send('bag-stash-overlay-state', bagStashOverlaySnapshot)
}

export function createBagStashOverlayWindow(initialSnapshot = null) {
  if (initialSnapshot) bagStashOverlaySnapshot = initialSnapshot
  if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed()) {
    publishBagStashOverlayState()
    return bagStashOverlayWindow
  }

  const displays = screen.getAllDisplays().map((display) => ({
    ...display,
    primary: display.id === screen.getPrimaryDisplay().id
  }))
  const bounds = getBagOverlayBounds(loadWindowState().bagStashOverlayBounds, displays)
  bagStashOverlayWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    movable: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, '../../preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false
    }
  })
  bagStashOverlayWindow.setAlwaysOnTop(true, 'screen-saver')

  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (process.env.NODE_ENV === 'development' && devServerUrl) {
    bagStashOverlayWindow.loadURL(`${devServerUrl}#/bag-stash-overlay`)
  } else {
    bagStashOverlayWindow.loadFile(path.join(__dirname, '../../../dist/index.html'), { hash: '/bag-stash-overlay' })
  }

  bagStashOverlayWindow.webContents.once('did-finish-load', () => {
    if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
    publishBagStashOverlayState()
    if (bagStashOverlaySnapshot?.visible) bagStashOverlayWindow.showInactive()
  })

  let saveTimer
  bagStashOverlayWindow.on('move', () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) return
      const { x, y } = bagStashOverlayWindow.getBounds()
      saveWindowState({ bagStashOverlayBounds: { x, y } })
    }, 250)
  })
  bagStashOverlayWindow.on('closed', () => {
    clearTimeout(saveTimer)
    bagStashOverlayWindow = null
  })
  return bagStashOverlayWindow
}

export function updateBagStashOverlay(snapshot) {
  bagStashOverlaySnapshot = snapshot ? { ...snapshot } : null
  if (!snapshot) return false
  if ((!bagStashOverlayWindow || bagStashOverlayWindow.isDestroyed()) && !snapshot.visible) {
    return true
  }
  const overlay = createBagStashOverlayWindow(snapshot)
  if (overlay.webContents.isLoadingMainFrame()) return true
  publishBagStashOverlayState()
  if (snapshot.visible) {
    if (!overlay.isVisible()) overlay.showInactive()
  } else if (overlay.isVisible()) overlay.hide()
  return true
}

export function getBagStashOverlayWindow() {
  return bagStashOverlayWindow
}

export function closeBagStashOverlayWindow() {
  bagStashOverlaySnapshot = null
  if (bagStashOverlayWindow && !bagStashOverlayWindow.isDestroyed()) bagStashOverlayWindow.close()
  bagStashOverlayWindow = null
}

function getStoryOverlayBounds(width, height) {
  const saved = loadWindowState().storyOverlayBounds
  const displays = screen.getAllDisplays()
  if (saved && displays.some(display => {
    const bounds = display.workArea
    return saved.x + 80 >= bounds.x && saved.x < bounds.x + bounds.width &&
      saved.y + 40 >= bounds.y && saved.y < bounds.y + bounds.height
  })) {
    return { x: Math.round(saved.x), y: Math.round(saved.y), width, height }
  }
  const primary = screen.getPrimaryDisplay().workArea
  return {
    x: Math.round(primary.x + (primary.width - width) / 2),
    y: primary.y + 20,
    width,
    height
  }
}

function destroyWindow(window) {
  if (window && !window.isDestroyed()) window.destroy()
}

function publishStoryDividerRatio() {
  if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return
  storyOverlayWindow.webContents.send('story-overlay-divider-ratio', storyOverlayDividerRatio)
}

export function createStoryOverlayWindow(initialSnapshot = null, options = {}) {
  const configuredWidth = typeof options === 'object' ? options?.width : options
  const requestedOpacity = typeof options === 'object' ? options?.opacity : storyOverlayOpacity
  if (requestedOpacity != null) {
    const number = Number(requestedOpacity)
    storyOverlayOpacity = Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 100
  }
  storyOverlayDividerRatio = normalizeStoryDividerRatio(loadWindowState().storyOverlayDividerRatio)
  storyOverlayContentWidth = Math.max(320, Math.min(1200, Math.round(Number(configuredWidth) || storyOverlayContentWidth || 460)))
  if (initialSnapshot) storyOverlaySnapshot = initialSnapshot
  if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
    resizeStoryOverlay({ width: configuredWidth })
    setStoryOverlayOpacity(storyOverlayOpacity)
    storyOverlayWindow.showInactive()
    storyOverlayDragPassthrough.start()
    if (initialSnapshot) storyOverlayWindow.webContents.send('story-overlay-state', initialSnapshot)
    publishStoryDividerRatio()
    return storyOverlayWindow
  }

  const width = getStoryOverlayRequestedWidth(storyOverlaySnapshot, storyOverlayContentWidth)
  const height = 220
  storyOverlaySize = { width, height }
  storyOverlayWindow = new BrowserWindow({
    ...getStoryOverlayBounds(width, height),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../../preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false
    }
  })
  storyOverlayWindow.setAlwaysOnTop(true, 'screen-saver')
  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (process.env.NODE_ENV === 'development' && devServerUrl) {
    storyOverlayWindow.loadURL(`${devServerUrl}#/story-overlay`)
  } else {
    storyOverlayWindow.loadFile(path.join(__dirname, '../../../dist/index.html'), { hash: '/story-overlay' })
  }

  storyOverlayWindow.setIgnoreMouseEvents(true, { forward: true })
  storyOverlayWindow.setOpacity(storyOverlayOpacity / 100)
  const overlayWindow = storyOverlayWindow
  overlayWindow.webContents.once('did-finish-load', () => {
    if (storyOverlayWindow !== overlayWindow || overlayWindow.isDestroyed()) return
    if (initialSnapshot) overlayWindow.webContents.send('story-overlay-state', initialSnapshot)
    overlayWindow.showInactive()
    storyOverlayDragPassthrough.start()
    publishStoryDividerRatio()
  })

  let saveTimer
  overlayWindow.on('move', () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (storyOverlayWindow !== overlayWindow || overlayWindow.isDestroyed()) return
      const { x, y } = overlayWindow.getBounds()
      saveWindowState({ storyOverlayBounds: { x, y } })
    }, 250)
  })
  overlayWindow.on('closed', () => {
    clearTimeout(saveTimer)
    if (storyOverlayWindow !== overlayWindow) return
    storyOverlayWindow = null
    storyOverlayDragPassthrough.stop()
  })
  return storyOverlayWindow
}

export function resizeStoryOverlay(size) {
  if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
  const display = screen.getDisplayMatching(storyOverlayWindow.getBounds())
  const maxHeight = Math.max(180, Math.floor(display.workArea.height * 0.7))
  const bounds = storyOverlayWindow.getBounds()
  const requestedHeight = typeof size === 'object' ? size?.height : size
  const requestedWidth = typeof size === 'object' ? size?.width : null
  const nextHeight = requestedHeight == null ? storyOverlaySize.height : Math.max(150, Math.min(maxHeight, Math.round(Number(requestedHeight) || 220)))
  if (requestedWidth != null) {
    storyOverlayContentWidth = Math.max(320, Math.min(1200, Math.round(Number(requestedWidth) || 460)))
  }
  const maxWidth = Math.max(STORY_TIMER_ONLY_WIDTH, display.workArea.width)
  const desiredWidth = getStoryOverlayRequestedWidth(storyOverlaySnapshot, storyOverlayContentWidth)
  const nextWidth = Math.max(STORY_TIMER_ONLY_WIDTH, Math.min(maxWidth, desiredWidth))
  storyOverlaySize = { width: nextWidth, height: nextHeight }
  const maxX = display.workArea.x + display.workArea.width - nextWidth
  const nextX = Math.max(display.workArea.x, Math.min(maxX, bounds.x))
  const nextBounds = { ...bounds, x: nextX, width: nextWidth, height: nextHeight }
  if (storyOverlayBoundsEqual(bounds, nextBounds)) return true
  storyOverlayWindow.setBounds(nextBounds)
  storyOverlayDragPassthrough.sync()
  return true
}

export function setStoryOverlayDragging(dragging) {
  storyOverlayDragPassthrough.setDragging(dragging)
}

export function getStoryOverlayDividerBounds() {
  if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return null
  return getStoryDividerGripBounds(storyOverlayWindow.getBounds(), storyOverlayLayout, storyOverlayDividerRatio)
}

export function setStoryOverlayDividerDragging(dragging) {
  storyOverlayDragPassthrough.setDragging(dragging)
  if (!dragging) saveWindowState({ storyOverlayDividerRatio })
}

export function moveStoryOverlayDividerTo(point) {
  if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
  const currentBounds = getStoryOverlayDividerBounds()
  const x = Number(point?.x)
  if (!currentBounds || !Number.isFinite(x)) return false
  storyOverlayDividerRatio = getStoryDividerRatioFromGrip(
    { ...currentBounds, x },
    storyOverlayWindow.getBounds(),
    storyOverlayLayout
  )
  publishStoryDividerRatio()
  return true
}

export function moveStoryOverlayTo(point) {
  if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
  const display = screen.getDisplayNearestPoint(point)
  const nextBounds = getFixedOverlayDragBounds(point, display.workArea, storyOverlaySize)
  storyOverlayWindow.setBounds(nextBounds, false)
  return true
}

export function setStoryOverlayOpacity(opacity) {
  const number = Number(opacity)
  storyOverlayOpacity = Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 100
  const nativeOpacity = storyOverlayOpacity / 100
  if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) storyOverlayWindow.setOpacity(nativeOpacity)
  storyOverlayDragPassthrough.sync()
  return true
}

export function updateStoryOverlayLayout(layout) {
  const numeric = key => Math.max(0, Number(layout?.[key]) || 0)
  const nextLayout = {
    stacked: Boolean(layout?.stacked),
    left: numeric('left'),
    top: numeric('top'),
    width: numeric('width'),
    height: numeric('height')
  }
  if (storyOverlayLayout && storyOverlayLayout.stacked === nextLayout.stacked &&
    storyOverlayLayout.left === nextLayout.left && storyOverlayLayout.top === nextLayout.top &&
    storyOverlayLayout.width === nextLayout.width && storyOverlayLayout.height === nextLayout.height) return true
  storyOverlayLayout = nextLayout
  storyOverlayDragPassthrough.sync()
  return true
}

export function updateStoryOverlay(snapshot) {
  storyOverlaySnapshot = snapshot || null
  if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
    resizeStoryOverlay({})
    storyOverlayWindow.webContents.send('story-overlay-state', storyOverlaySnapshot)
  }
  return true
}

export function getStoryOverlaySnapshot() {
  return storyOverlaySnapshot
}

export function getStoryOverlayDividerRatio() {
  return storyOverlayDividerRatio
}

export function closeStoryOverlayWindow() {
  const overlayWindow = storyOverlayWindow
  storyOverlayWindow = null
  storyOverlayDragPassthrough.stop()
  destroyWindow(overlayWindow)
}

export function getStoryOverlayWindow() {
  return storyOverlayWindow
}

function tryShowConsolePanel() {
  const devTools = mainWindow?.webContents.devToolsWebContents
  if (!devTools || devTools.isDestroyed()) return

  devTools.executeJavaScript(`
    (() => {
      const inspectorView = globalThis.UI?.InspectorView?.InspectorView?.instance?.()
      return inspectorView?.showPanel?.('console')
    })()
  `).catch(() => {})
}

export function setDevToolsVisible(visible) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false
  }

  if (visible) {
    if (!mainWindow.webContents.isDevToolsOpened()) {
      mainWindow.webContents.openDevTools({ mode: 'right', activate: true })
    }
    setTimeout(tryShowConsolePanel, 100)
  } else if (mainWindow.webContents.isDevToolsOpened()) {
    mainWindow.webContents.closeDevTools()
  }

  return mainWindow.webContents.isDevToolsOpened()
}

export function getDevToolsVisible() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.isDevToolsOpened())
}

export function toggleDevTools() {
  return setDevToolsVisible(!getDevToolsVisible())
}

let screenPickerSession = null
let pickerPreparing = false

export function restoreMainWindowToForeground() {
  return windowActivation?.activateMain({ source: 'window-manager' })
    .then(result => result.success) ?? Promise.resolve(false)
}

export function activateGameWindow(source = 'window-manager') {
  return windowActivation?.activateGame({ source }) ?? Promise.resolve({
    success: false,
    code: 'activation-unavailable'
  })
}

export function describeGameActivationFailure(code) {
  return windowActivation?.gameFailureMessage?.(code) || `无法激活游戏窗口（${code || 'unknown'}）`
}

function waitMinimized(win, capMs = 300) {
  if (!win || win.isDestroyed() || win.isMinimized()) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(resolve, capMs)
    win.once('minimize', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export function minimizeMainWindowForAutomation() {
  const win = mainWindow
  if (!win || win.isDestroyed()) return Promise.resolve(false)
  const minimized = waitMinimized(win)
  if (!win.isMinimized()) win.minimize()
  return minimized.then(() => Boolean(mainWindow === win && !win.isDestroyed() && win.isMinimized()))
}

async function preparePickerSession() {
  const minimized = minimizeMainWindowForAutomation()
  const [activation] = await Promise.all([
    windowActivation?.activateGame({ source: 'screen-picker' }),
    minimized
  ])
  if (!activation?.success) {
    throw Object.assign(new Error(describeGameActivationFailure(activation?.code)), {
      code: activation?.code || 'game-activation-unavailable'
    })
  }
}

function pickerBusyFailure() {
  return screenPickerFailure(Object.assign(
    new Error('已有其他屏幕选取会话正在进行'),
    { code: 'PICKER_BUSY' }
  ))
}

function screenPickerFailure(error, fallbackCode = 'SCREEN_CAPTURE_FAILED') {
  return {
    success: false,
    canceled: false,
    error: {
      code: error?.code || fallbackCode,
      message: error?.message || String(error || '屏幕捕获失败'),
      ...(error?.details ? { details: error.details } : {})
    }
  }
}

const PICKER_HTML_PATH = path.join(__dirname, 'picker/screenPicker.html')
const PICKER_PRELOAD_PATH = path.join(__dirname, 'picker/pickerPreload.cjs')
const PICKER_HIDE_SETTLE_MS = 50

function encodePickerContextArg(context) {
  const payload = {
    mode: context.mode,
    purpose: context.purpose || '',
    grid: context.grid,
    title: context.title,
    hint: context.hint,
    scaleFactor: context.scaleFactor,
    minimumSize: context.minimumSize
  }
  return `--screen-picker-context=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function settleScreenPicker(result) {
  const session = screenPickerSession
  if (!session || session.settled) return

  session.settled = true
  screenPickerSession = null

  session.windows.forEach(win => {
    if (!win.isDestroyed()) win.close()
  })
  session.screenshots.clear()
  session.resolve(result)
}

function physicalDisplayBounds(display) {
  return getDisplayPhysicalBounds(display, process.platform, (point) => screen.dipToScreenPoint(point))
}

async function captureDisplays(displays) {
  const maximum = displays.reduce((size, display) => {
    const physical = physicalDisplayBounds(display)
    return { width: Math.max(size.width, physical.width), height: Math.max(size.height, physical.height) }
  }, { width: 1, height: 1 })
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: maximum })
  const resolved = resolveCaptureSources(displays, sources)
  const screenshots = new Map()
  displays.forEach((display) => {
    const source = resolved.get(String(display.id))
    screenshots.set(String(display.id), source.thumbnail)
  })
  return screenshots
}

async function captureSingleDisplay(display) {
  const screenshots = await captureDisplays([display])
  return screenshots.get(String(display.id)) || null
}

function createScreenPickerSession(mode, screenshots = new Map(), options = {}) {
  if (screenPickerSession) {
    return mode === screenPickerSession.mode
      ? screenPickerSession.promise
      : Promise.resolve(screenPickerFailure(Object.assign(new Error('已有其他屏幕选取会话正在进行'), { code: 'PICKER_BUSY' })))
  }

  let resolveSession
  const promise = new Promise(resolve => {
    resolveSession = resolve
  })

  screenPickerSession = {
    mode,
    promise,
    resolve: resolveSession,
    windows: [],
    contexts: new Map(),
    displays: new Map(),
    screenshots,
    options,
    captureImage: options.captureImage !== false,
    capturing: false,
    settled: false,
    revealed: false,
    readyWindows: new Set()
  }

  return promise
}

function openScreenPickerWindows(mode, displays) {
  const session = screenPickerSession
  if (!session || session.mode !== mode) return

  try {
    displays.forEach(display => {
      const physicalBounds = physicalDisplayBounds(display)
      const displayId = String(display.id)
      const context = {
        mode,
        purpose: session.options?.purpose || '',
        grid: session.options?.grid, title: session.options?.title, hint: session.options?.hint,
        displayId,
        scaleFactor: display.scaleFactor,
        displayDipBounds: display.bounds,
        displayPhysicalBounds: physicalBounds,
        minimumSize: session.options?.minimumSize || { width: 20, height: 10 }
      }
      const pickerWindow = new BrowserWindow({
        ...display.bounds,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: true,
        resizable: false,
        movable: false,
        fullscreenable: false,
        show: false,
        webPreferences: {
          preload: PICKER_PRELOAD_PATH,
          additionalArguments: [encodePickerContextArg(context)],
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: true
        }
      })

      session.windows.push(pickerWindow)
      session.displays.set(displayId, display)
      session.contexts.set(pickerWindow.webContents.id, context)
      pickerWindow.setAlwaysOnTop(true, 'screen-saver')
      pickerWindow.once('ready-to-show', () => {
        if (pickerWindow.isDestroyed()) return
        session.readyWindows.add(pickerWindow)
        revealPickerWindows()
      })
      pickerWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
        if (isMainFrame === false) return
        settleScreenPicker(screenPickerFailure(Object.assign(
          new Error(`框选窗口加载失败：${errorDescription || errorCode}`),
          { code: 'PICKER_LOAD_FAILED', details: { errorCode } }
        )))
      })
      pickerWindow.on('closed', () => settleScreenPicker({ canceled: true }))
      pickerWindow.loadFile(PICKER_HTML_PATH)
    })
  } catch (error) {
    settleScreenPicker(screenPickerFailure(error, 'PICKER_LOAD_FAILED'))
  }
}

function revealPickerWindows() {
  const session = screenPickerSession
  if (!session || session.settled || !session.revealed || session.capturing) return
  session.readyWindows.forEach(win => {
    if (!win.isDestroyed()) win.show()
  })
}

async function runScreenPicker(mode, options = {}) {
  options = { ...options, ...normalizePickerPresentation(options) }
  if (screenPickerSession) return createScreenPickerSession(mode)
  if (pickerPreparing) return pickerBusyFailure()
  pickerPreparing = true
  try {
    const displays = screen.getAllDisplays()
    const promise = createScreenPickerSession(mode, new Map(), options)
    openScreenPickerWindows(mode, displays)
    try {
      await preparePickerSession()
    } catch (error) {
      settleScreenPicker(screenPickerFailure(error))
      return await promise
    }
    const session = screenPickerSession
    if (session && !session.settled) session.revealed = true
    revealPickerWindows()
    return await promise
  } finally {
    pickerPreparing = false
    await windowActivation?.activateMain({ source: `screen-picker:${mode}` })
  }
}

export function pickScreenCoordinate() {
  return runScreenPicker('point')
}

export function pickScreenRegion(options = {}) {
  return runScreenPicker('region', options)
}

export function getScreenPickerContext(sender) {
  return screenPickerSession?.contexts.get(sender.id) || null
}

export function submitCoordinatePickerPoint(sender, clientPoint) {
  const session = screenPickerSession
  if (!session || session.mode !== 'point') return false

  const pickerWindow = BrowserWindow.fromWebContents(sender)
  if (!pickerWindow || !session.windows.includes(pickerWindow)) return false

  const globalDipPoint = toGlobalDipPoint(pickerWindow.getBounds(), clientPoint)
  const physicalPoint = process.platform === 'win32'
    ? screen.dipToScreenPoint(globalDipPoint)
    : globalDipPoint

  settleScreenPicker({
    success: true,
    canceled: false,
    x: physicalPoint.x,
    y: physicalPoint.y
  })
  return true
}

export async function submitScreenPickerRegion(sender, clientRectangle) {
  const session = screenPickerSession
  if (!session || session.settled || session.capturing || session.mode !== 'region') return false
  const pickerWindow = BrowserWindow.fromWebContents(sender)
  const context = session.contexts.get(sender.id)
  if (!pickerWindow || !context || !session.windows.includes(pickerWindow)) return false
  const convert = process.platform === 'win32' ? (point) => screen.dipToScreenPoint(point) : (point) => point
  const selectedRegion = dipRectangleToPhysical(pickerWindow.getBounds(), clientRectangle, convert)
  const selectedSize = getRectangleSize(selectedRegion)
  const minimumSize = context.minimumSize || { width: 20, height: 10 }
  if (!isRegionLargeEnough(selectedRegion) || selectedSize.width < minimumSize.width || selectedSize.height < minimumSize.height) return false

  if (!session.captureImage) {
    settleScreenPicker({
      success: true,
      canceled: false,
      displayId: context.displayId,
      scaleFactor: context.scaleFactor,
      displayPhysicalBounds: context.displayPhysicalBounds,
      selectedRegion
    })
    return true
  }

  session.capturing = true
  try {
    let screenshot = session.screenshots.get(context.displayId)
    if (!screenshot || screenshot.isEmpty()) {
      session.windows.forEach(win => {
        if (!win.isDestroyed()) win.hide()
      })
      await waitMs(PICKER_HIDE_SETTLE_MS)
      if (session.settled) return false
      await session.options?.beforeCapture?.()
      try {
        if (session.settled) return false
        const targetDisplay = session.displays.get(context.displayId)
        if (!targetDisplay) throw new Error('选区所在显示器不可用')
        screenshot = await captureSingleDisplay(targetDisplay)
        if (session.settled) return false
        if (screenshot) session.screenshots.set(context.displayId, screenshot)
      } finally {
        await session.options?.afterCapture?.()
      }
      if (session.settled) return false
    }
    if (!screenshot || screenshot.isEmpty()) throw new Error('选区截图不可用')
    const imageSize = screenshot.getSize()
    const crop = physicalRectangleToImageCrop(selectedRegion, context.displayPhysicalBounds, imageSize)
    let template = screenshot.crop({ x: crop.x, y: crop.y, width: crop.width, height: crop.height })
    if (template.isEmpty()) throw new Error('选区截图为空')
    if (crop.width !== crop.targetSize.width || crop.height !== crop.targetSize.height) {
      template = template.resize({ ...crop.targetSize, quality: 'best' })
    }
    if (!hasUsefulPixelVariance(template.toBitmap())) throw new Error('选区图像信息过少，请框选包含清晰文字的区域')
    const actualSize = template.getSize()
    const size = actualSize.width > 0 && actualSize.height > 0 ? actualSize : crop.targetSize
    settleScreenPicker({
      success: true,
      canceled: false,
      displayId: context.displayId,
      scaleFactor: context.scaleFactor,
      displayPhysicalBounds: context.displayPhysicalBounds,
      selectedRegion,
      templateSize: size,
      png: template.toPNG()
    })
  } catch (error) {
    if (!session.settled) settleScreenPicker(screenPickerFailure(error))
  }
  return true
}

export function cancelCoordinatePicker(sender = null) {
  if (sender) {
    const session = screenPickerSession
    if (!session || session.settled || !session.contexts.has(sender.id)) return
  }
  settleScreenPicker({ canceled: true })
}

let debugWindow = null

export function createDebugWindow() {
  if (debugWindow) return debugWindow

  // 获取主屏幕尺寸
  const { x, y, width, height } = screen.getPrimaryDisplay().bounds

  debugWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, '../../preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false
    }
  })

  debugWindow.setAlwaysOnTop(true, 'screen-saver')

  // 加载路由
  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (process.env.NODE_ENV === 'development' && devServerUrl) {
    debugWindow.loadURL(`${devServerUrl}#/debug-overlay`)
  } else {
    debugWindow.loadFile(path.join(__dirname, '../../../dist/index.html'), { hash: '/debug-overlay' })
  }

  // 忽略鼠标事件，允许点击穿透
  debugWindow.setIgnoreMouseEvents(true, { forward: true })

  debugWindow.on('closed', () => {
    debugWindow = null
  })

  return debugWindow
}

export function closeDebugWindow() {
  if (debugWindow) {
    debugWindow.close()
    debugWindow = null
  }
}

export function getDebugWindow() {
  return debugWindow
}
