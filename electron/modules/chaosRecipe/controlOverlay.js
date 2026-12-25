import { app, BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CHAOS_CONTROL_DIP_SIZE,
  CHAOS_CONTROL_MAX_DIP_SIZE,
  normalizeControlDipSize,
  normalizeControlOffset,
  placeControlInDip
} from './controlOverlayPosition.js'
import {
  CHAOS_GRID_LAYOUT_LABELS,
  missingCalibrationKeys
} from './layout.js'
import {
  buildVendorRecipeOptions,
  SINGLE_RECIPE_IDS,
  VENDOR_RECIPE_IDS
} from './engine.js'
import { createLoadAwarePublisher } from '../window/loadAwarePublisher.js'
import {
  OverlayDragPassthroughController,
  OverlayDragSession,
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects
} from '../window/overlayDrag.js'
import { installExternalLinkPolicy } from '../window/externalLinks.js'
import { setWindowVisibilityImmediately } from '../window/transitions.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../window/createAppWindow.js'
import { normalizeAutomationTiming } from '../../../shared/operationDelay.js'
import { formatJunfengButtonLabel } from '../junfeng/progress.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))

export class ChaosRecipeControlOverlay {
  constructor({ getMainWindow, interfaceDetection, automationLock }) {
    this.getMainWindow = getMainWindow
    this.interfaceDetection = interfaceDetection
    this.automationLock = automationLock
    this.service = null
    this.stashPickup = null
    this.junfeng = null
    this.window = null
    this.windowLoaded = false
    this.dragSession = new OverlayDragSession()
    this.dragMoved = false
    this.statePublisher = createLoadAwarePublisher()
    this.contentSize = { ...CHAOS_CONTROL_DIP_SIZE }
    this.appliedBounds = null
    this.lastPublishedStateKey = ''
    this.interactiveRects = []
    this.passthrough = typeof OverlayDragPassthroughController === 'function'
      ? new OverlayDragPassthroughController({
          getWindow: () => this.window,
          getCursorPoint: () => screen.getCursorScreenPoint(),
          isPointInHandle: (point, bounds) => isPointInInteractiveRects(point, bounds, this.interactiveRects),
          onInteractiveChange: (interactive, window) => {
            window.webContents?.send?.('chaos-recipe-control-hover', Boolean(interactive))
          }
        })
      : null
    this.enabled = false
    this.runtime = {
      league: '',
      selectedTabIds: [],
      includeIdentified: false,
      activeRecipeId: 'chaos',
      selectedItemIds: [],
      selectedItemIdsByRecipe: {},
      targetSetCount: 1,
      calibration: { root: null, folder: null },
      templates: {},
      matchThreshold: 0.8,
      ...normalizeAutomationTiming(),
      controlOverlayOffset: null
    }
    this.detection = interfaceDetection?.getState?.() || {}
    this.disposeDetection = interfaceDetection?.subscribe((state) => {
      this.detection = state
      this.sync()
    })
    this.disposeAutomationLock = automationLock?.subscribe(() => this.sync())
  }

  canUsePassthrough(window = this.window) {
    return Boolean(
      this.passthrough &&
      window &&
      !window.isDestroyed() &&
      typeof window.setIgnoreMouseEvents === 'function' &&
      typeof screen?.getCursorScreenPoint === 'function'
    )
  }

  setInteractiveRects(senderId, rects) {
    if (!this.window || this.window.isDestroyed() || this.window.webContents.id !== senderId) return false
    const next = typeof normalizeInteractiveRects === 'function' ? normalizeInteractiveRects(rects) : []
    const unchanged = typeof interactiveRectsEqual === 'function' && interactiveRectsEqual(this.interactiveRects, next)
    if (unchanged) return false
    this.interactiveRects = next
    if (this.canUsePassthrough() && this.window.isVisible()) {
      const prevIgnoring = this.passthrough.ignoring
      this.passthrough.sync()
      if (prevIgnoring === false && this.passthrough.ignoring === false) {
        this.window.webContents?.send?.('chaos-recipe-control-hover', true)
      }
    }
    return true
  }

  attachService(service) {
    this.service = service
    this.sync()
  }

  attachStashPickup(manager) {
    this.stashPickup = manager
    this.sync()
  }

  attachJunfeng(manager) {
    this.junfeng = manager
    this.sync()
  }

  setCalibration(calibration = null) {
    if (!calibration || typeof calibration !== 'object') return this.getState()
    const nextCalibration = {
      root: calibration.root ? structuredClone(calibration.root) : null,
      folder: calibration.folder ? structuredClone(calibration.folder) : null
    }
    this.runtime = {
      ...this.runtime,
      calibration: nextCalibration,
      stashGridCalibration: structuredClone(nextCalibration)
    }
    this.sync()
    return this.getState()
  }

  setDetectionConfig({ templates, matchThreshold } = {}) {
    const patch = {}
    if (templates && typeof templates === 'object') {
      patch.templates = structuredClone(templates)
    }
    const parsedThreshold = Number(matchThreshold)
    if (Number.isFinite(parsedThreshold)) {
      patch.matchThreshold = Math.min(1, Math.max(0.1, parsedThreshold))
    }
    if (!Object.keys(patch).length) return this.getState()
    this.runtime = {
      ...this.runtime,
      ...patch
    }
    this.sync()
    return this.getState()
  }

  setRuntime(runtime = {}) {
    const dragOffset = this.dragSession.active ? this.runtime.controlOverlayOffset : undefined
    this.enabled = Boolean(runtime.enabled)
    const incomingCalibration = Object.hasOwn(runtime, 'calibration')
      ? runtime.calibration
      : (Object.hasOwn(runtime, 'stashGridCalibration') ? runtime.stashGridCalibration : this.runtime.calibration)
    const fallbackCalibration = runtime.stashGridCalibration
    const mergedCalibration = incomingCalibration && typeof incomingCalibration === 'object'
      ? {
          root: incomingCalibration.root ?? fallbackCalibration?.root ?? null,
          folder: incomingCalibration.folder ?? fallbackCalibration?.folder ?? null
        }
      : this.runtime.calibration
    this.runtime = {
      ...this.runtime,
      ...structuredClone(runtime),
      calibration: mergedCalibration ? structuredClone(mergedCalibration) : { root: null, folder: null },
      selectedTabIds: Array.isArray(runtime.selectedTabIds) ? runtime.selectedTabIds.map(String) : this.runtime.selectedTabIds,
      controlOverlayOffset: Object.hasOwn(runtime, 'controlOverlayOffset')
        ? normalizeControlOffset(runtime.controlOverlayOffset)
        : this.runtime.controlOverlayOffset
    }
    if (this.dragSession.active) this.runtime.controlOverlayOffset = dragOffset
    this.sync()
    return this.getState()
  }

  computeState() {
    const auth = this.service?.getAuthStatus?.() || {}
    const snapshot = this.service?.snapshot
    const automation = this.service?.automation?.getStatus?.() || { status: 'idle' }
    const selected = this.runtime.selectedTabIds.length > 0
    const canRefresh = Boolean(auth.authenticated && this.runtime.league && selected)
    const missingCalibrations = missingCalibrationKeys(snapshot?.tabs, this.runtime.calibration)
    const calibrated = missingCalibrations.length === 0
    const activeRecipeId = this.runtime.activeRecipeId || 'chaos'
    const recipe = snapshot?.recipes?.[activeRecipeId] || (activeRecipeId === 'chaos' ? snapshot : null)
    const recipeLabel = recipe?.label || '混沌石'
    const isSingle = recipe?.kind === 'single'
    const groupedSelectedIds = this.runtime.selectedItemIdsByRecipe?.[activeRecipeId]
    const selectedIds = new Set((Array.isArray(groupedSelectedIds)
      ? groupedSelectedIds
      : this.runtime.selectedItemIds || []).map(String))
    const availableCount = isSingle
      ? (recipe?.candidates || []).filter((item) => selectedIds.has(String(item.id))).length
      : Math.max(0, Number(recipe?.fullSetCount) || 0)
    const fullSetCount = isSingle ? 0 : availableCount
    const missingCalibrationMessage = missingCalibrations.length
      ? `缺少${missingCalibrations.map((key) => CHAOS_GRID_LAYOUT_LABELS[key]).join('、')}校准`
      : ''
    const lock = this.automationLock?.getState?.() || { locked: false, owner: '' }
    const occupiedByOther = lock.locked && lock.owner !== '混沌配方取件'
    const running = automation.status === 'running'
    const paused = automation.status === 'paused'
    const previewActive = this.service?.overlay?.getState?.()?.status === 'preview'
    const automationActive = running || paused
    const canStartPreview = Boolean(availableCount && calibrated)
    const canPreview = Boolean(!automationActive && !occupiedByOther && (previewActive || canStartPreview))
    let actionLabel = '取出配方'
    if (running) actionLabel = '停止取件'
    else if (paused) actionLabel = '继续取件'
    let actionReason = ''
    if (!running && !paused) {
      if (occupiedByOther) actionReason = `${lock.owner}正在运行`
      else if (!canPreview) actionReason = !snapshot
        ? '请先刷新仓库'
          : !availableCount
            ? (isSingle ? `当前没有选中的${recipeLabel}物品` : `当前没有${recipeLabel}完整套装`)
          : missingCalibrationMessage
    }
    const refreshReason = canRefresh ? '' : (!auth.authenticated ? '国服账号未认证' : '请先选择赛季和仓库页')
    const previewReason = automationActive
      ? '自动取件期间由取件流程管理高亮'
      : occupiedByOther
        ? `${lock.owner}正在运行`
        : canPreview
          ? ''
          : !snapshot
            ? '请先刷新仓库'
            : !availableCount
              ? (isSingle ? `当前没有选中的${recipeLabel}物品` : `当前${recipeLabel}套装为 0`)
              : missingCalibrationMessage
    const refreshLabel = canRefresh ? '刷新仓库' : (!auth.authenticated ? '账号未认证' : '未选择仓库')
    const previewLabel = previewActive
      ? '取消高亮'
      : canPreview
        ? '预览高亮'
        : availableCount && !calibrated
          ? '需要校准'
          : snapshot
            ? (isSingle ? '暂无物品' : '暂无套装')
            : '先刷新仓库'
    if (!running && !paused && actionReason) {
      actionLabel = availableCount && !calibrated ? '需要校准' : (snapshot ? '无法取件' : '先刷新仓库')
    }
    const inventoryFull = paused && automation.code === 'INVENTORY_FULL'
    const canSelectRecipe = Boolean(snapshot && !automationActive && !previewActive && !occupiedByOther)
    const recipeSelectionReason = automationActive
      ? '取件进行中，不能切换配方'
      : previewActive
        ? '请先取消预览高亮'
        : occupiedByOther
          ? `${lock.owner}正在运行`
          : snapshot
            ? ''
            : '请先刷新仓库'
    const recipeOptions = buildVendorRecipeOptions(snapshot, this.runtime.selectedItemIdsByRecipe)
    const statusMessage = running
      ? `正在取件：${automation.completedItems || 0}/${automation.totalItems || 0}`
      : inventoryFull
        ? '背包空间不足，请清空背包后继续'
      : paused && automation.tabName
        ? `请切换到“${automation.tabName}”后继续`
        : refreshReason || (snapshot
            ? `${recipeLabel}${isSingle ? ` ${availableCount} 件` : ` ${availableCount} 套`} · ${previewReason || actionReason || '操作已就绪'}`
            : previewReason || actionReason)
    const stashPickupEnabled = Boolean(this.stashPickup?.runtime?.enabled)
    const stashPickupAutomation = this.stashPickup?.getStatus?.() || { status: 'idle' }
    const stashPickupRunning = stashPickupAutomation.status === 'running'
    const stashPickupOccupied = lock.locked && lock.owner !== '仓库自动取件'
    const canStashPickup = Boolean(stashPickupEnabled && this.detection.foreground &&
      (stashPickupRunning || (this.detection.ready && !stashPickupOccupied)))
    const junfengReady = Boolean(this.detection.junfengReady)
    const junfengEnabled = Boolean(this.junfeng?.runtime?.enabled)
    const junfengAutomation = this.junfeng?.getStatus?.() || { status: 'idle' }
    const junfengRunning = junfengAutomation.status === 'running'
    const rewardDetected = junfengRunning || (junfengEnabled && !stashPickupRunning && !running && !paused && Boolean(this.detection.rewardDetected))
    const junfengOccupied = lock.locked && lock.owner !== '君锋镇取出高亮'
    const junfengAvailability = this.junfeng?.getAvailability?.() || { ready: false, reason: '君锋镇模块未配置' }
    const canJunfeng = Boolean(junfengEnabled && this.detection.foreground &&
      (junfengRunning || (junfengReady && junfengAvailability.ready && !junfengOccupied)))
    const normalVisible = Boolean((this.enabled || stashPickupEnabled) &&
      (this.detection.ready || stashPickupRunning || running || paused))
    const junfengVisible = Boolean(junfengEnabled && rewardDetected)
    const junfengReason = junfengRunning
      ? '取件进行中，可按 End 紧急停止'
      : junfengOccupied
      ? `${lock.owner}正在运行`
      : !junfengReady
        ? '奖励与背包界面未就绪'
        : !junfengAvailability.ready
          ? junfengAvailability.reason
        : junfengAutomation.status === 'stopped' && junfengAutomation.reason
          ? `君锋镇取件已停止：${junfengAutomation.reason}`
        : ''
    return {
      visible: Boolean((rewardDetected ? junfengVisible : normalVisible) && this.detection.foreground && this.detection.gameBounds),
      enabled: this.enabled || stashPickupEnabled || junfengEnabled,
      recipeEnabled: this.enabled,
      stashPickupEnabled,
      stashPickupRunning,
      canStashPickup,
      stashPickupReason: stashPickupRunning ? '' : stashPickupOccupied ? `${lock.owner}正在运行` : !this.detection.ready ? '仓库与背包未就绪' : '',
      stashPickupLabel: stashPickupRunning ? '取出中' : '取出物品',
      stashPickupAutomation,
      rewardDetected,
      junfengEnabled,
      junfengReady,
      junfengRunning,
      canJunfeng,
      junfengReason,
      junfengButtonLabel: !junfengRunning && junfengAvailability.reason === '模型准备中'
        ? '模型准备中' : formatJunfengButtonLabel(junfengAutomation),
      junfengAutomation,
      ready: Boolean(this.detection.ready),
      foreground: Boolean(this.detection.foreground),
      refreshing: false,
      activeRecipeId,
      recipeLabel,
      recipeOptions,
      canSelectRecipe,
      recipeSelectionReason,
      isSingle,
      availableCount,
      fullSetCount,
      canRefresh,
      refreshReason,
      refreshLabel,
      canPreview,
      previewReason,
      previewLabel,
      previewActive,
      canRun: Boolean((running || paused) || (canPreview && !occupiedByOther)),
      actionLabel,
      actionReason,
      statusMessage: this.enabled ? statusMessage : '',
      automation,
      message: inventoryFull
        ? '背包空间不足，请清空背包后继续'
        : automation.status === 'paused' && automation.tabName
          ? `请切换到“${automation.tabName}”`
        : '',
      offset: normalizeControlOffset(this.runtime.controlOverlayOffset)
    }
  }

  createWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window
    this.window = new BrowserWindow(createOverlayWindowOptions({
      width: this.contentSize.width,
      height: this.contentSize.height,
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: path.resolve(moduleDir, '../../overlayPreload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true
      }
    }, { title: WINDOW_TITLES.CHAOS_RECIPE_CONTROL_OVERLAY }))
    const createdWindow = this.window
    lockWindowTitle(createdWindow, WINDOW_TITLES.CHAOS_RECIPE_CONTROL_OVERLAY)
    installExternalLinkPolicy(createdWindow.webContents, () => {})
    this.windowLoaded = false
    this.appliedBounds = null
    this.lastPublishedStateKey = ''
    createdWindow.setAlwaysOnTop(true, 'screen-saver')
    createdWindow.setContentProtection?.(true)
    createdWindow.on('close', () => {
      this.passthrough?.stop()
      this.finishDrag()
    })
    createdWindow.on('closed', () => {
      this.passthrough?.stop()
      this.finishDrag()
      this.interactiveRects = []
      this.appliedBounds = null
      this.lastPublishedStateKey = ''
      if (this.window === createdWindow) { this.window = null; this.windowLoaded = false }
    })
    createdWindow.webContents.on('render-process-gone', () => {
      this.passthrough?.stop()
      this.finishDrag()
    })
    createdWindow.webContents.once('did-finish-load', () => {
      if (this.window === createdWindow && !createdWindow.isDestroyed()) {
        this.windowLoaded = true
        this.lastPublishedStateKey = ''
        this.sync()
      }
    })
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    const loadPromise = process.env.NODE_ENV === 'development' && devServerUrl
      ? createdWindow.loadURL(`${devServerUrl}#/chaos-recipe-control-overlay`)
      : createdWindow.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), {
          hash: '/chaos-recipe-control-overlay'
        })
    void Promise.resolve(loadPromise).catch(() => {
      if (!createdWindow.isDestroyed()) createdWindow.destroy()
      if (this.window === createdWindow) { this.window = null; this.windowLoaded = false }
    })
    return createdWindow
  }

  showWindow(window = this.window) {
    if (!window || window.isDestroyed()) return
    // 先在隐藏态预同步穿透属性，避免 showInactive 后再改写 WS_EX_TRANSPARENT 引发 DWM 二次重绘闪烁
    if (this.canUsePassthrough(window)) this.passthrough.sync()
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(window, true, app?.commandLine)
    } else {
      window.setAlwaysOnTop?.(true, 'screen-saver')
      window.showInactive()
    }
  }

  hideWindow(window = this.window) {
    if (!window || window.isDestroyed()) return
    if (typeof setWindowVisibilityImmediately === 'function') {
      setWindowVisibilityImmediately(window, false, app?.commandLine)
    } else {
      window.hide()
    }
  }

  sync() {
    const started = performance.now()
    const state = this.computeState()
    if (!state.enabled) {
      this.close()
      return state
    }
    const existingWindow = this.window && !this.window.isDestroyed() ? this.window : null
    if (!existingWindow && !state.visible) {
      this.lastPerformanceRewardDetected = state.rewardDetected
      return state
    }
    const window = existingWindow || this.createWindow()
    const placement = this.applyPosition()
    if (placement && this.dragSession.active && this.dragMoved) {
      this.runtime.controlOverlayOffset = placement.offset
    }
    const payload = {
      ...state,
      offset: normalizeControlOffset(this.runtime.controlOverlayOffset)
    }
    const payloadKey = JSON.stringify(payload)
    if (payloadKey !== this.lastPublishedStateKey) {
      this.statePublisher.publish(window.webContents, () => {
        if (!window.isDestroyed()) {
          this.lastPublishedStateKey = payloadKey
          window.webContents.send('chaos-recipe-control-state', payload)
        }
      })
    }
    const loading = !this.windowLoaded && typeof window.webContents?.isLoadingMainFrame === 'function' && window.webContents.isLoadingMainFrame()
    if (state.visible && placement) {
      if (!loading && !window.isVisible()) {
        this.showWindow(window)
      }
      if (!loading && this.canUsePassthrough(window)) this.passthrough.start()
    } else {
      this.passthrough?.stop()
      this.finishDrag()
      if (window.isVisible()) this.hideWindow(window)
    }
    if (!app.isPackaged && (state.rewardDetected !== this.lastPerformanceRewardDetected || performance.now() - started >= 16)) {
      console.debug('[君锋镇性能]', { phase: 'overlay-sync', rewardDetected: state.rewardDetected,
        durationMs: performance.now() - started })
    }
    this.lastPerformanceRewardDetected = state.rewardDetected
    return state
  }

  applyPosition(offset = this.runtime.controlOverlayOffset) {
    if (!this.window || this.window.isDestroyed()) return null
    const displays = typeof screen?.getAllDisplays === 'function'
      ? screen.getAllDisplays().map((display) => ({
          ...display,
          primary: display.id === screen.getPrimaryDisplay?.()?.id
        }))
      : null
    const placement = placeControlInDip(
      this.detection.gameBounds,
      offset,
      process.platform === 'win32'
        ? {
            screenToDipPoint: (point) => screen.screenToDipPoint(point),
            dipToScreenPoint: (point) => screen.dipToScreenPoint(point),
            screenToDipRect: typeof screen.screenToDipRect === 'function' ? (rect) => screen.screenToDipRect(null, rect) : null,
            displays
          }
        : (displays ? { displays } : null),
      this.contentSize
    )
    if (placement) {
      const targetBounds = {
        x: placement.x,
        y: placement.y,
        width: placement.width,
        height: placement.height
      }
      // 以最近一次下发的逻辑 bounds 作为基线，避免 Windows 高分屏 getBounds() 1 DIP 舍入偏差导致每次 sync 重复 setBounds
      const reference = this.appliedBounds || this.window.getBounds()
      if (
        !this.appliedBounds ||
        reference.x !== targetBounds.x ||
        reference.y !== targetBounds.y ||
        reference.width !== targetBounds.width ||
        reference.height !== targetBounds.height
      ) {
        this.window.setBounds(targetBounds, false)
        this.appliedBounds = targetBounds
      }
    }
    return placement
  }

  getState() {
    return this.computeState()
  }

  selectRecipe(recipeId) {
    const nextRecipeId = String(recipeId || '')
    if (!VENDOR_RECIPE_IDS.includes(nextRecipeId)) throw new Error('不支持的商城配方')
    const state = this.computeState()
    if (!state.canSelectRecipe) throw new Error(state.recipeSelectionReason || '当前不能切换配方')
    this.runtime.activeRecipeId = nextRecipeId
    const selectedItemIds = SINGLE_RECIPE_IDS.includes(nextRecipeId)
      ? (this.service?.snapshot?.recipes?.[nextRecipeId]?.candidates || []).map((item) => String(item.id))
      : []
    this.runtime.selectedItemIds = [...selectedItemIds]
    this.runtime.selectedItemIdsByRecipe = {
      ...this.runtime.selectedItemIdsByRecipe,
      [nextRecipeId]: selectedItemIds
    }
    return this.sync()
  }

  resizeToContent(size) {
    const maxSize = typeof CHAOS_CONTROL_MAX_DIP_SIZE === 'object' ? CHAOS_CONTROL_MAX_DIP_SIZE : CHAOS_CONTROL_DIP_SIZE
    const next = normalizeControlDipSize(size, maxSize)
    if (next.width === this.contentSize.width && next.height === this.contentSize.height) return next
    this.contentSize = next
    this.sync()
    return next
  }

  moveToDip(x, y) {
    if (!this.window || this.window.isDestroyed() || !this.detection.gameBounds) return null
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    const current = this.appliedBounds || this.window.getBounds()
    if (current.x === Math.round(x) && current.y === Math.round(y)) return null
    const physical = process.platform === 'win32'
      ? screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) })
      : { x: Math.round(x), y: Math.round(y) }
    const placement = this.applyPosition({
      x: physical.x - this.detection.gameBounds.left,
      y: physical.y - this.detection.gameBounds.top
    })
    if (!placement || (current.x === placement.x && current.y === placement.y)) return null
    this.runtime.controlOverlayOffset = placement.offset
    this.dragMoved = true
    return this.runtime.controlOverlayOffset
  }

  handleDrag(senderId, point = {}) {
    if (!this.window || this.window.isDestroyed() || this.window.webContents.id !== senderId) return
    if (point.phase === 'start') {
      if (!this.dragSession.active) {
        this.dragMoved = false
        if (this.dragSession.begin(senderId, point, this.appliedBounds || this.window.getBounds()) && this.canUsePassthrough()) {
          this.passthrough.setDragging(true)
        }
      }
      return
    }
    if (point.phase !== 'move' && point.phase !== 'end') return
    // 结束消息可不带坐标（取消、捕获丢失或旧客户端）。
    if (typeof point.screenX === 'number' && typeof point.screenY === 'number') {
      const target = this.dragSession.move(senderId, point)
      if (target) this.moveToDip(target.x, target.y)
    }
    if (point.phase === 'end' && this.dragSession.active?.senderId === senderId) this.finishDrag()
  }

  finishDrag() {
    const session = this.dragSession.active
    if (!session) return
    this.dragSession.end(session.senderId)
    if (this.canUsePassthrough()) this.passthrough.setDragging(false)
    const moved = this.dragMoved
    this.dragMoved = false
    if (!moved) return
    const mainWindow = this.getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chaos-recipe-control-offset', this.runtime.controlOverlayOffset)
    }
    return this.runtime.controlOverlayOffset
  }

  close() {
    this.passthrough?.stop()
    this.finishDrag()
    this.statePublisher.dispose()
    if (this.window && !this.window.isDestroyed()) this.window.close()
    this.window = null
    this.windowLoaded = false
    this.interactiveRects = []
    this.appliedBounds = null
    this.lastPublishedStateKey = ''
    this.contentSize = { ...CHAOS_CONTROL_DIP_SIZE }
  }

  cleanup() {
    this.disposeDetection?.()
    this.disposeAutomationLock?.()
    this.close()
  }
}
