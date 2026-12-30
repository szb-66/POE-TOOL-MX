import { BrowserWindow, dialog, ipcMain, screen } from 'electron'
import { getFixedOverlayDragBounds } from '../window/overlayDrag.js'
import { MAP_TRACKER_OVERLAY_SIZE } from '../mapTracker/overlay.js'
import {
  mapTrackerIpcObject as object,
  mapTrackerIpcText as text,
  sanitizeMapTrackerManualLoot,
  sanitizeMapTrackerPatch,
  sanitizeMapTrackerQuery,
  sanitizeMapTrackerRunPatch
} from './mapTrackerValidation.js'

const invoke = (handler) => async (_event, ...args) => {
  try {
    return { success: true, data: await handler(...args) }
  } catch (error) {
    return {
      success: false,
      error: {
        ...(error?.code ? { code: String(error.code) } : {}),
        message: String(error?.message || '地图跟踪操作失败').slice(0, 240)
      }
    }
  }
}

export function registerMapTrackerHandlers(service, { getMainWindow = () => null, overlay = null } = {}) {
  const ready = (handler) => invoke(async (...args) => {
    await service.whenReady()
    return handler(...args)
  })
  service.onSnapshot((snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('map-tracker:snapshot', snapshot)
    }
  })

  ipcMain.handle('map-tracker:status', invoke(async (options) => {
    if (options?.waitForReady === true) await service.whenReady()
    return service.snapshot()
  }))
  ipcMain.handle('map-tracker:settings', invoke((patch) => service.updateSettings(sanitizeMapTrackerPatch(patch))))
  ipcMain.handle('map-tracker:query', ready((filters) => service.query(sanitizeMapTrackerQuery(filters))))
  ipcMain.handle('map-tracker:edit', ready((id, patch) => service.editRun(text(id, 80), sanitizeMapTrackerRunPatch(patch))))
  ipcMain.handle('map-tracker:delete', ready((id, confirmed) => {
    if (confirmed !== true) throw new Error('删除操作需要确认')
    return service.deleteRun(text(id, 80))
  }))
  ipcMain.handle('map-tracker:export', ready(async (filters) => {
    const result = await dialog.showSaveDialog(getMainWindow(), {
      title: '导出地图记录',
      defaultPath: 'map-tracker.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true, count: 0 }
    return { canceled: false, ...await service.exportCsv(sanitizeMapTrackerQuery(filters), result.filePath) }
  }))
  ipcMain.handle('map-tracker:start-session', ready(() => service.startNewSession()))
  ipcMain.handle('map-tracker:refresh-prices', ready((payload) => {
    const input = object(payload)
    return service.refreshPrices({ league: text(input.league, 80), force: input.force === true })
  }))
  ipcMain.handle('map-tracker:list-leagues', invoke(() => service.listLeagues()))
  ipcMain.handle('map-tracker:set-override', ready((payload) => {
    const input = object(payload)
    return service.setValuationOverride(text(input.valuationKey, 180), Number(input.chaosValue))
  }))
  ipcMain.handle('map-tracker:set-excluded', ready((payload) => {
    const input = object(payload)
    return service.setExcludedItem(text(input.valuationKey, 180), input.excluded === true)
  }))
  ipcMain.handle('map-tracker:manual-loot-add', ready((runId, entry) =>
    service.addManualLoot(text(runId, 80), sanitizeMapTrackerManualLoot(entry))
  ))
  ipcMain.handle('map-tracker:manual-loot-remove', ready((runId, entryId) =>
    service.removeManualLoot(text(runId, 80), text(entryId, 80))
  ))
  ipcMain.handle('map-tracker:overlay', invoke(async (action) => {
    if (!['show', 'hide', 'reset'].includes(action)) throw new Error('浮窗动作无效')
    if (action !== 'hide') await service.whenReady()
    return overlay?.control(action) || { available: false }
  }))
  ipcMain.on('map-tracker:overlay-move', (event, point = {}) => {
    const win = overlay?.getWindow?.()
    if (!win || win.webContents !== event.sender) return
    const session = overlay.dragSession
    if (point.phase === 'start') {
      if (session.begin(event.sender.id, point, win.getBounds())) overlay.setDragging(true)
      return
    }
    if (point.phase === 'end') {
      if (!session.end(event.sender.id)) return
      overlay.setDragging(false)
      const bounds = win.getBounds()
      service.updateSettings({ overlay: { ...service.snapshot().settings.overlay, x: bounds.x, y: bounds.y } }).catch(() => {})
      return
    }
    if (point.phase !== 'move') return
    const requested = session.move(event.sender.id, point)
    if (!requested) return
    const workArea = screen.getDisplayNearestPoint(requested).workArea
    const overlaySize = overlay.getOverlaySize?.() || MAP_TRACKER_OVERLAY_SIZE
    win.setBounds(getFixedOverlayDragBounds(requested, workArea, overlaySize), false)
  })
}
