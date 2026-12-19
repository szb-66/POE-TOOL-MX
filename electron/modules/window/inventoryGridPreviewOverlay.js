/**
 * Purpose: 校准区域与标点（背包 12×5 网格、仓库 12×12 网格、标题框、血蓝球/传送门采样标点）纯展示半透明穿透预览叠层控制器。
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
import {
  INVENTORY_LAYOUT,
  normalizeInventoryRegion,
  resolveInventoryPreviewRegion
} from '../../../shared/inventorySettings.js'

const windowDir = path.dirname(fileURLToPath(import.meta.url))
const PREVIEW_HTML_PATH = path.join(windowDir, 'picker/inventoryGridPreview.html')
const PREVIEW_PRELOAD_PATH = path.join(windowDir, 'picker/inventoryGridPreviewPreload.cjs')
const DEFAULT_PREVIEW_DURATION_MS = 2800
const MIN_PREVIEW_DURATION_MS = 1000
const MAX_PREVIEW_DURATION_MS = 8000
const PADDING_X_DIP = 14
const PADDING_TOP_DIP = 38
const PADDING_BOTTOM_DIP = 14
const POINT_BOX_RADIUS_PX = 42

function clampDurationMs(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_PREVIEW_DURATION_MS
  return Math.min(MAX_PREVIEW_DURATION_MS, Math.max(MIN_PREVIEW_DURATION_MS, Math.round(num)))
}

function encodePreviewContextArg(context) {
  return `--inventory-grid-preview-context=${Buffer.from(JSON.stringify(context), 'utf8').toString('base64url')}`
}

function normalizePoints(points = []) {
  if (!Array.isArray(points)) return []
  return points
    .map(item => {
      const x = Number(item?.x)
      const y = Number(item?.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      return {
        x: Math.round(x),
        y: Math.round(y),
        label: String(item?.label || '').trim().slice(0, 32),
        color: /^#[0-9a-fA-F]{6}$/.test(String(item?.color || '').trim()) ? String(item.color).trim() : '#10b981'
      }
    })
    .filter(Boolean)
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

  function openPreviewWindow({ windowBounds, context, durationMs, region }) {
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

  function screenToDipRectFn() {
    return typeof screen?.screenToDipRect === 'function'
      ? (rect) => screen.screenToDipRect(null, rect)
      : (rect) => rect
  }

  function previewCalibrationOverlay(options = {}) {
    const mode = ['grid', 'region', 'points'].includes(options?.mode) ? options.mode : 'grid'
    const durationMs = clampDurationMs(options?.durationMs)
    const screenToDip = screenToDipRectFn()

    if (mode === 'points') {
      const points = normalizePoints(options?.points)
      if (!points.length) {
        return { success: false, error: '没有可预览的有效标点坐标' }
      }
      closeInventoryGridPreview()
      const minX = Math.min(...points.map(p => p.x)) - POINT_BOX_RADIUS_PX
      const minY = Math.min(...points.map(p => p.y)) - POINT_BOX_RADIUS_PX
      const maxX = Math.max(...points.map(p => p.x)) + POINT_BOX_RADIUS_PX
      const maxY = Math.max(...points.map(p => p.y)) + POINT_BOX_RADIUS_PX
      const physicalRegion = { left: minX, top: minY, right: maxX, bottom: maxY }
      const dipBounds = physicalRectangleToDipBounds(physicalRegion, platform, screenToDip)
      const windowBounds = {
        x: dipBounds.x - 40,
        y: dipBounds.y - PADDING_TOP_DIP,
        width: Math.max(280, dipBounds.width + 80),
        height: Math.max(110, dipBounds.height + PADDING_TOP_DIP + 28)
      }
      const mappedPoints = points.map(pt => {
        const ptDip = physicalRectangleToDipBounds(
          { left: pt.x, top: pt.y, right: pt.x + 1, bottom: pt.y + 1 },
          platform,
          screenToDip
        )
        return {
          x: ptDip.x - windowBounds.x,
          y: ptDip.y - windowBounds.y,
          rawX: pt.x,
          rawY: pt.y,
          label: pt.label,
          color: pt.color
        }
      })
      const context = {
        mode: 'points',
        title: String(options?.title || '自动定位采样点预览').slice(0, 60),
        durationMs,
        points: mappedPoints
      }
      return openPreviewWindow({ windowBounds, context, durationMs, region: physicalRegion })
    }

    const region = normalizeInventoryRegion(options?.region)
      || resolveInventoryPreviewRegion(options?.inventory || options)
    if (!region) {
      return { success: false, error: '尚未配置有效区域，无法预览' }
    }

    closeInventoryGridPreview()

    const cols = mode === 'region'
      ? 1
      : Math.max(1, Math.min(24, Math.trunc(Number(options?.cols) || INVENTORY_LAYOUT.nativeColumns)))
    const rows = mode === 'region'
      ? 1
      : Math.max(1, Math.min(24, Math.trunc(Number(options?.rows) || INVENTORY_LAYOUT.rows)))
    const gridDip = physicalRectangleToDipBounds(region, platform, screenToDip)
    const windowBounds = {
      x: gridDip.x - PADDING_X_DIP,
      y: gridDip.y - PADDING_TOP_DIP,
      width: Math.max(260, gridDip.width + PADDING_X_DIP * 2),
      height: Math.max(80, gridDip.height + PADDING_TOP_DIP + PADDING_BOTTOM_DIP)
    }
    const gridOffsetX = gridDip.x - windowBounds.x
    const gridOffsetY = gridDip.y - windowBounds.y
    const slotW = Math.round((region.right - region.left) / cols)
    const slotH = Math.round((region.bottom - region.top) / rows)

    const context = {
      mode,
      title: String(options?.title || '').slice(0, 60),
      cols,
      rows,
      durationMs,
      slotSizeText: mode === 'region'
        ? `${Math.round(region.right - region.left)}×${Math.round(region.bottom - region.top)}`
        : `${slotW}×${slotH}`,
      gridRect: {
        x: gridOffsetX,
        y: gridOffsetY,
        width: gridDip.width,
        height: gridDip.height
      }
    }

    return openPreviewWindow({ windowBounds, context, durationMs, region })
  }

  function previewInventoryGrid(options = {}) {
    const inventory = options?.inventory || options
    const region = resolveInventoryPreviewRegion(inventory)
    if (!region) {
      return { success: false, error: '尚未配置有效的背包网格，无法预览' }
    }
    return previewCalibrationOverlay({
      mode: 'grid',
      region,
      cols: INVENTORY_LAYOUT.nativeColumns,
      rows: INVENTORY_LAYOUT.rows,
      title: options?.title || '',
      durationMs: options?.durationMs
    })
  }

  return {
    previewInventoryGrid,
    previewCalibrationOverlay,
    closeInventoryGridPreview,
    getInventoryGridPreviewWindow: () => previewWindow
  }
}
