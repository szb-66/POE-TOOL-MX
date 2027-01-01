import fs from 'node:fs'
import path from 'node:path'
import { ipcMain, dialog, shell } from 'electron'
import { withStallMonitorPaused } from '../telemetry/stallMonitor.js'
import { localizedSearchExpression } from '../localization/searchExpression.js'
import { resolveEffectiveGameLanguage } from '../../../shared/gameLanguage.js'

const STEAM_VALIDATE_POE1_URL = 'steam://validate/238960'

export function registerLocalizationHandlers(service, getMainWindow, runtime = null, onboardingTelemetry = null, versionMonitor = null, deps = {}) {
  const electronShell = deps?.shell || (typeof shell !== 'undefined' ? shell : null)
  const fsApi = deps?.fs || (typeof fs !== 'undefined' ? fs : null)
  const pathApi = deps?.path || (typeof path !== 'undefined' ? path : null)
  const operations = {
    status: () => (typeof service.getStatusAsync === 'function' ? service.getStatusAsync() : service.getStatus()),
    'select-client': value => service.selectClient(value),
    scan: value => service.scan(value),
    check: () => service.check(),
    download: () => service.download(),
    apply: value => service.apply(value),
    restore: value => service.restore(value),
    'reset-to-english': value => service.resetToEnglish(value),
    'refresh-client-dictionary': value => service.refreshClientDictionaryOverlay?.(value || {}),
    'open-game-directory': async value => {
      if (!electronShell || (!electronShell.openPath && !electronShell.showItemInFolder)) {
        throw new Error('当前环境不支持打开本地目录')
      }
      const game = service.resolveDirectoryForOpen(value)
      const directory = game.gameDirectory
      if (pathApi && fsApi) {
        const packCheck = pathApi.join(directory, 'PackCheck.exe')
        try {
          if (fsApi.existsSync(packCheck) && !fsApi.lstatSync(packCheck).isSymbolicLink() && fsApi.statSync(packCheck).isFile()) {
            if (typeof electronShell.showItemInFolder === 'function') {
              electronShell.showItemInFolder(packCheck)
              return { opened: true, highlightedPackCheck: true }
            }
          }
        } catch { /* 回退到直接打开游戏目录 */ }
      }
      const openError = await electronShell.openPath(directory)
      if (openError) throw new Error(`无法打开游戏目录：${openError}`)
      return { opened: true, highlightedPackCheck: false }
    },
    'open-steam-validate': async () => {
      if (!electronShell || typeof electronShell.openExternal !== 'function') {
        throw new Error('当前环境不支持唤起 Steam 验证')
      }
      await electronShell.openExternal(STEAM_VALIDATE_POE1_URL)
      return { opened: true, url: STEAM_VALIDATE_POE1_URL }
    },
    catalog: async input => {
      if (!Array.isArray(input?.texts) || input.texts.length > 2000 || input.texts.some(text => typeof text !== 'string' || text.length > 8192)) throw new Error('词库查询格式无效')
      if (input.match != null && !['exact', 'contains'].includes(input.match)) throw new Error('词库匹配方式无效')
      const initialStatus = typeof service.getStatusAsync === 'function'
        ? await service.getStatusAsync()
        : service.getStatus()
      const effectiveLanguage = resolveEffectiveGameLanguage({
        serverId: 'international',
        localizationStatus: initialStatus
      })
      // 纯英文国际服保持零回归：不主动拉取只读词库、不向前端返回中繁双语正则别名，避免纯英文正则被撑爆或拒生。
      if (effectiveLanguage === 'en') {
        return {
          revision: '',
          mappingState: 'none',
          aliases: input.texts.map(text => ({
            text,
            aliases: [text],
            displayText: text,
            ...(input.match === 'contains' ? { searchExpression: localizedSearchExpression(null, text) } : {})
          }))
        }
      }
      const ensureRuntimeReady = async () => {
        if (typeof runtime?.ensureReadyAsync === 'function') {
          return runtime.ensureReadyAsync()
        }
        return runtime?.current?.() || null
      }
      const initialCurrent = await ensureRuntimeReady()
      if (!initialCurrent?.revision) {
        try {
          if (typeof runtime?.ensureDictionary === 'function') {
            await runtime.ensureDictionary()
          } else if (typeof service?.ensureReadOnlyDictionary === 'function') {
            await service.ensureReadOnlyDictionary()
          }
        } catch {
          /* 离线拉取只读词库失败时不阻断英文目录返回 */
        }
      }
      const finalCurrent = await ensureRuntimeReady()
      const revision = finalCurrent?.revision || ''
      const status = typeof service.getStatusAsync === 'function'
        ? await service.getStatusAsync()
        : service.getStatus()
      const effectiveMappingState = revision
        ? (status.mappingState === 'active' ? 'active' : 'readonly')
        : (status.mappingState === 'unavailable' ? 'none' : (status.mappingState || 'none'))
      const preferClientOnly = status.clientDictionary?.status === 'ready' && status.mappingState !== 'active'
      const aliases = []
      const yieldBudgetMs = 12
      let sliceStart = Date.now()
      for (let i = 0; i < input.texts.length; i += 1) {
        const text = input.texts[i]
        aliases.push({
          text,
          aliases: runtime?.dictionary.aliasesFor(text, { preferClientOnly }) || [text],
          displayText: runtime?.dictionary.localize(text) || text,
          ...(input.match === 'contains' ? { searchExpression: localizedSearchExpression(runtime?.dictionary, text) } : {})
        })
        if (input.match === 'contains' && i + 1 < input.texts.length && Date.now() - sliceStart >= yieldBudgetMs) {
          await new Promise(resolve => setImmediate(resolve))
          sliceStart = Date.now()
        }
      }
      return {
        revision,
        mappingState: effectiveMappingState,
        ...(revision && status.mappingState !== 'active' ? { readOnlyFallback: true } : {}),
        aliases
      }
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
        if ((name === 'select-client' || name === 'scan') && data?.gameDirectory && data?.mode !== 'simplified') {
          void service.refreshClientDictionaryInBackground?.({ allowDiscover: false })
        }
        return { success: true, data }
      }
      catch (error) {
        if (error?.code === 'LOCALIZATION_UNAVAILABLE') {
          try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNAVAILABLE') } catch { /* ignore telemetry failure */ }
        }
        const safeErrorType = typeof error?.errorType === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(error.errorType.trim())
          ? error.errorType.trim()
          : null
        return {
          success: false,
          error: {
            code: error.code || 'LOCALIZATION_FAILED',
            message: error.message,
            ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {}),
            ...(error?.phase ? { phase: error.phase } : {}),
            ...(safeErrorType ? { errorType: safeErrorType } : {})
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
      const result = await withStallMonitorPaused('native-dialog', () => dialog.showOpenDialog(owner, { title, properties: ['openDirectory'] }))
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
