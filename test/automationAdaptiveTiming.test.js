import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_TIMING_MODE,
  FIXED_TIMING,
  MANUAL_OVERRIDE_TIMING_KEYS,
  OPERATION_DELAY,
  OPERATION_TIMING_VERSION,
  TIMING_MODES,
  hasCustomTimingOverrides,
  migrateAutomationTiming,
  migrateOperationDelay,
  migrateTimingMode,
  normalizeAutomationTiming,
  normalizeTimingMode,
  pythonAutomationTiming
} from '../shared/operationDelay.js'
import { SHARED_SETTINGS_FIELDS, serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { AutomationSpeedProfileService } from '../electron/modules/automation/speedProfileService.js'
import { buildCraftingRuntimeConfig, buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { detectExistingUserProfile } from '../src/domains/onboarding/onboardingModel.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bundledPython = path.join(projectRoot, '.runtime', 'python-runtime', 'python.exe')
const pythonExe = process.env.POE_TEST_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : 'python')

function runPython(code) {
  const result = spawnSync(pythonExe, ['-c', code], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

test('全局时序模式迁移：默认新装与未改动老用户进入自动适配，自定义老用户无损迁移为手动固定', () => {
  assert.equal(OPERATION_TIMING_VERSION, 4)
  assert.deepEqual(TIMING_MODES, ['auto', 'manual'])
  assert.equal(DEFAULT_TIMING_MODE, 'auto')
  assert.equal(normalizeTimingMode(undefined), 'auto')
  assert.equal(normalizeTimingMode('manual'), 'manual')
  assert.equal(normalizeTimingMode('invalid'), 'auto')

  // 新装
  const fresh = migrateAutomationTiming({}, {})
  assert.equal(fresh.timingMode, 'auto')
  assert.equal(fresh.operationDelayMs, OPERATION_DELAY.default)
  assert.deepEqual(fresh.fixedTiming, FIXED_TIMING.defaults)

  // v2 旧默认 80ms -> 迁移为 40ms + auto
  const v2Default = migrateAutomationTiming({ operationDelayMs: 80, operationTimingVersion: 2 }, {})
  assert.equal(v2Default.operationDelayMs, 40)
  assert.equal(v2Default.timingMode, 'auto')

  // v3 未改动默认 -> 迁移为 auto
  const v3Default = migrateAutomationTiming({
    operationDelayMs: 40,
    operationTimingVersion: 3,
    fixedTiming: { ...FIXED_TIMING.defaults }
  }, {})
  assert.equal(v3Default.timingMode, 'auto')
  assert.equal(v3Default.operationDelayMs, 40)
  assert.equal(v3Default.migrated, true)

  // v3 老用户把 operationDelayMs 自定义为 80ms -> 保留 80ms 且迁入 manual，不静默覆盖
  const v3Custom80 = migrateAutomationTiming({
    operationDelayMs: 80,
    operationTimingVersion: 3,
    fixedTiming: { ...FIXED_TIMING.defaults }
  }, {})
  assert.equal(migrateOperationDelay({ operationDelayMs: 80, operationTimingVersion: 3 }), 80)
  assert.equal(v3Custom80.operationDelayMs, 80)
  assert.equal(v3Custom80.timingMode, 'manual')

  // v3 老用户仅调大了按键保持 -> 保留原值且迁入 manual
  const v3CustomKeyHold = migrateAutomationTiming({
    operationDelayMs: 40,
    operationTimingVersion: 3,
    fixedTiming: { ...FIXED_TIMING.defaults, keyHoldMs: 25 }
  }, {})
  assert.equal(v3CustomKeyHold.timingMode, 'manual')
  assert.equal(v3CustomKeyHold.fixedTiming.keyHoldMs, 25)
  assert.equal(hasCustomTimingOverrides({ operationDelayMs: 40, operationTimingVersion: 3, fixedTiming: { keyHoldMs: 25 } }), true)

  // v3 老用户曾在背包切到 fixed -> 迁入 manual
  const v3BagFixed = migrateAutomationTiming({
    operationDelayMs: 40,
    operationTimingVersion: 3
  }, { speedMode: 'fixed' })
  assert.equal(v3BagFixed.timingMode, 'manual')

  // v4 已迁移用户显式选 auto（即使高级区曾填过其他数值）-> 尊重 auto
  const v4Auto = migrateAutomationTiming({
    operationTimingVersion: 4,
    timingMode: 'auto',
    operationDelayMs: 90,
    fixedTiming: { keyHoldMs: 25 }
  }, {})
  assert.equal(v4Auto.timingMode, 'auto')
  assert.equal(v4Auto.operationDelayMs, 90)
  assert.equal(v4Auto.migrated, false)
  assert.equal(migrateTimingMode({ operationTimingVersion: 4, timingMode: 'auto', operationDelayMs: 90 }), 'auto')
})

test('跨服共享字段、国际服 IPC 放行、老用户识别与高级手工字段白名单同步一致', () => {
  assert.ok(SHARED_SETTINGS_FIELDS.includes('timingMode'))
  assert.ok(SHARED_SETTINGS_FIELDS.includes('operationDelayMs'))
  assert.ok(SHARED_SETTINGS_FIELDS.includes('operationTimingVersion'))
  assert.ok(SHARED_SETTINGS_FIELDS.includes('fixedTiming'))

  for (const serverId of ['cn', 'international']) {
    const ctx = serverContext(serverId)
    assert.equal(serverChannelFailure(ctx, 'automation-timing-update'), null)
    assert.equal(serverChannelFailure(ctx, 'automation-speed-profile-get'), null)
    assert.equal(serverChannelFailure(ctx, 'automation-speed-profile-reset'), null)
  }

  // 高级手动参数白名单排除已失效/误导的三项
  assert.deepEqual(MANUAL_OVERRIDE_TIMING_KEYS, [
    'modifierSettleMs',
    'keyHoldMs',
    'buttonHoldMs',
    'releaseSettleMs',
    'stashSettleMs'
  ])
  for (const removed of ['clipboardConfirmMs', 'stashTabSettleMs', 'patchVerifyMs']) {
    assert.equal(MANUAL_OVERRIDE_TIMING_KEYS.includes(removed), false)
  }

  // onboarding 老用户识别兼容 timingMode / operationTimingVersion / operationDelayMs
  const makeStorage = (settingsObj) => ({
    getItem: (key) => (key === 'settings' ? JSON.stringify(settingsObj) : null)
  })
  assert.equal(detectExistingUserProfile(makeStorage({ timingMode: 'auto' })), true)
  assert.equal(detectExistingUserProfile(makeStorage({ operationTimingVersion: 4 })), true)
  assert.equal(detectExistingUserProfile(makeStorage({ operationDelayMs: 40 })), true)
})

test('AutomationSpeedProfileService 统一读写/重置/广播并透传至做装与洗图配置', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automation-speed-profile-'))
  try {
    const broadcasts = []
    const service = new AutomationSpeedProfileService({
      filePath: path.join(dir, 'bag-speed-profiles.json'),
      screenApi: {
        getAllDisplays: () => [{
          id: 1,
          scaleFactor: 1.5,
          bounds: { x: 0, y: 0, width: 2560, height: 1440 },
          size: { width: 2560, height: 1440 }
        }],
        dipToScreenPoint: (p) => ({ x: Math.round(p.x * 1.5), y: Math.round(p.y * 1.5) })
      },
      interfaceDetection: {
        getState: () => ({ gameBounds: { width: 3840, height: 2160, dpi: 144 } })
      },
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (channel, payload) => broadcasts.push({ channel, payload })
        }
      })
    })

    const initial = service.getSnapshot()
    assert.equal(initial.profile, null)
    assert.match(initial.environmentKey, /^[0-9a-f]{16}$/)

    const updated = service.record({ convergedMoveDelayMs: 14, p95CopyMs: 7, slotCount: 12 })
    assert.equal(updated.profile.stableMoveDelayMs, 14)
    assert.equal(updated.profile.emaCopyMs, 7)
    assert.equal(broadcasts.length, 1)
    assert.equal(broadcasts[0].channel, 'automation-speed-profile-updated')

    const craftCfg = buildCraftingRuntimeConfig({
      serverId: 'international',
      globalShortcuts: { end: 'Alt+3' },
      timingMode: 'auto',
      operationDelayMs: 40,
      adaptiveProfile: updated.profile,
      environmentKey: updated.environmentKey
    })
    assert.equal(craftCfg.timing.timingMode, 'auto')
    assert.equal(craftCfg.timing.environmentKey, updated.environmentKey)
    assert.equal(craftCfg.timing.adaptiveProfile.stableMoveDelayMs, 14)
    assert.equal(craftCfg.stashTabSelection.automation_timing_mode, 'auto')
    assert.equal(craftCfg.stashTabSelection.adaptive_profile.stableMoveDelayMs, 14)

    const mapCfg = buildMapRollingRuntimeConfig({
      serverId: 'cn',
      globalShortcuts: { end: 'Alt+3' },
      timingMode: 'manual',
      operationDelayMs: 65,
      adaptiveProfile: updated.profile,
      environmentKey: updated.environmentKey
    })
    assert.equal(mapCfg.timing.timingMode, 'manual')
    assert.equal(mapCfg.stashTabSelection.automation_timing_mode, 'manual')

    const resetSnap = service.reset()
    assert.equal(resetSnap.profile, null)
    assert.equal(service.getSnapshot().profile, null)
    assert.equal(broadcasts.length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Python 共享自适应控制器支持 AIMD 探底收敛、异常退避、低配安全脉宽放宽与事件驱动剪贴板/画面轮询', () => {
  const result = runPython(`
import json, sys
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

ctrl = common.AdaptiveHoverController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 20, "emaCopyMs": 8},
    min_move_delay_ms=10.0,
    stable_streak_step=4,
    conservative_physical=True,
)
start_delay = round(ctrl.move_delay_ms, 2)
phys_before = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]

# 连续 4 次稳定复制 -> 加法递减探底
for _ in range(4):
    ctrl.record_copy_success(6.0)
after_converge = round(ctrl.move_delay_ms, 2)

# 触发异常 -> 乘法抬升 + 物理脉宽放宽回安全值
after_backoff = round(ctrl.record_anomaly("timeout"), 2)
phys_after = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]

# 事件驱动剪贴板确认：第 2 次轮询序列号即变化，无需等满 timeout
seq_calls = {"n": 0}
sleeps = []
clock = {"t": 0.0}
def fake_seq():
    seq_calls["n"] += 1
    return 10 if seq_calls["n"] < 2 else 11
def fake_sleep(s):
    sleeps.append(s)
    clock["t"] += s
class FakeClip:
    @staticmethod
    def paste():
        return "Item Class: Rings\\nRarity: Rare\\nTest Ring"

copied = common.wait_for_clipboard_sequence_change(
    10, "", FakeClip, get_seq_fn=fake_seq, timeout_seconds=0.2,
    poll_step_seconds=0.0015, adaptive_controller=ctrl,
    sleep_fn=fake_sleep, clock_fn=lambda: clock["t"]
)

# 短步进画面变化确认：第 2 次检查变化即刻返回
frame_calls = {"n": 0}
frame_sleeps = []
frame_clock = {"t": 0.0}
def fake_frame_changed():
    frame_calls["n"] += 1
    return frame_calls["n"] >= 2
def fake_frame_sleep(s):
    frame_sleeps.append(s)
    frame_clock["t"] += s

frame_ok = common.wait_for_frame_change_poll(
    fake_frame_changed, timeout_seconds=0.18, poll_step_seconds=0.015,
    initial_wait_seconds=0.015, sleep_fn=fake_frame_sleep, clock_fn=lambda: frame_clock["t"]
)

print(json.dumps({
    "start_delay": start_delay,
    "after_converge": after_converge,
    "after_backoff": after_backoff,
    "phys_before": phys_before,
    "phys_after": phys_after,
    "copied_ok": "Test Ring" in (copied or ""),
    "clipboard_total_sleep_ms": round(sum(sleeps) * 1000, 2),
    "frame_ok": frame_ok,
    "frame_total_sleep_ms": round(sum(frame_sleeps) * 1000, 2),
    "summary": ctrl.summary("env-abc", slot_count=5),
}))
`)

  assert.equal(result.start_delay, 23) // 20 * 1.15
  assert.ok(result.after_converge < result.start_delay)
  assert.ok(result.after_backoff > result.after_converge)
  assert.deepEqual(result.phys_before, [20, 15, 15, 10])
  assert.deepEqual(result.phys_after, [25, 24, 24, 20])
  assert.equal(result.copied_ok, true)
  assert.ok(result.clipboard_total_sleep_ms < 20, '事件驱动剪贴板应提前返回而非等满 200ms')
  assert.equal(result.frame_ok, true)
  assert.ok(result.frame_total_sleep_ms <= 45, '画面变化轮询应提前返回而非等满 180ms')
  assert.equal(result.summary.environmentKey, 'env-abc')
  assert.equal(result.summary.anomalyCount, 1)
})

test('各 Python 模块读取路径与独立通货 RTT 保护（含国际服加严上限、零值自定义不被覆盖）', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.path.insert(0, "src/assets/scripts")

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

# 1. 制作脚本：auto 模式启用悬停自适应，且国际服通货 RTT 保护独立单调上升
craft = load("craft_mod", "src/assets/scripts/crafting_template.py")
craft.apply_runtime_config({
    "serverId": "international",
    "language": "en",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "fixedTiming": {"modifierSettleMs": 20, "keyHoldMs": 15, "buttonHoldMs": 15, "releaseSettleMs": 10},
        "adaptiveProfile": {"stableMoveDelayMs": 28, "emaCopyMs": 7},
        "environmentKey": "env-intl",
    },
})
craft._post_currency_settle_seconds = None
intl_base = round(craft.current_post_currency_settle_seconds() * 1000)
hover_before_streak = round(craft._adaptive_hover_controller.move_delay_ms, 1)
# 悬停连胜探底不得降低通货 RTT 生效等待
for _ in range(10):
    craft._adaptive_hover_controller.record_copy_success(5.0)
hover_after_streak = round(craft._adaptive_hover_controller.move_delay_ms, 1)
intl_after_hover_streak = round(craft.current_post_currency_settle_seconds() * 1000)
# 过期复制触发单调抬升，且同时触发悬停退避
intl_after_stale = round(craft.record_stale_copy_recheck_update() * 1000)
hover_after_stale = round(craft._adaptive_hover_controller.move_delay_ms, 1)

# 切到 manual 模式时关闭自适应控制器
craft.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "manual", "operationDelayMs": 75, "fixedTiming": {}},
})
craft_manual_disabled = craft._adaptive_hover_controller is None and round(craft.mouse_move_delay * 1000) == 75

# 2. 洗图脚本：auto 模式加载画像 + 国际服通货 RTT 独立保护
map_mod = load("map_mod", "src/assets/scripts/map_rolling_template.py")
map_mod.apply_runtime_config({
    "serverId": "international",
    "language": "en",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "adaptiveProfile": {"stableMoveDelayMs": 14, "emaCopyMs": 6},
    },
})
map_mod._post_currency_settle_seconds = None
map_auto_move = round(map_mod._adaptive_hover_controller.move_delay_ms, 1)
map_intl_settle = round(map_mod.current_post_currency_settle_seconds() * 1000)

# 3. 混沌配方：auto 与 manual 分流
chaos = load("chaos_mod", "src/assets/scripts/chaos_recipe_pick_template.py")
chaos.mouse = types.SimpleNamespace(Controller=lambda: object())
chaos.keyboard = types.SimpleNamespace(Controller=lambda: object())
c_auto = chaos.InputController({
    "automation_timing_mode": "auto",
    "operation_delay_ms": 40,
    "adaptive_profile": {"stableMoveDelayMs": 12, "emaCopyMs": 5},
})
c_manual = chaos.InputController({
    "automation_timing_mode": "manual",
    "operation_delay_ms": 65,
})

# 4. 战斗辅助：auto 保持安全物理脉宽（不低于 15/15/10ms），manual 严格尊重用户值
combat = load("combat_mod", "src/assets/scripts/combat_assist_template.py")
combat.apply_input_timing({
    "automation_timing_mode": "auto",
    "operation_delay_ms": 40,
    "fixed_timing": {"key_hold_ms": 5, "button_hold_ms": 5, "release_settle_ms": 2},
    "adaptive_profile": {"stableMoveDelayMs": 12},
})
combat_auto = [round(combat.OPERATION_DELAY_SECONDS * 1000, 1), round(combat.KEY_HOLD_SECONDS * 1000, 1), round(combat.BUTTON_HOLD_SECONDS * 1000, 1), round(combat.RELEASE_SETTLE_SECONDS * 1000, 1)]
combat.apply_input_timing({
    "automation_timing_mode": "manual",
    "operation_delay_ms": 55,
    "fixed_timing": {"key_hold_ms": 22, "button_hold_ms": 18, "release_settle_ms": 12},
})
combat_manual = [round(combat.OPERATION_DELAY_SECONDS * 1000, 1), round(combat.KEY_HOLD_SECONDS * 1000, 1), round(combat.BUTTON_HOLD_SECONDS * 1000, 1), round(combat.RELEASE_SETTLE_SECONDS * 1000, 1)]

# 5. 仓库页签选择：auto 启用帧变化短步进轮询
selector_mod = load("selector_mod", "src/assets/scripts/stash_tab_selector.py")
sel = selector_mod.StashTabSelector({
    "rootRegion": {"x": 0, "y": 0, "width": 100, "height": 100},
    "automation_timing_mode": "auto",
    "operation_delay_ms": 40,
    "adaptive_profile": {"stableMoveDelayMs": 14},
    "fixed_timing": {"button_hold_ms": 15, "release_settle_ms": 10, "stash_tab_settle_ms": 10},
})

print(json.dumps({
    "intl_base": intl_base,
    "hover_before_streak": hover_before_streak,
    "hover_after_streak": hover_after_streak,
    "intl_after_hover_streak": intl_after_hover_streak,
    "intl_after_stale": intl_after_stale,
    "hover_after_stale": hover_after_stale,
    "craft_manual_disabled": craft_manual_disabled,
    "map_auto_move": map_auto_move,
    "map_intl_settle": map_intl_settle,
    "chaos_auto_enabled": c_auto.adaptive is not None,
    "chaos_manual_delay": round(c_manual.delay * 1000),
    "combat_auto": combat_auto,
    "combat_manual": combat_manual,
    "selector_auto_move": round(sel.operation_delay * 1000, 1),
}))
`)

  assert.equal(result.intl_base, 110)
  assert.ok(result.hover_after_streak < result.hover_before_streak && result.hover_after_streak >= 22)
  assert.equal(result.intl_after_hover_streak, 110, '悬停探底不得降低通货 RTT 生效等待')
  assert.equal(result.intl_after_stale, 140)
  assert.ok(result.hover_after_stale > result.hover_after_streak)
  assert.equal(result.craft_manual_disabled, true)
  assert.equal(result.map_auto_move, 22) // 14 * 1.15=16.1ms 受洗图单帧安全底线 22ms 钳位保护
  assert.equal(result.map_intl_settle, 110)
  assert.equal(result.chaos_auto_enabled, true)
  assert.equal(result.chaos_manual_delay, 65)
  assert.deepEqual(result.combat_auto, [13.8, 15, 15, 10])
  assert.deepEqual(result.combat_manual, [55, 22, 18, 12])
  assert.equal(result.selector_auto_move, 16.1)
})

test('P0-1 回归与异常不得静默吞掉：仓库取件/君锋镇在 auto 模式下真实调用链通过，编程 TypeError 必须上抛', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

bag = load("bag_auto_stash_p0", "src/assets/scripts/bag_auto_stash_template.py")
bag.is_running = True
bag.is_game_foreground = lambda: True

seq_state = {"seq": 100, "clip": ""}
class FakeClip:
    @staticmethod
    def copy(val):
        seq_state["clip"] = val
        seq_state["seq"] += 1
    @staticmethod
    def paste():
        return seq_state["clip"]

bag.pyperclip = FakeClip
bag.clipboard_sequence_number = lambda: seq_state["seq"]
bag.time.sleep = lambda _s: None

ctrl = bag.InputController({"operation_delay_ms": 40})
ctrl._initialized = True
ctrl.release_all = lambda: None
ctrl.begin_ctrl = lambda: True
ctrl.click_with_ctrl = lambda: True

# 模拟第一次复制得到物品，取件后原地确认变为空（无响应 -> empty）
copy_phase = {"step": 0}
def fake_send_copy(_ctrl_held=False):
    copy_phase["step"] += 1
    if copy_phase["step"] == 1:
        seq_state["clip"] = "Item Class: Rings\\nRarity: Rare\\nTest Ring"
        seq_state["seq"] += 1
    else:
        # 物品已被 Ctrl+Click 取走，清空后无新响应
        pass
    return True
ctrl._send_copy = fake_send_copy

# 挂上与 junfeng_highlight_pickup 完全一致的 AdaptiveHoverController
ctrl.adaptive_controller = common.AdaptiveHoverController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    min_move_delay_ms=8.0,
    conservative_physical=True,
)

# 1. 复现原 P0-1：slot_expected_non_empty=True 调用 copy_item_text 必须成功返回 copied
status_before, text_before = ctrl.copy_item_text(slot_expected_non_empty=True)
# 2. 真实执行 transfer_pickup_item（含 clear_first=True + slot_expected_non_empty）
picked_ok, picked_reason = bag.transfer_pickup_item(ctrl)

# 3. 异常不得静默吞掉：若 adaptive_controller 接口契约损坏抛 TypeError，必须原样上抛而非吞成 unreadable
class BrokenAdaptive:
    def clipboard_timeout_seconds(self):
        raise TypeError("broken signature")
ctrl.adaptive_controller = BrokenAdaptive()
copy_propagated = False
try:
    ctrl.copy_item_text(slot_expected_non_empty=True)
except TypeError:
    copy_propagated = True

transfer_propagated = False
try:
    bag.transfer_pickup_item(ctrl)
except TypeError:
    transfer_propagated = True

# 4. 校验 P1-3：bag speed_mode 单一真源（automation_timing_mode 优先于遗留 speed_mode）
mode_auto_overrides_fixed = bag.resolve_bag_speed_mode({"speed_mode": "fixed", "automation_timing_mode": "auto"})
mode_manual_overrides_adaptive = bag.resolve_bag_speed_mode({"speed_mode": "adaptive", "automation_timing_mode": "manual"})

print(json.dumps({
    "status_before": status_before,
    "has_ring": "Test Ring" in text_before,
    "picked_ok": picked_ok,
    "picked_reason": picked_reason,
    "copy_propagated": copy_propagated,
    "transfer_propagated": transfer_propagated,
    "mode_auto_overrides_fixed": mode_auto_overrides_fixed,
    "mode_manual_overrides_adaptive": mode_manual_overrides_adaptive,
}))
`)

  assert.equal(result.status_before, 'copied')
  assert.equal(result.has_ring, true)
  assert.equal(result.picked_ok, true)
  assert.equal(result.picked_reason, '')
  assert.equal(result.copy_propagated, true, '底层 TypeError 不得被吞成 unreadable')
  assert.equal(result.transfer_propagated, true, 'transfer_pickup_item 内 TypeError 不得被吞成 transfer-unconfirmed')
  assert.equal(result.mode_auto_overrides_fixed, 'adaptive')
  assert.equal(result.mode_manual_overrides_adaptive, 'fixed')
})

test('P1-1 与 P1-2 回归：洗图重铸+点金动态计算 travel_overlap；制作空格扫描不污染画像；洗图非空格超时触发退避', () => {
  const result = runPython(`
import importlib.util, json, sys
sys.path.insert(0, "src/assets/scripts")

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

# 1. 制作脚本：批量扫描 10 个空格（expected_non_empty=False）不得触发 anomaly 或推高画像
craft = load("craft_p12", "src/assets/scripts/crafting_template.py")
craft.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "auto", "operationDelayMs": 40, "fixedTiming": {}},
})
craft.is_running = True
craft.require_game_foreground = lambda: True
craft.GetClipboardSequenceNumber = lambda: 7
class EmptyClip:
    @staticmethod
    def paste():
        return ""
craft.pyperclip = EmptyClip
craft.wait_for_clipboard_sequence_change = lambda *a, **kw: None
start_craft_delay = craft._adaptive_hover_controller.move_delay_ms
craft._clipboard_copy_expected_non_empty = False
for _ in range(10):
    craft.wait_for_clipboard_change(7, "", 0.01, allow_unchanged_text=True)
after_empty_scans_delay = craft._adaptive_hover_controller.move_delay_ms
after_empty_scans_anomalies = craft._adaptive_hover_controller.anomaly_count

# 真实非空格读取超时 -> 必须触发退避
craft._clipboard_copy_expected_non_empty = True
craft.wait_for_clipboard_change(7, "", 0.01, allow_unchanged_text=False)
after_real_timeout_delay = craft._adaptive_hover_controller.move_delay_ms
after_real_timeout_anomalies = craft._adaptive_hover_controller.anomaly_count

# 2. 洗图脚本：非空格超时触发退避，空格/存仓确认不污染画像
map_mod = load("map_p11", "src/assets/scripts/map_rolling_template.py")
map_mod.apply_runtime_config({
    "serverId": "international",
    "language": "en",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "adaptiveProfile": {"stableMoveDelayMs": 10, "emaCopyMs": 5},
    },
})
map_mod.is_running = True
map_mod.require_game_foreground = lambda: True
map_mod.GetClipboardSequenceNumber = lambda: 9
map_mod.pyperclip = EmptyClip
map_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: None
map_start_delay = map_mod._adaptive_hover_controller.move_delay_ms
map_mod._clipboard_copy_expected_non_empty = False
map_mod.wait_for_clipboard_change(9, "", 0.01, allow_unchanged_text=True)
map_after_empty_anomalies = map_mod._adaptive_hover_controller.anomaly_count
map_mod._clipboard_copy_expected_non_empty = True
map_mod.wait_for_clipboard_change(9, "", 0.01, allow_unchanged_text=False)
map_after_real_anomalies = map_mod._adaptive_hover_controller.anomaly_count
map_after_real_delay = map_mod._adaptive_hover_controller.move_delay_ms

# 3. 复现 P1-1：洗图国际服重铸+点金在 auto 模式下动态计算 travel_overlap，保证实际等待 >= 110ms
map_mod.apply_runtime_config({
    "serverId": "international",
    "language": "en",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "adaptiveProfile": {"stableMoveDelayMs": 10, "emaCopyMs": 5},
    },
})
map_mod._post_currency_settle_seconds = None
map_mod.is_running = True
map_mod.map_config = {
    "targetKind": "atlas",
    "serverId": "international",
    "method": "alchemy",
    "match": {"blacklist": ["Reflect"], "whitelist": [], "mandatoryStats": {}, "optionalStats": {}},
    "currencies": {"scouring": True, "alchemy": True, "chaos": False},
    "vaal": {"enabled": False},
    "exalted": {"enabled": False},
    "chisel": {"enabled": False},
    "stash": {"enabled": False},
    "strategy": "scour_alchemy",
}
map_mod.currency_positions = {"scouring": {"x": 10, "y": 10}, "alchemy": {"x": 20, "y": 20}}
sleeps = []
map_mod.time.sleep = lambda s: sleeps.append(float(s))
map_mod.ensure_currency_available = lambda _c: True
map_mod.apply_currency = lambda _c, _x, _y, wait_after_apply=True: True
read_calls = {"n": 0}
def fake_read(_x, _y, **kw):
    read_calls["n"] += 1
    return {
        "category": "Maps",
        "rarity": "Rare",
        "name": "Clean Map",
        "explicitMods": ["+20% Monster Pack Size"],
        "implicitMods": [],
        "itemQuantity": 90,
        "itemRarity": 40,
        "monsterPackSize": 30,
    }
map_mod.read_current_rolling_target = fake_read
map_mod.check_map_requirements = lambda item: "Reflect" not in (item.get("explicitMods") or [])
map_mod.stash_item = lambda _x, _y: True
map_mod.emit_crafting_operation = lambda *a, **kw: None
initial_bad_map = {
    "category": "Maps",
    "rarity": "稀有",
    "name": "Bad Map",
    "explicitMods": ["Reflect"],
    "implicitMods": [],
    "itemQuantity": 80,
    "itemRarity": 30,
    "monsterPackSize": 25,
}
map_mod.map_config["mode"] = "scour_alchemy"
map_mod.process_single_map(initial_bad_map, 100, 100)
eff_move = map_mod._adaptive_hover_controller.move_delay_seconds()
_, _, eff_btn, eff_rel = map_mod._adaptive_hover_controller.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)
real_travel_ms = round((2 * eff_move + eff_btn + eff_rel) * 1000, 1)
extra_wait_ms = round((sleeps[0] if sleeps else 0.0) * 1000, 1)

print(json.dumps({
    "start_craft_delay": start_craft_delay,
    "after_empty_scans_delay": after_empty_scans_delay,
    "after_empty_scans_anomalies": after_empty_scans_anomalies,
    "after_real_timeout_delay": after_real_timeout_delay,
    "after_real_timeout_anomalies": after_real_timeout_anomalies,
    "map_start_delay": map_start_delay,
    "map_after_empty_anomalies": map_after_empty_anomalies,
    "map_after_real_anomalies": map_after_real_anomalies,
    "map_after_real_delay": map_after_real_delay,
    "real_travel_ms": real_travel_ms,
    "extra_wait_ms": extra_wait_ms,
    "effective_total_ms": round(real_travel_ms + extra_wait_ms, 1),
}))
`)

  assert.equal(result.after_empty_scans_anomalies, 0, '批量扫描空格不得累计异常')
  assert.equal(result.after_empty_scans_delay, result.start_craft_delay, '批量扫描空格不得拉高悬停速度画像')
  assert.equal(result.after_real_timeout_anomalies, 1)
  assert.ok(result.after_real_timeout_delay > result.start_craft_delay)
  assert.equal(result.map_after_empty_anomalies, 0)
  assert.equal(result.map_after_real_anomalies, 1)
  assert.ok(result.map_after_real_delay > result.map_start_delay)
  assert.ok(result.extra_wait_ms >= 50, `国际服 auto 模式重铸+点金应补足真实差额等待（实际 ${result.extra_wait_ms}ms）`)
  assert.ok(result.effective_total_ms >= 109.5, `总生效等待不得低于国际服 110ms 基线（实际 ${result.effective_total_ms}ms）`)
})

test('P1-5 回归：operationDelayMs=0 或空字符串在 auto/manual 下均不得击穿安全下限（含 map_mechanic_roller 实测）', () => {
  const result = runPython(`
import importlib.util, json, sys, threading
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

# 1. AdaptiveHoverController 在 operation_delay_ms=0 时维持 min_floor 与默认起跑值
ctrl = common.AdaptiveHoverController(
    operation_delay_ms=0,
    min_move_delay_ms=15.0,
    default_start_move_delay_ms=24.0,
)

# 2. 真实加载 map_mechanic_roller.py 并构造实例验证 0ms 与 ""（防 60Hz 帧边界竞态误行走安全底线：移位 hover>=65ms / 静止>=36ms, hold>=30ms, park 前 dwell>=50ms / 无 park>=25ms）
spec = importlib.util.spec_from_file_location("mech_mod", "src/assets/scripts/map_mechanic_roller.py")
mech = importlib.util.module_from_spec(spec)
sys.modules["mech_mod"] = mech
spec.loader.exec_module(mech)

base_cfg = {"mechanic": "blight", "rules": {"mode": "any", "targetIds": []}, "hotkey": "Alt+2"}
r_auto_zero = mech.MapMechanicRollerSession({**base_cfg, "automation_timing_mode": "auto", "operation_delay_ms": 0, "fixed_timing": {"button_hold_ms": 0, "release_settle_ms": 0}}, stop_event=threading.Event())
r_auto_empty = mech.MapMechanicRollerSession({**base_cfg, "automation_timing_mode": "auto", "operation_delay_ms": "", "fixed_timing": {"button_hold_ms": "", "release_settle_ms": ""}}, stop_event=threading.Event())
r_auto_fast_profile = mech.MapMechanicRollerSession({**base_cfg, "automation_timing_mode": "auto", "operation_delay_ms": 0, "adaptive_profile": {"stableMoveDelayMs": 10}}, stop_event=threading.Event())
r_manual_zero = mech.MapMechanicRollerSession({**base_cfg, "automation_timing_mode": "manual", "operation_delay_ms": 0, "fixed_timing": {"button_hold_ms": 0, "release_settle_ms": 0}}, stop_event=threading.Event())
m_moved_hover, m_moved_hold, m_park_dwell = r_manual_zero._resolve_click_timings(move_dist_px=100, will_park=True)

print(json.dumps({
    "ctrl_min_ms": ctrl.min_move_delay_ms,
    "ctrl_start_ms": ctrl.move_delay_ms,
    "ctrl_max_ms": ctrl.max_move_delay_ms,
    "mech_auto_zero_ms": round(r_auto_zero.operation_delay_sec * 1000, 1),
    "mech_auto_empty_ms": round(r_auto_empty.operation_delay_sec * 1000, 1),
    "mech_auto_fast_profile_ms": round(r_auto_fast_profile.operation_delay_sec * 1000, 1),
    "mech_manual_zero_ms": round(r_manual_zero.operation_delay_sec * 1000, 1),
    "mech_manual_moved_hover_ms": round(m_moved_hover * 1000, 1),
    "mech_auto_hold_ms": round(r_auto_zero.button_hold_sec * 1000, 1),
    "mech_auto_dwell_ms": round(r_auto_zero.release_settle_sec * 1000, 1),
    "mech_manual_hold_ms": round(r_manual_zero.button_hold_sec * 1000, 1),
    "mech_manual_dwell_ms": round(r_manual_zero.release_settle_sec * 1000, 1),
    "mech_manual_moved_hold_ms": round(m_moved_hold * 1000, 1),
    "mech_manual_park_dwell_ms": round(m_park_dwell * 1000, 1),
}))
`)

  assert.equal(result.ctrl_min_ms, 15)
  assert.equal(result.ctrl_start_ms, 24)
  assert.equal(result.ctrl_max_ms, 120)
  assert.ok(result.mech_auto_zero_ms >= 65, 'auto 模式下 operationDelayMs=0 不得击穿 65ms 移位悬停落稳底线')
  assert.ok(result.mech_auto_empty_ms >= 65, 'auto 模式下空字符串不得抛异常或击穿悬停落稳底线')
  assert.equal(result.mech_auto_fast_profile_ms, 65, 'auto 模式下激进画像也不得击穿 65ms 移位悬停落稳底线')
  assert.equal(result.mech_manual_zero_ms, 36, 'manual 模式下 operationDelayMs=0 不得击穿 36ms 静止悬停落稳底线')
  assert.equal(result.mech_manual_moved_hover_ms, 65, 'manual 模式下发生移位时不得击穿 65ms 移位悬停落稳底线')
  assert.equal(result.mech_auto_hold_ms, 30)
  assert.equal(result.mech_auto_dwell_ms, 50)
  assert.equal(result.mech_manual_hold_ms, 30)
  assert.equal(result.mech_manual_dwell_ms, 25)
  assert.equal(result.mech_manual_moved_hold_ms, 30)
  assert.equal(result.mech_manual_park_dwell_ms, 50)
})

test('P1-6 与 P2-2 回归：混沌配方确认期失焦/急停不得误判取件成功；海图放置排除 UNCHANGED 且失败路径仍上报画像', () => {
  const result = runPython(`
import importlib.util, io, json, sys, types
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

# 1. 混沌配方：auto 模式确认期间失焦 -> 抛出 GameNotForegroundError；急停 -> 返回 USER_STOPPED，绝不误判成功
chaos = load("chaos_p16", "src/assets/scripts/chaos_recipe_pick_template.py")
chaos.time.sleep = lambda _s: None
class DummyKey:
    def press(self, _k): pass
    def release(self, _k): pass
class DummyMouse:
    def press(self, _b): pass
    def release(self, _b): pass
chaos.mouse = types.SimpleNamespace(Controller=lambda: DummyMouse())
chaos.keyboard = types.SimpleNamespace(Controller=lambda: DummyKey())

fg = {"ok": True}
chaos.is_game_foreground = lambda: fg["ok"]
chaos.get_clipboard_sequence_number = lambda: 10

# 1a. 失焦场景
chaos.RUNNING = True
fg["ok"] = True
ctrl_fg = chaos.InputController({"automation_timing_mode": "auto", "operation_delay_ms": 40})
call_idx = {"n": 0}
def fake_wait_fg(*a, **kw):
    call_idx["n"] += 1
    if call_idx["n"] == 1:
        return "Item Class: Rings\\nRare Ring"
    # 点击后确认阶段失焦
    fg["ok"] = False
    return None
chaos.wait_for_clipboard_sequence_change = fake_wait_fg
fg_raised = False
try:
    chaos.transfer_item(ctrl_fg)
except chaos.GameNotForegroundError:
    fg_raised = True

# 1b. 急停场景
chaos.RUNNING = True
fg["ok"] = True
ctrl_stop = chaos.InputController({"automation_timing_mode": "auto", "operation_delay_ms": 40})
call_idx["n"] = 0
def fake_wait_stop(*a, **kw):
    call_idx["n"] += 1
    if call_idx["n"] == 1:
        return "Item Class: Rings\\nRare Ring"
    chaos.RUNNING = False
    return None
chaos.wait_for_clipboard_sequence_change = fake_wait_stop
stop_ok, stop_err = chaos.transfer_item(ctrl_stop)

print(json.dumps({
    "fg_raised": fg_raised,
    "stop_ok": stop_ok,
    "stop_code": stop_err[0] if isinstance(stop_err, tuple) else None,
}))
`)

  assert.equal(result.fg_raised, true, '混沌配方确认期失焦必须抛 GameNotForegroundError 暂停而非误判成功')
  assert.equal(result.stop_ok, false, '混沌配方确认期急停不得误判取件成功')
  assert.equal(result.stop_code, 'USER_STOPPED')
})

test('P1-4 与操作类型隔离：多显示器副屏环境键一致、不同操作类型速度画像互不污染、设置页汇总与全量重置生效', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automation-speed-multi-'))
  try {
    const displays = [
      {
        id: 1,
        scaleFactor: 1.0,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        size: { width: 1920, height: 1080 }
      },
      {
        id: 2,
        scaleFactor: 1.5,
        bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
        size: { width: 2560, height: 1440 }
      }
    ]
    const service = new AutomationSpeedProfileService({
      filePath: path.join(dir, 'bag-speed-profiles.json'),
      screenApi: {
        getAllDisplays: () => displays,
        dipToScreenPoint: (p) => {
          if (p.x >= 1920) {
            return { x: 1920 + Math.round((p.x - 1920) * 1.5), y: Math.round(p.y * 1.5) }
          }
          return { x: p.x, y: p.y }
        }
      },
      interfaceDetection: {
        getState: () => ({ gameBounds: null })
      }
    })

    // 副屏（4K@150%）上做装与入库分别写入不同速度画像
    const craftSnap0 = service.getSnapshot({ operationType: 'crafting', point: { x: 2600, y: 800 } })
    const bagSnap0 = service.getSnapshot({ operationType: 'bag', point: { x: 3000, y: 1200 } })
    assert.notEqual(craftSnap0.environmentKey, bagSnap0.environmentKey, '不同操作类型必须使用隔离环境键')
    assert.equal(craftSnap0.baseEnvironmentKey, bagSnap0.baseEnvironmentKey, '同一副屏基础显示键应一致')

    service.record({ convergedMoveDelayMs: 52, p95CopyMs: 18, slotCount: 6 }, {
      operationType: 'crafting',
      point: { x: 2600, y: 800 }
    })
    service.record({ convergedMoveDelayMs: 11, p95CopyMs: 6, slotCount: 30 }, {
      operationType: 'bag',
      point: { x: 3000, y: 1200 }
    })

    // 互不污染验证
    assert.equal(service.getSnapshot({ operationType: 'bag', point: { x: 3000, y: 1200 } }).profile.stableMoveDelayMs, 11)
    assert.equal(service.getSnapshot({ operationType: 'crafting', point: { x: 2600, y: 800 } }).profile.stableMoveDelayMs, 52)
    assert.equal(service.getSnapshot({ operationType: 'pickup', region: { left: 2200, top: 400, right: 2800, bottom: 1000 } }).profile, null)

    // 设置页无参查询应命中副屏已学画像汇总，不再误报「尚未学习」
    const overview = service.getSnapshot()
    assert.ok(overview.profile, '设置页无参查询应展示副屏已学画像')
    assert.equal(overview.profilesByOperation.bag.stableMoveDelayMs, 11)
    assert.equal(overview.profilesByOperation.crafting.stableMoveDelayMs, 52)
    assert.equal(overview.totalSampleRuns, 2)

    // 设置页无参重置必须清掉副屏与全部操作类型画像
    service.reset()
    assert.equal(service.getSnapshot().profile, null)
    assert.equal(service.getSnapshot({ operationType: 'bag', point: { x: 3000, y: 1200 } }).profile, null)
    assert.equal(service.getSnapshot({ operationType: 'crafting', point: { x: 2600, y: 800 } }).profile, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('工单 7EE99555 回归：manual 自定义延迟模式下剪贴板确认统一走事件驱动轮询（慢机 45ms 必成功、快机 2ms 秒返、失焦/急停即停）', () => {
  const result = runPython(`
import importlib.util, json, sys, time
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

def make_timed_seq_and_clip(delay_s, new_text, base_seq=100, initial_text="old"):
    state = {"t": 0.0, "seq": base_seq, "text": initial_text, "written": False, "sleeps": []}
    def fake_clock():
        return state["t"]
    def fake_sleep(s):
        dt = max(0.0, float(s))
        state["sleeps"].append(dt)
        state["t"] += dt
        if not state["written"] and state["t"] >= delay_s:
            state["written"] = True
            state["seq"] += 1
            state["text"] = new_text
    def fake_seq():
        return state["seq"]
    class Clip:
        @staticmethod
        def paste():
            return state["text"]
        @staticmethod
        def copy(val):
            state["text"] = str(val)
            state["seq"] += 1
    return state, fake_clock, fake_sleep, fake_seq, Clip

def run_wait_case(mod, mode_label, delay_s, expected_non_empty=True, expect_fg_abort=False, expect_stop_abort=False):
    mod.apply_runtime_config({
        "serverId": "cn",
        "language": "zh-CN",
        "timing": {
            "timingMode": "manual",
            "operationDelayMs": 60,
            "fixedTiming": {"clipboardConfirmMs": 10},
        },
    })
    assert mod._adaptive_hover_controller is None, f"{mode_label} manual 应无自适应控制器"
    assert round(mod.CLIPBOARD_RESPONSE_MIN_SECONDS * 1000) == 10
    mod.is_running = True
    mod._clipboard_copy_expected_non_empty = expected_non_empty
    state, fake_clock, fake_sleep, fake_seq, Clip = make_timed_seq_and_clip(delay_s, f"Item Class: Maps\\nRarity: Rare\\n{mode_label}")
    mod.GetClipboardSequenceNumber = fake_seq
    mod.pyperclip = Clip
    fg_calls = {"n": 0}
    def fake_fg():
        fg_calls["n"] += 1
        if expect_fg_abort and fg_calls["n"] >= 3:
            return False
        if expect_stop_abort and fg_calls["n"] >= 3:
            mod.is_running = False
        return True
    mod.require_game_foreground = fake_fg
    orig_wait = mod.wait_for_clipboard_sequence_change
    def wrapped_wait(*args, **kwargs):
        kwargs["clock_fn"] = fake_clock
        kwargs["sleep_fn"] = fake_sleep
        return common.wait_for_clipboard_sequence_change(*args, **kwargs)
    mod.wait_for_clipboard_sequence_change = wrapped_wait
    try:
        got = mod.wait_for_clipboard_change(100, "old", 0.01, allow_unchanged_text=False)
    finally:
        mod.wait_for_clipboard_sequence_change = orig_wait
    return got, round(state["t"] * 1000.0, 2)

# 1. 洗图 manual 模式：clipboardConfirmMs=10ms，游戏 45ms 写入必须成功；快机 2ms 秒返不死等 120ms；失焦/急停立刻中止
map_mod = load("map_manual_poll", "src/assets/scripts/map_rolling_template.py")
map_slow_text, map_slow_ms = run_wait_case(map_mod, "map-slow", 0.045, expected_non_empty=True)
map_fast_text, map_fast_ms = run_wait_case(map_mod, "map-fast", 0.002, expected_non_empty=True)
map_fg_res, map_fg_ms = run_wait_case(map_mod, "map-fg", 0.5, expected_non_empty=True, expect_fg_abort=True)
map_stop_res, map_stop_ms = run_wait_case(map_mod, "map-stop", 0.5, expected_non_empty=True, expect_stop_abort=True)

# 2. 装备制作 manual 模式：同样 45ms 成功、2ms 秒返
craft_mod = load("craft_manual_poll", "src/assets/scripts/crafting_template.py")
craft_slow_text, craft_slow_ms = run_wait_case(craft_mod, "craft-slow", 0.045, expected_non_empty=True)
craft_fast_text, craft_fast_ms = run_wait_case(craft_mod, "craft-fast", 0.002, expected_non_empty=True)

# 3. 混沌配方 manual 模式：clipboard_confirm_ms=10ms，游戏 45ms 写入成功、快机 2ms 秒返、不串读旧剪贴板
chaos_mod = load("chaos_manual_poll", "src/assets/scripts/chaos_recipe_pick_template.py")
chaos_mod.RUNNING = True
chaos_mod.is_game_foreground = lambda: True
chaos_mod.require_game_foreground = lambda: None
class DummyKeyboard:
    def __init__(self):
        self.events = []
    def press(self, k):
        self.events.append(("down", k))
    def release(self, k):
        self.events.append(("up", k))
class DummyMouse:
    position = (0, 0)
    def press(self, b): pass
    def release(self, b): pass
chaos_mod.keyboard = type("K", (), {"Controller": DummyKeyboard})
chaos_mod.mouse = type("M", (), {"Controller": DummyMouse})
chaos_mod.Key = type("Key", (), {"ctrl": "ctrl"})
chaos_mod.Button = type("Btn", (), {"left": "left"})
c_ctrl = chaos_mod.InputController({
    "automation_timing_mode": "manual",
    "operation_delay_ms": 60,
    "fixed_timing": {"clipboard_confirm_ms": 10},
})
assert c_ctrl.adaptive is None
c_state, c_clock, c_sleep, c_seq, CClip = make_timed_seq_and_clip(0.045, "Rarity: Rare\\nChaos Ring", base_seq=50, initial_text="STALE_ITEM")
chaos_mod.get_clipboard_sequence_number = c_seq
chaos_mod.pyperclip = CClip
chaos_mod.time.sleep = lambda s: None
chaos_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(
    *a, **{**kw, "clock_fn": c_clock, "sleep_fn": c_sleep}
)
chaos_slow_text = c_ctrl.copy_item_with_options(expected_non_empty=True)
chaos_slow_ms = round(c_state["t"] * 1000.0, 2)

# 未变化时不得串读旧剪贴板文本 STALE_ITEM
c_stale_state, c_stale_clock, c_stale_sleep, c_stale_seq, CStaleClip = make_timed_seq_and_clip(9.0, "NEVER", base_seq=60, initial_text="STALE_ITEM")
chaos_mod.get_clipboard_sequence_number = c_stale_seq
chaos_mod.pyperclip = CStaleClip
chaos_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(
    *a, **{**kw, "clock_fn": c_stale_clock, "sleep_fn": c_stale_sleep}
)
chaos_stale_text = c_ctrl.copy_item_with_options(expected_non_empty=False)

# 4. 背包入库 / 仓库取件共享 InputController（bag_auto_stash_template.py）manual 模式：45ms 写入必成功，2ms 秒返
bag_mod = load("bag_manual_poll", "src/assets/scripts/bag_auto_stash_template.py")
bag_mod.is_running = True
bag_mod.is_game_foreground = lambda: True
bag_mod.ensure_input_dependencies = lambda: None
bag_mod._create_native_input_if_real = lambda: None
bag_mod.keyboard = type("K", (), {"Controller": DummyKeyboard})
bag_mod.mouse = type("M", (), {"Controller": DummyMouse})
bag_mod.Key = type("Key", (), {"ctrl": "ctrl", "shift": "shift"})
bag_mod.Button = type("Btn", (), {"left": "left"})
bag_ctrl = bag_mod.InputController({"operation_delay_ms": 60})
bag_ctrl.clipboard_delay = 0.01
bag_ctrl.adaptive_controller = None
bag_ctrl._send_copy = lambda ctrl_held=False: True
b_state, b_clock, b_sleep, b_seq, BClip = make_timed_seq_and_clip(0.045, "Rarity: Currency\\nChaos Orb", base_seq=80, initial_text="OLD")
bag_mod.clipboard_sequence_number = b_seq
bag_mod.pyperclip = BClip
bag_mod.time.monotonic = b_clock
bag_mod.time.sleep = b_sleep
bag_slow_status, bag_slow_text = bag_ctrl._copy_item_text_once(slot_expected_non_empty=True)
bag_slow_ms = round(b_state["t"] * 1000.0, 2)

b_fast_state, b_fast_clock, b_fast_sleep, b_fast_seq, BFastClip = make_timed_seq_and_clip(0.002, "Rarity: Currency\\nDivine Orb", base_seq=90, initial_text="OLD")
bag_mod.clipboard_sequence_number = b_fast_seq
bag_mod.pyperclip = BFastClip
bag_mod.time.monotonic = b_fast_clock
bag_mod.time.sleep = b_fast_sleep
bag_fast_status, bag_fast_text = bag_ctrl._copy_item_text_once(slot_expected_non_empty=True)
bag_fast_ms = round(b_fast_state["t"] * 1000.0, 2)

print(json.dumps({
    "map_slow_ok": isinstance(map_slow_text, str) and "map-slow" in map_slow_text,
    "map_slow_ms": map_slow_ms,
    "map_fast_ok": isinstance(map_fast_text, str) and "map-fast" in map_fast_text,
    "map_fast_ms": map_fast_ms,
    "map_fg_res": map_fg_res,
    "map_fg_ms": map_fg_ms,
    "map_stop_res": map_stop_res,
    "map_stop_ms": map_stop_ms,
    "craft_slow_ok": isinstance(craft_slow_text, str) and "craft-slow" in craft_slow_text,
    "craft_slow_ms": craft_slow_ms,
    "craft_fast_ok": isinstance(craft_fast_text, str) and "craft-fast" in craft_fast_text,
    "craft_fast_ms": craft_fast_ms,
    "chaos_slow_ok": "Chaos Ring" in chaos_slow_text,
    "chaos_slow_ms": chaos_slow_ms,
    "chaos_stale_text": chaos_stale_text,
    "bag_slow_ok": bag_slow_status == "copied" and "Chaos Orb" in bag_slow_text,
    "bag_slow_ms": bag_slow_ms,
    "bag_fast_ok": bag_fast_status == "copied" and "Divine Orb" in bag_fast_text,
    "bag_fast_ms": bag_fast_ms,
}))
`)

  assert.equal(result.map_slow_ok, true, '洗图 manual 模式下 45ms 写入必须成功读取，不得报复制当前目标失败')
  assert.ok(result.map_slow_ms >= 45 && result.map_slow_ms < 60, `慢机轮询应在 45ms 后立即完成，实际 ${result.map_slow_ms}ms`)
  assert.equal(result.map_fast_ok, true)
  assert.ok(result.map_fast_ms < 15, `快机 2ms 返回不得死等 120ms，实际 ${result.map_fast_ms}ms`)
  assert.equal(result.map_fg_res, false, '失焦必须立即中止剪贴板轮询')
  assert.ok(result.map_fg_ms < 20, `失焦中止不得死等超时，实际 ${result.map_fg_ms}ms`)
  assert.equal(result.map_stop_res, false, '急停必须立即中止剪贴板轮询')
  assert.ok(result.map_stop_ms < 20, `急停中止不得死等超时，实际 ${result.map_stop_ms}ms`)

  assert.equal(result.craft_slow_ok, true, '装备制作 manual 模式下 45ms 写入必须成功读取')
  assert.equal(result.craft_fast_ok, true)
  assert.ok(result.craft_fast_ms < 15, `装备制作快机应秒返，实际 ${result.craft_fast_ms}ms`)

  assert.equal(result.chaos_slow_ok, true, '混沌配方 manual 模式下 45ms 写入必须成功读取')
  assert.equal(result.chaos_stale_text, '', '混沌配方 manual 模式剪贴板未变化时绝不可串读旧文本')

  assert.equal(result.bag_slow_ok, true, '一键入库/仓库取件共享控制器 manual 模式下 45ms 写入必须成功读取')
  assert.equal(result.bag_fast_ok, true)
  assert.ok(result.bag_fast_ms < 15, `背包控制器快机应秒返，实际 ${result.bag_fast_ms}ms`)
})

test('Item 521 盲审回归(F1 & F4)：bag manual 轮询不受 55ms 物理按键耗时侵蚀 + 混沌配方 transfer_item 首读享 120ms 非空下限', () => {
  const result = runPython(`
import importlib.util, json, sys
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

# 1. F1 回归：bag_auto_stash_template.py 真实 _send_copy 耗时 55ms + slot_expected_non_empty=False + clipboard_delay=50ms + 按 C 后 45ms 写入
bag = load("bag_f1_reg", "src/assets/scripts/bag_auto_stash_template.py")
bag.is_running = True
bag.is_game_foreground = lambda: True
bag.is_ctrl_pressed = lambda: True
bag.ensure_input_dependencies = lambda: None
bag._create_native_input_if_real = lambda: None
bag.MODIFIER_SETTLE_SECONDS = 0.02
bag.KEY_HOLD_SECONDS = 0.015
bag.RELEASE_SETTLE_SECONDS = 0.01

f1_clock = {"t": 0.0, "c_pressed_at": None, "seq": 100, "text": "STALE_OLD", "written": False}
def f1_monotonic():
    return f1_clock["t"]
def f1_sleep(s):
    dt = max(0.0, float(s))
    f1_clock["t"] += dt
    if (
        f1_clock["c_pressed_at"] is not None
        and not f1_clock["written"]
        and (f1_clock["t"] - f1_clock["c_pressed_at"]) >= 0.045
    ):
        f1_clock["written"] = True
        f1_clock["seq"] += 1
        f1_clock["text"] = "Item Class: Currency\\nChaos Orb"

class F1Keyboard:
    def press(self, k):
        if k == "c":
            f1_clock["c_pressed_at"] = f1_clock["t"]
    def release(self, k):
        pass
class F1Mouse:
    position = (0, 0)
    def press(self, b): pass
    def release(self, b): pass
class F1Clip:
    @staticmethod
    def paste():
        return f1_clock["text"]
    @staticmethod
    def copy(val):
        f1_clock["text"] = str(val)
        f1_clock["seq"] += 1

bag.keyboard = type("K", (), {"Controller": F1Keyboard})
bag.mouse = type("M", (), {"Controller": F1Mouse})
bag.Key = type("Key", (), {"ctrl": "ctrl", "shift": "shift"})
bag.Button = type("Btn", (), {"left": "left"})
bag.time.monotonic = f1_monotonic
bag.time.sleep = f1_sleep
bag.clipboard_sequence_number = lambda: f1_clock["seq"]
bag.pyperclip = F1Clip

bc = bag.InputController({"operation_delay_ms": 60})
bc.clipboard_delay = 0.05
bc.adaptive_controller = None
f1_status, f1_text = bc._copy_item_text_once(ctrl_held=False, clear_first=False, slot_expected_non_empty=False)
f1_total_ms = round(f1_clock["t"] * 1000.0, 2)

# 2. F4 回归：chaos_recipe_pick_template.py transfer_item() manual 模式首读 before 享 120ms 非空下限（慢机 75ms 写入必成功）
chaos = load("chaos_f4_reg", "src/assets/scripts/chaos_recipe_pick_template.py")
chaos.RUNNING = True
chaos.is_game_foreground = lambda: True
chaos.require_game_foreground = lambda: None
chaos.STASH_SETTLE_SECONDS = 0.0
class CKeyboard:
    def press(self, k): pass
    def release(self, k): pass
class CMouse:
    position = (0, 0)
    def press(self, b): pass
    def release(self, b): pass
chaos.keyboard = type("K", (), {"Controller": CKeyboard})
chaos.mouse = type("M", (), {"Controller": CMouse})
chaos.Key = type("Key", (), {"ctrl": "ctrl"})
chaos.Button = type("Btn", (), {"left": "left"})
chaos.time.sleep = lambda _s: None

c_ctrl = chaos.InputController({
    "automation_timing_mode": "manual",
    "operation_delay_ms": 60,
    "fixed_timing": {"clipboard_confirm_ms": 10},
})
assert c_ctrl.adaptive is None

call_idx = {"n": 0}
def f4_wait_for_seq(before_seq, before_text, pyperclip_mod, **kw):
    call_idx["n"] += 1
    c_state = {"t": 0.0, "seq": before_seq, "text": "STALE", "written": False}
    delay_s = 0.075 if call_idx["n"] == 1 else 9.0
    def clk(): return c_state["t"]
    def slp(s):
        c_state["t"] += max(0.0, float(s))
        if not c_state["written"] and c_state["t"] >= delay_s:
            c_state["written"] = True
            c_state["seq"] = before_seq + 1
            c_state["text"] = "Rarity: Rare\\nSlow Ring"
    class ClipWrap:
        @staticmethod
        def paste(): return c_state["text"]
    return common.wait_for_clipboard_sequence_change(
        before_seq, before_text, ClipWrap,
        get_seq_fn=lambda: c_state["seq"],
        timeout_seconds=kw["timeout_seconds"],
        allow_unchanged_text=kw.get("allow_unchanged_text", True),
        is_running_fn=kw.get("is_running_fn"),
        is_foreground_fn=kw.get("is_foreground_fn"),
        adaptive_controller=kw.get("adaptive_controller"),
        clock_fn=clk,
        sleep_fn=slp,
    )

chaos.get_clipboard_sequence_number = lambda: 300
chaos.wait_for_clipboard_sequence_change = f4_wait_for_seq
f4_ok, f4_err = chaos.transfer_item(c_ctrl)

# 2b. 仅定义 copy_item() 的外部 mock 必须无损回退
class LegacyMockCtrl:
    def __init__(self):
        self.calls = 0
    def copy_item(self):
        self.calls += 1
        return "Rarity: Rare\\nLegacy Amulet" if self.calls == 1 else ""
    def ctrl_click(self):
        pass
f4_legacy_ok, f4_legacy_err = chaos.transfer_item(LegacyMockCtrl())

print(json.dumps({
    "f1_status": f1_status,
    "f1_ok": f1_status == "copied" and "Chaos Orb" in f1_text,
    "f1_total_ms": f1_total_ms,
    "f4_ok": f4_ok,
    "f4_err": f4_err,
    "f4_legacy_ok": f4_legacy_ok,
    "f4_legacy_err": f4_legacy_err,
}))
`)

  assert.equal(result.f1_ok, true, `F1 回归：55ms 按键 + 45ms 写入在 manual 模式下不得误判空格，实际 status=${result.f1_status}, total=${result.f1_total_ms}ms`)
  assert.ok(result.f1_total_ms >= 65 && result.f1_total_ms <= 85, `F1 应在按 C 后 ~45ms 即返回（总计 ~65ms），实际 ${result.f1_total_ms}ms`)
  assert.equal(result.f4_ok, true, `F4 回归：chaos transfer_item manual 首读 75ms 写入应成功，实际 err=${JSON.stringify(result.f4_err)}`)
  assert.equal(result.f4_legacy_ok, true, `仅定义 copy_item 的外部 mock 应正常回退，实际 err=${JSON.stringify(result.f4_legacy_err)}`)
})

test('Item 621 回归：AdaptiveHoverController 异常放宽剪贴板超时并平滑回落 + wait_for_clipboard_sequence_change 容忍 OpenClipboard 瞬态竞争', () => {
  const result = runPython(`
import json, sys
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

# 1. AdaptiveHoverController：正常稳态压到 60ms，record_anomaly 后明显放宽至 120~260ms，连续正常成功后平滑回落
ctrl = common.AdaptiveHoverController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 12, "emaCopyMs": 5},
    min_move_delay_ms=10.0,
)
steady_before_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True, floor_ms=60.0, ceiling_ms=260.0) * 1000, 1)
ctrl.record_anomaly("clipboard-timeout")
after_one_anomaly_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True, floor_ms=60.0, ceiling_ms=260.0) * 1000, 1)
ctrl.record_anomaly("clipboard-timeout")
after_two_anomalies_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True, floor_ms=60.0, ceiling_ms=260.0) * 1000, 1)
# 连续 20 次正常低延迟复制后应平滑回落至稳态 60ms，不拖慢正常高速体验
for _ in range(20):
    ctrl.record_copy_success(5.0, had_retry=False)
recovered_steady_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True, floor_ms=60.0, ceiling_ms=260.0) * 1000, 1)

# 2. wait_for_clipboard_sequence_change：序列号变化后 paste() 前 2 次抛 OSError("OpenClipboard failed")，第 3 次成功自动恢复
clock = {"t": 0.0}
sleeps = []
paste_calls = {"n": 0}
def fake_sleep(s):
    dt = max(0.0, float(s))
    sleeps.append(dt)
    clock["t"] += dt
class FlakyOpenClipboard:
    @staticmethod
    def paste():
        paste_calls["n"] += 1
        if paste_calls["n"] <= 2:
            raise OSError("OpenClipboard failed")
        return "物品类别: 异界地图\\n稀有度: 稀有\\n测试地图"

recovered_text = common.wait_for_clipboard_sequence_change(
    100,
    "OLD",
    FlakyOpenClipboard,
    get_seq_fn=lambda: 101,
    timeout_seconds=0.12,
    allow_unchanged_text=False,
    sleep_fn=fake_sleep,
    clock_fn=lambda: clock["t"],
)

# 3. 持续抛 OSError 耗尽重试预算后安全返回 None（不向外抛未捕获异常）
always_fail_calls = {"n": 0}
clock2 = {"t": 0.0}
class AlwaysLockedClipboard:
    @staticmethod
    def paste():
        always_fail_calls["n"] += 1
        raise OSError("OpenClipboard failed")
failed_text = common.wait_for_clipboard_sequence_change(
    200,
    "OLD",
    AlwaysLockedClipboard,
    get_seq_fn=lambda: 201,
    timeout_seconds=0.12,
    allow_unchanged_text=False,
    sleep_fn=lambda s: clock2.__setitem__("t", clock2["t"] + max(0.0, float(s))),
    clock_fn=lambda: clock2["t"],
)

print(json.dumps({
    "steady_before_ms": steady_before_ms,
    "after_one_anomaly_ms": after_one_anomaly_ms,
    "after_two_anomalies_ms": after_two_anomalies_ms,
    "recovered_steady_ms": recovered_steady_ms,
    "paste_calls": paste_calls["n"],
    "recovered_ok": isinstance(recovered_text, str) and "测试地图" in recovered_text,
    "retry_sleep_count": len(sleeps),
    "always_fail_calls": always_fail_calls["n"],
    "failed_text": failed_text,
}, ensure_ascii=False))
`)

  assert.equal(result.steady_before_ms, 60)
  assert.ok(
    result.after_one_anomaly_ms >= 120 && result.after_one_anomaly_ms <= 260,
    `首次异常后剪贴板超时应明显放宽至 120~260ms，实际 ${result.after_one_anomaly_ms}ms`
  )
  assert.ok(
    result.after_two_anomalies_ms > result.after_one_anomaly_ms && result.after_two_anomalies_ms <= 260,
    `二次异常后剪贴板超时应继续放宽至 <=260ms，实际 ${result.after_two_anomalies_ms}ms`
  )
  assert.equal(result.recovered_steady_ms, 60, `连续正常成功后剪贴板超时应平滑回落至 60ms，实际 ${result.recovered_steady_ms}ms`)
  assert.equal(result.recovered_ok, true, '前 2 次 OpenClipboard 失败、第 3 次成功时必须自动恢复返回文本')
  assert.equal(result.paste_calls, 3)
  assert.equal(result.retry_sleep_count, 2)
  assert.equal(result.failed_text, null, '持续 OpenClipboard 失败到达 deadline 后应安全返回 None')
  assert.ok(result.always_fail_calls >= 6 && result.always_fail_calls <= 31, `在 120ms deadline 内按渐进短退避持续重试，实际 ${result.always_fail_calls}`)
})

test('FB-20261228-49BD0DEC 追评回归：wait_for_clipboard_sequence_change 容忍 EmptyClipboard->SetClipboardData 瞬态空文本窗口，持续为空时按 deadline 安全超时', () => {
  const result = runPython(`
import json, sys
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

# 1. EmptyClipboard() 先把 seq 从 500 递增到 501（此时 paste() 返回 ""），2 次轮询后 SetClipboardData() 写入文本并把 seq 变为 502
clock = {"t": 0.0}
state = {"seq": 500, "paste_calls": 0}
def fake_sleep(s):
    clock["t"] += max(0.0, float(s))
def fake_seq():
    if clock["t"] >= 0.008:
        state["seq"] = 502
    elif clock["t"] >= 0.001:
        state["seq"] = 501
    return state["seq"]
class EmptyThenTextClipboard:
    @staticmethod
    def paste():
        state["paste_calls"] += 1
        if state["seq"] < 502:
            return ""
        return "物品类别: 异界地图\\n稀有度: 稀有\\n瞬态空窗口恢复图"

recovered = common.wait_for_clipboard_sequence_change(
    500,
    "OLD",
    EmptyThenTextClipboard,
    get_seq_fn=fake_seq,
    timeout_seconds=0.12,
    allow_unchanged_text=False,
    sleep_fn=fake_sleep,
    clock_fn=lambda: clock["t"],
)

# 2. 序列号变化后剪贴板持续为空，必须在到达 deadline 后返回 None，不得提前返回也不得死循环
clock2 = {"t": 0.0}
empty_calls = {"n": 0}
class AlwaysEmptyClipboard:
    @staticmethod
    def paste():
        empty_calls["n"] += 1
        return ""

timed_out = common.wait_for_clipboard_sequence_change(
    600,
    "OLD",
    AlwaysEmptyClipboard,
    get_seq_fn=lambda: 601,
    timeout_seconds=0.04,
    allow_unchanged_text=False,
    sleep_fn=lambda s: clock2.__setitem__("t", clock2["t"] + max(0.0, float(s))),
    clock_fn=lambda: clock2["t"],
)

print(json.dumps({
    "recovered": recovered,
    "paste_calls": state["paste_calls"],
    "elapsed_ms": round(clock["t"] * 1000, 1),
    "timed_out": timed_out,
    "empty_calls": empty_calls["n"],
    "timeout_elapsed_ms": round(clock2["t"] * 1000, 1),
}, ensure_ascii=False))
`)

  assert.match(String(result.recovered || ''), /瞬态空窗口恢复图/, 'EmptyClipboard 瞬态空文本后写入正文时必须继续等待并成功读回')
  assert.ok(result.paste_calls >= 2, `应在空文本窗口后继续轮询读取，实际 paste_calls=${result.paste_calls}`)
  assert.equal(result.timed_out, null, '持续空剪贴板到达 deadline 后应安全返回 None')
  assert.ok(result.timeout_elapsed_ms >= 39.5, `持续空剪贴板应等待至 deadline（~40ms），实际 ${result.timeout_elapsed_ms}ms`)
})

test('Item 714 回归：共享底座异常阶梯拉长物理脉宽、锁定本轮安全底线、had_retry 联动与剪贴板瞬态占锁 deadline 重试', () => {
  const result = runPython(`
import json, sys
sys.path.insert(0, "src/assets/scripts")
import poe_runtime_common as common

# 1. AdaptiveHoverController：0/1/2/3 级物理脉宽阶梯拉长 + 配置更大值取 max + 本轮底线锁 + had_retry 保护 + 默认超时窗口
ctrl = common.AdaptiveHoverController(
    operation_delay_ms=40,
    clipboard_confirm_ms=10,
    adaptive_profile={"stableMoveDelayMs": 22, "emaCopyMs": 5},
    min_move_delay_ms=22.0,
    stable_streak_step=4,
    conservative_physical=True,
)
default_timeout_0_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True) * 1000, 1)
phys_l0 = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]
pre_err_move = round(ctrl.move_delay_ms, 1)

# 1 级异常
ctrl.record_anomaly("timeout-1")
phys_l1 = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]
session_floor_after_1 = round(ctrl.session_min_move_delay_ms, 1)
backoff_after_1 = round(ctrl.clipboard_timeout_backoff_ms, 1)

# had_retry=True 成功绝不扣减 backoff，也绝不推进 success_streak
for _ in range(10):
    ctrl.record_copy_success(4.0, had_retry=True)
backoff_after_retry_success = round(ctrl.clipboard_timeout_backoff_ms, 1)
streak_after_retry_success = ctrl.success_streak

# 即使连续 40 次正常无重试低延迟成功，move_delay_ms 也不得跌破本轮 session_min_move_delay_ms
for _ in range(40):
    ctrl.record_copy_success(4.0, had_retry=False)
move_after_long_streak = round(ctrl.move_delay_ms, 1)

# 2 级与 3 级异常脉宽 + 更高配置值取 max + 超时上限放宽至 500~600ms
ctrl.record_anomaly("timeout-2")
phys_l2 = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]
ctrl.record_anomaly("timeout-3")
phys_l3 = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]
phys_l3_with_large_cfg = [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.05, 0.06, 0.015, 0.01)]
ctrl.record_anomaly("timeout-4")
ctrl.record_anomaly("timeout-5")
timeout_high_backoff_ms = round(ctrl.clipboard_timeout_seconds(expected_non_empty=True) * 1000, 1)

# 2. 剪贴板 OpenClipboard 瞬态占锁 >16ms（连续 8 次抛错，累计 ~104ms，第 9 次在 200ms deadline 内成功恢复）
clock = {"t": 0.0}
sleeps = []
paste_calls = {"n": 0}
def fake_sleep(s):
    dt = max(0.0, float(s))
    sleeps.append(round(dt * 1000, 1))
    clock["t"] += dt
class LongLockedClipboard:
    @staticmethod
    def paste():
        paste_calls["n"] += 1
        if paste_calls["n"] <= 8:
            raise OSError("OpenClipboard locked by IM")
        return "物品类别: 戒指\\n稀 有 度: 稀有\\n长占锁恢复戒指"

lock_fail_info = {}
recovered_after_long_lock = common.wait_for_clipboard_sequence_change(
    100,
    "OLD",
    LongLockedClipboard,
    get_seq_fn=lambda: 101,
    timeout_seconds=0.20,
    allow_unchanged_text=False,
    sleep_fn=fake_sleep,
    clock_fn=lambda: clock["t"],
    failure_info=lock_fail_info,
)

# 3. 持续占锁与序列号未变化可被 failure_info 准确区分
clock_locked = {"t": 0.0}
locked_info = {}
class AlwaysLocked:
    @staticmethod
    def paste():
        raise OSError("OpenClipboard failed")
res_locked = common.wait_for_clipboard_sequence_change(
    200, "OLD", AlwaysLocked, get_seq_fn=lambda: 201, timeout_seconds=0.08,
    sleep_fn=lambda s: clock_locked.__setitem__("t", clock_locked["t"] + max(0.0, float(s))),
    clock_fn=lambda: clock_locked["t"],
    failure_info=locked_info,
)

clock_unchanged = {"t": 0.0}
unchanged_info = {}
res_unchanged = common.wait_for_clipboard_sequence_change(
    300, "OLD", LongLockedClipboard, get_seq_fn=lambda: 300, timeout_seconds=0.05,
    sleep_fn=lambda s: clock_unchanged.__setitem__("t", clock_unchanged["t"] + max(0.0, float(s))),
    clock_fn=lambda: clock_unchanged["t"],
    failure_info=unchanged_info,
)

print(json.dumps({
    "max_move_delay_ms": ctrl.max_move_delay_ms,
    "default_timeout_0_ms": default_timeout_0_ms,
    "pre_err_move": pre_err_move,
    "session_floor_after_1": session_floor_after_1,
    "move_after_long_streak": move_after_long_streak,
    "backoff_after_1": backoff_after_1,
    "backoff_after_retry_success": backoff_after_retry_success,
    "streak_after_retry_success": streak_after_retry_success,
    "phys_l0": phys_l0,
    "phys_l1": phys_l1,
    "phys_l2": phys_l2,
    "phys_l3": phys_l3,
    "phys_l3_with_large_cfg": phys_l3_with_large_cfg,
    "timeout_high_backoff_ms": timeout_high_backoff_ms,
    "recovered_after_long_lock": recovered_after_long_lock,
    "paste_calls": paste_calls["n"],
    "lock_sleeps_ms": sleeps,
    "res_locked": res_locked,
    "locked_info": locked_info,
    "res_unchanged": res_unchanged,
    "unchanged_info": unchanged_info,
}, ensure_ascii=False))
`)

  assert.equal(result.max_move_delay_ms, 120)
  assert.equal(result.default_timeout_0_ms, 80, '非空槽默认剪贴板超时下限应为 80ms')
  assert.deepEqual(result.phys_l0, [20, 15, 15, 10])
  assert.deepEqual(result.phys_l1, [25, 24, 24, 20])
  assert.deepEqual(result.phys_l2, [32, 34, 34, 26])
  assert.deepEqual(result.phys_l3, [40, 44, 44, 32])
  assert.deepEqual(result.phys_l3_with_large_cfg, [50, 60, 44, 32], '更大用户配置不得被阶梯下限压缩')
  assert.ok(result.session_floor_after_1 >= result.pre_err_move + 4.0, '异常后应锁定本轮安全底线高于出错前速度')
  assert.ok(result.move_after_long_streak >= result.session_floor_after_1, '连续成功后不得再次俯冲跌破本轮安全底线')
  assert.equal(result.backoff_after_retry_success, result.backoff_after_1, 'had_retry=True 不得扣减 clipboard_timeout_backoff_ms')
  assert.equal(result.streak_after_retry_success, 0, 'had_retry=True 不得推进 success_streak')
  assert.ok(result.timeout_high_backoff_ms >= 500 && result.timeout_high_backoff_ms <= 600, `高异常退避超时上限应放宽至 500~600ms，实际 ${result.timeout_high_backoff_ms}ms`)
  assert.match(String(result.recovered_after_long_lock || ''), /长占锁恢复戒指/, '连续 8 次 OpenClipboard 瞬态占锁 (>16ms) 在 deadline 内必须成功恢复')
  assert.equal(result.paste_calls, 9)
  assert.deepEqual(result.lock_sleeps_ms.slice(0, 4), [4, 8, 12, 16], '占锁重试应采用渐进短退避 4->8->12->16ms')
  assert.equal(result.res_locked, null)
  assert.equal(result.locked_info.reason, 'clipboard-locked')
  assert.equal(result.res_unchanged, null)
  assert.equal(result.unchanged_info.reason, 'sequence-unchanged')
})
