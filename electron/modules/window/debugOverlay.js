/**
 * Purpose: 全屏点击穿透调试浮窗（DebugOverlay）生命周期管理。
 */
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  loadAppRoute,
  lockWindowTitle
} from './createAppWindow.js'

export function createDebugOverlayController({
  BrowserWindow,
  screen,
  installExternalLinkPolicy
}) {
  let debugWindow = null

  function createDebugWindow() {
    if (debugWindow && !debugWindow.isDestroyed()) return debugWindow
    debugWindow = null

    const { x, y, width, height } = screen.getPrimaryDisplay().bounds

    debugWindow = new BrowserWindow(createOverlayWindowOptions({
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
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH)
    }, { title: WINDOW_TITLES.DEBUG_OVERLAY }))
    lockWindowTitle(debugWindow, WINDOW_TITLES.DEBUG_OVERLAY)
    installExternalLinkPolicy(debugWindow.webContents, () => {})
    debugWindow.setAlwaysOnTop(true, 'screen-saver')
    loadAppRoute(debugWindow, { hash: '/debug-overlay' })
    debugWindow.setIgnoreMouseEvents(true, { forward: true })

    debugWindow.on('closed', () => {
      debugWindow = null
    })

    return debugWindow
  }

  function closeDebugWindow() {
    if (debugWindow) {
      const win = debugWindow
      debugWindow = null
      if (!win.isDestroyed()) win.close()
    }
  }

  function getDebugWindow() {
    return debugWindow
  }

  return {
    createDebugWindow,
    closeDebugWindow,
    getDebugWindow
  }
}
