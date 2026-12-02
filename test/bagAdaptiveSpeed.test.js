import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BAG_SPEED_MODES,
  BAG_SPEED_MODE_LABELS,
  buildBagRuntimeConfig,
  createDefaultBagSettings,
  normalizeBagSettings,
  normalizeBagSpeedMode
} from '../shared/bagConfig.js'
import {
  buildStashRunSnapshot,
  canUseDirectClickStash,
  hasEnabledBlacklistRules
} from '../electron/modules/bag/orchestrator.js'
import {
  BagSpeedProfileStore,
  buildBagEnvironmentKey
} from '../electron/modules/bag/speedProfileStore.js'
import { MapTrackerService } from '../electron/modules/mapTracker/service.js'

test('速度模式规范化默认 adaptive、支持 fixed 并拒绝非法值', () => {
  assert.deepEqual(BAG_SPEED_MODES, ['adaptive', 'fixed'])
  assert.equal(BAG_SPEED_MODE_LABELS.adaptive, '自适应极限')
  assert.equal(BAG_SPEED_MODE_LABELS.fixed, '固定时序')
  assert.equal(normalizeBagSpeedMode(undefined), 'adaptive')
  assert.equal(normalizeBagSpeedMode('fixed'), 'fixed')
  assert.equal(normalizeBagSpeedMode('adaptive'), 'adaptive')
  assert.equal(normalizeBagSpeedMode('turbo'), 'adaptive')

  assert.equal(createDefaultBagSettings().speedMode, 'adaptive')
  assert.equal(normalizeBagSettings({}).speedMode, 'adaptive')
  assert.equal(normalizeBagSettings({ speedMode: 'fixed' }).speedMode, 'fixed')
  assert.equal(normalizeBagSettings({ speedMode: 'invalid' }).speedMode, 'adaptive')

  const runtime = buildBagRuntimeConfig({ speedMode: 'fixed' }, { operationDelayMs: 50 })
  assert.equal(runtime.speedMode, 'fixed')
})

test('本机速度画像按显示与窗口环境隔离持久化、EMA 合并、容错坏文件并支持重置', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-speed-profile-'))
  try {
    const filePath = path.join(dir, 'bag-speed-profiles.json')
    const keyA = buildBagEnvironmentKey({
      display: { physicalSize: { width: 2560, height: 1440 }, scaleFactor: 1.25 },
      gameBounds: { width: 2560, height: 1440, dpi: 120 }
    })
    const keyB = buildBagEnvironmentKey({
      display: { physicalSize: { width: 1920, height: 1080 }, scaleFactor: 1 },
      gameBounds: { width: 1920, height: 1080, dpi: 96 }
    })
    assert.notEqual(keyA, keyB)
    assert.match(keyA, /^[0-9a-f]{16}$/)
    assert.equal(buildBagEnvironmentKey({}), 'default')

    let tick = 1
    const store = new BagSpeedProfileStore({
      filePath,
      now: () => `2026-11-28T00:00:0${tick++}Z`
    })
    assert.equal(store.get(keyA), null)

    const first = store.record(keyA, { convergedMoveDelayMs: 12, p95CopyMs: 6, directClickUsed: true, slotCount: 40, tailRetries: 0 })
    assert.equal(first.stableMoveDelayMs, 12)
    assert.equal(first.emaCopyMs, 6)
    assert.equal(first.sampleRuns, 1)
    assert.equal(first.directClickUsed, true)

    const second = store.record(keyA, { convergedMoveDelayMs: 22, p95CopyMs: 16, directClickUsed: false, slotCount: 40, tailRetries: 0 })
    assert.equal(second.sampleRuns, 2)
    assert.ok(second.stableMoveDelayMs > 12 && second.stableMoveDelayMs < 22)
    assert.ok(second.emaCopyMs > 6 && second.emaCopyMs < 16)

    // 另一环境隔离读取
    assert.equal(store.get(keyB), null)
    store.record(keyB, { convergedMoveDelayMs: 36, p95CopyMs: 28, slotCount: 20, tailRetries: 0 })

    // 重新从磁盘加载
    const reloaded = new BagSpeedProfileStore({ filePath })
    assert.equal(reloaded.get(keyA).sampleRuns, 2)
    assert.equal(reloaded.get(keyB).stableMoveDelayMs, 36)

    // 持久化文件中不得包含本地路径或敏感信息
    const raw = fs.readFileSync(filePath, 'utf8')
    assert.doesNotMatch(raw, /Users|AppData|POESESSID/i)

    // 单环境与全局重置
    reloaded.reset(keyA)
    assert.equal(reloaded.get(keyA), null)
    assert.ok(reloaded.get(keyB))
    reloaded.reset()
    assert.equal(reloaded.get(keyB), null)

    // 坏文件安全恢复
    fs.writeFileSync(filePath, '{corrupted json', 'utf8')
    const recovered = new BagSpeedProfileStore({ filePath })
    assert.equal(recovered.get(keyA), null)
    assert.equal(recovered.record(keyA, { convergedMoveDelayMs: 15, p95CopyMs: 8 }).stableMoveDelayMs, 15)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('直点资格严格校验黑名单、传奇强入、入库统计与模型状态，且 MapTrackerService 暴露只读采集活跃状态', () => {
  assert.equal(hasEnabledBlacklistRules([]), false)
  assert.equal(hasEnabledBlacklistRules([{ field: 'name', keyword: '神圣石', enabled: false }]), false)
  assert.equal(hasEnabledBlacklistRules([{ field: 'name', keyword: '神圣石', enabled: true }]), true)

  assert.equal(canUseDirectClickStash({
    speedMode: 'adaptive',
    forceUniqueStash: false,
    blacklist: [{ field: 'name', keyword: '神圣石', enabled: false }],
    statisticsCollectionActive: false,
    emptySlotModelAvailable: true
  }), true)

  assert.equal(canUseDirectClickStash({
    speedMode: 'fixed',
    forceUniqueStash: false,
    blacklist: [],
    statisticsCollectionActive: false,
    emptySlotModelAvailable: true
  }), false)
  assert.equal(canUseDirectClickStash({
    speedMode: 'adaptive',
    forceUniqueStash: true,
    blacklist: [],
    statisticsCollectionActive: false,
    emptySlotModelAvailable: true
  }), false)
  assert.equal(canUseDirectClickStash({
    speedMode: 'adaptive',
    forceUniqueStash: false,
    blacklist: [{ field: 'name', keyword: '神圣石', enabled: true }],
    statisticsCollectionActive: false,
    emptySlotModelAvailable: true
  }), false)
  assert.equal(canUseDirectClickStash({
    speedMode: 'adaptive',
    forceUniqueStash: false,
    blacklist: [],
    statisticsCollectionActive: true,
    emptySlotModelAvailable: true
  }), false)
  assert.equal(canUseDirectClickStash({
    speedMode: 'adaptive',
    forceUniqueStash: false,
    blacklist: [],
    statisticsCollectionActive: false,
    emptySlotModelAvailable: false
  }), false)

  const tracker = new MapTrackerService()
  tracker.settings = { enabled: false, paused: false, enhancements: { loot: true } }
  assert.equal(tracker.isStashCollectionActive(), false)
  tracker.settings = { enabled: true, paused: true, enhancements: { loot: true } }
  assert.equal(tracker.isStashCollectionActive(), false)
  tracker.settings = { enabled: true, paused: false, enhancements: { loot: false } }
  assert.equal(tracker.isStashCollectionActive(), false)
  tracker.settings = { enabled: true, paused: false, enhancements: { loot: true } }
  assert.equal(tracker.isStashCollectionActive(), true)
  tracker.stopping = true
  assert.equal(tracker.isStashCollectionActive(), false)

  const snapshot = buildStashRunSnapshot(
    { speed_mode: 'adaptive', force_unique_stash: false, inventory: { startPos: { x: 1, y: 2 } } },
    {
      emptySlotWeightsPath: '/weights.npz',
      statisticsCollectionActive: true,
      environmentKey: 'env123',
      adaptiveProfile: { stableMoveDelayMs: 14, emaCopyMs: 6 }
    }
  )
  assert.equal(snapshot.speed_mode, 'adaptive')
  assert.equal(snapshot.statistics_collection_active, true)
  assert.equal(snapshot.environment_key, 'env123')
  assert.deepEqual(snapshot.emptySlotModel, { weightsPath: '/weights.npz', threshold: 0.98 })
  assert.deepEqual(snapshot.adaptive_profile, { stableMoveDelayMs: 14, emaCopyMs: 6 })
})

import { fileURLToPath } from 'node:url'
import { runPython } from './helpers/python.js'

const bagScriptPath = fileURLToPath(new URL('../src/assets/scripts/bag_auto_stash_template.py', import.meta.url))

test('Python 整轮持有 Ctrl 零重复按放，失焦与 Ctrl 失效时立即安全停止且不发普通左键', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

events = []
emitted = []
clock = [0.0]
def advance(seconds):
    clock[0] += float(seconds)
module.time.sleep = advance
module.time.monotonic = lambda: clock[0]
module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True

seq = [10]
paste_calls = [0]
items = [
    "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 10/20\\n--------",
    "Item Class: Currency\\nRarity: Currency\\nDivine Orb\\nStack Size: 1/20\\n--------",
    "Item Class: Currency\\nRarity: Currency\\nExalted Orb\\nStack Size: 2/20\\n--------",
]
cur_idx = [-1]

class FakeKey:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButton:
    left = "Button.left"
class Keyboard:
    def press(self, key):
        events.append(("key-down", str(key)))
        if key == "c":
            cur_idx[0] += 1
            if cur_idx[0] < len(items):
                seq[0] += 1
    def release(self, key):
        events.append(("key-up", str(key)))
class Mouse:
    position = (0, 0)
    def press(self, button): events.append(("mouse-down", str(button)))
    def release(self, button): events.append(("mouse-up", str(button)))

module.Key = FakeKey
module.Button = FakeButton
module.keyboard = types.SimpleNamespace(Controller=Keyboard)
module.mouse = types.SimpleNamespace(Controller=Mouse)
module.clipboard_sequence_number = lambda: seq[0]
def fake_paste():
    paste_calls[0] += 1
    return items[cur_idx[0]] if 0 <= cur_idx[0] < len(items) else ""
module.pyperclip = types.SimpleNamespace(paste=fake_paste, copy=lambda _v: None)

# 禁用原生 SetCursorPos 调用以避免移动宿主真实鼠标
module.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)
code = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "blacklist": [{"field": "name", "keyword": "不会命中", "enabled": True}],
    "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 1},
    "environment_key": "env-test"
})

ctrl_downs = events.count(("key-down", "Key.ctrl"))
ctrl_ups = events.count(("key-up", "Key.ctrl"))
left_downs = events.count(("mouse-down", "Button.left"))
completed = [e for e in emitted if e["event"] == "stash-completed"]

# 测试 Ctrl 失效时禁止发送左键
events.clear()
emitted.clear()
module.is_running = True
module.is_ctrl_pressed = lambda: False
code_ctrl_fail = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 1}
})
left_on_ctrl_fail = events.count(("mouse-down", "Button.left"))

print(json.dumps({
    "code": code,
    "ctrlDowns": ctrl_downs,
    "ctrlUps": ctrl_ups,
    "leftDowns": left_downs,
    "pasteCalls": paste_calls[0],
    "hasSummary": bool(completed and completed[-1].get("speedProfileSummary")),
    "codeCtrlFail": code_ctrl_fail,
    "leftOnCtrlFail": left_on_ctrl_fail
}))
`)
  assert.equal(result.code, 0)
  assert.equal(result.ctrlDowns, 1, '整轮 3 件物品只应按下一次 Ctrl')
  assert.equal(result.ctrlUps, 1, '整轮结束后配对释放一次 Ctrl')
  assert.equal(result.leftDowns, 3)
  assert.equal(result.pasteCalls, 3, '事件驱动剪贴板仅在序列号变化时各读 1 次，无复制前多余 paste')
  assert.equal(result.hasSummary, true)
  assert.equal(result.codeCtrlFail, 1)
  assert.equal(result.leftOnCtrlFail, 0, 'Ctrl 未生效时绝不得发送左键')
})

test('Python AIMD 自适应调速与 TransferRateLimiter 防踢线限流按规范收敛和中断', () => {
  const result = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1. 有本机画像时从 1.15x 起跑，连续稳定 8 次加法下探，遇到异常乘法抬升
ctrl = module.AdaptiveSpeedController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 12.0, "emaCopyMs": 6.0},
)
start_delay = round(ctrl.move_delay_ms, 2)
for _ in range(8):
    ctrl.record_copy_success(5.0)
after_probe = round(ctrl.move_delay_ms, 2)
after_anomaly = round(ctrl.record_anomaly("prescreened-copy-miss"), 2)
summary = ctrl.summary("env-a", slot_count=10, direct_click_used=False, tail_retries=0)

# 2. TransferRateLimiter 验证突发、持续速率限流与失焦即时中断
now = [0.0]
def sleep(sec):
    now[0] += float(sec)
limiter = module.TransferRateLimiter(min_interval_ms=28.0, burst_capacity=18.0, refill_per_sec=26.0, clock=lambda: now[0], sleeper=sleep)
for _ in range(60):
    assert limiter.acquire(lambda: True, lambda: True) is True
total_60_s = round(now[0], 3)

# 失焦立即中止返回 False
fg = [False]
aborted = limiter.acquire(lambda: True, lambda: fg[0])

print(json.dumps({
    "startDelay": start_delay,
    "afterProbe": after_probe,
    "afterAnomaly": after_anomaly,
    "p95CopyMs": summary["p95CopyMs"],
    "total60s": total_60_s,
    "abortedOnUnfocus": aborted is False,
}))
`)
  assert.equal(result.startDelay, 13.8)
  assert.equal(result.afterProbe, 11.8)
  assert.ok(result.afterAnomaly > result.afterProbe + 5, `异常后应显著乘法退避: ${result.afterAnomaly}`)
  assert.equal(result.p95CopyMs, 5.0)
  assert.ok(result.total60s >= 1.6 && result.total60s <= 2.6, `60 次满包限流耗时应在防踢线安全区间: ${result.total60s}s`)
  assert.equal(result.abortedOnUnfocus, true)
})

test('Python 极速直点跳过 Ctrl+C 并执行单次尾帧复核补点，存在黑名单/统计/传奇强入时自动回退复制路径', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

clock = [0.0]
module.time.sleep = lambda s: clock.__setitem__(0, clock[0] + float(s))
module.time.monotonic = lambda: clock[0]
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True
module.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)

class FakeKey:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButton:
    left = "Button.left"

def run_case(extra_config, initial_non_empty, tail_non_empty):
    events = []
    emitted = []
    clicked_coords = []
    c_presses = [0]
    class Keyboard:
        def press(self, key):
            events.append(("key-down", str(key)))
            if key == "c":
                c_presses[0] += 1
        def release(self, key): events.append(("key-up", str(key)))
    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, button):
            events.append(("mouse-down", str(button)))
            clicked_coords.append(self.position)
        def release(self, button): events.append(("mouse-up", str(button)))

    module.Key = FakeKey
    module.Button = FakeButton
    module.keyboard = types.SimpleNamespace(Controller=Keyboard)
    module.mouse = types.SimpleNamespace(Controller=Mouse)
    module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
    module.is_running = True
    seq = [1]
    module.clipboard_sequence_number = lambda: seq[0]
    module.pyperclip = types.SimpleNamespace(paste=lambda: "", copy=lambda _v: None)

    all_slots = {(c, r) for c in range(12) for r in range(5)}
    captures = [0]
    def fake_classify(_cfg):
        captures[0] += 1
        non_empty = initial_non_empty if captures[0] == 1 else tail_non_empty
        return all_slots - non_empty, {"mode": "model", "skippedModelEmpty": len(all_slots - non_empty), "fallbackReason": ""}
    module.classify_inventory_empty_slots = fake_classify

    cfg = {
        "speed_mode": "adaptive",
        "operation_delay_ms": 40,
        "force_unique_stash": False,
        "statistics_collection_active": False,
        "blacklist": [],
        "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
        "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 10, "h": 10}, "emptySlotThreshold": 60},
        **extra_config,
    }
    code = module.run_stash(cfg)
    completed = next((e for e in emitted if e["event"] == "stash-completed"), {})
    return {
        "code": code,
        "cPresses": c_presses[0],
        "clickedCount": len(clicked_coords),
        "captures": captures[0],
        "summary": completed.get("speedProfileSummary", {}),
        "stashedSlots": completed.get("stashedSlots", 0),
    }

# Case 1: 全部前置条件满足，3 个非空格，尾帧发现 1 个残余格 -> 首轮点 3 次 + 尾帧补点 1 次 = 4 次，0 次 Ctrl+C
direct = run_case({}, {(0, 0), (0, 1), (0, 2)}, {(0, 1)})
# Case 2: 统计活跃 -> 禁止直点，必须走 Ctrl+C
with_stats = run_case({"statistics_collection_active": True}, {(0, 0)}, set())
# Case 3: 黑名单启用 -> 禁止直点，必须走 Ctrl+C
with_blacklist = run_case({"blacklist": [{"field": "name", "keyword": "神圣石", "enabled": True}]}, {(0, 0)}, set())
# Case 4: 传奇强入开启 -> 禁止直点
with_unique = run_case({"force_unique_stash": True}, {(0, 0)}, set())

print(json.dumps({
    "direct": direct,
    "withStats": with_stats,
    "withBlacklist": with_blacklist,
    "withUnique": with_unique,
}))
`)
  assert.equal(result.direct.code, 0)
  assert.equal(result.direct.cPresses, 0, '极速直点不得触发 Ctrl+C')
  assert.equal(result.direct.captures, 2, '极速直点应执行开局与尾帧两次截屏分类')
  assert.equal(result.direct.clickedCount, 4, '3 个非空格 + 1 个残余格至多补点一次 = 4 次点击')
  assert.equal(result.direct.summary.directClickUsed, true)
  assert.equal(result.direct.summary.tailRetries, 1)

  assert.equal(result.withStats.summary.directClickUsed, false)
  assert.ok(result.withStats.cPresses >= 1, '入库统计活跃时必须走复制识别路径')
  assert.equal(result.withBlacklist.summary.directClickUsed, false)
  assert.ok(result.withBlacklist.cPresses >= 1, '黑名单启用时必须走复制识别路径')
  assert.equal(result.withUnique.summary.directClickUsed, false)
  assert.ok(result.withUnique.cPresses >= 1, '传奇强入开启时必须走复制识别路径')
})

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { BagStashWorkerManager } from '../electron/modules/bag/stashWorker.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { pythonPath as runtimePython } from './helpers/python.js'

function createFakeWorkerChild(pid = 1001) {
  const child = new EventEmitter()
  child.pid = pid
  child.killed = false
  child.exitCode = null
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.written = []
  child.stdin.on('data', (chunk) => {
    child.written.push(String(chunk))
  })
  child.kill = () => {
    if (child.killed) return true
    child.killed = true
    child.exitCode = 0
    setImmediate(() => child.emit('close', 0))
    return true
  }
  return child
}

test('BagStashWorkerManager 支持按需预热、多轮复用、取消强杀回退、意外退出重建及关闭销毁', async () => {
  const spawned = []
  const manager = new BagStashWorkerManager({
    readyTimeoutMs: 1000,
    cancelGraceMs: 40,
    spawnWorker: () => {
      const child = createFakeWorkerChild(2000 + spawned.length)
      spawned.push(child)
      setImmediate(() => {
        child.stdout.write('EVENT {"event":"worker-ready","modelPreloaded":true}\n')
      })
      return child
    }
  })

  const warmed = await manager.warmup()
  assert.equal(warmed.ready, true)
  assert.equal(warmed.modelPreloaded, true)
  assert.equal(spawned.length, 1)

  // 第一轮任务复用已有常驻进程
  const events1 = []
  let closed1 = null
  const run1 = await manager.startRun({
    config: { speed_mode: 'adaptive' },
    onEvent: (event) => events1.push(event),
    onClose: (info) => { closed1 = info }
  })
  assert.equal(spawned.length, 1)
  spawned[0].stdout.write(`EVENT {"event":"stash-progress","runId":"${run1.runId}","progress":50}\n`)
  spawned[0].stdout.write(`EVENT {"event":"stash-completed","runId":"${run1.runId}","stashedSlots":2,"progress":100}\n`)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(events1.length, 2)
  assert.equal(closed1?.terminal, true)
  assert.equal(manager.isReady(), true, '正常完成后常驻进程应保持热态')

  // 第二轮任务模拟卡死取消 -> 超过 cancelGraceMs 强杀并清理
  let closed2 = null
  await manager.startRun({
    config: { speed_mode: 'adaptive' },
    onClose: (info) => { closed2 = info }
  })
  assert.equal(manager.cancelRun('user-stopped'), true)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(closed2?.unexpected, true)
  assert.equal(spawned[0].killed, true)
  assert.equal(manager.isAlive(), false)

  // 意外退出后下次触发自动重建新常驻进程
  const run3 = await manager.startRun({ config: { speed_mode: 'fixed' } })
  assert.equal(spawned.length, 2)
  assert.ok(run3.runId)

  // 关闭模块时销毁常驻进程
  manager.dispose()
  assert.equal(spawned[1].killed, true)
  assert.equal(manager.isAlive(), false)
})

test('BagStashWorkerManager 在 stdin 异步写入失败时及时清理并触发 onClose', async () => {
  const manager = new BagStashWorkerManager({
    readyTimeoutMs: 1000,
    spawnWorker: () => {
      const child = createFakeWorkerChild(3001)
      child.stdin.write = (_chunk, cb) => {
        if (typeof cb === 'function') setImmediate(() => cb(new Error('EPIPE')))
        return false
      }
      setImmediate(() => {
        child.stdout.write('EVENT {"event":"worker-ready","modelPreloaded":true}\n')
      })
      return child
    }
  })

  let closed = null
  await manager.startRun({
    config: { speed_mode: 'adaptive' },
    onClose: (info) => { closed = info }
  })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(closed?.unexpected, true)
  assert.equal(manager.hasActiveRun(), false)
  assert.equal(manager.isAlive(), false)
})

test('BagRuntimeController 在入库中关闭仓库时立即隐藏浮层，且入库结束不被慢统计阻塞', async () => {
  const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')
  const overlaySnapshots = []
  let releaseStats
  const statsPending = new Promise((resolve) => { releaseStats = resolve })
  const releasedLocks = []

  const controller = new BagRuntimeController({
    app: { isPackaged: false, getPath: () => '', getAppPath: () => process.cwd() },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    screen: { getAllDisplays: () => [] }
  })
  controller.bindDependencies({
    window: {
      getMainWindow: () => null,
      activateGameWindow: async () => ({ success: true }),
      describeGameActivationFailure: (code) => String(code || ''),
      updateBagStashOverlay: (snapshot) => { overlaySnapshots.push(snapshot) },
      closeBagStashOverlayWindow: () => {}
    },
    shared: {
      automationLock: {
        acquire: () => ({ success: true }),
        release: (owner) => { releasedLocks.push(owner) }
      },
      mapTracker: {
        isStashCollectionActive: () => true,
        recordStashedItem: () => statsPending,
        report: () => {}
      }
    }
  })
  controller.moduleRunning = true
  controller.latestConfig = {
    module_enabled: true,
    allflame_receiver_enabled: false,
    templates: { stash_title: 's.png', inventory_title: 'i.png' },
    inventory: { startPos: { x: 100, y: 100 }, slotSize: { w: 40, h: 40 } }
  }
  controller.applyDetectionState({ ready: true, stashReady: true, foreground: true })
  assert.equal(overlaySnapshots.at(-1).visible, true)
  assert.equal(overlaySnapshots.at(-1).label, '自动入库')

  let workerCallbacks = null
  controller.stashWorker = {
    isAlive: () => true,
    isElevated: true,
    hasActiveRun: () => Boolean(workerCallbacks),
    startRun: async ({ onEvent, onClose }) => {
      workerCallbacks = { onEvent, onClose }
      return { runId: 'r1', pid: 4321 }
    },
    cancelRun: () => {},
    dispose: () => {}
  }

  const started = await controller.startStashProcess({}, {})
  assert.equal(started.success, true)
  assert.equal(overlaySnapshots.at(-1).visible, true)
  assert.equal(overlaySnapshots.at(-1).stashing, true)
  assert.equal(overlaySnapshots.at(-1).label, '入库中')

  // 入库过程中关闭仓库 -> 浮层应立即隐藏
  controller.applyDetectionState({ ready: false, stashReady: false, foreground: true })
  assert.equal(overlaySnapshots.at(-1).visible, false)
  assert.equal(overlaySnapshots.at(-1).stashing, true)

  // 入库完成但统计仍在写入 -> session.stashing 与锁应立即释放，不卡在入库中
  workerCallbacks.onEvent({ event: 'stash-item-transferred', item: { name: 'Chaos Orb' } })
  workerCallbacks.onEvent({ event: 'stash-completed', stashedSlots: 1, progress: 100 })
  workerCallbacks.onClose({ code: 0, unexpected: false, terminal: true })
  assert.equal(controller.session.stashing, false)
  assert.deepEqual(releasedLocks, ['自动入库'])
  assert.equal(overlaySnapshots.at(-1).visible, false)
  assert.equal(overlaySnapshots.at(-1).stashing, false)

  // 重新打开仓库后按钮恢复为可点击的“自动入库”
  controller.applyDetectionState({ ready: true, stashReady: true, foreground: true })
  assert.equal(overlaySnapshots.at(-1).visible, true)
  assert.equal(overlaySnapshots.at(-1).disabled, false)
  assert.equal(overlaySnapshots.at(-1).label, '自动入库')

  releaseStats(true)
  await statsPending
})

test('Python --mode worker 协议支持预热就绪、心跳与优雅关闭', async () => {
  const child = spawn(runtimePython, [bagScriptPath, '--mode', 'worker'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  try {
    const received = []
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker-timeout')), 8000)
      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        buffer += chunk
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''
        for (const line of lines) {
          if (!line.startsWith('EVENT ')) continue
          const event = JSON.parse(line.slice(6))
          received.push(event)
          if (event.event === 'worker-ready') {
            child.stdin.write('{"cmd":"ping"}\n')
          } else if (event.event === 'worker-pong') {
            child.stdin.write('{"cmd":"shutdown"}\n')
            clearTimeout(timer)
            resolve()
          }
        }
      })
      child.once('error', (err) => { clearTimeout(timer); reject(err) })
    })
    const exitCode = await new Promise((resolve) => {
      if (child.exitCode !== null) resolve(child.exitCode)
      else child.once('close', resolve)
    })
    assert.equal(exitCode, 0)
    assert.ok(received.some(e => e.event === 'worker-ready'))
    assert.ok(received.some(e => e.event === 'worker-pong'))
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM')
  }
})

test('国服与国际服 IPC 策略均放行背包速度画像读取与重置通道', () => {
  assert.equal(serverChannelFailure(serverContext('cn'), 'bag-speed-profile-get'), null)
  assert.equal(serverChannelFailure(serverContext('cn'), 'bag-speed-profile-reset'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'bag-speed-profile-get'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'bag-speed-profile-reset'), null)
})

test('背包直点尾帧失焦不误报完成、脏悬停重试失败不误入库、预筛空格归入空格统计且左侧副屏停靠不越界', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1. 尾帧等待期间失焦，必须中止而非返回 stash-completed
emitted = []
fg_calls = [0]
module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
def fg_drop_on_tail():
    fg_calls[0] += 1
    return fg_calls[0] <= 6
module.is_game_foreground = fg_drop_on_tail
module.is_ctrl_pressed = lambda: True
module.time.sleep = lambda _s: None
module.classify_inventory_empty_slots = lambda _cfg: (set(), {"mode": "model", "emptyCount": 0})
module.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)
class FakeKey:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButton:
    left = "Button.left"
class Keyboard:
    def press(self, _k): pass
    def release(self, _k): pass
class Mouse:
    position = (0, 0)
    def press(self, _b): pass
    def release(self, _b): pass
module.Key = FakeKey
module.Button = FakeButton
module.keyboard = types.SimpleNamespace(Controller=Keyboard)
module.mouse = types.SimpleNamespace(Controller=Mouse)

# 只留 1 个非空格（0,0），其余全部为空格并触发尾帧复核，在尾帧前失焦
all_except_first = {(c, r) for c in range(12) for r in range(5) if not (c == 0 and r == 0)}
module.classify_inventory_empty_slots = lambda _cfg: (all_except_first, {"mode": "model", "emptyCount": len(all_except_first)})
module.is_running = True
fg_calls[0] = 0
def drop_during_tail_sleep(_s):
    if fg_calls[0] >= 2:
        module.is_game_foreground = lambda: False
module.time.sleep = drop_during_tail_sleep
module.is_game_foreground = lambda: (fg_calls.__setitem__(0, fg_calls[0] + 1) or True)
tail_code = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "emptySlotModel": {"weightsPath": "fake.npz"},
    "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 100}
})
tail_events = [e["event"] for e in emitted]

# 2. 预筛高置信空格遇物品中断后应计入 emptySlots 而非 unreadableSlots
emitted.clear()
module.is_running = True
module.is_game_foreground = lambda: True
module.time.sleep = lambda _s: None
module.classify_inventory_empty_slots = lambda _cfg: ({(0, 0)}, {"mode": "model", "emptyCount": 1})
seq = [1]
texts = ["Item Class: Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 1/20\\n--------"]
idx = [-1]
class Kb2:
    def press(self, k):
        if k == "c":
            idx[0] += 1
            if idx[0] < len(texts):
                seq[0] += 1
    def release(self, _k): pass
module.keyboard = types.SimpleNamespace(Controller=Kb2)
module.clipboard_sequence_number = lambda: seq[0]
module.pyperclip = types.SimpleNamespace(paste=lambda: texts[idx[0]] if 0 <= idx[0] < len(texts) else "", copy=lambda _v: None)
prescreen_code = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "emptySlotModel": {"weightsPath": "fake.npz"},
    "blacklist": [{"field": "name", "keyword": "占位规则", "enabled": True}],
    "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 2}
})
prescreen_done = [e for e in emitted if e["event"] == "stash-completed"][-1]

# 3. 左侧副屏（负坐标）停靠应保持在背包左侧负坐标，不甩回主屏 x=8
moved = []
class TrackController:
    def move(self, x, y, delay_seconds=0.0):
        moved.append((x, y))
module._park_cursor_outside_inventory(-1200, 300, 40, 40, TrackController())

print(json.dumps({
    "tailCode": tail_code,
    "tailEvents": tail_events,
    "prescreenCode": prescreen_code,
    "prescreenEmpty": prescreen_done["emptySlots"],
    "prescreenUnreadable": prescreen_done["unreadableSlots"],
    "parked": moved[-1] if moved else None
}))
`)
  assert.equal(result.tailCode, 1)
  assert.ok(result.tailEvents.includes('stash-aborted'))
  assert.equal(result.tailEvents.includes('stash-completed'), false)
  assert.equal(result.prescreenCode, 0)
  assert.ok(result.prescreenEmpty >= 3, '预筛高置信空格与末尾连续空格都应计入 emptySlots')
  assert.equal(result.prescreenUnreadable, 0, '预筛高置信空格不得混入 unreadableSlots')
  assert.ok(result.parked && result.parked[0] < -1200, '左侧副屏停靠光标应留在背包左侧负坐标内')

  const bagController = fs.readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(bagController, /startPos\.x >= b\.x && startPos\.x < b\.x \+ b\.width && startPos\.y >= b\.y && startPos\.y < b\.y \+ b\.height/)
  assert.match(bagController, /if \(this\.stashProcess \|\| this\.stashWorkerRunActive \|\| this\.stashWorker\?\.hasActiveRun\?\.\(\)\)/)
})
