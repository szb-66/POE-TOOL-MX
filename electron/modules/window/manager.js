/**
 * Purpose: 窗口管理模块门面，统一装配主窗口、制作浮窗、背包浮窗、剧情浮窗、屏幕框选器与调试浮窗，保持导出签名 100% 兼容。
 */
import { BrowserWindow, screen, nativeImage, desktopCapturer } from 'electron'
import {
  getDisplayPhysicalBounds,
  hasUsefulPixelVariance,
  physicalRectangleToImageCrop,
  resolveCaptureSources
} from './coordinates.js'
import { loadWindowState, saveWindowState } from './state.js'
import { installExternalLinkPolicy } from './externalLinks.js'
import { createMainWindowController } from './mainWindow.js'
import { createCraftingOverlayController } from './craftingOverlay.js'
import { createBagOverlayController } from './bagOverlay.js'
import { createStoryOverlayController } from './storyOverlay.js'
import { createScreenPickerController } from './screenPicker.js'
import { createDebugOverlayController } from './debugOverlay.js'
import { createInventoryGridPreviewController } from './inventoryGridPreviewOverlay.js'

let windowActivation = null

export function configureWindowActivation(service) {
  windowActivation = service
}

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

export function describeGameActivationFailure(codeOrResult) {
  if (codeOrResult && typeof codeOrResult === 'object') {
    const dynamicMessage = String(codeOrResult.message || '').trim()
    if (dynamicMessage) return dynamicMessage
    return windowActivation?.gameFailureMessage?.(codeOrResult) || `无法激活游戏窗口（${codeOrResult.code || 'unknown'}）`
  }
  return windowActivation?.gameFailureMessage?.(codeOrResult) || `无法激活游戏窗口（${codeOrResult || 'unknown'}）`
}

const craftingOverlay = createCraftingOverlayController({
  BrowserWindow,
  screen,
  nativeImage,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
})

const bagOverlay = createBagOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
})

const storyOverlay = createStoryOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
})

const debugOverlay = createDebugOverlayController({
  BrowserWindow,
  screen,
  installExternalLinkPolicy
})

let screenPicker = null
let inventoryGridPreview = null

const mainWindowController = createMainWindowController({
  BrowserWindow,
  screen,
  nativeImage,
  loadWindowState,
  saveWindowState,
  onMainWindowClosed: () => {
    screenPicker?.cancelCoordinatePicker()
    inventoryGridPreview?.closeInventoryGridPreview()
    craftingOverlay.closeOverlayWindow()
    storyOverlay.closeStoryOverlayWindow()
    bagOverlay.closeBagStashOverlayWindow()
    debugOverlay.closeDebugWindow()
  }
})

inventoryGridPreview = createInventoryGridPreviewController({
  BrowserWindow,
  screen,
  installExternalLinkPolicy,
  getMainWindow: () => mainWindowController.getMainWindow()
})

screenPicker = createScreenPickerController({
  BrowserWindow,
  screen,
  desktopCapturer,
  installExternalLinkPolicy,
  minimizeMainWindowForAutomation: () => mainWindowController.minimizeMainWindowForAutomation(),
  getWindowActivation: () => windowActivation,
  describeGameActivationFailure
})

export const {
  createMainWindow,
  getMainWindow,
  setDevToolsVisible,
  getDevToolsVisible,
  toggleDevTools,
  minimizeMainWindowForAutomation
} = mainWindowController

export const {
  configureOverlayOutsideClickCloser,
  createOverlayWindow,
  closeOverlayWindow,
  armOverlayOutsideClickClose,
  disarmOverlayOutsideClickClose,
  getOverlayWindow,
  setCraftingOverlayDragging,
  moveCraftingOverlayTo
} = craftingOverlay

export const {
  createBagStashOverlayWindow,
  updateBagStashOverlay,
  getBagStashOverlayWindow,
  closeBagStashOverlayWindow
} = bagOverlay

export const {
  createStoryOverlayWindow,
  resizeStoryOverlay,
  setStoryOverlayDragging,
  getStoryOverlayDividerBounds,
  setStoryOverlayDividerDragging,
  moveStoryOverlayDividerTo,
  moveStoryOverlayTo,
  setStoryOverlayOpacity,
  updateStoryOverlayLayout,
  updateStoryOverlay,
  getStoryOverlaySnapshot,
  getStoryOverlayDividerRatio,
  closeStoryOverlayWindow,
  getStoryOverlayWindow
} = storyOverlay

export const {
  pickScreenCoordinate,
  pickScreenRegion,
  getScreenPickerContext,
  submitCoordinatePickerPoint,
  submitScreenPickerRegion,
  cancelCoordinatePicker
} = screenPicker

export const {
  createDebugWindow,
  closeDebugWindow,
  getDebugWindow
} = debugOverlay

export const {
  previewInventoryGrid,
  previewCalibrationOverlay,
  closeInventoryGridPreview,
  getInventoryGridPreviewWindow
} = inventoryGridPreview

/**
 * 截取指定物理像素矩形列表对应的 PNG 图像（用于基于游戏窗口客户区一键截取仓库/背包标题模板）。
 */
export async function capturePhysicalRegions(regionsByKey = {}, { activateGame = true } = {}) {
  const entries = Object.entries(regionsByKey || {}).filter(([, r]) => (
    r && Number(r.right) > Number(r.left) && Number(r.bottom) > Number(r.top)
  ))
  if (!entries.length) {
    return { success: false, error: '没有可截取的有效目标区域' }
  }

  let restoredMain = false
  const restoreMain = async () => {
    if (restoredMain) return
    restoredMain = true
    try { await windowActivation?.activateMain({ source: 'auto-region-capture' }) } catch { /* ignore */ }
  }

  try {
    if (activateGame) {
      const minimized = mainWindowController.minimizeMainWindowForAutomation()
      const [activation] = await Promise.all([
        windowActivation?.activateGame({ source: 'auto-region-capture' }),
        minimized
      ])
      if (!activation?.success) {
        return {
          success: false,
          code: activation?.code || 'GAME_ACTIVATION_FAILED',
          error: activation?.message || describeGameActivationFailure(activation || activation?.code)
        }
      }
      await new Promise(resolve => setTimeout(resolve, 140))
    }

    const displays = screen.getAllDisplays()
    const displayMetas = displays.map(display => ({
      display,
      id: String(display.id),
      scaleFactor: display.scaleFactor,
      physicalBounds: getDisplayPhysicalBounds(
        display,
        process.platform,
        point => screen.dipToScreenPoint(point)
      )
    }))
    const maxSize = displayMetas.reduce((acc, item) => ({
      width: Math.max(acc.width, item.physicalBounds.width),
      height: Math.max(acc.height, item.physicalBounds.height)
    }), { width: 1, height: 1 })
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: maxSize })
    const resolved = resolveCaptureSources(displays, sources)

    const items = {}
    for (const [key, selectedRegion] of entries) {
      const centerX = Math.round((selectedRegion.left + selectedRegion.right) / 2)
      const centerY = Math.round((selectedRegion.top + selectedRegion.bottom) / 2)
      const matched = displayMetas.find(meta => (
        centerX >= meta.physicalBounds.x
        && centerX < meta.physicalBounds.x + meta.physicalBounds.width
        && centerY >= meta.physicalBounds.y
        && centerY < meta.physicalBounds.y + meta.physicalBounds.height
      )) || displayMetas[0]
      if (!matched) throw new Error('未找到目标区域所在显示器')
      const source = resolved.get(matched.id)
      const screenshot = source?.thumbnail
      if (!screenshot || screenshot.isEmpty()) throw new Error('屏幕截图不可用')
      const crop = physicalRectangleToImageCrop(selectedRegion, matched.physicalBounds, screenshot.getSize())
      let template = screenshot.crop({ x: crop.x, y: crop.y, width: crop.width, height: crop.height })
      if (template.isEmpty()) throw new Error(`截取区域 ${key} 失败：图像为空`)
      if (crop.width !== crop.targetSize.width || crop.height !== crop.targetSize.height) {
        template = template.resize({ ...crop.targetSize, quality: 'best' })
      }
      if (!hasUsefulPixelVariance(template.toBitmap())) {
        throw new Error('截取画面信息过少，请确认游戏中已同时打开仓库与背包界面后再试')
      }
      const actualSize = template.getSize()
      items[key] = {
        displayId: matched.id,
        scaleFactor: matched.scaleFactor,
        displayPhysicalBounds: matched.physicalBounds,
        selectedRegion,
        templateSize: actualSize.width > 0 && actualSize.height > 0 ? actualSize : crop.targetSize,
        png: template.toPNG()
      }
    }
    return { success: true, items }
  } catch (error) {
    return {
      success: false,
      code: error?.code || 'AUTO_CAPTURE_FAILED',
      error: error?.message || '自动截取标题区域失败'
    }
  } finally {
    if (activateGame) await restoreMain()
  }
}
