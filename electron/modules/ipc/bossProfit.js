import { ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, serializeChaosError } from '../chaosRecipe/errors.js'

const ok = (data = {}) => ({ success: true, data })

export function registerBossProfitHandlers(service, { getMainWindow = null, onboardingTelemetry = null } = {}) {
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

  if (typeof service?.onPricesUpdated === 'function' && typeof getMainWindow === 'function') {
    service.onPricesUpdated((payload) => {
      const win = getMainWindow()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('boss-profit:prices-updated', payload)
      }
    })
  }

  if (typeof service?.onCheckProgress === 'function' && typeof getMainWindow === 'function') {
    service.onCheckProgress((payload) => {
      const win = getMainWindow()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('boss-profit:check-progress', payload)
      }
    })
  }

  ipcMain.handle('boss-profit:get-snapshot', invoke((payload) => service.getSnapshot(payload)))
  ipcMain.handle('boss-profit:check-market-prices', invoke((payload) => service.checkMarketPrices(payload)))
  ipcMain.handle('boss-profit:cancel-market-check', invoke(() => ({ cancelled: Boolean(service.cancelMarketPriceCheck?.()) })))
}
