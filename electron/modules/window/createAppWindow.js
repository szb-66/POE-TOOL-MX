/**
 * Purpose: 窗口模块共享基础工具，统一 preload 路径、安全 webPreferences、图标加载、独立标题锁定、悬浮窗扩展样式与路由加载逻辑。
 * Inputs: 路由 hash、preload 路径、窗口标题、运行平台与 Electron 窗口实例。
 * Outputs: 标准化安全配置、悬浮窗选项构造、标题锁定与统一加载/销毁工具函数。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const windowDir = path.dirname(fileURLToPath(import.meta.url))

export const MAIN_PRELOAD_PATH = path.join(windowDir, '../../preload.cjs')
export const OVERLAY_PRELOAD_PATH = path.join(windowDir, '../../overlayPreload.cjs')
export const DIST_INDEX_PATH = path.join(windowDir, '../../../dist/index.html')
export const APP_ICON_PATH = path.join(windowDir, '../../../src/assets/images/LOGO-dark.png')
export const DIAGNOSTIC_FAIL_HTML_PATH = path.join(windowDir, '../../../dist/__missing_startup_diagnostic__.html')

export const MAIN_WINDOW_TITLE = '流放助手'

export const WINDOW_TITLES = Object.freeze({
  MAIN: MAIN_WINDOW_TITLE,
  PRICE_CHECK_OVERLAY: '流放助手 - 查价悬浮窗',
  STORY_OVERLAY: '流放助手 - 剧情悬浮窗',
  CRAFTING_OVERLAY: '流放助手 - 制作悬浮窗',
  BAG_STASH_OVERLAY: '流放助手 - 背包入库悬浮窗',
  BESTIARY_CONTROL_OVERLAY: '流放助手 - 魔物园取件悬浮窗',
  FAUSTUS_REPRICE_OVERLAY: '流放助手 - 浮士德改价悬浮窗',
  DEBUG_OVERLAY: '流放助手 - 调试悬浮窗',
  SCREEN_PICKER: '流放助手 - 屏幕选取',
  INVENTORY_GRID_PREVIEW_OVERLAY: '流放助手 - 背包网格预览悬浮窗',
  MAP_TRACKER_OVERLAY: '流放助手 - 地图追踪悬浮窗',
  CHAOS_RECIPE_OVERLAY: '流放助手 - 商城配方高亮悬浮窗',
  CHAOS_RECIPE_CONTROL_OVERLAY: '流放助手 - 仓库控制悬浮窗',
  LOADING_FEEDBACK_OVERLAY: '流放助手 - 加载提示悬浮窗',
  PUZZLE_OVERLAY: '流放助手 - 海图拼图悬浮窗',
  PUZZLE_INVENTORY_OVERLAY: '流放助手 - 拼图仓库悬浮窗',
  PUZZLE_ATLAS_OVERLAY: '流放助手 - 拼图海图悬浮窗',
  RECOGNITION_FEEDBACK_OVERLAY: '流放助手 - 识别反馈悬浮窗',
  FAUSTUS_FEEDBACK_OVERLAY: '流放助手 - 浮士德识别反馈悬浮窗',
  MECHANIC_ROLLER_FEEDBACK_OVERLAY: '流放助手 - 玩法洗词状态悬浮窗',
  SANCTUM_OVERLAY: '流放助手 - 圣所路线悬浮窗',
  SANCTUM_CONTROL_OVERLAY: '流放助手 - 圣所控制悬浮窗',
  ATLAS_TREE_OVERLAY: '流放助手 - 异界天赋悬浮窗'
})

/**
 * 为悬浮窗统一补充独立标题与 Windows 工具窗样式（type: 'toolbar' -> WS_EX_TOOLWINDOW）。
 * 使悬浮窗不会出现在 Alt+Tab 及 OBS 窗口采集候选中，且不改变其他平台窗口语义。
 */
export function createOverlayWindowOptions(options = {}, { title, platform = process.platform } = {}) {
  const resolvedTitle = typeof title === 'string' && title.trim() ? title.trim() : options?.title
  return {
    ...(platform === 'win32' ? { type: 'toolbar' } : {}),
    ...options,
    ...(resolvedTitle ? { title: resolvedTitle } : {})
  }
}

/**
 * 锁定非主窗口原生标题并拦截页面 `<title>` / `document.title` 更新，
 * 避免 SPA 入口 `index.html` 将所有悬浮窗标题覆盖为主窗口同名 `流放助手`。
 */
export function lockWindowTitle(window, title) {
  if (!window || typeof title !== 'string' || !title.trim()) return window
  const normalizedTitle = title.trim()
  if (typeof window.setTitle === 'function') {
    window.setTitle(normalizedTitle)
  }
  if (typeof window.on === 'function') {
    window.on('page-title-updated', (event) => {
      event?.preventDefault?.()
    })
  }
  return window
}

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
