/**
 * Purpose: 窗口模块共享基础工具，统一 preload 路径、安全 webPreferences、图标加载与路由加载逻辑。
 * Inputs: 路由 hash、preload 路径与 Electron 窗口实例。
 * Outputs: 标准化安全配置与统一加载/销毁工具函数。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const windowDir = path.dirname(fileURLToPath(import.meta.url))

export const MAIN_PRELOAD_PATH = path.join(windowDir, '../../preload.cjs')
export const OVERLAY_PRELOAD_PATH = path.join(windowDir, '../../overlayPreload.cjs')
export const DIST_INDEX_PATH = path.join(windowDir, '../../../dist/index.html')
export const APP_ICON_PATH = path.join(windowDir, '../../../src/assets/images/LOGO-dark.png')
export const DIAGNOSTIC_FAIL_HTML_PATH = path.join(windowDir, '../../../dist/__missing_startup_diagnostic__.html')

export function resolveAppIcon(nativeImage) {
  const icon = nativeImage.createFromPath(APP_ICON_PATH)
  return icon.isEmpty() ? undefined : icon
}

export function createBaseWebPreferences(preload = OVERLAY_PRELOAD_PATH, extra = {}) {
  return {
    preload,
    nodeIntegration: false,
    contextIsolation: true,
    webSecurity: true,
    ...extra
  }
}

export function loadAppRoute(window, { hash = '', diagnosticFailLoad = false } = {}) {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (diagnosticFailLoad && process.env.NODE_ENV === 'development') {
    window.loadFile(DIAGNOSTIC_FAIL_HTML_PATH)
    return
  }
  if (process.env.NODE_ENV === 'development' && devServerUrl) {
    window.loadURL(hash ? `${devServerUrl}#${hash}` : devServerUrl)
    return
  }
  if (hash) {
    window.loadFile(DIST_INDEX_PATH, { hash })
  } else {
    window.loadFile(DIST_INDEX_PATH)
  }
}

export function destroyWindowIfAlive(window) {
  if (window && !window.isDestroyed()) window.destroy()
}
