export function registerAnalysisRulesHandlers(service, { ipcMain, BrowserWindow } = {}) {
  const broadcastStatus = (status) => {
    const snapshot = status || service.getStatus()
    for (const window of BrowserWindow?.getAllWindows?.() || []) {
      try {
        if (!window.isDestroyed() && !window.webContents?.isDestroyed?.()) {
          window.webContents.send('analysis-rules:status-changed', snapshot)
        }
      } catch {
        /* 窗口关闭不影响分析规则状态广播 */
      }
    }
    return snapshot
  }

  service.on?.('updated', (status) => {
    broadcastStatus(status)
  })

  ipcMain.handle('analysis-rules:get-status', async () => service.getStatus())
  ipcMain.handle('analysis-rules:check-update', async () => {
    await service.checkForUpdates({ manual: true })
    return service.getStatus()
  })
  ipcMain.handle('analysis-rules:reset-builtin', async (_event, options = {}) => {
    await service.resetToBuiltin({
      clearQuarantine: options?.clearQuarantine === true
    })
    return service.getStatus()
  })

  return { broadcastStatus }
}
