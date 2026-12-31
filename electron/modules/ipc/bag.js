/** 背包模块薄 IPC 绑定层：将全部状态与流程编排委派给 BagRuntimeController。 */

import { app, ipcMain, nativeImage, screen } from 'electron'
import { bagClick } from '../telemetry/stallMonitor.js'
import { BagRuntimeController } from '../bag/sessionController.js'

const controller = new BagRuntimeController({ app, nativeImage, screen })

export function stopBagStashAutomation(reason = 'user') {
  return controller.stopBagStashAutomation(reason)
}

export function updateBagAutomationTiming(value = {}) {
  return controller.updateBagAutomationTiming(value)
}

export function stopBatchInventoryScan(reason = 'user') {
  return controller.stopBatchInventoryScan(reason)
}

export function registerBagHandlers(python, window, fileWatcher, shared = {}) {
  controller.bindDependencies({ window, shared })

  ipcMain.handle('start-bag-detection', async (_event, config) => controller.startDetection(python, config))
  ipcMain.handle('stop-bag-detection', async () => controller.stopDetection())
  ipcMain.handle('start-bag-stash', async (event, timing) => {
    const mark = bagClick(event.sender, timing)
    let result
    try {
      result = await controller.startStashProcess(python, fileWatcher, mark)
      return result
    } finally {
      if (!result?.success) mark?.('cancel')
    }
  })

  ipcMain.handle('batch-crafting-scan-inventory', async (event, config = {}) => {
    if (!controller.isMainWindowSender(event)) return { success: false, error: '仅主窗口可启动背包扫描' }
    return controller.startBatchInventoryScan(python, fileWatcher, config)
  })
  ipcMain.handle('batch-crafting-stop-scan', async (event) => {
    if (!controller.isMainWindowSender(event)) return { success: false, error: '仅主窗口可停止背包扫描' }
    return controller.stopBatchInventoryScan()
  })

  ipcMain.handle('update-bag-operation-delay', async (_event, value) => controller.updateOperationDelay(value))
  ipcMain.handle('update-bag-empty-slot-threshold', async (_event, value) => controller.updateEmptySlotThreshold(value))
  ipcMain.handle('update-bag-runtime-config', async (_event, config = {}) => controller.updateRuntimeConfig(config))
  ipcMain.handle('update-bag-interface-config', async (_event, config = {}) => controller.updateInterfaceConfig(config))

  ipcMain.handle('get-bag-stash-overlay-state', async () => controller.currentOverlaySnapshot())
  ipcMain.on('bag-stash-overlay-move', (event, point = {}) => controller.handleOverlayMove(event, point))
  ipcMain.on('bag-stash-overlay-resize', (event, size = {}) => controller.handleOverlayResize(event, size))
  ipcMain.on('bag-stash-overlay-interactive-rects', (event, rects = []) => controller.handleOverlayInteractiveRects(event, rects))

  ipcMain.handle('stop-bag-stash', async () => controller.stopBagStashAutomation())
  ipcMain.handle('bag-speed-profile-get', async () => controller.getSpeedProfile())
  ipcMain.handle('bag-speed-profile-reset', async () => controller.resetSpeedProfile())
  ipcMain.handle('capture-bag-template', async (_event, type) => {
    const result = await controller.captureBagTemplate(window, shared, type, python)
    if (result?.success) {
      try { shared?.onboardingTelemetry?.recordMilestone?.('onboarding_completed') } catch { /* ignore telemetry failure */ }
    }
    return result
  })
  ipcMain.handle('capture-bag-templates-auto', async (_event, request) => {
    const result = await controller.handleTitleCapture(window, shared, python, request)
    if (result?.success && request?.action === 'confirm') {
      try { shared?.onboardingTelemetry?.recordMilestone?.('onboarding_completed') } catch { /* ignore telemetry failure */ }
    }
    return result
  })
}

export async function cleanupBagProcesses() {
  return controller.cleanupBagProcesses()
}
