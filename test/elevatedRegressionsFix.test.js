import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import EventEmitter from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  ElevatedAutomationBroker,
  connectNamedPipeHost,
  createSessionPipeName,
  spawnOperationProcess
} from '../electron/modules/elevatedAutomation/index.js'
import { EmergencyStopCoordinator } from '../electron/modules/automation/emergencyStop.js'
import { BagStashWorkerManager } from '../electron/modules/bag/stashWorker.js'
import { BagRuntimeController } from '../electron/modules/bag/sessionController.js'
import { setWindowVisibilityImmediately } from '../electron/modules/window/transitions.js'
import { prepareCraftingOverlay } from '../electron/modules/window/craftingOverlayLifecycle.js'
import { LoadingFeedbackOverlayManager } from '../electron/modules/loadingFeedback/overlay.js'
import { RecognitionFeedbackOverlayManager } from '../electron/modules/puzzle/recognitionFeedbackOverlay.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import { pythonPath } from './helpers/python.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hostPyPath = path.join(repoRoot, 'src/assets/elevated-automation-host/host.py')
const bagScriptPath = path.join(repoRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const hasCv2 = spawnSync(pythonPath, ['-c', 'import cv2, numpy'], { encoding: 'utf8' }).status === 0

test('提权宿主同步热键和写入常驻子进程受阻时，回城激活和急停仍能分发', () => {
  const checks = path.join(repoRoot, 'test/python/elevated_automation_host_checks.py')
  const result = spawnSync(pythonPath, ['-B', '-c',
    "import runpy, sys; runpy.run_path(sys.argv[1])['test_blocked_sync_and_stdin_do_not_block_portal_or_stop']()", checks
  ], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
})

class FakeConnection extends EventEmitter {
  constructor(hostProcessId = 7777) {
    super()
    this.hostProcessId = hostProcessId
    this.closed = false
    this.sent = []
  }

  async send(message) {
    if (this.closed) throw new Error('closed')
    this.sent.push(message)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
}

function loadShortcutManagerModule({ registeredSet = new Set() } = {}) {
  const source = fs.readFileSync(path.join(repoRoot, 'electron/modules/shortcuts/manager.js'), 'utf8')
  const acceleratorSrc = fs.readFileSync(path.join(repoRoot, 'shared/electronAccelerator.js'), 'utf8')
  const accCode = acceleratorSrc.replace(/export\s+/g, '')
  const mgrCode = source
    .replace(/import\s+\{\s*globalShortcut\s*\}\s+from\s+'electron'\s*/g, '')
    .replace(/import\s+\{\s*toElectronAccelerator\s*\}\s+from\s+'[^']+'\s*/g, '')
    .replace(/export\s+function\s+/g, 'function ')
    .replace(/export\s+const\s+/g, 'const ')

  const globalShortcut = {
    register: (acc) => {
      if (registeredSet.has(acc)) return false
      registeredSet.add(acc)
      return true
    },
    unregister: (acc) => {
      registeredSet.delete(acc)
    }
  }
  const sandbox = { globalShortcut, console, setTimeout, clearTimeout, Map, Set, Object, Array, Promise, Number, String, Boolean, Error }
  vm.runInNewContext(
    `${accCode}\n${mgrCode}\nglobalThis.__mgr = { setElevatedHotkeyBridge, registerConfiguredShortcut, unregisterConfiguredShortcut, setConfiguredShortcuts, setScopeEnabled, setScopeActive, setScopeAvailable, setCaptureSuspended, reregisterActive, getScopeState, getIntendedShortcuts }`,
    sandbox
  )
  return sandbox.__mgr
}

function waitForLine(stream, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      stream.off('data', onData)
      reject(new Error('timeout waiting for stdout line'))
    }, timeoutMs)
    const onData = (chunk) => {
      buffer += String(chunk)
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (predicate(line)) {
          clearTimeout(timer)
          stream.off('data', onData)
          resolve(line)
          return
        }
      }
    }
    stream.on('data', onData)
  })
}

test('P0-1: broker.stopNonResident 保留常驻 Worker、空闲返回 stopped=false，仅终止非驻留任务；includeResident=true 停止全部', async () => {
  const conn = new FakeConnection(8001)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\py.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 8001 }),
    connectHost: async () => conn,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })
  broker._attachConnection(conn)

  // 1. 零活跃任务：stopNonResident 与 stopAll 均返回 stopped=false 且不发无意义的 stop-all
  const idleRes = await broker.stopNonResident()
  assert.deepEqual(idleRes, { success: true, stopped: false })
  assert.equal(conn.sent.filter(m => m.type === 'stop-all').length, 0)

  // 2. 启动 3 个常驻 Worker（含未显式传 resident 但符合 --mode worker 推断的 faustus.repricing）
  const bagWorker = broker.spawnElevated({ operationId: 'bag.auto-stash', args: ['--mode', 'worker'], stdin: 'pipe', resident: true })
  const faustusWorker = broker.spawnElevated({ operationId: 'faustus.repricing', args: ['--mode', 'worker'], stdin: 'pipe' })
  const priceWorker = broker.spawnElevated({ operationId: 'price.copy-item', args: ['resident'], stdin: 'pipe', resident: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bagWorker.isResident, true)
  assert.equal(faustusWorker.isResident, true)
  assert.equal(priceWorker.isResident, true)
  assert.ok(conn.sent.some(m => m.type === 'spawn' && m.requestId === faustusWorker.requestId && m.resident === true))

  // 仅常驻空闲 Worker 时调用 stopNonResident -> 不发 stop-all，返回 stopped=false
  const onlyResidentRes = await broker.stopNonResident()
  assert.deepEqual(onlyResidentRes, { success: true, stopped: false })
  assert.equal(conn.sent.filter(m => m.type === 'stop-all').length, 0)

  // 3. 启动 1 个非驻留制作任务 -> stopNonResident 发送 includeResident: false 并返回 stopped=true
  const craftChild = broker.spawnElevated({ operationId: 'crafting.items', stdin: 'pipe', config: { preset: { name: 't' } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(craftChild.isResident, false)
  const nonResStop = await broker.stopNonResident()
  assert.deepEqual(nonResStop, { success: true, stopped: true })
  const nonResMsg = conn.sent.find(m => m.type === 'stop-all' && m.includeResident === false)
  assert.ok(nonResMsg)

  // 4. 显式 stopAll({ includeResident: true })（如切换国际服汉化）仍会停止全部（含常驻）
  const allRes = await broker.stopAll({ includeResident: true })
  assert.deepEqual(allRes, { success: true, stopped: true })
  assert.ok(conn.sent.some(m => m.type === 'stop-all' && m.includeResident === undefined))
  conn.close()
})

test('P0-1: EmergencyStopCoordinator 先完成全部业务优雅停止，再执行 postActions 兜底清理', async () => {
  const order = []
  const coordinator = new EmergencyStopCoordinator(
    [
      {
        id: 'script',
        label: '制作/地图',
        stop: async () => {
          await new Promise(resolve => setTimeout(resolve, 15))
          order.push('business:script')
          return { success: true, stopped: true }
        }
      }
    ],
    [
      {
        id: 'elevated-host',
        label: '高权限自动化 Host',
        stop: async () => {
          order.push('post:elevated-host')
          return { success: true, stopped: false }
        }
      }
    ]
  )
  const result = await coordinator.stopAll('shortcut')
  assert.deepEqual(order, ['business:script', 'post:elevated-host'])
  assert.equal(result.success, true)
  assert.deepEqual(result.stopped, [{ id: 'script', label: '制作/地图' }])
})

test('P0-1: BagRuntimeController 在常驻 stashWorker 意外退出后带退避自动补预热，停用后取消恢复定时器', async () => {
  const spawnedChildren = []
  const controller = new BagRuntimeController({
    app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => repoRoot },
    nativeImage: {},
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  })
  controller.moduleRunning = true
  controller.activePython = { detectPythonPath: () => 'python' }
  controller.canWarmupStashWorkerSilently = () => true
  controller.canWarmupStashWorkerSilentlyAsync = async () => true
  controller.spawnPython = async () => {
    const child = new EventEmitter()
    child.pid = 5000 + spawnedChildren.length
    child.killed = false
    child.exitCode = null
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    child.stderr = new EventEmitter()
    child.stderr.setEncoding = () => {}
    child.stdin = { destroyed: false, write: () => {}, end: () => {} }
    child.kill = () => { child.killed = true; child.exitCode = 1 }
    spawnedChildren.push(child)
    setImmediate(() => {
      child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n')
    })
    return child
  }

  // 加速退避测试
  const origSchedule = controller.scheduleStashWorkerRecovery.bind(controller)
  controller.scheduleStashWorkerRecovery = () => origSchedule({ baseDelayMs: 20, maxAttempts: 2 })

  await controller.scheduleStashWorkerWarmup(controller.activePython)
  assert.equal(spawnedChildren.length, 1)
  assert.equal(controller.stashWorker.isReady(), true)

  // 模拟常驻 Worker 意外崩溃退出 -> 应自动退避补预热第 2 个 Worker
  spawnedChildren[0].exitCode = 1
  spawnedChildren[0].emit('close', 1)
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.equal(spawnedChildren.length, 2)
  assert.equal(controller.stashWorker.isReady(), true)

  // 停用模块后不应再补预热
  controller.moduleRunning = false
  controller.clearStashWorkerRecovery({ resetAttempts: true })
  controller.disposeStashWorker()
  assert.equal(controller.stashWorkerRecoveryTimer, null)
})

test('P0-3: ipc/python.js 启动失败清理路径使用 stopPythonProcess 而非裸 killPythonProcessTree', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'electron/modules/ipc/python.js'), 'utf8')
  const catchSection = source.slice(source.indexOf('await Promise.all([launch.started, startupPromise, overlayDispatcher.readyPromise])'))
  assert.match(catchSection, /await stopPythonProcess\(pythonProcess, \{ killTree: killPythonProcessTree(?:, releaseModifiers: true)? \}\)/)
  assert.doesNotMatch(catchSection, /await killPythonProcessTree\(pythonProcess\.pid\)/)
})

test('P1-2: 提权热键桥接支持 reregisterActive forceReregister 与占用冲突时自动回滚', async () => {
  const mgr = loadShortcutManagerModule()
  const syncCalls = []
  let failNext = null
  const asyncUpdates = []

  mgr.setScopeEnabled(false)
  mgr.setElevatedHotkeyBridge({
    isAvailable: () => true,
    syncHotkeys: async (entries, options = {}) => {
      syncCalls.push({ entries, options })
      if (failNext) {
        const target = failNext
        failNext = null
        return {
          supported: true,
          connected: true,
          registered: entries.filter(e => e.accelerator !== target.accelerator).map(e => e.accelerator),
          failed: [target.accelerator],
          failedDetails: [{ key: target.key, accelerator: target.accelerator, reason: 'occupied' }]
        }
      }
      return {
        supported: true,
        connected: true,
        registered: entries.map(e => e.accelerator),
        failed: [],
        failedDetails: []
      }
    },
    onAsyncStateChange: (scope, res) => {
      asyncUpdates.push({ scope, res })
    }
  })

  // 1. 初始成功绑定 Alt+1、Alt+3
  const initRaw = mgr.setConfiguredShortcuts([
    { key: 'itemStart', accelerator: 'Alt+1', callback: () => {} },
    { key: 'end', accelerator: 'Alt+3', callback: () => {} }
  ], { rollbackOnFailure: true })
  const initRes = await initRaw.pendingSync
  assert.equal(initRes.success, true)
  assert.equal(initRes.rolledBack, false)

  // 2. 休眠唤醒 reregisterActive 必须传递 forceReregister: true
  syncCalls.length = 0
  mgr.reregisterActive()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0].options?.forceReregister, true)

  // 3. 修改 itemStart 为 Alt+9 且 host.py 报 occupied -> 触发回滚恢复 Alt+1 并同步回 host.py
  syncCalls.length = 0
  failNext = { key: 'itemStart', accelerator: 'Alt+9' }
  const updateRaw = mgr.setConfiguredShortcuts([
    { key: 'itemStart', accelerator: 'Alt+9', callback: () => {} },
    { key: 'end', accelerator: 'Alt+3', callback: () => {} }
  ], { rollbackOnFailure: true, targetKey: 'itemStart' })
  const updateRes = await updateRaw.pendingSync
  assert.equal(updateRes.success, false)
  assert.equal(updateRes.rolledBack, true)
  assert.deepEqual(Array.from(updateRes.failed), ['Alt+9'])
  assert.ok(mgr.getIntendedShortcuts().has('Alt+1'), '冲突回滚后应恢复旧绑定 Alt+1')
  assert.equal(mgr.getIntendedShortcuts().has('Alt+9'), false, '冲突的新键 Alt+9 应被回滚清除')
  assert.equal(syncCalls.length, 2, '回滚后应将旧键列表重新同步到提权宿主')
  assert.ok(syncCalls[1].entries.some(e => e.accelerator === 'Alt+1'))

  // 4. 单键 registerConfiguredShortcut 遇 occupied 也应回滚恢复原键
  syncCalls.length = 0
  failNext = { key: 'priceCheck', accelerator: 'Ctrl+D' }
  const singleRaw = mgr.registerConfiguredShortcut('Ctrl+D', 'priceCheck', () => {})
  const singleRes = await singleRaw.pendingSync
  assert.equal(singleRes.success, false)
  assert.equal(singleRes.reason, 'occupied')
  assert.equal(mgr.getIntendedShortcuts().has('Ctrl+D'), false)
})

test('P1-3: 8 处复用型浮窗在 showInactive() 前均重申 screen-saver 置顶层级', async () => {
  // 1. transitions.js (sanctum overlay & controlOverlay)
  const calls1 = []
  setWindowVisibilityImmediately({
    setAlwaysOnTop: (...args) => calls1.push(['top', ...args]),
    showInactive: () => calls1.push(['show']),
    hide: () => calls1.push(['hide'])
  }, true, null)
  assert.deepEqual(calls1, [['top', true, 'screen-saver'], ['show']])

  // 2. craftingOverlayLifecycle.js
  const calls2 = []
  const fakeCraftWin = {
    isDestroyed: () => false,
    webContents: { isLoadingMainFrame: () => false, send: () => {} },
    setAlwaysOnTop: (...args) => calls2.push(['top', ...args]),
    showInactive: () => calls2.push(['show'])
  }
  await prepareCraftingOverlay({ createOverlayWindow: () => fakeCraftWin }, () => fakeCraftWin, {})
  assert.deepEqual(calls2, [['top', true, 'screen-saver'], ['show']])

  // 3. loadingFeedback/overlay.js
  const calls3 = []
  const loadingMgr = new LoadingFeedbackOverlayManager({ screenApi: { screenToDipRect: (_w, r) => ({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }) } })
  loadingMgr.window = {
    isDestroyed: () => false,
    webContents: { isLoadingMainFrame: () => false, send: () => {} },
    setBounds: () => {},
    setAlwaysOnTop: (...args) => calls3.push(['top', ...args]),
    showInactive: () => calls3.push(['show'])
  }
  loadingMgr.snapshot = { visible: true }
  loadingMgr.bounds = { x: 0, y: 0, width: 400, height: 60 }
  assert.equal(loadingMgr.publishCurrent(), true)
  assert.deepEqual(calls3, [['top', true, 'screen-saver'], ['show']])

  // 4. puzzle/recognitionFeedbackOverlay.js
  const calls4 = []
  const recMgr = new RecognitionFeedbackOverlayManager({ screenApi: {} })
  recMgr.window = {
    isDestroyed: () => false,
    webContents: { isLoadingMainFrame: () => false, send: () => {} },
    setBounds: () => {},
    setAlwaysOnTop: (...args) => calls4.push(['top', ...args]),
    showInactive: () => calls4.push(['show'])
  }
  recMgr.snapshot = { sessionId: 1, bounds: { x: 0, y: 0, width: 400, height: 60 } }
  assert.equal(recMgr.publishCurrent(), true)
  assert.deepEqual(calls4, [['top', true, 'screen-saver'], ['show']])

  // 5. 其余 4 个浮窗模块源码契约核验（puzzle/overlay, storyOverlay, mapTracker/overlay, chaosRecipe/overlay）
  for (const rel of [
    'electron/modules/puzzle/overlay.js',
    'electron/modules/window/storyOverlay.js',
    'electron/modules/mapTracker/overlay.js',
    'electron/modules/chaosRecipe/overlay.js'
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    assert.match(src, /setAlwaysOnTop\?\.\(true, 'screen-saver'\)\s*\r?\n\s*(?:[a-zA-Z0-9_.]+\.)?showInactive\(\)/, `${rel} 应在 showInactive 前重申置顶`)
  }
})

test('P2-1: faustus/stashPickup/junfeng 注入单线程 OpenBLAS/OMP，combat.js 接入提权宿主 connected 热升级', () => {
  for (const rel of [
    'electron/modules/faustus/manager.js',
    'electron/modules/stashPickup/manager.js',
    'electron/modules/junfeng/manager.js'
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    assert.match(src, /OPENBLAS_NUM_THREADS:\s*'1'/, `${rel} 应注入 OPENBLAS_NUM_THREADS=1`)
    assert.match(src, /OMP_NUM_THREADS:\s*'1'/, `${rel} 应注入 OMP_NUM_THREADS=1`)
  }
  const combatSrc = fs.readFileSync(path.join(repoRoot, 'electron/modules/ipc/combat.js'), 'utf8')
  assert.match(combatSrc, /bindElevatedBrokerHotUpgrade/)
  assert.match(combatSrc, /hotUpgradeCombatProcess/)
  assert.match(combatSrc, /disposeElevatedConnected\?\.\(\)/)
})

test('P2-1: InterfaceMatcher 在历史区域落到游戏边界外时仅在 bounds 变化首帧立即回退，后续严格受冷却节流', { skip: !hasCv2 }, () => {
  const code = `
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

rng = np.random.default_rng(11)
inv_tpl = rng.integers(30, 220, size=(32, 60), dtype=np.uint8)
config = {
    "active_targets": ["inventory"],
    "match_threshold": 0.8,
    "templates": {
        # 故意设在副屏坐标（超出当前 1920x1080 窗口）
        "inventory_region": {"left": 3500, "top": 60, "right": 3600, "bottom": 120},
    },
}
captures = []
def fake_capture(region):
    captures.append(dict(region))
    w = max(1, int(region["right"] - region["left"]))
    h = max(1, int(region["bottom"] - region["top"]))
    return np.full((h, w), 10, dtype=np.uint8)

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = config
matcher.templates = {"inventory": inv_tpl}
matcher._active_targets = {"inventory"}
matcher._sct = None
matcher._game_bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture

# 首帧（bounds_changed=True）允许 1 次顶部条带回退
matcher.check_interface()
first_count = len(captures)
captures.clear()
# 紧接着的第 2、3 帧（背包仍未打开，同一 bounds）应受 FALLBACK_SEARCH_INTERVAL_SECONDS 节流，不再截取大条带
matcher.check_interface()
matcher.check_interface()
throttled_count = len(captures)
print(json.dumps({"first": first_count, "throttled": throttled_count}))
`
  const run = spawnSync(pythonPath, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
  assert.equal(run.status, 0, run.stderr || run.stdout)
  const parsed = JSON.parse(run.stdout.trim())
  assert.equal(parsed.first, 2, '首帧应包含 1 次主区域 + 1 次顶部条带回退')
  assert.equal(parsed.throttled, 2, '后续连续 2 帧应仅截主区域（各 1 次），不绕过冷却反复截大条带')
})

test('Windows 实机 host.py 全链路回归验证：UTF-8 增量解码零乱码、stdin/kill 竞态修复、非驻留急停与 forceReregister', { skip: process.platform !== 'win32' }, async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-host-reg-'))
  const scriptsDir = path.join(tmpRoot, 'src', 'assets', 'scripts')
  fs.mkdirSync(scriptsDir, { recursive: true })

  fs.writeFileSync(path.join(scriptsDir, 'price_copy_helper.py'), `
import json, os, sys
print(json.dumps({"event": "ready", "pid": os.getpid()}), flush=True)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    if msg.get("action") == "big_utf8":
        print("BIG " + ("词缀命中测试" * 12000), flush=True)
    elif msg.get("action") == "ping":
        print(json.dumps({"id": msg.get("id"), "ok": True}), flush=True)
`, 'utf8')

  fs.writeFileSync(path.join(scriptsDir, 'bag_auto_stash_template.py'), `
import json, os, sys
print("EVENT " + json.dumps({"event": "worker-ready", "pid": os.getpid()}), flush=True)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    print("EVENT " + json.dumps({"event": "echo", "raw": line}), flush=True)
`, 'utf8')

  fs.writeFileSync(path.join(scriptsDir, 'combat_assist_template.py'), `
import json, os, sys, time
print("EVENT " + json.dumps({"event": "alive", "pid": os.getpid()}), flush=True)
while True:
    time.sleep(0.5)
`, 'utf8')

  const pipeName = createSessionPipeName()
  let hostProc = null
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    parentProcessId: process.pid,
    resolveRuntime: async () => ({ pythonPath, hostPath: hostPyPath, resourceRoot: tmpRoot }),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated',
    createPipeName: () => pipeName,
    launchHost: async (descriptor) => {
      const encoded = Buffer.from(JSON.stringify({
        schemaVersion: 1,
        pipeName: descriptor.pipeName,
        parentProcessId: descriptor.parentProcessId,
        resourceRoot: descriptor.resourceRoot
      }), 'utf8').toString('base64')
      hostProc = spawn(pythonPath, ['-I', hostPyPath, '--descriptor-base64', encoded], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      return { processId: hostProc.pid }
    },
    connectHost: (opts) => connectNamedPipeHost({ ...opts, timeoutMs: 10000 })
  })

  try {
    await broker.ensureConnected()

    // 1. P1-1: 直调 spawnElevated 后同步写 stdin 绝不丢数据
    const echoChild = broker.spawnElevated({ operationId: 'price.copy-item', args: ['resident'], stdin: 'pipe', resident: true })
    echoChild.stdin.write(JSON.stringify({ id: 777, action: 'ping' }) + '\n')
    const pingReply = await waitForLine(echoChild.stdout, l => l.includes('"id": 777') || l.includes('"id":777'), 4000)
    assert.ok(pingReply.includes('777'))

    // 2. P0-2: >64KB 中文 UTF-8 跨分块边界输出 0 个 \uFFFD
    echoChild.stdin.write(JSON.stringify({ action: 'big_utf8' }) + '\n')
    const bigLine = await waitForLine(echoChild.stdout, l => l.startsWith('BIG '), 5000)
    const fffdCount = (bigLine.match(/\uFFFD/g) || []).length
    assert.equal(fffdCount, 0)
    assert.equal(bigLine, 'BIG ' + '词缀命中测试'.repeat(12000))

    // 3. P1-1: 直调 spawnElevated 后同步 kill() 本地取消，绝不向 host.py 拉起高权限进程
    const cancelledChild = broker.spawnElevated({ operationId: 'bag.auto-stash', args: ['--mode', 'worker'], stdin: 'pipe', resident: true })
    cancelledChild.kill('SIGTERM')
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.equal(cancelledChild.terminated, true)
    assert.equal(cancelledChild.pid, null)

    // 4. P0-1: 常驻 Worker + 非驻留任务并存时，stopNonResident 仅停非驻留任务，常驻 Worker 存活可继续响应
    const bagResident = spawnOperationProcess({
      operationId: 'bag.auto-stash',
      pythonPath,
      scriptPath: path.join(scriptsDir, 'bag_auto_stash_template.py'),
      args: ['--mode', 'worker'],
      stdin: 'pipe',
      resident: true,
      broker
    })
    await waitForLine(bagResident.stdout, l => l.includes('worker-ready'), 5000)

    const nonResTask = broker.spawnElevated({ operationId: 'combat.assist', args: [], stdin: 'ignore' })
    await waitForLine(nonResTask.stdout, l => l.includes('"alive"'), 5000)
    const nonResClosed = new Promise(resolve => nonResTask.once('close', code => resolve(code)))

    const stopNonRes = await broker.stopNonResident()
    assert.deepEqual(stopNonRes, { success: true, stopped: true })
    await nonResClosed
    assert.equal(nonResTask.terminated, true)

    // 再次空闲调用 stopNonResident -> stopped: false，且常驻 bagResident 与 echoChild 均保持存活可通信
    const idleAgain = await broker.stopNonResident()
    assert.deepEqual(idleAgain, { success: true, stopped: false })
    bagResident.stdin.write('still-alive\n')
    const bagReply = await waitForLine(bagResident.stdout, l => l.includes('still-alive'), 3000)
    assert.ok(bagReply.includes('still-alive'))

    const replies = []
    bagResident.stdout.on('data', chunk => replies.push(String(chunk)))
    const finished = new Promise(resolve => bagResident.once('close', resolve))
    bagResident.stdin.write('first\nsec')
    bagResident.stdin.end('ond\nthird\n')
    assert.equal(await finished, 0)
    assert.deepEqual(replies.join('').trim().split(/\r?\n/).map(line => JSON.parse(line.slice(6)).raw),
      ['first', 'second', 'third'])

    // 5. P1-2: host.py 真实测试 forceReregister: true（使用伪 Win32 Hotkey API 统计 unregister+register 次数）
    const pyHotkeyCheck = spawnSync(pythonPath, ['-c', `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("host", ${JSON.stringify(hostPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeApi:
    def __init__(self):
        self.events = []
        self.queue = []
        import threading
        self.cond = threading.Condition()
    def init_thread_queue(self):
        return 101
    def register_hotkey(self, hid, m, vk):
        self.events.append(("reg", hid, m, vk))
        return True, 0
    def unregister_hotkey(self, hid):
        self.events.append(("unreg", hid))
        return True
    def get_message(self):
        with self.cond:
            while not self.queue:
                self.cond.wait()
            msg, wp = self.queue.pop(0)
            if msg == mod.WM_QUIT:
                return None
            return msg, wp
    def post_thread_message(self, tid, msg, wp=0, lp=0):
        with self.cond:
            self.queue.append((msg, wp))
            self.cond.notify_all()
        return True

api = FakeApi()
ctrl = mod.ElevatedHotkeyController(lambda k, a: None, api=api)
entries = [{"key": "end", "accelerator": "Alt+3"}]
ctrl.sync_hotkeys(entries, force_reregister=False)
after_first = list(api.events)
ctrl.sync_hotkeys(entries, force_reregister=False)
after_noop = list(api.events)
ctrl.sync_hotkeys(entries, force_reregister=True)
after_force = list(api.events)
ctrl.close()
print(json.dumps({
    "firstRegs": len([e for e in after_first if e[0] == "reg"]),
    "noopDelta": len(after_noop) - len(after_first),
    "forceUnregs": len([e for e in after_force[len(after_noop):] if e[0] == "unreg"]),
    "forceRegs": len([e for e in after_force[len(after_noop):] if e[0] == "reg"]),
}))
`], { encoding: 'utf8' })
    assert.equal(pyHotkeyCheck.status, 0, pyHotkeyCheck.stderr || pyHotkeyCheck.stdout)
    const hkStats = JSON.parse(pyHotkeyCheck.stdout.trim())
    assert.equal(hkStats.firstRegs, 1)
    assert.equal(hkStats.noopDelta, 0, '非强制同步时同键保持幂等不重复注卸载')
    assert.equal(hkStats.forceUnregs, 1, 'forceReregister=True 必须先注销旧热键')
    assert.equal(hkStats.forceRegs, 1, 'forceReregister=True 必须重新注册热键')

    // 6. P2-1: ManagedWorker.stop() 绝不阻塞 host.py 主管道循环，由后台线程异步等待并超时强杀
    const pyNonBlockStopCheck = spawnSync(pythonPath, ['-c', `
import importlib.util, json, subprocess, sys, threading, time
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("host", ${JSON.stringify(hostPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class StubJob:
    def terminate(self):
        return False
    def close(self):
        pass

class SlowExitProc:
    def __init__(self):
        self.pid = 99999
        self.stdin = None
        self.stdout = None
        self.stderr = None
        self.terminated = False
        self.killed = False
        self.done = threading.Event()
    def poll(self):
        return 0 if self.killed else None
    def terminate(self):
        self.terminated = True
    def wait(self, timeout=None):
        if timeout is not None:
            time.sleep(0.08)
            raise subprocess.TimeoutExpired("stub", timeout)
        self.done.wait(timeout=1.0)
        return 0
    def kill(self):
        self.killed = True
        self.done.set()

proc = SlowExitProc()
worker = mod.ManagedWorker("req-nb", proc, StubJob(), None, lambda ev: None, lambda rid: None, resident=False)
t0 = time.monotonic()
worker.stop()
elapsed_ms = (time.monotonic() - t0) * 1000.0
proc.done.wait(timeout=1.0)
print(json.dumps({"elapsedMs": round(elapsed_ms, 2), "terminated": proc.terminated, "killed": proc.killed}))
`], { encoding: 'utf8' })
    assert.equal(pyNonBlockStopCheck.status, 0, pyNonBlockStopCheck.stderr || pyNonBlockStopCheck.stdout)
    const stopStats = JSON.parse(pyNonBlockStopCheck.stdout.trim())
    assert.ok(stopStats.elapsedMs < 50, `stop() 应非阻塞立即返回，实际耗时 ${stopStats.elapsedMs}ms`)
    assert.equal(stopStats.terminated, true)
    assert.equal(stopStats.killed, true)
  } finally {
    await broker.shutdown().catch(() => {})
    if (hostProc && hostProc.exitCode === null) {
      try { hostProc.kill() } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
