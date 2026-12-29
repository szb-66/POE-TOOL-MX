/**
 * Purpose: 注册赛季挑战进度自动同步与全场景按需市集查价 IPC 通道（challenges:*）。
 */
import { ipcMain } from 'electron'

export function registerChallengeHandlers(
  challengeSyncService,
  { marketQueryService = null, getMainWindow = null } = {}
) {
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
    try {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null
      if (win && !win.isDestroyed?.()) {
        win.webContents?.send?.('challenges:market-progress', payload)
      }
    } catch {
      // 窗口已销毁时静默忽略进度推送
    }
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
