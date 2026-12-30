/**
 * Purpose: 浮士德批量改价游戏内悬浮按钮 IPC 绑定层（严格区分主窗口与悬浮窗 sender）。
 */
import { ipcMain } from 'electron'

const ok = data => ({ success: true, data })

function assertMainWindowSender(event, getMainWindow) {
  const mainWindow = getMainWindow?.()
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw Object.assign(new Error('该浮士德浮窗配置操作只允许主窗口调用'), { code: 'INVALID_IPC_SENDER' })
  }
}

function assertOverlayWindowSender(event, overlay) {
  const win = overlay?.window
  if (!win || win.isDestroyed() || event.sender !== win.webContents) {
    throw Object.assign(new Error('该操作只允许浮士德悬浮按钮窗口调用'), { code: 'INVALID_IPC_SENDER' })
  }
}

function assertMainOrOverlaySender(event, getMainWindow, overlay) {
  const mainWindow = getMainWindow?.()
  const overlayWindow = overlay?.window
  const isMain = Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents)
  const isOverlay = Boolean(overlayWindow && !overlayWindow.isDestroyed() && event.sender === overlayWindow.webContents)
  if (!isMain && !isOverlay) {
    throw Object.assign(new Error('浮士德浮窗状态仅允许主窗口或悬浮按钮窗口访问'), { code: 'INVALID_IPC_SENDER' })
  }
}

const invokeChecked = (checkSender, handler) => async (event, ...args) => {
  try {
    checkSender(event)
    return ok(await handler(...args))
  } catch (error) {
    return {
      success: false,
      error: {
        code: error.code || 'FAUSTUS_OVERLAY_ERROR',
        message: error.message || String(error),
        failureCode: error.failureCode || '',
        configurationIssueId: error.configurationIssueId || ''
      }
    }
  }
}

export function registerFaustusOverlayHandlers(manager, overlay, { getMainWindow, interfaceDetection, featureUsage = null } = {}) {
  const recordFaustusUsage = () => {
    try { (featureUsage || manager?.featureUsage)?.record?.({ featureId: 'faustus_helper' }) } catch { /* ignore telemetry failure */ }
  }

  ipcMain.handle('faustus-runtime-update', invokeChecked(
    event => assertMainWindowSender(event, getMainWindow),
    async runtime => {
      const candidate = {
        ...manager.overlayRuntime,
        ...(runtime && typeof runtime === 'object' ? runtime : {})
      }
      if (!candidate.enabled) {
        manager.setOverlayRuntime(candidate)
        interfaceDetection?.unregisterConsumer('faustus-overlay')
        overlay?.sync()
        return manager.getStatus()
      }
      const detectionAvailability = manager.getOverlayDetectionAvailability(candidate)
      if (!detectionAvailability.ready) {
        throw Object.assign(new Error(detectionAvailability.reason), {
          code: 'CONFIGURATION_REQUIRED',
          failureCode: detectionAvailability.failureCode,
          configurationIssueId: detectionAvailability.configurationIssueId
        })
      }
      await interfaceDetection?.registerConsumer('faustus-overlay', manager.buildDetectionConfig(candidate))
      manager.setOverlayRuntime(candidate)
      overlay?.sync()
      return manager.getStatus()
    }
  ))

  ipcMain.handle('faustus-overlay-reset-position', invokeChecked(
    event => assertMainWindowSender(event, getMainWindow),
    () => overlay?.resetPosition?.() || { success: true }
  ))

  ipcMain.handle('faustus-overlay-state', async (event) => {
    try {
      assertMainOrOverlaySender(event, getMainWindow, overlay)
      return overlay?.getState?.() || null
    } catch {
      return null
    }
  })

  ipcMain.handle('faustus-overlay-start', invokeChecked(
    event => assertOverlayWindowSender(event, overlay),
    async () => {
      const result = await manager.startFromOverlay()
      recordFaustusUsage()
      return result
    }
  ))

  ipcMain.handle('faustus-overlay-stop', invokeChecked(
    event => assertOverlayWindowSender(event, overlay),
    () => manager.stop('user')
  ))

  ipcMain.handle('faustus-overlay-batch-list-scan', invokeChecked(
    event => assertOverlayWindowSender(event, overlay),
    async () => {
      const result = await manager.startBatchListingScanFromOverlay()
      recordFaustusUsage()
      return result
    }
  ))

  ipcMain.on('faustus-overlay-move', (event, message = {}) => {
    overlay?.handleMove?.(event.sender.id, message)
  })
  ipcMain.on('faustus-overlay-resize', (event, size = {}) => {
    overlay?.handleResize?.(event.sender.id, size)
  })
  ipcMain.on('faustus-overlay-interactive-rects', (event, rects = []) => {
    overlay?.handleInteractiveRects?.(event.sender.id, rects)
  })
}
