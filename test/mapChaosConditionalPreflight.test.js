import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { pythonPath } from './helpers/python.js'
import { buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'

const SCRIPTS_DIR = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))

function runPython(source) {
  const result = spawnSync(pythonPath, ['-c', source], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' }
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines.at(-1))
}

function createRuntimeConfig(method = 'chaos', extraMap = {}) {
  return buildMapRollingRuntimeConfig({
    serverId: 'international',
    language: 'zh-CN',
    globalShortcuts: { end: 'F4' },
    currencyPositions: {
      wisdom: { x: 100, y: 100 },
      scouring: { x: 200, y: 100 },
      alchemy: { x: 300, y: 100 },
      chaos: { x: 400, y: 100 }
    },
    inventory: { startPos: { x: 800, y: 500 }, slotSize: { w: 50, h: 50 } },
    filePaths: {},
    mapConfig: {
      targetKind: 'atlas',
      method,
      autoStash: true,
      vaal: { enabled: false },
      exalted: { enabled: false },
      match: { mandatoryStats: {}, optionalStats: {}, blacklist: [], whitelist: [], requiredMods: [] },
      ...extraMap
    }
  })
}

test('FB-20261230-5F62351C 回归：混沌石模式下重铸石已用完（空位未识别）时启动预检通过且不触发退避异常，稀有图与白图均可正常洗练', () => {
  const runtimeConfig = createRuntimeConfig('chaos')
  const res = runPython(`
import builtins, json, sys, types
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_rolling_template as mod

mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
mod.is_running = True
mod.fatal_error_reason = None
mod.error_sound_played = False

anomalies = []
class DummyAdaptive:
    def record_anomaly(self, kind):
        anomalies.append(kind)
    def clipboard_timeout_seconds(self, expected_non_empty=True, floor_ms=60.0, ceiling_ms=260.0):
        return (floor_ms if not expected_non_empty else ceiling_ms) / 1000.0
    def move_delay_seconds(self):
        return 0.0
    def physical_timing_seconds(self, *args):
        return (0.0, 0.0, 0.0, 0.0)

mod._adaptive_hover_controller = DummyAdaptive()

cursor = [0, 0]
seq = [10]
events = []
expected_non_empty_by_currency = {}
stash_items = {
    (100, 100): "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40/40",
    # scouring (200, 100) 已用完 -> 空位
    (300, 100): "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 30/20",
    (400, 100): "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n--------\\n堆叠数量: 50/20",
}
pos_to_key = {(int(v["x"]), int(v["y"])): k for k, v in mod.currency_positions.items()}

orig_print = builtins.print
def capture_print(msg="", **_kw):
    text = str(msg)
    if text.startswith("EVENT "):
        events.append(json.loads(text[6:]))
mod.print = capture_print
mod.move_mouse = lambda x, y: (cursor.__setitem__(0, int(x)), cursor.__setitem__(1, int(y)), True)[2]
mod.GetClipboardSequenceNumber = lambda: seq[0]
mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
mod.play_error_sound = lambda: None
mod.release_all_keys = lambda: None

def fake_send_copy(before_seq=None, before_text="", result_timeout=None, allow_unchanged_text=False):
    key = pos_to_key.get(tuple(cursor))
    if key:
        expected_non_empty_by_currency[key] = mod.__dict__.get("_clipboard_copy_expected_non_empty", True)
    text = stash_items.get(tuple(cursor))
    if not text:
        return False
    seq[0] += 1
    return text

mod.send_copy_command = fake_send_copy

preflight_ok = mod.preflight_required_currencies()

# 模拟用混沌石洗稀有图（第 1 次洗不达标 -> 混沌石 -> 达标存仓）
applied = []
stashed = []
def fake_apply_currency(currency_type, target_x, target_y, wait_after_apply=True):
    assert currency_type in mod.verified_currency_types, f"clicked unverified {currency_type}"
    applied.append(currency_type)
    return True

rare_state = {"category": "异界地图", "name": "剧毒林谷", "itemTier": 16, "rarity": "稀有", "quality": 20, "good": False, "explicitMods": []}
def fake_read_after_rare(x, y, currencies_to_verify=None, **_kw):
    rare_state["good"] = True
    return dict(rare_state)

mod.apply_currency = fake_apply_currency
mod.read_current_rolling_target = fake_read_after_rare
mod.stash_item = lambda x, y: (stashed.append((x, y)), True)[1]
mod.evaluate_map_requirements = lambda item: {"passed": bool(item.get("good")), "viaWhitelist": False, "reason": "all" if item.get("good") else "base"}

rare_outcome = mod.process_single_map(dict(rare_state), 800, 500)

# 模拟洗普通白图（点金存在、重铸缺失时仍可点金变稀有再混沌洗达标）
white_applied = []
white_state = {"category": "异界地图", "name": "剧毒林谷", "itemTier": 16, "rarity": "普通", "quality": 20, "good": False, "explicitMods": []}
def fake_apply_white(currency_type, target_x, target_y, wait_after_apply=True):
    assert currency_type in mod.verified_currency_types, f"clicked unverified {currency_type}"
    white_applied.append(currency_type)
    return True
def fake_read_white(x, y, currencies_to_verify=None, **_kw):
    if white_applied[-1] == "alchemy":
        white_state["rarity"] = "稀有"
        white_state["good"] = False
    elif white_applied[-1] == "chaos":
        white_state["good"] = True
    return dict(white_state)

mod.apply_currency = fake_apply_white
mod.read_current_rolling_target = fake_read_white
white_outcome = mod.process_single_map(dict(white_state), 800, 500)

orig_print(json.dumps({
    "preflightOk": preflight_ok,
    "verified": sorted(mod.verified_currency_types),
    "conditionalIssues": mod.conditional_currency_preflight_issues,
    "remainingCounts": mod.currency_remaining_counts,
    "expectedNonEmptyByCurrency": expected_non_empty_by_currency,
    "anomalies": anomalies,
    "succeededEvent": next((e for e in events if e.get("event") == "currency-preflight-succeeded"), None),
    "appliedRare": applied,
    "rareOutcome": rare_outcome,
    "appliedWhite": white_applied,
    "whiteOutcome": white_outcome,
    "stashedCount": len(stashed),
}, ensure_ascii=False))
`)

  assert.equal(res.preflightOk, true)
  assert.deepEqual(res.verified, ['alchemy', 'chaos', 'wisdom'])
  assert.equal(res.conditionalIssues.scouring?.failureCode, 'CURRENCY_NOT_FOUND')
  assert.equal(res.remainingCounts.scouring, 0)
  assert.equal(res.expectedNonEmptyByCurrency.scouring, false, '条件通货空位探测应关闭 expected_non_empty 避免拉长超时与退避误判')
  assert.equal(res.expectedNonEmptyByCurrency.chaos, true)
  assert.deepEqual(res.anomalies, [])
  assert.deepEqual(res.succeededEvent?.currencies, ['wisdom', 'alchemy', 'chaos'])
  assert.deepEqual(res.appliedRare, ['chaos'])
  assert.equal(res.rareOutcome.qualified, true)
  assert.deepEqual(res.appliedWhite, ['alchemy', 'chaos'])
  assert.equal(res.whiteOutcome.qualified, true)
  assert.equal(res.stashedCount, 2)
})

test('混沌石模式下缺少重铸石或点金石时，仅在遇到蓝图/白图时零点击安全拦截并给出清晰中文提示', () => {
  const runtimeConfig = createRuntimeConfig('chaos')
  const res = runPython(`
import builtins, json, sys, types
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_rolling_template as mod

orig_print = builtins.print

def run_scenario(empty_keys, test_rarity):
    mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.error_sound_played = False
    mod.verified_currency_types.clear()
    mod.currency_remaining_counts.clear()

    cursor = [0, 0]
    seq = [10]
    events = []
    clicks = []
    stash_items = {
        "wisdom": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40/40",
        "scouring": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n重铸石\\n--------\\n堆叠数量: 20/20",
        "alchemy": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 20/20",
        "chaos": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n--------\\n堆叠数量: 50/20",
    }
    for k in empty_keys:
        stash_items.pop(k, None)
    pos_to_key = {(int(v["x"]), int(v["y"])): k for k, v in mod.currency_positions.items()}

    mod.print = lambda msg="", **_kw: events.append(json.loads(str(msg)[6:])) if str(msg).startswith("EVENT ") else None
    mod.move_mouse = lambda x, y: (cursor.__setitem__(0, int(x)), cursor.__setitem__(1, int(y)), True)[2]
    mod.GetClipboardSequenceNumber = lambda: seq[0]
    mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
    mod.play_error_sound = lambda: None
    mod.release_all_keys = lambda: None
    def fake_send_copy(*_a, **_kw):
        key = pos_to_key.get(tuple(cursor))
        text = stash_items.get(key)
        if not text:
            return False
        seq[0] += 1
        return text
    mod.send_copy_command = fake_send_copy
    ok = mod.preflight_required_currencies()

    mod.apply_currency = lambda cur, *_a, **_kw: (clicks.append(cur), True)[1]
    mod.read_current_rolling_target = lambda *_a, **_kw: {"error": "should-not-read"}
    mod.evaluate_map_requirements = lambda _item: {"passed": False, "viaWhitelist": False, "reason": "base"}

    item = {"category": "异界地图", "name": "剧毒林谷", "itemTier": 16, "rarity": test_rarity, "quality": 20, "explicitMods": []}
    outcome = mod.process_single_map(item, 800, 500)
    return {"preflightOk": ok, "outcome": outcome, "clicks": clicks}

orig_print(json.dumps({
    "noScourOnMagic": run_scenario(["scouring"], "魔法"),
    "noAlchOnMagic": run_scenario(["alchemy"], "魔法"),
    "noAlchOnNormal": run_scenario(["alchemy"], "普通"),
}, ensure_ascii=False))
`)

  // 无重铸石遇到蓝图：零点击并明确说明混沌石无法直接洗蓝图，需要重铸石+点金石
  assert.equal(res.noScourOnMagic.preflightOk, true)
  assert.equal(res.noScourOnMagic.outcome.status, 'failed')
  assert.equal(res.noScourOnMagic.outcome.code, 'CURRENCY_DEPLETED')
  assert.match(res.noScourOnMagic.outcome.reason, /魔法（蓝）地图/)
  assert.match(res.noScourOnMagic.outcome.reason, /混沌石无法直接洗蓝图/)
  assert.match(res.noScourOnMagic.outcome.reason, /重铸石/)
  assert.deepEqual(res.noScourOnMagic.clicks, [])

  // 有重铸石但无点金石遇到蓝图：必须在重铸之前就拦截，零点击（不能把蓝图洗成白图）
  assert.equal(res.noAlchOnMagic.preflightOk, true)
  assert.equal(res.noAlchOnMagic.outcome.status, 'failed')
  assert.equal(res.noAlchOnMagic.outcome.code, 'CURRENCY_DEPLETED')
  assert.match(res.noAlchOnMagic.outcome.reason, /点金石/)
  assert.deepEqual(res.noAlchOnMagic.clicks, [])

  // 无点金石遇到白图：零点击并明确说明需要点金石
  assert.equal(res.noAlchOnNormal.preflightOk, true)
  assert.equal(res.noAlchOnNormal.outcome.status, 'failed')
  assert.equal(res.noAlchOnNormal.outcome.code, 'CURRENCY_DEPLETED')
  assert.match(res.noAlchOnNormal.outcome.reason, /普通（白）地图/)
  assert.match(res.noAlchOnNormal.outcome.reason, /点金石/)
  assert.deepEqual(res.noAlchOnNormal.clicks, [])
})

test('混沌石模式下重铸石位置错配（CURRENCY_TYPE_MISMATCH）不阻断洗稀有图，遇到蓝图时发出 currency-preflight-failed 引导重新定位且零点击', () => {
  const runtimeConfig = createRuntimeConfig('chaos')
  const res = runPython(`
import builtins, json, sys, types
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_rolling_template as mod

orig_print = builtins.print
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
mod.is_running = True
mod.fatal_error_reason = None
mod.error_sound_played = False

cursor = [0, 0]
seq = [10]
events = []
clicks = []
stash_items = {
    "wisdom": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40/40",
    "scouring": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n改造石\\n--------\\n堆叠数量: 20/20",
    "alchemy": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 20/20",
    "chaos": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n--------\\n堆叠数量: 50/20",
}
pos_to_key = {(int(v["x"]), int(v["y"])): k for k, v in mod.currency_positions.items()}

mod.print = lambda msg="", **_kw: events.append(json.loads(str(msg)[6:])) if str(msg).startswith("EVENT ") else None
mod.move_mouse = lambda x, y: (cursor.__setitem__(0, int(x)), cursor.__setitem__(1, int(y)), True)[2]
mod.GetClipboardSequenceNumber = lambda: seq[0]
mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
mod.play_error_sound = lambda: None
mod.release_all_keys = lambda: None
def fake_send_copy(*_a, **_kw):
    key = pos_to_key.get(tuple(cursor))
    seq[0] += 1
    return stash_items[key]
mod.send_copy_command = fake_send_copy

preflight_ok = mod.preflight_required_currencies()
mod.apply_currency = lambda cur, *_a, **_kw: (clicks.append(cur), True)[1]
mod.evaluate_map_requirements = lambda item: {"passed": bool(item.get("good")), "viaWhitelist": False, "reason": "all" if item.get("good") else "base"}

magic_item = {"category": "异界地图", "name": "剧毒林谷", "itemTier": 16, "rarity": "魔法", "quality": 20, "explicitMods": []}
magic_outcome = mod.process_single_map(magic_item, 800, 500)
preflight_fail_event = next((e for e in events if e.get("event") == "currency-preflight-failed"), None)

orig_print(json.dumps({
    "preflightOk": preflight_ok,
    "verified": sorted(mod.verified_currency_types),
    "magicOutcome": magic_outcome,
    "clicks": clicks,
    "preflightFailEvent": preflight_fail_event,
}, ensure_ascii=False))
`)

  assert.equal(res.preflightOk, true)
  assert.equal(res.verified.includes('scouring'), false)
  assert.equal(res.magicOutcome.status, 'failed')
  assert.equal(res.magicOutcome.code, 'CURRENCY_TYPE_MISMATCH')
  assert.deepEqual(res.clicks, [])
  assert.equal(res.preflightFailEvent?.currency, 'scouring')
  assert.equal(res.preflightFailEvent?.configurationIssueId, 'currency.scouring')
  assert.equal(res.preflightFailEvent?.failureCode, 'CURRENCY_TYPE_MISMATCH')
  assert.equal(res.preflightFailEvent?.actual, '改造石')
})

test('边界回归：混沌石模式下目标格复制失败不误报空重铸石耗尽；混沌石真正耗尽时存活探针跳过空重铸石并准确报混沌石已用完', () => {
  const runtimeConfig = createRuntimeConfig('chaos')
  const res = runPython(`
import builtins, json, sys, types
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_rolling_template as mod

orig_print = builtins.print

def setup(chaos_present):
    mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    mod.use_windows_api = True
    mod._adaptive_hover_controller = None
    mod.mouse_move_delay = 0.0
    mod.MODIFIER_SETTLE_SECONDS = 0.0
    mod.KEY_HOLD_SECONDS = 0.0
    mod.BUTTON_HOLD_SECONDS = 0.0
    mod.RELEASE_SETTLE_SECONDS = 0.0
    mod.CLIPBOARD_RESPONSE_MIN_SECONDS = 0.01
    mod.verified_currency_types = {"wisdom", "chaos"}
    mod.currency_remaining_counts = {"wisdom": 40, "scouring": 0, "alchemy": 0, "chaos": 50 if chaos_present else 0}
    mod.conditional_currency_preflight_issues = {
        "scouring": {"failureCode": "CURRENCY_NOT_FOUND", "actual": "未检测到物品", "reason": "空"},
        "alchemy": {"failureCode": "CURRENCY_NOT_FOUND", "actual": "未检测到物品", "reason": "空"},
    }
    mod.required_currency_types = ["scouring", "alchemy", "chaos", "wisdom"]

    cursor = [800, 500]
    seq = [10]
    probed = []
    pos_to_key = {(int(v["x"]), int(v["y"])): k for k, v in mod.currency_positions.items()}

    mod.print = lambda *_a, **_kw: None
    mod.require_game_foreground = lambda: True
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor.__setitem__(0, int(x)), cursor.__setitem__(1, int(y)), True)[2]
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    mod.click_mouse = lambda *_a, **_kw: True
    mod.GetClipboardSequenceNumber = lambda: seq[0]
    mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
    mod.time.sleep = lambda _s: None
    mod.read_clipboard_to_file = lambda *_a, **_kw: False

    def fake_send_copy(*_a, **_kw):
        key = pos_to_key.get(tuple(cursor))
        if key:
            probed.append(key)
        if key == "wisdom":
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40/40"
        if key == "chaos" and chaos_present:
            seq[0] += 1
            return "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n--------\\n堆叠数量: 50/20"
        return False

    mod.send_copy_command = fake_send_copy
    return probed

# 场景 A：混沌石充足、重铸/点金均为空，read_current_rolling_target 未传 currencies_to_verify 且地图复制失败
probed_a = setup(chaos_present=True)
res_a = mod.read_current_rolling_target(800, 500, attempts=2)

# 场景 B：混沌石真正耗尽、重铸/点金为空、知识卷轴有库存（且 scouring 排在 required_currency_types 首位）
probed_b = setup(chaos_present=False)
res_b = mod.read_current_rolling_target(800, 500, attempts=2, currencies_to_verify=("chaos",))

orig_print(json.dumps({
    "resA": res_a,
    "probedA": probed_a,
    "resB": res_b,
    "probedB": probed_b,
}, ensure_ascii=False))
`)

  assert.equal(res.resA.error, '复制当前目标失败')
  assert.notEqual(res.resA.errorCode, 'CURRENCY_DEPLETED')
  assert.equal(res.probedA.includes('scouring'), false, '混沌模式兜底耗尽探测绝不应检查条件通货重铸石')
  assert.equal(res.probedA.includes('alchemy'), false, '混沌模式兜底耗尽探测绝不应检查条件通货点金石')

  assert.equal(res.resB.errorCode, 'CURRENCY_DEPLETED')
  assert.equal(res.resB.currency, 'chaos')
  assert.match(res.resB.error, /混沌石已用完/)
  assert.equal(res.probedB.includes('scouring'), false, '剪贴板存活探针应跳过已知耗尽的条件通货重铸石')
  assert.equal(res.probedB.includes('wisdom'), true, '存活探针应命中有库存的知识卷轴以确认混沌石耗尽')
})

test('回归守护：点金石模式无重铸石仍在启动阶段严格拦截，混沌石模式无混沌石也在启动阶段严格拦截', () => {
  const alchConfig = createRuntimeConfig('alchemy')
  const chaosConfig = createRuntimeConfig('chaos')
  const res = runPython(`
import builtins, json, sys, types
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import map_rolling_template as mod

orig_print = builtins.print

def run_preflight_case(cfg, empty_key):
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.error_sound_played = False
    mod.verified_currency_types.clear()
    cursor = [0, 0]
    seq = [10]
    events = []
    stash_items = {
        "wisdom": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n知识卷轴\\n--------\\n堆叠数量: 40/40",
        "scouring": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n重铸石\\n--------\\n堆叠数量: 20/20",
        "alchemy": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n点金石\\n--------\\n堆叠数量: 20/20",
        "chaos": "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n--------\\n堆叠数量: 50/20",
    }
    stash_items.pop(empty_key, None)
    pos_to_key = {(int(v["x"]), int(v["y"])): k for k, v in mod.currency_positions.items()}
    mod.print = lambda msg="", **_kw: events.append(json.loads(str(msg)[6:])) if str(msg).startswith("EVENT ") else None
    mod.move_mouse = lambda x, y: (cursor.__setitem__(0, int(x)), cursor.__setitem__(1, int(y)), True)[2]
    mod.GetClipboardSequenceNumber = lambda: seq[0]
    mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
    mod.play_error_sound = lambda: None
    mod.release_all_keys = lambda: None
    def fake_send_copy(*_a, **_kw):
        key = pos_to_key.get(tuple(cursor))
        text = stash_items.get(key)
        if not text:
            return False
        seq[0] += 1
        return text
    mod.send_copy_command = fake_send_copy
    ok = mod.preflight_required_currencies()
    fail_event = next((e for e in events if e.get("event") == "currency-preflight-failed"), None)
    return {"ok": ok, "failEvent": fail_event}

orig_print(json.dumps({
    "alchNoScour": run_preflight_case(json.loads(${JSON.stringify(JSON.stringify(alchConfig))}), "scouring"),
    "chaosNoChaos": run_preflight_case(json.loads(${JSON.stringify(JSON.stringify(chaosConfig))}), "chaos"),
}, ensure_ascii=False))
`)

  assert.equal(res.alchNoScour.ok, false)
  assert.equal(res.alchNoScour.failEvent?.currency, 'scouring')
  assert.equal(res.alchNoScour.failEvent?.failureCode, 'CURRENCY_NOT_FOUND')

  assert.equal(res.chaosNoChaos.ok, false)
  assert.equal(res.chaosNoChaos.failEvent?.currency, 'chaos')
  assert.equal(res.chaosNoChaos.failEvent?.failureCode, 'CURRENCY_NOT_FOUND')
})
