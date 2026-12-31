import { BrowserWindow, ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, isExpectedHideoutTravelError, serializeChaosError } from '../chaosRecipe/errors.js'
import { PRICE_CHECK_OVERLAY_CLOSE_REASONS } from '../priceCheck/overlayFocus.js'
import { reportPriceCheckError } from '../priceCheck/errorReport.js'

const ok = (data = {}) => ({ success: true, data })

export function registerPriceCheckHandlers(
  service,
  { feedback = null, buildDiagnostics = null, featureUsage = null, windowActivation = null, getMainWindow = null } = {}
) {
  const broadcastCatalog = (snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('price-check-catalog-updated', snapshot)
    }
    return snapshot
  }
  const broadcastSettings = (snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('price-check-settings-changed', snapshot)
    }
    return snapshot
  }
  const broadcastHabits = (snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('price-check-habits-changed', snapshot)
    }
    return snapshot
  }
  const broadcastHotkeyResult = (payload) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('price-check-hotkey-result', payload)
    }
    return payload
  }
  service.onHabitsChanged?.((snapshot) => broadcastHabits(snapshot))
  service.onHotkeyResult?.((payload) => broadcastHotkeyResult(payload))
  service.onDcRateChanged?.((dcRate) => {
    const status = service.getStatus()
    broadcastSettings({
      options: status.options,
      settingsRevision: status.settingsRevision,
      dcRate: dcRate || status.dcRate
    })
  })
  const invoke = (handler) => async (_event, ...args) => {
    try {
      return ok(await handler(...args))
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { success: false, error: { code: 'CANCELED', message: '查价已取消', details: {} } }
      }
      if (!error?.priceCheckErrorLogged && !isExpectedHideoutTravelError(error)) {
        service.recordFailure?.('ipc', error, {
          league: args[0]?.league,
          options: args[0]?.options,
          source: 'rerun'
        })
      }
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
        await service.auth.expire?.().catch(() => service.clear())
      }
      return {
        success: false,
        error: serializeChaosError(error),
        ...(error?.telemetryReported === true ? { telemetryReported: true } : {})
      }
    }
  }

  ipcMain.on('price-check-overlay-rendered', (event, generation) => {
    service.markOverlayRendered(event.sender, generation)
  })
  ipcMain.on('price-check-overlay-loading-ready', event => {
    service.markOverlayLoadingReady(event.sender)
  })
  ipcMain.on('price-check-side-wing-metrics', (event, payload) => {
    service.reportOverlaySideWingMetrics?.(event.sender, payload || {})
  })

  ipcMain.handle('price-check-status', invoke(() => service.getStatus()))
  ipcMain.handle('price-check-runtime-update', invoke((runtime) => {
    const status = service.updateRuntime(runtime || {})
    broadcastSettings({
      options: status.options,
      settingsRevision: status.settingsRevision,
      dcRate: status.dcRate
    })
    return status
  }))
  ipcMain.handle('price-check-settings-update', invoke((patch) => broadcastSettings(service.updateSettings(patch || {}))))
  ipcMain.handle('price-check-sample-dc-rate', invoke(async (request) => {
    const targetLeague = String(request?.league || '').trim()
    const dcRate = await service.refreshDcRate(targetLeague, { force: true })
    const status = service.getStatus()
    const payload = {
      options: status.options,
      settingsRevision: status.settingsRevision,
      dcRate: dcRate || status.dcRate
    }
    broadcastSettings(payload)
    return payload
  }))
  ipcMain.handle('price-check-catalog-retry', invoke(async () => broadcastCatalog(await service.refreshCatalog())))
  ipcMain.handle('price-check-error-log', invoke(() => service.getErrorLog()))
  ipcMain.handle('price-check-error-log-delete', invoke((id) => service.deleteErrorLogEntry(String(id || ''))))
  ipcMain.handle('price-check-report-error', async (_event, entryId) => {
    try {
      return await reportPriceCheckError(service, feedback, entryId, { buildDiagnostics })
    } catch (error) {
      return {
        success: false,
        error: {
          code: error?.code || 'FEEDBACK_SUBMIT_FAILED',
          message: error?.message || '错误上报失败，请稍后重试',
          details: {}
        }
      }
    }
  })
  ipcMain.handle('price-check-habits-get', invoke(() => service.getSelectionHabits()))
  ipcMain.handle('price-check-habits-set-enabled', invoke((enabled) => service.setSelectionHabitLearningEnabled(Boolean(enabled))))
  ipcMain.handle('price-check-habits-set-pin', invoke((payload) => service.setSelectionHabitPin(payload || {})))
  ipcMain.handle('price-check-habits-remove', invoke((payload) => service.removeSelectionHabit(payload || {})))
  ipcMain.handle('price-check-habits-reset', invoke((payload) => service.resetSelectionHabits(payload || {})))
  ipcMain.handle('price-check-capture', invoke(async (request) => {
    const result = await service.captureFromHotkey({
      league: String(request?.league || ''),
      queryImmediately: request?.queryImmediately === true,
      options: request?.options || {}
    })
    try { featureUsage?.record?.({ featureId: 'price_check' }) } catch { /* ignore telemetry failure */ }
    return result
  }))
  ipcMain.handle('price-check-rerun', invoke((request) => service.rerun(request || {})))
  ipcMain.handle('price-check-load-more', invoke(() => service.loadMore()))
  ipcMain.handle('price-check-load-distribution', invoke(() => service.loadDistribution()))
  ipcMain.handle('price-check-resolve-identity', invoke((candidateKey) => service.resolveIdentity(candidateKey)))
  ipcMain.handle('price-check-resolve-stat-candidate', invoke((unknownKey, candidateId) => service.resolveStatCandidate(unknownKey, candidateId)))
  const getOverlayState = invoke(() => service.getOverlayState())
  ipcMain.handle('price-check-overlay-state', async (event) => {
    const response = await getOverlayState(event)
    return response.success
      ? { ...response, presentation: service.getOverlayPresentation() }
      : response
  })
  ipcMain.handle('price-check-overlay-close', invoke(() => service.closeOverlay(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)))
  ipcMain.handle('price-check-overlay-side-wing', invoke((payload) => service.setOverlaySideWing(payload || {})))
  ipcMain.handle('price-check-side-wing-state', invoke(() => service.getOverlaySideWingState()))
  ipcMain.handle('price-check-side-wing-auto-expand', invoke((enabled) => service.setOverlaySideWingAutoExpand(Boolean(enabled))))
  ipcMain.handle('price-check-open-official', invoke(() => service.openOfficial()))
  ipcMain.handle('price-check-travel-to-hideout', invoke((payload) => service.travelToHideout(payload || {})))
  ipcMain.handle('price-check-retry-capture', invoke(async () => {
    const request = {
      league: service.runtime?.league || '',
      queryImmediately: service.runtime?.queryImmediately === true,
      options: service.runtime?.options || {}
    }
    const result = typeof service.retryLastCapture === 'function'
      ? await service.retryLastCapture(request)
      : await service.captureAndCheck(request)
    if (!result?.closed) {
      try { featureUsage?.record?.({ featureId: 'price_check' }) } catch { /* ignore telemetry failure */ }
    }
    return result
  }))
  let bossProfitFocusSeq = 0
  ipcMain.handle('price-check-open-main-route', async (_event, payload) => {
    const rawTarget = typeof payload === 'string'
      ? payload.trim()
      : String(payload?.target || '').trim()
    const rawBossId = payload && typeof payload === 'object' ? String(payload.bossId || '').trim() : ''
    const safeBossId = /^[a-z0-9:-]{1,64}$/i.test(rawBossId) ? rawBossId : ''
    const ROUTE_MAP = {
      account: { path: '/settings', query: { tab: 'general', section: 'account' } },
      league: { path: '/price-check' },
      localization: { path: '/localization' },
      bossProfit: {
        path: '/valuable-bases',
        query: {
          tab: 'boss-profit',
          ...(safeBossId ? { bossId: safeBossId, focusSeq: String(++bossProfitFocusSeq) } : {})
        }
      }
    }
    const route = ROUTE_MAP[rawTarget]
    if (!route) return { success: false, error: { code: 'INVALID_ROUTE', message: '目标页面无效' } }
    if (rawTarget === 'localization' && typeof service?.serverMode === 'function' && service.serverMode() !== 'international') {
      return { success: false, error: { code: 'SERVER_FEATURE_UNAVAILABLE', message: '游戏汉化仅适用于国际服客户端' } }
    }
    try { service.closeOverlay(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS) } catch { /* ignore */ }
    const mainWindow = getMainWindow?.()
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: { code: 'MAIN_UNAVAILABLE', message: '主窗口不可用' } }
    }
    const activationSource = rawTarget === 'bossProfit'
      ? 'price-check-boss-profit-link'
      : (rawTarget === 'localization' ? 'price-check-localization-link' : 'price-check-error-action')
    await windowActivation?.activateMain?.({ source: activationSource })
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('price-check:navigate-main', route)
    }
    return { success: true }
  })
}
