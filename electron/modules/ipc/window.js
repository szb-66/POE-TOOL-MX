/**
 * Purpose: 注册窗口控制相关的 IPC 处理器
 * Inputs: window (object) - 窗口管理模块
 * Outputs: 注册 IPC 处理器，无返回值
 * Preconditions: 窗口已创建
 * Edge cases: 窗口不存在时静默处理；文件操作失败时返回原始结果
 * Errors: 文件操作失败时返回错误，不抛出异常
 */

import { ipcMain, BrowserWindow, dialog, app } from 'electron'
import { withStallMonitorPaused } from '../telemetry/stallMonitor.js'
import { saveWindowState } from '../window/state.js'
import { importOverlayBackgroundAsync } from '../window/backgroundImport.js'
import { OverlayDragSession } from '../window/overlayDrag.js'
import { batchRecoveryStore } from '../crafting/batchRecovery.js'
import { getGameClientPhysicalBounds } from '../system/gameDpi.js'
import { overlayFontScaleState } from '../window/overlayFontScaleState.js'
import { resolveOverlayFontScaleFactor } from '../../../shared/overlayFontScale.js'
import { attachRelativeToPickedPoint, resolvePickAnchorHint } from '../../../shared/poeHudGeometry.js'

export { attachRelativeToPickedPoint, resolvePickAnchorHint }

export function registerWindowHandlers(window, { windowActivation, windowClose, exitDiagnostics, python, gameWindowTitles, server, mapTrackerOverlay } = {}) {
  const { getMainWindow, getOverlayWindow, closeOverlayWindow, armOverlayOutsideClickClose, disarmOverlayOutsideClickClose } = window
  const craftingOverlayDrag = new OverlayDragSession()
  const storyOverlayDrag = new OverlayDragSession()
  const storyOverlayDividerDrag = new OverlayDragSession()
  const atlasTreeOverlayDrag = new OverlayDragSession()

  // 窗口控制 IPC
  ipcMain.handle('window-minimize', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
  })

  ipcMain.handle('window-maximize', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
    }
  })

  ipcMain.handle('window-close', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (exitDiagnostics) exitDiagnostics.withWindowCloseSource(mainWindow, () => mainWindow.close())
      else mainWindow.close()
    }
  })

  ipcMain.handle('close-overlay-window', () => {
    closeOverlayWindow()
  })

  ipcMain.handle('arm-overlay-outside-click-close', () => {
    armOverlayOutsideClickClose()
  })

  ipcMain.handle('disarm-overlay-outside-click-close', () => {
    disarmOverlayOutsideClickClose()
  })

  ipcMain.handle('window-close-behavior-update', (_event, input) => (
    windowClose?.configure(input) || { success: false, error: '窗口关闭行为控制器不可用' }
  ))

  ipcMain.handle('window-close-choice-resolve', (_event, input) => (
    windowClose?.resolveCloseChoice(input) || { success: false, error: '窗口关闭行为控制器不可用' }
  ))

  ipcMain.handle('window-close-choice-cancel', () => (
    windowClose?.cancelCloseChoice() || { success: false, error: '窗口关闭行为控制器不可用' }
  ))

  ipcMain.handle('crafting-batch-return-to-scan', async (event) => {
    const overlay = getOverlayWindow()
    if (!overlay || overlay.isDestroyed() || event.sender !== overlay.webContents) {
      return { success: false, error: '仅制作浮层可请求返回批量扫描' }
    }
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return { success: false, error: '主窗口不可用' }
    const activation = await windowActivation?.activateMain({ source: 'crafting-batch-return-to-scan' })
    if (!activation?.success) return { success: false, error: `无法恢复主窗口（${activation?.code || 'activation-unavailable'}）` }
    mainWindow.webContents.send('crafting-batch-scan-requested')
    batchRecoveryStore.clear()
    closeOverlayWindow()
    return { success: true }
  })

  const OVERLAY_MAIN_ROUTE_MAP = Object.freeze({
    localization: { path: '/localization' }
  })

  ipcMain.handle('window-overlay-open-main-route', async (event, payload) => {
    const overlay = getOverlayWindow()
    if (!overlay || overlay.isDestroyed() || event.sender !== overlay.webContents) {
      return { success: false, error: { code: 'OVERLAY_SENDER_REJECTED', message: '仅制作浮窗可请求跳转主窗口' } }
    }
    const rawTarget = typeof payload === 'string'
      ? payload.trim()
      : String(payload?.target || '').trim()
    const route = OVERLAY_MAIN_ROUTE_MAP[rawTarget]
    if (!route) {
      return { success: false, error: { code: 'INVALID_ROUTE', message: '目标页面无效' } }
    }
    if (rawTarget === 'localization' && server?.id !== 'international') {
      return { success: false, error: { code: 'SERVER_FEATURE_UNAVAILABLE', message: '游戏汉化仅适用于国际服客户端' } }
    }
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: { code: 'MAIN_UNAVAILABLE', message: '主窗口不可用' } }
    }
    const activation = await windowActivation?.activateMain?.({ source: 'crafting-overlay-route-link' })
    if (activation && activation.success === false) {
      return { success: false, error: { code: activation.code || 'ACTIVATION_UNAVAILABLE', message: '无法恢复主窗口' } }
    }
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('window:navigate-main', route)
    }
    closeOverlayWindow()
    return { success: true }
  })

  ipcMain.handle('window-toggle-always-on-top', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      const isAlwaysOnTop = mainWindow.isAlwaysOnTop()
      const newState = !isAlwaysOnTop
      mainWindow.setAlwaysOnTop(newState)
      saveWindowState({ alwaysOnTop: newState })
      return newState
    }
    return false
  })

  ipcMain.handle('window-is-always-on-top', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow.isAlwaysOnTop()
    return false
  })

  ipcMain.handle('window-get-state', () => (
    window.getMainWindowChromeState?.() || { isMaximized: false, isFullScreen: false }
  ))

  ipcMain.handle('window-sync-theme', (event, payload = {}) => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { success: false }
    }
    const result = window.syncMainWindowTheme?.(payload)
    return { success: true, ...result }
  })

  ipcMain.handle('set-devtools-visible', (event, visible) => {
    return { visible: window.setDevToolsVisible(Boolean(visible)) }
  })

  ipcMain.handle('get-devtools-visible', () => {
    return { visible: window.getDevToolsVisible() }
  })

  const resolvePythonPathAsync = async () => {
    if (typeof python?.resolvePythonRuntimeAsync === 'function') {
      const runtime = await python.resolvePythonRuntimeAsync()
      if (runtime?.ready && runtime?.path) return runtime.path
      return null
    }
    return python?.detectPythonPath?.() || null
  }

  ipcMain.handle('pick-screen-coordinate', async (_event, options = null) => {
    const result = await window.pickScreenCoordinate()
    if (!result || result.canceled || result.success === false) return result
    try {
      const bounds = await getGameClientPhysicalBounds({
        pythonPath: await resolvePythonPathAsync(),
        gameWindowTitles: gameWindowTitles?.getTitles?.(),
        gameWindowProcessNames: gameWindowTitles?.getProcessNames?.(),
        currentServerId: server?.id || server?.mode || ''
      })
      if (bounds?.success && bounds.clientRect) {
        return attachRelativeToPickedPoint(result, bounds.clientRect, options)
      }
    } catch {
      // 获取游戏客户区失败时安全退化为纯物理坐标
    }
    return result
  })

  ipcMain.handle('screen-picker-region', (_event, options) => {
    return window.pickScreenRegion(options)
  })

  ipcMain.handle('window-preview-calibration', (_event, options) => {
    return window.previewCalibrationOverlay?.(options) || { success: false, error: '校准预览叠层不可用' }
  })

  ipcMain.handle('window-close-calibration-preview', () => {
    return window.closeInventoryGridPreview?.() || { success: true }
  })

  ipcMain.handle('window-capture-region-preview', (_event, options) => {
    return window.captureRegionPreview?.(options) || { success: false, error: '区域画面预览不可用' }
  })

  ipcMain.handle('window-get-game-client-bounds', async (_event, options = null) => {
    return getGameClientPhysicalBounds({
      pythonPath: await resolvePythonPathAsync(),
      gameWindowTitles: gameWindowTitles?.getTitles?.(),
      gameWindowProcessNames: gameWindowTitles?.getProcessNames?.(),
      currentServerId: server?.id || server?.mode || '',
      strictClientRect: Boolean(options?.strictClientRect)
    })
  })

  ipcMain.handle('screen-picker-context', (event) => {
    return window.getScreenPickerContext(event.sender)
  })

  ipcMain.on('coordinate-picker-select', (event, point) => {
    window.submitCoordinatePickerPoint(event.sender, point)
  })

  ipcMain.handle('screen-picker-region-select', (event, rectangle) => {
    return window.submitScreenPickerRegion(event.sender, rectangle)
  })

  ipcMain.on('coordinate-picker-cancel', (event) => {
    window.cancelCoordinatePicker(event.sender)
  })

  // 移动窗口
  ipcMain.on('window-move', (event, payload) => {
    if (!payload || typeof payload !== 'object') return
    const x = Number(payload.x)
    const y = Number(payload.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      // 使用 setBounds 并显式保留当前宽高，防止在 Windows 上拖动时改变窗口大小
      const { width, height } = win.getBounds()
      win.setBounds({ x: Math.round(x), y: Math.round(y), width, height })
    }
  })

  const importBackground = async (sourcePath) => {
    try {
      return await importOverlayBackgroundAsync(sourcePath, { userDataPath: app.getPath('userData') })
    } catch (error) {
      return {
        success: false,
        error: { code: error.code || 'BACKGROUND_IMPORT_FAILED', message: error.message || '导入背景失败' }
      }
    }
  }

  ipcMain.handle('select-overlay-background', async () => {
    const mainWindow = getMainWindow()
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
    const result = await withStallMonitorPaused('native-dialog', () => dialog.showOpenDialog(parent, {
      properties: ['openFile'],
      filters: [
        { name: 'Images/Videos', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'webm', 'ogg', 'mov'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    }))

    if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true }
    return { ...(await importBackground(result.filePaths[0])), canceled: false }
  })

  ipcMain.on('crafting-overlay-move', (event, point = {}) => {
    const overlay = getOverlayWindow()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      if (craftingOverlayDrag.begin(event.sender.id, point, overlay.getBounds())) window.setCraftingOverlayDragging(true)
      return
    }
    if (point.phase === 'end') {
      if (craftingOverlayDrag.end(event.sender.id)) window.setCraftingOverlayDragging(false)
      return
    }
    if (point.phase !== 'move') return
    const requested = craftingOverlayDrag.move(event.sender.id, point)
    if (requested) window.moveCraftingOverlayTo(requested)
  })

  ipcMain.on('story-overlay-move', (event, point = {}) => {
    const overlay = window.getStoryOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      if (storyOverlayDrag.begin(event.sender.id, point, overlay.getBounds())) window.setStoryOverlayDragging(true)
      return
    }
    if (point.phase === 'end') {
      if (storyOverlayDrag.end(event.sender.id)) window.setStoryOverlayDragging(false)
      return
    }
    if (point.phase !== 'move') return
    const requested = storyOverlayDrag.move(event.sender.id, point)
    if (requested) window.moveStoryOverlayTo(requested)
  })

  ipcMain.on('story-overlay-divider-drag', (event, point = {}) => {
    const overlay = window.getStoryOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      const dividerBounds = window.getStoryOverlayDividerBounds?.()
      if (dividerBounds && storyOverlayDividerDrag.begin(event.sender.id, point, dividerBounds)) {
        window.setStoryOverlayDividerDragging(true)
      }
      return
    }
    if (point.phase === 'end') {
      if (storyOverlayDividerDrag.end(event.sender.id)) window.setStoryOverlayDividerDragging(false)
      return
    }
    if (point.phase !== 'move') return
    const requested = storyOverlayDividerDrag.move(event.sender.id, point)
    if (requested) window.moveStoryOverlayDividerTo(requested)
  })

  ipcMain.handle('import-overlay-background', (_event, sourcePath) => importBackground(sourcePath))

  // 更新覆盖层设置
  ipcMain.handle('update-overlay-settings', async (event, settings) => {
    const overlayWindow = getOverlayWindow()
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('update-overlay-settings', settings)
    }
    return { success: true }
  })

  ipcMain.handle('overlay-font-scale:get', () => overlayFontScaleState.getConfig())

  ipcMain.handle('overlay-font-scale:update', (_event, payload) => {
    const { config, changed } = overlayFontScaleState.update(payload)
    window.setStoryOverlayFontScale?.(resolveOverlayFontScaleFactor(config, 'story'))
    window.setCraftingOverlayFontScale?.(resolveOverlayFontScaleFactor(config, 'crafting'))
    mapTrackerOverlay?.setFontScale?.(resolveOverlayFontScaleFactor(config, 'mapTracker'))
    if (changed) {
      for (const targetWindow of BrowserWindow.getAllWindows()) {
        if (!targetWindow.isDestroyed()) {
          targetWindow.webContents.send('overlay-font-scale:changed', config)
        }
      }
    }
    return { success: true, config, changed }
  })

  ipcMain.handle('open-story-overlay', (event, snapshot, options) => {
    window.createStoryOverlayWindow(snapshot, options)
    return { success: true }
  })

  ipcMain.handle('close-story-overlay', () => {
    window.closeStoryOverlayWindow()
    return { success: true }
  })

  ipcMain.handle('update-story-overlay', (event, snapshot) => {
    window.updateStoryOverlay(snapshot)
    return { success: true }
  })

  ipcMain.handle('get-story-overlay-state', () => window.getStoryOverlaySnapshot())

  ipcMain.handle('get-story-overlay-divider-ratio', () => window.getStoryOverlayDividerRatio())

  ipcMain.handle('resize-story-overlay', (event, size) => ({
    success: window.resizeStoryOverlay(size)
  }))

  ipcMain.handle('set-story-overlay-opacity', (event, opacity) => ({
    success: window.setStoryOverlayOpacity(opacity)
  }))

  ipcMain.handle('update-story-overlay-layout', (event, layout) => ({
    success: window.updateStoryOverlayLayout(layout)
  }))

  ipcMain.on('story-overlay-interactive-rects', (event, rects) => {
    const overlay = window.getStoryOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    window.updateStoryOverlayInteractiveRects?.(rects)
  })

  ipcMain.on('story-overlay-toggle-skill-purchased', (event, payload) => {
    const overlay = window.getStoryOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (!payload || typeof payload !== 'object' || typeof payload.skillId !== 'string' || !payload.skillId) return
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('story-overlay-skill-purchased-toggled', {
        skillId: payload.skillId,
        skillName: typeof payload.skillName === 'string' ? payload.skillName : '',
        groupId: typeof payload.groupId === 'string' ? payload.groupId : '',
        chapterIndex: Number.isInteger(Number(payload.chapterIndex)) ? Number(payload.chapterIndex) : -1,
        skillPresetId: typeof payload.skillPresetId === 'string' ? payload.skillPresetId : ''
      })
    }
  })

  ipcMain.on('story-overlay-toggle-current-step-only', (event, enabled) => {
    const overlay = window.getStoryOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('story-overlay-current-step-only-toggled', Boolean(enabled))
    }
  })

  // 异界天赋盘只读迷你悬浮参考窗控制
  ipcMain.handle('atlas-tree-overlay:open', (_event, snapshot, options) => {
    window.openAtlasTreeOverlay?.(snapshot, options)
    return { success: true, ...(window.getAtlasTreeOverlayState?.() || { open: true }) }
  })

  ipcMain.handle('atlas-tree-overlay:close', () => {
    const status = window.closeAtlasTreeOverlay?.() || { open: false }
    return { success: true, ...status }
  })

  ipcMain.handle('atlas-tree-overlay:update', (_event, snapshot) => {
    window.updateAtlasTreeOverlay?.(snapshot)
    return { success: true }
  })

  ipcMain.handle('atlas-tree-overlay:get-state', () => (
    window.getAtlasTreeOverlayState?.() || { open: false, opacity: 92, clickThrough: false, snapshot: null }
  ))

  ipcMain.handle('atlas-tree-overlay:set-opacity', (_event, opacity) => ({
    success: true,
    ...(window.setAtlasTreeOverlayOpacity?.(opacity) || {})
  }))

  ipcMain.handle('atlas-tree-overlay:set-click-through', (_event, enabled) => ({
    success: true,
    ...(window.setAtlasTreeOverlayClickThrough?.(Boolean(enabled)) || {})
  }))

  ipcMain.on('atlas-tree-overlay:move', (event, point = {}) => {
    const overlay = window.getAtlasTreeOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      if (atlasTreeOverlayDrag.begin(event.sender.id, point, overlay.getBounds())) {
        window.setAtlasTreeOverlayDragging?.(true)
      }
      return
    }
    if (point.phase === 'end') {
      if (atlasTreeOverlayDrag.end(event.sender.id)) {
        window.setAtlasTreeOverlayDragging?.(false)
      }
      return
    }
    if (point.phase !== 'move') return
    const requested = atlasTreeOverlayDrag.move(event.sender.id, point)
    if (requested) window.moveAtlasTreeOverlayTo?.(requested)
  })

  // 调试覆盖层控制
  const { createDebugWindow, closeDebugWindow, getDebugWindow } = window

  ipcMain.handle('open-debug-overlay', () => {
    createDebugWindow()
    return { success: true }
  })

  ipcMain.handle('close-debug-overlay', () => {
    closeDebugWindow()
    return { success: true }
  })

  ipcMain.handle('update-debug-overlay', (event, data) => {
    const debugWindow = getDebugWindow()
    if (debugWindow && !debugWindow.isDestroyed()) {
      const publish = () => {
        if (!debugWindow.isDestroyed()) debugWindow.webContents.send('update-debug-overlay', data)
      }
      if (debugWindow.webContents.isLoadingMainFrame()) debugWindow.webContents.once('did-finish-load', publish)
      else publish()
    }
    return { success: true }
  })
}

