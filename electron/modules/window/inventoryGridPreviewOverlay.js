/**
 * Purpose: 背包 12×5 网格纯展示半透明穿透预览叠层控制器。
 * 安全约束：
 * - 纯展示悬浮窗严禁使用 setIgnoreMouseEvents(true, { forward: true })，统一使用 { forward: false } 杜绝 Windows WH_MOUSE_LL 全局鼠标钩子卡顿；
 * - 无无限循环动画；始终带自动销毁定时器与主窗口 Esc 快捷键立即关闭清理，防止窗口残留。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  lockWindowTitle
} from './createAppWindow.js'
import { physicalRectangleToDipBounds } from './coordinates.js'
import { INVENTORY_LAYOUT, resolveInventoryPreviewRegion } from '../../../shared/inventorySettings.js'

const windowDir = path.dirname(fileURLToPath(import.meta.url))
const PREVIEW_HTML_PATH = path.join(windowDir, 'picker/inventoryGridPreview.html')
const PREVIEW_PRELOAD_PATH = path.join(windowDir, 'picker/inventoryGridPreviewPreload.cjs')
const DEFAULT_PREVIEW_DURATION_MS = 2800
const MIN_PREVIEW_DURATION_MS = 1000
const MAX_PREVIEW_DURATION_MS = 8000
const PADDING_X_DIP = 14
const PADDING_TOP_DIP = 38
const PADDING_BOTTOM_DIP = 14

function clampDurationMs(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_PREVIEW_DURATION_MS
  return Math.min(MAX_PREVIEW_DURATION_MS, Math.max(MIN_PREVIEW_DURATION_MS, Math.round(num)))
}

function encodePreviewContextArg(context) {
  return `--inventory-grid-preview-context=${Buffer.from(JSON.stringify(context), 'utf8').toString('base64url')}`
}

export function createInventoryGridPreviewController({
  BrowserWindow,
  screen,
  installExternalLinkPolicy,
  getMainWindow = () => null,
  platform = process.platform
}) {
  let previewWindow = null
  let closeTimer = null
  let detachEscListener = null

  function clearEscListener() {
    if (typeof detachEscListener === 'function') {
      try { detachEscListener() } catch { /* ignore cleanup errors */ }
      detachEscListener = null
    }
  }

  function clearCloseTimer() {
    if (closeTimer) {
      clearTimeout(closeTimer)
      closeTimer = null
    }
  }

  function closeInventoryGridPreview() {
    clearCloseTimer()
    clearEscListener()
    if (previewWindow) {
      const win = previewWindow
      previewWindow = null
      if (!win.isDestroyed()) win.close()
    }
    return { success: true }
  }

  function attachMainWindowEscListener() {
    clearEscListener()
    const mainWindow = getMainWindow?.()
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents || mainWindow.webContents.isDestroyed()) return
    const onBeforeInput = (event, input) => {
      if (input?.type === 'keyDown' && input?.key === 'Escape') {
        event?.preventDefault?.()
        closeInventoryGridPreview()
      }
    }
    mainWindow.webContents.on('before-input-event', onBeforeInput)
    detachEscListener = () => {
      if (!mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.removeListener('before-input-event', onBeforeInput)
      }
    }
  }

  function previewInventoryGrid(options = {}) {
    const inventory = options?.inventory || options
    const region = resolveInventoryPreviewRegion(inventory)
    if (!region) {
      return { success: false, error: '尚未配置有效的背包网格，无法预览' }
    }

    closeInventoryGridPreview()

    const durationMs = clampDurationMs(options?.durationMs)
    const screenToDip = typeof screen?.screenToDipRect === 'function'
      ? (rect) => screen.screenToDipRect(null, rect)
      : (rect) => rect
    const gridDip = physicalRectangleToDipBounds(region, platform, screenToDip)
    const windowBounds = {
      x: gridDip.x - PADDING_X_DIP,
      y: gridDip.y - PADDING_TOP_DIP,
      width: Math.max(260, gridDip.width + PADDING_X_DIP * 2),
      height: Math.max(80, gridDip.height + PADDING_TOP_DIP + PADDING_BOTTOM_DIP)
    }
    const gridOffsetX = gridDip.x - windowBounds.x
    const gridOffsetY = gridDip.y - windowBounds.y
    const slotW = Math.round((region.right - region.left) / INVENTORY_LAYOUT.nativeColumns)
    const slotH = Math.round((region.bottom - region.top) / INVENTORY_LAYOUT.rows)

    const context = {
      cols: INVENTORY_LAYOUT.nativeColumns,
      rows: INVENTORY_LAYOUT.rows,
      durationMs,
      slotSizeText: `${slotW}×${slotH}`,
      gridRect: {
        x: gridOffsetX,
        y: gridOffsetY,
        width: gridDip.width,
        height: gridDip.height
      }
    }

    const win = new BrowserWindow(createOverlayWindowOptions({
      ...windowBounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      fullscreenable: false,
      hasShadow: false,
      useContentSize: true,
      show: false,
      webPreferences: createBaseWebPreferences(PREVIEW_PRELOAD_PATH, {
        additionalArguments: [encodePreviewContextArg(context)]
      })
    }, { title: WINDOW_TITLES.INVENTORY_GRID_PREVIEW_OVERLAY, platform }))

    lockWindowTitle(win, WINDOW_TITLES.INVENTORY_GRID_PREVIEW_OVERLAY)
    installExternalLinkPolicy?.(win.webContents, () => {})
    win.setAlwaysOnTop(true, 'screen-saver')
    // 纯展示预览浮窗严禁启用 forward: true，避免 Windows 挂载 WH_MOUSE_LL 全局鼠标钩子。
    win.setIgnoreMouseEvents(true, { forward: false })

    previewWindow = win
    attachMainWindowEscListener()

    win.once('ready-to-show', () => {
      if (win.isDestroyed() || previewWindow !== win) return
      win.setBounds(windowBounds, false)
      win.showInactive()
    })

    win.on('closed', () => {
      if (previewWindow === win) {
        previewWindow = null
        clearCloseTimer()
        clearEscListener()
      }
    })

    closeTimer = setTimeout(() => {
      closeInventoryGridPreview()
    }, durationMs)

    win.loadFile(PREVIEW_HTML_PATH)

    return {
      success: true,
      durationMs,
      region,
      bounds: windowBounds
    }
  }

  return {
    previewInventoryGrid,
    closeInventoryGridPreview,
    getInventoryGridPreviewWindow: () => previewWindow
  }
}
