import { ipcMain } from 'electron'

export function registerPuzzleHandlers(service, { featureUsage = null, onboardingTelemetry = null } = {}) {
  const recordLegacyLeagueUsage = (result) => {
    if (result?.success === false) {
      const code = String(result?.error?.code || '')
      if (code === 'BORDER_PROBE_FAILED' || /OCR/i.test(code)) {
        try {
          if (typeof onboardingTelemetry?.recordOcrFailure === 'function') {
            onboardingTelemetry.recordOcrFailure('puzzle', code || 'ocr_failed')
          } else {
            onboardingTelemetry?.recordError?.('OCR_FAILED')
          }
        } catch { /* ignore telemetry failure */ }
      }
      return result
    }
    try { featureUsage?.record?.({ featureId: 'legacy_league' }) } catch { /* ignore telemetry failure */ }
    return result
  }
  ipcMain.handle('puzzle-pick-inventory-region', () => service.pickInventoryRegion())
  ipcMain.handle('puzzle-pick-atlas-region', () => service.pickAtlasRegion())
  ipcMain.handle('puzzle-pick-inventory-tab-point', (_event, page) => service.pickInventoryTabPoint(page))
  ipcMain.handle('puzzle-clear-region', (_event, type) => service.clearRegion(type))
  ipcMain.handle('puzzle-configuration', (_event, payload) => service.getConfiguration(payload || {}))
  ipcMain.handle('puzzle-calibration-list', () => service.listCalibration())
  ipcMain.handle('puzzle-calibration-save', (_event, payload) => service.saveCalibration(payload || []))
  ipcMain.handle('puzzle-calibration-remove', (_event, id) => service.removeCalibration(id))
  ipcMain.handle('puzzle-calibration-reset', () => service.resetCalibration())
  ipcMain.handle('puzzle-analyze', async (_event, payload) => recordLegacyLeagueUsage(await service.analyze(payload || {})))
  ipcMain.handle('puzzle-probe-border-mods', async (_event, payload) => recordLegacyLeagueUsage(await service.probeBorderMods(payload || {})))
  ipcMain.handle('puzzle-auto-placement-start', async (_event, payload) => recordLegacyLeagueUsage(await service.startAutoPlacement(payload || {})))
  ipcMain.handle('puzzle-auto-placement-stop', (_event, reason) => service.stopAutoPlacement(reason))
  ipcMain.handle('puzzle-stop-all', (_event, reason) => service.emergencyStop(reason || 'module-disabled'))
  ipcMain.handle('puzzle-auto-placement-status', () => service.getAutoPlacementStatus())
  ipcMain.handle('puzzle-complete-chart', () => service.resetExecution())
}
