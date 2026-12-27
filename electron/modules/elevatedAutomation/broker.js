import { spawn as defaultSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'

import { detectRunningAntivirus } from './avDetector.js'
import { connectNamedPipeHost } from './pipeClient.js'
import { probeCurrentProcessElevated, probeTargetGameElevation } from './privilege.js'
import { RemoteElevatedChild } from './remoteChild.js'
import {
  ELEVATION_BLOCKED_BY_AV_MESSAGE,
  buildRunAsInvocation,
  createSessionPipeName,
  launchElevatedHost
} from './runAs.js'

export const MECHANIC_STEP_PROTOCOL_VERSION = 1

export const ELEVATED_OPERATION_IDS = Object.freeze([
  'window.activate-game',
  'price.copy-item',
  'crafting.items',
  'crafting.maps',
  'combat.assist',
  'bag.auto-stash',
  'chaos-recipe.pickup',
  'stash-tabs.select',
  'stash-pickup.run',
  'junfeng.pickup',
  'bestiary.pickup',
  'puzzle.analyze',
  'puzzle.chart-mods',
  'puzzle.auto-place',
  'faustus.repricing',
  'sanctum.native'
])

export const READ_ONLY_OPERATION_IDS = Object.freeze([
  'game.dpi-probe',
  'game.foreground-watch',
  'game.interface-detect',
  'combat.pixel-sample',
  'stash-tabs.preview',
  'overlay.outside-click'
])

const ELEVATED_SET = new Set(ELEVATED_OPERATION_IDS)
const ALLOWED_FORWARDED_ENV_KEYS = new Set([
  'POE_GAME_WINDOW_TITLES_FILE',
  'POE_PARSE_TRANSPORT',
  'POE_ENABLE_PYNPUT_HOTKEY',
  'FAUSTUS_TIMING',
  'OC_DISABLE_DOT_ACCESS_WARNING',
  'OPENBLAS_NUM_THREADS',
  'OMP_NUM_THREADS',
  'MKL_NUM_THREADS',
  'NUMEXPR_NUM_THREADS',
  'PYTHONUNBUFFERED',
  'PYTHONIOENCODING',
  'PYTHONUTF8'
])

export class ElevatedAutomationError extends Error {
  constructor(code, message, details = undefined) {
    super(message)
    this.name = 'ElevatedAutomationError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function usable(connection) {
  return Boolean(connection) && connection.closed !== true && typeof connection.send === 'function'
}

function filterForwardedEnv(env = {}) {
  const result = {}
  for (const key of ALLOWED_FORWARDED_ENV_KEYS) {
    const value = env?.[key]
    if (value !== undefined && value !== null) result[key] = String(value)
  }
  return result
}

function resolveResidentFlag({ operationId = '', args = [], stdin = 'ignore', resident = undefined } = {}) {
  if (typeof resident === 'boolean') return resident
  if (stdin !== 'pipe') return false
  if (operationId === 'sanctum.native') return true
  const list = Array.isArray(args) ? args.map(String) : []
  if (list.includes('resident')) return true
  const modeIndex = list.indexOf('--mode')
  if (modeIndex >= 0 && list[modeIndex + 1] === 'worker') return true
  return false
}

/**
 * 统一的高权限自动化代理：
 * - 非 Windows、当前主进程已提权、或明确确认目标游戏为普通权限时：直接本地普通权限执行（零 UAC）；
 * - 主进程为普通权限且游戏为管理员（或无法确认）时：按需通过 RunAs 拉起单会话薄 Python Host 并复用。
 */
export class ElevatedAutomationBroker extends EventEmitter {
  constructor({
    platform = process.platform,
    resolveRuntime,
    launchHost,
    connectHost,
    createPipeName = createSessionPipeName,
    createRequestId = randomUUID,
    parentProcessId = process.pid,
    spawnLocal = defaultSpawn,
    probeCurrentElevated = probeCurrentProcessElevated,
    probeGameElevation = probeTargetGameElevation,
    detectAntivirus = detectRunningAntivirus,
    getGameWindowTargets = null,
    onElevationBlocked = null,
    elevationBlockedCooldownMs = 4000,
    standardElevationCacheTtlMs = 3000,
    now = () => Date.now()
  } = {}) {
    super()
    this.platform = platform
    this.resolveRuntime = resolveRuntime
    this.launchHost = launchHost
    this.connectHost = connectHost
    this.createPipeName = createPipeName
    this.createRequestId = createRequestId
    this.parentProcessId = parentProcessId
    this.spawnLocal = spawnLocal
    this.probeCurrentElevated = probeCurrentElevated
    this.probeGameElevation = probeGameElevation
    this.detectAntivirus = detectAntivirus
    this.getGameWindowTargets = typeof getGameWindowTargets === 'function' ? getGameWindowTargets : null
    this.onElevationBlocked = onElevationBlocked
    this.elevationBlockedCooldownMs = Math.max(0, Number(elevationBlockedCooldownMs) || 0)
    this.standardElevationCacheTtlMs = Math.max(0, Number(standardElevationCacheTtlMs) || 0)
    this.now = now

    this.connection = null
    this.startupPromise = null
    this.active = new Map()
    this.pendingHotkeySyncs = new Map()
    this.pendingMechanicSteps = new Map()
    this.pendingMechanicCancels = new Map()
    this.pendingWindowTargetSyncs = new Map()
    this.activeMechanicStepSession = null
    this._customGameWindowTargets = null
    this._windowTargetsSyncPromise = null
    this.accepting = true
    this.currentElevatedCache = null
    this.standardGameElevationExpiresAt = 0
    this.gameElevationPending = null
    this.elevationBlockedNotifyUntil = 0
  }

  isElevatedOperation(operationId) {
    return ELEVATED_SET.has(operationId)
  }

  hasActiveConnection() {
    return usable(this.connection)
  }

  isConnected() {
    return this.hasActiveConnection()
  }

  supportsMechanicStep() {
    return this.hasActiveConnection()
      && Array.isArray(this.connection?.capabilities)
      && this.connection.capabilities.includes('mechanic-step-v1')
  }

  hasActiveMechanicStep() {
    return this.pendingMechanicSteps.size > 0 || this.activeMechanicStepSession !== null
  }

  hasStandardGameElevationCache() {
    return this.platform === 'win32'
      && !usable(this.connection)
      && this.standardElevationCacheTtlMs > 0
      && this.now() < this.standardGameElevationExpiresAt
  }

  markStandardGameElevation() {
    if (this.platform !== 'win32') return
    if (usable(this.connection)) return
    if (this.standardElevationCacheTtlMs > 0) {
      this.standardGameElevationExpiresAt = this.now() + this.standardElevationCacheTtlMs
    }
  }

  clearStandardGameElevationCache() {
    this.standardGameElevationExpiresAt = 0
  }

  async isCurrentProcessElevated(pythonPath = '') {
    if (this.platform !== 'win32') return false
    if (this.currentElevatedCache !== null) return this.currentElevatedCache
    const resolvedPython = pythonPath || (await this.resolveRuntime?.())?.pythonPath || ''
    const elevated = await this.probeCurrentElevated({ platform: this.platform, pythonPath: resolvedPython })
    if (elevated === true || elevated === false) this.currentElevatedCache = elevated
    return elevated === true
  }

  /**
   * 智能按需判断是否需要通过高权限 Host 执行。
   * 返回 false 表示可直接本地运行（零 UAC）；返回 true 表示应走提权 Host。
   * 会话粘性：一旦本轮会话高权限 Host 在线（且主进程自身非管理员），统一复用提权 Host，
   * 不再因游戏短暂切后台/重启空窗或缓存过期退回普通子进程；断开连接后自动恢复按需判定。
   */
  async shouldUseElevatedHost({ pythonPath = '', env = process.env, forceElevated = false } = {}) {
    if (this.platform !== 'win32') return false
    if (await this.isCurrentProcessElevated(pythonPath)) return false
    if (forceElevated) {
      this.standardGameElevationExpiresAt = 0
      return true
    }
    if (this.hasActiveConnection()) {
      this.standardGameElevationExpiresAt = 0
      return true
    }
    if (this.standardElevationCacheTtlMs > 0 && this.now() < this.standardGameElevationExpiresAt) {
      return false
    }
    if (!this.gameElevationPending) {
      const pending = (async () => {
        const resolvedPython = pythonPath || (await this.resolveRuntime?.())?.pythonPath || ''
        const gameLevel = await this.probeGameElevation({ platform: this.platform, pythonPath: resolvedPython, env })
        if (gameLevel === 'standard' && this.standardElevationCacheTtlMs > 0 && !this.hasActiveConnection()) {
          this.standardGameElevationExpiresAt = this.now() + this.standardElevationCacheTtlMs
        } else {
          this.standardGameElevationExpiresAt = 0
        }
        return gameLevel
      })().finally(() => {
        if (this.gameElevationPending === pending) this.gameElevationPending = null
      })
      this.gameElevationPending = pending
    }
    const gameLevel = await this.gameElevationPending
    if (this.hasActiveConnection()) {
      this.standardGameElevationExpiresAt = 0
      return true
    }
    return gameLevel !== 'standard' && gameLevel !== 'not_running'
  }

  async _notifyElevationBlocked({ reason = 'AV_BLOCKED', missingPath = '', message = ELEVATION_BLOCKED_BY_AV_MESSAGE, pythonPath = '' } = {}) {
    if (typeof this.onElevationBlocked !== 'function') return
    const currentNow = this.now()
    if (this.elevationBlockedCooldownMs > 0 && currentNow < this.elevationBlockedNotifyUntil) {
      return
    }
    this.elevationBlockedNotifyUntil = currentNow + this.elevationBlockedCooldownMs
    let detectedAvNames = []
    if (typeof this.detectAntivirus === 'function') {
      try {
        const detected = await this.detectAntivirus({
          platform: this.platform,
          pythonPath
        })
        if (Array.isArray(detected)) {
          detectedAvNames = detected.map(item => String(item || '').trim()).filter(Boolean)
        }
      } catch {
        // 杀软进程探测失败时静默降级为空列表，确保拦截提示弹窗正常弹出
        detectedAvNames = []
      }
    }
    try {
      this.onElevationBlocked({
        reason: String(reason || 'AV_BLOCKED'),
        detectedAvNames,
        ...(missingPath ? { missingPath: String(missingPath) } : {}),
        message: String(message || ELEVATION_BLOCKED_BY_AV_MESSAGE)
      })
    } catch {
      // 忽略通知回调异常，避免掩盖原始提权失败错误
    }
  }

  async ensureConnected() {
    if (!this.accepting) {
      throw new ElevatedAutomationError('ELEVATED_BROKER_CLOSED', '高权限自动化通道已关闭')
    }
    if (usable(this.connection)) return this.connection
    if (this.startupPromise) return this.startupPromise

    const task = (async () => {
      const runtime = await this.resolveRuntime?.()
      if (!runtime?.pythonPath || !runtime?.hostPath || !runtime?.resourceRoot) {
        throw new ElevatedAutomationError('ELEVATED_RUNTIME_UNAVAILABLE', '内置高权限自动化运行时不完整')
      }
      const pipeName = this.createPipeName()
      let launched
      try {
        launched = await this.launchHost({
          pythonPath: runtime.pythonPath,
          hostPath: runtime.hostPath,
          launcherPath: runtime.launcherPath,
          resourceRoot: runtime.resourceRoot,
          pipeName,
          parentProcessId: this.parentProcessId
        })
      } catch (error) {
        if (error?.code === 'ELEVATION_BLOCKED_BY_AV') {
          await this._notifyElevationBlocked({
            reason: error?.details?.reason || 'AV_BLOCKED',
            missingPath: error?.details?.missingPath || '',
            message: error.message,
            pythonPath: runtime.pythonPath
          })
        }
        throw error
      }
      try {
        const connection = await this.connectHost({
          pipeName,
          expectedHostProcessId: launched.processId
        })
        this._attachConnection(connection)
        return connection
      } catch (error) {
        if (launched?.processId && (error?.code === 'HOST_CONNECT_TIMEOUT' || error?.code === 'HOST_CONNECT_FAILED')) {
          const blockedError = new ElevatedAutomationError(
            'ELEVATION_BLOCKED_BY_AV',
            ELEVATION_BLOCKED_BY_AV_MESSAGE,
            {
              reason: 'PIPE_BLOCKED',
              processId: launched.processId,
              pipeErrorCode: error.code,
              pipeErrorMessage: error.message
            }
          )
          await this._notifyElevationBlocked({
            reason: 'PIPE_BLOCKED',
            message: blockedError.message,
            pythonPath: runtime.pythonPath
          })
          throw blockedError
        }
        throw error
      }
    })()

    this.startupPromise = task
    try {
      return await task
    } finally {
      if (this.startupPromise === task) this.startupPromise = null
    }
  }

  _attachConnection(connection) {
    if (connection.closed) {
      this._handleConnectionLost(connection)
      return
    }
    this.connection = connection
    this.standardGameElevationExpiresAt = 0
    connection.on('message', message => {
      if (message?.type === 'hotkey-triggered') {
        this.emit('hotkey-triggered', {
          key: String(message.key || ''),
          accelerator: String(message.accelerator || '')
        })
        return
      }
      if (message?.type === 'hotkey-sync-result') {
        const pending = this.pendingHotkeySyncs.get(message.requestId)
        if (pending) {
          this.pendingHotkeySyncs.delete(message.requestId)
          clearTimeout(pending.timer)
          pending.resolve({
            supported: true,
            connected: true,
            registered: Array.isArray(message.registered) ? message.registered.map(String) : [],
            failed: Array.isArray(message.failed) ? message.failed.map(String) : [],
            failedDetails: Array.isArray(message.failedDetails) ? message.failedDetails : [],
            ...(message.error ? { error: String(message.error) } : {})
          })
        }
        return
      }
      if (message?.type === 'mechanic-step-receipt') {
        const pending = this.pendingMechanicSteps.get(message.requestId)
        if (pending) {
          this.pendingMechanicSteps.delete(message.requestId)
          if (this.pendingMechanicSteps.size === 0) {
            this.activeMechanicStepSession = null
          }
          clearTimeout(pending.timer)
          pending.resolve({
            requestId: String(message.requestId || ''),
            protocolVersion: Number(message.protocolVersion) || MECHANIC_STEP_PROTOCOL_VERSION,
            sessionId: String(message.sessionId || pending.sessionId || ''),
            generation: Number(message.generation) || pending.generation || 0,
            seq: Number(message.seq) || pending.seq || 0,
            state: String(message.state || 'unknown'),
            dispatchedPress: Boolean(message.dispatchedPress),
            cancelled: Boolean(message.cancelled),
            idempotentReplay: Boolean(message.idempotentReplay),
            elapsedMs: Number.isFinite(Number(message.elapsedMs)) ? Number(message.elapsedMs) : 0,
            ...(Number.isFinite(Number(message.pressedOffsetMs)) ? { pressedOffsetMs: Number(message.pressedOffsetMs) } : {}),
            ...(Number.isFinite(Number(message.releasedOffsetMs)) ? { releasedOffsetMs: Number(message.releasedOffsetMs) } : {}),
            ...(Number.isFinite(Number(message.parkedOffsetMs)) ? { parkedOffsetMs: Number(message.parkedOffsetMs) } : {}),
            ...(message.finalCursor && typeof message.finalCursor === 'object' ? { finalCursor: message.finalCursor } : {}),
            errorCode: String(message.errorCode || ''),
            errorMessage: String(message.errorMessage || '')
          })
        }
        return
      }
      if (message?.type === 'mechanic-step-cancel-result') {
        const pending = this.pendingMechanicCancels.get(message.requestId)
        if (pending) {
          this.pendingMechanicCancels.delete(message.requestId)
          clearTimeout(pending.timer)
          pending.resolve({
            success: message.cancelled !== false,
            connected: true,
            cancelled: Boolean(message.cancelled),
            hadActiveStep: Boolean(message.hadActiveStep),
            inputReleased: Boolean(message.inputReleased),
            ...(message.errorCode ? { errorCode: String(message.errorCode) } : {}),
            ...(message.errorMessage ? { errorMessage: String(message.errorMessage) } : {})
          })
        }
        return
      }
      if (message?.type === 'game-window-targets-sync-result') {
        const pending = this.pendingWindowTargetSyncs.get(message.requestId)
        if (pending) {
          this.pendingWindowTargetSyncs.delete(message.requestId)
          clearTimeout(pending.timer)
          pending.resolve({
            supported: true,
            connected: true,
            synced: message.success === true,
            titlesCount: Number(message.titlesCount) || 0,
            processNamesCount: Number(message.processNamesCount) || 0,
            ...(message.code ? { code: String(message.code) } : {}),
            ...(message.error ? { error: String(message.error) } : {})
          })
        }
        return
      }
      const child = this.active.get(message?.requestId)
      if (child) child.accept(message)
    })
    connection.on('error', error => this._handleConnectionLost(connection, error))
    connection.on('close', () => this._handleConnectionLost(connection))
    // UAC 拉起的 host.py 不继承 Electron 运行时环境变量，建连后自动同步已校验的游戏窗口标题与进程名配置
    if (this.supportsMechanicStep() && this._resolveCurrentGameWindowTargets()) {
      const syncTask = this.syncGameWindowTargets().catch(() => null)
      this._windowTargetsSyncPromise = syncTask
      void syncTask.finally(() => {
        if (this._windowTargetsSyncPromise === syncTask) this._windowTargetsSyncPromise = null
      })
    }
    this.emit('connected', connection)
  }

  _settlePendingHotkeySyncs(reason = 'HOST_DISCONNECTED') {
    const entries = [...this.pendingHotkeySyncs.values()]
    this.pendingHotkeySyncs.clear()
    for (const pending of entries) {
      clearTimeout(pending.timer)
      pending.resolve({
        supported: false,
        connected: false,
        registered: [],
        failed: [],
        failedDetails: [],
        error: reason
      })
    }
  }

  _settlePendingMechanicSteps(errorCode = 'HOST_DISCONNECTED', errorMessage = '高权限自动化 Host 连接已断开') {
    const entries = [...this.pendingMechanicSteps.values()]
    this.pendingMechanicSteps.clear()
    this.activeMechanicStepSession = null
    for (const pending of entries) {
      clearTimeout(pending.timer)
      pending.resolve({
        requestId: pending.requestId,
        protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
        sessionId: pending.sessionId,
        generation: pending.generation,
        seq: pending.seq,
        state: 'unknown',
        dispatchedPress: false,
        cancelled: true,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode,
        errorMessage
      })
    }
  }

  _settlePendingMechanicCancels(errorCode = 'HOST_DISCONNECTED') {
    const entries = [...this.pendingMechanicCancels.values()]
    this.pendingMechanicCancels.clear()
    for (const pending of entries) {
      clearTimeout(pending.timer)
      pending.resolve({
        success: false,
        connected: false,
        cancelled: true,
        hadActiveStep: false,
        inputReleased: false,
        errorCode
      })
    }
  }

  _settlePendingWindowTargetSyncs(errorCode = 'HOST_DISCONNECTED') {
    const entries = [...this.pendingWindowTargetSyncs.values()]
    this.pendingWindowTargetSyncs.clear()
    this._windowTargetsSyncPromise = null
    for (const pending of entries) {
      clearTimeout(pending.timer)
      pending.resolve({
        supported: false,
        connected: false,
        synced: false,
        titlesCount: 0,
        processNamesCount: 0,
        error: errorCode
      })
    }
  }

  _resolveCurrentGameWindowTargets() {
    if (this._customGameWindowTargets) {
      return this._customGameWindowTargets
    }
    if (this.getGameWindowTargets) {
      try {
        const res = this.getGameWindowTargets()
        if (res && Array.isArray(res.titles) && res.titles.length > 0 && Array.isArray(res.processNames) && res.processNames.length > 0) {
          return {
            titles: res.titles.map(item => String(item || '').trim()).filter(Boolean),
            processNames: res.processNames.map(item => String(item || '').trim()).filter(Boolean)
          }
        }
      } catch {
        // 忽略读取异常
      }
    }
    const envPath = String(process.env.POE_GAME_WINDOW_TITLES_FILE || '').trim()
    if (envPath) {
      try {
        const raw = JSON.parse(fs.readFileSync(envPath, 'utf8'))
        const titles = Array.isArray(raw?.titles) ? raw.titles.map(item => String(item || '').trim()).filter(Boolean) : []
        const processNames = Array.isArray(raw?.processNames) ? raw.processNames.map(item => String(item || '').trim()).filter(Boolean) : []
        if (titles.length > 0 && processNames.length > 0) {
          return { titles, processNames }
        }
      } catch {
        // 配置文件不存在或损坏时交由 Host 默认清单兜底
      }
    }
    return null
  }

  /**
   * 通过命名管道将已校验的游戏窗口标题与进程名同步给高权限 Host（解决 UAC 启动不继承环境变量问题）。
   */
  async syncGameWindowTargets(targets = null, { timeoutMs = 2000 } = {}) {
    if (targets && typeof targets === 'object') {
      const titles = Array.isArray(targets.titles) ? targets.titles.map(item => String(item || '').trim()).filter(Boolean) : []
      const processNames = Array.isArray(targets.processNames) ? targets.processNames.map(item => String(item || '').trim()).filter(Boolean) : []
      if (titles.length > 0 && processNames.length > 0) {
        this._customGameWindowTargets = { titles, processNames }
      }
    }
    const effective = this._resolveCurrentGameWindowTargets()
    if (!effective || !effective.titles.length || !effective.processNames.length) {
      return { supported: false, connected: usable(this.connection), synced: false, skipped: true }
    }
    const connection = this.connection
    if (!usable(connection) || !this.supportsMechanicStep()) {
      return { supported: false, connected: usable(connection), synced: false }
    }
    const requestId = this.createRequestId()
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pendingWindowTargetSyncs.delete(requestId)) return
        resolve({
          supported: true,
          connected: usable(this.connection),
          synced: false,
          error: 'WINDOW_TARGETS_SYNC_TIMEOUT'
        })
      }, Math.max(200, Number(timeoutMs) || 2000))
      timer.unref?.()

      this.pendingWindowTargetSyncs.set(requestId, { resolve, timer })
      Promise.resolve(connection.send({
        type: 'game-window-targets-sync',
        requestId,
        titles: effective.titles,
        processNames: effective.processNames
      })).catch(error => {
        if (!this.pendingWindowTargetSyncs.delete(requestId)) return
        clearTimeout(timer)
        this._handleConnectionLost(connection, error)
        resolve({
          supported: false,
          connected: false,
          synced: false,
          error: error?.message || 'HOST_DISCONNECTED'
        })
      })
    })
  }

  _handleConnectionLost(connection, error = null) {
    const wasCurrent = this.connection === connection
    if (wasCurrent) this.connection = null
    this._settlePendingHotkeySyncs(error?.message || 'HOST_DISCONNECTED')
    this._settlePendingMechanicSteps('HOST_DISCONNECTED', error?.message || '高权限自动化 Host 连接已断开')
    this._settlePendingMechanicCancels('HOST_DISCONNECTED')
    this._settlePendingWindowTargetSyncs('HOST_DISCONNECTED')
    const pending = [...this.active.values()]
    this.active.clear()
    const message = error?.message || '高权限自动化 Host 连接已断开'
    for (const child of pending) {
      child.fail('HOST_DISCONNECTED', message)
    }
    if (wasCurrent) this.emit('disconnected', error || null)
  }

  /**
   * 玩法专用版本化单步执行通道（仅限主进程受控调用，严禁向渲染层暴露任意坐标点击接口）。
   * 断连或回执超时一律返回 state='unknown' 停机，绝不静默重试、绝不自动切回本地执行。
   */
  async executeMechanicStep(stepPayload = {}, { timeoutMs = null } = {}) {
    if (this._windowTargetsSyncPromise) {
      await this._windowTargetsSyncPromise.catch(() => null)
    }
    const connection = this.connection
    const seq = Number(stepPayload?.seq) || 0
    const sessionId = String(stepPayload?.sessionId || '')
    const generation = Number(stepPayload?.generation) || 0
    if (!usable(connection)) {
      return {
        requestId: '',
        protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
        sessionId,
        generation,
        seq,
        state: 'not_dispatched',
        dispatchedPress: false,
        cancelled: false,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: 'HOST_DISCONNECTED',
        errorMessage: '高权限输入通道未连接'
      }
    }
    if (!stepPayload || typeof stepPayload !== 'object' || Array.isArray(stepPayload)) {
      return {
        requestId: '',
        protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
        sessionId: '',
        generation: 0,
        seq: 0,
        state: 'not_dispatched',
        dispatchedPress: false,
        cancelled: false,
        idempotentReplay: false,
        elapsedMs: 0,
        errorCode: 'INVALID_MECHANIC_STEP',
        errorMessage: '玩法单步参数无效'
      }
    }

    const requestId = this.createRequestId()
    const computedBudgetMs = (
      (Number(stepPayload.frameRemainingMs) || 1200)
      + (Number(stepPayload.timing?.hoverSettleMs) || 65)
      + (Number(stepPayload.timing?.clickHoldMs) || 30)
      + (Number(stepPayload.timing?.postClickDwellMs) || 50)
      + 1500
    )
    const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.max(50, Number(timeoutMs))
      : Math.max(1500, Math.min(8000, computedBudgetMs))

    this.activeMechanicStepSession = { sessionId, generation }
    const wireMessage = {
      ...stepPayload,
      type: 'mechanic-step-execute',
      requestId,
      protocolVersion: stepPayload.protocolVersion ?? MECHANIC_STEP_PROTOCOL_VERSION
    }

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pendingMechanicSteps.delete(requestId)) return
        // 回执超时丢失：立刻向 Host 发起撤销，并上报 unknown 停机，绝不静默重试
        void this.cancelMechanicStep({ sessionId, generation, reason: 'receipt_timeout' }).catch(() => {})
        resolve({
          requestId,
          protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
          sessionId,
          generation,
          seq,
          state: 'unknown',
          dispatchedPress: false,
          cancelled: false,
          idempotentReplay: false,
          elapsedMs: effectiveTimeoutMs,
          errorCode: 'receipt_timeout',
          errorMessage: '高权限单步回执超时丢失，结果未知，已中止并禁止重试'
        })
      }, effectiveTimeoutMs)
      timer.unref?.()

      this.pendingMechanicSteps.set(requestId, {
        resolve,
        timer,
        requestId,
        sessionId,
        generation,
        seq
      })

      Promise.resolve(connection.send(wireMessage)).catch(error => {
        if (!this.pendingMechanicSteps.delete(requestId)) return
        clearTimeout(timer)
        this._handleConnectionLost(connection, error)
        resolve({
          requestId,
          protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
          sessionId,
          generation,
          seq,
          state: 'unknown',
          dispatchedPress: false,
          cancelled: true,
          idempotentReplay: false,
          elapsedMs: 0,
          errorCode: 'HOST_DISCONNECTED',
          errorMessage: error?.message || '高权限输入管道写入失败，结果未知，已中止'
        })
      })
    })
  }

  /**
   * 立即撤销 Host 专用执行线程内的在途玩法单步（优先于队列，等待 Host 释放确认）。
   */
  async cancelMechanicStep({ sessionId = '', generation = null, reason = 'cancel', timeoutMs = 600 } = {}) {
    const connection = this.connection
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
    const hasGen = Number.isInteger(generation) && generation >= 1
    if (!normalizedSessionId || this.activeMechanicStepSession?.sessionId === normalizedSessionId) {
      this.activeMechanicStepSession = null
    }
    if (!usable(connection)) {
      const hadPending = this.pendingMechanicSteps.size > 0
      if (hadPending) {
        this._settlePendingMechanicSteps('HOST_DISCONNECTED', '高权限输入通道已断开')
      }
      return {
        success: true,
        connected: false,
        cancelled: true,
        hadActiveStep: hadPending,
        inputReleased: true
      }
    }

    const requestId = this.createRequestId()
    const payload = {
      type: 'mechanic-step-cancel',
      requestId,
      protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
      ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
      ...(hasGen ? { generation } : {}),
      reason: String(reason || 'cancel')
    }

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pendingMechanicCancels.delete(requestId)) return
        resolve({
          success: false,
          connected: usable(this.connection),
          cancelled: false,
          hadActiveStep: this.pendingMechanicSteps.size > 0,
          inputReleased: false,
          errorCode: 'MECHANIC_CANCEL_TIMEOUT',
          errorMessage: '等待高权限 Host 撤销玩法单步确认超时'
        })
      }, Math.max(80, Number(timeoutMs) || 600))
      timer.unref?.()

      this.pendingMechanicCancels.set(requestId, { resolve, timer })
      Promise.resolve(connection.send(payload)).catch(error => {
        if (!this.pendingMechanicCancels.delete(requestId)) return
        clearTimeout(timer)
        this._handleConnectionLost(connection, error)
        resolve({
          success: false,
          connected: false,
          cancelled: true,
          hadActiveStep: false,
          inputReleased: false,
          errorCode: 'HOST_DISCONNECTED',
          errorMessage: error?.message || '高权限输入管道断连'
        })
      })
    })
  }

  /**
   * 通过已连接的高权限 Host 同步原生 Win32 RegisterHotKey 列表（零 UAC：未连接时不主动拉起 Host）。
   */
  async syncHotkeys(shortcuts = [], { timeoutMs = 3000, forceReregister = false } = {}) {
    const connection = this.connection
    if (!usable(connection)) {
      return {
        supported: false,
        connected: false,
        registered: [],
        failed: [],
        failedDetails: []
      }
    }
    const requestId = this.createRequestId()
    const normalized = Array.isArray(shortcuts)
      ? shortcuts
          .filter(item => item && typeof item.accelerator === 'string' && item.accelerator.trim())
          .map(item => ({
            key: String(item.key || '').trim(),
            accelerator: item.accelerator.trim()
          }))
      : []

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pendingHotkeySyncs.delete(requestId)) return
        resolve({
          supported: true,
          connected: usable(this.connection),
          registered: [],
          failed: normalized.map(item => item.accelerator),
          failedDetails: normalized.map(item => ({
            key: item.key,
            accelerator: item.accelerator,
            reason: 'timeout'
          })),
          error: 'HOTKEY_SYNC_TIMEOUT'
        })
      }, Math.max(500, Number(timeoutMs) || 3000))
      timer.unref?.()

      this.pendingHotkeySyncs.set(requestId, { resolve, timer })
      Promise.resolve(connection.send({
        type: 'hotkey-sync',
        requestId,
        shortcuts: normalized,
        ...(forceReregister ? { forceReregister: true } : {})
      })).catch(error => {
        if (!this.pendingHotkeySyncs.delete(requestId)) return
        clearTimeout(timer)
        this._handleConnectionLost(connection, error)
        resolve({
          supported: false,
          connected: false,
          registered: [],
          failed: [],
          failedDetails: [],
          error: error?.message || 'HOST_DISCONNECTED'
        })
      })
    })
  }

  /**
   * 同步返回兼容 ChildProcess 的对象（远程模式下异步完成 UAC/握手后立即发 spawn，
   * 与本地 spawn 的事件模型完全一致，调用方无需重写回调逻辑）。
   */
  spawnElevated({
    operationId,
    args = [],
    env = process.env,
    stdin = 'ignore',
    config = undefined,
    resident = undefined
  } = {}) {
    if (!this.isElevatedOperation(operationId)) {
      throw new ElevatedAutomationError('UNKNOWN_OPERATION', `未注册的高权限操作：${operationId}`)
    }
    if (!this.accepting) {
      throw new ElevatedAutomationError('ELEVATED_BROKER_CLOSED', '高权限自动化通道已关闭')
    }
    if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
      throw new ElevatedAutomationError('INVALID_CONFIG', '高权限模板配置必须是对象')
    }
    const requestId = this.createRequestId()
    const normalizedArgs = args.map(String)
    const normalizedStdin = stdin === 'pipe' ? 'pipe' : 'ignore'
    const isResident = resolveResidentFlag({
      operationId,
      args: normalizedArgs,
      stdin: normalizedStdin,
      resident
    })

    let spawnDispatched = false
    let cancelledBeforeSpawn = false
    let spawnGateResolved = false
    let resolveSpawnGate = () => {}
    const spawnSentPromise = new Promise(resolve => {
      resolveSpawnGate = value => {
        if (spawnGateResolved) return
        spawnGateResolved = true
        resolve(value)
      }
    })

    const child = new RemoteElevatedChild({
      requestId,
      operationId,
      resident: isResident,
      writeStdin: async (id, data) => {
        const ready = await spawnSentPromise
        if (!ready || child.terminated || child.killed) {
          throw new ElevatedAutomationError('HOST_DISCONNECTED', '高权限进程未启动或已结束')
        }
        const connection = this.connection
        if (!usable(connection)) throw new ElevatedAutomationError('HOST_DISCONNECTED', '高权限 Host 未连接')
        await connection.send({ type: 'stdin', requestId: id, data })
      },
      endStdin: async (id) => {
        const ready = await spawnSentPromise
        if (!ready || child.terminated) return
        const connection = this.connection
        if (!usable(connection)) return
        await connection.send({ type: 'stdin-end', requestId: id }).catch(() => {})
      },
      stop: async (id) => {
        if (!spawnDispatched) {
          cancelledBeforeSpawn = true
          resolveSpawnGate(false)
          child.cancelBeforeSpawn()
          return true
        }
        const ready = await spawnSentPromise
        if (!ready || child.terminated) return true
        const connection = this.connection
        if (!usable(connection)) return false
        try {
          await connection.send({ type: 'stop', requestId: id })
          return true
        } catch (error) {
          this._handleConnectionLost(connection, error)
          return false
        }
      },
      onTerminal: current => {
        if (this.active.get(current.requestId) === current) this.active.delete(current.requestId)
      }
    })
    this.active.set(requestId, child)

    const payload = {
      type: 'spawn',
      requestId,
      operationId,
      args: normalizedArgs,
      env: filterForwardedEnv(env),
      stdin: normalizedStdin,
      ...(config !== undefined ? { config } : {}),
      ...(isResident ? { resident: true } : {})
    }

    const sendSpawnOnConnection = connection => {
      if (cancelledBeforeSpawn || child.terminated || child.killed) {
        resolveSpawnGate(false)
        if (!child.terminated) child.cancelBeforeSpawn()
        return
      }
      if (!usable(connection)) {
        resolveSpawnGate(false)
        child.fail('HOST_DISCONNECTED', '高权限 Host 未连接')
        return
      }
      spawnDispatched = true
      return Promise.resolve(connection.send(payload))
        .then(() => {
          resolveSpawnGate(true)
        })
        .catch(error => {
          resolveSpawnGate(false)
          child.fail(error?.code || 'ELEVATION_FAILED', error?.message || '无法启动高权限自动化操作')
        })
    }

    if (usable(this.connection)) {
      const currentConnection = this.connection
      queueMicrotask(() => {
        void sendSpawnOnConnection(currentConnection)
      })
    } else {
      void this.ensureConnected()
        .then(connection => sendSpawnOnConnection(connection))
        .catch(error => {
          resolveSpawnGate(false)
          if (cancelledBeforeSpawn || child.terminated) return
          child.fail(error?.code || 'ELEVATION_FAILED', error?.message || '无法启动高权限自动化操作')
        })
    }

    return child
  }

  /**
   * 智能按需启动：游戏为普通权限时本地运行，游戏为管理员（或无法确认）时自动走高权限 Host。
   */
  async spawnSmart({
    operationId,
    pythonPath,
    localScriptPath,
    args = [],
    env = process.env,
    cwd = undefined,
    stdin = 'ignore',
    config = undefined,
    forceElevated = false,
    resident = undefined,
    cancelToken = null
  } = {}) {
    if (!this.isElevatedOperation(operationId)) {
      throw new ElevatedAutomationError('UNKNOWN_OPERATION', `未注册的高权限操作：${operationId}`)
    }
    if (cancelToken?.cancelled) {
      throw new ElevatedAutomationError('SPAWN_CANCELLED', '自动化操作启动前已取消')
    }
    const useElevated = await this.shouldUseElevatedHost({ pythonPath, env, forceElevated })
    if (cancelToken?.cancelled) {
      throw new ElevatedAutomationError('SPAWN_CANCELLED', '自动化操作启动前已取消')
    }
    if (useElevated) {
      return this.spawnElevated({ operationId, args, env, stdin, config, resident })
    }
    return this.spawnLocal(pythonPath, [localScriptPath, ...args], {
      shell: false,
      windowsHide: true,
      ...(cwd ? { cwd } : {}),
      env: {
        ...env,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      },
      stdio: [stdin === 'pipe' ? 'pipe' : 'ignore', 'pipe', 'pipe']
    })
  }

  /**
   * 一次性短命令执行（如激活游戏窗口、单次复制按键），带超时与退出码。
   */
  async execSmart({
    operationId,
    pythonPath,
    localScriptPath,
    args = [],
    env = process.env,
    timeoutMs = 5000,
    forceElevated = false
  } = {}) {
    const child = await this.spawnSmart({
      operationId,
      pythonPath,
      localScriptPath,
      args,
      env,
      stdin: 'ignore',
      forceElevated
    })
    return new Promise((resolve, reject) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish(Object.assign(new Error('高权限操作执行超时'), { code: 'ETIMEDOUT' }))
      }, timeoutMs)
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on?.('data', chunk => { stdout += String(chunk) })
      child.stderr?.on?.('data', chunk => { stderr += String(chunk) })
      child.once('error', error => finish(error))
      child.once('close', code => finish(null, { exitCode: code ?? 1, stdout, stderr }))
    })
  }

  async stopAll({ includeResident = true, excludeOperationIds = [] } = {}) {
    const excluded = new Set(
      (Array.isArray(excludeOperationIds) ? excludeOperationIds : [])
        .map(id => String(id || '').trim())
        .filter(Boolean)
    )
    const targets = [...this.active.values()].filter(child => (
      child
      && !child.terminated
      && !excluded.has(String(child.operationId || '').trim())
      && (includeResident || !child.isResident)
    ))
    const killErrors = []
    for (const child of targets) {
      try {
        child.kill('SIGTERM')
      } catch (err) {
        killErrors.push({
          operationId: String(child.operationId || ''),
          requestId: String(child.requestId || ''),
          error: err?.message || String(err)
        })
      }
    }
    const connection = this.connection || await this.startupPromise?.catch(() => null)
    const hasMechanicActivity = this.hasActiveMechanicStep()
    const supportsMechanicStep = Boolean(
      usable(connection)
      && Array.isArray(connection.capabilities)
      && connection.capabilities.includes('mechanic-step-v1')
    )
    let cancelledMechanicStep = false
    let mechanicCancelError = ''
    if (usable(connection) && (hasMechanicActivity || (targets.length === 0 && supportsMechanicStep))) {
      const cancelRes = await this.cancelMechanicStep({ reason: 'stop_all' }).catch(error => ({
        success: false,
        connected: usable(this.connection),
        inputReleased: false,
        errorMessage: error?.message || '取消高权限玩法单步失败'
      }))
      if (cancelRes?.hadActiveStep) {
        cancelledMechanicStep = true
      }
      if (cancelRes && cancelRes.success === false && cancelRes.connected === true && cancelRes.inputReleased === false) {
        mechanicCancelError = cancelRes.errorMessage || '未能确认高权限 Host 撤销在途玩法单步'
      }
    } else if (!usable(connection) && hasMechanicActivity) {
      this._settlePendingMechanicSteps('HOST_DISCONNECTED', '高权限输入通道未连接')
    }
    if (!usable(connection)) {
      if (killErrors.length > 0) {
        return {
          success: false,
          stopped: false,
          partial: true,
          error: `定向停止高权限常驻进程失败：${killErrors.map(e => `${e.operationId || e.requestId}(${e.error})`).join('；')}`,
          failedOperations: killErrors
        }
      }
      return { success: true, stopped: targets.length > 0 || cancelledMechanicStep }
    }
    if (targets.length === 0) {
      if (mechanicCancelError) {
        return { success: false, stopped: false, error: mechanicCancelError }
      }
      return { success: true, stopped: cancelledMechanicStep }
    }
    try {
      // 当存在需要保活的常驻 operationId（如汉化切换时保活 combat.mechanic-roll 常驻 OCR Worker）时，
      // 其余非排除 resident 已在上方逐个通过 child.kill('SIGTERM') 发送定向 stop，Host 兜底指令仅清非 resident，避免误杀保活进程。
      const hostIncludeResident = includeResident && excluded.size === 0
      const payload = hostIncludeResident
        ? { type: 'stop-all' }
        : { type: 'stop-all', includeResident: false }
      await connection.send(payload)
      if (killErrors.length > 0) {
        return {
          success: false,
          stopped: false,
          partial: true,
          error: `部分高权限常驻进程定向停止失败：${killErrors.map(e => `${e.operationId || e.requestId}(${e.error})`).join('；')}${mechanicCancelError ? `；${mechanicCancelError}` : ''}`,
          failedOperations: killErrors
        }
      }
      if (mechanicCancelError) {
        return {
          success: false,
          stopped: false,
          partial: true,
          error: mechanicCancelError
        }
      }
      return { success: true, stopped: true }
    } catch (error) {
      this._handleConnectionLost(connection, error)
      return {
        success: false,
        stopped: false,
        error: error?.message || '停止高权限自动化失败',
        ...(killErrors.length > 0 ? { failedOperations: killErrors } : {})
      }
    }
  }

  async stopNonResident() {
    return this.stopAll({ includeResident: false })
  }

  async shutdown() {
    this.accepting = false
    this.standardGameElevationExpiresAt = 0
    this.gameElevationPending = null
    const connection = this.connection || await this.startupPromise?.catch(() => null)
    const hadActive = usable(this.connection)
    this._settlePendingHotkeySyncs('HOST_SHUTDOWN')
    this._settlePendingMechanicSteps('HOST_SHUTDOWN', '应用正在退出')
    this._settlePendingMechanicCancels('HOST_SHUTDOWN')
    this._settlePendingWindowTargetSyncs('HOST_SHUTDOWN')
    if (usable(connection)) {
      try {
        await connection.send({ type: 'shutdown' })
      } catch {
        // 关闭阶段忽略断连错误
      }
      connection.close()
    }
    this.connection = null
    const pending = [...this.active.values()]
    this.active.clear()
    for (const child of pending) {
      child.fail('HOST_SHUTDOWN', '应用正在退出')
    }
    if (hadActive) this.emit('disconnected', null)
    return true
  }
}

export function createWindowsElevatedAutomation({
  resolveRuntime,
  execFileImpl,
  connectTimeoutMs = 15_000,
  createConnection,
  createPipeName = createSessionPipeName,
  createRequestId = randomUUID,
  parentProcessId = process.pid,
  platform = process.platform,
  spawnLocal = defaultSpawn,
  probeCurrentElevated = probeCurrentProcessElevated,
  probeGameElevation = probeTargetGameElevation,
  onElevationBlocked = null,
  detectAntivirus = detectRunningAntivirus,
  getGameWindowTargets = null,
  elevationBlockedCooldownMs = 4000,
  standardElevationCacheTtlMs = 3000,
  now = () => Date.now()
} = {}) {
  return new ElevatedAutomationBroker({
    platform,
    resolveRuntime,
    createPipeName,
    createRequestId,
    parentProcessId,
    spawnLocal,
    probeCurrentElevated,
    probeGameElevation,
    onElevationBlocked,
    detectAntivirus,
    getGameWindowTargets,
    elevationBlockedCooldownMs,
    standardElevationCacheTtlMs,
    now,
    launchHost: async descriptor => {
      const invocation = buildRunAsInvocation(descriptor)
      return launchElevatedHost(invocation, { execFileImpl })
    },
    connectHost: options => connectNamedPipeHost({
      ...options,
      timeoutMs: connectTimeoutMs,
      ...(createConnection ? { createConnection } : {})
    })
  })
}
