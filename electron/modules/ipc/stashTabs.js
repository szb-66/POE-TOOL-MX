import { ipcMain } from 'electron'
import { shouldRecordStashTabOcrFailure } from '../onboardingTelemetry/ocrFailure.js'
import { runStashTabSelector } from '../stashTabs/service.js'
import { normalizeGameActivationErrorCode } from '../window/activation.js'

export function registerStashTabHandlers(python, window, fileWatcher, { onboardingTelemetry = null } = {}) {
  ipcMain.handle('stash-tabs-pick-root-region', async () => {
    try {
      const picked = await window.pickScreenRegion({
        purpose: 'stash-tabs-list',
        title: '框选仓库页列表区域',
        hint: '拖动框选展开后的仓库页列表完整范围，按 Esc 取消',
        minimumSize: { width: 60, height: 60 },
        captureImage: false
      })
      if (picked?.canceled) return { success: true, canceled: true }
      if (picked?.success === false) {
        const code = normalizeGameActivationErrorCode(picked.error?.code || picked.code)
        return {
          success: false,
          ...(code ? { code } : {}),
          error: picked.error?.message || (typeof picked.error === 'string' ? picked.error : '') || '框选仓库列表失败'
        }
      }
      return {
        success: true,
        canceled: false,
        rootRegion: {
          ...picked.selectedRegion,
          displayId: picked.displayId,
          scaleFactor: picked.scaleFactor,
          displayPhysicalBounds: picked.displayPhysicalBounds,
          capturedAt: new Date().toISOString()
        }
      }
    } catch (error) {
      const code = normalizeGameActivationErrorCode(error?.code || error?.errorCode)
      return { success: false, ...(code ? { code } : {}), error: error.message || String(error) }
    }
  })

  ipcMain.handle('stash-tabs-preview', async (_event, config = {}) => {
    try {
      if (!config.rootRegion) return { success: false, code: 'CONFIGURATION_REQUIRED', error: '请先框选根目录仓库列表区域' }
      const result = await runStashTabSelector({ python, fileWatcher, mode: 'preview', config })
      if (result?.success === false && shouldRecordStashTabOcrFailure(result)) {
        try {
          if (typeof onboardingTelemetry?.recordOcrFailure === 'function') {
            onboardingTelemetry.recordOcrFailure('stashTabs', result?.code || 'ocr_failed')
          } else {
            onboardingTelemetry?.recordError?.('OCR_FAILED')
          }
        } catch { /* ignore telemetry failure */ }
      }
      return result
    } catch (error) {
      if (shouldRecordStashTabOcrFailure(error)) {
        try {
          if (typeof onboardingTelemetry?.recordOcrFailure === 'function') {
            onboardingTelemetry.recordOcrFailure('stashTabs', error?.code || 'ocr_failed')
          } else {
            onboardingTelemetry?.recordError?.('OCR_FAILED')
          }
        } catch { /* ignore telemetry failure */ }
      }
      return { success: false, error: error.message || String(error) }
    }
  })
}
