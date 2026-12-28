/**
 * Purpose: 窗口管理模块门面，统一装配主窗口、制作浮窗、背包浮窗、剧情浮窗、屏幕框选器与调试浮窗，保持导出签名 100% 兼容。
 */
import { app, BrowserWindow, screen, nativeImage, nativeTheme, desktopCapturer } from 'electron'
import {
  computeClampedPreviewCaptureRegion,
  getDisplayPhysicalBounds,
  hasUsefulPixelVariance,
  intersectPhysicalBounds,
  physicalRectangleToImageCrop,
  resolveCaptureSources
} from './coordinates.js'
import { estimateFlaskBarGeometry } from '../../../shared/poeHudGeometry.js'
import { alignFlaskBarVisually, computeFlaskVisualSearchRegion } from '../../../shared/flaskBarVisualAlign.js'
import { loadWindowState, saveWindowState } from './state.js'
import { installExternalLinkPolicy } from './externalLinks.js'
import { createMainWindowController } from './mainWindow.js'
import { createCraftingOverlayController } from './craftingOverlay.js'
import { createBagOverlayController } from './bagOverlay.js'
import { createStoryOverlayController } from './storyOverlay.js'
import { createAtlasTreeOverlayController } from './atlasTreeOverlay.js'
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
  installExternalLinkPolicy,
  commandLine: app?.commandLine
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
let atlasTreeOverlay = null

const mainWindowController = createMainWindowController({
  BrowserWindow,
  screen,
  nativeImage,
  nativeTheme,
  loadWindowState,
  saveWindowState,
  onMainWindowClosed: () => {
    screenPicker?.cancelCoordinatePicker()
    inventoryGridPreview?.closeInventoryGridPreview()
    craftingOverlay.closeOverlayWindow()
    storyOverlay.closeStoryOverlayWindow()
    atlasTreeOverlay?.closeAtlasTreeOverlay()
    bagOverlay.closeBagStashOverlayWindow()
    debugOverlay.closeDebugWindow()
  }
})

atlasTreeOverlay = createAtlasTreeOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy,
  getMainWindow: () => mainWindowController.getMainWindow()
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
  getMainWindowChromeState,
  syncMainWindowTheme,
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
  setCraftingOverlayFontScale,
  moveCraftingOverlayTo
} = craftingOverlay

export const {
  createBagStashOverlayWindow,
  updateBagStashOverlay,
  resizeBagStashOverlay,
  getBagStashOverlaySize,
  setBagStashOverlayDragging,
  setBagStashOverlayInteractiveRects,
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
  setStoryOverlayFontScale,
  updateStoryOverlayLayout,
  updateStoryOverlayInteractiveRects,
  updateStoryOverlay,
  getStoryOverlaySnapshot,
  getStoryOverlayDividerRatio,
  closeStoryOverlayWindow,
  getStoryOverlayWindow
} = storyOverlay

export const {
  openAtlasTreeOverlay,
  closeAtlasTreeOverlay,
  updateAtlasTreeOverlay,
  getAtlasTreeOverlayState,
  setAtlasTreeOverlayOpacity,
  setAtlasTreeOverlayClickThrough,
  setAtlasTreeOverlayDragging,
  moveAtlasTreeOverlayTo,
  getAtlasTreeOverlayWindow
} = atlasTreeOverlay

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
  previewCalibrationOverlay,
  closeInventoryGridPreview,
  getInventoryGridPreviewWindow
} = inventoryGridPreview

/**
 * 截取指定物理像素矩形列表对应的 PNG 图像（用于基于游戏窗口客户区一键截取标题或网格预览）。
 */
export async function capturePhysicalRegions(regionsByKey = {}, { activateGame = true, lowVarianceMessage = '', includeRawImage = false } = {}) {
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
    const win = mainWindowController.getMainWindow?.()
    if (win && !win.isDestroyed?.() && win.isMinimized?.()) {
      try {
        win.restore()
        win.show()
      } catch { /* ignore */ }
    }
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
        throw new Error(lowVarianceMessage || '截取画面信息过少，请确认游戏中已打开对应界面且窗口未被遮挡后再试')
      }
      const actualSize = template.getSize()
      items[key] = {
        displayId: matched.id,
        scaleFactor: matched.scaleFactor,
        displayPhysicalBounds: matched.physicalBounds,
        selectedRegion,
        templateSize: actualSize.width > 0 && actualSize.height > 0 ? actualSize : crop.targetSize,
        png: template.toPNG(),
        ...(includeRawImage ? { _displayScreenshot: screenshot } : {})
      }
    }
    return { success: true, items }
  } catch (error) {
    return {
      success: false,
      code: error?.code || 'AUTO_CAPTURE_FAILED',
      error: error?.message || '自动截取目标区域失败'
    }
  } finally {
    if (activateGame) await restoreMain()
  }
}

function cropDisplayScreenshotRegion(screenshot, displayPhysicalBounds, region) {
  if (!screenshot || screenshot.isEmpty?.() || !displayPhysicalBounds || !region) return null
  const crop = physicalRectangleToImageCrop(region, displayPhysicalBounds, screenshot.getSize())
  let cropped = screenshot.crop({ x: crop.x, y: crop.y, width: crop.width, height: crop.height })
  if (!cropped || cropped.isEmpty?.()) return null
  if (crop.width !== crop.targetSize.width || crop.height !== crop.targetSize.height) {
    cropped = cropped.resize({ ...crop.targetSize, quality: 'best' })
  }
  const actualSize = cropped.getSize()
  const size = actualSize.width > 0 && actualSize.height > 0 ? actualSize : crop.targetSize
  return { image: cropped, size }
}

/**
 * 截取指定物理区域（自动扩展少量外边距，并支持按游戏客户区 clampBounds 严密钳制）并返回 data URL、
 * 目标网格相对百分比位置及可选的 5 槽药剂栏视觉自动对齐结果。
 */
export async function captureRegionPreview(options = {}) {
  const raw = options?.region
  const left = Math.round(Number(raw?.left))
  const top = Math.round(Number(raw?.top))
  const right = Math.round(Number(raw?.right))
  const bottom = Math.round(Number(raw?.bottom))
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    return { success: false, error: '无效的预览区域坐标' }
  }

  const padding = Math.max(0, Math.min(120, Math.round(Number(options?.padding ?? 28) || 0)))
  const displays = screen.getAllDisplays()
  const displayMetas = displays.map(display => ({
    display,
    physicalBounds: getDisplayPhysicalBounds(display, process.platform, point => screen.dipToScreenPoint(point))
  }))
  const centerX = Math.round((left + right) / 2)
  const centerY = Math.round((top + bottom) / 2)
  const matched = displayMetas.find(meta => (
    centerX >= meta.physicalBounds.x
    && centerX < meta.physicalBounds.x + meta.physicalBounds.width
    && centerY >= meta.physicalBounds.y
    && centerY < meta.physicalBounds.y + meta.physicalBounds.height
  )) || displayMetas[0]

  const bounds = matched?.physicalBounds
  const clampBounds = options?.clampBounds || options?.flaskVisualAlign?.clientRect || null
  const paddedRegion = computeClampedPreviewCaptureRegion(
    { left, top, right, bottom },
    { padding, displayBounds: bounds, clampBounds }
  )
  if (!paddedRegion) {
    return { success: false, error: '无效的预览区域坐标' }
  }

  const alignCfg = options?.flaskVisualAlign && typeof options.flaskVisualAlign === 'object'
    ? options.flaskVisualAlign
    : null

  const captured = await capturePhysicalRegions(
    { preview: paddedRegion },
    {
      activateGame: options?.activateGame !== false,
      lowVarianceMessage: String(options?.lowVarianceMessage || '').trim(),
      includeRawImage: Boolean(alignCfg)
    }
  )
  if (!captured?.success) return captured
  const item = captured.items?.preview
  if (!item?.png?.length) return { success: false, error: '未截取到游戏画面，请重试' }

  let finalRegion = { left, top, right, bottom }
  let finalCaptureRegion = paddedRegion
  let finalPng = item.png
  let flaskAlignment = null

  if (alignCfg && item._displayScreenshot && item.displayPhysicalBounds) {
    const alignMode = alignCfg.mode === 'refine' ? 'refine' : (alignCfg.mode === 'wide' ? 'wide' : 'auto')
    const serverId = alignCfg.serverId === 'international' ? 'international' : 'cn'
    const effectiveDisplayBounds = intersectPhysicalBounds(item.displayPhysicalBounds, alignCfg.clientRect)

    const runAlignOnMode = (modeName) => {
      const searchRect = computeFlaskVisualSearchRegion(alignCfg.clientRect, {
        serverId,
        priorCalibration: alignCfg.calibration || null,
        mode: modeName
      })
      const clampedSearch = searchRect && effectiveDisplayBounds
        ? intersectPhysicalBounds(searchRect, effectiveDisplayBounds)
        : searchRect
      if (!clampedSearch) return { matched: false, reason: 'invalid-search-region', score: 0 }
      const searchCrop = cropDisplayScreenshotRegion(item._displayScreenshot, item.displayPhysicalBounds, clampedSearch)
      if (!searchCrop) return { matched: false, reason: 'crop-failed', score: 0 }
      const bitmap = searchCrop.image.toBitmap()
      return alignFlaskBarVisually({
        bitmap,
        imageWidth: searchCrop.size.width,
        imageHeight: searchCrop.size.height,
        pixelFormat: 'bgra',
        captureRegion: clampedSearch,
        clientRect: alignCfg.clientRect,
        serverId,
        priorCalibration: alignCfg.calibration || null,
        mode: modeName,
        allowWideSearch: modeName === 'wide'
      })
    }

    flaskAlignment = runAlignOnMode(alignMode)
    if (!flaskAlignment?.matched && alignMode === 'auto' && alignCfg.allowWideSearch !== false) {
      const wideResult = runAlignOnMode('wide')
      if (wideResult?.matched) flaskAlignment = wideResult
    }

    if (flaskAlignment?.matched && flaskAlignment.calibration) {
      const effectiveCal = (alignMode === 'auto' && flaskAlignment.withinDefaultTolerance)
        ? null
        : flaskAlignment.calibration
      const alignedGeometry = estimateFlaskBarGeometry(alignCfg.clientRect, {
        serverId,
        calibration: effectiveCal
      })
      if (alignedGeometry?.frameRegion) {
        const nextPadded = computeClampedPreviewCaptureRegion(
          alignedGeometry.frameRegion,
          { padding, displayBounds: item.displayPhysicalBounds, clampBounds }
        )
        if (nextPadded) {
          const recropped = cropDisplayScreenshotRegion(item._displayScreenshot, item.displayPhysicalBounds, nextPadded)
          if (recropped) {
            finalRegion = {
              left: alignedGeometry.frameRegion.left,
              top: alignedGeometry.frameRegion.top,
              right: alignedGeometry.frameRegion.right,
              bottom: alignedGeometry.frameRegion.bottom
            }
            finalCaptureRegion = nextPadded
            finalPng = recropped.image.toPNG()
          }
        }
      }
    }
  }

  const padW = Math.max(1, finalCaptureRegion.right - finalCaptureRegion.left)
  const padH = Math.max(1, finalCaptureRegion.bottom - finalCaptureRegion.top)
  return {
    success: true,
    previewUrl: `data:image/png;base64,${finalPng.toString('base64')}`,
    region: finalRegion,
    captureRegion: finalCaptureRegion,
    gridBox: {
      leftPct: ((finalRegion.left - finalCaptureRegion.left) / padW) * 100,
      topPct: ((finalRegion.top - finalCaptureRegion.top) / padH) * 100,
      widthPct: ((finalRegion.right - finalRegion.left) / padW) * 100,
      heightPct: ((finalRegion.bottom - finalRegion.top) / padH) * 100
    },
    ...(flaskAlignment ? { flaskAlignment } : {}),
    displayId: item.displayId || '',
    displayPhysicalBounds: item.displayPhysicalBounds || null,
    scaleFactor: item.scaleFactor || 1,
    capturedAt: new Date().toISOString()
  }
}
