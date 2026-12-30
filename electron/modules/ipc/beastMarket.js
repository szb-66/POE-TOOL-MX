import { ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, serializeChaosError } from '../chaosRecipe/errors.js'

const ok = (data = {}) => ({ success: true, data })

export function registerBeastMarketHandlers(service, { getMainWindow, onboardingTelemetry = null } = {}) {
  const invoke = (handler) => async (_event, ...args) => {
    try {
      return ok(await handler(...args))
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { success: false, error: { code: 'CANCELLED', message: error.message || '已取消操作', details: {} } }
      }
      if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
        try { onboardingTelemetry?.recordError?.('RATE_LIMITED') } catch { /* ignore telemetry failure */ }
      }
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
        await service.auth?.expire?.().catch(() => {})
      }
      return { success: false, error: serializeChaosError(error) }
    }
  }

  ipcMain.handle('beast-market:get-snapshot', invoke((payload) => service.getSnapshot(payload)))
  ipcMain.handle('beast-market:check-price', invoke((payload) => service.checkBeastPrice(payload)))
  ipcMain.handle('beast-market:batch-check', invoke((payload) => service.batchCheckBeasts(payload)))
  ipcMain.handle('beast-market:cancel-batch-check', invoke(() => service.cancelBatchCheck()))
  ipcMain.handle('beast-market:open-trade', invoke((payload) => service.openBeastTrade(payload)))

  service.onProgress?.((progress) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('beast-market:batch-progress', progress)
    }
  })
}
