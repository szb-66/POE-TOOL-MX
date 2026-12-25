/**
 * 文件职责：全局自动化本机速度画像服务，复用 BagSpeedProfileStore 持久化文件（bag-speed-profiles.json），
 * 为一键入库、做装、洗图、仓库取件、君锋镇、混沌配方、海图放置与战斗辅助提供统一的本机环境键解析、读写与重置能力。
 */

import path from 'node:path'
import { BagSpeedProfileStore, buildBagEnvironmentKey } from '../bag/speedProfileStore.js'
import { getDisplayPhysicalBounds } from '../window/coordinates.js'

const PROFILE_FILENAME = 'bag-speed-profiles.json'

export class AutomationSpeedProfileService {
  constructor({
    appApi = null,
    screenApi = null,
    interfaceDetection = null,
    getMainWindow = null,
    store = null,
    filePath = ''
  } = {}) {
    this.app = appApi
    this.screen = screenApi
    this.interfaceDetection = interfaceDetection
    this.getMainWindow = getMainWindow
    this._store = store || null
    this._filePath = String(filePath || '')
  }

  bind({ appApi = undefined, screenApi = undefined, interfaceDetection = undefined, getMainWindow = undefined } = {}) {
    if (appApi !== undefined) this.app = appApi
    if (screenApi !== undefined) this.screen = screenApi
    if (interfaceDetection !== undefined) this.interfaceDetection = interfaceDetection
    if (getMainWindow !== undefined) this.getMainWindow = getMainWindow
    return this
  }

  getStore() {
    if (!this._store) {
      let resolvedPath = this._filePath
      if (!resolvedPath && typeof this.app?.getPath === 'function') {
        try {
          resolvedPath = path.join(this.app.getPath('userData'), PROFILE_FILENAME)
        } catch {
          resolvedPath = ''
        }
      }
      this._store = new BagSpeedProfileStore({ filePath: resolvedPath })
    }
    return this._store
  }

  currentDisplays() {
    try {
      const displays = this.screen?.getAllDisplays?.()
      if (!Array.isArray(displays)) return []
      return displays.map((display) => {
        const physicalBounds = getDisplayPhysicalBounds(
          display,
          process.platform,
          (point) => this.screen?.dipToScreenPoint?.(point) || point
        )
        return {
          id: String(display.id),
          scaleFactor: Number(display.scaleFactor || 1),
          physicalSize: { width: physicalBounds.width, height: physicalBounds.height },
          physicalBounds
        }
      })
    } catch {
      return []
    }
  }

  resolveEnvironmentKey({ point = null, gameBounds = null } = {}) {
    const displays = this.currentDisplays()
    let matchedDisplay = null
    if (point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))) {
      const px = Number(point.x)
      const py = Number(point.y)
      matchedDisplay = displays.find((d) => {
        const b = d.physicalBounds
        return b && px >= b.x && px < b.x + b.width && py >= b.y && py < b.y + b.height
      }) || null
    }
    const display = matchedDisplay || displays[0] || null
    const resolvedGameBounds = gameBounds || this.interfaceDetection?.getState?.()?.gameBounds || null
    return buildBagEnvironmentKey({ display, gameBounds: resolvedGameBounds })
  }

  getSnapshot(options = {}) {
    const environmentKey = options.environmentKey || this.resolveEnvironmentKey(options)
    return {
      environmentKey,
      profile: this.getStore().get(environmentKey)
    }
  }

  record(summary = {}, options = {}) {
    if (!summary || typeof summary !== 'object') return this.getSnapshot(options)
    const environmentKey = options.environmentKey || summary.environmentKey || this.resolveEnvironmentKey(options)
    const profile = this.getStore().record(environmentKey, summary)
    const snapshot = { environmentKey, profile }
    this.broadcastUpdate(snapshot)
    return snapshot
  }

  reset(options = {}) {
    const environmentKey = options.environmentKey || this.resolveEnvironmentKey(options)
    this.getStore().reset(environmentKey)
    const snapshot = { environmentKey, profile: null }
    this.broadcastUpdate(snapshot)
    return snapshot
  }

  broadcastUpdate(snapshot) {
    try {
      const win = this.getMainWindow?.()
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed?.()) {
        win.webContents.send('automation-speed-profile-updated', snapshot)
      }
    } catch {
      // 忽略窗口广播失败
    }
  }
}

export const sharedAutomationSpeedProfileService = new AutomationSpeedProfileService()
