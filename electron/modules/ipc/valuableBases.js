import { ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, serializeChaosError } from '../chaosRecipe/errors.js'

const ok = (data = {}) => ({ success: true, data })

export function registerValuableBasesHandlers(service, { getMainWindow, onboardingTelemetry = null } = {}) {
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

  ipcMain.handle('valuable-bases:get-state', invoke(() => service.getState()))
  ipcMain.handle('valuable-bases:fetch-market', invoke((payload) => service.fetchBaseMarket(payload)))
  ipcMain.handle('valuable-bases:list-alt-combos', invoke((payload) => service.listAltCombos(payload)))
  ipcMain.handle('valuable-bases:save-custom-alt-combo', invoke((payload) => service.saveCustomAltCombo(payload)))
  ipcMain.handle('valuable-bases:delete-custom-alt-combo', invoke((id) => service.deleteCustomAltCombo(id)))
  ipcMain.handle('valuable-bases:search-craftable-bases', invoke((payload) => service.searchCraftableBasesAsync(payload)))
  ipcMain.handle('valuable-bases:list-base-alt-modifiers', invoke((payload) => service.listBaseAltModifiersAsync(payload)))
  ipcMain.handle('valuable-bases:preview-alt-estimate', invoke((payload) => service.previewAltEstimate(payload)))
  ipcMain.handle('valuable-bases:check-base-price', invoke((payload) => service.checkBaseMarketPrice(payload)))
  ipcMain.handle('valuable-bases:check-alt-combo-price', invoke((payload) => service.checkAltComboMarketPrice(payload)))
  ipcMain.handle('valuable-bases:batch-check-alt-combos', invoke((payload) => service.batchCheckAltCombos(payload)))
  ipcMain.handle('valuable-bases:cancel-batch-check', invoke(() => service.cancelBatchCheck()))
  ipcMain.handle('valuable-bases:open-trade-url', invoke((url) => service.openTradeUrl(url)))
  ipcMain.handle('valuable-bases:open-base-trade', invoke((payload) => service.openBaseTrade(payload)))
  ipcMain.handle('valuable-bases:open-alt-combo-trade', invoke((payload) => service.openAltComboTrade(payload)))

  service.onProgress((progress) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('valuable-bases:batch-progress', progress)
    }
  })
}
