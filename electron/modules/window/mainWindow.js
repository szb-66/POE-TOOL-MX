/**
 * Purpose: 主窗口生命周期、状态持久化、DevTools 开关与自动化最小化管理。
 * Inputs: Electron BrowserWindow/screen/nativeImage、窗口状态读写函数及辅助窗口关闭回调。
 * Outputs: 主窗口控制器（createMainWindow/getMainWindow/DevTools/minimizeMainWindowForAutomation）。
 */
import {
  MAIN_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  loadAppRoute,
  resolveAppIcon
} from './createAppWindow.js'
import { dispatchReloadAction, getReloadAction } from './refreshShortcut.js'

export function createMainWindowController({
  BrowserWindow,
  screen,
  nativeImage,
  loadWindowState,
  saveWindowState,
  onMainWindowClosed = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let mainWindow = null

  function getMainWindow() {
    return mainWindow
  }

  function getDevToolsVisible() {
    return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.isDevToolsOpened())
  }

  function setDevToolsVisible(visible) {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return false
    }

    if (visible) {
      if (!mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.openDevTools({ mode: 'right', activate: true })
      }
    } else if (mainWindow.webContents.isDevToolsOpened()) {
      mainWindow.webContents.closeDevTools()
    }

    return mainWindow.webContents.isDevToolsOpened()
  }

  function toggleDevTools() {
    return setDevToolsVisible(!getDevToolsVisible())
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

  function minimizeMainWindowForAutomation() {
    const win = mainWindow
    if (!win || win.isDestroyed()) return Promise.resolve(false)
    const minimized = waitMinimized(win)
    if (!win.isMinimized()) win.minimize()
    return minimized.then(() => Boolean(mainWindow === win && !win.isDestroyed() && win.isMinimized()))
  }

  function createMainWindow({
    beforeLoad = null,
    diagnosticFailLoad = false,
    requestForceRefresh = () => {}
  } = {}) {
    const state = loadWindowState()
    const icon = resolveAppIcon(nativeImage)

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
      title: WINDOW_TITLES.MAIN,
      frame: false,
      show: false, // 等首帧启动占位已解析主题再显示，避免亮色偏好先闪深色底。
      backgroundColor: '#0E1013',
      icon,
      webPreferences: createBaseWebPreferences(MAIN_PRELOAD_PATH)
    }

    // 只有在坐标有效时才设置位置
    if (state.x !== undefined && state.y !== undefined) {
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
      if (input.type === 'keyDown') {
        const key = String(input.key || '').toLowerCase()
        const isDevToolsShortcut = key === 'f12' || (key === 'i' && input.shift && (input.control || input.meta) && !input.alt)
        if (isDevToolsShortcut) {
          event.preventDefault()
          toggleDevTools()
          return
        }
      }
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

    let resizeTimeout = null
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
      } catch (error) {
        console.warn('[main-window] 保存窗口状态失败:', error?.message || error)
      }
    }

    const debouncedSaveState = () => {
      clearTimer(resizeTimeout)
      resizeTimeout = setTimer(saveState, 500)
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

    loadAppRoute(mainWindow, { diagnosticFailLoad })

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame !== false) {
        console.warn('[window-manager] 主窗口加载失败:', { errorCode, errorDescription, validatedURL })
      }
    })

    mainWindow.on('closed', () => {
      clearTimer(resizeTimeout)
      resizeTimeout = null
      mainWindow = null
      onMainWindowClosed()
    })

    return mainWindow
  }

  return {
    createMainWindow,
    getMainWindow,
    setDevToolsVisible,
    getDevToolsVisible,
    toggleDevTools,
    minimizeMainWindowForAutomation
  }
}
