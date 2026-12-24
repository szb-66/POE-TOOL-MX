import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { toElectronAccelerator } from '../shared/electronAccelerator.js'
import { isDefaultShortcutAccelerator } from '../electron/modules/onboardingTelemetry/shortcutRegistration.js'
import {
  createShortcutFailureTracker,
  createShortcutRetryController
} from '../electron/modules/shortcuts/recoveryCoordinator.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import {
  computeCompactHighlightsLayout,
  computeMechanicOverlayLayout,
  convertMatchedScreenRegionsToDip
} from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import {
  ElevatedAutomationBroker,
  SmartChildProxy,
  spawnOperationProcess
} from '../electron/modules/elevatedAutomation/index.js'
import { stopPythonProcess } from '../electron/modules/python/process.js'
import { BagStashWorkerManager } from '../electron/modules/bag/stashWorker.js'
import {
  createDefaultCombatAreaGate,
  evaluateCombatAreaGate,
  normalizeCombatAssist,
  validateLoopAssist,
  validatePortalAssist,
  validatePotionAssist
} from '../shared/combatAssist.js'
import { normalizeAutomationTiming, pythonAutomationTiming } from '../shared/operationDelay.js'
import { createEventLineParser, createTailBuffer } from '../electron/modules/python/pythonEventProcess.js'
import { writeJsonFileSyncSafe } from '../electron/modules/watcher/tempJsonFile.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { createListingLocalizer } from '../electron/modules/priceCheck/listingLocalizer.js'
import { captureFreshClipboardText } from '../electron/modules/priceCheck/clipboardCapture.js'
import { ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PYTHON_EXE = process.env.POE_TEST_PYTHON || 'python'
const readRepoFile = relPath => fs.readFileSync(path.join(ROOT, relPath), 'utf8').replace(/\r\n/g, '\n')

function createGlobalShortcutMock({ failSet = new Set() } = {}) {
  const registered = new Map()
  return {
    registered,
    register(accelerator, callback) {
      if (failSet.has(accelerator)) return false
      registered.set(accelerator, callback)
      return true
    },
    unregister(accelerator) {
      registered.delete(accelerator)
    }
  }
}

function loadShortcutManager(globalShortcutMock) {
  const transformed = readRepoFile('electron/modules/shortcuts/manager.js')
    .replace("import { globalShortcut } from 'electron'\n", '')
    .replace("import { toElectronAccelerator } from '../../../shared/electronAccelerator.js'\n", '')
    .replaceAll('export function ', 'function ')
    .replaceAll('export const ', 'const ')
  const sandbox = {
    console,
    globalShortcut: globalShortcutMock,
    toElectronAccelerator,
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, RegExp, Promise
  }
  vm.createContext(sandbox)
  vm.runInContext(
    `${transformed}\n;globalThis.__api = {
      setElevatedHotkeyBridge,
      registerConfiguredShortcut,
      setConfiguredShortcuts,
      setScopeEnabled,
      setScopeActive,
      retryFailedShortcuts,
      getScopeState,
      unregisterAll
    }`,
    sandbox
  )
  return sandbox.__api
}

function loadShortcutIpcHandlers({ mechanicFeedbackOverlay, scopeState = { gameForeground: true, available: true } } = {}) {
  const handlers = new Map()
  const transformed = readRepoFile('electron/modules/ipc/shortcut.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replaceAll('export function ', 'function ')
  const sandbox = {
    console,
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    isDefaultShortcutAccelerator,
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, Promise
  }
  vm.createContext(sandbox)
  vm.runInContext(`${transformed}\n;globalThis.__register = registerShortcutHandlers`, sandbox)
  sandbox.__register(
    {
      registerGlobalShortcut: () => true,
      unregisterGlobalShortcut: () => true,
      unregisterAll: () => {},
      registerConfiguredShortcut: () => ({ success: true }),
      unregisterConfiguredShortcut: () => ({ success: true }),
      setConfiguredShortcuts: () => ({ success: true }),
      setScopeEnabled: () => ({ success: true }),
      setCaptureSuspended: () => ({ success: true }),
      getScopeState: () => scopeState,
      getRegisteredShortcuts: () => new Map()
    },
    { getMainWindow: () => ({ isDestroyed: () => false, isFocused: () => false, webContents: { send: () => {} } }) },
    { mechanicFeedbackOverlay }
  )
  return handlers
}

function loadCombatIpcSandbox({ ensureStarted, stopPythonImpl = async () => true } = {}) {
  const handlers = new Map()
  const sentStatuses = []
  const launches = []
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-combat-reg-'))
  const moduleUrl = new URL('../electron/modules/ipc/combat.js', import.meta.url)
  const transformed = readRepoFile('electron/modules/ipc/combat.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replaceAll('export async function ', 'async function ')
    .replaceAll('export function ', 'function ')
    .replaceAll('import.meta.url', JSON.stringify(moduleUrl.href))
  const sandbox = {
    fs, path, URL, Buffer, Date, Math, Map, WeakSet, Set, setTimeout, clearTimeout, structuredClone, process, console, Promise,
    app: { isPackaged: false },
    fileURLToPath,
    createEventLineParser,
    createTailBuffer,
    writeJsonFileSyncSafe,
    createDefaultCombatAreaGate,
    evaluateCombatAreaGate,
    normalizeCombatAssist,
    validateLoopAssist,
    validatePortalAssist,
    validatePotionAssist,
    normalizeAutomationTiming,
    pythonAutomationTiming,
    getElevatedAutomation: () => null,
    shouldRecordMechanicOcrFailure: () => false,
    MapMechanicRollerManager: null,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    spawnOperationProcess: ({ pythonPath, scriptPath, args = [], fallbackSpawn }) => fallbackSpawn(pythonPath, [scriptPath, ...args]),
    stopPythonProcess: stopPythonImpl,
    spawn: (_python, args) => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.pid = 7000 + launches.length + 1
      child.exitCode = null
      child.killed = false
      child.kill = () => { child.killed = true; return true }
      launches.push({ args, child })
      return child
    }
  }
  vm.createContext(sandbox)
  vm.runInContext(
    `${transformed}\n;globalThis.__api = {
      registerCombatHandlers,
      stopPotionAutomation,
      stopLoopAutomation,
      cleanupCombatProcesses
    }`,
    sandbox
  )
  const windowMock = {
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => { if (ch === 'combat-status') sentStatuses.push(payload) } }
    })
  }
  sandbox.__api.registerCombatHandlers(
    { detectPythonPath: () => 'python.exe', killPythonProcessTree: async () => true },
    windowMock,
    { getFilePaths: () => ({ tempDir: tmpDir }) },
    {
      clientEvents: {
        snapshot: () => ({ enabled: false, state: 'stopped', gameState: 'unknown' }),
        currentContext: () => null,
        onSnapshot: () => () => {},
        ensureStarted: ensureStarted || (async () => {})
      }
    }
  )
  return {
    handlers,
    sentStatuses,
    launches,
    api: sandbox.__api,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

class FakeBrokerConnection extends EventEmitter {
  constructor() {
    super()
    this.sent = []
    this.closed = false
  }
  send(payload) {
    this.sent.push(payload)
    return Promise.resolve()
  }
  close() {
    this.closed = true
  }
}

// 1. [Spec-P0-1] & [Spec-P2-5]
test('[Spec-P0-1] 高权限热键桥接占用冲突重试一次后即记录 SHORTCUT_FAILED 并终止死循环', async () => {
  const gsMock = createGlobalShortcutMock()
  const shortcuts = loadShortcutManager(gsMock)
  const recordedErrors = []
  const broadcasts = []
  const scheduledTimers = []

  const failureTracker = createShortcutFailureTracker({
    onboardingTelemetry: { recordError: code => recordedErrors.push(code) }
  })
  const retryController = createShortcutRetryController({
    shortcuts,
    failureTracker,
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (_ch, payload) => broadcasts.push(payload) }
    }),
    setTimer: (fn, delay) => {
      const handle = { fn, delay, cleared: false, unref() {} }
      scheduledTimers.push(handle)
      return handle
    },
    clearTimer: handle => { if (handle) handle.cleared = true },
    defaultRetryDelayMs: 800
  })

  let syncCalls = 0
  shortcuts.setElevatedHotkeyBridge({
    isAvailable: () => true,
    syncHotkeys: async () => {
      syncCalls += 1
      return {
        supported: true,
        connected: true,
        registered: [],
        failedDetails: [{ key: 'priceCheck', accelerator: 'F5', reason: 'occupied' }]
      }
    },
    onAsyncStateChange: (scopeState, result) => {
      if (result?.success === false && Array.isArray(result.failedDetails) && result.failedDetails.length > 0) {
        retryController.handleScopeAttemptResult(result, {
          operation: 'shortcut_scope',
          allowRetry: !result.isRetry && Boolean(scopeState?.gameForeground)
        })
        return
      }
      retryController.broadcastScopeState({ retrying: false })
    }
  })

  shortcuts.setConfiguredShortcuts([{ key: 'priceCheck', accelerator: 'F5', callback: () => {} }], { rollbackOnFailure: false })
  shortcuts.setScopeActive(true)
  await new Promise(resolve => setTimeout(resolve, 20))

  // 首次异步失败：应进入 retrying=true 且只安排 1 次 800ms 重试，尚未记 SHORTCUT_FAILED
  assert.equal(scheduledTimers.length, 1)
  assert.equal(broadcasts.at(-1)?.retrying, true)
  assert.deepEqual(recordedErrors, [])

  // 触发 800ms 延迟重试
  scheduledTimers[0].fn()
  await new Promise(resolve => setTimeout(resolve, 20))

  // 重试仍失败：立即广播 retrying=false、记录 1 次 SHORTCUT_FAILED，且不再安排任何新定时器
  assert.equal(scheduledTimers.length, 1)
  assert.equal(broadcasts.at(-1)?.retrying, false)
  assert.deepEqual(recordedErrors, ['SHORTCUT_FAILED'])
  assert.ok(syncCalls >= 2)
})

test('[Spec-P2-5] 本地 Electron 分支 registerConfiguredShortcut 注册冲突失败时恢复原绑定', () => {
  const failSet = new Set(['F5'])
  const gsMock = createGlobalShortcutMock({ failSet })
  const shortcuts = loadShortcutManager(gsMock)
  shortcuts.setScopeEnabled(false)

  const oldCb = () => 'old'
  const first = shortcuts.registerConfiguredShortcut('F6', 'priceCheck', oldCb)
  assert.equal(first.success, true)
  assert.equal(gsMock.registered.has('F6'), true)

  const second = shortcuts.registerConfiguredShortcut('F5', 'priceCheck', () => 'new')
  assert.equal(second.success, false)
  assert.equal(second.reason, 'occupied')
  // 原绑定 F6 应被完整恢复到 intendedShortcuts 与 globalShortcut
  assert.equal(gsMock.registered.has('F6'), true)
  assert.deepEqual([...shortcuts.getScopeState().intended], ['F6'])
})

// 2. [Standards-P1-1] & [Standards-P2-2]
test('[Standards-P1-1 & Standards-P2-2] 国际服放行 shortcut-show-game-feedback 且处理器具备异常兜底与长度裁剪', async () => {
  assert.equal(
    serverChannelFailure(serverContext('international'), 'shortcut-show-game-feedback', false, [{}]),
    null
  )
  assert.equal(
    serverChannelFailure(serverContext('cn'), 'shortcut-show-game-feedback', false, [{}]),
    null
  )

  const received = []
  const handlers = loadShortcutIpcHandlers({
    mechanicFeedbackOverlay: {
      showGameNotice(payload) {
        received.push(payload)
        return 'notice-1'
      }
    }
  })
  const handler = handlers.get('shortcut-show-game-feedback')
  const res = await handler({}, {
    badge: 'B'.repeat(100),
    title: 'T'.repeat(500),
    detail: 'D'.repeat(1000)
  })
  assert.equal(res.shown, true)
  assert.equal(received[0].badge.length, 32)
  assert.equal(received[0].title.length, 200)
  assert.equal(received[0].detail.length, 400)

  const throwingHandlers = loadShortcutIpcHandlers({
    mechanicFeedbackOverlay: {
      showGameNotice() {
        throw new Error('boom')
      }
    }
  })
  const errRes = await throwingHandlers.get('shortcut-show-game-feedback')({}, { title: 'x' })
  assert.deepEqual({ ...errRes }, { shown: false, reason: 'overlay_error' })
})

// 3. [Standards-P1-2]
test('[Standards-P1-2] Win32SrcCopyCapturer 暴露真实 .monitors 且 InterfaceMatcher 缩放回退可用', { skip: process.platform !== 'win32' }, () => {
  const pyCode = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})`,
    'import poe_runtime_common as common',
    'import bag_auto_stash_template as bag',
    'cap = common.Win32SrcCopyCapturer()',
    'mons = cap.monitors',
    'assert isinstance(mons, list) and len(mons) >= 2, f"invalid monitors: {mons}"',
    'for m in mons:',
    '    assert m["width"] > 0 and m["height"] > 0, f"bad monitor rect: {m}"',
    'cap.close()',
    'matcher = bag.InterfaceMatcher.__new__(bag.InterfaceMatcher)',
    'matcher._sct = common.create_screen_capturer()',
    'p = mons[1]',
    'win_bounds = {"left": p["left"] + 10, "top": p["top"] + 10, "right": p["left"] + p["width"] - 10, "bottom": p["top"] + int(p["height"] * 0.85), "width": p["width"] - 20, "height": int(p["height"] * 0.85) - 10}',
    'h = matcher._containing_monitor_height(win_bounds)',
    'cands = matcher._fallback_scale_candidates(win_bounds, 0.4)',
    'matcher._sct.close()',
    'print(json.dumps({"count": len(mons), "detectedHeight": h, "expectedHeight": p["height"], "candidates": cands}))'
  ].join('\n')

  const proc = spawnSync(PYTHON_EXE, ['-c', pyCode], { encoding: 'utf8', windowsHide: true })
  assert.equal(proc.status, 0, `Python failed: ${proc.stderr || proc.stdout}`)
  const out = JSON.parse(proc.stdout.trim().split(/\r?\n/).at(-1))
  assert.ok(out.count >= 2)
  assert.equal(out.detectedHeight, out.expectedHeight)
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0)
})

// 4. [Standards-P1-4] & [Standards-P2-3]
test('[Standards-P1-4 & Standards-P2-3] mechanicFeedbackOverlay 降级不对 nativeOrigin 双重缩放，且收口左/隐藏徽标右侧外扩及样式隔离', () => {
  const mixedScreen = {
    screenToDipRect() { throw new Error('unavailable') },
    dipToScreenPoint() { throw new Error('unavailable') },
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      scaleFactor: 1,
      nativeOrigin: { x: 0, y: 0 }
    }),
    getAllDisplays: () => [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        scaleFactor: 1,
        nativeOrigin: { x: 0, y: 0 }
      },
      {
        bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
        scaleFactor: 1.5,
        nativeOrigin: { x: 1920, y: 0 }
      }
    ],
    getDisplayMatching: () => ({
      bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
      scaleFactor: 1.5
    })
  }

  // 副屏物理坐标 (1920 + 300, 150, 150x45) 在 1.5x 缩放下应映射为 DIP (1920 + 200, 100, 100x30)，加上 pad (8, 4)
  const converted = convertMatchedScreenRegionsToDip(
    [{ left: 2220, top: 150, width: 150, height: 45, text: '测试词缀' }],
    mixedScreen,
    'win32'
  )
  assert.equal(converted.length, 1)
  assert.equal(converted[0].x, 2120 - 8)
  assert.equal(converted[0].y, 100 - 4)
  assert.equal(converted[0].width, 100 + 16)
  assert.equal(converted[0].height, 30 + 8)

  // badgeSide='left' / 'hidden' 时右侧仅外扩 24px（非 72px）
  const compactLeft = computeCompactHighlightsLayout(
    { x: 0, y: 0 },
    [{ x: 200, y: 100, width: 100, height: 30, badgeSide: 'left' }],
    { x: 0, y: 0, width: 1000, height: 800 }
  )
  assert.equal(compactLeft.bounds.x, 200 - 72)
  assert.equal(compactLeft.bounds.x + compactLeft.bounds.width, 300 + 24)

  const compactHidden = computeCompactHighlightsLayout(
    { x: 0, y: 0 },
    [{ x: 200, y: 100, width: 100, height: 30, badgeSide: 'hidden' }],
    { x: 0, y: 0, width: 1000, height: 800 }
  )
  assert.equal(compactHidden.bounds.x, 200 - 24)
  assert.equal(compactHidden.bounds.x + compactHidden.bounds.width, 300 + 24)

  const layout = computeMechanicOverlayLayout(
    { left: 0, top: 0, right: 1000, bottom: 800 },
    [{ left: 900, top: 300, width: 80, height: 24 }],
    {
      screenToDipRect: (_w, r) => r,
      getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 })
    },
    'win32'
  )
  assert.equal(layout.highlightBoxes[0].badgeSide, 'left')

  const vueSrc = readRepoFile('src/domains/combat/MechanicFeedbackOverlayView.vue')
  assert.match(vueSrc, /html\.mechanic-feedback-overlay-root/)
  assert.doesNotMatch(vueSrc, /<style>\s*html,\s*body,\s*#app/)
})

// 5. [Spec-P1-8], [Standards-P2-1], [Spec-P2-4]
test('[Spec-P1-8] broker.stopAll 拦截未派发 microtask，SmartChildProxy 探测期急停零等待且不触发提权', async () => {
  const conn = new FakeBrokerConnection()
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => true
  })
  broker._attachConnection(conn)

  // 1. spawnElevated 尚在 microtask 排队期间立即 stopAll -> 绝不发送 spawn
  const pendingChild = broker.spawnElevated({ operationId: 'combat.assist', args: ['--mode', 'potion'] })
  const stopResult = await broker.stopAll()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopResult.success, true)
  assert.equal(stopResult.stopped, true)
  assert.equal(pendingChild.terminated, true)
  assert.equal(conn.sent.filter(m => m.type === 'spawn').length, 0)

  // 2. SmartChildProxy 在 shouldUseElevatedHost 探测期间被 stopPythonProcess 中止 -> 立即退出且不进 spawnElevated
  let resolveProbe
  let elevatedSpawnCalls = 0
  const probeBroker = new ElevatedAutomationBroker({
    platform: 'win32',
    probeCurrentElevated: async () => false,
    probeGameElevation: () => new Promise(resolve => { resolveProbe = resolve })
  })
  probeBroker.spawnElevated = () => {
    elevatedSpawnCalls += 1
    throw new Error('不应进入提权启动')
  }

  const proxy = spawnOperationProcess({
    operationId: 'combat.assist',
    pythonPath: 'python.exe',
    scriptPath: 'combat_assist_template.py',
    broker: probeBroker
  })
  assert.equal(proxy.isAttachPending, true)
  const t0 = Date.now()
  const stopped = await stopPythonProcess(proxy)
  const elapsed = Date.now() - t0
  assert.equal(stopped, true)
  assert.ok(elapsed < 400, `Expected immediate cancel, got ${elapsed}ms`)
  assert.equal(proxy.signalCode, 'SIGTERM')

  resolveProbe(true)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(elevatedSpawnCalls, 0)
})

test('[Standards-P2-1 & Spec-P2-4] 退出守卫与常驻入库 Worker warmup 取消及按 runId 精确取消', async () => {
  const registerAllIpcSrc = readRepoFile('electron/bootstrap/registerAllIpc.js')
  assert.match(registerAllIpcSrc, /setImmediate\(\(\) => \{\s*if \(isShuttingDown\(\)\) return\s*services\.foregroundWatcher = startForegroundWatcher/)
  const lifecycleSrc = readRepoFile('electron/bootstrap/lifecycle.js')
  assert.match(lifecycleSrc, /elevatedHotkeyEnsurer\?\.dispose\?\.\(\)/)

  // Spec-P2-4: warmup 返回后若已取消，不应写入 stdin 启动旧任务；cancelRun 带 expectedRunId 不误杀新任务
  const child = new EventEmitter()
  child.pid = 5151
  child.killed = false
  child.exitCode = null
  child.stdout = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}
  const writtenLines = []
  child.stdin = {
    destroyed: false,
    write: (line, cb) => { writtenLines.push(line); cb?.(); return true },
    end: () => {}
  }
  child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }

  let releaseWarmup
  const worker = new BagStashWorkerManager({
    spawnWorker: () => new Promise(resolve => { releaseWarmup = () => resolve(child) })
  })

  let cancelled = false
  const run1Promise = worker.startRun({
    config: { a: 1 },
    isCancelled: () => cancelled
  })
  await new Promise(resolve => setImmediate(resolve))
  releaseWarmup()
  await new Promise(resolve => setImmediate(resolve))
  cancelled = true
  child.stdout.emit('data', 'EVENT {"event":"worker-ready"}\n')
  await assert.rejects(run1Promise, { code: 'RUN_CANCELLED' })
  assert.equal(writtenLines.length, 0)
  assert.equal(worker.hasActiveRun(), false)

  // 启动 run2，用不匹配的 expectedRunId 取消不应影响 run2
  const run2 = await worker.startRun({ config: { a: 2 }, isCancelled: () => false })
  assert.equal(worker.cancelRun('user-stopped', { expectedRunId: 'other-run-id' }), false)
  assert.equal(worker.hasActiveRun(), true)
  assert.equal(worker.cancelRun('user-stopped', { expectedRunId: run2.runId }), true)
  worker.dispose()
})

// 6. [Spec-P1-9 & Spec-P1-10]
test('[Spec-P1-9 & Spec-P1-10] 战斗辅助 800ms 启动等待期可被急停取消，且旧进程延迟退出不清空新进程', async () => {
  let releaseWait
  const env = loadCombatIpcSandbox({
    ensureStarted: () => new Promise(resolve => { releaseWait = resolve })
  })
  try {
    const startPotion = env.handlers.get('combat-start-potion')
    const startLoop = env.handlers.get('combat-start-loop')
    const getPotionStatus = env.handlers.get('combat-get-potion-status')

    const validPotionCfg = {
      autoPauseInSafeZone: true,
      potion: {
        health: { enabled: true, point: { x: 100, y: 100 }, keys: ['1'], threshold: 60 },
        mana: { enabled: false, point: { x: 0, y: 0 }, keys: [] }
      }
    }
    const validLoopCfg = {
      autoPauseInSafeZone: true,
      loop: { tickMs: 50, items: [{ id: 'l1', key: '3', intervalMs: 3000, enabled: true }] }
    }

    // 1. 等待期内急停自动喝药 -> 立即取消且等待结束后不拉起子进程
    const p1 = startPotion({}, { config: validPotionCfg })
    await new Promise(resolve => setImmediate(resolve))
    const stopRes = await env.api.stopPotionAutomation()
    assert.deepEqual({ ...stopRes }, { success: true, stopped: true })
    releaseWait()
    const startRes = await p1
    assert.equal(startRes.success, false)
    assert.equal(startRes.cancelled, true)
    assert.equal(env.launches.length, 0)

    // 2. 等待期内急停主动循环 -> 同样取消且不拉起子进程
    const pLoop = startLoop({}, { config: validLoopCfg })
    await new Promise(resolve => setImmediate(resolve))
    const stopLoopRes = await env.api.stopLoopAutomation()
    assert.deepEqual({ ...stopLoopRes }, { success: true, stopped: true })
    releaseWait()
    const loopRes = await pLoop
    assert.equal(loopRes.success, false)
    assert.equal(loopRes.cancelled, true)
    assert.equal(env.launches.length, 0)

    // 3. 停启竞态：启动 proc1 -> 停止 -> 立即重启 proc2 -> proc1 延迟 close/error 不得清空 proc2 或推送 running=false
    const r1 = startPotion({}, { config: validPotionCfg })
    await new Promise(resolve => setImmediate(resolve))
    releaseWait()
    const started1 = await r1
    assert.equal(started1.success, true)
    const proc1 = env.launches[0].child

    await env.api.stopPotionAutomation()
    const r2 = startPotion({}, { config: validPotionCfg })
    await new Promise(resolve => setImmediate(resolve))
    releaseWait()
    const started2 = await r2
    assert.equal(started2.success, true)
    const proc2 = env.launches[1].child
    assert.notEqual(proc1.pid, proc2.pid)

    const statusCountBefore = env.sentStatuses.length
    proc1.emit('error', new Error('late error'))
    proc1.emit('close', 1)
    assert.equal(env.sentStatuses.length, statusCountBefore)
    const liveStatus = await getPotionStatus()
    assert.equal(liveStatus.running, true)
    assert.equal(liveStatus.processId, proc2.pid)
  } finally {
    await env.api.cleanupCombatProcesses()
    env.cleanup()
  }
})

// 7. [Spec-P1-11]
test('[Spec-P1-11] 制作浮窗 handleBatchResume 接入 resolveRetryFailureState 且两处成功分支守卫失败事件计数', () => {
  const overlaySrc = readRepoFile('src/domains/overlay/OverlayView.vue')
  const resumeSection = overlaySrc.slice(overlaySrc.indexOf('async function handleBatchResume()'), overlaySrc.indexOf('async function handleBatchRescan()'))
  assert.match(resumeSection, /const resetCountBefore = overlayRunResetCount/)
  assert.match(resumeSection, /const failureCountBefore = overlayFailureEventCount/)
  assert.match(resumeSection, /resolveRetryFailureState\(/)
  assert.match(resumeSection, /if \(overlayFailureEventCount === failureCountBefore\)/)

  const retrySection = overlaySrc.slice(overlaySrc.indexOf('async function handleRetry()'), overlaySrc.indexOf('async function handleBatchResume()'))
  assert.match(retrySection, /if \(overlayFailureEventCount === failureCountBefore\)/)
})

// 8. [Spec-P1-12], [Spec-P2-6], [Spec-P2-7], [Standards-P2-4/5]
test('[Spec-P1-12 & Spec-P2-6] 查价快捷键直驱模式在慢查询期间允许切查新物品且不重复 reposition 错误浮窗', async () => {
  const { catalog, status } = await loadTradeCatalog()
  let clock = 10_000
  const itemA = '物品类别: 通货\n稀 有 度: 通货\n混沌石\n--------\n堆叠数量: 1/20'
  const itemB = '物品类别: 通货\n稀 有 度: 通货\n崇高石\n--------\n堆叠数量: 1/20'
  let captureIndex = 0
  let abortedFirst = false
  let firstSearchReject = null
  const createCalls = []

  const service = new PriceCheckService({
    now: () => clock,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      clearCache() {},
      search: (_league, _query, { signal }) => new Promise((resolve, reject) => {
        if (captureIndex === 1) {
          firstSearchReject = reject
          signal.addEventListener('abort', () => {
            abortedFirst = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
          return
        }
        resolve({ id: 'q-b', total: 0, result: [] })
      }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => {
      captureIndex += 1
      return captureIndex === 1 ? itemA : itemB
    },
    overlay: {
      create: (snap, opts) => createCalls.push({ snap: structuredClone(snap), opts }),
      update: () => {}
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季', queryImmediately: true })
  await new Promise(resolve => setImmediate(resolve))

  const triggerA = service.triggerHotkeyCapture()
  assert.equal(triggerA.handled, true)
  // 等剪贴板捕获完成并进入慢网络查询
  await new Promise(resolve => setTimeout(resolve, 20))
  // 越过 150ms 去抖窗口但远小于 3000ms TTL
  clock += 200

  const triggerB = service.triggerHotkeyCapture()
  assert.equal(triggerB.handled, true)
  const [resA, resB] = await Promise.all([triggerA.promise, triggerB.promise])
  assert.equal(abortedFirst, true)
  assert.equal(resA.canceled, true)
  assert.equal(resB?.result?.queryId, 'q-b')
  assert.ok(firstSearchReject)

  // Spec-P2-6: check() 已展示过错误浮窗时，captureAndCheck 不得再次调用 overlay.create(..., { reposition: true })
  const errorCreateCalls = []
  const errService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      clearCache() {},
      search: async () => {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '网络超时')
      }
    },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => itemA,
    overlay: {
      create: (snap, opts) => errorCreateCalls.push({ status: snap.status, reposition: opts?.reposition }),
      update: () => {}
    }
  })
  errService.updateRuntime({ enabled: true, league: 'S31赛季', queryImmediately: true })
  await new Promise(resolve => setImmediate(resolve))

  await assert.rejects(
    errService.captureAndCheck({ league: 'S31赛季', queryImmediately: true }),
    { code: CHAOS_ERROR_CODES.NETWORK_ERROR }
  )
  // 绝不能对已展示错误的查询额外补发一次 status='error' 且 reposition=true 的 create
  assert.equal(errorCreateCalls.filter(call => call.status === 'error' && call.reposition === true).length, 0)
})

test('[Spec-P2-7 & Standards-P2-4/5] listingLocalizer 数值模板支持按 entry.id 过滤，查价浮窗样式/竞态/异常已收口', () => {
  const localizer = createListingLocalizer([
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'stat_alpha',
      en: '+# to Maximum Life',
      cn: '最大生命 +#',
      tw: '最大生命 +#'
    },
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'stat_beta',
      en: '+# to Maximum Life',
      cn: '生命上限 +#',
      tw: '生命上限 +#'
    }
  ])
  const translated = localizer.localizeMod('+50 to Maximum Life', { locale: 'cn', ids: ['stat_beta'] })
  assert.equal(translated, '生命上限 +50')

  const viewSrc = readRepoFile('src/domains/priceCheck/PriceCheckOverlayView.vue')
  assert.match(viewSrc, /<label class="check-label"><input v-model="state\.model\.identityPrecision\.allowNameOnly" type="checkbox">/)
  assert.match(viewSrc, /if \(generation !== hoverPreviewGeneration \|\| !hoveredPreview\.visible\) return/)
  assert.match(viewSrc, /async function load\(\)[\s\S]*?catch \(error\)[\s\S]*?actionError\.value/)
  assert.match(viewSrc, /async function rerun\(\)[\s\S]*?catch \(error\)[\s\S]*?actionError\.value/)
  assert.match(viewSrc, /async function loadMore\(\)[\s\S]*?catch \(error\)[\s\S]*?actionError\.value/)
  assert.match(viewSrc, /async function retryCatalog\(\)[\s\S]*?catch \(error\)[\s\S]*?actionError\.value/)
})

// 9. [Spec-P1-15] & [Spec-P2-8]
test('[Spec-P1-15 & Spec-P2-8] runDetectLogPath 异步探测代次过期时不覆盖用户新选 Client.txt，且地图跟踪清理日志错误与国服空赛季豁免', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-ce-gen-'))
  const oldLog = path.join(tmpDir, 'old', 'Client.txt')
  const newLog = path.join(tmpDir, 'new', 'Client.txt')
  fs.mkdirSync(path.dirname(oldLog), { recursive: true })
  fs.mkdirSync(path.dirname(newLog), { recursive: true })
  fs.writeFileSync(oldLog, '', 'utf8')
  fs.writeFileSync(newLog, '', 'utf8')

  let stored = { enabled: true, logPath: '' }
  let releaseDetect
  class FakeTailer {
    constructor({ filePath, onState }) { this.filePath = filePath; this.onState = onState }
    async start() { this.onState({ state: 'started', error: '' }) }
    stop() {}
  }

  try {
    const service = new ClientEventsService({
      settings: {
        get: async () => ({ ...stored }),
        save: async patch => { stored = { ...stored, ...patch }; return { ...stored } }
      },
      selectFile: async () => newLog,
      detectPath: () => new Promise(resolve => { releaseDetect = resolve }),
      Tailer: FakeTailer
    })

    const detectPromise = service.detectLogPath({ enable: true })
    await new Promise(resolve => setImmediate(resolve))

    // 探测尚未返回期间，用户手动选择了新的 Client.txt
    await service.selectLogFile()
    assert.equal(service.snapshot().logPath, path.resolve(newLog))

    // 过期探测返回 oldLog，必须被代次校验拦截，不得覆盖 newLog
    releaseDetect(oldLog)
    const detectResult = await detectPromise
    assert.equal(detectResult.reason, 'superseded')
    assert.equal(service.snapshot().logPath, path.resolve(newLog))
    assert.equal(stored.logPath, path.resolve(newLog))

    await service.stop()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  const mapStoreSrc = readRepoFile('src/stores/mapTracker.js')
  assert.match(mapStoreSrc, /error\.value === '地图跟踪初始化失败' \|\| error\.value === '日志初始化失败'/)
  const drawerSrc = readRepoFile('src/domains/mapTracker/MapTrackerSettingsDrawer.vue')
  assert.match(drawerSrc, /if \(store\.isInternational && !league\)/)
})

// 10. 剪贴板捕获单次事件循环抖动重试保护
test('[阻断单测加固] captureFreshClipboardText 单次事件循环抖动越过 deadline 后仍保留 1 次重试机会', async () => {
  let clip = 'orig'
  const clipboard = { readText: () => clip, writeText: next => { clip = next } }
  let attempts = 0
  const text = await captureFreshClipboardText({
    clipboard,
    timeoutMs: 40,
    pollMs: 5,
    retryCopyAfterMs: 10,
    sendCopy: async (meta) => {
      attempts += 1
      if (meta.attempt === 1) {
        // 模拟同步事件循环抖动超过整个 timeoutMs
        const end = Date.now() + 55
        while (Date.now() < end) { /* busy spin */ }
        return { channel: 'local-resident' }
      }
      clip = 'Item Class: Currency\nChaos Orb'
      return { channel: 'local-resident' }
    }
  })
  assert.equal(attempts, 2)
  assert.equal(text, 'Item Class: Currency\nChaos Orb')
})
