/**
 * Purpose: 魔物园自动取件 IPC 绑定层。
 */
import { ipcMain } from 'electron'

const ok = data => ({ success: true, data })
const invoke = handler => async (_event, ...args) => {
  try {
    return ok(await handler(...args))
  } catch (error) {
    return {
      success: false,
      error: {
        code: error.code || 'BESTIARY_ERROR',
        message: error.message || String(error),
        failureCode: error.failureCode || '',
        configurationIssueId: error.configurationIssueId || ''
      }
    }
  }
}

export function registerBestiaryHandlers(manager, overlay, { interfaceDetection, featureUsage = null } = {}) {
  ipcMain.handle('bestiary-runtime-update', invoke(async runtime => {
    const candidate = { ...manager.runtime, ...(runtime || {}) }
    if (!candidate.enabled) {
      manager.setRuntime(candidate)
      interfaceDetection?.unregisterConsumer('bestiary-withdraw')
      if (manager.getStatus().status === 'running') await manager.stop('disabled')
      overlay?.sync()
      return manager.getStatus()
    }
    const availability = manager.getConfigurationAvailability(candidate, { mode: 'drop-all' })
    if (!availability.ready) {
      throw Object.assign(new Error(availability.reason), {
        code: 'CONFIGURATION_REQUIRED',
        failureCode: availability.failureCode,
        configurationIssueId: availability.configurationIssueId
      })
    }
    await interfaceDetection?.registerConsumer('bestiary-withdraw', manager.buildDetectionConfig(candidate))
    manager.setRuntime(candidate)
    overlay?.sync()
    return manager.getStatus()
  }))

  ipcMain.handle('bestiary-start', invoke(async (options = {}) => {
    const mode = typeof options === 'string' ? options : options?.mode
    const result = await manager.start({ mode })
    try {
      featureUsage?.record?.({ featureId: mode === 'drop-all' ? 'bestiary_drop_all' : 'bestiary_withdraw' })
    } catch { /* ignore telemetry failure */ }
    return result
  }))

  ipcMain.handle('bestiary-stop', invoke(() => manager.stop('user')))
  ipcMain.handle('bestiary-status', invoke(() => manager.getStatus()))
  ipcMain.handle('bestiary-overlay-state', async () => overlay?.getState?.() || null)
  ipcMain.handle('bestiary-overlay-reset-position', invoke(() => overlay?.resetPosition?.() || { success: true }))

  ipcMain.on('bestiary-overlay-move', (event, message = {}) => {
    overlay?.handleMove?.(event.sender.id, message)
  })
  ipcMain.on('bestiary-overlay-resize', (event, size = {}) => {
    overlay?.handleResize?.(event.sender.id, size)
  })
  ipcMain.on('bestiary-overlay-interactive-rects', (event, rects = []) => {
    overlay?.handleInteractiveRects?.(event.sender.id, rects)
  })
}
