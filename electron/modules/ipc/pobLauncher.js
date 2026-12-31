import { ipcMain, dialog } from 'electron'
import { withStallMonitorPaused } from '../telemetry/stallMonitor.js'
import { errorMessage, resolvePobLauncherErrorCode } from '../pobLauncher/errors.js'

export function registerPobLauncherHandlers(service, getMainWindow, { featureUsage = null } = {}) {
  const pick = async () => {
    const result = await withStallMonitorPaused('native-dialog', () => dialog.showOpenDialog(getMainWindow(), { title: '选择 PoB / PoeCharm 安装目录', properties: ['openDirectory', 'createDirectory'] }))
    return result.canceled ? null : result.filePaths[0]
  }
  const parseInstallOptions = input => {
    const rawTarget = typeof input === 'string' ? input : (input && typeof input === 'object' ? input.target : '')
    const target = typeof rawTarget === 'string' ? rawTarget.trim().toLowerCase() : ''
    return ['bundle', 'pob', 'charm'].includes(target) ? { target } : null
  }
  const parseStartTarget = input => {
    const rawTarget = typeof input === 'string' ? input : (input && typeof input === 'object' ? input.target : '')
    const target = typeof rawTarget === 'string' ? rawTarget.trim().toLowerCase() : ''
    return ['auto', 'charm', 'pob'].includes(target) ? target : null
  }
  const operations = {
    state: () => service.getState(),
    directory: value => service.setDirectory(value),
    pick: () => service.pickDirectory(pick),
    install: input => {
      const options = parseInstallOptions(input)
      return options ? service.install('install', pick, options) : service.install('install', pick)
    },
    update: () => service.install('update'),
    start: input => {
      const target = parseStartTarget(input)
      return target ? service.start(target) : service.start()
    },
    stop: operationId => service.stop(operationId)
  }
  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(`pob-launcher:${name}`, async (event, input) => {
      const owner = getMainWindow()
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents ||
        event.senderFrame !== owner.webContents.mainFrame) return { success: false, error: '只允许主窗口操作 PoB 启动助手' }
      try {
        const result = await operation(input)
        if (name === 'start' && result?.success) {
          try { featureUsage?.record?.({ featureId: 'pob_export' }) } catch { /* ignore telemetry failure */ }
        }
        return result
      }
      catch (error) {
        service.report(error, 'ipc')
        const code = resolvePobLauncherErrorCode(error)
        return {
          success: false,
          error: `PoB 操作失败：${errorMessage(error)}`,
          ...(code ? { code, errorCode: code } : {}),
          state: service.snapshot()
        }
      }
    })
  }
  service.on('state', state => {
    const owner = getMainWindow()
    try {
      if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed?.()) owner.webContents.send('pob-launcher:state-changed', state)
    } catch (error) { service.report(error, 'notification') }
  })
}
