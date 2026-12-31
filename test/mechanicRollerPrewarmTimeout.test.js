import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import {
  MapMechanicRollerManager,
  WORKER_PREWARM_READY_TIMEOUT_MS,
  WORKER_READY_TIMEOUT_MS
} from '../electron/modules/combat/mechanicRollerManager.js'
import { MECHANIC_FEEDBACK_DURATIONS } from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import { installIpcErrorDiagnostics } from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { createDefaultMechanicRollerConfig } from '../shared/mapMechanicRoller.js'

function createFakeWorker({ pid = 77001, readyDelayMs = null, warmupError = null } = {}) {
  const child = new EventEmitter()
  child.pid = pid
  child.killed = false
  child.exitCode = null
  child.commands = []
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.stdin.on('data', chunk => {
    const lines = String(chunk || '').split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      try {
        const msg = JSON.parse(line)
        child.commands.push(msg)
        if (msg.cmd === 'roll') {
          child.stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: msg.runId })}\n`)
        } else if (msg.cmd === 'stop') {
          child.stdout.write(`EVENT ${JSON.stringify({ event: 'stop_ack', requestId: msg.requestId, inputFrozen: true, inputReleased: true })}\n`)
          child.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'user_stopped', reason: '已停止', operations: 0 })}\n`)
        } else if (msg.cmd === 'shutdown') {
          child.kill()
        }
      } catch {
        // ignore
      }
    }
  })
  child.kill = () => {
    if (child.killed) return
    child.killed = true
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0))
  }

  let timer = null
  if (warmupError) {
    timer = setTimeout(() => {
      if (child.killed) return
      child.stdout.write(`EVENT ${JSON.stringify({
        event: 'error',
        errorCode: warmupError.code || 'WARMUP_FAILED',
        error: warmupError.message || 'OCR 模型预热自检失败'
      })}\n`)
      child.killed = true
      child.exitCode = 1
      queueMicrotask(() => child.emit('close', 1))
    }, warmupError.delayMs ?? 10)
    timer.unref?.()
  } else if (typeof readyDelayMs === 'number') {
    timer = setTimeout(() => {
      if (child.killed) return
      child.stdout.write(`EVENT ${JSON.stringify({
        event: 'ready',
        pid,
        processElevated: false,
        timings: { totalMs: readyDelayMs }
      })}\n`)
    }, readyDelayMs)
    timer.unref?.()
  }

  child._clearTimer = () => {
    if (timer) clearTimeout(timer)
  }
  return child
}

function makeEnabledConfig() {
  const cfg = createDefaultMechanicRollerConfig('zh')
  cfg.enabled = true
  return cfg
}

test('Item 728：冷启动/后台预热超时默认值放宽并与浮窗时长对齐，高配快启动零额外等待', async () => {
  assert.equal(WORKER_READY_TIMEOUT_MS, 45000)
  assert.equal(WORKER_PREWARM_READY_TIMEOUT_MS, 90000)
  assert.equal(MECHANIC_FEEDBACK_DURATIONS.starting, 45000)

  const cfg = makeEnabledConfig()
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    elevatedAutomation: () => null,
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }) },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      const worker = createFakeWorker({ pid: 78001, readyDelayMs: 5 })
      spawned.push(worker)
      return worker
    },
    stopProcess: async child => { child._clearTimer(); child.kill(); return true },
    workerReadyTimeoutMs: 45000,
    prewarmReadyTimeoutMs: 90000
  })

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })
    const t0 = Date.now()
    const res = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    const elapsedMs = Date.now() - t0
    assert.equal(res.success, true)
    assert.equal(res.prewarmed, true)
    assert.equal(mgr.workerReady, true)
    assert.ok(elapsedMs < 500, `高配快启动不应受宽容超时上限拖慢，实际耗时=${elapsedMs}ms`)
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})

test('Item 728：后台预热使用更宽容超时上限保底完成低配冷启动（超过前台阈值仍不中断）', async () => {
  const cfg = makeEnabledConfig()
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    elevatedAutomation: () => null,
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }) },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      const worker = createFakeWorker({ pid: 78002, readyDelayMs: 70 })
      spawned.push(worker)
      return worker
    },
    stopProcess: async child => { child._clearTimer(); child.kill(); return true },
    workerReadyTimeoutMs: 30,
    prewarmReadyTimeoutMs: 220
  })

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })
    const res = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    assert.equal(res.success, true)
    assert.equal(res.prewarmed, true)
    assert.equal(mgr.workerReady, true)
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})

test('Item 728：后台静默预热超时后干净强杀进程树、不弹游戏内失败浮窗、且绝不锁死后续按键启动', async () => {
  const cfg = makeEnabledConfig()
  const overlayEvents = []
  const killedPids = []
  const statusEvents = []
  let lockHeld = false
  const automationLock = {
    acquire() {
      if (lockHeld) return { success: false, owner: 'map-mechanic-roller', error: 'locked' }
      lockHeld = true
      return { success: true }
    },
    release() {
      lockHeld = false
    }
  }

  let spawnCount = 0
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    automationLock,
    elevatedAutomation: () => null,
    feedbackOverlay: {
      prime() {},
      clearHighlights() {},
      hide() {},
      close() {},
      showForStatus(payload) {
        overlayEvents.push(payload)
      }
    },
    python: {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }),
      killPythonProcessTree: async pid => {
        killedPids.push(pid)
        return true
      }
    },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      spawnCount += 1
      // 第 1 次预热模拟卡死超时，第 2 次用户主动 start() 模拟迅速恢复就绪
      const child = spawnCount === 1
        ? createFakeWorker({ pid: 78101, readyDelayMs: null })
        : createFakeWorker({ pid: 78102, readyDelayMs: 10 })
      spawned.push(child)
      return child
    },
    stopProcess: async (child, opts) => {
      await opts?.killTree?.(child.pid)
      child._clearTimer()
      child.kill()
      return true
    },
    onStatus: payload => statusEvents.push(payload),
    workerReadyTimeoutMs: 40,
    prewarmReadyTimeoutMs: 45
  })

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

    // 1) 后台预热超时：干净清理进程树、不向游戏内弹红窗、不占锁、保持 idle
    const prewarmRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    assert.equal(prewarmRes.success, false)
    assert.equal(prewarmRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(prewarmRes.errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(prewarmRes.telemetryReported, true)
    await mgr._awaitPendingWorkerKills()
    assert.deepEqual(killedPids, [78101], '超时进程必须经 killTree 干净回收，不留僵尸进程')
    assert.equal(spawned[0].killed, true)
    assert.equal(mgr.worker, null)
    assert.equal(mgr.workerReady, false)
    assert.equal(mgr.workerWarming, false)
    assert.equal(mgr.status, 'idle')
    assert.equal(lockHeld, false, '后台预热失败绝不能锁死互斥锁')
    assert.equal(
      overlayEvents.filter(e => e.event === 'error').length,
      0,
      '后台静默预热超时绝不应向游戏内弹出红色启动失败浮窗'
    )
    assert.equal(
      statusEvents.filter(e => e.event === 'error' && e.errorCode === 'OCR_INIT_TIMEOUT').length,
      1
    )

    // 2) 后续真实热键 start() 不被锁死，能重新拉起新 Worker 并正常下发 roll
    const startRes = await mgr.start({ config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
    assert.equal(startRes.success, true)
    assert.equal(spawnCount, 2)
    assert.equal(mgr.workerReady, true)
    assert.ok(spawned[1].commands.some(c => c.cmd === 'roll'), '恢复启动后应正常下发 roll 指令')
    await mgr.stop('user')
    assert.equal(lockHeld, false)
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})

test('Item 728：前台 start() 冷启动超时正常展示启动失败浮窗并释放互斥锁，后台预热 WARMUP_FAILED 透传错误码且不弹窗', async () => {
  const cfg = makeEnabledConfig()
  const overlayEvents = []
  const errorEvents = []
  let lockHeld = false
  const automationLock = {
    acquire() {
      lockHeld = true
      return { success: true }
    },
    release() {
      lockHeld = false
    }
  }

  let mode = 'timeout'
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    automationLock,
    elevatedAutomation: () => null,
    feedbackOverlay: {
      prime() {},
      clearHighlights() {},
      hide() {},
      close() {},
      showForStatus(payload) {
        overlayEvents.push(payload)
      }
    },
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }) },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      const child = mode === 'timeout'
        ? createFakeWorker({ pid: 78201, readyDelayMs: null })
        : createFakeWorker({ pid: 78202, warmupError: { code: 'WARMUP_FAILED', message: 'OCR 模型预热自检失败：onnx error', delayMs: 10 } })
      spawned.push(child)
      return child
    },
    stopProcess: async child => { child._clearTimer(); child.kill(); return true },
    onStatus: payload => {
      if (payload?.event === 'error') errorEvents.push(payload)
    },
    workerReadyTimeoutMs: 30,
    prewarmReadyTimeoutMs: 60
  })

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

    // 1) 前台 start() 冷启动超时 -> 正常弹浮窗提示用户、释放锁、且仅触发 1 次 error 事件
    const startRes = await mgr.start({ config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
    assert.equal(startRes.success, false)
    assert.equal(startRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.telemetryReported, true)
    assert.equal(lockHeld, false)
    assert.equal(mgr.status, 'idle')
    assert.equal(errorEvents.length, 1, '前台冷启动超时应仅发出 1 次 error 状态事件')
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 1, '前台冷启动超时应向用户展示启动失败浮窗')

    // 2) 后台预热期间 Python 上报 WARMUP_FAILED 退出 -> 透传 WARMUP_FAILED 与 telemetryReported，且不弹浮窗
    mode = 'warmup_failed'
    overlayEvents.length = 0
    errorEvents.length = 0
    const prewarmFail = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    assert.equal(prewarmFail.success, false)
    assert.equal(prewarmFail.code, 'WARMUP_FAILED')
    assert.equal(prewarmFail.errorCode, 'WARMUP_FAILED')
    assert.equal(prewarmFail.telemetryReported, true)
    assert.equal(errorEvents.length, 1)
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 0, '后台预热 WARMUP_FAILED 不应弹窗打扰玩家')

    // 3) 预热进行中关闭功能 -> 返回 code: DISABLED，避免被 IPC 遥测误报为 IPC_FAILED
    mode = 'timeout'
    const pendingPrewarm = mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    await new Promise(r => setTimeout(r, 8))
    const disabledCfg = { ...cfg, enabled: false }
    mgr.syncRuntimeConfig({ enabled: false, config: disabledCfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })
    const cancelledRes = await pendingPrewarm
    assert.equal(cancelledRes.success, false)
    assert.equal(cancelledRes.code, 'DISABLED')
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})

test('Item 728 P1-1：前台 start() 冷启动与汇合预热遇 WARMUP_FAILED 退出不误返 cancelled，弹失败浮窗、释锁且精确上报 1 次遥测', async () => {
  const cfg = makeEnabledConfig()
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const telemetryCaptured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      telemetryCaptured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const overlayEvents = []
  const statusEvents = []
  let lockHeld = false
  const automationLock = {
    acquire() {
      if (lockHeld) return { success: false, owner: 'map-mechanic-roller', error: 'locked' }
      lockHeld = true
      return { success: true }
    },
    release() {
      lockHeld = false
    }
  }

  let spawnCount = 0
  let delayMs = 12
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    automationLock,
    elevatedAutomation: () => null,
    feedbackOverlay: {
      prime() {},
      clearHighlights() {},
      hide() {},
      close() {},
      showForStatus(payload) {
        overlayEvents.push(payload)
      }
    },
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }) },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      spawnCount += 1
      const child = createFakeWorker({
        pid: 78300 + spawnCount,
        warmupError: {
          code: 'WARMUP_FAILED',
          message: 'OCR 模型预热自检失败：onnx init failed',
          delayMs
        }
      })
      spawned.push(child)
      return child
    },
    stopProcess: async child => { child._clearTimer(); child.kill(); return true },
    onStatus: payload => {
      statusEvents.push(payload)
      if (payload?.event === 'error') {
        void fakeReporter.recordRuntimeError({
          moduleKey: 'mechanics_roll',
          errorCode: payload?.errorCode || payload?.stopCode || 'SCRIPT_ERROR',
          message: payload?.error || payload?.reason || payload?.stopReason || '玩法洗词脚本异常停机',
          stage: 'mechanic_roller_script'
        })
      }
    },
    workerReadyTimeoutMs: 200,
    prewarmReadyTimeoutMs: 400
  })

  fakeIpcMain.handle('combat-prewarm-mechanic-roller', async (_event, options = {}) => mgr.prewarm(options))
  fakeIpcMain.handle('combat-mechanic-roll-start', async (_event, payload = {}) => mgr.start(payload))

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

    // 1A) 前台直接 start() 冷启动遇 WARMUP_FAILED 退出：绝不误返 cancelled:true，精确上报 1 次并弹失败浮窗
    const directStartRes = await handlers.get('combat-mechanic-roll-start')({}, {
      config: cfg,
      preset: cfg.presets[0],
      triggerSource: 'hotkey'
    })
    assert.equal(directStartRes.success, false)
    assert.equal(directStartRes.cancelled, undefined, 'WARMUP_FAILED 绝不能误报为 cancelled: true')
    assert.equal(directStartRes.code, 'WARMUP_FAILED')
    assert.equal(directStartRes.errorCode, 'WARMUP_FAILED')
    assert.equal(directStartRes.telemetryReported, true)
    assert.match(directStartRes.error, /OCR 模型预热自检失败/)
    assert.equal(mgr.status, 'idle')
    assert.equal(mgr.worker, null)
    assert.equal(lockHeld, false, '冷启动失败后必须释放全局互斥锁')
    assert.equal(statusEvents.filter(e => e.event === 'stopped').length, 0, '冷启动失败不应抢发泛化 stopped')
    assert.equal(statusEvents.filter(e => e.event === 'error' && e.errorCode === 'WARMUP_FAILED').length, 1)
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 1, '前台冷启动失败必须弹出启动失败浮窗')
    assert.equal(telemetryCaptured.length, 1, '真实 WARMUP_FAILED 必须精确上报 1 次（既非 0 次也非 2 次）')
    assert.equal(telemetryCaptured[0].moduleKey, 'mechanics_roll')
    assert.equal(telemetryCaptured[0].errorCode, 'WARMUP_FAILED')
    assert.equal(telemetryCaptured[0].stage, 'mechanic_roller_script')

    // 1B) 后台预热进行中，前台 start() 汇合等待后 Worker 报 WARMUP_FAILED 退出：仅拉起 1 次 Worker，不误返 cancelled，精确上报 1 次
    spawnCount = 0
    delayMs = 35
    overlayEvents.length = 0
    statusEvents.length = 0
    telemetryCaptured.length = 0

    const prewarmPromise = handlers.get('combat-prewarm-mechanic-roller')({}, { primeOverlay: false, prewarmWorker: true })
    await new Promise(r => setTimeout(r, 8))
    const joinedStartPromise = handlers.get('combat-mechanic-roll-start')({}, {
      config: cfg,
      preset: cfg.presets[0],
      triggerSource: 'hotkey'
    })
    const [prewarmRes, joinedStartRes] = await Promise.all([prewarmPromise, joinedStartPromise])

    assert.equal(spawnCount, 1, '汇合等待预热遇 WARMUP_FAILED 时不应无谓二次拉起第 2 个 Worker')
    assert.equal(prewarmRes.success, false)
    assert.equal(prewarmRes.code, 'WARMUP_FAILED')
    assert.equal(prewarmRes.telemetryReported, true)
    assert.equal(joinedStartRes.success, false)
    assert.equal(joinedStartRes.cancelled, undefined)
    assert.equal(joinedStartRes.code, 'WARMUP_FAILED')
    assert.equal(joinedStartRes.errorCode, 'WARMUP_FAILED')
    assert.equal(joinedStartRes.telemetryReported, true)
    assert.equal(mgr.status, 'idle')
    assert.equal(lockHeld, false)
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 1)
    assert.equal(telemetryCaptured.length, 1, 'prewarm 与 start 汇合遇同一 WARMUP_FAILED 必须合计仅上报 1 次')
    assert.equal(telemetryCaptured[0].errorCode, 'WARMUP_FAILED')
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})

test('Item 728 P1-2：后台 90s 预热进行中触发前台 start() 汇合时立即收紧超时至前台 45s 上限，弹失败浮窗、回收进程树、释锁且仅上报 1 次', async () => {
  const cfg = makeEnabledConfig()
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const telemetryCaptured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      telemetryCaptured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const overlayEvents = []
  const killedPids = []
  let lockHeld = false
  const automationLock = {
    acquire() {
      if (lockHeld) return { success: false, owner: 'map-mechanic-roller', error: 'locked' }
      lockHeld = true
      return { success: true }
    },
    release() {
      lockHeld = false
    }
  }

  let pidSeed = 78400
  const spawned = []
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    automationLock,
    elevatedAutomation: () => null,
    feedbackOverlay: {
      prime() {},
      clearHighlights() {},
      hide() {},
      close() {},
      showForStatus(payload) {
        overlayEvents.push(payload)
      }
    },
    python: {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }),
      killPythonProcessTree: async pid => {
        killedPids.push(pid)
        return true
      }
    },
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnWorker: () => {
      const child = createFakeWorker({ pid: ++pidSeed, readyDelayMs: null })
      spawned.push(child)
      return child
    },
    stopProcess: async (child, opts) => {
      await opts?.killTree?.(child.pid)
      child._clearTimer()
      child.kill()
      return true
    },
    onStatus: payload => {
      if (payload?.event === 'error') {
        void fakeReporter.recordRuntimeError({
          moduleKey: 'mechanics_roll',
          errorCode: payload?.errorCode || payload?.stopCode || 'SCRIPT_ERROR',
          message: payload?.error || payload?.reason || payload?.stopReason || '玩法洗词脚本异常停机',
          stage: 'mechanic_roller_script'
        })
      }
    },
    workerReadyTimeoutMs: 55,
    prewarmReadyTimeoutMs: 360
  })

  fakeIpcMain.handle('combat-prewarm-mechanic-roller', async (_event, options = {}) => mgr.prewarm(options))
  fakeIpcMain.handle('combat-mechanic-roll-start', async (_event, payload = {}) => mgr.start(payload))

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

    // 2A) 后台预热启动 12ms 后触发前台 start() 汇合：总耗时应收紧至 ~55ms，绝不拖满 360ms
    const t0 = Date.now()
    const prewarmPromise = handlers.get('combat-prewarm-mechanic-roller')({}, { primeOverlay: false, prewarmWorker: true })
    await new Promise(r => setTimeout(r, 12))
    const startPromise = handlers.get('combat-mechanic-roll-start')({}, {
      config: cfg,
      preset: cfg.presets[0],
      triggerSource: 'hotkey'
    })
    const [prewarmRes, startRes] = await Promise.all([prewarmPromise, startPromise])
    const totalElapsedMs = Date.now() - t0
    await mgr._awaitPendingWorkerKills()

    assert.ok(totalElapsedMs < 200, `前台汇合应立即将超时收紧至前台上限(55ms)而非拖满后台上限(360ms)，实际=${totalElapsedMs}ms`)
    assert.equal(prewarmRes.success, false)
    assert.equal(prewarmRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(prewarmRes.telemetryReported, true)
    assert.equal(startRes.success, false)
    assert.equal(startRes.cancelled, undefined)
    assert.equal(startRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.telemetryReported, true)
    assert.deepEqual(killedPids, [78401], '收紧超时后必须经 killTree 干净回收子进程')
    assert.equal(mgr.status, 'idle')
    assert.equal(lockHeld, false, '超时失败后必须释放全局互斥锁')
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 1, '前台汇合超时必须弹出失败浮窗（非 skipOverlayNotify）')
    assert.equal(telemetryCaptured.length, 1, '汇合超时必须精确上报 1 次 OCR_INIT_TIMEOUT')
    assert.equal(telemetryCaptured[0].moduleKey, 'mechanics_roll')
    assert.equal(telemetryCaptured[0].errorCode, 'OCR_INIT_TIMEOUT')

    // 2B) 后台预热已耗时超过前台上限(75ms > 55ms) 时触发前台 start() 汇合：应立即超时收口而非再等至 360ms
    overlayEvents.length = 0
    telemetryCaptured.length = 0
    const prewarmPromise2 = handlers.get('combat-prewarm-mechanic-roller')({}, { primeOverlay: false, prewarmWorker: true })
    await new Promise(r => setTimeout(r, 75))
    const fgStartAt = Date.now()
    const startPromise2 = handlers.get('combat-mechanic-roll-start')({}, {
      config: cfg,
      preset: cfg.presets[0],
      triggerSource: 'hotkey'
    })
    const [, startRes2] = await Promise.all([prewarmPromise2, startPromise2])
    const fgWaitMs = Date.now() - fgStartAt
    await mgr._awaitPendingWorkerKills()

    assert.ok(fgWaitMs < 120, `后台已超过前台上限时汇合应立即收口，实际前台等待=${fgWaitMs}ms`)
    assert.equal(startRes2.success, false)
    assert.equal(startRes2.code, 'OCR_INIT_TIMEOUT')
    assert.deepEqual(killedPids, [78401, 78402])
    assert.equal(lockHeld, false)
    assert.equal(overlayEvents.filter(e => e.event === 'error').length, 1)
    assert.equal(telemetryCaptured.length, 1)
  } finally {
    for (const c of spawned) c._clearTimer()
    await mgr.cleanup()
  }
})
