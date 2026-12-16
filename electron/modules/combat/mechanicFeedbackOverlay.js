/**
 * 文件职责：在游戏窗口顶部呈现无焦点、鼠标穿透的玩法洗词状态反馈横幅（启动/达标/缺通货/拦截/停机）。
 * 主要入口：mechanicFeedbackBounds、buildMechanicFeedbackBanner、MechanicFeedbackOverlayManager。
 * 边界：窗口不可聚焦且完全鼠标穿透，绝不抢占游戏焦点或阻挡操作；退出或清理时立即销毁不留残留窗口。
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { physicalRectangleToDipBounds } from '../window/coordinates.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../window/createAppWindow.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY_WIDTH = 540
const OVERLAY_HEIGHT = 82
const OVERLAY_TOP_MARGIN = 26

export const MECHANIC_FEEDBACK_CHANNEL = 'combat-mechanic-feedback-updated'
export const MECHANIC_FEEDBACK_READY_CHANNEL = 'combat-mechanic-feedback-ready'
export const DEFAULT_EMERGENCY_STOP_SHORTCUT = 'Alt+3'

export const MECHANIC_FEEDBACK_DURATIONS = Object.freeze({
  started: 1600,
  matched: 4500,
  alert: 5000,
  warning: 4500,
  error: 4500,
  info: 2200
})

function resolveFallbackDipArea(screenApi) {
  if (!screenApi) return null
  try {
    if (typeof screenApi.getCursorScreenPoint === 'function' && typeof screenApi.getDisplayNearestPoint === 'function') {
      const display = screenApi.getDisplayNearestPoint(screenApi.getCursorScreenPoint())
      const area = display?.workArea || display?.bounds
      if (area && Number(area.width) > 0 && Number(area.height) > 0) return area
    }
    if (typeof screenApi.getPrimaryDisplay === 'function') {
      const primary = screenApi.getPrimaryDisplay()
      const area = primary?.workArea || primary?.bounds
      if (area && Number(area.width) > 0 && Number(area.height) > 0) return area
    }
  } catch {
    return null
  }
  return null
}

export function mechanicFeedbackBounds(gameBounds, screenApi, platform = process.platform) {
  let targetArea = null
  if (gameBounds && typeof screenApi?.screenToDipRect === 'function') {
    const dip = physicalRectangleToDipBounds(
      gameBounds,
      platform,
      rectangle => screenApi.screenToDipRect(null, rectangle)
    )
    if (dip && Number(dip.width) > 0 && Number(dip.height) > 0) {
      targetArea = dip
    }
  }
  if (!targetArea) {
    targetArea = resolveFallbackDipArea(screenApi)
  }
  if (!targetArea) return null

  const width = Math.min(OVERLAY_WIDTH, Math.max(260, Math.round(Number(targetArea.width))))
  const height = Math.min(OVERLAY_HEIGHT, Math.max(56, Math.round(Number(targetArea.height))))
  return {
    x: Math.round(Number(targetArea.x) + (Number(targetArea.width) - width) / 2),
    y: Math.round(Number(targetArea.y) + Math.min(OVERLAY_TOP_MARGIN, Math.max(0, Number(targetArea.height) - height))),
    width,
    height
  }
}

export function buildMechanicFeedbackBanner(payload = {}, options = {}) {
  if (!payload || typeof payload !== 'object') return null
  const event = String(payload.event || '').trim()
  const stopCode = String(payload.lastStopCode || payload.stopCode || '').trim()
  const reason = String(payload.lastStopReason || payload.reason || payload.error || payload.lastError || '').trim()
  const operations = Math.max(0, Number(payload.operations || 0) || 0)
  const opsLabel = operations > 0 ? `共 ${operations} 次` : ''
  const matchedGroupName = String(
    payload.lastDecision?.matchedGroupName
    || payload.decision?.matchedGroupName
    || ''
  ).trim()
  const emergencyStopShortcut = String(
    payload.emergencyStopShortcut
    || options?.emergencyStopShortcut
    || DEFAULT_EMERGENCY_STOP_SHORTCUT
  ).trim() || DEFAULT_EMERGENCY_STOP_SHORTCUT

  if (event === 'started') {
    return {
      tone: 'started',
      badge: '已启动',
      title: `玩法洗词已启动（按 ${emergencyStopShortcut} 急停）`,
      detail: '运行期间请勿移动鼠标，命中心仪词条后将自动停止',
      stopCode: '',
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.started
    }
  }

  if (event === 'error' && payload.status === 'idle') {
    return {
      tone: 'error',
      badge: '启动失败',
      title: '玩法洗词启动失败',
      detail: reason || '无法启动自动洗词，请检查配置与游戏窗口状态',
      stopCode: stopCode || 'start_failed',
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.error
    }
  }

  if (event !== 'stopped') return null

  if (stopCode === 'matched') {
    const suffix = opsLabel ? `（${opsLabel}）` : ''
    const title = matchedGroupName
      ? `玩法洗词完成：已命中【${matchedGroupName}】${suffix}`
      : `玩法洗词完成：已洗出目标词条${suffix}`
    return {
      tone: 'matched',
      badge: '已达标',
      title,
      detail: reason || '已洗出目标词条，请查收',
      stopCode,
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.matched
    }
  }

  if (stopCode === 'missing_currency') {
    const missingText = reason || '缺少对应通货'
    return {
      tone: 'alert',
      badge: '缺少通货',
      title: `玩法洗词已停止：${missingText}`,
      detail: operations > 0
        ? `本次已操作 ${operations} 次，请补充背包对应通货后重新启动`
        : '请确认背包已携带对应通货，且卡片下方通货栏清晰可见',
      stopCode,
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.alert
    }
  }

  if (stopCode === 'user_stopped' || stopCode === 'mouse_moved') {
    const isMouse = stopCode === 'mouse_moved'
    return {
      tone: 'info',
      badge: '已停止',
      title: isMouse ? '玩法洗词已自动停止（检测到移鼠）' : '玩法洗词已手动停止',
      detail: operations > 0
        ? `本次已操作 ${operations} 次${reason ? ` · ${reason}` : ''}`
        : (reason || (isMouse ? '检测到手动移动鼠标，已停止' : '已手动停止')),
      stopCode,
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.info
    }
  }

  if (stopCode === 'corrupted' || stopCode === 'unique_card') {
    return {
      tone: 'warning',
      badge: '已拦截',
      title: '玩法洗词已安全拦截',
      detail: reason || '当前目标卡片不支持继续洗词条',
      stopCode,
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.warning
    }
  }

  if (stopCode === 'max_operations' || stopCode === 'card_lost' || stopCode === 'stagnant') {
    return {
      tone: 'warning',
      badge: '保护停机',
      title: '玩法洗词已自动停止',
      detail: reason || '触发安全保护条件，已自动停止',
      stopCode,
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.warning
    }
  }

  return {
    tone: 'error',
    badge: stopCode === 'poe2_blocked' ? '已拦截' : '异常停止',
    title: stopCode === 'poe2_blocked' ? '玩法洗词已拦截（仅支持 PoE1）' : '玩法洗词已停止',
    detail: reason || '自动洗词已停止',
    stopCode: stopCode || 'stopped',
    operations,
    durationMs: MECHANIC_FEEDBACK_DURATIONS.error
  }
}

export class MechanicFeedbackOverlayManager {
  constructor({
    BrowserWindowClass,
    screenApi,
    resolveGameBounds = () => null,
    resolveEmergencyStopShortcut = () => DEFAULT_EMERGENCY_STOP_SHORTCUT,
    title = WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY,
    platform = process.platform,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout
  } = {}) {
    this.BrowserWindowClass = BrowserWindowClass
    this.screenApi = screenApi
    this.resolveGameBounds = resolveGameBounds
    this.resolveEmergencyStopShortcut = resolveEmergencyStopShortcut
    this.title = title || WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY
    this.platform = platform
    this.setTimeoutFn = setTimeoutFn
    this.clearTimeoutFn = clearTimeoutFn
    this.window = null
    this.rendererReady = false
    this.snapshot = null
    this.generation = 0
    this.hideTimer = null
  }

  prime() {
    if (this.window && !this.window.isDestroyed()) return this.window
    if (!this.BrowserWindowClass || !this.screenApi) {
      throw new Error('玩法洗词状态浮窗缺少 Electron 窗口依赖')
    }
    const window = new this.BrowserWindowClass(createOverlayWindowOptions({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      useContentSize: true,
      show: false,
      webPreferences: {
        preload: path.resolve(moduleDir, '../../preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false
      }
    }, { title: this.title, platform: this.platform }))
    lockWindowTitle(window, this.title)
    window.setAlwaysOnTop(true, 'screen-saver')
    window.setFocusable(false)
    window.setIgnoreMouseEvents(true, { forward: true })
    window.setContentProtection?.(true)
    this.window = window
    this.rendererReady = false
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    if (process.env.NODE_ENV === 'development' && devServerUrl) {
      void window.loadURL(`${devServerUrl}#/mechanic-feedback-overlay`)
    } else {
      void window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/mechanic-feedback-overlay' })
    }
    window.webContents.on('did-start-loading', () => {
      if (this.window === window) this.rendererReady = false
    })
    window.on('closed', () => {
      if (this.window === window) {
        this.window = null
        this.rendererReady = false
      }
    })
    return window
  }

  cancelHideTimer() {
    if (this.hideTimer !== null) {
      this.clearTimeoutFn(this.hideTimer)
      this.hideTimer = null
    }
  }

  markRendererReady(sender = null) {
    const window = this.window
    if (!window || window.isDestroyed()) return null
    if (sender && window.webContents !== sender) return null
    this.rendererReady = true
    if (!this.snapshot) return null
    this.publishCurrent()
    return this.snapshot ? structuredClone(this.snapshot) : null
  }

  publishCurrent() {
    const window = this.window
    const snapshot = this.snapshot
    if (
      !window
      || window.isDestroyed()
      || !snapshot
      || !this.rendererReady
      || window.webContents.isLoadingMainFrame()
    ) {
      return false
    }
    if (snapshot.bounds) window.setBounds(snapshot.bounds, false)
    window.webContents.send(MECHANIC_FEEDBACK_CHANNEL, structuredClone(snapshot))
    window.showInactive()
    this.cancelHideTimer()
    const sessionId = snapshot.id
    this.hideTimer = this.setTimeoutFn(() => this.hide(sessionId), snapshot.durationMs)
    this.hideTimer?.unref?.()
    return true
  }

  showBanner(banner, { gameBounds } = {}) {
    if (!banner || typeof banner !== 'object') return null
    const resolvedGameBounds = gameBounds !== undefined ? gameBounds : this.resolveGameBounds?.()
    const bounds = mechanicFeedbackBounds(resolvedGameBounds, this.screenApi, this.platform)
    if (!bounds) return null
    this.cancelHideTimer()
    const sessionId = ++this.generation
    const durationMs = Math.max(800, Number(banner.durationMs || MECHANIC_FEEDBACK_DURATIONS[banner.tone] || 4000))
    this.snapshot = {
      id: sessionId,
      visible: true,
      ...structuredClone(banner),
      durationMs,
      bounds
    }
    this.prime()
    this.publishCurrent()
    return sessionId
  }

  showForStatus(payload, options = {}) {
    const emergencyStopShortcut = String(
      payload?.emergencyStopShortcut
      || options?.emergencyStopShortcut
      || this.resolveEmergencyStopShortcut?.()
      || DEFAULT_EMERGENCY_STOP_SHORTCUT
    ).trim() || DEFAULT_EMERGENCY_STOP_SHORTCUT
    const banner = buildMechanicFeedbackBanner(payload, { emergencyStopShortcut })
    if (!banner) return null
    return this.showBanner(banner, options)
  }

  hide(sessionId) {
    if (sessionId && sessionId !== this.generation) return false
    this.cancelHideTimer()
    this.snapshot = null
    const window = this.window
    if (window && !window.isDestroyed()) window.hide()
    return true
  }

  close() {
    this.cancelHideTimer()
    this.generation += 1
    this.snapshot = null
    this.rendererReady = false
    const window = this.window
    this.window = null
    if (window && !window.isDestroyed()) window.close()
  }
}
