import { ipcMain, dialog } from 'electron'
import { localizedSearchExpression } from '../localization/searchExpression.js'

export function registerLocalizationHandlers(service, getMainWindow, runtime = null, onboardingTelemetry = null, versionMonitor = null) {
  const operations = {
    status: () => service.getStatus(),
    'select-client': value => service.selectClient(value),
    scan: value => service.scan(value),
    check: () => service.check(),
    download: () => service.download(),
    apply: value => service.apply(value),
    restore: value => service.restore(value),
    catalog: input => {
      if (!Array.isArray(input?.texts) || input.texts.length > 2000 || input.texts.some(text => typeof text !== 'string' || text.length > 8192)) throw new Error('词库查询格式无效')
      const revision = runtime?.current().revision || ''
      const status = service.getStatus()
      if (status.mappingState === 'unavailable') throw Object.assign(new Error(status.mappingWarning || '当前汉化资源已失效，请先切简体再生成兼容正则'), { code: 'LOCALIZATION_UNAVAILABLE' })
      if (input.match != null && !['exact', 'contains'].includes(input.match)) throw new Error('词库匹配方式无效')
      return { revision, mappingState: status.mappingState || 'none', aliases: input.texts.map(text => ({ text, aliases: runtime?.dictionary.aliasesFor(text) || [text], displayText: runtime?.dictionary.localize(text) || text,
        ...(input.match === 'contains' ? { searchExpression: localizedSearchExpression(runtime?.dictionary, text) } : {}) })) }
    }
  }
  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(`localization:${name}`, async (event, input) => {
      const owner = getMainWindow()
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return { success: false, error: { code: 'LOCALIZATION_OWNER_REQUIRED', message: '仅允许主窗口操作游戏汉化' } }
      try {
        service.requireInternational()
        const data = await operation(input)
        if ((name === 'status' || name === 'select-client') && versionMonitor && data?.gameDirectory) {
          void versionMonitor.checkGameDirectory?.({
            gameDirectory: data.gameDirectory,
            clientKind: data.clientKind || null,
            detectionSource: 'page_inspect'
          }).catch(() => { /* 页面静默版本探测失败不影响状态返回 */ })
        }
        return { success: true, data }
      }
      catch (error) {
        if (error?.code === 'LOCALIZATION_UNAVAILABLE') {
          try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNAVAILABLE') } catch { /* ignore telemetry failure */ }
        }
        return {
          success: false,
          error: {
            code: error.code || 'LOCALIZATION_FAILED',
            message: error.message,
            ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {}),
            ...(error?.phase ? { phase: error.phase } : {})
          }
        }
      }
    })
  }
  ipcMain.handle('localization:pick-directory', async (event, input) => {
    const owner = getMainWindow()
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return { success: false, error: { message: '仅允许主窗口选择游戏目录' } }
    try {
      service.requireInternational()
      const title = input?.clientKind === 'standalone'
        ? '选择官网独立客户端安装目录'
        : input?.clientKind === 'steam'
          ? '选择 Steam 国际服游戏安装目录'
          : '选择国际服游戏安装目录（Steam 或官网独立客户端）'
      const result = await dialog.showOpenDialog(owner, { title, properties: ['openDirectory'] })
      return { success: true, canceled: result.canceled, gameDirectory: result.filePaths[0] || '' }
    } catch (error) { return { success: false, error: { message: error.message } } }
  })
  service.on('state', state => {
    const owner = getMainWindow()
    try {
      if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed?.()) owner.webContents.send('localization:state-changed', state)
    } catch { /* 窗口销毁不能中断正在提交的原生文件事务 */ }
  })
}
