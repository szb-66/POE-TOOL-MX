/**
 * Purpose: 窗口管理模块门面，统一装配主窗口、制作浮窗、背包浮窗、剧情浮窗、屏幕框选器与调试浮窗，保持导出签名 100% 兼容。
 */
import { BrowserWindow, screen, nativeImage, desktopCapturer } from 'electron'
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
  closeInventoryGridPreview,
  getInventoryGridPreviewWindow
} = inventoryGridPreview
