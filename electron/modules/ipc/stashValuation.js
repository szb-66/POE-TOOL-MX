import { ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, serializeChaosError } from '../chaosRecipe/errors.js'

const ok = (data = {}) => ({ success: true, data })

export function registerStashValuationHandlers(service, { getMainWindow, featureUsage = null, onboardingTelemetry = null } = {}) {
  const invoke = (handler) => async (_event, ...args) => {
    try {
      return ok(await handler(...args))
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { success: false, error: { code: 'SCAN_CANCELLED', message: error.message || '已取消扫描', details: {} } }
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

  ipcMain.handle('stash-valuation:get-state', invoke((payload) => service.getState(payload)))
  ipcMain.handle('stash-valuation:list-tabs', invoke((payload) => service.listTabs(payload)))
  ipcMain.handle('stash-valuation:refresh-prices', invoke((payload) => service.refreshPrices(payload)))
  ipcMain.handle('stash-valuation:scan', invoke(async (payload) => {
    const result = await service.scan(payload)
    try { featureUsage?.record?.({ featureId: 'stash_valuation' }) } catch { /* ignore telemetry failure */ }
    return result
  }))
  ipcMain.handle('stash-valuation:cancel-scan', invoke(() => service.cancelScan()))
  ipcMain.handle('stash-valuation:save-preferences', invoke((payload) => service.savePreferences(payload)))
  ipcMain.handle('stash-valuation:set-override', invoke((payload) => service.setOverride(payload)))
  ipcMain.handle('stash-valuation:remove-override', invoke((payload) => service.removeOverride(payload)))
  ipcMain.handle('stash-valuation:set-excluded', invoke((payload) => service.setExcluded(payload)))
  ipcMain.handle('stash-valuation:list-snapshots', invoke((payload) => service.listSnapshots(payload)))
  ipcMain.handle('stash-valuation:get-snapshot', invoke((payload) => service.getSnapshot(payload)))
  ipcMain.handle('stash-valuation:delete-snapshot', invoke((payload) => service.deleteSnapshot(payload)))
  ipcMain.handle('stash-valuation:rename-snapshot', invoke((payload) => service.renameSnapshot(payload)))
  ipcMain.handle('stash-valuation:fetch-sell-comparison', invoke((payload) => service.fetchSellComparison(payload)))
  ipcMain.handle('stash-valuation:cancel-sell-comparison', invoke(() => service.cancelSellComparison()))
  ipcMain.handle('stash-valuation:query-item-market-price', invoke((payload) => service.queryItemMarketPrice(payload)))

  service.onProgress((progress) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('stash-valuation:progress', progress)
    }
  })
}
