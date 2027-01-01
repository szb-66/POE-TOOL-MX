import { dialog, ipcMain, screen } from 'electron'
import { withStallMonitorPaused } from '../telemetry/stallMonitor.js'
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

const invokeWithEvent = (handler) => async (event, ...args) => {
  try {
    return { success: true, data: await handler(event, ...args) }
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

  let routeSummaryVisible = true
  let observedMainWindow = null
  let lastSentSummaryVersion = -1
  let lastSentWebContentsId = -1
  const resetSummaryDelivery = () => {
    lastSentSummaryVersion = -1
    lastSentWebContentsId = -1
  }
  const isMainWindowVisible = (win) => Boolean(
    win && !win.isDestroyed() && (typeof win.isVisible !== 'function' || win.isVisible()) && (typeof win.isMinimized !== 'function' || !win.isMinimized())
  )
  const ensureObservedMainWindow = (win) => {
    if (!win || win.isDestroyed() || win === observedMainWindow) return
    observedMainWindow = win
    resetSummaryDelivery()
    const onVisibilityChange = () => syncSummaryVisibility()
    for (const eventName of ['show', 'restore', 'hide', 'minimize']) {
      win.on?.(eventName, onVisibilityChange)
    }
    win.webContents?.on?.('did-start-navigation', (details) => {
      if (details?.isMainFrame && !details?.isSameDocument) resetSummaryDelivery()
    })
    win.webContents?.on?.('did-finish-load', () => {
      resetSummaryDelivery()
    })
    win.once?.('closed', () => {
      if (observedMainWindow === win) observedMainWindow = null
      resetSummaryDelivery()
      service.setSummaryVisible?.(false)
    })
  }
  const syncSummaryVisibility = () => {
    const win = getMainWindow?.()
    ensureObservedMainWindow(win)
    const visible = Boolean(routeSummaryVisible && (!win || isMainWindowVisible(win)))
    service.setSummaryVisible?.(visible)
  }

  service.onSnapshot((snapshot) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      ensureObservedMainWindow(mainWindow)
      const contents = mainWindow.webContents
      const contentsId = contents?.id ?? 0
      const summaryVersion = Number(snapshot?.summary?.summaryVersion) || 0
      const loadingMainFrame = typeof contents?.isLoadingMainFrame === 'function'
        ? Boolean(contents.isLoadingMainFrame())
        : false
      if (
        !loadingMainFrame
        && summaryVersion > 0
        && lastSentSummaryVersion === summaryVersion
        && lastSentWebContentsId === contentsId
        && snapshot?.summary?.windows
      ) {
        const { windows: _omitWindows, ...lightSummary } = snapshot.summary
        contents.send('map-tracker:snapshot', {
          ...snapshot,
          summary: {
            ...lightSummary,
            windowsUnchanged: true
          }
        })
        return
      }
      if (!loadingMainFrame && summaryVersion > 0 && snapshot?.summary?.windows) {
        lastSentSummaryVersion = summaryVersion
        lastSentWebContentsId = contentsId
      }
      contents.send('map-tracker:snapshot', snapshot)
    }
  })

  ipcMain.on('map-tracker:summary-visible', (event, visible) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) return
    routeSummaryVisible = visible === true
    syncSummaryVisibility()
  })

  ipcMain.handle('map-tracker:status', invokeWithEvent(async (event, options) => {
    const mainWindow = getMainWindow?.()
    const fromMainWindow = Boolean(
      mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents
    )
    if (fromMainWindow) {
      syncSummaryVisibility()
    }
    if (options?.waitForReady === true) await service.whenReady()
    // 浮窗或非主窗口仅读取 activeRun/基础状态，不触发重型 summary 重算也不误清 summaryDirty；
    // 主窗口投递游标 lastSentSummaryVersion 仅由实际发往主窗口的 service.onSnapshot 维护。
    return service.snapshot({ allowStaleSummary: !fromMainWindow })
  }))
  ipcMain.handle('map-tracker:settings', invoke((patch) => service.updateSettings(sanitizeMapTrackerPatch(patch))))
  ipcMain.handle('map-tracker:query', ready((filters) => service.query(sanitizeMapTrackerQuery(filters))))
  ipcMain.handle('map-tracker:edit', ready((id, patch) => service.editRun(text(id, 80), sanitizeMapTrackerRunPatch(patch))))
  ipcMain.handle('map-tracker:delete', ready((id, confirmed) => {
    if (confirmed !== true) throw new Error('删除操作需要确认')
    return service.deleteRun(text(id, 80))
  }))
  ipcMain.handle('map-tracker:export', ready(async (filters) => {
    const result = await withStallMonitorPaused('native-dialog', () => dialog.showSaveDialog(getMainWindow(), {
      title: '导出地图记录',
      defaultPath: 'map-tracker.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    }))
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
      const currentOverlay = service.settings?.overlay || service.snapshot({ allowStaleSummary: true }).settings.overlay
      service.updateSettings({ overlay: { ...currentOverlay, x: bounds.x, y: bounds.y } }).catch(() => {})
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
