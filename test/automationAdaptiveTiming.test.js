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
  assert.deepEqual(result.phys_after, [20, 15, 15, 10])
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
        "adaptiveProfile": {"stableMoveDelayMs": 16, "emaCopyMs": 7},
        "environmentKey": "env-intl",
    },
})
craft._post_currency_settle_seconds = None
intl_base = round(craft.current_post_currency_settle_seconds() * 1000)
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
  assert.ok(result.hover_after_streak < 18.4)
  assert.equal(result.intl_after_hover_streak, 110, '悬停探底不得降低通货 RTT 生效等待')
  assert.equal(result.intl_after_stale, 140)
  assert.ok(result.hover_after_stale > result.hover_after_streak)
  assert.equal(result.craft_manual_disabled, true)
  assert.equal(result.map_auto_move, 16.1) // 14 * 1.15
  assert.equal(result.map_intl_settle, 110)
  assert.equal(result.chaos_auto_enabled, true)
  assert.equal(result.chaos_manual_delay, 65)
  assert.deepEqual(result.combat_auto, [13.8, 15, 15, 10])
  assert.deepEqual(result.combat_manual, [55, 22, 18, 12])
  assert.equal(result.selector_auto_move, 16.1)
})
