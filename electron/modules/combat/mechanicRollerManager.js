/** 地图内特殊玩法自动洗词条主进程管理器：单一本地常驻 RapidOCR 视觉进程 + 解耦输入通道（本地直行 / 提权 Host 单步代理） + 全局互斥锁 + 双路急停。 */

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
import {
  normalizeAutomationTiming,
  pythonAutomationTiming
} from '../../../shared/operationDelay.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import {
  getElevatedAutomation as defaultGetElevatedAutomation
} from '../elevatedAutomation/index.js'
import { stopPythonProcess as defaultStopPythonProcess } from '../python/process.js'
import { withDefaultNativeThreadEnv } from '../python/launcher.js'
import { createEventLineParser } from '../python/pythonEventProcess.js'
import { getSharedPythonLogBuffer } from '../system/diagnosticCollectors.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const LOCK_OWNER = 'map-mechanic-roller'
export const WORKER_READY_TIMEOUT_MS = 45000
export const WORKER_PREWARM_READY_TIMEOUT_MS = 90000
const STOP_GRACE_MS = 1800
const DEFAULT_AUTO_REWARM_DELAY_MS = 600
const MAX_CONSECUTIVE_AUTO_REWARMS = 3
const DIAGNOSTIC_STOP_CODES = new Set([
  'card_lost',
  'missing_currency',
  'ambiguous_cards',
  'result_unknown',
  'screen_clipped',
  'occlusion_conflict',
  'window_changed',
  'cursor_read_failed',
  'ocr_failed',
  'runtime_error',
  'start_failed'
])
const MAX_DIAGNOSTIC_LOG_BYTES = 256 * 1024
const MAX_WORKER_STDERR_BUFFER_BYTES = 8 * 1024
const MAX_STDERR_SUMMARY_LENGTH = 220
const MAX_LAST_ERROR_LENGTH = 400
const CV2_CONTEXT_RE = /\bcv2\b|site-packages[\\/]+cv2|import\s+cv2/i
const CV2_LOAD_FAILURE_RE = /cv2[\\/]+__init__\.py|bootstrap\(\)|DLL load failed|recursion is detected|missing configuration file|ImportError|ModuleNotFoundError|PermissionError|OSError/i
const PYTHON_EXCEPTION_LINE_RE = /^(?:[A-Za-z_][\w.]*(?:Error|Exception)\b|(?:[A-Za-z_][\w.]*\s+)?(?:Error|Exception)\s*:)/i
export const MECHANIC_ROLLER_PYTHON_MODULES = Object.freeze([
  'cv2',
  'mss',
  'numpy',
  'onnxruntime',
  'rapidocr'
])

function truncateTailText(text, maxLength) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim()
  if (!normalized || normalized.length <= maxLength) return normalized
  return `...${normalized.slice(-(maxLength - 3))}`
}

export function formatMechanicWorkerStderrError(stderrText = '') {
  const rawLines = String(stderrText || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^\[INFO\]/i.test(line))
  if (!rawLines.length) return ''

  const filteredText = rawLines.join('\n')
  if (!/Traceback|Error|Exception/i.test(filteredText)) return ''

  const meaningfulLines = rawLines.filter(line => !/^[~^]+$/.test(line))
  if (!meaningfulLines.length) return ''

  let exceptionStartIdx = -1
  for (let i = meaningfulLines.length - 1; i >= 0; i -= 1) {
    if (PYTHON_EXCEPTION_LINE_RE.test(meaningfulLines[i])) {
      exceptionStartIdx = i
      break
    }
  }

  const tailRaw = exceptionStartIdx >= 0
    ? meaningfulLines.slice(exceptionStartIdx).join(' ')
    : meaningfulLines.slice(-3).join(' ')
  const tailSummary = truncateTailText(tailRaw, MAX_STDERR_SUMMARY_LENGTH)

  if (CV2_CONTEXT_RE.test(filteredText) && CV2_LOAD_FAILURE_RE.test(filteredText)) {
    const base = '内置视觉组件（cv2）缺失、损坏或被安全软件拦截，请检查杀毒软件隔离区并重新安装流放助手'
    const hasUsefulTail = Boolean(tailSummary && !/^Traceback\s*\(most recent call last\):?$/i.test(tailSummary))
    return hasUsefulTail ? `${base}（${tailSummary}）` : base
  }

  const fallbackText = exceptionStartIdx >= 0
    ? meaningfulLines.slice(exceptionStartIdx).join(' ')
    : meaningfulLines.slice(-4).join(' ')
  return truncateTailText(fallbackText, MAX_LAST_ERROR_LENGTH)
}

function buildMissingMechanicPythonError(runtime = null) {
  const detail = String(runtime?.error || '').trim()
  if (detail) return detail
  return `未找到具备 ${MECHANIC_ROLLER_PYTHON_MODULES.join('、')} 的 Python 3 运行时`
}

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
    elevatedAutomation = defaultGetElevatedAutomation,
    platform = process.platform,
    onStatus = () => {},
    resolveScriptPath = resolveMechanicRollerScriptPath,
    spawnWorker = null,
    spawnOperation = null,
    fallbackSpawn = undefined,
    stopProcess = defaultStopPythonProcess,
    diagnosticLogPath = '',
    pythonLogBuffer = null,
    autoRewarmDelayMs = DEFAULT_AUTO_REWARM_DELAY_MS,
    stopGraceMs = STOP_GRACE_MS,
    workerReadyTimeoutMs = WORKER_READY_TIMEOUT_MS,
    prewarmReadyTimeoutMs = WORKER_PREWARM_READY_TIMEOUT_MS,
    canUseFeature = null,
    appInfo = () => ({ isPackaged: false, resourcesPath: '', appPath: '' })
  } = {}) {
    this.python = python
    this.automationLock = automationLock
    this.feedbackOverlay = feedbackOverlay
    this.elevatedAutomation = elevatedAutomation
    this.platform = platform
    this.onStatus = onStatus
    this.resolveScriptPath = resolveScriptPath
    this.spawnWorker = typeof spawnWorker === 'function' ? spawnWorker : null
    this.spawnOperation = typeof spawnOperation === 'function' ? spawnOperation : null
    this._hasCustomFallbackSpawn = typeof fallbackSpawn === 'function'
    this.fallbackSpawn = this._hasCustomFallbackSpawn ? fallbackSpawn : defaultSpawn
    this.stopProcess = stopProcess
    this.diagnosticLogPath = typeof diagnosticLogPath === 'string' ? diagnosticLogPath.trim() : ''
    this.pythonLogBuffer = pythonLogBuffer
    this.autoRewarmDelayMs = Math.max(0, Number(autoRewarmDelayMs ?? DEFAULT_AUTO_REWARM_DELAY_MS))
    this.stopGraceMs = Math.max(30, Number(stopGraceMs ?? STOP_GRACE_MS))
    this.workerReadyTimeoutMs = Math.max(10, Number(workerReadyTimeoutMs ?? WORKER_READY_TIMEOUT_MS))
    this.prewarmReadyTimeoutMs = Math.max(this.workerReadyTimeoutMs, Number(prewarmReadyTimeoutMs ?? WORKER_PREWARM_READY_TIMEOUT_MS))
    this.canUseFeature = typeof canUseFeature === 'function' ? canUseFeature : null
    this.appInfo = appInfo

    this.worker = null
    this.retiredWorkers = new WeakSet()
    this._killingWorkers = new Set()
    this.workerReady = false
    this.workerWarming = false
    this.workerReadyPromise = null
    this.resolveWorkerReady = null
    this.rejectWorkerReady = null
    this._workerReadyTimer = null
    this._workerReadyTimerChild = null
    this._workerReadyStartedAt = 0
    this._workerReadyTimeoutHandler = null
    this._ensureSeq = 0
    this.visionInitCount = 0
    this.visionProcessPrivilege = 'unknown' // standard | elevated_inherited | unknown
    this.inputChannelMode = 'uninitialized' // local | elevated_host | uninitialized
    this.inputChannelReady = false
    this.configGeneration = 0
    this._lastRuntimeConfigSignature = ''
    this._stopAckRequestId = ''
    this._stopAcked = false
    this._stopInFlightPromise = null
    this._stopInFlightIsShutdown = false
    this._hostCancelPending = false
    this._hostCancelUnconfirmed = false
    this._deferredWorkerStoppedEvent = null
    this._resolvedPythonPath = ''
    this._drainingSlowOcr = false
    this._activeRunId = ''
    this._activeSessionId = ''
    this._activeSessionGeneration = 0
    this._drainingRunId = ''
    this._pendingDrainedStops = 0
    this._inFlightRemoteSteps = 0
    this._shuttingDown = false
    this._cleanedUp = false
    this._autoRewarmTimer = null
    this._consecutiveAutoRewarms = 0

    this.status = 'idle' // idle | starting | running | stopping
    this.statusSeq = 0
    this.runGeneration = 0
    this.rollCommandSent = false
    this.emergencyStopShortcut = ''
    this.operations = 0
    this.completedRounds = 0
    this.rollsPerSecond = 0
    this.avgRoundMs = 0
    this.pacingMode = 'auto'
    this.targetBeatMs = 0
    this.measuredBeatMs = 0
    this.warmupTimings = null
    this.lastStopCode = ''
    this.lastStopReason = ''
    this.lastError = ''
    this.lastObservation = null
    this.lastDecision = null
    this.observationSeq = 0
    this.stopWaiters = []
    this.lockHeld = false
    this.suppressNextStopFeedback = false
    this._matchPreviewActive = false

    this.runtimeConfig = null
    this.latestAutomationTiming = null
    this.activeRollAnchor = null
    this.activeRollCardRegion = null
    this._boundBroker = null
    this._disposeBrokerListener = null
    this._bindBrokerDisconnectedListener()
  }

  _isFeatureAuthorized() {
    if (!this.canUseFeature) return true
    try {
      return Boolean(this.canUseFeature())
    } catch {
      return false
    }
  }

  _isRuntimeEnabled() {
    return Boolean(this.runtimeConfig && this.runtimeConfig.enabled === true)
  }

  _isWorkerAllowedForPrewarm() {
    if (this._cleanedUp || this._shuttingDown) return false
    if (!this._isFeatureAuthorized()) return false
    if (!this._isRuntimeEnabled()) return false
    return true
  }

  getStatus() {
    const alive = isAlive(this.worker)
    const visionReady = Boolean(this.workerReady && alive)
    return {
      status: this.status,
      statusSeq: this.statusSeq,
      running: this.status === 'running' || this.status === 'starting',
      workerReady: visionReady,
      visionWorkerReady: visionReady,
      workerWarming: Boolean(this.workerWarming && !this.workerReady && alive),
      processId: alive ? this.worker.pid : null,
      visionWorkerPid: alive ? this.worker.pid : null,
      visionInitCount: this.visionInitCount,
      visionProcessPrivilege: this.visionProcessPrivilege,
      inputChannelMode: this.inputChannelMode,
      inputChannelReady: this.inputChannelReady,
      operations: this.operations,
      completedRounds: this.completedRounds,
      rollsPerSecond: this.rollsPerSecond,
      avgRoundMs: this.avgRoundMs,
      pacingMode: this.pacingMode,
      targetBeatMs: this.targetBeatMs,
      measuredBeatMs: this.measuredBeatMs,
      warmupTimings: this.warmupTimings,
      lastStopCode: this.lastStopCode,
      lastStopReason: this.lastStopReason,
      lastError: this.lastError,
      lastObservation: this.lastObservation,
      lastDecision: this.lastDecision,
      observationSeq: this.observationSeq
    }
  }

  _appendDiagnosticRecord(record = {}) {
    if (!this.diagnosticLogPath) return
    try {
      const dir = path.dirname(this.diagnosticLogPath)
      fs.mkdirSync(dir, { recursive: true })
      try {
        const stat = fs.statSync(this.diagnosticLogPath)
        if (stat.size >= MAX_DIAGNOSTIC_LOG_BYTES) {
          const prev = fs.readFileSync(this.diagnosticLogPath, 'utf8')
          const lines = prev.split('\n').filter(Boolean)
          fs.writeFileSync(this.diagnosticLogPath, `${lines.slice(-120).join('\n')}\n`, 'utf8')
        }
      } catch {
        // 文件尚不存在时忽略裁剪
      }
      const line = `${JSON.stringify({ timestamp: new Date().toISOString(), ...record })}\n`
      fs.appendFileSync(this.diagnosticLogPath, line, 'utf8')
    } catch {
      // 诊断落盘失败不阻断主进程流程
    }
  }

  _clearFeedbackHighlightsBeforeRoll() {
    if (!this.feedbackOverlay) return
    try {
      this.feedbackOverlay.clearHighlights?.()
    } catch {
      // 忽略清理残留高亮框异常
    }
  }

  _notifyFeedbackOverlay(payload = {}) {
    if (!this.feedbackOverlay || typeof this.feedbackOverlay.showForStatus !== 'function') return
    if (payload.event === 'stopped' && this.suppressNextStopFeedback) {
      this.suppressNextStopFeedback = false
      return
    }
    try {
      if (payload.lastStopCode === 'matched' && payload.event === 'stopped' && this.diagnosticLogPath) {
        const run = this.runGeneration
        const receivedAt = this.matchReceivedAt
        this.feedbackOverlay.showForStatus(payload, {
          onFrame: timing => this._recordMatchTiming({ event: 'match_frame', run, receivedAt, ...timing })
        })
      } else {
        this.feedbackOverlay.showForStatus(payload)
      }
    } catch {
      // 状态浮窗展示异常不阻断主进程流程
    }
  }

  _recordMatchTiming(record) {
    // 复用有界诊断日志，避免在转发预览前同步访问磁盘。
    if (this.diagnosticLogPath) setImmediate(() => this._appendDiagnosticRecord(record))
  }

  _traceMatch(child, event) {
    const now = Date.now()
    this.matchReceivedAt = now
    const { decidedAt, emittedAt, recognitionMs, decisionAndRetryMs, verifyMs, postMatch } = event.matchTiming || {}
    const { hostReadAt, hostSendAt, receivedAt } = child.stdoutTiming || {}
    // Python 和 Electron 的系统时钟精度不同，同毫秒事件可能相差一个时钟刻度。
    const delta = (end, start) => Number.isFinite(end) && Number.isFinite(start) ? Math.max(0, end - start) : undefined
    this._recordMatchTiming({
      event: 'match_timing', stage: event.event, run: this.runGeneration, operations: event.operations,
      elevated: Boolean(child.isRemoteElevated), recognitionMs, decisionAndRetryMs, postMatch, verifyMs,
      decidedAt, emittedAt, receivedAt: now, decisionToEmitMs: delta(emittedAt, decidedAt),
      workerToHostMs: delta(hostReadAt, emittedAt), hostQueueMs: delta(hostSendAt, hostReadAt),
      pipeToMainMs: delta(receivedAt, hostSendAt), emitToMainMs: delta(now, emittedAt),
      mainLagMaxMs: Math.max(this.mainLagMaxMs || 0, now - (this.lastMainTick || now) - 100),
      rendererReady: Boolean(this.feedbackOverlay?.rendererReady), alreadyPreviewed: Boolean(event.alreadyPreviewed)
    })
  }

  _emitStatus(extra = {}) {
    this.statusSeq += 1
    const { skipOverlayNotify = false, ...restExtra } = extra || {}
    const payload = { ...this.getStatus(), ...restExtra }
    const shouldNotifyOverlay = !skipOverlayNotify && (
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

  _cancelAutoRewarm() {
    if (this._autoRewarmTimer !== null) {
      clearTimeout(this._autoRewarmTimer)
      this._autoRewarmTimer = null
    }
  }

  _scheduleBackgroundRewarm() {
    this._cancelAutoRewarm()
    if (this._cleanedUp || this._shuttingDown) return
    if (!this._isFeatureAuthorized()) return
    if (this.runtimeConfig?.enabled !== true) return
    if (this.status !== 'idle') return
    if (isAlive(this.worker) || this.workerReadyPromise) return
    if (this._consecutiveAutoRewarms >= MAX_CONSECUTIVE_AUTO_REWARMS) return

    const expectedGen = this.configGeneration
    this._consecutiveAutoRewarms += 1
    const backoffFactor = Math.min(4, Math.pow(2, Math.max(0, this._consecutiveAutoRewarms - 1)))
    const delayMs = this.autoRewarmDelayMs * backoffFactor
    this._autoRewarmTimer = setTimeout(() => {
      this._autoRewarmTimer = null
      if (this._cleanedUp || this._shuttingDown) return
      if (this.configGeneration !== expectedGen) return
      if (!this._isFeatureAuthorized()) return
      if (this.runtimeConfig?.enabled !== true || this.status !== 'idle') return
      if (isAlive(this.worker) || this.workerReadyPromise) return
      void this.prewarm({ primeOverlay: false, prewarmWorker: true }).catch(() => {})
    }, delayMs)
    this._autoRewarmTimer?.unref?.()
  }

  _bindBrokerDisconnectedListener() {
    const broker = this._resolveElevatedBroker()
    if (broker === this._boundBroker) return
    this._disposeBrokerListener?.()
    this._disposeBrokerListener = null
    this._boundBroker = broker || null
    if (!broker || typeof broker.on !== 'function') return
    // 权限与执行彻底解耦：绝不监听 broker.connected 重拉或替换已常驻 OCR Worker！
    // 仅监听 disconnected，以便在 elevated_host 运行期间管道意外断开时及时通知 Worker 停机（不杀健康 OCR 进程、不自动切回本地）。
    const onDisconnected = () => {
      if (this.inputChannelMode === 'elevated_host') {
        this.inputChannelReady = false
      }
      if (
        this.inputChannelMode === 'elevated_host'
        && (this.status === 'running' || this.status === 'starting')
        && this.rollCommandSent
        && isAlive(this.worker)
      ) {
        try {
          this._writeCommand({
            cmd: 'host_disconnected',
            runId: this._activeRunId,
            reason: '高权限输入通道连接已断开，结果未知，已安全停机'
          })
        } catch {
          // 忽略写入异常
        }
      }
    }
    broker.on('disconnected', onDisconnected)
    this._disposeBrokerListener = () => {
      broker.removeListener?.('disconnected', onDisconnected)
      broker.off?.('disconnected', onDisconnected)
    }
  }

  _retireWorker(child) {
    if (!child) return
    this.retiredWorkers.add(child)
    if (this.worker === child) {
      this.worker = null
    }
  }

  _isActiveWorker(child) {
    return Boolean(child && this.worker === child && !this.retiredWorkers.has(child))
  }

  _resolveFeedbackEmergencyShortcut() {
    if (typeof this.feedbackOverlay?.resolveEmergencyStopShortcut !== 'function') return ''
    try {
      return String(this.feedbackOverlay.resolveEmergencyStopShortcut() || '').trim()
    } catch {
      return ''
    }
  }

  _resolveEmergencyStopShortcut(explicit = '') {
    const fromArg = String(explicit || '').trim()
    if (fromArg) return fromArg
    const fromOverlay = this._resolveFeedbackEmergencyShortcut()
    if (fromOverlay) return fromOverlay
    return String(this.runtimeConfig?.emergencyStopShortcut || '').trim()
  }

  async _resolvePythonRuntime() {
    if (typeof this.python?.resolvePythonRuntimeAsync === 'function') {
      const runtime = await this.python.resolvePythonRuntimeAsync([...MECHANIC_ROLLER_PYTHON_MODULES])
      if (runtime?.ready && runtime?.path) {
        this._resolvedPythonPath = runtime.path
        return { path: runtime.path, error: '' }
      }
      return { path: null, error: buildMissingMechanicPythonError(runtime) }
    }
    if (typeof this.python?.detectPythonPathWithModules === 'function') {
      const found = this.python.detectPythonPathWithModules([...MECHANIC_ROLLER_PYTHON_MODULES])
      if (found) {
        this._resolvedPythonPath = found
        return { path: found, error: '' }
      }
      return { path: null, error: buildMissingMechanicPythonError() }
    }
    const found = this.python?.detectPythonPath?.()
    if (found) {
      this._resolvedPythonPath = found
      return { path: found, error: '' }
    }
    return { path: null, error: '未找到 Python 可执行文件' }
  }

  /**
   * 零权限探测、零 UAC 常驻视觉/OCR 预热：
   * - prewarmWorker=false 时仅预挂载零鼠标钩子状态浮窗（供应用启动期使用，零 Python/ONNX CPU 与内存开销）；
   * - prewarmWorker=true 时直接以本地常驻进程启动单一视觉/OCR Worker（完全退出权限探测，绝不弹 UAC、绝不因游戏提权而销毁重建）。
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
    if (this._cleanedUp || this._shuttingDown) {
      return { success: false, prewarmed: false, skipped: true, reason: 'shutting_down' }
    }
    if (!this._isFeatureAuthorized()) {
      return { success: false, prewarmed: false, skipped: true, reason: 'unauthorized' }
    }
    if (!this._isRuntimeEnabled()) {
      return { success: false, prewarmed: false, skipped: true, reason: 'disabled' }
    }
    const myConfigGen = this.configGeneration
    this._cancelAutoRewarm()
    if (isAlive(this.worker) && this.workerReady) {
      return { success: true, prewarmed: true, alreadyReady: true }
    }
    if (this.workerReadyPromise) {
      return { success: true, prewarmed: true, inProgress: true }
    }

    const { path: pythonPath, error: pythonError } = await this._resolvePythonRuntime()
    if (!pythonPath) {
      return {
        success: false,
        prewarmed: false,
        skipped: true,
        reason: 'python_unavailable',
        ...(pythonError ? { error: pythonError } : {})
      }
    }
    if (this._cleanedUp || this._shuttingDown) {
      return { success: false, prewarmed: false, skipped: true, reason: 'shutting_down' }
    }
    if (this.configGeneration !== myConfigGen || !this._isWorkerAllowedForPrewarm()) {
      return { success: false, prewarmed: false, skipped: true, reason: 'config_changed_or_disabled' }
    }
    if (isAlive(this.worker) && this.workerReady) {
      return { success: true, prewarmed: true, alreadyReady: true }
    }
    if (this.workerReadyPromise) {
      return { success: true, prewarmed: true, inProgress: true }
    }

    try {
      await this.ensureWorker({ pythonPath, expectedConfigGeneration: myConfigGen, prewarm: true })
      return {
        success: true,
        prewarmed: true
      }
    } catch (error) {
      const errorCode = String(error?.code || '').trim()
      return {
        success: false,
        prewarmed: false,
        error: error?.message || String(error),
        ...(errorCode ? { code: errorCode, errorCode } : {}),
        ...(error?.telemetryReported ? { telemetryReported: true } : {})
      }
    }
  }

  _releaseLock() {
    clearInterval(this.mainLagTimer)
    this.mainLagTimer = null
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

  /**
   * 解析并就绪当前轮次的输入执行通道（与视觉/OCR 进程完全解耦，绝不触碰或重启已常驻 OCR 进程）。
   * 返回 { inputMode: 'local' | 'elevated_host', ready: true }。
   */
  async _resolveInputChannelForStart({ pythonPath = '' } = {}) {
    this._bindBrokerDisconnectedListener()
    const broker = this._resolveElevatedBroker()
    if (this.platform !== 'win32' || !broker) {
      this.inputChannelMode = 'local'
      this.inputChannelReady = true
      return { inputMode: 'local', ready: true }
    }

    let currentElevated = null
    if (typeof broker.isCurrentProcessElevated === 'function') {
      try {
        currentElevated = await broker.isCurrentProcessElevated(pythonPath)
      } catch {
        currentElevated = broker.currentElevatedCache ?? null
      }
    } else if (typeof broker.currentElevatedCache === 'boolean') {
      currentElevated = broker.currentElevatedCache
    }

    if (currentElevated === true) {
      // 主程序本身已以管理员权限运行（CreateProcessW 继承高权限令牌）：如实标记，不谎称普通权限
      this.visionProcessPrivilege = 'elevated_inherited'
      this.inputChannelMode = 'local'
      this.inputChannelReady = true
      return { inputMode: 'local', ready: true }
    }
    if (currentElevated === false && this.visionProcessPrivilege === 'unknown') {
      this.visionProcessPrivilege = 'standard'
    }

    let needElevated = Boolean(broker.hasActiveConnection?.())
    if (!needElevated && typeof broker.shouldUseElevatedHost === 'function') {
      try {
        needElevated = Boolean(await broker.shouldUseElevatedHost({ pythonPath }))
      } catch (error) {
        // 严格 fail-closed：游戏权限探测异常绝不静默降级回本地点击，必须明确中止启动！
        this.inputChannelReady = false
        const probeErr = new Error(error?.message || '检测目标游戏权限失败，为防误切本地通道已中止启动')
        probeErr.code = String(error?.code || 'ELEVATION_PROBE_FAILED')
        throw probeErr
      }
    }
    if (!needElevated && broker.hasActiveConnection?.()) {
      needElevated = true
    }

    if (!needElevated) {
      this.inputChannelMode = 'local'
      this.inputChannelReady = true
      return { inputMode: 'local', ready: true }
    }

    // 目标游戏需要高权限输入：仅建立/复用 host.py 提权输入连接，绝不重启或触碰已常驻视觉/OCR 进程！
    if (!broker.hasActiveConnection?.()) {
      if (typeof broker.ensureConnected !== 'function') {
        this.inputChannelMode = 'elevated_host'
        this.inputChannelReady = false
        const err = new Error('高权限输入通道不可用，无法向管理员权限游戏发送操作')
        err.code = 'ELEVATED_HOST_UNAVAILABLE'
        throw err
      }
      await broker.ensureConnected()
    }
    if (typeof broker.executeMechanicStep !== 'function') {
      this.inputChannelMode = 'elevated_host'
      this.inputChannelReady = false
      const err = new Error('高权限自动化通道不支持玩法单步执行协议')
      err.code = 'MECHANIC_STEP_UNSUPPORTED'
      throw err
    }
    const caps = broker.connection?.capabilities
    if (Array.isArray(caps) && !caps.includes('mechanic-step-v1')) {
      this.inputChannelMode = 'elevated_host'
      this.inputChannelReady = false
      const err = new Error('高权限自动化 Host 版本过旧，不支持 mechanic-step-v1 玩法单步协议')
      err.code = 'MECHANIC_STEP_UNSUPPORTED'
      throw err
    }
    this.inputChannelMode = 'elevated_host'
    this.inputChannelReady = true
    return { inputMode: 'elevated_host', ready: true }
  }

  async ensureWorker({
    pythonPath: preResolvedPythonPath = '',
    expectedConfigGeneration = null,
    prewarm = false
  } = {}) {
    this._cancelAutoRewarm()
    this._bindBrokerDisconnectedListener()
    const checkStaleConfig = () => {
      if (this._cleanedUp || this._shuttingDown) {
        throw Object.assign(new Error('玩法洗词正在关闭，已取消启动工作进程'), { code: 'CANCELLED' })
      }
      if (!this._isFeatureAuthorized()) {
        throw Object.assign(new Error('当前状态未授权启用玩法洗词'), { code: 'SERVER_FEATURE_UNAVAILABLE' })
      }
      if (expectedConfigGeneration !== null && this.configGeneration !== expectedConfigGeneration) {
        throw Object.assign(new Error('配置代际已变更，已取消过期的启动或预热请求'), { code: 'CANCELLED' })
      }
      if (!this._isRuntimeEnabled()) {
        throw Object.assign(new Error('玩法洗词未启用或尚未同步启用配置，已取消启动或预热'), { code: 'DISABLED' })
      }
    }
    checkStaleConfig()

    // 零毫秒热路径：单一本地常驻视觉/OCR Worker 已就绪时直接复用（绝不因权限切换销毁重建）
    if (isAlive(this.worker) && this.workerReady) {
      return this.worker
    }

    const shouldRethrowJoinedInitError = (error) => {
      if (!error) return false
      if (error.code === 'OCR_INIT_TIMEOUT' || error.code === 'WARMUP_FAILED') return true
      if (error.telemetryReported === true) return true
      if (this._cleanedUp || this._shuttingDown || !this._isRuntimeEnabled() || !this._isFeatureAuthorized()) {
        return true
      }
      return false
    }

    if (this.workerReadyPromise) {
      if (!prewarm) {
        this._tightenWorkerReadyTimeoutForForegroundStart()
      }
      try {
        await this.workerReadyPromise
      } catch (error) {
        // 正在汇合等待的预热若刚发生明确初始化失败（OCR_INIT_TIMEOUT / WARMUP_FAILED / 已上报冷启动异常），
        // 直接透传避免连续等待两轮超时或无谓二次拉起必败 Worker；其他瞬态退出仍允许本次重试。
        if (shouldRethrowJoinedInitError(error)) {
          throw error
        }
      }
      if (isAlive(this.worker) && this.workerReady) {
        return this.worker
      }
    }

    let pythonPath = typeof preResolvedPythonPath === 'string' && preResolvedPythonPath.trim()
      ? preResolvedPythonPath.trim()
      : ''
    if (!pythonPath) {
      const resolved = await this._resolvePythonRuntime()
      if (!resolved.path) throw new Error(resolved.error || '未找到 Python 可执行文件')
      pythonPath = resolved.path
    } else {
      this._resolvedPythonPath = pythonPath
    }

    if (isAlive(this.worker) && this.workerReady) {
      return this.worker
    }
    if (this.workerReadyPromise) {
      if (!prewarm) {
        this._tightenWorkerReadyTimeoutForForegroundStart()
      }
      try {
        await this.workerReadyPromise
      } catch (error) {
        if (shouldRethrowJoinedInitError(error)) {
          throw error
        }
      }
      if (isAlive(this.worker) && this.workerReady) return this.worker
    }

    checkStaleConfig()
    const scriptPath = this.resolveScriptPath(this.appInfo())

    this._ensureSeq += 1
    this.workerReady = false
    this.workerWarming = true
    this.workerReadyPromise = new Promise((resolve, reject) => {
      this.resolveWorkerReady = resolve
      this.rejectWorkerReady = reject
    })

    const spawnEnv = {
      ...withDefaultNativeThreadEnv(process.env),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
      OC_DISABLE_DOT_ACCESS_WARNING: '1'
    }

    // 永远作为单一本地视觉/OCR 进程启动（不经提权 Host 拉起，保留线程数限制 env）
    let child
    if (this.spawnWorker) {
      child = this.spawnWorker({
        pythonPath,
        scriptPath,
        args: ['--mode', 'worker'],
        cwd: path.dirname(scriptPath),
        env: spawnEnv,
        stdin: 'pipe',
        resident: true
      })
    } else if (this._hasCustomFallbackSpawn) {
      child = this.fallbackSpawn(pythonPath, [scriptPath, '--mode', 'worker'], {
        shell: false,
        windowsHide: true,
        cwd: path.dirname(scriptPath),
        env: spawnEnv,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } else if (this.spawnOperation) {
      child = this.spawnOperation({
        pythonPath,
        scriptPath,
        args: ['--mode', 'worker'],
        cwd: path.dirname(scriptPath),
        env: spawnEnv,
        stdin: 'pipe',
        resident: true
      })
    } else {
      child = this.fallbackSpawn(pythonPath, [scriptPath, '--mode', 'worker'], {
        shell: false,
        windowsHide: true,
        cwd: path.dirname(scriptPath),
        env: spawnEnv,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    }

    this.worker = child
    this._emitStatus({ event: 'warming' })

    // 后台低优先级预热使用更宽容的冷启动超时（默认 90s），前台按热键冷启动默认 45s；
    // 高配机就绪即刻 emit('ready') 并清定时器，零额外等待；若后台预热进行中触发前台 start()，将立即收紧至 45s 上限。
    const readyTimeoutMs = prewarm ? this.prewarmReadyTimeoutMs : this.workerReadyTimeoutMs
    const onReadyTimeout = () => {
      if (!this._isActiveWorker(child)) return
      if (!this.workerReady) {
        const err = new Error('玩法洗词引擎初始化超时（RapidOCR 启动超时）')
        err.code = 'OCR_INIT_TIMEOUT'
        // 无论走本分支 _emitStatus 还是由在途 start() 的 catch 统一 _emitStatus，都会经 onStatus 上报一次，
        // 标记 telemetryReported=true 防止 IPC 包装层重复二次上报。
        err.telemetryReported = true
        const isSilentPrewarm = this.status === 'idle'
        const isStartInFlight = this.status === 'starting'
        this._retireWorker(child)
        this._resetWorkerState(err)
        if (!isStartInFlight) {
          this.lastError = err.message
          this._emitStatus({
            event: 'error',
            errorCode: 'OCR_INIT_TIMEOUT',
            error: err.message,
            ...(isSilentPrewarm ? { skipOverlayNotify: true, prewarm: true } : {})
          })
        }
        void this._trackAndKillWorker(child)
      }
    }
    this._workerReadyStartedAt = Date.now()
    this._armWorkerReadyTimer(child, readyTimeoutMs, onReadyTimeout)

    const parseOutput = createEventLineParser(
      event => this._handleWorkerEvent(child, event),
      () => {}
    )
    let workerStderrBuffer = ''
    child.stdout?.on('data', parseOutput)
    child.stderr?.on('data', chunk => {
      if (!this._isActiveWorker(child)) return
      const raw = String(chunk || '')
      if (!raw.trim()) return
      try {
        ;(this.pythonLogBuffer || getSharedPythonLogBuffer())?.push?.('map-mechanic-roller', raw)
      } catch {
        // 诊断日志写入失败不阻断工作进程监听
      }
      workerStderrBuffer = `${workerStderrBuffer}${raw}`
      if (workerStderrBuffer.length > MAX_WORKER_STDERR_BUFFER_BYTES) {
        workerStderrBuffer = workerStderrBuffer.slice(-MAX_WORKER_STDERR_BUFFER_BYTES)
      }
      const formatted = formatMechanicWorkerStderrError(workerStderrBuffer)
      if (formatted) {
        this.lastError = formatted
      }
    })
    child.on('error', error => {
      this._clearWorkerReadyTimer(child)
      this._handleWorkerExit(child, -1, error?.message || '玩法洗词进程启动失败', String(error?.code || ''))
    })
    child.on('close', code => {
      this._clearWorkerReadyTimer(child)
      parseOutput.flush()
      this._handleWorkerExit(child, code, '', '')
    })

    try {
      await this.workerReadyPromise
      if (
        this._cleanedUp
        || this._shuttingDown
        || !this._isFeatureAuthorized()
        || (expectedConfigGeneration !== null && this.configGeneration !== expectedConfigGeneration)
        || !this._isRuntimeEnabled()
      ) {
        if (this.worker === child) {
          await this._terminateWorker()
        } else {
          await this._trackAndKillWorker(child)
        }
        throw Object.assign(new Error('配置已关闭、未授权或代际变更，已回收过期工作进程'), { code: 'CANCELLED' })
      }
    } finally {
      this._clearWorkerReadyTimer(child)
    }
    return this.worker
  }

  /** 实时刷新自动化操作时序配置（供设置页修改延迟/固定时序后主进程即刻同步）。 */
  updateAutomationTiming(value = null) {
    const normalized = value ? normalizeAutomationTiming(value) : null
    this.latestAutomationTiming = normalized
    if (this.runtimeConfig) {
      this.runtimeConfig = {
        ...this.runtimeConfig,
        automationTiming: normalized
      }
      try {
        this._lastRuntimeConfigSignature = JSON.stringify(this.runtimeConfig)
      } catch {
        // ignore
      }
    }
    return normalized
  }

  /** 同步渲染层配置快照（总开关、预设与时序）：仅在配置实质变化时递增代际，同配置回传绝不杀预热或废掉补热计时器。 */
  syncRuntimeConfig(payload = {}) {
    if (!isPlainObject(payload)) {
      return { success: false, error: '玩法洗词运行时配置无效' }
    }
    const normalized = normalizeMechanicRollerConfig(payload.config || {})
    const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : Boolean(normalized.enabled)
    const preset = payload.preset ? payload.preset : getActiveMechanicPreset(normalized)
    const normalizedTiming = payload.automationTiming
      ? normalizeAutomationTiming(payload.automationTiming)
      : this.latestAutomationTiming
    if (payload.automationTiming) {
      this.latestAutomationTiming = normalizedTiming
    }
    this.pacingMode = normalized.pacingMode || 'auto'

    const nextRuntimeConfig = {
      enabled,
      config: { ...normalized, enabled },
      preset,
      emergencyStopShortcut: String(payload.emergencyStopShortcut || this.emergencyStopShortcut || '').trim(),
      automationTiming: normalizedTiming || null
    }
    let nextSig = ''
    try {
      nextSig = JSON.stringify(nextRuntimeConfig)
    } catch {
      nextSig = ''
    }
    if (nextSig && nextSig === this._lastRuntimeConfigSignature) {
      return {
        success: true,
        enabled,
        configGeneration: this.configGeneration,
        unchanged: true
      }
    }

    this._lastRuntimeConfigSignature = nextSig
    this.configGeneration += 1
    this.runtimeConfig = nextRuntimeConfig

    if (!enabled) {
      this._cancelAutoRewarm()
      // 禁用态同步置位 workerReady=false，并结算挂起中的预热 promise（绝不永远 pending），异步停止运行并回收常驻模型进程
      const hadActive = this.status !== 'idle' || isAlive(this.worker) || Boolean(this.workerReadyPromise)
      if (!isAlive(this.worker) && this.workerReadyPromise) {
        this._resetWorkerState(Object.assign(new Error('玩法洗词已关闭，预热已取消'), { code: 'DISABLED' }))
      } else {
        this.workerReady = false
        this.workerWarming = false
      }
      if (hadActive) {
        void (async () => {
          try {
            if (this.status !== 'idle') {
              await this.stop('shutdown')
            }
            if (this.runtimeConfig?.enabled === false) {
              await this._terminateWorker(Object.assign(new Error('玩法洗词已关闭，预热已取消'), { code: 'DISABLED' }))
            }
          } catch {
            // 忽略禁用清理异步异常
          }
        })()
      }
    } else {
      this._consecutiveAutoRewarms = 0
      try {
        this.feedbackOverlay?.prime?.()
      } catch {
        // 浮窗预挂载异常不阻断运行时配置同步
      }
    }
    return {
      success: true,
      enabled,
      configGeneration: this.configGeneration
    }
  }

  /** 汉化切换轻刷新：不杀、不重启常驻 OCR Worker，仅刷新语言上下文。 */
  refreshLanguage(languageContext = {}) {
    const language = typeof languageContext === 'string'
      ? languageContext
      : String(languageContext?.language || languageContext?.gameLanguage || 'zh')
    if (!isAlive(this.worker) || !this.workerReady) {
      return { success: true, refreshed: false, workerAlive: isAlive(this.worker) }
    }
    try {
      this._writeCommand({
        cmd: 'refresh_language',
        requestId: randomUUID(),
        language
      })
      return { success: true, refreshed: true, workerAlive: true, language }
    } catch {
      return { success: false, refreshed: false, workerAlive: isAlive(this.worker) }
    }
  }

  _clearWorkerReadyTimer(expectedChild = null) {
    if (expectedChild && this._workerReadyTimerChild && this._workerReadyTimerChild !== expectedChild) {
      return
    }
    if (this._workerReadyTimer !== null) {
      clearTimeout(this._workerReadyTimer)
      this._workerReadyTimer = null
    }
    this._workerReadyTimerChild = null
    this._workerReadyStartedAt = 0
    this._workerReadyTimeoutHandler = null
  }

  _armWorkerReadyTimer(child, timeoutMs, onTimeout) {
    if (this._workerReadyTimer !== null) {
      clearTimeout(this._workerReadyTimer)
      this._workerReadyTimer = null
    }
    const delay = Math.max(0, Number(timeoutMs) || 0)
    this._workerReadyTimerChild = child
    this._workerReadyTimeoutHandler = onTimeout
    this._workerReadyTimer = setTimeout(() => {
      if (this._workerReadyTimerChild === child) {
        this._workerReadyTimer = null
        this._workerReadyTimerChild = null
        this._workerReadyStartedAt = 0
        this._workerReadyTimeoutHandler = null
      }
      onTimeout()
    }, delay)
    this._workerReadyTimer.unref?.()
    return this._workerReadyTimer
  }

  _tightenWorkerReadyTimeoutForForegroundStart() {
    if (!this.workerReadyPromise || !this._workerReadyTimeoutHandler || !this._workerReadyTimerChild) return
    const startedAt = this._workerReadyStartedAt || Date.now()
    const elapsedMs = Math.max(0, Date.now() - startedAt)
    const remainingMs = Math.max(0, this.workerReadyTimeoutMs - elapsedMs)
    this._armWorkerReadyTimer(this._workerReadyTimerChild, remainingMs, this._workerReadyTimeoutHandler)
  }

  _resetWorkerState(settleError = null) {
    this._clearWorkerReadyTimer()
    const rejectPending = this.rejectWorkerReady
    this.workerReady = false
    this.workerWarming = false
    this.workerReadyPromise = null
    this.resolveWorkerReady = null
    this.rejectWorkerReady = null
    this._drainingSlowOcr = false
    this._activeRunId = ''
    this._activeSessionId = ''
    this._activeSessionGeneration = 0
    this._drainingRunId = ''
    this._pendingDrainedStops = 0
    this._inFlightRemoteSteps = 0
    if (rejectPending) {
      const err = settleError instanceof Error
        ? settleError
        : new Error(String(settleError || '玩法洗词工作进程已重置或关闭'))
      try {
        rejectPending(err)
      } catch {
        // ignore
      }
    }
  }

  async _killWorker(target) {
    if (!target || !isAlive(target)) return true
    try {
      return await this.stopProcess(target, {
        killTree: pid => this.python?.killPythonProcessTree?.(pid),
        releaseModifiers: this.status !== 'idle'
      })
    } catch {
      try { target.kill() } catch { /* ignore */ }
      return !isAlive(target)
    }
  }

  _trackAndKillWorker(target) {
    if (!target) return Promise.resolve(true)
    const task = this._killWorker(target).finally(() => {
      this._killingWorkers.delete(task)
    })
    this._killingWorkers.add(task)
    return task
  }

  async _awaitPendingWorkerKills() {
    if (!this._killingWorkers.size) return
    await Promise.allSettled([...this._killingWorkers])
  }

  async _handleWorkerStepRequest(child, event = {}) {
    if (!this._isActiveWorker(child)) return
    const stepRequestId = String(event.stepRequestId || '')
    const evRunId = String(event.runId || '')
    const stepReq = isPlainObject(event.request) ? event.request : null
    const seq = Number(stepReq?.seq) || 0

    const replyToWorker = receipt => {
      if (!this._isActiveWorker(child)) return
      try {
        this._writeCommand({
          cmd: 'mechanic_step_receipt',
          runId: evRunId,
          stepRequestId,
          receipt
        })
      } catch {
        // Worker 已退出时忽略回写异常
      }
    }

    if (
      this._drainingSlowOcr
      || this.status === 'stopping'
      || this.status === 'idle'
      || (this._activeRunId && evRunId && evRunId !== this._activeRunId)
    ) {
      replyToWorker({
        seq,
        state: 'cancelled',
        dispatchedPress: false,
        cancelled: true,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: 'user_stopped',
        errorMessage: '已停止，拒绝派发迟到的玩法单步请求'
      })
      return
    }

    if (this.inputChannelMode !== 'elevated_host' || !stepReq) {
      replyToWorker({
        seq,
        state: 'not_dispatched',
        dispatchedPress: false,
        cancelled: false,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: 'INVALID_INPUT_MODE',
        errorMessage: '当前未处于有效高权限输入通道，拒绝派发单步请求'
      })
      return
    }

    const broker = this._resolveElevatedBroker()
    if (!broker || typeof broker.executeMechanicStep !== 'function') {
      replyToWorker({
        seq,
        state: 'unknown',
        dispatchedPress: false,
        cancelled: false,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: 'HOST_DISCONNECTED',
        errorMessage: '高权限输入通道不可用，结果未知，已中止'
      })
      return
    }

    this._inFlightRemoteSteps += 1
    try {
      const receipt = await broker.executeMechanicStep(stepReq)
      replyToWorker(receipt)
    } catch (error) {
      replyToWorker({
        seq,
        state: 'unknown',
        dispatchedPress: false,
        cancelled: false,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: String(error?.code || 'HOST_DISCONNECTED'),
        errorMessage: error?.message || '高权限单步执行异常，结果未知，已中止'
      })
    } finally {
      this._inFlightRemoteSteps = Math.max(0, this._inFlightRemoteSteps - 1)
    }
  }

  _handleWorkerEvent(child, event = {}, readyTimer = null) {
    if (!this._isActiveWorker(child)) return
    const kind = String(event.event || '')
    if (this.diagnosticLogPath && (kind === 'match_preview' || kind === 'match_reverted' ||
      (kind === 'stopped' && event.stopCode === 'matched'))) this._traceMatch(child, event)
    if (kind === 'ready') {
      if (readyTimer) clearTimeout(readyTimer)
      this._clearWorkerReadyTimer(child)
      this.workerReady = true
      this.workerWarming = false
      this.visionInitCount += 1
      this.lastError = ''
      this._consecutiveAutoRewarms = 0
      if (isPlainObject(event.timings)) {
        this.warmupTimings = { ...event.timings }
      }
      const broker = this._resolveElevatedBroker()
      if (typeof event.processElevated === 'boolean') {
        this.visionProcessPrivilege = event.processElevated ? 'elevated_inherited' : 'standard'
      } else if (broker?.currentElevatedCache === true) {
        this.visionProcessPrivilege = 'elevated_inherited'
      } else if (broker?.currentElevatedCache === false) {
        this.visionProcessPrivilege = 'standard'
      }
      this.resolveWorkerReady?.(true)
      this.resolveWorkerReady = null
      this.rejectWorkerReady = null
      this._emitStatus({ event: 'ready', ...(this.warmupTimings ? { warmupTimings: this.warmupTimings } : {}) })
      return
    }
    if (kind === 'language_refreshed') {
      return
    }
    if (kind === 'mechanic_step_request') {
      void this._handleWorkerStepRequest(child, event)
      return
    }
    if (kind === 'mechanic_step_cancel') {
      const broker = this._resolveElevatedBroker()
      if (broker && typeof broker.cancelMechanicStep === 'function') {
        void broker.cancelMechanicStep({
          sessionId: String(event.sessionId || this._activeSessionId || ''),
          generation: Number.isInteger(Number(event.generation)) ? Number(event.generation) : (this._activeSessionGeneration || null),
          reason: String(event.reason || 'worker_cancel')
        }).catch(() => {})
      }
      return
    }
    if (kind === 'stop_ack') {
      // 仅以执行端明确确认「不再注入且按键均已释放」作为健康慢 OCR 保活依据（绝不把刚收到命令冒充释放确认）
      if (
        event.inputFrozen === true
        && event.inputReleased === true
        && (!this._stopAckRequestId || !event.requestId || String(event.requestId) === this._stopAckRequestId)
      ) {
        this._stopAcked = true
      }
      return
    }
    const eventRunId = String(event.runId || event.requestId || '')
    const isRunLifecycleEvent = (
      kind === 'started'
      || kind === 'progress'
      || kind === 'clicked'
      || kind === 'triggered'
      || kind === 'affix_patch_hint'
      || kind === 'match_preview'
      || kind === 'match_reverted'
    )
    // 排空期或旧 runId 的非 stopped 迟到事件一律丢弃，严禁污染新轮次状态或误弹浮窗！
    if (isRunLifecycleEvent) {
      if (this._drainingSlowOcr || (this._activeRunId && eventRunId && eventRunId !== this._activeRunId)) {
        return
      }
    }
    if (kind === 'started') {
      if (this.status === 'stopping' || !this.rollCommandSent) return
      this.status = 'running'
      this._matchPreviewActive = false
      this.operations = 0
      this.completedRounds = 0
      this.rollsPerSecond = 0
      this.avgRoundMs = 0
      this.targetBeatMs = 0
      this.measuredBeatMs = 0
      if (typeof event.pacingMode === 'string' && event.pacingMode) this.pacingMode = event.pacingMode
      this.lastStopCode = ''
      this.lastStopReason = ''
      this.lastError = ''
      if (
        !this.activeRollAnchor
        && isPlainObject(event.anchor)
        && Number.isFinite(Number(event.anchor.x))
        && Number.isFinite(Number(event.anchor.y))
      ) {
        this.activeRollAnchor = {
          x: Math.round(Number(event.anchor.x)),
          y: Math.round(Number(event.anchor.y))
        }
      }
      this._emitStatus({
        event: 'started',
        ...(event.windowBounds ? { windowBounds: event.windowBounds } : {})
      })
      return
    }
    if (kind === 'progress') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.completedRounds))) this.completedRounds = Number(event.completedRounds)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (typeof event.pacingMode === 'string' && event.pacingMode) this.pacingMode = event.pacingMode
      if (Number.isFinite(Number(event.targetBeatMs))) this.targetBeatMs = Number(event.targetBeatMs)
      if (Number.isFinite(Number(event.measuredBeatMs))) this.measuredBeatMs = Number(event.measuredBeatMs)
      if (event.observation) {
        if (event.observation.found !== false || !this.lastObservation?.found) {
          this.lastObservation = event.observation
        }
        this.observationSeq += 1
      }
      if (event.decision) this.lastDecision = event.decision
      this._emitStatus({ event: 'progress', message: event.message || '' })
      return
    }
    if (kind === 'clicked') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.completedRounds))) this.completedRounds = Number(event.completedRounds)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (typeof event.pacingMode === 'string' && event.pacingMode) this.pacingMode = event.pacingMode
      if (Number.isFinite(Number(event.targetBeatMs))) this.targetBeatMs = Number(event.targetBeatMs)
      if (Number.isFinite(Number(event.measuredBeatMs))) this.measuredBeatMs = Number(event.measuredBeatMs)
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
    if (kind === 'affix_patch_hint') {
      const hint = {
        code: String(event.code || 'green_color_mask'),
        consecutiveFrames: Number(event.consecutiveFrames) || 0,
        greenPixels: Number(event.greenPixels) || 0,
        effectiveAffixCount: Number(event.effectiveAffixCount) || 0,
        message: String(event.message || '连续检测到绿色文字特征被血条过滤屏蔽，可能受词缀颜色修改影响。')
      }
      this.affixPatchHint = hint
      this._emitStatus({
        event: 'affix_patch_hint',
        affixPatchHint: hint
      })
      return
    }
    if (kind === 'error') {
      this.lastError = String(event.error || '玩法洗词执行错误')
      const eventErrorCode = String(event.errorCode || '')
      const isWarmupError = !this.workerReady
      if (isWarmupError) {
        child._warmupErrorCode = eventErrorCode
        // 若正处于 start() 冷启动中，由 start() 的 catch 统一落盘状态、发一次 error 事件并通知浮窗，避免双重上报
        if (this.status === 'starting') {
          return
        }
        child._warmupTelemetryReported = true
      }
      const isSilentPrewarm = isWarmupError && this.status === 'idle'
      this._emitStatus({
        event: 'error',
        error: this.lastError,
        errorCode: eventErrorCode,
        stopCode: String(event.stopCode || ''),
        ...(isSilentPrewarm ? { skipOverlayNotify: true, prewarm: true } : {})
      })
      return
    }
    if (kind === 'match_preview') {
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      this.lastStopCode = String(event.stopCode || 'matched')
      this.lastStopReason = String(event.reason || '')
      if (event.observation) {
        if (event.observation.found !== false || !this.lastObservation?.found) {
          this.lastObservation = event.observation
        }
        this.observationSeq += 1
      }
      if (event.decision) this.lastDecision = event.decision
      this._matchPreviewActive = true
      // 浮窗创建时已常驻 WDA_EXCLUDEFROMCAPTURE，220ms 稳态复核截屏天然 100% 穿透不拍入绿框与横幅，直接秒弹命中浮窗
      const matchedRegions = Array.isArray(event.matchedScreenRegions) ? event.matchedScreenRegions : []
      this._notifyFeedbackOverlay({
        ...this.getStatus(),
        event: 'stopped',
        lastStopCode: this.lastStopCode,
        lastStopReason: this.lastStopReason,
        windowBounds: event.windowBounds || null,
        cardScreenRegion: event.cardScreenRegion || null,
        matchedScreenRegions: matchedRegions,
        ...(this.emergencyStopShortcut ? { emergencyStopShortcut: this.emergencyStopShortcut } : {})
      })
      this._emitStatus({
        event: 'match_preview',
        skipOverlayNotify: true,
        ...(event.observation ? { observation: event.observation } : {}),
        ...(event.decision ? { decision: event.decision } : {}),
        windowBounds: event.windowBounds || null,
        cardScreenRegion: event.cardScreenRegion || null,
        matchedScreenRegions: matchedRegions
      })
      return
    }
    if (kind === 'match_reverted') {
      this._matchPreviewActive = false
      this.lastStopCode = ''
      this.lastStopReason = ''
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (event.observation) {
        if (event.observation.found !== false || !this.lastObservation?.found) {
          this.lastObservation = event.observation
        }
        this.observationSeq += 1
      }
      if (event.decision) this.lastDecision = event.decision
      try {
        this.feedbackOverlay?.hide?.()
      } catch {
        // 忽略撤回误命中浮窗异常
      }
      this._emitStatus({
        event: 'progress',
        ...(event.observation ? { observation: event.observation } : {}),
        ...(event.decision ? { decision: event.decision } : {}),
        message: event.message || '检测到滞后回包覆盖，正在继续洗词…'
      })
      return
    }
    if (kind === 'stopped') {
      const eventRunId = String(event.runId || event.requestId || '')
      // 1. 排空期旧轮次迟到 stopped：消费排空态后静默返回，绝不打断/污染当前或后续新轮次状态！
      if (
        this._drainingSlowOcr
        && (
          !this.rollCommandSent
          || (eventRunId && this._drainingRunId && eventRunId === this._drainingRunId)
          || (eventRunId && this._activeRunId && eventRunId !== this._activeRunId)
        )
      ) {
        this._pendingDrainedStops = Math.max(0, this._pendingDrainedStops - 1)
        if (this._pendingDrainedStops === 0) {
          this._drainingSlowOcr = false
          this._drainingRunId = ''
        }
        return
      }
      // 2. 当前已有新活跃轮次，若该 stopped 携带的 runId 不匹配当前活跃轮次（或有未消费的旧排空计数），静默丢弃！
      if (this._activeRunId && eventRunId && eventRunId !== this._activeRunId) {
        if (this._pendingDrainedStops > 0) {
          this._pendingDrainedStops = Math.max(0, this._pendingDrainedStops - 1)
          if (this._pendingDrainedStops === 0) {
            this._drainingSlowOcr = false
            this._drainingRunId = ''
          }
        }
        return
      }
      // 3. 闲置期迟到 stopped：忽略
      const wasActiveRun = this.rollCommandSent || this.status === 'running' || this.status === 'stopping'
      if (!wasActiveRun) {
        this._drainingSlowOcr = false
        this._drainingRunId = ''
        this._pendingDrainedStops = 0
        return
      }
      this._drainingSlowOcr = false
      this._drainingRunId = ''
      this._pendingDrainedStops = 0
      this._activeRunId = ''
      this.rollCommandSent = false
      if (Number.isFinite(Number(event.operations))) this.operations = Number(event.operations)
      if (Number.isFinite(Number(event.completedRounds))) this.completedRounds = Number(event.completedRounds)
      if (Number.isFinite(Number(event.rollsPerSecond))) this.rollsPerSecond = Number(event.rollsPerSecond)
      if (Number.isFinite(Number(event.avgRoundMs))) this.avgRoundMs = Number(event.avgRoundMs)
      if (typeof event.pacingMode === 'string' && event.pacingMode) this.pacingMode = event.pacingMode
      if (Number.isFinite(Number(event.targetBeatMs))) this.targetBeatMs = Number(event.targetBeatMs)
      if (Number.isFinite(Number(event.measuredBeatMs))) this.measuredBeatMs = Number(event.measuredBeatMs)
      this.lastStopCode = String(event.stopCode || '')
      this.lastStopReason = String(event.reason || '')
      if (event.observation) {
        if (event.observation.found !== false || !this.lastObservation?.found) {
          this.lastObservation = event.observation
        }
        this.observationSeq += 1
      }
      if (event.decision) this.lastDecision = event.decision
      const alreadyPreviewed = Boolean(
        event.alreadyPreviewed
        && this._matchPreviewActive
        && this.lastStopCode === 'matched'
        && !this.suppressNextStopFeedback
      )
      this._matchPreviewActive = false
      const stopAnchor = this.activeRollAnchor
      const stopCardRegion = this.activeRollCardRegion
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      if (DIAGNOSTIC_STOP_CODES.has(this.lastStopCode)) {
        this._appendDiagnosticRecord({
          stopCode: this.lastStopCode,
          reason: this.lastStopReason,
          operations: this.operations,
          anchor: stopAnchor,
          cardRegion: stopCardRegion,
          windowBounds: event.windowBounds || null,
          diagnostic: event.diagnostic || null
        })
      }
      // P0-1 红线门闩：elevated_host 停机期间，只要 Host 尚未确认释放输入（或已失败处于未确认锁定态），
      // 本地 Worker 先到达的 stopped 仅记录结果并唤醒 stopWaiters，严禁提前置 idle、严禁释锁、严禁广播 stopped！
      if (this._hostCancelPending || this._hostCancelUnconfirmed) {
        this._deferredWorkerStoppedEvent = { event, alreadyPreviewed }
        this._resolveStopWaiters()
        return
      }
      this.status = 'idle'
      this._activeSessionId = ''
      this._activeSessionGeneration = 0
      this._releaseLock()
      this._resolveStopWaiters()
      this._emitStatus({
        event: 'stopped',
        skipOverlayNotify: alreadyPreviewed,
        ...(event.observation ? { observation: event.observation } : {}),
        ...(event.decision ? { decision: event.decision } : {}),
        windowBounds: event.windowBounds || null,
        cardScreenRegion: event.cardScreenRegion || null,
        matchedScreenRegions: Array.isArray(event.matchedScreenRegions) ? event.matchedScreenRegions : [],
        autoTriggered: Boolean(event.autoTriggered)
      })
    }
  }

  _handleWorkerExit(child, code, errorMessage, errorCode = '') {
    if (!this._isActiveWorker(child)) return
    this._clearWorkerReadyTimer(child)
    this._retireWorker(child)
    const wasReady = this.workerReady
    const wasWarming = this.workerWarming
    const isColdStartInStart = !wasReady && this.status === 'starting' && !this.rollCommandSent
    const resolvedErrorCode = String(errorCode || child._warmupErrorCode || '').trim()
    const readyError = !wasReady
      ? Object.assign(
          new Error(errorMessage || this.lastError || `玩法洗词工作进程异常退出（code=${code}）`),
          resolvedErrorCode ? { code: resolvedErrorCode } : {},
          (child._warmupTelemetryReported || isColdStartInStart) ? { telemetryReported: true } : {}
        )
      : null
    this._resetWorkerState(readyError)
    if (isColdStartInStart) {
      // 前台 start() 冷启动期间进程预热失败或异常退出：不递增 runGeneration、不抢发泛化 stopped，
      // 交由在途 start() 的 catch 统一释放全局锁、置 idle、发出真实 error 事件/浮窗并准确上报 1 次遥测。
      if (isAlive(child)) {
        void this._trackAndKillWorker(child)
      }
      return
    }
    this.runGeneration += 1
    this.rollCommandSent = false

    const wasRunning = this.status === 'running' || this.status === 'starting' || this.status === 'stopping'
    this._matchPreviewActive = false
    this.activeRollAnchor = null
    this.activeRollCardRegion = null
    if (this._hostCancelPending || this._hostCancelUnconfirmed) {
      // Host 尚未确认释放输入：仅唤醒 stopWaiters，绝不提前释放互斥锁或置 idle！
      this._resolveStopWaiters()
      return
    }
    this.status = 'idle'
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
    // 模块仍处于启用态且非主动关闭时，后台按限次退避自动补预热常驻 Worker（兼容 ready 与 warming 期间异常退出）
    if (wasReady || wasWarming) {
      this._scheduleBackgroundRewarm()
    }
  }

  _buildPythonConfig(payload = {}) {
    const normalized = normalizeMechanicRollerConfig(payload.config || {})
    const preset = payload.preset ? payload.preset : getActiveMechanicPreset(normalized)
    const validation = validateMechanicPreset(preset)
    if (!validation.isValid) {
      throw new Error(validation.errors[0] || '玩法洗词规则配置无效')
    }
    const timing = pythonAutomationTiming(
      payload.automationTiming || this.latestAutomationTiming || this.runtimeConfig?.automationTiming
    )
    const triggerSource = String(payload.triggerSource || '').trim()
    const isCardOverlayTrigger = triggerSource === 'card-overlay'
    const anchor = isCardOverlayTrigger
      && isPlainObject(payload.anchor)
      && Number.isFinite(Number(payload.anchor.x))
      && Number.isFinite(Number(payload.anchor.y))
      ? { x: Math.round(Number(payload.anchor.x)), y: Math.round(Number(payload.anchor.y)) }
      : null
    const cardRegion = isCardOverlayTrigger && isPlainObject(payload.cardRegion) ? payload.cardRegion : null
    const speedSnapshot = sharedAutomationSpeedProfileService.getSnapshot({
      operationType: 'mechanic',
      point: anchor,
      region: cardRegion
    })
    const diagnosticDir = this.diagnosticLogPath
      ? path.join(path.dirname(this.diagnosticLogPath), 'mechanic-roller-failures')
      : ''
    return {
      preset,
      stopOnMouseMove: normalized.stopOnMouseMove,
      mouseMoveThresholdPx: normalized.mouseMoveThresholdPx,
      pacingMode: normalized.pacingMode,
      afterClickDelayMs: normalized.afterClickDelayMs,
      maxNotFoundRounds: normalized.maxNotFoundRounds,
      maxMissingCurrencyRounds: normalized.maxMissingCurrencyRounds,
      maxStagnantRounds: normalized.maxStagnantRounds,
      playSoundOnStop: normalized.playSoundOnStop,
      ...(diagnosticDir ? { diagnosticDir } : {}),
      ...(triggerSource ? { triggerSource } : {}),
      ...(anchor ? { anchor } : {}),
      ...(cardRegion ? { cardRegion } : {}),
      environment_key: speedSnapshot.environmentKey,
      ...(speedSnapshot.profile ? { adaptive_profile: speedSnapshot.profile } : {}),
      ...timing
    }
  }

  _reportStartRejection({
    reasonCode = 'start_failed',
    error = '启动玩法洗词失败',
    triggerSource = '',
    emergencyStopShortcut = '',
    emitStatus = false
  } = {}) {
    const message = String(error || '启动玩法洗词失败')
    const code = String(reasonCode || 'start_failed')
    const resolvedStopShortcut = this._resolveEmergencyStopShortcut(emergencyStopShortcut)
    this._appendDiagnosticRecord({
      event: 'start_rejected',
      triggerSource: String(triggerSource || ''),
      reasonCode: code,
      error: message,
      status: this.status
    })
    if (emitStatus && this.status === 'idle') {
      this.lastError = message
      this.lastStopCode = code
      this.lastStopReason = message
      this._emitStatus({
        event: 'error',
        error: message,
        stopCode: code,
        ...(resolvedStopShortcut ? { emergencyStopShortcut: resolvedStopShortcut } : {})
      })
      return
    }
    this._notifyFeedbackOverlay({
      event: 'error',
      status: 'idle',
      stopCode: code,
      error: message,
      ...(resolvedStopShortcut ? { emergencyStopShortcut: resolvedStopShortcut } : {})
    })
  }

  /**
   * 供全局热键在主进程直接启停玩法洗词（绕过后台渲染进程节流与切页生命周期影响）。
   * 同步返回 { handled, action, promise }：若 runtimeConfig 尚未同步，返回 handled=false 交由渲染层兜底。
   */
  toggleFromHotkey({ onStarted = null, shortcutBackend = '' } = {}) {
    const backend = String(shortcutBackend || '').trim()
    if (this.status === 'running' || this.status === 'starting') {
      this._appendDiagnosticRecord({
        event: 'hotkey_toggle',
        action: 'stop',
        status: this.status,
        ...(backend ? { shortcutBackend: backend } : {})
      })
      return {
        handled: true,
        action: 'stop',
        promise: this.stop('user')
      }
    }
    if (this.status === 'stopping') {
      const message = '玩法洗词正在停止中，请稍候重试'
      this._reportStartRejection({
        reasonCode: 'stopping',
        error: message,
        triggerSource: 'hotkey',
        emitStatus: false
      })
      return {
        handled: true,
        action: 'rejected',
        promise: Promise.resolve({ success: false, busy: true, error: message })
      }
    }
    if (!this.runtimeConfig) {
      this._appendDiagnosticRecord({
        event: 'hotkey_toggle',
        action: 'fallback_no_runtime_config',
        status: this.status,
        ...(backend ? { shortcutBackend: backend } : {})
      })
      return { handled: false, action: 'fallback' }
    }
    if (!this.runtimeConfig.enabled) {
      const message = '请先开启玩法洗词功能'
      this._reportStartRejection({
        reasonCode: 'disabled',
        error: message,
        triggerSource: 'hotkey',
        emergencyStopShortcut: this.runtimeConfig.emergencyStopShortcut,
        emitStatus: true
      })
      return {
        handled: true,
        action: 'rejected',
        promise: Promise.resolve({ success: false, error: message })
      }
    }
    this._appendDiagnosticRecord({
      event: 'hotkey_toggle',
      action: 'start',
      status: this.status,
      ...(backend ? { shortcutBackend: backend } : {})
    })
    const promise = this.start({
      config: this.runtimeConfig.config,
      preset: this.runtimeConfig.preset,
      emergencyStopShortcut: this.runtimeConfig.emergencyStopShortcut,
      automationTiming: this.runtimeConfig.automationTiming,
      triggerSource: 'hotkey'
    }).then(result => {
      if (result?.success && typeof onStarted === 'function') {
        try { onStarted(result) } catch { /* ignore callback failure */ }
      }
      return result
    })
    return {
      handled: true,
      action: 'start',
      promise
    }
  }

  async start(payload = {}) {
    if (!isPlainObject(payload)) {
      const message = '玩法洗词参数无效'
      this._reportStartRejection({
        reasonCode: 'invalid_payload',
        error: message,
        emitStatus: this.status === 'idle'
      })
      return { success: false, error: message }
    }
    if (!this._isFeatureAuthorized()) {
      const message = '当前服务器或状态未授权使用玩法洗词'
      this._reportStartRejection({
        reasonCode: 'unauthorized',
        error: message,
        triggerSource: payload.triggerSource,
        emergencyStopShortcut: payload.emergencyStopShortcut,
        emitStatus: this.status === 'idle'
      })
      return { success: false, error: message, errorCode: 'UNAUTHORIZED' }
    }
    if (!this._isRuntimeEnabled() || payload.config?.enabled === false) {
      const message = '请先开启玩法洗词功能'
      this._reportStartRejection({
        reasonCode: 'disabled',
        error: message,
        triggerSource: payload.triggerSource,
        emergencyStopShortcut: payload.emergencyStopShortcut,
        emitStatus: this.status === 'idle'
      })
      return { success: false, error: message, errorCode: 'DISABLED' }
    }
    if (this._drainingSlowOcr) {
      const message = '上一轮识别正在收尾排空，请稍候重试'
      this._reportStartRejection({
        reasonCode: 'draining_previous_run',
        error: message,
        triggerSource: payload.triggerSource,
        emergencyStopShortcut: payload.emergencyStopShortcut,
        emitStatus: false
      })
      return { success: false, busy: true, error: message, errorCode: 'DRAINING_PREVIOUS_RUN' }
    }
    if (this.status === 'running' || this.status === 'starting') {
      return { success: false, busy: true, error: '玩法洗词已在运行中' }
    }
    if (this.status === 'stopping') {
      const message = '玩法洗词正在停止中，请稍候重试'
      this._reportStartRejection({
        reasonCode: 'stopping',
        error: message,
        triggerSource: payload.triggerSource,
        emergencyStopShortcut: payload.emergencyStopShortcut,
        emitStatus: false
      })
      return { success: false, busy: true, error: message }
    }

    let pythonConfig
    try {
      pythonConfig = this._buildPythonConfig(payload)
    } catch (error) {
      this._reportStartRejection({
        reasonCode: 'invalid_config',
        error: error.message,
        triggerSource: payload.triggerSource,
        emergencyStopShortcut: payload.emergencyStopShortcut,
        emitStatus: true
      })
      return { success: false, error: error.message }
    }

    if (this.automationLock) {
      const lock = this.automationLock.acquire(LOCK_OWNER)
      if (!lock.success) {
        const message = lock.error || '另一项自动化正在运行'
        this._reportStartRejection({
          reasonCode: 'lock_busy',
          error: message,
          triggerSource: payload.triggerSource,
          emergencyStopShortcut: payload.emergencyStopShortcut,
          emitStatus: true
        })
        return {
          success: false,
          busy: true,
          code: lock.code || 'AUTOMATION_LOCK_BUSY',
          lockOwner: lock.lockOwner || lock.owner || '',
          error: message
        }
      }
      this.lockHeld = true
    }

    const myGeneration = ++this.runGeneration
    const myConfigGen = this.configGeneration
    const isColdStart = !(this.workerReady && isAlive(this.worker))
    this.rollCommandSent = false
    this.emergencyStopShortcut = this._resolveEmergencyStopShortcut(payload.emergencyStopShortcut)
    this.activeRollAnchor = pythonConfig.anchor || null
    this.activeRollCardRegion = pythonConfig.cardRegion || null
    this.status = 'starting'
    this.suppressNextStopFeedback = false
    this._matchPreviewActive = false
    this.operations = 0
    this.rollsPerSecond = 0
    this.avgRoundMs = 0
    this.lastStopCode = ''
    this.lastStopReason = ''
    this.lastError = ''
    this.lastObservation = null
    this.lastDecision = null
    // 每次开洗第一时间确保反馈浮窗已预加载热备，杜绝首次命中时才冷加载浏览器窗口带来 0.2~2s 延迟
    try {
      this.feedbackOverlay?.prime?.()
    } catch {
      // 浮窗预挂载异常不阻断启动洗词
    }
    this._emitStatus({ event: 'starting', coldStart: isColdStart })

    try {
      await this.ensureWorker({ expectedConfigGeneration: myConfigGen })
      const resolvedPythonPath = this._resolvedPythonPath || (await this._resolvePythonRuntime())?.path || ''
      const { inputMode } = await this._resolveInputChannelForStart({ pythonPath: resolvedPythonPath })
      const disabledOrUnauthorized = !this._isFeatureAuthorized() || !this._isRuntimeEnabled() || payload.config?.enabled === false
      if (myGeneration !== this.runGeneration || this.status !== 'starting' || this.configGeneration !== myConfigGen || disabledOrUnauthorized || this._drainingSlowOcr) {
        if (disabledOrUnauthorized) {
          await this._terminateWorker(new Error('玩法洗词已关闭，启动已取消'))
        }
        if (this.status === 'starting') {
          this.status = 'idle'
          this.activeRollAnchor = null
          this.activeRollCardRegion = null
        }
        if (this.status !== 'running' && this.status !== 'starting') {
          this._releaseLock()
        }
        return { success: false, cancelled: true, error: disabledOrUnauthorized ? '玩法洗词已关闭，已取消启动' : '启动前已被停止' }
      }
      // 下发新一轮 roll 指令前同步清空上一轮残留高亮框
      this._clearFeedbackHighlightsBeforeRoll()
      this.rollCommandSent = true
      if (this.diagnosticLogPath) {
        this.lastMainTick = Date.now()
        this.mainLagMaxMs = 0
        this.mainLagTimer = setInterval(() => {
          const now = Date.now()
          this.mainLagMaxMs = Math.max(this.mainLagMaxMs, now - this.lastMainTick - 100)
          this.lastMainTick = now
        }, 100)
        this.mainLagTimer.unref?.()
      }
      const runId = randomUUID()
      const sessionId = randomUUID()
      const sessionGeneration = myGeneration
      this._activeRunId = runId
      this._activeSessionId = sessionId
      this._activeSessionGeneration = sessionGeneration
      this._writeCommand({
        cmd: 'roll',
        requestId: runId,
        runId,
        inputMode,
        sessionId,
        sessionGeneration,
        config: {
          ...pythonConfig,
          inputMode,
          sessionId,
          sessionGeneration
        }
      })
      return { success: true, runId, inputMode, status: this.getStatus() }
    } catch (error) {
      this.rollCommandSent = false
      if (myGeneration !== this.runGeneration) {
        if (this.status !== 'running' && this.status !== 'starting') {
          this._releaseLock()
        }
        return { success: false, cancelled: true, error: '启动前已被停止' }
      }
      this.status = 'idle'
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      this.lastError = error.message || '启动玩法洗词失败'
      this.lastStopCode = 'start_failed'
      this.lastStopReason = this.lastError
      const errorCode = String(error?.code || 'START_FAILED')
      this._releaseLock()
      this._emitStatus({ event: 'error', error: this.lastError, errorCode, stopCode: 'start_failed' })
      return {
        success: false,
        error: this.lastError,
        code: errorCode,
        errorCode,
        telemetryReported: true
      }
    }
  }

  async stop(reason = 'user') {
    const isShutdown = reason === 'shutdown'
    // P1-3 单飞合并：并发 stop() 复用在途 Promise，杜绝相互覆盖 _stopAckRequestId/_stopAcked 误杀健康慢 OCR 或双增 _pendingDrainedStops
    if (this._stopInFlightPromise) {
      if (isShutdown && !this._stopInFlightIsShutdown) {
        await this._stopInFlightPromise.catch(() => null)
        // 若上一轮非 shutdown 停机保留了慢 OCR 或仍处于非 idle，再执行 shutdown 收口
        if (this.status === 'idle' && !this._drainingSlowOcr && !this._hostCancelUnconfirmed) {
          return { success: true, stopped: true }
        }
      } else {
        return this._stopInFlightPromise
      }
    }

    const task = this._runStop(reason).finally(() => {
      if (this._stopInFlightPromise === task) {
        this._stopInFlightPromise = null
        this._stopInFlightIsShutdown = false
      }
    })
    this._stopInFlightPromise = task
    this._stopInFlightIsShutdown = isShutdown
    return task
  }

  async _runStop(reason = 'user') {
    const wasActive = this.status === 'running' || this.status === 'starting' || this.status === 'stopping' || this._hostCancelUnconfirmed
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
    if (this.status === 'starting' && !this.rollCommandSent && !this._hostCancelUnconfirmed) {
      this.status = 'idle'
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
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
    const stopReqId = randomUUID()
    const stopSessionId = this._activeSessionId
    const stopSessionGen = this._activeSessionGeneration
    const wasElevatedInput = this.inputChannelMode === 'elevated_host'
    const workerAlreadyStopped = Boolean(this._hostCancelUnconfirmed && !this.rollCommandSent)
    this._stopAckRequestId = stopReqId
    this._stopAcked = false
    if (wasElevatedInput) {
      // 在向本地 Worker 发 stop 前先拉起 Host 取消门闩，防止 Worker 5ms 内先回 stopped 提前释锁置 idle！
      this._hostCancelPending = true
      if (!workerAlreadyStopped) {
        this._deferredWorkerStoppedEvent = null
      }
    }
    let stoppedByWorker = workerAlreadyStopped
    const stoppedPromise = workerAlreadyStopped
      ? Promise.resolve()
      : new Promise(resolve => {
          this.stopWaiters.push(() => {
            stoppedByWorker = true
            resolve()
          })
        })

    // 双路并发撤销：若当前处于高权限输入模式，第一时间直接通知 Host 取消执行线程并等待释放确认；同时通知本地视觉 Worker 停止
    const broker = this._resolveElevatedBroker()
    const hostCancelPromise = (wasElevatedInput && broker && typeof broker.cancelMechanicStep === 'function')
      ? broker.cancelMechanicStep({
          sessionId: stopSessionId || '',
          generation: stopSessionGen > 0 ? stopSessionGen : null,
          reason
        }).catch(error => ({
          success: false,
          connected: Boolean(broker.hasActiveConnection?.()),
          inputReleased: false,
          errorMessage: error?.message || '取消高权限玩法单步失败'
        }))
      : Promise.resolve({ success: true, connected: false, inputReleased: true, hadActiveStep: false })

    if (!workerAlreadyStopped && isAlive(this.worker)) {
      try {
        this._writeCommand({ cmd: 'stop', requestId: stopReqId })
      } catch {
        // 管道异常则走下方兜底处理
      }
    }

    const [hostCancelResult, timedOut] = await Promise.all([
      hostCancelPromise,
      Promise.race([
        stoppedPromise.then(() => false),
        new Promise(resolve => {
          const timer = setTimeout(() => resolve(true), this.stopGraceMs)
          timer.unref?.()
        })
      ])
    ])

    this._hostCancelPending = false
    const hostCancelConfirmed = !wasElevatedInput
      || Boolean(hostCancelResult?.inputReleased === true || hostCancelResult?.connected === false)
    if (wasElevatedInput && !hostCancelConfirmed) {
      // Host 仍在线且未能确认释放输入：锁定 _hostCancelUnconfirmed，维持 stopping 与互斥锁保护，绝不置 idle 或广播 stopped！
      this._hostCancelUnconfirmed = true
      this.suppressNextStopFeedback = false
      const cancelErr = hostCancelResult?.errorMessage || '高权限 Host 未能确认释放玩法单步输入，已保持锁定保护'
      this.lastError = cancelErr
      this._emitStatus({ event: 'error', error: cancelErr, errorCode: 'HOST_CANCEL_UNCONFIRMED' })
      return { success: false, stopped: false, error: cancelErr, errorCode: 'HOST_CANCEL_UNCONFIRMED' }
    }
    this._hostCancelUnconfirmed = false

    let killedForFaultTimeout = false
    let preservedHealthySlowOcr = false
    if (timedOut && isAlive(this.worker)) {
      // 1) 高权限输入模式下视觉进程无输入权，只要 Host 已确认取消并释放按键（且主进程已冻结转发），慢 OCR 无需因急停被杀！
      // 2) 本地输入模式下已收到执行端明确确认「不再注入且按键均已释放」的 stop_ack 时，同样保留健康常驻 OCR 进程并丢弃迟到结果！
      if (((wasElevatedInput && hostCancelConfirmed) || this._stopAcked === true) && !isShutdown) {
        preservedHealthySlowOcr = true
        this._drainingSlowOcr = true
        this._drainingRunId = this._activeRunId
        this._activeRunId = ''
        this._activeSessionId = ''
        this._activeSessionGeneration = 0
        this._pendingDrainedStops += 1
      } else {
        const target = this.worker
        const killOk = await this._killWorker(target)
        if (!killOk || isAlive(target)) {
          // 终止失败严禁谎报 stopped=true、释放互斥锁或恢复 idle（防止并发启动冲突或后台失控点击）
          this.suppressNextStopFeedback = false
          const killErr = '无法终止无响应的玩法洗词进程，已保持锁定保护'
          this.lastError = killErr
          this._emitStatus({ event: 'error', error: killErr, errorCode: 'STOP_KILL_FAILED' })
          return { success: false, stopped: false, error: killErr, errorCode: 'STOP_KILL_FAILED' }
        }
        killedForFaultTimeout = true
        this._retireWorker(target)
        this._resetWorkerState(new Error('玩法洗词进程无响应，已故障隔离强杀'))
      }
    }

    this._stopAckRequestId = ''
    this._activeSessionId = ''
    this._activeSessionGeneration = 0
    this.rollCommandSent = false
    const deferredStop = this._deferredWorkerStoppedEvent
    this._deferredWorkerStoppedEvent = null
    if (!stoppedByWorker || this.status !== 'idle' || deferredStop) {
      this.status = 'idle'
      this.activeRollAnchor = null
      this.activeRollCardRegion = null
      if (!this.lastStopReason) {
        this.lastStopCode = 'user_stopped'
        this.lastStopReason = '已停止'
      }
      this._releaseLock()
      this._resolveStopWaiters()
      const deferredEv = deferredStop?.event
      this._emitStatus({
        event: 'stopped',
        ...(deferredStop ? { skipOverlayNotify: Boolean(deferredStop.alreadyPreviewed) } : {}),
        ...(deferredEv?.observation ? { observation: deferredEv.observation } : {}),
        ...(deferredEv?.decision ? { decision: deferredEv.decision } : {}),
        ...(deferredEv ? {
          windowBounds: deferredEv.windowBounds || null,
          cardScreenRegion: deferredEv.cardScreenRegion || null,
          matchedScreenRegions: Array.isArray(deferredEv.matchedScreenRegions) ? deferredEv.matchedScreenRegions : [],
          autoTriggered: Boolean(deferredEv.autoTriggered)
        } : {})
      })
    }
    this.suppressNextStopFeedback = false
    // 故障隔离强杀后已在 idle 且引用清零：立即按限次退避安排后台补预热，彻底修复先 _retireWorker 导致永不补热的 Bug
    if (killedForFaultTimeout && !isShutdown) {
      this._scheduleBackgroundRewarm()
    }
    return {
      success: true,
      stopped: true,
      ...(preservedHealthySlowOcr ? { workerPreserved: true } : {})
    }
  }

  async emergencyStop(reason = 'shortcut') {
    return this.stop(reason)
  }

  async _terminateWorker(settleError = null) {
    const target = this.worker
    if (!target) {
      this._resetWorkerState(settleError)
      return
    }
    this._retireWorker(target)
    this._resetWorkerState(settleError)
    if (!isAlive(target)) {
      return
    }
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
    if (target.stdin && !target.stdin.destroyed) {
      try {
        target.stdin.write(`${JSON.stringify({ cmd: 'shutdown' })}\n`, 'utf8')
      } catch {
        // ignore
      }
    }
    await closePromise
    if (isAlive(target)) {
      await this._killWorker(target)
    }
  }

  /** 关闭玩法洗词功能时停止运行、隐藏浮窗并彻底终止常驻 RapidOCR worker 进程。 */
  async shutdown() {
    this._shuttingDown = true
    this._cancelAutoRewarm()
    this._lastRuntimeConfigSignature = ''
    if (this.runtimeConfig) {
      this.runtimeConfig = { ...this.runtimeConfig, enabled: false }
    }
    try {
      await this.stop('shutdown')
      await this._terminateWorker()
      await this._awaitPendingWorkerKills()
      try {
        this.feedbackOverlay?.hide?.()
      } catch {
        // ignore
      }
      this._releaseLock()
      this._emitStatus({ event: 'shutdown' })
      return { success: true, status: this.getStatus() }
    } finally {
      this._shuttingDown = false
    }
  }

  async cleanup() {
    this._cleanedUp = true
    this._shuttingDown = true
    this._cancelAutoRewarm()
    this._lastRuntimeConfigSignature = ''
    this._disposeBrokerListener?.()
    this._disposeBrokerListener = null
    this._boundBroker = null
    await this.stop('shutdown')
    await this._terminateWorker()
    await this._awaitPendingWorkerKills()
    try {
      this.feedbackOverlay?.close?.()
    } catch {
      // ignore
    }
    this._releaseLock()
  }
}
