/**
 * 文件职责：全局自动化本机速度画像服务，复用 BagSpeedProfileStore 持久化文件（bag-speed-profiles.json），
 * 按「物理显示器/窗口环境键 × 操作类型」隔离保存各模块速度画像，避免不同操作互相污染，
 * 同时提供多屏锚点一致的环境键解析、设置页汇总与全量重置能力。
 */

import path from 'node:path'
import { BagSpeedProfileStore, buildBagEnvironmentKey } from '../bag/speedProfileStore.js'
import { getDisplayPhysicalBounds } from '../window/coordinates.js'

const PROFILE_FILENAME = 'bag-speed-profiles.json'

export const SPEED_PROFILE_OPERATION_TYPES = Object.freeze([
  'bag',
  'pickup',
  'junfeng',
  'bestiary',
  'chaos-recipe',
  'crafting',
  'map',
  'puzzle',
  'combat',
  'mechanic'
])

export const SPEED_PROFILE_OPERATION_LABELS = Object.freeze({
  bag: '一键入库',
  pickup: '仓库取件',
  junfeng: '君锋镇取件',
  bestiary: '魔物园取件',
  'chaos-recipe': '混沌配方',
  crafting: '装备制作',
  map: '自动洗图',
  puzzle: '海图放置',
  combat: '战斗辅助',
  mechanic: '玩法洗词'
})

export function normalizeSpeedProfileOperationType(value) {
  const raw = String(value || '').trim().toLowerCase()
  return SPEED_PROFILE_OPERATION_TYPES.includes(raw) ? raw : ''
}

export function stripOperationKeySuffix(environmentKey) {
  const raw = String(environmentKey || 'default')
  const colonIndex = raw.indexOf(':')
  if (colonIndex <= 0) return raw
  const suffix = raw.slice(colonIndex + 1)
  return SPEED_PROFILE_OPERATION_TYPES.includes(suffix) ? raw.slice(0, colonIndex) : raw
}

export function extractOperationTypeFromKey(environmentKey) {
  const raw = String(environmentKey || '')
  const colonIndex = raw.indexOf(':')
  if (colonIndex <= 0) return 'bag'
  const suffix = raw.slice(colonIndex + 1)
  return SPEED_PROFILE_OPERATION_TYPES.includes(suffix) ? suffix : 'bag'
}

export function buildScopedEnvironmentKey(baseEnvironmentKey, operationType = '') {
  const base = stripOperationKeySuffix(baseEnvironmentKey || 'default')
  const op = normalizeSpeedProfileOperationType(operationType)
  if (!op || op === 'bag') return base
  return `${base}:${op}`
}

function validPoint(point) {
  if (!point || typeof point !== 'object') return null
  const x = Number(point.x)
  const y = Number(point.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (x === 0 && y === 0) return null
  return { x, y }
}

function centerOfRegion(region) {
  if (!region || typeof region !== 'object') return null
  if (Number.isFinite(Number(region.left)) && Number.isFinite(Number(region.right))
      && Number.isFinite(Number(region.top)) && Number.isFinite(Number(region.bottom))) {
    const left = Number(region.left)
    const right = Number(region.right)
    const top = Number(region.top)
    const bottom = Number(region.bottom)
    if (right > left && bottom > top) {
      return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) }
    }
  }
  if (Number.isFinite(Number(region.x)) && Number.isFinite(Number(region.y))
      && Number.isFinite(Number(region.width)) && Number.isFinite(Number(region.height))) {
    const width = Number(region.width)
    const height = Number(region.height)
    if (width > 0 && height > 0) {
      return {
        x: Math.round(Number(region.x) + width / 2),
        y: Math.round(Number(region.y) + height / 2)
      }
    }
  }
  return null
}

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
    this._lastAnchorPoint = null
    this._lastBaseEnvironmentKey = ''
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

  rememberAnchor({ point = null, region = null, gameBounds = null, baseEnvironmentKey = '' } = {}) {
    const anchor = validPoint(point) || centerOfRegion(region) || centerOfRegion(gameBounds)
    if (anchor) this._lastAnchorPoint = anchor
    if (baseEnvironmentKey && baseEnvironmentKey !== 'default') {
      this._lastBaseEnvironmentKey = stripOperationKeySuffix(baseEnvironmentKey)
    }
  }

  resolveBaseEnvironmentKey({ point = null, region = null, gameBounds = null } = {}) {
    const displays = this.currentDisplays()
    const resolvedGameBounds = gameBounds || this.interfaceDetection?.getState?.()?.gameBounds || null
    const explicitAnchor = validPoint(point) || centerOfRegion(region) || centerOfRegion(resolvedGameBounds)
    const effectiveAnchor = explicitAnchor || this._lastAnchorPoint
    let matchedDisplay = null
    if (effectiveAnchor) {
      const { x: px, y: py } = effectiveAnchor
      matchedDisplay = displays.find((d) => {
        const b = d.physicalBounds
        return b && px >= b.x && px < b.x + b.width && py >= b.y && py < b.y + b.height
      }) || null
    }
    const display = matchedDisplay || displays[0] || null
    const baseKey = buildBagEnvironmentKey({ display, gameBounds: resolvedGameBounds })
    if (explicitAnchor) {
      this._lastAnchorPoint = explicitAnchor
      if (baseKey && baseKey !== 'default') this._lastBaseEnvironmentKey = baseKey
    }
    return baseKey
  }

  resolveEnvironmentKey({ point = null, region = null, gameBounds = null, operationType = '' } = {}) {
    const baseKey = this.resolveBaseEnvironmentKey({ point, region, gameBounds })
    return buildScopedEnvironmentKey(baseKey, operationType)
  }

  _collectOverview(preferredBaseKey = '') {
    const store = this.getStore()
    const entries = typeof store.list === 'function' ? store.list() : []
    const baseKey = stripOperationKeySuffix(preferredBaseKey || this._lastBaseEnvironmentKey || 'default')
    let matchedEntries = entries.filter((entry) => stripOperationKeySuffix(entry.environmentKey) === baseKey)
    let resolvedBaseKey = baseKey
    if (!matchedEntries.length && this._lastBaseEnvironmentKey) {
      matchedEntries = entries.filter(
        (entry) => stripOperationKeySuffix(entry.environmentKey) === this._lastBaseEnvironmentKey
      )
      if (matchedEntries.length) resolvedBaseKey = this._lastBaseEnvironmentKey
    }
    if (!matchedEntries.length && entries.length) {
      // 多屏/未开启界面检测导致主进程尚未拿到副屏锚点时，回退展示最近一次学习记录所在环境，防止设置页误报「尚未学习」。
      const newest = [...entries].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]
      resolvedBaseKey = stripOperationKeySuffix(newest.environmentKey)
      matchedEntries = entries.filter((entry) => stripOperationKeySuffix(entry.environmentKey) === resolvedBaseKey)
    }
    const profilesByOperation = {}
    let totalSampleRuns = 0
    for (const entry of matchedEntries) {
      const opType = extractOperationTypeFromKey(entry.environmentKey)
      profilesByOperation[opType] = { ...entry, operationType: opType }
      totalSampleRuns += Math.max(1, Number(entry.sampleRuns) || 1)
    }
    const sorted = [...matchedEntries].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    const primaryProfile = sorted[0]
      ? { ...sorted[0], operationType: extractOperationTypeFromKey(sorted[0].environmentKey) }
      : null
    return {
      environmentKey: resolvedBaseKey,
      profile: primaryProfile,
      profilesByOperation,
      totalSampleRuns
    }
  }

  getSnapshot(options = {}) {
    const opType = normalizeSpeedProfileOperationType(options.operationType)
    if (opType) {
      const environmentKey = options.environmentKey
        ? buildScopedEnvironmentKey(options.environmentKey, opType)
        : this.resolveEnvironmentKey({ ...options, operationType: opType })
      const baseEnvironmentKey = stripOperationKeySuffix(environmentKey)
      return {
        environmentKey,
        baseEnvironmentKey,
        operationType: opType,
        profile: this.getStore().get(environmentKey)
      }
    }
    const baseKey = options.environmentKey
      ? stripOperationKeySuffix(options.environmentKey)
      : this.resolveBaseEnvironmentKey(options)
    return this._collectOverview(baseKey)
  }

  record(summary = {}, options = {}) {
    if (!summary || typeof summary !== 'object') return this.getSnapshot(options)
    const opType = normalizeSpeedProfileOperationType(options.operationType || summary.operationType)
    const rawKey = options.environmentKey || summary.environmentKey || this.resolveBaseEnvironmentKey(options)
    const environmentKey = opType
      ? buildScopedEnvironmentKey(rawKey, opType)
      : String(rawKey || 'default')
    const baseEnvironmentKey = stripOperationKeySuffix(environmentKey)
    this.rememberAnchor({ ...options, baseEnvironmentKey })
    const profile = this.getStore().record(environmentKey, summary)
    const overview = this._collectOverview(baseEnvironmentKey)
    this.broadcastUpdate(overview)
    return {
      environmentKey,
      baseEnvironmentKey,
      operationType: opType || extractOperationTypeFromKey(environmentKey),
      profile,
      overview
    }
  }

  reset(options = {}) {
    if (options.scope === 'single' && options.environmentKey) {
      this.getStore().reset(options.environmentKey)
    } else {
      // 全量清空所有环境与所有操作类型画像，避免多显示器或历史操作类型残留导致重置不彻底。
      this.getStore().reset()
      this._lastBaseEnvironmentKey = ''
    }
    const baseKey = this.resolveBaseEnvironmentKey(options)
    const snapshot = {
      environmentKey: baseKey,
      profile: null,
      profilesByOperation: {},
      totalSampleRuns: 0
    }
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
