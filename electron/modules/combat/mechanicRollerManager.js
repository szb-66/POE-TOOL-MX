/** 地图内特殊玩法自动洗词条主进程管理器：常驻 RapidOCR worker + 全局互斥锁 + UAC 提权代理 + 急停。 */

import { spawn as defaultSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  getActiveMechanicPreset,
  normalizeMechanicRollerConfig,
  validateMechanicPreset
} from '../../../shared/mapMechanicRoller.js'
import { pythonAutomationTiming } from '../../../shared/operationDelay.js'
import {
  getElevatedAutomation as defaultGetElevatedAutomation,
  spawnOperationProcess as defaultSpawnOperation
} from '../elevatedAutomation/index.js'
import { stopPythonProcess as defaultStopPythonProcess } from '../python/process.js'
import { createEventLineParser } from '../python/pythonEventProcess.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const LOCK_OWNER = 'map-mechanic-roller'
const WORKER_READY_TIMEOUT_MS = 25000
const PROBE_TIMEOUT_MS = 18000
const STOP_GRACE_MS = 1800

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isAlive(proc) {
  return Boolean(proc && !proc.killed && proc.exitCode === null)
}

export function resolveMechanicRollerScriptPath({ isPackaged = false, resourcesPath = '', appPath = '' } = {}) {
  const candidates = isPackaged
    ? [
        path.join(resourcesPath || '', 'map_mechanic_roller.py'),
        path.join(resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'scripts', 'map_mechanic_roller.py')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/scripts/map_mechanic_roller.py'),
        ...(appPath ? [path.join(appPath, 'src/assets/scripts/map_mechanic_roller.py')] : [])
      ]
  const found = candidates.find(candidate => candidate && fs.existsSync(candidate))
  if (!found) throw new Error('玩法洗词脚本不存在')
  return found
}

export class MapMechanicRollerManager {
  constructor({
    python,
    automationLock = null,
    feedbackOverlay = null,
    cardOverlay = null,
    elevatedAutomation = defaultGetElevatedAutomation,
    platform = process.platform,
    onStatus = () => {},
    resolveScriptPath = resolveMechanicRollerScriptPath,
    spawnOperation = defaultSpawnOperation,
    fallbackSpawn = defaultSpawn,
    stopProcess = defaultStopPythonProcess,
    appInfo = () => ({ isPackaged: false, resourcesPath: '', appPath: '' })
  } = {}) {
    this.python = python
    this.automationLock = automationLock
    this.feedbackOverlay = feedbackOverlay
    this.cardOverlay = cardOverlay
    this.elevatedAutomation = elevatedAutomation
    this.platform = platform
    this.onStatus = onStatus
    this.resolveScriptPath = resolveScriptPath
    this.spawnOperation = spawnOperation
    this.fallbackSpawn = fallbackSpawn
    this.stopProcess = stopProcess
    this.appInfo = appInfo

    this.worker = null
    this.workerReady = false
    this.workerWarming = false
    this.workerReadyPromise = null
    this.resolveWorkerReady = null
    this.rejectWorkerReady = null

    this.status = 'idle' // idle | starting | running | stopping
    this.statusSeq = 0
    this.runGeneration = 0
    this.rollCommandSent = false
    this.emergencyStopShortcut = ''
    this.operations = 0
    this.maxOperations = 100
    this.rollsPerSecond = 0
    this.avgRoundMs = 0
    this.lastStopCode = ''
    this.lastStopReason = ''
    this.lastError = ''
    this.lastObservation = null
    this.lastDecision = null
    this.pendingProbes = new Map()
    this.stopWaiters = []
    this.lockHeld = false
    this.suppressNextStopFeedback = false

    this.runtimeConfig = null
    this.watchDesired = false
    this.watchSent = null
    this.activeCardOverlaySlot = null
    this.activeRollAnchor = null
    this.activeRollCardRegion = null
  }

  getStatus() {
    return {
      status: this.status,
      statusSeq: this.statusSeq,
      running: this.status === 'running' || this.status === 'starting',
      workerReady: this.workerReady && isAlive(this.worker),
      workerWarming: Boolean(this.workerWarming && !this.workerReady && isAlive(this.worker)),
      processId: isAlive(this.worker) ? this.worker.pid : null,
      operations: this.operations,
      maxOperations: this.maxOperations,
      rollsPerSecond: this.rollsPerSecond,
      avgRoundMs: this.avgRoundMs,
      lastStopCode: this.lastStopCode,
      lastStopReason: this.lastStopReason,
      lastError: this.lastError,
      lastObservation: this.lastObservation,
      lastDecision: this.lastDecision
    }
  }

  _notifyFeedbackOverlay(payload = {}) {
    if (!this.feedbackOverlay || typeof this.feedbackOverlay.showForStatus !== 'function') return
    if (payload.event === 'stopped' && this.suppressNextStopFeedback) {
      this.suppressNextStopFeedback = false
      return
    }
    try {
      this.feedbackOverlay.showForStatus(payload)
    } catch {
      // 状态浮窗展示异常不阻断主进程流程
    }
  }

  _emitStatus(extra = {}) {
    this.statusSeq += 1
    const payload = { ...this.getStatus(), ...extra }
    const shouldNotifyOverlay = (
      (payload.event === 'starting' && payload.coldStart === true)
      || payload.event === 'started'
      || payload.event === 'stopped'
      || (payload.event === 'error' && payload.status === 'idle')
    )
    if (shouldNotifyOverlay) {
      const overlayPayload = this.emergencyStopShortcut && !payload.emergencyStopShortcut
        ? { ...payload, emergencyStopShortcut: this.emergencyStopShortcut }
        : payload
      this._notifyFeedbackOverlay(overlayPayload)
    }
    try {
      this.onStatus(payload)
    } catch {
      // 渲染层状态推送失败不阻断主进程流程
    }
  }

  _resolveElevatedBroker() {
    if (typeof this.elevatedAutomation === 'function') {
      try {
        return this.elevatedAutomation() || null
      } catch {
        return null
      }
    }
    return this.elevatedAutomation || null
  }

  /**
   * 分层零 UAC 安全预热：
   * - prewarmWorker=false 时仅预挂载零鼠标钩子状态浮窗（供应用启动期使用，零 Python/ONNX CPU 与内存开销）；
   * - prewarmWorker=true 时再在确认不会触发 Windows UAC 提权弹窗的前提下后台预热常驻 Python worker。
   */
  async prewarm(options = {}) {
    const { primeOverlay = true, prewarmWorker = true } = isPlainObject(options) ? options : {}
    let overlayPrimed = false
    if (primeOverlay && typeof this.feedbackOverlay?.prime === 'function') {
      try {
        this.feedbackOverlay.prime()
        overlayPrimed = true
      } catch {
        // 浮窗预挂载异常不阻断预热
      }
    }
    if (prewarmWorker === false) {
      return { success: true, prewarmed: false, overlayPrimed }
    }
    if (isAlive(this.worker) && this.workerReady) {
      return { success: true, prewarmed: true, alreadyReady: true }
    }
    if (this.workerReadyPromise) {
      return { success: true, prewarmed: true, inProgress: true }
    }

    const pythonPath = this.python?.detectPythonPath?.()
    if (!pythonPath) {
      return { success: false, prewarmed: false, skipped: true, reason: 'python_unavailable' }
    }

    const broker = this._resolveElevatedBroker()
    if (this.platform === 'win32' && broker) {
      const hasActiveHost = Boolean(broker.hasActiveConnection?.())
      if (!hasActiveHost) {
        if (typeof broker.shouldUseElevatedHost !== 'function') {
          return { success: true, prewarmed: false, skipped: true, reason: 'uac_unknown' }
        }
        let needElevated = true
        try {
          needElevated = await broker.shouldUseElevatedHost({ pythonPath })
        } catch {
          needElevated = true
        }
        if (needElevated !== false) {
          return { success: true, prewarmed: false, skipped: true, reason: 'uac_required' }
        }
      }
    }

    try {
      await this.ensureWorker()
      return { success: true, prewarmed: true }
    } catch (error) {
      return { success: false, prewarmed: false, error: error?.message || String(error) }
    }
  }

  _releaseLock() {
    if (!this.lockHeld) return
    this.lockHeld = false
    try {
      this.automationLock?.release?.(LOCK_OWNER)
    } catch {
      // 忽略释放异常
    }
  }

  _resolveStopWaiters() {
    const waiters = this.stopWaiters.splice(0, this.stopWaiters.length)
    for (const resolve of waiters) resolve()
  }

  _writeCommand(payload) {
    if (!isAlive(this.worker) || !this.worker.stdin || this.worker.stdin.destroyed) {
      throw new Error('玩法洗词工作进程未就绪')
    }
    const line = `${JSON.stringify(payload)}\n`
    this.worker.stdin.write(line, 'utf8')
  }

  async ensureWorker() {
    if (isAlive(this.worker) && this.workerReady) return this.worker
    if (this.workerReadyPromise) {
      await this.workerReadyPromise
      return this.worker
    }

    const pythonPath = this.python?.detectPythonPath?.()
    if (!pythonPath) throw new Error('未找到 Python 可执行文件')
    const scriptPath = this.resolveScriptPath(this.appInfo())

    this.workerReady = false
    this.workerWarming = true
    this.workerReadyPromise = new Promise((resolve, reject) => {
      this.resolveWorkerReady = resolve
      this.rejectWorkerReady = reject
    })

    const child = this.spawnOperation({
      operationId: 'combat.mechanic-roll',
      pythonPath,
      scriptPath,
      args: ['--mode', 'worker'],
      cwd: path.dirname(scriptPath),
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        OC_DISABLE_DOT_ACCESS_WARNING: '1'
      },
      stdin: 'pipe',
      fallbackSpawn: this.fallbackSpawn
    })
    this.worker = child
    this._emitStatus({ event: 'warming' })

    const readyTimer = setTimeout(() => {
      if (!this.workerReady) {
        const err = new Error('玩法洗词引擎初始化超时（RapidOCR 启动超时）')
        this.rejectWorkerReady?.(err)
        this._resetWorkerState()
        void this._killWorker(child)
      }
    }, WORKER_READY_TIMEOUT_MS)
    readyTimer.unref?.()

    const parseOutput = createEventLineParser(
      event => this._handleWorkerEvent(event, readyTimer),
      () => {}
    )
    child.stdout?.on('data', parseOutput)
    child.stderr?.on('data', chunk => {
      const text = String(chunk || '').trim()
      // 忽略 RapidOCR INFO 日志，仅记录真实异常
      if (text && !/^\[INFO\]/m.test(text) && /Traceback|Error|Exception/i.test(text)) {
        this.lastError = text.slice(0, 400)
      }
    })
    child.on('error', error => {
      clearTimeout(readyTimer)
      this._handleWorkerExit(child, -1, error?.message || '玩法洗词进程启动失败', String(error?.code || ''))
    })
    child.on('close', code => {
      clearTimeout(readyTimer)
      parseOutput.flush()
      this._handleWorkerExit(child, code, '', '')
    })

    try {
      await this.workerReadyPromise
    } finally {
      clearTimeout(readyTimer)
    }
    return this.worker
  }

  _syncWorkerWatch({ force = false } = {}) {
    if (!this.workerReady || !isAlive(this.worker)) return false
    const desired = Boolean(this.watchDesired)
    if (!force && this.watchSent === desired) return true
    try {
      this._writeCommand({
        cmd: 'set_watch',
        requestId: randomUUID(),
        enabled: desired,
        reset: !desired
      })
      this.watchSent = desired
      return true
    } catch {
      return false
    }
  }

  /** 同步渲染层配置快照（总开关、卡片悬浮按钮开关、预设与时序），按需启停常驻 worker 后台卡片监控。 */
  syncRuntimeConfig(payload = {}) {
    if (!isPlainObject(payload)) {
      return { success: false, error: '玩法洗词运行时配置无效' }
    }
    const normalized = normalizeMechanicRollerConfig(payload.config || {})
    const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : Boolean(normalized.enabled)
    const autoDetectCardButton = payload.autoDetectCardButton !== undefined
      ? Boolean(payload.autoDetectCardButton)
      : Boolean(normalized.autoDetectCardButton)
    const preset = payload.preset ? payload.preset : getActiveMechanicPreset(normalized)

    this.runtimeConfig = {
      enabled,
      autoDetectCardButton,
      config: { ...normalized, enabled, autoDetectCardButton },
      preset,
      emergencyStopShortcut: String(payload.emergencyStopShortcut || this.emergencyStopShortcut || '').trim(),
      automationTiming: payload.automationTiming || null
    }
    this.watchDesired = Boolean(enabled && autoDetectCardButton)
    try {
      this.cardOverlay?.setEnabled?.(this.watchDesired)
    } catch {
      // 浮窗控制异常不阻断主进程
    }
    this._syncWorkerWatch()
    return {
      success: true,
      watchEnabled: this.watchDesired
    }
  }

  async handleCardOverlayClick(payload = {}) {
    const slotIndex = Number.isInteger(Number(payload?.slotIndex)) ? Number(payload.slotIndex) : 0
    if (this.status === 'running' || this.status === 'starting') {
      return this.stop('用户点击游戏内悬浮按钮停止')
    }
    if (this.status === 'stopping') {
      return { success: false, busy: true, error: '玩法洗词正在停止中，请稍候重试' }
    }
    if (!this.runtimeConfig || !this.runtimeConfig.enabled) {
      return { success: false, error: '玩法洗词功能未开启' }
    }
    const target = this.cardOverlay?.getSlotActionTarget?.(slotIndex) || null
    return this.start({
      config: this.runtimeConfig.config,
      preset: this.runtimeConfig.preset,
      emergencyStopShortcut: this.runtimeConfig.emergencyStopShortcut,
      automationTiming: this.runtimeConfig.automationTiming,
      triggerSource: 'card-overlay',
      slotIndex,
      anchor: target?.anchor || null,
      cardRegion: target?.cardScreenRegion || null
    })
  }

  _resetWorkerState() {
    this.workerReady = false
    this.workerWarming = false
    this.workerReadyPromise = null
    this.resolveWorkerReady = null
    this.rejectWorkerReady = null
    this.watchSent = null
  }

  async _killWorker(target) {
    if (!target || !isAlive(target)) return true
    try {
      return await this.stopProcess(target, {
        killTree: pid => this.python?.killPythonProcessTree?.(pid)
      })
    } catch {
      try { target.kill() } catch { /* ignore */ }
      return !isAlive(target)
    }
  }

  _handleWorkerEvent(event = {}, readyTimer = null) {
    const kind = String(event.event || '')
    if (kind === 'ready') {
      if (readyTimer) clearTimeout(readyTimer)
      this.workerReady = true
      this.workerWarming = false
      this.watchSent = null
      this.resolveWorkerReady?.(true)
      this.resolveWorkerReady = null
      this.rejectWorkerReady = null
      this._syncWorkerWatch({ force: true })
      this._emitStatus({ event: 'ready' })
      return
    }
    if (kind === 'cards_detected') {
      try {
        this.cardOverlay?.updateDetectedCards?.({
          cards: Array.isArray(event.cards) ? event.cards : [],
          windowBounds: event.windowBounds || null,
          foreground: event.foreground !== false
        })
      } catch {
        // 卡片浮窗更新异常不阻断 worker 事件流
      }
      return
    }
    if (kind === 'watch_ack') {
      return
    }
    if (kind === 'probe_result') {
      const reqId = String(event.requestId || '')
      const waiter = this.pendingProbes.get(reqId)
      if (event.observation) this.lastObservation = event.observation
      if (event.decision) this.lastDecision = event.decision
      if (waiter) {
        this.pendingProbes.delete(reqId)
        clearTimeout(waiter.timer)
        waiter.resolve(event)
      }
      this._emitStatus({ event: 'probe_result' })
      return
    }
    if (kind === 'started') {
      if (this.status === 'stopping' || !this.rollCommandSent) return
      this.status = 'running'
      this.operations = 0
      this.rollsPerSecond = 0
      this.avgRoundMs = 0
      if (Number.isFinite(Number(event.maxOperations))) this.maxOperations = Number(event.maxOperations)
      this.lastStopCode = ''
      this.lastStopReason = ''
      this.lastError = ''
      try {
        this.cardOverlay?.setRollingState?.({
          running: true,
          operations: 0,
          activeSlotIndex: this.activeCardOverlaySlot,
          anchor: this.activeRollAnchor,
          cardScreenRegion: this.activeRollCardRegion,
          windowBounds: event.windowBounds || null
        })
      } catch {
        // ignore
      }
      this._emitStatus({ event: 'started' })
      return
    }
    if (kind === 'progress') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (event.observation) this.lastObservation = event.observation
      if (event.decision) this.lastDecision = event.decision
      if (this.status === 'running' && event.cardScreenRegion) {
        try {
          this.cardOverlay?.setRollingState?.({
            running: true,
            operations: this.operations,
            activeSlotIndex: this.activeCardOverlaySlot,
            anchor: this.activeRollAnchor,
            cardScreenRegion: event.cardScreenRegion,
            trayScreenRegion: event.trayScreenRegion || null,
            currencyBottomScreenY: event.currencyBottomScreenY ?? null,
            windowBounds: event.windowBounds || null
          })
        } catch {
          // ignore
        }
      }
      this._emitStatus({ event: 'progress', message: event.message || '' })
      return
    }
    if (kind === 'clicked') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (this.status === 'running') {
        try {
          this.cardOverlay?.setRollingState?.({
            running: true,
            operations: this.operations,
            activeSlotIndex: this.activeCardOverlaySlot,
            anchor: this.activeRollAnchor,
            cardScreenRegion: event.cardScreenRegion || this.activeRollCardRegion || null,
            trayScreenRegion: event.trayScreenRegion || null,
            currencyBottomScreenY: event.currencyBottomScreenY ?? null,
            windowBounds: event.windowBounds || null
          })
        } catch {
          // ignore
        }
      }
      this._emitStatus({
        event: 'clicked',
        currency: event.currency || '',
        currencyName: event.currencyName || ''
      })
      return
    }
    if (kind === 'triggered') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      this._emitStatus({
        event: 'triggered',
        point: event.point || null
      })
      return
    }
    if (kind === 'error') {
      this.lastError = String(event.error || '玩法洗词执行错误')
      this._emitStatus({
        event: 'error',
        error: this.lastError,
        errorCode: String(event.errorCode || ''),
        stopCode: String(event.stopCode || '')
      })
      return
    }
    if (kind === 'stopped') {
      this.rollCommandSent = false
      this.status = 'idle'
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      this.lastStopCode = String(event.stopCode || '')
      this.lastStopReason = String(event.reason || '')
      if (event.observation) this.lastObservation = event.observation
      if (event.decision) this.lastDecision = event.decision
      this.activeCardOverlaySlot = null
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      try {
        this.cardOverlay?.setRollingState?.({
          running: false,
          operations: this.operations,
          autoTriggered: Boolean(event.autoTriggered)
        })
      } catch {
        // ignore
      }
      this._releaseLock()
      this._resolveStopWaiters()
      this._emitStatus({
        event: 'stopped',
        windowBounds: event.windowBounds || null,
        cardScreenRegion: event.cardScreenRegion || null,
        matchedScreenRegions: Array.isArray(event.matchedScreenRegions) ? event.matchedScreenRegions : [],
        autoTriggered: Boolean(event.autoTriggered)
      })
    }
  }

  _handleWorkerExit(child, code, errorMessage, errorCode = '') {
    if (this.worker === child) this.worker = null
    const wasReady = this.workerReady
    const wasWarming = this.workerWarming
    const rejectReady = this.rejectWorkerReady
    this._resetWorkerState()
    this.runGeneration += 1
    this.rollCommandSent = false

    if (!wasReady && rejectReady) {
      const readyError = new Error(errorMessage || `玩法洗词工作进程异常退出（code=${code}）`)
      if (errorCode) readyError.code = errorCode
      rejectReady(readyError)
    }

    for (const [reqId, waiter] of this.pendingProbes.entries()) {
      clearTimeout(waiter.timer)
      waiter.resolve({
        success: false,
        errorCode: errorCode || 'WORKER_EXITED',
        error: errorMessage || '工作进程已退出'
      })
      this.pendingProbes.delete(reqId)
    }

    const wasRunning = this.status === 'running' || this.status === 'starting' || this.status === 'stopping'
    this.status = 'idle'
    this.activeCardOverlaySlot = null
    this.activeRollAnchor = null
    this.activeRollCardRegion = null
    try {
      this.cardOverlay?.setRollingState?.({ running: false, autoTriggered: true })
    } catch {
      // ignore
    }
    this._releaseLock()
    this._resolveStopWaiters()
    if (wasRunning) {
      if (!this.lastStopReason) {
        this.lastStopCode = errorMessage ? 'runtime_error' : 'process_exited'
        this.lastStopReason = errorMessage || '玩法洗词进程已停止'
      }
      this._emitStatus({ event: 'stopped', code })
    } else if (wasReady || wasWarming) {
      this._emitStatus({ event: 'worker_exited', code })
    }
  }

  _buildPythonConfig(payload = {}) {
    const normalized = normalizeMechanicRollerConfig(payload.config || {})
    const preset = payload.preset ? payload.preset : getActiveMechanicPreset(normalized)
    const validation = validateMechanicPreset(preset)
    if (!validation.isValid) {
      throw new Error(validation.errors[0] || '玩法洗词规则配置无效')
    }
    const timing = pythonAutomationTiming(payload.automationTiming)
    const triggerSource = String(payload.triggerSource || '').trim()
    const anchor = isPlainObject(payload.anchor)
      && Number.isFinite(Number(payload.anchor.x))
      && Number.isFinite(Number(payload.anchor.y))
      ? { x: Math.round(Number(payload.anchor.x)), y: Math.round(Number(payload.anchor.y)) }
      : null
    const cardRegion = isPlainObject(payload.cardRegion) ? payload.cardRegion : null
    return {
      preset,
      maxOperations: normalized.maxOperations,
      stopOnMouseMove: normalized.stopOnMouseMove,
      mouseMoveThresholdPx: normalized.mouseMoveThresholdPx,
      afterClickDelayMs: normalized.afterClickDelayMs,
      maxNotFoundRounds: normalized.maxNotFoundRounds,
      maxMissingCurrencyRounds: normalized.maxMissingCurrencyRounds,
      maxStagnantRounds: normalized.maxStagnantRounds,
      playSoundOnStop: normalized.playSoundOnStop,
      ...(triggerSource ? { triggerSource } : {}),
      ...(anchor ? { anchor } : {}),
      ...(cardRegion ? { cardRegion } : {}),
      ...timing
    }
  }

  async start(payload = {}) {
    if (!isPlainObject(payload)) {
      return { success: false, error: '玩法洗词参数无效' }
    }
    if (this.status === 'running' || this.status === 'starting') {
      return { success: false, busy: true, error: '玩法洗词已在运行中' }
    }
    if (this.status === 'stopping') {
      return { success: false, busy: true, error: '玩法洗词正在停止中，请稍候重试' }
    }

    let pythonConfig
    try {
      pythonConfig = this._buildPythonConfig(payload)
    } catch (error) {
      return { success: false, error: error.message }
    }

    if (this.automationLock) {
      const lock = this.automationLock.acquire(LOCK_OWNER)
      if (!lock.success) {
        return { success: false, busy: true, error: lock.error || '另一项自动化正在运行' }
      }
      this.lockHeld = true
    }

    const myGeneration = ++this.runGeneration
    const isColdStart = !(this.workerReady && isAlive(this.worker))
    this.rollCommandSent = false
    this.emergencyStopShortcut = String(payload.emergencyStopShortcut || '').trim()
    this.activeCardOverlaySlot = Number.isInteger(payload.slotIndex) ? payload.slotIndex : null
    this.activeRollAnchor = pythonConfig.anchor || null
    this.activeRollCardRegion = pythonConfig.cardRegion || null
    this.status = 'starting'
    this.suppressNextStopFeedback = false
    this.operations = 0
    this.maxOperations = pythonConfig.maxOperations
    this.rollsPerSecond = 0
    this.avgRoundMs = 0
    this.lastStopCode = ''
    this.lastStopReason = ''
    this.lastError = ''
    if (this.activeCardOverlaySlot !== null) {
      try {
        this.cardOverlay?.setRollingState?.({
          running: true,
          operations: 0,
          activeSlotIndex: this.activeCardOverlaySlot,
          anchor: this.activeRollAnchor,
          cardScreenRegion: this.activeRollCardRegion
        })
      } catch {
        // ignore
      }
    }
    if (!isColdStart) {
      try {
        this.feedbackOverlay?.clearHighlights?.()
      } catch {
        // 忽略清理残留高亮框异常
      }
    }
    this._emitStatus({ event: 'starting', coldStart: isColdStart })

    try {
      await this.ensureWorker()
      if (myGeneration !== this.runGeneration || this.status !== 'starting') {
        if (this.status !== 'running' && this.status !== 'starting') {
          this._releaseLock()
        }
        return { success: false, cancelled: true, error: '启动前已被停止' }
      }
      this.rollCommandSent = true
      this._writeCommand({
        cmd: 'roll',
        requestId: randomUUID(),
        config: pythonConfig
      })
      return { success: true, status: this.getStatus() }
    } catch (error) {
      this.rollCommandSent = false
      if (myGeneration !== this.runGeneration) {
        if (this.status !== 'running' && this.status !== 'starting') {
          this._releaseLock()
        }
        return { success: false, cancelled: true, error: '启动前已被停止' }
      }
      this.status = 'idle'
      this.activeCardOverlaySlot = null
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      try {
        this.cardOverlay?.setRollingState?.({ running: false, autoTriggered: false })
      } catch {
        // ignore
      }
      this.lastError = error.message || '启动玩法洗词失败'
      this.lastStopCode = 'start_failed'
      this.lastStopReason = this.lastError
      const errorCode = String(error?.code || 'START_FAILED')
      this._releaseLock()
      this._emitStatus({ event: 'error', error: this.lastError, errorCode, stopCode: 'start_failed' })
      return { success: false, error: this.lastError, errorCode }
    }
  }

  async probe(payload = {}) {
    if (this.status === 'running' || this.status === 'starting') {
      return { success: false, busy: true, error: '玩法洗词正在运行中，请先停止后再单次识别' }
    }
    if (this.status === 'stopping') {
      return { success: false, busy: true, error: '玩法洗词正在停止中，请稍候再单次识别' }
    }
    const normalized = normalizeMechanicRollerConfig(payload?.config || {})
    const preset = payload?.preset || getActiveMechanicPreset(normalized) || {}
    const generationBeforeProbe = this.runGeneration
    try {
      await this.ensureWorker()
      if (generationBeforeProbe !== this.runGeneration || this.status !== 'idle') {
        return {
          success: false,
          busy: this.status !== 'idle',
          cancelled: true,
          errorCode: 'CANCELLED',
          error: this.status === 'stopping' ? '玩法洗词正在停止中，已取消本次识别' : '玩法洗词状态已变更，已取消本次识别'
        }
      }
      const requestId = randomUUID()
      return await new Promise(resolve => {
        const timer = setTimeout(() => {
          this.pendingProbes.delete(requestId)
          resolve({ success: false, errorCode: 'OCR_TIMEOUT', error: '单次识别超时' })
        }, PROBE_TIMEOUT_MS)
        timer.unref?.()
        this.pendingProbes.set(requestId, { resolve, timer })
        try {
          this._writeCommand({
            cmd: 'probe',
            requestId,
            config: { preset }
          })
        } catch (writeErr) {
          clearTimeout(timer)
          this.pendingProbes.delete(requestId)
          resolve({ success: false, errorCode: 'WORKER_WRITE_FAILED', error: writeErr.message })
        }
      })
    } catch (error) {
      return {
        success: false,
        errorCode: String(error?.code || 'START_FAILED'),
        error: error.message || '单次识别失败'
      }
    }
  }

  async stop(reason = 'user') {
    const wasActive = this.status === 'running' || this.status === 'starting' || this.status === 'stopping'
    if (!wasActive) {
      this._releaseLock()
      try {
        this.feedbackOverlay?.clearHighlights?.()
      } catch {
        // ignore
      }
      return { success: true, stopped: false, alreadyStopped: true }
    }

    const isShutdown = reason === 'shutdown'
    this.suppressNextStopFeedback = isShutdown
    this.runGeneration += 1

    // 若仍处于冷启动等待 worker 就绪且尚未下发 roll 指令，直接取消本次启动并释放锁，保留预热中的 worker
    if (this.status === 'starting' && !this.rollCommandSent) {
      this.status = 'idle'
      if (!this.lastStopReason) {
        this.lastStopCode = 'user_stopped'
        this.lastStopReason = '已停止'
      }
      this._releaseLock()
      this._resolveStopWaiters()
      this._emitStatus({ event: 'stopped' })
      this.suppressNextStopFeedback = false
      return { success: true, stopped: true }
    }

    this.status = 'stopping'
    let stoppedByWorker = false
    const stoppedPromise = new Promise(resolve => {
      this.stopWaiters.push(() => {
        stoppedByWorker = true
        resolve()
      })
    })

    if (isAlive(this.worker)) {
      try {
        this._writeCommand({ cmd: 'stop', requestId: randomUUID() })
      } catch {
        // 管道异常则直接走强杀
      }
    }

    const timedOut = await Promise.race([
      stoppedPromise.then(() => false),
      new Promise(resolve => {
        const timer = setTimeout(() => resolve(true), STOP_GRACE_MS)
        timer.unref?.()
      })
    ])

    if (timedOut && isAlive(this.worker)) {
      const target = this.worker
      await this._killWorker(target)
      this.worker = null
      this._resetWorkerState()
    }

    this.rollCommandSent = false
    if (!stoppedByWorker || this.status !== 'idle') {
      this.status = 'idle'
      this.activeCardOverlaySlot = null
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      try {
        this.cardOverlay?.setRollingState?.({ running: false, autoTriggered: false })
      } catch {
        // ignore
      }
      if (!this.lastStopReason) {
        this.lastStopCode = 'user_stopped'
        this.lastStopReason = '已停止'
      }
      this._releaseLock()
      this._resolveStopWaiters()
      this._emitStatus({ event: 'stopped' })
    }
    this.suppressNextStopFeedback = false
    return { success: true, stopped: true }
  }

  async emergencyStop(reason = 'shortcut') {
    return this.stop(reason)
  }

  async _terminateWorker() {
    if (!isAlive(this.worker)) {
      this.worker = null
      this._resetWorkerState()
      return
    }
    const target = this.worker
    const closePromise = new Promise(resolve => {
      if (!isAlive(target) || typeof target.once !== 'function') {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 250)
      timer.unref?.()
      target.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    try {
      this._writeCommand({ cmd: 'shutdown' })
    } catch {
      // ignore
    }
    await closePromise
    if (isAlive(target)) {
      await this._killWorker(target)
    }
    if (this.worker === target) this.worker = null
    this._resetWorkerState()
  }

  /** 关闭玩法洗词功能时停止运行、隐藏浮窗并彻底终止常驻 RapidOCR worker 进程。 */
  async shutdown() {
    this.watchDesired = false
    await this.stop('shutdown')
    await this._terminateWorker()
    try {
      this.feedbackOverlay?.hide?.()
    } catch {
      // ignore
    }
    try {
      this.cardOverlay?.setEnabled?.(false)
      this.cardOverlay?.hideAll?.({ clearCards: true })
    } catch {
      // ignore
    }
    this._releaseLock()
    this._emitStatus({ event: 'shutdown' })
    return { success: true, status: this.getStatus() }
  }

  async cleanup() {
    this.watchDesired = false
    await this.stop('shutdown')
    await this._terminateWorker()
    try {
      this.feedbackOverlay?.close?.()
    } catch {
      // ignore
    }
    try {
      this.cardOverlay?.close?.()
    } catch {
      // ignore
    }
    this._releaseLock()
  }
}
