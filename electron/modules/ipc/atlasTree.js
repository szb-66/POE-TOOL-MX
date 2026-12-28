/**
 * Purpose: 注册异界天赋盘只读行情 IPC 通道（atlas-tree:get-variant-market-prices）。
 */
import { ipcMain } from 'electron'

export function registerAtlasTreeHandlers(atlasTreeVariantMarket, { getMainWindow } = {}) {
  if (!atlasTreeVariantMarket) return

  atlasTreeVariantMarket.setOnUpdated?.((payload) => {
    try {
      const mainWindow = getMainWindow?.()
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents?.isDestroyed?.()) {
        mainWindow.webContents.send('atlas-tree:variant-market-updated', payload)
      }
    } catch {
      // 主窗口关闭或销毁期间静默忽略
    }
  })

  ipcMain.handle('atlas-tree:get-variant-market-prices', async (_event, options = {}) => {
    try {
      return await atlasTreeVariantMarket.getVariantMarketPrices(
        options && typeof options === 'object' ? options : {}
      )
    } catch {
      return {
        ready: false,
        serverId: atlasTreeVariantMarket.serverId?.() || 'cn',
        league: '',
        provider: '',
        updatedAt: '',
        fetchedAt: 0,
        fromCache: false,
        refreshing: false,
        pricedNodeCount: 0,
        nodes: {}
      }
    }
  })
}
