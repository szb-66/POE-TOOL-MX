/**
 * Purpose: 注册赛季挑战进度自动同步与全场景按需市集查价 IPC 通道（challenges:*）。
 */
import { ipcMain } from 'electron'

export function registerChallengeHandlers(
  challengeSyncService,
  {
    marketQueryService = null,
    stateRepository = null,
    atlasPassivesRefreshService = null,
    clientEvents = null,
    getMainWindow = null
  } = {}
) {
  const sendToMain = (channel, payload) => {
    try {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null
      if (win && !win.isDestroyed?.()) {
        win.webContents?.send?.(channel, payload)
      }
    } catch {
      // 窗口已销毁时静默忽略推送
    }
  }

  if (clientEvents && typeof clientEvents.onEvent === 'function') {
    clientEvents.onEvent((event) => {
      if (event?.type === 'atlas-passives' && event.data) {
        sendToMain('challenges:atlas-passives-updated', {
          data: event.data,
          revision: Number(event.revision) || null,
          receivedAt: event.receivedAt || new Date().toISOString()
        })
      } else if (event?.type === 'atlas-passives-awarded') {
        sendToMain('challenges:atlas-passives-awarded', {
          points: Number(event.points) || 0,
          logTime: event.logTime || '',
          receivedAt: event.receivedAt || new Date().toISOString(),
          pendingAwardPoints: Number(event.pendingAwardPoints) || 0,
          lastAwardAt: event.lastAwardAt || '',
          lastAwardLogTime: event.lastAwardLogTime || ''
        })
      }
    })
  }

  ipcMain.handle('challenges:load-state', async () => {
    try {
      if (!stateRepository || typeof stateRepository.load !== 'function') {
        return {
          ok: false,
          code: 'STORAGE_UNAVAILABLE',
          message: '主进程挑战进度持久化仓库未初始化'
        }
      }
      return await stateRepository.load()
    } catch (error) {
      return {
        ok: false,
        code: 'LOAD_STATE_ERROR',
        message: error?.message || '读取挑战持久化进度失败'
      }
    }
  })

  ipcMain.handle('challenges:save-state', async (_event, state = null) => {
    try {
      if (!stateRepository || typeof stateRepository.save !== 'function') {
        return {
          ok: false,
          code: 'STORAGE_UNAVAILABLE',
          message: '主进程挑战进度持久化仓库未初始化'
        }
      }
      return await stateRepository.save(state)
    } catch (error) {
      return {
        ok: false,
        code: 'SAVE_STATE_ERROR',
        message: error?.message || '保存挑战持久化进度失败'
      }
    }
  })

  ipcMain.handle('challenges:get-atlas-passives-cache', async () => {
    try {
      if (!clientEvents || typeof clientEvents.getAtlasPassivesCache !== 'function') {
        return {
          ok: false,
          code: 'CLIENT_EVENTS_UNAVAILABLE',
          message: '日志服务未启用'
        }
      }
      return {
        ok: true,
        data: clientEvents.getAtlasPassivesCache()
      }
    } catch (error) {
      return {
        ok: false,
        code: 'CACHE_ERROR',
        message: error?.message || '读取异界点数缓存失败'
      }
    }
  })

  ipcMain.handle('challenges:refresh-atlas-passives', async () => {
    try {
      if (!atlasPassivesRefreshService || typeof atlasPassivesRefreshService.refreshAtlasPassives !== 'function') {
        return {
          ok: false,
          code: 'REFRESH_UNAVAILABLE',
          fallbackCopy: true,
          message: '一键刷新异界天赋点数服务未就绪，请复制 /atlaspassives 手动发送'
        }
      }
      return await atlasPassivesRefreshService.refreshAtlasPassives()
    } catch (error) {
      return {
        ok: false,
        code: 'REFRESH_ERROR',
        message: error?.message || '一键刷新 /atlaspassives 失败'
      }
    }
  })

  ipcMain.handle('challenges:scan-atlas-passives', async () => {
    try {
      if (!clientEvents || typeof clientEvents.scanLatestAtlasPassives !== 'function') {
        return {
          ok: false,
          code: 'CLIENT_EVENTS_UNAVAILABLE',
          message: '日志服务未启用，无法读取 Client.txt'
        }
      }
      return await clientEvents.scanLatestAtlasPassives()
    } catch (error) {
      return {
        ok: false,
        code: 'SCAN_ERROR',
        message: error?.message || '读取 /atlaspassives 日志失败'
      }
    }
  })

  if (challengeSyncService) {
    ipcMain.handle('challenges:sync', async (_event, options = {}) => {
      try {
        const safeOptions = options && typeof options === 'object' ? options : {}
        return await challengeSyncService.syncChallenges({
          serverMode: safeOptions.serverMode || null,
          interactive: safeOptions.interactive !== false,
          catalog: safeOptions.catalog || null
        })
      } catch (error) {
        return {
          ok: false,
          code: 'SYNC_ERROR',
          message: error?.message || '同步赛季挑战进度失败'
        }
      }
    })
  }

  if (!marketQueryService) return

  const emitProgress = (payload) => {
    sendToMain('challenges:market-progress', payload)
  }

  ipcMain.handle('challenges:market-l1', async (_event, options = {}) => {
    try {
      const safeOptions = options && typeof options === 'object' ? options : {}
      return await marketQueryService.getL1Overview(safeOptions)
    } catch (error) {
      return {
        ok: false,
        code: 'L1_ERROR',
        message: error?.message || '读取本地市集参考价失败'
      }
    }
  })

  ipcMain.handle('challenges:market-query', async (_event, options = {}) => {
    try {
      const safeOptions = options && typeof options === 'object' ? options : {}
      return await marketQueryService.runMarketQuery({
        ...safeOptions,
        onProgress: emitProgress
      })
    } catch (error) {
      return {
        ok: false,
        code: 'QUERY_ERROR',
        message: error?.message || '挑战市集查价失败'
      }
    }
  })

  ipcMain.handle('challenges:market-cancel', async (_event, queryKey = '') => {
    try {
      return marketQueryService.cancelQuery(queryKey)
    } catch (error) {
      return {
        ok: false,
        code: 'CANCEL_ERROR',
        message: error?.message || '取消查价失败'
      }
    }
  })

  ipcMain.handle('challenges:open-trade-url', async (_event, rawUrl = '') => {
    try {
      const url = typeof rawUrl === 'string' ? rawUrl : String(rawUrl?.url || '')
      return await marketQueryService.openTradeUrl(url)
    } catch (error) {
      return {
        ok: false,
        code: 'OPEN_URL_ERROR',
        message: error?.message || '打开官方市集链接失败'
      }
    }
  })

  ipcMain.handle('challenges:teleport-hideout', async (_event, payload = {}) => {
    try {
      const safePayload = payload && typeof payload === 'object' ? payload : {}
      return await marketQueryService.teleportToHideout({
        hideoutToken: safePayload.hideoutToken || '',
        whisperToken: safePayload.whisperToken || '',
        queryId: safePayload.queryId || '',
        listingId: safePayload.listingId || ''
      })
    } catch (error) {
      return {
        ok: false,
        code: 'TELEPORT_ERROR',
        message: error?.message || '前往卖家藏身处失败'
      }
    }
  })
}
