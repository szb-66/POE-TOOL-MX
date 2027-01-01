import { ipcMain } from 'electron'
import { normalizeGameActivationErrorCode } from '../window/activation.js'
import {
  normalizeFaustusBatchPriceCheckRequest,
  normalizeFaustusBatchScanRequest,
  normalizeFaustusBatchStartRequest,
  normalizeFaustusDcRateRequest,
  normalizeFaustusStartRequest
} from '../faustus/schema.js'
import { captureHudRelativeRegion } from '../../../shared/poeHudGeometry.js'

const ok = data => ({ success: true, data })

function assertMainWindowSender(event, getMainWindow) {
  const mainWindow = getMainWindow?.()
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw Object.assign(new Error('浮士德操作只允许主窗口调用'), { code: 'INVALID_IPC_SENDER' })
  }
}

const invoke = (getMainWindow, handler) => async (event, ...args) => {
  try {
    assertMainWindowSender(event, getMainWindow)
    return ok(await handler(...args))
  } catch (error) {
    return { success: false, error: { code: error.code || 'FAUSTUS_ERROR', message: error.message || String(error) } }
  }
}

export function registerFaustusHandlers(manager, window, getMainWindow) {
  const recordFaustusUsage = () => {
    try { manager?.featureUsage?.record?.({ featureId: 'faustus_helper' }) } catch { /* ignore telemetry failure */ }
  }
  ipcMain.handle('faustus-status', invoke(getMainWindow, () => manager.getStatus()))
  ipcMain.handle('faustus-grid-pick', invoke(getMainWindow, async () => {
    const result = await window.pickScreenRegion({
      purpose: 'faustus-grid',
      title: '框选完整的 12×12 浮士德市集网格',
      hint: '贴近浮士德市集网格外边框，从左上角拖到右下角，包含全部 144 格，按 Esc 取消',
      grid: { columns: 12, rows: 12 },
      minimumSize: { width: 240, height: 240 },
      captureImage: false
    })
    if (result?.canceled) return result
    if (result?.success === false) {
      const code = normalizeGameActivationErrorCode(result.error?.code || result.code)
      throw Object.assign(new Error(result.error?.message || '框选失败'), code ? { code } : {})
    }
    const region = result.selectedRegion || result.region
    let relative = null
    try {
      const bounds = await manager?.resolveGameClientBounds?.()
      if (bounds?.clientRect) {
        const captured = captureHudRelativeRegion(region, bounds.clientRect, 'left')
        if (captured?.relative) relative = captured.relative
      }
    } catch {
      // 获取客户区失败时保留纯物理坐标
    }
    return {
      canceled: false,
      left: Number(region?.left), top: Number(region?.top), right: Number(region?.right), bottom: Number(region?.bottom),
      displayId: String(result.displayId || ''), scaleFactor: Number(result.scaleFactor),
      displayPhysicalBounds: result.displayPhysicalBounds || null, capturedAt: new Date().toISOString(),
      ...(relative ? { relative } : {})
    }
  }))
  ipcMain.handle('faustus-start', invoke(getMainWindow, async request => {
    const result = await manager.start(normalizeFaustusStartRequest(request))
    recordFaustusUsage()
    return result
  }))
  ipcMain.handle('faustus-stop', invoke(getMainWindow, reason => manager.stop(String(reason || 'user'))))
  ipcMain.handle('faustus-dc-rate', invoke(getMainWindow, async request => {
    const normalized = normalizeFaustusDcRateRequest(request)
    const result = await manager.fetchInternationalDcRate(normalized)
    if (normalized?.force === true) recordFaustusUsage()
    return result
  }))

  // 浮士德商人商店批量上架背包物品
  ipcMain.handle('faustus-batch-list-status', invoke(getMainWindow, () => manager.getBatchListingStatus()))
  ipcMain.handle('faustus-batch-list-scan', invoke(getMainWindow, async request => {
    const result = await manager.scanBackpackForListing(normalizeFaustusBatchScanRequest(request))
    recordFaustusUsage()
    return result
  }))
  ipcMain.handle('faustus-batch-list-stop-scan', invoke(getMainWindow, reason => manager.stopBatchListingScan(String(reason || 'user'))))
  ipcMain.handle('faustus-batch-list-price-check', invoke(getMainWindow, async request => (
    manager.priceCheckBatchItem(normalizeFaustusBatchPriceCheckRequest(request))
  )))
  ipcMain.handle('faustus-batch-list-start', invoke(getMainWindow, async request => {
    const result = await manager.startBatchListing(normalizeFaustusBatchStartRequest(request))
    recordFaustusUsage()
    return result
  }))
  ipcMain.handle('faustus-batch-list-stop', invoke(getMainWindow, reason => manager.stopBatchListing(String(reason || 'user'))))
}
