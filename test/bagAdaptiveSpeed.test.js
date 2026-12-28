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
import * as bagConfigModule from '../shared/bagConfig.js'
import * as orchestratorModule from '../electron/modules/bag/orchestrator.js'
import {
  buildStashRunSnapshot,
  hasEnabledBlacklistRules
} from '../electron/modules/bag/orchestrator.js'
import {
  BagSpeedProfileStore,
  buildBagEnvironmentKey
} from '../electron/modules/bag/speedProfileStore.js'
import { MapTrackerRepository } from '../electron/modules/mapTracker/repository.js'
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

    const first = store.record(keyA, { convergedMoveDelayMs: 12, p95CopyMs: 6, slotCount: 40, anomalyCount: 0 })
    assert.equal(first.stableMoveDelayMs, 12)
    assert.equal(first.emaCopyMs, 6)
    assert.equal(first.sampleRuns, 1)
    assert.equal(first.lastRunHadAnomaly, false)

    const second = store.record(keyA, { convergedMoveDelayMs: 22, p95CopyMs: 16, slotCount: 40, anomalyCount: 1 })
    assert.equal(second.sampleRuns, 2)
    assert.equal(second.lastRunHadAnomaly, true)
    assert.ok(second.stableMoveDelayMs > 12 && second.stableMoveDelayMs < 22)
    assert.ok(second.emaCopyMs > 6 && second.emaCopyMs < 16)

    // 另一环境隔离读取
    assert.equal(store.get(keyB), null)
    store.record(keyB, { convergedMoveDelayMs: 36, p95CopyMs: 28, slotCount: 20, anomalyCount: 0 })

    // 重新从磁盘加载
    const reloaded = new BagSpeedProfileStore({ filePath })
    assert.equal(reloaded.get(keyA).sampleRuns, 2)
    assert.equal(reloaded.get(keyA).lastRunHadAnomaly, true)
    assert.equal(reloaded.get(keyB).stableMoveDelayMs, 36)

    // 兼容加载含历史 directClickUsed 字段的旧 bag-speed-profiles.json（不报错且正确归一化）
    fs.writeFileSync(filePath, JSON.stringify({
      schemaVersion: 1,
      profiles: {
        legacyEnv: {
          environmentKey: 'legacyEnv',
          stableMoveDelayMs: 18.5,
          emaCopyMs: 9.2,
          sampleRuns: 5,
          directClickUsed: true,
          updatedAt: '2026-12-01T00:00:00Z'
        }
      }
    }), 'utf8')
    const legacyStore = new BagSpeedProfileStore({ filePath })
    const legacyEntry = legacyStore.get('legacyEnv')
    assert.equal(legacyEntry.stableMoveDelayMs, 18.5)
    assert.equal(legacyEntry.emaCopyMs, 9.2)
    assert.equal(legacyEntry.directClickUsed, true)
    assert.equal(legacyEntry.lastRunHadAnomaly, false)

    // 恢复主测试环境数据以验证后续重置逻辑
    store.record(keyA, { convergedMoveDelayMs: 14, p95CopyMs: 8, slotCount: 20, anomalyCount: 0 })
    store.record(keyB, { convergedMoveDelayMs: 36, p95CopyMs: 28, slotCount: 20, anomalyCount: 0 })
    const refreshed = new BagSpeedProfileStore({ filePath })

    // 持久化文件中不得包含本地路径或敏感信息
    const raw = fs.readFileSync(filePath, 'utf8')
    assert.doesNotMatch(raw, /Users|AppData|POESESSID/i)

    // 单环境与全局重置
    refreshed.reset(keyA)
    assert.equal(refreshed.get(keyA), null)
    assert.ok(refreshed.get(keyB))
    refreshed.reset()
    assert.equal(refreshed.get(keyB), null)

    // 坏文件安全恢复
    fs.writeFileSync(filePath, '{corrupted json', 'utf8')
    const recovered = new BagSpeedProfileStore({ filePath })
    assert.equal(recovered.get(keyA), null)
    assert.equal(recovered.record(keyA, { convergedMoveDelayMs: 15, p95CopyMs: 8 }).stableMoveDelayMs, 15)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('已彻底移除直点资格与通道降级状态函数，MapTrackerService 以地图追踪为单一真相源控制入库收益统计', () => {
  assert.equal('canUseDirectClickStash' in orchestratorModule, false)
  assert.equal('resolveBagStashChannelStatus' in bagConfigModule, false)

  assert.equal(hasEnabledBlacklistRules([]), false)
  assert.equal(hasEnabledBlacklistRules([{ field: 'name', keyword: '神圣石', enabled: false }]), false)
  assert.equal(hasEnabledBlacklistRules([{ field: 'name', keyword: '神圣石', enabled: true }]), true)

  const tracker = new MapTrackerService()
  tracker.settings = { enabled: false, enhancements: { loot: true } }
  assert.equal(tracker.isStashCollectionActive(), false)
  tracker.settings = { enabled: true, paused: true, enhancements: { loot: true } }
  assert.equal(tracker.isStashCollectionActive(), true)
  // 单一真相源：即使历史内存配置含 enhancements.loot=false，只要地图追踪开启就默认统计入库收益
  tracker.settings = { enabled: true, enhancements: { loot: false } }
  assert.equal(tracker.isStashCollectionActive(), true)
  tracker.stopping = true
  assert.equal(tracker.isStashCollectionActive(), false)

  const snapshot = buildStashRunSnapshot(
    { speed_mode: 'adaptive', force_unique_stash: false, inventory: { startPos: { x: 1, y: 2 } } },
    {
      emptySlotWeightsPath: '/weights.npz',
      statisticsCollectionActive: true,
      environmentKey: 'env123',
      adaptiveProfile: { stableMoveDelayMs: 14, emaCopyMs: 6, lastRunHadAnomaly: false }
    }
  )
  assert.equal(snapshot.speed_mode, 'adaptive')
  assert.equal(snapshot.statistics_collection_active, true)
  assert.equal(snapshot.environment_key, 'env123')
  assert.deepEqual(snapshot.emptySlotModel, { weightsPath: '/weights.npz', threshold: 0.98, tailThreshold: 0.85 })
  assert.deepEqual(snapshot.adaptive_profile, { stableMoveDelayMs: 14, emaCopyMs: 6, lastRunHadAnomaly: false })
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

test('Python AIMD 自适应调速零异常无 x1.15 棘轮漂移、异常后叠加安全裕度、高延迟老档案快速回落且 TransferRateLimiter 限流正常', () => {
  const result = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1. 零异常稳定画像直接按 stableMoveDelayMs (1.0x) 起跑，连续稳定 6 次加法下探，遇到异常乘法抬升
ctrl_stable = module.AdaptiveSpeedController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 12.0, "emaCopyMs": 6.0, "lastRunHadAnomaly": False},
)
stable_start = round(ctrl_stable.move_delay_ms, 2)
for _ in range(6):
    ctrl_stable.record_copy_success(5.0)
after_probe = round(ctrl_stable.move_delay_ms, 2)
after_anomaly = round(ctrl_stable.record_anomaly("prescreened-copy-miss"), 2)
summary = ctrl_stable.summary("env-a", slot_count=10)

# 2. 上一轮发生异常时，才在开局叠加 1.15x 安全裕度
ctrl_after_anomaly = module.AdaptiveSpeedController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 12.0, "emaCopyMs": 6.0, "lastRunHadAnomaly": True},
)
anomaly_start = round(ctrl_after_anomaly.move_delay_ms, 2)

# 3. 高延迟老档案 (45ms) 在单轮稳定入库 30 次后显著快速下降（高位步长 4ms）
ctrl_high = module.AdaptiveSpeedController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 45.0, "emaCopyMs": 8.0, "lastRunHadAnomaly": False},
)
high_start = round(ctrl_high.move_delay_ms, 2)
for _ in range(30):
    ctrl_high.record_copy_success(6.0)
high_after_30 = round(ctrl_high.move_delay_ms, 2)

# 4. TransferRateLimiter 验证突发、持续速率限流与失焦即时中断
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
    "stableStart": stable_start,
    "afterProbe": after_probe,
    "afterAnomaly": after_anomaly,
    "anomalyStart": anomaly_start,
    "hadAnomaly": summary["hadAnomaly"],
    "p95CopyMs": summary["p95CopyMs"],
    "highStart": high_start,
    "highAfter30": high_after_30,
    "total60s": total_60_s,
    "abortedOnUnfocus": aborted is False,
}))
`)
  assert.equal(result.stableStart, 12.0, '零异常稳定画像应直接按已收敛基线起步，不再乘 1.15')
  assert.equal(result.afterProbe, 10.0, '连续 6 次低延迟稳定复制应下探 2ms')
  assert.ok(result.afterAnomaly > result.afterProbe + 5, `异常后应显著乘法退避: ${result.afterAnomaly}`)
  assert.equal(result.anomalyStart, 13.8, '上一轮确实发生异常时下一轮才叠加 1.15x 安全裕度')
  assert.equal(result.hadAnomaly, true)
  assert.equal(result.p95CopyMs, 5.0)
  assert.equal(result.highStart, 45.0)
  assert.ok(result.highAfter30 <= 26.0, `历史 45ms 老档案单轮稳定 30 次应显著下降，实际: ${result.highAfter30}`)
  assert.ok(result.total60s >= 1.6 && result.total60s <= 2.6, `60 次满包限流耗时应在防踢线安全区间: ${result.total60s}s`)
  assert.equal(result.abortedOnUnfocus, true)

  // 闭环验证：15 轮小批次（每次仅 3 件，不足下降步长）零异常运行绝不发生 x1.15 棘轮漂移；45ms 老档案 5 轮稳定运行快速回落到 6~12ms
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-anti-ratchet-'))
  try {
    const profileStore = new BagSpeedProfileStore({ filePath: path.join(dir, 'bag-speed-profiles.json') })
    profileStore.record('env-small', { convergedMoveDelayMs: 12.0, p95CopyMs: 6.0, slotCount: 3, anomalyCount: 0 })
    const loopResult = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

def sim_step(profile, items_per_run):
    ctrl = module.AdaptiveSpeedController(operation_delay_ms=40, clipboard_confirm_ms=10, adaptive_profile=profile)
    for _ in range(items_per_run):
        ctrl.record_copy_success(6.0)
    return ctrl.summary("sim", slot_count=items_per_run)

print(json.dumps({
    "probe12": sim_step({"stableMoveDelayMs": 12.0, "emaCopyMs": 6.0, "lastRunHadAnomaly": False}, 3),
}))
`)
    assert.equal(loopResult.probe12.convergedMoveDelayMs, 12.0)

    for (let i = 0; i < 15; i += 1) {
      const current = profileStore.get('env-small')
      const summary = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ctrl = module.AdaptiveSpeedController(operation_delay_ms=40, clipboard_confirm_ms=10, adaptive_profile=json.loads(${JSON.stringify(JSON.stringify(current))}))
for _ in range(3):
    ctrl.record_copy_success(6.0)
print(json.dumps(ctrl.summary("env-small", slot_count=3)))
`)
      profileStore.record('env-small', summary)
    }
    assert.equal(profileStore.get('env-small').stableMoveDelayMs, 12.0, '连续 15 轮小批次零异常入库不得把 12ms 棘轮推高')

    // 历史被棘轮推高到 45ms 的老档案：连续 5 轮 30 件稳定入库快速回落至 <= 12ms
    profileStore.record('env-legacy-45', { convergedMoveDelayMs: 45.0, p95CopyMs: 8.0, slotCount: 30, anomalyCount: 0 })
    for (let i = 0; i < 5; i += 1) {
      const current = profileStore.get('env-legacy-45')
      const summary = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ctrl = module.AdaptiveSpeedController(operation_delay_ms=40, clipboard_confirm_ms=10, adaptive_profile=json.loads(${JSON.stringify(JSON.stringify(current))}))
for _ in range(30):
    ctrl.record_copy_success(6.0)
print(json.dumps(ctrl.summary("env-legacy-45", slot_count=30)))
`)
      profileStore.record('env-legacy-45', summary)
    }
    const recoveredDelay = profileStore.get('env-legacy-45').stableMoveDelayMs
    assert.ok(recoveredDelay >= 6.0 && recoveredDelay <= 12.0, `45ms 老档案 5 轮稳定运行后应回落到 6~12ms，实际: ${recoveredDelay}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Python 一键入库统一走剪贴板通道、移除直点死代码并完整保留预筛空格、多格占位跳格与入库收益上报', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

has_direct_dead_code = any(
    hasattr(module, name)
    for name in (
        "can_use_direct_click",
        "_run_visual_direct_click_all_phases",
        "_run_direct_click_native_phase",
    )
)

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

START_X, START_Y, SLOT_W, SLOT_H = 100, 100, 40, 40
# (0,0)-(1,2) 放置 2x3 胸甲，(2,0) 放置 1x1 混沌石
chest_text = "Item Class: Body Armours\\nRarity: Rare\\nTest Armour\\nVaal Regalia\\n--------"
chaos_text = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 10/20\\n--------"
slot_items = {
    **{(c, r): chest_text for c in (0, 1) for r in (0, 1, 2)},
    (2, 0): chaos_text,
}
c_presses = [0]
clicked_slots = []
emitted = []
transferred = []
seq = [1]
clip = [""]

class Keyboard:
    def press(self, key):
        if key == "c":
            c_presses[0] += 1
            col = int(round((mouse_inst.position[0] - START_X) / float(SLOT_W)))
            row = int(round((mouse_inst.position[1] - START_Y) / float(SLOT_H)))
            text = slot_items.get((col, row), "")
            if text:
                clip[0] = text
                seq[0] += 1
    def release(self, _key): pass

class Mouse:
    def __init__(self): self.position = (0, 0)
    def press(self, _button):
        col = int(round((self.position[0] - START_X) / float(SLOT_W)))
        row = int(round((self.position[1] - START_Y) / float(SLOT_H)))
        clicked_slots.append([col, row])
    def release(self, _button): pass

mouse_inst = Mouse()
module.Key = FakeKey
module.Button = FakeButton
module.keyboard = types.SimpleNamespace(Controller=Keyboard)
module.mouse = types.SimpleNamespace(Controller=lambda: mouse_inst)
module.clipboard_sequence_number = lambda: seq[0]
module.pyperclip = types.SimpleNamespace(paste=lambda: clip[0], copy=lambda v: clip.__setitem__(0, v))
module.emit = lambda event, **payload: (
    emitted.append({"event": event, **payload}),
    transferred.append(payload["item"]["name"]) if event == "stash-item-transferred" else None,
)
module.is_running = True

all_slots = {(c, r) for c in range(12) for r in range(5)}
non_empty = set(slot_items.keys())
captures = [0]
def fake_classify(_cfg):
    captures[0] += 1
    return all_slots - non_empty, {"mode": "model", "skippedModelEmpty": len(all_slots - non_empty), "fallbackReason": ""}
module.classify_inventory_empty_slots = fake_classify

code = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "force_unique_stash": False,
    "statistics_collection_active": False,
    "blacklist": [],
    "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
    "inventory": {
        "startPos": {"x": START_X, "y": START_Y},
        "slotSize": {"w": SLOT_W, "h": SLOT_H},
        "emptySlotThreshold": 60,
        "itemFootprints": {
            "schemaVersion": 1,
            "items": {
                module.footprint_key("Body Armours", "Vaal Regalia"): {"width": 2, "height": 3},
            },
        },
    },
})
completed = next((e for e in emitted if e["event"] == "stash-completed"), {})
print(json.dumps({
    "hasDirectDeadCode": has_direct_dead_code,
    "code": code,
    "captures": captures[0],
    "cPresses": c_presses[0],
    "clickedSlots": clicked_slots,
    "transferred": transferred,
    "skippedOccupiedSlots": completed.get("skippedOccupiedSlots", 0),
    "stashedSlots": completed.get("stashedSlots", 0),
    "hasDirectClickUsedKey": "directClickUsed" in (completed.get("speedProfileSummary") or {}),
}))
`)
  assert.equal(result.hasDirectDeadCode, false, 'Python 脚本中不得残留直点分支死代码')
  assert.equal(result.code, 0)
  assert.equal(result.captures, 1, '仅执行开局单次空格预筛，无直点尾帧二次截屏')
  assert.equal(result.cPresses, 2, '2x3 胸甲按占位跳过其余 5 格，仅对胸甲首格和混沌石发 2 次 Ctrl+C')
  assert.deepEqual(result.clickedSlots, [[0, 0], [2, 0]])
  assert.deepEqual(result.transferred, ['Test Armour', 'Chaos Orb'])
  assert.equal(result.skippedOccupiedSlots, 5)
  assert.equal(result.stashedSlots, 2)
  assert.equal(result.hasDirectClickUsedKey, false)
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

test('背包入库途中失焦不误报完成、预筛空格归入空格统计且左侧副屏停靠不越界', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1. 入库扫描过程中失焦，必须中止而非返回 stash-completed
emitted = []
fg_calls = [0]
module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
module.is_ctrl_pressed = lambda: True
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
module.clipboard_sequence_number = lambda: 1
module.pyperclip = types.SimpleNamespace(paste=lambda: "", copy=lambda _v: None)

all_except_first = {(c, r) for c in range(12) for r in range(5) if not (c == 0 and r == 0)}
module.classify_inventory_empty_slots = lambda _cfg: (all_except_first, {"mode": "model", "emptyCount": len(all_except_first)})
module.is_running = True
def drop_during_scan(_s):
    if fg_calls[0] >= 2:
        module.is_game_foreground = lambda: False
module.time.sleep = drop_during_scan
module.is_game_foreground = lambda: (fg_calls.__setitem__(0, fg_calls[0] + 1) or True)
abort_code = module.run_stash({
    "speed_mode": "adaptive",
    "operation_delay_ms": 40,
    "emptySlotModel": {"weightsPath": "fake.npz"},
    "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 100}
})
abort_events = [e["event"] for e in emitted]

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
    "abortCode": abort_code,
    "abortEvents": abort_events,
    "prescreenCode": prescreen_code,
    "prescreenEmpty": prescreen_done["emptySlots"],
    "prescreenUnreadable": prescreen_done["unreadableSlots"],
    "parked": moved[-1] if moved else None
}))
`)
  assert.equal(result.abortCode, 1)
  assert.ok(result.abortEvents.includes('stash-aborted'))
  assert.equal(result.abortEvents.includes('stash-completed'), false)
  assert.equal(result.prescreenCode, 0)
  assert.ok(result.prescreenEmpty >= 3, '预筛高置信空格与末尾连续空格都应计入 emptySlots')
  assert.equal(result.prescreenUnreadable, 0, '预筛高置信空格不得混入 unreadableSlots')
  assert.ok(
    result.parked && result.parked[0] >= -1220 && result.parked[0] <= -740 && result.parked[1] < 260,
    `左侧副屏停靠光标应留在背包上方安全区负坐标内，实际: ${JSON.stringify(result.parked)}`
  )

  const bagController = fs.readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(bagController, /startPos\.x >= b\.x && startPos\.x < b\.x \+ b\.width && startPos\.y >= b\.y && startPos\.y < b\.y \+ b\.height/)
  assert.match(bagController, /if \(this\.stashProcess \|\| this\.stashWorkerRunActive \|\| this\.stashWorker\?\.hasActiveRun\?\.\(\)\)/)
})

test('自动入库与批量扫描支持 inventory.region 12x5 浮点网格插值并兼容无 region 旧配置回退', () => {
  const result = runPython(`
import importlib.util, json, os, sys, tempfile, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1. 截屏边界：有 region 时精确截取 (284, 139, 634, 265)，兼容 {x, y, width, height}，无 region 回退 startPos/slotSize
grabbed = []
class FakeShot:
    def __init__(self, w, h):
        self.width = w
        self.height = h
        self.bgra = bytes(w * h * 4)
class FakeScreen:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def grab(self, box):
        grabbed.append(dict(box))
        return FakeShot(box["width"], box["height"])

module.mss_capture_context = lambda: FakeScreen()
module.ensure_scan_vision_dependencies()
module._capture_inventory_grid(311, 171, 54, 55, region={"left": 284, "top": 139, "right": 918, "bottom": 404})
module._capture_inventory_grid(311, 171, 54, 55, region={"x": 284, "y": 139, "width": 634, "height": 265})
module._capture_inventory_grid(311, 171, 54, 55, region=None)

# 2. 统一剪贴板入库按 region 浮点插值计算中心点（消除 12 列整数步长漂移）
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

def run_clipboard_for_inventory(inv_cfg, target_slots):
    clicked = []
    seq = [1]
    clip = [""]
    items = [
        "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 1/20\\n--------",
        "Item Class: Currency\\nRarity: Currency\\nDivine Orb\\nStack Size: 1/20\\n--------",
    ]
    idx = [-1]
    class Keyboard:
        def press(self, key):
            if key == "c":
                idx[0] += 1
                if idx[0] < len(items):
                    clip[0] = items[idx[0]]
                    seq[0] += 1
        def release(self, _k): pass
    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, _b): clicked.append(tuple(self.position))
        def release(self, _b): pass
    module.Key = FakeKey
    module.Button = FakeButton
    module.keyboard = types.SimpleNamespace(Controller=Keyboard)
    module.mouse = types.SimpleNamespace(Controller=Mouse)
    module.clipboard_sequence_number = lambda: seq[0]
    module.pyperclip = types.SimpleNamespace(paste=lambda: clip[0], copy=lambda v: clip.__setitem__(0, v))
    module.emit = lambda event, **payload: None
    module.is_running = True
    all_slots = {(c, r) for c in range(12) for r in range(5)}
    module.classify_inventory_empty_slots = lambda _cfg: (
        all_slots - target_slots,
        {"mode": "model", "skippedModelEmpty": len(all_slots - target_slots), "fallbackReason": ""},
    )
    code = module.run_stash({
        "speed_mode": "adaptive",
        "operation_delay_ms": 40,
        "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
        "inventory": {**inv_cfg, "emptySlotThreshold": 60},
    })
    return code, clicked

# 使用 report 中的真实内框 (284, 139)-(918, 404)，故意传入偏移后的 startPos/slotSize (311,171,54x55)
code_region, clicked_region = run_clipboard_for_inventory(
    {"startPos": {"x": 311, "y": 171}, "slotSize": {"w": 54, "h": 55}, "region": {"left": 284, "top": 139, "right": 918, "bottom": 404}},
    {(0, 0), (11, 4)},
)
# 无 region 时回退旧 startPos + col * slotSize
code_legacy, clicked_legacy = run_clipboard_for_inventory(
    {"startPos": {"x": 311, "y": 171}, "slotSize": {"w": 54, "h": 55}},
    {(0, 0), (11, 4)},
)

# 3. run_inventory_scan 与国服左侧额外列 (-1) 均使用 region 浮点插值
scan_moves = []
class ScanController:
    def __init__(self, _cfg): pass
    def move(self, x, y):
        scan_moves.append((x, y))
        return True
    def copy_item_text(self, clear_first=False): return ("empty", "")
    def release_all(self): pass

module.InputController = ScanController
module.pyperclip = types.SimpleNamespace(paste=lambda: "", copy=lambda _v: None)
all_except_corners = {(c, r) for c in range(12) for r in range(5)} - {(0, 0), (11, 4)}
module.classify_inventory_empty_slots = lambda _cfg: (all_except_corners, {"mode": "model", "skippedModelEmpty": len(all_except_corners), "fallbackReason": ""})
module.is_running = True
scan_code = module.run_inventory_scan({
    "inventory": {"startPos": {"x": 311, "y": 171}, "slotSize": {"w": 54, "h": 55}, "region": {"left": 284, "top": 139, "right": 918, "bottom": 404}}
})

grid_with_region = module._resolve_inventory_grid({"region": {"left": 284, "top": 139, "right": 918, "bottom": 404}})
extra_col_center = module._compute_inventory_slot_center(grid_with_region, -1, 0)

print(json.dumps({
    "grabbed": grabbed,
    "codeRegion": code_region,
    "clickedRegion": clicked_region,
    "codeLegacy": code_legacy,
    "clickedLegacy": clicked_legacy,
    "scanCode": scan_code,
    "scanMoves": scan_moves,
    "extraColCenter": list(extra_col_center),
}))
`)
  assert.deepEqual(result.grabbed[0], { left: 284, top: 139, width: 634, height: 265 })
  assert.deepEqual(result.grabbed[1], { left: 284, top: 139, width: 634, height: 265 })
  assert.deepEqual(result.grabbed[2], { left: 284, top: 144, width: 648, height: 275 })

  assert.equal(result.codeRegion, 0)
  // (0,0): round(284 + 0.5*634/12)=310, round(139 + 0.5*265/5)=166
  // (11,4): round(284 + 11.5*634/12)=892, round(139 + 4.5*265/5)=378
  assert.deepEqual(result.clickedRegion, [[310, 166], [892, 378]])

  assert.equal(result.codeLegacy, 0)
  // 无 region 回退：311 + 11*54 = 905, 171 + 4*55 = 391
  assert.deepEqual(result.clickedLegacy, [[311, 171], [905, 391]])

  assert.equal(result.scanCode, 0)
  assert.deepEqual(result.scanMoves, [[310, 166], [892, 378]])
  // 左侧额外列 (-1, 0): round(284 - 0.5*634/12)=258, y=166
  assert.deepEqual(result.extraColCenter, [258, 166])
})

test('首轮空格预筛保持 0.98 严格高阈值跳过确定空格，未达阈值的格子经统一剪贴板确认不漏存真实物品', () => {
  const result = runPython(`
import importlib.util, json, os, sys, tempfile, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

weights_file = tempfile.NamedTemporaryFile(suffix=".npz", delete=False)
weights_file.write(b"fake")
weights_file.close()

try:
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

    seen_thresholds = []
    class FakeClassifier:
        version = "test-v2"
        def predict_proba(self, images):
            probs = module.np.zeros((len(images), 3), dtype=module.np.float32)
            probs[:, 2] = 0.995
            probs[:, 1] = 0.004
            probs[:, 0] = 0.001
            probs[0] = [0.998, 0.001, 0.001]  # (0,0) 物品
            probs[1] = [0.02, 0.07, 0.91]     # (0,1) 轻度抖动空格（<0.98，走剪贴板确认不盲跳）
            probs[2] = [0.998, 0.001, 0.001]  # (0,2) 物品
            return probs

    orig_classify = module.classify_inventory_empty_slots
    def wrapped_classify(cfg):
        seen_thresholds.append((cfg.get("emptySlotModel") or {}).get("threshold"))
        return orig_classify(
            cfg,
            capture_image=lambda *args, **kwargs: module.np.zeros((265, 634, 3), dtype=module.np.uint8),
            classifier_factory=lambda _p: FakeClassifier(),
        )
    module.classify_inventory_empty_slots = wrapped_classify

    slot_texts = {
        (100, 100): "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 1/20\\n--------",
        (100, 180): "Item Class: Currency\\nRarity: Currency\\nDivine Orb\\nStack Size: 1/20\\n--------",
    }
    clicked = []
    emitted = []
    seq = [1]
    clip = [""]
    class Keyboard:
        def press(self, k):
            if k == "c":
                text = slot_texts.get(tuple(mouse_inst.position), "")
                if text:
                    clip[0] = text
                    seq[0] += 1
        def release(self, _k): pass
    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, _b): clicked.append(tuple(self.position))
        def release(self, _b): pass
    mouse_inst = Mouse()
    module.Key = FakeKey
    module.Button = FakeButton
    module.keyboard = types.SimpleNamespace(Controller=Keyboard)
    module.mouse = types.SimpleNamespace(Controller=lambda: mouse_inst)
    module.clipboard_sequence_number = lambda: seq[0]
    module.pyperclip = types.SimpleNamespace(paste=lambda: clip[0], copy=lambda v: clip.__setitem__(0, v))
    module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
    module.is_running = True

    code = module.run_stash({
        "speed_mode": "adaptive",
        "operation_delay_ms": 40,
        "emptySlotModel": {"weightsPath": weights_file.name, "threshold": 0.98},
        "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 40, "h": 40}, "emptySlotThreshold": 60},
    })
    completed = next(e for e in emitted if e["event"] == "stash-completed")
    print(json.dumps({
        "code": code,
        "seenThresholds": seen_thresholds,
        "clicked": clicked,
        "stashedSlots": completed.get("stashedSlots"),
    }))
finally:
    os.unlink(weights_file.name)
`)
  assert.equal(result.code, 0)
  assert.deepEqual(result.seenThresholds, [0.98])
  assert.deepEqual(result.clicked, [[100, 100], [100, 180]])
  assert.equal(result.stashedSlots, 2)
})

test('光标安全停靠优先停在原生背包上方偏右安全区，避开左侧扩充背包与原生背包，并在上方空间不足时安全回退', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.time.sleep = lambda _s: None
module.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)

# 1. 典型 1440p 原生背包 region=(284, 139, 918, 404)
pos_normal = module.compute_inventory_park_position(310, 165, 53, 53, region={"left": 284, "top": 139, "right": 918, "bottom": 404})

# 2. 顶部空间不足（top=0）安全回退到背包下方偏右，仍绝不落入原生背包或左侧扩充背包
pos_top_tight = module.compute_inventory_park_position(500, 20, 40, 40, region={"left": 480, "top": 0, "right": 960, "bottom": 200})

# 3. 左侧副屏负坐标保留在同一副屏内且位于背包上方
pos_left_monitor = module.compute_inventory_park_position(-1200, 300, 40, 40)

# 4. 当光标悬停在国服左侧 2 列扩充背包上时主动移至上方安全区；已在安全区时不再多余移动
moves = []
class FakeNative:
    def __init__(self, pos): self._pos = pos
    def get_cursor_pos(self): return self._pos
    def nudge_mouse_hover(self): pass
class FakeCtrl:
    def __init__(self, pos): self._native_input = FakeNative(pos)
    def move(self, x, y, delay_seconds=0.0): moves.append((x, y))

region = {"left": 284, "top": 139, "right": 918, "bottom": 404}
moved_from_extra = module._park_cursor_outside_inventory(310, 165, 53, 53, FakeCtrl((240, 170)), region=region)
moved_from_safe = module._park_cursor_outside_inventory(310, 165, 53, 53, FakeCtrl(pos_normal), region=region)

print(json.dumps({
    "normal": list(pos_normal),
    "topTight": list(pos_top_tight),
    "leftMonitor": list(pos_left_monitor),
    "movedFromExtra": moved_from_extra,
    "movedFromSafe": moved_from_safe,
    "moves": moves,
}))
`)
  assert.ok(result.normal[0] >= 800 && result.normal[0] <= 918, `应停在背包偏右安全区: ${result.normal}`)
  assert.ok(result.normal[1] <= 115, `应停在背包顶边上方安全距离外: ${result.normal}`)

  assert.ok(result.topTight[0] >= 900 && result.topTight[0] <= 960, `回退应停在背包偏右水平范围: ${result.topTight}`)
  assert.ok(result.topTight[1] >= 224, `顶部空间不足时应回退到背包下方安全区: ${result.topTight}`)

  assert.ok(result.leftMonitor[0] >= -1220 && result.leftMonitor[0] <= -740 && result.leftMonitor[1] < 260)

  assert.equal(result.movedFromExtra, true)
  assert.equal(result.movedFromSafe, false)
  assert.deepEqual(result.moves, [result.normal])
})

test('sessionController 各入口完整透传 inventory.region 并规范化 {x,y,width,height} 格式', async () => {
  const {
    BagRuntimeController,
    buildBagRuntimeConfigPayload,
    resolveNormalizedInventoryRegion
  } = await import('../electron/modules/bag/sessionController.js')

  assert.deepEqual(
    resolveNormalizedInventoryRegion({ left: 284, top: 139, right: 918, bottom: 404 }),
    { left: 284, top: 139, right: 918, bottom: 404 }
  )
  assert.deepEqual(
    resolveNormalizedInventoryRegion({ x: 284, y: 139, width: 634, height: 265 }),
    { left: 284, top: 139, right: 918, bottom: 404 }
  )
  assert.equal(resolveNormalizedInventoryRegion({ left: 100, top: 100, right: 100, bottom: 200 }), null)

  const runtimeWithRegion = buildBagRuntimeConfigPayload({
    moduleEnabled: true,
    inventory: {
      startPos: { x: 310, y: 165 },
      slotSize: { w: 53, h: 53 },
      region: { x: 284, y: 139, width: 634, height: 265 }
    }
  })
  assert.deepEqual(runtimeWithRegion.inventory.region, { left: 284, top: 139, right: 918, bottom: 404 })

  const runtimeInvalidRegion = buildBagRuntimeConfigPayload({
    moduleEnabled: true,
    inventory: {
      startPos: { x: 310, y: 165 },
      slotSize: { w: 53, h: 53 },
      region: { left: 0, top: 0, right: 0, bottom: 0 }
    }
  })
  assert.equal('region' in runtimeInvalidRegion.inventory, false)

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-scan-region-'))
  try {
    const writtenConfigs = []
    const controller = new BagRuntimeController({
      app: { isPackaged: false, getPath: () => tempDir, getAppPath: () => process.cwd() },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
      screen: { getAllDisplays: () => [] }
    })
    controller.bindDependencies({
      window: {
        getMainWindow: () => null,
        minimizeMainWindowForAutomation: async () => true,
        activateGameWindow: async () => ({ success: true }),
        describeGameActivationFailure: (code) => String(code || ''),
        restoreMainWindowToForeground: async () => true
      },
      shared: {
        automationLock: { acquire: () => ({ success: true }), release: () => {} }
      }
    })
    controller.spawnPython = async (_python, _mode, configPath) => {
      writtenConfigs.push(JSON.parse(fs.readFileSync(configPath, 'utf8')))
      const child = createFakeWorkerChild(4100 + writtenConfigs.length)
      setImmediate(() => {
        child.stdout.write('EVENT {"event":"inventory-scan-completed","snapshot":{"items":[]}}\n')
        child.emit('close', 0)
      })
      return child
    }

    const fileWatcher = { getFilePaths: () => ({ tempDir }) }
    const withRegionRes = await controller.startBatchInventoryScan({}, fileWatcher, {
      inventory: {
        startPos: { x: 311, y: 171 },
        slotSize: { w: 54, h: 55 },
        region: { left: 284, top: 139, right: 918, bottom: 404 }
      }
    })
    assert.equal(withRegionRes.success, true)
    assert.deepEqual(writtenConfigs[0].inventory.region, { left: 284, top: 139, right: 918, bottom: 404 })

    const regionOnlyRes = await controller.startBatchInventoryScan({}, fileWatcher, {
      inventory: {
        region: { x: 284, y: 139, width: 634, height: 265 }
      }
    })
    assert.equal(regionOnlyRes.success, true)
    assert.deepEqual(writtenConfigs[1].inventory.region, { left: 284, top: 139, right: 918, bottom: 404 })
    assert.ok(writtenConfigs[1].inventory.slotSize.w > 0 && writtenConfigs[1].inventory.slotSize.h > 0)

    const legacyRes = await controller.startBatchInventoryScan({}, fileWatcher, {
      inventory: {
        startPos: { x: 311, y: 171 },
        slotSize: { w: 54, h: 55 }
      }
    })
    assert.equal(legacyRes.success, true)
    assert.equal('region' in writtenConfigs[2].inventory, false)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('回归简洁初始状态：开启地图追踪即默认自动统计收益，入库页无通道降级条且删除 lootTrackingToggle', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-loot-default-'))
  const repository = new MapTrackerRepository(root)
  const tracker = new MapTrackerService({ repository, activePersistIntervalMs: 0 })
  t.after(async () => {
    await tracker.shutdown({ normal: false })
    fs.rmSync(root, { recursive: true, force: true })
  })
  await tracker.initialize()
  await tracker.updateSettings({ enabled: true })
  assert.equal(tracker.snapshot().settings.enhancements.loot, true)
  assert.equal(tracker.isStashCollectionActive(), true)

  // 关闭地图追踪后自动停止收益采集
  await tracker.updateSettings({ enabled: false })
  assert.equal(tracker.isStashCollectionActive(), false)

  // BagView.vue 契约：不展示入库通道降级条，也不包含自动入库收益统计或直点相关文案
  const bagViewSource = fs.readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(bagViewSource, /resolveBagStashChannelStatus|data-testid="bag-stash-channel"|stashChannelStatus|极速直点|剪贴板识别|自动入库收益统计/)
  assert.equal(fs.existsSync(new URL('../src/domains/mapTracker/lootTrackingToggle.js', import.meta.url)), false)
})
