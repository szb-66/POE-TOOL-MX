/**
 * Purpose: 注册赛季挑战进度自动同步 IPC 通道（challenges:sync）。
 */
import { ipcMain } from 'electron'

export function registerChallengeHandlers(challengeSyncService) {
  if (!challengeSyncService) return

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
