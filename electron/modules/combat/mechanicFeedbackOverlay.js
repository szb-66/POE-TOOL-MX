/**
 * 文件职责：在游戏窗口顶部呈现无焦点、鼠标穿透的玩法洗词状态反馈横幅（初始化/启动/达标/缺通货/拦截/停机），
 * 并在达标时原位框选高亮屏幕上的命中词缀行，直至用户移动鼠标后立即消失。
 * 主要入口：mechanicFeedbackBounds、buildMechanicFeedbackBanner、MechanicFeedbackOverlayManager。
 * 边界：窗口不可聚焦且完全鼠标穿透，绝不抢占游戏焦点或阻挡操作；退出、失焦或清理时立即销毁/清除不留残留。
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { physicalRectangleToDipBounds } from '../window/coordinates.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../window/createAppWindow.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY_WIDTH = 540
const OVERLAY_HEIGHT = 82
const OVERLAY_TOP_MARGIN = 26
const HIGHLIGHT_PAD_X = 8
const HIGHLIGHT_PAD_Y = 4
const HIGHLIGHT_OUTER_MARGIN = 24
const HIGHLIGHT_RIGHT_BADGE_MARGIN = 72
const DEFAULT_CURSOR_MOVE_THRESHOLD_DIP = 14
const DEFAULT_CURSOR_POLL_INTERVAL_MS = 50
const DEFAULT_CURSOR_ANCHOR_SETTLE_MS = 80

export const MECHANIC_FEEDBACK_CHANNEL = 'combat-mechanic-feedback-updated'
export const MECHANIC_FEEDBACK_READY_CHANNEL = 'combat-mechanic-feedback-ready'
export const DEFAULT_EMERGENCY_STOP_SHORTCUT = 'Alt+3'

export const MECHANIC_FEEDBACK_DURATIONS = Object.freeze({
  starting: 25000,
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

function resolveFallbackScaleFactor(screenApi, physicalRect = null) {
  if (!screenApi) return 1
  try {
    if (typeof screenApi.getAllDisplays === 'function' && physicalRect) {
      const displays = screenApi.getAllDisplays()
      if (Array.isArray(displays) && displays.length > 0) {
        const cx = Number(physicalRect.x || 0) + Number(physicalRect.width || 0) / 2
        const cy = Number(physicalRect.y || 0) + Number(physicalRect.height || 0) / 2
        for (const display of displays) {
          const sf = Number(display?.scaleFactor || 1)
          const b = display?.bounds
          if (!b || !Number.isFinite(sf) || sf <= 0) continue
          const physLeft = Number(b.x || 0) * sf
          const physTop = Number(b.y || 0) * sf
          const physRight = physLeft + Number(b.width || 0) * sf
          const physBottom = physTop + Number(b.height || 0) * sf
          if (cx >= physLeft && cx <= physRight && cy >= physTop && cy <= physBottom) {
            return sf
          }
        }
      }
    }
    if (typeof screenApi.getPrimaryDisplay === 'function') {
      const sf = Number(screenApi.getPrimaryDisplay()?.scaleFactor || 1)
      if (Number.isFinite(sf) && sf > 0) return sf
    }
  } catch {
    return 1
  }
  return 1
}

function createSafeScreenToDipConverter(screenApi) {
  return rectangle => {
    if (typeof screenApi?.screenToDipRect === 'function') {
      try {
        const dip = screenApi.screenToDipRect(null, rectangle)
        if (dip && Number(dip.width) > 0 && Number(dip.height) > 0) {
          return dip
        }
      } catch {
        // 降级按显示器 scaleFactor 换算，避免把 4K 物理像素直接当作 DIP 坐标导致浮窗飞出屏幕
      }
    }
    const sf = resolveFallbackScaleFactor(screenApi, rectangle)
    if (sf > 0 && sf !== 1) {
      return {
        x: Math.round(Number(rectangle.x || 0) / sf),
        y: Math.round(Number(rectangle.y || 0) / sf),
        width: Math.max(1, Math.round(Number(rectangle.width || 0) / sf)),
        height: Math.max(1, Math.round(Number(rectangle.height || 0) / sf))
      }
    }
    return rectangle
  }
}

function resolveTargetDipArea(gameBounds, screenApi, platform = process.platform) {
  if (gameBounds && (typeof screenApi?.screenToDipRect === 'function' || platform !== 'win32' || screenApi?.getPrimaryDisplay)) {
    const dip = physicalRectangleToDipBounds(
      gameBounds,
      platform,
      createSafeScreenToDipConverter(screenApi)
    )
    if (dip && Number(dip.width) > 0 && Number(dip.height) > 0) {
      return dip
    }
  }
  return resolveFallbackDipArea(screenApi)
}

export function mechanicFeedbackBounds(gameBounds, screenApi, platform = process.platform) {
  const targetArea = resolveTargetDipArea(gameBounds, screenApi, platform)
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

export function convertMatchedScreenRegionsToDip(regions, screenApi, platform = process.platform) {
  if (!Array.isArray(regions) || regions.length === 0) return []
  const screenToDip = createSafeScreenToDipConverter(screenApi)
  const converted = []
  for (const item of regions) {
    if (!item || typeof item !== 'object') continue
    const left = Number(item.left)
    const top = Number(item.top)
    const width = Number(item.width)
    const height = Number(item.height)
    if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) continue
    if (width <= 0 || height <= 0) continue
    const dip = physicalRectangleToDipBounds(
      { left, top, right: left + width, bottom: top + height },
      platform,
      screenToDip
    )
    if (!dip || dip.width <= 0 || dip.height <= 0) continue
    converted.push({
      x: Math.round(dip.x - HIGHLIGHT_PAD_X),
      y: Math.round(dip.y - HIGHLIGHT_PAD_Y),
      width: Math.max(12, Math.round(dip.width + HIGHLIGHT_PAD_X * 2)),
      height: Math.max(12, Math.round(dip.height + HIGHLIGHT_PAD_Y * 2)),
      text: String(item.text || ''),
      keyword: String(item.keyword || '')
    })
  }
  return converted
}

export function computeCompactHighlightsLayout(currentBounds, highlightBoxes, targetArea = null) {
  if (!currentBounds || !Array.isArray(highlightBoxes) || highlightBoxes.length === 0) return null

  const absBoxes = []
  for (const box of highlightBoxes) {
    if (!box || typeof box !== 'object') continue
    const width = Math.max(12, Math.round(Number(box.width || 0)))
    const height = Math.max(12, Math.round(Number(box.height || 0)))
    const absX = Math.round(Number(currentBounds.x || 0) + Number(box.x || 0))
    const absY = Math.round(Number(currentBounds.y || 0) + Number(box.y || 0))
    absBoxes.push({ box, absX, absY, width, height })
  }
  if (absBoxes.length === 0) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let contentMinX = Infinity
  let contentMinY = Infinity
  let contentMaxX = -Infinity
  let contentMaxY = -Infinity

  for (const item of absBoxes) {
    contentMinX = Math.min(contentMinX, item.absX)
    contentMinY = Math.min(contentMinY, item.absY)
    contentMaxX = Math.max(contentMaxX, item.absX + item.width)
    contentMaxY = Math.max(contentMaxY, item.absY + item.height)

    minX = Math.min(minX, item.absX - HIGHLIGHT_OUTER_MARGIN)
    minY = Math.min(minY, item.absY - HIGHLIGHT_OUTER_MARGIN)
    maxX = Math.max(maxX, item.absX + item.width + HIGHLIGHT_RIGHT_BADGE_MARGIN)
    maxY = Math.max(maxY, item.absY + item.height + HIGHLIGHT_OUTER_MARGIN)
  }

  if (targetArea && Number(targetArea.width) > 0 && Number(targetArea.height) > 0) {
    const areaLeft = Math.round(Number(targetArea.x))
    const areaTop = Math.round(Number(targetArea.y))
    const areaRight = Math.round(Number(targetArea.x) + Number(targetArea.width))
    const areaBottom = Math.round(Number(targetArea.y) + Number(targetArea.height))
    minX = Math.min(contentMinX, Math.max(areaLeft, minX))
    minY = Math.min(contentMinY, Math.max(areaTop, minY))
    maxX = Math.max(contentMaxX, Math.min(areaRight, maxX))
    maxY = Math.max(contentMaxY, Math.min(areaBottom, maxY))
  }

  const bounds = {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY))
  }

  const nextBoxes = absBoxes.map(({ box, absX, absY, width, height }) => ({
    ...box,
    x: Math.round(absX - bounds.x),
    y: Math.round(absY - bounds.y),
    width,
    height
  }))

  return {
    bounds,
    highlightBoxes: nextBoxes
  }
}

export function computeMechanicOverlayLayout(gameBounds, matchedScreenRegions, screenApi, platform = process.platform) {
  const bannerBounds = mechanicFeedbackBounds(gameBounds, screenApi, platform)
  if (!bannerBounds) return null
  const targetArea = resolveTargetDipArea(gameBounds, screenApi, platform)

  const highlightDipRects = convertMatchedScreenRegionsToDip(matchedScreenRegions, screenApi, platform)
  if (highlightDipRects.length === 0) {
    return {
      bounds: bannerBounds,
      bannerBounds,
      targetArea,
      bannerRect: { x: 0, y: 0, width: bannerBounds.width, height: bannerBounds.height },
      highlightBoxes: []
    }
  }

  let minX = bannerBounds.x
  let minY = bannerBounds.y
  let maxX = bannerBounds.x + bannerBounds.width
  let maxY = bannerBounds.y + bannerBounds.height

  for (const rect of highlightDipRects) {
    minX = Math.min(minX, rect.x - HIGHLIGHT_OUTER_MARGIN)
    minY = Math.min(minY, rect.y - HIGHLIGHT_OUTER_MARGIN)
    maxX = Math.max(maxX, rect.x + rect.width + HIGHLIGHT_RIGHT_BADGE_MARGIN)
    maxY = Math.max(maxY, rect.y + rect.height + HIGHLIGHT_OUTER_MARGIN)
  }

  if (targetArea) {
    const areaLeft = Math.round(Number(targetArea.x))
    const areaTop = Math.round(Number(targetArea.y))
    const areaRight = Math.round(Number(targetArea.x) + Number(targetArea.width))
    const areaBottom = Math.round(Number(targetArea.y) + Number(targetArea.height))
    minX = Math.max(areaLeft, minX)
    minY = Math.max(areaTop, minY)
    maxX = Math.min(areaRight, Math.max(maxX, bannerBounds.x + bannerBounds.width))
    maxY = Math.min(areaBottom, Math.max(maxY, bannerBounds.y + bannerBounds.height))
  }

  const bounds = {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(bannerBounds.width, Math.round(maxX - minX)),
    height: Math.max(bannerBounds.height, Math.round(maxY - minY))
  }

  const bannerRect = {
    x: Math.round(bannerBounds.x - bounds.x),
    y: Math.round(bannerBounds.y - bounds.y),
    width: bannerBounds.width,
    height: bannerBounds.height
  }

  const highlightBoxes = highlightDipRects.map((rect, idx) => ({
    id: idx + 1,
    x: Math.round(rect.x - bounds.x),
    y: Math.round(rect.y - bounds.y),
    width: rect.width,
    height: rect.height,
    text: rect.text,
    keyword: rect.keyword
  }))

  return {
    bounds,
    bannerBounds,
    targetArea,
    bannerRect,
    highlightBoxes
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

  if (event === 'starting') {
    return {
      tone: 'starting',
      badge: '初始化中',
      title: `正在启动玩法洗词引擎，请稍候…（按 ${emergencyStopShortcut} 取消）`,
      detail: '首次加载 OCR 识别模型约需 2~3 秒，请保持鼠标停在目标卡片附近',
      stopCode: '',
      operations,
      durationMs: MECHANIC_FEEDBACK_DURATIONS.starting
    }
  }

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
    const detectedNames = Array.isArray(payload.lastObservation?.currencies)
      ? payload.lastObservation.currencies.map(item => String(item?.name || item?.key || '').trim()).filter(Boolean)
      : []
    const detectedNote = detectedNames.length > 0 ? `（当前托盘可见：${detectedNames.join('、')}）` : ''
    return {
      tone: 'alert',
      badge: '缺少通货',
      title: `玩法洗词已停止：${missingText}`,
      detail: operations > 0
        ? `本次已操作 ${operations} 次，请补充背包对应通货后重新启动${detectedNote}`
        : `请确认背包已携带对应通货，且卡片下方通货栏清晰可见${detectedNote}`,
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
    clearTimeoutFn = clearTimeout,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    cursorMoveThresholdDip = DEFAULT_CURSOR_MOVE_THRESHOLD_DIP,
    cursorPollIntervalMs = DEFAULT_CURSOR_POLL_INTERVAL_MS,
    cursorAnchorSettleMs = DEFAULT_CURSOR_ANCHOR_SETTLE_MS
  } = {}) {
    this.BrowserWindowClass = BrowserWindowClass
    this.screenApi = screenApi
    this.resolveGameBounds = resolveGameBounds
    this.resolveEmergencyStopShortcut = resolveEmergencyStopShortcut
    this.title = title || WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY
    this.platform = platform
    this.setTimeoutFn = setTimeoutFn
    this.clearTimeoutFn = clearTimeoutFn
    this.setIntervalFn = setIntervalFn
    this.clearIntervalFn = clearIntervalFn
    this.cursorMoveThresholdDip = Math.max(4, Number(cursorMoveThresholdDip) || DEFAULT_CURSOR_MOVE_THRESHOLD_DIP)
    this.cursorPollIntervalMs = Math.max(16, Number(cursorPollIntervalMs) || DEFAULT_CURSOR_POLL_INTERVAL_MS)
    this.cursorAnchorSettleMs = Math.max(0, Number(cursorAnchorSettleMs ?? DEFAULT_CURSOR_ANCHOR_SETTLE_MS))
    this.window = null
    this.rendererReady = false
    this.snapshot = null
    this.bannerBounds = null
    this.targetDipArea = null
    this.generation = 0
    this.revision = 0
    this.hideTimer = null
    this.cursorAnchorTimer = null
    this.cursorPollTimer = null
    this.cursorAnchorPoint = null
    this.cursorAnchorSettled = false
    this.captureProtected = true
    this.captureActiveLock = false
  }

  isCaptureProtected() {
    return this.captureProtected
  }

  _shouldProtectCapture(tone = '') {
    return Boolean(this.captureActiveLock || tone === 'started')
  }

  setCaptureProtected(enabled, { force = false } = {}) {
    const next = this.captureActiveLock ? true : Boolean(enabled)
    const changed = next !== this.captureProtected
    this.captureProtected = next
    const window = this.window
    if (window && !window.isDestroyed() && (force || changed)) {
      window.setContentProtection?.(next)
    }
    return this.captureProtected
  }

  setCaptureActiveLock(active) {
    const nextLock = Boolean(active)
    this.captureActiveLock = nextLock
    if (nextLock) {
      this.setCaptureProtected(true)
    }
    return this.captureActiveLock
  }

  _isWindowHealthy(window = this.window) {
    if (!window || window.isDestroyed?.()) return false
    const webContents = window.webContents
    if (!webContents || webContents.isDestroyed?.() || webContents.isCrashed?.()) return false
    return true
  }

  _resetBrokenWindow(target) {
    if (!target) return
    if (this.window === target) {
      this.cancelCursorMonitor()
      this.cancelHideTimer()
      this.window = null
      this.rendererReady = false
      this.captureProtected = true
    }
    try {
      if (!target.isDestroyed?.()) {
        if (typeof target.destroy === 'function') target.destroy()
        else target.close?.()
      }
    } catch {
      // 忽略异常窗口清理失败
    }
  }

  _assertTopmost(window) {
    if (!this._isWindowHealthy(window)) return
    window.setAlwaysOnTop?.(true, 'screen-saver')
  }

  prime() {
    if (this._isWindowHealthy(this.window)) return this.window
    if (this.window) {
      this._resetBrokenWindow(this.window)
    }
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
    // 纯展示浮窗不需要鼠标移动转发，关闭 forward 避免 Windows 常驻 WH_MOUSE_LL 全局钩子造成鼠标卡顿。
    window.setIgnoreMouseEvents(true, { forward: false })
    this.window = window
    this.rendererReady = false
    // 窗口新建默认开启内容保护作为安全底线，具体展示前再按洗词截屏锁与横幅阶段动态切换。
    this.captureProtected = true
    window.setContentProtection?.(true)
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    if (process.env.NODE_ENV === 'development' && devServerUrl) {
      void window.loadURL(`${devServerUrl}#/mechanic-feedback-overlay`)
    } else {
      void window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/mechanic-feedback-overlay' })
    }
    // 仅在主框架发生非页内（整页重载/跳转）导航时才重置 rendererReady；
    // Electron 43 下 Vue Router 的 history.replaceState / hash 同页导航会触发 did-start-loading（isInPlace=true），
    // 若监听 did-start-loading 会将已就绪的 rendererReady 误清为 false 导致命中浮窗偶发延迟或无法弹出！
    window.webContents.on?.('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (this.window === window && isMainFrame !== false && isInPlace !== true) {
        this.rendererReady = false
      }
    })
    window.webContents.on?.('render-process-gone', () => {
      this._resetBrokenWindow(window)
    })
    window.webContents.on?.('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
      if (isMainFrame !== false && errorCode !== -3) {
        this._resetBrokenWindow(window)
      }
    })
    window.on?.('unresponsive', () => {
      this._resetBrokenWindow(window)
    })
    window.on('closed', () => {
      if (this.window === window) {
        this.cancelCursorMonitor()
        this.cancelHideTimer()
        this.window = null
        this.rendererReady = false
        this.captureProtected = true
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

  cancelCursorMonitor() {
    if (this.cursorAnchorTimer !== null) {
      this.clearTimeoutFn(this.cursorAnchorTimer)
      this.cursorAnchorTimer = null
    }
    if (this.cursorPollTimer !== null) {
      this.clearIntervalFn(this.cursorPollTimer)
      this.cursorPollTimer = null
    }
    this.cursorAnchorPoint = null
    this.cursorAnchorSettled = false
  }

  _readCursorPoint() {
    if (typeof this.screenApi?.getCursorScreenPoint !== 'function') return null
    try {
      const pt = this.screenApi.getCursorScreenPoint()
      if (!pt || !Number.isFinite(Number(pt.x)) || !Number.isFinite(Number(pt.y))) return null
      return { x: Number(pt.x), y: Number(pt.y) }
    } catch {
      return null
    }
  }

  _startCursorMoveMonitor(sessionId) {
    this.cancelCursorMonitor()
    const initial = this._readCursorPoint()
    this.cursorAnchorPoint = initial
    this.cursorAnchorSettled = this.cursorAnchorSettleMs <= 0

    const pollTick = () => {
      if (sessionId !== this.generation || !this.snapshot || !this.snapshot.highlightsVisible) {
        this.cancelCursorMonitor()
        return
      }
      if (!this.cursorAnchorSettled) return
      const current = this._readCursorPoint()
      if (!current) return
      if (!this.cursorAnchorPoint) {
        this.cursorAnchorPoint = current
        return
      }
      const dist = Math.hypot(current.x - this.cursorAnchorPoint.x, current.y - this.cursorAnchorPoint.y)
      if (dist >= this.cursorMoveThresholdDip) {
        this._dismissHighlights(sessionId)
      }
    }

    if (this.cursorAnchorSettleMs > 0) {
      this.cursorAnchorTimer = this.setTimeoutFn(() => {
        this.cursorAnchorTimer = null
        if (sessionId !== this.generation || !this.snapshot || !this.snapshot.highlightsVisible) return
        const settled = this._readCursorPoint()
        if (settled) this.cursorAnchorPoint = settled
        this.cursorAnchorSettled = true
      }, this.cursorAnchorSettleMs)
      this.cursorAnchorTimer?.unref?.()
    }

    this.cursorPollTimer = this.setIntervalFn(pollTick, this.cursorPollIntervalMs)
    this.cursorPollTimer?.unref?.()
  }

  _dismissBannerOnly(sessionId) {
    if (sessionId !== this.generation || !this.snapshot) return
    this.cancelHideTimer()
    if (
      !this.snapshot.highlightsVisible
      || !Array.isArray(this.snapshot.highlightBoxes)
      || this.snapshot.highlightBoxes.length === 0
    ) {
      this.hide(sessionId)
      return
    }
    const compact = computeCompactHighlightsLayout(
      this.snapshot.bounds,
      this.snapshot.highlightBoxes,
      this.targetDipArea
    )
    const tightBounds = compact?.bounds || this.snapshot.bounds
    const nextHighlightBoxes = compact?.highlightBoxes || this.snapshot.highlightBoxes
    this.revision += 1
    this.snapshot = {
      ...this.snapshot,
      revision: this.revision,
      bannerVisible: false,
      bounds: tightBounds,
      highlightBoxes: nextHighlightBoxes
    }
    const window = this.window
    if (this._isWindowHealthy(window) && this.rendererReady && !window.webContents.isLoadingMainFrame()) {
      window.webContents.send(MECHANIC_FEEDBACK_CHANNEL, structuredClone(this.snapshot))
      if (tightBounds) window.setBounds(tightBounds, false)
      this._assertTopmost(window)
      window.moveTop?.()
    }
  }

  _dismissHighlights(sessionId) {
    if (sessionId && sessionId !== this.generation) return false
    this.cancelCursorMonitor()
    if (!this.snapshot || !this.snapshot.highlightsVisible) return false

    // 若顶部横幅已播完，移鼠瞬间直接隐藏窗口
    if (!this.snapshot.bannerVisible) {
      return this.hide(sessionId || this.generation)
    }

    // 横幅仍在倒计时期间：立刻熄灭词缀高亮框并把窗口缩回顶部横幅尺寸，播完后按时 hide
    const compactBounds = this.bannerBounds || this.snapshot.bounds
    this.revision += 1
    this.snapshot = {
      ...this.snapshot,
      revision: this.revision,
      highlightsVisible: false,
      highlightBoxes: [],
      bounds: compactBounds,
      bannerRect: {
        x: 0,
        y: 0,
        width: compactBounds.width,
        height: compactBounds.height
      }
    }
    const window = this.window
    if (this._isWindowHealthy(window) && this.rendererReady && !window.webContents.isLoadingMainFrame()) {
      if (compactBounds) window.setBounds(compactBounds, false)
      window.webContents.send(MECHANIC_FEEDBACK_CHANNEL, structuredClone(this.snapshot))
      this._assertTopmost(window)
      window.moveTop?.()
    }
    return true
  }

  clearHighlights() {
    if (!this.snapshot?.highlightsVisible) return false
    return this._dismissHighlights(this.generation)
  }

  setGameForeground(isGameForeground) {
    if (isGameForeground === false && this.snapshot?.highlightsVisible) {
      this._dismissHighlights(this.generation)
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
      !this._isWindowHealthy(window)
      || !snapshot
      || !this.rendererReady
      || window.webContents.isLoadingMainFrame()
    ) {
      return false
    }
    // 优先推送渲染快照，让 Vue DOM 更新与主进程 Win32 置顶/重定位并行推进，消除展示首帧空白延迟
    window.webContents.send(MECHANIC_FEEDBACK_CHANNEL, structuredClone(snapshot))
    const protectCapture = this._shouldProtectCapture(snapshot.tone)
    // Windows 隐藏窗上的 SetWindowDisplayAffinity 可能在首次展示前未生效，展示前强制同步当前保护态
    this.setCaptureProtected(protectCapture, { force: true })
    if (snapshot.bounds) window.setBounds(snapshot.bounds, false)
    // 每次展示前重申 screen-saver 置顶并在 showInactive 后提至 Z 序顶端，防止在无边框全屏游戏（High IL）后掉层
    this._assertTopmost(window)
    window.showInactive()
    window.moveTop?.()
    this.cancelHideTimer()
    const sessionId = snapshot.id
    if (snapshot.highlightsVisible && Array.isArray(snapshot.highlightBoxes) && snapshot.highlightBoxes.length > 0) {
      this.hideTimer = this.setTimeoutFn(() => this._dismissBannerOnly(sessionId), snapshot.durationMs)
      this.hideTimer?.unref?.()
      this._startCursorMoveMonitor(sessionId)
    } else {
      this.cancelCursorMonitor()
      this.hideTimer = this.setTimeoutFn(() => this.hide(sessionId), snapshot.durationMs)
      this.hideTimer?.unref?.()
    }
    return true
  }

  showBanner(banner, { gameBounds, matchedScreenRegions = [] } = {}) {
    if (!banner || typeof banner !== 'object') return null
    const resolvedGameBounds = gameBounds !== undefined ? gameBounds : this.resolveGameBounds?.()
    const regionsForLayout = banner.tone === 'matched' ? matchedScreenRegions : []
    const layout = computeMechanicOverlayLayout(resolvedGameBounds, regionsForLayout, this.screenApi, this.platform)
    if (!layout) return null
    this.cancelHideTimer()
    this.cancelCursorMonitor()
    const sessionId = ++this.generation
    this.revision += 1
    const durationMs = Math.max(800, Number(banner.durationMs || MECHANIC_FEEDBACK_DURATIONS[banner.tone] || 4000))
    const hasHighlights = layout.highlightBoxes.length > 0
    this.bannerBounds = layout.bannerBounds
    this.targetDipArea = layout.targetArea || null
    this.snapshot = {
      id: sessionId,
      revision: this.revision,
      visible: true,
      bannerVisible: true,
      highlightsVisible: hasHighlights,
      highlightBoxes: layout.highlightBoxes,
      bannerRect: layout.bannerRect,
      ...structuredClone(banner),
      durationMs,
      bounds: layout.bounds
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
    const resolvedGameBounds = options.gameBounds !== undefined
      ? options.gameBounds
      : (payload?.windowBounds || undefined)
    const matchedScreenRegions = Array.isArray(options.matchedScreenRegions)
      ? options.matchedScreenRegions
      : (Array.isArray(payload?.matchedScreenRegions) ? payload.matchedScreenRegions : [])
    return this.showBanner(banner, {
      ...options,
      gameBounds: resolvedGameBounds,
      matchedScreenRegions
    })
  }

  showGameNotice({
    tone = 'warning',
    badge = '提示',
    title = '',
    detail = '',
    durationMs = 2800,
    gameBounds = undefined
  } = {}) {
    const normalizedTitle = String(title || '').trim()
    const normalizedDetail = String(detail || '').trim()
    if (!normalizedTitle && !normalizedDetail) return null
    const allowedTones = new Set(['info', 'warning', 'error', 'alert', 'started', 'matched'])
    const normalizedTone = allowedTones.has(tone) ? tone : 'warning'
    const normalizedDuration = Math.min(6000, Math.max(1200, Number(durationMs) || 2800))
    return this.showBanner({
      tone: normalizedTone,
      badge: String(badge || '').trim(),
      title: normalizedTitle || normalizedDetail,
      detail: normalizedDetail,
      stopCode: '',
      operations: 0,
      durationMs: normalizedDuration
    }, {
      ...(gameBounds !== undefined ? { gameBounds } : {}),
      matchedScreenRegions: []
    })
  }

  hide(sessionId) {
    if (sessionId && sessionId !== this.generation) return false
    this.cancelHideTimer()
    this.cancelCursorMonitor()
    this.snapshot = null
    this.bannerBounds = null
    this.targetDipArea = null
    const window = this.window
    if (this._isWindowHealthy(window) && this.rendererReady && !window.webContents.isLoadingMainFrame()) {
      try {
        window.webContents.send(MECHANIC_FEEDBACK_CHANNEL, { visible: false })
      } catch {
        // 忽略隐藏前重置渲染层异常
      }
    }
    if (window && !window.isDestroyed()) window.hide()
    this.setCaptureProtected(true)
    return true
  }

  close() {
    this.cancelHideTimer()
    this.cancelCursorMonitor()
    this.generation += 1
    this.snapshot = null
    this.bannerBounds = null
    this.targetDipArea = null
    this.rendererReady = false
    this.captureProtected = true
    this.captureActiveLock = false
    const window = this.window
    this.window = null
    if (window && !window.isDestroyed()) window.close()
  }
}
