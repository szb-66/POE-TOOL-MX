import { spawn as defaultSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'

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

export const ELEVATED_OPERATION_IDS = Object.freeze([
  'window.activate-game',
  'price.copy-item',
  'crafting.items',
  'crafting.maps',
  'combat.assist',
  'combat.mechanic-roll',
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
    this.onElevationBlocked = onElevationBlocked
    this.elevationBlockedCooldownMs = Math.max(0, Number(elevationBlockedCooldownMs) || 0)
    this.standardElevationCacheTtlMs = Math.max(0, Number(standardElevationCacheTtlMs) || 0)
    this.now = now

    this.connection = null
    this.startupPromise = null
    this.active = new Map()
    this.pendingHotkeySyncs = new Map()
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
      const child = this.active.get(message?.requestId)
      if (child) child.accept(message)
    })
    connection.on('error', error => this._handleConnectionLost(connection, error))
    connection.on('close', () => this._handleConnectionLost(connection))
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

  _handleConnectionLost(connection, error = null) {
    const wasCurrent = this.connection === connection
    if (wasCurrent) this.connection = null
    this._settlePendingHotkeySyncs(error?.message || 'HOST_DISCONNECTED')
    const pending = [...this.active.values()]
    this.active.clear()
    const message = error?.message || '高权限自动化 Host 连接已断开'
    for (const child of pending) {
      child.fail('HOST_DISCONNECTED', message)
    }
    if (wasCurrent) this.emit('disconnected', error || null)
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
      return { success: true, stopped: targets.length > 0 }
    }
    if (targets.length === 0) {
      return { success: true, stopped: false }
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
          error: `部分高权限常驻进程定向停止失败：${killErrors.map(e => `${e.operationId || e.requestId}(${e.error})`).join('；')}`,
          failedOperations: killErrors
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
