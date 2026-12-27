import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { createDefaultMechanicRollerConfig } from '../shared/mapMechanicRoller.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import {
  ELEVATED_OPERATION_IDS,
  ElevatedAutomationBroker,
  MECHANIC_STEP_PROTOCOL_VERSION,
  connectNamedPipeHost,
  createSessionPipeName
} from '../electron/modules/elevatedAutomation/index.js'
import { EmergencyStopCoordinator } from '../electron/modules/automation/emergencyStop.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SCRIPTS_DIR = path.join(ROOT, 'src', 'assets', 'scripts')
const HOST_PY = path.join(ROOT, 'src', 'assets', 'elevated-automation-host', 'host.py')

function resolvePythonExe() {
  if (process.env.POE_TEST_PYTHON && fs.existsSync(process.env.POE_TEST_PYTHON)) {
    return process.env.POE_TEST_PYTHON
  }
  const bundled = path.join(ROOT, '.runtime', 'python-runtime', 'python.exe')
  if (fs.existsSync(bundled)) return bundled
  return 'python'
}

const PYTHON_EXE = resolvePythonExe()

function runPy(code, timeout = 60000) {
  const out = execFileSync(PYTHON_EXE, ['-B', '-c', code], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  })
  const lines = out.trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines.at(-1))
}

function makeFakeVisionWorker(pid, { processElevated = false, autoRespond = true, slowOcr = false } = {}) {
  const child = new EventEmitter()
  child.pid = pid
  child.killed = false
  child.exitCode = null
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.commands = []
  child.stdin.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
      const msg = JSON.parse(line)
      child.commands.push(msg)
      if (!autoRespond) continue
      if (msg.cmd === 'roll') {
        child.stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: msg.runId, maxOperations: 100 })}\n`)
      } else if (msg.cmd === 'stop' && !slowOcr) {
        child.stdout.write(`EVENT ${JSON.stringify({ event: 'stop_ack', requestId: msg.requestId, inputFrozen: true, inputReleased: true })}\n`)
        child.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'user_stopped', reason: '已停止', operations: 1 })}\n`)
      } else if (msg.cmd === 'shutdown') {
        child.exitCode = 0
        child.emit('close', 0)
      }
    }
  })
  child.kill = () => {
    if (child.exitCode !== null) return true
    child.killed = true
    child.exitCode = 0
    child.emit('exit', 0)
    child.emit('close', 0)
    return true
  }
  setImmediate(() => {
    child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready', pid, ocrInitCount: 1, processElevated, timings: { totalMs: 42 } })}\n`)
  })
  return child
}

test('Batch2 #1: 健康启用周期内普通预热 -> 管理员游戏提权建连 -> 执行洗词 -> Alt+3 急停 -> 慢OCR保活 -> 再开洗，OCR PID 与初始化计数严格恒等于 1', async () => {
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true

  const broker = new EventEmitter()
  let hostConnected = false
  let connectCount = 0
  let probeCount = 0
  const hostStepCalls = []
  const hostCancelCalls = []
  broker.currentElevatedCache = false
  broker.isCurrentProcessElevated = async () => false
  broker.hasActiveConnection = () => hostConnected
  broker.shouldUseElevatedHost = async () => {
    probeCount += 1
    return true
  }
  broker.ensureConnected = async () => {
    connectCount += 1
    hostConnected = true
    broker.connection = { capabilities: ['hotkey-bridge', 'mechanic-step-v1'] }
    broker.emit('connected', broker.connection)
    return broker.connection
  }
  broker.executeMechanicStep = async req => {
    hostStepCalls.push(req)
    return {
      requestId: 'host-req-1',
      protocolVersion: MECHANIC_STEP_PROTOCOL_VERSION,
      sessionId: req.sessionId,
      generation: req.generation,
      seq: req.seq,
      state: 'parked',
      dispatchedPress: true,
      cancelled: false,
      idempotentReplay: false,
      elapsedMs: 141.5,
      pressedOffsetMs: 65.2,
      releasedOffsetMs: 96.4,
      parkedOffsetMs: 141.0,
      finalCursor: req.park || req.target,
      errorCode: '',
      errorMessage: ''
    }
  }
  broker.cancelMechanicStep = async opts => {
    hostCancelCalls.push(opts)
    return { success: true, connected: true, cancelled: true, hadActiveStep: true, inputReleased: true }
  }

  let spawnCount = 0
  let activeWorker = null
  const lock = new AutomationLock()
  const mgr = new MapMechanicRollerManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }) },
    automationLock: lock,
    elevatedAutomation: () => broker,
    platform: 'win32',
    stopGraceMs: 60,
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnWorker: opts => {
      spawnCount += 1
      assert.equal(opts.env.OMP_NUM_THREADS, '1')
      assert.equal(opts.env.OPENBLAS_NUM_THREADS, '1')
      assert.equal(opts.env.MKL_NUM_THREADS, '1')
      assert.equal(opts.env.NUMEXPR_NUM_THREADS, '1')
      activeWorker = makeFakeVisionWorker(51000 + spawnCount, { processElevated: false, slowOcr: false })
      return activeWorker
    },
    stopProcess: async target => {
      target.kill()
      return true
    }
  })

  mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

  // 1. 普通权限预热完成（完全退出权限探测，0 UAC）
  const preRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(preRes.success, true)
  assert.equal(spawnCount, 1)
  assert.equal(probeCount, 0, '模型预热绝不触发游戏权限探测')
  assert.equal(connectCount, 0, '模型预热绝不弹 UAC 建连')
  const initialPid = mgr.getStatus().visionWorkerPid
  assert.equal(initialPid, 51001)
  assert.equal(mgr.getStatus().visionInitCount, 1)
  assert.equal(mgr.getStatus().visionProcessPrivilege, 'standard')

  // 2. 游戏启动（管理员）并先建立 Host 连接（模拟 elevatedHotkeyEnsurer）-> 绝不重拉 OCR Worker
  await broker.ensureConnected()
  await new Promise(r => setTimeout(r, 15))
  assert.equal(spawnCount, 1)
  assert.equal(mgr.getStatus().visionWorkerPid, initialPid)
  assert.equal(mgr.getStatus().visionInitCount, 1)

  // 3. 启动洗词 -> 走 elevated_host 输入通道，不重启视觉进程，单步请求经主进程转发到 Host 并回写回执
  const start1 = await mgr.start({ config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
  assert.equal(start1.success, true)
  assert.equal(start1.inputMode, 'elevated_host')
  assert.equal(mgr.getStatus().inputChannelMode, 'elevated_host')
  assert.equal(mgr.getStatus().inputChannelReady, true)
  assert.equal(mgr.getStatus().visionWorkerPid, initialPid)
  assert.equal(mgr.getStatus().visionInitCount, 1)

  const rollCmd1 = activeWorker.commands.find(c => c.cmd === 'roll')
  assert.equal(rollCmd1.inputMode, 'elevated_host')
  await new Promise(r => setTimeout(r, 15))
  assert.equal(mgr.getStatus().status, 'running')

  // 模拟视觉 Worker 发起单步点击请求 -> 主进程转发 broker -> 回执送回 Worker stdin
  activeWorker.stdout.write(`EVENT ${JSON.stringify({
    event: 'mechanic_step_request',
    runId: rollCmd1.runId,
    stepRequestId: 'step-uuid-1',
    request: {
      protocolVersion: 1,
      sessionId: rollCmd1.sessionId,
      generation: rollCmd1.sessionGeneration,
      seq: 1,
      action: 'click_currency',
      target: { x: 800, y: 600 },
      park: { x: 400, y: 300 }
    }
  })}\n`)
  await new Promise(r => setTimeout(r, 25))
  assert.equal(hostStepCalls.length, 1)
  const relayedReceipt = activeWorker.commands.find(c => c.cmd === 'mechanic_step_receipt' && c.stepRequestId === 'step-uuid-1')
  assert.ok(relayedReceipt && relayedReceipt.receipt.state === 'parked')

  // 4. Alt+3 急停 -> 双路同时取消 Host 与 Worker，OCR PID 与初始化计数不变
  const stop1 = await mgr.emergencyStop('shortcut')
  assert.equal(stop1.success, true)
  assert.equal(stop1.stopped, true)
  assert.equal(hostCancelCalls.length, 1, '急停必须同步通知 Host 取消在途玩法单步')
  assert.equal(mgr.getStatus().visionWorkerPid, initialPid)
  assert.equal(mgr.getStatus().visionInitCount, 1)
  assert.equal(activeWorker.killed, false)

  // 5. 再次启动洗词（模拟慢 OCR 推理期间被 Alt+3 急停：Worker 不回 stopped 与 stop_ack，但因无输入权且 Host 已确认释放，绝不误杀 OCR 进程！）
  activeWorker.stdin.removeAllListeners('data')
  activeWorker.stdin.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
      const msg = JSON.parse(line)
      activeWorker.commands.push(msg)
      if (msg.cmd === 'roll') {
        activeWorker.stdout.write(`EVENT ${JSON.stringify({ event: 'started', runId: msg.runId, maxOperations: 100 })}\n`)
      }
      // 模拟卡在慢 RapidOCR 推理，不回 stop_ack 也不立即回 stopped
    }
  })

  const start2 = await mgr.start({ config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
  assert.equal(start2.success, true)
  const rollCmd2 = activeWorker.commands.filter(c => c.cmd === 'roll').at(-1)
  await new Promise(r => setTimeout(r, 10))
  const stopSlow = await mgr.emergencyStop('shortcut')
  assert.equal(stopSlow.success, true)
  assert.equal(stopSlow.workerPreserved, true, '高权限模式下慢 OCR 无输入权限，Host 确认取消后必须保活 OCR 进程')
  assert.equal(activeWorker.killed, false)
  assert.equal(mgr.getStatus().visionWorkerPid, initialPid)
  assert.equal(mgr.getStatus().visionInitCount, 1)

  // 排空期迟到的 mechanic_step_request 绝不能透传给 Host！
  const hostCallsBeforeLate = hostStepCalls.length
  activeWorker.stdout.write(`EVENT ${JSON.stringify({
    event: 'mechanic_step_request',
    runId: rollCmd2.runId,
    stepRequestId: 'step-late-1',
    request: { protocolVersion: 1, sessionId: rollCmd2.sessionId, generation: rollCmd2.sessionGeneration, seq: 2, action: 'click_currency', target: { x: 800, y: 600 } }
  })}\n`)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(hostStepCalls.length, hostCallsBeforeLate, '排空期迟到单步请求绝不能转发给 Host')
  const lateReject = activeWorker.commands.find(c => c.cmd === 'mechanic_step_receipt' && c.stepRequestId === 'step-late-1')
  assert.equal(lateReject?.receipt?.state, 'cancelled')

  // 迟到 stopped 排空完成后，再次开洗仍然复用同一个 PID 与 initCount=1！
  activeWorker.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', runId: rollCmd2.runId, stopCode: 'user_stopped', reason: '已停止', operations: 0 })}\n`)
  await new Promise(r => setTimeout(r, 15))
  const start3 = await mgr.start({ config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
  assert.equal(start3.success, true)
  assert.equal(spawnCount, 1)
  assert.equal(mgr.getStatus().visionWorkerPid, initialPid)
  assert.equal(mgr.getStatus().visionInitCount, 1)

  await mgr.cleanup()

  // 6. 主程序本身已以管理员权限运行（CreateProcessW 继承高权限令牌）：如实标记 elevated_inherited，不谎称 standard
  const elevatedSelfBroker = {
    currentElevatedCache: true,
    isCurrentProcessElevated: async () => true,
    hasActiveConnection: () => false,
    on: () => {},
    off: () => {},
    removeListener: () => {}
  }
  const mgrElevated = new MapMechanicRollerManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }) },
    elevatedAutomation: () => elevatedSelfBroker,
    platform: 'win32',
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnWorker: () => makeFakeVisionWorker(52001, { processElevated: true }),
    stopProcess: async t => { t.kill(); return true }
  })
  mgrElevated.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0] })
  await mgrElevated.prewarm({ primeOverlay: false, prewarmWorker: true })
  const stSelf = await mgrElevated.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(stSelf.success, true)
  assert.equal(stSelf.inputMode, 'local')
  assert.equal(mgrElevated.getStatus().visionProcessPrivilege, 'elevated_inherited')
  await mgrElevated.cleanup()
})

test('Batch2 #2: 禁用态零模型不预热拒发 roll、旧高权 combat.mechanic-roll 彻底移除、零渲染层任意坐标点击接口', async () => {
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = false
  let spawnCount = 0
  const mgr = new MapMechanicRollerManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }) },
    platform: 'win32',
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnWorker: () => { spawnCount += 1; return makeFakeVisionWorker(53001) }
  })
  mgr.syncRuntimeConfig({ enabled: false, config: cfg, preset: cfg.presets[0] })
  const preRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(preRes.success, false)
  assert.equal(preRes.reason, 'disabled')
  assert.equal(spawnCount, 0)
  const startRes = await mgr.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(startRes.success, false)
  assert.equal(startRes.errorCode, 'DISABLED')
  assert.equal(spawnCount, 0)
  assert.equal(mgr.getStatus().visionWorkerPid, null)
  assert.equal(mgr.getStatus().visionInitCount, 0)
  await mgr.cleanup()

  // 旧高权玩法 OCR 入口已清除，同时所有其他功能高权入口完整无误伤
  assert.equal(ELEVATED_OPERATION_IDS.includes('combat.mechanic-roll'), false)
  for (const preserved of [
    'window.activate-game', 'price.copy-item', 'crafting.items', 'crafting.maps',
    'combat.assist', 'bag.auto-stash', 'chaos-recipe.pickup', 'stash-tabs.select',
    'stash-pickup.run', 'junfeng.pickup', 'bestiary.pickup', 'puzzle.auto-place',
    'faustus.repricing', 'sanctum.native'
  ]) {
    assert.equal(ELEVATED_OPERATION_IDS.includes(preserved), true, `不得误伤 ${preserved}`)
  }

  // 严禁向渲染层暴露任意坐标点击接口；严禁 WH_MOUSE_LL / ReadProcessMemory / PowerShell 提权
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8')
  const ipcCombatSrc = fs.readFileSync(path.join(ROOT, 'electron/modules/ipc/combat.js'), 'utf8')
  const hostSrc = fs.readFileSync(HOST_PY, 'utf8')
  assert.doesNotMatch(preloadSrc, /mechanic-step-execute|executeMechanicStep|mouse-click/i)
  assert.doesNotMatch(ipcCombatSrc, /mechanic-step-execute|executeMechanicStep|mouse-click/i)
  assert.doesNotMatch(hostSrc, /WH_MOUSE_LL|ReadProcessMemory|powershell/i)
})

test('Batch2 #3: host.py 协议安全校验与独立复验全矩阵（越界/非法动作/空代际/过期TTL/乱序跨会话/幂等/失焦迁移/混合DPI副屏负坐标）', () => {
  const res = runPy(`
import importlib.util, json, sys, threading, time, uuid
spec = importlib.util.spec_from_file_location("host", ${JSON.stringify(HOST_PY)})
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)

class FakeInputApi:
    def __init__(self):
        self.pmv2 = True
        self.cursor = (-1200, 200)
        self.cursor_fail = False
        self.fg = {
            "ok": True,
            "hwnd": 7777,
            "pid": 4321,
            "processCreatedAt": 133800000000000000,
            "title": "Path of Exile",
            "processName": "pathofexile_x64.exe",
            "isGameWindow": True,
            "clientRect": {"left": -1920, "top": -120, "width": 1920, "height": 1080},
            "dpi": 144,
        }
        self.events = []

    def inspect_foreground_window(self):
        if not self.pmv2:
            return {"ok": False, "errorCode": "pmv2_unverified", "errorMessage": "no pmv2"}
        return dict(self.fg)

    def get_cursor_pos(self):
        if self.cursor_fail:
            return None
        return self.cursor

    def set_cursor_pos(self, x, y):
        self.cursor = (int(x), int(y))
        self.events.append(("move", int(x), int(y)))
        return True

    def nudge_mouse_hover(self, x, y):
        self.events.append(("nudge", int(x), int(y)))
        return True

    def mouse_left_down(self):
        self.events.append(("down", self.cursor[0], self.cursor[1]))

    def mouse_left_up(self):
        self.events.append(("up", self.cursor[0], self.cursor[1]))

api = FakeInputApi()
receipts = []
receipt_ev = threading.Event()
def on_receipt(r):
    receipts.append(r)
    receipt_ev.set()

session = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api)
# 捕获发出回执
sent = []
class DummyChannel:
    def send(self, msg):
        sent.append(msg)
        if msg.get("type") == "mechanic-step-receipt":
            receipts.append(msg)
            receipt_ev.set()
session.channel = DummyChannel()

def make_step(**overrides):
    base = {
        "type": "mechanic-step-execute",
        "requestId": str(uuid.uuid4()),
        "protocolVersion": 1,
        "sessionId": "sess-A",
        "generation": 1,
        "seq": 1,
        "action": "click_currency",
        "currencyKey": "chaos",
        "target": {"x": -1000, "y": 400},
        "park": {"x": -1500, "y": 250},
        "allowedBounds": [-1100, 350, -900, 450],
        "windowGen": {
            "hwnd": 7777,
            "pid": 4321,
            "processCreatedAt": 133800000000000000,
            "clientRect": {"left": -1920, "top": -120, "width": 1920, "height": 1080},
            "dpi": 144,
        },
        "frameRemainingMs": 1200,
        "timing": {"hoverSettleMs": 55, "clickHoldMs": 30, "postClickDwellMs": 45},
        "stopOnMouseMove": True,
        "mouseMoveThresholdPx": 28,
        "expectedCursor": {"x": -1200, "y": 200},
        "nudgeHover": True,
    }
    base.update(overrides)
    return base

def send_and_wait(msg):
    receipt_ev.clear()
    before = len(receipts)
    session._handle_mechanic_step_execute(msg)
    assert receipt_ev.wait(timeout=3.0), f"receipt timeout for {msg}"
    assert len(receipts) > before
    return receipts[-1]

# 1. 非法协议版本 / 非法动作 / 越界坐标 / 空窗口代际 / 非法时序
r_ver = send_and_wait(make_step(protocolVersion=99))
assert r_ver["state"] == "not_dispatched" and r_ver["errorCode"] == "UNSUPPORTED_PROTOCOL_VERSION", r_ver

r_act = send_and_wait(make_step(action="raw_mouse_click"))
assert r_act["state"] == "not_dispatched" and r_act["errorCode"] == "INVALID_ACTION", r_act

r_oob_slot = send_and_wait(make_step(target={"x": -800, "y": 400}))
assert r_oob_slot["state"] == "not_dispatched" and r_oob_slot["errorCode"] == "TARGET_OUT_OF_BOUNDS", r_oob_slot

r_oob_client = send_and_wait(make_step(target={"x": 500, "y": 400}, allowedBounds=[-1100, 350, 600, 450]))
assert r_oob_client["state"] == "not_dispatched" and r_oob_client["errorCode"] == "TARGET_OUT_OF_BOUNDS", r_oob_client

r_empty_wg = send_and_wait(make_step(windowGen={"hwnd": 0, "pid": 0, "processCreatedAt": 1, "clientRect": {"left": 0, "top": 0, "width": 100, "height": 100}, "dpi": 96}))
assert r_empty_wg["state"] == "not_dispatched" and r_empty_wg["errorCode"] == "INVALID_WINDOW_GEN", r_empty_wg

r_bad_timing = send_and_wait(make_step(timing={"hoverSettleMs": 10, "clickHoldMs": 30, "postClickDwellMs": 45}))
assert r_bad_timing["state"] == "not_dispatched" and r_bad_timing["errorCode"] == "INVALID_TIMING", r_bad_timing

# 2. 过期 TTL (frameRemainingMs <= 0) 拒绝派发
r_exp = send_and_wait(make_step(seq=1, frameRemainingMs=0))
assert r_exp["state"] == "not_dispatched" and r_exp["errorCode"] == "frame_expired", r_exp
assert len(api.events) == 0

# 3. 混合 DPI 副屏负坐标成功执行 (seq=2) + 重复 (sessionId, gen, seq) 幂等重放只回旧回执不重复点击！
r_ok = send_and_wait(make_step(seq=2))
assert r_ok["state"] == "parked" and r_ok["dispatchedPress"] is True, r_ok
assert r_ok["finalCursor"] == {"x": -1500, "y": 250}, r_ok
downs_after_ok = sum(1 for e in api.events if e[0] == "down")
assert downs_after_ok == 1

r_dup = send_and_wait(make_step(seq=2))
assert r_dup["idempotentReplay"] is True and r_dup["state"] == "parked", r_dup
assert sum(1 for e in api.events if e[0] == "down") == 1, "重复 seq 绝不可重复点击"

# 4. 乱序 seq（seq=1 已被缓存跳过，用新未缓存的低代际或更小序号；先跑 seq=4 再发 seq=3）
r_ok4 = send_and_wait(make_step(seq=4, expectedCursor={"x": -1500, "y": 250}))
assert r_ok4["state"] == "parked", r_ok4
r_ooo = send_and_wait(make_step(seq=3, expectedCursor={"x": -1500, "y": 250}))
assert r_ooo["state"] == "not_dispatched" and r_ooo["errorCode"] == "seq_out_of_order", r_ooo

# 5. 窗口失焦 / 迁移 / DPI 变更 -> Host 独立复验拒绝且零按下
api.fg["clientRect"] = {"left": -1900, "top": -120, "width": 1920, "height": 1080}
r_moved = send_and_wait(make_step(seq=5, expectedCursor={"x": -1500, "y": 250}))
assert r_moved["state"] == "not_dispatched" and r_moved["errorCode"] == "window_changed", r_moved
api.fg["clientRect"] = {"left": -1920, "top": -120, "width": 1920, "height": 1080}
api.fg["hwnd"] = 8888
r_blur = send_and_wait(make_step(seq=6, expectedCursor={"x": -1500, "y": 250}))
assert r_blur["state"] == "not_dispatched" and r_blur["errorCode"] == "focus_lost", r_blur
api.fg["hwnd"] = 7777

# 6. 新会话切换后，旧会话 sess-A 成为历史会话被拒（防跨会话重放）
r_sess_b = send_and_wait(make_step(sessionId="sess-B", seq=1, action="park_cursor", target={"x": -1400, "y": 260}, park=None, allowedBounds=[-1920, -120, -1, 959], timing={"hoverSettleMs": 0, "clickHoldMs": 0, "postClickDwellMs": 0}, expectedCursor={"x": -1500, "y": 250}))
assert r_sess_b["state"] == "parked", r_sess_b
r_stale_a = send_and_wait(make_step(sessionId="sess-A", seq=7, expectedCursor={"x": -1400, "y": 260}))
assert r_stale_a["state"] == "not_dispatched" and r_stale_a["errorCode"] == "session_mismatch", r_stale_a

# 7. 旧高权 combat.mechanic-roll 必须被 Host 明确拒绝
try:
    host.validate_spawn_message({"type": "spawn", "requestId": str(uuid.uuid4()), "operationId": "combat.mechanic-roll", "args": ["--mode", "worker"], "stdin": "pipe"})
    raise AssertionError("expected HostBoundaryError")
except host.HostBoundaryError as err:
    assert err.code == "UNKNOWN_OPERATION", err.code

session.mechanic_executor.close()
print(json.dumps({"ok": True}))
`)
  assert.equal(res.ok, true)
})

test('Batch2 #4: 故障注入（悬停/按下期 Alt+3 零新增按下且必释放、人工抢鼠与交接校核、父退出先释放再退出、stop_all 双模式撤销、重铸与点金两步间取消）', () => {
  const res = runPy(`
import importlib.util, json, sys, threading, time, uuid
import numpy as np
spec = importlib.util.spec_from_file_location("host", ${JSON.stringify(HOST_PY)})
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_mechanic_roller as mmr

# --- 故障注入 A: 悬停期间 Alt+3 急停 -> 0 新增按下；按下保持期间 Alt+3 急停 -> 必释放 LEFTUP 且不移回停泊点 ---
class HookedInputApi:
    def __init__(self):
        self.cursor = (500, 400)
        self.cursor_fail = False
        self.events = []
        self.on_down = None
        self.on_move = None
        self.fg = {
            "ok": True, "hwnd": 1001, "pid": 2001, "processCreatedAt": 99999,
            "title": "流放之路", "processName": "pathofexile_x64.exe", "isGameWindow": True,
            "clientRect": {"left": 0, "top": 0, "width": 1920, "height": 1080}, "dpi": 96,
        }
    def inspect_foreground_window(self):
        return dict(self.fg)
    def get_cursor_pos(self):
        return None if self.cursor_fail else self.cursor
    def set_cursor_pos(self, x, y):
        self.cursor = (int(x), int(y))
        self.events.append(("move", int(x), int(y)))
        if self.on_move:
            self.on_move(int(x), int(y))
        return True
    def nudge_mouse_hover(self, x, y):
        return True
    def mouse_left_down(self):
        self.events.append(("down", self.cursor[0], self.cursor[1]))
        if self.on_down:
            self.on_down()
    def mouse_left_up(self):
        self.events.append(("up", self.cursor[0], self.cursor[1]))

def run_host_step(session, msg, receipts, ev):
    ev.clear()
    session._handle_mechanic_step_execute(msg)
    assert ev.wait(timeout=3.0)
    return receipts[-1]

def mk(sid, seq, hover_ms=160, hold_ms=160, dwell_ms=60, exp_cur=(500, 400)):
    return {
        "type": "mechanic-step-execute",
        "requestId": str(uuid.uuid4()),
        "protocolVersion": 1,
        "sessionId": sid,
        "generation": 1,
        "seq": seq,
        "action": "click_currency",
        "currencyKey": "chaos",
        "target": {"x": 800, "y": 500},
        "park": {"x": 300, "y": 300},
        "allowedBounds": [760, 460, 840, 540],
        "windowGen": {
            "hwnd": 1001, "pid": 2001, "processCreatedAt": 99999,
            "clientRect": {"left": 0, "top": 0, "width": 1920, "height": 1080}, "dpi": 96,
        },
        "frameRemainingMs": 2000,
        "timing": {"hoverSettleMs": hover_ms, "clickHoldMs": hold_ms, "postClickDwellMs": dwell_ms},
        "stopOnMouseMove": True,
        "mouseMoveThresholdPx": 28,
        "expectedCursor": {"x": exp_cur[0], "y": exp_cur[1]},
        "nudgeHover": True,
    }

# A1. 悬停期间收到 Alt+3 (key='end') -> 先取消执行线程再上报 hotkey-triggered，0 新增 LEFTDOWN
api1 = HookedInputApi()
sent1, rec1 = [], []
ev1 = threading.Event()
sess1 = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api1)
class Ch1:
    def send(self, m):
        sent1.append(m)
        if m.get("type") == "mechanic-step-receipt":
            rec1.append(m)
            ev1.set()
sess1.channel = Ch1()

hotkey_done1 = threading.Event()
def trigger_hotkey_in_hover(_x, _y):
    def _fire():
        sess1._on_hotkey_triggered("end", "Alt+3")
        hotkey_done1.set()
    threading.Timer(0.02, _fire).start()
api1.on_move = trigger_hotkey_in_hover
r_hover_cancel = run_host_step(sess1, mk("s-hover", 1, hover_ms=260), rec1, ev1)
assert hotkey_done1.wait(timeout=2.0), "hotkey 回调未完成"
assert r_hover_cancel["state"] == "cancelled" and r_hover_cancel["cancelled"] is True, r_hover_cancel
assert sum(1 for e in api1.events if e[0] == "down") == 0, f"悬停期急停后必须 0 新增按下: {api1.events}"
assert any(m.get("type") == "hotkey-triggered" and m.get("key") == "end" for m in sent1)
sess1.mechanic_executor.close()

# A2. LEFTDOWN 按下保持期间收到 Alt+3 -> 必释放 LEFTUP，且绝不移回停泊点 (300,300)
api2 = HookedInputApi()
sent2, rec2 = [], []
ev2 = threading.Event()
sess2 = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api2)
class Ch2:
    def send(self, m):
        sent2.append(m)
        if m.get("type") == "mechanic-step-receipt":
            rec2.append(m)
            ev2.set()
sess2.channel = Ch2()
api2.on_down = lambda: threading.Timer(0.015, lambda: sess2._on_hotkey_triggered("end", "Alt+3")).start()
r_hold_cancel = run_host_step(sess2, mk("s-hold", 1, hover_ms=55, hold_ms=260), rec2, ev2)
assert r_hold_cancel["state"] == "released" and r_hold_cancel["cancelled"] is True and r_hold_cancel["dispatchedPress"] is True, r_hold_cancel
downs2 = [e for e in api2.events if e[0] == "down"]
ups2 = [e for e in api2.events if e[0] == "up"]
moves2 = [e for e in api2.events if e[0] == "move"]
assert len(downs2) == 1 and len(ups2) == 1, f"已按下必配对释放: {api2.events}"
assert not any(m[1] == 300 and m[2] == 300 for m in moves2), f"取消后绝不再移回停泊点: {moves2}"
sess2.mechanic_executor.close()

# --- 故障注入 B: 父进程退出前（正处于 LEFTDOWN 按下态）必须先释放已按下左键再关闭执行线程 ---
api3 = HookedInputApi()
down_entered = threading.Event()
rec3 = []
ev3 = threading.Event()
sess3 = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api3)
class Ch3:
    def send(self, m):
        if m.get("type") == "mechanic-step-receipt":
            rec3.append(m)
            ev3.set()
sess3.channel = Ch3()
api3.on_down = lambda: down_entered.set()
sess3._handle_mechanic_step_execute(mk("s-parent", 1, hover_ms=55, hold_ms=280))
assert down_entered.wait(timeout=2.0), "未进入按下态"
assert sess3.mechanic_executor.is_button_down() is True
sess3.emergency_close_on_parent_exit()
assert sess3.mechanic_executor.is_button_down() is False
assert sum(1 for e in api3.events if e[0] == "up") == 1, f"父进程退出前必须释放已按下按键: {api3.events}"

# --- 故障注入 C: stop_all(include_resident=False) 同样立即撤销 Host 在途玩法动作并释放按键 ---
api4 = HookedInputApi()
down_entered4 = threading.Event()
sess4 = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api4)
sess4.channel = Ch3()
api4.on_down = lambda: down_entered4.set()
sess4._handle_mechanic_step_execute(mk("s-stopall", 1, hover_ms=55, hold_ms=280))
assert down_entered4.wait(timeout=2.0)
sess4.stop_all(include_resident=False)
assert sess4.mechanic_executor.is_button_down() is False
assert sum(1 for e in api4.events if e[0] == "up") == 1
sess4.mechanic_executor.close()

# --- 故障注入 D: 人工抢鼠 / GetCursorPos 失败 / 交接坐标偏离校核 ---
api5 = HookedInputApi()
rec5 = []
ev5 = threading.Event()
sess5 = host.AutomationHostSession(${JSON.stringify(SCRIPTS_DIR)}, mechanic_input_api=api5)
class Ch5:
    def send(self, m):
        if m.get("type") == "mechanic-step-receipt":
            rec5.append(m)
            ev5.set()
sess5.channel = Ch5()
# 悬停期人工把鼠标拽走
api5.on_move = lambda _x, _y: setattr(api5, "cursor", (1200, 900))
r_hijack = run_host_step(sess5, mk("s-hijack", 1, hover_ms=60), rec5, ev5)
assert r_hijack["state"] == "not_dispatched" and r_hijack["errorCode"] == "mouse_moved", r_hijack
assert sum(1 for e in api5.events if e[0] == "down") == 0
# GetCursorPos 读取失败立即中止
api5.on_move = None
api5.cursor_fail = True
r_curfail = run_host_step(sess5, mk("s-hijack", 2, hover_ms=60), rec5, ev5)
assert r_curfail["state"] == "not_dispatched" and r_curfail["errorCode"] == "cursor_read_failed", r_curfail
assert sum(1 for e in api5.events if e[0] == "down") == 0
sess5.mechanic_executor.close()

# --- 故障注入 E: RemoteHostStepExecutor 交接坐标偏离检测 + 回执丢失 unknown 不重发不切本地 + 重铸与点金两步间取消不缓存第二击 ---
local_cursor_writes = []
local_clicks = []
transport_calls = []

class HijackHandoverTransport:
    def execute(self, step_req_id, wire_req, timeout_sec=2.0):
        transport_calls.append(wire_req)
        return {
            "state": "parked", "dispatchedPress": True, "cancelled": False,
            "pressedOffsetMs": 60.0, "releasedOffsetMs": 95.0, "parkedOffsetMs": 145.0,
            "finalCursor": {"x": 300, "y": 300}, "errorCode": "", "errorMessage": "",
        }
    def cancel(self, **_kw):
        pass

win_gen = {
    "hwnd": 1001, "pid": 2001, "processCreatedAt": 99999,
    "clientLeft": 0, "clientTop": 0, "clientWidth": 1920, "clientHeight": 1080, "dpi": 96,
}
live_cursor = [500, 400]
expected_cur = [(500, 400)]
def _get_live_cur_with_handover_hijack():
    # transport 返回后，模拟用户在交接间隙把鼠标移到了 (900, 300)
    if transport_calls:
        return (900, 300)
    return tuple(live_cursor)

remote_exec_hijack = mmr.RemoteHostStepExecutor(
    stop_event=threading.Event(),
    transport=HijackHandoverTransport(),
    cursor_getter=_get_live_cur_with_handover_hijack,
    guard_checker=lambda: (True, None, None),
    window_gen_reader=lambda: win_gen,
    expected_cursor_getter=lambda: expected_cur[0],
    expected_cursor_setter=lambda pos: expected_cur.__setitem__(0, pos),
    stop_on_mouse_move=True,
    mouse_move_threshold_px=28.0,
)
req_h = mmr.ActionStepRequest(
    session_id="s-handover", generation=1, seq=1, action_type="click_currency",
    currency_key="chaos", target_x=800, target_y=500, park_x=300, park_y=300,
    allowed_bounds=(760, 460, 840, 540), window_gen=win_gen,
    frame_captured_at=time.monotonic(), frame_deadline_mono=time.monotonic() + 2.0,
)
rcp_h = remote_exec_hijack.execute_step(req_h)
assert rcp_h.error_code == "mouse_moved", rcp_h

# 回执丢失/断连 -> unknown 停机，0 重试、0 切回本地
class LostReceiptTransport:
    def __init__(self):
        self.calls = 0
    def execute(self, step_req_id, wire_req, timeout_sec=2.0):
        self.calls += 1
        return {"state": "unknown", "dispatchedPress": False, "cancelled": False, "errorCode": "receipt_timeout", "errorMessage": "回执丢失"}
    def cancel(self, **_kw):
        pass

lost_tp = LostReceiptTransport()
win_bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080}
card_reg = {"x": 700, "y": 200, "width": 360, "height": 220}
tray_reg = {"x": 720, "y": 440, "width": 320, "height": 50}
obs_rare = {
    "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
    "titleLines": ["野性根须"], "affixLines": ["不达标词条"], "statusLines": [],
    "cardRegion": card_reg, "bodyRegion": {"x": 700, "y": 250, "width": 360, "height": 170},
    "trayRegion": tray_reg,
    "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.96, "iconSize": 36, "center": {"x": 800, "y": 465}, "region": {"x": 782, "y": 447, "width": 36, "height": 36}}],
    "currencyKeys": ["chaos"],
}

orig_analyze = mmr.analyze_mechanic_frame
try:
    mmr.analyze_mechanic_frame = lambda *a, **kw: dict(obs_rare)
    sess_lost = mmr.MapMechanicRollerSession(
        {
            "preset": {"strategy": "chaos", "targetGroups": [{"id": "g1", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "永不命中"}]}], "blacklist": []},
            "playSoundOnStop": False,
            "stopOnMouseMove": False,
            "inputMode": "elevated_host",
        },
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, "流放之路", "fg", "pathofexile_x64.exe", win_bounds, win_gen),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: (local_cursor_writes.append((x, y)) or True),
        click_sender=lambda *_a, **_kw: (local_clicks.append(1) or True),
        frame_capturer=lambda rect, grabber=None: np.full((rect["height"], rect["width"], 3), 80, dtype=np.uint8),
        remote_step_transport=lost_tp,
    )
    sess_lost._verify_target_still_present_before_click = lambda **_kw: True
    res_lost = sess_lost.run_roll()
    assert res_lost["stopCode"] == "result_unknown", res_lost
    assert lost_tp.calls == 1, f"回执丢失绝不静默重试: {lost_tp.calls}"
    assert len(local_cursor_writes) == 0 and len(local_clicks) == 0, "绝不自动切回本地执行"

    # 重铸与点金两步间取消：第 1 步执行 scouring 后立即取消 -> 不缓存、不执行 alchemy！
    stop_ev_sa = threading.Event()
    sa_actions = []
    obs_rare_sa = {
        **obs_rare,
        "currencies": [
            {"key": "scouring", "name": "重铸石", "confidence": 0.96, "iconSize": 36, "center": {"x": 800, "y": 465}, "region": {"x": 782, "y": 447, "width": 36, "height": 36}},
            {"key": "alchemy", "name": "点金石", "confidence": 0.96, "iconSize": 36, "center": {"x": 860, "y": 465}, "region": {"x": 842, "y": 447, "width": 36, "height": 36}},
        ],
        "currencyKeys": ["scouring", "alchemy"],
    }
    obs_white_sa = {
        **obs_rare_sa,
        "rarity": "normal",
        "affixLines": [],
    }
    class ScourThenCancelTransport:
        def execute(self, step_req_id, wire_req, timeout_sec=2.0):
            sa_actions.append((wire_req["action"], wire_req["currencyKey"]))
            # scouring 执行完后立刻触发急停（模拟重铸与点金两步之间取消）
            if wire_req["currencyKey"] == "scouring":
                stop_ev_sa.set()
            return {
                "state": "parked", "dispatchedPress": True, "cancelled": False,
                "pressedOffsetMs": 60.0, "releasedOffsetMs": 95.0, "parkedOffsetMs": 145.0,
                "finalCursor": wire_req["park"] or wire_req["target"], "errorCode": "", "errorMessage": "",
            }
        def cancel(self, **_kw):
            pass

    frame_idx = {"n": 0}
    def sa_analyze(*_a, **_kw):
        frame_idx["n"] += 1
        return dict(obs_rare_sa if frame_idx["n"] == 1 else obs_white_sa)

    mmr.analyze_mechanic_frame = sa_analyze
    sess_sa = mmr.MapMechanicRollerSession(
        {
            "preset": {"strategy": "scour_alch", "targetGroups": [{"id": "g1", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "永不命中"}]}], "blacklist": []},
            "playSoundOnStop": False,
            "stopOnMouseMove": False,
            "inputMode": "elevated_host",
        },
        stop_event=stop_ev_sa,
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, "流放之路", "fg", "pathofexile_x64.exe", win_bounds, win_gen),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: (local_cursor_writes.append((x, y)) or True),
        click_sender=lambda *_a, **_kw: (local_clicks.append(1) or True),
        frame_capturer=lambda rect, grabber=None: np.full((rect["height"], rect["width"], 3), 80, dtype=np.uint8),
        remote_step_transport=ScourThenCancelTransport(),
    )
    sess_sa._verify_target_still_present_before_click = lambda **_kw: True
    res_sa = sess_sa.run_roll()
    assert res_sa["stopCode"] == "user_stopped", res_sa
    assert sa_actions == [("click_currency", "scouring")], f"两步间取消严禁缓存或派发 alchemy: {sa_actions}"
    assert len(local_cursor_writes) == 0 and len(local_clicks) == 0

    # --- 故障注入 F: 全路径覆盖校验（park_cursor 移开遮挡 + click_currency 富豪/瓦尔 + trigger_body 显式开启）全走 RemoteHostStepExecutor，0 本地直写 ---
    full_path_actions = []
    class FullPathTransport:
        def execute(self, step_req_id, wire_req, timeout_sec=2.0):
            full_path_actions.append((wire_req["action"], wire_req["currencyKey"]))
            return {
                "state": "parked" if (wire_req["action"] == "park_cursor" or wire_req.get("park")) else "released",
                "dispatchedPress": wire_req["action"] != "park_cursor",
                "cancelled": False,
                "pressedOffsetMs": 60.0 if wire_req["action"] != "park_cursor" else None,
                "releasedOffsetMs": 95.0 if wire_req["action"] != "park_cursor" else None,
                "parkedOffsetMs": 145.0 if (wire_req["action"] == "park_cursor" or wire_req.get("park")) else None,
                "finalCursor": wire_req.get("park") or wire_req["target"],
                "errorCode": "", "errorMessage": "",
            }
        def cancel(self, **_kw):
            pass

    sess_fp = mmr.MapMechanicRollerSession(
        {"preset": {"strategy": "chaos", "targetGroups": [], "blacklist": []}, "playSoundOnStop": False, "stopOnMouseMove": False, "inputMode": "elevated_host"},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, "流放之路", "fg", "pathofexile_x64.exe", win_bounds, win_gen),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: (local_cursor_writes.append((x, y)) or True),
        click_sender=lambda *_a, **_kw: (local_clicks.append(1) or True),
        remote_step_transport=FullPathTransport(),
    )
    ok_pk, _, _ = sess_fp._execute_park_cursor(300, 300)
    assert ok_pk is True
    ok_regal, _, _ = sess_fp._execute_currency_click(800, 465, 300, 300, currency_key="regal", allowed_bounds=(760, 440, 840, 490))
    assert ok_regal is True
    ok_vaal, _, _ = sess_fp._execute_currency_click(800, 465, 300, 300, currency_key="vaal", allowed_bounds=(760, 440, 840, 490))
    assert ok_vaal is True
    ok_trig, _, _, _ = sess_fp._execute_auto_trigger_body(obs_rare, win_bounds, frame_window_gen=win_gen)
    assert ok_trig is True
    assert full_path_actions == [
        ("park_cursor", ""),
        ("click_currency", "regal"),
        ("click_currency", "vaal"),
        ("trigger_body", ""),
    ], full_path_actions
    assert len(local_cursor_writes) == 0 and len(local_clicks) == 0
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print(json.dumps({"ok": True}))
`)
  assert.equal(res.ok, true)
})

test('Batch2 #5: Broker 断管/回执超时报 unknown 不重发 + stopAll(includeResident=false/true) 与 EmergencyStopCoordinator 双路撤销 Host 单步', async () => {
  class MockConn extends EventEmitter {
    constructor() {
      super()
      this.closed = false
      this.capabilities = ['hotkey-bridge', 'mechanic-step-v1']
      this.sent = []
    }
    async send(msg) {
      if (this.closed) throw new Error('closed')
      this.sent.push(msg)
    }
    close() {
      if (this.closed) return
      this.closed = true
      this.emit('close')
    }
  }

  // 1. 回执丢失（超时）-> 返回 unknown + 主动发 mechanic-step-cancel，绝不重发第二笔 execute
  {
    const conn = new MockConn()
    const broker = new ElevatedAutomationBroker({ platform: 'win32', resolveRuntime: async () => ({}) })
    broker._attachConnection(conn)

    const receiptPromise = broker.executeMechanicStep({
      sessionId: 'sess-timeout',
      generation: 1,
      seq: 1,
      action: 'click_currency',
      target: { x: 100, y: 100 }
    }, { timeoutMs: 60 })

    const receipt = await receiptPromise
    assert.equal(receipt.state, 'unknown')
    assert.equal(receipt.errorCode, 'receipt_timeout')
    assert.equal(conn.sent.filter(m => m.type === 'mechanic-step-execute').length, 1, '严禁静默重试')
    assert.equal(conn.sent.filter(m => m.type === 'mechanic-step-cancel').length, 1, '回执超时必须主动撤销 Host')
    conn.close()
  }

  // 2. 管道断连 -> 在途 executeMechanicStep 立即结算为 unknown (HOST_DISCONNECTED)
  {
    const conn = new MockConn()
    const broker = new ElevatedAutomationBroker({ platform: 'win32', resolveRuntime: async () => ({}) })
    broker._attachConnection(conn)

    const p = broker.executeMechanicStep({
      sessionId: 'sess-drop',
      generation: 1,
      seq: 1,
      action: 'click_currency',
      target: { x: 100, y: 100 }
    }, { timeoutMs: 2000 })
    await new Promise(r => setImmediate(r))
    conn.close()
    const receipt = await p
    assert.equal(receipt.state, 'unknown')
    assert.equal(receipt.errorCode, 'HOST_DISCONNECTED')
  }

  // 3. broker.stopAll({ includeResident: false }) 与 EmergencyStopCoordinator 均同步撤销 Host 在途玩法单步
  {
    const conn = new MockConn()
    conn.send = async msg => {
      conn.sent.push(msg)
      if (msg.type === 'mechanic-step-cancel') {
        setImmediate(() => {
          conn.emit('message', {
            type: 'mechanic-step-cancel-result',
            requestId: msg.requestId,
            protocolVersion: 1,
            cancelled: true,
            hadActiveStep: true,
            inputReleased: true
          })
        })
      }
    }
    const broker = new ElevatedAutomationBroker({ platform: 'win32', resolveRuntime: async () => ({}) })
    broker._attachConnection(conn)
    void broker.executeMechanicStep({ sessionId: 'sess-stop', generation: 1, seq: 1, action: 'click_currency', target: { x: 100, y: 100 } }, { timeoutMs: 2000 })
    await new Promise(r => setImmediate(r))

    try {
      const coordinator = new EmergencyStopCoordinator(
        [{ id: 'mechanic-roller', label: '玩法洗词', stop: async () => ({ success: true, stopped: true }) }],
        [{ id: 'elevated-host', label: '高权限自动化 Host', stop: () => broker.stopNonResident() }]
      )
      const stopRes = await coordinator.stopAll('shortcut')
      assert.equal(stopRes.success, true)
      assert.ok(conn.sent.some(m => m.type === 'mechanic-step-cancel'), 'stopNonResident/EmergencyStop 必须同步撤销 Host 玩法单步')
      assert.ok(stopRes.stopped.some(item => item.id === 'elevated-host'))
      // 核对 ipc/emergencyStop.js 的 postActions 确实委托给 broker.stopNonResident / broker.stopAll
      const ipcEmergencySrc = fs.readFileSync(path.join(ROOT, 'electron/modules/ipc/emergencyStop.js'), 'utf8')
      assert.match(ipcEmergencySrc, /broker\.stopNonResident\(\)/)
      assert.match(ipcEmergencySrc, /broker\.stopAll\?\./)
    } finally {
      conn.close()
    }
  }
})

test('Batch2 #6: Windows 真实命名管道端到端验证 host.py <-> broker.js（capabilities 协商、玩法单步回执、取消确认与拒绝旧 combat.mechanic-roll）', async () => {
  if (process.platform !== 'win32') return
  const pipeName = createSessionPipeName()
  const descriptor = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    pipeName,
    parentProcessId: process.pid,
    resourceRoot: SCRIPTS_DIR
  }), 'utf8').toString('base64')

  const hostProc = spawn(PYTHON_EXE, ['-B', HOST_PY, '--descriptor-base64', descriptor], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  })

  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: PYTHON_EXE, hostPath: HOST_PY, resourceRoot: SCRIPTS_DIR }),
    launchHost: async () => ({ processId: hostProc.pid }),
    connectHost: ({ pipeName: p, expectedHostProcessId }) => connectNamedPipeHost({ pipeName: p, expectedHostProcessId, timeoutMs: 8000 }),
    createPipeName: () => pipeName,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  try {
    const conn = await broker.ensureConnected()
    assert.ok(conn.capabilities.includes('hotkey-bridge'))
    assert.ok(conn.capabilities.includes('mechanic-step-v1'))
    assert.equal(broker.supportsMechanicStep(), true)

    // 1. 真实管道发送越界单步请求 -> Host 同步返回结构化 not_dispatched 回执
    const badReceipt = await broker.executeMechanicStep({
      sessionId: 'e2e-sess',
      generation: 1,
      seq: 1,
      action: 'click_currency',
      currencyKey: 'chaos',
      target: { x: 9999, y: 9999 },
      allowedBounds: [100, 100, 200, 200],
      windowGen: {
        hwnd: 12345,
        pid: 67890,
        processCreatedAt: 123456789,
        clientRect: { left: 0, top: 0, width: 1920, height: 1080 },
        dpi: 96
      },
      frameRemainingMs: 800,
      timing: { hoverSettleMs: 65, clickHoldMs: 30, postClickDwellMs: 45 }
    })
    assert.equal(badReceipt.state, 'not_dispatched')
    assert.equal(badReceipt.errorCode, 'TARGET_OUT_OF_BOUNDS')

    // 2. 真实管道发送 mechanic-step-cancel -> 收到取消与释放确认
    const cancelRes = await broker.cancelMechanicStep({ sessionId: 'e2e-sess', generation: 1, reason: 'e2e_test' })
    assert.equal(cancelRes.success, true)
    assert.equal(cancelRes.cancelled, true)
    assert.equal(cancelRes.inputReleased, true)

    // 3. 真实管道 stopNonResident 在空闲时返回 stopped: false 且保持管道健康
    const stopIdle = await broker.stopNonResident()
    assert.deepEqual(stopIdle, { success: true, stopped: false })

    // 4. broker 拒绝旧高权 combat.mechanic-roll
    assert.throws(
      () => broker.spawnElevated({ operationId: 'combat.mechanic-roll', args: ['--mode', 'worker'], stdin: 'pipe' }),
      err => err.code === 'UNKNOWN_OPERATION'
    )
  } finally {
    await broker.shutdown()
    if (hostProc.exitCode === null) {
      await new Promise(resolve => {
        const t = setTimeout(() => { try { hostProc.kill() } catch {} resolve() }, 1500)
        hostProc.once('close', () => { clearTimeout(t); resolve() })
      })
    }
  }
})
