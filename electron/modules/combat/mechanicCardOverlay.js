/**
 * 文件职责：在检出有效通货托盘的地图玩法常驻卡片下方渲染极简暗金洗词胶囊悬浮窗（最多同时管理 2 个独立 slot）。
 * 性能与安全红线：
 * - 窗口仅包裹按钮自身尺寸（146×42 DIP），focusable: false，显示只用 showInactive()，绝不抢夺游戏前台焦点；
 * - 严禁调用 setIgnoreMouseEvents(..., { forward: true })，杜绝 Windows WH_MOUSE_LL 全局鼠标钩子卡顿；
 * - 注册专属 WINDOW_TITLES 并配合 createOverlayWindowOptions + lockWindowTitle，确保 OBS 窗口采集隔离兼容；
 * - 坐标更新带 >= 12 DIP 位移死区防抖、鼠标热区冻结与仅限按钮矩形内的短时防误触保护，按稳定 trackId 复用 slot。
 */

import { physicalRectangleToDipBounds } from '../window/coordinates.js'
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  loadAppRoute,
  lockWindowTitle
} from '../window/createAppWindow.js'

export const MECHANIC_CARD_BUTTON_SIZE = Object.freeze({ width: 146, height: 42 })
export const MECHANIC_CARD_OVERLAY_MAX_SLOTS = 2
export const MECHANIC_CARD_BUTTON_GAP_DIP = 28
export const MECHANIC_CARD_MOVE_DEADZONE_DIP = 12
export const MECHANIC_CARD_VIEWPORT_PADDING_DIP = 6
export const MECHANIC_CARD_READY_FALLBACK_MS = 1500
export const MECHANIC_CARD_TRANSIENT_TARGET_TTL_MS = 2000
export const MECHANIC_CARD_CLICK_GUARD_MS = 260
export const MECHANIC_CARD_CURSOR_BUTTON_PAD_DIP = 28
export const MECHANIC_CARD_CURSOR_CARD_PAD_DIP = 36

export const MECHANIC_CARD_OVERLAY_STATE_CHANNEL = 'combat-mechanic-card-overlay-state'
export const MECHANIC_CARD_OVERLAY_READY_CHANNEL = 'combat-mechanic-card-overlay-ready'
export const MECHANIC_CARD_OVERLAY_CLICK_CHANNEL = 'combat-mechanic-card-overlay-click'

const SLOT_TITLES = Object.freeze([
  WINDOW_TITLES.MECHANIC_CARD_OVERLAY_0,
  WINDOW_TITLES.MECHANIC_CARD_OVERLAY_1
])

function finiteNumber(value) {
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function toDipRect(physicalRect, screenApi, platform = process.platform) {
  if (!physicalRect || typeof physicalRect !== 'object') return null
  const left = finiteNumber(physicalRect.left)
  const top = finiteNumber(physicalRect.top)
  const width = finiteNumber(physicalRect.width)
  const height = finiteNumber(physicalRect.height)
  const right = finiteNumber(physicalRect.right) ?? (left !== null && width !== null ? left + width : null)
  const bottom = finiteNumber(physicalRect.bottom) ?? (top !== null && height !== null ? top + height : null)
  if (left === null || top === null || right === null || bottom === null) return null
  if (right - left <= 0 || bottom - top <= 0) return null
  const screenToDip = typeof screenApi?.screenToDipRect === 'function'
    ? rectangle => screenApi.screenToDipRect(null, rectangle)
    : rectangle => rectangle
  return physicalRectangleToDipBounds({ left, top, right, bottom }, platform, screenToDip)
}

function resolveFallbackViewportDip(screenApi) {
  if (!screenApi) return null
  try {
    if (typeof screenApi.getPrimaryDisplay === 'function') {
      const primary = screenApi.getPrimaryDisplay()
      const area = primary?.workArea || primary?.bounds
      if (area && Number(area.width) > 0 && Number(area.height) > 0) {
        return {
          x: Math.round(Number(area.x || 0)),
          y: Math.round(Number(area.y || 0)),
          width: Math.round(Number(area.width)),
          height: Math.round(Number(area.height))
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/**
 * 将物理屏幕坐标系的卡片与通货槽位置换算为胶囊按钮的 DIP 窗口边界：
 * - 水平居中于 cardScreenRegion；
 * - 垂直位于 currencyBottomScreenY（或 trayScreenRegion 底边）正下方 7 DIP；
 * - 钳制在游戏窗口可视 DIP 范围内，确保多缩放（100%/125%/150%/200%）精准贴合且不遮挡词缀正文。
 */
export function computeCardButtonDipBounds(
  card,
  windowBounds,
  screenApi,
  platform = process.platform,
  size = MECHANIC_CARD_BUTTON_SIZE
) {
  if (!card || typeof card !== 'object') return null
  const width = Math.max(80, Math.round(Number(size?.width || MECHANIC_CARD_BUTTON_SIZE.width)))
  const height = Math.max(24, Math.round(Number(size?.height || MECHANIC_CARD_BUTTON_SIZE.height)))

  const cardDip = toDipRect(card.cardScreenRegion, screenApi, platform)
  if (!cardDip) return null

  const trayDip = toDipRect(card.trayScreenRegion, screenApi, platform)
  let bottomAnchorDipY = trayDip ? (trayDip.y + trayDip.height) : (cardDip.y + cardDip.height)

  const currencyBottomPhysY = finiteNumber(card.currencyBottomScreenY)
  if (currencyBottomPhysY !== null && card.cardScreenRegion) {
    const physLeft = finiteNumber(card.cardScreenRegion.left) ?? 0
    const physWidth = Math.max(4, finiteNumber(card.cardScreenRegion.width) ?? 40)
    const bottomLineDip = toDipRect(
      {
        left: physLeft,
        top: currencyBottomPhysY - 2,
        right: physLeft + physWidth,
        bottom: currencyBottomPhysY
      },
      screenApi,
      platform
    )
    if (bottomLineDip) {
      bottomAnchorDipY = bottomLineDip.y + bottomLineDip.height
    }
  }

  let x = Math.round(cardDip.x + (cardDip.width - width) / 2)
  let y = Math.round(bottomAnchorDipY + MECHANIC_CARD_BUTTON_GAP_DIP)

  const viewportDip = toDipRect(windowBounds, screenApi, platform) || resolveFallbackViewportDip(screenApi)
  const hasViewportX = Boolean(viewportDip && viewportDip.width > width + MECHANIC_CARD_VIEWPORT_PADDING_DIP * 2)
  const hasViewportY = Boolean(viewportDip && viewportDip.height > height + MECHANIC_CARD_VIEWPORT_PADDING_DIP * 2)
  const minX = hasViewportX ? viewportDip.x + MECHANIC_CARD_VIEWPORT_PADDING_DIP : -Infinity
  const maxX = hasViewportX ? viewportDip.x + viewportDip.width - width - MECHANIC_CARD_VIEWPORT_PADDING_DIP : Infinity
  const minY = hasViewportY ? viewportDip.y + MECHANIC_CARD_VIEWPORT_PADDING_DIP : -Infinity
  const maxY = hasViewportY ? viewportDip.y + viewportDip.height - height - MECHANIC_CARD_VIEWPORT_PADDING_DIP : Infinity

  const clampX = value => (hasViewportX ? Math.max(minX, Math.min(maxX, value)) : value)
  const clampY = value => (hasViewportY ? Math.max(minY, Math.min(maxY, value)) : value)

  x = clampX(x)
  const clampedY = clampY(y)

  // 通货托盘点击保护区：卡片贴近屏幕底部时，严禁被底边钳制上推回通货槽区域导致误点游戏或运行中误点“停止”自停
  const avoidTop = trayDip
    ? Math.min(trayDip.y, bottomAnchorDipY - 24)
    : (cardDip.y + cardDip.height)
  const avoidBottom = Math.max(avoidTop + 1, trayDip ? Math.max(trayDip.y + trayDip.height, bottomAnchorDipY) : bottomAnchorDipY)
  const avoidLeft = trayDip ? trayDip.x : cardDip.x
  const avoidRight = trayDip ? (trayDip.x + trayDip.width) : (cardDip.x + cardDip.width)
  const trayClearanceDip = 8

  const overlapsTray = (bx, by) => (
    bx < avoidRight
    && bx + width > avoidLeft
    && by < avoidBottom + trayClearanceDip
    && by + height > avoidTop
  )

  if (hasViewportY && clampedY < bottomAnchorDipY + trayClearanceDip && overlapsTray(x, clampedY)) {
    const sideY = clampY(Math.round(avoidTop + Math.max(0, (avoidBottom - avoidTop - height) / 2)))
    const rightX = Math.round(avoidRight + MECHANIC_CARD_BUTTON_GAP_DIP)
    const leftX = Math.round(avoidLeft - width - MECHANIC_CARD_BUTTON_GAP_DIP)
    const topX = clampX(Math.round(cardDip.x + (cardDip.width - width) / 2))
    const topY = Math.round(cardDip.y - height - MECHANIC_CARD_BUTTON_GAP_DIP)

    if ((!hasViewportX || rightX <= maxX) && !overlapsTray(rightX, sideY)) {
      x = rightX
      y = sideY
    } else if ((!hasViewportX || leftX >= minX) && !overlapsTray(leftX, sideY)) {
      x = leftX
      y = sideY
    } else if (topY >= minY && !overlapsTray(topX, topY)) {
      x = topX
      y = topY
    } else {
      y = clampedY
    }
  } else {
    y = clampedY
  }

  return { x, y, width, height }
}

export function shouldUpdateOverlayBounds(
  currentBounds,
  nextBounds,
  deadzoneDip = MECHANIC_CARD_MOVE_DEADZONE_DIP,
  { ignoreSize = false } = {}
) {
  if (!nextBounds) return false
  if (!currentBounds) return true
  const dx = Math.abs(Math.round(nextBounds.x) - Math.round(currentBounds.x))
  const dy = Math.abs(Math.round(nextBounds.y) - Math.round(currentBounds.y))
  if (dx >= deadzoneDip || dy >= deadzoneDip) return true
  if (ignoreSize) return false
  const dw = Math.abs(Math.round(nextBounds.width) - Math.round(currentBounds.width))
  const dh = Math.abs(Math.round(nextBounds.height) - Math.round(currentBounds.height))
  return dw > 0 || dh > 0
}

export class MechanicCardOverlayManager {
  constructor({
    BrowserWindowClass,
    screenApi,
    resolveGameBounds = () => null,
    installExternalLinkPolicy = () => {},
    platform = process.platform,
    maxSlots = MECHANIC_CARD_OVERLAY_MAX_SLOTS,
    buttonSize = MECHANIC_CARD_BUTTON_SIZE,
    moveDeadzoneDip = MECHANIC_CARD_MOVE_DEADZONE_DIP,
    readyFallbackMs = MECHANIC_CARD_READY_FALLBACK_MS,
    transientTargetTtlMs = MECHANIC_CARD_TRANSIENT_TARGET_TTL_MS,
    clickGuardMs = MECHANIC_CARD_CLICK_GUARD_MS,
    now = () => Date.now()
  } = {}) {
    this.BrowserWindowClass = BrowserWindowClass
    this.screenApi = screenApi
    this.resolveGameBounds = resolveGameBounds
    this.installExternalLinkPolicy = installExternalLinkPolicy
    this.platform = platform
    this.maxSlots = Math.max(1, Math.min(MECHANIC_CARD_OVERLAY_MAX_SLOTS, Number(maxSlots) || MECHANIC_CARD_OVERLAY_MAX_SLOTS))
    this.buttonSize = {
      width: Math.round(Number(buttonSize?.width || MECHANIC_CARD_BUTTON_SIZE.width)),
      height: Math.round(Number(buttonSize?.height || MECHANIC_CARD_BUTTON_SIZE.height))
    }
    this.moveDeadzoneDip = Math.max(1, Number(moveDeadzoneDip) || MECHANIC_CARD_MOVE_DEADZONE_DIP)
    this.readyFallbackMs = Math.max(0, Number(readyFallbackMs ?? MECHANIC_CARD_READY_FALLBACK_MS) || 0)
    this.transientTargetTtlMs = Math.max(0, Number(transientTargetTtlMs ?? MECHANIC_CARD_TRANSIENT_TARGET_TTL_MS) || 0)
    this.clickGuardMs = Math.max(0, Math.min(300, Number(clickGuardMs ?? MECHANIC_CARD_CLICK_GUARD_MS) || 0))
    this.now = typeof now === 'function' ? now : () => Date.now()

    this.enabled = false
    this.gameForeground = true
    this.rolling = false
    this.activeRollingSlot = null
    this.lastWindowBounds = null
    this.slots = Array.from({ length: this.maxSlots }, (_, idx) => ({
      slotIndex: idx,
      title: SLOT_TITLES[idx] || `${WINDOW_TITLES.MECHANIC_CARD_OVERLAY_0} ${idx + 1}`,
      window: null,
      rendererReady: false,
      readyFallbackTimer: null,
      visible: false,
      bounds: null,
      appliedBounds: null,
      trackId: null,
      card: null,
      lastTrackId: null,
      lastCard: null,
      lastCardAt: 0,
      clickGuardUntil: 0,
      guardRevision: 0,
      snapshot: null
    }))
  }

  _getCursorDipPoint() {
    if (typeof this.screenApi?.getCursorScreenPoint !== 'function') return null
    try {
      const point = this.screenApi.getCursorScreenPoint()
      const x = finiteNumber(point?.x)
      const y = finiteNumber(point?.y)
      if (x === null || y === null) return null
      return { x, y }
    } catch {
      return null
    }
  }

  _isCursorNearSlot(slot, cursorDip) {
    if (!slot || !slot.visible || !cursorDip) return false
    const { x: cx, y: cy } = cursorDip
    const b = slot.appliedBounds || slot.bounds
    if (b) {
      const pad = MECHANIC_CARD_CURSOR_BUTTON_PAD_DIP
      if (cx >= b.x - pad && cx <= b.x + b.width + pad && cy >= b.y - pad && cy <= b.y + b.height + pad) {
        return true
      }
    }
    const card = slot.card
    if (!card) return false
    const cardDip = toDipRect(card.cardScreenRegion, this.screenApi, this.platform)
    const trayDip = toDipRect(card.trayScreenRegion, this.screenApi, this.platform)
    if (!cardDip && !trayDip) return false
    const left = Math.min(cardDip ? cardDip.x : Infinity, trayDip ? trayDip.x : Infinity)
    const top = Math.min(cardDip ? cardDip.y : Infinity, trayDip ? trayDip.y : Infinity)
    const right = Math.max(
      cardDip ? (cardDip.x + cardDip.width) : -Infinity,
      trayDip ? (trayDip.x + trayDip.width) : -Infinity
    )
    let bottom = Math.max(
      cardDip ? (cardDip.y + cardDip.height) : -Infinity,
      trayDip ? (trayDip.y + trayDip.height) : -Infinity
    )
    if (b) {
      bottom = Math.max(bottom, b.y + b.height)
    }
    const pad = MECHANIC_CARD_CURSOR_CARD_PAD_DIP
    return cx >= left - pad && cx <= right + pad && cy >= top - pad && cy <= bottom + pad
  }

  isSlotClickGuarded(slotIndex) {
    if (this.rolling) return false
    const slot = Number.isInteger(slotIndex) ? this.slots[slotIndex] : this.slots[0]
    if (!slot || this.clickGuardMs <= 0) return false
    return this.now() < Number(slot.clickGuardUntil || 0)
  }

  _clearReadyFallbackTimer(slot) {
    if (!slot?.readyFallbackTimer) return
    clearTimeout(slot.readyFallbackTimer)
    slot.readyFallbackTimer = null
  }

  _ensureSlotWindow(slotIndex) {
    const slot = this.slots[slotIndex]
    if (!slot) return null
    if (slot.window && !slot.window.isDestroyed()) return slot.window
    if (!this.BrowserWindowClass || !this.screenApi) {
      throw new Error('玩法洗词卡片按钮浮窗缺少 Electron 窗口依赖')
    }

    const initialBounds = slot.bounds || {
      x: 0,
      y: 0,
      width: this.buttonSize.width,
      height: this.buttonSize.height
    }
    const win = new this.BrowserWindowClass(createOverlayWindowOptions({
      ...initialBounds,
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
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH, {
        backgroundThrottling: false
      })
    }, { title: slot.title, platform: this.platform }))

    lockWindowTitle(win, slot.title)
    this.installExternalLinkPolicy?.(win.webContents, () => {})
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setFocusable?.(false)
    win.setContentProtection?.(true)
    // 注意：绝不调用 setIgnoreMouseEvents(true, { forward: true })，避免 Windows WH_MOUSE_LL 全局鼠标钩子卡顿。

    slot.window = win
    slot.rendererReady = false
    loadAppRoute(win, { hash: `/mechanic-card-overlay?slot=${slotIndex}` })

    win.webContents.on('did-start-loading', () => {
      if (slot.window === win) {
        this._clearReadyFallbackTimer(slot)
        slot.rendererReady = false
      }
    })
    // 以 Vue 渲染组件挂载后的 markRendererReady 握手为主就绪信号，仅在 did-finish-load 后启动超时兜底避免空白闪烁
    win.webContents.once('did-finish-load', () => {
      if (slot.window !== win || win.isDestroyed() || slot.rendererReady) return
      if (this.readyFallbackMs <= 0) return
      this._clearReadyFallbackTimer(slot)
      slot.readyFallbackTimer = setTimeout(() => {
        slot.readyFallbackTimer = null
        if (slot.window !== win || win.isDestroyed() || slot.rendererReady) return
        slot.rendererReady = true
        this._flushSlot(slot)
      }, this.readyFallbackMs)
      slot.readyFallbackTimer.unref?.()
    })
    win.on('closed', () => {
      if (slot.window === win) {
        this._clearReadyFallbackTimer(slot)
        slot.window = null
        slot.rendererReady = false
        slot.visible = false
        slot.appliedBounds = null
      }
    })
    return win
  }

  _flushSlot(slot) {
    if (!slot) return false
    const win = slot.window
    if (!win || win.isDestroyed()) return false
    if (!slot.visible || !slot.snapshot) {
      if (win.isVisible()) win.hide()
      return false
    }
    if (!slot.rendererReady || win.webContents.isLoadingMainFrame?.()) return false
    const wasVisible = Boolean(win.isVisible())
    if (!wasVisible) {
      if (slot.snapshot.mode === 'idle' && this.clickGuardMs > 0) {
        slot.clickGuardUntil = Math.max(slot.clickGuardUntil, this.now() + this.clickGuardMs)
      }
      if (this.platform === 'win32' && slot.bounds) {
        // Electron/Chromium 在 Windows 上对 focusable:false 窗口执行 hide()->showInactive() 后，
        // 子窗口 Chrome_RenderWidgetHostHWND 会保持隐藏，导致点击落在 Chrome_WidgetWin_1 上触发
        // WM_MOUSEACTIVATE=MA_NOACTIVATEANDEAT(4) 吞掉左键按下；隐藏态预宽 1 DIP、showInactive 后
        // 立刻落回目标 bounds 触发可见态 WM_SIZE，即可可靠恢复子窗口显隐且零焦点抢占。
        win.setBounds({ ...slot.bounds, width: slot.bounds.width + 1 }, false)
        win.webContents.send(MECHANIC_CARD_OVERLAY_STATE_CHANNEL, structuredClone(slot.snapshot))
        win.showInactive()
        win.setBounds(slot.bounds, false)
        slot.appliedBounds = { ...slot.bounds }
        return true
      }
      if (slot.bounds) {
        win.setBounds(slot.bounds, false)
        slot.appliedBounds = { ...slot.bounds }
      }
      win.webContents.send(MECHANIC_CARD_OVERLAY_STATE_CHANNEL, structuredClone(slot.snapshot))
      win.showInactive()
      return true
    }

    if (slot.bounds) {
      // 以最近一次下发的逻辑 bounds 作为基线，避免 Windows 高分屏（如 4K 175% DPI）下
      // win.getBounds() 返回 OS 钳制尺寸（121×37 vs 120×34）导致每帧误触发 setBounds。
      const referenceBounds = slot.appliedBounds || (typeof win.getBounds === 'function' ? win.getBounds() : null)
      const shouldResizeOrMove = shouldUpdateOverlayBounds(
        referenceBounds,
        slot.bounds,
        this.moveDeadzoneDip,
        { ignoreSize: !slot.appliedBounds }
      )
      if (shouldResizeOrMove) {
        win.setBounds(slot.bounds, false)
        slot.appliedBounds = { ...slot.bounds }
        if (slot.snapshot.mode === 'idle' && this.clickGuardMs > 0) {
          slot.clickGuardUntil = Math.max(slot.clickGuardUntil, this.now() + this.clickGuardMs)
        }
      }
    }
    win.webContents.send(MECHANIC_CARD_OVERLAY_STATE_CHANNEL, structuredClone(slot.snapshot))
    return true
  }

  _hideSlot(slot, { clearCard = false, preserveRecentCard = false } = {}) {
    if (!slot) return
    slot.visible = false
    slot.snapshot = null
    slot.clickGuardUntil = 0
    if (clearCard) {
      slot.trackId = null
      slot.card = null
      if (!preserveRecentCard) {
        slot.lastTrackId = null
        slot.lastCard = null
        slot.lastCardAt = 0
      }
    }
    if (slot.window && !slot.window.isDestroyed() && slot.window.isVisible()) {
      slot.window.hide()
    }
  }

  _showSlot(slot, { bounds, snapshot, card, trackId, freezeBounds = false }) {
    if (!slot || !bounds || !snapshot) return false
    const wasVisible = slot.visible
    const shouldMove = !freezeBounds && (!wasVisible || shouldUpdateOverlayBounds(slot.bounds, bounds, this.moveDeadzoneDip))
    if (shouldMove) {
      slot.bounds = { ...bounds }
    }
    if (snapshot.mode === 'idle' && this.clickGuardMs > 0 && (!wasVisible || shouldMove)) {
      slot.clickGuardUntil = this.now() + this.clickGuardMs
      slot.guardRevision += 1
    } else if (snapshot.mode === 'running') {
      slot.clickGuardUntil = 0
    }
    slot.visible = true
    if (card !== undefined) {
      slot.card = card
      if (card) {
        slot.lastCard = card
        slot.lastCardAt = this.now()
      }
    }
    if (trackId !== undefined) {
      slot.trackId = trackId
      if (trackId !== null) {
        slot.lastTrackId = trackId
      }
    }
    slot.snapshot = {
      ...snapshot,
      slotIndex: slot.slotIndex,
      visible: true,
      clickGuardMs: snapshot.mode === 'idle' ? this.clickGuardMs : 0,
      guardRevision: slot.guardRevision
    }
    this._ensureSlotWindow(slot.slotIndex)
    return this._flushSlot(slot)
  }

  setEnabled(nextEnabled) {
    this.enabled = Boolean(nextEnabled)
    if (!this.enabled) {
      this.hideAll({ clearCards: true })
    }
  }

  setGameForeground(isForeground) {
    this.gameForeground = Boolean(isForeground)
    if (!this.gameForeground) {
      this.hideAll({ clearCards: true })
    }
  }

  markRendererReady(sender = null, slotIndex = null) {
    let target = null
    if (Number.isInteger(slotIndex)) {
      const candidate = this.slots[slotIndex] || null
      if (!candidate || !candidate.window || candidate.window.isDestroyed()) return null
      if (sender && candidate.window.webContents !== sender) return null
      target = candidate
    } else if (sender) {
      target = this.slots.find(slot => slot.window && !slot.window.isDestroyed() && slot.window.webContents === sender) || null
    }
    if (!target) return null
    this._clearReadyFallbackTimer(target)
    target.rendererReady = true
    this._flushSlot(target)
    return target.snapshot ? structuredClone(target.snapshot) : null
  }

  updateDetectedCards({ cards = [], windowBounds = null, foreground = true } = {}) {
    if (windowBounds) this.lastWindowBounds = windowBounds
    if (!this.enabled || !this.gameForeground) {
      this.hideAll({ clearCards: true })
      return
    }
    // 洗词进行中由 setRollingState 独占管理按钮状态与位置，避免后台旧消息覆盖
    if (this.rolling) return

    if (!foreground) {
      this.hideAll({ clearCards: true, preserveRecentCard: false })
      return
    }
    const cursorDip = this._getCursorDipPoint()
    if (!Array.isArray(cards) || cards.length === 0) {
      // 游戏仍在前台时，若鼠标正靠近某槽位按钮或卡片区域则冻结其显示与位置；其余槽位隐藏并保留短暂点击锚点缓存。
      for (const slot of this.slots) {
        if (this._isCursorNearSlot(slot, cursorDip)) {
          continue
        }
        this._hideSlot(slot, { clearCard: true, preserveRecentCard: true })
      }
      return
    }

    const effectiveBounds = windowBounds || this.lastWindowBounds || this.resolveGameBounds?.() || null
    const incoming = cards.slice(0, this.maxSlots)
    const assignments = new Map() // slotIndex -> card
    const unassignedCards = []

    // 1. 优先复用已有相同 trackId 的 slot，避免同屏双卡闪烁互换
    for (const card of incoming) {
      const tid = card?.trackId ?? null
      const matchedSlot = tid !== null
        ? this.slots.find(slot => slot.trackId === tid && !assignments.has(slot.slotIndex))
        : null
      if (matchedSlot) {
        assignments.set(matchedSlot.slotIndex, card)
      } else {
        unassignedCards.push(card)
      }
    }

    // 2. 其余新卡优先分配未被鼠标冻结的空闲 slot
    for (const card of unassignedCards) {
      const freeSlot = this.slots.find(slot => !assignments.has(slot.slotIndex) && !this._isCursorNearSlot(slot, cursorDip))
        || this.slots.find(slot => !assignments.has(slot.slotIndex))
      if (!freeSlot) break
      assignments.set(freeSlot.slotIndex, card)
    }

    for (const slot of this.slots) {
      const card = assignments.get(slot.slotIndex)
      const cursorFrozen = this._isCursorNearSlot(slot, cursorDip)
      if (!card) {
        if (cursorFrozen) continue
        this._hideSlot(slot, { clearCard: true, preserveRecentCard: true })
        continue
      }
      const dipBounds = computeCardButtonDipBounds(card, effectiveBounds, this.screenApi, this.platform, this.buttonSize)
      if (!dipBounds) {
        if (cursorFrozen) continue
        this._hideSlot(slot, { clearCard: true, preserveRecentCard: true })
        continue
      }
      this._showSlot(slot, {
        bounds: cursorFrozen && slot.bounds ? slot.bounds : dipBounds,
        card: cursorFrozen && slot.card ? slot.card : structuredClone(card),
        trackId: cursorFrozen && slot.trackId !== null ? slot.trackId : (card.trackId ?? null),
        freezeBounds: cursorFrozen,
        snapshot: {
          mode: 'idle',
          operations: 0,
          trackId: cursorFrozen && slot.trackId !== null ? slot.trackId : (card.trackId ?? null),
          rarity: card.rarity || slot.card?.rarity || 'normal'
        }
      })
    }
  }

  _resolveSlotForRoll({ activeSlotIndex = null, anchor = null, cardScreenRegion = null } = {}) {
    if (Number.isInteger(activeSlotIndex) && this.slots[activeSlotIndex]) {
      return this.slots[activeSlotIndex]
    }
    if (Number.isInteger(this.activeRollingSlot) && this.slots[this.activeRollingSlot]) {
      return this.slots[this.activeRollingSlot]
    }
    const targetPoint = anchor || (cardScreenRegion
      ? {
          x: Number(cardScreenRegion.left || 0) + Number(cardScreenRegion.width || 0) / 2,
          y: Number(cardScreenRegion.top || 0) + Number(cardScreenRegion.height || 0) / 2
        }
      : null)
    if (targetPoint) {
      let best = null
      let bestDist = Infinity
      for (const slot of this.slots) {
        const ref = slot.card?.anchor
        if (!ref) continue
        const dist = Math.hypot(Number(ref.x) - Number(targetPoint.x), Number(ref.y) - Number(targetPoint.y))
        if (dist < bestDist) {
          bestDist = dist
          best = slot
        }
      }
      if (best) return best
    }
    return this.slots.find(slot => slot.visible) || this.slots[0] || null
  }

  setRollingState({
    running = false,
    operations = 0,
    activeSlotIndex = null,
    anchor = null,
    cardScreenRegion = null,
    trayScreenRegion = null,
    currencyBottomScreenY = null,
    windowBounds = null,
    autoTriggered = false,
    hideImmediately = false
  } = {}) {
    if (windowBounds) this.lastWindowBounds = windowBounds
    if (running) {
      this.rolling = true
      if (!this.enabled || !this.gameForeground) {
        this.hideAll({ clearCards: false })
        return
      }
      const hasTargetHint = (
        Number.isInteger(activeSlotIndex)
        || Number.isInteger(this.activeRollingSlot)
        || Boolean(anchor)
        || Boolean(cardScreenRegion)
      )
      if (!hasTargetHint) {
        // 双卡同屏通过快捷键启动且尚未拿到锚点或真实卡片框时，先隐藏待命按钮等待首帧 progress，避免误绑 slot 0 瞬移
        this.hideAll({ clearCards: false })
        return
      }
      const targetSlot = this._resolveSlotForRoll({ activeSlotIndex, anchor, cardScreenRegion })
      if (!targetSlot) return
      this.activeRollingSlot = targetSlot.slotIndex

      // 洗词期间暂时隐藏另一张未洗卡片的按钮，防止误触
      for (const slot of this.slots) {
        if (slot.slotIndex !== targetSlot.slotIndex) {
          this._hideSlot(slot, { clearCard: false })
        }
      }

      const effectiveBounds = windowBounds || this.lastWindowBounds || this.resolveGameBounds?.() || null
      const liveCard = cardScreenRegion
        ? {
            ...(targetSlot.card || {}),
            cardScreenRegion,
            trayScreenRegion: trayScreenRegion || targetSlot.card?.trayScreenRegion || null,
            currencyBottomScreenY: currencyBottomScreenY ?? targetSlot.card?.currencyBottomScreenY ?? null,
            anchor: anchor || targetSlot.card?.anchor || {
              x: Math.round(Number(cardScreenRegion.left || 0) + Number(cardScreenRegion.width || 0) / 2),
              y: Math.round(Number(cardScreenRegion.top || 0) + Number(cardScreenRegion.height || 0) / 2)
            }
          }
        : targetSlot.card

      const nextBounds = liveCard
        ? computeCardButtonDipBounds(liveCard, effectiveBounds, this.screenApi, this.platform, this.buttonSize)
        : targetSlot.bounds

      if (!nextBounds) return
      this._showSlot(targetSlot, {
        bounds: nextBounds,
        card: liveCard || targetSlot.card,
        trackId: targetSlot.trackId,
        snapshot: {
          mode: 'running',
          operations: Math.max(0, Number(operations || 0) || 0),
          trackId: targetSlot.trackId,
          rarity: liveCard?.rarity || 'normal'
        }
      })
      return
    }

    // 停机 / 洗词结束
    const prevSlotIdx = this.activeRollingSlot
    this.rolling = false
    this.activeRollingSlot = null

    if (autoTriggered || hideImmediately || !this.enabled || !this.gameForeground) {
      this.hideAll({ clearCards: true })
      return
    }

    // 正常达标或手动停机（未自动开启）：当前卡片按钮立即切回待命态，方便看一眼不满意继续洗
    if (Number.isInteger(prevSlotIdx) && this.slots[prevSlotIdx]?.visible && this.slots[prevSlotIdx]?.bounds) {
      const slot = this.slots[prevSlotIdx]
      this._showSlot(slot, {
        bounds: slot.bounds,
        card: slot.card,
        trackId: slot.trackId,
        snapshot: {
          mode: 'idle',
          operations: 0,
          trackId: slot.trackId,
          rarity: slot.card?.rarity || 'normal'
        }
      })
    }
  }

  getSlotActionTarget(slotIndex) {
    const slot = Number.isInteger(slotIndex) ? this.slots[slotIndex] : this.slots[0]
    if (!slot) return null
    const recentValid = Boolean(
      !slot.card
      && this.enabled
      && this.gameForeground
      && slot.lastCard
      && this.transientTargetTtlMs > 0
      && (this.now() - slot.lastCardAt) <= this.transientTargetTtlMs
    )
    const effectiveCard = slot.card || (recentValid ? slot.lastCard : null)
    const effectiveTrackId = slot.card ? slot.trackId : (recentValid ? slot.lastTrackId : null)
    return {
      slotIndex: slot.slotIndex,
      running: this.rolling,
      visible: slot.visible,
      trackId: effectiveTrackId,
      anchor: effectiveCard?.anchor ? { ...effectiveCard.anchor } : null,
      cardScreenRegion: effectiveCard?.cardScreenRegion ? { ...effectiveCard.cardScreenRegion } : null,
      trayScreenRegion: effectiveCard?.trayScreenRegion ? { ...effectiveCard.trayScreenRegion } : null,
      currencyBottomScreenY: effectiveCard?.currencyBottomScreenY ?? null
    }
  }

  hideAll({ clearCards = false, preserveRecentCard = false } = {}) {
    for (const slot of this.slots) {
      this._hideSlot(slot, { clearCard: clearCards, preserveRecentCard })
    }
  }

  close() {
    this.enabled = false
    this.rolling = false
    this.activeRollingSlot = null
    for (const slot of this.slots) {
      this._clearReadyFallbackTimer(slot)
      slot.visible = false
      slot.snapshot = null
      slot.bounds = null
      slot.appliedBounds = null
      slot.trackId = null
      slot.card = null
      slot.lastTrackId = null
      slot.lastCard = null
      slot.lastCardAt = 0
      slot.clickGuardUntil = 0
      slot.guardRevision = 0
      slot.rendererReady = false
      const win = slot.window
      slot.window = null
      if (win && !win.isDestroyed()) {
        win.close()
      }
    }
  }
}
