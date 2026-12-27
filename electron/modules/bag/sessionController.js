/**
 * Purpose: 背包自动化与双界面检测运行时会话控制器，收敛全部模块状态、入库 Worker/子进程与批量扫描编排。
 * Inputs: Electron app/nativeImage/screen 及 python/window/fileWatcher/shared 服务依赖。
 * Outputs: 可实例化的 BagRuntimeController 类，供薄 IPC 绑定层直接委派。
 */
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { spawnOperationProcess, getElevatedAutomation } from '../elevatedAutomation/index.js'
import {
  BagSessionController as BagStateMachine,
  buildStashRunSnapshot,
  createEventLineParser
} from './orchestrator.js'
import { BagStashWorkerManager } from './stashWorker.js'
import { BagSpeedProfileStore, buildBagEnvironmentKey } from './speedProfileStore.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { createBagOverlaySnapshot } from './overlayState.js'
import { savePngAtomically, assertBagTemplateTarget, isLegacySharedTemplatePath } from './templateCapture.js'
import { createStashStatisticsBatch } from './stashStatistics.js'
import { stopPythonProcess } from '../python/process.js'
import { createTailBuffer } from '../python/pythonEventProcess.js'
import { buildLocalMediaUrl } from '../window/localMediaProtocol.js'
import { expandSearchRegion, getDisplayPhysicalBounds } from '../window/coordinates.js'
import { getGameClientPhysicalBounds } from '../system/gameDpi.js'
import { estimatePanelTitleRegions } from '../../../shared/poeHudGeometry.js'
import { OverlayDragSession } from '../window/overlayDrag.js'
import { getBagOverlayDragBounds } from '../window/bagOverlay.js'
import { validateTemplateCaptureEnvironment } from '../../../shared/bagConfig.js'
import {
  normalizeAutomationTiming,
  normalizeOperationDelay,
  pythonAutomationTiming
} from '../../../shared/operationDelay.js'
import { normalizeEmptySlotThreshold, normalizeInventoryRegion } from '../../../shared/inventorySettings.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { resolveSlotHighlightWeightsPath } from '../stashPickup/slotHighlightWeights.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const CAPTURE_GAME_BOUNDS_PROBE_TIMEOUT_MS = 1200

function raceWithTimeout(promise, timeoutMs) {
  let timer = null
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([
    Promise.resolve(promise).catch(() => null),
    timeoutPromise
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

const TEMPLATE_RUNTIME_KEYS = Object.freeze({
  stashTitle: { path: 'stash_title', region: 'stash_region', captureBounds: 'stash_capture_game_bounds' },
  inventoryTitle: { path: 'inventory_title', region: 'inventory_region', captureBounds: 'inventory_capture_game_bounds' },
  junfengRewardTitle: { path: 'junfeng_reward_title', region: 'junfeng_reward_region', captureBounds: 'junfeng_reward_capture_game_bounds' },
  allflameReceiverTitle: { path: 'allflame_receiver_title', region: 'allflame_receiver_region', captureBounds: 'allflame_receiver_capture_game_bounds' },
  bestiaryBookmarkTitle: { path: 'bestiary_bookmark_title', region: 'bestiary_bookmark_region', captureBounds: 'bestiary_bookmark_capture_game_bounds' },
  faustusMerchantTitle: { path: 'faustus_merchant_title', region: 'faustus_merchant_region', captureBounds: 'faustus_merchant_capture_game_bounds' }
})

function normalizeOptionalGameBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const left = Number(bounds.left ?? bounds.x)
  const top = Number(bounds.top ?? bounds.y)
  const right = bounds.right !== undefined ? Number(bounds.right) : left + Number(bounds.width)
  const bottom = bounds.bottom !== undefined ? Number(bounds.bottom) : top + Number(bounds.height)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const width = Math.round(right - left)
  const height = Math.round(bottom - top)
  if (width <= 0 || height <= 0) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  return { left: normLeft, top: normTop, right: normLeft + width, bottom: normTop + height, width, height }
}

function buildRuntimeTemplatesPayload(templates = {}) {
  const stashCaptureBounds = normalizeOptionalGameBounds(templates?.stashCapture?.gameBounds)
  const inventoryCaptureBounds = normalizeOptionalGameBounds(templates?.inventoryCapture?.gameBounds)
  const junfengCaptureBounds = normalizeOptionalGameBounds(templates?.junfengRewardCapture?.gameBounds)
  const allflameCaptureBounds = normalizeOptionalGameBounds(templates?.allflameReceiverCapture?.gameBounds)
  const bestiaryCaptureBounds = normalizeOptionalGameBounds(templates?.bestiaryBookmarkCapture?.gameBounds)
  const faustusCaptureBounds = normalizeOptionalGameBounds(templates?.faustusMerchantCapture?.gameBounds)
  return {
    stash_title: String(templates?.stashTitle || ''),
    inventory_title: String(templates?.inventoryTitle || ''),
    junfeng_reward_title: String(templates?.junfengRewardTitle || ''),
    allflame_receiver_title: String(templates?.allflameReceiverTitle || ''),
    bestiary_bookmark_title: String(templates?.bestiaryBookmarkTitle || ''),
    faustus_merchant_title: String(templates?.faustusMerchantTitle || ''),
    stash_region: templates?.stashRegion || {},
    inventory_region: templates?.inventoryRegion || {},
    junfeng_reward_region: templates?.junfengRewardRegion || {},
    allflame_receiver_region: templates?.allflameReceiverRegion || {},
    bestiary_bookmark_region: templates?.bestiaryBookmarkRegion || {},
    faustus_merchant_region: templates?.faustusMerchantRegion || {},
    ...(stashCaptureBounds ? { stash_capture_game_bounds: stashCaptureBounds } : {}),
    ...(inventoryCaptureBounds ? { inventory_capture_game_bounds: inventoryCaptureBounds } : {}),
    ...(junfengCaptureBounds ? { junfeng_reward_capture_game_bounds: junfengCaptureBounds } : {}),
    ...(allflameCaptureBounds ? { allflame_receiver_capture_game_bounds: allflameCaptureBounds } : {}),
    ...(bestiaryCaptureBounds ? { bestiary_bookmark_capture_game_bounds: bestiaryCaptureBounds } : {}),
    ...(faustusCaptureBounds ? { faustus_merchant_capture_game_bounds: faustusCaptureBounds } : {})
  }
}

const TEMPLATE_LABELS = Object.freeze({
  stashTitle: '仓库标题模板',
  inventoryTitle: '背包标题模板',
  junfengRewardTitle: '君锋镇奖励标题模板',
  allflameReceiverTitle: '永火接收舱标题模板',
  bestiaryBookmarkTitle: '猎魔笔记识别模板',
  faustusMerchantTitle: '商人面板识别模板'
})

function emptyDetectionState() {
  return {
    ready: false,
    stashReady: false,
    allflameReceiverReady: false,
    foreground: null
  }
}

export function bagActiveTargets(config = {}) {
  const targets = ['inventory']
  if (config.module_enabled ?? config.moduleEnabled) targets.push('stash')
  if (config.allflame_receiver_enabled ?? config.allflameReceiverEnabled) targets.push('allflame_receiver')
  return targets
}

export function detectionFingerprint(config = {}) {
  return JSON.stringify({
    module_enabled: Boolean(config?.module_enabled),
    allflame_receiver_enabled: Boolean(config?.allflame_receiver_enabled),
    active_targets: bagActiveTargets(config),
    templates: config?.templates || {},
    match_threshold: Number(config?.match_threshold ?? 0.8)
  })
}

export function resolveNormalizedInventoryRegion(region) {
  const direct = normalizeInventoryRegion(region)
  if (direct) return direct
  if (!region || typeof region !== 'object') return null
  const x = Number(region.x)
  const y = Number(region.y)
  const width = Number(region.width)
  const height = Number(region.height)
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  return normalizeInventoryRegion({ left: x, top: y, right: x + width, bottom: y + height })
}

export function buildBagRuntimeConfigPayload(config = {}) {
  const rawInventory = { ...(config.inventory || {}) }
  const normalizedRegion = resolveNormalizedInventoryRegion(rawInventory.region)
  if (normalizedRegion) rawInventory.region = normalizedRegion
  else delete rawInventory.region
  return {
    module_enabled: Boolean(config.moduleEnabled),
    allflame_receiver_enabled: Boolean(config.allflameReceiverEnabled),
    active_targets: bagActiveTargets(config),
    force_unique_stash: Boolean(config.forceUniqueStash),
    visual_occupancy_enabled: Boolean(config.visualOccupancyEnabled ?? config.visual_occupancy_enabled),
    speed_mode: config.speedMode === 'fixed' ? 'fixed' : 'adaptive',
    templates: buildRuntimeTemplatesPayload(config.templates),
    match_threshold: Number(config.matchThreshold ?? 0.8),
    inventory: {
      ...rawInventory,
      emptySlotThreshold: normalizeEmptySlotThreshold(config.inventory?.emptySlotThreshold),
      layout: config.inventory?.layout || {}
    },
    blacklist: Array.isArray(config.blacklist) ? config.blacklist : [],
    ...pythonAutomationTiming(config)
  }
}

export function validateBagConfigIssue(config) {
  const normalEnabled = Boolean(config?.module_enabled)
  const allflameReceiverEnabled = Boolean(config?.allflame_receiver_enabled)
  if (!normalEnabled && !allflameReceiverEnabled) {
    return { error: '请先启用一种入库功能', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: '', configurationIssues: [] }
  }
  const issues = []
  if (normalEnabled && !config?.templates?.stash_title) {
    issues.push({ message: '请先配置仓库标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.stash-title' })
  }
  if (allflameReceiverEnabled && !config?.templates?.allflame_receiver_title) {
    issues.push({ message: '请先配置永火接收舱标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.allflame-receiver-title' })
  }
  if (!config?.templates?.inventory_title) {
    issues.push({ message: '请先配置背包标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.inventory-title' })
  }
  if (!config.inventory?.startPos || !config.inventory?.slotSize) {
    issues.push({ message: '背包网格配置不完整', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'inventory.grid' })
  }
  if (issues.length > 0) {
    return {
      error: issues.map(item => item.message).join('；'),
      failureCode: issues[0].failureCode,
      configurationIssueId: issues[0].configurationIssueId,
      configurationIssues: issues
    }
  }
  return { error: '', failureCode: '', configurationIssueId: '', configurationIssues: [] }
}

function stopChild(child) {
  if (!child || child.killed) return Promise.resolve(true)
  return stopPythonProcess(child, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true }).catch(() => false)
}

function writeConfig(fileWatcher, name, config) {
  return writeTempJsonSync(fileWatcher, name, config)
}

function bindCommonProcessLogging(child, label) {
  const stderrBuffer = createTailBuffer()
  const diagnostics = {
    get stderr() {
      return stderrBuffer.toString()
    },
    spawnError: ''
  }
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (data) => {
    stderrBuffer.append(data)
    console.error(`[${label}]`, String(data).trim())
  })
  child.on('error', (error) => {
    diagnostics.spawnError = error.message
    console.error(`[${label}] 进程错误:`, error)
  })
  return diagnostics
}

export class BagRuntimeController {
  constructor({ app, nativeImage, screen }) {
    this.app = app
    this.nativeImage = nativeImage
    this.screen = screen

    this.stashProcess = null
    this.stashWorker = null
    this.stashWorkerRunActive = false
    this.stashRunToken = 0
    this.activePython = null
    this.stashWarmupPending = null
    this.stashWarmupTargetElevated = null
    this.stashWorkerRecoveryTimer = null
    this.stashWorkerRecoveryAttempts = 0
    this.localizationWarmupTimer = null
    this.pendingElevatedUpgrade = false
    this.elevatedAutomation = null
    this.boundElevatedBroker = null
    this.disposeElevatedConnected = null
    this.speedProfileStore = null
    this.batchScanProcess = null
    this.batchScanPreparationToken = null
    this.batchScanStopRequests = new WeakMap()
    this.latestConfig = null
    this.getMainWindowRef = null
    this.bagWindowApi = null
    this.interfaceDetection = null
    this.automationLock = null
    this.loadingFeedback = null
    this.mechanicFeedbackOverlay = null
    this.mapTracker = null
    this.featureUsage = null
    this.onboardingTelemetry = null
    this.localizationRuntime = null
    this.activeTemplateDir = ''
    this.disposeDetectionState = null
    this.moduleRunning = false
    this.bagConfigRevision = 0
    this.latestDetectionState = emptyDetectionState()
    this.session = new BagStateMachine()
    this.bagOverlayDrag = new OverlayDragSession()
    this.pendingTitle = null
    this.templateSizeCache = new Map()
  }

  bindDependencies({ window, shared = {} }) {
    this.getMainWindowRef = window.getMainWindow
    this.bagWindowApi = window
    this.interfaceDetection = shared.interfaceDetection
    this.automationLock = shared.automationLock
    this.loadingFeedback = shared.loadingFeedback
    this.mechanicFeedbackOverlay = shared.mechanicFeedbackOverlay || null
    this.mapTracker = shared.mapTracker
    this.featureUsage = shared.featureUsage || null
    this.onboardingTelemetry = shared.onboardingTelemetry || null
    this.localizationRuntime = shared.localizationRuntime || null
    this.elevatedAutomation = shared.elevatedAutomation || null
    this.activeTemplateDir = shared.templateDir || ''
    this.bindElevatedBrokerListener(this.resolveElevatedBroker())
    this.disposeDetectionState?.()
    this.disposeDetectionState = this.interfaceDetection?.subscribe((state) => {
      if (!this.moduleRunning) return
      this.applyDetectionState(state)
      if (!state.running && !state.reloading && state.reason) {
        this.send('bag-detection-stopped', {
          reason: state.reason,
          exitCode: Number.isFinite(state.exitCode) ? state.exitCode : null,
          failureCode: state.failureCode || '',
          configurationIssueId: state.configurationIssueId || ''
        })
      }
    })
  }

  recordStashFeatureUsage() {
    try {
      const isAllflameOnly = Boolean(
        this.latestConfig?.allflame_receiver_enabled &&
        this.latestDetectionState?.allflameReceiverReady &&
        !(this.latestConfig?.module_enabled && (this.latestDetectionState?.stashReady ?? this.latestDetectionState?.ready))
      )
      this.featureUsage?.record?.({ featureId: isAllflameOnly ? 'legacy_league' : 'bag_auto_stash' })
    } catch {
      // 功能统计失败不影响背包入库主流程
    }
  }

  send(channel, payload = {}) {
    const mainWindow = this.getMainWindowRef?.()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
  }

  isMainWindowSender(event) {
    const mainWindow = this.getMainWindowRef?.()
    return Boolean(mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents)
  }

  currentOverlaySnapshot() {
    const normalEnabled = Boolean(this.latestConfig?.module_enabled)
    const allflameReceiverEnabled = Boolean(this.latestConfig?.allflame_receiver_enabled)
    return createBagOverlaySnapshot({
      moduleEnabled: this.moduleRunning && (normalEnabled || allflameReceiverEnabled),
      normalEnabled,
      allflameReceiverEnabled,
      stashReady: Boolean(this.latestDetectionState.stashReady ?? this.latestDetectionState.ready),
      allflameReceiverReady: Boolean(this.latestDetectionState.allflameReceiverReady),
      ready: this.session.ready,
      foreground: this.session.foreground,
      stashing: this.session.stashing
    })
  }

  syncBagOverlay() {
    if (!this.bagWindowApi) return
    if (!this.moduleRunning || (!this.latestConfig?.module_enabled && !this.latestConfig?.allflame_receiver_enabled)) {
      this.bagWindowApi.closeBagStashOverlayWindow()
      return
    }
    this.bagWindowApi.updateBagStashOverlay(this.currentOverlaySnapshot(), {
      gameBounds: this.latestDetectionState?.gameBounds || null
    })
  }

  getSpeedProfileStore() {
    if (!this.speedProfileStore) {
      let profilePath = ''
      try {
        profilePath = path.join(this.app.getPath('userData'), 'bag-speed-profiles.json')
      } catch {
        /* 单元测试环境未初始化 userData 时退回内存模式 */
        profilePath = ''
      }
      if (profilePath && sharedAutomationSpeedProfileService?.getStore) {
        this.speedProfileStore = sharedAutomationSpeedProfileService.getStore()
      } else {
        this.speedProfileStore = new BagSpeedProfileStore({ filePath: profilePath })
      }
    }
    return this.speedProfileStore
  }

  currentDisplays() {
    return this.screen.getAllDisplays().map((display) => {
      const physicalBounds = getDisplayPhysicalBounds(
        display,
        process.platform,
        (point) => this.screen.dipToScreenPoint(point)
      )
      return {
        id: String(display.id),
        scaleFactor: display.scaleFactor,
        physicalSize: { width: physicalBounds.width, height: physicalBounds.height },
        physicalBounds
      }
    })
  }

  resolveCurrentEnvironmentKey() {
    let displays = []
    try {
      displays = this.currentDisplays()
    } catch {
      /* 屏幕枚举不可用时回退默认环境键 */
      displays = []
    }
    const startPos = this.latestConfig?.inventory?.startPos
    const region = this.latestConfig?.inventory?.region
    const gameBounds = this.latestDetectionState?.gameBounds || null
    let matchedDisplay = null
    let anchor = null
    if (startPos && Number.isFinite(Number(startPos.x)) && Number.isFinite(Number(startPos.y))
        && !(Number(startPos.x) === 0 && Number(startPos.y) === 0)) {
      anchor = { x: Number(startPos.x), y: Number(startPos.y) }
      matchedDisplay = displays.find((d) => {
        const b = d.physicalBounds
        return b && startPos.x >= b.x && startPos.x < b.x + b.width && startPos.y >= b.y && startPos.y < b.y + b.height
      }) || null
    } else if (region && Number.isFinite(Number(region.left)) && Number.isFinite(Number(region.right))
        && Number.isFinite(Number(region.top)) && Number.isFinite(Number(region.bottom))) {
      anchor = {
        x: Math.round((Number(region.left) + Number(region.right)) / 2),
        y: Math.round((Number(region.top) + Number(region.bottom)) / 2)
      }
      matchedDisplay = displays.find((d) => {
        const b = d.physicalBounds
        return b && anchor.x >= b.x && anchor.x < b.x + b.width && anchor.y >= b.y && anchor.y < b.y + b.height
      }) || null
    } else if (gameBounds && Number.isFinite(Number(gameBounds.x)) && Number.isFinite(Number(gameBounds.y))
        && Number(gameBounds.width) > 0 && Number(gameBounds.height) > 0) {
      anchor = {
        x: Math.round(Number(gameBounds.x) + Number(gameBounds.width) / 2),
        y: Math.round(Number(gameBounds.y) + Number(gameBounds.height) / 2)
      }
      matchedDisplay = displays.find((d) => {
        const b = d.physicalBounds
        return b && anchor.x >= b.x && anchor.x < b.x + b.width && anchor.y >= b.y && anchor.y < b.y + b.height
      }) || null
    }
    const display = matchedDisplay || displays[0] || null
    const envKey = buildBagEnvironmentKey({ display, gameBounds })
    sharedAutomationSpeedProfileService?.rememberAnchor?.({
      point: anchor,
      region,
      gameBounds,
      baseEnvironmentKey: envKey
    })
    return envKey
  }

  resolveElevatedBroker() {
    return this.elevatedAutomation || getElevatedAutomation?.() || null
  }

  bindElevatedBrokerListener(broker = this.resolveElevatedBroker()) {
    if (broker === this.boundElevatedBroker) return
    this.disposeElevatedConnected?.()
    this.disposeElevatedConnected = null
    this.boundElevatedBroker = broker || null
    if (!broker || typeof broker.on !== 'function') return
    const onConnected = () => {
      this.handleElevatedHostConnected()
    }
    broker.on('connected', onConnected)
    this.disposeElevatedConnected = () => {
      broker.removeListener?.('connected', onConnected)
      broker.off?.('connected', onConnected)
    }
  }

  isStashInProgress() {
    return Boolean(this.stashProcess || this.stashWorkerRunActive || this.stashWorker?.hasActiveRun?.())
  }

  handleElevatedHostConnected() {
    if (process.platform !== 'win32') return
    if (!this.moduleRunning || !this.activePython) return
    const broker = this.resolveElevatedBroker()
    if (broker?.currentElevatedCache === true) return
    if (this.isStashInProgress()) {
      this.pendingElevatedUpgrade = true
      return
    }
    this.pendingElevatedUpgrade = false
    this.clearStashWorkerRecovery({ resetAttempts: true })
    const worker = this.stashWorker
    if (worker && (worker.isAlive() || worker.isWarming)) {
      if (worker.isElevated === true || worker.intendedElevated === true) {
        return
      }
      this.disposeStashWorker()
      this.stashWarmupPending = null
      this.stashWarmupTargetElevated = null
    }
    void this.scheduleStashWorkerWarmup(this.activePython, { forceElevated: true })
  }

  flushPendingElevatedUpgrade() {
    if (!this.pendingElevatedUpgrade) return
    this.pendingElevatedUpgrade = false
    this.handleElevatedHostConnected()
  }

  canWarmupStashWorkerSilently() {
    if (process.platform !== 'win32') return true
    const broker = this.resolveElevatedBroker()
    if (!broker) return true
    if (broker.currentElevatedCache === true) return true
    if (broker.hasActiveConnection?.() || broker.isConnected?.()) return true
    if (broker.hasStandardGameElevationCache?.()) return true
    return false
  }

  /**
   * 零 UAC 静默预热可行性探测：
   * 仅当确认无需提权（非 Windows、助手已提权、目标游戏为普通权限或未启动）或提权宿主已连接时返回 true；
   * 绝不会在此路径触发 Windows UAC 提权弹窗。
   */
  async canWarmupStashWorkerSilentlyAsync(python) {
    if (this.canWarmupStashWorkerSilently()) return true
    if (process.platform !== 'win32') return true
    const broker = this.resolveElevatedBroker()
    if (!broker) return true
    if (typeof broker.shouldUseElevatedHost !== 'function') return false
    let pythonPath = ''
    try {
      pythonPath = (await this.resolveBagPythonPath(python, ['mss', 'numpy', 'pyperclip', 'pynput']))
        || python?.detectPythonPath?.()
        || ''
    } catch {
      pythonPath = python?.detectPythonPath?.() || ''
    }
    if (!pythonPath) return false
    try {
      const needElevated = await broker.shouldUseElevatedHost({ pythonPath })
      return needElevated === false || Boolean(broker.hasActiveConnection?.() || broker.isConnected?.())
    } catch {
      return false
    }
  }

  scheduleStashWorkerWarmup(python = this.activePython, { forceElevated = false } = {}) {
    if (!python || !this.moduleRunning) return Promise.resolve(false)
    const broker = this.resolveElevatedBroker()
    const selfElevated = broker?.currentElevatedCache === true
    const hostConnected = Boolean(broker?.hasActiveConnection?.() || broker?.isConnected?.())
    const wantElevated = process.platform === 'win32' && !selfElevated && Boolean(forceElevated || hostConnected)

    if (this.stashWorker?.isReady?.()) {
      if (wantElevated && this.stashWorker.isElevated === false) {
        this.disposeStashWorker()
      } else {
        return Promise.resolve(true)
      }
    }
    if (this.stashWarmupPending) {
      if (wantElevated && this.stashWarmupTargetElevated === false) {
        this.disposeStashWorker()
        this.stashWarmupPending = null
        this.stashWarmupTargetElevated = null
      } else {
        return this.stashWarmupPending
      }
    }

    this.stashWarmupTargetElevated = wantElevated
    const task = (async () => {
      const allowed = await this.canWarmupStashWorkerSilentlyAsync(python)
      if (!allowed || !this.moduleRunning) return false
      const latestBroker = this.resolveElevatedBroker()
      const latestConnected = Boolean(latestBroker?.hasActiveConnection?.() || latestBroker?.isConnected?.())
      const latestSelfElevated = latestBroker?.currentElevatedCache === true
      const effectiveElevated = process.platform === 'win32' && !latestSelfElevated && latestConnected
      if (effectiveElevated && this.stashWorker && (this.stashWorker.isAlive() || this.stashWorker.isWarming)
        && this.stashWorker.isElevated === false && this.stashWorker.intendedElevated !== true) {
        this.disposeStashWorker()
      }
      await this.ensureStashWorker(python).warmup({ intendedElevated: effectiveElevated })
      const ready = Boolean(this.stashWorker?.isReady?.())
      if (ready) this.clearStashWorkerRecovery({ resetAttempts: true })
      return ready
    })().catch(() => false).finally(() => {
      if (this.stashWarmupPending === task) {
        this.stashWarmupPending = null
        this.stashWarmupTargetElevated = null
      }
    })
    this.stashWarmupPending = task
    return task
  }

  clearStashWorkerRecovery({ resetAttempts = false } = {}) {
    if (this.stashWorkerRecoveryTimer) {
      clearTimeout(this.stashWorkerRecoveryTimer)
      this.stashWorkerRecoveryTimer = null
    }
    if (resetAttempts) this.stashWorkerRecoveryAttempts = 0
  }

  scheduleStashWorkerRecovery({ baseDelayMs = 1000, maxAttempts = 3 } = {}) {
    if (!this.moduleRunning || !this.activePython) return false
    if (this.isStashInProgress()) return false
    if (this.stashWorkerRecoveryTimer) return true
    if (this.stashWorkerRecoveryAttempts >= maxAttempts) return false
    if (!this.canWarmupStashWorkerSilently()) return false
    const delayMs = Math.max(0, Number(baseDelayMs) || 1000) * (2 ** this.stashWorkerRecoveryAttempts)
    this.stashWorkerRecoveryAttempts += 1
    const timer = setTimeout(() => {
      if (this.stashWorkerRecoveryTimer === timer) this.stashWorkerRecoveryTimer = null
      if (!this.moduleRunning || !this.activePython || this.isStashInProgress()) return
      void this.scheduleStashWorkerWarmup(this.activePython)
    }, delayMs)
    timer.unref?.()
    this.stashWorkerRecoveryTimer = timer
    return true
  }

  prewarmBagOverlay() {
    if (!this.bagWindowApi || !this.moduleRunning) return
    if (!this.latestConfig?.module_enabled && !this.latestConfig?.allflame_receiver_enabled) return
    try {
      this.bagWindowApi.createBagStashOverlayWindow?.(this.currentOverlaySnapshot(), {
        gameBounds: this.latestDetectionState?.gameBounds || null
      })
    } catch {
      // 预创建隐藏浮窗失败不阻断检测主流程
    }
  }

  clearLocalizationSnapshotWarmup() {
    if (this.localizationWarmupTimer) {
      clearTimeout(this.localizationWarmupTimer)
      this.localizationWarmupTimer = null
    }
  }

  scheduleLocalizationSnapshotWarmup({ delayMs = 120 } = {}) {
    if (!this.moduleRunning) return false
    const runtime = this.localizationRuntime
    if (!runtime || (typeof runtime.warmSnapshot !== 'function' && typeof runtime.snapshot !== 'function')) {
      return false
    }
    if (this.localizationWarmupTimer) return true
    const waitMs = Math.max(0, Number(delayMs) || 0)
    const timer = setTimeout(() => {
      if (this.localizationWarmupTimer === timer) this.localizationWarmupTimer = null
      if (!this.moduleRunning) return
      try {
        if (typeof runtime.warmSnapshot === 'function') runtime.warmSnapshot()
        else runtime.snapshot()
      } catch {
        // 后台预热国际服汉化快照失败不阻断检测主流程，真实入库时仍会兜底按需构建
      }
    }, waitMs)
    timer.unref?.()
    this.localizationWarmupTimer = timer
    return true
  }

  disposeStashWorker({ gracefulMs = 0 } = {}) {
    this.stashWorkerRunActive = false
    if (this.stashWorker) {
      this.stashWorker.dispose({ gracefulMs })
      this.stashWorker = null
    }
  }

  effectiveDetectionReady(state = this.latestDetectionState, config = this.latestConfig) {
    return Boolean(
      (config?.module_enabled && (state?.stashReady ?? state?.ready)) ||
      (config?.allflame_receiver_enabled && state?.allflameReceiverReady)
    )
  }

  applyDetectionState(state = {}) {
    const wasReady = Boolean(this.session.ready && this.session.foreground)
    const knownForeground = typeof state.foreground === 'boolean' ? state.foreground : null
    this.latestDetectionState = structuredClone({ ...state, foreground: knownForeground })
    this.session.setReady(this.effectiveDetectionReady(state), knownForeground === true)
    const nowReady = Boolean(this.session.ready && this.session.foreground)
    this.send('bag-detection-match', { matched: nowReady, ...state, foreground: knownForeground })
    this.syncBagOverlay()
    if (nowReady && this.moduleRunning && this.activePython) {
      if (!this.stashWorker?.isReady?.()) {
        void this.scheduleStashWorkerWarmup(this.activePython)
      } else if (!wasReady) {
        // 首次打开仓库+背包时顺手静默刷新权限缓存，保证随后的入库点击命中免激活快路径（零 UAC）。
        void this.canWarmupStashWorkerSilentlyAsync(this.activePython).catch(() => {})
      }
      if (!wasReady) {
        // 若云端规则刚热更清空了汉化快照缓存，在打开仓库+背包的瞬间提前后台预热，点击按钮时零阻塞。
        this.scheduleLocalizationSnapshotWarmup({ delayMs: 0 })
      }
    }
  }

  readCachedTemplateSize(templatePath) {
    if (!templatePath) return null
    try {
      const stat = fs.statSync(templatePath)
      const size = Number(stat.size)
      const mtimeMs = Math.trunc(stat.mtimeMs)
      const cached = this.templateSizeCache.get(templatePath)
      if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.dimensions
      const image = this.nativeImage.createFromPath(templatePath)
      if (image.isEmpty()) return null
      const dimensions = image.getSize()
      if (this.templateSizeCache.size > 64) this.templateSizeCache.clear()
      this.templateSizeCache.set(templatePath, { size, mtimeMs, dimensions })
      return dimensions
    } catch {
      /* 模板文件不存在或损坏时清除缓存并交由上层报尺寸不一致 */
      this.templateSizeCache.delete(templatePath)
      return null
    }
  }

  validateCaptureConfig(config) {
    const displays = this.currentDisplays()
    const warnings = []
    const normalEnabled = Boolean(config.moduleEnabled)
    const allflameReceiverEnabled = Boolean(config.allflameReceiverEnabled)
    const definitions = [['背包标题', 'inventoryTitle', 'inventoryRegion', 'inventoryCapture', 'template.inventory-title']]
    if (normalEnabled || !allflameReceiverEnabled) {
      definitions.unshift(['仓库标题', 'stashTitle', 'stashRegion', 'stashCapture', 'template.stash-title'])
    }
    if (allflameReceiverEnabled) {
      definitions.unshift(['永火接收舱标题', 'allflameReceiverTitle', 'allflameReceiverRegion', 'allflameReceiverCapture', 'template.allflame-receiver-title'])
    }
    let sharedTemplateDir = ''
    try {
      sharedTemplateDir = path.join(this.app.getPath('userData'), 'templates')
    } catch {
      /* 测试环境未初始化 userData 时跳过共享目录检测 */
      sharedTemplateDir = ''
    }
    const issues = []
    for (const [label, pathKey, regionKey, captureKey, configurationIssueId] of definitions) {
      const templatePath = String(config.templates?.[pathKey] || '')
      const legacyShared = isLegacySharedTemplatePath(templatePath, this.activeTemplateDir, sharedTemplateDir)
      const result = validateTemplateCaptureEnvironment(
        label,
        config.templates?.[pathKey],
        config.templates?.[regionKey],
        config.templates?.[captureKey],
        displays
      )
      if (result.error) {
        issues.push({ failureCode: 'TEMPLATE_INVALID', configurationIssueId, message: result.error })
        continue
      }
      if (result.warning) warnings.push(result.warning)
      const metadata = config.templates?.[captureKey]
      if (metadata) {
        const size = this.readCachedTemplateSize(templatePath)
        if (!size || size.width !== metadata.templateSize.width || size.height !== metadata.templateSize.height) {
          issues.push({
            failureCode: 'TEMPLATE_INVALID',
            configurationIssueId,
            message: legacyShared
              ? `${label}仍指向旧版共享模板且尺寸与采集记录不一致（可能已被另一服务器覆盖），请重新框选`
              : `${label}的模板尺寸与采集记录不一致，请重新框选`
          })
          continue
        }
      }
      if (legacyShared) {
        warnings.push(`${label}仍指向旧版共享模板目录，建议重新框选以隔离双服模板`)
      }
    }
    if (issues.length > 0) {
      return {
        error: issues.map(item => item.message).join('；'),
        warnings,
        failureCode: issues[0].failureCode,
        configurationIssueId: issues[0].configurationIssueId,
        configurationIssues: issues
      }
    }
    return { error: '', warnings }
  }

  resolveBagScriptPath() {
    const candidates = this.app.isPackaged
      ? [path.join(process.resourcesPath, 'bag_auto_stash_template.py')]
      : [
          path.resolve(moduleDir, '../../../src/assets/scripts/bag_auto_stash_template.py'),
          path.join(this.app.getAppPath(), 'src/assets/scripts/bag_auto_stash_template.py'),
          path.resolve(this.app.getAppPath(), '../src/assets/scripts/bag_auto_stash_template.py')
        ]
    const scriptPath = candidates.find((candidate) => fs.existsSync(candidate))
    if (!scriptPath) throw new Error(`模板脚本不存在，已检查: ${candidates.join('；')}`)
    return scriptPath
  }

  resolveEmptySlotWeightsPath() {
    return resolveSlotHighlightWeightsPath({
      isPackaged: this.app.isPackaged,
      resourcesPath: process.resourcesPath
    })
  }

  async resolveBagPythonPath(python, modules) {
    if (typeof python.resolvePythonRuntimeAsync === 'function') {
      const resolved = await python.resolvePythonRuntimeAsync(modules)
      if (resolved?.path) return resolved.path
    }
    return python.detectPythonPathWithModules?.(modules) || null
  }

  async spawnPython(python, mode, configPath, { forceElevated = false } = {}) {
    const requiredModules = mode === 'stash'
      ? (this.latestConfig?.visual_occupancy_enabled || this.latestConfig?.speed_mode === 'adaptive'
          ? ['mss', 'numpy', 'pyperclip', 'pynput']
          : ['pyperclip', 'pynput'])
      : (mode === 'scan' || mode === 'worker')
        ? ['mss', 'numpy', 'pyperclip', 'pynput']
        : ['cv2', 'mss', 'numpy', 'pyperclip', 'pynput']
    const pythonPath = (await this.resolveBagPythonPath(python, requiredModules)) ||
      python.detectPythonPath?.()
    if (!pythonPath) throw new Error('未找到Python可执行文件')
    const scriptPath = this.resolveBagScriptPath()
    const args = mode === 'worker'
      ? ['--mode', 'worker', ...(configPath ? ['--weights', configPath] : [])]
      : ['--mode', mode, '--config', configPath]
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
      ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
    }
    return spawnOperationProcess({
      operationId: 'bag.auto-stash',
      pythonPath,
      scriptPath,
      args,
      env,
      stdin: mode === 'worker' ? 'pipe' : 'ignore',
      ...(mode === 'worker' ? { resident: true } : {}),
      ...(forceElevated ? { forceElevated: true } : {}),
      fallbackSpawn: spawn
    })
  }

  ensureStashWorker(python) {
    if (!this.stashWorker) {
      this.stashWorker = new BagStashWorkerManager({
        spawnWorker: () => this.spawnPython(python, 'worker', this.resolveEmptySlotWeightsPath()),
        onLog: (line) => console.log('[自动入库]', line),
        onStderr: (data) => console.error('[自动入库]', String(data).trim()),
        onUnexpectedExit: () => {
          this.scheduleStashWorkerRecovery()
        }
      })
    }
    return this.stashWorker
  }

  stopBagStashAutomation(reason = 'user') {
    this.stashRunToken += 1
    const child = this.stashProcess
    const workerActive = Boolean(this.stashWorker?.hasActiveRun?.() || this.stashWorkerRunActive)
    const stopped = Boolean(child || workerActive)
    this.stashProcess = null
    this.stashWorkerRunActive = false
    if (workerActive) this.stashWorker?.cancelRun(reason)
    stopChild(child)
    this.session.finishStash()
    this.automationLock?.release('自动入库')
    this.syncBagOverlay()
    if (stopped) this.send('bag-stash-stopped', { reason })
    return { success: true, stopped }
  }

  updateBagAutomationTiming(value = {}) {
    const timing = normalizeAutomationTiming(value)
    if (this.latestConfig) {
      Object.assign(this.latestConfig, pythonAutomationTiming(timing))
      if (value && typeof value === 'object' && 'timingMode' in value) {
        this.latestConfig.speed_mode = timing.timingMode === 'manual' ? 'fixed' : 'adaptive'
      }
    }
    return timing
  }

  stopBatchInventoryScan(reason = 'user') {
    const child = this.batchScanProcess
    const stopped = Boolean(child)
    if (child) this.batchScanStopRequests.set(child, { reason: String(reason || 'user') })
    if (this.batchScanPreparationToken) this.loadingFeedback?.finish(this.batchScanPreparationToken)
    this.batchScanPreparationToken = null
    stopChild(child)
    return { success: true, stopped }
  }

  async startStashProcess(python, fileWatcher) {
    const gate = this.session.beginManual()
    if (!gate.success) return gate
    const automationGate = this.automationLock?.acquire('自动入库') || { success: true }
    if (!automationGate.success) {
      this.session.finishStash()
      return automationGate
    }
    if (!this.latestConfig) {
      this.session.finishStash()
      this.automationLock?.release('自动入库')
      return { success: false, error: '背包模块尚未配置' }
    }
    const validation = validateBagConfigIssue(this.latestConfig)
    if (validation.error) {
      this.session.finishStash()
      this.automationLock?.release('自动入库')
      return { success: false, ...validation }
    }

    const runToken = ++this.stashRunToken
    const isRunCurrent = () => runToken === this.stashRunToken
    const notifyStashStartFailure = (response) => {
      if (!response || response.success || response.canceled) return
      const overlay = this.mechanicFeedbackOverlay
      if (!overlay || typeof overlay.showGameNotice !== 'function') return
      const code = String(response.errorCode || '').trim()
      const isUacCancelled = response.uacCancelled === true || code === 'ELEVATION_CANCELLED'
      const isPrivilegeMismatch = code === 'privilege-mismatch'
      const isElevationBlocked = code === 'ELEVATION_BLOCKED_BY_AV' || code === 'elevation-blocked'
      let payload
      if (isUacCancelled) {
        payload = {
          tone: 'warning',
          badge: '需要授权',
          title: '未允许管理员授权，自动入库已暂停',
          detail: '再次点击「自动入库」并在系统弹窗中点“是”，或右键以管理员身份运行流放助手',
          durationMs: 5500
        }
      } else if (isPrivilegeMismatch) {
        payload = {
          tone: 'warning',
          badge: '权限受限',
          title: '自动入库需要管理员授权',
          detail: response.error || '游戏以管理员权限运行，请重新点击并在弹窗中点“是”，或以管理员身份运行流放助手',
          durationMs: 5500
        }
      } else if (isElevationBlocked) {
        payload = {
          tone: 'warning',
          badge: '安全拦截',
          title: '管理员授权疑似被安全软件拦截',
          detail: '请切回流放助手查看解决方法，或右键以管理员身份运行流放助手',
          durationMs: 5500
        }
      } else {
        payload = {
          tone: 'warning',
          badge: '自动入库',
          title: '自动入库启动失败',
          detail: String(response.error || '请检查游戏窗口与权限设置后重试'),
          durationMs: 4200
        }
      }
      try {
        overlay.showGameNotice({
          ...payload,
          ...(this.latestDetectionState?.gameBounds ? { gameBounds: this.latestDetectionState.gameBounds } : {})
        })
      } catch {
        // 游戏内轻提示失败不阻断入库主流程返回
      }
    }
    const abortBeforeLaunch = (response, { notify = false } = {}) => {
      if (isRunCurrent()) {
        this.session.finishStash()
        this.automationLock?.release('自动入库')
        this.syncBagOverlay()
      }
      if (notify) notifyStashStartFailure(response)
      return response
    }

    let activation
    try {
      activation = await this.bagWindowApi.activateGameWindow('bag-auto-stash')
    } catch (error) {
      return abortBeforeLaunch({ success: false, error: error?.message || '启动自动入库失败' }, { notify: true })
    }
    if (!isRunCurrent() || !this.moduleRunning) {
      return abortBeforeLaunch({ success: false, canceled: true, error: '自动入库已取消' })
    }
    if (!activation.success) {
      return abortBeforeLaunch({
        success: false,
        error: activation.message || this.bagWindowApi.describeGameActivationFailure(activation.code),
        errorCode: activation.code,
        ...(activation.uacCancelled === true ? { uacCancelled: true } : {})
      }, { notify: true })
    }

    let prepared
    try {
      const environmentKey = this.resolveCurrentEnvironmentKey()
      const profileStore = this.getSpeedProfileStore()
      const frozenConfig = buildStashRunSnapshot(this.latestConfig, {
        localizationSnapshot: this.localizationRuntime?.snapshot(),
        emptySlotWeightsPath: this.resolveEmptySlotWeightsPath(),
        statisticsCollectionActive: Boolean(this.mapTracker?.isStashCollectionActive?.()),
        environmentKey,
        adaptiveProfile: profileStore.get(environmentKey)
      })
      frozenConfig.inventory.itemFootprints = itemFootprintRegistry.snapshot()
      prepared = { environmentKey, profileStore, frozenConfig }
    } catch (error) {
      return abortBeforeLaunch({ success: false, error: error?.message || '启动自动入库失败' })
    }
    const { environmentKey, profileStore, frozenConfig } = prepared

    let terminalEventSent = false
    const statistics = createStashStatisticsBatch(
      (item, id) => this.mapTracker?.recordStashedItem(item, id),
      error => this.mapTracker?.report(error)
    )
    const sendTerminal = (channel, event) => {
      const payload = { ...event }
      if (channel === 'bag-stash-completed' && event?.speedProfileSummary) {
        payload.speedProfile = profileStore.record(environmentKey, event.speedProfileSummary)
        const overview = sharedAutomationSpeedProfileService?.getSnapshot?.({ environmentKey })
          || { environmentKey, profile: payload.speedProfile }
        sharedAutomationSpeedProfileService?.broadcastUpdate?.(overview)
      }
      void statistics.finish()
        .then(result => this.send(channel, { ...payload, ...result }))
        .catch(error => this.mapTracker?.report(error))
    }
    const handleStashEvent = (event) => {
      if (!isRunCurrent()) return
      if (event.event === 'stash-item-transferred') {
        statistics.record(event.item)
      } else if (event.event === 'stash-progress') {
        this.send('bag-stash-progress', event)
      } else if (event.event === 'stash-completed') {
        terminalEventSent = true
        sendTerminal('bag-stash-completed', event)
      } else if (event.event === 'stash-aborted' || event.event === 'stash-error') {
        terminalEventSent = true
        const code = String(event.errorCode || event.code || event.reason || '').trim()
        if (/^(?:TEMPLATE_MATCH_FAILED|GRID_DETECTION_FAILED|INVENTORY_GRID_FAILED|OCR_FAILED|OCR_TIMEOUT)$/i.test(code)) {
          try {
            if (typeof this.onboardingTelemetry?.recordOcrFailure === 'function') {
              this.onboardingTelemetry.recordOcrFailure('bag', code)
            } else {
              this.onboardingTelemetry?.recordError?.('OCR_FAILED')
            }
          } catch { /* ignore telemetry failure */ }
        }
        sendTerminal('bag-stash-stopped', event)
      }
    }

    // 若高权限 Host 已在线且现有 Worker 明确为普通权限（绝不误杀仍在异步 attach 中的同权限提权 Worker），先重建 Worker。
    const broker = this.resolveElevatedBroker()
    const hostConnected = Boolean(broker?.hasActiveConnection?.() || broker?.isConnected?.())
    const selfElevated = broker?.currentElevatedCache === true
    const needsElevatedWorker = process.platform === 'win32' && hostConnected && !selfElevated
    if (
      this.stashWorker
      && (this.stashWorker.isAlive() || this.stashWorker.isWarming)
      && needsElevatedWorker
      && this.stashWorker.isElevated === false
      && this.stashWorker.intendedElevated !== true
    ) {
      this.disposeStashWorker()
    }

    // 优先使用按需常驻预热 Worker（若同权限 warmup 正在后台进行则直接 await 复用），消除解释器与空格模型冷启动；
    // 仅在进程真正异常退出或确定僵死时才降级一次性子进程，提权取消/杀软拦截直接返回避免二次触发 UAC。
    try {
      const worker = this.ensureStashWorker(python)
      this.stashWorkerRunActive = true
      this.syncBagOverlay()
      this.send('bag-stash-progress', {
        event: 'stash-progress', scannedSlots: 0, stashedSlots: 0,
        skippedOccupiedSlots: 0, blacklistedSlots: 0, emptySlots: 0, unreadableSlots: 0, progress: 0
      })
      const started = await worker.startRun({
        config: frozenConfig,
        intendedElevated: needsElevatedWorker ? true : null,
        isCancelled: () => !isRunCurrent() || !this.moduleRunning,
        onEvent: handleStashEvent,
        onClose: ({ code, unexpected } = {}) => {
          const wasCurrent = this.stashWorkerRunActive && isRunCurrent()
          if (wasCurrent) {
            this.stashWorkerRunActive = false
            this.session.finishStash()
            this.automationLock?.release('自动入库')
            this.syncBagOverlay()
            if (!terminalEventSent) {
              sendTerminal('bag-stash-stopped', {
                reason: unexpected ? 'process-exited' : 'process-ended',
                code
              })
            }
            this.flushPendingElevatedUpgrade()
          }
        }
      })
      if (!isRunCurrent()) {
        worker.cancelRun('user-stopped', { expectedRunId: started.runId })
        return { success: false, canceled: true, error: '自动入库已取消' }
      }
      this.recordStashFeatureUsage()
      return { success: true, processId: started.pid, worker: true }
    } catch (workerError) {
      console.warn('[自动入库] 常驻 Worker 启动失败:', workerError?.message || workerError)
      if (isRunCurrent()) this.stashWorkerRunActive = false
      if (!isRunCurrent() || !this.moduleRunning) {
        return abortBeforeLaunch({ success: false, canceled: true, error: '自动入库已取消' })
      }
      if (['ELEVATION_CANCELLED', 'ELEVATION_BLOCKED_BY_AV', 'ELEVATED_BROKER_CLOSED'].includes(workerError?.code)) {
        if (workerError.code !== 'ELEVATION_CANCELLED') {
          try {
            this.onboardingTelemetry?.recordElevationBlocked?.('bag', workerError.code)
          } catch { /* ignore telemetry failure */ }
        }
        return abortBeforeLaunch({
          success: false,
          error: workerError.message || '高权限入库启动失败',
          errorCode: workerError.code,
          ...(workerError.code === 'ELEVATION_CANCELLED' ? { uacCancelled: true } : {})
        }, { notify: true })
      }
    }

    let child
    try {
      const configPath = writeConfig(fileWatcher, 'bag_stash_config.json', frozenConfig)
      child = await this.spawnPython(python, 'stash', configPath)
      if (!isRunCurrent() || !this.moduleRunning) {
        stopChild(child)
        return abortBeforeLaunch({ success: false, canceled: true, error: '自动入库已取消' })
      }
      this.stashProcess = child
      this.syncBagOverlay()
    } catch (error_) {
      return abortBeforeLaunch({ success: false, error: error_.message })
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', createEventLineParser(handleStashEvent, (line) => console.log('[自动入库]', line)))
    bindCommonProcessLogging(child, '自动入库')
    child.on('close', (code) => {
      const wasCurrent = this.stashProcess === child
      if (wasCurrent) this.stashProcess = null
      if (wasCurrent) {
        this.session.finishStash()
        this.automationLock?.release('自动入库')
        this.syncBagOverlay()
        if (!terminalEventSent) {
          sendTerminal('bag-stash-stopped', { reason: code === 0 ? 'process-ended' : 'process-exited', code })
        }
        this.flushPendingElevatedUpgrade()
      }
    })
    this.recordStashFeatureUsage()
    return { success: true, processId: child.pid }
  }

  async startBatchInventoryScan(python, fileWatcher, config = {}) {
    if (this.batchScanProcess) return Promise.resolve({ success: false, error: '背包扫描正在进行' })
    const automationGate = this.automationLock?.acquire('批量背包扫描') || { success: true }
    if (!automationGate.success) return Promise.resolve(automationGate)
    const inventory = config.inventory || {}
    const region = resolveNormalizedInventoryRegion(inventory.region)
    const legacyConfigured = [inventory.startPos?.x, inventory.startPos?.y, inventory.slotSize?.w, inventory.slotSize?.h]
      .every(value => Number.isFinite(Number(value)) && Number(value) > 0)
    const configured = Boolean(region) || legacyConfigured
    if (!configured) {
      this.automationLock?.release('批量背包扫描')
      return Promise.resolve({ success: false, error: '请先配置背包网格', errorCode: 'INVENTORY_GRID_INVALID' })
    }

    const startX = Number.isFinite(Number(inventory.startPos?.x)) && (legacyConfigured || !region)
      ? Number(inventory.startPos.x)
      : Math.round(region.left + (region.right - region.left) / 24)
    const startY = Number.isFinite(Number(inventory.startPos?.y)) && (legacyConfigured || !region)
      ? Number(inventory.startPos.y)
      : Math.round(region.top + (region.bottom - region.top) / 10)
    const slotW = Number.isFinite(Number(inventory.slotSize?.w)) && Number(inventory.slotSize.w) > 0
      ? Number(inventory.slotSize.w)
      : Math.round((region.right - region.left) / 12)
    const slotH = Number.isFinite(Number(inventory.slotSize?.h)) && Number(inventory.slotSize.h) > 0
      ? Number(inventory.slotSize.h)
      : Math.round((region.bottom - region.top) / 5)

    const frozenConfig = {
      localizationSnapshot: this.localizationRuntime?.snapshot(),
      inventory: {
        startPos: { x: startX, y: startY },
        slotSize: { w: slotW, h: slotH },
        ...(region ? { region } : {}),
        itemFootprints: itemFootprintRegistry.snapshot()
      },
      emptySlotModel: {
        weightsPath: this.resolveEmptySlotWeightsPath(),
        threshold: 0.98
      },
      ...pythonAutomationTiming(config)
    }
    let configPath = ''
    let child
    let windowPrepared = false
    const finishPreparation = () => {
      if (this.batchScanPreparationToken) this.loadingFeedback?.finish(this.batchScanPreparationToken)
      this.batchScanPreparationToken = null
    }
    try {
      windowPrepared = await this.bagWindowApi.minimizeMainWindowForAutomation()
      if (!windowPrepared) throw new Error('无法为背包扫描准备应用窗口')
      const activation = await this.bagWindowApi.activateGameWindow('batch-inventory-scan')
      if (!activation.success) {
        throw Object.assign(new Error(this.bagWindowApi.describeGameActivationFailure(activation.code)), { code: activation.code })
      }
      this.batchScanPreparationToken = this.loadingFeedback?.begin('batch-inventory.scan', { owner: '批量背包扫描' }) || null
      configPath = writeConfig(fileWatcher, `batch_inventory_scan_${Date.now()}.json`, frozenConfig)
      this.loadingFeedback?.update(this.batchScanPreparationToken, { stage: 'model' })
      child = await this.spawnPython(python, 'scan', configPath)
      this.batchScanProcess = child
    } catch (error) {
      finishPreparation()
      this.automationLock?.release('批量背包扫描')
      if (configPath) fs.rmSync(configPath, { force: true })
      if (windowPrepared) await this.bagWindowApi.restoreMainWindowToForeground()
      return { success: false, error: error.message, errorCode: 'SCAN_START_FAILED' }
    }
    return new Promise((resolve) => {
      let terminal = null
      const stderrBuffer = createTailBuffer()
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', createEventLineParser((event) => {
        if (['inventory-scan-progress', 'inventory-scan-completed', 'inventory-scan-error', 'inventory-scan-stopped'].includes(event.event)) {
          finishPreparation()
        }
        if (event.event === 'inventory-scan-progress') {
          this.send('batch-crafting-scan-progress', event)
        } else if (event.event === 'inventory-scan-completed') {
          terminal = { success: true, snapshot: event.snapshot }
        } else if (event.event === 'inventory-scan-error' || event.event === 'inventory-scan-stopped') {
          terminal = {
            success: false,
            error: String(event.reason || '背包扫描失败'),
            errorCode: String(event.code || 'SCAN_FAILED')
          }
        }
      }, () => {}))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', data => stderrBuffer.append(data))
      child.on('error', error => {
        finishPreparation()
        terminal = { success: false, error: error.message, errorCode: 'SCAN_PROCESS_ERROR' }
      })
      child.on('close', async code => {
        finishPreparation()
        if (this.batchScanProcess === child) this.batchScanProcess = null
        this.automationLock?.release('批量背包扫描')
        if (configPath) fs.rmSync(configPath, { force: true })
        const stopRequest = this.batchScanStopRequests.get(child)
        this.batchScanStopRequests.delete(child)
        const result = stopRequest ? {
          success: false,
          cancelled: true,
          error: '用户已停止背包扫描',
          errorCode: 'USER_STOPPED',
          reason: stopRequest.reason
        } : terminal || {
          success: false,
          error: stderrBuffer.toString().trim().slice(-2000) || (code === 0 ? '扫描未返回结果' : `背包扫描进程异常退出（${code}）`),
          errorCode: 'SCAN_PROCESS_EXITED'
        }
        if (result.success) this.send('batch-crafting-scan-completed', result.snapshot)
        else this.send('batch-crafting-scan-stopped', result)
        await this.bagWindowApi.restoreMainWindowToForeground()
        resolve(result)
      })
    })
  }

  async startDetection(python, config) {
    const previousConfig = this.latestConfig ? structuredClone(this.latestConfig) : null
    const wasRunning = this.moduleRunning
    try {
      const captureValidation = this.validateCaptureConfig(config || {})
      if (captureValidation.error) return { success: false, ...captureValidation }
      const candidate = buildBagRuntimeConfigPayload(config)
      const validation = validateBagConfigIssue(candidate)
      if (validation.error) return { success: false, ...validation }
      if (!this.interfaceDetection) throw new Error('公共界面检测服务未初始化')
      this.latestConfig = candidate
      let state
      if (this.moduleRunning) state = await this.interfaceDetection.updateConfig(candidate, 'bag')
      else {
        this.session.reset()
        state = await this.interfaceDetection.registerConsumer('bag', candidate)
      }
      this.activePython = python
      this.moduleRunning = true
      this.pendingElevatedUpgrade = false
      this.clearStashWorkerRecovery({ resetAttempts: true })
      this.bindElevatedBrokerListener(this.resolveElevatedBroker())
      this.applyDetectionState(state)
      this.prewarmBagOverlay()
      void this.scheduleStashWorkerWarmup(python)
      this.scheduleLocalizationSnapshotWarmup({ delayMs: 120 })
      return { success: true, shared: true, warnings: captureValidation.warnings }
    } catch (error) {
      this.latestConfig = previousConfig
      if (wasRunning && previousConfig) {
        try {
          const state = await this.interfaceDetection?.updateConfig(previousConfig, 'bag')
          if (state) this.applyDetectionState(state)
        } catch (rollbackError) {
          console.warn('[bag] 启动检测失败后回滚旧配置失败:', rollbackError?.message || rollbackError)
        }
        this.moduleRunning = true
      } else {
        this.interfaceDetection?.unregisterConsumer('bag')
        this.session.reset()
        this.moduleRunning = false
        this.latestDetectionState = emptyDetectionState()
      }
      this.syncBagOverlay()
      return {
        success: false,
        error: error.message,
        ...(error?.code ? { code: String(error.code) } : {}),
        ...(error?.errorCode ? { errorCode: String(error.errorCode) } : {}),
        ...(error?.failureCode ? { failureCode: String(error.failureCode) } : {}),
        ...(error?.configurationIssueId ? { configurationIssueId: String(error.configurationIssueId) } : {})
      }
    }
  }

  async stopDetection() {
    this.stashRunToken += 1
    const stashing = this.stashProcess
    const workerBusy = Boolean(this.stashWorkerRunActive || this.stashWorker?.hasActiveRun?.())
    this.stashProcess = null
    this.activePython = null
    this.stashWarmupPending = null
    this.stashWarmupTargetElevated = null
    this.clearStashWorkerRecovery({ resetAttempts: true })
    this.clearLocalizationSnapshotWarmup()
    this.pendingElevatedUpgrade = false
    this.moduleRunning = false
    this.latestDetectionState = emptyDetectionState()
    this.interfaceDetection?.unregisterConsumer('bag')
    this.disposeStashWorker({ gracefulMs: workerBusy ? 600 : 0 })
    stopChild(stashing)
    this.automationLock?.release('自动入库')
    this.session.reset()
    this.syncBagOverlay()
    this.send('bag-detection-match', { matched: false, ready: false })
    return { success: true }
  }

  updateOperationDelay(value) {
    const operationDelayMs = normalizeOperationDelay(value)
    if (this.latestConfig) {
      this.updateBagAutomationTiming({
        ...(this.latestConfig.automation_timing_mode ? { timingMode: this.latestConfig.automation_timing_mode } : {}),
        operationDelayMs,
        fixedTiming: Object.fromEntries(Object.entries(this.latestConfig.fixed_timing || {}).map(([key, timingValue]) => [
          key.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase()), timingValue
        ]))
      })
    }
    return { success: true, operationDelayMs }
  }

  updateEmptySlotThreshold(value) {
    const emptySlotThreshold = normalizeEmptySlotThreshold(value)
    if (this.latestConfig) this.latestConfig.inventory.emptySlotThreshold = emptySlotThreshold
    return { success: true, emptySlotThreshold }
  }

  async updateRuntimeConfig(config = {}) {
    const previousConfig = this.latestConfig ? structuredClone(this.latestConfig) : null
    try {
      const candidate = buildBagRuntimeConfigPayload(config)
      const detectionChanged = !previousConfig || detectionFingerprint(candidate) !== detectionFingerprint(previousConfig)
      const captureValidation = detectionChanged ? this.validateCaptureConfig(config) : { error: '', warnings: [] }
      if (captureValidation.error) throw new Error(captureValidation.error)
      const error = validateBagConfigIssue(candidate).error
      if (error) throw new Error(error)
      this.latestConfig = candidate
      if (this.moduleRunning && this.interfaceDetection && detectionChanged) {
        const state = await this.interfaceDetection.updateConfig(candidate, 'bag')
        this.applyDetectionState(state)
      }
      this.bagConfigRevision += 1
      this.syncBagOverlay()
      return {
        success: true,
        config: structuredClone(candidate),
        revision: this.bagConfigRevision,
        warnings: captureValidation.warnings
      }
    } catch (error) {
      if (this.moduleRunning && this.interfaceDetection && previousConfig) {
        try {
          await this.interfaceDetection.updateConfig(previousConfig, 'bag')
        } catch (rollbackError) {
          console.warn('[bag] 运行时配置更新失败后回滚旧配置失败:', rollbackError?.message || rollbackError)
        }
      }
      this.latestConfig = previousConfig
      this.syncBagOverlay()
      return { success: false, error: error.message || String(error), revision: this.bagConfigRevision }
    }
  }

  async updateInterfaceConfig(config = {}) {
    if (!this.latestConfig) return { success: true }
    const previousConfig = structuredClone(this.latestConfig)
    try {
      const candidate = structuredClone(this.latestConfig)
      candidate.templates = buildRuntimeTemplatesPayload(config.templates)
      candidate.match_threshold = Number(config.matchThreshold ?? 0.8)
      if (this.moduleRunning && (candidate.module_enabled || candidate.allflame_receiver_enabled)) {
        const error = validateBagConfigIssue(candidate).error
        if (error) throw new Error(error)
      }
      this.latestConfig = candidate
      if (this.moduleRunning && this.interfaceDetection) {
        const state = await this.interfaceDetection.updateConfig(candidate, 'bag')
        this.applyDetectionState(state)
      }
      this.bagConfigRevision += 1
      return { success: true, revision: this.bagConfigRevision }
    } catch (error) {
      this.latestConfig = previousConfig
      if (this.moduleRunning && this.interfaceDetection) {
        try {
          await this.interfaceDetection.updateConfig(previousConfig, 'bag')
        } catch (rollbackError) {
          console.warn('[bag] 界面配置更新失败后回滚旧配置失败:', rollbackError?.message || rollbackError)
        }
      }
      return { success: false, error: error.message || String(error), revision: this.bagConfigRevision }
    }
  }

  handleOverlayMove(event, point = {}) {
    const overlay = this.bagWindowApi?.getBagStashOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      if (this.bagOverlayDrag.begin(event.sender.id, point, overlay.getBounds())) {
        this.bagWindowApi?.setBagStashOverlayDragging?.(true)
      }
      return
    }
    if (point.phase === 'end') {
      this.bagOverlayDrag.end(event.sender.id)
      this.bagWindowApi?.setBagStashOverlayDragging?.(false)
      return
    }
    if (point.phase !== 'move') return
    const requested = this.bagOverlayDrag.move(event.sender.id, point)
    if (!requested) return
    const workArea = this.screen.getDisplayNearestPoint(requested).workArea
    const size = this.bagWindowApi?.getBagStashOverlaySize?.()
    overlay.setBounds(getBagOverlayDragBounds(requested, workArea, size), false)
  }

  handleOverlayResize(event, size = {}) {
    const overlay = this.bagWindowApi?.getBagStashOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    this.bagWindowApi?.resizeBagStashOverlay?.(size)
  }

  handleOverlayInteractiveRects(event, rects = []) {
    const overlay = this.bagWindowApi?.getBagStashOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    this.bagWindowApi?.setBagStashOverlayInteractiveRects?.(rects)
  }

  getSpeedProfile() {
    const environmentKey = this.resolveCurrentEnvironmentKey()
    return {
      success: true,
      environmentKey,
      profile: this.getSpeedProfileStore().get(environmentKey)
    }
  }

  resetSpeedProfile() {
    const environmentKey = this.resolveCurrentEnvironmentKey()
    this.getSpeedProfileStore().reset()
    sharedAutomationSpeedProfileService?.broadcastUpdate?.({
      environmentKey,
      profile: null,
      profilesByOperation: {},
      totalSampleRuns: 0
    })
    return {
      success: true,
      environmentKey,
      profile: null
    }
  }

  updateRuntimeTemplate(type, templatePath, region, gameBounds = null) {
    if (!this.latestConfig?.templates) return
    const keys = TEMPLATE_RUNTIME_KEYS[type] || TEMPLATE_RUNTIME_KEYS.inventoryTitle
    this.latestConfig.templates[keys.path] = templatePath
    if (region) this.latestConfig.templates[keys.region] = region
    const normalizedBounds = normalizeOptionalGameBounds(gameBounds)
    if (normalizedBounds) this.latestConfig.templates[keys.captureBounds] = normalizedBounds
    else delete this.latestConfig.templates[keys.captureBounds]
  }

  async reloadDetectionForTemplateChange() {
    if (!this.moduleRunning || !this.interfaceDetection) return false
    this.session.reset()
    this.syncBagOverlay()
    this.send('bag-detection-match', { matched: false, ready: false, reloading: true })
    await this.interfaceDetection.updateConfig(this.latestConfig, 'bag')
    return true
  }

  async captureBagTemplate(
    window,
    shared,
    type,
    python = null,
    getBounds = getGameClientPhysicalBounds,
    { boundsProbeTimeoutMs = CAPTURE_GAME_BOUNDS_PROBE_TIMEOUT_MS } = {}
  ) {
    try {
      if (this.stashProcess || this.stashWorkerRunActive || this.stashWorker?.hasActiveRun?.()) {
        throw new Error('入库进行中，暂时不能替换模板')
      }
      assertBagTemplateTarget(type)
      const label = TEMPLATE_LABELS[type] || '标题模板'
      const TEMPLATE_PICKER_HINTS = {
        stashTitle: '请先在游戏中打开仓库界面，拖动框选左侧顶部的固定“仓库”（国际服英文为 STASH）标题牌，勿框下方页签与物品格，按 Esc 取消',
        inventoryTitle: '请先在游戏中打开背包界面（默认按 I），拖动框选右侧顶部的固定“道具”（国际服英文为 INVENTORY）标题牌，勿框下方装备栏，按 Esc 取消',
        junfengRewardTitle: '请先在游戏中打开君锋镇异界冒险的地图物品收获面板（非普通仓库或排图圆盘），拖动框选顶部“奖励”标题区域，按 Esc 取消',
        allflameReceiverTitle: '请先在游戏中打开永火接收舱界面，拖动框选接收舱顶部的固定标题文字，勿框下方格子，按 Esc 取消',
        bestiaryBookmarkTitle: '请先在游戏中打开猎魔笔记的“已捕获的魔物”页签，拖动框选右侧底部亮起的橙色兽骨书签图标区域，按 Esc 取消',
        faustusMerchantTitle: '请先在游戏中打开浮士德“商人”面板，拖动框选顶部固定标题元素（如“商人 / MERCHANT”横幅或“商店/收益”固定栏，勿框与普通仓库相同的区域），按 Esc 取消'
      }
      const result = await window.pickScreenRegion({
        purpose: `bag-template-${type}`,
        title: `框选${label}`,
        hint: TEMPLATE_PICKER_HINTS[type] || `拖动框选游戏内对应的完整${label}文字，按 Esc 取消`
      })
      if (result?.canceled) return { success: false, canceled: true, error: result.error || '' }
      if (result?.success === false) return { success: false, error: result.error?.message || '框选失败' }
      this.pendingTitle = null
      let gameBounds = this.latestDetectionState?.gameBounds || null
      const effectivePython = python || this.activePython
      if (!gameBounds && effectivePython && typeof getBounds === 'function') {
        try {
          const timeoutMs = Number.isFinite(Number(boundsProbeTimeoutMs)) && Number(boundsProbeTimeoutMs) > 0
            ? Math.round(Number(boundsProbeTimeoutMs))
            : CAPTURE_GAME_BOUNDS_PROBE_TIMEOUT_MS
          const boundsResult = await raceWithTimeout(
            getBounds({
              pythonPath: effectivePython?.detectPythonPath?.(),
              gameWindowTitles: shared?.gameWindowTitles?.getTitles?.(),
              gameWindowProcessNames: shared?.gameWindowTitles?.getProcessNames?.(),
              currentServerId: shared?.server?.id || shared?.server?.mode || '',
              timeoutMs,
              strictClientRect: true
            }),
            timeoutMs
          )
          const hasExactClientRect = Boolean(
            boundsResult?.success
            && boundsResult.clientRect
            && boundsResult.clientRectIsExact !== false
          )
          const probed = hasExactClientRect ? normalizeOptionalGameBounds(boundsResult.clientRect) : null
          if (probed) {
            const selected = result?.selectedRegion
            const withinProbed = !selected || (
              Number(selected.left) >= probed.left - 24 &&
              Number(selected.top) >= probed.top - 24 &&
              Number(selected.right) <= probed.right + 24 &&
              Number(selected.bottom) <= probed.bottom + 24
            )
            if (withinProbed) gameBounds = probed
          }
        } catch {
          // 探测游戏客户区失败时静默降级，不阻断手动框选保存
        }
      }
      return await this.saveTitleCapture(shared, {
        type,
        item: result,
        gameBounds,
        time: Date.now()
      })
    } catch (error) {
      return { success: false, error: error.message }
    }
  }

  async handleTitleCapture(window, shared, python, request = {}, getBounds = getGameClientPhysicalBounds) {
    try {
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new Error('接口版本不一致，请重启助手后重试')
      }
      const { action, type, token } = request
      if (!['stashTitle', 'inventoryTitle'].includes(type)) throw new Error('不支持的标题类型')
      if (action === 'discard') {
        if (token && this.pendingTitle?.token === token) this.pendingTitle = null
        return { success: true }
      }
      if (this.stashProcess || this.stashWorkerRunActive || this.stashWorker?.hasActiveRun?.()) {
        throw new Error('入库进行中，暂时不能替换模板')
      }
      if (action === 'confirm') {
        const pending = this.pendingTitle
        if (!pending || pending.type !== type || pending.token !== token || Date.now() - pending.time > 300000) {
          throw new Error('预览已失效，请重新截取')
        }
        this.pendingTitle = null
        return await this.saveTitleCapture(shared, pending)
      }
      if (action !== 'preview') throw new Error('请先预览标题')
      this.pendingTitle = null
      const boundsResult = await getBounds({
        pythonPath: python?.detectPythonPath?.(),
        gameWindowTitles: shared?.gameWindowTitles?.getTitles?.(),
        gameWindowProcessNames: shared?.gameWindowTitles?.getProcessNames?.(),
        currentServerId: shared?.server?.id || shared?.server?.mode || ''
      })
      if (!boundsResult?.success || !boundsResult.clientRect) {
        return {
          success: false,
          code: boundsResult?.code || 'GAME_NOT_FOUND',
          error: boundsResult?.error || '请先启动《流放之路 1》并置于桌面可见状态'
        }
      }
      const estimated = estimatePanelTitleRegions(boundsResult.clientRect)
      if (!estimated) {
        return { success: false, error: '游戏窗口尺寸异常，无法推算标题区域' }
      }

      const capturedRaw = await window.capturePhysicalRegions({ [type]: estimated[type] }, { activateGame: true })
      if (!capturedRaw?.success) {
        return {
          success: false,
          code: capturedRaw?.code || 'AUTO_CAPTURE_FAILED',
          error: capturedRaw?.error || '一键截取标题模板失败'
        }
      }

      const item = capturedRaw.items?.[type]
      if (!item?.png?.length) throw new Error('未截取到标题，请重试或手动框选')
      const pending = { type, item, gameBounds: boundsResult.clientRect, token: randomUUID(), time: Date.now() }
      this.pendingTitle = pending
      return { success: true, token: pending.token, previewUrl: 'data:image/png;base64,' + item.png.toString('base64') }
    } catch (error) {
      return { success: false, error: error.message }
    }
  }

  async saveTitleCapture(shared, { type, item, gameBounds = null, time }) {
    const templateDir = shared.templateDir || path.join(this.app.getPath('userData'), 'templates')
    const userDataPath = this.app.getPath('userData')
    const nowVersion = Date.now()
    const region = expandSearchRegion(item.selectedRegion, item.displayPhysicalBounds)
    const normalizedGameBounds = normalizeOptionalGameBounds(gameBounds)
    const targetPath = savePngAtomically(templateDir, type, item.png, fs, this.app.isPackaged)
    this.templateSizeCache.delete(targetPath)
    this.updateRuntimeTemplate(type, targetPath, region, normalizedGameBounds)

    const relativeToTemplates = path.relative(path.join(userDataPath, 'templates'), targetPath)
    const relativeToServers = path.relative(path.join(userDataPath, 'servers'), targetPath)
    let mediaUrl = ''
    if (!relativeToTemplates.startsWith('..') && !path.isAbsolute(relativeToTemplates)) {
      mediaUrl = buildLocalMediaUrl('templates', relativeToTemplates)
    } else if (!relativeToServers.startsWith('..') && !path.isAbsolute(relativeToServers)) {
      const parts = relativeToServers.split(/[\\/]+/)
      if (parts.length === 3 && parts[1] === 'templates') {
        mediaUrl = buildLocalMediaUrl('templates', `${parts[0]}/${parts[2]}`)
      }
    }
    const captured = {
      success: true,
      reloaded: false,
      reloadError: '',
      path: targetPath,
      mediaUrl,
      version: nowVersion,
      region,
      metadata: {
        displayId: item.displayId,
        scaleFactor: item.scaleFactor,
        displayPhysicalSize: {
          width: item.displayPhysicalBounds.width,
          height: item.displayPhysicalBounds.height
        },
        templateSize: item.templateSize,
        selectedRegion: item.selectedRegion,
        ...(normalizedGameBounds ? { gameBounds: normalizedGameBounds } : {}),
        capturedAt: new Date(time).toISOString()
      }
    }
    try {
      captured.reloaded = await this.reloadDetectionForTemplateChange()
    } catch (error) {
      captured.reloadError = error.message
    }
    return captured
  }

  async cleanupBagProcesses() {
    const stashing = this.stashProcess
    const scanning = this.batchScanProcess
    this.stashProcess = null
    this.batchScanProcess = null
    this.activePython = null
    this.stashWarmupPending = null
    this.stashWarmupTargetElevated = null
    this.clearStashWorkerRecovery({ resetAttempts: true })
    this.clearLocalizationSnapshotWarmup()
    this.pendingElevatedUpgrade = false
    this.disposeElevatedConnected?.()
    this.disposeElevatedConnected = null
    this.boundElevatedBroker = null
    this.disposeDetectionState?.()
    this.disposeDetectionState = null
    if (this.batchScanPreparationToken) this.loadingFeedback?.finish(this.batchScanPreparationToken)
    this.batchScanPreparationToken = null
    this.moduleRunning = false
    this.latestDetectionState = emptyDetectionState()
    this.interfaceDetection?.unregisterConsumer('bag')
    this.disposeStashWorker()
    await Promise.allSettled([stopChild(stashing), stopChild(scanning)])
    this.automationLock?.release('自动入库')
    this.automationLock?.release('批量背包扫描')
    this.session.reset()
    this.syncBagOverlay()
  }
}

export { BagRuntimeController as BagIpcSessionController }
